# Strategy release and recovery checklist

## Read-only control check

From the release root, run the following commands with Node 22, installed dependencies and Foundry.

```sh
forge build
node --import tsx scripts/check-strategy-governance.ts
```

Keep the output with the release commit and both SBF build hashes. This check uses two public providers per network. It reads finalized Solana program records and compares the Monad runtime with the local build at a common finalized block. Treat missing data, provider disagreement, an unexpected owner, a pause or a changed pin as a release stop. Check the deployed app separately after every release. This is a point-in-time check.

## Who controls changes

- The [two Solana programs](../src/solana/strategy-programs.ts) share one pinned upgrade authority. Loader records alone do not establish a human approval threshold, independent signers or a recoverable backup. Treat custody as single-key until verified. Each position's SPL token authority remains the user's wallet.
- The [Monad deployment record](../contracts/deployments.json) distinguishes the active owner from the nominee. A pending nomination leaves the active owner in control. Only the nominee can accept. Verify the finalized getters and event before recording a completed transfer. The release check never submits a transaction.
- The Solidity vault is separate from the Solana position program. For any future Solidity vault deployment, reconcile `PauseChanged`, `AllocationAdminChanged`, `VaultAdminTransferStarted` and `VaultAdminTransferred` against the current getters and finalized receipts.

## Before changing Solana custody or code

1. Resolve the approved public vault, provider, multisig account and threshold. Independently verify the controlling program, vault derivation, members, permissions, quorum, any delay and recovery policy with the signers. Validate the recovery path in an isolated rehearsal. Keep all signing material outside the repository and the app. Without these checks, leave the authority unchanged.
2. Record the old and proposed authorities, both binary hashes, program IDs, ProgramData addresses, upgrade slots and a known-good app revision. Retain the old binaries. Have independent approvers review the exact changes. An app redeploy cannot reverse an on-chain change.
3. Run the [validator suite and repayment checks](README.md). Rehearse a full release and restore on an isolated cluster. Include the direct SPL transfer, the wallet-only loan exit and partial rollout failure. For a multisig, prove both quorum approval and recovery with the intended provider before transferring control.
4. Coordinate the app pins with the [Solana upgrade](https://solana.com/docs/programs/deploying). Never loosen bytecode or authority checks to get past a mismatch. Verify both finalized records again before resuming strategy transactions. Monitor the two program records for unexpected changes during deployment and verify the public status and exit paths after deployment.
5. On divergence, stop new strategy prepares, preserve receipts and reconcile both providers. Keep the independent loan exit available. A rollback requires the current authority and a separate approved transaction for any on-chain change. Restore the matching app only after both programs match the approved pins. Recheck the positions and loan state.

## Test scope

The required Monad fork tests create synthetic borrowers. The same-asset case uses the deployed settings. The cross-asset case enables [Uniswap v3 SwapRouter02](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-monad-deployments) only on the disposable fork. It exercises an actual pool at a pinned block. The production aggregator routes require their own quote and simulation. The optional historical borrower test skips explicitly when its prerequisites are absent.
