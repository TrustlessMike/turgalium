#!/usr/bin/env python3
"""[MOCK / SYNTHETIC] Offline SOL history regression. Run with python3.14 tests/sol-history-e2e.py."""

import json
import os
import subprocess
import tempfile
import time
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PORT = int(os.getenv("TURGALIUM_SOL_HISTORY_PORT", "4661"))
BASE = f"http://127.0.0.1:{PORT}"
HISTORY = "/api/solana/sol-backtest"
LOOPS = "/api/solana/sol-loops"
BOOTSTRAP = {"/api/config", "/api/families", "/api/health", "/api/jobs"}


def fixtures():
    # Exercise the actual response and curves, including a peak, a crash and a recovery.
    script = """
    import {runSolHistoricalBacktest as replay} from './src/solana/sol-historical-backtest.ts';
    const days = Array.from({length: 366}, (_, i) => {
      const price = i < 120 ? 100 + i : i < 240 ? 220 - 1.5 * (i - 120) : 40 + (i - 240) * .4;
      return {
        day: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
        jito: 6.9, jupsol: 7, msol: 7, inf: 6,
        kaminoSupply: 3, kaminoBorrow: 4, kaminoBorrowSource: 'kamino_reserve',
        marginfiSupply: 3, marginfiBorrow: 4, kaminoUsdcApy: 5,
        solPriceUsd: price, coinbaseSolPriceUsd: price + 1,
        jupSolOracleRatio: 1 + i * .0002, jupSolReserveRatio: 1 + i * .0002 - (i === 60 ? .01 : 0)
      };
    });
    const full = replay(days);
    const short = structuredClone(days.slice(0, 70));
    delete short[23].solPriceUsd;
    delete short[23].jupSolOracleRatio;
    delete short[23].jupSolReserveRatio;
    short[30].kaminoBorrowSource = 'supply_estimate';
    const missing = replay(short, ['Missing a SOL closing price']);
    process.stdout.write(JSON.stringify({full, missing}));
    """
    output = subprocess.check_output(
        ["node", "--import", "tsx", "--input-type=module"], input=script, cwd=ROOT, text=True
    )
    data = json.loads(output)
    assert data["full"]["coinbaseComparison"] and data["full"]["forwardTest"]
    assert data["missing"]["dataQuality"]["missingSolPriceDays"] == 1
    return data["full"], data["missing"]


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
            # Wait for our own process, never an existing service on a busy port.
            deadline = time.monotonic() + 15
            while '"event":"server_listening"' not in log.read_text():
                if server.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError(f"Could not start {BASE}\n{log.read_text()}")
                time.sleep(0.1)
            yield
        finally:
            server.terminate()
            server.wait(timeout=15)


def metric(panel, label, expected):
    tile = panel.locator(".history-stats .sol-mon-kpi").filter(
        has=panel.page.get_by_text(label, exact=True)
    )
    expect(tile).to_be_visible()
    expect(tile.locator(".sol-mon-kpi-val")).to_have_text(expected)


def check_chart(panel, curve, unit, region):
    slider = panel.get_by_role("slider", name="Inspect historical values by date")
    expect(slider).to_be_visible()
    expect(slider.locator("polyline")).to_have_count(3)
    last = len(curve) - 1
    expect(slider).to_have_attribute("aria-valuemax", str(last))
    for key, idx in [("Home", 0), ("ArrowRight", 1), ("ArrowLeft", 0), ("End", last)]:
        slider.press(key)
        point = curve[idx]
        day = date.fromisoformat(point["day"])
        stamp = f"{day:%b} {day.day}, {day.year}"
        value = f"${point['usd']:,.2f}" if unit == "usd" else f"{point['sol']:.2f} SOL"
        expect(slider).to_have_attribute("aria-valuenow", str(idx))
        expect(panel.locator(".history-stamp")).to_have_text(stamp)
        expect(panel.locator(".history-key strong").first).to_have_text(value)
        accessible = slider.get_attribute("aria-valuetext")
        assert stamp in accessible and value in accessible, accessible

    panel.locator("summary").click()
    expect(panel.get_by_role("region", name=region)).to_be_visible()
    assert panel.evaluate("""el => el.scrollWidth <= el.clientWidth + 1 &&
        document.documentElement.scrollWidth <= window.innerWidth + 1"""), "History overflow"


def exercise(page, full, missing):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    live = {"condensedWinners": [{
        "spec": {"id": "sample", "name": "Synthetic jupSOL", "kind": "spot_1x"},
        "liveMetrics": {"liveMode": "spot_1x", "activeLst": "jupSOL", "headlineInstantApyPct": 7},
        "simulation": {"riskAdjustedScore": 70, "realizedMeanSolApyPct": 7, "p05SolApyPct": 6,
                       "solSharpe": 1, "maxSolDrawdownP95Pct": 2, "probLoseSolPct": 0},
    }]}
    feeds = {HISTORY: full, LOOPS: live, "/api/solana/yield-strategies": {"strategies": []}}

    def route_request(route):
        url = route.request.url
        path = urlsplit(url).path
        if not url.startswith(BASE + "/"):
            return route.abort()
        if path in feeds:
            if feeds[path] is None:
                return route.fulfill(status=503, json={"error": "Synthetic outage"})
            return route.fulfill(json=feeds[path])
        if route.request.method != "GET" or (path.startswith("/api/") and path not in BOOTSTRAP):
            errors.append(f"Unexpected request {route.request.method} {path}")
            return route.abort()
        route.continue_()

    page.route("**/*", route_request)
    page.goto(BASE + "/?view=sol-yield", wait_until="domcontentloaded")
    desk = page.locator("#solYieldStandaloneHost")
    panel = desk.locator("#solYieldScorecardCard")
    expect(desk.locator(".yield-returns dd")).to_have_count(2)
    expect(desk.locator(".yield-risk")).to_contain_text("excludes liquidations")
    expect(panel).to_be_hidden()
    desk.get_by_role("button", name="Full analysis").click()
    status = desk.locator("#solHistoryStatus")
    rates = desk.locator("#solLoopStrategiesPanel")
    winner = rates.get_by_text("Synthetic jupSOL", exact=True)
    refresh = rates.get_by_role("button", name="Refresh Rates", exact=True)
    selected = panel.locator('.history-switch button[aria-pressed="true"]')
    expect(winner).to_be_visible()
    expect(selected).to_have_text("SOL yield")
    sy = full["solYieldScorecard"]
    strategy = next(r for r in full["allStrategies"] if r["id"] == sy["strategyId"])
    curve = next(r for r in sy["rows"] if r["id"] == sy["strategyId"])["solCurve"]
    metric(panel, "SOL return", f"{strategy['fullHistory']['totalReturnPct']:+.2f}%")
    metric(panel, "USD return", f"{strategy['usdMetrics']['usdTotalReturnPct']:+.2f}%")
    metric(panel, "Max drawdown", f"{strategy['usdMetrics']['usdMaxDrawdownPct']:.2f}%")
    check_chart(panel, curve, "sol", "SOL yields and stress tests")
    marks = panel.get_by_role("region", name="Sensitivity to collateral valuation")
    expect(marks).to_be_visible()
    for label, kind in [("Oracle prices", "oracle"), ("Reserve prices", "reserve")]:
        row = marks.get_by_role("row").filter(has_text=label)
        drawdown = full["collateralSensitivity"][kind]["maxDrawdownPct"]
        expect(row.get_by_role("cell").last).to_have_text(f"{drawdown:.2f}%")

    panel.get_by_role("button", name="USD trend").click()
    expect(selected).to_have_text("USD trend")
    expect(panel.get_by_role("heading")).to_have_text("SOL / USDC trend strategy")
    whole, half = full["allWeatherScorecard"]["entryComparisons"]
    metric(panel, "Full entry", f"{whole['base']['returnPct']:+.2f}%")
    metric(panel, "Half entry", f"{half['base']['returnPct']:+.2f}%")
    metric(panel, "Max USD drop", f"{whole['base']['maxDrawdownPct']:.2f}%")
    check_chart(panel, whole["usdCurve"], "usd", "Full history by exchange and entry size")
    for name in ["Full history by exchange and entry size", "Held-out execution sensitivity"]:
        table = panel.get_by_role("region", name=name)
        expect(table.get_by_role("cell", name="Coinbase")).to_have_count(2)
        expect(table.get_by_role("cell", name="Binance.US")).to_have_count(2)

    panel.get_by_role("button", name="Holdout").click()
    expect(selected).to_have_text("Holdout")
    test = full["forwardTest"]
    picked = next(r for r in test["rows"] if r["id"] == test["selectedId"])
    expect(panel.get_by_role("heading")).to_contain_text(picked["label"])
    metric(panel, "SOL return", f"{picked['totalReturnPct']:+.2f}%")
    metric(panel, "Max USD drop", f"{picked['usdMaxDrawdownPct']:.2f}%")
    check_chart(panel, picked["curve"], "sol", "Training criteria and held-out results")

    # Hold a refresh open so stale results cannot slip through during loading or after failure.
    pending = []
    page.route(BASE + HISTORY + "?refresh=1", lambda route: pending.append(route), times=1)
    with page.expect_request(BASE + HISTORY + "?refresh=1"):
        refresh.click()
    expect(status).to_contain_text("Loading")
    expect(panel).to_have_count(0)
    pending.pop().fulfill(status=503, json={"error": "Synthetic history outage"})
    expect(status).to_contain_text("Historical backtest unavailable")
    expect(panel).to_have_count(0)
    expect(winner).to_be_visible()

    feeds[LOOPS] = None
    refresh.click()
    expect(rates).to_contain_text("SOL rate comparison unavailable")
    expect(winner).to_have_count(0)
    expect(status).to_have_count(0)
    expect(selected).to_have_text("Holdout")
    metric(panel, "SOL return", f"{picked['totalReturnPct']:+.2f}%")

    # A shorter series with a missing close cannot offer either USD trend or Holdout.
    feeds[LOOPS], feeds[HISTORY] = live, missing
    refresh.click()
    expect(winner).to_be_visible()
    expect(selected).to_have_text("SOL yield")
    expect(panel.locator(".history-switch button")).to_have_count(1)
    metric(panel, "USD return", "—")
    metric(panel, "Max drawdown", "—")
    expect(panel).to_contain_text("Missing SOL closes")
    expect(panel).to_contain_text("Paired jupSOL and SOL prices are unavailable")
    expect(marks).to_have_count(0)
    expect(panel.locator(".sol-mon-degraded")).to_contain_text("estimated")
    panel.locator("summary").click()
    expect(panel.get_by_text("Missing a SOL closing price")).to_be_visible()

    feeds[HISTORY] = {**full, "coinbaseComparison": None}
    refresh.click()
    expect(panel.locator(".history-switch button")).to_have_count(3)
    expect(winner).to_be_visible()
    expect(panel.locator(".sol-mon-degraded")).to_have_count(0)
    metric(panel, "USD return", f"{strategy['usdMetrics']['usdTotalReturnPct']:+.2f}%")
    panel.get_by_role("button", name="USD trend").click()
    expect(panel).to_contain_text("Coinbase comparison is unavailable")
    metric(panel, "Full entry", f"{whole['base']['returnPct']:+.2f}%")
    assert not errors, errors


if __name__ == "__main__":
    full, missing = fixtures()
    with local_server(), sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        for width, height in [(1440, 900), (320, 760)]:
            mobile = width < 600
            page = browser.new_page(viewport={"width": width, "height": height},
                                    has_touch=mobile, is_mobile=mobile,
                                    service_workers="block", reduced_motion="reduce")
            page.set_default_timeout(8000)
            exercise(page, full, missing)
            page.close()
            print(f"[MOCK / SYNTHETIC] {width}x{height} passed SOL, USD, holdout, keyboard, outages and recovery")
        browser.close()
