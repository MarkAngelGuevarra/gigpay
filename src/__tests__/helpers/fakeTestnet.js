import * as StellarSdk from '@stellar/stellar-sdk';
import { createCopyJob, createHandler } from '../../../supabase/functions/copy-escrow-status/handler.js';
import { createStellarReader } from '../../../supabase/functions/copy-escrow-status/stellarReader.js';
import { TESTNET_XLM, V2_CONTRACT, address, hash, i128, none, transferEvent, u32, u64 } from './signingFixtures';

const { Address, Networks, SorobanDataBuilder, TransactionBuilder, nativeToScVal, scValToNative, xdr } = StellarSdk;
const STATUS = { accept_task: 1, submit_work: 2, approve_task: 4 };
const HOUR = 3600;

const json = (value, status = 200) =>
  new Response(value === null ? null : JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const escrowValue = (escrow) => {
  const now = Math.floor(Date.now() / 1000);
  return xdr.ScVal.scvMap(Object.entries({
    id: u64(escrow.id),
    client: address(escrow.client),
    freelancer: address(escrow.freelancer),
    arbitrator: none(),
    token: address(TESTNET_XLM),
    amount: i128(escrow.units),
    status: u32(escrow.status),
    funded_at: u64(now),
    accepted_at: escrow.status >= 1 ? u64(now) : none(),
    accept_deadline: u64(now + 48 * HOUR),
    delivery_deadline: u64(now + 200 * HOUR),
    review_window_secs: u64(72 * HOUR),
    review_deadline: u64(now + 72 * HOUR),
    proof_hash: escrow.proof ? hash(escrow.proof) : none(),
    client_payout: i128(0),
    freelancer_payout: i128(0),
  }).map(([key, val]) => new xdr.ScMapEntry({ key: nativeToScVal(key, { type: 'symbol' }), val })));
};

/**
 * Stellar Testnet, Friendbot and GigPay's database, answered in memory in their real wire formats, so the app and the
 * official Stellar and Supabase clients run unchanged and nothing touches a live service. The copy job is the real one
 * (supabase/functions/copy-escrow-status), reading this Testnet; only its database rules are left to test/db_guards.test.js.
 */
export const createFakeTestnet = ({ user, role }) => {
  const rows = [];
  const escrows = new Map();
  const confirmed = new Map();
  const accepts = [];

  const callIn = (envelope) => {
    const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
    const call = tx.operations[0].func.invokeContract();
    return { tx, method: call.functionName().toString(), args: call.args().map((arg) => scValToNative(arg)) };
  };

  const ledgerData = (escrow) => {
    const contract = new Address(V2_CONTRACT).toScAddress();
    const key = xdr.ScVal.scvVec([nativeToScVal('Task', { type: 'symbol' }), u64(escrow.id)]);
    const durability = xdr.ContractDataDurability.persistent();
    return {
      key: xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract, key, durability })),
      data: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({ ext: new xdr.ExtensionPoint(0), contract, key, durability, val: escrowValue(escrow) })
      ),
    };
  };

  const readEntries = (keys) => ({
    latestLedger: 1,
    entries: [...escrows.values()].map(ledgerData)
      .filter(({ key }) => keys.includes(key.toXDR('base64')))
      .map(({ key, data }) => ({ key: key.toXDR('base64'), xdr: data.toXDR('base64'), lastModifiedLedgerSeq: 1 })),
  });

  const simulate = (envelope) => {
    const { method, args } = callIn(envelope);
    const answer = (value, extra = {}) => ({
      latestLedger: 1,
      minResourceFee: '100000',
      transactionData: new SorobanDataBuilder().build().toXDR('base64'),
      results: [{ auth: [], xdr: value.toXDR('base64') }],
      events: [],
      ...extra,
    });
    if (method === 'fund_task') {
      const [client, , token, units] = args;
      return answer(u64(7), { events: [transferEvent({ token, from: client, to: V2_CONTRACT, units }).toXDR('base64')] });
    }
    const escrow = escrows.get(Number(args[0]));
    const value = escrowValue(escrow);
    if (method === 'get_task') return answer(value);
    const { key, data } = ledgerData(escrow);
    const entry = new xdr.LedgerEntry({ lastModifiedLedgerSeq: 1, data, ext: new xdr.LedgerEntryExt(0) }).toXDR('base64');
    return answer(none(), {
      events: method === 'approve_task' ? [transferEvent({ from: V2_CONTRACT, to: escrow.freelancer, units: escrow.units }).toXDR('base64')] : [],
      stateChanges: [{
        type: 'updated',
        key: key.toXDR('base64'),
        before: entry,
        after: entry,
      }],
    });
  };

  const send = (envelope) => {
    const { tx, method, args } = callIn(envelope);
    if (method === 'fund_task') escrows.set(7, { id: 7, client: args[0], freelancer: args[1], units: args[3], status: 0, proof: null });
    else {
      const escrow = escrows.get(Number(args[0]));
      escrow.status = STATUS[method];
      if (method === 'submit_work') escrow.proof = Buffer.from(args[1]).toString('hex');
    }
    const txHash = tx.hash().toString('hex');
    confirmed.set(txHash, { envelope, method });
    return { status: 'PENDING', hash: txHash, latestLedger: 1, latestLedgerCloseTime: '1' };
  };

  const lookUp = (txHash) => {
    if (!confirmed.has(txHash)) return { status: 'NOT_FOUND', latestLedgerCloseTime: '1', oldestLedgerCloseTime: '1' };
    const { envelope, method } = confirmed.get(txHash);
    return {
      status: 'SUCCESS',
      txHash,
      ledger: 1,
      createdAt: '1',
      applicationOrder: 1,
      feeBump: false,
      latestLedger: 1,
      latestLedgerCloseTime: '1',
      oldestLedger: 1,
      oldestLedgerCloseTime: '1',
      envelopeXdr: envelope,
      resultXdr: new xdr.TransactionResult({
        feeCharged: xdr.Int64.fromString('100'),
        result: xdr.TransactionResultResult.txSuccess([]),
        ext: new xdr.TransactionResultExt(0),
      }).toXDR('base64'),
      resultMetaXdr: new xdr.TransactionMeta(3, new xdr.TransactionMetaV3({
        ext: new xdr.ExtensionPoint(0),
        txChangesBefore: [],
        operations: [],
        txChangesAfter: [],
        sorobanMeta: new xdr.SorobanTransactionMeta({
          ext: new xdr.SorobanTransactionMetaExt(0),
          events: [],
          returnValue: method === 'fund_task' ? u64(7) : none(),
          diagnosticEvents: [],
        }),
      })).toXDR('base64'),
    };
  };

  const rpc = ({ id, method, params }) => {
    const handlers = {
      simulateTransaction: () => simulate(params.transaction),
      sendTransaction: () => send(params.transaction),
      getTransaction: () => lookUp(params.hash),
      getLedgerEntries: () => readEntries(params.keys),
      getHealth: () => ({ latestLedger: 1, latestLedgerCloseTime: '1', oldestLedger: 1, oldestLedgerCloseTime: '1' }),
    };
    if (!handlers[method]) throw new Error(`The fake Testnet has no answer for ${method}`);
    return json({ jsonrpc: '2.0', id, result: handlers[method]() });
  };

  const database = ({ url, method, headers, body }) => {
    const table = url.pathname.split('/').pop();
    const wanted = url.searchParams.get('id')?.replace('eq.', '');
    const source = table === 'profiles' ? [{ id: user.id, role }] : rows;
    if (method === 'POST') {
      rows.push(...[].concat(JSON.parse(body)));
      return json(null, 201);
    }
    const matches = source.filter((row) => !wanted || row.id === wanted);
    if (method === 'PATCH') matches.forEach((row) => Object.assign(row, JSON.parse(body)));
    return json(headers.accept?.includes('pgrst.object') ? matches[0] : matches);
  };

  const save = (id, fields) => Object.assign(rows.find((row) => row.id === id), fields);
  const jobDb = {
    rowById: async (id) => rows.find((row) => row.id === id) ?? null,
    applyCopy: async (id, ledger, fields) => save(id, { ...fields, chain_ledger: ledger }),
    registerAccept: async (id, txHash, freelancerId) => accepts.push({ task_id: id, tx_hash: txHash, freelancer_id: freelancerId }) > 0,
    registeredAccepts: async (id) => accepts.filter((accept) => accept.task_id === id),
    linkFreelancer: async (id, txHash) => save(id, { freelancer_id: accepts.find((accept) => accept.tx_hash === txHash).freelancer_id }),
  };
  const fetchImpl = async (_url, { body }) => rpc(JSON.parse(body));
  const copyJob = createHandler({
    job: createCopyJob({ stellar: createStellarReader({ rpcUrl: 'https://rpc.test', fetchImpl }), db: jobDb }),
    db: jobDb,
    getUserId: async () => user.id,
  });

  const respond = (request) => {
    const { url } = request;
    if (url.hostname === 'friendbot.stellar.org') return json({ successful: true });
    if (url.hostname === 'soroban-testnet.stellar.org') return rpc(JSON.parse(request.body));
    if (url.hostname === 'horizon-testnet.stellar.org' && url.pathname.startsWith('/accounts/')) {
      const account = url.pathname.split('/')[2];
      return json({ id: account, account_id: account, sequence: '1', balances: [{ asset_type: 'native', balance: '100.0000000' }], signers: [], thresholds: {}, flags: {} });
    }
    if (url.pathname.startsWith('/api/supabase/rest/v1/')) return database(request);
    if (url.pathname === '/api/supabase/functions/v1/copy-escrow-status') {
      if (network.isCopyJobDown) return json({ error: 'down' }, 503);
      return copyJob(new Request('https://job.test/', { method: 'POST', body: request.body }));
    }
    if (url.pathname.startsWith('/api/supabase/auth/v1/')) return json({ user });
    throw new Error(`The app called an address this check doesn't know: ${request.method} ${url.href}`);
  };

  const network = { rows, escrows, confirmed, respond, isCopyJobDown: false };
  return network;
};
