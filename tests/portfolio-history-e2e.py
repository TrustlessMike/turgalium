#!/usr/bin/env python3
"""[MOCK / SYNTHETIC] Offline replay UI. Run with python3.14 tests/portfolio-history-e2e.py."""

import json
import os
import subprocess
import tempfile
import time
from contextlib import contextmanager
from functools import cache
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PORT = int(os.getenv("TURGALIUM_PORTFOLIO_HISTORY_PORT", "4662"))
BASE = f"http://127.0.0.1:{PORT}"
HISTORY = "/api/solana/portfolio-backtest"
SIMULATION = "/api/solana/portfolio-monte-carlo"
WEIGHT_KEYS = ["stable_yield", "sol_staking", "jlp_fees", "sol_loop"]


@cache
def replay(weights):
    # Use production validation and replay for each allocation received by the browser.
    script = """
    import {parseHistoricalWeights, runPortfolioHistoricalBacktest}
      from './src/solana/portfolio-historical-backtest.ts';
    const days = Array.from({length: 731}, (_, i) => ({
      day: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
      jupSolUsd: 125 + 32 * Math.sin(i / 24) - i / 22,
      jlpUsd: 3 + .4 * Math.sin(i / 44) + i / 1800,
      usdcUsd: 1, debtUsdcUsd: 1, usdcSupplyApyPct: 5, usdcBorrowApyPct: 7,
    }));
    const result = runPortfolioHistoricalBacktest(days, parseHistoricalWeights(process.argv[1]));
    process.stdout.write(JSON.stringify(result));
    """
    return json.loads(subprocess.check_output(
        ["node", "--import", "tsx", "--input-type=module", "-e", script, weights],
        cwd=ROOT, text=True,
    ))


@contextmanager
def local_server():
    with tempfile.TemporaryDirectory() as folder:
        log = Path(folder) / "server.log"
        env = dict(os.environ, PORT=str(PORT), HOST="127.0.0.1",
                   TURGALIUM_ENABLE_POLLERS="0", TURGALIUM_DATA_DIR=folder)
        with log.open("w") as out:
            server = subprocess.Popen(["node", "--import", "tsx", "src/server/index.ts"],
                                      env=env, cwd=ROOT, stdout=out, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 15
            while '"event":"server_listening"' not in log.read_text():
                if server.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError(f"Could not start {BASE}\n{log.read_text()}")
                time.sleep(0.1)
            yield
        finally:
            server.terminate()
            server.wait(timeout=15)


def pct(value):
    return ("+" if value > 0 else "") + f"{value:.2f}%"


def check_result(panel, data, mix, days):
    expect(panel.locator("#pmcHistoryMix")).to_have_value(mix)
    expect(panel.page.locator("#pmcChartPortfolioSelect")).to_have_value(mix)
    expect(panel.locator('[data-history-days][aria-pressed="true"]')).to_have_attribute("data-history-days", str(days))
    period = next(p for p in data["periods"] if p["days"] == days)
    results = {row["id"]: row for row in period["results"]}
    original = next(m for m in data["mixes"] if m["id"] == mix)
    disclosure = panel.locator(".pmc-history-disclosure")
    if original["weights"]["sol_loop"] > 0:
        expect(disclosure).to_be_visible()
        expect(disclosure).to_contain_text("[MOCK / SYNTHETIC]")
    else:
        expect(disclosure).to_have_count(0)
    expect(panel.locator(".pmc-history-simulate")).to_have_count(int(original["weights"]["stable_yield"] < 100))
    row, cash = results[mix], results["safe_vaults"]
    cases = {"base": (row["base"], row["higherCosts"])}
    if mix != "safe_vaults":
        cases["halfRisk"] = row["halfRisk"], row["halfRiskHigherCosts"]
        cases["cash"] = cash["base"], cash["higherCosts"]
    expect(panel.locator("[data-history-case]")).to_have_count(len(cases))
    for name, (result, stressed) in cases.items():
        card = panel.locator(f'[data-history-case="{name}"]')
        expect(card).to_be_visible()
        expect(card.locator(".pmc-history-end b")).to_have_text(pct(result["returnPct"]))
        expect(card.locator(".pmc-history-end strong")).to_have_text(f"${result['endUsdPer10k']:,.2f}")
        expect(card.locator(".pmc-history-row strong")).to_have_text([
            f"{result['maxDrawdownPct']:.2f}%", pct(stressed["returnPct"]),
        ])
    bars = panel.locator(".pmc-history-bars [data-window-end]")
    windows = [] if mix == "safe_vaults" else data["windows"]
    expect(bars).to_have_count(len(windows))
    displayed = bars.evaluate_all("""bars => bars.map(bar => [
        bar.dataset.windowEnd, ...Array.from(bar.querySelectorAll('span'), el => el.textContent)
    ])""")
    expected = []
    for window in windows:
        pair = next(r for r in window["results"] if r["id"] == mix)
        expected.append([window["end"], pct(pair["base"]["returnPct"]), pct(pair["halfRisk"]["returnPct"])])
    assert displayed == expected, (displayed, expected)
    assert panel.evaluate("""el => el.scrollWidth <= el.clientWidth + 1 &&
        document.documentElement.scrollWidth <= window.innerWidth + 1"""), "Replay overflow"


def check_handoff(panel, before, mix, rounded):
    page = panel.page
    prior_link = page.evaluate("TurgaliumPortfolioStudio.buildShareUrl()")
    source = next(m for m in before["mixes"] if m["id"] == mix)
    preview = panel.locator("#pmcHistoryPreview")
    expect(preview).to_be_visible()
    assert ("rounded to 0.1%" in preview.inner_text()) == rounded
    values = preview.locator(".pmc-history-weights span").all_inner_texts()
    assert [item.split()[0] for item in values] == ["USDC", "jupSOL", "JLP", "Growth"]
    visible = [float(item.split()[-1].rstrip("%")) for item in values]
    assert sum(round(value * 10) for value in visible) == 1000, visible
    for key, value in zip(WEIGHT_KEYS, visible):
        assert abs(value - source["reduced"][key]) <= 0.050001, visible
    action = panel.get_by_role("button", name="Simulate More USDC")
    expect(action).to_have_attribute("aria-describedby", "pmcHistoryPreview")
    if page.viewport_size["width"] >= 600:
        action.hover()
        # The generic history button hover must not put dark text on this dark CTA.
        contrast = action.evaluate("""async button => {
          await new Promise(requestAnimationFrame);
          await Promise.all(button.getAnimations().map(animation => animation.finished));
          if (!button.matches(':hover')) throw Error('Simulation button lost hover');
          const luminance = rgb => rgb.match(/[0-9.]+/g).slice(0, 3)
            .map(n => Number(n) / 255)
            .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
            .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
          const style = getComputedStyle(button);
          const a = luminance(style.color), b = luminance(style.backgroundColor);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }""")
        assert contrast >= 4.5, f"Simulation button hover contrast {contrast:.2f}:1"
    shots = os.getenv("TURGALIUM_E2E_SCREENSHOT_DIR")
    if shots and rounded:
        prefix = Path(shots) / f"portfolio-replay-synthetic-{page.viewport_size['width']}"
        panel.screenshot(path=f"{prefix}-preview.png")
    with page.expect_response(BASE + SIMULATION) as sim, page.expect_response(BASE + HISTORY + "?*") as history:
        action.press("Enter")
    payload = sim.value.request.post_data_json
    assert payload["riskProfile"] == "custom" and payload["seed"] == 19
    assert [payload["customWeights"][k] for k in WEIGHT_KEYS] == visible, payload
    assert sim.value.ok
    check_result(panel, history.value.json(), "custom", 730)
    for key, value in zip(WEIGHT_KEYS, visible):
        expect(page.locator(f"#pmcMixSlider_{key}")).to_have_value(f"{value:g}")
    undo = page.locator("#pmcAppliedBanner").get_by_role("button", name="Undo Change")
    expect(undo).to_be_focused()
    expect(page.locator("#pmcAppliedBanner + #pmcFanCard .pmc-chart-title")).to_contain_text("Custom Mix")
    expect(page.locator("#pmcFanCard .pmc-chart-title")).to_be_in_viewport()
    if shots and rounded:
        page.screenshot(path=f"{prefix}-undo.png")
    with page.expect_response(BASE + SIMULATION) as restored, page.expect_response(BASE + HISTORY + "?*"):
        undo.press("Enter")
    assert restored.value.ok
    check_result(panel, before, mix, 730)
    expect(panel.locator(":scope > summary")).to_be_focused()
    assert page.evaluate("TurgaliumPortfolioStudio.buildShareUrl()") == prior_link


def exercise(page):
    errors, requests = [], []
    outage = False
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route_request(route):
        req = route.request
        url = urlsplit(req.url)
        if not req.url.startswith(BASE + "/"):
            return route.abort()
        if url.path == HISTORY and req.method == "GET":
            weights, = parse_qs(url.query)["weights"]
            requests.append(weights)
            if outage:
                return route.fulfill(status=502, json={"error": "Synthetic outage"})
            return route.fulfill(json=replay(weights))
        if url.path == SIMULATION and req.method == "POST" and not req.post_data_json.get("useLiveRates"):
            return route.continue_()
        if url.path == "/api/solana/yield-strategies":
            return route.fulfill(json={"strategies": []})
        if req.method == "GET" and (not url.path.startswith("/api/") or url.path in
                                    {"/api/config", "/api/health", "/api/families", "/api/jobs"}):
            return route.continue_()
        errors.append(f"Unexpected request {req.method} {url.path}")
        route.abort()

    page.route("**/*", route_request)
    page.goto(BASE + "/?view=portfolio&portfolio=custom&seed=19", wait_until="domcontentloaded")
    panel = page.locator("details#pmcHistoryPanel")
    expect(panel).to_be_hidden()
    page.get_by_role("button", name="Full analysis").click()
    chart = page.locator("#pmcChartPortfolioSelect")
    mix = panel.locator("select#pmcHistoryMix")
    slider = page.locator("#pmcMixSlider_stable_yield")
    expect(chart).to_have_value("custom")
    summary = panel.locator(":scope > summary")
    expect(summary).to_be_visible()
    assert not panel.evaluate("el => el.open") and not requests, requests
    summary.click()
    first = replay("35,25,25,15")
    assert first["observations"] == 731 and len(first["windows"]) == 8
    check_result(panel, first, "custom", 365)
    assert requests == ["35,25,25,15"], requests

    mix.select_option("safe_vaults")
    check_result(panel, first, "safe_vaults", 365)
    mix.select_option("kelly_growth_loops")
    check_result(panel, first, "kelly_growth_loops", 365)
    for days in [90, 180, first["finalThirdDays"], 730]:
        panel.locator(f'button[data-history-days="{days}"]').click()
        check_result(panel, first, "kelly_growth_loops", days)
        if days == first["finalThirdDays"]:
            expect(panel.locator(".pmc-history-dates")).to_contain_text("Final third")
    chart.select_option("custom")
    check_result(panel, first, "custom", 730)
    assert requests == ["35,25,25,15"], "Mix and duration switches should use the loaded response"

    def move_slider():
        with page.expect_response(BASE + SIMULATION) as simulation, page.expect_response(BASE + HISTORY + "?*") as history:
            slider.press("ArrowRight")
        visible = [page.locator(f"#pmcMixSlider_{key}").input_value() for key in WEIGHT_KEYS]
        assert requests[-1] == ",".join(visible), (requests, visible)
        active = simulation.value.request.post_data_json["customWeights"]
        assert [active[key] for key in WEIGHT_KEYS] == list(map(float, visible)), active
        assert sum(round(float(value) * 10) for value in visible) == 1000, visible
        return history.value

    updated = move_slider()
    expect(slider).to_have_value("35.1")
    assert updated.status == 200
    check_result(panel, updated.json(), "custom", 730)

    outage = True
    failure = move_slider()
    expect(slider).to_have_value("35.2")
    assert failure.status == 502
    retry = panel.locator(".pmc-history-retry")
    expect(retry).to_be_visible()
    expect(panel.locator("[data-history-case], [data-window-end]")).to_have_count(0)
    outage = False
    with page.expect_response(BASE + HISTORY + "?*") as recovery:
        retry.click()
    assert recovery.value.url == failure.url and recovery.value.status == 200
    check_result(panel, recovery.value.json(), "custom", 730)
    expect(retry).to_have_count(0)

    # A closed panel should not fetch when sliders change. Reopening must use the latest mix.
    summary.click()
    expect(panel.locator("[data-history-case]")).to_have_count(0)
    request_count = len(requests)
    with page.expect_response(BASE + SIMULATION):
        slider.press("ArrowRight")
    expect(slider).to_have_value("35.3")
    assert len(requests) == request_count, requests
    with page.expect_response(BASE + HISTORY + "?*") as reopened:
        summary.click()
    assert requests[-1].startswith("35.3,"), requests
    check_result(panel, reopened.value.json(), "custom", 730)
    check_handoff(panel, reopened.value.json(), "custom", rounded=True)
    mix.select_option("kelly_growth_loops")
    check_handoff(panel, reopened.value.json(), "kelly_growth_loops", rounded=False)
    assert not errors, errors


if __name__ == "__main__":
    with local_server(), sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        for width, height in [(1440, 900), (320, 760)]:
            mobile = width < 600
            page = browser.new_page(viewport={"width": width, "height": height},
                                    has_touch=mobile, is_mobile=mobile,
                                    service_workers="block", reduced_motion="reduce")
            page.set_default_timeout(8000)
            exercise(page)
            page.close()
            print(f"[MOCK / SYNTHETIC] {width}x{height} passed lazy replay, periods, sliders, recovery, rounded and exact simulation previews, and Undo")
        browser.close()
