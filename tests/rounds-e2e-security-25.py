#!/usr/bin/env python3
"""
Turgalium Adversarial QA Suite — Rounds 76–100 of 100
Security, Fault-Tolerance, Full Existing E2E Audit, Production Dist Lifecycle &
5 End-to-End Human Persona Chaos Journeys.

Reserved local ports ONLY: 4540–4549.
  - 4540: Dev/compiled server for Rounds 76–85 (Security, XSS, Fault Injection)
  - 4541: Unmodified tests/e2e-playwright.py (Round 86)
  - 4542: Isolated /tmp post-line-4873 E2E runner (Round 87)
  - 4543: tests/ui-readability-audit.py --strict-14px (Round 88)
  - 4544: Service Worker, static assets & multi-tab persistence (Rounds 90, 95)
  - 4545: Production compiled `node dist/src/server/index.js` lifecycle & soak (Rounds 91–94)
  - 4546: Production server for Human Persona Chaos Journeys (Rounds 96–100)

Usage:
  /opt/homebrew/bin/python3.14 tests/rounds-e2e-security-25.py
  /opt/homebrew/bin/python3.14 tests/rounds-e2e-security-25.py --rounds R76,R77,R84
"""
from __future__ import annotations

import argparse
import asyncio
import http.client
import json
import math
import os
import random
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

try:
    from playwright.async_api import async_playwright
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError:
    sys.stderr.write(
        f"ERROR: Python 'playwright' not found in {sys.executable}.\n"
        "Run with /opt/homebrew/bin/python3.14 or /usr/bin/python3.\n"
    )
    sys.exit(2)


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PYTHON_EXE = sys.executable

PORT_SEC = 4540
PORT_E2E_ORIG = 4541
PORT_E2E_POST4873 = 4542
PORT_READABILITY = 4543
PORT_STATIC_TABS = 4544
PORT_PROD = 4545
PORT_PERSONAS = 4546

XSS_IMG = "<img src=x onerror=window.__xss=1>"
XSS_SCRIPT = "<script>window.__xss=2</script>"
XSS_SVG = "<svg onload=window.__xss=3>"
XSS_CONTROL = "<img src=x onerror=window.__xss=1>\x00\x07\x1b[31m<script>window.__xss=2</script>"

VITALIK_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"


# =====================================================================
# SERVER PROCESS MANAGEMENT (STRICT CLEANUP IN FINALLY)
# =====================================================================


class ManagedServer:
    def __init__(
        self,
        port: int,
        cmd: List[str],
        extra_env: Optional[Dict[str, str]] = None,
        label: str = "server",
    ) -> None:
        self.port = port
        self.base_url = f"http://127.0.0.1:{port}"
        self.cmd = cmd
        self.extra_env = extra_env or {}
        self.label = label
        self.proc: Optional[subprocess.Popen[bytes]] = None
        self.log_fh: Optional[Any] = None

    def start(self, timeout_s: float = 20.0) -> "ManagedServer":
        self.log_fh = tempfile.TemporaryFile()
        env = {
            **os.environ,
            "PORT": str(self.port),
            "HOST": "127.0.0.1",
            **self.extra_env,
        }
        self.proc = subprocess.Popen(
            self.cmd,
            cwd=REPO_ROOT,
            env=env,
            stdout=self.log_fh,
            stderr=subprocess.STDOUT,
        )
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                logs = self.read_logs()
                raise RuntimeError(
                    f"{self.label} exited early (code={self.proc.returncode}) on {self.base_url}:\n{logs[-2000:]}"
                )
            try:
                with urllib.request.urlopen(f"{self.base_url}/api/health", timeout=1.5) as resp:
                    if resp.status == 200:
                        return self
            except Exception:
                time.sleep(0.15)
        logs = self.read_logs()
        self.stop()
        raise RuntimeError(f"{self.label} timed out starting on {self.base_url}:\n{logs[-2000:]}")

    def read_logs(self) -> str:
        if not self.log_fh:
            return ""
        try:
            self.log_fh.flush()
            self.log_fh.seek(0)
            return self.log_fh.read().decode("utf-8", errors="replace")
        except Exception:
            return ""

    def stop(self, timeout_s: float = 4.0) -> Tuple[Optional[int], float]:
        code: Optional[int] = None
        elapsed = 0.0
        if self.proc is not None:
            if self.proc.poll() is None:
                t0 = time.monotonic()
                self.proc.terminate()
                try:
                    code = self.proc.wait(timeout=timeout_s)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
                    code = self.proc.wait(timeout=3.0)
                elapsed = time.monotonic() - t0
            else:
                code = self.proc.returncode
            self.proc = None
        if self.log_fh is not None:
            try:
                self.log_fh.close()
            except Exception:
                pass
            self.log_fh = None
        return code, elapsed


def raw_http_request(
    port: int,
    method: str,
    path: str,
    body: Optional[bytes] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 15.0,
) -> Tuple[int, Dict[str, str], bytes]:
    """Raw HTTP/1.1 request via http.client — preserves traversal paths verbatim without normalization."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        hdrs = dict(headers or {})
        if body is not None and "Content-Length" not in hdrs:
            hdrs["Content-Length"] = str(len(body))
        try:
            conn.request(method, path, body=body, headers=hdrs)
            resp = conn.getresponse()
            raw_body = resp.read()
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, raw_body
        except (BrokenPipeError, ConnectionResetError):
            # Server may reply 413 + Connection: close immediately on oversized Content-Length
            try:
                resp = conn.getresponse()
                raw_body = resp.read()
                resp_headers = {k.lower(): v for k, v in resp.getheaders()}
                return resp.status, resp_headers, raw_body
            except Exception:
                raise
    finally:
        conn.close()


def post_json(port: int, path: str, payload: Any, timeout: float = 15.0) -> Tuple[int, Dict[str, str], Any]:
    raw = json.dumps(payload).encode("utf-8")
    status, hdrs, body = raw_http_request(
        port,
        "POST",
        path,
        body=raw,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        timeout=timeout,
    )
    try:
        parsed = json.loads(body.decode("utf-8"))
    except Exception:
        parsed = body.decode("utf-8", errors="replace")
    return status, hdrs, parsed


def is_port_bindable(port: int) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


# Shared DOM readability/overflow walker (matching ui-readability-audit.py strict-14px rules)
DOM_READABILITY_JS = r"""
() => {
  const docEl = document.documentElement;
  const overflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('.hidden, [hidden], [aria-hidden="true"], template, script, style, noscript')) return false;
    const pane = el.closest('.view-pane');
    if (pane && !pane.classList.contains('active')) return false;
    const shell = el.closest('#siteShell, #appShell');
    if (shell && shell.classList.contains('hidden')) return false;
    const det = el.closest('details');
    if (det && !det.open && !el.closest('summary')) return false;
    const st = window.getComputedStyle(el);
    if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.01) return false;
    if ((st.position === 'absolute' || st.position === 'fixed') && (st.clip === 'rect(0px, 0px, 0px, 0px)' || st.clipPath === 'inset(50%)')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0.5 && rect.height > 0.5;
  };
  const isExempt = (el) => {
    if (el.closest('[data-audit-exempt-micro="true"]')) return true;
    const svg = el.closest('svg');
    if (svg && (svg.classList.contains('brand-logo') || svg.closest('.brand-mark'))) return true;
    return false;
  };
  const BODY_TAGS = new Set([
    'p', 'li', 'label', 'span', 'div', 'a', 'button', 'input', 'select', 'textarea',
    'td', 'th', 'dt', 'dd', 'summary', 'blockquote', 'strong', 'em', 'small'
  ]);
  const seen = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const el = node.parentElement;
    if (!el || !isVisible(el)) continue;
    if (!seen.has(el)) seen.set(el, raw);
  }
  document.querySelectorAll('svg text').forEach((el) => {
    if (!isVisible(el)) return;
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (t && !seen.has(el)) seen.set(el, t);
  });
  let minFontPx = 999;
  const under14 = [];
  for (const [el, sample] of seen.entries()) {
    if (isExempt(el)) continue;
    const px = Math.round(parseFloat(window.getComputedStyle(el).fontSize || '0') * 10) / 10;
    if (!Number.isFinite(px) || px <= 0) continue;
    if (px < minFontPx) minFontPx = px;
    const tag = (el.tagName || '').toLowerCase();
    const isSvg = tag === 'text' || tag === 'tspan' || Boolean(el.closest('svg'));
    if ((!isSvg && BODY_TAGS.has(tag) && px < 13.95) || (isSvg && px < 12.95)) {
      under14.push({ tag, id: el.id || '', cls: String(el.className || '').slice(0, 40), px, sample: sample.slice(0, 50) });
    }
  }
  return { overflowPx, scrollWidth: docEl.scrollWidth, clientWidth: docEl.clientWidth, minFontPx, under14Count: under14.length, under14: under14.slice(0, 10) };
}
"""


def wait_pmc_settled(page, timeout_ms: int = 12000) -> None:
    page.wait_for_selector("#pmcHeroCard", timeout=timeout_ms)
    page.wait_for_function(
        """() => {
          const pill = document.getElementById('pmcStatusPill');
          const stage = document.getElementById('pmcStage');
          return pill && !pill.classList.contains('is-loading') && (!stage || !stage.classList.contains('is-updating'));
        }""",
        timeout=timeout_ms,
    )


def inject_xss_into_mc_payload(data: Dict[str, Any], payload_str: str) -> Dict[str, Any]:
    out = json.loads(json.dumps(data))
    rec = out.get("bestRecommendation")
    if isinstance(rec, dict):
        rec["portfolioName"] = f"Evil Portfolio {payload_str}"
        rec["headline"] = f"Headline {payload_str}"
        rec["whyItWins"] = [f"Win reason 1 {payload_str}", f"Win reason 2 {payload_str}"]
        rec["mainRisk"] = f"Main risk {payload_str}"
        rec["bestRegime"] = f"Bull {payload_str}"
        rec["toughestRegime"] = f"Crash {payload_str}"
    for p in out.get("portfolios") or []:
        if isinstance(p, dict):
            p["name"] = f"{p.get('name', 'Mix')} {payload_str}"
            p["tagline"] = f"Tagline {payload_str}"
            pe = p.get("plainEnglish")
            if isinstance(pe, dict):
                pe["bestFor"] = f"Best for {payload_str}"
                pe["watchOut"] = f"Watch out {payload_str}"
            for alloc in p.get("allocations") or []:
                if isinstance(alloc, dict):
                    alloc["label"] = f"{alloc.get('label', 'Bucket')} {payload_str}"
    for lv in out.get("winningLevers") or []:
        if isinstance(lv, dict):
            lv["title"] = f"Lever {payload_str}"
            lv["impactSummary"] = f"Impact {payload_str}"
    for g in out.get("bestScenarioByGoal") or []:
        if isinstance(g, dict):
            g["goalLabel"] = f"Goal {payload_str}"
            g["bestPortfolioName"] = f"Goal Pick {payload_str}"
            g["summary"] = f"Goal Summary {payload_str}"
    out["dataSource"] = f"Source {payload_str}"
    return out


# =====================================================================
# ROUNDS 76–80: SECURITY, XSS & INJECTION TORTURE
# =====================================================================


def round_76_xss_inputs_and_urls(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: List[str] = []
            console_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            # Avoid external live RPC latency when submitting review-link wallet
            page.route(
                "**/api/scan",
                lambda r: r.fulfill(
                    status=400,
                    content_type="application/json",
                    body=json.dumps({"error": "Invalid address format"}),
                ),
            )
            page.route(
                "**/api/workspace/hydrate",
                lambda r: r.fulfill(
                    status=400,
                    content_type="application/json",
                    body=json.dumps({"error": "Invalid address format"}),
                ),
            )

            # 1. URL query & hash XSS payloads
            malicious_urls = [
                f"{base_url}/?view={urllib.parse.quote(XSS_IMG)}#{urllib.parse.quote(XSS_SCRIPT)}",
                f"{base_url}/?view={urllib.parse.quote(XSS_SVG)}#<script>window.__xss=4</script>",
                f"{base_url}/?wallet={VITALIK_EVM}&agent={urllib.parse.quote(XSS_IMG)}&note={urllib.parse.quote(XSS_SVG)}",
            ]
            url_checks = []
            for idx, target_url in enumerate(malicious_urls):
                page.goto(target_url, wait_until="domcontentloaded")
                page.wait_for_timeout(350)
                chk = page.evaluate(
                    """() => ({
                      xssVal: typeof window.__xss === 'undefined' ? null : window.__xss,
                      injectedImgs: document.querySelectorAll('img[src="x"]').length,
                      inlineScripts: document.querySelectorAll('script:not([src])').length,
                      onerrorNodes: document.querySelectorAll('[onerror]').length,
                      onloadNodes: document.querySelectorAll('[onload]').length,
                      handoffHtml: document.getElementById('agentHandoffBanner')?.textContent || '',
                    })"""
                )
                assert chk["xssVal"] is None, f"XSS executed on URL #{idx}: {chk}"
                assert chk["injectedImgs"] == 0, f"Injected <img> on URL #{idx}: {chk}"
                assert chk["inlineScripts"] == 0, f"Injected <script> on URL #{idx}: {chk}"
                assert chk["onerrorNodes"] == 0 and chk["onloadNodes"] == 0, f"Injected event attrs on URL #{idx}: {chk}"
                url_checks.append(chk)

            # 2. Landing Hero scanner input XSS
            page.goto(base_url, wait_until="networkidle")
            page.fill("#heroWalletInput", XSS_IMG)
            page.click("#heroScanBtn")
            page.wait_for_timeout(300)

            # 3. App Scanner address input + Destination input XSS
            if page.locator("#siteShell:not(.hidden)").count() > 0:
                page.click("#navLaunchBtn")
                page.wait_for_selector("#appShell:not(.hidden)", timeout=8000)

            page.fill("#appEvmInput", XSS_IMG)
            page.click("#appScanBtn")
            page.wait_for_timeout(300)

            page.fill("#appEvmInput", XSS_SCRIPT)
            page.click("#appScanBtn")
            page.wait_for_timeout(250)

            # Open destination editor and inject XSS payload
            page.click("#toggleDestEditBtn")
            page.wait_for_selector("#solanaDestInput", state="visible", timeout=5000)
            page.fill("#solanaDestInput", XSS_IMG)
            page.dispatch_event("#solanaDestInput", "input")
            page.dispatch_event("#solanaDestInput", "change")
            page.wait_for_timeout(300)

            dom_check = page.evaluate(
                """() => ({
                  xssVal: typeof window.__xss === 'undefined' ? null : window.__xss,
                  injectedImgs: document.querySelectorAll('img[src="x"]').length,
                  inlineScripts: document.querySelectorAll('script:not([src])').length,
                  onerrorNodes: document.querySelectorAll('[onerror]').length,
                  onloadNodes: document.querySelectorAll('[onload]').length,
                  destSummary: document.getElementById('destAddrSummary')?.textContent || '',
                  sourceSummary: document.getElementById('sourceSummaryText')?.textContent || '',
                })"""
            )
            assert dom_check["xssVal"] is None, f"window.__xss was set: {dom_check}"
            assert dom_check["injectedImgs"] == 0, f"Injected <img src=x> found in DOM: {dom_check}"
            assert dom_check["inlineScripts"] == 0, f"Injected inline <script> found in DOM: {dom_check}"
            assert dom_check["onerrorNodes"] == 0 and dom_check["onloadNodes"] == 0, f"Event handler attrs injected: {dom_check}"
            assert not page_errors, f"Uncaught page errors during R76: {page_errors}"

            ctx.close()
            return {
                "urlsTested": len(malicious_urls),
                "handoffEscapedTextPresent": XSS_IMG in url_checks[2]["handoffHtml"],
                "domCheck": dom_check,
                "pageErrors": page_errors,
            }
        finally:
            browser.close()


def round_77_xss_api_response_interception(base_url: str, port: int) -> Dict[str, Any]:
    # First obtain a real response from the server, then poison every text field
    st, _, real_payload = post_json(port, "/api/solana/portfolio-monte-carlo", {"principalUsd": 25000, "paths": 500})
    assert st == 200 and isinstance(real_payload, dict) and real_payload.get("ok"), f"Baseline MC API failed: {st}"
    poisoned = inject_xss_into_mc_payload(real_payload, XSS_CONTROL)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: List[str] = []
            console_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            page.route(
                "**/api/solana/portfolio-monte-carlo*",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(poisoned),
                ),
            )

            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            wait_pmc_settled(page)

            page.click("#pmcStudio .analysis-toggle")
            # Expand Math Details & trigger lever applied banner so EVERY poisoned field renders
            page.click("details.pmc-math-details summary")
            if page.locator(".pmc-lever-btn").count() > 0:
                page.locator(".pmc-lever-btn").first.click()
                wait_pmc_settled(page)

            # Hover fan chart to verify tooltip DOM builder uses textContent too
            fan_slider = page.locator("#pmcFanChartSvg rect[role='slider']")
            if fan_slider.count() > 0:
                box = fan_slider.bounding_box()
                if box:
                    page.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
                    page.wait_for_timeout(120)

            audit = page.evaluate(
                """() => {
                  const root = document.getElementById('portfolioMonteCarloRoot');
                  return {
                    xssVal: typeof window.__xss === 'undefined' ? null : window.__xss,
                    injectedImgs: root ? root.querySelectorAll('img[src="x"]').length : -1,
                    injectedScripts: root ? root.querySelectorAll('script').length : -1,
                    onerrorNodes: root ? root.querySelectorAll('[onerror]').length : -1,
                    onloadNodes: root ? root.querySelectorAll('[onload]').length : -1,
                    heroName: document.getElementById('pmcHeroPortfolioName')?.textContent || '',
                    headline: root?.querySelector('.pmc-hero-headline')?.textContent || '',
                    whyText: root?.querySelector('.pmc-why-list')?.textContent || '',
                    mainRisk: root?.querySelector('.pmc-watchout-body')?.textContent || '',
                    tagline: root?.querySelector('.pmc-card-tagline')?.textContent || '',
                    leverTitle: root?.querySelector('.pmc-lever-title')?.textContent || '',
                    appliedBanner: document.getElementById('pmcAppliedBanner')?.textContent || '',
                  };
                }"""
            )

            assert audit["xssVal"] is None, f"XSS executed from API payload: {audit}"
            assert audit["injectedImgs"] == 0, f"Raw <img> injected into #portfolioMonteCarloRoot: {audit}"
            assert audit["injectedScripts"] == 0, f"Raw <script> injected into #portfolioMonteCarloRoot: {audit}"
            assert audit["onerrorNodes"] == 0 and audit["onloadNodes"] == 0, f"Event attrs injected: {audit}"
            for field_name in ("heroName", "headline", "whyText", "mainRisk", "tagline", "leverTitle"):
                assert XSS_IMG in audit[field_name], f"Expected literal escaped XSS string in {field_name}, got: {audit[field_name]!r}"
            assert not page_errors, f"Page errors on poisoned API payload: {page_errors}"
            assert not console_errors, f"Console errors on poisoned API payload: {console_errors}"

            ctx.close()
            return {
                "xssExecuted": False,
                "injectedElements": 0,
                "escapedFieldsVerified": ["portfolioName", "headline", "whyItWins", "mainRisk", "tagline", "title", "appliedBanner"],
                "pageErrors": page_errors,
            }
        finally:
            browser.close()


def round_78_security_headers_and_traversal(port: int) -> Dict[str, Any]:
    traversal_paths = [
        "/..%2Fpackage.json",
        "/../.env",
        "/../package.json",
        "/%2e%2e/package.json",
        "/..%2f..%2fetc/passwd",
        "/.env",
        "/.git/config",
        "/vendor/../package.json",
    ]
    traversal_results = {}
    for tpath in traversal_paths:
        st, hdrs, body = raw_http_request(port, "GET", tpath)
        body_txt = body.decode("utf-8", errors="replace")
        traversal_results[tpath] = {"status": st, "len": len(body)}
        assert st in (400, 403, 404), f"Traversal path {tpath} returned unexpected {st}: {body_txt[:200]}"
        assert "turgalium-migrator" not in body_txt, f"package.json leaked on {tpath}!"
        assert "root:x:0:0" not in body_txt, f"/etc/passwd leaked on {tpath}!"
        assert "API_KEY" not in body_txt and "PRIVATE_KEY" not in body_txt, f"Secret leaked on {tpath}!"

    # Unexpected HTTP methods on /api/solana/portfolio-monte-carlo
    method_results = {}
    for meth in ("PUT", "DELETE", "PATCH"):
        st, hdrs, body = raw_http_request(
            port,
            meth,
            "/api/solana/portfolio-monte-carlo",
            body=b"{}",
            headers={"Content-Type": "application/json"},
        )
        method_results[meth] = st
        assert st in (400, 404, 405), f"Unexpected status {st} for {meth} /api/solana/portfolio-monte-carlo"

    # Security headers on HTML (/), API JSON, and JS asset
    st_html, hdr_html, _ = raw_http_request(port, "GET", "/")
    assert st_html == 200, f"GET / returned {st_html}"
    csp_html = hdr_html.get("content-security-policy", "")
    assert "default-src 'self'" in csp_html and "script-src 'self'" in csp_html, f"Weak HTML CSP: {csp_html}"
    assert "frame-ancestors 'none'" in csp_html and "object-src 'none'" in csp_html, f"Missing CSP directives: {csp_html}"
    assert hdr_html.get("x-content-type-options") == "nosniff", hdr_html
    assert hdr_html.get("x-frame-options") == "DENY", hdr_html
    assert hdr_html.get("referrer-policy") == "no-referrer", hdr_html
    assert "x-powered-by" not in hdr_html, hdr_html

    st_api, hdr_api, _ = post_json(port, "/api/solana/portfolio-monte-carlo", {"principalUsd": 10000, "paths": 200})
    assert st_api == 200, f"API returned {st_api}"
    assert hdr_api.get("x-content-type-options") == "nosniff", hdr_api
    assert hdr_api.get("x-frame-options") == "DENY", hdr_api
    assert "default-src 'none'" in hdr_api.get("content-security-policy", ""), hdr_api
    assert hdr_api.get("cache-control") == "no-store", hdr_api

    st_js, hdr_js, _ = raw_http_request(port, "GET", "/portfolio-monte-carlo-ui.js")
    assert st_js == 200, f"JS asset returned {st_js}"
    assert hdr_js.get("x-content-type-options") == "nosniff", hdr_js

    return {
        "traversalBlocked": traversal_results,
        "unexpectedMethods": method_results,
        "htmlCspPresent": True,
        "apiCspPresent": True,
        "nosniffVerified": True,
    }


def round_79_oversized_and_deep_json(port: int) -> Dict[str, Any]:
    endpoints = ["/api/solana/portfolio-monte-carlo", "/api/solana/probability-sim"]
    results: Dict[str, Any] = {}
    failures: List[str] = []

    # 64 KiB (> 32 KiB MAX_SOLANA_JSON_BODY_BYTES) and 1.2 MiB (> 1 MiB global cap)
    oversized_64k = json.dumps({"pad": "A" * 65_536}).encode("utf-8")
    oversized_1_2m = json.dumps({"pad": "B" * 1_200_000}).encode("utf-8")
    # 4,000-level deep nesting (~24 KiB < 32 KiB) -> tests JSON depth protection
    deep_4000 = ('{"a":' * 4000 + "1" + "}" * 4000).encode("utf-8")
    # 500-level deep nesting inside principalUsd (~3 KiB) -> invalid field type
    deep_field_500 = ('{"principalUsd":' + '{"a":' * 500 + "1" + "}" * 500 + "}").encode("utf-8")
    # 500-level deep array top-level -> non-object JSON
    deep_array_500 = ("[" * 500 + "1" + "]" * 500).encode("utf-8")

    for ep in endpoints:
        ep_res = {}
        for label, payload_bytes, expected_statuses in [
            ("oversized_64k", oversized_64k, (413,)),
            ("oversized_1_2m", oversized_1_2m, (413,)),
            ("deep_4000", deep_4000, (400, 413)),
            ("deep_field_500", deep_field_500, (400, 413)),
            ("deep_array_500", deep_array_500, (400, 413)),
            ("malformed_json", b'{"principalUsd":', (400,)),
        ]:
            st, _, raw = raw_http_request(
                port,
                "POST",
                ep,
                body=payload_bytes,
                headers={"Content-Type": "application/json"},
                timeout=20.0,
            )
            txt = raw.decode("utf-8", errors="replace")
            ep_res[label] = {"status": st, "snippet": txt[:120]}
            if st not in expected_statuses:
                failures.append(f"{ep} {label}: expected {expected_statuses}, got {st}")
            if "    at " in txt or "node:internal" in txt:
                failures.append(f"{ep} {label}: stack trace leaked in response")

        # Wrong content-type check
        st_ct, _, _ = raw_http_request(
            port,
            "POST",
            ep,
            body=b'{"principalUsd":10000}',
            headers={"Content-Type": "text/plain"},
        )
        ep_res["wrong_content_type"] = st_ct
        if st_ct not in (400, 415):
            failures.append(f"{ep} wrong_content_type: expected (400, 415), got {st_ct}")
        results[ep] = ep_res

    # Subsequent healthy 200 OK requests to BOTH endpoints prove server did not crash or lock up
    st_mc, _, body_mc = post_json(port, "/api/solana/portfolio-monte-carlo", {"principalUsd": 25000, "horizonDays": 365, "paths": 500})
    st_ps, _, body_ps = post_json(port, "/api/solana/probability-sim", {"principalUsd": 10000, "horizonDays": 365, "numPaths": 500}, timeout=20.0)
    results["postTortureRecovery"] = {
        "portfolioMonteCarlo": st_mc,
        "probabilitySim": st_ps,
    }
    if not (st_mc == 200 and isinstance(body_mc, dict) and body_mc.get("ok") is True):
        failures.append(f"Post-torture MC recovery failed: status={st_mc}")
    if not (st_ps == 200 and isinstance(body_ps, dict) and body_ps.get("simVersion")):
        failures.append(f"Post-torture prob-sim recovery failed: status={st_ps}")

    if failures:
        raise AssertionError(
            f"JSON torture gaps ({len(failures)}): {'; '.join(failures)} | full={json.dumps(results)}"
        )
    return results


def round_80_static_and_dom_hygiene(base_url: str, port: int) -> Dict[str, Any]:
    ui_path = os.path.join(REPO_ROOT, "public", "portfolio-monte-carlo-ui.js")
    src = open(ui_path, "r", encoding="utf-8").read()
    # Strip block comments & single-line comments before scanning executable code
    no_block = re.sub(r"/\*[\s\S]*?\*/", "", src)
    code_only = re.sub(r"//.*", "", no_block)

    forbidden_patterns = {
        "eval": r"\beval\s*\(",
        "new_Function": r"\bnew\s+Function\s*\(",
        "innerHTML": r"\.innerHTML\b",
        "outerHTML": r"\.outerHTML\b",
        "insertAdjacentHTML": r"\.insertAdjacentHTML\b",
        "document_write": r"\bdocument\.write\s*\(",
        "javascript_uri": r"['\"]javascript:",
        "console_calls": r"\bconsole\.(log|error|warn|debug|trace)\s*\(",
    }
    static_hits: Dict[str, List[str]] = {}
    for name, pat in forbidden_patterns.items():
        matches = re.findall(pat, code_only)
        static_hits[name] = matches
        assert len(matches) == 0, f"Static hygiene violation '{name}' in portfolio-monte-carlo-ui.js: {matches}"

    # Verify API error responses never leak stack traces or secrets
    err_st, _, err_body = raw_http_request(
        port,
        "POST",
        "/api/solana/portfolio-monte-carlo",
        body=b'{"principalUsd": -999}',
        headers={"Content-Type": "application/json", "Authorization": "Bearer super_secret_test_token_12345"},
    )
    err_txt = err_body.decode("utf-8", errors="replace")
    assert err_st == 400, f"Expected 400 for negative principal, got {err_st}"
    for leak in ("super_secret_test_token_12345", "node:internal", "/Users/", "Error:", "    at "):
        assert leak not in err_txt, f"Sensitive/stack leak {leak!r} in API 400 body: {err_txt}"

    # Live Playwright console hygiene under simulated API 500 with stack/secret noise in headers
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            console_msgs: List[str] = []
            page_errors: List[str] = []
            page.on("console", lambda m: console_msgs.append(f"{m.type}: {m.text}"))
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.route(
                "**/api/solana/portfolio-monte-carlo*",
                lambda r: r.fulfill(
                    status=500,
                    content_type="application/json",
                    headers={"X-Turgalium-Admin-Session": "never-log-me"},
                    body=json.dumps({"ok": False, "error": "Simulation backend temporarily unavailable"}),
                ),
            )
            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            page.wait_for_selector("#pmcErrorBanner:not(.hidden)", timeout=8000)

            all_console = "\n".join(console_msgs)
            for leak in ("never-log-me", "Authorization", "    at ", "/Users/", "node:internal"):
                assert leak not in all_console, f"Console leaked {leak!r}: {all_console}"
            assert not page_errors, f"Uncaught page errors during API 500: {page_errors}"

            ctx.close()
            return {
                "staticViolations": 0,
                "apiErrorLeakFree": True,
                "consoleMessagesCaptured": len(console_msgs),
                "pageErrors": page_errors,
            }
        finally:
            browser.close()


# =====================================================================
# ROUNDS 81–85: NETWORK FAULT INJECTION, OUT-OF-ORDER & RECOVERY
# =====================================================================


def _assert_error_banner_readable(page) -> Dict[str, Any]:
    info = page.evaluate(
        """() => {
          const banner = document.getElementById('pmcErrorBanner');
          const title = banner?.querySelector('.pmc-error-title');
          const detail = banner?.querySelector('.pmc-error-detail');
          const retry = banner?.querySelector('.pmc-retry-btn');
          const hero = document.getElementById('pmcHeroCard');
          const px = (el) => el ? Math.round(parseFloat(getComputedStyle(el).fontSize || '0') * 10) / 10 : 0;
          return {
            visible: Boolean(banner && !banner.classList.contains('hidden')),
            titleText: title?.textContent?.trim() || '',
            detailText: detail?.textContent?.trim() || '',
            retryText: retry?.textContent?.trim() || '',
            titlePx: px(title),
            detailPx: px(detail),
            retryPx: px(retry),
            fakeHeroRendered: Boolean(hero),
          };
        }"""
    )
    assert info["visible"], f"Error banner not visible: {info}"
    assert info["detailText"], f"Error banner missing detail text: {info}"
    assert info["titlePx"] >= 14.0 and info["detailPx"] >= 14.0 and info["retryPx"] >= 14.0, (
        f"Error banner typography < 14px: {info}"
    )
    assert not info["fakeHeroRendered"], f"Silent fake hero data rendered during failure: {info}"
    return info


def round_81_http_500_and_retry(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            fail_mode = {"active": True}

            def handler(route):
                if fail_mode["active"]:
                    route.fulfill(
                        status=500,
                        content_type="application/json",
                        body=json.dumps({"ok": False, "error": "Simulated HTTP 500 engine outage"}),
                    )
                else:
                    route.continue_()

            page.route("**/api/solana/portfolio-monte-carlo*", handler)
            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            page.wait_for_selector("#pmcErrorBanner:not(.hidden)", timeout=8000)

            banner_info = _assert_error_banner_readable(page)
            assert "500" in banner_info["detailText"] or "outage" in banner_info["detailText"].lower(), banner_info

            # Restore 200 and click Retry
            fail_mode["active"] = False
            page.click("#pmcErrorBanner .pmc-retry-btn")
            wait_pmc_settled(page)

            recovered = page.evaluate(
                """() => ({
                  bannerHidden: document.getElementById('pmcErrorBanner')?.classList.contains('hidden') || false,
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                  fanSvg: Boolean(document.getElementById('pmcFanChartSvg')),
                  histSvg: Boolean(document.getElementById('pmcHistogramSvg')),
                })"""
            )
            assert recovered["bannerHidden"], f"Error banner remained visible after retry: {recovered}"
            assert recovered["heroName"] and recovered["fanSvg"] and recovered["histSvg"], recovered
            assert not page_errors, f"Uncaught page errors in R81: {page_errors}"

            ctx.close()
            return {"errorBanner": banner_info, "recovered": recovered, "pageErrors": page_errors}
        finally:
            browser.close()


def round_82_network_abort_and_retry(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            abort_mode = {"active": True}

            def handler(route):
                if abort_mode["active"]:
                    route.abort("failed")
                else:
                    route.continue_()

            page.route("**/api/solana/portfolio-monte-carlo*", handler)
            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            page.wait_for_selector("#pmcErrorBanner:not(.hidden)", timeout=8000)

            banner_info = _assert_error_banner_readable(page)

            abort_mode["active"] = False
            page.click("#pmcErrorBanner .pmc-retry-btn")
            wait_pmc_settled(page)

            recovered = page.evaluate(
                """() => ({
                  bannerHidden: document.getElementById('pmcErrorBanner')?.classList.contains('hidden') || false,
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                  cardCount: document.querySelectorAll('#pmcPortfolioGrid .pmc-portfolio-card').length,
                })"""
            )
            assert recovered["bannerHidden"] and recovered["heroName"] and recovered["cardCount"] == 6, recovered
            assert not page_errors, f"Uncaught page errors in R82: {page_errors}"

            ctx.close()
            return {"errorBanner": banner_info, "recovered": recovered, "pageErrors": page_errors}
        finally:
            browser.close()


def round_83_malformed_and_missing_fields_json(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            mode = {"step": "non_json"}

            def handler(route):
                if mode["step"] == "non_json":
                    route.fulfill(status=200, content_type="text/plain", body="not json")
                elif mode["step"] == "ok_false":
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"ok": False, "error": "Overloaded"}),
                    )
                elif mode["step"] == "empty_ok_true":
                    # Adversarial extra probe: what if server sends {"ok":true} missing portfolios/bestRecommendation?
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"ok": True}),
                    )
                else:
                    route.continue_()

            page.route("**/api/solana/portfolio-monte-carlo*", handler)

            # Sub-case 1: 200 "not json"
            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            page.wait_for_selector("#pmcErrorBanner:not(.hidden)", timeout=8000)
            non_json_banner = _assert_error_banner_readable(page)

            # Sub-case 2: 200 {"ok": false, "error": "Overloaded"}
            mode["step"] = "ok_false"
            page.click("#pmcErrorBanner .pmc-retry-btn")
            page.wait_for_function(
                "() => (document.querySelector('#pmcErrorBanner .pmc-error-detail')?.textContent || '').includes('Overloaded')",
                timeout=8000,
            )
            ok_false_banner = _assert_error_banner_readable(page)
            assert "Overloaded" in ok_false_banner["detailText"], ok_false_banner

            # Sub-case 3: Recover to valid 200
            mode["step"] = "live"
            page.click("#pmcErrorBanner .pmc-retry-btn")
            wait_pmc_settled(page)
            recovered = page.evaluate(
                """() => ({
                  bannerHidden: document.getElementById('pmcErrorBanner')?.classList.contains('hidden') || false,
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                  cardCount: document.querySelectorAll('#pmcPortfolioGrid .pmc-portfolio-card').length,
                })"""
            )
            assert recovered["bannerHidden"] and recovered["heroName"] and recovered["cardCount"] == 6, recovered

            # Sub-case 4: {"ok": true} missing portfolios/bestRecommendation must show honest error banner, not silent blank stage
            page2 = ctx.new_page()
            p2_errors: List[str] = []
            page2.on("pageerror", lambda e: p2_errors.append(str(e)))
            page2.route(
                "**/api/solana/portfolio-monte-carlo*",
                lambda r: r.fulfill(status=200, content_type="application/json", body='{"ok":true}'),
            )
            page2.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            page2.wait_for_timeout(600)
            partial_probe = page2.evaluate(
                """() => ({
                  errorVisible: !document.getElementById('pmcErrorBanner')?.classList.contains('hidden'),
                  heroExists: Boolean(document.getElementById('pmcHeroCard')),
                  loadingHidden: document.getElementById('pmcLoadingCard')?.classList.contains('pmc-hidden') || false,
                  statusText: document.getElementById('pmcStatusPill')?.textContent?.trim() || '',
                })"""
            )
            page2.close()

            assert not page_errors and not p2_errors, f"Uncaught page errors: {page_errors} / {p2_errors}"
            ctx.close()
            assert partial_probe["errorVisible"], (
                f"Sub-cases 1-3 ('not json', ok:false, Retry) PASSED, but missing-fields 200 {{\"ok\":true}} "
                f"silently hid error banner & loading card, displayed false status {partial_probe['statusText']!r}, "
                f"and left stage blank (heroExists={partial_probe['heroExists']})!"
            )
            return {
                "nonJsonBanner": non_json_banner,
                "okFalseBanner": ok_false_banner,
                "recovered": recovered,
                "partialOkTrueProbe": partial_probe,
                "pageErrors": page_errors,
            }
        finally:
            browser.close()


async def _run_r84_async(base_url: str, port: int) -> Dict[str, Any]:
    # Pre-fetch real responses for Protect Cash and Build Wealth so we can tag & serve them deterministically
    st1, _, resp_protect = post_json(
        port,
        "/api/solana/portfolio-monte-carlo",
        {"principalUsd": 25000, "monthlyContributionUsd": 250, "horizonDays": 365, "targetReturnPct": 10, "maxDrawdownTolerancePct": 8, "riskProfile": "preserve", "paths": 500},
    )
    st2, _, resp_wealth = post_json(
        port,
        "/api/solana/portfolio-monte-carlo",
        {"principalUsd": 50000, "monthlyContributionUsd": 1000, "horizonDays": 1095, "targetReturnPct": 60, "maxDrawdownTolerancePct": 22, "riskProfile": "growth", "paths": 500},
    )
    assert st1 == 200 and st2 == 200
    resp_protect["bestRecommendation"]["portfolioName"] = "STALE_PROTECT_CASH_REQ1"
    resp_wealth["bestRecommendation"]["portfolioName"] = "FRESH_BUILD_WEALTH_REQ2"

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            # Test A: Real concurrent Playwright route interception (AbortController + seq guard)
            ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
            page = await ctx.new_page()
            page_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            race_armed = {"on": False}
            req_log: List[str] = []

            async def route_handler(route):
                if not race_armed["on"]:
                    await route.continue_()
                    return
                body = route.request.post_data_json or {}
                rp = body.get("riskProfile")
                req_log.append(f"start:{rp}")
                if rp == "preserve":
                    await asyncio.sleep(0.9)
                    req_log.append("fulfill:preserve")
                    try:
                        await route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps(resp_protect),
                        )
                    except Exception:
                        req_log.append("aborted:preserve")
                else:
                    await asyncio.sleep(0.05)
                    req_log.append(f"fulfill:{rp}")
                    await route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps(resp_wealth),
                    )

            await page.route("**/api/solana/portfolio-monte-carlo*", route_handler)
            await page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            await page.wait_for_selector("#pmcHeroCard", timeout=10000)
            await page.click("#pmcStudio .analysis-toggle")

            race_armed["on"] = True
            await page.click("[data-preset='protect_cash']")
            await asyncio.sleep(0.1)
            await page.click("[data-preset='build_wealth']")
            # Wait 1.25s — strictly AFTER req #1's 900ms delay completes
            await asyncio.sleep(1.25)

            state_a = await page.evaluate(
                """() => ({
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                  principal: document.getElementById('pmcPrincipalInput')?.value || '',
                  activePreset: document.querySelector('.pmc-preset-btn.is-active')?.dataset?.preset || '',
                  isLoading: document.getElementById('pmcStatusPill')?.classList.contains('is-loading') || false,
                })"""
            )
            assert state_a["heroName"] == "FRESH_BUILD_WEALTH_REQ2", f"Test A clobbered by stale req #1! {state_a} log={req_log}"
            assert state_a["principal"] == "50000" and state_a["activePreset"] == "build_wealth", state_a
            assert not state_a["isLoading"], state_a
            await ctx.close()

            # Test B: Ignore AbortController signal so slow req #1 ACTUALLY resolves at 900ms after req #2 (50ms)
            # Proves `if (mySeq !== requestSeq) return null;` prevents DOM clobbering even without abort!
            ctx2 = await browser.new_context(viewport={"width": 1440, "height": 900})
            page2 = await ctx2.new_page()
            page2_errors: List[str] = []
            page2.on("pageerror", lambda e: page2_errors.append(str(e)))
            await page2.add_init_script(
                f"""
                (() => {{
                  const realFetch = window.fetch.bind(window);
                  const respProtect = {json.dumps(resp_protect)};
                  const respWealth = {json.dumps(resp_wealth)};
                  window.__raceResolved = [];
                  window.__armSeqRace = false;
                  window.fetch = (input, init) => {{
                    const url = typeof input === 'string' ? input : (input?.url || '');
                    if (window.__armSeqRace && url.includes('/api/solana/portfolio-monte-carlo')) {{
                      const body = JSON.parse(init?.body || '{{}}');
                      const isSlow = body.riskProfile === 'preserve';
                      const delay = isSlow ? 900 : 50;
                      const data = isSlow ? respProtect : respWealth;
                      return new Promise((resolve) => {{
                        setTimeout(() => {{
                          window.__raceResolved.push(body.riskProfile);
                          resolve(new Response(JSON.stringify(data), {{
                            status: 200,
                            headers: {{ 'Content-Type': 'application/json' }}
                          }}));
                        }}, delay);
                      }});
                    }}
                    return realFetch(input, init);
                  }};
                }})();
                """
            )
            await page2.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            await page2.wait_for_selector("#pmcHeroCard", timeout=10000)
            await page2.click("#pmcStudio .analysis-toggle")
            await page2.evaluate("() => { window.__armSeqRace = true; }")
            await page2.click("[data-preset='protect_cash']")
            await asyncio.sleep(0.1)
            await page2.click("[data-preset='build_wealth']")
            await asyncio.sleep(1.25)

            state_b = await page2.evaluate(
                """() => ({
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                  resolvedOrder: window.__raceResolved || [],
                  activePreset: document.querySelector('.pmc-preset-btn.is-active')?.dataset?.preset || '',
                })"""
            )
            assert state_b["resolvedOrder"] == ["growth", "preserve"], f"Out-of-order resolution did not occur: {state_b}"
            assert state_b["heroName"] == "FRESH_BUILD_WEALTH_REQ2", f"Test B clobbered by late non-aborted req #1! {state_b}"
            assert not page_errors and not page2_errors, f"Page errors: {page_errors} / {page2_errors}"
            await ctx2.close()

            return {"testA_routeAbort": state_a, "testA_log": req_log, "testB_seqGuard": state_b}
        finally:
            await browser.close()


def round_84_out_of_order_responses(base_url: str, port: int) -> Dict[str, Any]:
    return asyncio.run(_run_r84_async(base_url, port))


async def _run_r85_async(base_url: str) -> Dict[str, Any]:
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
            page = await ctx.new_page()
            page_errors: List[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            async def slow_handler(route):
                await asyncio.sleep(0.6)
                await route.continue_()

            await page.route("**/api/solana/portfolio-monte-carlo*", slow_handler)

            # Initial load with 600ms delay
            await page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            await asyncio.sleep(0.18)
            initial_loading = await page.evaluate(
                """() => ({
                  loadingCardVisible: !document.getElementById('pmcLoadingCard')?.classList.contains('pmc-hidden'),
                  artHasLayout: Boolean(document.querySelector('.pmc-result-art')?.getClientRects().length),
                  statusLoading: document.getElementById('pmcStatusPill')?.classList.contains('is-loading') || false,
                  statusText: document.getElementById('pmcStatusPill')?.textContent?.trim() || '',
                  rerunDisabled: Boolean(document.getElementById('pmcRerunBtn')?.disabled),
                })"""
            )
            assert initial_loading["loadingCardVisible"], f"Initial loading card not visible: {initial_loading}"
            assert not initial_loading["artHasLayout"], "The result animation can run before the result arrives"
            assert initial_loading["statusLoading"] and "Simulating" in initial_loading["statusText"], initial_loading
            assert initial_loading["rerunDisabled"], f"Re-Run button not disabled while loading: {initial_loading}"

            # Wait for settle
            await page.wait_for_selector("#pmcHeroCard", timeout=8000)
            await page.wait_for_selector(".pmc-result-art", timeout=8000)
            await page.wait_for_function(
                "() => !document.getElementById('pmcStatusPill')?.classList.contains('is-loading')",
                timeout=8000,
            )

            await page.click("#pmcStudio .analysis-toggle")
            before_box = await page.evaluate(
                """() => {
                  const p = document.querySelector('.pmc-controls-panel')?.getBoundingClientRect();
                  const s = document.getElementById('pmcStage')?.getBoundingClientRect();
                  return {
                    panelLeft: p ? Math.round(p.left) : -1,
                    panelTop: p ? Math.round(p.top) : -1,
                    stageLeft: s ? Math.round(s.left) : -1,
                    stageWidth: s ? Math.round(s.width) : -1,
                  };
                }"""
            )

            # Subsequent update with 600ms delay
            await page.click("[data-preset='build_wealth']")
            await asyncio.sleep(0.2)
            mid_update = await page.evaluate(
                """() => {
                  const p = document.querySelector('.pmc-controls-panel')?.getBoundingClientRect();
                  const s = document.getElementById('pmcStage')?.getBoundingClientRect();
                  return {
                    stageUpdating: document.getElementById('pmcStage')?.classList.contains('is-updating') || false,
                    statusLoading: document.getElementById('pmcStatusPill')?.classList.contains('is-loading') || false,
                    rerunDisabled: Boolean(document.getElementById('pmcRerunBtn')?.disabled),
                    overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
                    panelLeft: p ? Math.round(p.left) : -1,
                    panelTop: p ? Math.round(p.top) : -1,
                    stageLeft: s ? Math.round(s.left) : -1,
                    stageWidth: s ? Math.round(s.width) : -1,
                  };
                }"""
            )
            assert mid_update["stageUpdating"] and mid_update["statusLoading"], mid_update
            assert mid_update["rerunDisabled"], mid_update
            assert mid_update["overflowPx"] == 0, mid_update
            assert abs(mid_update["panelLeft"] - before_box["panelLeft"]) <= 2, (before_box, mid_update)
            assert abs(mid_update["stageLeft"] - before_box["stageLeft"]) <= 2, (before_box, mid_update)

            # Wait for settle after update
            await page.wait_for_function(
                "() => !document.getElementById('pmcStatusPill')?.classList.contains('is-loading')",
                timeout=8000,
            )
            settled = await page.evaluate(
                """() => ({
                  stageUpdating: document.getElementById('pmcStage')?.classList.contains('is-updating') || false,
                  rerunDisabled: Boolean(document.getElementById('pmcRerunBtn')?.disabled),
                  statusText: document.getElementById('pmcStatusPill')?.textContent?.trim() || '',
                })"""
            )
            assert not settled["stageUpdating"] and not settled["rerunDisabled"], settled
            assert "paths simulated" in settled["statusText"], settled
            assert not page_errors, f"Page errors in R85: {page_errors}"

            await ctx.close()
            return {
                "initialLoading": initial_loading,
                "midUpdate": mid_update,
                "settled": settled,
                "layoutStable": True,
            }
        finally:
            await browser.close()


def round_85_slow_loading_state(base_url: str) -> Dict[str, Any]:
    return asyncio.run(_run_r85_async(base_url))


# =====================================================================
# ROUNDS 86–90: EXISTING E2E SUITE, AUDIT, TYPECHECK, UNIT TESTS, SW/MIME
# =====================================================================


def round_86_existing_e2e_unmodified(e2e_state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    proc = subprocess.run(
        [PYTHON_EXE, os.path.join(REPO_ROOT, "tests", "e2e-playwright.py")],
        cwd=REPO_ROOT,
        env={**os.environ, "TURGALIUM_E2E_PORT": str(PORT_E2E_ORIG)},
        capture_output=True,
        text=True,
        timeout=180,
    )
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    tail = combined.strip().splitlines()[-12:]
    if proc.returncode != 0:
        # Honest fail-closed report of the real failure in unmodified tests/e2e-playwright.py
        hit_line_4873 = "line 4873" in combined and "tabCount" in combined
        if hit_line_4873:
            raise AssertionError(
                f"Unmodified tests/e2e-playwright.py exited {proc.returncode}: "
                f"lines 1–4872 passed; failed ONLY at line 4873 (`assert live_dual['tabCount'] == 4` vs actual 5). "
                f"Tail: {' | '.join(tail[-4:])}"
            )
        raise AssertionError(
            f"Unmodified tests/e2e-playwright.py exited {proc.returncode} (before line 4873). "
            f"Tail: {' | '.join(tail[-6:])}"
        )
    parsed = json.loads(proc.stdout)
    if e2e_state is not None:
        e2e_state["r86_parsed"] = parsed
    sec10 = parsed.get("solana_1click_intel_and_dual_rates", {})
    assert sec10.get("ok") is True, f"Section 10 did not report ok:true: {sec10}"
    return {
        "exitCode": proc.returncode,
        "lines1ToEndPassed": True,
        "sectionsPassedTotal": len(parsed),
        "section10Ok": True,
    }


def round_87_e2e_past_line_4873(e2e_state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    e2e_path = os.path.join(REPO_ROOT, "tests", "e2e-playwright.py")
    src = open(e2e_path, "r", encoding="utf-8").read()

    # Verify all 10A–10H post-4873 test blocks exist intact in tests/e2e-playwright.py
    expected_blocks = [f"# 10{ch}." for ch in "ABCDEFGH"]
    missing_blocks = [b for b in expected_blocks if b not in src]
    assert not missing_blocks, f"Missing Section 10 blocks in tests/e2e-playwright.py: {missing_blocks}"

    # Count actual .sol-mon-tab-btn creations in public/preservation-tools.js
    ptools_src = open(os.path.join(REPO_ROOT, "public", "preservation-tools.js"), "r", encoding="utf-8").read()
    tab_btn_count = len(re.findall(r"sol-mon-tab-btn", ptools_src))
    assert tab_btn_count == 5, f"Expected 5 .sol-mon-tab-btn tabs in public/preservation-tools.js, got {tab_btn_count}"

    has_fixed_5 = (
        'assert live_dual["tabCount"] == 5, live_dual' in src
        and 'assert live_dual["hasSolYieldTab"], live_dual' in src
    )
    has_legacy_4 = 'assert live_dual["tabCount"] == 4, live_dual' in src

    if has_fixed_5:
        # Fixed suite: verify 10A–10H passed in live R86 run (or execute live now if R87 was invoked standalone)
        parsed = e2e_state.get("r86_parsed") if e2e_state else None
        source_mode = "verified_from_live_r86_run"
        if parsed is None:
            proc = subprocess.run(
                [PYTHON_EXE, e2e_path],
                cwd=REPO_ROOT,
                env={**os.environ, "TURGALIUM_E2E_PORT": str(PORT_E2E_POST4873)},
                capture_output=True,
                text=True,
                timeout=180,
            )
            if proc.returncode != 0:
                tail = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip().splitlines()[-10:]
                raise AssertionError(f"Standalone fixed E2E run failed (exit={proc.returncode}): {' | '.join(tail)}")
            parsed = json.loads(proc.stdout)
            source_mode = "verified_from_standalone_live_run"

        sec10 = parsed.get("solana_1click_intel_and_dual_rates", {})
        assert sec10.get("ok") is True, f"Section 10 did not report ok:true: {sec10}"
        required_sec10_flags = [
            "livePositionsDualApyAprAndDebtVerified",
            "bestRatesDualApyAprAndBorrowVerified",
            "marketRegimeAndRustWasmTelemetryVerified",
            "calibrateLiveEpochAndWeightsVerified",
            "oneClickStrategyExecuteVersionedTxVerified",
            "xssAndAllowlistBlocked",
            "zeroGamblingUiVerified",
        ]
        for flag in required_sec10_flags:
            assert sec10.get(flag) is True, f"Section 10 flag {flag} not True: {sec10}"

        return {
            "tabCountAssertionState": "fixed_to_5_with_hasSolYieldTab",
            "verificationMode": source_mode,
            "blocksPresent": expected_blocks,
            "preservationToolsTabBtnOccurrences": tab_btn_count,
            "sectionsPassedTotal": len(parsed),
            "post4873Blocks10ATo10HAllPassed": True,
            "section10Summary": sec10,
        }

    # Legacy unpatched fallback (older checkouts where line 4873 still asserts tabCount == 4)
    assert has_legacy_4, "tests/e2e-playwright.py has neither fixed `tabCount == 5` nor legacy `tabCount == 4` assertion!"

    git_info = subprocess.run(
        ["git", "show", "--stat", "--oneline", "a292d46"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=15,
    )
    a292d46_subject = (git_info.stdout or "").splitlines()[0] if git_info.returncode == 0 and git_info.stdout else "unavailable"

    t1 = "repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))"
    t2 = 'assert live_dual["tabCount"] == 4, live_dual'
    assert src.count(t1) == 1 and src.count(t2) == 1
    patched = src.replace(t1, f"repo_root = {REPO_ROOT!r}").replace(t2, 'assert live_dual["tabCount"] == 5, live_dual')

    tmp_fd, tmp_path = tempfile.mkstemp(prefix="turgalium_r87_e2e_", suffix=".py", dir="/tmp")
    try:
        with os.fdopen(tmp_fd, "w", encoding="utf-8") as fh:
            fh.write(patched)
        proc = subprocess.run(
            [PYTHON_EXE, tmp_path],
            cwd=REPO_ROOT,
            env={**os.environ, "TURGALIUM_E2E_PORT": str(PORT_E2E_POST4873)},
            capture_output=True,
            text=True,
            timeout=180,
        )
        if proc.returncode != 0:
            tail = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip().splitlines()[-10:]
            raise AssertionError(f"Post-4873 E2E runner failed (exit={proc.returncode}): {' | '.join(tail)}")
        parsed = json.loads(proc.stdout)
        sec10 = parsed.get("solana_1click_intel_and_dual_rates", {})
        assert sec10.get("ok") is True, f"Section 10 did not report ok:true: {sec10}"
        return {
            "tabCountAssertionState": "legacy_4_patched_in_tmp_fallback",
            "line4873RootCause": f"Stale assertion `tabCount == 4` vs actual 5 `.sol-mon-tab-btn` tabs (origin/main {a292d46_subject})",
            "blocksPresent": expected_blocks,
            "preservationToolsTabBtnOccurrences": tab_btn_count,
            "sectionsPassedTotal": len(parsed),
            "post4873Blocks10ATo10HAllPassed": True,
            "section10Summary": sec10,
        }
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def round_88_ui_readability_strict_14px() -> Dict[str, Any]:
    proc = subprocess.run(
        [
            PYTHON_EXE,
            os.path.join(REPO_ROOT, "tests", "ui-readability-audit.py"),
            "--strict-14px",
            "--port",
            str(PORT_READABILITY),
        ],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, f"ui-readability-audit failed (exit={proc.returncode}):\n{(proc.stderr or '')[-1500:]}"
    report = json.loads(proc.stdout)
    assert report.get("ok") is True and report.get("hardFailureCount") == 0, report
    checks = report.get("views", {}).get("portfolio_interactive", {}).get("checks", {})
    passed_checks = sum(1 for v in checks.values() if isinstance(v, dict) and v.get("ok"))
    assert passed_checks == 10 and len(checks) == 10, f"Expected 10/10 interactive checks, got {passed_checks}/{len(checks)}"
    return {
        "hardFailureCount": report["hardFailureCount"],
        "interactiveChecks": f"{passed_checks}/{len(checks)}",
        "consoleErrors": len(report.get("consoleErrors", [])),
        "pageErrors": len(report.get("pageErrors", [])),
        "http5xx": len(report.get("http5xx", [])),
    }


def round_89_typecheck_and_core_mc_tests() -> Dict[str, Any]:
    tc = subprocess.run(
        ["npm", "run", "typecheck"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=90,
    )
    assert tc.returncode == 0, f"npm run typecheck failed:\n{tc.stdout}\n{tc.stderr}"

    ut = subprocess.run(
        ["npx", "tsx", "--test", "tests/portfolio-monte-carlo-core.test.ts"],
        cwd=REPO_ROOT,
        env={**os.environ, "REQUIRE_PORTFOLIO_MC": "1"},
        capture_output=True,
        text=True,
        timeout=90,
    )
    assert ut.returncode == 0, f"portfolio-monte-carlo-core.test.ts failed:\n{ut.stdout}\n{ut.stderr}"
    pass_match = re.search(r"pass\s+(\d+)", ut.stdout)
    fail_match = re.search(r"fail\s+(\d+)", ut.stdout)
    passed = int(pass_match.group(1)) if pass_match else 0
    failed = int(fail_match.group(1)) if fail_match else -1
    assert passed >= 8 and failed == 0, f"Unexpected core MC test counts: passed={passed}, failed={failed}"
    return {"typecheckOk": True, "coreMcTestsPassed": passed, "coreMcTestsFailed": failed}


def round_90_sw_and_static_assets(port: int) -> Dict[str, Any]:
    expected_assets = [
        ("/sw.js", "application/javascript"),
        ("/portfolio-monte-carlo-ui.js", "application/javascript"),
        ("/portfolio-monte-carlo.css", "text/css"),
        ("/styles.css", "text/css"),
        ("/preservation.css", "text/css"),
        ("/turgalium-svg.js", "application/javascript"),
        ("/app.js", "application/javascript"),
        ("/preservation-tools.js", "application/javascript"),
        ("/manifest.webmanifest", "application/manifest+json"),
        ("/vendor/gsap.js", "application/javascript"),
        ("/vendor/solana-web3.js", "application/javascript"),
        ("/vendor/coinbase-sdk.js", "application/javascript"),
        ("/vendor/walletconnect-sdk.js", "application/javascript"),
    ]
    checked = {}
    for asset_path, expected_mime in expected_assets:
        st, hdrs, body = raw_http_request(port, "GET", asset_path)
        ct = hdrs.get("content-type", "")
        etag = hdrs.get("etag", "")
        assert st == 200, f"Asset {asset_path} returned {st}"
        assert expected_mime in ct, f"Asset {asset_path} MIME mismatch: expected {expected_mime}, got {ct}"
        assert len(body) > 100, f"Asset {asset_path} unexpectedly empty ({len(body)} bytes)"
        assert hdrs.get("x-content-type-options") == "nosniff", f"Missing nosniff on {asset_path}"
        assert etag, f"Missing ETag on {asset_path}"
        # Conditional ETag 304 check
        st304, _, _ = raw_http_request(port, "GET", asset_path, headers={"If-None-Match": etag})
        assert st304 == 304, f"Asset {asset_path} did not return 304 on matching ETag (got {st304})"
        checked[asset_path] = {"status": st, "mime": ct, "bytes": len(body), "etag304": True}

    # Verify public/sw.js never caches /api/* and defines shell/static caches cleanly
    sw_src = open(os.path.join(REPO_ROOT, "public", "sw.js"), "r", encoding="utf-8").read()
    assert "pathname.startsWith('/api/')" in sw_src and "isBypassPath" in sw_src, "SW missing /api/ bypass!"
    assert "request.method !== 'GET'" in sw_src, "SW missing non-GET bypass!"

    return {"assetsChecked": len(checked), "all200AndCorrectMimeAndEtag304": True, "swApiBypassVerified": True}


# =====================================================================
# ROUNDS 91–95: PRODUCTION COMPILED SERVER dist/ & LIFECYCLE SOAK
# =====================================================================


def round_91_prod_build_and_boot(prod_holder: Dict[str, Any]) -> Dict[str, Any]:
    build = subprocess.run(
        ["npm", "run", "build"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert build.returncode == 0, f"npm run build failed:\n{build.stdout}\n{build.stderr}"
    dist_entry = os.path.join(REPO_ROOT, "dist", "src", "server", "index.js")
    assert os.path.isfile(dist_entry), f"Compiled server missing: {dist_entry}"

    srv = ManagedServer(
        PORT_PROD,
        ["node", "dist/src/server/index.js"],
        extra_env={"TURGALIUM_ENABLE_POLLERS": "true"},
        label="prod-dist-server",
    ).start(timeout_s=20.0)
    prod_holder["srv"] = srv

    st_root, hdr_root, html_body = raw_http_request(PORT_PROD, "GET", "/")
    assert st_root == 200 and "text/html" in hdr_root.get("content-type", ""), (st_root, hdr_root)
    assert b"portfolio-monte-carlo-ui.js" in html_body, "Compiled server / HTML missing portfolio-monte-carlo-ui.js"

    st_js, hdr_js, _ = raw_http_request(PORT_PROD, "GET", "/portfolio-monte-carlo-ui.js")
    assert st_js == 200 and "application/javascript" in hdr_js.get("content-type", ""), (st_js, hdr_js)

    st_mc, _, mc_data = post_json(
        PORT_PROD,
        "/api/solana/portfolio-monte-carlo",
        {"principalUsd": 25000, "monthlyContributionUsd": 500, "horizonDays": 365, "targetReturnPct": 25, "paths": 1000, "seed": 424242},
    )
    assert st_mc == 200 and mc_data.get("ok") is True, (st_mc, mc_data)
    assert len(mc_data.get("portfolios", [])) == 6, "Expected 6 portfolios from compiled prod server"
    assert mc_data.get("bestRecommendation", {}).get("portfolioId"), "Missing bestRecommendation in prod build"

    return {
        "buildOk": True,
        "port": PORT_PROD,
        "html200": True,
        "staticAsset200": True,
        "mcPortfolios": len(mc_data["portfolios"]),
        "topPick": mc_data["bestRecommendation"]["portfolioName"],
    }


def round_92_prod_soak_100_requests(prod_holder: Dict[str, Any]) -> Dict[str, Any]:
    assert prod_holder.get("srv") is not None, "Prod server not running (R91 prerequisite)"
    rng = random.Random(20261215)
    regimes = ["all_weather", "bull", "sideways", "bear", "stress"]
    profiles = ["balanced", "preserve", "growth", "aggressive", "custom"]
    latencies_ms: List[float] = []
    ok_count = 0

    for i in range(100):
        w1 = rng.randint(0, 70)
        w2 = rng.randint(0, 100 - w1)
        w3 = rng.randint(0, 100 - w1 - w2)
        w4 = max(0, 100 - w1 - w2 - w3)
        payload = {
            "principalUsd": rng.choice([1000, 5000, 15000, 25000, 50000, 100000, 250000, 500000]),
            "monthlyContributionUsd": rng.choice([0, 100, 250, 500, 1000, 2500]),
            "horizonDays": rng.choice([90, 180, 365, 730, 1095]),
            "targetReturnPct": rng.randint(5, 120),
            "maxDrawdownTolerancePct": rng.randint(5, 40),
            "regimeFocus": rng.choice(regimes),
            "riskProfile": rng.choice(profiles),
            "paths": rng.choice([200, 500, 1000, 1500]),
            "customWeights": {
                "stable_yield": w1,
                "sol_staking": w2,
                "jlp_fees": w3,
                "sol_loop": w4,
            },
        }
        t0 = time.monotonic()
        st, _, data = post_json(PORT_PROD, "/api/solana/portfolio-monte-carlo", payload)
        dt_ms = (time.monotonic() - t0) * 1000.0
        latencies_ms.append(dt_ms)
        assert st == 200 and isinstance(data, dict) and data.get("ok") is True, f"Soak req #{i+1} failed: status={st}, body={str(data)[:200]}"
        assert len(data.get("portfolios", [])) == 6, f"Soak req #{i+1} missing portfolios"
        med = data["bestRecommendation"]["medianEndUsd"]
        assert isinstance(med, (int, float)) and math.isfinite(med) and med > 0, f"Invalid medianEndUsd on req #{i+1}: {med}"
        ok_count += 1

    sorted_lat = sorted(latencies_ms)
    p50 = round(sorted_lat[50], 1)
    p95 = round(sorted_lat[94], 1)
    max_ms = round(sorted_lat[-1], 1)
    first_20_avg = round(sum(latencies_ms[:20]) / 20.0, 1)
    last_20_avg = round(sum(latencies_ms[-20:]) / 20.0, 1)
    assert ok_count == 100
    assert max_ms < 2500.0, f"Latency spike >2.5s during soak: max={max_ms}ms"
    return {
        "requestsOk": f"{ok_count}/100",
        "p50Ms": p50,
        "p95Ms": p95,
        "maxMs": max_ms,
        "first20AvgMs": first_20_avg,
        "last20AvgMs": last_20_avg,
    }


def round_93_prod_browser_all_5_views(prod_holder: Dict[str, Any]) -> Dict[str, Any]:
    srv: Optional[ManagedServer] = prod_holder.get("srv")
    assert srv is not None, "Prod server not running (R91 prerequisite)"
    base_url = srv.base_url

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            http_404s: List[str] = []
            http_5xx: List[str] = []
            console_errors: List[str] = []
            page_errors: List[str] = []
            vendor_loaded: List[str] = []

            def on_response(r):
                if r.url.startswith(base_url):
                    if "/vendor/" in r.url and r.status == 200:
                        vendor_loaded.append(urllib.parse.urlparse(r.url).path)
                    if r.status == 404:
                        http_404s.append(f"404 {r.request.method} {r.url}")
                    elif r.status >= 500:
                        http_5xx.append(f"{r.status} {r.request.method} {r.url}")

            page.on("response", on_response)
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.goto(base_url, wait_until="networkidle")
            page.click("#navLaunchBtn")
            page.wait_for_selector("#appShell:not(.hidden)", timeout=10000)

            views_checked = []
            for view_name in ("scanner", "portfolio", "sol-yield", "activity", "ai"):
                page.click(f".app-tab[data-view='{view_name}']")
                page.wait_for_selector(f"#view-{view_name}.active", timeout=8000)
                if view_name == "portfolio":
                    wait_pmc_settled(page)
                elif view_name == "sol-yield":
                    page.wait_for_selector("#solYieldStandaloneHost > *", timeout=12000)
                else:
                    page.wait_for_timeout(250)
                views_checked.append(view_name)

            # Explicitly check all 4 vendor bundles load 200 OK from compiled prod server
            for vbundle in ("/vendor/gsap.js", "/vendor/solana-web3.js", "/vendor/coinbase-sdk.js", "/vendor/walletconnect-sdk.js"):
                st, _, _ = raw_http_request(PORT_PROD, "GET", vbundle)
                assert st == 200, f"Missing vendor bundle on prod server: {vbundle} (status={st})"

            assert not http_404s, f"HTTP 404s on production build: {http_404s}"
            assert not http_5xx, f"HTTP 5xx on production build: {http_5xx}"
            assert not console_errors, f"Console errors on production build: {console_errors}"
            assert not page_errors, f"Page errors on production build: {page_errors}"

            ctx.close()
            return {
                "viewsChecked": views_checked,
                "http404s": 0,
                "http5xx": 0,
                "consoleErrors": 0,
                "pageErrors": 0,
                "vendorBundlesVerified": 4,
            }
        finally:
            browser.close()


def round_94_prod_clean_sigterm(prod_holder: Dict[str, Any]) -> Dict[str, Any]:
    srv: Optional[ManagedServer] = prod_holder.get("srv")
    assert srv is not None and srv.proc is not None, "Prod server not running (R91 prerequisite)"

    t0 = time.monotonic()
    srv.proc.send_signal(signal.SIGTERM)
    try:
        rc = srv.proc.wait(timeout=3.0)
    except subprocess.TimeoutExpired:
        srv.proc.kill()
        srv.proc.wait(timeout=3.0)
        raise AssertionError("Production server did not exit within 3.0s on SIGTERM!")
    elapsed_s = round(time.monotonic() - t0, 3)
    logs = srv.read_logs()
    srv.proc = None
    if srv.log_fh:
        srv.log_fh.close()
        srv.log_fh = None
    prod_holder["srv"] = None

    assert rc == 0, f"Expected clean SIGTERM exit code 0, got {rc}. Logs:\n{logs[-800:]}"
    assert elapsed_s <= 3.0, f"SIGTERM shutdown took {elapsed_s}s > 3.0s"
    assert "shutdown_complete" in logs, f"Missing shutdown_complete log event:\n{logs[-800:]}"
    port_free = is_port_bindable(PORT_PROD)
    assert port_free, f"Port {PORT_PROD} was NOT immediately released after SIGTERM exit!"
    return {
        "exitCode": rc,
        "shutdownSeconds": elapsed_s,
        "shutdownCompleteLogged": True,
        "portImmediatelyReleased": port_free,
    }


def round_95_reload_and_multitab_isolation(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            tab1 = ctx.new_page()
            tab2 = ctx.new_page()
            errs: List[str] = []
            for pg in (tab1, tab2):
                pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
                pg.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            tab1.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            tab2.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            wait_pmc_settled(tab1)
            wait_pmc_settled(tab2)

            tab1.click("#pmcStudio .analysis-toggle")
            tab2.click("#pmcStudio .analysis-toggle")

            # Mutate Tab 1 independently: Protect Cash, $15,000, Steady Dollar Vaults
            tab1.click("[data-preset='protect_cash']")
            wait_pmc_settled(tab1)
            tab1.fill("#pmcPrincipalInput", "15000")
            tab1.dispatch_event("#pmcPrincipalInput", "blur")
            wait_pmc_settled(tab1)
            tab1.click("[data-portfolio-id='safe_vaults']")
            tab1.wait_for_timeout(120)

            # Mutate Tab 2 independently: Build Wealth, $200,000, Bull Market
            tab2.click("[data-preset='build_wealth']")
            wait_pmc_settled(tab2)
            tab2.fill("#pmcPrincipalInput", "200000")
            tab2.dispatch_event("#pmcPrincipalInput", "blur")
            wait_pmc_settled(tab2)
            tab2.click("[data-regime='bull']")
            wait_pmc_settled(tab2)

            # Verify ZERO cross-tab interference
            t1_state = tab1.evaluate(
                """() => ({
                  principal: document.getElementById('pmcPrincipalInput')?.value,
                  horizon: document.querySelector('[data-horizon].is-active')?.dataset?.horizon,
                  regime: document.querySelector('[data-regime].is-active')?.dataset?.regime,
                  selectedPort: document.getElementById('pmcChartPortfolioSelect')?.value,
                })"""
            )
            t2_state = tab2.evaluate(
                """() => ({
                  principal: document.getElementById('pmcPrincipalInput')?.value,
                  horizon: document.querySelector('[data-horizon].is-active')?.dataset?.horizon,
                  regime: document.querySelector('[data-regime].is-active')?.dataset?.regime,
                  selectedPort: document.getElementById('pmcChartPortfolioSelect')?.value,
                })"""
            )
            assert t1_state["principal"] == "15000" and t1_state["horizon"] == "365" and t1_state["regime"] == "all_weather" and t1_state["selectedPort"] == "safe_vaults", t1_state
            assert t2_state["principal"] == "200000" and t2_state["horizon"] == "1095" and t2_state["regime"] == "bull", t2_state

            # Fresh reload of Tab 1
            tab1.reload(wait_until="domcontentloaded")
            wait_pmc_settled(tab1)
            t1_reloaded = tab1.evaluate(
                """() => ({
                  principal: document.getElementById('pmcPrincipalInput')?.value,
                  heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                })"""
            )
            assert t1_reloaded["principal"] == "25000" and t1_reloaded["heroName"], t1_reloaded
            # Tab 2 remains untouched after Tab 1 reload
            assert tab2.locator("#pmcPrincipalInput").input_value() == "200000"
            assert not errs, f"Multi-tab errors: {errs}"

            ctx.close()
            return {"tab1BeforeReload": t1_state, "tab2": t2_state, "tab1AfterReload": t1_reloaded}
        finally:
            browser.close()


# =====================================================================
# ROUNDS 96–100: 5 END-TO-END HUMAN PERSONA CHAOS JOURNEYS
# =====================================================================


def round_96_persona_cautious_saver(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            errs: List[str] = []
            page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            page.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            # Landing -> Portfolio Simulator
            page.goto(base_url, wait_until="networkidle")
            page.click("#siteMenuBtn")
            page.locator("header.site-nav [data-open-app='portfolio']").click()
            page.wait_for_selector("#view-portfolio.active", timeout=8000)
            wait_pmc_settled(page)

            page.click("#pmcStudio .analysis-toggle")
            # Protect Cash -> $50k, $1,000/mo, 2 Yr, +12% goal, 8% drop limit
            mc_posts: List[float] = []
            page.on(
                "request",
                lambda r: mc_posts.append(time.monotonic())
                if "/api/solana/portfolio-monte-carlo" in r.url and r.method == "POST"
                else None,
            )
            page.click("[data-preset='protect_cash']")
            wait_pmc_settled(page)
            page.fill("#pmcPrincipalInput", "50000")
            page.fill("#pmcMonthlyInput", "1000")
            page.click("[data-horizon='730']")
            page.fill("#pmcTargetInput", "12")
            page.fill("#pmcDrawdownInput", "8")
            # Wait well past 180ms debounce + simulation settle (like a real user reading results before clicking)
            page.wait_for_timeout(800)
            wait_pmc_settled(page)

            # Inspect Steady Dollar Vaults -> note: clicking off #pmcDrawdownInput triggers native blur!
            posts_before_inspect = len(mc_posts)
            page.click("[data-portfolio-id='safe_vaults']")
            page.wait_for_timeout(100)

            # Open Math Details (real user flow: inspect card then expand Math Details)
            page.locator("details.pmc-math-details summary").scroll_into_view_if_needed()
            page.click("details.pmc-math-details summary")
            open_immediately = page.evaluate("() => Boolean(document.querySelector('details.pmc-math-details')?.open)")
            page.wait_for_timeout(500)
            wait_pmc_settled(page)
            posts_after_inspect = len(mc_posts)

            summary = page.evaluate(
                """() => {
                  const det = document.querySelector('details.pmc-math-details');
                  return {
                    heroName: document.getElementById('pmcHeroPortfolioName')?.textContent?.trim() || '',
                    fanTitle: document.querySelector('#pmcFanCard .pmc-chart-title')?.textContent?.trim() || '',
                    selectedVal: document.getElementById('pmcChartPortfolioSelect')?.value || '',
                    mathOpen: Boolean(det?.open),
                    mathItems: det ? det.querySelectorAll('.pmc-math-item').length : 0,
                    mathText: det?.innerText || '',
                    overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
                  };
                }"""
            )
            summary["openImmediately"] = open_immediately
            summary["redundantPostsOnUnchangedBlur"] = posts_after_inspect - posts_before_inspect
            assert summary["selectedVal"] == "safe_vaults", summary
            assert "Steady Dollar Vaults" in summary["fanTitle"], summary
            assert summary["mathOpen"] and summary["mathItems"] >= 10, (
                f"Math Details drawer snapped shut! openImmediately={open_immediately}, "
                f"mathOpenAfter500ms={summary['mathOpen']}, redundantPostsOnUnchangedBlur={summary['redundantPostsOnUnchangedBlur']} "
                f"(buildNumberSliderControl blur fires duplicate simulation & renderHeroSpotlight wipes <details>)"
            )
            assert "Goal Target" in summary["mathText"] and "PRNG Seed" in summary["mathText"], summary
            assert summary["overflowPx"] == 0, summary
            assert not errs, f"Persona 1 errors: {errs}"

            ctx.close()
            return {
                "heroName": summary["heroName"],
                "fanTitle": summary["fanTitle"],
                "mathItems": summary["mathItems"],
                "overflowPx": summary["overflowPx"],
            }
        finally:
            browser.close()


def round_97_persona_whale_yield_optimizer(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            errs: List[str] = []
            page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            page.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            wait_pmc_settled(page)

            page.click("#pmcStudio .analysis-toggle")
            # $250k, $0/mo, 1 Yr, +35% goal, 25% drop limit -> Bull Market
            page.fill("#pmcPrincipalInput", "250000")
            page.dispatch_event("#pmcPrincipalInput", "blur")
            page.fill("#pmcMonthlyInput", "0")
            page.dispatch_event("#pmcMonthlyInput", "blur")
            page.click("[data-horizon='365']")
            page.fill("#pmcTargetInput", "35")
            page.dispatch_event("#pmcTargetInput", "blur")
            page.fill("#pmcDrawdownInput", "25")
            page.dispatch_event("#pmcDrawdownInput", "blur")
            page.click("[data-regime='bull']")
            page.wait_for_timeout(300)
            wait_pmc_settled(page)

            # Click "Try This Change" lever
            lever_count = page.locator(".pmc-lever-btn").count()
            assert lever_count >= 1, "Expected at least 1 winning lever for Whale persona"
            page.locator(".pmc-lever-btn").first.click()
            wait_pmc_settled(page)
            applied_visible = page.locator("#pmcAppliedBanner:not(.hidden)").count() == 1
            assert applied_visible, "Applied lever banner did not appear after clicking Try This Change"

            # Compare Smart Kelly Growth vs JLP Fee Harvester
            page.click("[data-portfolio-id='kelly_growth_loops']")
            page.wait_for_timeout(120)
            kelly_title = page.locator("#pmcFanCard .pmc-chart-title").text_content() or ""
            assert "Smart Kelly Growth" in kelly_title, kelly_title

            page.click("[data-portfolio-id='jlp_fee_harvester']")
            page.wait_for_timeout(120)
            jlp_title = page.locator("#pmcFanCard .pmc-chart-title").text_content() or ""
            assert "JLP Fee Harvester" in jlp_title, jlp_title

            # Hover fan chart & verify tooltip + readout
            fan_slider = page.locator("#pmcFanChartSvg rect[role='slider']")
            fan_slider.scroll_into_view_if_needed()
            fbox = fan_slider.bounding_box()
            assert fbox is not None, "Fan chart hit rect missing bounding box"
            page.mouse.move(fbox["x"] + fbox["width"] * 0.45, fbox["y"] + fbox["height"] * 0.5)
            page.wait_for_timeout(150)
            fan_tip_visible = page.locator("#pmcFanTooltip.is-visible").count() == 1
            assert fan_tip_visible, "Fan chart tooltip did not appear on hover"

            # Hover histogram bar & verify tooltip + summary update
            hist_bar = page.locator("#pmcHistogramSvg rect[role='button']").nth(4)
            hist_bar.scroll_into_view_if_needed()
            hbox = hist_bar.bounding_box()
            assert hbox is not None, "Histogram bar missing bounding box"
            page.mouse.move(hbox["x"] + hbox["width"] / 2, hbox["y"] + hbox["height"] / 2)
            page.wait_for_timeout(150)
            hist_tip_visible = page.locator("#pmcHistTooltip.is-visible").count() == 1
            hist_summary = page.locator("#pmcHistSummary").text_content() or ""
            assert hist_tip_visible and "simulations" in hist_summary, (hist_tip_visible, hist_summary)
            assert not errs, f"Persona 2 errors: {errs}"

            ctx.close()
            return {
                "leversCount": lever_count,
                "leverAppliedBanner": applied_visible,
                "kellyTitle": kelly_title,
                "jlpTitle": jlp_title,
                "fanTooltipHover": fan_tip_visible,
                "histTooltipHover": hist_tip_visible,
            }
        finally:
            browser.close()


def round_98_persona_crash_skeptic(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            errs: List[str] = []
            page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            page.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            wait_pmc_settled(page)

            page.click("#pmcStudio .analysis-toggle")
            # Stress Test Crash preset
            page.click("[data-preset='stress_test']")
            wait_pmc_settled(page)

            # Click through all 5 regime matrix cells (1 cell per regime column in row 1)
            regimes_visited = []
            for col_idx in range(5):
                cell_btn = page.locator("#pmcScenarioMatrix tbody tr").first.locator("td").nth(col_idx + 1).locator("button.pmc-matrix-cell-btn")
                cell_btn.scroll_into_view_if_needed()
                cell_btn.click()
                page.wait_for_timeout(150)
                wait_pmc_settled(page)
                active_reg = page.locator("[data-regime].is-active").get_attribute("data-regime")
                regimes_visited.append(active_reg)
            assert len(set(regimes_visited)) == 5, f"Did not cycle through all 5 regimes: {regimes_visited}"

            # Switch back to stress regime for crash drawdown safety verification
            page.click("[data-regime='stress']")
            wait_pmc_settled(page)

            # Build custom 60% USD / 20% SOL / 20% JLP / 0% Loop mix via real slider inputs:
            # First set sol_loop=0 -> (41, 29, 30, 0), then set stable_yield=60 -> exact (60, 20, 20, 0)!
            page.evaluate(
                """() => {
                  const setSlider = (id, val) => {
                    const el = document.getElementById(id);
                    el.value = String(val);
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                  };
                  setSlider('pmcMixSlider_sol_loop', 0);
                  setSlider('pmcMixSlider_stable_yield', 60);
                }"""
            )
            page.wait_for_timeout(120)
            weights_readout = page.evaluate(
                """() => ({
                  stable: document.getElementById('pmcMixSlider_stable_yield')?.value,
                  sol: document.getElementById('pmcMixSlider_sol_staking')?.value,
                  jlp: document.getElementById('pmcMixSlider_jlp_fees')?.value,
                  loop: document.getElementById('pmcMixSlider_sol_loop')?.value,
                  total: document.querySelector('.pmc-custom-total')?.textContent?.trim(),
                })"""
            )
            assert weights_readout["stable"] == "60" and weights_readout["sol"] == "20" and weights_readout["jlp"] == "20" and weights_readout["loop"] == "0", weights_readout

            # Click Simulate My Mix
            page.click("#pmcSimulateCustomBtn")
            wait_pmc_settled(page)

            drawdown_cmp = page.evaluate(
                """() => {
                  const parseDrop = (sel) => {
                    const card = document.querySelector(sel);
                    const mids = card ? Array.from(card.querySelectorAll('.pmc-stat-mid')).map(x => x.textContent.trim()) : [];
                    const dropTxt = mids[mids.length - 1] || '0%';
                    return Math.abs(parseFloat(dropTxt.replace('%', '')) || 0);
                  };
                  return {
                    selectedPort: document.getElementById('pmcChartPortfolioSelect')?.value,
                    fanTitle: document.querySelector('#pmcFanCard .pmc-chart-title')?.textContent?.trim() || '',
                    customDropPct: parseDrop('[data-portfolio-id="custom"]'),
                    kellyDropPct: parseDrop('[data-portfolio-id="kelly_growth_loops"]'),
                  };
                }"""
            )
            assert drawdown_cmp["selectedPort"] == "custom" and "Custom" in drawdown_cmp["fanTitle"], drawdown_cmp
            assert drawdown_cmp["customDropPct"] < drawdown_cmp["kellyDropPct"], (
                f"Expected 60% USD / 0% Loop mix drawdown ({drawdown_cmp['customDropPct']}%) < Kelly ({drawdown_cmp['kellyDropPct']}%)"
            )
            assert not errs, f"Persona 3 errors: {errs}"

            ctx.close()
            return {
                "regimesVisited": regimes_visited,
                "customWeights": weights_readout,
                "drawdownSafety": drawdown_cmp,
            }
        finally:
            browser.close()


def round_99_persona_mobile_commuter(base_url: str) -> Dict[str, Any]:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 390, "height": 844})
            page = ctx.new_page()
            errs: List[str] = []
            page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            page.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
            wait_pmc_settled(page)

            page.click("#pmcStudio .analysis-toggle")
            # Tap 2x2 preset
            page.click("[data-preset='protect_cash']")
            wait_pmc_settled(page)

            # Change horizon
            page.click("[data-horizon='730']")
            page.wait_for_timeout(200)
            wait_pmc_settled(page)

            # Scroll to comparison cards & tap one
            card = page.locator("[data-portfolio-id='jlp_fee_harvester']")
            card.scroll_into_view_if_needed()
            card.click()
            page.wait_for_timeout(150)
            audit_port_1 = page.evaluate(DOM_READABILITY_JS)
            assert audit_port_1["overflowPx"] == 0, f"Mobile Portfolio overflow: {audit_port_1}"
            assert audit_port_1["under14Count"] == 0, f"Mobile Portfolio <14px text: {audit_port_1['under14']}"

            # Switch tab to SOL Yield
            page.click("#appTabSolYield")
            page.wait_for_selector("#view-sol-yield.active", timeout=8000)
            cta = page.locator("[data-jump-view='portfolio'][data-jump-source='sol-yield']")
            cta.wait_for(state="visible", timeout=15000)
            audit_sol_yield = page.evaluate(DOM_READABILITY_JS)
            assert audit_sol_yield["overflowPx"] == 0, f"Mobile SOL Yield overflow: {audit_sol_yield}"
            assert audit_sol_yield["under14Count"] == 0, f"Mobile SOL Yield <14px text: {audit_sol_yield['under14']}"

            # Tap Open Portfolio Simulator CTA -> returns to Portfolio Simulator
            cta.scroll_into_view_if_needed()
            cta.click()
            page.wait_for_selector("#view-portfolio.active", timeout=8000)
            wait_pmc_settled(page)
            audit_port_2 = page.evaluate(DOM_READABILITY_JS)
            assert audit_port_2["overflowPx"] == 0, f"Mobile Portfolio post-CTA overflow: {audit_port_2}"
            assert audit_port_2["under14Count"] == 0, f"Mobile Portfolio post-CTA <14px text: {audit_port_2['under14']}"
            assert not errs, f"Persona 4 errors: {errs}"

            ctx.close()
            return {
                "portfolioMobileOverflow": audit_port_1["overflowPx"],
                "portfolioMobileMinPx": audit_port_1["minFontPx"],
                "solYieldMobileOverflow": audit_sol_yield["overflowPx"],
                "solYieldMobileMinPx": audit_sol_yield["minFontPx"],
                "ctaJumpBackOk": True,
                "postJumpOverflow": audit_port_2["overflowPx"],
            }
        finally:
            browser.close()


def round_100_persona_power_pro_trader(base_url: str, port: int) -> Dict[str, Any]:
    # Pre-fetch deterministic veteran scan & hydrate fixtures from local server so scan step never flakes on upstream RPCs
    st_scan, _, vet_scan = post_json(port, "/api/scan", {"presetId": "veteran_defi"})
    assert st_scan == 200 and isinstance(vet_scan, dict) and vet_scan.get("assets"), "Failed to get veteran_defi preset"
    st_hyd, _, vet_hydrate = post_json(
        port,
        "/api/workspace/hydrate",
        {"presetId": "veteran_defi", "includePreservation": False},
    )
    assert (
        st_hyd == 200
        and isinstance(vet_hydrate, dict)
        and isinstance(vet_hydrate.get("scan"), dict)
        and isinstance(vet_hydrate.get("plan"), dict)
    ), "Failed to get veteran_defi hydrate preset"
    vet_hydrate["cached"] = False
    vet_hydrate["cacheStatus"] = "miss"
    vet_hydrate["stale"] = False

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            errs: List[str] = []
            page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            page.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)

            # Deterministic scan & hydrate routes for scanned address to avoid external RPC flakiness while testing real UI flow
            page.route(
                "**/api/workspace/hydrate",
                lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(vet_hydrate)),
            )
            page.route(
                "**/api/scan",
                lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(vet_scan)),
            )

            # Open app -> Lite to Pro
            page.goto(base_url, wait_until="networkidle")
            page.click("#navLaunchBtn")
            page.wait_for_selector("#appShell:not(.hidden)", timeout=8000)

            page.click("[data-ui-mode='pro']")
            page.wait_for_function("() => document.documentElement.dataset.uiMode === 'pro'", timeout=5000)

            # Scan address
            page.fill("#appEvmInput", VITALIK_EVM)
            page.click("#appScanBtn")
            page.wait_for_selector("#assetListBody .asset-row", timeout=10000)
            scanned_rows = page.locator("#assetListBody .asset-row").count()
            assert scanned_rows > 0, "No scanned asset rows rendered"

            # Switch to SOL Yield -> toggle Compare All 10 -> expand scorecard <details>
            page.click("#appTabSolYield")
            page.wait_for_selector("#view-sol-yield.active", timeout=8000)
            page.wait_for_selector(".yield-summary")
            page.click("#solYieldStandaloneHost .analysis-toggle")
            toggle_btn = page.locator("#solLoopToggleAllBtn")
            toggle_btn.wait_for(state="visible", timeout=15000)
            before_toggle_txt = (toggle_btn.text_content() or "").strip()
            assert "Compare All" in before_toggle_txt, f"Unexpected toggle button text: {before_toggle_txt!r}"
            toggle_btn.click()
            page.wait_for_timeout(200)
            after_toggle_txt = (page.locator("#solLoopToggleAllBtn").text_content() or "").strip()
            assert "Top " in after_toggle_txt and "Only" in after_toggle_txt, f"Compare All toggle did not update: {after_toggle_txt!r}"

            scorecard_summary = page.locator("#solYieldScorecardCard details summary")
            scorecard_summary.wait_for(state="visible", timeout=10000)
            scorecard_summary.scroll_into_view_if_needed()
            scorecard_summary.click()
            page.wait_for_timeout(150)
            scorecard_open = page.evaluate(
                "() => Boolean(document.querySelector('#solYieldScorecardCard details')?.open)"
            )
            assert scorecard_open, "Scorecard <details> did not expand"

            # Jump to Portfolio Simulator -> test 5,000 runs
            jump_cta = page.locator("[data-jump-view='portfolio'][data-jump-source='sol-yield']")
            jump_cta.scroll_into_view_if_needed()
            jump_cta.click()
            page.wait_for_selector("#view-portfolio.active", timeout=8000)
            wait_pmc_settled(page)
            assert page.locator("#pmcPeriod").is_visible()
            page.click("#pmcStudio .analysis-toggle")
            page.click("[data-paths='5000']")
            page.wait_for_function(
                "() => (document.getElementById('pmcStatusPill')?.textContent || '').includes('5,000 paths simulated')",
                timeout=15000,
            )
            status_5k = (page.locator("#pmcStatusPill").text_content() or "").strip()

            # Switch to Activity & AI -> return to Scanner Lite
            page.click(".app-tab[data-view='activity']")
            page.wait_for_selector("#view-activity.active", timeout=5000)
            page.click(".app-tab[data-view='ai']")
            page.wait_for_selector("#view-ai.active", timeout=5000)
            page.click(".app-tab[data-view='scanner']")
            page.wait_for_selector("#view-scanner.active", timeout=5000)
            page.click("[data-ui-mode='lite']")
            page.wait_for_function("() => document.documentElement.dataset.uiMode === 'lite'", timeout=5000)

            assert not errs, f"Persona 5 errors: {errs}"
            ctx.close()
            return {
                "scannedRows": scanned_rows,
                "compareAllToggle": f"{before_toggle_txt} -> {after_toggle_txt}",
                "scorecardDetailsExpanded": scorecard_open,
                "runs5000Status": status_5k,
                "returnedToScannerLite": True,
            }
        finally:
            browser.close()


# =====================================================================
# HARNESS RUNNER
# =====================================================================


@dataclass
class RoundResult:
    round_id: str
    name: str
    status: str
    duration_ms: float
    details: Any = None
    error: Optional[str] = None


def execute_round(
    round_id: str,
    name: str,
    fn: Callable[[], Dict[str, Any]],
    selected: Optional[set],
    results: List[RoundResult],
) -> None:
    if selected is not None and round_id not in selected:
        return
    t0 = time.monotonic()
    sys.stderr.write(f"▶ Running {round_id}: {name} ... ")
    sys.stderr.flush()
    try:
        details = fn()
        dt = round((time.monotonic() - t0) * 1000.0, 1)
        results.append(RoundResult(round_id, name, "PASS", dt, details=details))
        sys.stderr.write(f"PASS ({dt} ms)\n")
    except Exception as exc:
        dt = round((time.monotonic() - t0) * 1000.0, 1)
        results.append(RoundResult(round_id, name, "FAIL", dt, error=f"{type(exc).__name__}: {exc}"))
        sys.stderr.write(f"FAIL ({dt} ms) -> {exc}\n")
    sys.stderr.flush()


def main() -> int:
    parser = argparse.ArgumentParser(description="Turgalium Rounds 76-100 Security, Fault-Tolerance & E2E Suite")
    parser.add_argument("--rounds", default="", help="Comma-separated subset, e.g. R76,R77,R84")
    args = parser.parse_args()

    selected: Optional[set] = None
    if args.rounds.strip():
        selected = {x.strip().upper() for x in args.rounds.split(",") if x.strip()}

    results: List[RoundResult] = []
    sec_srv: Optional[ManagedServer] = None
    static_srv: Optional[ManagedServer] = None
    persona_srv: Optional[ManagedServer] = None
    prod_holder: Dict[str, Any] = {"srv": None}

    def need_any(*rids: str) -> bool:
        return selected is None or any(r in selected for r in rids)

    try:
        # Ensure compiled dist/ exists before starting servers for R76-85
        if need_any("R76", "R77", "R78", "R79", "R80", "R81", "R82", "R83", "R84", "R85"):
            dist_entry = os.path.join(REPO_ROOT, "dist", "src", "server", "index.js")
            if not os.path.isfile(dist_entry):
                subprocess.run(["npm", "run", "build"], cwd=REPO_ROOT, check=True, capture_output=True)
            sec_srv = ManagedServer(
                PORT_SEC,
                ["node", "dist/src/server/index.js"],
                extra_env={"TURGALIUM_RATE_LIMIT_MAX": "1000", "TURGALIUM_ENABLE_POLLERS": "false"},
                label="sec-fault-server",
            ).start()

            execute_round("R76", "XSS Injection: Scanner/Dest Inputs & URL Query/Hash", lambda: round_76_xss_inputs_and_urls(sec_srv.base_url), selected, results)
            execute_round("R77", "XSS & Control-Char Injection via MC API Interception", lambda: round_77_xss_api_response_interception(sec_srv.base_url, PORT_SEC), selected, results)
            execute_round("R78", "HTTP Security Headers, Methods & Path Traversal", lambda: round_78_security_headers_and_traversal(PORT_SEC), selected, results)
            execute_round("R79", "Oversized & Deeply Nested JSON POST Torture", lambda: round_79_oversized_and_deep_json(PORT_SEC), selected, results)
            execute_round("R80", "Static & DOM Hygiene + Zero Stack/Header Leaks", lambda: round_80_static_and_dom_hygiene(sec_srv.base_url, PORT_SEC), selected, results)

            execute_round("R81", "Fault Injection: HTTP 500 Banner + Retry Recovery", lambda: round_81_http_500_and_retry(sec_srv.base_url), selected, results)
            execute_round("R82", "Fault Injection: Network Abort/Offline + Retry", lambda: round_82_network_abort_and_retry(sec_srv.base_url), selected, results)
            execute_round("R83", "Fault Injection: Malformed & Missing-Fields JSON", lambda: round_83_malformed_and_missing_fields_json(sec_srv.base_url), selected, results)
            execute_round("R84", "Fault Injection: Out-of-Order Delayed Responses", lambda: round_84_out_of_order_responses(sec_srv.base_url, PORT_SEC), selected, results)
            execute_round("R85", "Slow-Loading State (600ms) & Layout Stability", lambda: round_85_slow_loading_state(sec_srv.base_url), selected, results)

            sec_srv.stop()
            sec_srv = None

        # Rounds 86-89: Full Existing E2E, Audit, Typecheck & Core Unit Tests
        e2e_state: Dict[str, Any] = {}
        execute_round("R86", "Existing tests/e2e-playwright.py Unmodified Audit", lambda: round_86_existing_e2e_unmodified(e2e_state), selected, results)
        execute_round("R87", "Post-Line-4873 E2E Blocks (10A-10H) Audit", lambda: round_87_e2e_past_line_4873(e2e_state), selected, results)
        execute_round("R88", "UI Readability Audit (--strict-14px, 10/10 Checks)", round_88_ui_readability_strict_14px, selected, results)
        execute_round("R89", "Typecheck + Core Portfolio Monte Carlo Unit Tests", round_89_typecheck_and_core_mc_tests, selected, results)

        # Round 90: SW & Static Asset MIME / ETag Cache Check
        if need_any("R90", "R95"):
            static_srv = ManagedServer(
                PORT_STATIC_TABS,
                ["node", "dist/src/server/index.js"],
                extra_env={"TURGALIUM_RATE_LIMIT_MAX": "1000", "TURGALIUM_ENABLE_POLLERS": "false"},
                label="static-multitab-server",
            ).start()
            execute_round("R90", "Service Worker & Static Asset MIME / ETag Check", lambda: round_90_sw_and_static_assets(PORT_STATIC_TABS), selected, results)

        # Rounds 91-94: Production Compiled Server dist/ & Lifecycle Soak (Dedicated Port 4545)
        if need_any("R91", "R92", "R93", "R94"):
            execute_round("R91", "Production Build & Compiled Server Boot (Port 4545)", lambda: round_91_prod_build_and_boot(prod_holder), selected, results)
            execute_round("R92", "Production Server 100-Request Randomized MC Soak", lambda: round_92_prod_soak_100_requests(prod_holder), selected, results)
            execute_round("R93", "Production Browser Load Across All 5 Views", lambda: round_93_prod_browser_all_5_views(prod_holder), selected, results)
            execute_round("R94", "Production Clean SIGTERM Shutdown (<3s) & Port Release", lambda: round_94_prod_clean_sigterm(prod_holder), selected, results)

        # Round 95: Fresh Reload + Multi-Tab Persistence Isolation
        if need_any("R95"):
            assert static_srv is not None
            execute_round("R95", "Fresh Reload & 2-Tab Portfolio Isolation", lambda: round_95_reload_and_multitab_isolation(static_srv.base_url), selected, results)

        if static_srv is not None:
            static_srv.stop()
            static_srv = None

        # Rounds 96-100: 5 End-to-End Human Persona Chaos Journeys
        if need_any("R96", "R97", "R98", "R99", "R100"):
            persona_srv = ManagedServer(
                PORT_PERSONAS,
                ["node", "dist/src/server/index.js"],
                extra_env={"TURGALIUM_RATE_LIMIT_MAX": "1000", "TURGALIUM_ENABLE_POLLERS": "false"},
                label="persona-e2e-server",
            ).start()
            execute_round("R96", "Persona 1: Cautious Saver E2E Journey", lambda: round_96_persona_cautious_saver(persona_srv.base_url), selected, results)
            execute_round("R97", "Persona 2: Whale Yield Optimizer E2E Journey", lambda: round_97_persona_whale_yield_optimizer(persona_srv.base_url), selected, results)
            execute_round("R98", "Persona 3: Crash-Tested Skeptic E2E Journey", lambda: round_98_persona_crash_skeptic(persona_srv.base_url), selected, results)
            execute_round("R99", "Persona 4: Mobile Commuter (390x844) E2E Journey", lambda: round_99_persona_mobile_commuter(persona_srv.base_url), selected, results)
            execute_round("R100", "Persona 5: Power Pro Trader E2E Journey", lambda: round_100_persona_power_pro_trader(persona_srv.base_url, PORT_PERSONAS), selected, results)
            persona_srv.stop()
            persona_srv = None
    finally:
        # ALWAYS clean up all temp servers cleanly
        for srv in (sec_srv, static_srv, persona_srv, prod_holder.get("srv")):
            if srv is not None:
                try:
                    srv.stop()
                except Exception:
                    pass

    passed = sum(1 for r in results if r.status == "PASS")
    failed = sum(1 for r in results if r.status == "FAIL")

    summary = {
        "suite": "turgalium-rounds-76-100-e2e-security",
        "totalRounds": len(results),
        "passed": passed,
        "failed": failed,
        "rounds": [
            {
                "id": r.round_id,
                "name": r.name,
                "status": r.status,
                "durationMs": r.duration_ms,
                "details": r.details,
                "error": r.error,
            }
            for r in results
        ],
    }

    sys.stderr.write("\n================ ROUNDS 76–100 SCORECARD ================\n")
    for r in results:
        mark = "PASS" if r.status == "PASS" else "FAIL"
        line = f"  {r.round_id} [{mark}] ({r.duration_ms:7.1f} ms) {r.name}"
        if r.error:
            line += f"\n       -> {r.error}"
        sys.stderr.write(line + "\n")
    sys.stderr.write(f"================ TOTAL: {passed}/{len(results)} PASS, {failed} FAIL ================\n")

    print(json.dumps(summary, indent=2))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
