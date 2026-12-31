#!/usr/bin/env python3
"""
Turgalium UI Readability, Typography & Interactive Portfolio Simulator Audit (Playwright).

Audits the landing page and all 5 primary views (`scanner`, `portfolio`, `sol-yield`, `activity`, `ai`)
at BOTH Desktop (1440x900) and Mobile (390x844):
  1. Walks every visible text node and SVG <text> node in the DOM:
     - Hard-fails if ANY non-exempt visible element has computed font-size < 13px.
     - Flags body, paragraph, label, button, input, pill, and table cell text < 14px.
  2. Verifies 0px horizontal overflow (scrollWidth <= clientWidth) on Desktop & Mobile.
  3. Verifies zero console errors, zero uncaught page errors, and zero HTTP 5xx responses.
  4. Exercises every interactive control on the Portfolio Monte Carlo Simulator:
     - Quick goal presets
     - Sliders / numeric inputs (principal, monthly DCA, target return, drawdown)
     - Time horizon segmented buttons
     - Market regime pills
     - Portfolio comparison cards
     - Custom mix sliders (auto-normalizing 4-bucket mix)
     - "Try This Change" winning lever buttons
     - Re-Run Monte Carlo button
     - Interactive SVG fan chart hover tooltip
     Asserts live DOM updates on each interaction.

Usage:
  /usr/bin/python3 tests/ui-readability-audit.py
  /usr/bin/python3 tests/ui-readability-audit.py --url http://127.0.0.1:4179
  /usr/bin/python3 tests/ui-readability-audit.py --report-only   # print full audit JSON without failing exit code
  /usr/bin/python3 tests/ui-readability-audit.py --strict-14px   # also fail if body/label text < 14px
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

try:
    from playwright.sync_api import Page, sync_playwright
except ModuleNotFoundError:
    sys.stderr.write(
        "ERROR: Python 'playwright' package not found in "
        f"{sys.executable}.\n"
        "Try running with a Python interpreter that has Playwright installed "
        "(e.g. /usr/bin/python3 or /opt/homebrew/bin/python3.14).\n"
    )
    sys.exit(2)


DEFAULT_PORT = int(os.environ.get("TURGALIUM_AUDIT_PORT", "4479"))
VIEWS = ("landing", "scanner", "portfolio", "sol-yield", "activity", "ai")
VIEWPORTS: Tuple[Tuple[str, int, int], ...] = (
    ("desktop_1440x900", 1440, 900),
    ("mobile_390x844", 390, 844),
)

# JavaScript DOM walker that audits EVERY visible text node and SVG <text> node
DOM_TYPOGRAPHY_AUDIT_JS = r"""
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

    // Exclude screen-reader-only visually hidden clips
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
    // Decorative brand icon/logo SVGs (not chart SVGs)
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

  const BODY_LIKE_TAGS = new Set([
    'p', 'li', 'label', 'span', 'div', 'a', 'button', 'input', 'select', 'textarea',
    'td', 'th', 'dt', 'dd', 'summary', 'blockquote', 'strong', 'em', 'small'
  ]);

  const seenElements = new Map();

  // 1. Walk ALL text nodes inside document.body
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const el = node.parentElement;
    if (!el || !isVisibleElement(el)) continue;
    if (!seenElements.has(el)) {
      seenElements.set(el, raw);
    }
  }

  // 2. Also audit visible input/textarea/select controls (value or placeholder text)
  document.querySelectorAll('input, textarea, select').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'range' || type === 'checkbox' || type === 'radio' || type === 'hidden') return;
    const text = (el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim();
    if (!text) return;
    if (!seenElements.has(el)) {
      seenElements.set(el, text);
    }
  });

  // 3. Also audit visible SVG <text> / <tspan> labels (charts, gauges, axes)
  document.querySelectorAll('svg text').forEach((el) => {
    if (!isVisibleElement(el)) return;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (!seenElements.has(el)) {
      seenElements.set(el, text);
    }
  });

  let totalVisibleTextElements = 0;
  let minFontPx = 999;
  const under13 = [];
  const under14BodyOrLabel = [];
  const histogram = {};

  for (const [el, sampleText] of seenElements.entries()) {
    const style = window.getComputedStyle(el);
    const fontPx = parseFloat(style.fontSize || '0');
    if (!Number.isFinite(fontPx) || fontPx <= 0) continue;

    const exempt = isExemptDecorative(el);
    const rounded = Math.round(fontPx * 10) / 10;
    const bucket = `${Math.floor(rounded)}px`;
    histogram[bucket] = (histogram[bucket] || 0) + 1;

    totalVisibleTextElements += 1;
    if (!exempt && rounded < minFontPx) minFontPx = rounded;

    const tag = (el.tagName || '').toLowerCase();
    const isSvgText = tag === 'text' || tag === 'tspan' || Boolean(el.closest('svg'));

    const entry = {
      fontPx: rounded,
      selector: describeSelector(el),
      tag,
      isSvgText,
      exempt,
      text: sampleText.slice(0, 72),
    };

    if (!exempt && rounded < 12.95) {
      under13.push(entry);
    }
    if (!exempt && !isSvgText && BODY_LIKE_TAGS.has(tag) && rounded < 13.95) {
      under14BodyOrLabel.push(entry);
    }
  }

  under13.sort((a, b) => a.fontPx - b.fontPx);
  under14BodyOrLabel.sort((a, b) => a.fontPx - b.fontPx);

  return {
    viewport: { width: vw, height: vh },
    scrollWidth: docEl.scrollWidth,
    clientWidth: docEl.clientWidth,
    overflowPx,
    totalVisibleTextElements,
    minFontPx: totalVisibleTextElements > 0 && minFontPx < 999 ? minFontPx : null,
    under13Count: under13.length,
    under14BodyOrLabelCount: under14BodyOrLabel.length,
    under13Offenders: under13.slice(0, 40),
    under14Warnings: under14BodyOrLabel.slice(0, 40),
    fontHistogram: histogram,
  };
}
"""


def wait_server_ready(base_url: str, proc: Optional[subprocess.Popen[bytes]] = None, log_fh: Any = None) -> None:
    for _ in range(100):
        if proc is not None and proc.poll() is not None:
            tail = ""
            if log_fh is not None:
                log_fh.seek(0)
                tail = log_fh.read().decode("utf-8", errors="replace")[-2000:]
            raise RuntimeError(f"Turgalium server exited early (code={proc.returncode}):\n{tail}")
        try:
            with urllib.request.urlopen(f"{base_url}/api/health", timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for Turgalium server at {base_url}/api/health")


def start_local_server(port: int) -> Tuple[subprocess.Popen[bytes], Any]:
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
            "TURGALIUM_RATE_LIMIT_MAX": "2000",
        },
        stdout=log_fh,
        stderr=subprocess.STDOUT,
    )
    return proc, log_fh


def open_view(page: Page, view_name: str) -> Dict[str, Any]:
    """Open app shell and switch cleanly to the requested view."""
    if view_name == "landing":
        page.locator("#turgaliumHeroSvg").wait_for(state="visible", timeout=5000)
        page.evaluate("document.fonts.ready")
        return {"found": page.locator("#heroScanForm").is_visible()}
    info = page.evaluate(
        """
        (viewName) => {
          const siteShell = document.getElementById('siteShell');
          const appShell = document.getElementById('appShell');
          const tab = document.querySelector(`.app-tab[data-view="${viewName}"]`);
          const pane = document.getElementById(`view-${viewName}`);
          if (!tab && !pane) {
            return { found: false, hasTab: false, hasPane: false };
          }
          if (siteShell && !siteShell.classList.contains('hidden')) {
            if (typeof window.openApp === 'function') {
              window.openApp(viewName);
            } else {
              siteShell.classList.add('hidden');
              if (appShell) appShell.classList.remove('hidden');
            }
          }
          if (tab) {
            tab.click();
          } else if (typeof window.switchView === 'function') {
            window.switchView(viewName);
          }
          return {
            found: true,
            hasTab: Boolean(tab),
            hasPane: Boolean(pane),
            paneActive: Boolean(pane && pane.classList.contains('active')),
          };
        }
        """,
        view_name,
    )
    if not info.get("found"):
        return info

    # Wait briefly for async view hydration (e.g. Portfolio Simulator API or SOL Yield panels)
    page.wait_for_timeout(350)
    if view_name == "portfolio":
        try:
            page.wait_for_function(
                """() => {
                    const root = document.getElementById('portfolioMonteCarloRoot');
                    return root && (root.innerText || '').trim().length > 40;
                }""",
                timeout=8000,
            )
            page.wait_for_timeout(250)
        except Exception:
            pass
    elif view_name == "sol-yield":
        try:
            page.wait_for_function(
                """() => {
                    const pane = document.getElementById('view-sol-yield');
                    if (!pane) return false;
                    return Boolean(
                      pane.querySelector('.sol-loop-card, .sol-aw-card, .sol-vault-card, table tbody tr')
                    );
                }""",
                timeout=8000,
            )
            page.wait_for_timeout(300)
        except Exception:
            page.wait_for_timeout(450)

    active_now = page.evaluate(
        "(v) => Boolean(document.getElementById('view-' + v)?.classList.contains('active'))",
        view_name,
    )
    info["paneActive"] = active_now
    return info


def snapshot_portfolio_dom(page: Page) -> str:
    """Capture normalized text + key SVG/selection attributes from Portfolio Simulator to detect live DOM updates."""
    return page.evaluate(
        """() => {
          const root = document.getElementById('portfolioMonteCarloRoot') || document.getElementById('view-portfolio');
          if (!root) return '';
          const text = (root.innerText || '').replace(/\\s+/g, ' ').trim();
          const svgs = Array.from(root.querySelectorAll('svg path, svg rect')).slice(0, 24)
            .map((el) => el.getAttribute('d') || el.getAttribute('height') || '')
            .join('|');
          const inputs = Array.from(root.querySelectorAll('input, select'))
            .map((el) => `${el.id || el.dataset.customBucket || el.name || ''}:${el.value}`)
            .join(',');
          const activeStates = Array.from(
            root.querySelectorAll('[aria-pressed="true"], .is-active, .is-selected, .active')
          )
            .map((el) => el.dataset.preset || el.dataset.horizon || el.dataset.regime || el.dataset.portfolioId || (el.textContent || '').trim().slice(0, 24))
            .join('|');
          return `${text}###${inputs}###${activeStates}###${svgs}`;
        }"""
    )


def wait_for_portfolio_change(page: Page, before_snap: str, timeout_ms: int = 4000) -> Tuple[bool, str]:
    deadline = time.time() + (timeout_ms / 1000.0)
    while time.time() < deadline:
        after_snap = snapshot_portfolio_dom(page)
        if after_snap != before_snap:
            return True, after_snap
        page.wait_for_timeout(120)
    return False, snapshot_portfolio_dom(page)


def wait_for_portfolio_settled(page: Page, timeout_ms: int = 6000) -> None:
    """Wait until any in-flight Portfolio Simulator fetch & SVG re-render has completely settled."""
    try:
        page.wait_for_function(
            """() => {
              const root = document.getElementById('view-portfolio');
              if (!root) return false;
              const rerun = root.querySelector('#pmcRerunBtn, .pmc-rerun-btn');
              if (rerun && rerun.disabled) return false;
              const stage = root.querySelector('.pmc-stage');
              if (stage && (stage.classList.contains('is-updating') || stage.classList.contains('is-loading'))) {
                return false;
              }
              const pill = root.querySelector('.pmc-status-pill');
              if (pill && pill.classList.contains('is-loading')) return false;
              const svgs = root.querySelectorAll('svg');
              return svgs.length > 0;
            }""",
            timeout=timeout_ms,
        )
    except Exception:
        pass
    page.wait_for_timeout(240)


def parse_usd_from_text(text: str, pattern: str) -> Optional[float]:
    m = re.search(pattern, text or "", re.I)
    if not m:
        return None
    raw = m.group(1).replace(",", "")
    try:
        return float(raw)
    except ValueError:
        return None


def check_desktop_pro_topbar_clearance(page: Page) -> Dict[str, Any]:
    """
    Regression check: in Desktop Pro mode (1440px), all visible topbar `.app-tab` items
    must have strictly positive horizontal clearance (> 0px) from `.app-top-right` wallet buttons
    and from `.app-brand-group`, with 0px horizontal overflow.
    """
    open_view(page, "scanner")
    prev_mode = page.evaluate("() => document.documentElement.dataset.uiMode || 'lite'")
    page.evaluate(
        """() => {
          const proBtn = document.querySelector('.ui-mode-btn[data-ui-mode="pro"]');
          if (proBtn) {
            proBtn.click();
          } else if (typeof window.setUiMode === 'function') {
            window.setUiMode('pro');
          }
        }"""
    )
    page.wait_for_timeout(220)

    metrics = page.evaluate(
        """() => {
          const mode = document.documentElement.dataset.uiMode || '';
          const tabsNav = document.querySelector('.app-tabs');
          const brand = document.querySelector('.app-brand-group');
          const rightWrap = document.querySelector('.app-top-right');
          const visibleRects = (els) =>
            Array.from(els)
              .map((el) => ({ el, r: el.getBoundingClientRect(), st: window.getComputedStyle(el) }))
              .filter(({ r, st }) => st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0.5 && r.height > 0.5);

          const tabs = tabsNav ? visibleRects(tabsNav.querySelectorAll('.app-tab')) : [];
          const rightBtns = rightWrap ? visibleRects(rightWrap.querySelectorAll('button, a')) : [];
          const brandRect = brand ? brand.getBoundingClientRect() : null;
          const tabsNavRect = tabsNav ? tabsNav.getBoundingClientRect() : null;
          const rightWrapRect = rightWrap ? rightWrap.getBoundingClientRect() : null;

          let rightmostTab = null;
          let leftmostTab = null;
          for (const t of tabs) {
            if (!rightmostTab || t.r.right > rightmostTab.r.right) rightmostTab = t;
            if (!leftmostTab || t.r.left < leftmostTab.r.left) leftmostTab = t;
          }
          let leftmostRightBtn = null;
          for (const b of rightBtns) {
            if (!leftmostRightBtn || b.r.left < leftmostRightBtn.r.left) leftmostRightBtn = b;
          }

          const maxTabRight = rightmostTab ? rightmostTab.r.right : null;
          const minTabLeft = leftmostTab ? leftmostTab.r.left : null;
          const minRightLeft = leftmostRightBtn
            ? leftmostRightBtn.r.left
            : rightWrapRect
              ? rightWrapRect.left
              : null;
          const brandRight = brandRect ? brandRect.right : null;

          const rightClearancePx =
            maxTabRight !== null && minRightLeft !== null
              ? Math.round((minRightLeft - maxTabRight) * 10) / 10
              : null;
          const leftClearancePx =
            minTabLeft !== null && brandRight !== null
              ? Math.round((minTabLeft - brandRight) * 10) / 10
              : null;

          return {
            uiMode: mode,
            visibleTabCount: tabs.length,
            rightmostTabLabel: rightmostTab ? (rightmostTab.el.innerText || '').trim().replace(/\\s+/g, ' ') : null,
            leftmostRightBtnLabel: leftmostRightBtn ? (leftmostRightBtn.el.innerText || '').trim().replace(/\\s+/g, ' ') : null,
            maxTabRight: maxTabRight !== null ? Math.round(maxTabRight * 10) / 10 : null,
            minRightBtnLeft: minRightLeft !== null ? Math.round(minRightLeft * 10) / 10 : null,
            rightClearancePx,
            leftClearancePx,
            tabsNavHeightPx: tabsNavRect ? Math.round(tabsNavRect.height * 10) / 10 : null,
            overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
          };
        }"""
    )

    # Restore previous UI mode cleanly
    if prev_mode != "pro":
        page.evaluate(
            """(mode) => {
              const btn = document.querySelector(`.ui-mode-btn[data-ui-mode="${mode}"]`);
              if (btn) btn.click();
              else if (typeof window.setUiMode === 'function') window.setUiMode(mode);
            }""",
            prev_mode,
        )
        page.wait_for_timeout(120)

    failures: List[str] = []
    if metrics.get("uiMode") != "pro":
        failures.append(f"failed to switch to Pro mode (uiMode={metrics.get('uiMode')})")
    if (metrics.get("visibleTabCount") or 0) < 6:
        failures.append(f"expected >=6 visible Pro tabs, got {metrics.get('visibleTabCount')}")
    rc = metrics.get("rightClearancePx")
    if rc is None or rc <= 0:
        failures.append(
            f"Pro topbar tab '{metrics.get('rightmostTabLabel')}' overlaps/touches "
            f"'{metrics.get('leftmostRightBtnLabel')}' (rightClearancePx={rc})"
        )
    lc = metrics.get("leftClearancePx")
    if lc is None or lc <= 0:
        failures.append(f"Pro topbar tabs overlap brand group (leftClearancePx={lc})")
    if (metrics.get("overflowPx") or 0) > 0:
        failures.append(f"Pro mode horizontal overflow {metrics.get('overflowPx')}px")

    return {"ok": len(failures) == 0, "failures": failures, **metrics}


def exercise_portfolio_simulator_interactions(
    page: Page, latest_api_holder: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    """
    Exercises every interactive control on the Portfolio Monte Carlo Simulator
    and asserts live DOM updates + target ending value consistency.
    """
    report: Dict[str, Any] = {
        "present": False,
        "checks": {},
        "failures": [],
    }

    open_info = open_view(page, "portfolio")
    if not open_info.get("found") or not open_info.get("paneActive"):
        report["failures"].append(f"Portfolio Simulator view not found or inactive: {open_info}")
        return report

    wait_for_portfolio_settled(page)

    root = page.locator("#portfolioMonteCarloRoot")
    if root.count() == 0 or len((root.inner_text() or "").strip()) < 40:
        report["failures"].append("#portfolioMonteCarloRoot did not render visible content")
        return report

    report["present"] = True
    root_sel = "#view-portfolio"
    toggle = root.locator('.analysis-toggle[aria-expanded="false"]')
    if toggle.is_visible():
        toggle.click()

    def record(name: str, ok: bool, detail: str) -> None:
        report["checks"][name] = {"ok": ok, "detail": detail}
        if not ok:
            report["failures"].append(f"{name}: {detail}")

    # 0. Regression check: Sidebar target ending value must match Hero & engine inputs.targetValueUsd
    target_dom = page.evaluate(
        """() => {
          const panel = document.querySelector('#view-portfolio .pmc-controls-panel');
          const hero = document.querySelector('#view-portfolio section[aria-label*="Recommended"], #view-portfolio .pmc-hero-card');
          return {
            sidebarText: panel ? (panel.innerText || '') : '',
            heroText: hero ? (hero.textContent || '') : '',
          };
        }"""
    )
    sidebar_target = parse_usd_from_text(
        target_dom.get("sidebarText", ""), r"Your target ending value:\s*\$([\d,]+(?:\.\d+)?)"
    )
    hero_target = parse_usd_from_text(
        target_dom.get("heroText", ""), r"(?:Goal Target|reaching|Hits your|goal of)\s*\$([\d,]+(?:\.\d+)?)"
    )
    engine_target: Optional[float] = None
    if latest_api_holder and isinstance(latest_api_holder.get("payload"), dict):
        inp = latest_api_holder["payload"].get("inputs") or {}
        if isinstance(inp.get("targetValueUsd"), (int, float)):
            engine_target = float(inp["targetValueUsd"])

    if sidebar_target is None:
        record("target_value_consistency", False, "could not parse sidebar 'Your target ending value: $...'")
    elif engine_target is not None:
        diff_engine = abs(sidebar_target - engine_target)
        diff_hero = abs(sidebar_target - hero_target) if hero_target is not None else 0.0
        ok_target = diff_engine <= 2.0 and diff_hero <= 2.0
        record(
            "target_value_consistency",
            ok_target,
            f"sidebar=${sidebar_target:,.0f}, engine=${engine_target:,.0f}, "
            f"hero={f'${hero_target:,.0f}' if hero_target is not None else 'n/a'}, diffEngine=${diff_engine:,.0f}",
        )
    elif hero_target is not None:
        diff_hero = abs(sidebar_target - hero_target)
        record(
            "target_value_consistency",
            diff_hero <= 2.0,
            f"sidebar=${sidebar_target:,.0f}, hero=${hero_target:,.0f}, diffHero=${diff_hero:,.0f}",
        )
    else:
        record(
            "target_value_consistency",
            False,
            f"sidebar=${sidebar_target:,.0f}, but neither engine inputs.targetValueUsd nor hero target value found",
        )

    # 1. Preset buttons
    presets = page.locator(
        f"{root_sel} [data-preset], {root_sel} [data-mc-preset], {root_sel} .pmc-preset-btn, {root_sel} .preset-btn"
    )
    if presets.count() == 0:
        presets = page.locator(
            f"{root_sel} button"
        ).filter(has_text=re.compile(r"Protect Cash|Balanced Growth|Build Wealth|Stress Test", re.I))
    if presets.count() >= 2:
        before = snapshot_portfolio_dom(page)
        presets.nth(presets.count() - 1).click()
        changed, after1 = wait_for_portfolio_change(page, before)
        if not changed:
            presets.nth(0).click()
            changed, after1 = wait_for_portfolio_change(page, before)
        record("presets", changed, f"found={presets.count()}, domUpdated={changed}")
    else:
        record("presets", False, f"expected >=2 preset buttons, found {presets.count()}")

    # 2. Sliders (principal / DCA / target / drawdown)
    sliders = page.locator(
        f"{root_sel} .pmc-controls-panel input[type='range'], "
        f"{root_sel} input[type='range']:not([data-custom-bucket]):not([data-custom-weight]):not([data-weight]):not(.pmc-custom-slider)"
    )
    if sliders.count() == 0:
        sliders = page.locator(f"{root_sel} input[type='range']")
    if sliders.count() >= 1:
        before = snapshot_portfolio_dom(page)
        sl = sliders.first
        new_val = sl.evaluate(
            """(el) => {
              const min = parseFloat(el.min || '0');
              const max = parseFloat(el.max || '100');
              const cur = parseFloat(el.value || '0');
              const step = parseFloat(el.step || '1') || 1;
              const target = cur < (min + max) / 2 ? Math.min(max, cur + Math.max(step * 4, (max - min) * 0.25)) : Math.max(min, cur - Math.max(step * 4, (max - min) * 0.25));
              const snapped = Math.round((target - min) / step) * step + min;
              el.value = String(snapped);
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return el.value;
            }"""
        )
        changed, _ = wait_for_portfolio_change(page, before)
        record("sliders", changed, f"found={sliders.count()}, setVal={new_val}, domUpdated={changed}")
    else:
        record("sliders", False, "no range slider inputs found in #view-portfolio")

    # 3. Horizon buttons
    horizons = page.locator(
        f"{root_sel} [data-horizon], {root_sel} [data-mc-horizon], {root_sel} .pmc-horizon-btn"
    )
    if horizons.count() == 0:
        horizons = page.locator(f"{root_sel} button").filter(
            has_text=re.compile(r"^(3 Months|6 Months|1 Year|2 Years|3 Years|90D|180D|1Y|2Y|3Y)$", re.I)
        )
    if horizons.count() >= 2:
        before = snapshot_portfolio_dom(page)
        # Click a non-active horizon button if possible
        clicked_idx = 0
        for idx in range(horizons.count()):
            cls = horizons.nth(idx).get_attribute("class") or ""
            pressed = horizons.nth(idx).get_attribute("aria-pressed") or ""
            if "active" not in cls and pressed != "true":
                clicked_idx = idx
                break
        horizons.nth(clicked_idx).click()
        changed, _ = wait_for_portfolio_change(page, before)
        record("horizon_buttons", changed, f"found={horizons.count()}, clickedIdx={clicked_idx}, domUpdated={changed}")
    else:
        record("horizon_buttons", False, f"expected >=2 horizon buttons, found {horizons.count()}")

    # 4. Market regime pills
    regimes = page.locator(
        f"{root_sel} [data-regime], {root_sel} [data-mc-regime], {root_sel} .pmc-regime-btn, {root_sel} .pmc-regime-pill"
    )
    if regimes.count() == 0:
        regimes = page.locator(f"{root_sel} button").filter(
            has_text=re.compile(r"All-Weather|Bull Market|Calm Sideways|Bear Market|Flash Crash", re.I)
        )
    if regimes.count() >= 2:
        before = snapshot_portfolio_dom(page)
        clicked_idx = 0
        for idx in range(regimes.count()):
            cls = regimes.nth(idx).get_attribute("class") or ""
            pressed = regimes.nth(idx).get_attribute("aria-pressed") or ""
            if "active" not in cls and pressed != "true":
                clicked_idx = idx
                break
        regimes.nth(clicked_idx).click()
        changed, _ = wait_for_portfolio_change(page, before)
        record("regime_pills", changed, f"found={regimes.count()}, clickedIdx={clicked_idx}, domUpdated={changed}")
    else:
        record("regime_pills", False, f"expected >=2 regime pills, found {regimes.count()}")

    # 5. Portfolio comparison cards
    cards = page.locator(
        f"{root_sel} .pmc-portfolio-card, {root_sel} [data-portfolio-id], {root_sel} [data-mc-portfolio]"
    )
    if cards.count() >= 2:
        before = snapshot_portfolio_dom(page)
        clicked_idx = 0
        for idx in range(cards.count()):
            cls = cards.nth(idx).get_attribute("class") or ""
            pressed = cards.nth(idx).get_attribute("aria-pressed") or ""
            if "selected" not in cls and "active" not in cls and pressed != "true":
                clicked_idx = idx
                break
        cards.nth(clicked_idx).click()
        changed, _ = wait_for_portfolio_change(page, before)
        record("portfolio_cards", changed, f"found={cards.count()}, clickedIdx={clicked_idx}, domUpdated={changed}")
    else:
        record("portfolio_cards", False, f"expected >=2 portfolio cards, found {cards.count()}")

    # 6. Custom mix sliders
    custom_sliders = page.locator(
        f"{root_sel} input[data-custom-bucket], {root_sel} [data-custom-weight], {root_sel} [data-weight], {root_sel} .pmc-custom-slider"
    )
    if custom_sliders.count() == 0 and sliders.count() >= 5:
        # Fallback: last 4 range inputs in the studio are the custom 4-bucket mix sliders
        custom_sliders = page.locator(f"{root_sel} input[type='range']")
    if custom_sliders.count() >= 4:
        before = snapshot_portfolio_dom(page)
        target_slider = custom_sliders.nth(custom_sliders.count() - 1)
        new_w = target_slider.evaluate(
            """(el) => {
              const cur = parseFloat(el.value || '25');
              const next = cur >= 50 ? 15 : 65;
              el.value = String(next);
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return el.value;
            }"""
        )
        # Click "Simulate My Mix" button if present
        sim_mix_btn = page.locator(f"{root_sel} button").filter(
            has_text=re.compile(r"Simulate My Mix|Apply Custom Mix|Run Custom", re.I)
        )
        if sim_mix_btn.count() > 0:
            sim_mix_btn.first.click()
        changed, _ = wait_for_portfolio_change(page, before)
        record("custom_mix_sliders", changed, f"found={custom_sliders.count()}, setWeight={new_w}, domUpdated={changed}")
    else:
        record("custom_mix_sliders", False, f"expected >=4 custom mix sliders, found {custom_sliders.count()}")

    # 7. "Try This Change" winning lever buttons
    levers = page.locator(
        f"{root_sel} [data-lever-id], {root_sel} [data-mc-lever], {root_sel} .pmc-lever-btn"
    )
    if levers.count() == 0:
        levers = page.locator(f"{root_sel} button").filter(
            has_text=re.compile(r"Try This Change|Apply Lever|Boost Odds", re.I)
        )
    if levers.count() >= 1:
        before = snapshot_portfolio_dom(page)
        levers.first.click()
        changed, _ = wait_for_portfolio_change(page, before)
        record("winning_lever_buttons", changed, f"found={levers.count()}, domUpdated={changed}")
    else:
        record("winning_lever_buttons", False, "no 'Try This Change' winning lever buttons found")

    # 8. Re-Run Monte Carlo button (verify live API call returns HTTP 200)
    rerun_btn = page.locator(
        f"{root_sel} [data-mc-rerun], {root_sel} #pmcRerunBtn, {root_sel} .pmc-rerun-btn"
    )
    if rerun_btn.count() == 0:
        rerun_btn = page.locator(f"{root_sel} button").filter(
            has_text=re.compile(r"Re-Run|Run Monte Carlo", re.I)
        )
    if rerun_btn.count() >= 1:
        api_seen: List[int] = []

        def on_resp(resp: Any) -> None:
            if "/api/solana/portfolio-monte-carlo" in resp.url:
                api_seen.append(resp.status)

        page.on("response", on_resp)
        try:
            rerun_btn.first.click()
            deadline = time.time() + 4.0
            while time.time() < deadline and not api_seen:
                page.wait_for_timeout(100)
        finally:
            page.remove_listener("response", on_resp)
        # Wait for JSON parsing + DOM/SVG re-render to settle cleanly before hovering the fan chart
        wait_for_portfolio_settled(page)
        ok_rerun = bool(api_seen and all(code == 200 for code in api_seen))
        record("rerun_button", ok_rerun, f"apiStatuses={api_seen}")
    else:
        record("rerun_button", False, "no Re-Run Monte Carlo button found")

    # 9. Fan chart hover tooltip (resilient against in-flight SVG replacement)
    wait_for_portfolio_settled(page)
    tooltip_ok = False
    tooltip_detail = "no fan chart SVG found"
    for attempt in range(2):
        try:
            fan_svg = page.locator(
                f"{root_sel} section[aria-label*='Projected portfolio'] svg, "
                f"{root_sel} svg[data-chart='fan'], {root_sel} .pmc-fan-chart svg, {root_sel} [data-mc-fan-chart] svg"
            )
            if fan_svg.count() == 0:
                fan_svg = page.locator(f"{root_sel} svg").filter(has=page.locator("path"))
            box = None
            count = fan_svg.count()
            for idx in range(count):
                cand = fan_svg.nth(idx)
                b = cand.bounding_box()
                if b and b["width"] >= 220 and b["height"] >= 100:
                    cand.scroll_into_view_if_needed(timeout=3000)
                    page.wait_for_timeout(80)
                    box = cand.bounding_box()
                    if box and box["width"] >= 220 and box["height"] >= 100:
                        break
            if box:
                samples: List[str] = []
                for frac in (0.25, 0.55, 0.8):
                    hx = box["x"] + box["width"] * frac
                    hy = box["y"] + box["height"] * 0.5
                    page.mouse.move(hx, hy)
                    page.wait_for_timeout(150)
                    tip_text = page.evaluate(
                        """() => {
                          const root = document.getElementById('view-portfolio');
                          if (!root) return '';
                          const tips = root.querySelectorAll('#pmcFanTooltip, [role="tooltip"], .pmc-tooltip, .pmc-fan-tooltip, [data-mc-tooltip], [data-tooltip-box]');
                          for (const el of tips) {
                            const st = window.getComputedStyle(el);
                            const r = el.getBoundingClientRect();
                            const visible = (el.classList.contains('is-visible') || parseFloat(st.opacity || '1') > 0.05) &&
                              st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
                            if (visible) {
                              const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
                              if (txt) return txt;
                            }
                          }
                          return '';
                        }"""
                    )
                    if tip_text:
                        samples.append(tip_text[:80])
                tooltip_ok = len(samples) >= 1 and (len(set(samples)) >= 2 or len(samples[0]) >= 8)
                tooltip_detail = f"hoverSamples={samples}"
                break
            else:
                tooltip_detail = "fan chart SVG bounding box too small or hidden"
        except Exception as exc:
            tooltip_detail = f"attempt {attempt + 1} error: {exc}"
            if attempt == 0:
                wait_for_portfolio_settled(page)
                continue
    record("fan_chart_hover_tooltip", tooltip_ok, tooltip_detail)

    return report


def run_audit(args: argparse.Namespace) -> Dict[str, Any]:
    proc: Optional[subprocess.Popen[bytes]] = None
    log_fh: Any = None
    if args.url:
        base_url = args.url.rstrip("/")
    else:
        base_url = f"http://127.0.0.1:{args.port}"
        proc, log_fh = start_local_server(args.port)

    console_errors: List[str] = []
    page_errors: List[str] = []
    http_5xx: List[Dict[str, Any]] = []
    view_results: Dict[str, Dict[str, Any]] = {}
    hard_failures: List[str] = []

    try:
        wait_server_ready(base_url, proc, log_fh)

        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            try:
                for vp_name, width, height in VIEWPORTS:
                    ctx = browser.new_context(viewport={"width": width, "height": height})
                    page = ctx.new_page()

                    page.on(
                        "console",
                        lambda msg, vp=vp_name: console_errors.append(f"[{vp}] {msg.text}")
                        if msg.type == "error"
                        else None,
                    )
                    page.on(
                        "pageerror",
                        lambda err, vp=vp_name: page_errors.append(f"[{vp}] {err}"),
                    )
                    latest_mc_api: Dict[str, Any] = {"payload": None}

                    def _on_response(resp: Any, vp: str = vp_name, holder: Dict[str, Any] = latest_mc_api) -> None:
                        if resp.status >= 500:
                            http_5xx.append({"viewport": vp, "status": resp.status, "url": resp.url})
                        if resp.status == 200 and "/api/solana/portfolio-monte-carlo" in resp.url:
                            try:
                                holder["payload"] = resp.json()
                            except Exception:
                                pass

                    page.on("response", _on_response)

                    page.goto(base_url, wait_until="domcontentloaded", timeout=15000)
                    page.wait_for_timeout(350)

                    vp_views: Dict[str, Any] = {}
                    for view_name in VIEWS:
                        nav = open_view(page, view_name)
                        if not nav.get("found"):
                            vp_views[view_name] = {"present": False, "nav": nav}
                            if not args.allow_missing_portfolio or view_name != "portfolio":
                                hard_failures.append(f"[{vp_name}] view '{view_name}' missing from DOM")
                            continue

                        audit = page.evaluate(DOM_TYPOGRAPHY_AUDIT_JS)
                        vp_views[view_name] = {"present": True, "nav": nav, **audit}

                        if audit["under13Count"] > 0:
                            top = audit["under13Offenders"][:5]
                            hard_failures.append(
                                f"[{vp_name}:{view_name}] {audit['under13Count']} visible elements < 13px "
                                f"(min={audit['minFontPx']}px; sample={top})"
                            )
                        if args.strict_14px and audit["under14BodyOrLabelCount"] > 0:
                            hard_failures.append(
                                f"[{vp_name}:{view_name}] {audit['under14BodyOrLabelCount']} body/label elements < 14px"
                            )
                        if audit["overflowPx"] > 0:
                            hard_failures.append(
                                f"[{vp_name}:{view_name}] horizontal overflow {audit['overflowPx']}px "
                                f"(scrollWidth={audit['scrollWidth']} > clientWidth={audit['clientWidth']})"
                            )

                    view_results[vp_name] = vp_views

                    # Exercise Desktop Pro topbar clearance & full Portfolio Simulator interactivity on Desktop
                    if vp_name == "desktop_1440x900":
                        pro_topbar = check_desktop_pro_topbar_clearance(page)
                        view_results["desktop_pro_topbar"] = pro_topbar
                        if not pro_topbar["ok"]:
                            for fail in pro_topbar["failures"]:
                                hard_failures.append(f"[desktop-pro-topbar] {fail}")

                        interactive = exercise_portfolio_simulator_interactions(page, latest_mc_api)
                        view_results["portfolio_interactive"] = interactive
                        if interactive["failures"] and not (
                            args.allow_missing_portfolio and not interactive["present"]
                        ):
                            for fail in interactive["failures"]:
                                hard_failures.append(f"[portfolio-interactive] {fail}")

                    ctx.close()
            finally:
                browser.close()
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
        if log_fh is not None:
            log_fh.close()

    if console_errors:
        hard_failures.append(f"console errors ({len(console_errors)}): {console_errors[:5]}")
    if page_errors:
        hard_failures.append(f"uncaught page errors ({len(page_errors)}): {page_errors[:5]}")
    if http_5xx:
        hard_failures.append(f"HTTP 5xx responses ({len(http_5xx)}): {http_5xx[:5]}")

    summary = {
        "ok": len(hard_failures) == 0,
        "baseUrl": base_url,
        "hardFailureCount": len(hard_failures),
        "hardFailures": hard_failures,
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "http5xx": http_5xx,
        "views": view_results,
    }
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Turgalium UI readability & Portfolio Simulator Playwright audit")
    parser.add_argument("--url", default=os.environ.get("TURGALIUM_AUDIT_URL", ""), help="Connect to an existing server URL")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Local port if spawning server")
    parser.add_argument("--report-only", action="store_true", help="Print JSON report and exit 0 even when violations exist")
    parser.add_argument("--strict-14px", action="store_true", help="Also fail if any body/paragraph/label text is < 14px")
    parser.add_argument(
        "--allow-missing-portfolio",
        action="store_true",
        help="Allow missing portfolio view (useful for pre-merge baseline audits only)",
    )
    args = parser.parse_args()

    result = run_audit(args)

    # Compact human-readable summary on stderr + full JSON on stdout
    sys.stderr.write("\n=== TURGALIUM UI READABILITY AUDIT SUMMARY ===\n")
    for vp_name, _, _ in VIEWPORTS:
        vp_data = result["views"].get(vp_name, {})
        for v in VIEWS:
            entry = vp_data.get(v, {})
            if not entry.get("present"):
                sys.stderr.write(f"  [{vp_name}] {v:10s} : MISSING\n")
            else:
                sys.stderr.write(
                    f"  [{vp_name}] {v:10s} : text={entry['totalVisibleTextElements']:3d} "
                    f"min={str(entry['minFontPx']):>5s}px "
                    f"<13px={entry['under13Count']:3d} "
                    f"<14px(body/lbl)={entry['under14BodyOrLabelCount']:3d} "
                    f"overflow={entry['overflowPx']}px\n"
                )
    pro_tb = result["views"].get("desktop_pro_topbar", {})
    if pro_tb:
        sys.stderr.write(
            f"  [desktop_pro_topbar] ok={pro_tb.get('ok')} tabs={pro_tb.get('visibleTabCount')} "
            f"rightClearance={pro_tb.get('rightClearancePx')}px leftClearance={pro_tb.get('leftClearancePx')}px "
            f"overflow={pro_tb.get('overflowPx')}px\n"
        )
    inter = result["views"].get("portfolio_interactive", {})
    if inter:
        passed = sum(1 for c in inter.get("checks", {}).values() if c.get("ok"))
        total = len(inter.get("checks", {}))
        sys.stderr.write(f"  [portfolio_interactive] present={inter.get('present')} checks={passed}/{total}\n")
    sys.stderr.write(
        f"  [runtime] console_errors={len(result['consoleErrors'])} "
        f"page_errors={len(result['pageErrors'])} http_5xx={len(result['http5xx'])} "
        f"hard_failures={result['hardFailureCount']}\n"
    )

    print(json.dumps(result, indent=2))

    if args.report_only:
        return 0
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
