import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as StellarSdk from '@stellar/stellar-sdk';
import { connectWithWallet, signWithWallet } from '../lib/wallet/walletSession.js';

const { PUBLIC, TESTNET, STANDALONE } = StellarSdk.Networks;
const ADDRESS = 'GAATY4U2IOYKFY2IAZ3W5VRZQME4UD2Z3TAVLOE5ONEICGXZX7HRX7D3';

const ON_TESTNET = { network: 'TESTNET', networkPassphrase: TESTNET };
const ON_MAINNET = { network: 'PUBLIC', networkPassphrase: PUBLIC };
const ON_LOCAL = { network: 'STANDALONE', networkPassphrase: STANDALONE };

// Any wallet that follows the shared connector interface, not just Varial.
const fakeConnector = (walletNetwork, overrides = {}) => ({
  name: 'Test Wallet',
  isConnected: vi.fn(async () => true),
  requestAccess: vi.fn(async () => ({ address: ADDRESS })),
  getNetwork: vi.fn(async () => walletNetwork),
  signTransaction: vi.fn(async () => ({ signedTxXdr: 'SIGNED', signerAddress: ADDRESS })),
  ...overrides,
});

const fakeSdk = (overrides = {}) => ({
  isConnected: vi.fn(async () => ({ isConnected: true })),
  isAllowed: vi.fn(async () => ({ isAllowed: true })),
  setAllowed: vi.fn(async () => ({ isAllowed: true })),
  requestAccess: vi.fn(async () => ({ address: ADDRESS })),
  getAddress: vi.fn(async () => ({ address: ADDRESS })),
  getNetwork: vi.fn(async () => ON_TESTNET),
  signTransaction: vi.fn(async () => ({ signedTxXdr: 'SIGNED', signerAddress: ADDRESS })),
  ...overrides,
});

const importWithSdk = async (sdk, path) => {
  vi.resetModules();
  vi.doMock('@stellar/varial-sdk', () => ({ default: sdk }));
  return path === 'connector'
    ? (await import('../lib/wallet/varialConnector.js')).varialConnector
    : import('../lib/stellar.js');
};

describe('Wallet network matching (Testnet and Mainnet builds)', () => {
  const cases = [
    ['Testnet build, Testnet wallet', TESTNET, ON_TESTNET, null],
    ['Testnet build, Mainnet wallet', TESTNET, ON_MAINNET, 'MAINNET_WALLET_BLOCKED'],
    ['Testnet build, wallet that names Mainnet but reports the Testnet passphrase', TESTNET, { network: 'PUBLIC', networkPassphrase: TESTNET }, 'MAINNET_WALLET_BLOCKED'],
    ['Testnet build, local wallet', TESTNET, ON_LOCAL, 'WALLET_NETWORK_MISMATCH'],
    ['Testnet build, wallet that reports nothing', TESTNET, { network: '', networkPassphrase: '' }, 'WALLET_NETWORK_UNKNOWN'],
    ['Testnet build, wallet that reports a name but no passphrase', TESTNET, { network: 'TESTNET' }, 'WALLET_NETWORK_UNKNOWN'],
    ['Mainnet build, Mainnet wallet', PUBLIC, ON_MAINNET, null],
    ['Mainnet build, Testnet wallet', PUBLIC, ON_TESTNET, 'WALLET_NETWORK_MISMATCH'],
    ['Mainnet build, local wallet', PUBLIC, ON_LOCAL, 'WALLET_NETWORK_MISMATCH'],
    ['Mainnet build, wallet that reports nothing', PUBLIC, {}, 'WALLET_NETWORK_UNKNOWN'],
  ];

  it.each(cases)('%s', async (_name, expectedPassphrase, walletNetwork, refusal) => {
    const connector = fakeConnector(walletNetwork);
    const connect = connectWithWallet(connector, expectedPassphrase);
    const sign = signWithWallet(connector, 'XDR', { address: ADDRESS, expectedPassphrase });

    if (refusal) {
      await expect(connect).rejects.toMatchObject({ code: refusal, notSent: true });
      await expect(sign).rejects.toMatchObject({ code: refusal, notSent: true });
      expect(connector.requestAccess).not.toHaveBeenCalled();
      expect(connector.signTransaction).not.toHaveBeenCalled();
    } else {
      await expect(connect).resolves.toMatchObject({ publicKey: ADDRESS, networkPassphrase: expectedPassphrase });
      await expect(sign).resolves.toBe('SIGNED');
      expect(connector.signTransaction).toHaveBeenCalledWith('XDR', { address: ADDRESS, networkPassphrase: expectedPassphrase });
    }
  });

  it('reads the network again after access and before every signature, so switching is caught', async () => {
    const switchedWhileAsking = fakeConnector(ON_TESTNET);
    switchedWhileAsking.requestAccess.mockImplementation(async () => {
      switchedWhileAsking.getNetwork.mockResolvedValue(ON_MAINNET);
      return { address: ADDRESS };
    });
    await expect(connectWithWallet(switchedWhileAsking, TESTNET)).rejects.toMatchObject({ code: 'MAINNET_WALLET_BLOCKED' });

    const connector = fakeConnector(ON_TESTNET);
    await connectWithWallet(connector, TESTNET);
    connector.getNetwork.mockResolvedValue(ON_MAINNET);
    await expect(signWithWallet(connector, 'XDR', { address: ADDRESS, expectedPassphrase: TESTNET }))
      .rejects.toMatchObject({ code: 'MAINNET_WALLET_BLOCKED' });
    expect(connector.signTransaction).not.toHaveBeenCalled();
  });

  it('tells a Mainnet user which network to switch to', async () => {
    await expect(connectWithWallet(fakeConnector(ON_TESTNET), PUBLIC))
      .rejects.toThrow('Test Wallet is on Stellar Testnet. Please switch it to Stellar Mainnet');
  });
});

describe('Varial Wallet connector', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    vi.stubEnv('VITE_STELLAR_NETWORK', 'TESTNET');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.doUnmock('@stellar/varial-sdk');
    vi.resetModules();
  });

  it('shows "not installed" when the SDK only answers after its own 2-second wait', async () => {
    vi.useFakeTimers();
    const sdk = fakeSdk({
      isConnected: () => new Promise((resolve) => setTimeout(() => resolve({ isConnected: false }), 2000)),
    });
    const stellar = await importWithSdk(sdk, 'stellar');
    const attempt = expect(stellar.connectWallet()).rejects.toThrow('WALLET_NOT_INSTALLED');
    await vi.advanceTimersByTimeAsync(2000);
    await attempt;
  });

  it('gives a first-time user time to unlock and approve', async () => {
    vi.useFakeTimers();
    const sdk = fakeSdk({
      isAllowed: vi.fn(async () => ({ isAllowed: false })),
      setAllowed: () => new Promise((resolve) => setTimeout(() => resolve({ isAllowed: true }), 60000)),
    });
    const connector = await importWithSdk(sdk, 'connector');
    const access = connector.requestAccess();
    await vi.advanceTimersByTimeAsync(60000);
    await expect(access).resolves.toEqual({ address: ADDRESS });
  });

  it('explains a wallet that never answers instead of showing "TIMEOUT"', async () => {
    vi.useFakeTimers();
    const stellar = await importWithSdk(fakeSdk({ requestAccess: () => new Promise(() => {}) }), 'stellar');
    const attempt = expect(stellar.connectWallet()).rejects.toMatchObject({
      code: 'WALLET_TIMEOUT',
      message: expect.stringContaining("didn't answer in time"),
    });
    await vi.advanceTimersByTimeAsync(120000);
    await attempt;
  });

  it('never turns a refused wallet into a demo wallet, even in offline demo mode', async () => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'true');
    const stellar = await importWithSdk(fakeSdk({ getNetwork: async () => ON_MAINNET }), 'stellar');
    await expect(stellar.connectWallet()).rejects.toMatchObject({ code: 'MAINNET_WALLET_BLOCKED' });
  });

  it('keeps this build on Testnet and refuses to sign from a Mainnet wallet', async () => {
    vi.stubEnv('VITE_STELLAR_NETWORK', 'PUBLIC');
    const sdk = fakeSdk({ getNetwork: async () => ON_MAINNET });
    const stellar = await importWithSdk(sdk, 'stellar');
    expect(stellar.STELLAR_NETWORK_PASSPHRASE).toBe(TESTNET);

    const signer = StellarSdk.Keypair.random().publicKey();
    vi.spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount').mockResolvedValue(new StellarSdk.Account(signer, '1'));
    const { registerSigningScreen } = await import('../lib/signing/signingGate.js');
    const showScreen = vi.fn(() => () => {});
    registerSigningScreen(showScreen);
    await expect(stellar.requestWalletSignature(signer, 'Sign test')).rejects.toMatchObject({ code: 'MAINNET_WALLET_BLOCKED' });
    expect(showScreen).not.toHaveBeenCalled();
    expect(sdk.signTransaction).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('reports a declined signature in plain words', async () => {
    const stellar = await importWithSdk(fakeSdk(), 'stellar');
    expect(stellar.formatStellarError(new Error('The user rejected this request.')))
      .toBe('Transaction signing was rejected in Varial Wallet (formerly Freighter).');
  });

  it('allows practice wallets on Testnet and local networks only', async () => {
    const stellar = await importWithSdk(fakeSdk(), 'stellar');
    expect(['TESTNET', 'STANDALONE'].map((n) => stellar.isPracticeWalletNetwork(n))).toEqual([true, true]);
    expect(['PUBLIC', 'MAINNET', 'FUTURENET', ''].map((n) => stellar.isPracticeWalletNetwork(n))).toEqual([false, false, false, false]);
  });

  it('is the only file that talks to the wallet SDK, and the deprecated package is gone', () => {
    const sources = readdirSync('src', { recursive: true })
      .map(String)
      .filter((file) => /\.jsx?$/.test(file) && !/__tests__|[\\/]test[\\/]|^test[\\/]/.test(file));
    const importers = sources.filter((file) => readFileSync(join('src', file), 'utf8').includes("'@stellar/varial-sdk'"));
    expect(importers.map((file) => file.replaceAll('\\', '/'))).toEqual(['lib/wallet/varialConnector.js']);

    // Stellar Wallets Kit asks for freighter-api; package.json swaps it for the empty stub in vendor/.
    const { dependencies, devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(Object.keys({ ...dependencies, ...devDependencies })).not.toContain('@stellar/freighter-api');
    const installed = Object.entries(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages)
      .filter(([path]) => path.endsWith('node_modules/@stellar/freighter-api'));
    expect(installed.map(([, entry]) => entry.resolved)).toEqual(['vendor/unused-wallet-sdk']);
  });
});
