import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as StellarSdk from '@stellar/stellar-sdk';
import { describeTokenAmount, describeTransaction, formatTokenUnits } from '../lib/signing/describeTransaction.js';
import { confirmAndSign, registerSigningScreen, verifySignedTransaction } from '../lib/signing/signingGate.js';
import {
  CONTRACT_IDS, PROOF, TESTNET_XLM, V1_CONTRACT, V2_CONTRACT,
  address, buildTx, client, contractCall, freelancer, hash, i128, none, releaseRequest, signingWallet, simulationOf, u32, u64,
} from './helpers/signingFixtures.js';

const { Asset, Keypair, Networks, Operation, TransactionBuilder } = StellarSdk;
const CLIENT = client.publicKey();
const FREELANCER = freelancer.publicKey();
const MAINNET_USDC = new Asset('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN').contractId(Networks.PUBLIC);

const describeCall = (tx, { signer = CLIENT, passphrase = Networks.TESTNET, simulation, expect: kind = 'contract' } = {}) =>
  describeTransaction(tx, { signerAddress: signer, passphrase, contractIds: CONTRACT_IDS, simulation, expect: kind });

const valueOf = (description, label) => description.details.find((row) => row.label === label)?.value;

describe('describeTransaction: what the confirmation screen says', () => {
  const now = Math.floor(Date.now() / 1000);
  const fundArgs = (token = TESTNET_XLM, units = 50000000n) => [
    address(CLIENT), address(FREELANCER), address(token), i128(units), u64(now + 172800), u64(now + 777600), u64(259200), none(),
  ];

  it.each([
    ['v1', V1_CONTRACT, fundArgs().slice(0, 4)],
    ['v2', V2_CONTRACT, fundArgs()],
  ])('reads a %s funding: amount, token, escrow contract and freelancer', (_version, contractId, args) => {
    const description = describeCall(contractCall(contractId, 'fund_task', args), {
      simulation: simulationOf({ transfers: [{ from: CLIENT, to: contractId, units: 50000000n }] }),
    });
    expect(description).toMatchObject({
      network: 'Stellar Testnet',
      title: 'Lock payment in escrow',
      amountText: '5 XLM',
      from: { address: CLIENT, label: 'Your wallet' },
      to: { address: contractId, label: 'GigPay escrow contract' },
      feeText: 'Up to 0.0559154 XLM',
    });
    expect(valueOf(description, 'Paid to on approval')).toBe(FREELANCER);
    if (args.length === 8) {
      expect(valueOf(description, 'Your review time')).toBe('72 hours');
      expect(valueOf(description, 'Arbitrator')).toBe('None');
    }
  });

  it.each([
    ['v1 approve_task', V1_CONTRACT, 'approve_task', [u32(7)], CLIENT, FREELANCER, 'Freelancer'],
    ['v2 approve_task', V2_CONTRACT, 'approve_task', [u64(7), hash(PROOF)], CLIENT, FREELANCER, 'Freelancer'],
    ['cancel_task', V2_CONTRACT, 'cancel_task', [u64(7)], CLIENT, CLIENT, 'Your wallet'],
    ['claim_delivery_timeout', V2_CONTRACT, 'claim_delivery_timeout', [u64(7)], CLIENT, CLIENT, 'Your wallet'],
    ['claim_review_timeout', V2_CONTRACT, 'claim_review_timeout', [u64(7)], FREELANCER, FREELANCER, 'Your wallet'],
    ['claim_payout', V2_CONTRACT, 'claim_payout', [u64(7), address(FREELANCER)], FREELANCER, FREELANCER, 'Your wallet'],
  ])('%s: shows the exact transfer Stellar reports, and refuses when it reports none', (_name, contractId, method, args, signer, to, label) => {
    const tx = contractCall(contractId, method, args, { signer });
    const description = describeCall(tx, { signer, simulation: simulationOf({ transfers: [{ from: contractId, to, units: 12345678n }] }) });
    expect(description).toMatchObject({
      amountText: '1.2345678 XLM',
      from: { address: contractId, label: 'GigPay escrow contract' },
      to: { address: to, label },
    });
    expect(valueOf(description, 'Escrow')).toBe('#7');
    expect(() => describeCall(tx, { signer, simulation: simulationOf() })).toThrow(/couldn’t confirm how much/);
  });

  it.each([
    ['accept_task', [u64(7)], FREELANCER, 'Accept this task'],
    ['submit_work', [u64(7), hash(PROOF)], FREELANCER, 'Submit your work'],
    ['raise_dispute', [u64(7), address(CLIENT), hash(PROOF)], CLIENT, 'Pause & Dispute'],
    ['resolve_dispute', [u64(7)], CLIENT, 'Resume the escrow'],
    ['refund_by_freelancer', [u64(7)], FREELANCER, 'Refund the client'],
    ['propose_settlement', [u64(7), address(CLIENT), i128(20000000n), i128(30000000n)], CLIENT, 'Offer a split'],
    ['accept_settlement', [u64(7), address(FREELANCER), u32(1), i128(20000000n), i128(30000000n)], FREELANCER, 'Accept the split'],
  ])('%s: says no money moves now and reads the escrow amount from Stellar', (method, args, signer, title) => {
    const description = describeCall(contractCall(V2_CONTRACT, method, args, { signer }), { signer, simulation: simulationOf({ records: [{}] }) });
    expect(description).toMatchObject({ title, amountText: null, from: null, to: null });
    expect(valueOf(description, 'Amount in escrow')).toBe('5 XLM');
    if (/settlement/.test(method)) {
      expect(valueOf(description, 'Client gets')).toBe('2 XLM');
      expect(valueOf(description, 'Freelancer gets')).toBe('3 XLM');
    }
    if (method === 'refund_by_freelancer') expect(valueOf(description, 'Goes back to')).toBe(CLIENT);
  });

  it('names the token from its contract: XLM, Mainnet USDC, or a shortened C… address', () => {
    const unknown = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 9));
    expect(MAINNET_USDC).toBe('CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75');
    expect(describeTokenAmount(50000000n, TESTNET_XLM, Networks.TESTNET)).toBe('5 XLM');
    expect(describeTokenAmount(15000000n, MAINNET_USDC, Networks.PUBLIC)).toBe('1.5 USDC');
    // The same contract ID means nothing on another network, so it is never called USDC there.
    expect(describeTokenAmount(15000000n, MAINNET_USDC, Networks.TESTNET)).toBe('15,000,000 smallest units of token CCW6…MI75');
    expect(describeTokenAmount(1500n, unknown, Networks.PUBLIC)).toMatch(/^1,500 smallest units of token C.{3}….{4}$/);
    expect([0n, 1n, 10000000n, 12345678900000n].map((n) => formatTokenUnits(n))).toEqual(['0', '0.0000001', '1', '1,234,567.89']);
  });

  it('is ready for Mainnet USDC: the escrow amount is USDC and the network fee stays XLM', () => {
    const tx = contractCall(V2_CONTRACT, 'fund_task', fundArgs(MAINNET_USDC, 20000000n), { passphrase: Networks.PUBLIC });
    const description = describeCall(tx, {
      passphrase: Networks.PUBLIC,
      simulation: simulationOf({ transfers: [{ token: MAINNET_USDC, from: CLIENT, to: V2_CONTRACT, units: 20000000n }] }),
    });
    expect(description).toMatchObject({ network: 'Stellar Mainnet', amountText: '2 USDC', feeText: 'Up to 0.0559154 XLM' });
  });

  it('labels the v1 note as off-chain, and only accepts a note where a note is expected', () => {
    const note = buildTx(Operation.manageData({ name: 'GigPay_Action', value: 'Action: Task 1234abcd' }));
    const description = describeCall(note, { expect: 'note' });
    expect(description.label).toBe('Off-chain note — not sent to Stellar, 0 XLM moved');
    expect(valueOf(description, 'Note')).toBe('Action: Task 1234abcd');
    expect(() => describeCall(note)).toThrow(/isn’t a GigPay escrow action/);
    expect(() => describeCall(releaseRequest().preparedTx, { expect: 'note' })).toThrow(/isn’t a GigPay escrow action/);
  });

  it('refuses anything that is not a known GigPay action', () => {
    const otherContract = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 5));
    const release = new StellarSdk.Contract(V2_CONTRACT).call('approve_task', u64(7), none());
    const refused = [
      buildTx(Operation.payment({ destination: FREELANCER, asset: Asset.native(), amount: '5' })),
      buildTx(Operation.setOptions({ masterWeight: 0 })),
      buildTx(Operation.manageData({ name: 'other', value: 'x' })),
      buildTx([release, release]),
      contractCall(otherContract, 'approve_task', [u64(7), none()]),
      contractCall(V2_CONTRACT, 'upgrade', [hash(PROOF)]),
      contractCall(V2_CONTRACT, 'arbitrate_dispute', [u64(7), i128(1n), i128(1n)]),
      contractCall(V2_CONTRACT, 'approve_task', [u64(7), none(), none()]),
      // Named after someone else: the person signing must be the party in the call.
      contractCall(V2_CONTRACT, 'claim_payout', [u64(7), address(FREELANCER)]),
    ];
    for (const tx of refused) {
      expect(() => describeCall(tx, { simulation: simulationOf({ transfers: [{ from: V2_CONTRACT, to: FREELANCER, units: 1n }] }) }))
        .toThrow(/isn’t a GigPay escrow action/);
    }
  });

  it('refuses a different network, a different signer, and transfers it does not expect', () => {
    const { preparedTx } = releaseRequest();
    expect(() => describeCall(preparedTx, { passphrase: Networks.PUBLIC })).toThrow(/different Stellar network/);
    expect(() => describeCall(preparedTx, { signer: FREELANCER })).toThrow(/different wallet/);
    const drains = [
      [{ from: CLIENT, to: FREELANCER, units: 1n }],
      [{ from: V2_CONTRACT, to: FREELANCER, units: 1n }, { from: V2_CONTRACT, to: CLIENT, units: 1n }],
    ];
    for (const transfers of drains) {
      expect(() => describeCall(preparedTx, { simulation: simulationOf({ transfers }) })).toThrow(/doesn’t expect/);
    }
    // Funding may only move exactly the amount and token shown, into the escrow.
    const funding = contractCall(V2_CONTRACT, 'fund_task', fundArgs());
    expect(() => describeCall(funding, { simulation: simulationOf({ transfers: [{ from: CLIENT, to: V2_CONTRACT, units: 60000000n }] }) }))
      .toThrow(/doesn’t expect/);
  });
});

describe('confirmAndSign: nothing is signed without the screen', () => {
  let unregister = () => {};
  afterEach(() => {
    unregister();
    vi.useRealTimers();
  });
  const screen = (act) => {
    const close = vi.fn();
    const show = vi.fn((request) => {
      if (act) queueMicrotask(() => act(request));
      return close;
    });
    unregister = registerSigningScreen(show);
    return { show, close };
  };

  it.each([true, false])('shows the description, then signs on confirm (practice wallet: %s)', async (isPractice) => {
    const { show, close } = screen((request) => request.confirm());
    const signed = await confirmAndSign({ ...releaseRequest(), wallet: signingWallet({ isPractice }) });
    expect(signed.signatures).toHaveLength(1);
    expect(show.mock.calls[0][0]).toMatchObject({ isPractice, walletName: 'Test Wallet', description: { amountText: '5 XLM' } });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses when no confirmation screen is mounted', async () => {
    const sign = vi.fn();
    await expect(confirmAndSign({ ...releaseRequest(), wallet: signingWallet({ sign, isPractice: true }) }))
      .rejects.toMatchObject({ code: 'SIGNING_SCREEN_MISSING', notSent: true, passThrough: true });
    expect(sign).not.toHaveBeenCalled();
  });

  it('signs inside the confirm call itself, after all slow work, so a wallet window can open', async () => {
    const order = [];
    const sign = vi.fn((xdr) => {
      order.push('sign');
      return signingWallet().sign(xdr);
    });
    screen((request) => {
      order.push('screen');
      request.confirm();
      expect(sign).toHaveBeenCalledTimes(1);
      request.confirm();
    });
    await confirmAndSign({ ...releaseRequest(), wallet: signingWallet({ sign, prepare: async () => order.push('prepare') }) });
    expect(order).toEqual(['prepare', 'screen', 'sign']);
  });

  it('cancel signs nothing, closes the wallet window, and ignores a signature that still arrives', async () => {
    const sign = vi.fn();
    screen((request) => request.cancel());
    await expect(confirmAndSign({ ...releaseRequest(), wallet: signingWallet({ sign }) }))
      .rejects.toMatchObject({ code: 'SIGNING_CANCELLED', notSent: true });
    expect(sign).not.toHaveBeenCalled();

    const cancel = vi.fn();
    let approveLate;
    screen((request) => {
      request.confirm();
      request.cancel();
      approveLate();
    });
    await expect(confirmAndSign({
      ...releaseRequest(),
      wallet: signingWallet({ cancel, sign: (xdr) => new Promise((resolve) => { approveLate = () => resolve(signingWallet().sign(xdr)); }) }),
    })).rejects.toMatchObject({ code: 'SIGNING_CANCELLED' });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('shows one request at a time', async () => {
    let first;
    screen((request) => { first = request; });
    const pending = confirmAndSign({ ...releaseRequest(), wallet: signingWallet() });
    await vi.waitFor(() => expect(first).toBeTruthy());
    await expect(confirmAndSign({ ...releaseRequest(), wallet: signingWallet() })).rejects.toMatchObject({ code: 'SIGNING_BUSY' });
    first.confirm();
    await expect(pending).resolves.toBeTruthy();
  });

  it('refuses to sign or send a request that has been open too long', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const request = releaseRequest();
    const sign = vi.fn();
    screen(({ confirm }) => {
      vi.setSystemTime(Date.now() + 235000);
      confirm();
    });
    await expect(confirmAndSign({ ...request, wallet: signingWallet({ sign }) })).rejects.toMatchObject({ code: 'SIGNING_EXPIRED', notSent: true });
    expect(sign).not.toHaveBeenCalled();

    const slow = releaseRequest();
    screen(({ confirm }) => confirm());
    await expect(confirmAndSign({
      ...slow,
      wallet: signingWallet({ sign: async (xdr) => {
        vi.setSystemTime(Date.now() + 235000);
        return signingWallet().sign(xdr);
      } }),
    })).rejects.toMatchObject({ code: 'SIGNING_EXPIRED' });
  });

  it("marks a wallet's own error as not sent, and frees the screen for the next request", async () => {
    screen((request) => request.confirm());
    await expect(confirmAndSign({ ...releaseRequest(), wallet: signingWallet({ sign: () => { throw new Error('User declined access'); } }) }))
      .rejects.toMatchObject({ message: 'User declined access', notSent: true, passThrough: false });
    await expect(confirmAndSign({ ...releaseRequest(), wallet: signingWallet() })).resolves.toBeTruthy();
  });
});

describe('verifySignedTransaction: the exact check after signing', () => {
  const { preparedTx } = releaseRequest();
  const check = (signedXdr) =>
    verifySignedTransaction(preparedTx, signedXdr, { signerAddress: CLIENT, passphrase: Networks.TESTNET, walletName: 'Test Wallet' });
  const signedWith = (tx, keypair, passphrase = Networks.TESTNET) => {
    const copy = TransactionBuilder.fromXDR(tx.toXDR(), passphrase);
    copy.sign(keypair);
    return copy;
  };

  it('accepts the prepared transaction signed by the right wallet for this network', () => {
    expect(check(signedWith(preparedTx, client).toXDR()).hash().toString('hex')).toBe(preparedTx.hash().toString('hex'));
  });

  it.each([
    ['a fee-bump wrapper', 'SIGNATURE_FEE_BUMP', () => TransactionBuilder.buildFeeBumpTransaction(client, '1000000', signedWith(preparedTx, client), Networks.TESTNET).toXDR()],
    ['a changed transaction', 'SIGNATURE_TRANSACTION_CHANGED', () => signedWith(contractCall(V2_CONTRACT, 'approve_task', [u64(8), hash(PROOF)]), client).toXDR()],
    ['a different signer', 'SIGNATURE_INVALID', () => signedWith(preparedTx, Keypair.random()).toXDR()],
    ['a Mainnet signature on this Testnet build', 'SIGNATURE_INVALID', () => signedWith(preparedTx, client, Networks.PUBLIC).toXDR()],
    ['no signature at all', 'SIGNATURE_INVALID', () => preparedTx.toXDR()],
    ['something unreadable', 'SIGNATURE_UNREADABLE', () => 'not-xdr'],
  ])('refuses %s', (_name, code, signedXdr) => {
    expect(() => check(signedXdr())).toThrow(expect.objectContaining({ code, notSent: true }));
  });
});

describe('Every signature in the app goes through the gate', () => {
  const sources = readdirSync('src', { recursive: true })
    .map((file) => String(file).replaceAll('\\', '/'))
    .filter((file) => /\.jsx?$/.test(file) && !/^(__tests__|test)\//.test(file));
  const filesWith = (pattern) => sources.filter((file) => pattern.test(readFileSync(join('src', file), 'utf8')));

  it('has one place that signs with a practice key and one that calls the gate', () => {
    const stellar = readFileSync('src/lib/stellar.js', 'utf8');
    expect(filesWith(/\btx\.sign\(|\.sign\([^)]*(keypair|kp|signer)/i)).toEqual(['lib/stellar.js']);
    expect(stellar.match(/\.sign\(/g)).toHaveLength(1);
    expect(filesWith(/confirmAndSign\(\{/)).toEqual(['lib/stellar.js']);
    expect(filesWith(/\bsignWithWallet\(/)).toEqual(['lib/stellar.js']);
    expect(filesWith(/\.signTransaction\(/).sort()).toEqual([
      'lib/wallet/kitConnectors.js', 'lib/wallet/varialConnector.js', 'lib/wallet/walletSession.js',
    ]);
  });

  it('mounts the confirmation screen once, in App', () => {
    expect(readFileSync('src/App.jsx', 'utf8').match(/<SigningConfirmationModal \/>/g)).toHaveLength(1);
  });
});
