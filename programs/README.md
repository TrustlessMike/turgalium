# Solana strategy programs

The strategy panel in **Yield** supports Guarded jupSOL, Kelly Alpha, Volatility Harvest, Peak SOL, USDC Core, Jupiter Earn USDC, Kamino USDC Prime and Kamino USDC Lending. Allocation rules and mint addresses live in [strategy-policy.ts](../src/solana/strategy-policy.ts).

## Before approving a transaction

The app checks both executable accounts, the upgradeable loader, the upgrade authority and the deployed bytes at a finalized slot. It checks the genesis hash separately. Configured addresses alone do not prove a deployment. [Program checks](../src/solana/strategy-programs.ts) and `GET /api/solana/strategies` expose the status for the current release. The programs are upgradeable. After an upgrade, a bytecode mismatch pauses signing until a matching release is reviewed.

- A plan divides the entered amount into separate transactions. Each step requires a fresh simulation and explicit wallet approval. If a later step fails or you stop, earlier steps remain in your wallet. A partial allocation can have a different risk profile.
- The [guard](turgalium-intel/src/entrypoint.rs) checks the signer, token accounts, starting balances, slot deadline, maximum debit and minimum credit around a venue operation. The market scoring and rate calculations run off chain.
- The [position program](turgalium-vault/src/entrypoint.rs) initializes an SPL token account for each wallet, strategy namespace and mint. Your wallet retains token authority. The program transfers the actual output increase on deposit and returns account rent on a full withdrawal. The fee payer and upgrade authority have no token delegation.
- The [wallet checks](../src/solana/strategy-verifier.ts) verify the serialized message, account addresses, amounts and instructions before handing it to the wallet. If the response is interrupted, use **Check confirmation** on the same device and wallet. The app records progress in local storage. Clearing it removes the step history. Review wallet activity before starting over.

## Exits and risk

**Withdraw** redeems or swaps the selected portion of each holding. With an existing wrapped SOL balance a SOL redemption can return wSOL. **Get tokens** transfers the underlying position tokens, including lending receipts, to your wallet without a swap. A wallet with SPL transfer support can also move those tokens directly using the account address shown in the panel. This does not unwind a loan.

Guarded jupSOL starts in unleveraged spot. A separate Kamino review is required to borrow. Leverage can cause liquidation. Repayment is manual and remains available when entry signals are unavailable. Market liquidity, venue availability, network fees and account rent still apply. There is no automatic rebalancing or guaranteed capital protection. Kelly peak tracking uses observations on the current device and resets when holdings change outside a completed rebalance.

## Build and verify locally

Use Node 22, Solana platform tools v1.56 and a validator with sBPF v3 support. The build only produces bytecode. It does not generate keys or submit transactions.

```sh
npm ci
npm run typecheck
node --import tsx --test tests/strategy-execution.test.ts
bash scripts/build-strategy-programs.sh
```

Compare the two printed SHA-256 values with `PROGRAM_HASHES` in [strategy-programs.ts](../src/solana/strategy-programs.ts). To run the local integration test, start a fresh disposable validator using the devnet program identifiers as local addresses. This test used Agave 4.4.2.

```sh
solana-test-validator --bind-address 127.0.0.1 --ledger "$(mktemp -d)" \
  --rpc-port 18981 --faucet-port 18985 --gossip-port 18900 --dynamic-port-range 18902-18948 \
  --mint AgN1SnnCjpgChf3972w9WUk5S7gKEYYQyLtEh85wYuQx \
  --bpf-program G7fD54QmdBEyUEMSJcgFQWNzGxVpYKsvoimAsWwqN9Z9 programs/target/deploy/turgalium_intel.so \
  --bpf-program 8ix3BCZLdngAzDtUNTyD3S61mD5qLBRQbxnHNZcoUKfy programs/target/deploy/turgalium_vault.so
```

In a separate terminal run `node --import tsx scripts/test-strategy-validator.ts`, then stop the validator. The test checks the program hashes before using newly generated local accounts and synthetic mints. It exercises deposits, exits, recovery and atomic rollback. It never targets a public RPC. These checks do not constitute an independent audit.
