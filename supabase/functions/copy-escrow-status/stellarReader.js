/**
 * Read-only access to both escrow contracts through Stellar RPC: getLedgerEntries, getTransaction, getEvents
 * and getHealth. Nothing here can sign or send a transaction, and no Stellar key exists on this server.
 */

import { Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk/base';
import { V1_CONTRACT_ID, V2_CONTRACT_ID, isAcceptOf } from './chainCopy.js';

const KEYS_PER_READ = 200; // getLedgerEntries limit
const EVENT_SEARCH_LEDGERS = 4000; // each side of the expected ledger; one getEvents page covers 10,000
const RPC_TIMEOUT_MS = 8000;

const hex = (bytes) =>
  bytes == null ? null : Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const decodeV2Task = (scVal) => {
  const task = scValToNative(scVal);
  return { ...task, proof_hash: hex(task.proof_hash), dispute_reason_hash: hex(task.dispute_reason_hash) };
};

/** The contract, function and arguments a transaction called, or null when it wasn't a contract call. */
export const readInvocation = (envelopeXdr, networkPassphrase = Networks.TESTNET) => {
  try {
    const tx = TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase);
    const [operation] = (tx.innerTransaction ?? tx).operations;
    if (operation?.type !== 'invokeHostFunction') return null;
    const call = operation.func.invokeContract();
    return {
      contractId: Address.fromScAddress(call.contractAddress()).toString(),
      method: call.functionName().toString(),
      args: call.args().map((arg) => scValToNative(arg)),
    };
  } catch {
    return null;
  }
};

/**
 * The hash of a signed accept_task that hasn't been sent yet, or null when it isn't this wallet's accept of this
 * escrow. A hash leaves the signatures out, so anyone can work out the hash of someone else's next accept. Only the
 * wallet's own signature over it shows who is accepting.
 */
export const readSignedAccept = (signedXdr, { wallet, escrowId }, networkPassphrase = Networks.TESTNET) => {
  if (!isAcceptOf(readInvocation(signedXdr, networkPassphrase), escrowId)) return null;
  try {
    const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
    if (tx.innerTransaction) return null; // a fee-bump wrapper has another hash
    const hash = tx.hash();
    const isSigned = tx.signatures.some((sig) => Keypair.fromPublicKey(wallet).verify(hash, sig.signature()));
    return isSigned ? hex(hash) : null;
  } catch {
    return null;
  }
};

const readReturnValue = (resultMetaXdr) => {
  try {
    const meta = xdr.TransactionMeta.fromXDR(resultMetaXdr, 'base64').value();
    return scValToNative(meta.sorobanMeta().returnValue());
  } catch {
    return null;
  }
};

export const createStellarReader = ({ rpcUrl, fetchImpl = fetch }) => {
  const call = async (method, params) => {
    const response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Stellar RPC ${method} answered ${response.status}`);
    const body = await response.json();
    if (body.error) throw new Error(`Stellar RPC ${method}: ${body.error.message}`);
    return body.result;
  };

  /** Escrow number -> decoded Task, plus the oldest ledger any part of this read is known to be true at. */
  const readV2Tasks = async (ids) => {
    const keyFor = (id) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: new Address(V2_CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Task'), nativeToScVal(BigInt(id), { type: 'u64' })]),
      durability: xdr.ContractDataDurability.persistent(),
    })).toXDR('base64');

    const tasks = new Map();
    let ledger = Infinity;
    for (let i = 0; i < ids.length; i += KEYS_PER_READ) {
      const result = await call('getLedgerEntries', { keys: ids.slice(i, i + KEYS_PER_READ).map(keyFor) });
      ledger = Math.min(ledger, result.latestLedger);
      for (const entry of result.entries ?? []) {
        const task = decodeV2Task(xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64').contractData().val());
        tasks.set(Number(task.id), task);
      }
    }
    return { tasks, ledger };
  };

  /** v1 keeps every escrow in one ledger entry, so one read returns them all. */
  const readV1Tasks = async () => {
    const key = new Contract(V1_CONTRACT_ID).getFootprint().toXDR('base64');
    const result = await call('getLedgerEntries', { keys: [key] });
    const tasks = new Map();
    const entry = result.entries?.[0];
    if (!entry) throw new Error('Stellar RPC returned no Escrow v1 data');
    const storage = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64').contractData().val().instance().storage() ?? [];
    for (const item of storage) {
      const name = scValToNative(item.key());
      if (Array.isArray(name) && name[0] === 'Task') tasks.set(Number(name[1]), scValToNative(item.val()));
    }
    return { tasks, ledger: result.latestLedger };
  };

  /** A transaction's outcome, with the call it made. NOT_FOUND also says how far back Stellar's history goes. */
  const readTransaction = async (hash) => {
    const result = await call('getTransaction', { hash });
    const outcome = {
      status: result.status,
      oldestSecs: Number(result.oldestLedgerCloseTime),
      latestSecs: Number(result.latestLedgerCloseTime),
    };
    if (result.status !== 'SUCCESS') return outcome;
    return {
      ...outcome,
      ledger: result.ledger,
      closedAt: Number(result.createdAt),
      invocation: readInvocation(result.envelopeXdr),
      returnValue: readReturnValue(result.resultMetaXdr),
    };
  };

  /**
   * The transaction that ended a v2 payment. The contract stores the exact close time of that ledger
   * (settled_at), so only a small part of the history is searched. Returns null when it isn't found.
   */
  const findFinalTx = async (taskId, eventName, settledAt) => {
    const health = await call('getHealth');
    const latestSecs = Number(health.latestLedgerCloseTime);
    const oldestSecs = Number(health.oldestLedgerCloseTime);
    if (!settledAt || Number(settledAt) < oldestSecs) return null;
    const secsPerLedger = (latestSecs - oldestSecs) / Math.max(1, health.latestLedger - health.oldestLedger);
    const expected = health.latestLedger - Math.round((latestSecs - Number(settledAt)) / secsPerLedger);

    const result = await call('getEvents', {
      startLedger: Math.max(health.oldestLedger + 10, Math.min(expected, health.latestLedger) - EVENT_SEARCH_LEDGERS),
      filters: [{
        type: 'contract',
        contractIds: [V2_CONTRACT_ID],
        topics: [[
          xdr.ScVal.scvSymbol('escrow').toXDR('base64'),
          xdr.ScVal.scvSymbol(eventName).toXDR('base64'),
          nativeToScVal(BigInt(taskId), { type: 'u64' }).toXDR('base64'),
        ]],
      }],
      pagination: { limit: 10 },
    });
    const match = (result.events ?? []).find(
      (event) => event.inSuccessfulContractCall !== false && Date.parse(event.ledgerClosedAt) / 1000 === Number(settledAt)
    );
    return match?.txHash ?? null;
  };

  return { readV2Tasks, readV1Tasks, readTransaction, findFinalTx, readSignedAccept };
};
