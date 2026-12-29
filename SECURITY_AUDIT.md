# 🛡️ GigPay Security Self-Review & Threat Mitigation Matrix

> A self-review by the GigPay team, not a third-party audit.

**Project:** GigPay — Milestone escrow on Stellar Testnet (Soroban)  
**SOW Milestone:** Week 4 / Deliverable 3 — Security Self-Review & Verification Package  
**Sprint Program:** Stellar Philippines Instawards (2026 Cohort / SDF / Rise In)  
**Lead Developer:** Mark Angel Guevarra (`marcangelguevarra@gmail.com` / `@GigPayPH`)  
**Active Testnet Contract ID:** `CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`  
**Native XLM SAC Contract ID:** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`  
**Contract SDK:** soroban-sdk 22.0.8  
**Review type:** Self-review by the builder (not a third-party audit; third-party audits are out of SOW scope)  

---

## 1. Executive Summary

This security self-review covers on-chain state safety and the app's threat surface for **GigPay**, a milestone escrow app on Stellar Testnet for Filipino freelancers. It is not an audit. Two items are open (THREAT-09 and THREAT-10, added Nov 18, 2026).

The review focuses on four defense layers:
1. **On-Chain Soroban Smart Contract Invariants (`CAUU2O...7RD3`)**
2. **Key handling and wallet isolation**
3. **Frontend Application Security & Content Security Policy (CSP) Hardening**
4. **Backend Database Authorization & Supabase Row-Level Security (RLS)**

---

## 2. Threat Modeling & Vulnerability Mitigation Matrix

| Threat ID | Threat Category | Attack Vector / Risk | GigPay Mitigation & Defense Mechanism | Verification Status |
| :--- | :--- | :--- | :--- | :--- |
| **THREAT-01** | **Unauthorized Escrow Release** | Malicious actor attempts to release escrowed funds without client consent. | On-chain `approve_task` requires cryptographic authorization from the client address who originally locked the escrow (`require_auth()`). Frontend validates client public key prior to transaction assembly. | **VERIFIED (PASSED)** |
| **THREAT-02** | **Self-Dealing / Collusion** | Client sets the destination freelancer wallet to their own address to fake volume or exploit platform bonuses. | Enforced by `validateEscrowParties()` in `src/lib/stellar.js`. Strictly blocks transaction assembly if `clientAddress === freelancerAddress`. This check is in the app only; the deployed contract does not reject client == freelancer. | **MITIGATED IN APP** |
| **THREAT-03** | **Private Key / Seed Extraction** | Malicious script or extension attempts to read seed phrases or private keys from local storage. | No user keys are held server-side: Varial (formerly Freighter) users sign in their wallet, and Testnet practice wallets keep their key in that browser's storage until sign-out or delete (Testnet only, accepted risk; see THREAT-10). An automated check on every push (`src/__tests__/noSecretKeyLeaves.test.jsx`) records what the app sends while a practice wallet is created, pays, is backed up, restored and deleted, and fails if a key, backup password or backup file is in it. | **ACCEPTED RISK (Testnet only)** |
| **THREAT-04** | **Replay & State Collisions** | Duplicate task IDs causing `AlreadyInit` on-chain contract panics or cross-transaction replaying. | The contract assigns escrow IDs from a sequential `TaskCounter`, so IDs cannot collide; the app checks IDs stay within `u32` bounds (`[1, 4294967295]`, Test 9 in `soroban_sim.test.js`). | **VERIFIED (PASSED)** |
| **THREAT-05** | **Cross-Site Scripting (XSS)** | Malicious third-party scripts injected via CDN or untrusted analytics. | Strict Content Security Policy (`CSP`) defined in `index.html`. Restricts `connect-src` strictly to `https://*.supabase.co`, `https://va.vercel-scripts.com`, and Stellar RPC/Horizon endpoints. | **VERIFIED (PASSED)** |
| **THREAT-06** | **Account Starvation / Stuck Tx** | Client attempts to fund escrow without leaving enough XLM for base reserves (1.0 XLM) and transaction fees. | `checkBalanceSufficiency()` pre-flight check asserts `currentBalance >= amount + 1.5 XLM` before prompting wallet signature. | **VERIFIED (PASSED)** |
| **THREAT-07** | **RPC Latency & False Failure** | Network latency on Testnet RPC causing timeout and user panic. | Resilient exponential backoff polling (`pollSorobanTransactionWithBackoff`) with `1500ms -> 2250ms -> 3375ms -> 5000ms` schedule. | **VERIFIED (PASSED)** |
| **THREAT-08** | **Database Tampering** | Authenticated user attempts to modify tasks or profiles belonging to another user. | Supabase PostgreSQL Row Level Security (`RLS`) enforces `auth.uid() = id` on `public.profiles` and `client_id = auth.uid()` on `public.tasks`. Two triggers (`enforce_task_insert`, `enforce_task_update`) lock every payment field unless it is named as editable. The status and everything copied from Stellar can only be saved by the copy job's own database role, and on Escrow v2 a freelancer account is attached only from an `accept_task` it registered before Stellar confirmed it. On v1, accept, proof and pause are notes saved by the two parties, and accepting does not verify the payout address. People who aren't signed in can't read tasks or profiles; signed-in users can read the whole task list. | **PARTLY MITIGATED** |
| **THREAT-09** | **Dispute freeze bypass** | The dispute freeze is an app and database rule, not a contract rule. A client can call `approve_task` directly (for example from Stellar Lab or the CLI) and the contract releases the funds during a dispute. Whoever holds the Supabase account or the server key could give the copy job's function false data, and the account owner could remove the database rules. Neither can move funds. | Today: the app, its signing layer and the database trigger block a release through GigPay while a dispute is open ([docs/DISPUTE_RESOLUTION.md](docs/DISPUTE_RESOLUTION.md)). The database also refuses a pause or resume written directly from the dashboard or with the server key. Escrow v2, which holds every new payment since December 23, 2026, refuses a release during a dispute in the contract itself. Payments funded earlier on v1 keep this limit. | **OPEN (v1 only)** |
| **THREAT-10** | **Practice wallet key in the browser, and the old team funding key** | The Testnet practice wallet keeps its secret key in this browser's `localStorage` and signs GigPay transactions (`src/lib/stellar.js`). Since Sprint 2 D2, every signature first shows a confirmation screen read from the prepared transaction, and only GigPay escrow actions on this build's network can be signed (`src/lib/signing/`). A script running in the page could still read the key. This includes code shipped by whoever can deploy gigpay.tech (a push to main auto-deploys via Vercel): the practice wallet is always controlled by the browser code GigPay serves. Until Sprint 2 D2 a team Testnet funding account, whose key was in Supabase Vault, also funded new practice wallets. | Today: Testnet only (no cash value); the CSP limits which scripts can load. People can back up (a file locked with their password: PBKDF2-SHA256, 600,000 rounds, AES-256-GCM), restore and delete the wallet, and signing out clears its key. The funding function and its key are removed from the code, and from Supabase: the key, table and database function on December 24, 2026, and the Edge Function on December 25, 2026. | **OPEN** |

---

## 3. Key handling and contract state (current, Testnet)

### 3.1 Key handling (current, Testnet)
GigPay has two signing paths:
```
Connected wallet path (Varial, formerly Freighter; xBull; Albedo):
User (Browser) ---> GigPay confirmation screen ---> wallet extension or wallet window signs ---> GigPay checks it ---> Stellar RPC / Horizon
  The wallet shows its own signing prompt too. GigPay never sees the secret key.

Practice wallet path (Testnet only):
User (Browser) ---> GigPay confirmation screen ---> Testnet secret key in this browser's localStorage signs ---> Stellar RPC / Horizon
  The key stays readable by code running in the page (THREAT-10).
```
- **Connected wallet signing:** `signTransaction(xdr, { address, networkPassphrase })`. The result is sent only if it is exactly the prepared transaction and carries a valid signature from that address for this network, so a wallet on another network can't get through.
- **Practice-wallet signing:** the stored keypair signs the prepared transaction in `src/lib/stellar.js`, only after Continue on the confirmation screen.
- **Session state:** the app stores the active public key (`G...`). The practice wallet's secret key is also kept in this browser, per account, until the person signs out or deletes it. An expired session keeps it, because no warning was shown.
- **Practice-wallet backup:** the file holds the encrypted key, the public address and the network. The password is never stored or sent. Restore accepts only this file, never a typed or pasted secret key, and refuses a wrong password, a changed file or another network.
- **Server-side keys:** no user keys are stored server-side, and no GigPay code uses a server-side Stellar key. The old team Testnet funding key in Supabase Vault was deleted on December 24, 2026 by `supabase/migrations/20261224090000_remove_practice_wallet_funding_pool.sql` (THREAT-10).

### 3.2 Smart Contract Escrow State Machine
The Soroban escrow contract enforces an immutable state progression:
1. `Initialized` $\rightarrow$ Locked upon `fund_task(client, freelancer, token, amount)`
2. `Approved` $\rightarrow$ Atomic release to freelancer upon `approve_task(task_id)`
3. There is no `Disputed`, refund or arbitrator state in the contract. The dispute freeze is enforced by the app (`isDisputeActive` in `src/lib/taskLifecycle.js` and the signing layer), not on-chain.

---

## 4. Automated Verification & Test Suite Evidence

The frontend integration test suite located at [`src/test/soroban_sim.test.js`](src/test/soroban_sim.test.js) validates 9/9 critical security and operational invariants:

```text
🧪 Starting GigPay Soroban Integration Tests...

--- Test 1: RPC Endpoint Health ---
RPC Endpoint: https://soroban-testnet.stellar.org
RPC Status: healthy
✅ Test 1 Passed: RPC endpoint is responsive.

--- Test 2: Contract Address & SAC Verification ---
Escrow Contract ID: CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3
Native XLM SAC ID:   CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
✅ Test 2 Passed: Contract addresses format valid.

--- Test 3: fund_task Transaction Simulation ---
Simulation Status: Success
Calculated Min Resource Fee: 244362 stroops
✅ Test 3 Passed: fund_task simulation generated valid Soroban auth & footprint.

--- Test 4: Multi-Wallet Syntax & Key Validation ---
✅ Test 4 Passed: Stellar address formats strictly validated.

--- Test 5: Multi-Wallet Separation & Anti-Self-Dealing Assertion ---
✅ Test 5 Passed: Multi-wallet separation and anti-self-dealing confirmed.

--- Test 6: Exponential Backoff Calculation & Delay Bounds ---
Calculated Polling Intervals: 1500ms -> 2250ms -> 3375ms -> 5000ms -> 5000ms
✅ Test 6 Passed: Exponential backoff math and delay ceiling verified.

--- Test 7: validateEscrowParties Assertion Logic ---
✅ Test 7 Passed: validateEscrowParties correctly asserts distinct parties and catches self-dealing.

--- Test 8: formatStellarError Normalization ---
✅ Test 8 Passed: User cancellations and wallet timeouts normalized gracefully.

--- Test 9: u32 Task ID Clamping & simulateApproveTask Verification ---
Clamped u32 Task ID: 1070320958 (within [1, 4294967295])
✅ Test 9 Passed: u32 Task ID clamping and simulateApproveTask verified.

🎉 All 9/9 Soroban frontend integration tests passed successfully!
```

---

## 5. Deployment Environment & CSP Hardening Checklist

- [x] **Production URL:** `https://gigpay.tech` (Vercel CDN)
- [x] **SSL / TLS Encryption:** Strict HSTS & TLS 1.3 enforced by Vercel Edge Network
- [x] **CSP connect-src** (as in `index.html`): `'self'`, `va.vercel-scripts.com`, `*.stellar.org` (Soroban RPC, Horizon, Friendbot) and `*.supabase.co`, including their `wss://` endpoints.
- [x] **Supabase fallback route:** if a network blocks `*.supabase.co` (some school and office firewalls do), `src/lib/supabase.js` retries through the same-origin `/api/supabase` rewrite in `vercel.json`.
- [x] **Task update guard:** a database trigger (`supabase/migrations/20261105023600_guard_task_updates_and_harden_auth_functions.sql`) makes escrow fields write-once and limits what a freelancer can change; only the task's client can release or dispute.

---

## 6. Conclusion

Based on static analysis, transaction simulation, and automated test execution:
This self-review found no way to release an escrow without the funding client's signature. Known limits: the dispute freeze and the client ≠ freelancer check are enforced by the app, not the contract (THREAT-02, THREAT-09), and the Testnet practice wallet keeps its key in browser storage, where a script running in the page could read it (THREAT-10). THREAT-09 and THREAT-10 are open. Suitable for Testnet pilot testing only; not a substitute for a third-party audit before Mainnet.
