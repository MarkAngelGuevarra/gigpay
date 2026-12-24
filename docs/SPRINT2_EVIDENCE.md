# Pre-approval work map (draft D1–D4)

**Status (November 18, 2026):** Sprint 2 features were built after Sprint 1, before program approval. The Sprint 2 proposal was not approved (Nov 18, 2026); a revised, technical-only SOW is pending. This page maps what exists for each item of the draft Sprint 2 proposal. None of it is claimed as funded or approved work.

Written November 6, 2026; on-chain numbers and D2(a) updated November 14, 2026 after BCC 2026 (Nov 12–13); D4(c) video (two parts) and D3 recording added November 15, 2026. Statuses are GigPay's own reading, not a program sign-off.

- **Done:** the behaviour is in `main` and has a test or a public record.
- **Partly:** some of it is in place, or it works but the required evidence is not there yet.
- **Not yet:** nothing to show.

## Baseline

The draft Sprint 2 SOW was submitted on October 22, 2026, to start on approval. It was not approved. **The commits dated October 26, 2026 are the pre-sprint baseline**, the state of the code when Sprint 2 work began: `6866518`, `58b5eb6`, `d02ca3f`, `3f94496`, `e04bc14`, `a78417e`, `28d36cd`, `222526d`, `0c7ea19`, `6a256c2`. They are listed below only where a later commit built on them. Two of them made claims that were later corrected: `0c7ea19` reported clean installs on three environments that could not be matched to real runs (corrected in `ab47c2b`, Nov 4), and `222526d` is the regression suite described under D4(a).

On-chain numbers below come from `src/data/onchainEscrows.json`, generated from Stellar Testnet by `scripts/index_escrows.mjs` on 2026-11-17 01:53 UTC.

## Deliverable 1: real-time task and escrow sync

| Criterion | Status | Files | Commits | Tests |
|:---|:---|:---|:---|:---|
| (a) Funded tasks appear in the freelancer feed within 500ms, no reload or polling | Partly | `src/context/TaskContext.jsx`, `src/lib/taskLifecycle.js` | baseline `58b5eb6`; `7b0a132`, `d2ce2a4` | `test/dispute_sync.test.js` (merge rules); `test/sync_latency.test.js` (`5753cd0`) |
| (b) Optimistic task card while the transaction confirms | Done | `src/context/TaskContext.jsx` ("Confirming" status, rolled back on failure) | `65a0959` | `test/onboarding_safety.test.js` |
| (c) Cross-window sync (BroadcastChannel, storage events) within 500ms | Partly | `src/context/TaskContext.jsx` | baseline `58b5eb6`, `6866518`; `5753cd0` | `test/sync_latency.test.js` (`npm run test:latency`, needs Playwright) |
| (d) Accepting a task updates it and removes it from the open pool in every window | Done | `src/lib/taskLifecycle.js` (`mergeTaskRecords`) | `d2ce2a4`, `7b0a132` | `test/dispute_sync.test.js` ("Available never overrides an accepted task") |

Notes:

- `test/sync_latency.test.js` times dispute raise and resolve between two tabs of the same browser and asserts p95 < 500ms. It does not time a funded task reaching the freelancer feed, and it does not measure sync between devices (Supabase Realtime). Recorded run: GitHub Actions run 42162411037 on commit `524fe5c` (Nov 6, 2026), n=40, median 1.9 ms, p95 4.9 ms, max 15.9 ms (https://github.com/MarkAngelGuevarra/gigpay/actions/runs/42162411037). CI repeats it on every push to main.
- Since Nov 11, 2026 (`cdd89b7`), the `tasks` table is in Supabase's Realtime publication, and the app also re-reads tasks every 10 seconds and when the page regains focus. Delivery between devices was seen working in two-phone dry runs but is not benchmarked.
- The draft SOW mentions reconciling with "contract events". The contract emits no events. The app reconciles by checking the transaction result and, since `58c4017`, the contract's `get_task`.

## Deliverable 2: practice wallet and public verification ledger

| Criterion | Status | Files | Commits | Tests |
|:---|:---|:---|:---|:---|
| (a) Mobile and extensionless users can fund and approve with the badged Testnet practice wallet | Done (used on their own phones by outside wallets on Nov 12, 2026; see On-chain activity) | `src/lib/stellar.js`, `src/context/AuthContext.jsx`, `supabase/functions/fund-practice-wallet` (removed Dec 24, 2026; see the approved SOW section below) | `663514e`, `e0256b6`, `65a0959` | `test/escrow_submission_integrity.test.js`, `test/onboarding_at_scale.test.js`, `test/onboarding_safety.test.js` |
| (b) Public ledger shows every on-chain escrow, methods, caller public keys, timestamps and Stellar Expert links | Done | `src/components/VerificationLedgerModal.jsx`, `src/lib/ledgerIntegrity.js`, `scripts/index_escrows.mjs` | `9f5f2e9`, `8702923`, `b5e36eb`, `6b87016` | `test/ledger_integrity.test.js` |
| (c) 1-click CSV export of the ledger | Done | `src/components/VerificationLedgerModal.jsx`, `src/lib/ledgerIntegrity.js` (`ledgerToCsv`) | baseline `d02ca3f`; `b5e36eb`, `d20f800` | `test/ledger_integrity.test.js` |

Notes:

- (a) Escrows #41–#46 were funded on Nov 5, 2026 from a practice wallet created on a team device, and #42, #43 and #45 were also released. That is team testing. Outside wallets did so at the Blockchain Campus Conference, Nov 12–13, 2026 (see On-chain activity).
- (b) The ledger reads a snapshot of the chain (75 escrows on Nov 17, 2026). It must be regenerated (`node scripts/index_escrows.mjs --write`) before a review. Escrows funded after the snapshot show up as "Database only" rows that are not counted.
- Before `b5e36eb` the CSV listed some escrows twice and left out #42, #43 and #45 as on-chain rows.

## Deliverable 3: proof of work, app-level release pause, CONFIRM

| Criterion | Status | Files | Commits | Tests |
|:---|:---|:---|:---|:---|
| (a) Freelancer attaches a GitHub PR, document or Loom link before release | Done | `src/pages/FreelancerDashboard.jsx` (links must start with `https://`), `submitProofOfWork` in `src/context/TaskContext.jsx` | baseline `e04bc14`; `7b0a132`, `2fdb47b` | `test/dispute_sync.test.js` (proof reaches the other device), `test/onboarding_safety.test.js` (no made-up proof links) |
| (b) Client can dispute; the normal release is blocked while Disputed | Done (app-level) | `src/pages/ClientDashboard.jsx`, `src/context/TaskContext.jsx`, `src/lib/stellar.js`, `src/lib/taskLifecycle.js`, `supabase/migrations/20261105023600_guard_task_updates_and_harden_auth_functions.sql` | baseline `a78417e`; `c1c6471`, `d2ce2a4` | `test/dispute_sync.test.js`, `test/escrow_submission_integrity.test.js` |
| (c) Dispute time, reason and initiator recorded and visible in the task record and the public view | Done | `src/lib/disputeMetadata.js`, `src/pages/ClientDashboard.jsx`, `src/pages/FreelancerDashboard.jsx`, `src/components/VerificationLedgerModal.jsx`, `src/lib/ledgerIntegrity.js` (`describeDispute`) | `174901b`, `d20f800` | `test/ledger_integrity.test.js` |
| (d) Release needs `CONFIRM` typed in a confirmation modal | Done | `src/pages/ClientDashboard.jsx` (`handleApprove`) | baseline `a78417e`; `65a0959` | `test/onboarding_safety.test.js` |

Notes:

- (b) The deployed contract has no dispute, refund or cancel state, so the freeze is enforced by the app and the database only. The draft SOW's metric "Active contract freeze state" is not met as written. An on-chain dispute and refund state (contract v2) is proposed in the revised SOW, pending approval; it is not built. The workflow and its limits are in [DISPUTE_RESOLUTION.md](DISPUTE_RESOLUTION.md).
- (c) No task in the production database had a recorded dispute when checked on Nov 6, 2026, so there is no live example yet.
- Regression tests 16–17 in `test/gigpay_regression.test.js` compare two string values defined in the test file; they do not exercise the modal.

## Deliverable 4: tests, clean installs, video

| Criterion | Status | Files | Commits | Evidence |
|:---|:---|:---|:---|:---|
| (a) Automated suite (target 18 tests) passes with `npm test` | Done | `package.json`, `test/*.test.js` | baseline `222526d`, `28d36cd`; later suites listed above | `npm test`: 104 tests in 7 suites pass as of Nov 15, 2026 |
| (b) Clean install on three separate computers, documented in `SETUP_VERIFICATION.md` | Done (see note b) | `SETUP_VERIFICATION.md`, `CLEAN_INSTALL_LOGS.md` | `ab47c2b`, `6f57ebe`, `a65ddbf` | 3 runs: Windows 11, a Linux cloud container, and a macOS GitHub-hosted VM ([run 43319819222](https://github.com/MarkAngelGuevarra/gigpay/actions/runs/43319819222)) |
| (c) 3–5 minute walkthrough video published | Done (two parts) | [Part 1](https://www.loom.com/share/2349b5ba9dd440ce94e38d0c72b8b5a8) (5:00): practice wallets, invite, lock, accept, CONFIRM release, public ledger and CSV. [Part 2](https://www.loom.com/share/494376d91b364210911e014374b85240) (4:25): proof of work, app-level release pause (dispute) and resolve (the video shows the older "Freeze & Dispute" labels), CONFIRM release, public ledger and CSV. `npm test` is shown by CI on every push, not in the video. Two parts because Loom's free plan stops at 5:00; Part 1 describes but does not perform the proof and dispute steps | demo escrows #72–#75 (team wallets) | none |

Notes:

- (a) The 22 tests in `test/gigpay_regression.test.js` (the baseline "18 tests", since extended) mostly check values defined inside the test file and import no app code. The 82 tests in the other six suites call the app's own modules, or check its source files directly (some tests in `test/onboarding_safety.test.js`).
- **Update (Nov 19, 2026):** UI, Edge Function, and integration assertions previously checked via source substring scans in `test/onboarding_safety.test.js` and `test/chain_safety.test.js` were migrated into React Testing Library and Vitest (`npm run test:unit`: 53 tests across 10 files) alongside 91 tests across the 7 Node suites (`npm test`) and 10 Rust contract tests (`cargo test --locked`).
- (b) The three runs are Windows 11 on a personal computer (Nov 4), Linux in a fresh cloud container (Nov 5) and macOS on a fresh GitHub-hosted virtual machine (Nov 12). Only the first is a personal physical computer; the other two are separate, freshly created machines.

## On-chain activity (generated Nov 17, 2026)

Reported as history, not as a target. As of 2026-11-17 the contract has 75 escrows. Most early ones are testing:

- #1–#14, #36–#48, #72–#75 (31 escrows): team, QA, dry-run or walkthrough-video wallets.
- #16–#35 (20 escrows): created by a script on Nov 3, 2026.
- #15 and #49–#71 (24 escrows): **between outside wallets**. #49–#70 were funded at a hands-on testing session at the Blockchain Campus Conference (University of Makati, Nov 12–13, 2026).

| Count (snapshot 2026-11-17 01:53 UTC) | As indexed | Without the 3 duplicate locks (#52, #53, #66) |
|:---|:---:|:---:|
| Outside wallets in escrows | 42 (41 exist on-chain) | 42 (41) |
| Escrows funded between outside wallets | 24 | 21 |
| Escrows released | 19 | 19 |
| Wallets in a second escrow | 6 | **0** |

- All 41 outside wallets that exist on-chain were created by the public Testnet Friendbot, not by a team wallet or the GigPay funding pool.
- Counts are wallets, not verified people. Duplicate locks, #15's unactivated wallet, after-hours escrows (#60, #71) and large Testnet amounts are disclosed in `EVIDENCE_TABLE.md`.

## Approved SOW (December 2026): Deliverable 2, wallets

Status on December 24, 2026. This is GigPay's own reading, not a program sign-off.

| Criterion | Status | Files | Tests |
|:---|:---|:---|:---|
| (a) xBull or Albedo as well as Varial; each of the three completes a v2 payment on Testnet | Connecting is built (PR #18, PR #19). The three payments are **not done yet** | `src/lib/wallet/`, `src/components/WalletConnectModal.jsx` | `walletConnector.test.jsx`, `kitWallets.test.jsx` |
| (b) The practice wallet always shows a confirmation screen | Done (PR #19) | `src/lib/signing/`, `src/components/SigningConfirmationModal.jsx` | `signingGate.test.jsx`, `signingConfirmation.test.jsx` |
| (c) Refuses anything not Testnet or not GigPay | Done (PR #19) | `src/lib/signing/describeTransaction.js` | `signingGate.test.jsx` |
| (d) Back up, restore and delete the practice wallet | Built | `src/lib/practiceWalletBackup.js`, `src/components/PracticeWalletModal.jsx` | `practiceWalletBackup.test.jsx`, `practiceWalletScreens.test.jsx` |
| (e) An automated check that no secret key is ever sent | Built; runs in CI on every push | `src/__tests__/helpers/everythingSent.js`, `src/__tests__/helpers/fakeTestnet.js` | `noSecretKeyLeaves.test.jsx` |
| (f) The server funding tool and its key are removed | Removed from the code. Deleting the live key, table and functions from Supabase is **not done yet**: it follows the deploy | `supabase/migrations/20261224090000_remove_practice_wallet_funding_pool.sql` | `noSecretKeyLeaves.test.jsx`, `test/onboarding_at_scale.test.js` |

## Known gaps

No new work is planned on these until a revised SOW is approved.

1. Optional: a clean install on a second personal computer, since two of the three D4b runs are virtual machines.
2. A measurement of a funded task reaching the freelancer feed and of sync between devices (D1a, D1c).
3. A fresh `node scripts/index_escrows.mjs --write` just before review, so the ledger includes every escrow.

## Process notes (added November 18, 2026)

- **Oct 26, 2026:** the baseline for these features was committed as 9 commits within one minute (12:52 +0800: `58b5eb6`, `d02ca3f`, `3f94496`, `e04bc14`, `a78417e`, `28d36cd`, `222526d`, `0c7ea19`, `6a256c2`) before program approval.
- **Nov 5, 2026:** 24 commits were made in one day, between 00:03 and 23:29 +0800. By type: 14 fix, 3 feat, 3 docs, 4 other (UI copy and chore).
- **Nov 6, 2026:** 48 commits were made in one day, 35 of them between 11:00 and 12:59 +0800. By type: 19 docs, 16 fix, 6 test, 4 feat, 3 other.
- Commit history has not been rewritten. Work now goes in as a few focused commits per day.
