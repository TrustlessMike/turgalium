# Contributing to Turgalium

Contributions are welcome! Turgalium is MIT-licensed and built around strict fund-safety invariants and reproducible tests.

## Development Workflow

```bash
npm install
npm run typecheck
npm run build
npm test
```

Check the npm and Solana lockfiles with `python3 tests/dependency-alerts.py` (Python 3.11+).
For changes under `programs/`, use Rust 1.89 or newer and Solana platform tools v1.56
or a compatible newer release. Run these checks from the repository root.

```bash
for program in turgalium-intel turgalium-vault; do
  manifest="programs/$program/Cargo.toml"
  cargo test --locked --manifest-path "$manifest"
  cargo build-sbf --tools-version v1.56 --manifest-path "$manifest" -- --locked
done
```

When a wallet bundle changes, update its versioned import in `public/wallets.js`
and the browser test, then refresh the importing scripts and service worker cache
versions. The browser caches vendor files for a year.

For frontend / wallet / UX changes, also run syntax checks and the Playwright regression suite:

```bash
node --check public/app.js && node --check public/wallets.js
python3 tests/e2e-playwright.py
```

## Guidelines

- **Fail Closed on Safety Checks:** Borrow/debt guards, `eth_call` pre-flight simulations, `NaN`/invalid-input ROI gates, and authentication checks must fail closed on errors or timeouts.
- **Never Hardcode User Destinations or Private Keys:** Destination wallets must always come from explicit user input or a connected wallet.
- **Backtest Edge Cases:** Every new DeFi extractor, chain adapter, or security fix should include deterministic unit/backtest tests under `tests/`.
- **Keep Pull Requests Focused:** One clear feature or fix per PR with passing CI checks.
