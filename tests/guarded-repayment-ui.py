"""[MOCK / SYNTHETIC] Isolated Chromium, fake account, no network or wallet signing."""
import json
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = json.loads((root / 'tests/fixtures/guarded-wallet-exit.json').read_text())
owner, obligation = fixture['ownerAddress'], fixture['obligation']
direct = 'Repay and return jupSOL to wallet'
strategy = 'Repay and return jupSOL to strategy'


def check(browser, width, active, wrapped=False, holdings_error=False):
    exit_only = not active or holdings_error
    page = browser.new_page(viewport={'width': width, 'height': 844}, service_workers='block')
    page.set_default_timeout(6000)
    failures, requests = [], []
    page.on('pageerror', lambda err: failures.append(str(err)))

    def intercept(route):
        url = urlsplit(route.request.url)
        name = url.path
        if url.hostname != 'turgalium.invalid':
            failures.append('Unexpected external request')
            return route.abort()
        if name == '/':
            return route.fulfill(content_type='text/html', body="""
                <meta charset="utf-8"><style>* {box-sizing:border-box}body{background:#0a0b0d}</style>
                <link rel="stylesheet" href="/strategy-desk.css"><main id="strategyDesk"></main>
                <script type="module">
                  import {activateStrategyDesk} from '/strategy-desk.js';
                  activateStrategyDesk();
                </script>""")
        if name in ['/strategy-desk.js', '/strategy-desk.css', '/vendor/solana-web3.js']:
            return route.fulfill(path=root / 'public' / name[1:])
        if name == '/wallets.js':
            return route.fulfill(content_type='application/javascript', body="""
                import {VersionedTransaction,verifyMultiplyTransaction} from '/vendor/solana-web3.js';
                export const getConnectedSolanaAddress=()=>'%s';
                export const isUserRejectedError=e=>e.message==='Synthetic cancellation';
                export async function signAndSendSolanaVersionedTx(payload,opts) {
                    const bytes=Uint8Array.from(atob(payload),c=>c.charCodeAt(0));
                    verifyMultiplyTransaction(VersionedTransaction.deserialize(bytes),
                        getConnectedSolanaAddress(),opts.review,opts.step);
                    window.reviewed=opts.step.action;
                    throw new Error('Synthetic cancellation');
                }
            """ % owner)
        if name == '/api/solana/strategies':
            return route.fulfill(json={'programs': {'active': active, 'guard': {'address': 'guard'},
                                                    'vault': {'address': 'vault'}}, 'strategies': []})
        if name == '/api/solana/strategies/plan':
            if holdings_error:
                return route.fulfill(status=400, json={'error': 'Position unavailable.'})
            return route.fulfill(json={'ownerAddress': owner, 'strategyId': 'guarded-jupsol',
                                       'holdings': [], 'checkLoan': True})
        if name == '/api/solana/strategies/guarded':
            assert route.request.post_data_json == {'ownerAddress': owner, 'exitOnly': exit_only}
            return route.fulfill(json={'ownerAddress': owner, 'hasDebt': True, 'canClose': not wrapped,
                                       'walletExitOnly': exit_only, 'obligation': obligation,
                                       'signal': None, 'canOpen': False, 'amountRaw': '0'})
        if name == '/api/solana/strategies/multiply':
            requests.append(route.request.post_data_json)
            if len(requests) == 1:
                return route.fulfill(status=400, json={'error': 'Quote unavailable.'})
            return route.fulfill(json={**fixture, 'expiresAt': int(time.time()*1000)+30000})
        failures.append(name)
        return route.abort()

    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def layout(stage):
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if os.getenv('REPAYMENT_SCREENSHOTS'):
            out = Path(os.environ['REPAYMENT_SCREENSHOTS']) / f'{stage}-{width}-{active}-{wrapped}.png'
            page.locator('#strategyDesk').screenshot(path=out)

    page.route('**/*', intercept)
    page.goto('https://turgalium.invalid/')
    expect(button(direct)).to_be_visible()
    expect(button(strategy)).to_have_count(int(not exit_only))
    expect(page.locator('.sd-borrow > a')).to_have_attribute('href', 'https://explorer.solana.com/address/'+obligation)
    page.get_by_text('If repayment is unavailable', exact=True).click()
    guide = page.get_by_role('link', name='Kamino repayment guide')
    expect(guide).to_be_visible()
    expect(guide).to_have_attribute('href', 'https://docs.kamino.com/build/developers/borrow/operations/repay')
    page.get_by_text('If repayment is unavailable', exact=True).click()
    expect(page.locator('.sd-borrow')).not_to_contain_text('at any time')
    if not active:
        expect(button('Review deposit')).to_be_disabled()
    if exit_only:
        expect(page.locator('.sd-borrow')).to_contain_text('Return to strategy is paused')
    if holdings_error:
        expect(page.get_by_role('alert')).to_contain_text('Position unavailable.')
    layout('loan')
    if wrapped:
        expect(button(direct)).to_be_disabled()
        expect(page.locator('.sd-borrow')).to_contain_text('Unwrap your existing wSOL')
        assert not requests
    else:
        button(direct).click()
        expect(page.get_by_role('alert')).to_contain_text('Quote unavailable.')
        expect(button('Approve in wallet')).to_have_count(0)
        button(direct).click()
        expect(button('Approve in wallet')).to_be_enabled()
        expect(page.locator('#strategyDesk')).to_contain_text('Estimated wallet return')
        layout('review')
        assert requests == [dict(ownerAddress=owner, action='close-wallet', expectedObligation=obligation)]*2
        button('Approve in wallet').click()
        expect(page.get_by_role('alert')).to_contain_text('Signature cancelled.')
        assert page.evaluate('window.reviewed') == 'close-wallet'
        button('Back').click()
        expect(button(direct)).to_be_enabled()
        assert not page.evaluate("localStorage.getItem('tg-strategy-v2:'+ '%s')" % owner)
    assert not failures, failures
    page.close()
    print(f'PASS [MOCK / SYNTHETIC] width={width} programsActive={active} wSOL={wrapped} holdingsError={holdings_error}')


with sync_playwright() as playwright:
    chromium = playwright.chromium.launch(headless=True)
    try:
        check(chromium, 390, False)
        check(chromium, 1280, True)
        check(chromium, 320, False, wrapped=True)
        check(chromium, 375, True, holdings_error=True)
    finally:
        chromium.close()
