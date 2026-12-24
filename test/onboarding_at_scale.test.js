/**
 * Onboarding at scale (BCC lab sessions): invite links and the Friendbot fallback.
 *
 *  - Invite links (/client?pay=G...) replace copy-pasting a 56-character address, and must never
 *    pre-fill a malformed, demo or team address.
 *  - When Friendbot refuses (it rate-limits by IP, so a classroom on one Wi-Fi hits it), the app asks once
 *    more, then says what to do. No GigPay server funds wallets.
 *
 * Offline: Friendbot and Horizon are stubbed. Command: node test/onboarding_at_scale.test.js
 */
import assert from 'node:assert';

class MemoryStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
globalThis.localStorage = new MemoryStorage();
globalThis.sessionStorage = new MemoryStorage();

const { Keypair } = await import('@stellar/stellar-sdk');
const stellar = await import('../src/lib/stellar.js');
const invite = await import('../src/lib/invite.js');

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (err) { console.error(`  ❌ ${name}\n     ${err.message}`); failed++; }
};

console.log('\n=== Onboarding at scale ===\n');

const FREELANCER = Keypair.random().publicKey();

await test('Invite link carries the payout address and pre-fills it exactly once', () => {
  const link = invite.buildInviteLink(FREELANCER, 'https://www.gigpay.tech');
  assert.strictEqual(link, `https://www.gigpay.tech/client?pay=${FREELANCER}`);
  assert.strictEqual(invite.captureInviteFromUrl(new URL(link).search), FREELANCER);
  assert.strictEqual(invite.takeInvitePayout(), FREELANCER);
  assert.strictEqual(invite.takeInvitePayout(), null, 'second read must be empty');
});

await test('Invite links never pre-fill a typo, demo key or team wallet', () => {
  const typo = FREELANCER.slice(0, -1) + (FREELANCER.endsWith('A') ? 'B' : 'A');
  for (const bad of [typo, stellar.DEMO_PUBLIC_KEY, stellar.DEFAULT_FREELANCER_TESTNET_ADDRESS, 'GBDEMO_X', '<script>', '']) {
    assert.strictEqual(invite.captureInviteFromUrl(`?pay=${encodeURIComponent(bad)}`), null, `accepted ${bad}`);
  }
  assert.strictEqual(invite.takeInvitePayout(), null);
});

await test('Invite older than 24h is ignored', () => {
  localStorage.setItem('gigpay_invite_payout', JSON.stringify({ address: FREELANCER, at: Date.now() - 25 * 3600 * 1000 }));
  assert.strictEqual(invite.takeInvitePayout(), null);
});

// Stub the network: Horizon says the account exists only after "funded" is set.
const realFetch = globalThis.fetch;
const stubNetwork = ({ friendbot, settles = true }) => {
  const state = { funded: false, friendbotCalls: 0 };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('friendbot.stellar.org')) {
      const status = friendbot[Math.min(state.friendbotCalls, friendbot.length - 1)];
      state.friendbotCalls++;
      if (status === 200 && settles) state.funded = true;
      return new Response('{}', { status });
    }
    if (u.includes('/accounts/')) {
      return state.funded
        ? new Response(JSON.stringify({ id: 'x', account_id: u.split('/accounts/')[1], sequence: '1', balances: [{ asset_type: 'native', balance: '25.0000000' }], subentry_count: 0, thresholds: {}, flags: {}, signers: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ status: 404 }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url);
  };
  return state;
};

const fund = (address) => stellar.ensureEphemeralAccountFunded(address, { attempts: 2, delayMs: 10 });

await test('Friendbot works: it is asked once', async () => {
  const net = stubNetwork({ friendbot: [200] });
  assert.strictEqual(await fund(Keypair.random().publicKey()), true);
  assert.strictEqual(net.friendbotCalls, 1);
});

await test('Friendbot busy at first: asked once more, and the wallet is funded', async () => {
  const net = stubNetwork({ friendbot: [429, 200] });
  assert.strictEqual(await fund(Keypair.random().publicKey()), true);
  assert.strictEqual(net.friendbotCalls, 2);
});

await test('Friendbot stays busy: reports not funded and says what to do', async () => {
  const net = stubNetwork({ friendbot: [429] });
  const address = Keypair.random().publicKey();
  assert.strictEqual(await fund(address), false);
  assert.strictEqual(net.friendbotCalls, 2, 'one retry, never a flood of requests');
  const message = stellar.practiceWalletFundingProblem(address);
  assert.match(message, /faucet is busy.*Wi-Fi.*Wait a minute.*mobile data.*No money was moved/);
  assert.strictEqual(stellar.formatStellarError(new Error(message)), message, 'the screen must show it unchanged');
});

await test('Friendbot accepted but Stellar is slow: asks to wait, without blaming the Wi-Fi', async () => {
  const net = stubNetwork({ friendbot: [200], settles: false });
  const address = Keypair.random().publicKey();
  assert.strictEqual(await fund(address), false);
  assert.strictEqual(net.friendbotCalls, 1);
  assert.match(stellar.practiceWalletFundingProblem(address), /still being set up/);
});

globalThis.fetch = realFetch;
console.log(`\n  Onboarding at scale: ${passed}/${passed + failed} passed\n`);
if (failed > 0) process.exit(1);
