#!/usr/bin/env python3
"""
Turgalium Multi-Viewport, Cross-Tab, Accessibility & Visual QA Suite (Rounds 51-75 of 100).

Executes 25 real Playwright browser QA rounds covering:
  - R51-R57: 7-Viewport Full-App Responsive Matrix (320px .. 1920px, 0px overflow, >=14px HTML / >=13px SVG, zero overlap)
  - R58-R62: Cross-View Navigation, Deep Links, History & Balance Handoff
  - R63-R67: SOL Yield Desk, Collapsible Disclosures, 7 Chain Families, Lite<->Pro Mode, Wallet Tools & Empty States
  - R68-R72: WCAG AA Color Contrast, Keyboard Tab Focus, Semantic ARIA/Duplicate IDs, Asset Hygiene, Reduced Motion & 1.25x Zoom
  - R73-R75: Visual Screenshot Capture & Verification (320px, 1280x720, Expanded Math/Matrix/Goals, Expanded SOL Yield)

Usage:
  /opt/homebrew/bin/python3.14 tests/rounds-crossview-ux-25.py
  /opt/homebrew/bin/python3.14 tests/rounds-crossview-ux-25.py --port 4533 --screenshot-dir /path/to/dir
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

try:
    from playwright.sync_api import Browser, BrowserContext, Page, sync_playwright
except ModuleNotFoundError:
    sys.stderr.write(
        f"ERROR: Python 'playwright' package not found in {sys.executable}.\n"
        "Run with /opt/homebrew/bin/python3.14 or /usr/bin/python3.\n"
    )
    sys.exit(2)


DEFAULT_PORT = int(os.environ.get("TURGALIUM_CROSSVIEW_PORT", "4533"))
LITE_VIEWS = ("landing", "scanner", "portfolio", "sol-yield", "activity", "ai")
PRO_VIEWS = ("scanner", "portfolio", "sol-yield", "activity", "ai", "agents", "contract")
ALL_APP_VIEWS = ("scanner", "portfolio", "sol-yield", "activity", "ai", "agents", "contract")

MOCK_EVM_ADDR = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
MOCK_SOL_ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"


# ---------------------------------------------------------------------------
# Server Lifecycle (Port 4530-4539 ONLY, ALWAYS stopped cleanly in finally)
# ---------------------------------------------------------------------------
def wait_server_ready(
    base_url: str,
    proc: Optional[subprocess.Popen[bytes]] = None,
    log_fh: Any = None,
    timeout_s: float = 20.0,
) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if proc is not None and proc.poll() is not None:
            tail = ""
            if log_fh is not None:
                log_fh.seek(0)
                tail = log_fh.read().decode("utf-8", errors="replace")[-2500:]
            raise RuntimeError(f"Server exited early (code={proc.returncode}):\n{tail}")
        try:
            with urllib.request.urlopen(f"{base_url}/api/health", timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for server at {base_url}/api/health")


def start_local_server(port: int) -> Tuple[subprocess.Popen[bytes], Any]:
    if not (4530 <= port <= 4539):
        raise ValueError(f"Reserved port range for this suite is 4530-4539; got {port}")
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    dist_entry = os.path.join(repo_root, "dist", "src", "server", "index.js")
    if os.path.exists(dist_entry):
        cmd = ["node", dist_entry]
    else:
        cmd = ["npx", "tsx", os.path.join(repo_root, "src", "server", "index.ts")]

    log_fh = tempfile.TemporaryFile()
    proc = subprocess.Popen(
        cmd,
        cwd=repo_root,
        env={
            **os.environ,
            "PORT": str(port),
            "TURGALIUM_RATE_LIMIT_MAX": "5000",
        },
        stdout=log_fh,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    return proc, log_fh


def stop_local_server(proc: Optional[subprocess.Popen[bytes]], log_fh: Any) -> None:
    if proc is not None and proc.poll() is None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:
            try:
                proc.terminate()
            except Exception:
                pass
        try:
            proc.wait(timeout=5)
        except Exception:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
    if log_fh is not None:
        try:
            log_fh.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Shared JavaScript Auditors (Typography, Overflow, Overlap, Contrast, ARIA)
# ---------------------------------------------------------------------------
DOM_RESPONSIVE_AUDIT_JS = r"""
() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docEl = document.documentElement;
  const overflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);

  const isVisibleElement = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('.hidden, [hidden], [aria-hidden="true"], template, script, style, noscript')) {
      return false;
    }
    const pane = el.closest('.view-pane');
    if (pane && !pane.classList.contains('active')) return false;
    const shell = el.closest('#siteShell, #appShell');
    if (shell && shell.classList.contains('hidden')) return false;
    const det = el.closest('details');
    if (det && !det.open && !el.closest('summary')) return false;

    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (parseFloat(style.opacity || '1') <= 0.01) return false;
    if (
      (style.position === 'absolute' || style.position === 'fixed') &&
      (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)')
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0.5 || rect.height <= 0.5) return false;
    return true;
  };

  const isExemptDecorative = (el) => {
    if (el.closest('[data-audit-exempt-micro="true"]')) return true;
    const svg = el.closest('svg');
    if (svg && (svg.classList.contains('brand-logo') || svg.closest('.brand-mark'))) {
      return true;
    }
    return false;
  };

  const describeSelector = (el) => {
    const tag = (el.tagName || '').toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('')
      : '';
    return `${tag}${id}${cls}` || tag;
  };

  const seenElements = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const el = node.parentElement;
    if (!el || !isVisibleElement(el)) continue;
    if (!seenElements.has(el)) seenElements.set(el, raw);
  }

  document.querySelectorAll('input, textarea, select').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'range' || type === 'checkbox' || type === 'radio' || type === 'hidden') return;
    const text = (el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim();
    if (!text) return;
    if (!seenElements.has(el)) seenElements.set(el, text);
  });

  document.querySelectorAll('svg text, svg tspan').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (!seenElements.has(el)) seenElements.set(el, text);
  });

  const under14Html = [];
  const under13Svg = [];
  let minHtmlPx = 999;
  let minSvgPx = 999;

  for (const [el, sampleText] of seenElements.entries()) {
    if (isExemptDecorative(el)) continue;
    const style = window.getComputedStyle(el);
    const fontPx = parseFloat(style.fontSize || '0');
    if (!Number.isFinite(fontPx) || fontPx <= 0) continue;
    const rounded = Math.round(fontPx * 10) / 10;
    const tag = (el.tagName || '').toLowerCase();
    const isSvg = tag === 'text' || tag === 'tspan' || Boolean(el.closest('svg'));

    const entry = {
      fontPx: rounded,
      selector: describeSelector(el),
      tag,
      text: sampleText.slice(0, 72),
    };
    if (isSvg) {
      if (rounded < minSvgPx) minSvgPx = rounded;
      if (rounded < 12.95) under13Svg.push(entry);
    } else {
      if (rounded < minHtmlPx) minHtmlPx = rounded;
      if (rounded < 13.95) under14Html.push(entry);
    }
  }

  // Overlap checks on key layout containers & interactive sibling groups
  const overlaps = [];
  const rectIntersect = (a, b, tol = 2.0) => {
    const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (xOverlap > tol && yOverlap > tol) {
      return { xOverlap: Math.round(xOverlap * 10) / 10, yOverlap: Math.round(yOverlap * 10) / 10 };
    }
    return null;
  };

  const checkGroupOverlap = (groupName, selectors) => {
    const items = [];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (!isVisibleElement(el)) return;
        items.push({ el, sel: describeSelector(el), r: el.getBoundingClientRect() });
      });
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (items[i].el.contains(items[j].el) || items[j].el.contains(items[i].el)) continue;
        const hit = rectIntersect(items[i].r, items[j].r, 2.5);
        if (hit) {
          overlaps.push({
            group: groupName,
            a: items[i].sel,
            b: items[j].sel,
            ...hit,
          });
        }
      }
    }
  };

  // Topbar zones & tabs
  checkGroupOverlap('site-nav', ['.site-nav-inner > *']);
  checkGroupOverlap('app-topbar-zones', ['.app-topbar-inner > *']);
  checkGroupOverlap('app-tabs', ['.app-tabs > .app-tab']);
  checkGroupOverlap('app-top-right', ['.app-top-right > *']);
  checkGroupOverlap('hero-grid', ['.hero-grid > :not([aria-hidden="true"])']);
  checkGroupOverlap('hero-cta-row', ['.hero-cta-row > *']);
  checkGroupOverlap('family-bar', ['.family-bar > .family-pill']);
  checkGroupOverlap('filter-tabs', ['.filter-tabs > .filter-pill']);
  checkGroupOverlap('sweep-workspace', ['.sweep-workspace > *']);
  checkGroupOverlap('ptools-grid', ['.ptools-grid > .ptool-card']);
  checkGroupOverlap('pmc-presets', ['.pmc-preset-grid > .pmc-preset-btn']);
  checkGroupOverlap('pmc-workspace', ['.pmc-workspace > *']);
  checkGroupOverlap('pmc-portfolios', ['.pmc-portfolio-grid > .pmc-portfolio-card']);
  checkGroupOverlap('pmc-goals', ['.pmc-goals-grid > *']);
  checkGroupOverlap('sol-loop-winners', ['.sol-loop-winners-grid > .sol-loop-card']);
  checkGroupOverlap('sol-jlp-winners', ['.sol-loop-jlp-grid > .sol-loop-card']);
  checkGroupOverlap('sol-mon-kpis', ['.sol-mon-kpi-strip > .sol-mon-kpi']);

  // Also check horizontal clipping of right-edge topbar items outside viewport
  const clippedControls = [];
  document.querySelectorAll('.app-topbar button, .site-nav button, .site-nav a').forEach((el) => {
    if (!isVisibleElement(el)) return;
    if (el.closest('.app-tabs')) return; // app-tabs may intentionally scroll horizontally on narrow screens
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1.5 || r.left < -1.5) {
      clippedControls.push({
        selector: describeSelector(el),
        text: (el.textContent || '').trim().slice(0, 40),
        left: Math.round(r.left),
        right: Math.round(r.right),
        vw,
      });
    }
  });

  const overflowCulprits = [];
  if (overflowPx > 0) {
    const isClippedByAncestor = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        const ox = window.getComputedStyle(cur).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true;
        cur = cur.parentElement;
      }
      return false;
    };
    document.querySelectorAll('*').forEach((el) => {
      if (el === document.documentElement || el === document.body) return;
      if (!isVisibleElement(el) || isClippedByAncestor(el)) return;
      const r = el.getBoundingClientRect();
      if (r.right > docEl.clientWidth + 0.5) {
        overflowCulprits.push({
          selector: describeSelector(el),
          right: Math.round(r.right),
          width: Math.round(r.width),
        });
      }
    });
    overflowCulprits.sort((a, b) => b.right - a.right);
  }

  return {
    viewport: { width: vw, height: vh },
    scrollWidth: docEl.scrollWidth,
    clientWidth: docEl.clientWidth,
    overflowPx,
    overflowCulprits: overflowCulprits.slice(0, 6),
    minHtmlPx: minHtmlPx < 999 ? minHtmlPx : null,
    minSvgPx: minSvgPx < 999 ? minSvgPx : null,
    under14HtmlCount: under14Html.length,
    under13SvgCount: under13Svg.length,
    under14Html: under14Html.slice(0, 25),
    under13Svg: under13Svg.slice(0, 25),
    overlaps: overlaps.slice(0, 20),
    clippedControls: clippedControls.slice(0, 20),
  };
}
"""


WCAG_CONTRAST_AUDIT_JS = r"""
() => {
  const parseRgba = (str) => {
    if (!str || str === 'transparent' || str === 'none') return { r: 0, g: 0, b: 0, a: 0 };
    const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return {
      r: Math.min(255, Math.max(0, parseFloat(m[1]))),
      g: Math.min(255, Math.max(0, parseFloat(m[2]))),
      b: Math.min(255, Math.max(0, parseFloat(m[3]))),
      a: m[4] === undefined ? 1 : Math.min(1, Math.max(0, parseFloat(m[4]))),
    };
  };

  // Blend fg over bg using standard source-over alpha compositing
  const compositeOver = (fg, bg) => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0.0001) return { r: 255, g: 255, b: 255, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    };
  };

  const relLuminance = ({ r, g, b }) => {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };

  const contrastRatio = (c1, c2) => {
    const l1 = relLuminance(c1);
    const l2 = relLuminance(c2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  };

  const fmtRgb = (c) => `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;

  const isVisibleElement = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('.hidden, [hidden], [aria-hidden="true"], template, script, style, noscript')) return false;
    const pane = el.closest('.view-pane');
    if (pane && !pane.classList.contains('active')) return false;
    const shell = el.closest('#siteShell, #appShell');
    if (shell && shell.classList.contains('hidden')) return false;
    const det = el.closest('details');
    if (det && !det.open && !el.closest('summary')) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    if (parseFloat(style.opacity || '1') <= 0.01) return false;
    if (
      (style.position === 'absolute' || style.position === 'fixed') &&
      (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)')
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0.5 || rect.height <= 0.5) return false;
    return true;
  };

  const resolveEffectiveBg = (el) => {
    const layers = [];
    let cur = el;
    let hasGradientBg = false;
    while (cur && cur.nodeType === 1) {
      const st = window.getComputedStyle(cur);
      if (st.backgroundClip === 'text') {
        cur = cur.parentElement;
        continue;
      }
      const bgImg = st.backgroundImage || 'none';
      if (bgImg && bgImg !== 'none' && bgImg.includes('gradient')) {
        // Extract first rgb/rgba color stop from gradient if background-color is transparent
        const bgc = parseRgba(st.backgroundColor);
        if (!bgc || bgc.a < 0.05) {
          const stopMatch = bgImg.match(/rgba?\([^)]+\)/i);
          if (stopMatch) {
            const parsedStop = parseRgba(stopMatch[0]);
            if (parsedStop && parsedStop.a > 0) {
              layers.push({ ...parsedStop, a: parsedStop.a * parseFloat(st.opacity || '1') });
              hasGradientBg = true;
            }
          }
        }
      }
      const parsed = parseRgba(st.backgroundColor);
      if (parsed && parsed.a > 0.001) {
        const op = parseFloat(st.opacity || '1');
        layers.push({ ...parsed, a: parsed.a * op });
        if (parsed.a * op >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    let acc = parseRgba(getComputedStyle(document.documentElement).backgroundColor);
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = compositeOver(layers[i], acc);
    }
    return { color: acc, hasGradientBg };
  };

  const describeSelector = (el) => {
    const tag = (el.tagName || '').toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('')
      : '';
    return `${tag}${id}${cls}` || tag;
  };

  const seen = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const el = node.parentElement;
    if (!el || !isVisibleElement(el)) continue;
    if (el.closest('svg')) continue;
    if (el.disabled || el.closest(':disabled')) continue;
    if (!seen.has(el)) seen.set(el, raw);
  }

  let auditedCount = 0;
  const failures = [];
  let minRatio = 999;

  for (const [el, text] of seen.entries()) {
    const st = window.getComputedStyle(el);
    const fgRaw = parseRgba(st.color);
    if (!fgRaw) continue;

    // Effective opacity along ancestor chain
    let effectiveOpacity = 1;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      effectiveOpacity *= parseFloat(window.getComputedStyle(cur).opacity || '1');
      cur = cur.parentElement;
    }
    const { color: bg } = resolveEffectiveBg(el);
    // A gradient clipped to glyphs is the foreground. Test its least
    // legible stop against the actual backdrop, plus the fallback color.
    const foregrounds = [fgRaw];
    if (st.backgroundClip === 'text') {
      const stops = st.backgroundImage.match(/rgba?\([^)]+\)/gi) || [];
      foregrounds.push(...stops.map(parseRgba).filter(Boolean));
    }
    const fg = foregrounds
      .map((c) => compositeOver({ ...c, a: c.a * effectiveOpacity }, bg))
      .reduce((a, b) => contrastRatio(a, bg) <= contrastRatio(b, bg) ? a : b);
    const ratio = contrastRatio(fg, bg);

    const fontSize = parseFloat(st.fontSize || '14');
    const fontWeight = parseInt(st.fontWeight || '400', 10) || 400;
    const isLarge = fontSize >= 24.0 || (fontSize >= 18.66 && fontWeight >= 700);
    const threshold = isLarge ? 3.0 : 4.5;

    auditedCount += 1;
    if (ratio < minRatio) minRatio = ratio;

    if (ratio + 0.01 < threshold) {
      failures.push({
        selector: describeSelector(el),
        text: text.slice(0, 64),
        ratio: Math.round(ratio * 100) / 100,
        required: threshold,
        isLarge,
        fontSize: Math.round(fontSize * 10) / 10,
        fontWeight,
        fg: fmtRgb(fg),
        bg: fmtRgb(bg),
      });
    }
  }

  // Deduplicate identical selector+fg+bg patterns while preserving worst ratio
  failures.sort((a, b) => a.ratio - b.ratio);
  return {
    auditedCount,
    minRatio: minRatio < 999 ? Math.round(minRatio * 100) / 100 : null,
    failureCount: failures.length,
    failures: failures.slice(0, 40),
  };
}
"""


# ---------------------------------------------------------------------------
# Navigation & Hydration Helpers
# ---------------------------------------------------------------------------
def attach_error_listeners(page: Page) -> Dict[str, List[str]]:
    bag: Dict[str, List[str]] = {"console": [], "pageerror": [], "http5xx": [], "http404": []}

    def on_console(msg: Any) -> None:
        if msg.type == "error":
            bag["console"].append(msg.text)

    def on_pageerror(err: Any) -> None:
        bag["pageerror"].append(str(err))

    def on_response(resp: Any) -> None:
        url = resp.url
        status = resp.status
        if status >= 500:
            bag["http5xx"].append(f"{status} {resp.request.method} {url}")
        elif status == 404:
            # Ignore external font or optional favicon if any; record all local 404s
            if "127.0.0.1" in url or "localhost" in url:
                bag["http404"].append(f"{status} {resp.request.method} {url}")

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)
    page.on("response", on_response)
    return bag


def wait_portfolio_settled(page: Page, timeout_ms: int = 10000) -> None:
    try:
        page.wait_for_function(
            """() => {
              const root = document.getElementById('portfolioMonteCarloRoot');
              if (!root || (root.innerText || '').trim().length < 60) return false;
              const stage = root.querySelector('.pmc-stage');
              if (stage && (stage.classList.contains('is-loading') || stage.classList.contains('is-updating'))) return false;
              const pill = root.querySelector('.pmc-status-pill');
              if (pill && pill.classList.contains('is-loading')) return false;
              const rerun = root.querySelector('#pmcRerunBtn, .pmc-rerun-btn');
              if (rerun && rerun.disabled) return false;
              return root.querySelectorAll('svg').length > 0 && Boolean(root.querySelector('.pmc-portfolio-card'));
            }""",
            timeout=timeout_ms,
        )
    except Exception:
        pass
    page.wait_for_timeout(250)


def wait_sol_yield_settled(page: Page, timeout_ms: int = 12000) -> None:
    try:
        page.wait_for_function(
            """() => {
              const pane = document.getElementById('view-sol-yield');
              if (!pane || !pane.classList.contains('active')) return false;
              const cards = pane.querySelectorAll('.sol-loop-card');
              const tier = pane.querySelector('#solLoopTierSelector');
              const loading = pane.querySelector('.sol-mon-empty');
              return cards.length > 0 && Boolean(tier) && !loading;
            }""",
            timeout=timeout_ms,
        )
    except Exception:
        pass
    page.wait_for_timeout(300)


def set_ui_mode(page: Page, mode: str) -> None:
    page.evaluate(
        """(m) => {
          const btn = document.querySelector(`.ui-mode-btn[data-ui-mode="${m}"]`);
          if (btn && btn.offsetParent !== null) {
            btn.click();
          } else if (typeof window.setUiMode === 'function') {
            window.setUiMode(m);
          }
        }""",
        mode,
    )
    page.wait_for_timeout(180)


def navigate_view(page: Page, view_name: str, mode: Optional[str] = None) -> None:
    if view_name == "landing":
        page.evaluate(
            """() => {
              if (typeof window.showWebsite === 'function') window.showWebsite();
            }"""
        )
        page.wait_for_timeout(300)
        return

    if mode:
        # Ensure app shell is open before switching mode or switch directly
        page.evaluate(
            """(m) => {
              if (typeof window.setUiMode === 'function') window.setUiMode(m, { persist: true, silent: true });
            }""",
            mode,
        )

    page.evaluate(
        """(v) => {
          const siteShell = document.getElementById('siteShell');
          const tab = document.querySelector(`.app-tab[data-view="${v}"]`);
          if (siteShell && !siteShell.classList.contains('hidden')) {
            if (typeof window.openApp === 'function') {
              window.openApp(v);
              return;
            }
          }
          if (tab && tab.offsetParent !== null) {
            tab.click();
          } else if (typeof window.openApp === 'function') {
            window.openApp(v);
          } else if (typeof window.switchView === 'function') {
            window.switchView(v);
          }
        }""",
        view_name,
    )
    page.wait_for_timeout(300)
    if view_name == "portfolio":
        wait_portfolio_settled(page)
    elif view_name == "sol-yield":
        wait_sol_yield_settled(page)
    elif view_name == "contract":
        try:
            page.wait_for_function(
                """() => {
                  const el = document.getElementById('contractCodeHost');
                  return el && (el.textContent || '').includes('pragma solidity');
                }""",
                timeout=6000,
            )
        except Exception:
            pass
        page.wait_for_timeout(150)


def audit_viewport_views(
    browser: Browser,
    base_url: str,
    width: int,
    height: int,
    modes_and_views: List[Tuple[str, Tuple[str, ...]]],
    extra_fn: Any = None,
    init_script: Optional[str] = None,
) -> Dict[str, Any]:
    ctx = browser.new_context(viewport={"width": width, "height": height})
    page = ctx.new_page()
    if init_script:
        page.add_init_script(init_script)
    errs = attach_error_listeners(page)
    per_view: Dict[str, Any] = {}
    failures: List[str] = []
    extra_res: Dict[str, Any] = {}

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(500)

        for mode_label, views in modes_and_views:
            for v in views:
                key = f"{mode_label}:{v}"
                if v == "landing":
                    navigate_view(page, "landing")
                else:
                    navigate_view(page, v, mode=mode_label)
                res = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
                per_view[key] = {
                    "overflowPx": res["overflowPx"],
                    "minHtmlPx": res["minHtmlPx"],
                    "minSvgPx": res["minSvgPx"],
                    "under14HtmlCount": res["under14HtmlCount"],
                    "under13SvgCount": res["under13SvgCount"],
                    "overlapCount": len(res["overlaps"]),
                    "clippedCount": len(res["clippedControls"]),
                }
                if res["overflowPx"] > 0:
                    culprits_note = f", culprits={res.get('overflowCulprits', [])[:3]}" if res.get("overflowCulprits") else ""
                    failures.append(
                        f"{key} @ {width}x{height}: horizontal overflow {res['overflowPx']}px "
                        f"(scrollWidth={res['scrollWidth']}, clientWidth={res['clientWidth']}{culprits_note})"
                    )
                if res["under14HtmlCount"] > 0:
                    sample = res["under14Html"][:3]
                    failures.append(
                        f"{key} @ {width}x{height}: {res['under14HtmlCount']} HTML text elements <14px "
                        f"(min={res['minHtmlPx']}px, e.g. {sample})"
                    )
                if res["under13SvgCount"] > 0:
                    sample = res["under13Svg"][:3]
                    failures.append(
                        f"{key} @ {width}x{height}: {res['under13SvgCount']} SVG text elements <13px "
                        f"(min={res['minSvgPx']}px, e.g. {sample})"
                    )
                if res["overlaps"]:
                    failures.append(
                        f"{key} @ {width}x{height}: {len(res['overlaps'])} overlapping element pairs "
                        f"(e.g. {res['overlaps'][:3]})"
                    )
                if res["clippedControls"]:
                    failures.append(
                        f"{key} @ {width}x{height}: {len(res['clippedControls'])} controls clipped outside viewport "
                        f"(e.g. {res['clippedControls'][:3]})"
                    )

        if extra_fn is not None:
            extra_res = extra_fn(page, failures)

        if errs["console"]:
            failures.append(f"console errors @ {width}x{height}: {errs['console'][:3]}")
        if errs["pageerror"]:
            failures.append(f"page errors @ {width}x{height}: {errs['pageerror'][:3]}")
        if errs["http5xx"]:
            failures.append(f"HTTP 5xx @ {width}x{height}: {errs['http5xx'][:3]}")
    finally:
        ctx.close()

    return {
        "per_view": per_view,
        "extra": extra_res,
        "errors": errs,
        "failures": failures,
    }


def make_result(
    round_id: str,
    title: str,
    failures: List[str],
    metrics: Optional[Dict[str, Any]] = None,
    notes: Optional[List[str]] = None,
) -> Dict[str, Any]:
    return {
        "round": round_id,
        "title": title,
        "status": "PASS" if not failures else "FAIL",
        "failures": failures,
        "metrics": metrics or {},
        "notes": notes or [],
    }


# ---------------------------------------------------------------------------
# ROUNDS 51-57: 7-Viewport Full-App Responsive Matrix
# ---------------------------------------------------------------------------
def round_51(browser: Browser, base_url: str) -> Dict[str, Any]:
    res = audit_viewport_views(browser, base_url, 320, 568, [("lite", LITE_VIEWS)])
    return make_result(
        "R51",
        "320x568 Narrow Mobile (iPhone SE) Responsive Matrix",
        res["failures"],
        {"views": res["per_view"]},
    )


def round_52(browser: Browser, base_url: str) -> Dict[str, Any]:
    def check_mobile_tab_fade(page: Page, failures: List[str]) -> Dict[str, Any]:
        measure_strip = """() => {
              const tabs = document.querySelector('.app-tabs');
              if (!tabs) return { found: false };
              const st = window.getComputedStyle(tabs);
              const mask = st.maskImage || st.webkitMaskImage || '';
              return {
                found: true,
                scrollWidth: tabs.scrollWidth,
                clientWidth: tabs.clientWidth,
                scrollable: tabs.scrollWidth > tabs.clientWidth,
                maskImage: mask,
                hasFade: mask.includes('gradient') && (mask.includes('transparent') || mask.includes('rgba(0, 0, 0, 0)')),
                overflowX: st.overflowX,
              };
            }"""
        navigate_view(page, "scanner", mode="lite")
        lite = page.evaluate(measure_strip)
        if not lite.get("found") or lite["scrollable"] or lite["hasFade"]:
            failures.append(f"390x844: Lite should fit all tabs without fading the last label: {lite}")
        navigate_view(page, "scanner", mode="pro")
        pro = page.evaluate(measure_strip)
        if not pro.get("found") or not pro["scrollable"] or not pro["hasFade"]:
            failures.append(f"390x844: Pro needs a scroll hint for offscreen tabs: {pro}")
        navigate_view(page, "contract")
        if not page.locator('.app-tab[data-view="contract"]').evaluate("""el => {
          const strip = el.parentElement;
          const r = el.getBoundingClientRect(), bar = strip.getBoundingClientRect();
          return el.classList.contains('active') && r.left >= bar.left && r.right <= bar.right &&
            strip.classList.contains('more-before') && !strip.classList.contains('more-after');
        }"""):
            failures.append("390x844: last selected tab must be fully visible with a hint to scroll back")
        return {"mobileTabFade": {"lite": lite, "pro": pro}}

    res = audit_viewport_views(
        browser, base_url, 390, 844, [("lite", LITE_VIEWS)], extra_fn=check_mobile_tab_fade
    )
    return make_result(
        "R52",
        "390x844 Mobile (iPhone 14) + Tab Scroll Fade",
        res["failures"],
        {"views": res["per_view"], **res["extra"]},
    )


def round_53(browser: Browser, base_url: str) -> Dict[str, Any]:
    res = audit_viewport_views(
        browser, base_url, 768, 1024, [("lite", LITE_VIEWS), ("pro", PRO_VIEWS)]
    )
    return make_result(
        "R53",
        "768x1024 Tablet Portrait (Lite & Pro)",
        res["failures"],
        {"views": res["per_view"]},
    )


def round_54(browser: Browser, base_url: str) -> Dict[str, Any]:
    res = audit_viewport_views(
        browser, base_url, 900, 800, [("lite", LITE_VIEWS), ("pro", PRO_VIEWS)]
    )
    return make_result(
        "R54",
        "900x800 Small Tablet / Split Window (Lite & Pro)",
        res["failures"],
        {"views": res["per_view"]},
    )


def round_55(browser: Browser, base_url: str) -> Dict[str, Any]:
    def check_1280_sticky_and_topbar(page: Page, failures: List[str]) -> Dict[str, Any]:
        checks: Dict[str, Any] = {}
        for mode in ("lite", "pro"):
            # Check Scanner sticky sidebar + topbar spacing
            navigate_view(page, "scanner", mode=mode)
            topbar = page.evaluate(
                """() => {
                  const bar = document.querySelector('.app-topbar');
                  const brand = document.querySelector('.app-brand-group');
                  const tabs = document.querySelector('.app-tabs');
                  const right = document.querySelector('.app-top-right');
                  const bR = brand?.getBoundingClientRect();
                  const tR = tabs?.getBoundingClientRect();
                  const rR = right?.getBoundingClientRect();
                  const barR = bar?.getBoundingClientRect();
                  const visibleTabs = Array.from(document.querySelectorAll('.app-tab'))
                    .filter((el) => window.getComputedStyle(el).display !== 'none');
                  const rightmostTab = visibleTabs.reduce((acc, el) => {
                    const r = el.getBoundingClientRect();
                    return !acc || r.right > acc.right ? r : acc;
                  }, null);
                  const wrappedTabsRow = Boolean(tR && bR && tR.top >= bR.bottom - 2);
                  return {
                    topbarHeight: barR ? Math.round(barR.height) : 0,
                    wrappedTabsRow,
                    gapBrandToTabs: !wrappedTabsRow && bR && tR ? Math.round(tR.left - bR.right) : null,
                    gapTabsToRight: !wrappedTabsRow && rightmostTab && rR ? Math.round(rR.left - rightmostTab.right) : null,
                    gapBrandToRight: wrappedTabsRow && bR && rR ? Math.round(rR.left - bR.right) : null,
                  };
                }"""
            )
            if topbar["gapBrandToTabs"] is not None and topbar["gapBrandToTabs"] < 0:
                failures.append(f"1280x720 ({mode}): brand overlaps tabs ({topbar['gapBrandToTabs']}px)")
            if topbar["gapTabsToRight"] is not None and topbar["gapTabsToRight"] < 0:
                failures.append(f"1280x720 ({mode}): tabs overlap wallet buttons ({topbar['gapTabsToRight']}px)")
            if topbar["gapBrandToRight"] is not None and topbar["gapBrandToRight"] < 0:
                failures.append(f"1280x720 ({mode}): brand overlaps wallet buttons ({topbar['gapBrandToRight']}px)")

            # Scroll Scanner and check sticky .sweep-right clearance below .app-topbar
            page.evaluate("window.scrollTo(0, 420)")
            page.wait_for_timeout(150)
            scan_sticky = page.evaluate(
                """() => {
                  const bar = document.querySelector('.app-topbar')?.getBoundingClientRect();
                  const ws = document.querySelector('.sweep-workspace')?.getBoundingClientRect();
                  const railEl = document.querySelector('.sweep-right');
                  const rail = railEl?.getBoundingClientRect();
                  const left = document.querySelector('.sweep-left')?.getBoundingClientRect();
                  const st = railEl ? window.getComputedStyle(railEl) : null;
                  const cssTopPx = st ? parseFloat(st.top || '0') : null;
                  const isPinned = Boolean(
                    st && st.position === 'sticky' && ws && rail && (ws.bottom - rail.bottom > 2)
                  );
                  return {
                    scrollY: window.scrollY,
                    position: st ? st.position : null,
                    cssTopPx,
                    topbarBottom: bar ? Math.round(bar.bottom) : 0,
                    railTop: rail ? Math.round(rail.top) : 0,
                    isPinned,
                    stickyTopClearance: bar && Number.isFinite(cssTopPx) ? Math.round(cssTopPx - bar.bottom) : null,
                    verticalClearance: bar && rail ? Math.round(rail.top - bar.bottom) : null,
                    horizontalClearance: left && rail ? Math.round(rail.left - left.right) : null,
                  };
                }"""
            )
            page.evaluate("window.scrollTo(0, 0)")
            if (
                scan_sticky["position"] == "sticky"
                and scan_sticky["stickyTopClearance"] is not None
                and scan_sticky["stickyTopClearance"] < 0
            ):
                failures.append(
                    f"1280x720 ({mode}) Scanner sticky .sweep-right top ({scan_sticky['cssTopPx']}px) sits behind .app-topbar "
                    f"(topbarBottom={scan_sticky['topbarBottom']}px, overlap={scan_sticky['stickyTopClearance']}px)"
                )
            elif (
                scan_sticky["isPinned"]
                and scan_sticky["verticalClearance"] is not None
                and scan_sticky["verticalClearance"] < 0
            ):
                failures.append(
                    f"1280x720 ({mode}) Scanner scrolled: sticky .sweep-right clipped behind .app-topbar "
                    f"(clearance={scan_sticky['verticalClearance']}px, topbarBottom={scan_sticky['topbarBottom']}, railTop={scan_sticky['railTop']})"
                )

            # Scroll Portfolio Simulator and check sticky .pmc-controls-panel clearance below .app-topbar
            navigate_view(page, "portfolio", mode=mode)
            page.evaluate("window.scrollTo(0, 520)")
            page.wait_for_timeout(150)
            pmc_sticky = page.evaluate(
                """() => {
                  const bar = document.querySelector('.app-topbar')?.getBoundingClientRect();
                  const panel = document.querySelector('.pmc-controls-panel')?.getBoundingClientRect();
                  const stage = document.querySelector('.pmc-stage')?.getBoundingClientRect();
                  const st = panel ? window.getComputedStyle(document.querySelector('.pmc-controls-panel')) : null;
                  return {
                    scrollY: window.scrollY,
                    position: st ? st.position : null,
                    cssTop: st ? st.top : null,
                    topbarBottom: bar ? Math.round(bar.bottom) : 0,
                    panelTop: panel ? Math.round(panel.top) : 0,
                    verticalClearance: bar && panel ? Math.round(panel.top - bar.bottom) : null,
                    horizontalClearance: panel && stage ? Math.round(stage.left - panel.right) : null,
                  };
                }"""
            )
            page.evaluate("window.scrollTo(0, 0)")
            if (
                pmc_sticky["position"] == "sticky"
                and pmc_sticky["verticalClearance"] is not None
                and pmc_sticky["verticalClearance"] < 0
            ):
                failures.append(
                    f"1280x720 ({mode}) Portfolio scrolled: sticky .pmc-controls-panel overlaps behind .app-topbar "
                    f"(clearance={pmc_sticky['verticalClearance']}px, topbarBottom={pmc_sticky['topbarBottom']}, "
                    f"panelTop={pmc_sticky['panelTop']}, cssTop={pmc_sticky['cssTop']})"
                )

            checks[mode] = {
                "topbar": topbar,
                "scannerSticky": scan_sticky,
                "portfolioSticky": pmc_sticky,
            }
        return checks

    res = audit_viewport_views(
        browser,
        base_url,
        1280,
        720,
        [("lite", LITE_VIEWS), ("pro", PRO_VIEWS)],
        extra_fn=check_1280_sticky_and_topbar,
    )
    return make_result(
        "R55",
        "1280x720 Compact Laptop (Lite & Pro + Sticky Clearance & Topbar)",
        res["failures"],
        {"views": res["per_view"], "stickyAndTopbar": res["extra"]},
    )


def round_56(browser: Browser, base_url: str) -> Dict[str, Any]:
    # Part A: Disconnected 1440x900 across Lite & Pro
    res_disc = audit_viewport_views(
        browser, base_url, 1440, 900, [("lite", LITE_VIEWS), ("pro", PRO_VIEWS)]
    )

    # Part B: Simulated Connected Wallets (EVM + Solana) at 1440x900 across Lite & Pro
    wallet_init = f"""
      window.ethereum = {{
        isMetaMask: true,
        on() {{}},
        removeListener() {{}},
        async request({{ method }}) {{
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['{MOCK_EVM_ADDR}'];
          if (method === 'eth_chainId') return '0x1';
          return null;
        }}
      }};
      window.phantom = {{
        solana: {{
          isPhantom: true,
          on() {{}},
          removeListener() {{}},
          async connect() {{ return {{ publicKey: {{ toString: () => '{MOCK_SOL_ADDR}' }} }}; }},
          async disconnect() {{}}
        }}
      }};
    """

    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.add_init_script(wallet_init)
    errs_conn = attach_error_listeners(page)
    conn_failures: List[str] = []
    conn_views: Dict[str, Any] = {}
    wallet_state: Dict[str, Any] = {}

    try:
        # Pre-fetch deterministic offline preset hydrate payload from local server so connected-wallet
        # POST /api/workspace/hydrate never hits live mainnet RPCs.
        hydrate_req = urllib.request.Request(
            f"{base_url}/api/workspace/hydrate",
            data=json.dumps({"presetId": "veteran_defi", "includePreservation": False}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(hydrate_req, timeout=10) as hresp:
            hydrate_stub = json.loads(hresp.read().decode("utf-8"))
        if isinstance(hydrate_stub, dict) and isinstance(hydrate_stub.get("scan"), dict):
            hydrate_stub["scan"]["walletAddress"] = MOCK_EVM_ADDR
        hydrate_stub["cached"] = False
        hydrate_stub["cacheStatus"] = "miss"
        hydrate_stub["stale"] = False
        hydrate_stub["solanaBalances"] = {
            "ok": True,
            "address": MOCK_SOL_ADDR,
            "solBalance": 42.5,
            "usdcBalance": 3200.0,
            "solPriceUsd": 180.0,
            "hasUsdcAta": True,
        }

        # Stub heavy external RPC endpoints so connected-wallet scan/hydrate & Solana monitor stay fast & deterministic
        page.route(
            "**/api/workspace/hydrate**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(hydrate_stub),
            ),
        )
        page.route(
            "**/api/scan**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "address": MOCK_EVM_ADDR,
                        "family": "evm",
                        "chainsScanned": ["ethereum", "base", "arbitrum"],
                        "assets": [
                            {
                                "id": "eth-usdc",
                                "chain": "ethereum",
                                "symbol": "USDC",
                                "name": "USD Coin",
                                "balance": "12500",
                                "usdValue": 12500.0,
                                "action": "BRIDGE_TO_SOLANA",
                                "category": "liquid",
                                "selectable": True,
                            },
                            {
                                "id": "base-eth",
                                "chain": "base",
                                "symbol": "ETH",
                                "name": "Ether",
                                "balance": "1.5",
                                "usdValue": 4800.0,
                                "action": "BRIDGE_TO_SOLANA",
                                "category": "liquid",
                                "selectable": True,
                            },
                        ],
                        "totals": {"grossUsd": 17300.0, "liquidUsd": 17300.0, "defiUsd": 0, "dustUsd": 0},
                    }
                ),
            ),
        )
        page.route(
            "**/api/solana/balance**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"ok": True, "address": MOCK_SOL_ADDR, "solBalance": 42.5, "usdcBalance": 3200.0, "solPriceUsd": 180.0}),
            ),
        )
        page.route(
            "**/api/solana/positions**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "ok": True,
                        "address": MOCK_SOL_ADDR,
                        "summary": {"totalUsd": 10850.0, "solBalance": 42.5, "usdcBalance": 3200.0},
                        "positions": [],
                        "degradedSources": [],
                    }
                ),
            ),
        )

        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        navigate_view(page, "scanner", mode="lite")

        # Connect EVM via modal
        page.click("#connectEvmBtn")
        page.wait_for_timeout(300)
        evm_opt = page.locator("#walletModalList button").first
        if evm_opt.count() > 0:
            evm_opt.click()
            page.wait_for_timeout(500)
        # Close modal if still open
        if page.locator("#walletModalBackdrop:not(.hidden)").count() > 0:
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)

        # Connect Solana via modal
        page.click("#connectSolBtn")
        page.wait_for_timeout(300)
        sol_opt = page.locator("#walletModalList button").first
        if sol_opt.count() > 0:
            sol_opt.click()
            page.wait_for_timeout(500)
        if page.locator("#walletModalBackdrop:not(.hidden)").count() > 0:
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)

        wallet_state = page.evaluate(
            """() => ({
              evmBtnText: (document.getElementById('connectEvmBtn')?.textContent || '').trim(),
              solBtnText: (document.getElementById('connectSolBtn')?.textContent || '').trim(),
              destSummary: (document.getElementById('destAddrSummary')?.textContent || '').trim(),
            })"""
        )

        for mode_label, views in (("lite", ("scanner", "portfolio", "sol-yield", "activity", "ai")), ("pro", PRO_VIEWS)):
            for v in views:
                key = f"connected-{mode_label}:{v}"
                navigate_view(page, v, mode=mode_label)
                res = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
                conn_views[key] = {
                    "overflowPx": res["overflowPx"],
                    "minHtmlPx": res["minHtmlPx"],
                    "minSvgPx": res["minSvgPx"],
                    "under14HtmlCount": res["under14HtmlCount"],
                    "under13SvgCount": res["under13SvgCount"],
                    "overlapCount": len(res["overlaps"]),
                    "clippedCount": len(res["clippedControls"]),
                }
                if res["overflowPx"] > 0:
                    conn_failures.append(f"{key} @ 1440x900: overflow {res['overflowPx']}px")
                if res["under14HtmlCount"] > 0:
                    conn_failures.append(f"{key} @ 1440x900: {res['under14HtmlCount']} HTML text <14px ({res['under14Html'][:2]})")
                if res["under13SvgCount"] > 0:
                    conn_failures.append(f"{key} @ 1440x900: {res['under13SvgCount']} SVG text <13px ({res['under13Svg'][:2]})")
                if res["overlaps"]:
                    conn_failures.append(f"{key} @ 1440x900: {len(res['overlaps'])} overlaps ({res['overlaps'][:2]})")
                if res["clippedControls"]:
                    conn_failures.append(f"{key} @ 1440x900: clipped controls ({res['clippedControls'][:2]})")

        if errs_conn["pageerror"]:
            conn_failures.append(f"connected pageerrors: {errs_conn['pageerror'][:3]}")
        if errs_conn["http5xx"]:
            conn_failures.append(f"connected HTTP 5xx: {errs_conn['http5xx'][:3]}")
    finally:
        ctx.close()

    all_failures = res_disc["failures"] + conn_failures
    return make_result(
        "R56",
        "1440x900 Standard Desktop (Lite & Pro, Disconnected & Connected Wallets)",
        all_failures,
        {
            "disconnectedViews": res_disc["per_view"],
            "connectedViews": conn_views,
            "connectedWalletState": wallet_state,
        },
    )


def round_57(browser: Browser, base_url: str) -> Dict[str, Any]:
    def check_large_desktop_proportions(page: Page, failures: List[str]) -> Dict[str, Any]:
        props: Dict[str, Any] = {}
        # Check Landing centering & SVG integrity
        navigate_view(page, "landing")
        landing_metrics = page.evaluate(
            """() => {
              const rail = document.querySelector('.site-rail')?.getBoundingClientRect();
              const heroCols = Array.from(document.querySelectorAll('.hero-grid > :not([aria-hidden="true"])')).map((e) => e.getBoundingClientRect());
              return {
                railWidth: rail ? Math.round(rail.width) : 0,
                railLeft: rail ? Math.round(rail.left) : 0,
                railRightGap: rail ? Math.round(window.innerWidth - rail.right) : 0,
                heroSideBySide: heroCols.length === 2 && heroCols[1].left >= heroCols[0].right - 4,
              };
            }"""
        )
        props["landing"] = landing_metrics
        if landing_metrics["railWidth"] >= 1880:
            failures.append(f"1920x1080 Landing .site-rail not max-width bounded (width={landing_metrics['railWidth']}px)")
        if abs(landing_metrics["railLeft"] - landing_metrics["railRightGap"]) > 8:
            failures.append(
                f"1920x1080 Landing .site-rail off-center (left={landing_metrics['railLeft']}, right={landing_metrics['railRightGap']})"
            )
        if not landing_metrics["heroSideBySide"]:
            failures.append(f"1920x1080 Landing hero grid not side-by-side: {landing_metrics}")

        # Check Portfolio Simulator centering, grid proportions & SVG stretch check
        navigate_view(page, "portfolio", mode="lite")
        page.click("#pmcStudio .analysis-toggle")
        page.wait_for_selector("#pmcFanChartSvg")
        pmc_metrics = page.evaluate(
            r"""() => {
              const container = document.querySelector('.app-container')?.getBoundingClientRect();
              const ws = document.querySelector('.pmc-workspace');
              const cols = ws ? Array.from(ws.children).map((e) => e.getBoundingClientRect()) : [];
              const cards = Array.from(document.querySelectorAll('.pmc-portfolio-card')).map((e) => e.getBoundingClientRect());
              const uniqueCardCols = new Set(cards.map((r) => Math.round(r.left / 40))).size;

              const badSvgs = [];
              document.querySelectorAll('svg').forEach((svg) => {
                if (svg.closest('.hidden, [hidden], dialog:not([open])') || svg.closest('.view-pane:not(.active)')) return;
                const st = window.getComputedStyle(svg);
                if (st.display === 'none' || st.visibility === 'hidden') return;
                const r = svg.getBoundingClientRect();
                if (r.width <= 0.5 || r.height <= 0.5) {
                  badSvgs.push({ reason: 'zero-box', cls: svg.getAttribute('class') || '' });
                  return;
                }
                const vb = svg.getAttribute('viewBox');
                const par = (svg.getAttribute('preserveAspectRatio') || '').trim().toLowerCase();
                if (vb && par !== 'none') {
                  const parts = vb.trim().split(/[\s,]+/).map(Number);
                  if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
                    const vbRatio = parts[2] / parts[3];
                    const renRatio = r.width / r.height;
                    const distortion = Math.max(vbRatio / renRatio, renRatio / vbRatio);
                    if (distortion > 1.55) {
                      badSvgs.push({
                        reason: 'stretched',
                        cls: svg.getAttribute('class') || '',
                        vbRatio: Math.round(vbRatio * 100) / 100,
                        renRatio: Math.round(renRatio * 100) / 100,
                        distortion: Math.round(distortion * 100) / 100,
                      });
                    }
                  }
                }
              });

              return {
                containerWidth: container ? Math.round(container.width) : 0,
                containerLeft: container ? Math.round(container.left) : 0,
                containerRightGap: container ? Math.round(window.innerWidth - container.right) : 0,
                workspaceSideBySide: cols.length === 2 && cols[1].left >= cols[0].right - 4,
                portfolioCardColumns: uniqueCardCols,
                badSvgs,
              };
            }"""
        )
        props["portfolio"] = pmc_metrics
        if pmc_metrics["containerWidth"] >= 1880:
            failures.append(f"1920x1080 .app-container not max-width bounded ({pmc_metrics['containerWidth']}px)")
        if abs(pmc_metrics["containerLeft"] - pmc_metrics["containerRightGap"]) > 8:
            failures.append(
                f"1920x1080 .app-container off-center (left={pmc_metrics['containerLeft']}, right={pmc_metrics['containerRightGap']})"
            )
        if not pmc_metrics["workspaceSideBySide"]:
            failures.append("1920x1080 Portfolio .pmc-workspace did not render side-by-side")
        if pmc_metrics["portfolioCardColumns"] < 2:
            failures.append(f"1920x1080 Portfolio comparison cards collapsed to {pmc_metrics['portfolioCardColumns']} column")
        if pmc_metrics["badSvgs"]:
            failures.append(f"1920x1080 Portfolio broken/stretched SVGs: {pmc_metrics['badSvgs'][:5]}")

        return props

    res = audit_viewport_views(
        browser,
        base_url,
        1920,
        1080,
        [("lite", LITE_VIEWS), ("pro", PRO_VIEWS)],
        extra_fn=check_large_desktop_proportions,
    )
    return make_result(
        "R57",
        "1920x1080 Large Desktop (Centering, Grid Proportions & SVG Integrity)",
        res["failures"],
        {"views": res["per_view"], "largeDesktop": res["extra"]},
    )


# ---------------------------------------------------------------------------
# ROUNDS 58-62: Cross-View Navigation, Deep Links, History & Balance Handoff
# ---------------------------------------------------------------------------
def round_58(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}

    for label, path, expected_principal in (
        ("query_portfolio", "/?view=portfolio", None),
        ("query_portfolio_principal", "/?view=portfolio&principal=42000", "42000"),
        ("custom_period", "/?view=portfolio&principal=42000&horizon=120", "42000"),
        ("hash_portfolio", "/#portfolio", None),
    ):
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        errs = attach_error_listeners(page)
        try:
            page.goto(f"{base_url}{path}", wait_until="domcontentloaded", timeout=20000)
            wait_portfolio_settled(page, timeout_ms=10000)
            state = page.evaluate(
                """() => {
                  const siteHidden = document.getElementById('siteShell')?.classList.contains('hidden');
                  const appVisible = !document.getElementById('appShell')?.classList.contains('hidden');
                  const activePanes = Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id);
                  const activeTabs = Array.from(document.querySelectorAll('.app-tab.active')).map((t) => ({
                    view: t.dataset.view,
                    ariaSelected: t.getAttribute('aria-selected'),
                  }));
                  const root = document.getElementById('portfolioMonteCarloRoot');
                  const principalInput = root?.querySelector('#pmcPrincipalInput, input[id*="Principal"], input[id*="principal"]');
                  return {
                    siteHidden,
                    appVisible,
                    activePanes,
                    activeTabs,
                    svgCount: root ? root.querySelectorAll('svg').length : 0,
                    cardCount: root ? root.querySelectorAll('.pmc-portfolio-card').length : 0,
                    principalVal: principalInput ? principalInput.value : null,
                  };
                }"""
            )
            metrics[label] = state
            if not (state["siteHidden"] and state["appVisible"]):
                failures.append(f"{path}: app shell not active (siteHidden={state['siteHidden']}, appVisible={state['appVisible']})")
            if state["activePanes"] != ["view-portfolio"]:
                failures.append(f"{path}: expected activePanes=['view-portfolio'], got {state['activePanes']}")
            if len(state["activeTabs"]) != 1 or state["activeTabs"][0]["view"] != "portfolio":
                failures.append(f"{path}: expected single active tab 'portfolio', got {state['activeTabs']}")
            if state["svgCount"] < 1 or state["cardCount"] < 5:
                failures.append(f"{path}: Portfolio Simulator failed to hydrate (svgs={state['svgCount']}, cards={state['cardCount']})")
            if expected_principal is not None and str(state["principalVal"]) != expected_principal:
                failures.append(f"{path}: principal handoff expected {expected_principal}, got {state['principalVal']}")
            if label == "custom_period":
                period = page.locator("#pmcPeriod")
                if not period.is_visible() or period.input_value() != "120":
                    failures.append("Lite did not display the exact duration of the shared simulation")
                period.select_option("730")
                wait_portfolio_settled(page)
                toggle = page.locator("#pmcStudio .analysis-toggle")
                toggle.press("Enter")
                if page.locator('[data-horizon="730"]').get_attribute("aria-pressed") != "true":
                    failures.append("The time period changed on opening full analysis")
                toggle.click()
                if period.input_value() != "730" or page.locator("#pmcPrincipalInput").input_value() != expected_principal:
                    failures.append("Returning to the summary changed the duration or balance")
            if errs["console"] or errs["pageerror"] or errs["http5xx"]:
                failures.append(f"{path}: runtime errors {errs}")
        finally:
            ctx.close()

    return make_result("R58", "Direct Deep Links (/?view=portfolio, principal handoff, /#portfolio)", failures, metrics)


def round_59(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}

    cases = [
        ("query_sol_yield", "/?view=sol-yield", "view-sol-yield", True),
        ("hash_activity", "/#activity", "view-activity", True),
        ("hash_ai", "/#ai", "view-ai", True),
        ("hash_nonexistent", "/#nonexistent", None, False),
    ]
    for label, path, expected_pane, expect_app_open in cases:
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        errs = attach_error_listeners(page)
        try:
            page.goto(f"{base_url}{path}", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(600)
            if expected_pane == "view-sol-yield":
                wait_sol_yield_settled(page)
            state = page.evaluate(
                """() => {
                  const siteVisible = !document.getElementById('siteShell')?.classList.contains('hidden');
                  const appVisible = !document.getElementById('appShell')?.classList.contains('hidden');
                  const activePanes = Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id);
                  const activeTabs = Array.from(document.querySelectorAll('.app-tab.active')).map((t) => t.dataset.view);
                  const bodyTextLen = (document.body.innerText || '').trim().length;
                  return { siteVisible, appVisible, activePanes, activeTabs, bodyTextLen };
                }"""
            )
            metrics[label] = state
            if expect_app_open:
                if not state["appVisible"] or state["siteVisible"]:
                    failures.append(f"{path}: expected app shell open, got {state}")
                if state["activePanes"] != [expected_pane]:
                    failures.append(f"{path}: expected active pane {expected_pane}, got {state['activePanes']}")
            else:
                # Unknown hash must degrade gracefully: either landing OR valid fallback view, never blank/both hidden/both shown
                if state["siteVisible"] == state["appVisible"]:
                    failures.append(f"{path}: broken shell state (siteVisible={state['siteVisible']}, appVisible={state['appVisible']})")
                if state["bodyTextLen"] < 100:
                    failures.append(f"{path}: blank/empty page on unknown hash (textLen={state['bodyTextLen']})")
            if errs["console"] or errs["pageerror"] or errs["http5xx"]:
                failures.append(f"{path}: runtime errors {errs}")
        finally:
            ctx.close()

    return make_result("R59", "Deep Links (/?view=sol-yield, /#activity, /#ai, /#nonexistent)", failures, metrics)


def round_60(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)
    mc_requests: List[str] = []
    page.on("request", lambda r: mc_requests.append(r.url) if "/api/solana/portfolio-monte-carlo" in r.url else None)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        # Instrument event counter to detect re-entrancy loops
        page.evaluate(
            """() => {
              window.__openPortfolioEventCount = 0;
              window.addEventListener('turgalium:open-portfolio', () => {
                window.__openPortfolioEventCount += 1;
              });
            }"""
        )

        # 1. With no scan, the persistent Portfolio tab is the only handoff.
        navigate_view(page, "scanner", mode="lite")
        before_req_1 = len(mc_requests)
        page.evaluate("window.__openPortfolioEventCount = 0")
        if page.locator("#scannerJumpPortfolioBtn").is_visible():
            failures.append("Empty scanner duplicates the Portfolio tab")
        page.click("#appTabPortfolio")
        wait_portfolio_settled(page)
        page.wait_for_timeout(400)
        s1 = page.evaluate(
            """() => ({
              activePanes: Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id),
              activeTabs: Array.from(document.querySelectorAll('.app-tab.active')).map((t) => t.dataset.view),
              eventCount: window.__openPortfolioEventCount,
            })"""
        )
        req_delta_1 = len(mc_requests) - before_req_1
        metrics["fromScanner"] = {**s1, "mcRequests": req_delta_1}
        if s1["activePanes"] != ["view-portfolio"] or s1["activeTabs"] != ["portfolio"]:
            failures.append(f"Scanner CTA jump did not activate portfolio cleanly: {s1}")
        if s1["eventCount"] > 2 or req_delta_1 > 3:
            failures.append(f"Scanner CTA jump triggered re-entrancy storm: events={s1['eventCount']}, reqs={req_delta_1}")

        # 2. Switch to SOL Yield and click its [data-jump-view="portfolio"] banner CTA
        navigate_view(page, "sol-yield", mode="lite")
        before_req_2 = len(mc_requests)
        page.evaluate("window.__openPortfolioEventCount = 0")
        sol_cta = page.locator('#view-sol-yield [data-jump-view="portfolio"]').first
        if sol_cta.count() == 0:
            failures.append("SOL Yield banner [data-jump-view='portfolio'] CTA not found")
        else:
            sol_cta.click()
            wait_portfolio_settled(page)
            page.wait_for_timeout(400)
            s2 = page.evaluate(
                """() => ({
                  activePanes: Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id),
                  activeTabs: Array.from(document.querySelectorAll('.app-tab.active')).map((t) => t.dataset.view),
                  eventCount: window.__openPortfolioEventCount,
                })"""
            )
            req_delta_2 = len(mc_requests) - before_req_2
            metrics["fromSolYield"] = {**s2, "mcRequests": req_delta_2}
            if s2["activePanes"] != ["view-portfolio"] or s2["activeTabs"] != ["portfolio"]:
                failures.append(f"SOL Yield CTA jump did not activate portfolio cleanly: {s2}")
            if s2["eventCount"] > 2 or req_delta_2 > 3:
                failures.append(f"SOL Yield CTA jump triggered re-entrancy storm: events={s2['eventCount']}, reqs={req_delta_2}")

        # 3. Verify tabs are not stuck afterwards
        page.click('.app-tab[data-view="activity"]')
        page.wait_for_timeout(200)
        after_tab = page.evaluate(
            "() => Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id)"
        )
        metrics["afterSwitchToActivity"] = after_tab
        if after_tab != ["view-activity"]:
            failures.append(f"Tabs stuck after CTA jump: expected ['view-activity'], got {after_tab}")

        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R60 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R60", "Portfolio navigation from Scanner and SOL Yield", failures, metrics)


def round_61(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)

        targets = [
            ("nav_portfolio", 'header.site-nav [data-open-app="portfolio"]', "view-portfolio"),
            ("nav_sol_yield", 'header.site-nav [data-open-app="sol-yield"]', "view-sol-yield"),
            ("nav_ai", 'header.site-nav [data-open-app="ai"]', "view-ai"),
            ("nav_contract", 'header.site-nav [data-open-app="contract"]', "view-contract"),
            ("hero_portfolio", '.hero-cta-row [data-open-app="portfolio"]', "view-portfolio"),
            ("hero_scanner", '.hero-cta-row [data-open-app="scanner"]', "view-scanner"),
            ("hero_ai", '.hero-cta-row [data-open-app="ai"]', "view-ai"),
            ("nav_activity", 'header.site-nav [data-open-app="activity"]', "view-activity"),
            ("nav_scanner", 'header.site-nav [data-open-app="scanner"]', "view-scanner"),
            ("footer_contract", 'footer.site-footer [data-open-app="contract"]', "view-contract"),
        ]
        for label, selector, expected_pane in targets:
            # Return to landing page cleanly
            navigate_view(page, "landing")
            if label.startswith("nav_"):
                assert page.locator("#siteMenuBtn").get_attribute("aria-expanded") == "false"
                page.click("#siteMenuBtn")
                assert page.locator("#siteLinks").is_visible()
            loc = page.locator(selector).first
            if loc.count() == 0:
                failures.append(f"{label}: button {selector} missing on landing page")
                continue
            loc.click()
            page.wait_for_timeout(350)
            if expected_pane == "view-portfolio":
                wait_portfolio_settled(page)
            elif expected_pane == "view-sol-yield":
                wait_sol_yield_settled(page)
            state = page.evaluate(
                """() => ({
                  siteHidden: document.getElementById('siteShell')?.classList.contains('hidden'),
                  appVisible: !document.getElementById('appShell')?.classList.contains('hidden'),
                  activePanes: Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id),
                })"""
            )
            metrics[label] = state
            if not (state["siteHidden"] and state["appVisible"]) or state["activePanes"] != [expected_pane]:
                failures.append(f"{label} ({selector}): expected {expected_pane}, got {state}")

        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R61 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R61", "Landing Nav/Hero/Footer [data-open-app] Launch Matrix", failures, metrics)


def round_62(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    def read_state() -> Dict[str, Any]:
        return page.evaluate(
            """() => ({
              url: window.location.href,
              hash: window.location.hash,
              appVisible: !document.getElementById('appShell')?.classList.contains('hidden'),
              activePanes: Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id),
              activeTabs: Array.from(document.querySelectorAll('.app-tab.active')).map((t) => t.dataset.view),
            })"""
        )

    try:
        # Part A: Hash-based navigation history (Scanner -> Portfolio -> SOL Yield -> Activity -> AI)
        page.goto(f"{base_url}/#scanner", wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(400)
        seq = ["portfolio", "sol-yield", "activity", "ai"]
        for v in seq:
            page.evaluate("(h) => { window.location.hash = '#' + h; }", v)
            page.wait_for_timeout(300)
            if v == "portfolio":
                wait_portfolio_settled(page)
            elif v == "sol-yield":
                wait_sol_yield_settled(page)

        hash_back_trace = []
        for expected in ("activity", "sol-yield", "portfolio", "scanner"):
            page.go_back()
            page.wait_for_timeout(300)
            st = read_state()
            hash_back_trace.append({"expected": expected, **st})
            if st["activePanes"] != [f"view-{expected}"] or st["activeTabs"] != [expected]:
                failures.append(f"Hash Back -> expected {expected}, got {st}")
            if len(st["activePanes"]) != 1:
                failures.append(f"Duplicate active panes during Hash Back: {st['activePanes']}")

        hash_fwd_trace = []
        for expected in ("portfolio", "sol-yield", "activity", "ai"):
            page.go_forward()
            page.wait_for_timeout(300)
            st = read_state()
            hash_fwd_trace.append({"expected": expected, **st})
            if st["activePanes"] != [f"view-{expected}"] or st["activeTabs"] != [expected]:
                failures.append(f"Hash Forward -> expected {expected}, got {st}")

        metrics["hashHistoryBack"] = hash_back_trace
        metrics["hashHistoryForward"] = hash_fwd_trace

        # Part B: Real User Tab-Click History (clicking .app-tab Scanner -> Portfolio -> SOL Yield -> Activity -> AI, then Back/Forward)
        page.goto(f"{base_url}/#scanner", wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(400)
        start_hist_len = page.evaluate("() => window.history.length")
        for v in ("portfolio", "sol-yield", "activity", "ai"):
            page.click(f'.app-tab[data-view="{v}"]')
            page.wait_for_timeout(250)
        end_hist_len = page.evaluate("() => window.history.length")
        end_url = page.evaluate("() => window.location.href")

        page.go_back()
        page.wait_for_timeout(300)
        after_click_back = read_state()
        metrics["tabClickHistory"] = {
            "startHistoryLen": start_hist_len,
            "endHistoryLen": end_hist_len,
            "urlAfterClickingTabs": end_url,
            "afterOneGoBack": after_click_back,
        }
        if after_click_back["activePanes"] != ["view-activity"] or after_click_back["activeTabs"] != ["activity"]:
            failures.append(
                "REAL UX BUG: Clicking .app-tab views (Scanner -> Portfolio -> SOL Yield -> Activity -> AI) does NOT update URL hash / history stack "
                f"(history.length stayed {start_hist_len}->{end_hist_len}, url stayed {end_url}); Browser Back failed to return to 'activity' "
                f"(landed on {after_click_back['url']} / panes={after_click_back['activePanes']})"
            )

        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R62 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R62", "Browser Back / Forward History Navigation Across All 5 Views", failures, metrics)


# ---------------------------------------------------------------------------
# ROUNDS 63-67: SOL Yield, Disclosures, Scanner Families, Lite<->Pro, Wallet Tools
# ---------------------------------------------------------------------------
def round_63(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(f"{base_url}/?view=sol-yield", wait_until="domcontentloaded", timeout=20000)
        wait_sol_yield_settled(page)

        page.click("#solYieldStandaloneHost .analysis-toggle")

        def snapshot_sol_yield() -> Dict[str, Any]:
            return page.evaluate(
                """() => {
                  const pane = document.getElementById('view-sol-yield');
                  if (!pane) return {};
                  // Collect ONLY visible text (excluding collapsed <details> bodies)
                  const visPieces = [];
                  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
                  let n;
                  while ((n = walker.nextNode())) {
                    const txt = (n.nodeValue || '').replace(/\\s+/g, ' ').trim();
                    if (!txt) continue;
                    const el = n.parentElement;
                    if (!el) continue;
                    const det = el.closest('details');
                    if (det && !det.open && !el.closest('summary')) continue;
                    const st = window.getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden') continue;
                    visPieces.push(txt);
                  }
                  const visibleText = visPieces.join(' ');
                  const activeTier = pane.querySelector('#solLoopTierSelector .is-active')?.textContent?.trim() || null;
                  const cardTitles = Array.from(pane.querySelectorAll('.sol-loop-card-title')).map((e) => e.textContent.trim());
                  const heroNums = Array.from(pane.querySelectorAll('.sol-loop-num-val')).map((e) => e.textContent.trim());
                  return {
                    activeTier,
                    cardTitles,
                    heroNums,
                    hasAuditTable: Boolean(pane.querySelector('#solLoopAuditTable')),
                    auditRowCount: pane.querySelectorAll('#solLoopAuditTable tbody tr').length,
                    visibleText,
                  };
                }"""
            )

        tier_snapshots: Dict[str, Any] = {}
        for tier_id, tier_label in (("3x", "3x"), ("5.5x", "5.5x"), ("7.5x", "7.5x")):
            btn = page.locator(f'#solLoopTierSelector button[data-loop-tier="{tier_id}"]')
            if btn.count() == 0:
                failures.append(f"SOL Yield missing leverage toggle {tier_label} ({tier_id})")
                continue
            btn.click()
            page.wait_for_function(
                f"""() => {{
                  const b = document.querySelector('#solLoopTierSelector button[data-loop-tier="{tier_id}"]');
                  return b && b.classList.contains('is-active') && b.getAttribute('aria-pressed') === 'true' && !b.disabled;
                }}""",
                timeout=10000,
            )
            page.wait_for_timeout(350)
            snap = snapshot_sol_yield()
            tier_snapshots[tier_id] = {
                "activeTier": snap["activeTier"],
                "cardCount": len(snap["cardTitles"]),
                "heroNums": snap["heroNums"][:6],
            }
            if snap["activeTier"] != tier_label:
                failures.append(f"Leverage toggle {tier_label} did not activate cleanly (got {snap['activeTier']})")

            # Plain-English copy audit on visible surface text
            vtxt = snap["visibleText"]
            if re.search(r"\bRUN\s+[A-Z0-9]", vtxt):
                m = re.search(r".{0,25}\bRUN\s+[A-Z0-9].{0,25}", vtxt)
                failures.append(f"SOL Yield ({tier_label}) exposes ALL-CAPS 'RUN ...' copy: {m.group(0)!r}")
            if re.search(r"3d-?EMA", vtxt, re.I):
                m = re.search(r".{0,25}3d-?EMA.{0,25}", vtxt, re.I)
                failures.append(f"SOL Yield ({tier_label}) exposes raw '3d-EMA' jargon: {m.group(0)!r}")
            if re.search(r"\bSharpe\b", vtxt, re.I):
                m = re.search(r".{0,25}\bSharpe\b.{0,25}", vtxt, re.I)
                failures.append(f"SOL Yield ({tier_label}) exposes 'Sharpe' on visible surface: {m.group(0)!r}")

            # Typography & overflow audit
            audit = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
            if audit["overflowPx"] > 0:
                failures.append(f"SOL Yield ({tier_label}): horizontal overflow {audit['overflowPx']}px")
            if audit["under14HtmlCount"] > 0:
                failures.append(f"SOL Yield ({tier_label}): {audit['under14HtmlCount']} HTML text <14px ({audit['under14Html'][:2]})")

        # Verify leverage toggles actually produced distinct numbers between 3x and 7.5x
        if (
            "3x" in tier_snapshots
            and "7.5x" in tier_snapshots
            and tier_snapshots["3x"]["heroNums"] == tier_snapshots["7.5x"]["heroNums"]
        ):
            failures.append(f"Leverage toggle 3x vs 7.5x produced identical hero numbers: {tier_snapshots['3x']['heroNums']}")

        # Compare All 10
        cmp_btn = page.locator("#solLoopToggleAllBtn")
        if cmp_btn.count() == 0:
            failures.append("SOL Yield missing Compare All 10 toggle (#solLoopToggleAllBtn)")
        else:
            cmp_btn.click()
            page.wait_for_timeout(300)
            snap_all = snapshot_sol_yield()
            metrics["compareAll"] = {"hasAuditTable": snap_all["hasAuditTable"], "auditRowCount": snap_all["auditRowCount"]}
            if not snap_all["hasAuditTable"] or snap_all["auditRowCount"] < 8:
                failures.append(f"Compare All 10 did not render full comparison table: {metrics['compareAll']}")
            if re.search(r"\bSharpe\b|3d-?EMA|\bRUN\s+[A-Z0-9]", snap_all["visibleText"]):
                failures.append("Compare All 10 table exposes forbidden jargon (Sharpe / 3d-EMA / RUN ...)")
            audit_all = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
            if audit_all["overflowPx"] > 0:
                failures.append(f"SOL Yield Compare All 10 overflow: {audit_all['overflowPx']}px")
            if audit_all["under14HtmlCount"] > 0:
                failures.append(f"SOL Yield Compare All 10 HTML <14px: {audit_all['under14Html'][:3]}")
            # Toggle back
            page.locator("#solLoopToggleAllBtn").click()
            page.wait_for_timeout(200)

        # Refresh Rates
        refresh_btn = page.locator('#view-sol-yield button:has-text("Refresh Rates")')
        if refresh_btn.count() == 0:
            failures.append("SOL Yield missing Refresh Rates button")
        else:
            with page.expect_response(lambda r: "/api/solana/sol-loops" in r.url, timeout=15000) as resp_info:
                refresh_btn.click()
            metrics["refreshStatus"] = resp_info.value.status
            page.wait_for_timeout(350)
            if resp_info.value.status != 200:
                failures.append(f"Refresh Rates returned HTTP {resp_info.value.status}")

        metrics["tiers"] = tier_snapshots
        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R63 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R63", "SOL Yield Leverage Toggles, Compare All 10, Refresh & Plain-English Copy", failures, metrics)


def round_64(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)

        # Audit expanding EVERY <details class="more-details"> (plus .pmc-math-details) across SOL Yield, Portfolio, Scanner, AI
        for view_name, selector in (
            ("sol-yield", "details.more-details"),
            ("portfolio", "details.pmc-math-details, details.more-details"),
            ("ai", "details.more-details"),
            ("scanner", "details.more-details"),
        ):
            navigate_view(page, view_name, mode="pro")
            # Open every matching details inside active view
            opened = page.evaluate(
                """({ viewName, selector }) => {
                  const pane = document.getElementById('view-' + viewName);
                  if (!pane) return [];
                  const details = Array.from(pane.querySelectorAll(selector));
                  const summaries = [];
                  for (const d of details) {
                    const summary = d.querySelector('summary');
                    if (!d.open) {
                      if (summary) summary.click();
                      else d.open = true;
                    }
                    summaries.push({
                      id: d.id || '',
                      open: d.open,
                      summary: (summary?.textContent || '').trim().slice(0, 60),
                    });
                  }
                  return summaries;
                }""",
                {"viewName": view_name, "selector": selector},
            )
            page.wait_for_timeout(250)
            audit = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
            metrics[view_name] = {
                "expandedCount": len(opened),
                "summaries": opened,
                "overflowPx": audit["overflowPx"],
                "minHtmlPx": audit["minHtmlPx"],
                "under14HtmlCount": audit["under14HtmlCount"],
            }
            if view_name in ("sol-yield", "ai", "portfolio") and len(opened) == 0:
                failures.append(f"R64 {view_name}: expected collapsible details drawers, found 0")
            for item in opened:
                if not item["open"]:
                    failures.append(f"R64 {view_name}: details drawer failed to expand: {item}")
            if audit["overflowPx"] > 0:
                failures.append(f"R64 {view_name} expanded details: horizontal overflow {audit['overflowPx']}px")
            if audit["under14HtmlCount"] > 0:
                failures.append(
                    f"R64 {view_name} expanded details: {audit['under14HtmlCount']} HTML text elements <14px "
                    f"(min={audit['minHtmlPx']}px, e.g. {audit['under14Html'][:4]})"
                )

        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R64 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R64", "Expand Every <details class='more-details'> Across Views (>=14px & 0px Overflow)", failures, metrics)


def round_65(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        navigate_view(page, "scanner", mode="lite")

        families = ("evm", "cosmos", "sui", "aptos", "ton", "tron", "btc")
        placeholders: Dict[str, str] = {}
        for fam in families:
            pill = page.locator(f'.family-pill[data-family="{fam}"]')
            if pill.count() == 0:
                failures.append(f"Missing scanner family pill: {fam}")
                continue
            page.select_option("#sourceFamily", fam)
            assert page.locator("#sourceFamily").input_value() == fam
            assert page.locator("#scanSourceIcon").get_attribute("src") == pill.locator("img").get_attribute("src")
            page.wait_for_timeout(200)
            st = page.evaluate(
                """(fam) => {
                  const activePills = Array.from(document.querySelectorAll('.family-pill.active')).map((p) => p.dataset.family);
                  const inp = document.getElementById('appEvmInput');
                  const connectBtn = document.getElementById('connectEvmBtn');
                  return {
                    activePills,
                    placeholder: inp ? inp.getAttribute('placeholder') : '',
                    connectBtnText: (connectBtn?.textContent || '').trim(),
                  };
                }""",
                fam,
            )
            audit = page.evaluate(DOM_RESPONSIVE_AUDIT_JS)
            placeholders[fam] = st["placeholder"]
            metrics[fam] = {**st, "overflowPx": audit["overflowPx"], "under14HtmlCount": audit["under14HtmlCount"]}
            if st["activePills"] != [fam]:
                failures.append(f"Family {fam}: expected activePills=[{fam}], got {st['activePills']}")
            if not st["placeholder"]:
                failures.append(f"Family {fam}: empty input placeholder")
            if audit["overflowPx"] > 0:
                failures.append(f"Family {fam}: overflow {audit['overflowPx']}px")
            if audit["under14HtmlCount"] > 0:
                failures.append(f"Family {fam}: {audit['under14HtmlCount']} HTML text <14px ({audit['under14Html'][:2]})")

        if len(set(placeholders.values())) < 5:
            failures.append(f"Family placeholders did not update distinctly across 7 chains: {placeholders}")

        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R65 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R65", "Scanner All 7 Chain Family Tabs (EVM, Cosmos, Sui, Aptos, TON, Tron, Bitcoin)", failures, metrics)


def round_66(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}

    for vw, vh in ((1440, 900), (1280, 720)):
        ctx = browser.new_context(viewport={"width": vw, "height": vh})
        page = ctx.new_page()
        errs = attach_error_listeners(page)
        try:
            page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(450)
            navigate_view(page, "scanner", mode="lite")

            # Verify Pro-only tabs hidden in Lite
            lite_vis = page.evaluate(
                """() => ({
                  mode: document.documentElement.dataset.uiMode,
                  agentsVis: window.getComputedStyle(document.querySelector('.app-tab[data-view="agents"]')).display !== 'none',
                  contractVis: window.getComputedStyle(document.querySelector('.app-tab[data-view="contract"]')).display !== 'none',
                })"""
            )
            if lite_vis["agentsVis"] or lite_vis["contractVis"]:
                failures.append(f"{vw}x{vh} Lite mode exposes Pro-only tabs: {lite_vis}")

            # Toggle to Pro and check Pro-only tabs appear & topbar does NOT collide
            set_ui_mode(page, "pro")
            pro_check = page.evaluate(
                """() => {
                  const agentsTab = document.querySelector('.app-tab[data-view="agents"]');
                  const contractTab = document.querySelector('.app-tab[data-view="contract"]');
                  const brand = document.querySelector('.app-brand-group')?.getBoundingClientRect();
                  const tabsWrap = document.querySelector('.app-tabs')?.getBoundingClientRect();
                  const right = document.querySelector('.app-top-right')?.getBoundingClientRect();
                  const visibleTabs = Array.from(document.querySelectorAll('.app-tab'))
                    .filter((el) => window.getComputedStyle(el).display !== 'none');
                  const tabRects = visibleTabs.map((el) => ({ view: el.dataset.view, r: el.getBoundingClientRect() }));
                  const rightmostTab = tabRects.reduce((a, b) => (!a || b.r.right > a.r.right ? b : a), null);
                  const wrapped = Boolean(tabsWrap && brand && tabsWrap.top >= brand.bottom - 2);
                  return {
                    mode: document.documentElement.dataset.uiMode,
                    agentsVis: window.getComputedStyle(agentsTab).display !== 'none',
                    contractVis: window.getComputedStyle(contractTab).display !== 'none',
                    overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
                    wrapped,
                    gapTabsToRight: !wrapped && rightmostTab && right ? Math.round(right.left - rightmostTab.r.right) : null,
                    gapBrandToTabs: !wrapped && brand && tabsWrap ? Math.round(tabsWrap.left - brand.right) : null,
                    gapBrandToRight: wrapped && brand && right ? Math.round(right.left - brand.right) : null,
                  };
                }"""
            )
            if not (pro_check["agentsVis"] and pro_check["contractVis"]):
                failures.append(f"{vw}x{vh} Pro mode did not show Agents & Contracts tabs: {pro_check}")
            if pro_check["overflowPx"] > 0:
                failures.append(f"{vw}x{vh} Pro topbar overflow {pro_check['overflowPx']}px")
            if pro_check["gapTabsToRight"] is not None and pro_check["gapTabsToRight"] < 0:
                failures.append(f"{vw}x{vh} Pro topbar tabs collide with right buttons ({pro_check['gapTabsToRight']}px)")
            if pro_check["gapBrandToTabs"] is not None and pro_check["gapBrandToTabs"] < 0:
                failures.append(f"{vw}x{vh} Pro topbar brand collides with tabs ({pro_check['gapBrandToTabs']}px)")
            if pro_check["gapBrandToRight"] is not None and pro_check["gapBrandToRight"] < 0:
                failures.append(f"{vw}x{vh} Pro topbar brand collides with right buttons ({pro_check['gapBrandToRight']}px)")

            # Switch to Pro-only tab 'agents', then switch back to Lite -> MUST safely fall back to scanner
            fallback_results = {}
            for pro_view in ("agents", "contract"):
                set_ui_mode(page, "pro")
                page.click(f'.app-tab[data-view="{pro_view}"]')
                page.wait_for_timeout(250)
                set_ui_mode(page, "lite")
                fb = page.evaluate(
                    """() => ({
                      mode: document.documentElement.dataset.uiMode,
                      activePanes: Array.from(document.querySelectorAll('.view-pane.active')).map((p) => p.id),
                      activeTabs: Array.from(document.querySelectorAll('.app-tab.active')).map((t) => t.dataset.view),
                    })"""
                )
                fallback_results[pro_view] = fb
                if fb["activePanes"] != ["view-scanner"] or fb["activeTabs"] != ["scanner"]:
                    failures.append(f"{vw}x{vh} Switching from Pro '{pro_view}' -> Lite did not fall back to scanner: {fb}")

            metrics[f"{vw}x{vh}"] = {"liteVis": lite_vis, "proCheck": pro_check, "fallbacks": fallback_results}
            if errs["console"] or errs["pageerror"] or errs["http5xx"]:
                failures.append(f"R66 {vw}x{vh} runtime errors: {errs}")
        finally:
            ctx.close()

    return make_result("R66", "Lite <-> Pro Mode Toggling, Topbar Clearance & Pro-to-Lite Fallback", failures, metrics)


def round_67(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        navigate_view(page, "scanner", mode="pro")

        # 1. Wallet Tools toggle (Hide Tools <-> Show Tools)
        def tools_state() -> Dict[str, Any]:
            return page.evaluate(
                """() => {
                  const btn = document.getElementById('togglePreservationToolsBtn');
                  const grid = document.getElementById('preservationToolsGrid');
                  const st = grid ? window.getComputedStyle(grid) : null;
                  return {
                    btnText: (btn?.textContent || '').trim(),
                    ariaExpanded: btn?.getAttribute('aria-expanded'),
                    gridVisible: Boolean(grid && !grid.classList.contains('hidden') && st && st.display !== 'none'),
                  };
                }"""
            )

        t0 = tools_state()
        page.click("#togglePreservationToolsBtn")
        page.wait_for_timeout(200)
        t1 = tools_state()
        page.click("#togglePreservationToolsBtn")
        page.wait_for_timeout(200)
        t2 = tools_state()
        metrics["walletToolsToggle"] = {"initial": t0, "expanded": t1, "collapsed": t2}

        if t0["gridVisible"] or t0["ariaExpanded"] != "false":
            failures.append(f"Wallet Tools initial state unexpected: {t0}")
        if not t1["gridVisible"] or t1["ariaExpanded"] != "true" or "hide" not in t1["btnText"].lower():
            failures.append(f"Wallet Tools expand state broken: {t1}")
        if t2 != t0 or "wallet tools" not in t2["btnText"].lower():
            failures.append(f"Wallet Tools collapse state broken: {t2}")

        # 2. Empty-state clarity across Scanner, Activity, Agents, Contracts
        empty_checks: Dict[str, Any] = {}
        for view_name, selector, expected_pattern in (
            ("scanner", ".scan-entry", r"scan a wallet[\s\S]+connect wallet[\s\S]+scan"),
            ("activity", "#liveExecLogBody", r"start a sweep"),
            ("agents", "#agentApprovalsHost", r"no (pending approvals|permission requests)"),
            ("contract", "#contractCodeHost", r"pragma solidity"),
        ):
            navigate_view(page, view_name, mode="pro")
            txt = page.evaluate(
                """(sel) => {
                  const el = document.querySelector(sel);
                  return el ? (el.innerText || el.textContent || '').trim() : '';
                }""",
                selector,
            )
            empty_checks[view_name] = {"selector": selector, "length": len(txt), "preview": txt[:90]}
            if not txt or not re.search(expected_pattern, txt, re.I):
                failures.append(f"Empty/initial state unclear in {view_name} ({selector}): got {txt[:80]!r}")
            if re.search(r"\b(undefined|NaN|\[object Object\])\b", txt):
                failures.append(f"Raw undefined/NaN/[object Object] leaked in {view_name}: {txt[:120]!r}")

        metrics["emptyStates"] = empty_checks
        if errs["console"] or errs["pageerror"] or errs["http5xx"]:
            failures.append(f"R67 runtime errors: {errs}")
    finally:
        ctx.close()

    return make_result("R67", "Wallet Tools Expand/Collapse & Empty-State Clarity Across Views", failures, metrics)


# ---------------------------------------------------------------------------
# ROUNDS 68-72: Accessibility, Contrast & Asset Hygiene
# ---------------------------------------------------------------------------
def round_68(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        for view_name in ("landing", "scanner", "portfolio", "sol-yield"):
            navigate_view(page, view_name, mode="lite")
            # Audit both default surface AND expanded <details> drawers on each view
            page.evaluate(
                """(v) => {
                  const pane = document.getElementById('view-' + v);
                  if (pane) pane.querySelectorAll('details').forEach((d) => { d.open = true; });
                }""",
                view_name,
            )
            page.wait_for_timeout(150)
            res = page.evaluate(WCAG_CONTRAST_AUDIT_JS)
            metrics[view_name] = {
                "auditedCount": res["auditedCount"],
                "minRatio": res["minRatio"],
                "failureCount": res["failureCount"],
                "topOffenders": res["failures"][:10],
            }
            if res["failureCount"] > 0:
                # Deduplicate summary by selector+fg+bg for concise diagnostic reporting
                seen_keys = set()
                unique = []
                for f in res["failures"]:
                    k = (f["selector"], f["fg"], f["bg"])
                    if k not in seen_keys:
                        seen_keys.add(k)
                        unique.append(f)
                failures.append(
                    f"WCAG AA contrast failures on {view_name}: {res['failureCount']} elements "
                    f"(min={res['minRatio']}:1, unique patterns={len(unique)}, worst={unique[:4]})"
                )

        if errs["pageerror"]:
            failures.append(f"R68 pageerrors: {errs['pageerror'][:3]}")
    finally:
        ctx.close()

    return make_result("R68", "WCAG AA Color Contrast Audit (Landing, Scanner, Portfolio Simulator, SOL Yield)", failures, metrics)


def round_69(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    CHECK_ACTIVE_FOCUS_JS = r"""
    () => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return { focused: false, tag: el ? el.tagName.toLowerCase() : 'none' };
      }
      const st = window.getComputedStyle(el);
      const outlineWidth = parseFloat(st.outlineWidth || '0');
      const outlineVisible = st.outlineStyle !== 'none' && outlineWidth >= 1.0 && st.outlineColor !== 'rgba(0, 0, 0, 0)';
      const boxShadowVisible = Boolean(st.boxShadow && st.boxShadow !== 'none');

      // Check parent :focus-within styling (e.g. .pmc-input-box:focus-within, .source-input-wrap:focus-within)
      let parentFocusRing = false;
      const parent = el.parentElement;
      if (parent) {
        const pst = window.getComputedStyle(parent);
        if (pst.boxShadow && pst.boxShadow !== 'none') parentFocusRing = true;
      }

      // Check range input custom ::-webkit-slider-thumb focus-visible CSS rule presence
      const isRange = el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'range';
      let rangeThumbFocusRule = false;
      if (isRange) {
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            for (const rule of Array.from(sheet.cssRules || [])) {
              const txt = rule.selectorText || '';
              if (txt.includes(':focus-visible') && txt.includes('slider-thumb')) {
                rangeThumbFocusRule = true;
              }
            }
          } catch {}
        }
      }

      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof el.className === 'string'
        ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('')
        : '';

      return {
        focused: true,
        selector: `${tag}${id}${cls}`,
        text: (el.textContent || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 40),
        outlineStyle: st.outlineStyle,
        outlineWidth,
        boxShadow: st.boxShadow,
        hasVisibleRing: outlineVisible || boxShadowVisible || parentFocusRing || rangeThumbFocusRule,
        outlineVisible,
        boxShadowVisible,
        parentFocusRing,
        rangeThumbFocusRule,
      };
    }
    """

    try:
        page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded", timeout=20000)
        wait_portfolio_settled(page)

        # Only the selected workspace tab is a Tab stop. Test entry via Tab,
        # each ArrowRight move (including wrap), then continue through the form.
        page.evaluate("() => { document.body.focus(); }")
        visited_seq: List[str] = []
        missing_ring: List[Dict[str, Any]] = []
        seen_missing = set()

        tab_views: List[str] = []

        def record_focus() -> None:
            info = page.evaluate(CHECK_ACTIVE_FOCUS_JS)
            if not info.get("focused"):
                return
            key = f"{info['selector']}|{info['text']}"
            visited_seq.append(key)
            if not info["hasVisibleRing"] and key not in seen_missing:
                seen_missing.add(key)
                missing_ring.append(info)

        for _ in range(45):
            page.keyboard.press("Tab")
            record_focus()
            if not tab_views and page.locator("#appTabPortfolio:focus").count():
                for expected in ("sol-yield", "activity", "ai", "scanner", "portfolio"):
                    page.keyboard.press("ArrowRight")
                    record_focus()
                    actual = page.evaluate("""() => {
                      const tab = document.querySelector('.app-tab:focus[aria-selected="true"]');
                      if (!tab || !document.getElementById('view-' + tab.dataset.view)?.classList.contains('active')) return '';
                      return tab.dataset.view;
                    }""")
                    tab_views.append(actual)
                    if actual != expected:
                        failures.append(f"ArrowRight expected focus and active panel for {expected}, got {actual!r}")
                wait_portfolio_settled(page)

        if not tab_views:
            failures.append("Tab never reached the active workspace tab")
        for control in ("#connectEvmBtn", ".analysis-toggle", "#pmcPrincipalInput", "#pmcMonthlyInput", "#pmcPeriod", "#pmcHeroActionPlanBtn"):
            if not any(control in name.split("|")[0] for name in visited_seq):
                failures.append(f"Could not reach {control} by keyboard")

        # Verify no keyboard trap (last 10 tabs must visit > 2 distinct elements)
        unique_total = len(set(visited_seq))
        tail_unique = len(set(visited_seq[-10:])) if len(visited_seq) >= 10 else unique_total
        trapped = len(visited_seq) >= 10 and tail_unique <= 2

        # Verify Shift+Tab moves backward cleanly
        before_shift = visited_seq[-1] if visited_seq else None
        page.keyboard.press("Shift+Tab")
        after_shift_info = page.evaluate(CHECK_ACTIVE_FOCUS_JS)
        after_shift = f"{after_shift_info.get('selector')}|{after_shift_info.get('text')}"

        metrics = {
            "tabSteps": 45,
            "arrowViews": tab_views,
            "uniqueFocusedElements": unique_total,
            "tailUnique": tail_unique,
            "trapped": trapped,
            "shiftTabMoved": after_shift != before_shift,
            "missingRingCount": len(missing_ring),
            "missingRingSamples": missing_ring[:8],
        }
        if unique_total < 15:
            failures.append(f"Keyboard reached too few focusable elements ({unique_total} using Tab and arrow keys)")
        if trapped:
            failures.append(f"Keyboard focus trap detected in last 10 tabs: {visited_seq[-10:]}")
        if not metrics["shiftTabMoved"]:
            failures.append(f"Shift+Tab failed to move focus backward from {before_shift}")
        if missing_ring:
            failures.append(
                f"{len(missing_ring)} focused elements have outline:none with NO visible replacement focus ring: "
                f"{[(m['selector'], m['text'], m['outlineStyle'], m['boxShadow']) for m in missing_ring[:5]]}"
            )
        if errs["pageerror"]:
            failures.append(f"R69 pageerrors: {errs['pageerror'][:3]}")
    finally:
        ctx.close()

    return make_result("R69", "Keyboard Tab Focus Ring & No-Trap Audit (Topbar + Portfolio Simulator)", failures, metrics)


def round_70(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    AUDIT_ARIA_AND_IDS_JS = r"""
    () => {
      // 1. Duplicate DOM IDs across entire document
      const idCounts = new Map();
      document.querySelectorAll('[id]').forEach((el) => {
        const id = el.id;
        if (!id) return;
        idCounts.set(id, (idCounts.get(id) || 0) + 1);
      });
      const duplicateIds = [];
      for (const [id, count] of idCounts.entries()) {
        if (count > 1) duplicateIds.push({ id, count });
      }

      // 2. Form controls inside Portfolio Simulator accessible name audit
      const unlabeledPortfolioControls = [];
      const pmcRoot = document.getElementById('view-portfolio');
      if (pmcRoot) {
        pmcRoot.querySelectorAll('input, select, textarea').forEach((el) => {
          const type = (el.getAttribute('type') || '').toLowerCase();
          if (type === 'hidden') return;
          const ariaLabel = (el.getAttribute('aria-label') || '').trim();
          const ariaLabelledBy = (el.getAttribute('aria-labelledby') || '').trim();
          let labelledByText = '';
          if (ariaLabelledBy) {
            labelledByText = ariaLabelledBy
              .split(/\s+/)
              .map((ref) => document.getElementById(ref)?.textContent || '')
              .join(' ')
              .trim();
          }
          const wrapLabel = el.closest('label');
          const forLabel = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
          const title = (el.getAttribute('title') || '').trim();
          const name = ariaLabel || labelledByText || (forLabel?.textContent || '').trim() || (wrapLabel?.textContent || '').trim() || title;
          if (!name) {
            unlabeledPortfolioControls.push({
              tag: el.tagName.toLowerCase(),
              type,
              id: el.id || '',
              cls: el.className || '',
            });
          }
        });
      }

      // 3. Semantic role="tab" and role="tablist" aria-selected audit across entire page
      const tabIssues = [];
      const tablists = Array.from(document.querySelectorAll('[role="tablist"]'));
      tablists.forEach((tl, idx) => {
        const tlDesc = tl.id ? `#${tl.id}` : `.${(tl.className || '').trim().split(/\s+/).join('.')}`;
        const directButtons = Array.from(tl.querySelectorAll('button'));
        const missingTabRole = directButtons.filter((b) => b.getAttribute('role') !== 'tab');
        if (missingTabRole.length > 0) {
          tabIssues.push({
            tablist: tlDesc,
            issue: 'buttons-missing-role-tab',
            count: missingTabRole.length,
            samples: missingTabRole.slice(0, 3).map((b) => (b.textContent || '').trim()),
          });
        }
        const tabs = Array.from(tl.querySelectorAll('[role="tab"]'));
        const missingAriaSelected = tabs.filter((t) => {
          const v = t.getAttribute('aria-selected');
          return v !== 'true' && v !== 'false';
        });
        if (missingAriaSelected.length > 0) {
          tabIssues.push({
            tablist: tlDesc,
            issue: 'missing-aria-selected',
            count: missingAriaSelected.length,
            samples: missingAriaSelected.slice(0, 4).map((t) => (t.textContent || '').trim().slice(0, 30)),
          });
        }
        const selectedTabs = tabs.filter((t) => t.getAttribute('aria-selected') === 'true');
        const activeTabs = tabs.filter((t) => t.classList.contains('active') || t.classList.contains('is-active'));
        if (tabs.length > 0 && missingAriaSelected.length === 0) {
          if (selectedTabs.length !== 1) {
            tabIssues.push({
              tablist: tlDesc,
              issue: 'aria-selected-count-not-1',
              selectedCount: selectedTabs.length,
            });
          } else if (activeTabs.length === 1 && selectedTabs[0] !== activeTabs[0]) {
            tabIssues.push({
              tablist: tlDesc,
              issue: 'aria-selected-mismatch-with-active',
              selected: (selectedTabs[0].textContent || '').trim(),
              active: (activeTabs[0].textContent || '').trim(),
            });
          }
        }
      });

      return {
        totalIds: idCounts.size,
        duplicateIds,
        portfolioControlCount: pmcRoot ? pmcRoot.querySelectorAll('input, select, textarea').length : 0,
        unlabeledPortfolioControls,
        tablistCount: tablists.length,
        tabIssues,
      };
    }
    """

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(450)
        # Hydrate all views in Pro mode so dynamic panels (Portfolio, SOL Yield, Contracts, Agents) are mounted
        for v in ("scanner", "portfolio", "sol-yield", "activity", "ai", "agents", "contract"):
            navigate_view(page, v, mode="pro")
            res = page.evaluate(AUDIT_ARIA_AND_IDS_JS)
            metrics[v] = res
            if res["duplicateIds"]:
                failures.append(f"View '{v}' has duplicate DOM IDs: {res['duplicateIds']}")
            if v == "portfolio" and res["unlabeledPortfolioControls"]:
                failures.append(
                    f"Portfolio Simulator has {len(res['unlabeledPortfolioControls'])} unlabeled form controls: "
                    f"{res['unlabeledPortfolioControls']}"
                )
            if res["tabIssues"]:
                for iss in res["tabIssues"]:
                    msg = f"ARIA tablist issue ({iss['tablist']}): {iss['issue']} ({iss})"
                    if msg not in failures:
                        failures.append(msg)

        if errs["pageerror"]:
            failures.append(f"R70 pageerrors: {errs['pageerror'][:3]}")
    finally:
        ctx.close()

    return make_result("R70", "Semantic ARIA, Form Labels & Zero Duplicate DOM IDs Audit", failures, metrics)


def round_71(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = attach_error_listeners(page)

    ASSET_HYGIENE_JS = r"""
    () => {
      const isVisible = (el) => {
        if (!el || el.nodeType !== 1) return false;
        if (el.closest('.hidden, [hidden], template, script, style')) return false;
        const pane = el.closest('.view-pane');
        if (pane && !pane.classList.contains('active')) return false;
        const shell = el.closest('#siteShell, #appShell');
        if (shell && shell.classList.contains('hidden')) return false;
        const det = el.closest('details');
        if (det && !det.open && !el.closest('summary')) return false;
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const st = window.getComputedStyle(cur);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.01) {
            return false;
          }
          cur = cur.parentElement;
        }
        return true;
      };

      const brokenImgs = [];
      let visibleImgCount = 0;
      document.querySelectorAll('img').forEach((img) => {
        if (!isVisible(img)) return;
        visibleImgCount += 1;
        const r = img.getBoundingClientRect();
        if (!img.complete || img.naturalWidth === 0 || r.width <= 0.5 || r.height <= 0.5) {
          brokenImgs.push({
            src: img.getAttribute('src'),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            w: Math.round(r.width),
            h: Math.round(r.height),
          });
        }
      });

      const zeroSvgs = [];
      let visibleSvgCount = 0;
      document.querySelectorAll('svg').forEach((svg) => {
        if (!isVisible(svg)) return;
        visibleSvgCount += 1;
        const r = svg.getBoundingClientRect();
        if (r.width <= 0.5 || r.height <= 0.5) {
          zeroSvgs.push({
            cls: svg.getAttribute('class') || '',
            id: svg.id || '',
            w: r.width,
            h: r.height,
          });
        }
      });

      // Check visible text for forbidden raw emojis / status pictographs (excluding typographic arrows like ↔ →)
      const forbiddenRe = /[⚡🔄🛡️⏳⊘⚠✕✓◉○]/u;
      const emojiRe = /\p{Emoji_Presentation}/u;
      const emojiHits = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const txt = (n.nodeValue || '').trim();
        if (!txt) continue;
        const el = n.parentElement;
        if (!el || !isVisible(el)) continue;
        if (forbiddenRe.test(txt) || emojiRe.test(txt)) {
          emojiHits.push({
            tag: el.tagName.toLowerCase(),
            cls: typeof el.className === 'string' ? el.className.slice(0, 40) : '',
            text: txt.slice(0, 60),
          });
        }
      }

      return {
        visibleImgCount,
        brokenImgs,
        visibleSvgCount,
        zeroSvgs,
        emojiHits: emojiHits.slice(0, 15),
      };
    }
    """

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_timeout(500)
        for v, mode in (
            ("landing", "lite"),
            ("scanner", "lite"),
            ("scanner", "pro"),
            ("portfolio", "lite"),
            ("sol-yield", "lite"),
            ("activity", "lite"),
            ("ai", "lite"),
            ("agents", "pro"),
            ("contract", "pro"),
        ):
            navigate_view(page, v, mode=mode)
            res = page.evaluate(ASSET_HYGIENE_JS)
            key = f"{v}:{mode}"
            metrics[key] = res
            if res["brokenImgs"]:
                failures.append(f"View '{key}' has broken images: {res['brokenImgs']}")
            if res["zeroSvgs"]:
                failures.append(f"View '{key}' has zero-size SVGs: {res['zeroSvgs']}")
            if res["emojiHits"]:
                failures.append(f"View '{key}' contains raw forbidden emojis: {res['emojiHits'][:5]}")

        metrics["http404"] = errs["http404"]
        metrics["http5xx"] = errs["http5xx"]
        if errs["http404"]:
            failures.append(f"404 network responses detected: {errs['http404']}")
        if errs["http5xx"]:
            failures.append(f"5xx network responses detected: {errs['http5xx']}")
        if errs["pageerror"]:
            failures.append(f"R71 pageerrors: {errs['pageerror'][:3]}")
    finally:
        ctx.close()

    return make_result("R71", "Asset & Visual Hygiene (Images, SVGs, Zero 404s, Zero Raw Emojis)", failures, metrics)


def round_72(browser: Browser, base_url: str) -> Dict[str, Any]:
    failures: List[str] = []
    metrics: Dict[str, Any] = {}

    for vw, vh in ((1440, 900), (390, 844)):
        ctx = browser.new_context(
            viewport={"width": vw, "height": vh},
            reduced_motion="reduce",
        )
        page = ctx.new_page()
        errs = attach_error_listeners(page)
        try:
            page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(450)

            # Verify prefers-reduced-motion media query matches
            rm_match = page.evaluate("() => window.matchMedia('(prefers-reduced-motion: reduce)').matches")
            if not rm_match:
                failures.append(f"{vw}x{vh}: prefers-reduced-motion: reduce did not match")

            # Apply 1.25x text zoom (simulating user browser text zoom of 125%: html font-size: 125% + zoom check)
            page.add_style_tag(content="html { font-size: 125% !important; } body { -webkit-text-size-adjust: 125%; }")
            page.wait_for_timeout(150)

            vp_results: Dict[str, Any] = {}
            for v in ("landing", "scanner", "portfolio", "sol-yield", "activity", "ai"):
                navigate_view(page, v, mode="lite")
                res = page.evaluate(
                    """() => {
                      const docEl = document.documentElement;
                      const overflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);
                      // Check animated elements under reduced motion
                      const longAnims = [];
                      document.querySelectorAll('.agent-pulse-dot, .pmc-spinner, .sol-mon-pulse, .pmc-status-dot').forEach((el) => {
                        const st = window.getComputedStyle(el);
                        if (st.display === 'none' || st.visibility === 'hidden') return;
                        const pane = el.closest('.view-pane');
                        if (pane && !pane.classList.contains('active')) return;
                        const dur = parseFloat(st.animationDuration || '0');
                        if (st.animationName !== 'none' && dur > 0.05) {
                          longAnims.push({ cls: el.className, anim: st.animationName, dur });
                        }
                      });
                      // Check clipped text inside fixed-height buttons/containers
                      const clipped = [];
                      document.querySelectorAll('button, .pmc-preset-btn, .app-tab, .family-pill').forEach((el) => {
                        const pane = el.closest('.view-pane');
                        if (pane && !pane.classList.contains('active')) return;
                        if (el.closest('.hidden, [hidden]')) return;
                        const shell = el.closest('#siteShell, #appShell');
                        if (shell && shell.classList.contains('hidden')) return;
                        const st = window.getComputedStyle(el);
                        if (st.display === 'none' || st.visibility === 'hidden') return;
                        const r = el.getBoundingClientRect();
                        if (r.width <= 0.5 || r.height <= 0.5) return;
                        if (st.overflow === 'hidden' || st.overflowX === 'hidden') {
                          if (el.scrollWidth > el.clientWidth + 4 && st.textOverflow !== 'ellipsis') {
                            clipped.push({
                              cls: (el.className || '').slice(0, 40),
                              text: (el.textContent || '').trim().slice(0, 32),
                              sw: el.scrollWidth,
                              cw: el.clientWidth,
                            });
                          }
                        }
                      });
                      return { overflowPx, longAnims, clipped: clipped.slice(0, 10) };
                    }"""
                )
                vp_results[v] = res
                if res["overflowPx"] > 0:
                    failures.append(f"R72 {vw}x{vh} {v} (reduced-motion + 1.25x text): overflow {res['overflowPx']}px")
                if res["longAnims"]:
                    failures.append(f"R72 {vw}x{vh} {v}: animations still running under reduced-motion: {res['longAnims']}")
                if res["clipped"]:
                    failures.append(f"R72 {vw}x{vh} {v} (1.25x text): clipped buttons/controls: {res['clipped'][:4]}")

            # Also test 1.25x CSS zoom on Portfolio Simulator at desktop
            if vw == 1440:
                navigate_view(page, "portfolio", mode="lite")
                page.evaluate("() => { document.documentElement.style.zoom = '1.25'; }")
                page.wait_for_timeout(200)
                zoom_overflow = page.evaluate(
                    "() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)"
                )
                vp_results["portfolio_css_zoom_125"] = {"overflowPx": zoom_overflow}
                if zoom_overflow > 0:
                    failures.append(f"R72 1440x900 Portfolio CSS zoom 1.25x overflow: {zoom_overflow}px")
                page.evaluate("() => { document.documentElement.style.zoom = ''; }")

            metrics[f"{vw}x{vh}"] = vp_results
            if errs["pageerror"] or errs["http5xx"]:
                failures.append(f"R72 {vw}x{vh} errors: {errs}")
        finally:
            ctx.close()

    return make_result("R72", "Reduced Motion + 1.25x Text Zoom Check", failures, metrics)


# ---------------------------------------------------------------------------
# ROUNDS 73-75: Visual Screenshot Audits
# ---------------------------------------------------------------------------
def round_73(browser: Browser, base_url: str, shot_dir: str) -> Dict[str, Any]:
    failures: List[str] = []
    shots: Dict[str, str] = {}
    metrics: Dict[str, Any] = {}

    # 1. 320x568 narrow mobile Portfolio Simulator
    p1 = os.path.join(shot_dir, "round73-portfolio-320px-narrow.png")
    ctx1 = browser.new_context(viewport={"width": 320, "height": 568})
    pg1 = ctx1.new_page()
    errs1 = attach_error_listeners(pg1)
    try:
        pg1.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded", timeout=20000)
        wait_portfolio_settled(pg1)
        pg1.screenshot(path=p1, full_page=True)
        a1 = pg1.evaluate(DOM_RESPONSIVE_AUDIT_JS)
        shots["narrow320"] = p1
        metrics["narrow320"] = {
            "path": p1,
            "bytes": os.path.getsize(p1),
            "overflowPx": a1["overflowPx"],
            "under14HtmlCount": a1["under14HtmlCount"],
        }
        if a1["overflowPx"] > 0:
            failures.append(f"R73 320px Portfolio overflow: {a1['overflowPx']}px")
        if errs1["pageerror"]:
            failures.append(f"R73 320px pageerror: {errs1['pageerror']}")
    finally:
        ctx1.close()

    # 2. 1280x720 compact laptop Portfolio Simulator
    p2 = os.path.join(shot_dir, "round73-portfolio-1280x720.png")
    ctx2 = browser.new_context(viewport={"width": 1280, "height": 720})
    pg2 = ctx2.new_page()
    errs2 = attach_error_listeners(pg2)
    try:
        pg2.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded", timeout=20000)
        wait_portfolio_settled(pg2)
        pg2.screenshot(path=p2, full_page=False)
        a2 = pg2.evaluate(DOM_RESPONSIVE_AUDIT_JS)
        shots["laptop1280"] = p2
        metrics["laptop1280"] = {
            "path": p2,
            "bytes": os.path.getsize(p2),
            "overflowPx": a2["overflowPx"],
            "under14HtmlCount": a2["under14HtmlCount"],
        }
        if a2["overflowPx"] > 0:
            failures.append(f"R73 1280x720 Portfolio overflow: {a2['overflowPx']}px")
        if errs2["pageerror"]:
            failures.append(f"R73 1280x720 pageerror: {errs2['pageerror']}")
    finally:
        ctx2.close()

    metrics["screenshots"] = shots
    return make_result("R73", "Visual Capture: Portfolio 320px Narrow & 1280x720 Compact Laptop", failures, metrics)


def round_74(browser: Browser, base_url: str, shot_dir: str) -> Dict[str, Any]:
    failures: List[str] = []
    p = os.path.join(shot_dir, "round74-portfolio-expanded-math-matrix-1440x900.png")
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    pg = ctx.new_page()
    errs = attach_error_listeners(pg)
    metrics: Dict[str, Any] = {}

    try:
        pg.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded", timeout=20000)
        wait_portfolio_settled(pg)

        # Expand "Show Math Details" drawer
        pg.click("#pmcStudio .analysis-toggle")
        pg.evaluate(
            """() => {
              document.querySelectorAll('#view-portfolio details').forEach((d) => {
                if (!d.open) {
                  const s = d.querySelector('summary');
                  if (s) s.click();
                  else d.open = true;
                }
              });
            }"""
        )
        pg.wait_for_timeout(250)

        # Verify Custom Mix Builder + Scenario Success Matrix + Best Portfolio by Goal exist, and capture full page
        sections = pg.evaluate(
            """() => {
              const ids = ['pmcCustomMixBuilder', 'pmcMatrixSection', 'pmcGoalsSection'];
              const out = {};
              for (const id of ids) {
                const el = document.getElementById(id);
                const r = el ? el.getBoundingClientRect() : null;
                out[id] = r ? { top: Math.round(r.top + window.scrollY), height: Math.round(r.height) } : null;
              }
              out.openDetails = document.querySelectorAll('#view-portfolio details[open]').length;
              return out;
            }"""
        )
        # Keep scroll at top before full_page=True so sticky .app-topbar and .pmc-controls-panel render cleanly without mid-page overlay
        pg.evaluate("window.scrollTo(0, 0)")
        pg.wait_for_timeout(200)
        pg.screenshot(path=p, full_page=True)

        audit = pg.evaluate(DOM_RESPONSIVE_AUDIT_JS)
        metrics = {
            "path": p,
            "bytes": os.path.getsize(p),
            "sections": sections,
            "overflowPx": audit["overflowPx"],
            "under14HtmlCount": audit["under14HtmlCount"],
        }
        for req_id in ("pmcCustomMixBuilder", "pmcMatrixSection", "pmcGoalsSection"):
            if not sections.get(req_id):
                failures.append(f"R74 missing section #{req_id}")
        if sections.get("openDetails", 0) < 1:
            failures.append("R74 Show Math Details drawer did not open")
        if audit["overflowPx"] > 0:
            failures.append(f"R74 overflow: {audit['overflowPx']}px")
        if audit["under14HtmlCount"] > 0:
            failures.append(f"R74 HTML <14px: {audit['under14Html'][:3]}")
        if errs["pageerror"]:
            failures.append(f"R74 pageerror: {errs['pageerror']}")
    finally:
        ctx.close()

    return make_result("R74", "Visual Capture: Portfolio Expanded Math, Custom Mix, Matrix & Goals (1440x900)", failures, metrics)


def round_75(browser: Browser, base_url: str, shot_dir: str) -> Dict[str, Any]:
    failures: List[str] = []
    p = os.path.join(shot_dir, "round75-sol-yield-expanded-details-1440x900.png")
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    pg = ctx.new_page()
    errs = attach_error_listeners(pg)
    metrics: Dict[str, Any] = {}

    try:
        pg.goto(f"{base_url}/?view=sol-yield", wait_until="domcontentloaded", timeout=20000)
        wait_sol_yield_settled(pg)
        pg.click("#solYieldStandaloneHost .analysis-toggle")

        opened = pg.evaluate(
            """() => {
              const list = Array.from(document.querySelectorAll('#view-sol-yield details.more-details'));
              for (const d of list) {
                if (!d.open) {
                  const s = d.querySelector('summary');
                  if (s) s.click();
                  else d.open = true;
                }
              }
              return list.map((d) => ({ id: d.id || '', open: d.open, summary: (d.querySelector('summary')?.textContent || '').trim() }));
            }"""
        )
        pg.wait_for_timeout(300)
        pg.screenshot(path=p, full_page=True)
        audit = pg.evaluate(DOM_RESPONSIVE_AUDIT_JS)

        metrics = {
            "path": p,
            "bytes": os.path.getsize(p),
            "openedDetails": opened,
            "overflowPx": audit["overflowPx"],
            "under14HtmlCount": audit["under14HtmlCount"],
        }
        if not opened:
            failures.append("R75 no <details class='more-details'> found on SOL Yield")
        if audit["overflowPx"] > 0:
            failures.append(f"R75 overflow: {audit['overflowPx']}px")
        if audit["under14HtmlCount"] > 0:
            failures.append(f"R75 HTML <14px: {audit['under14Html'][:4]}")
        if errs["pageerror"]:
            failures.append(f"R75 pageerror: {errs['pageerror']}")
    finally:
        ctx.close()

    return make_result("R75", "Visual Capture: SOL Yield Expanded <details> Drawers (1440x900)", failures, metrics)


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------
def main() -> int:
    parser = argparse.ArgumentParser(description="Turgalium Cross-View, Responsive, Accessibility & Visual QA (R51-R75)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Local server port (must be in 4530-4539)")
    parser.add_argument("--url", type=str, default="", help="Optional existing server URL (skips starting local server)")
    parser.add_argument(
        "--screenshot-dir",
        type=str,
        default=os.environ.get("TURGALIUM_SHOT_DIR", tempfile.gettempdir()),
        help="Directory to save R73-R75 PNG screenshots",
    )
    parser.add_argument("--json-out", type=str, default="", help="Optional path to write full JSON scorecard")
    args = parser.parse_args()

    os.makedirs(args.screenshot_dir, exist_ok=True)
    proc: Optional[subprocess.Popen[bytes]] = None
    log_fh: Any = None
    base_url = args.url.rstrip("/")

    results: List[Dict[str, Any]] = []
    started_at = time.time()

    try:
        if not base_url:
            proc, log_fh = start_local_server(args.port)
            base_url = f"http://127.0.0.1:{args.port}"
            wait_server_ready(base_url, proc=proc, log_fh=log_fh)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                runners: List[Tuple[str, Any]] = [
                    ("R51", lambda: round_51(browser, base_url)),
                    ("R52", lambda: round_52(browser, base_url)),
                    ("R53", lambda: round_53(browser, base_url)),
                    ("R54", lambda: round_54(browser, base_url)),
                    ("R55", lambda: round_55(browser, base_url)),
                    ("R56", lambda: round_56(browser, base_url)),
                    ("R57", lambda: round_57(browser, base_url)),
                    ("R58", lambda: round_58(browser, base_url)),
                    ("R59", lambda: round_59(browser, base_url)),
                    ("R60", lambda: round_60(browser, base_url)),
                    ("R61", lambda: round_61(browser, base_url)),
                    ("R62", lambda: round_62(browser, base_url)),
                    ("R63", lambda: round_63(browser, base_url)),
                    ("R64", lambda: round_64(browser, base_url)),
                    ("R65", lambda: round_65(browser, base_url)),
                    ("R66", lambda: round_66(browser, base_url)),
                    ("R67", lambda: round_67(browser, base_url)),
                    ("R68", lambda: round_68(browser, base_url)),
                    ("R69", lambda: round_69(browser, base_url)),
                    ("R70", lambda: round_70(browser, base_url)),
                    ("R71", lambda: round_71(browser, base_url)),
                    ("R72", lambda: round_72(browser, base_url)),
                    ("R73", lambda: round_73(browser, base_url, args.screenshot_dir)),
                    ("R74", lambda: round_74(browser, base_url, args.screenshot_dir)),
                    ("R75", lambda: round_75(browser, base_url, args.screenshot_dir)),
                ]
                for rid, fn in runners:
                    t0 = time.time()
                    try:
                        res = fn()
                    except Exception as exc:
                        res = make_result(rid, f"{rid} crashed", [f"Unhandled exception: {exc!r}"])
                    res["elapsedSec"] = round(time.time() - t0, 2)
                    results.append(res)
                    status_tag = "PASS" if res["status"] == "PASS" else "FAIL"
                    print(f"[{status_tag}] {res['round']}: {res['title']} ({res['elapsedSec']}s)", flush=True)
                    for fail in res["failures"]:
                        print(f"       - {fail}", flush=True)
            finally:
                browser.close()
    finally:
        stop_local_server(proc, log_fh)

    passed = sum(1 for r in results if r["status"] == "PASS")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    elapsed_total = round(time.time() - started_at, 2)
    summary = {
        "totalRounds": len(results),
        "passed": passed,
        "failed": failed,
        "elapsedSec": elapsed_total,
        "results": results,
    }
    print(f"\n=== SUMMARY: {passed}/{len(results)} PASS, {failed} FAIL ({elapsed_total}s) ===", flush=True)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, indent=2)

    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
