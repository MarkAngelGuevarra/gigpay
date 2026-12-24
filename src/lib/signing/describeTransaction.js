import { Address, Asset, Networks, StrKey, scValToNative } from '@stellar/stellar-sdk';
import { networkLabel, networkNameOf, walletError } from '../wallet/walletNetwork.js';

export const GIGPAY_NOTE_NAME = 'GigPay_Action';
export const OFF_CHAIN_NOTE_LABEL = 'Off-chain note — not sent to Stellar, 0 XLM moved';

const MAINNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const STELLAR_ASSET_DECIMALS = 7;

const refuse = (code, message) => walletError(code, `${message} Nothing was signed or sent.`);

const shorten = (id) => `${id.slice(0, 4)}…${id.slice(-4)}`;

// Contract IDs are derived from the network, so a token is only ever recognised on the network it belongs to.
const knownTokens = (passphrase) => {
  const tokens = new Map([[Asset.native().contractId(passphrase), 'XLM']]);
  if (passphrase === Networks.PUBLIC) {
    tokens.set(new Asset('USDC', MAINNET_USDC_ISSUER).contractId(passphrase), 'USDC');
  }
  return tokens;
};

/** Smallest units as a decimal amount: 50000000n -> '5'. */
export const formatTokenUnits = (units, decimals = STELLAR_ASSET_DECIMALS) => {
  const value = BigInt(units);
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, -decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
};

/**
 * An amount named after the token contract that moves it: '5 XLM', '5 USDC', or for a token GigPay doesn't know,
 * its smallest units and shortened contract ID, because neither its name nor its decimals can be trusted.
 */
export const describeTokenAmount = (units, tokenId, passphrase) => {
  const symbol = knownTokens(passphrase).get(tokenId);
  return symbol
    ? `${formatTokenUnits(units)} ${symbol}`
    : `${BigInt(units).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} smallest units of token ${shorten(tokenId)}`;
};

const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const formatDeadline = (seconds) =>
  new Date(Number(seconds) * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const formatHours = (seconds) => `${Math.round(Number(seconds) / 3600)} hours`;

/** Every token transfer the network says this transaction would make, read from the simulation's own events. */
const readTransfers = (simulation) => {
  const transfers = [];
  for (const diagnostic of simulation?.events || []) {
    const event = typeof diagnostic.event === 'function' ? diagnostic.event() : diagnostic;
    if (event.type().name !== 'contract' || !event.contractId()) continue;
    const body = event.body().v0();
    const topics = body.topics();
    if (topics.length < 3 || topics[0].switch().name !== 'scvSymbol' || scValToNative(topics[0]) !== 'transfer') continue;
    const data = scValToNative(body.data());
    transfers.push({
      tokenId: StrKey.encodeContract(event.contractId()),
      from: String(scValToNative(topics[1])),
      to: String(scValToNative(topics[2])),
      // Newer networks wrap the amount in a map with a memo-style address ID.
      units: BigInt(typeof data === 'object' && data !== null ? data.amount : data),
    });
  }
  return transfers;
};

/** The escrow record as Stellar stores it (Escrow v2), read from the ledger entries this transaction touches. */
const readEscrowRecord = (simulation, contractId, taskId) => {
  for (const change of simulation?.stateChanges || []) {
    const entry = (change.after || change.before)?.data?.();
    if (!entry || entry.switch().name !== 'contractData') continue;
    const data = entry.contractData();
    if (Address.fromScAddress(data.contract()).toString() !== contractId) continue;
    if (data.key().switch().name !== 'scvVec') continue;
    const [kind, id] = scValToNative(data.key());
    if (kind !== 'Task' || (taskId !== null && BigInt(id) !== BigInt(taskId))) continue;
    return scValToNative(data.val());
  }
  return null;
};

const task = (args) => ({ taskId: args[0] });

// Every escrow action GigPay offers. Anything else (contract admin calls, other contracts, account changes) has no
// entry and is refused. `args` is the exact number of arguments, `party` the one that must be the signer, and `pays`
// marks the actions that move money out of the escrow, which are refused when Stellar doesn't say how much.
const ACTIONS = {
  'fund_task/4': {
    title: 'Lock payment in escrow',
    summary: 'This moves the money from your wallet into the GigPay escrow contract. The freelancer is paid when you approve the work.',
    party: 0,
    read: ([client, freelancer, tokenId, units]) => ({ funding: { client, freelancer, tokenId, units } }),
  },
  'fund_task/8': {
    title: 'Lock payment in escrow',
    summary: 'This moves the money from your wallet into the GigPay escrow contract. The freelancer is paid when you approve the work.',
    party: 0,
    read: ([client, freelancer, tokenId, units, acceptBy, deliverBy, reviewSeconds, arbitrator]) => ({
      funding: { client, freelancer, tokenId, units },
      details: [
        { label: 'Freelancer accepts by', value: formatDeadline(acceptBy) },
        { label: 'Work due by', value: formatDeadline(deliverBy) },
        { label: 'Your review time', value: formatHours(reviewSeconds) },
        { label: 'Arbitrator', value: arbitrator || 'None', mono: Boolean(arbitrator) },
      ],
    }),
  },
  'approve_task/1': {
    title: 'Release payment to the freelancer',
    summary: 'This pays the freelancer from the escrow. It can’t be undone.',
    pays: true,
    read: task,
  },
  'approve_task/2': {
    title: 'Release payment to the freelancer',
    summary: 'This pays the freelancer from the escrow. It can’t be undone.',
    pays: true,
    read: ([taskId, proofHash]) => ({
      taskId,
      details: proofHash ? [{ label: 'For the submission with fingerprint', value: toHex(proofHash), mono: true }] : [],
    }),
  },
  'cancel_task/1': {
    title: 'Cancel the escrow and get your money back',
    summary: 'This returns the full amount to the client, because the freelancer hasn’t accepted yet.',
    pays: true,
    read: task,
  },
  'claim_delivery_timeout/1': {
    title: 'Claim your refund',
    summary: 'The delivery deadline passed without a submission, so the full amount goes back to the client.',
    pays: true,
    read: task,
  },
  'claim_review_timeout/1': {
    title: 'Claim your payment',
    summary: 'The client’s review time ended, so the full amount is paid to the freelancer.',
    pays: true,
    read: task,
  },
  'claim_payout/2': {
    title: 'Claim your payout',
    summary: 'This moves your share of the settled escrow to your wallet.',
    pays: true,
    party: 1,
    read: task,
  },
  'accept_task/1': {
    title: 'Accept this task',
    summary: 'You agree to deliver the work by the deadline. The money stays locked in the escrow.',
    read: task,
  },
  'submit_work/2': {
    title: 'Submit your work',
    summary: 'This records your submission on Stellar and starts the client’s review time.',
    read: ([taskId, proofHash]) => ({
      taskId,
      details: [{ label: 'Submission fingerprint', value: toHex(proofHash), mono: true }],
    }),
  },
  'raise_dispute/3': {
    title: 'Pause & Dispute',
    summary: 'This freezes the escrow. The timers stop and the money stays locked until it is resumed, split or refunded.',
    party: 1,
    read: ([taskId, , reasonHash]) => ({
      taskId,
      details: [{ label: 'Reason fingerprint', value: toHex(reasonHash), mono: true }],
    }),
  },
  'resolve_dispute/1': {
    title: 'Resume the escrow',
    summary: 'This ends the pause and restarts the deadlines. The money stays locked in the escrow.',
    read: task,
  },
  'refund_by_freelancer/1': {
    title: 'Refund the client',
    summary: 'This gives the full amount back to the client, who then claims it. It can’t be undone.',
    read: task,
  },
  'propose_settlement/4': {
    title: 'Offer a split',
    summary: 'This offers the other side a way to share the escrow. Nothing is paid unless they accept.',
    party: 1,
    read: ([taskId, , clientUnits, freelancerUnits]) => ({ taskId, split: { clientUnits, freelancerUnits } }),
  },
  'accept_settlement/5': {
    title: 'Accept the split',
    summary: 'This settles the escrow with the shares below. Each side then claims its own share. It can’t be undone.',
    party: 1,
    read: ([taskId, , , clientUnits, freelancerUnits]) => ({ taskId, split: { clientUnits, freelancerUnits } }),
  },
};

const describeNote = (operation, base) => ({
  ...base,
  kind: 'note',
  title: 'Sign a GigPay note',
  label: OFF_CHAIN_NOTE_LABEL,
  summary: 'Your wallet only confirms this step with a signature. GigPay never sends it to Stellar.',
  amountText: null,
  from: null,
  to: null,
  details: [{ label: 'Note', value: new TextDecoder().decode(operation.value) }],
  feeText: 'No fee',
});

/**
 * Turns a prepared transaction into what the confirmation screen shows. Everything is read from the transaction
 * itself and from Stellar's own simulation of it, never from text a page passes in, and anything that isn't a known
 * GigPay action on this build's network and escrow contracts throws, so it can't be shown or signed.
 */
export const describeTransaction = (tx, { signerAddress, passphrase, contractIds, simulation = null, expect = 'contract' }) => {
  if (tx.networkPassphrase !== passphrase) {
    throw refuse('SIGNING_WRONG_NETWORK', 'This request is for a different Stellar network, so GigPay refused it.');
  }
  if (tx.source !== signerAddress) {
    throw refuse('SIGNING_WRONG_ACCOUNT', 'This request is for a different wallet than the one connected, so GigPay refused it.');
  }

  const [operation, ...extraOperations] = tx.operations;
  const isNote = operation?.type === 'manageData' && operation.name === GIGPAY_NOTE_NAME && Boolean(operation.value);
  const isCall = operation?.type === 'invokeHostFunction' && operation.func.switch().name === 'hostFunctionTypeInvokeContract';
  const allowed = expect === 'note' ? isNote : isCall;
  if (!allowed || extraOperations.length > 0 || (operation.source && operation.source !== signerAddress)) {
    throw refuse('SIGNING_NOT_GIGPAY', 'This request isn’t a GigPay escrow action, so GigPay refused it.');
  }

  const base = { networkName: networkNameOf(passphrase), network: networkLabel(networkNameOf(passphrase)).full, signerAddress };
  if (isNote) return describeNote(operation, base);

  const call = operation.func.invokeContract();
  const contractId = Address.fromScAddress(call.contractAddress()).toString();
  const method = call.functionName().toString();
  const args = call.args().map((arg) => scValToNative(arg));
  const action = contractIds.has(contractId) ? ACTIONS[`${method}/${args.length}`] : null;
  // The signature also covers these permissions, so they may not reach beyond the action being shown.
  const permissionsMatch = (operation.auth || []).every((entry) => {
    const allowedCall = entry.rootInvocation().function();
    if (entry.credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false;
    if (allowedCall.switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return false;
    const target = allowedCall.contractFn();
    return Address.fromScAddress(target.contractAddress()).toString() === contractId && target.functionName().toString() === method;
  });
  if (!action || !permissionsMatch || (action.party !== undefined && args[action.party] !== signerAddress)) {
    throw refuse('SIGNING_NOT_GIGPAY', 'This request isn’t a GigPay escrow action, so GigPay refused it.');
  }

  const { taskId = null, funding = null, split = null, details = [] } = action.read(args);
  const record = readEscrowRecord(simulation, contractId, taskId);
  const transfers = readTransfers(simulation);
  const amountOf = (units, tokenId) => describeTokenAmount(units, tokenId, passphrase);

  // Only locking a payment may take money from the signer, and then exactly the amount shown, into the escrow.
  const unexpected = transfers.some((transfer) => (funding
    ? transfer.from !== signerAddress || transfer.to !== contractId || transfer.tokenId !== funding.tokenId || transfer.units !== funding.units
    : transfer.from !== contractId));
  if (unexpected || transfers.length > 1) {
    throw refuse('SIGNING_UNEXPECTED_TRANSFER', 'Stellar says this request would move money in a way GigPay doesn’t expect, so GigPay refused it.');
  }
  const [payout] = transfers;
  if (action.pays && !payout) {
    throw refuse('SIGNING_AMOUNT_UNKNOWN', 'GigPay couldn’t confirm how much this would pay, so it stopped. Refresh the page and try again.');
  }

  const roleOf = (address) => {
    if (address === signerAddress) return 'Your wallet';
    if (address === contractId) return 'GigPay escrow contract';
    if (address === (funding || record)?.freelancer) return 'Freelancer';
    if (address === (funding || record)?.client) return 'Client';
    return method === 'approve_task' ? 'Freelancer' : 'Wallet';
  };
  const partyOf = (address) => ({ address, label: roleOf(address) });

  const rows = [];
  if (taskId !== null) rows.push({ label: 'Escrow', value: `#${taskId}` });
  if (funding) rows.push({ label: 'Paid to on approval', value: funding.freelancer, mono: true });
  if (split) {
    const share = (units) => (record ? amountOf(units, record.token) : `${units} smallest units`);
    rows.push({ label: 'Client gets', value: share(split.clientUnits) }, { label: 'Freelancer gets', value: share(split.freelancerUnits) });
  }
  if (record && !funding && !payout) {
    rows.push({ label: 'Amount in escrow', value: amountOf(record.amount, record.token) });
    if (!split) {
      const recipient = method === 'refund_by_freelancer' ? record.client : record.freelancer;
      rows.push({ label: method === 'refund_by_freelancer' ? 'Goes back to' : 'Pays on approval', value: recipient, mono: true });
    }
  }

  return {
    ...base,
    kind: 'contract',
    method,
    contractId,
    title: action.title,
    label: null,
    summary: action.summary,
    amountText: funding ? amountOf(funding.units, funding.tokenId) : payout ? amountOf(payout.units, payout.tokenId) : null,
    from: funding ? partyOf(signerAddress) : payout ? partyOf(payout.from) : null,
    to: funding ? partyOf(contractId) : payout ? partyOf(payout.to) : null,
    details: [...rows, ...details],
    // Network fees are always paid in the network's own currency, whatever token the escrow uses.
    feeText: `Up to ${describeTokenAmount(tx.fee, Asset.native().contractId(passphrase), passphrase)}`,
  };
};
