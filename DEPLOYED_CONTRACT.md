# 🚀 GigPay Deployed Soroban Smart Contract

Where the **GigPay Soroban escrow contracts** are deployed on Stellar Testnet (not mainnet), and how to check them yourself. Machine-readable copies of these details are in [deployments/testnet-v2.json](deployments/testnet-v2.json) (v2) and [deployments/testnet.json](deployments/testnet.json) (v1).

## 📍 Escrow v2 — Stellar Testnet Deployment (D1)
- **Contract Address (ID):** `CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`
- **Status:** deployed on Stellar Testnet (`soroban-sdk` 22, per-task persistent storage, on-chain dispute freeze, mutual split, pull-claim). The GigPay app (`gigpay.tech`) funds new escrows on this contract from PR #15 (Sprint 2 D3.4); escrows funded earlier stay on v1 below.
- **Network:** Stellar Testnet (`Test SDF Network ; September 2015`)
- **WASM Hash (SHA-256):** `1541df04298106f9866a261a7d5ced582eab1b16408b5851d0c2e429b7659908` (`27,070` bytes optimized)
- **Deployer Account:** `GBXOO63AF47UA2F5KFVV5UTQHUEMTMWBTW6ZZNDYVDXBF7YQTXB6H7KS` (`v2-deployer`, Testnet only)
- **Admin:** `null` (immutable; no admin key)
- **Allowed Tokens / Min Escrow:** native XLM SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`), `min_escrow_amount = 1000000` (0.1 XLM)
- **Source:** `contracts/gigpay_escrow_v2/src/lib.rs`, built from commit `156bd2db48b4c583e1f815449bb724ba1830b3df`.
- **Upload Transaction:** [`d91d6a6d...`](https://stellar.expert/explorer/testnet/tx/d91d6a6def443490c2dfb38c606c3e3800edaa6c1fad490bca8620fe3378ab21)
- **Deployment Transaction:** [`20716ed8...`](https://stellar.expert/explorer/testnet/tx/20716ed8ff87e0803d62c0d97ec5a8ee167808c739aeb354510ed7f45cea9f86) (ledger `6325317`)
- **Explorer Verification Link:** [Stellar Expert Testnet Explorer (v2)](https://stellar.expert/explorer/testnet/contract/CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB)
- **Stellar Lab Verification:** [Stellar Lab Contract (v2)](https://lab.stellar.org/r/testnet/contract/CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB)
- **TypeScript Bindings:** `contracts/gigpay_escrow_v2/bindings/`

### Escrow v2 On-Chain Proof Flows (Team Testnet Wallets)
Executed with team Testnet wallets (`GAXX2PXI...BAYG` client, `GAPQPUY2...UQBI` freelancer); full JSON in [deployments/testnet-v2.json](deployments/testnet-v2.json):
1. **Flow 1 — Client Approved Release (Task #1 -> `Released`):**
   - `fund_task`: [`76ae834f...`](https://stellar.expert/explorer/testnet/tx/76ae834f06cd4e30022b8a87b1dfc383027719e0a0cf280e766a4d5eebb1d21c)
   - `accept_task`: [`48757503...`](https://stellar.expert/explorer/testnet/tx/487575031634fa58d3593044c2d9c1390d3fdba040f61057d54b0cfdf863fc8c)
   - `submit_work`: [`7def21ee...`](https://stellar.expert/explorer/testnet/tx/7def21eeb5394e875df92faeb8e18b423cbd3510067580308c64f5014d2e315c)
   - `approve_task`: [`e3f6e280...`](https://stellar.expert/explorer/testnet/tx/e3f6e280657604de779f110b0287d421609e64ff871dbba0a4e8c896121299e0)
2. **Flow 2 — Client Cancel Before Accept (Task #2 -> `Refunded`):**
   - `fund_task`: [`a007ffec...`](https://stellar.expert/explorer/testnet/tx/a007ffec00d1a36fc8218d789f78127b4dac484713e80ccdf3a0a4bd08ed1b5e)
   - `cancel_task`: [`9067123a...`](https://stellar.expert/explorer/testnet/tx/9067123ab9ee1648769a8d0a5879679816118861de3c0abe533db462a5ba404e)
3. **Flow 3 — Dispute Freeze + Blocked Release + Mutual Split + Pull-Claim (Task #3 -> `Settled`, `TotalLocked = 0`):**
   - `fund_task`: [`a7dd92e2...`](https://stellar.expert/explorer/testnet/tx/a7dd92e288908e1b4c11315c7527d4ec48890229ca982a400f775579889f96a4)
   - `accept_task`: [`592b2ee6...`](https://stellar.expert/explorer/testnet/tx/592b2ee68bd9265fbe2062fa146a532820a5d6da9b394d0567e049c37e84b859)
   - `raise_dispute`: [`bfce4801...`](https://stellar.expert/explorer/testnet/tx/bfce4801d99c719e810c2bdf2903c684409e2a370ead386f408cf8df5a5a3c70)
   - `approve_task` while disputed (`--send=no` simulation): rejected with `Error(Contract, #20)` (`TaskDisputed`)
   - `propose_settlement`: [`d9fbb629...`](https://stellar.expert/explorer/testnet/tx/d9fbb6291a190f78bd764c7ceff420d98acb04db8098c3fc6d15f441a86c45e8)
   - `accept_settlement`: [`e8b3326b...`](https://stellar.expert/explorer/testnet/tx/e8b3326b6ecc8a7a9f2d1b0ce69b4b69d7029543724f76bfa3b7d2a149d4a9d0)
   - `claim_payout` (client): [`b8e4a8da...`](https://stellar.expert/explorer/testnet/tx/b8e4a8da98b37908367f0a063f1ee79157945313c030f2a262286b4d4d245589)
   - `claim_payout` (freelancer): [`392850a3...`](https://stellar.expert/explorer/testnet/tx/392850a3b3592e270a3ec7ae3b7209be2418bdb481bfd1295bf93f2295438b24)
4. **Flow 4 — Voluntary Freelancer Refund + Pull-Claim (Task #4 -> `Settled`, `TotalLocked = 0`):**
   - `fund_task`: [`8e81c6ee...`](https://stellar.expert/explorer/testnet/tx/8e81c6ee09764a120e1fc01a9fb40f454ab205f6944a5c4f22257c54ca1ad05e)
   - `accept_task`: [`05002976...`](https://stellar.expert/explorer/testnet/tx/050029765e9711ff41648f5beafa84bdd2dcb6dbc612316b91ab1c8f3e7a31ca)
   - `refund_by_freelancer`: [`597f7f2b...`](https://stellar.expert/explorer/testnet/tx/597f7f2b3101bb277f9287c25366446ba39852894c51fb467d64fd1964935a63)
   - `claim_payout` (client): [`b42092f1...`](https://stellar.expert/explorer/testnet/tx/b42092f19ba66426d8fd89df4a3e4aa27d4fb9bcb7ca221aeaefee50c77e33a0)
5. **Flow 5 — Delivery Timeout Refund (Task #5 -> `Refunded`):**
   - `fund_task`: [`02c91adc...`](https://stellar.expert/explorer/testnet/tx/02c91adc6e6b6c2abde65b3b1ade14e6e5ab5578d35ce8c0969a963f7ea09a8f)
   - `accept_task`: [`6712642b...`](https://stellar.expert/explorer/testnet/tx/6712642b88bc148a8db613399749c8902d4dc4757127916205ebd0e10df82d65)
   - Early `claim_delivery_timeout` (`--send=no` simulation): rejected with `Error(Contract, #22)` (`DeadlineNotReached`)
   - `claim_delivery_timeout` (after `1797829979` / `2026-12-21T05:12:59Z`): [`71b9daa0...`](https://stellar.expert/explorer/testnet/tx/71b9daa06608e51590a51509436a5761793014d9c8c731f8f36906d3b0c5adca) -> `Refunded` (`1,000,000` stroops returned to client)
6. **Flow 6 — 72h Review Timeout Auto-Release (Task #6 -> `Released`):**
   - `fund_task`: [`1c9b539d...`](https://stellar.expert/explorer/testnet/tx/1c9b539ddb12e005016102ca6c39f8c00620154a0850137fb770c4421e9895b1)
   - `accept_task`: [`51c6444f...`](https://stellar.expert/explorer/testnet/tx/51c6444f2dd014dc874003997d006eef9d89cfdc75f552a31880f230e6d608ff)
   - `submit_work`: [`de8c6fd8...`](https://stellar.expert/explorer/testnet/tx/de8c6fd84ef12ef4069ec43de50b3070f5024199aef879d2cb5441b085c8ba8c)
   - Early `claim_review_timeout` (`--send=no` simulation): rejected with `Error(Contract, #22)` (`DeadlineNotReached`)
   - `claim_review_timeout` (after `1798081926` / `2026-12-24T03:12:06Z`): [`429b1f76...`](https://stellar.expert/explorer/testnet/tx/429b1f76311e2cb0476821bf75a8b948515a1b48fe80c5e506d0b64fc4ad6bd5) -> `Released` (`1,000,000` stroops to freelancer)
7. **Flow 7 — Non-Custodial `arbitrator: None` Guard + Freelancer Refund (Task #7 -> `Settled`):**
   - `fund_task`: [`c8a11d92...`](https://stellar.expert/explorer/testnet/tx/c8a11d924a4cc49f3844840b4507f90a1e2c4ac11ee9cab27947cad18445e83e)
   - `accept_task`: [`0e3ca45c...`](https://stellar.expert/explorer/testnet/tx/0e3ca45c5a6bee5aee64b99ad74efaff151c9f48536dd2d00ebf373040f4af75)
   - `raise_dispute`: [`8b62b51e...`](https://stellar.expert/explorer/testnet/tx/8b62b51e03b54946919205d2ebfdc0de4159ad097084583093706e29836aeaed)
   - Blocked `approve_task` (`--send=no`): `Error(Contract, #20)` (`TaskDisputed`); blocked `arbitrate_dispute` (`--send=no`): `Error(Contract, #29)` (`ArbitrationNotEnabled`)
   - `refund_by_freelancer`: [`e028ae34...`](https://stellar.expert/explorer/testnet/tx/e028ae34c92320c685740939fbc9e7a57f1d211d1af72af00b6145d92eced096)
   - `claim_payout` (client): [`55e09d66...`](https://stellar.expert/explorer/testnet/tx/55e09d66c7d189885090cf6b90fb3e0b3b3493e61be6d19ff22337ab4723a014)
8. **Flow 8 — Dispute Unfreeze (`resolve_dispute`) + Hash-Checked Release (Task #8 -> `Released`):**
   - `fund_task`: [`efa1cbf0...`](https://stellar.expert/explorer/testnet/tx/efa1cbf0b4c248418e19fb37613266dd0a878779f873812ebed92a1733261ae7)
   - `accept_task`: [`a2ff4705...`](https://stellar.expert/explorer/testnet/tx/a2ff470553221d062e9f1eb8d24a63e0ab14b112161b3f0fb6d209a387f11092)
   - `submit_work`: [`76ab7a62...`](https://stellar.expert/explorer/testnet/tx/76ab7a62d222cb522a783230edc36ae28bc055b74490499126f5e4bb9be26ba9)
   - `raise_dispute`: [`832f9aa4...`](https://stellar.expert/explorer/testnet/tx/832f9aa465ce9033ba89d4282da7727d9dce1ac97159f952c5db283259238576)
   - Blocked `approve_task` while disputed (`--send=no`): `Error(Contract, #20)` (`TaskDisputed`)
   - `resolve_dispute` (unfreeze to `Submitted` w/ 72h grace): [`82c4e724...`](https://stellar.expert/explorer/testnet/tx/82c4e724dc72ff8358f9e8fc5e201070992283d9212aba95484ce7eee2b50925)
   - `approve_task` (`expected_proof_hash` verified): [`d1cde559...`](https://stellar.expert/explorer/testnet/tx/d1cde5590fa202a89c1be9aa1d9e172e6201ec1a642c5e32560422166fe40ce8)
9. **Flow 9 — Opt-In 72h Arbitration Ruling + Pull-Claim (Task #9 -> `Settled`; team arbitrator `GACMGTLY...OVIU`):**
   - `fund_task`: [`797e79fa...`](https://stellar.expert/explorer/testnet/tx/797e79fa46b40eeb3d35f39600837dd264b1a6b4c54d315c3053b4e24d9f3aca)
   - `accept_task`: [`dde8aac6...`](https://stellar.expert/explorer/testnet/tx/dde8aac6350b6a2ba524eec87ee233bedb8836b8fba8ea6ac55e3bfdbcd5c41d)
   - `raise_dispute`: [`01534a4c...`](https://stellar.expert/explorer/testnet/tx/01534a4c4a03a69e0110199a7c9dbf95c89594dfbf85fe1448e0aabe5c03477d)
   - Blocked `approve_task` (`--send=no`): `Error(Contract, #20)` (`TaskDisputed`); early `arbitrate_dispute` (`--send=no`): `Error(Contract, #30)` (`EscalationDelayNotElapsed`)
   - `arbitrate_dispute` (after `1798082196` / `2026-12-24T03:16:36Z`; ruling `400,000` client / `600,000` freelancer stroops): [`fa175e2b...`](https://stellar.expert/explorer/testnet/tx/fa175e2b88ae8ef934c3aa301d84a43df3d0572d50eab67b62a902c499c5a485) -> `Settled`
   - `claim_payout` (client, `400,000` stroops): [`bd6063e5...`](https://stellar.expert/explorer/testnet/tx/bd6063e578cb113bb1eac5f3756923dbb1f518eed125d6c4174c360cbac006af)
   - `claim_payout` (freelancer, `600,000` stroops): [`2fc83829...`](https://stellar.expert/explorer/testnet/tx/2fc838297e02c5465ec676803b24896ea4d7d53d63dfa94b4d6d84b0ec17a50e) -> `get_total_locked == 0`

Verify all recorded proof transactions and live contract state anytime (read-only) with:
```bash
node scripts/verify_testnet_v2_proofs.mjs
```

## 📍 Escrow v1 — Kept for Existing Payments Only
- **Contract Address (ID):** `CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3`
- **Status:** kept for existing payments only. Since PR #15 (Sprint 2 D3.4) the GigPay app funds no new escrows here; escrows already funded on v1 still read and release through it. Historical metrics in `EVIDENCE_TABLE.md` and `METRICS.md` use this contract. Older contracts are listed under [Deprecated contracts](#deprecated-contracts) below.
- **Network:** Stellar Testnet (contract built with soroban-sdk 22)
- **WASM Hash:** `ea681b9739ada34e82b3d60158fb5fa75418e315488ee74074ce57b1180afdea`
- **Deployer Account:** `GBUGBTYQ2U6MRYE3JN4Q4S2NVT2CBJNTMHOV2IWDIZ7HRFBLFI6UYG4E`
- **Admin:** none. The contract has no admin role (only `fund_task`, `approve_task`, `get_task`).
- **Source:** `contracts/gigpay_escrow/src/lib.rs`, last changed in commit `ebb2a7a` (Sep 20, 2026). The repo does not record which commit the deployed WASM was built from; rebuilding at `ebb2a7a` and comparing the WASM hash is the way to check.
- **Deployment Transaction:** [`d90e6e47...`](https://stellar.expert/explorer/testnet/tx/d90e6e47231356cc87c03c3207d166345b0b86705afbd8682be365e7a179cc39)
- **Explorer Verification Link:** [Stellar Expert Testnet Explorer](https://stellar.expert/explorer/testnet/contract/CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3)
- **Stellar Lab Verification:** [Stellar Lab Contract](https://lab.stellar.org/r/testnet/contract/CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3)

## 📁 Code Repository Mapping
1. **Rust Smart Contract:** located at `contracts/gigpay_escrow/src/lib.rs` (soroban-sdk 22.0.8, unchanged since `ebb2a7a`; 10/10 passing unit & auth tests in `contracts/gigpay_escrow/src/test.rs`)
2. **Compiled WASM Binary:** not tracked in git. Build it with `stellar contract build` (or `cargo build --target wasm32v1-none --release`) in `contracts/gigpay_escrow`; output goes to `target/wasm32v1-none/release/gigpay_escrow.wasm`.
3. **Frontend Connection:** Configured in `src/lib/stellar.js`, `src/lib/escrowV2.js` and `src/context/TaskContext.jsx`. Since PR #15, new escrows use Escrow v2 (`CATD5OZ…EUPB`) through `src/lib/escrowV2.js`; legacy escrows funded before the switch stay on v1 (`CAUU2O5Z…7RD3`).

## Contract lifetime and capacity
- **Storage lifetime (TTL):** the contract's instance and Wasm code were extended on Nov 5, 2026 to the network maximum (~180 days, until about **May 4, 2027**), [tx b408effa…](https://stellar.expert/explorer/testnet/tx/b408effa5a8a02e99a810a95f6b2311039ba740343e8fa96cb9b8dfc8d71bc7f). Check or renew with `node scripts/extend_contract_ttl.mjs` (dry run by default; `--submit` to extend).
- **Capacity:** all v1 escrows live in one instance-storage entry (14,676 bytes for 46 escrows on Nov 6, 2026; the network limit is 65,536 bytes), leaving room for roughly 205 escrows in total. With 178 escrows on Dec 1, 2026 (no new escrows since Nov 20, 2026), that is roughly 25 more.
- **Update, Dec 19, 2026:** GigPay Escrow v2 (`CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB`) is now deployed on Stellar Testnet (`contracts/gigpay_escrow_v2/`) with per-task persistent storage, removing the v1 instance-storage capacity limit.

## Deprecated contracts
These are no longer used by the app and are not counted in any GigPay number.

| Contract | Network | Status | Notes |
|---|---|---|---|
| [`CBRTDAFRUCLVRVYTDMRYM26RPMXC67VO7VMY7ZNVBBR2NVARLOF2KYMH`](https://stellar.expert/explorer/testnet/contract/CBRTDAFRUCLVRVYTDMRYM26RPMXC67VO7VMY7ZNVBBR2NVARLOF2KYMH) | Stellar Testnet | Deprecated | July 2026 hackathon prototype. The app switched to `CAUU2O5Z…7RD3` on Sep 20, 2026. Stellar Expert shows no calls to it (checked Dec 1, 2026). |

v1 (`CAUU2O5Z…7RD3`) is kept for existing payments only. Since PR #15, the app funds new escrows on v2 (`CATD5OZ…EUPB`).
