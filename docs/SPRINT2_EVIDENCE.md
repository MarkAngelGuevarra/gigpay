# Sprint 2 evidence

**Update, December 25, 2026:** the revised, technical-only Sprint 2 SOW was approved in December 2026 ([Rise In's list of approved projects, December 17, 2026](https://www.risein.com/blog/stellar-instawards-december-2026-22-philippine-projects-approved-for-110k)). The first section tracks that SOW. Everything after it, from "Pre-approval work map", is the earlier record of features built before approval. It is kept as written, it is not part of the approved SOW, and none of it is claimed as funded work.

## Approved Sprint 2 SOW (D1–D4): status on December 25, 2026

Statuses are GigPay's own reading, not a program sign-off. All work is on Stellar Testnet with practice XLM. The work for this SOW is in pull requests opened on December 17, 2026 or later, after the SOW's baseline commit `ca43b31` (November 19, 2026).

### D1: Escrow v2 contract

| Criterion | Status | Evidence |
|:---|:---|:---|
| (a) At least 30 automated checks, including wrong-person and wrong-timing cases | Done | 38 tests in `contracts/gigpay_escrow_v2/src/test.rs`, run by CI on every push |
| (b) A release during a disagreement is blocked, in tests and on Testnet | Done | `approve_task` on a Disputed task is refused with `Error(Contract, #20)` (`TaskDisputed`), flow 3 in [DEPLOYED_CONTRACT.md](../DEPLOYED_CONTRACT.md). The refusal comes from simulating the call against Testnet, so there is no transaction link for it |
| (c) Every way a payment can end has a Testnet transaction | Done (December 24, 2026) | 9 of 9 proof flows, with links in [DEPLOYED_CONTRACT.md](../DEPLOYED_CONTRACT.md) and [`deployments/testnet-v2.json`](../deployments/testnet-v2.json) |
| (d) Contract address and source version published | Done | [DEPLOYED_CONTRACT.md](../DEPLOYED_CONTRACT.md), tag `contract-v2`: `CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB` |
| (e) A test with 300 payments passes | Done | `test_scale_300_persistent_escrows` |

Pull requests: [#7](https://github.com/MarkAngelGuevarra/gigpay/pull/7), [#8](https://github.com/MarkAngelGuevarra/gigpay/pull/8), [#9](https://github.com/MarkAngelGuevarra/gigpay/pull/9), [#10](https://github.com/MarkAngelGuevarra/gigpay/pull/10), [#11](https://github.com/MarkAngelGuevarra/gigpay/pull/11).

### D2: safer wallet signing and more wallet choices

| Criterion | Status | Files | Tests |
|:---|:---|:---|:---|
| (a) xBull or Albedo as well as Varial; each of the three completes a v2 payment on Testnet | Done (PR [#18](https://github.com/MarkAngelGuevarra/gigpay/pull/18), PR [#19](https://github.com/MarkAngelGuevarra/gigpay/pull/19); payments on December 25, 2026, below) | `src/lib/wallet/`, `src/components/WalletConnectModal.jsx` | `walletConnector.test.jsx`, `kitWallets.test.jsx` |
| (b) The practice wallet always shows a confirmation screen | Done (PR [#19](https://github.com/MarkAngelGuevarra/gigpay/pull/19)) | `src/lib/signing/`, `src/components/SigningConfirmationModal.jsx` | `signingGate.test.jsx`, `signingConfirmation.test.jsx` |
| (c) Refuses anything not Testnet or not GigPay | Done (PR [#19](https://github.com/MarkAngelGuevarra/gigpay/pull/19)) | `src/lib/signing/describeTransaction.js` | `signingGate.test.jsx` |
| (d) Back up, restore and delete the practice wallet | Done (PR [#20](https://github.com/MarkAngelGuevarra/gigpay/pull/20)) | `src/lib/practiceWalletBackup.js`, `src/components/PracticeWalletModal.jsx` | `practiceWalletBackup.test.jsx`, `practiceWalletScreens.test.jsx` |
| (e) An automated check that no secret key is ever sent | Done (PR [#20](https://github.com/MarkAngelGuevarra/gigpay/pull/20)); runs in CI on every push | `src/__tests__/helpers/everythingSent.js`, `src/__tests__/helpers/fakeTestnet.js` | `noSecretKeyLeaves.test.jsx` |
| (f) The server funding tool and its key are removed | Done. Removed from the code (PR [#20](https://github.com/MarkAngelGuevarra/gigpay/pull/20)). In Supabase, the key, table and database function were deleted on December 24, 2026 and the Edge Function on December 25, 2026; a check that day found none left | `supabase/migrations/20261224090000_remove_practice_wallet_funding_pool.sql` | `noSecretKeyLeaves.test.jsx`, `test/onboarding_at_scale.test.js` |

**One v2 payment with each wallet, December 25, 2026, on www.gigpay.tech.** The client's wallet signed the lock and the release; the freelancer's wallet signed the other two steps. All four steps of each payment succeeded, and the contract held 0 XLM afterwards.

| Client wallet | Freelancer wallet | Escrow | Amount | Locked | Accepted | Work submitted | Released |
|:---|:---|:---|:---|:---|:---|:---|:---|
| Albedo | Varial | #12 | 5 XLM | [`4b9153e3…6e3c`](https://stellar.expert/explorer/testnet/tx/4b9153e341bd131fb8a7fa14e5f4bbaa1ccc7024e239655d83bb3c0e86916e3c) | [`9aaf45c0…4631`](https://stellar.expert/explorer/testnet/tx/9aaf45c0e385c11781382930bbb9217de242a15d67adb55a7248fda728414631) | [`745429fd…a496`](https://stellar.expert/explorer/testnet/tx/745429fd7f601646148683cdd5272927d6c7baeb4f1bd2f1d130cc413f01a496) | [`77879bb4…5f0c`](https://stellar.expert/explorer/testnet/tx/77879bb40118c17ab89466acfbb8c045cb978a1bfc4ed8f6ff79cfb59c1c5f0c) |
| xBull | Varial | #13 | 6 XLM | [`5b8afa5c…0781`](https://stellar.expert/explorer/testnet/tx/5b8afa5c4474f210d81d1da94257f7f9ce6668f62c04d899927f9c6858450781) | [`35dd7558…49a3`](https://stellar.expert/explorer/testnet/tx/35dd7558baf566410565b2dccfaffa54938ee29a4a9cad5279d9fad13bf249a3) | [`94add94e…5efd`](https://stellar.expert/explorer/testnet/tx/94add94e2b4c0f8e1c594d8a08fd4ef3d9394dbd0c0eaeba5ccb3bbfed405efd) | [`d77289ef…9a1a`](https://stellar.expert/explorer/testnet/tx/d77289ef7bde437ee7bb27194556cc4b40c1ae9d9cab13c9a04d30894b2d9a1a) |
| Varial | Albedo | #14 | 7 XLM | [`881b0d55…05cb`](https://stellar.expert/explorer/testnet/tx/881b0d5520ae8f78a16fa840fd2750781a2a89e636eb0b98091c8de9e48705cb) | [`fbf1aac9…f99d`](https://stellar.expert/explorer/testnet/tx/fbf1aac985d6199b2a9e73250f427854ed303d0890b7a32e06aba871781cf99d) | [`c747ac99…69e6`](https://stellar.expert/explorer/testnet/tx/c747ac99a7864fffffaa1e595271543427619e864d41fd51b4123de44a8169e6) | [`88484d85…acbb`](https://stellar.expert/explorer/testnet/tx/88484d85ef98feb73f14dfa25d899766dd2b490a3b8013dee9aaf99abd73acbb) |

All three wallets belong to the GigPay team, so these payments never count as users. They are on the team lists in `scripts/index_escrows.mjs` and `src/lib/ledgerIntegrity.js` (PR [#21](https://github.com/MarkAngelGuevarra/gigpay/pull/21)):

- Varial: `GCBXZSKNCLTKTVRHBRZ2XCTFDVNHSBF3G6CIPLBRCK2XBXIGPQY5RBRN`
- xBull: `GCII4SEKQTTJGVP7TRYYJ2ACLTISVX3RDDKPLFBID6UAFQ73BG4U5LAL`
- Albedo: `GD2DDEO7634JVHRQMY46EEMLKI2U45IHVC3ANW354LM5FRE6HDYEECQ2`

**How each wallet connects.** xBull and Albedo connect through [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) modules (`src/lib/wallet/kitConnectors.js`). Varial connects through its own SDK, `@stellar/varial-sdk` (`src/lib/wallet/varialConnector.js`). All three go through the same confirmation screen.

**The confirmation screen and its code.** [`SigningConfirmationModal.jsx`](../src/components/SigningConfirmationModal.jsx) draws the screen. [`describeTransaction.js`](../src/lib/signing/describeTransaction.js) reads the network, action, amount and recipient from the transaction itself and refuses anything else. [`signingGate.js`](../src/lib/signing/signingGate.js) runs before every signature.

| Practice wallet | Varial | Albedo | xBull (its own window) |
|:---:|:---:|:---:|:---:|
| <img src="evidence/d2/confirm-practice-wallet.png" width="215" alt="GigPay confirmation screen for the practice wallet: Stellar Testnet, lock 5 XLM, sender, escrow contract, recipient and fee"> | <img src="evidence/d2/confirm-varial.png" width="215" alt="GigPay confirmation screen for Varial: Stellar Testnet, lock 7 XLM, sender, escrow contract, recipient and fee"> | <img src="evidence/d2/confirm-albedo.png" width="215" alt="GigPay confirmation screen for Albedo: Stellar Testnet, lock 5 XLM, sender, escrow contract, recipient and fee"> | <img src="evidence/d2/xbull-signing-window.png" width="215" alt="xBull signing request from www.gigpay.tech on Testnet for the team xBull account"> |
| Cancelled here, nothing was signed | Escrow #14 lock | Escrow #12 lock | Escrow #13 lock |

The first three pictures are GigPay's own screen. The xBull picture is the window xBull opens after that screen, taken during the escrow #13 payment.

### D3: the blockchain as the source of truth

| Criterion | Status | Evidence |
|:---|:---|:---|
| (a) New payments use v2, with a button for each way a payment can end and deadline countdowns | Done in code | PR [#15](https://github.com/MarkAngelGuevarra/gigpay/pull/15), merged December 23, 2026. Fund, accept, submit, approve and cancel have been run through the app on Testnet; the other buttons are covered by unit tests |
| (b) The app checks the contract's status before showing each v2 button | Done | `src/hooks/useEscrowV2State.js`, `src/components/EscrowLiveState.jsx`; buttons stay locked if the check fails |
| (c) Only an automatic copy of the chain can change a payment's status in the database | Done in code; live switch pending | The copy job reads the contract and saves the status (PR [#24](https://github.com/MarkAngelGuevarra/gigpay/pull/24), `supabase/functions/copy-escrow-status`). The [database rule](../supabase/migrations/20261229010000_lock_status_to_chain_copy.sql) refuses a direct status change from users, the server key and our own dashboard, so the manual "unpause" is gone. Its test, `test/db_guards.test.js`, runs in the "Database rules" job on [GitHub Actions](https://github.com/MarkAngelGuevarra/gigpay/actions/workflows/ci.yml). On old v1 payments, accept, proof and pause stay notes saved by the two parties, because the v1 contract doesn't record them. Someone holding the server key could still give the copy job's function false data; that can't move money |
| (d) A disagreement raised outside the app shows up in the app | Partly | v2 cards read the live status from Stellar; the recording that shows this has not been made |
| (e) The public payment list reads v2 status live, with an automatic match check | Not yet (Week 4) | The list still uses a generated snapshot of v1 escrows |

**First app test on Testnet, December 23, 2026:** escrow #10, 1 XLM, was funded, accepted, submitted and released between two team wallets. It ran on the PR #15 preview build, shortly before the change was merged. Both wallets are excluded from user counts.

| Step | Transaction |
|:---|:---|
| `fund_task` | [`58c51cae…c008`](https://stellar.expert/explorer/testnet/tx/58c51caecc23b1a922e3a274e6ed47239c96133b80336f79ab150bd8424dc008) |
| `accept_task` | [`aa588d33…825e`](https://stellar.expert/explorer/testnet/tx/aa588d333dcb3cd976d6ee4ef58656b0f8e2bdb789981d7c6aebd7af0b43825e) |
| `submit_work` | [`f3a154ce…0ab1`](https://stellar.expert/explorer/testnet/tx/f3a154cedacbcc113565a3d06337d39e0bd3d45e81c5ced5ed85964d932d0ab1) |
| `approve_task` | [`fe2c9e88…ef25`](https://stellar.expert/explorer/testnet/tx/fe2c9e88b1543dd4264623d45cef01ada71131d7896731bf28b686721fd1ef25) |

### D4: v2 security checks, documentation and video

| Criterion | Status | Evidence |
|:---|:---|:---|
| (a) v2 contract checks, `cargo clippy` and `cargo audit` pass on every code update | Partly | Tests, `cargo fmt` and `cargo clippy` run in [`ci.yml`](../.github/workflows/ci.yml); `cargo audit` and `npm audit` are not added yet |
| (b) v2 security write-up | Not yet (Week 4) | [SECURITY_AUDIT.md](../SECURITY_AUDIT.md) is a self-review that mainly covers v1 |
| (c) v2 disagreement guide | Partly | [DISPUTE_RESOLUTION.md](DISPUTE_RESOLUTION.md) has an Escrow v2 section; the rest of the page describes v1 |
| (d) v2 walkthrough video | Not yet (Week 4) | None |

**Known limit:** the app allows no arbitrator, so an open v2 dispute with no agreement and no refund stays locked, with no automatic timeout.

---

## Pre-approval work map (draft D1–D4)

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
| (a) Mobile and extensionless users can fund and approve with the badged Testnet practice wallet | Done (used on their own phones by outside wallets on Nov 12, 2026; see On-chain activity) | `src/lib/stellar.js`, `src/context/AuthContext.jsx`, `supabase/functions/fund-practice-wallet` (removed Dec 24, 2026; see D2 of the approved SOW above) | `663514e`, `e0256b6`, `65a0959` | `test/escrow_submission_integrity.test.js`, `test/onboarding_at_scale.test.js`, `test/onboarding_safety.test.js` |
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

- (b) The deployed contract has no dispute, refund or cancel state, so the freeze is enforced by the app and the database only. The draft SOW's metric "Active contract freeze state" is not met as written. An on-chain dispute and refund state (contract v2) is proposed in the revised SOW, pending approval; it is not built. (Update, December 2026: approved, built and deployed as Escrow v2; see D1 above.) The workflow and its limits are in [DISPUTE_RESOLUTION.md](DISPUTE_RESOLUTION.md).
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

## Known gaps

No new work is planned on these until a revised SOW is approved. (Update, December 2026: the revised SOW is approved. These items are not part of it; its open items are at the top of this page.)

1. Optional: a clean install on a second personal computer, since two of the three D4b runs are virtual machines.
2. A measurement of a funded task reaching the freelancer feed and of sync between devices (D1a, D1c).
3. A fresh `node scripts/index_escrows.mjs --write` just before review, so the ledger includes every escrow.

## Process notes (added November 18, 2026)

- **Oct 26, 2026:** the baseline for these features was committed as 9 commits within one minute (12:52 +0800: `58b5eb6`, `d02ca3f`, `3f94496`, `e04bc14`, `a78417e`, `28d36cd`, `222526d`, `0c7ea19`, `6a256c2`) before program approval.
- **Nov 5, 2026:** 24 commits were made in one day, between 00:03 and 23:29 +0800. By type: 14 fix, 3 feat, 3 docs, 4 other (UI copy and chore).
- **Nov 6, 2026:** 48 commits were made in one day, 35 of them between 11:00 and 12:59 +0800. By type: 19 docs, 16 fix, 6 test, 4 feat, 3 other.
- Commit history has not been rewritten. Work now goes in as a few focused commits per day.
