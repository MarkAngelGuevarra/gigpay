# Contributing to GigPay

Thanks for helping. GigPay is a milestone escrow app for freelancers on the **Stellar Testnet**, built for the Stellar Philippines Instawards program (Demo Day November 19, 2026). The grant has strict rules about scope, honesty and privacy, so please read this page before changing anything. When in doubt, ask Mark first.

## 1. Setup

1. Node.js **20.19+ or 22.12+** (Vite 8 engine requirement; CI uses Node 22).
2. `npm ci`
3. Copy `.env.example` to `.env` for shared pilot testing, or use `.env.local` for local Supabase (`npx supabase start`) and local Stellar Quickstart without touching live Testnet or production. Payments on a local Stellar network show on the device that made them, but their shared record stays "Confirming": the copy job (`supabase/functions/copy-escrow-status`) reads only the published Testnet contracts. Only the Supabase URL, publishable anon key, and network settings belong in frontend env files. Never ask for, use, or commit a service-role key or secret seed.
4. `npm run dev` to run the app, `npm test` and `npm run test:unit` for the tests, `npm run lint` and `npm run typecheck` for static checks, `npm run build` for a production build.

Everything runs on **Testnet with practice XLM**. Nothing in this project may touch Mainnet or real money.

## 2. Git workflow

- **Never push to `main`.** Every push to `main` auto-deploys https://www.gigpay.tech. Work on a branch and open a pull request; Mark reviews and merges.
- One topic per PR, with a clear title in the existing style: `fix: …`, `docs: …`, `test: …`.
- Commits must be real work. Don't squash someone else's history, rewrite published commits or make empty "activity" commits.

## 3. Before you open a PR

- `npm test` passes: **92 tests in 7 suites**, and `npm run test:unit` passes **324 Vitest tests in 26 files**, all offline. If you add or remove tests, keep counts aligned across `README.md`, `SETUP_VERIFICATION.md`, `TESTING.md`, and `CLEAN_INSTALL_LOGS.md` (while preserving dated historical evidence snapshots).
- `npm run lint` (`0` errors, `0` warnings) and `npm run typecheck` pass.
- `npm run build` succeeds.
- When changing migrations under `supabase/migrations/`, run `npx supabase db reset` locally and verify `npm run test:db`.
- CI (`.github/workflows/ci.yml`) is green on your branch (including `cargo test --locked`: 38 Escrow v2 and 10 Escrow v1 contract tests, plus `cargo fmt --check` and `cargo clippy` for v2).
- You checked your change in the browser if it affects the UI, including on a phone-sized screen (most testers use phones).

## 4. Scope: only the approved Sprint 2 SOW

The revised, technical-only Sprint 2 SOW was approved in December 2026. Its first pull request (#7) is dated December 17, 2026. The program counts only work in the approved Statement of Work, and work outside it can get the project removed.

**In scope (D1–D4), Stellar Testnet only:**

- **D1:** the Escrow v2 contract, its tests, and one Testnet proof for every way a payment can end.
- **D2:** xBull and Albedo next to Varial (formerly Freighter); a confirmation screen, safety checks, and backup, restore and delete for the practice wallet; removing the server-held Testnet funding key.
- **D3:** the app and the public payment list use the blockchain as the source of truth.
- **D4:** v2 security checks in CI (`cargo clippy`, `cargo audit`, `npm audit`), a security write-up, a v2 dispute guide and a v2 walkthrough video.

Current status, item by item: [`docs/SPRINT2_EVIDENCE.md`](docs/SPRINT2_EVIDENCE.md). Fixes to docs, tests and existing bugs are always welcome.

**Out of scope for Sprint 2:** Mainnet, fiat on/off-ramps, passkey smart wallets, arbitration run by GigPay, more than one milestone per payment, ratings or reputation profiles, marketplace features, mobile apps, a third-party audit, and any marketing or user-number targets.

Features built after Sprint 1 and before approval (real-time sync, the practice wallet, the public ledger and CSV export, proof of work, the app-level dispute freeze, the `CONFIRM` step, the first test suites and walkthrough video) are not part of this SOW and are not claimed as funded work.

## 5. Smart contract rules

- **Escrow v2 (new escrows, Testnet):** `CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`. Source: `contracts/gigpay_escrow_v2`, tag `contract-v2`.
- **Escrow v1 (kept only for escrows funded before the switch):** `CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`. Source: `contracts/gigpay_escrow`. The app creates no new escrows on it.
- **Do not redeploy or change either deployed contract** without Mark's approval. A change outside the approved SOW also needs the Chapter Lead's approval.
- **Do not run `node scripts/extend_contract_ttl.mjs --submit`.** Mark handles contract storage upkeep.
- **Do not create Testnet escrows** from scripts or test wallets without asking. Every escrow shows up in the public ledger and in the on-chain counts. If testing needs one, its wallets must be added to the team lists in **both** `scripts/index_escrows.mjs` (`TEAM`) and `src/lib/ledgerIntegrity.js`, so they are excluded from outside-wallet counts.
- Known limits of v1 (documented): the dispute freeze is enforced by the app and database, not the contract; the contract has no events or refund; all escrows share one storage entry, with room for roughly 25 more on December 1, 2026.
- Known limits of v2 (documented in `docs/DISPUTE_RESOLUTION.md`): there is no arbitrator in the app, so an open dispute with no agreement and no refund stays locked, with no automatic timeout. Neither contract has had a third-party audit.

## 6. Database (Supabase) rules

- The Supabase project is the **live production database** with real testers' accounts.
- **No direct writes, deletes or schema changes** on it. Schema changes go in a new file under `supabase/migrations/` and are applied by Mark after review.
- Don't weaken the update guard (`enforce_task_update`): escrow fields are write-once and completed tasks stay completed. Don't loosen row-level security.

## 7. Honesty rules for numbers and evidence

Reviewers check every number against the chain, so:

- On-chain counts come **only** from `node scripts/index_escrows.mjs --write` (see `EVIDENCE_TABLE.md` and `METRICS.md`).
- Counts are **wallets, not verified people**. Team, QA, scripted (#16–#35) and duplicate escrows (#52, #53, #66) are excluded.
- Never add placeholder or fake transaction hashes, demo data shown as on-chain, or words like "verified users", "real users" or "production-ready" that the evidence doesn't support.
- When updating a submitted document, keep the original text and add a dated note ("Update, <date>: …") instead of silently rewriting history.

## 8. Privacy and security

Never commit, paste into an issue or PR, or screenshot publicly:

- `.env` files, API keys, Supabase service-role keys, Stellar secret seeds (`S…`).
- Testers' emails, names, account IDs, sign-up lists or exports from the database.
- AI assistant handoff or prompt files (`.agent/` and `.agents/` are gitignored for this reason), temp files or logs.

Also:

- Don't add new third-party scripts or network calls without updating the Content Security Policy in `index.html` **and** `PRIVACY.md`. In particular, `src/lib/sheetsSync.js` (Google Sheet logging) is intentionally blocked by the CSP; don't unblock `script.google.com`.
- Report security issues to Mark privately, not in a public issue.

## 9. Where things are

| Area | Files |
|---|---|
| Wallet and contract calls | `src/lib/stellar.js` (shared and v1), `src/lib/escrowV2.js` (v2) |
| Live v2 status and deadlines | `src/hooks/useEscrowV2State.js`, `src/components/EscrowLiveState.jsx`, `src/components/EscrowCountdown.jsx` |
| Task state, sync, release flow | `src/context/TaskContext.jsx`, `src/lib/taskLifecycle.js` |
| Client and freelancer screens | `src/pages/ClientDashboard.jsx`, `src/pages/FreelancerDashboard.jsx` |
| Sign-in and practice wallet | `src/context/AuthContext.jsx`, `src/lib/practiceWalletBackup.js`, `src/components/PracticeWalletModal.jsx` |
| Public ledger and CSV | `src/components/VerificationLedgerModal.jsx`, `src/lib/ledgerIntegrity.js` |
| On-chain indexer | `scripts/index_escrows.mjs`, `src/data/onchainEscrows.json` |
| Tests | `test/*.test.js`, `src/__tests__/`, `contracts/*/src/test.rs` |
| Evidence and rules | `docs/SPRINT2_EVIDENCE.md`, `EVIDENCE_TABLE.md`, `METRICS.md`, `docs/DISPUTE_RESOLUTION.md`, `PRIVACY.md` |
| Escrow v2 spec and deployment record | `docs/CONTRACT_V2_SPEC.md`, `DEPLOYED_CONTRACT.md`, `deployments/testnet-v2.json` |

## 10. Good places to help (ask before starting)

Stay inside the approved Sprint 2 SOW (section 4). Fixes to docs, tests and existing bugs are the easiest place to start.

- A test that times a newly funded task reaching the freelancer's feed in a second tab (closes the D1a measurement gap).
- Accessibility fixes to existing screens (form labels, focus states, phone layouts).
- More tests that exercise the real modules (the CONFIRM modal, the dispute freeze) instead of comparing constants.

Thank you for helping keep GigPay honest and safe.
