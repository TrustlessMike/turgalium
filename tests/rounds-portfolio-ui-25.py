#!/usr/bin/env python3
"""
Turgalium Interactive Portfolio Simulator Browser Chaos Suite — Rounds 26–50 of 100.

Exercises 25 real Playwright browser rounds hammering the Portfolio Monte Carlo Simulator:
  - R26–R30: Rapid controls, race conditions & AbortController stress
  - R31–R35: Direct number input torture, clamping, Reset Defaults & depth/re-run stress
  - R36–R40: Custom Mix Builder normalization, color parity, preservation & leak checks
  - R41–R45: Winning Levers, Undo chain & bidirectional portfolio card/dropdown sync
  - R46–R50: SVG hover/keyboard tooltips, scenario matrix, best-by-goal, math drawer &
             mutated-state typography/overflow audit (1440x900 + 390x844)

Strictly uses local ports 4520–4529 (default 4522) and cleanly terminates its server in finally.

Usage:
  /opt/homebrew/bin/python3.14 tests/rounds-portfolio-ui-25.py
  /opt/homebrew/bin/python3.14 tests/rounds-portfolio-ui-25.py --port 4523
  /opt/homebrew/bin/python3.14 tests/rounds-portfolio-ui-25.py --json-out /tmp/r26-50.json
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

try:
    from playwright.sync_api import Browser, BrowserContext, ConsoleMessage, Page, Response, sync_playwright
except ModuleNotFoundError:
    sys.stderr.write(
        f"ERROR: Python 'playwright' package not found in {sys.executable}.\n"
        "Run with /opt/homebrew/bin/python3.14 or /usr/bin/python3.\n"
    )
    sys.exit(2)


PORT_MIN = 4520
PORT_MAX = 4529
DEFAULT_PORT = int(os.environ.get("TURGALIUM_PORTFOLIO_UI_PORT", "4522"))

DESKTOP_VP = {"width": 1440, "height": 900}
MOBILE_VP = {"width": 390, "height": 844}

BUCKET_KEYS = ("stable_yield", "sol_staking", "jlp_fees", "sol_loop")
BUCKET_LABELS = {
    "stable_yield": "USD Yield Vaults",
    "sol_staking": "SOL Staking (LSTs)",
    "jlp_fees": "JLP Fee Harvester",
    "sol_loop": "SOL/JLP Growth Loops",
}


@dataclass
class RoundResult:
    round_id: str
    title: str
    passed: bool
    duration_ms: int
    evidence: List[str] = field(default_factory=list)
    failures: List[str] = field(default_factory=list)
    console_errors: List[str] = field(default_factory=list)
    page_errors: List[str] = field(default_factory=list)
    http_5xx: List[str] = field(default_factory=list)


class BrowserTelemetry:
    """Tracks console errors, uncaught page errors, HTTP 5xx, and Monte Carlo API calls."""

    def __init__(self) -> None:
        self.console_errors: List[str] = []
        self.page_errors: List[str] = []
        self.http_5xx: List[str] = []
        self.api_calls: List[Dict[str, Any]] = []

    def attach(self, page: Page) -> None:
        def on_console(msg: ConsoleMessage) -> None:
            if msg.type == "error":
                self.console_errors.append(msg.text)

        def on_pageerror(err: Any) -> None:
            self.page_errors.append(str(err))

        def on_response(resp: Response) -> None:
            url = resp.url
            status = resp.status
            if status >= 500:
                self.http_5xx.append(f"{status} {url}")
            if "/api/solana/portfolio-monte-carlo" in url:
                req_payload: Any = None
                try:
                    raw_post = resp.request.post_data
                    if raw_post:
                        req_payload = json.loads(raw_post)
                except Exception:
                    req_payload = None
                body_json: Any = None
                try:
                    body_json = resp.json()
                except Exception:
                    body_json = None
                self.api_calls.append(
                    {
                        "ts": time.time(),
                        "status": status,
                        "request": req_payload,
                        "response": body_json,
                    }
                )

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("response", on_response)

    def mark(self) -> Tuple[int, int, int, int]:
        return (
            len(self.console_errors),
            len(self.page_errors),
            len(self.http_5xx),
            len(self.api_calls),
        )

    def slice_errors_since(self, marker: Tuple[int, int, int, int]) -> Tuple[List[str], List[str], List[str]]:
        c0, p0, h0, _ = marker
        return (
            self.console_errors[c0:],
            self.page_errors[p0:],
            self.http_5xx[h0:],
        )

    def api_calls_since(self, marker: Tuple[int, int, int, int]) -> List[Dict[str, Any]]:
        return self.api_calls[marker[3]:]

    def last_ok_api(self) -> Optional[Dict[str, Any]]:
        for entry in reversed(self.api_calls):
            if entry["status"] == 200 and isinstance(entry.get("response"), dict) and entry["response"].get("ok"):
                return entry
        return None


# =========================================================================
# SERVER LIFECYCLE
# =========================================================================


def start_local_server(port: int) -> Tuple[subprocess.Popen[bytes], Any]:
    if not (PORT_MIN <= port <= PORT_MAX):
        raise ValueError(f"Port {port} outside reserved range {PORT_MIN}-{PORT_MAX}")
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
    )
    return proc, log_fh


def wait_server_ready(base_url: str, proc: subprocess.Popen[bytes], log_fh: Any) -> None:
    for _ in range(120):
        if proc.poll() is not None:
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


def stop_local_server(proc: Optional[subprocess.Popen[bytes]], log_fh: Any) -> None:
    if proc is not None:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)
    if log_fh is not None:
        try:
            log_fh.close()
        except Exception:
            pass


# =========================================================================
# DOM & FORMULA HELPERS
# =========================================================================


def expected_totals(principal: float, monthly: float, horizon_days: int, target_return_pct: float) -> Tuple[int, int]:
    total_dca = monthly * ((horizon_days * 12.0) / 365.0)
    total_contrib = round(principal + total_dca)
    target_val = round(total_contrib + principal * (target_return_pct / 100.0))
    return int(total_contrib), int(target_val)


def fmt_usd_int(val: float) -> str:
    return f"${round(val):,}"


def fmt_usd_compact(val: float) -> str:
    n = float(val)
    abs_n = abs(n)
    sign = "-" if n < 0 else ""
    if abs_n >= 1_000_000:
        m = abs_n / 1_000_000.0
        s = f"{m:.1f}" if m >= 10 else f"{m:.2f}"
        s = re.sub(r"\.00$", "", s)
        return f"{sign}${s}M"
    if abs_n >= 1000:
        k = abs_n / 1000.0
        if k >= 100:
            return f"{sign}${round(k)}k"
        s = f"{k:.1f}".rstrip("0").rstrip(".")
        return f"{sign}${s}k"
    return f"{sign}${round(abs_n)}"


def parse_usd(text: str) -> Optional[float]:
    m = re.search(r"([+-]?)\s*\$\s*([\d,]+(?:\.\d+)?)\s*([kKmM])?", text or "")
    if not m:
        return None
    sign = -1.0 if m.group(1) == "-" else 1.0
    num = float(m.group(2).replace(",", ""))
    suffix = (m.group(3) or "").lower()
    if suffix == "k":
        num *= 1_000.0
    elif suffix == "m":
        num *= 1_000_000.0
    return sign * num


def parse_pct(text: str) -> Optional[float]:
    m = re.search(r"([+-]?\d+(?:\.\d+)?)\s*%", text or "")
    if not m:
        return None
    return float(m.group(1))


def open_portfolio_view(page: Page, base_url: str) -> None:
    page.goto(f"{base_url}/?view=portfolio", wait_until="domcontentloaded")
    page.evaluate(
        """() => {
          if (window.TurgaliumPortfolioStudio && typeof window.TurgaliumPortfolioStudio.open === 'function') {
            window.TurgaliumPortfolioStudio.open();
          } else if (typeof window.openApp === 'function') {
            window.openApp('portfolio');
          }
        }"""
    )
    wait_settled(page, min_wait_ms=250)
    # Lite starts with one result and the inputs needed to change it.
    toggle = page.locator("#pmcStudio .analysis-toggle")
    assert toggle.get_attribute("aria-expanded") == "false"
    assert page.locator("#pmcControls input[type=number]:visible, #pmcControls select:visible").evaluate_all(
        "fields => fields.map(field => field.id)"
    ) == ["pmcPrincipalInput", "pmcMonthlyInput", "pmcPeriod"]
    assert page.locator("#pmcHeroTypicalEnd").is_visible()
    assert page.locator("#pmcHeroCard .pmc-kpi-value:visible").count() == 1
    assert page.locator("#pmcHeroCard .pmc-watchout-body:visible").count() == 1
    assert page.locator("#pmcFanCard").is_hidden()
    toggle.click()
    assert toggle.get_attribute("aria-expanded") == "true"
    page.wait_for_selector("#pmcFanCard")


def wait_settled(page: Page, min_wait_ms: int = 260, timeout_ms: int = 10000) -> None:
    """Wait past debounce timers + in-flight fetch + SVG render completion."""
    if min_wait_ms > 0:
        page.wait_for_timeout(min_wait_ms)
    page.wait_for_function(
        """() => {
          const root = document.getElementById('portfolioMonteCarloRoot');
          if (!root) return false;
          const rerun = document.getElementById('pmcRerunBtn');
          if (rerun && rerun.disabled) return false;
          const stage = document.getElementById('pmcStage');
          if (stage && (stage.classList.contains('is-updating') || stage.classList.contains('is-loading'))) {
            return false;
          }
          const pill = document.getElementById('pmcStatusPill');
          if (pill && pill.classList.contains('is-loading')) return false;
          const hero = document.getElementById('pmcHeroCard');
          const fanSvg = document.getElementById('pmcFanChartSvg');
          const histSvg = document.getElementById('pmcHistogramSvg');
          return Boolean(hero && fanSvg && histSvg);
        }""",
        timeout=timeout_ms,
    )
    page.wait_for_timeout(120)


def reset_to_balanced(page: Page) -> None:
    page.locator('.pmc-preset-btn[data-preset="balanced_growth"]').click()
    wait_settled(page, min_wait_ms=220)


def read_controls_state(page: Page) -> Dict[str, Any]:
    return page.evaluate(
        """() => {
          const getVal = (id) => {
            const el = document.getElementById(id);
            return el ? el.value : null;
          };
          const getText = (id) => {
            const el = document.getElementById(id);
            return el ? (el.textContent || '').trim() : null;
          };
          const activePresets = Array.from(document.querySelectorAll('.pmc-preset-btn.is-active'))
            .map((b) => b.dataset.preset);
          const activeHorizons = Array.from(document.querySelectorAll('.pmc-seg-btn[data-horizon].is-active'))
            .map((b) => Number(b.dataset.horizon));
          const activeRegimes = Array.from(document.querySelectorAll('.pmc-regime-btn.is-active'))
            .map((b) => b.dataset.regime);
          const activeDepths = Array.from(document.querySelectorAll('.pmc-seg-btn[data-paths].is-active'))
            .map((b) => Number(b.dataset.paths));
          const customWeights = {};
          const customPctLabels = {};
          document.querySelectorAll('input[data-custom-bucket]').forEach((inp) => {
            const k = inp.dataset.customBucket;
            customWeights[k] = Number(inp.value);
            const item = inp.closest('.pmc-mix-item');
            const pct = item ? item.querySelector('.pmc-mix-pct') : null;
            customPctLabels[k] = pct ? (pct.textContent || '').trim() : '';
          });
          const banner = document.getElementById('pmcAppliedBanner');
          const bannerVisible = Boolean(banner && !banner.classList.contains('hidden'));
          const bannerText = banner ? (banner.querySelector('.pmc-applied-text')?.textContent || '').trim() : '';
          const statusText = (document.getElementById('pmcStatusPill')?.textContent || '').trim();
          const portSelect = document.getElementById('pmcChartPortfolioSelect');
          return {
            principalInput: getVal('pmcPrincipalInput'),
            principalSlider: getVal('pmcPrincipalSlider'),
            principalHint: getText('pmcPrincipalHint'),
            monthlyInput: getVal('pmcMonthlyInput'),
            monthlySlider: getVal('pmcMonthlySlider'),
            monthlyHint: getText('pmcMonthlyHint'),
            targetInput: getVal('pmcTargetInput'),
            targetSlider: getVal('pmcTargetSlider'),
            targetHint: getText('pmcTargetHint'),
            drawdownInput: getVal('pmcDrawdownInput'),
            drawdownSlider: getVal('pmcDrawdownSlider'),
            drawdownHint: getText('pmcDrawdownHint'),
            activePresets,
            activeHorizons,
            activeRegimes,
            activeDepths,
            customWeights,
            customPctLabels,
            customTotalText: (document.querySelector('.pmc-custom-total')?.textContent || '').trim(),
            bannerVisible,
            bannerText,
            statusText,
            selectedPortfolioId: portSelect ? portSelect.value : null,
            fanTitle: (document.querySelector('#pmcFanCard .pmc-chart-title')?.textContent || '').trim(),
            fanSub: (document.querySelector('#pmcFanCard .pmc-chart-sub')?.textContent || '').trim(),
            histTitle: (document.querySelector('#pmcHistCard .pmc-chart-title')?.textContent || '').trim(),
            heroName: getText('pmcHeroPortfolioName'),
            heroOddsText: getText('pmcHeroGoalOdds'),
            heroTypical: getText('pmcHeroTypicalEnd'),
            heroBadFloor: getText('pmcHeroBadFloor'),
            heroUpside: getText('pmcHeroUpside'),
            heroDrop: getText('pmcHeroDrop'),
            heroHeadline: (document.querySelector('.pmc-hero-headline')?.textContent || '').trim(),
            watchOut: (document.querySelector('.pmc-watchout-body')?.textContent || '').trim(),
          };
        }"""
    )


def set_slider_value(page: Page, selector: str, value: int) -> None:
    page.evaluate(
        """([sel, val]) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing slider: ' + sel);
          el.value = String(val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        [selector, value],
    )


def drag_custom_slider(page: Page, bucket_key: str, target_val: int) -> Dict[str, Any]:
    """Move a custom mix slider via real input event + verify sum immediately."""
    sel = f"#pmcMixSlider_{bucket_key}"
    set_slider_value(page, sel, target_val)
    return page.evaluate(
        """() => {
          const weights = {};
          let sum = 0;
          document.querySelectorAll('input[data-custom-bucket]').forEach((inp) => {
            const v = Number(inp.value);
            weights[inp.dataset.customBucket] = v;
            sum += v;
          });
          const totalText = (document.querySelector('.pmc-custom-total')?.textContent || '').trim();
          return { weights, sum, totalText };
        }"""
    )


def read_math_drawer_map(page: Page) -> Dict[str, str]:
    return page.evaluate(
        """() => {
          const out = {};
          document.querySelectorAll('.pmc-math-item').forEach((item) => {
            const k = (item.querySelector('.pmc-math-k')?.textContent || '').trim();
            const v = (item.querySelector('.pmc-math-v')?.textContent || '').trim();
            if (k) out[k] = v;
          });
          return out;
        }"""
    )


def check_dom_no_nan(page: Page) -> List[str]:
    return page.evaluate(
        """() => {
          const root = document.getElementById('portfolioMonteCarloRoot');
          if (!root) return ['Missing #portfolioMonteCarloRoot'];
          const issues = [];
          const txt = root.textContent || '';
          const badTokens = txt.match(/\\b(NaN|undefined|Infinity|-Infinity)\\b/g);
          if (badTokens) {
            issues.push('Bad text tokens in DOM: ' + Array.from(new Set(badTokens)).join(', '));
          }
          const attrsToCheck = ['d', 'cx', 'cy', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'width', 'height', 'stroke-dashoffset', 'stroke-dasharray'];
          root.querySelectorAll('svg *').forEach((node) => {
            for (const a of attrsToCheck) {
              const v = node.getAttribute(a);
              if (v !== null && /NaN|undefined|Infinity/i.test(v)) {
                issues.push(`Invalid SVG attr ${node.tagName}[${a}=${v}]`);
              }
            }
          });
          return issues.slice(0, 20);
        }"""
    )


def check_gauge_svg(page: Page) -> Dict[str, Any]:
    return page.evaluate(
        """() => {
          const svg = document.querySelector('#pmcHeroCard .pmc-gauge-svg');
          if (!svg) return { ok: false, reason: 'Missing gauge svg' };
          const arc = svg.querySelector('circle[stroke-dashoffset]');
          if (!arc) return { ok: false, reason: 'Missing arc circle' };
          const dasharray = Number(arc.getAttribute('stroke-dasharray'));
          const dashoffset = Number(arc.getAttribute('stroke-dashoffset'));
          const text = (document.getElementById('pmcHeroGoalOdds')?.textContent || '').trim();
          const valid =
            Number.isFinite(dasharray) &&
            dasharray > 0 &&
            Number.isFinite(dashoffset) &&
            dashoffset >= -0.05 &&
            dashoffset <= dasharray + 0.05 &&
            /^\\d+%$/.test(text);
          return { ok: valid, dasharray, dashoffset, text };
        }"""
    )


def type_into_number_input(page: Page, selector: str, raw_text: str, action: str = "blur") -> Dict[str, Any]:
    """Focus number input, clear cleanly via OS-appropriate select-all + Backspace, type raw_text, then Enter/blur."""
    loc = page.locator(selector)
    loc.scroll_into_view_if_needed()
    loc.click()
    select_all = "Meta+a" if sys.platform == "darwin" else "Control+a"
    page.keyboard.press(select_all)
    page.keyboard.press("Backspace")
    # Ensure fully cleared even if input had unparsed chars
    if loc.input_value() != "":
        loc.fill("")
    if raw_text:
        page.keyboard.type(raw_text)
    if action == "enter":
        page.keyboard.press("Enter")
    elif action == "blur":
        loc.evaluate("(el) => el.blur()")
    elif action == "enter_then_blur":
        page.keyboard.press("Enter")
        page.wait_for_timeout(60)
        enter_val = loc.input_value()
        loc.evaluate("(el) => el.blur()")
        return {"after_enter": enter_val, "after_blur": loc.input_value()}
    return {"value": loc.input_value()}


STRICT_TYPOGRAPHY_AND_OVERFLOW_JS = r"""
() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docEl = document.documentElement;
  const overflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);

  const isVisibleElement = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('.hidden, .pmc-hidden, [hidden], [aria-hidden="true"], template, script, style, noscript')) {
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

  const describe = (el) => {
    const tag = (el.tagName || '').toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('')
      : '';
    return `${tag}${id}${cls}`;
  };

  const seen = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    const el = node.parentElement;
    if (!el || !isVisibleElement(el)) continue;
    if (!seen.has(el)) seen.set(el, txt);
  }
  document.querySelectorAll('input, textarea, select').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const t = (el.getAttribute('type') || '').toLowerCase();
    if (t === 'range' || t === 'checkbox' || t === 'radio' || t === 'hidden') return;
    const txt = (el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim();
    if (txt && !seen.has(el)) seen.set(el, txt);
  });
  document.querySelectorAll('svg text').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && !seen.has(el)) seen.set(el, txt);
  });

  const htmlUnder14 = [];
  const svgUnder13 = [];
  let htmlCount = 0;
  let svgCount = 0;
  let minHtmlPx = 999;
  let minSvgPx = 999;

  for (const [el, txt] of seen.entries()) {
    if (isExemptDecorative(el)) continue;
    const fontPx = parseFloat(window.getComputedStyle(el).fontSize || '0');
    if (!Number.isFinite(fontPx) || fontPx <= 0) continue;
    const rounded = Math.round(fontPx * 10) / 10;
    const tag = (el.tagName || '').toLowerCase();
    const isSvg = tag === 'text' || tag === 'tspan' || Boolean(el.closest('svg'));
    if (isSvg) {
      svgCount += 1;
      if (rounded < minSvgPx) minSvgPx = rounded;
      if (rounded < 12.95) {
        svgUnder13.push({ fontPx: rounded, selector: describe(el), text: txt.slice(0, 64) });
      }
    } else {
      htmlCount += 1;
      if (rounded < minHtmlPx) minHtmlPx = rounded;
      if (rounded < 13.95) {
        htmlUnder14.push({ fontPx: rounded, selector: describe(el), text: txt.slice(0, 64) });
      }
    }
  }

  return {
    viewport: `${vw}x${vh}`,
    scrollWidth: docEl.scrollWidth,
    clientWidth: docEl.clientWidth,
    overflowPx,
    htmlCount,
    svgCount,
    minHtmlPx: htmlCount ? minHtmlPx : null,
    minSvgPx: svgCount ? minSvgPx : null,
    htmlUnder14,
    svgUnder13,
  };
}
"""


# =========================================================================
# ROUNDS 26–50 IMPLEMENTATIONS
# =========================================================================


def run_r26(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R26: Rapidly click all 4 Quick Goal Presets within 100ms each; assert final settles cleanly on Balanced Growth."""
    evidence: List[str] = []
    failures: List[str] = []

    marker = tel.mark()
    sequence = ["protect_cash", "stress_test", "build_wealth", "balanced_growth"]
    for preset_id in sequence:
        page.locator(f'.pmc-preset-btn[data-preset="{preset_id}"]').click()
        page.wait_for_timeout(15)

    wait_settled(page, min_wait_ms=250)
    # Wait an additional 550ms to confirm no slow stale response overwrites the settled DOM
    page.wait_for_timeout(550)

    st = read_controls_state(page)
    math_map = read_math_drawer_map(page)
    last_api = tel.last_ok_api()
    api_inputs = (last_api or {}).get("response", {}).get("inputs", {})
    calls = tel.api_calls_since(marker)

    fan_texts = page.evaluate(
        """() => Array.from(document.querySelectorAll('#pmcFanChartSvg text')).map((t) => (t.textContent || '').trim())"""
    )

    if st["activePresets"] != ["balanced_growth"]:
        failures.append(f"Expected activePreset=['balanced_growth'], got {st['activePresets']}")
    if st["principalInput"] != "25000":
        failures.append(f"Expected principalInput=25000, got {st['principalInput']}")
    if st["monthlyInput"] != "500":
        failures.append(f"Expected monthlyInput=500, got {st['monthlyInput']}")
    if st["activeHorizons"] != [365]:
        failures.append(f"Expected activeHorizons=[365], got {st['activeHorizons']}")
    if st["targetInput"] != "25":
        failures.append(f"Expected targetInput=25, got {st['targetInput']}")
    if st["drawdownInput"] != "15":
        failures.append(f"Expected drawdownInput=15, got {st['drawdownInput']}")
    if st["activeRegimes"] != ["all_weather"]:
        failures.append(f"Expected activeRegimes=['all_weather'], got {st['activeRegimes']}")
    if "$37,250" not in (st["targetHint"] or ""):
        failures.append(f"Expected '$37,250' in targetHint, got '{st['targetHint']}'")
    if math_map.get("Goal Target") != "$37,250":
        failures.append(f"Expected Math Drawer Goal Target='$37,250', got '{math_map.get('Goal Target')}'")
    if math_map.get("Total Contributed") != "$31,000":
        failures.append(f"Expected Math Drawer Total Contributed='$31,000', got '{math_map.get('Total Contributed')}'")
    if "1 Yr" not in fan_texts:
        failures.append(f"Expected '1 Yr' in fan chart x-axis labels, got {fan_texts}")
    if not any("37.3k" in t for t in fan_texts):
        failures.append(f"Expected 'Goal $37.3k' pill in fan chart SVG, got {fan_texts}")
    if api_inputs.get("principalUsd") != 25000 or api_inputs.get("horizonDays") != 365 or api_inputs.get("targetReturnPct") != 25 or api_inputs.get("targetValueUsd") != 37250 or api_inputs.get("regimeFocus") != "all_weather":
        failures.append(f"Last settled API response inputs mismatch Balanced Growth: {api_inputs}")

    evidence.append(
        f"4 presets clicked (15ms cadence), {len(calls)} completed API responses; settled: "
        f"preset={st['activePresets']}, principal=${st['principalInput']}, horizon={st['activeHorizons']}, "
        f"target=+{st['targetInput']}%, targetVal={math_map.get('Goal Target')}, hero={st['heroName']} ({st['heroOddsText']})"
    )
    return evidence, failures


def run_r27(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R27: Rapidly scrub Starting Portfolio slider across 10 positions; verify debounce & sidebar/hero/chart parity."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    marker = tel.mark()

    positions = [5000, 12000, 30000, 75000, 120000, 200000, 350000, 500000, 150000, 80000]
    for pos in positions:
        set_slider_value(page, "#pmcPrincipalSlider", pos)
        page.wait_for_timeout(25)

    wait_settled(page, min_wait_ms=300)
    calls = tel.api_calls_since(marker)
    st = read_controls_state(page)
    math_map = read_math_drawer_map(page)
    last_api = tel.last_ok_api()
    resp = (last_api or {}).get("response", {})
    inputs = resp.get("inputs", {})
    rec = resp.get("bestRecommendation", {})

    exp_contrib, exp_target = expected_totals(80000, 500, 365, 25)  # 86000, 106000

    if len(calls) == 0:
        failures.append("Expected at least 1 debounced API call after scrubbing slider, got 0")
    if len(calls) >= len(positions):
        failures.append(f"Debounce did not collapse rapid slider events: {len(calls)} calls for {len(positions)} steps")
    if st["principalInput"] != "80000" or st["principalSlider"] != "80000":
        failures.append(f"Principal controls mismatch: input={st['principalInput']}, slider={st['principalSlider']}")
    if fmt_usd_int(exp_contrib) not in (st["monthlyHint"] or ""):
        failures.append(f"Monthly hint missing {fmt_usd_int(exp_contrib)}: '{st['monthlyHint']}'")
    if fmt_usd_int(exp_target) not in (st["targetHint"] or ""):
        failures.append(f"Target hint missing {fmt_usd_int(exp_target)}: '{st['targetHint']}'")
    if inputs.get("principalUsd") != 80000 or round(inputs.get("targetValueUsd", 0)) != exp_target:
        failures.append(f"API inputs mismatch: {inputs}")

    # Hero / Chart parity with API
    api_typical = fmt_usd_int(rec.get("medianEndUsd", 0))
    api_odds = f"{round(rec.get('goalSuccessProbPct', 0))}%"
    if st["heroTypical"] != api_typical:
        failures.append(f"Hero typical {st['heroTypical']} != API {api_typical}")
    if st["heroOddsText"] != api_odds:
        failures.append(f"Hero odds {st['heroOddsText']} != API {api_odds}")

    fan_readout_med = page.locator("#pmcFanReadout .pmc-readout-val.is-teal").inner_text().strip()
    selected_port = next((p for p in resp.get("portfolios", []) if p.get("id") == st["selectedPortfolioId"]), None)
    if selected_port and selected_port.get("fanChart"):
        exp_fan_med = fmt_usd_int(selected_port["fanChart"][-1]["p50"])
        if fan_readout_med != exp_fan_med:
            failures.append(f"Fan chart readout median {fan_readout_med} != API fanChart last p50 {exp_fan_med}")

    fan_texts = page.evaluate(
        """() => Array.from(document.querySelectorAll('#pmcFanChartSvg text')).map((t) => (t.textContent || '').trim())"""
    )
    exp_goal_compact = f"Goal {fmt_usd_compact(exp_target)}"
    if exp_goal_compact not in fan_texts:
        failures.append(f"Expected '{exp_goal_compact}' in fan chart SVG, got {fan_texts}")
    if math_map.get("Goal Target") != fmt_usd_int(exp_target):
        failures.append(f"Math drawer Goal Target {math_map.get('Goal Target')} != {fmt_usd_int(exp_target)}")

    evidence.append(
        f"10 rapid principal positions -> {len(calls)} debounced API call(s); final=$80,000, "
        f"contrib={fmt_usd_int(exp_contrib)}, target={fmt_usd_int(exp_target)}, hero={st['heroTypical']} ({st['heroOddsText']}), fanMed={fan_readout_med}"
    )
    return evidence, failures


def run_r28(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R28: Rapidly scrub Monthly Addition, Target Return & Drop Comfort back-to-back; assert exact target ending value parity."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    for m_val in (100, 750, 2000, 1250):
        set_slider_value(page, "#pmcMonthlySlider", m_val)
        page.wait_for_timeout(20)
    for t_val in (10, 45, 90, 40):
        set_slider_value(page, "#pmcTargetSlider", t_val)
        page.wait_for_timeout(20)
    for d_val in (8, 30, 12, 20):
        set_slider_value(page, "#pmcDrawdownSlider", d_val)
        page.wait_for_timeout(20)

    wait_settled(page, min_wait_ms=300)
    st = read_controls_state(page)
    math_map = read_math_drawer_map(page)
    last_api = tel.last_ok_api()
    inputs = (last_api or {}).get("response", {}).get("inputs", {})

    exp_contrib, exp_target = expected_totals(25000, 1250, 365, 40)  # 40000, 50000

    if st["monthlyInput"] != "1250" or st["targetInput"] != "40" or st["drawdownInput"] != "20":
        failures.append(
            f"Final slider values mismatch: monthly={st['monthlyInput']}, target={st['targetInput']}, dd={st['drawdownInput']}"
        )
    if fmt_usd_int(exp_contrib) not in (st["monthlyHint"] or ""):
        failures.append(f"Expected {fmt_usd_int(exp_contrib)} in monthlyHint, got '{st['monthlyHint']}'")
    if fmt_usd_int(exp_target) not in (st["targetHint"] or ""):
        failures.append(f"Expected {fmt_usd_int(exp_target)} in targetHint, got '{st['targetHint']}'")
    if "20%" not in (st["drawdownHint"] or ""):
        failures.append(f"Expected '20%' in drawdownHint, got '{st['drawdownHint']}'")
    if round(inputs.get("totalContributedUsd", -1)) != exp_contrib:
        failures.append(f"API totalContributedUsd {inputs.get('totalContributedUsd')} != {exp_contrib}")
    if round(inputs.get("targetValueUsd", -1)) != exp_target:
        failures.append(f"API targetValueUsd {inputs.get('targetValueUsd')} != {exp_target}")
    if math_map.get("Goal Target") != fmt_usd_int(exp_target):
        failures.append(f"Math drawer Goal Target {math_map.get('Goal Target')} != {fmt_usd_int(exp_target)}")
    if math_map.get("Total Contributed") != fmt_usd_int(exp_contrib):
        failures.append(f"Math drawer Total Contributed {math_map.get('Total Contributed')} != {fmt_usd_int(exp_contrib)}")

    dd_sub = page.locator("#pmcHeroDrop").locator("xpath=..").locator(".pmc-kpi-sub").inner_text().strip()
    if "-20%" not in dd_sub:
        failures.append(f"Hero drop comfort subtext did not update to -20%: '{dd_sub}'")

    evidence.append(
        f"Back-to-back scrub (monthly=$1,250, target=+40%, dd=-20%): "
        f"contrib={fmt_usd_int(exp_contrib)}, target={fmt_usd_int(exp_target)} (API={inputs.get('targetValueUsd')}, Math={math_map.get('Goal Target')})"
    )
    return evidence, failures


def run_r29(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R29: Click all 5 Time Horizon buttons rapidly + individually; verify x-axis labels, total contributed & target ending value."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    horizons = [(90, "3 Mo"), (180, "6 Mo"), (365, "1 Yr"), (730, "2 Yr"), (1095, "3 Yr")]

    # Part 1: Rapid click burst across all 5
    for days, _ in horizons:
        page.locator(f'.pmc-seg-btn[data-horizon="{days}"]').click()
        page.wait_for_timeout(35)
    wait_settled(page, min_wait_ms=260)
    burst_st = read_controls_state(page)
    if burst_st["activeHorizons"] != [1095]:
        failures.append(f"Rapid horizon burst did not settle on 1095 (3 Yr): {burst_st['activeHorizons']}")

    # Part 2: Verify each of the 5 horizons accurately
    summaries: List[str] = []
    for days, label in horizons:
        page.locator(f'.pmc-seg-btn[data-horizon="{days}"]').click()
        wait_settled(page, min_wait_ms=200)
        st = read_controls_state(page)
        math_map = read_math_drawer_map(page)
        exp_contrib, exp_target = expected_totals(25000, 500, days, 25)
        fan_texts = page.evaluate(
            """() => Array.from(document.querySelectorAll('#pmcFanChartSvg text')).map((t) => (t.textContent || '').trim())"""
        )
        checkpoint = page.locator("#pmcFanReadout .pmc-readout-cell").first.locator(".pmc-readout-val").inner_text().strip()

        if st["activeHorizons"] != [days]:
            failures.append(f"[{label}] activeHorizons={st['activeHorizons']} != [{days}]")
        if "Start" not in fan_texts or label not in fan_texts:
            failures.append(f"[{label}] x-axis labels missing Start/{label}: {fan_texts}")
        if checkpoint != label:
            failures.append(f"[{label}] fan readout checkpoint '{checkpoint}' != '{label}'")
        if fmt_usd_int(exp_contrib) not in (st["monthlyHint"] or ""):
            failures.append(f"[{label}] monthlyHint missing {fmt_usd_int(exp_contrib)}: '{st['monthlyHint']}'")
        if fmt_usd_int(exp_target) not in (st["targetHint"] or ""):
            failures.append(f"[{label}] targetHint missing {fmt_usd_int(exp_target)}: '{st['targetHint']}'")
        if math_map.get("Goal Target") != fmt_usd_int(exp_target):
            failures.append(f"[{label}] Math Goal Target {math_map.get('Goal Target')} != {fmt_usd_int(exp_target)}")
        summaries.append(f"{label}:contrib={fmt_usd_int(exp_contrib)},goal={fmt_usd_int(exp_target)}")

    evidence.append("All 5 horizons verified: " + "; ".join(summaries))
    return evidence, failures


def run_r30(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R30: Click all 5 Market Environment regime buttons; verify Hero rec/odds/watch-out respond sensibly (Bull >= Stress)."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    regimes = [
        ("all_weather", "All-Weather Blend"),
        ("bull", "Bull Market"),
        ("sideways", "Calm Sideways"),
        ("bear", "Bear Market"),
        ("stress", "Flash Crash Stress"),
    ]
    results: Dict[str, Dict[str, Any]] = {}

    for rid, rlabel in regimes:
        page.locator(f'.pmc-regime-btn[data-regime="{rid}"]').click()
        wait_settled(page, min_wait_ms=160)
        st = read_controls_state(page)
        last_api = tel.last_ok_api()
        rec = (last_api or {}).get("response", {}).get("bestRecommendation", {})
        odds_val = rec.get("goalSuccessProbPct")
        if st["activeRegimes"] != [rid]:
            failures.append(f"[{rid}] activeRegimes={st['activeRegimes']}")
        if rlabel.lower() not in (st["fanSub"] or "").lower():
            failures.append(f"[{rid}] fanSub missing '{rlabel}': '{st['fanSub']}'")
        if not st["watchOut"] or len(st["watchOut"]) < 15:
            failures.append(f"[{rid}] watchOut callout empty/too short: '{st['watchOut']}'")
        if odds_val is None or not math.isfinite(float(odds_val)):
            failures.append(f"[{rid}] non-finite hero odds: {odds_val}")
        results[rid] = {
            "name": st["heroName"],
            "odds": float(odds_val or 0.0),
            "oddsText": st["heroOddsText"],
            "watchOut": st["watchOut"],
        }

    bull_odds = results["bull"]["odds"]
    stress_odds = results["stress"]["odds"]
    bear_odds = results["bear"]["odds"]
    if bull_odds < stress_odds:
        failures.append(f"Bull odds ({bull_odds}%) < Stress odds ({stress_odds}%) for default balanced plan!")
    if bull_odds < bear_odds:
        failures.append(f"Bull odds ({bull_odds}%) < Bear odds ({bear_odds}%) for default balanced plan!")
    unique_odds = {round(v["odds"], 1) for v in results.values()}
    if len(unique_odds) < 3:
        failures.append(f"Regime switching produced suspiciously flat odds across 5 regimes: {results}")

    evidence.append(
        "Regimes: "
        + ", ".join(f"{k}={v['name']}({v['oddsText']})" for k, v in results.items())
        + f" | Bull({bull_odds}%) >= Stress({stress_odds}%)"
    )
    return evidence, failures


def run_r31(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R31: Direct number input torture on Starting Portfolio (empty, 0, -500, 1000, 500000, 9999999, abc) + blur/Enter."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    cases = [
        ("", 1000),
        ("0", 1000),
        ("-500", 1000),
        ("1000", 1000),
        ("500000", 500000),
        ("9999999", 500000),
        ("abc", 1000),
    ]
    enter_mismatches: List[str] = []
    blur_log: List[str] = []

    for raw, expected in cases:
        res = type_into_number_input(page, "#pmcPrincipalInput", raw, action="enter_then_blur")
        wait_settled(page, min_wait_ms=220)
        st = read_controls_state(page)
        nan_issues = check_dom_no_nan(page)
        if nan_issues:
            failures.extend([f"[principal='{raw}'] {x}" for x in nan_issues])

        # Check blur clamping strictly
        if st["principalInput"] != str(expected) or st["principalSlider"] != str(expected):
            failures.append(
                f"[principal='{raw}' blur] Expected clamped {expected}, got input='{st['principalInput']}', slider='{st['principalSlider']}'"
            )
        # Check Enter key commit/clamping behavior for out-of-range inputs!
        if raw in ("0", "-500", "9999999", ""):
            if res["after_enter"] != str(expected):
                enter_mismatches.append(f"raw='{raw}' -> after Enter='{res['after_enter']}' (expected '{expected}')")
        blur_log.append(f"'{raw}'->enter:'{res['after_enter']}'/blur:{st['principalInput']}")

    if enter_mismatches:
        failures.append(
            "Pressing Enter in #pmcPrincipalInput does not clamp/commit value (missing keydown Enter handler in buildNumberSliderControl): "
            + "; ".join(enter_mismatches)
        )

    evidence.append("Starting Portfolio inputs: " + ", ".join(blur_log))
    return evidence, failures


def run_r32(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R32: Boundary & invalid inputs into Monthly Addition (0, -50, 10000, 999999, 12.50) + blur; verify clamping & Total put in hint."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)  # principal=25000, horizon=365
    cases = [
        ("0", 0),
        ("-50", 0),
        ("10000", 10000),
        ("999999", 10000),
        ("12.50", 13),  # onChange rounds to Math.round(12.5)=13; input/slider/hint must agree!
    ]
    log: List[str] = []

    for raw, expected in cases:
        type_into_number_input(page, "#pmcMonthlyInput", raw, action="blur")
        wait_settled(page, min_wait_ms=220)
        st = read_controls_state(page)
        nan_issues = check_dom_no_nan(page)
        if nan_issues:
            failures.extend([f"[monthly='{raw}'] {x}" for x in nan_issues])

        exp_contrib, _ = expected_totals(25000, expected, 365, 25)
        if expected == 0:
            if "no monthly additions" not in (st["monthlyHint"] or "").lower():
                failures.append(f"[monthly='{raw}'] Expected one-time deposit hint, got '{st['monthlyHint']}'")
        else:
            if fmt_usd_int(exp_contrib) not in (st["monthlyHint"] or ""):
                failures.append(
                    f"[monthly='{raw}'] Expected Total put in {fmt_usd_int(exp_contrib)} in hint, got '{st['monthlyHint']}'"
                )

        if st["monthlyInput"] != str(expected):
            failures.append(
                f"[monthly='{raw}' blur] #pmcMonthlyInput='{st['monthlyInput']}' != rounded state {expected} (slider='{st['monthlySlider']}')"
            )
        log.append(f"'{raw}'->input:{st['monthlyInput']}/slider:{st['monthlySlider']}/hint:'{st['monthlyHint']}'")

    evidence.append("Monthly Addition inputs: " + " | ".join(log))
    return evidence, failures


def run_r33(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R33: Boundary & invalid inputs into Target Return (1, 5, 150, 500, -20) and Drop Comfort (1, 5, 40, 99); verify finite gauge SVG."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    target_cases = [("1", 5), ("5", 5), ("150", 150), ("500", 150), ("-20", 5)]
    dd_cases = [("1", 5), ("5", 5), ("40", 40), ("99", 40)]

    t_log: List[str] = []
    for raw, exp in target_cases:
        type_into_number_input(page, "#pmcTargetInput", raw, action="blur")
        wait_settled(page, min_wait_ms=220)
        st = read_controls_state(page)
        gauge = check_gauge_svg(page)
        nan_issues = check_dom_no_nan(page)
        if st["targetInput"] != str(exp) or st["targetSlider"] != str(exp):
            failures.append(f"[target='{raw}'] Expected {exp}, got input={st['targetInput']}, slider={st['targetSlider']}")
        if not gauge["ok"]:
            failures.append(f"[target='{raw}'] Broken gauge SVG: {gauge}")
        if nan_issues:
            failures.extend([f"[target='{raw}'] {x}" for x in nan_issues])
        t_log.append(f"{raw}->{st['targetInput']}(odds={gauge.get('text')},off={gauge.get('dashoffset')})")

    d_log: List[str] = []
    for raw, exp in dd_cases:
        type_into_number_input(page, "#pmcDrawdownInput", raw, action="blur")
        wait_settled(page, min_wait_ms=220)
        st = read_controls_state(page)
        gauge = check_gauge_svg(page)
        nan_issues = check_dom_no_nan(page)
        if st["drawdownInput"] != str(exp) or st["drawdownSlider"] != str(exp):
            failures.append(f"[drawdown='{raw}'] Expected {exp}, got input={st['drawdownInput']}, slider={st['drawdownSlider']}")
        if not gauge["ok"]:
            failures.append(f"[drawdown='{raw}'] Broken gauge SVG: {gauge}")
        if nan_issues:
            failures.extend([f"[drawdown='{raw}'] {x}" for x in nan_issues])
        d_log.append(f"{raw}->{st['drawdownInput']}(odds={gauge.get('text')},off={gauge.get('dashoffset')})")

    evidence.append("Target Return: " + ", ".join(t_log))
    evidence.append("Drop Comfort: " + ", ".join(d_log))
    return evidence, failures


def run_r34(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R34: Click Reset Defaults from heavily customized state (custom weights, 3Yr, Stress, $150k, 2500 runs); assert EVERY control resets."""
    evidence: List[str] = []
    failures: List[str] = []

    # Build heavily customized state
    set_slider_value(page, "#pmcPrincipalSlider", 150000)
    set_slider_value(page, "#pmcMonthlySlider", 2000)
    page.locator('.pmc-seg-btn[data-horizon="1095"]').click()
    set_slider_value(page, "#pmcTargetSlider", 80)
    set_slider_value(page, "#pmcDrawdownSlider", 30)
    page.locator('.pmc-regime-btn[data-regime="stress"]').click()
    page.locator('.pmc-seg-btn[data-paths="2500"]').click()
    drag_custom_slider(page, "sol_loop", 100)  # 0/0/0/100 custom weights
    page.locator("#pmcSimulateCustomBtn").click()
    wait_settled(page, min_wait_ms=260)

    before = read_controls_state(page)
    evidence.append(
        f"Before Reset: principal=${before['principalInput']}, horizon={before['activeHorizons']}, "
        f"regime={before['activeRegimes']}, depth={before['activeDepths']}, custom={before['customWeights']}, selected={before['selectedPortfolioId']}"
    )

    # Click Reset Defaults
    page.locator(".pmc-reset-link").click()
    wait_settled(page, min_wait_ms=260)

    after = read_controls_state(page)
    default_weights = {"stable_yield": 35, "sol_staking": 25, "jlp_fees": 25, "sol_loop": 15}

    if after["principalInput"] != "25000":
        failures.append(f"principalInput did not reset to 25000: {after['principalInput']}")
    if after["monthlyInput"] != "500":
        failures.append(f"monthlyInput did not reset to 500: {after['monthlyInput']}")
    if after["activeHorizons"] != [365]:
        failures.append(f"horizon did not reset to [365]: {after['activeHorizons']}")
    if after["targetInput"] != "25":
        failures.append(f"targetInput did not reset to 25: {after['targetInput']}")
    if after["drawdownInput"] != "15":
        failures.append(f"drawdownInput did not reset to 15: {after['drawdownInput']}")
    if after["activeRegimes"] != ["all_weather"]:
        failures.append(f"regime did not reset to ['all_weather']: {after['activeRegimes']}")
    if after["activePresets"] != ["balanced_growth"]:
        failures.append(f"preset highlight did not reset to ['balanced_growth']: {after['activePresets']}")
    if after["activeDepths"] != [1000]:
        failures.append(f"Simulation depth did not reset to [1000] default: got {after['activeDepths']}")
    if after["customWeights"] != default_weights:
        failures.append(f"Custom Mix weights did NOT reset to default {default_weights}: still {after['customWeights']}")
    if after["selectedPortfolioId"] == "custom":
        failures.append(f"Chart remained pinned on 'custom' after Reset Defaults")

    # Restore depth to 1000 so subsequent tests start cleanly even if Reset Defaults had a bug
    if after["activeDepths"] != [1000]:
        page.locator('.pmc-seg-btn[data-paths="1000"]').click()
        wait_settled(page, min_wait_ms=150)

    evidence.append(
        f"After Reset: principal=${after['principalInput']}, horizon={after['activeHorizons']}, "
        f"regime={after['activeRegimes']}, preset={after['activePresets']}, depth={after['activeDepths']}, custom={after['customWeights']}"
    )
    return evidence, failures


def run_r35(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R35: Test Simulation Depth toggles (1,000, 2,500, 5,000) + Re-Run Monte Carlo 3 times sequentially."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)

    for paths, formatted in ((2500, "2,500"), (5000, "5,000"), (1000, "1,000")):
        page.locator(f'.pmc-seg-btn[data-paths="{paths}"]').click()
        wait_settled(page, min_wait_ms=220, timeout_ms=15000)
        st = read_controls_state(page)
        last_api = tel.last_ok_api()
        api_paths = (last_api or {}).get("response", {}).get("pathsPerPortfolio")
        if st["activeDepths"] != [paths]:
            failures.append(f"Depth toggle {paths} not active: {st['activeDepths']}")
        if f"{formatted} paths" not in st["statusText"]:
            failures.append(f"Status pill missing '{formatted} paths': '{st['statusText']}'")
        if f"{formatted} Runs" not in st["histTitle"]:
            failures.append(f"Histogram title missing '{formatted} Runs': '{st['histTitle']}'")
        if api_paths != paths:
            failures.append(f"API pathsPerPortfolio={api_paths} != {paths}")
        evidence.append(f"Depth {formatted}: status='{st['statusText']}'")

    # Re-Run Monte Carlo 3 times sequentially
    seeds: List[int] = []
    for i in range(3):
        btn = page.locator("#pmcRerunBtn")
        if btn.is_disabled():
            failures.append(f"Re-Run button stuck disabled before run #{i + 1}")
        marker = tel.mark()
        btn.click()
        wait_settled(page, min_wait_ms=220)
        calls = tel.api_calls_since(marker)
        if not calls:
            failures.append(f"Re-Run #{i + 1} triggered no API call")
            continue
        seed_val = (calls[-1].get("response") or {}).get("seed")
        math_seed = read_math_drawer_map(page).get("PRNG Seed")
        if not isinstance(seed_val, int) or seed_val <= 0:
            failures.append(f"Re-Run #{i + 1} invalid seed: {seed_val}")
        else:
            seeds.append(seed_val)
        if str(seed_val) != math_seed:
            failures.append(f"Re-Run #{i + 1} Math Drawer PRNG Seed '{math_seed}' != API seed '{seed_val}'")
        if btn.is_disabled():
            failures.append(f"Re-Run button did not re-enable after run #{i + 1}")

    if len(set(seeds)) < 3:
        failures.append(f"Expected 3 distinct fresh seeds across 3 Re-Runs, got {seeds}")

    evidence.append(f"3 sequential Re-Runs produced distinct seeds: {seeds}; button re-enabled cleanly")
    return evidence, failures


def run_r36(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R36: Drag USD Yield Vaults to 100%; assert others=0% & sum=100%, Simulate My Mix -> low risk/drawdown."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    drag = drag_custom_slider(page, "stable_yield", 100)
    if drag["sum"] != 100:
        failures.append(f"Expected sum===100 after dragging stable_yield=100, got {drag}")
    if drag["weights"] != {"stable_yield": 100, "sol_staking": 0, "jlp_fees": 0, "sol_loop": 0}:
        failures.append(f"Expected 100/0/0/0 weights, got {drag['weights']}")
    if drag["totalText"] != "Total allocation: 100%":
        failures.append(f"Unexpected total label: '{drag['totalText']}'")

    page.locator("#pmcSimulateCustomBtn").click()
    wait_settled(page, min_wait_ms=240)

    st = read_controls_state(page)
    last_api = tel.last_ok_api()
    portfolios = (last_api or {}).get("response", {}).get("portfolios", [])
    custom_p = next((p for p in portfolios if p.get("id") == "custom"), None)

    card_info = page.evaluate(
        """() => {
          const c = document.querySelector('.pmc-portfolio-card[data-portfolio-id="custom"]');
          if (!c) return null;
          return {
            selected: c.classList.contains('is-selected'),
            footer: (c.querySelector('.pmc-card-footer')?.textContent || '').trim(),
            risk: (c.querySelector('.pmc-card-badges')?.textContent || '').trim(),
            chips: Array.from(c.querySelectorAll('.pmc-alloc-chip')).map((x) => (x.textContent || '').trim()),
          };
        }"""
    )

    if not card_info or not card_info["selected"] or "Showing in charts" not in card_info["footer"]:
        failures.append(f"Your Custom Mix card not selected after Simulate My Mix: {card_info}")
    if "Low Risk" not in (card_info or {}).get("risk", ""):
        failures.append(f"Expected Low Risk pill for 100% USD Vaults, got '{(card_info or {}).get('risk')}'")
    if (card_info or {}).get("chips") != ["USD Yield Vaults 100%"]:
        failures.append(f"Expected ['USD Yield Vaults 100%'] chip, got {(card_info or {}).get('chips')}")
    if st["fanTitle"] != "Projected Paths for Your Custom Mix":
        failures.append(f"Fan chart title mismatch: '{st['fanTitle']}'")
    if not custom_p:
        failures.append("Missing 'custom' portfolio in API response")
    else:
        dd = float(custom_p["metrics"]["expectedMaxDrawdownPct"])
        p90 = float(custom_p["metrics"]["p90EndUsd"])
        ctx["r36_usd_dd"] = dd
        ctx["r36_usd_p90"] = p90
        if dd >= 5.0:
            failures.append(f"Expected low drawdown (<5%) for 100% USD Vaults, got {dd}%")
        evidence.append(f"100% USD Vaults: weights={drag['weights']}, risk={card_info['risk']}, dd=-{dd}%, p90=${round(p90):,}")

    return evidence, failures


def run_r37(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R37: Drag SOL/JLP Growth Loops to 100%; Simulate My Mix -> higher upside & higher drop risk than 100% USD vaults."""
    evidence: List[str] = []
    failures: List[str] = []

    drag = drag_custom_slider(page, "sol_loop", 100)
    if drag["sum"] != 100:
        failures.append(f"Expected sum===100 after dragging sol_loop=100, got {drag}")
    if drag["weights"] != {"stable_yield": 0, "sol_staking": 0, "jlp_fees": 0, "sol_loop": 100}:
        failures.append(f"Expected 0/0/0/100 weights, got {drag['weights']}")

    page.locator("#pmcSimulateCustomBtn").click()
    wait_settled(page, min_wait_ms=240)

    st = read_controls_state(page)
    last_api = tel.last_ok_api()
    portfolios = (last_api or {}).get("response", {}).get("portfolios", [])
    custom_p = next((p for p in portfolios if p.get("id") == "custom"), None)

    card_info = page.evaluate(
        """() => {
          const c = document.querySelector('.pmc-portfolio-card[data-portfolio-id="custom"]');
          if (!c) return null;
          return {
            selected: c.classList.contains('is-selected'),
            footer: (c.querySelector('.pmc-card-footer')?.textContent || '').trim(),
            risk: (c.querySelector('.pmc-card-badges')?.textContent || '').trim(),
            chips: Array.from(c.querySelectorAll('.pmc-alloc-chip')).map((x) => (x.textContent || '').trim()),
          };
        }"""
    )

    if not card_info or not card_info["selected"] or "Showing in charts" not in card_info["footer"]:
        failures.append(f"Your Custom Mix not selected after 100% Loops simulate: {card_info}")
    if "High Risk" not in (card_info or {}).get("risk", ""):
        failures.append(f"Expected High Risk pill for 100% Growth Loops, got '{(card_info or {}).get('risk')}'")
    if (card_info or {}).get("chips") != ["SOL/JLP Growth Loops 100%"]:
        failures.append(f"Expected ['SOL/JLP Growth Loops 100%'] chip, got {(card_info or {}).get('chips')}")
    if st["fanTitle"] != "Projected Paths for Your Custom Mix":
        failures.append(f"Fan chart title mismatch: '{st['fanTitle']}'")

    if not custom_p:
        failures.append("Missing 'custom' portfolio in API response")
    else:
        loop_dd = float(custom_p["metrics"]["expectedMaxDrawdownPct"])
        loop_p90 = float(custom_p["metrics"]["p90EndUsd"])
        usd_dd = ctx.get("r36_usd_dd")
        usd_p90 = ctx.get("r36_usd_p90")
        if usd_p90 is not None and not (loop_p90 > usd_p90):
            failures.append(f"100% Loops p90 (${round(loop_p90):,}) NOT > 100% USD p90 (${round(usd_p90):,})")
        if usd_dd is not None and not (loop_dd > usd_dd):
            failures.append(f"100% Loops drawdown ({loop_dd}%) NOT > 100% USD drawdown ({usd_dd}%)")
        evidence.append(
            f"100% Growth Loops: risk={card_info['risk']}, p90=${round(loop_p90):,} > USD ${round(usd_p90 or 0):,}, "
            f"dd=-{loop_dd}% > USD -{usd_dd}%"
        )

    return evidence, failures


def run_r38(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R38: 5 custom mix combinations (50/50, 25/25/25/25, 0/100/0/0, 0/0/100/0, 10/20/30/40) — sum===100% on every drag & color-dot parity."""
    evidence: List[str] = []
    failures: List[str] = []

    def assert_drag_seq(name: str, steps: List[Tuple[str, int]], expected: Dict[str, int]) -> None:
        last_res: Dict[str, Any] = {}
        for bucket, val in steps:
            last_res = drag_custom_slider(page, bucket, val)
            if last_res["sum"] != 100:
                failures.append(f"[{name}] After drag {bucket}={val}, sum={last_res['sum']} != 100 ({last_res['weights']})")
        if last_res.get("weights") != expected:
            failures.append(f"[{name}] Final weights {last_res.get('weights')} != expected {expected}")
        else:
            evidence.append(f"{name}={list(last_res['weights'].values())}")

    # 1) 0/100/0/0
    assert_drag_seq("0/100/0/0", [("sol_staking", 100)], {"stable_yield": 0, "sol_staking": 100, "jlp_fees": 0, "sol_loop": 0})
    # 2) 50/50/0/0 (from 0/100/0/0 drag stable_yield to 50)
    assert_drag_seq("50/50/0/0", [("stable_yield", 50)], {"stable_yield": 50, "sol_staking": 50, "jlp_fees": 0, "sol_loop": 0})
    # 3) 0/0/100/0
    assert_drag_seq("0/0/100/0", [("jlp_fees", 100)], {"stable_yield": 0, "sol_staking": 0, "jlp_fees": 100, "sol_loop": 0})
    # 4) 25/25/25/25 (from 0/0/100/0 drag jlp_fees->0 => 34/33/0/33, then jlp_fees->25 => 25/25/25/25)
    assert_drag_seq(
        "25/25/25/25",
        [("jlp_fees", 0), ("jlp_fees", 25)],
        {"stable_yield": 25, "sol_staking": 25, "jlp_fees": 25, "sol_loop": 25},
    )
    # 5) 10/20/30/40 via pure slider drags:
    #    sol_loop=100 -> 0/0/0/100
    #    jlp_fees=43 -> 0/0/43/57
    #    sol_staking=22 -> 0/22/34/44  (wait: check exact rounding!)
    #    Let's trace: 43/100*78=33.54, 57/100*78=44.46 => 0/22/34/44
    #    stable_yield=10 -> remaining 90; 22*0.9=19.8, 34*0.9=30.6, 44*0.9=39.6 => floors 19,30,39 (sum 88, +2 => 20,31,39)
    #    To land cleanly on exact 10/20/30/40:
    #    sol_loop=100 -> 0/0/0/100
    #    jlp_fees=43 -> 0/0/43/57
    #    sol_staking=23 -> remaining 77; 43*0.77=33.11, 57*0.77=43.89 => 0/23/33/44
    #    stable_yield=10 -> remaining 90; 23*0.9=20.7, 33*0.9=29.7, 44*0.9=39.6 => floors 20,29,39 (sum 88, +2 to 20.7 & 29.7 => 21,30,39)
    #    Try jlp_fees=42 -> 0/0/42/58; sol_staking=22 -> 42*0.78=32.76, 58*0.78=45.24 => 0/22/33/45
    #    stable_yield=10 -> 22*0.9=19.8, 33*0.9=29.7, 45*0.9=40.5 => floors 19,29,40 (sum 88, +2 to .8 & .7 => 20,30,40)!! EXACT!
    assert_drag_seq(
        "10/20/30/40",
        [("sol_loop", 100), ("jlp_fees", 42), ("sol_staking", 22), ("stable_yield", 10)],
        {"stable_yield": 10, "sol_staking": 20, "jlp_fees": 30, "sol_loop": 40},
    )

    # Simulate 10/20/30/40 so all 4 buckets appear on Your Custom Mix card and verify color-dot parity across ALL 6 cards
    page.locator("#pmcSimulateCustomBtn").click()
    wait_settled(page, min_wait_ms=240)

    color_check = page.evaluate(
        """() => {
          const builderColors = {};
          document.querySelectorAll('#pmcCustomMixBuilder .pmc-mix-item').forEach((item) => {
            const labelEl = item.querySelector('.pmc-mix-name span:last-child');
            const dotEl = item.querySelector('.pmc-alloc-dot');
            if (labelEl && dotEl) {
              builderColors[(labelEl.textContent || '').trim()] = window.getComputedStyle(dotEl).backgroundColor;
            }
          });
          const mismatches = [];
          let checkedDots = 0;
          document.querySelectorAll('.pmc-portfolio-card').forEach((card) => {
            const pid = card.dataset.portfolioId;
            card.querySelectorAll('.pmc-alloc-chip').forEach((chip) => {
              const dot = chip.querySelector('.pmc-alloc-dot');
              const txt = (chip.querySelector('span:last-child')?.textContent || '').trim();
              const label = txt.replace(/\\s+\\d+%$/, '').trim();
              const col = dot ? window.getComputedStyle(dot).backgroundColor : '';
              checkedDots += 1;
              if (builderColors[label] && builderColors[label] !== col) {
                mismatches.push(`${pid}:${label} card=${col} vs builder=${builderColors[label]}`);
              } else if (!builderColors[label]) {
                mismatches.push(`${pid}: unknown label '${label}'`);
              }
            });
          });
          return { builderColors, checkedDots, mismatches };
        }"""
    )

    if color_check["checkedDots"] < 10:
        failures.append(f"Too few comparison card allocation dots checked: {color_check['checkedDots']}")
    if color_check["mismatches"]:
        failures.append("Color-dot mismatches: " + "; ".join(color_check["mismatches"]))
    evidence.append(f"Color-dot parity verified across {color_check['checkedDots']} comparison card chips (4 sleeves)")
    return evidence, failures


def run_r39(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R39: Switching between Your Custom Mix and curated cards preserves custom slider weights."""
    evidence: List[str] = []
    failures: List[str] = []

    expected_weights = {"stable_yield": 10, "sol_staking": 20, "jlp_fees": 30, "sol_loop": 40}
    curated_ids = ["safe_vaults", "kelly_growth_loops", "balanced_all_weather", "jlp_fee_harvester", "custom"]

    for pid in curated_ids:
        page.locator(f'.pmc-portfolio-card[data-portfolio-id="{pid}"]').click()
        page.wait_for_timeout(120)
        st = read_controls_state(page)
        if st["customWeights"] != expected_weights:
            failures.append(f"After clicking '{pid}', customWeights mutated to {st['customWeights']} (expected {expected_weights})")
        if st["selectedPortfolioId"] != pid:
            failures.append(f"Clicking card '{pid}' did not select it (got '{st['selectedPortfolioId']}')")

    # Verify custom card still shows 10/20/30/40 chips
    custom_chips = page.evaluate(
        """() => Array.from(document.querySelectorAll('.pmc-portfolio-card[data-portfolio-id="custom"] .pmc-alloc-chip')).map((x) => (x.textContent || '').trim())"""
    )
    expected_chips = [
        "USD Yield Vaults 10%",
        "SOL Staking (LSTs) 20%",
        "JLP Fee Harvester 30%",
        "SOL/JLP Growth Loops 40%",
    ]
    if custom_chips != expected_chips:
        failures.append(f"Custom card chips mismatch after round-trip: {custom_chips} != {expected_chips}")

    evidence.append(f"Switched across {len(curated_ids)} cards; custom weights preserved at {expected_weights}")
    return evidence, failures


def check_optimizer_roundtrip(page: Page, tel: BrowserTelemetry, seed: int, width: int) -> str:
    """[MOCK / SYNTHETIC] Fixed allocations and seeded paths via the local optimizer and UI."""
    tab = page.context.new_page()
    tab.set_viewport_size({"width": width, "height": 900})
    tab.emulate_media(reduced_motion="reduce")
    tel.attach(tab)
    try:
        tiny = width == 320
        mix = [33.3, 33.3, 33.3, 0.1] if tiny else [24.2, 0, 75.8, 0]
        wallet = dict(zip(BUCKET_KEYS, [30.4, 39.4, 30.1, 0.1] if tiny else [28.9, 0, 71.1, 0]))
        origin = page.evaluate("location.origin")
        weights = ",".join(map(str, mix))
        tab.goto(f"{origin}/?view=portfolio&seed={seed}&portfolio=custom&weights={weights}", wait_until="domcontentloaded")
        wait_settled(tab, min_wait_ms=0)
        tab.click("#pmcStudio .analysis-toggle")
        tab.evaluate("walletWeights => window.switchView('portfolio', {walletWeights})", wallet)
        tab.wait_for_selector("#pmcWalletBenchmarkCard")
        original = tab.evaluate("TurgaliumPortfolioStudio.buildShareUrl()")
        with tab.expect_response("**/portfolio-monte-carlo/optimize") as response:
            tab.locator("#pmcOptimizeMixBtn").click()
        request = response.value.request.post_data_json
        assert request["customWeights"] == dict(zip(BUCKET_KEYS, mix)), request
        assert request["currentWalletWeights"] == wallet and request["seed"] == seed, request
        result = response.value.json()
        check = result["validation"]
        delta = check["optimizedOnlyWins"] - check["baselineOnlyWins"]
        direction = "higher" if delta > 0 else "lower" if delta < 0 else "Same success rate"
        banner = tab.locator("#pmcOptimizeValidation")
        banner.wait_for(state="visible")
        assert direction in banner.inner_text(), (check, banner.inner_text())
        assert result["baselineBestPortfolioName"] in banner.inner_text()
        assert tab.evaluate("""() =>
          document.querySelector('#pmcOptimizeBanner').getBoundingClientRect().top >=
            document.querySelector('.app-topbar').getBoundingClientRect().bottom &&
          document.documentElement.scrollWidth <= innerWidth
        """), f"Optimizer obscured or overflowing at {width}px"
        # The goal line belongs between the last non-goal bin and the first goal bin.
        assert tab.locator("#pmcHistogramSvg").evaluate("""svg => {
          const bars = Array.from(svg.querySelectorAll('rect[role="button"]'));
          const idx = bars.findIndex(b => b.getAttribute('fill') === 'var(--allow)');
          const line = svg.querySelector('line[data-goal-edge="true"][stroke="var(--allow)"]');
          if (idx < 1 || !line) return false;
          const prev = bars[idx - 1].getBBox();
          const edge = (prev.x + prev.width + bars[idx].getBBox().x) / 2;
          return Math.abs(edge - Number(line.getAttribute('x1'))) < 0.2;
        }"""), "Goal line is detached from the first goal bin"
        selected = result["optimizedWeights"]
        assert read_controls_state(tab)["customWeights"] == selected, selected
        shared = tab.evaluate("TurgaliumPortfolioStudio.buildShareUrl()")
        tab.locator("#pmcOptimizeUndoBtn").click()
        wait_settled(tab, min_wait_ms=0)
        assert tab.evaluate("TurgaliumPortfolioStudio.buildShareUrl()") == original
        assert not banner.is_visible()
        with tab.expect_response("**/portfolio-monte-carlo") as replay:
            tab.goto(shared, wait_until="domcontentloaded")
        replay_request = replay.value.request.post_data_json
        assert replay_request["customWeights"] == selected and replay_request["seed"] == seed, replay_request
        assert replay_request["riskProfile"] == "custom" and "currentWalletWeights" not in replay_request
        return f"[MOCK / SYNTHETIC] {width}px seed {seed}, second sample {direction}, shared and restored {selected}"
    finally:
        tab.close()


def run_r40(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R40: Clicking Your Custom Mix + tweaking sliders + pressing Simulate My Mix updates cleanly with zero duplicate DOM nodes."""
    evidence: List[str] = []
    failures: List[str] = []

    def dom_metrics() -> Dict[str, int]:
        return page.evaluate(
            """() => {
              const root = document.getElementById('portfolioMonteCarloRoot');
              return {
                studios: document.querySelectorAll('#pmcStudio').length,
                heroes: document.querySelectorAll('#pmcHeroCard').length,
                fanSvgs: document.querySelectorAll('#pmcFanChartSvg').length,
                histSvgs: document.querySelectorAll('#pmcHistogramSvg').length,
                cards: document.querySelectorAll('.pmc-portfolio-card').length,
                customSliders: document.querySelectorAll('input[data-custom-bucket]').length,
                tooltips: document.querySelectorAll('.pmc-tooltip').length,
                totalNodes: root ? root.querySelectorAll('*').length : 0,
              };
            }"""
        )

    before_dom = dom_metrics()

    # Cycle 1 & Cycle 2: click Your Custom Mix, tweak sliders, press Simulate My Mix
    for cycle, target_stable in ((1, 60), (2, 40)):
        page.locator('.pmc-portfolio-card[data-portfolio-id="custom"]').click()
        page.wait_for_timeout(80)
        drag_custom_slider(page, "stable_yield", target_stable)
        drag_custom_slider(page, "jlp_fees", 30)
        page.locator("#pmcSimulateCustomBtn").click()
        wait_settled(page, min_wait_ms=260)

    after_dom = dom_metrics()
    st = read_controls_state(page)

    for key, expected_cnt in (
        ("studios", 1),
        ("heroes", 1),
        ("fanSvgs", 1),
        ("histSvgs", 1),
        ("cards", 6),
        ("customSliders", 4),
        ("tooltips", 2),
    ):
        if after_dom[key] != expected_cnt:
            failures.append(f"Duplicate/missing DOM element '{key}': got {after_dom[key]} != {expected_cnt}")

    node_delta = after_dom["totalNodes"] - before_dom["totalNodes"]
    if node_delta > 40:
        failures.append(f"Suspicious DOM node growth after custom mix cycles: before={before_dom['totalNodes']}, after={after_dom['totalNodes']} (+{node_delta})")

    if st["fanTitle"] != "Projected Paths for Your Custom Mix":
        failures.append(f"Fan title did not stay on Your Custom Mix: '{st['fanTitle']}'")
    if st["customWeights"]["jlp_fees"] != 30:
        failures.append(f"Expected jlp_fees=30 after cycle 2, got {st['customWeights']}")

    evidence.append(
        f"2 tweak+simulate cycles complete; DOM counts stable (before={before_dom['totalNodes']}, after={after_dom['totalNodes']}, delta={node_delta:+d}); weights={st['customWeights']}"
    )
    for seed, width in ((0, 1440), (1, 390), (9, 320)):
        evidence.append(check_optimizer_roundtrip(page, tel, seed, width))
    return evidence, failures


def run_r41(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R41: Click Try This Change on 1st winning lever; assert controls patch accurately, Undo appears & odds update in promised direction."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)
    before_st = read_controls_state(page)
    last_api = tel.last_ok_api()
    before_resp = (last_api or {}).get("response", {})
    before_odds = float(before_resp.get("bestRecommendation", {}).get("goalSuccessProbPct", 0))
    levers = before_resp.get("winningLevers", [])

    if not levers:
        failures.append("No winningLevers returned for default Balanced Growth plan")
        return evidence, failures

    lever0 = levers[0]
    patch = lever0.get("patch", {})
    promised_delta = float(lever0.get("deltaGoalSuccessProbPct", 0))

    ctx["r41_before_st"] = before_st
    ctx["r41_before_odds"] = before_odds
    ctx["r41_lever0"] = lever0

    btn0 = page.locator("#pmcLeversGrid .pmc-lever-btn").first
    btn0.scroll_into_view_if_needed()
    btn0.click()
    wait_settled(page, min_wait_ms=260)

    after_st = read_controls_state(page)
    after_resp = (tel.last_ok_api() or {}).get("response", {})
    after_odds = float(after_resp.get("bestRecommendation", {}).get("goalSuccessProbPct", 0))

    if not after_st["bannerVisible"]:
        failures.append("Undo/Applied banner did not appear after clicking 1st lever")
    if lever0.get("title", "") not in after_st["bannerText"]:
        failures.append(f"Banner text '{after_st['bannerText']}' missing lever title '{lever0.get('title')}'")
    if not page.locator(".pmc-undo-btn").is_visible():
        failures.append("Undo Change button not visible")

    # Verify patch fields applied to DOM controls
    if "horizonDays" in patch and after_st["activeHorizons"] != [patch["horizonDays"]]:
        failures.append(f"horizonDays patch {patch['horizonDays']} not applied: {after_st['activeHorizons']}")
    if "monthlyContributionUsd" in patch and after_st["monthlyInput"] != str(round(patch["monthlyContributionUsd"])):
        failures.append(f"monthlyContributionUsd patch {patch['monthlyContributionUsd']} not applied: {after_st['monthlyInput']}")
    if "targetReturnPct" in patch and after_st["targetInput"] != str(round(patch["targetReturnPct"])):
        failures.append(f"targetReturnPct patch {patch['targetReturnPct']} not applied: {after_st['targetInput']}")
    if "maxDrawdownTolerancePct" in patch and after_st["drawdownInput"] != str(round(patch["maxDrawdownTolerancePct"])):
        failures.append(f"maxDrawdownTolerancePct patch {patch['maxDrawdownTolerancePct']} not applied: {after_st['drawdownInput']}")
    if "regimeFocus" in patch and after_st["activeRegimes"] != [patch["regimeFocus"]]:
        failures.append(f"regimeFocus patch {patch['regimeFocus']} not applied: {after_st['activeRegimes']}")

    # Verify odds moved in the direction promised
    actual_delta = round(after_odds - before_odds, 1)
    if promised_delta > 0 and after_odds <= before_odds:
        failures.append(
            f"Lever '{lever0.get('title')}' promised +{promised_delta}% odds, but odds went {before_odds}% -> {after_odds}%"
        )
    elif promised_delta > 0 and abs(actual_delta - promised_delta) > 2.5:
        failures.append(
            f"Lever '{lever0.get('title')}' promised +{promised_delta}%, actual delta {actual_delta:+.1f}% (drift > 2.5%)"
        )

    evidence.append(
        f"Applied lever #1 '{lever0.get('title')}' (patch={patch}): odds {before_odds}% -> {after_odds}% "
        f"(actual {actual_delta:+.1f}%, promised {promised_delta:+.1f}%); Undo banner visible"
    )
    return evidence, failures


def run_r42(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R42: Click Undo Change; assert exact previous inputs AND odds restore cleanly."""
    evidence: List[str] = []
    failures: List[str] = []

    before_st = ctx.get("r41_before_st")
    before_odds = ctx.get("r41_before_odds")
    if not before_st:
        failures.append("Missing R41 snapshot context")
        return evidence, failures

    page.locator(".pmc-undo-btn").click()
    wait_settled(page, min_wait_ms=260)

    restored = read_controls_state(page)
    after_resp = (tel.last_ok_api() or {}).get("response", {})
    restored_odds = float(after_resp.get("bestRecommendation", {}).get("goalSuccessProbPct", -1))

    if restored["bannerVisible"]:
        failures.append("Applied lever banner remained visible after clicking Undo Change")
    for field_name in ("principalInput", "monthlyInput", "targetInput", "drawdownInput", "activeHorizons", "activeRegimes", "activePresets"):
        if restored[field_name] != before_st[field_name]:
            failures.append(f"Undo did not restore {field_name}: got {restored[field_name]} != {before_st[field_name]}")
    if abs(restored_odds - float(before_odds)) > 0.05:
        failures.append(f"Undo did not restore exact odds: got {restored_odds}% != {before_odds}%")
    if restored["heroOddsText"] != before_st["heroOddsText"]:
        failures.append(f"Undo did not restore hero odds text: {restored['heroOddsText']} != {before_st['heroOddsText']}")

    evidence.append(
        f"Undo restored exact inputs (horizon={restored['activeHorizons']}, monthly=${restored['monthlyInput']}, "
        f"target=+{restored['targetInput']}%) and exact odds {restored_odds}% == {before_odds}%"
    )
    return evidence, failures


def run_r43(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R43: Apply lever #2, then lever #3 sequentially, then click Reset Defaults; verify clean state machine."""
    evidence: List[str] = []
    failures: List[str] = []

    btns = page.locator("#pmcLeversGrid .pmc-lever-btn")
    cnt1 = btns.count()
    if cnt1 < 2:
        failures.append(f"Expected >= 2 levers before lever #2 click, got {cnt1}")
        return evidence, failures

    title2 = page.locator("#pmcLeversGrid .pmc-lever-card").nth(1).locator(".pmc-lever-title").inner_text().strip()
    btns.nth(1).scroll_into_view_if_needed()
    btns.nth(1).click()
    wait_settled(page, min_wait_ms=260)

    st_after_2 = read_controls_state(page)
    if not st_after_2["bannerVisible"] or title2 not in st_after_2["bannerText"]:
        failures.append(f"Banner after lever #2 mismatch: visible={st_after_2['bannerVisible']}, text='{st_after_2['bannerText']}'")

    # Now apply lever #3 (index 2 if present, else last available)
    cnt2 = page.locator("#pmcLeversGrid .pmc-lever-btn").count()
    if cnt2 == 0:
        failures.append("No lever buttons available after applying lever #2")
        return evidence, failures
    idx3 = 2 if cnt2 >= 3 else cnt2 - 1
    title3 = page.locator("#pmcLeversGrid .pmc-lever-card").nth(idx3).locator(".pmc-lever-title").inner_text().strip()
    page.locator("#pmcLeversGrid .pmc-lever-btn").nth(idx3).scroll_into_view_if_needed()
    page.locator("#pmcLeversGrid .pmc-lever-btn").nth(idx3).click()
    wait_settled(page, min_wait_ms=260)

    st_after_3 = read_controls_state(page)
    if not st_after_3["bannerVisible"] or title3 not in st_after_3["bannerText"]:
        failures.append(f"Banner after lever #3 mismatch: visible={st_after_3['bannerVisible']}, text='{st_after_3['bannerText']}'")

    # Click Reset Defaults
    page.locator(".pmc-reset-link").click()
    wait_settled(page, min_wait_ms=260)

    st_reset = read_controls_state(page)
    if st_reset["bannerVisible"]:
        failures.append(f"Phantom Undo banner remained visible after Reset Defaults: '{st_reset['bannerText']}'")
    if st_reset["activePresets"] != ["balanced_growth"]:
        failures.append(f"Balanced Growth preset not active after Reset Defaults: {st_reset['activePresets']}")
    if st_reset["principalInput"] != "25000" or st_reset["monthlyInput"] != "500" or st_reset["activeHorizons"] != [365] or st_reset["targetInput"] != "25" or st_reset["drawdownInput"] != "15":
        failures.append(f"Controls did not cleanly reset after lever chain: {st_reset}")

    disabled_btns = page.evaluate(
        """() => Array.from(document.querySelectorAll('#portfolioMonteCarloRoot button:disabled')).map((b) => b.id || b.className)"""
    )
    if disabled_btns:
        failures.append(f"Stuck disabled buttons after Reset Defaults: {disabled_btns}")

    evidence.append(f"Chained lever #2 ('{title2}') -> lever #3 ('{title3}') -> Reset Defaults; zero phantom banner, zero stuck buttons")
    return evidence, failures


def run_r44(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R44: Click EVERY ONE of the 6 Portfolio Comparison Cards; verify Showing in charts, Fan/Histogram titles & <select> sync."""
    evidence: List[str] = []
    failures: List[str] = []

    cards_meta = page.evaluate(
        """() => Array.from(document.querySelectorAll('.pmc-portfolio-card')).map((c) => ({
          id: c.dataset.portfolioId,
          name: (c.querySelector('.pmc-card-name')?.textContent || '').trim(),
        }))"""
    )
    if len(cards_meta) != 6:
        failures.append(f"Expected 6 portfolio comparison cards, got {len(cards_meta)}")
        return evidence, failures

    toggle = page.locator('.pmc-compare-toggle')
    for step, expanded in enumerate((False, True, False)):
        if step:
            toggle.press("Enter")
        if toggle.get_attribute("aria-expanded") != str(expanded).lower():
            failures.append(f"Comparison disclosure state should be {expanded}")
        cards = page.locator('.pmc-portfolio-card')
        visible_stats = cards.locator('.pmc-stat-item:visible').count()
        if visible_stats != len(cards_meta) * (4 if expanded else 2):
            failures.append(f"Unexpected number of visible metrics with expanded={expanded}: {visible_stats}")
        if cards.locator('.pmc-card-note-line:visible', has_text="Watch out").count() != len(cards_meta):
            failures.append(f"Every comparison must show risk notes with expanded={expanded}")

    for meta in cards_meta:
        pid = meta["id"]
        name = meta["name"]
        card = page.locator(f'.pmc-portfolio-card[data-portfolio-id="{pid}"]')
        card.scroll_into_view_if_needed()
        card.click()
        page.wait_for_timeout(100)

        check = page.evaluate(
            """(pid) => {
              const all = Array.from(document.querySelectorAll('.pmc-portfolio-card'));
              const selected = all.filter((c) => c.classList.contains('is-selected')).map((c) => c.dataset.portfolioId);
              const target = all.find((c) => c.dataset.portfolioId === pid);
              const footer = target ? (target.querySelector('.pmc-card-footer')?.textContent || '').trim() : '';
              const ariaPressed = target ? target.getAttribute('aria-pressed') : null;
              const selectVal = document.getElementById('pmcChartPortfolioSelect')?.value || '';
              const fanTitle = (document.querySelector('#pmcFanCard .pmc-chart-title')?.textContent || '').trim();
              const histTitle = (document.querySelector('#pmcHistCard .pmc-chart-title')?.textContent || '').trim();
              return { selected, footer, ariaPressed, selectVal, fanTitle, histTitle };
            }""",
            pid,
        )
        if check["selected"] != [pid] or check["ariaPressed"] != "true":
            failures.append(f"[{pid}] Selection mismatch: {check}")
        if "Showing in charts" not in check["footer"]:
            failures.append(f"[{pid}] Footer missing 'Showing in charts': '{check['footer']}'")
        if check["fanTitle"] != f"Projected Paths for {name}":
            failures.append(f"[{pid}] Fan title '{check['fanTitle']}' != 'Projected Paths for {name}'")
        if f"({name})" not in check["histTitle"]:
            failures.append(f"[{pid}] Histogram title '{check['histTitle']}' missing '({name})'")
        if check["selectVal"] != pid:
            failures.append(f"[{pid}] Dropdown value '{check['selectVal']}' != '{pid}'")

    ctx["r44_cards_meta"] = cards_meta
    evidence.append("All 6 cards clicked & synced: " + ", ".join(m["name"] for m in cards_meta))
    return evidence, failures


def run_r45(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R45: Change Fan Chart portfolio <select> dropdown directly; verify reverse sync to cards, Fan & Histogram titles."""
    evidence: List[str] = []
    failures: List[str] = []

    cards_meta = ctx.get("r44_cards_meta") or page.evaluate(
        """() => Array.from(document.querySelectorAll('.pmc-portfolio-card')).map((c) => ({
          id: c.dataset.portfolioId,
          name: (c.querySelector('.pmc-card-name')?.textContent || '').trim(),
        }))"""
    )
    select_loc = page.locator("#pmcChartPortfolioSelect")
    select_loc.scroll_into_view_if_needed()

    # Reverse order so every select_option changes value
    for meta in reversed(cards_meta):
        pid = meta["id"]
        name = meta["name"]
        select_loc.select_option(value=pid)
        page.wait_for_timeout(80)

        check = page.evaluate(
            """(pid) => {
              const all = Array.from(document.querySelectorAll('.pmc-portfolio-card'));
              const selected = all.filter((c) => c.classList.contains('is-selected')).map((c) => c.dataset.portfolioId);
              const target = all.find((c) => c.dataset.portfolioId === pid);
              const footer = target ? (target.querySelector('.pmc-card-footer')?.textContent || '').trim() : '';
              const fanTitle = (document.querySelector('#pmcFanCard .pmc-chart-title')?.textContent || '').trim();
              const histTitle = (document.querySelector('#pmcHistCard .pmc-chart-title')?.textContent || '').trim();
              const jumpVisible = !document.querySelector('.pmc-jump-top-btn')?.classList.contains('pmc-hidden');
              return { selected, footer, fanTitle, histTitle, jumpVisible };
            }""",
            pid,
        )
        if check["selected"] != [pid]:
            failures.append(f"[select={pid}] Active card did not reverse-sync: {check['selected']}")
        if "Showing in charts" not in check["footer"]:
            failures.append(f"[select={pid}] Card footer missing 'Showing in charts': '{check['footer']}'")
        if check["fanTitle"] != f"Projected Paths for {name}":
            failures.append(f"[select={pid}] Fan title '{check['fanTitle']}' != 'Projected Paths for {name}'")
        if f"({name})" not in check["histTitle"]:
            failures.append(f"[select={pid}] Hist title '{check['histTitle']}' missing '({name})'")

    # Test Back to Top Pick button if non-top portfolio is selected
    top_id = (tel.last_ok_api() or {}).get("response", {}).get("bestRecommendation", {}).get("portfolioId")
    non_top = next((m["id"] for m in cards_meta if m["id"] != top_id), None)
    if non_top:
        select_loc.select_option(value=non_top)
        page.wait_for_timeout(80)
        jump_btn = page.locator(".pmc-jump-top-btn")
        if not jump_btn.is_visible():
            failures.append("Back to Top Pick button did not appear when non-top portfolio selected via dropdown")
        else:
            jump_btn.click()
            page.wait_for_timeout(80)
            if select_loc.input_value() != top_id:
                failures.append(f"Back to Top Pick did not return to '{top_id}': got '{select_loc.input_value()}'")

    evidence.append(f"Dropdown reverse-synced all {len(cards_meta)} portfolios + Back to Top Pick -> '{top_id}'")
    return evidence, failures


def run_r46(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R46: Fan Chart interactive hover sweep across 8 horizontal positions (10%–90%) + mouseleave cleanup."""
    evidence: List[str] = []
    failures: List[str] = []

    fan_card = page.locator("#pmcFanCard")
    fan_card.scroll_into_view_if_needed()
    page.wait_for_timeout(150)

    hit_rect = page.locator('#pmcFanChartSvg rect[role="slider"]')
    box = hit_rect.bounding_box()
    if not box or box["width"] < 80:
        failures.append(f"Invalid fan chart hitRect bounding box: {box}")
        return evidence, failures

    vp = page.viewport_size or DESKTOP_VP
    fracs = [0.10, 0.21, 0.33, 0.44, 0.56, 0.67, 0.79, 0.90]
    checkpoints: List[str] = []

    for frac in fracs:
        mx = box["x"] + box["width"] * frac
        my = box["y"] + box["height"] * 0.5
        page.mouse.move(mx, my)
        page.wait_for_timeout(60)

        snap = page.evaluate(
            """() => {
              const tip = document.getElementById('pmcFanTooltip');
              const card = document.getElementById('pmcFanCard');
              const tRect = tip ? tip.getBoundingClientRect() : null;
              const cRect = card ? card.getBoundingClientRect() : null;
              const cells = Array.from(document.querySelectorAll('#pmcFanReadout .pmc-readout-val')).map((x) => (x.textContent || '').trim());
              return {
                visible: Boolean(tip && tip.classList.contains('is-visible')),
                tipText: tip ? (tip.textContent || '').trim() : '',
                tRect: tRect ? { left: tRect.left, top: tRect.top, right: tRect.right, bottom: tRect.bottom, width: tRect.width, height: tRect.height } : null,
                cRect: cRect ? { left: cRect.left, right: cRect.right } : null,
                readout: { time: cells[0] || '', median: cells[1] || '', opt: cells[2] || '', cons: cells[3] || '' },
              };
            }"""
        )
        if not snap["visible"]:
            failures.append(f"[frac={frac:.2f}] Fan tooltip not visible on hover")
            continue
        tr = snap["tRect"]
        if not tr or tr["left"] < 0 or tr["top"] < 0 or tr["right"] > vp["width"] or tr["bottom"] > vp["height"]:
            failures.append(f"[frac={frac:.2f}] Fan tooltip clipped outside viewport {vp}: rect={tr}")
        if snap["cRect"] and tr and (tr["left"] < snap["cRect"]["left"] - 6 or tr["right"] > snap["cRect"]["right"] + 6):
            failures.append(f"[frac={frac:.2f}] Fan tooltip overflowed chart card horizontally: tip={tr}, card={snap['cRect']}")

        rd = snap["readout"]
        med_v = parse_usd(rd["median"])
        opt_v = parse_usd(rd["opt"])
        cons_v = parse_usd(rd["cons"])
        if med_v is None or opt_v is None or cons_v is None:
            failures.append(f"[frac={frac:.2f}] Non-finite fan readout: {rd}")
        elif not (cons_v <= med_v <= opt_v):
            failures.append(f"[frac={frac:.2f}] Quantile inversion in readout: cons={cons_v}, med={med_v}, opt={opt_v}")
        if rd["median"] not in snap["tipText"]:
            failures.append(f"[frac={frac:.2f}] Tooltip text missing readout median {rd['median']}: '{snap['tipText']}'")
        checkpoints.append(f"{rd['time']}({rd['median']})")

    if len(set(checkpoints)) < 4:
        failures.append(f"Hover sweep did not update across distinct checkpoints: {checkpoints}")

    # Mouseleave cleanup
    page.mouse.move(5, 5)
    page.wait_for_timeout(120)
    after_leave = page.evaluate(
        """() => {
          const tip = document.getElementById('pmcFanTooltip');
          const crosshair = document.querySelector('#pmcFanChartSvg g[visibility]');
          const timeVal = (document.querySelector('#pmcFanReadout .pmc-readout-val')?.textContent || '').trim();
          return {
            tipVisible: Boolean(tip && tip.classList.contains('is-visible')),
            crosshairVis: crosshair ? crosshair.getAttribute('visibility') : null,
            timeVal,
          };
        }"""
    )
    if after_leave["tipVisible"]:
        failures.append("Fan tooltip stayed visible after mouseleave")
    if after_leave["crosshairVis"] != "hidden":
        failures.append(f"Fan crosshair did not hide on mouseleave: visibility={after_leave['crosshairVis']}")

    evidence.append(f"8-point sweep (10%–90%): {', '.join(checkpoints)}; mouseleave cleanup ok (reset to '{after_leave['timeVal']}')")
    return evidence, failures


def run_r47(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R47: Histogram interactive hover & keyboard focus across 5 bars; verify tooltip & readout exact count/%/range/status."""
    evidence: List[str] = []
    failures: List[str] = []

    hist_card = page.locator("#pmcHistCard")
    hist_card.scroll_into_view_if_needed()
    page.wait_for_timeout(150)

    bars = page.locator('#pmcHistogramSvg rect[role="button"]')
    bar_count = bars.count()
    if bar_count < 5:
        failures.append(f"Expected >= 5 histogram bars, found {bar_count}")
        return evidence, failures

    last_api = tel.last_ok_api()
    st = read_controls_state(page)
    port = next(
        (p for p in (last_api or {}).get("response", {}).get("portfolios", []) if p.get("id") == st["selectedPortfolioId"]),
        None,
    )
    bins = (port or {}).get("histogram", [])

    # Pick 5 spread indices: 3 hovered, 2 keyboard-focused
    indices = sorted(list({0, bar_count // 4, bar_count // 2, (3 * bar_count) // 4, bar_count - 1}))
    while len(indices) < 5:
        for cand in range(bar_count):
            if cand not in indices:
                indices.append(cand)
                if len(indices) == 5:
                    break
    indices.sort()

    vp = page.viewport_size or DESKTOP_VP
    checked_log: List[str] = []

    for pos, idx in enumerate(indices):
        bar = bars.nth(idx)
        mode = "hover" if pos < 3 else "focus"
        if mode == "hover":
            bar.hover()
        else:
            page.mouse.move(5, 5)
            page.wait_for_timeout(40)
            bar.focus()
        page.wait_for_timeout(70)

        snap = page.evaluate(
            """(idx) => {
              const summary = (document.getElementById('pmcHistSummary')?.textContent || '').trim();
              const tip = document.getElementById('pmcHistTooltip');
              const tRect = tip ? tip.getBoundingClientRect() : null;
              const barEl = document.querySelectorAll('#pmcHistogramSvg rect[role="button"]')[idx];
              return {
                summary,
                tipVisible: Boolean(tip && tip.classList.contains('is-visible')),
                tipText: tip ? (tip.textContent || '').trim() : '',
                tRect: tRect ? { left: tRect.left, top: tRect.top, right: tRect.right, bottom: tRect.bottom } : null,
                stroke: barEl ? barEl.getAttribute('stroke') : null,
              };
            }""",
            idx,
        )

        if not snap["tipVisible"]:
            failures.append(f"[bar {idx} {mode}] Histogram tooltip not visible")
        tr = snap["tRect"]
        if tr and (tr["left"] < 0 or tr["top"] < 0 or tr["right"] > vp["width"] or tr["bottom"] > vp["height"]):
            failures.append(f"[bar {idx} {mode}] Histogram tooltip clipped outside viewport: {tr}")
        if snap["stroke"] != "var(--ink-0)":
            failures.append(f"[bar {idx} {mode}] Bar highlight stroke missing: {snap['stroke']}")

        valid_status = any(
            s in snap["summary"]
            for s in ("Hits your goal", "Profitable (above money put in)", "Below total money put in")
        )
        if not valid_status:
            failures.append(f"[bar {idx} {mode}] Summary missing status classification: '{snap['summary']}'")
        if "runs)" not in snap["summary"] or "%" not in snap["summary"] or "$" not in snap["summary"]:
            failures.append(f"[bar {idx} {mode}] Summary missing count/%/dollar range: '{snap['summary']}'")

        # Cross-check exact count and pct against API bin in BOTH summary readout AND floating tooltip
        if idx < len(bins):
            b = bins[idx]
            exp_count_plain = f"{int(b['count']):,}"
            exp_count_str = f"{exp_count_plain} runs"
            exp_pct_str = f"{round(float(b['pct']), 1):g}%"
            if exp_count_str not in snap["summary"]:
                failures.append(f"[bar {idx} {mode}] Summary missing exact count '{exp_count_str}': '{snap['summary']}'")
            if exp_pct_str not in snap["summary"]:
                failures.append(f"[bar {idx} {mode}] Summary missing exact pct '{exp_pct_str}': '{snap['summary']}'")
            if exp_count_plain not in snap["tipText"] or exp_pct_str not in snap["tipText"]:
                failures.append(f"[bar {idx} {mode}] Tooltip missing exact count/pct ({exp_count_plain}, {exp_pct_str}): '{snap['tipText']}'")
        checked_log.append(f"bar[{idx}]({mode}):{snap['summary'][:48]}")

    # Cleanup focus & mouse
    page.evaluate("() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }")
    page.mouse.move(5, 5)
    page.wait_for_timeout(90)
    after_summary = (page.locator("#pmcHistSummary").inner_text() or "").strip()
    if "hit your goal" not in after_summary.lower():
        failures.append(f"Histogram summary did not restore default on leave/blur: '{after_summary}'")

    evidence.append(f"5 bars tested (3 hover + 2 keyboard focus): " + " | ".join(checked_log))
    return evidence, failures


def run_r48(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R48: Click cells in 5-regime Scenario Success Matrix AND click all 4 Best Portfolio by Goal cards."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)

    matrix_meta = page.evaluate(
        """() => {
          const regimes = Array.from(document.querySelectorAll('#pmcScenarioMatrix thead .pmc-matrix-col-btn'))
            .map((b) => b.dataset.matrixRegime);
          const rows = Array.from(document.querySelectorAll('#pmcScenarioMatrix tbody tr'))
            .map((tr) => (tr.querySelector('.pmc-matrix-port-name')?.textContent || '').trim());
          return { regimes, rows };
        }"""
    )
    if len(matrix_meta["regimes"]) != 5 or len(matrix_meta["rows"]) != 6:
        failures.append(f"Matrix shape mismatch (expected 5 regimes x 6 rows): {matrix_meta}")
        return evidence, failures

    # Click 5 cells across all 5 regimes (1 per regime column on distinct rows)
    matrix_clicks = [
        (0, "bull"),
        (1, "sideways"),
        (2, "bear"),
        (3, "stress"),
        (4, "all_weather"),
    ]
    matrix_log: List[str] = []
    for row_idx, reg_id in matrix_clicks:
        col_idx = matrix_meta["regimes"].index(reg_id)
        # Re-read row name fresh because portfolio ranking order changes when regime changes!
        row_name = page.evaluate(
            """(rIdx) => {
              const tr = document.querySelectorAll('#pmcScenarioMatrix tbody tr')[rIdx];
              return tr ? (tr.querySelector('.pmc-matrix-port-name')?.textContent || '').trim() : '';
            }""",
            row_idx,
        )
        cell_btn = page.locator("#pmcScenarioMatrix tbody tr").nth(row_idx).locator("td").nth(col_idx + 1).locator(".pmc-matrix-cell-btn")
        cell_btn.scroll_into_view_if_needed()
        cell_btn.click()
        wait_settled(page, min_wait_ms=220)

        st = read_controls_state(page)
        if st["activeRegimes"] != [reg_id]:
            failures.append(f"[matrix ({row_name}, {reg_id})] activeRegimes={st['activeRegimes']} != ['{reg_id}']")
        if st["fanTitle"] != f"Projected Paths for {row_name}":
            failures.append(f"[matrix ({row_name}, {reg_id})] fanTitle '{st['fanTitle']}' != 'Projected Paths for {row_name}'")
        matrix_log.append(f"{reg_id}->{row_name}")

    # Click all 4 Best Portfolio by Goal cards
    goal_count = page.locator("#pmcGoalsGrid .pmc-goal-card").count()
    if goal_count != 4:
        failures.append(f"Expected 4 Best Portfolio by Goal cards, got {goal_count}")
    goal_log: List[str] = []
    for i in range(goal_count):
        card = page.locator("#pmcGoalsGrid .pmc-goal-card").nth(i)
        goal_label = card.locator(".pmc-goal-label").inner_text().strip()
        goal_port_name = card.locator(".pmc-goal-port").inner_text().strip()
        btn = card.locator(".pmc-goal-btn")
        pid = btn.get_attribute("data-goal-portfolio-id") or ""
        btn.scroll_into_view_if_needed()
        btn.click()
        page.wait_for_timeout(120)

        st = read_controls_state(page)
        if st["selectedPortfolioId"] != pid:
            failures.append(f"[goal '{goal_label}'] selectedPortfolioId '{st['selectedPortfolioId']}' != '{pid}'")
        if st["fanTitle"] != f"Projected Paths for {goal_port_name}":
            failures.append(f"[goal '{goal_label}'] fanTitle '{st['fanTitle']}' != 'Projected Paths for {goal_port_name}'")
        goal_log.append(f"{goal_label}->{goal_port_name}")

    evidence.append("Matrix 5 regimes clicked: " + ", ".join(matrix_log))
    evidence.append("4 Best-by-Goal picks clicked: " + ", ".join(goal_log))
    return evidence, failures


def run_r49(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R49: Expand Show Math Details drawer; verify Sharpe, Sortino, CAGR, P05, P95, Seed & Data Source render >= 14px, then collapse."""
    evidence: List[str] = []
    failures: List[str] = []

    details = page.locator("details.pmc-math-details")
    summary = page.locator("summary.pmc-math-summary")
    summary.scroll_into_view_if_needed()

    if details.evaluate("(d) => d.open"):
        failures.append("Math Details drawer was unexpectedly open initially")

    summary.click()
    page.wait_for_timeout(100)
    if not details.evaluate("(d) => d.open"):
        failures.append("Math Details drawer did not open on click")
        return evidence, failures

    audit = page.evaluate(
        """() => {
          const rows = {};
          const smallFonts = [];
          const summaryEl = document.querySelector('summary.pmc-math-summary');
          if (summaryEl) {
            const fs = parseFloat(window.getComputedStyle(summaryEl).fontSize || '0');
            if (fs < 13.95) smallFonts.push({ el: 'summary.pmc-math-summary', fontPx: fs });
          }
          document.querySelectorAll('.pmc-math-item').forEach((item) => {
            const kEl = item.querySelector('.pmc-math-k');
            const vEl = item.querySelector('.pmc-math-v');
            if (!kEl || !vEl) return;
            const k = (kEl.textContent || '').trim();
            const v = (vEl.textContent || '').trim();
            rows[k] = v;
            for (const [tag, node] of [['k', kEl], ['v', vEl]]) {
              const fs = parseFloat(window.getComputedStyle(node).fontSize || '0');
              const rect = node.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) {
                smallFonts.push({ el: `${k}(${tag})`, fontPx: 0, hidden: true });
              } else if (fs < 13.95) {
                smallFonts.push({ el: `${k}(${tag})`, fontPx: fs });
              }
            }
          });
          return { rows, smallFonts };
        }"""
    )

    rows = audit["rows"]
    if audit["smallFonts"]:
        failures.append(f"Math drawer elements < 14px or hidden: {audit['smallFonts']}")

    # Validate Sharpe / Sortino, CAGR, P05, P95, Seed, Data Source
    ss = rows.get("Sharpe / Sortino", "")
    if not re.match(r"^-?\d+\.\d{2}\s*/\s*-?\d+\.\d{2}$", ss):
        failures.append(f"Invalid Sharpe / Sortino format: '{ss}'")
    cagr = rows.get("Annualized Growth (CAGR)", "")
    if not re.match(r"^[+-]?\d+(?:\.\d+)?%$", cagr):
        failures.append(f"Invalid CAGR format: '{cagr}'")
    p05 = parse_usd(rows.get("Worst 5% (P05)", ""))
    p95 = parse_usd(rows.get("Best 5% (P95)", ""))
    if p05 is None or p95 is None or p95 < p05:
        failures.append(f"Invalid P05/P95: P05='{rows.get('Worst 5% (P05)')}', P95='{rows.get('Best 5% (P95)')}'")
    seed = rows.get("PRNG Seed", "")
    if not re.match(r"^\d+$", seed):
        failures.append(f"Invalid PRNG Seed: '{seed}'")
    ds = rows.get("Data Source", "")
    if not ds or ds in ("undefined", "null", "—"):
        failures.append(f"Invalid Data Source: '{ds}'")

    # Collapse cleanly
    summary.click()
    page.wait_for_timeout(100)
    if details.evaluate("(d) => d.open"):
        failures.append("Math Details drawer did not collapse cleanly on second click")
    grid_vis = page.locator(".pmc-math-grid").is_visible()
    if grid_vis:
        failures.append(".pmc-math-grid still visible after collapsing Math Details drawer")

    evidence.append(
        f"Math Details expanded & collapsed cleanly: Sharpe/Sortino={ss}, CAGR={cagr}, "
        f"P05={rows.get('Worst 5% (P05)')}, P95={rows.get('Best 5% (P95)')}, Seed={seed}, Source={ds}; all text >=14px"
    )
    return evidence, failures


def run_r50(page: Page, tel: BrowserTelemetry, ctx: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """R50: Full DOM typography & overflow audit AFTER heavy interactive mutations at 1440x900 AND 390x844."""
    evidence: List[str] = []
    failures: List[str] = []

    reset_to_balanced(page)

    # Apply ALL 5 heavy mutations simultaneously:
    # 1. Click 1st winning lever -> active Lever + Undo banner
    page.locator("#pmcLeversGrid .pmc-lever-btn").first.click()
    wait_settled(page, min_wait_ms=220)
    # 2. Switch to Stress regime (preserves appliedLeverUndo!)
    page.locator('.pmc-regime-btn[data-regime="stress"]').click()
    wait_settled(page, min_wait_ms=220)
    # 3. Switch to 5,000 runs depth (preserves appliedLeverUndo!)
    page.locator('.pmc-seg-btn[data-paths="5000"]').click()
    wait_settled(page, min_wait_ms=260, timeout_ms=15000)
    # 4. Customize mix & click Simulate My Mix (active Custom Mix, preserves appliedLeverUndo!)
    drag_custom_slider(page, "sol_staking", 35)
    page.locator("#pmcSimulateCustomBtn").click()
    wait_settled(page, min_wait_ms=260, timeout_ms=15000)
    # 5. Expand Show Math Details drawer
    details = page.locator("details.pmc-math-details")
    if not details.evaluate("(d) => d.open"):
        page.locator("summary.pmc-math-summary").click()
        page.wait_for_timeout(120)

    # Verify all 5 heavy mutated states are simultaneously active
    st = read_controls_state(page)
    math_open = details.evaluate("(d) => d.open")
    if not math_open:
        failures.append("Mutation setup failed: Math Details not open")
    if st["selectedPortfolioId"] != "custom":
        failures.append(f"Mutation setup failed: selectedPortfolioId={st['selectedPortfolioId']} != 'custom'")
    if not st["bannerVisible"]:
        failures.append("Mutation setup failed: Applied Lever + Undo banner not visible")
    if st["activeDepths"] != [5000] or "5,000 paths" not in st["statusText"]:
        failures.append(f"Mutation setup failed: depth={st['activeDepths']}, status='{st['statusText']}'")
    if st["activeRegimes"] != ["stress"]:
        failures.append(f"Mutation setup failed: regime={st['activeRegimes']} != ['stress']")

    # Audit at BOTH 1440x900 and 390x844
    for label, vp in (("desktop_1440x900", DESKTOP_VP), ("mobile_390x844", MOBILE_VP)):
        page.set_viewport_size(vp)
        page.wait_for_timeout(450)  # Let ResizeObserver redraw native-pixel SVGs

        # Re-verify Math Details stayed open after viewport resize
        if not details.evaluate("(d) => d.open"):
            page.locator("summary.pmc-math-summary").click()
            page.wait_for_timeout(100)

        audit = page.evaluate(STRICT_TYPOGRAPHY_AND_OVERFLOW_JS)
        nan_issues = check_dom_no_nan(page)
        if nan_issues:
            failures.extend([f"[{label}] {x}" for x in nan_issues])

        if audit["overflowPx"] > 0:
            failures.append(
                f"[{label}] Horizontal overflow {audit['overflowPx']}px (scrollWidth={audit['scrollWidth']} > clientWidth={audit['clientWidth']})"
            )
        if audit["htmlUnder14"]:
            sample = "; ".join(f"{o['selector']}={o['fontPx']}px('{o['text'][:30]}')" for o in audit["htmlUnder14"][:8])
            failures.append(f"[{label}] {len(audit['htmlUnder14'])} visible HTML text node(s) < 14px: {sample}")
        if audit["svgUnder13"]:
            sample = "; ".join(f"{o['selector']}={o['fontPx']}px('{o['text'][:30]}')" for o in audit["svgUnder13"][:8])
            failures.append(f"[{label}] {len(audit['svgUnder13'])} visible SVG text node(s) < 13px: {sample}")

        evidence.append(
            f"{label}: html={audit['htmlCount']} (min={audit['minHtmlPx']}px, <14px={len(audit['htmlUnder14'])}), "
            f"svg={audit['svgCount']} (min={audit['minSvgPx']}px, <13px={len(audit['svgUnder13'])}), "
            f"overflow={audit['overflowPx']}px"
        )

    # Restore desktop viewport cleanly
    page.set_viewport_size(DESKTOP_VP)
    return evidence, failures


# =========================================================================
# RUNNER
# =========================================================================


ROUNDS: List[Tuple[str, str, Callable[[Page, BrowserTelemetry, Dict[str, Any]], Tuple[List[str], List[str]]]]] = [
    ("R26", "Rapid 4 Quick Goal Presets race & AbortController settlement", run_r26),
    ("R27", "Rapid Starting Portfolio slider 10-position debounce & parity", run_r27),
    ("R28", "Rapid Monthly/Target/Drop sliders back-to-back target value parity", run_r28),
    ("R29", "All 5 Time Horizon buttons x-axis, contributed & target accuracy", run_r29),
    ("R30", "All 5 Market Environment regimes Hero rec/odds/watch-out ordering", run_r30),
    ("R31", "Starting Portfolio direct number input torture (blur & Enter)", run_r31),
    ("R32", "Monthly Addition boundary/invalid inputs & Total put in hint", run_r32),
    ("R33", "Target Return & Drop Comfort boundaries + finite gauge SVG", run_r33),
    ("R34", "Reset Defaults from heavily customized state (all controls/weights/depth)", run_r34),
    ("R35", "Simulation Depth toggles (1k/2.5k/5k) + 3 sequential Re-Run Monte Carlos", run_r35),
    ("R36", "Custom Mix 100% USD Yield Vaults normalization & low-risk simulation", run_r36),
    ("R37", "Custom Mix 100% SOL/JLP Growth Loops > USD upside & drawdown risk", run_r37),
    ("R38", "5 Custom Mix combinations sum===100% & color-dot parity across cards", run_r38),
    ("R39", "Switching Your Custom Mix <-> curated cards preserves custom weights", run_r39),
    ("R40", "Repeated Custom Mix tweak + simulate updates cleanly without DOM leaks", run_r40),
    ("R41", "Winning Lever #1 Try This Change patches controls, Undo banner & odds delta", run_r41),
    ("R42", "Undo Change restores exact previous inputs and exact odds", run_r42),
    ("R43", "Lever #2 -> Lever #3 sequential chain -> Reset Defaults clean state", run_r43),
    ("R44", "All 6 Portfolio Comparison Cards click sync (badge/Fan/Hist/select)", run_r44),
    ("R45", "Fan Chart portfolio <select> reverse sync to cards & histograms", run_r45),
    ("R46", "Fan Chart 8-position hover sweep viewport bounds + mouseleave cleanup", run_r46),
    ("R47", "Histogram 5-bar hover & keyboard focus exact count/%/range/status", run_r47),
    ("R48", "Scenario Success Matrix 5-regime cells + 4 Best Portfolio by Goal cards", run_r48),
    ("R49", "Show Math Details expand/collapse, finite metrics & >=14px typography", run_r49),
    ("R50", "Mutated-state full DOM typography & overflow audit (1440x900 & 390x844)", run_r50),
]


def main() -> int:
    parser = argparse.ArgumentParser(description="Portfolio Simulator Browser Chaos Suite (Rounds 26–50)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Local port ({PORT_MIN}-{PORT_MAX})")
    parser.add_argument("--json-out", type=str, default="", help="Optional path to dump full JSON report")
    args = parser.parse_args()

    if not (PORT_MIN <= args.port <= PORT_MAX):
        sys.stderr.write(f"ERROR: --port must be within reserved range {PORT_MIN}-{PORT_MAX}\n")
        return 2

    base_url = f"http://127.0.0.1:{args.port}"
    proc: Optional[subprocess.Popen[bytes]] = None
    log_fh: Any = None
    results: List[RoundResult] = []

    try:
        proc, log_fh = start_local_server(args.port)
        wait_server_ready(base_url, proc, log_fh)
        print(f"=== Portfolio Simulator Chaos Suite (Rounds 26–50) @ {base_url} ===", flush=True)

        with sync_playwright() as pw:
            browser: Browser = pw.chromium.launch(headless=True)
            context: BrowserContext = browser.new_context(viewport=DESKTOP_VP)
            page: Page = context.new_page()
            tel = BrowserTelemetry()
            tel.attach(page)

            open_portfolio_view(page, base_url)
            shared_ctx: Dict[str, Any] = {}

            for round_id, title, fn in ROUNDS:
                t0 = time.time()
                marker = tel.mark()
                evidence: List[str] = []
                failures: List[str] = []
                try:
                    evidence, failures = fn(page, tel, shared_ctx)
                except Exception as exc:
                    failures.append(f"Unhandled exception: {type(exc).__name__}: {exc}")

                c_errs, p_errs, h_errs = tel.slice_errors_since(marker)
                if c_errs:
                    failures.append(f"Console errors ({len(c_errs)}): " + " | ".join(c_errs[:5]))
                if p_errs:
                    failures.append(f"Page errors ({len(p_errs)}): " + " | ".join(p_errs[:5]))
                if h_errs:
                    failures.append(f"HTTP 5xx ({len(h_errs)}): " + " | ".join(h_errs[:5]))

                dur_ms = int((time.time() - t0) * 1000)
                passed = len(failures) == 0
                res = RoundResult(
                    round_id=round_id,
                    title=title,
                    passed=passed,
                    duration_ms=dur_ms,
                    evidence=evidence,
                    failures=failures,
                    console_errors=c_errs,
                    page_errors=p_errs,
                    http_5xx=h_errs,
                )
                results.append(res)

                status_tag = "PASS" if passed else "FAIL"
                print(f"[{status_tag}] {round_id}: {title} ({dur_ms}ms)", flush=True)
                for ev in evidence:
                    print(f"       evidence: {ev}", flush=True)
                for fl in failures:
                    print(f"       FAILURE : {fl}", flush=True)

            context.close()
            browser.close()

    finally:
        stop_local_server(proc, log_fh)

    passed_count = sum(1 for r in results if r.passed)
    failed_count = len(results) - passed_count
    print("\n=== SUMMARY (Rounds 26–50) ===", flush=True)
    print(f"Total: {len(results)} | Passed: {passed_count} | Failed: {failed_count}", flush=True)
    if failed_count > 0:
        print("Failed rounds: " + ", ".join(r.round_id for r in results if not r.passed), flush=True)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(
                {
                    "total": len(results),
                    "passed": passed_count,
                    "failed": failed_count,
                    "rounds": [
                        {
                            "round_id": r.round_id,
                            "title": r.title,
                            "passed": r.passed,
                            "duration_ms": r.duration_ms,
                            "evidence": r.evidence,
                            "failures": r.failures,
                            "console_errors": r.console_errors,
                            "page_errors": r.page_errors,
                            "http_5xx": r.http_5xx,
                        }
                        for r in results
                    ],
                },
                fh,
                indent=2,
            )

    return 0 if failed_count == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
