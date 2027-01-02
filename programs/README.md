# Solana strategy programs

The strategy panel in **Yield** supports Guarded jupSOL, Kelly Alpha, Volatility Harvest, Peak SOL, USDC Core, Jupiter Earn USDC, Kamino USDC Prime and Kamino USDC Lending. Allocation rules and mint addresses live in [strategy-policy.ts](../src/solana/strategy-policy.ts).

## Before approving a transaction

The app checks both executable accounts, the upgradeable loader, the upgrade authority and the deployed bytes at a finalized slot. It checks the genesis hash separately. Configured addresses alone do not prove a deployment. [Program checks](../src/solana/strategy-programs.ts) and `GET /api/solana/strategies` expose the status for the current release. A mismatch pauses transactions that use the programs. See the [release and recovery checklist](GOVERNANCE.md).

- A plan divides the entered amount into separate transactions. Each step requires a fresh simulation and explicit wallet approval. If a later step fails or you stop, earlier steps remain in your wallet. A partial allocation can have a different risk profile.
- The [guard](turgalium-intel/src/entrypoint.rs) checks the signer, token accounts, starting balances, slot deadline, maximum debit and minimum credit around a venue operation. The market scoring and rate calculations run off chain.
- The [position program](turgalium-vault/src/entrypoint.rs) initializes an SPL token account for each wallet, strategy namespace and mint. Your wallet retains token authority. The program transfers the actual output increase on deposit and returns account rent on a full withdrawal. The fee payer and upgrade authority have no token delegation.
- The [wallet checks](../src/solana/strategy-verifier.ts) verify the serialized message, account addresses, amounts and instructions before handing it to the wallet. If the response is interrupted, use **Check confirmation** on the same device and wallet. The app records progress in local storage. Clearing it removes the step history. Review wallet activity before starting over.

## Exits and risk

**Withdraw** redeems or swaps the selected portion of each holding. With an existing wrapped SOL balance a SOL redemption can return wSOL. **Get tokens** transfers the underlying position tokens, including lending receipts, to your wallet without a swap. A wallet with SPL transfer support can also move those tokens directly using the account address shown in the panel. This does not unwind a loan.

Guarded jupSOL starts in unleveraged spot. A separate Kamino review is required to borrow. Leverage can cause liquidation. Repayment is manual. Missing entry signals do not prevent a repayment review. Market liquidity, venue availability, network fees and account rent still apply. There is no automatic rebalancing or guaranteed capital protection. Kelly peak tracking uses observations on the current device and resets when holdings change outside a completed rebalance.

### Repaying Guarded jupSOL

1. Connect the wallet that borrowed and select **Yield → Guarded jupSOL**. Open **Repay Kamino loan** or use **Check existing loan** if program verification is unavailable. Check the linked lending account. This is the wallet's Kamino Main Market jupSOL/SOL Multiply obligation, ID 79. An empty strategy balance does not mean the loan is paid.
2. **Repay and return jupSOL to strategy** requires verified programs. **Repay and return jupSOL to wallet** works independently of the two programs. The wallet option uses a Kamino flash loan to settle the debt, releases the collateral, swaps part of it for SOL via Jupiter and repays the flash loan in one transaction. Remaining jupSOL goes to the wallet. The strategy position stays untouched.
3. Review the loan address, debt, swap, estimated wallet return and fees. The app declines to proceed with existing wrapped SOL, unavailable quotes, insufficient collateral or an unsuccessful simulation. Repayment requires your wallet approval. Risk continues until confirmation. Check the confirmed transaction and the lending account before retrying.
4. If both quotes fail, keep the exact lending address and use [Kamino's repayment documentation](https://docs.kamino.com/build/developers/borrow/operations/repay) to identify the matching obligation and market. Ordinary repayment requires the debt token. A generic deposit, an unrelated obligation or a direct SPL transfer will not settle this debt. If you cannot match the account, do not sign.

## Build and verify locally

Use Node 22, Solana platform tools v1.56 and a validator with sBPF v3 support. The build only produces bytecode. It does not generate keys or submit transactions.

```sh
npm ci
npm run typecheck
node --import tsx --test tests/strategy-execution.test.ts tests/guarded-wallet-exit.test.ts
bash scripts/verify-strategy-programs.sh
```

The verification script compares both SHA-256 values with `PROGRAM_HASHES` and runs the rebuilt programs on an isolated loopback validator with disposable accounts and synthetic mints. It exercises deposits, partial and full withdrawals, rent recovery, direct wallet exits and atomic rollback. These tests do not constitute an independent audit.

For byte-for-byte reproduction use the release host platform, macOS ARM64. The CI option `--install-release-tools` verifies the archives for [platform tools v1.56](https://github.com/anza-xyz/platform-tools/releases/tag/v1.56) and [Agave v4.4.2](https://github.com/anza-xyz/agave/releases/tag/v4.4.2). The [Linux x86-64 rebuild](https://github.com/TrustlessMike/turgalium/actions/runs/53223132011) produced a different position program digest. A different digest must stop the check. Keep the approved mainnet pins unchanged.
