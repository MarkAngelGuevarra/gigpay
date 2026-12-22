#!/usr/bin/env node
/**
 * Read-only verifier for GigPay Escrow v2 deployment proofs (D1.5).
 *
 * Checks every transaction hash in a deployment manifest (default: deployments/testnet-v2.json)
 * against Stellar Horizon (which retains historical transactions beyond Soroban RPC's pruning
 * window) AND cross-checks live Soroban RPC contract state (get_config, get_task_counter,
 * get_task(1..N), and get_total_locked).
 *
 * Usage:
 *   node scripts/verify_testnet_v2_proofs.mjs
 *   node scripts/verify_testnet_v2_proofs.mjs --allow-pending
 *   node scripts/verify_testnet_v2_proofs.mjs --allow-open-d3-tasks
 *   node scripts/verify_testnet_v2_proofs.mjs --manifest deployments/mainnet-v2.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as StellarSdk from '@stellar/stellar-sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const flagValue = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};
const ALLOW_PENDING = args.includes('--allow-pending');
const ALLOW_OPEN_D3 = args.includes('--allow-open-d3-tasks');
const MANIFEST_REL = flagValue('--manifest', 'deployments/testnet-v2.json');
const MANIFEST_PATH = path.isAbsolute(MANIFEST_REL)
  ? MANIFEST_REL
  : path.join(REPO_ROOT, MANIFEST_REL);

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const NETWORK = String(manifest.network || 'testnet').toLowerCase();
const HORIZON_URL = (
  manifest.horizonUrl ||
  (NETWORK === 'mainnet' || NETWORK === 'public'
    ? 'https://horizon.stellar.org'
    : 'https://horizon-testnet.stellar.org')
).replace(/\/+$/, '');
const RPC_URL = String(manifest.sorobanRpc || 'https://soroban-testnet.stellar.org').replace(/\/+$/, '');
const PASSPHRASE = String(manifest.networkPassphrase || StellarSdk.Networks.TESTNET);
const CONTRACT_ID = String(manifest.contractId);
const XLM_SAC_ID = String(manifest.xlmSacId);
const READ_SOURCE = String(
  manifest.teamTestWallets?.client ||
    manifest.deployer ||
    'GAXX2PXI2HLKSOULUQGADC5II24UW3IRKSL65UWROLIWIBQSHMZVBAYG'
);

const rpc = new StellarSdk.rpc.Server(RPC_URL, { allowHttp: /^http:\/\/(localhost|127\.0\.0\.1)/i.test(RPC_URL) });
const contract = new StellarSdk.Contract(CONTRACT_ID);

const STATUS_NAMES = ['Funded', 'Accepted', 'Submitted', 'Disputed', 'Released', 'Refunded', 'Settled'];
// Statuses whose full escrow amount is still held by the contract.
const OPEN_STATUSES = new Set(['Funded', 'Accepted', 'Submitted', 'Disputed']);
// Stroops a task still contributes to get_total_locked: the full amount while open,
// the unclaimed pull payouts once Settled, and nothing once Released or Refunded.
const lockedStroops = (status, amount, clientPayout, flPayout) => {
  if (OPEN_STATUSES.has(status)) return amount;
  if (status === 'Settled') return clientPayout + flPayout;
  return 0n;
};

const NETWORK_TIMEOUT_MS = 15_000;
const withTimeout = (promise, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(
        () => reject(new Error(`${label} timed out after ${NETWORK_TIMEOUT_MS} ms`)),
        NETWORK_TIMEOUT_MS
      ).unref();
    }),
  ]);
const normalizeStatus = (raw) => {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && raw.length > 0) return String(raw[0]);
  if (typeof raw === 'number' && STATUS_NAMES[raw]) return STATUS_NAMES[raw];
  return String(raw);
};

async function simulateCall(method, ...scArgs) {
  const source = new StellarSdk.Account(READ_SOURCE, '0');
  const tx = new StellarSdk.TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(contract.call(method, ...scArgs))
    .setTimeout(30)
    .build();
  const sim = await withTimeout(rpc.simulateTransaction(tx), `RPC simulate ${method}`);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(`RPC simulate ${method} failed: ${sim.error}`);
  }
  if (!sim?.result?.retval) {
    throw new Error(`RPC simulate ${method} returned no value`);
  }
  return StellarSdk.scValToNative(sim.result.retval);
}

async function verifyHorizonTx(label, hash) {
  if (!/^[0-9a-f]{64}$/i.test(String(hash || ''))) {
    return { label, hash, ok: false, detail: 'invalid 64-hex hash' };
  }
  const url = `${HORIZON_URL}/transactions/${hash}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) });
    if (!res.ok) {
      return { label, hash, ok: false, detail: `Horizon HTTP ${res.status}` };
    }
    const body = await res.json();
    const ok = body.successful === true;
    return {
      label,
      hash,
      ok,
      detail: ok ? `ledger ${body.ledger} (${body.created_at})` : `successful=${body.successful}`,
    };
  } catch (err) {
    return { label, hash, ok: false, detail: `Horizon request failed: ${err.message}` };
  }
}

let failures = 0;
const record = (ok, line) => {
  const tag = ok ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${line}`);
  if (!ok) failures++;
};

// Runs one contract read; a network or simulation error becomes a FAIL line instead of
// crashing the script before the summary prints.
async function readContract(label, fn) {
  try {
    return await fn();
  } catch (err) {
    record(false, `${label}: ${err.message}`);
    return undefined;
  }
}

console.log(`\n=== GigPay Escrow v2 Proof Verification ===`);
console.log(`Manifest : ${MANIFEST_REL}`);
console.log(`Network  : ${NETWORK} (${PASSPHRASE})`);
console.log(`Contract : ${CONTRACT_ID}`);
console.log(`Horizon  : ${HORIZON_URL}`);
console.log(`Soroban  : ${RPC_URL}\n`);

// 1. Verify upload + deploy tx hashes on Horizon
const txChecks = [];
if (manifest.uploadTxHash) txChecks.push(['uploadTxHash', manifest.uploadTxHash]);
if (manifest.deployTxHash) txChecks.push(['deployTxHash', manifest.deployTxHash]);

const flows = manifest.proofTransactions || {};
for (const [flowName, flow] of Object.entries(flows)) {
  for (const [key, value] of Object.entries(flow)) {
    if (key.endsWith('Tx') && typeof value === 'string' && value.trim()) {
      txChecks.push([`${flowName}.${key}`, value.trim()]);
    }
  }
}

console.log(`--- 1. Horizon Transaction Checks (${txChecks.length} hashes) ---`);
for (const [label, hash] of txChecks) {
  const result = await verifyHorizonTx(label, hash);
  record(result.ok, `${result.label}: ${result.hash.slice(0, 12)}... -> ${result.detail}`);
}

// 2. Verify live contract config, counter, tasks, and TotalLocked
console.log(`\n--- 2. Live Soroban RPC Contract State Checks ---`);
const config = await readContract('get_config()', () => simulateCall('get_config'));
if (config) {
  record(Number(config.version) === 2, `get_config().version == ${config.version} (expected 2)`);
  const expectedAdmin = manifest.admin ?? null;
  const actualAdmin = config.admin ?? null;
  record(actualAdmin === expectedAdmin, `get_config().admin == ${actualAdmin} (expected ${expectedAdmin})`);
  record(
    Array.isArray(config.allowed_tokens) && config.allowed_tokens.includes(XLM_SAC_ID),
    `get_config().allowed_tokens includes XLM SAC ${XLM_SAC_ID.slice(0, 10)}...`
  );
}

const flowEntries = Object.entries(flows);
const maxProofTaskId = Math.max(0, ...flowEntries.map(([, f]) => Number(f.taskId || 0)));
const counterRaw = await readContract('get_task_counter()', () => simulateCall('get_task_counter'));
if (counterRaw !== undefined) {
  const counter = Number(counterRaw);
  record(counter >= maxProofTaskId, `get_task_counter() == ${counter} (expected >= ${maxProofTaskId})`);
}

let expectedOpenStroops = 0n;
for (const [flowName, flow] of flowEntries) {
  const taskId = Number(flow.taskId);
  const task = await readContract(`Task #${taskId} (${flowName}) get_task`, () =>
    simulateCall('get_task', StellarSdk.nativeToScVal(BigInt(taskId), { type: 'u64' }))
  );
  if (!task) continue;
  const liveStatus = normalizeStatus(task.status);
  const clientPayout = BigInt(task.client_payout ?? 0);
  const flPayout = BigInt(task.freelancer_payout ?? 0);
  const amount = BigInt(task.amount ?? 0);

  const isPending = Boolean(flow.pendingMaturity);
  if (isPending) {
    expectedOpenStroops += lockedStroops(liveStatus, amount, clientPayout, flPayout);
    if (!flow.currentStatus) {
      record(
        false,
        `Task #${taskId} (${flowName}): pendingMaturity flow has no currentStatus in the manifest`
      );
      continue;
    }
    const statusMatch = liveStatus === flow.currentStatus;
    if (ALLOW_PENDING) {
      record(
        statusMatch,
        `Task #${taskId} (${flowName}): live=${liveStatus} (expected ${flow.currentStatus}) [PENDING MATURITY; expected final=${flow.finalStatus}]`
      );
    } else {
      record(
        false,
        `Task #${taskId} (${flowName}): still pending maturity (live=${liveStatus}, expected final=${flow.finalStatus}; re-run after clock matures or pass --allow-pending)`
      );
    }
    continue;
  }

  const statusOk = liveStatus === flow.finalStatus;
  const payoutsDrained = clientPayout === 0n && flPayout === 0n;
  record(
    statusOk && payoutsDrained,
    `Task #${taskId} (${flowName}): status=${liveStatus} (expected ${flow.finalStatus}), unclaimed=(${clientPayout}, ${flPayout})`
  );
}

const totalLockedRaw = await readContract('get_total_locked(XLM_SAC)', () =>
  simulateCall('get_total_locked', StellarSdk.nativeToScVal(XLM_SAC_ID, { type: 'address' }))
);

if (totalLockedRaw !== undefined) {
  const totalLocked = BigInt(totalLockedRaw);
  if (ALLOW_OPEN_D3) {
    record(
      totalLocked >= expectedOpenStroops,
      `get_total_locked(XLM_SAC) == ${totalLocked} stroops (>= ${expectedOpenStroops} expected from proof tasks; --allow-open-d3-tasks)`
    );
  } else {
    record(
      totalLocked === expectedOpenStroops,
      `get_total_locked(XLM_SAC) == ${totalLocked} stroops (expected ${expectedOpenStroops})`
    );
  }
}

console.log(`\n=== Summary: ${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`} ===\n`);
process.exit(failures === 0 ? 0 : 1);
