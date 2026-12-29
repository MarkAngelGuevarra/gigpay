# GigPay: Milestone escrow on Stellar Testnet

![GitHub Repo Size](https://img.shields.io/github/repo-size/MarkAngelGuevarra/gigpay)
![Languages](https://img.shields.io/github/languages/top/MarkAngelGuevarra/gigpay)
![License](https://img.shields.io/github/license/MarkAngelGuevarra/gigpay)
![Network](https://img.shields.io/badge/Stellar-Testnet-teal)
![Tests](https://img.shields.io/badge/npm%20test-92%2F92%20%2B%20326%20Vitest-brightgreen)

**Stellar Philippines Instawards:** Sprint 1 completed. The Sprint 2 proposal was not approved (Nov 18, 2026); a revised, technical-only SOW is pending. **Update, Dec 2026:** the revised, technical-only Sprint 2 SOW (D1–D4) is approved and active on Stellar Testnet.  
**Update, Dec 19, 2026:** Sprint 2 Deliverable D1 (Escrow v2 smart contract) is implemented and deployed on Stellar Testnet (`CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`) with 4 on-chain proof flows verified; with PR #15 (Sprint 2 D3.4) the GigPay app funds new escrows on Escrow v2, and escrows funded earlier stay on v1 (`CAUU2O5Z...7RD3`) and still release there.  
**Update, Dec 29, 2026:** All 9 of 9 Escrow v2 proof flows are verified on Stellar Testnet (PR #11, 43/43 Horizon transactions, 0 XLM left locked). Deliverable 2 (PRs #18–#22: Varial, xBull, and Albedo wallets, signing confirmation screen, practice wallet backup/restore/delete, and zero server-side Stellar keys) is complete. PR #24 (`copy-escrow-status` server chain-copy job) is live on Stellar Testnet.  
**Track:** Milestone escrow on Stellar Testnet for Filipino freelancers  
**Live app (Stellar Testnet):** [https://gigpay.tech](https://gigpay.tech)  
**Escrow v2 Contract ID (Testnet, D1):** `CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`  
**Escrow v1 Contract ID (kept for escrows funded before the v2 switch):** `CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`

## Testnet honesty and known limits
- **Stellar Testnet only.** Everything uses practice money (Testnet XLM, no cash value). There is no mainnet deployment and no bank, GCash or fiat withdrawal.
- **Not externally audited.** [SECURITY_AUDIT.md](SECURITY_AUDIT.md) is the team's own security self-review.
- **Escrow v2 (new escrows) has no arbitrator and no dispute timeout.** Either side can pause an escrow on-chain (Pause & Dispute, up to 3 times each). A pause ends only when whoever paused resumes it, both sides agree on a split, or the freelancer refunds the client; if nobody acts, the Testnet XLM stays locked. See [docs/DISPUTE_RESOLUTION.md](docs/DISPUTE_RESOLUTION.md).
- **Escrow v1 (escrows funded before the v2 switch) has no refund, cancel or dispute state.** It can only pay the freelancer address named at funding, when the client approves. On v1, the app-level release pause during a dispute and the check that client and freelancer are different wallets are enforced by the GigPay app, not by the contract.
- **Practice-wallet keys live in the browser** that created them. Back up the wallet from the wallet menu: clearing browser data, private mode or signing out removes the key, and only the backup file with its password brings it back to GigPay. Before every signature, GigPay shows a confirmation screen with the network, action, amount and recipient, for practice wallets and connected wallets alike.
- **Numbers are wallets, not verified people.** One person can create several wallets. Counting rules: [METRICS.md](METRICS.md).
- **Clean installs:** verified on Windows 11 (Nov 4, 2026), Ubuntu 24.04 (Nov 5, 2026, in a cloud container) and macOS 26 (Nov 12, 2026, on a GitHub-hosted virtual machine). See [CLEAN_INSTALL_LOGS.md](CLEAN_INSTALL_LOGS.md).
- **Walkthrough video (Nov 15, 2026):** [Part 1](https://www.loom.com/share/2349b5ba9dd440ce94e38d0c72b8b5a8) (Loom, 5:00: wallets, invite, lock, accept, CONFIRM release, public ledger) and [Part 2](https://www.loom.com/share/494376d91b364210911e014374b85240) (Loom, 4:25: proof of work, app-level release pause (dispute) and resolve, release, public ledger and CSV; the video shows the older "Freeze & Dispute" labels); recorded in two parts because Loom's free plan stops at 5 minutes.

More detail is under "Known limitations" below.

---

## The Problem

The global freelance economy is booming, but the financial infrastructure supporting it is broken. Today, cross-border freelance payments are plagued by:
1. **Exorbitant Fees:** Traditional platforms (like Upwork or Fiverr) take a cut of up to 20% of freelancer earnings, plus hidden withdrawal and foreign exchange fees.
2. **Slow Settlement:** International wire transfers and bank withdrawals can take anywhere from 3 to 7 business days to clear.
3. **Lack of Trust:** Freelancers often fear doing work without upfront payment, while clients fear paying upfront without seeing the work.

## Our Vision & Solution

**GigPay** is a milestone escrow app for freelancers and their clients, built on Stellar and Soroban smart contracts.

By leveraging the Stellar network and Soroban Smart Contracts, we provide:
- **Fast Settlement:** Stellar confirms funding and release in about 5 seconds.
- **No Platform Commission:** GigPay takes no cut (traditional platforms take up to 20%). The only cost is the Stellar network fee (the app estimates about 0.03 XLM per transaction).
- **Smart-contract escrow:** Funds are locked in the Soroban contract. Clients fund the contract upfront, proving they have the money. The contract can only pay the freelancer address named when the escrow was funded. On Escrow v2 (new escrows) the client approves, or cancels before the freelancer accepts; after a missed deadline the client can reclaim an undelivered task, or the freelancer can claim payment for work left unreviewed for 72 hours; either side can pause. Escrow v1 has no refund or cancel (see Known limitations).

## Verify in 2 minutes (for reviewers)
1. **Contract:** Escrow v2 [`CATD5OZ…EUPB` on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB) is the active contract for new escrows since PR #15 (cancel before accept, deadline claims, on-chain pause, split, per-task storage). Legacy Escrow v1 [`CAUU2O5Z…7RD3`](https://stellar.expert/explorer/testnet/contract/CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3) holds escrows funded before the switch and is live until about May 2027 (see [DEPLOYED_CONTRACT.md](DEPLOYED_CONTRACT.md)).
2. **Every escrow, from the chain:** [EVIDENCE_TABLE.md](EVIDENCE_TABLE.md) lists all legacy v1 escrows with funding and release links, and labels team, scripted and outside wallets. As of Dec 1, 2026: **178 legacy v1 escrows; 91 outside wallets, 124 escrows funded between outside wallets, 114 released (no repeat-use claim)**, from the Blockchain Campus Conference (Nov 12–13, 2026) and Baliuag University (Nov 20, 2026) testing sessions. Regenerate v1 counts yourself with `node scripts/index_escrows.mjs` (read-only). On **Escrow v2**, **14 team/QA escrows** are recorded so far (`#1–#14`, all verified terminal, **0 XLM left locked**, **0 outside users on v2 yet**).
3. **Counting rules:** [METRICS.md](METRICS.md) defines every on-chain count (escrow parties, released escrows, wallets in a second escrow), lists which wallets are excluded, and shows how to reproduce the counts.
4. **Corrections:** earlier overstated claims and how they were fixed are listed in the correction notice at the top of [EVIDENCE_TABLE.md](EVIDENCE_TABLE.md).
5. **Tests:** `npm ci && npm test` runs 92 offline tests in 7 suites, `npm run test:unit` (`vitest run`) runs 326 Vitest/RTL tests across 26 files, and `cargo test --locked` runs 10/10 v1 Soroban contract tests in `contracts/gigpay_escrow` and 38/38 v2 tests in `contracts/gigpay_escrow_v2`.
6. **Privacy:** [PRIVACY.md](PRIVACY.md). Public evidence shows wallet addresses and transactions, never tester emails.
7. **Work map:** [docs/SPRINT2_EVIDENCE.md](docs/SPRINT2_EVIDENCE.md) tracks each item of the approved Sprint 2 SOW (D1–D4, Stellar Testnet) with its proof. Its second half maps the earlier draft proposal: those features were built before program approval and are not funded.
8. **Dispute workflow:** [docs/DISPUTE_RESOLUTION.md](docs/DISPUTE_RESOLUTION.md) describes the on-chain Pause & Dispute workflow on Escrow v2 and the legacy app-level pause on v1 (not arbitration).

## Known limitations (pilot, Testnet only)
- **No refund or cancel (legacy v1 only).** An escrow funded on v1 (`CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`) can only be released to the named freelancer by the client. If the client never approves, the funds stay locked. New escrows use Escrow v2 (`CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`), which supports cancel before accept, deadline claims, an on-chain pause, an agreed split and a freelancer refund.
- **App-level release pause and self-dealing checks (legacy v1 only).** The v1 contract has no dispute state; GigPay's app and signing layer refuse a release while a dispute is open. A client can still call `approve_task` directly, and the database service role can change dispute fields (THREAT-09 in [SECURITY_AUDIT.md](SECURITY_AUDIT.md)). On Escrow v2 the pause is enforced by the contract.
- **Contract capacity (legacy v1 only).** v1 stores escrows in the contract's instance storage, which has room for roughly 25 more escrows (after 178 v1 escrows; see [DEPLOYED_CONTRACT.md](DEPLOYED_CONTRACT.md)). Escrow v2 stores each escrow in its own storage entry, so this limit does not apply to new escrows.
- **Practice wallets live in the browser.** Each signed-in account gets its own Testnet practice wallet stored in that browser; releasing must be done from a browser that holds that wallet. To move it, download the password-locked backup file and restore it in the other browser. Signing out clears the key after a warning. GigPay can't recover a wallet or a backup password.
- **New practice wallets depend on Stellar's free faucet.** GigPay's own funding tool was removed in Sprint 2 D2, so no GigPay code uses a server-side Stellar key. The old key and the tool itself were deleted from Supabase on December 24 and 25, 2026 (THREAT-10). The faucet limits each network, so a full room on one Wi-Fi may have to wait or use mobile data.

---

## Features built after Sprint 1 (not funded)

Sprint 2 features were built after Sprint 1, before program approval. The first Sprint 2 proposal was not approved (Nov 18, 2026); a revised, technical-only SOW was approved in December 2026. The features below are in `main` and are described as they work today. They are not funded or approved deliverables.

**Update, Dec 2026:** the revised, technical-only Sprint 2 SOW (D1–D4) is approved and active on Stellar Testnet.

### 1. Task and escrow state sync
* **Live State Reflection:** Tasks funded by clients appear on freelancers' screens without a manual page reload (Supabase updates plus cross-tab storage events). Cross-tab sync latency is tested in CI via `npm run test:latency` (Playwright), while cross-device Supabase Realtime latency has not been formally benchmarked.
* **Resilient Shared Cache:** Implements optimistic in-memory dispatch combined with `gigpay_shared_tasks` localStorage caching and cross-window storage event listeners.
* **Save-failure handling:** If Supabase rejects a write (for example RLS error 42501), the task stays visible locally and the user sees a warning that it was not saved.

### 2. Wallets, signing confirmation and public verification ledger
* **Connected wallets:** Varial Wallet (formerly Freighter), xBull and Albedo. The keys stay in the wallet. xBull and Albedo connect through [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) modules; the kit's other wallet SDKs are replaced by an empty stub (`vendor/unused-wallet-sdk`), so they are never installed.
* **Confirmation before every signature:** GigPay reads the prepared transaction and Stellar's own simulation of it, then shows the network, action, amount, both sides and the maximum network fee. It refuses other networks, other contracts and unknown actions. After signing, it sends the transaction only if it is exactly the one shown and the signature is valid for this network (`src/lib/signing/`).
* **Testnet practice wallet:** For phones and browsers without a wallet extension. GigPay generates a Testnet keypair and keeps the secret key in this browser (not on a server). It signs only after the confirmation screen, and only GigPay actions. Testnet only. New practice wallets are funded only by Stellar's public Friendbot. You can back up, restore and delete the wallet from the wallet menu. One practice wallet per browser, so a client and a freelancer need two devices.
* **Public Verification Ledger:** Every escrow on the contract, generated from the chain (`node scripts/index_escrows.mjs`), with each row labeled outside user vs team/test wallet, plus one-click CSV export.

### 3. Proof of work, app-level release pause and release confirmation
* **Proof-of-Work Deliverable Submission:** Freelancers attach GitHub PR, Loom, or Google Drive links along with verification notes, moving tasks to `Under Review`.
* **Client Deliverable Review:** Clients inspect deliverables directly from the dashboard before releasing funds.
* **App-Level Release Pause (legacy v1 only):** On legacy v1, clients can pause release by raising a dispute and log structured dispute metadata (`dispute_reason`, `disputed_at`). That pause is enforced by the app because the v1 contract has no dispute or refund state. On Escrow v2 (new escrows since PR #15), Pause & Dispute is enforced on-chain by the contract.
* **Release confirmation:** the client must type `CONFIRM` before the release transaction is signed.

### 4. Automated tests, clean-install logs and walkthrough video
* **Automated Tests:** `npm test` runs 92 tests offline in 7 suites (22 regression, 10 escrow-integrity, 12 ledger-integrity, 7 onboarding-at-scale, 8 dispute-sync, 15 onboarding-safety, 18 chain-safety), `npm run test:unit` runs 326 tests across 26 Vitest files (React Testing Library dashboards/modals, Escrow v2 live cards and Pause & Dispute controls, wallets and signing, practice wallet backup, the no-secret-key check, auth/task isolation, and RPC hardening), and `cargo test --locked` runs 10/10 v1 Soroban contract tests in `contracts/gigpay_escrow` and 38/38 v2 tests in `contracts/gigpay_escrow_v2`.
* **Clean-Install Validation:** Verified from a fresh clone on a Windows 11 PC, in a Linux (Ubuntu 24.04) cloud container and on a GitHub-hosted macOS virtual machine. See [CLEAN_INSTALL_LOGS.md](CLEAN_INSTALL_LOGS.md).
* **Walkthrough video:** [Part 1](https://www.loom.com/share/2349b5ba9dd440ce94e38d0c72b8b5a8) (Loom, 5:00: wallets, invite, lock, accept, CONFIRM release, public ledger) and [Part 2](https://www.loom.com/share/494376d91b364210911e014374b85240) (Loom, 4:25: proof of work, app-level release pause (dispute) and resolve, release, public ledger and CSV; the video shows the older "Freeze & Dispute" labels); recorded in two parts because Loom's free plan stops at 5 minutes. Script: [DEMO_WALKTHROUGH_SCRIPT.md](DEMO_WALKTHROUGH_SCRIPT.md). Its demo escrows (#72–#75) use team wallets and are not counted as outside use.

---

## Running Automated Tests

Run the offline Node, Vitest, lint, and typecheck suites locally:
```bash
npm test
npm run test:unit
npm run lint
npm run typecheck
```

### Test Suites
`npm test` runs 92 tests with no network access: the 22-test regression suite plus escrow-integrity (10), ledger-integrity (12), onboarding-at-scale (7), dispute-sync (8), onboarding-safety (15), and chain-safety (18). `npm run test:unit` runs 326 offline Vitest tests across 26 files (component workflows, the Escrow v2 UI, practice wallet backup, the no-secret-key check, auth/task isolation, role/wallet guards, RPC hardening, and local config validation). `cargo test --locked` runs 10/10 v1 Soroban contract tests in `contracts/gigpay_escrow` and 38/38 v2 tests in `contracts/gigpay_escrow_v2`. When local Supabase Docker is running (`npx supabase start`), `npm run test:db` runs rolled-back PostgreSQL RLS, trigger, and constraint assertions against `supabase_db_gigpay`.

Standalone suites (all run offline by default via `node <file>`; pass `--live` to `src/test/soroban_sim.test.js` or set `GIGPAY_LIVE_TESTNET=1` for live Stellar Testnet checks):
* `src/test/soroban_sim.test.js`: Soroban RPC health, contract format, SAC binding, resource fee calculation, error normalization, exponential backoff (9 checks; offline mock by default, `--live` for Stellar Testnet).
* `src/test/task_lifecycle.test.js`: End-to-end task creation, acceptance, milestone release, and earnings aggregation (9/9).
* `src/test/client_portal_qa.test.js`: Client validation, optimistic escrow lock, "CONFIRM" modal guard (14/14).
* `src/test/live_headless_e2e.test.js`: Multi-window isolation, real-time storage bridge, Supabase 42501 resilience (15 checks).
* `src/test/freelancer_portal_qa.test.js`: Real-time cross-tab sync, double-click protection, work proof submission (12/12).
* `src/test/dual_role_simulation.test.js`: Dynamic role switcher, paired practice keypairs, anti-self-dealing verification (17/17).

---

## Deployed Smart Contracts (Stellar Testnet)

### Escrow v2 (Deployed on Testnet — Sprint 2 D1)

* **Status:** DEPLOYED ON TESTNET (verified with all 9 of 9 team-wallet proof flows, 43/43 Horizon transactions, 0 XLM left locked; PR #11). The GigPay app funds new escrows on this contract from PR #15 (Sprint 2 D3.4), and PR #24 (`copy-escrow-status`) copies status from the chain into Supabase automatically.
* **Contract ID:** `CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`
* **Network:** Stellar Testnet (`soroban-sdk` 22, per-task persistent storage, on-chain dispute freeze, mutual split, pull-claim)
* **WASM Hash (SHA-256):** `1541df04298106f9866a261a7d5ced582eab1b16408b5851d0c2e429b7659908` (`27,070` bytes optimized)
* **Deployer Account:** `GBXOO63AF47UA2F5KFVV5UTQHUEMTMWBTW6ZZNDYVDXBF7YQTXB6H7KS` (`v2-deployer`, Testnet only; `admin: null`)
* **Deploy TX / Ledger:** [`20716ed8...`](https://stellar.expert/explorer/testnet/tx/20716ed8ff87e0803d62c0d97ec5a8ee167808c739aeb354510ed7f45cea9f86) (ledger `6325317`)
* **Stellar-Expert Explorer Link:** [Verify v2 on Stellar Expert (Testnet)](https://stellar.expert/explorer/testnet/contract/CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB)
* **Deployment & Proof Flow Record:** [deployments/testnet-v2.json](deployments/testnet-v2.json) (all 9 CLI proof flows: `#1` `approve_task` [`e3f6e280...`](https://stellar.expert/explorer/testnet/tx/e3f6e280657604de779f110b0287d421609e64ff871dbba0a4e8c896121299e0), `#2` `cancel_task` [`9067123a...`](https://stellar.expert/explorer/testnet/tx/9067123ab9ee1648769a8d0a5879679816118861de3c0abe533db462a5ba404e), `#3` `raise_dispute` [`bfce4801...`](https://stellar.expert/explorer/testnet/tx/bfce4801d99c719e810c2bdf2903c684409e2a370ead386f408cf8df5a5a3c70) + blocked `approve_task` `Error(Contract, #20)` + `accept_settlement` [`e8b3326b...`](https://stellar.expert/explorer/testnet/tx/e8b3326b6ecc8a7a9f2d1b0ce69b4b69d7029543724f76bfa3b7d2a149d4a9d0) + `claim_payout`, `#4` `refund_by_freelancer` [`597f7f2b...`](https://stellar.expert/explorer/testnet/tx/597f7f2b3101bb277f9287c25366446ba39852894c51fb467d64fd1964935a63) + `claim_payout`, plus `#5–#9` delivery timeout, 72-hour review timeout, no-arbitrator guard, dispute resume, and opt-in arbitrator ruling; run `node scripts/verify_testnet_v2_proofs.mjs` to check all 43 Horizon transactions).
* **App & Wallet Proof Escrows (team wallets, not counted as users):** PR #15 UI smoke test Task `#10` (`1 XLM`, released via [`fe2c9e88...`](https://stellar.expert/explorer/testnet/tx/fe2c9e88b1543dd4264623d45cef01ada71131d7896731bf28b686721fd1ef25)) and D2 wallet proof escrows `#12` (Albedo/Varial, 5 XLM), `#13` (xBull/Varial, 6 XLM), and `#14` (Varial/Albedo, 7 XLM), all listed in [docs/SPRINT2_EVIDENCE.md](docs/SPRINT2_EVIDENCE.md).

### Escrow v1 (Kept for existing payments only)

* **Status:** KEPT FOR EXISTING PAYMENTS ONLY. Every historical escrow counted in [EVIDENCE_TABLE.md](EVIDENCE_TABLE.md) is on this contract. Since PR #15 (Sprint 2 D3.4) the GigPay app funds no new escrows here; escrows already funded on v1 still release through it.
* **Contract ID:** `CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`
* **Network:** Stellar Testnet (contract built with soroban-sdk 22)
* **WASM Hash:** `ea681b9739ada34e82b3d60158fb5fa75418e315488ee74074ce57b1180afdea`
* **Deployer Account:** `GBUGBTYQ2U6MRYE3JN4Q4S2NVT2CBJNTMHOV2IWDIZ7HRFBLFI6UYG4E`
* **Stellar-Expert Explorer Link:** [Verify v1 on Stellar Expert (Testnet)](https://stellar.expert/explorer/testnet/contract/CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3)
* **Deployment record:** [deployments/testnet.json](deployments/testnet.json)

### Deprecated contracts (no longer in use)

These contracts are **not used by GigPay** and receive no new escrows. They are listed only because they appear in this repository's history. Do not count them as GigPay activity.

| Contract ID | Deployed (UTC) | What it was | Status |
| --- | --- | --- | --- |
| [`CBRTDAFRUCLVRVYTDMRYM26RPMXC67VO7VMY7ZNVBBR2NVARLOF2KYMH`](https://stellar.expert/explorer/testnet/contract/CBRTDAFRUCLVRVYTDMRYM26RPMXC67VO7VMY7ZNVBBR2NVARLOF2KYMH) | Jul 4, 2026 | July 2026 hackathon prototype | **DEPRECATED.** The app switched to the active contract above on Sep 20, 2026, and this repository stopped listing the old one on Sep 24, 2026. Stellar Expert shows 0 invocations (checked Dec 1, 2026). Seven test rows from Jul 17–18, 2026 in GigPay's database still name it; none has an on-chain transaction and none is counted. |

Other contract addresses in this repository appear only in tests (`CAAAAAAA…` addresses, `contracts/gigpay_escrow/test_snapshots/` and `src/__tests__/`). They are test values and do not exist on Stellar Testnet.

---

## How to run

### Live demo (no setup required)
Open [https://gigpay.tech](https://gigpay.tech) (Stellar Testnet, practice XLM only). Connect Varial, xBull, or Albedo, or use the built-in Testnet practice wallet funded by Stellar's public Friendbot.

### Run locally
```bash
# 1. Clone repository
git clone https://github.com/MarkAngelGuevarra/gigpay.git
cd gigpay

# 2. Install dependencies
npm ci

# 3. Copy example environment variables (no secrets required)
cp .env.example .env.local
# On Windows PowerShell: Copy-Item .env.example .env.local

# 4. Run offline test and verification suites
npm test
npm run test:unit
npm run lint && npm run typecheck

# 5. Start the local dev server
# Set VITE_OFFLINE_DEMO=true in .env.local to run without Supabase
npm run dev
```

For Soroban contract tests, run `cargo test --locked` inside `contracts/gigpay_escrow` (10/10 v1 tests) and `contracts/gigpay_escrow_v2` (38/38 v2 tests). For clean installation logs on other operating systems, inspect [CLEAN_INSTALL_LOGS.md](CLEAN_INSTALL_LOGS.md).

### Environment variables
All frontend variables match [`.env.example`](.env.example). None of them are secrets.

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Unless `VITE_OFFLINE_DEMO=true` | `YOUR_SUPABASE_URL` | Supabase project URL for auth and task metadata |
| `VITE_SUPABASE_ANON_KEY` | Unless `VITE_OFFLINE_DEMO=true` | `YOUR_SUPABASE_ANON_KEY` | Public Supabase anon key (RLS enforced) |
| `VITE_STELLAR_NETWORK` | Optional | `TESTNET` | `TESTNET` (default) or `LOCAL`/`STANDALONE` for Quickstart; `MAINNET`/`PUBLIC` are ignored |
| `VITE_STELLAR_NETWORK_PASSPHRASE` | Optional | unset | Override Testnet/Standalone passphrase only if needed |
| `VITE_OFFLINE_DEMO` | Optional | `false` | Set `true` to run the local offline sandbox with no Supabase required |
| `VITE_ENABLE_PILOT_TOOLS` | Optional | `false` | Set `true` to show pilot banners, guide overlay, and feedback prompts |
| `VITE_GIGPAY_ESCROW_CONTRACT_ID` | Optional | Escrow v2 (`CATD5OZ...EUPB`) | Override the default contract ID (e.g. legacy v1 `CAUU2O5Z...7RD3`) |
| `VITE_SOROBAN_RPC_URL` | Optional | Testnet RPC | Custom Soroban RPC endpoint (leave unset for Quickstart defaults when `LOCAL`) |
| `VITE_HORIZON_URL` | Optional | Testnet Horizon | Custom Horizon endpoint |
| `VITE_FRIENDBOT_URL` | Optional | Testnet Friendbot | Custom Friendbot URL for Testnet practice wallets |
| `VITE_EXPLORER_BASE_URL` | Optional | Stellar Expert Testnet | Custom explorer base URL; set empty `""` to disable links |
| `VITE_GOOGLE_SHEETS_WEBHOOK_URL` | Optional | unset | Optional Apps Script webhook URL for pilot logging |

### Unfinished / in progress (Week 4 SOW, Testnet only)
- **D3(c) Part 2:** database triggers blocking direct authenticated writes to `status` and chain-derived fields (and revoking `anon` `SELECT` on `tasks`/`profiles` to match [PRIVACY.md](PRIVACY.md)).
- **D3(d):** short recording showing an external CLI `raise_dispute` appearing automatically in the live app via `copy-escrow-status`.
- **D3(e):** live Escrow v2 reads and CSV export in the public verification ledger, plus an automated CI chain-vs-DB match check.
- **D4(a):** adding `cargo audit` and `npm audit` checks to `.github/workflows/ci.yml`.
- **D4(b)–(c):** updating [SECURITY_AUDIT.md](SECURITY_AUDIT.md) and restructuring [docs/DISPUTE_RESOLUTION.md](docs/DISPUTE_RESOLUTION.md) so Escrow v2 is primary and v1 is legacy.
- **D4(d):** public YouTube walkthrough video covering all Escrow v2 terminal outcomes, blocked dispute release, and the signing confirmation screen.
- **No Mainnet deployment yet:** GigPay runs on Stellar Testnet only.

---

## Builder Contact
* **Primary Contact:** Mark Angel Guevarra ([marcangelguevarra@gmail.com](mailto:marcangelguevarra@gmail.com))
* **Stellar Ambassador Chapter:** Stellar Philippines (Chapter Lead: Nelson Lumbres; program contact: Armielyn Obinguar)
* **Live App:** [https://gigpay.tech](https://gigpay.tech)
* **Twitter / X:** [@GigPayPH](https://x.com/GigPayPH)
