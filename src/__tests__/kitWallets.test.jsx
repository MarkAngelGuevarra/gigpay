import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as StellarSdk from '@stellar/stellar-sdk';
import { connectWithWallet, signWithWallet } from '../lib/wallet/walletSession.js';

const { PUBLIC, TESTNET, STANDALONE } = StellarSdk.Networks;
const ADDRESS = 'GAATY4U2IOYKFY2IAZ3W5VRZQME4UD2Z3TAVLOE5ONEICGXZX7HRX7D3';

// Stand-ins for the kit's modules: like the real ones, they call window.open as soon as they are asked.
const popupModule = (respond) => class {
  constructor() {
    this.getAddress = () => { window.open('https://wallet.example/connect'); return respond('address'); };
    this.signTransaction = (xdr, options) => { window.open('https://wallet.example/sign'); return respond('sign', xdr, options); };
  }
};
const never = () => new Promise(() => {});

const loadConnectors = async ({ xbull = popupModule(never), albedo = popupModule(never) } = {}) => {
  vi.resetModules();
  vi.doMock('@creit.tech/stellar-wallets-kit/modules/xbull', () => ({ xBullModule: xbull }));
  vi.doMock('@creit.tech/stellar-wallets-kit/modules/albedo', () => ({ AlbedoModule: albedo }));
  return import('../lib/wallet/kitConnectors.js');
};

describe('xBull and Albedo connectors', () => {
  let popup;
  let openWindow;
  beforeEach(() => {
    popup = { closed: false, close: vi.fn(() => { popup.closed = true; }) };
    openWindow = vi.fn(() => popup);
    window.open = openWindow;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('@creit.tech/stellar-wallets-kit/modules/xbull');
    vi.doUnmock('@creit.tech/stellar-wallets-kit/modules/albedo');
    localStorage.clear();
  });

  it.each(['xbullConnector', 'albedoConnector'])('%s opens its window inside the click and passes the network on', async (key) => {
    const respond = vi.fn(async (kind) => (kind === 'address' ? { address: ADDRESS } : { signedTxXdr: 'SIGNED', signerAddress: ADDRESS }));
    const connector = (await loadConnectors({ xbull: popupModule(respond), albedo: popupModule(respond) }))[key];
    await connector.prepare();

    const connecting = connectWithWallet(connector, TESTNET);
    expect(openWindow).toHaveBeenCalledTimes(1); // before anything is awaited
    await expect(connecting).resolves.toEqual({ publicKey: ADDRESS, network: 'TESTNET', networkPassphrase: TESTNET });

    const signing = signWithWallet(connector, 'XDR', { address: ADDRESS, expectedPassphrase: TESTNET });
    expect(openWindow).toHaveBeenCalledTimes(2);
    await expect(signing).resolves.toBe('SIGNED');
    expect(respond).toHaveBeenLastCalledWith('sign', 'XDR', { address: ADDRESS, networkPassphrase: TESTNET });
    expect(window.open).toBe(openWindow); // only watched while the request starts
  });

  it('explains a blocked window instead of waiting forever', async () => {
    const { albedoConnector } = await loadConnectors();
    await albedoConnector.prepare();
    openWindow.mockReturnValue(null);
    await expect(albedoConnector.requestAccess()).rejects.toMatchObject({
      code: 'WALLET_POPUP_BLOCKED', notSent: true, message: expect.stringContaining('Allow pop-ups for GigPay'),
    });
    expect(window.open).toBe(openWindow);
  });

  it('notices a window closed without an answer, but accepts an answer that arrives just after it closes', async () => {
    let answer;
    const { albedoConnector } = await loadConnectors({ albedo: popupModule(() => new Promise((resolve) => { answer = resolve; })) });
    await albedoConnector.prepare();
    vi.useFakeTimers();

    const abandoned = expect(albedoConnector.signTransaction('XDR', {})).rejects.toMatchObject({ code: 'WALLET_WINDOW_CLOSED', notSent: true });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(2000);
    await abandoned;

    popup.closed = false;
    const answered = expect(albedoConnector.signTransaction('XDR', {})).resolves.toEqual({ signedTxXdr: 'SIGNED' });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(700);
    answer({ signedTxXdr: 'SIGNED' });
    await answered;
  });

  it('closes a window nobody answers after three minutes, and on cancel', async () => {
    const { xbullConnector } = await loadConnectors();
    await xbullConnector.prepare();
    vi.useFakeTimers();
    const unanswered = expect(xbullConnector.signTransaction('XDR', {})).rejects.toMatchObject({ code: 'WALLET_TIMEOUT', notSent: true });
    await vi.advanceTimersByTimeAsync(180000);
    await unanswered;
    expect(popup.close).toHaveBeenCalledTimes(1);

    popup.closed = false;
    const cancelled = expect(xbullConnector.signTransaction('XDR', {})).rejects.toMatchObject({ code: 'WALLET_WINDOW_CLOSED' });
    xbullConnector.cancel();
    expect(popup.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    await cancelled;
  });

  it('works through the xBull extension, which answers without a window', async () => {
    const { xbullConnector } = await loadConnectors({
      xbull: class { getAddress = async () => ({ address: ADDRESS }); },
    });
    await xbullConnector.prepare();
    await expect(xbullConnector.requestAccess()).resolves.toEqual({ address: ADDRESS });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: -4, message: 'Request rejected by the user' }, 'WALLET_REJECTED'],
    [{ code: -1, message: 'Request rejected from the wallet' }, 'WALLET_REJECTED'],
    [{ code: -1, message: 'Something broke' }, 'WALLET_ERROR'],
  ])('turns %o into a plain message', async (kitError, code) => {
    const { xbullConnector } = await loadConnectors({ xbull: popupModule(() => Promise.reject(kitError)) });
    await xbullConnector.prepare();
    await expect(xbullConnector.requestAccess()).rejects.toMatchObject({ code, notSent: true });
  });

  it('refuses an address that is not a Stellar public key', async () => {
    const { albedoConnector } = await loadConnectors({ albedo: popupModule(async () => ({ address: 'not-an-address' })) });
    await albedoConnector.prepare();
    await expect(albedoConnector.requestAccess()).rejects.toMatchObject({ code: 'WALLET_ADDRESS_INVALID' });
  });

  it('never asks Albedo to sign for a local network, which it would treat as Testnet', async () => {
    const { albedoConnector, xbullConnector } = await loadConnectors();
    await albedoConnector.prepare();
    await expect(connectWithWallet(albedoConnector, STANDALONE)).rejects.toMatchObject({ code: 'WALLET_NETWORK_UNSUPPORTED' });
    await expect(signWithWallet(albedoConnector, 'XDR', { address: ADDRESS, expectedPassphrase: STANDALONE }))
      .rejects.toMatchObject({ code: 'WALLET_NETWORK_UNSUPPORTED' });
    expect(openWindow).not.toHaveBeenCalled();
    expect([PUBLIC, TESTNET].map(albedoConnector.supportsNetwork)).toEqual([true, true]);
    expect(xbullConnector.supportsNetwork(STANDALONE)).toBe(true);
  });

  it('does nothing until its module has loaded, and says so', async () => {
    const { xbullConnector } = await loadConnectors();
    await expect(xbullConnector.requestAccess()).rejects.toMatchObject({ code: 'WALLET_NOT_READY' });
    expect(openWindow).not.toHaveBeenCalled();
    await expect(xbullConnector.isConnected()).resolves.toBe(true);
  });
});

describe('Which wallet this browser uses', () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.doUnmock('@creit.tech/stellar-wallets-kit/modules/albedo');
  });

  it('defaults to Varial, remembers the choice, and ignores an unknown one', async () => {
    const registry = await import('../lib/wallet/walletRegistry.js');
    expect(registry.WALLETS.map(({ id }) => id)).toEqual(['varial', 'xbull', 'albedo']);
    expect(registry.getActiveWallet().id).toBe('varial');
    registry.rememberActiveWallet('albedo');
    expect(registry.getActiveWallet().id).toBe('albedo');
    registry.rememberActiveWallet('something-else');
    expect(registry.getActiveWallet().id).toBe('varial');
    registry.rememberActiveWallet('xbull');
    registry.forgetActiveWallet();
    expect(registry.getActiveWallet().id).toBe('varial');
  });

  it('is saved only after a wallet connected, and refuses an unsupported one', async () => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    vi.stubEnv('VITE_STELLAR_NETWORK', 'TESTNET');
    window.open = vi.fn(() => null);
    const respond = vi.fn(async () => ({ address: ADDRESS }));
    await loadConnectors({ albedo: popupModule(respond) });
    const stellar = await import('../lib/stellar.js');
    const { getActiveWallet, findWallet } = await import('../lib/wallet/walletRegistry.js');
    await findWallet('albedo').connector.prepare();

    await expect(stellar.connectWallet('albedo')).rejects.toMatchObject({ code: 'WALLET_POPUP_BLOCKED' });
    expect(getActiveWallet().id).toBe('varial');
    window.open = vi.fn(() => ({ closed: false, close: () => {} }));
    await expect(stellar.connectWallet('albedo')).resolves.toMatchObject({ publicKey: ADDRESS });
    expect(getActiveWallet().id).toBe('albedo');
    await expect(stellar.connectWallet('metamask')).rejects.toMatchObject({ code: 'WALLET_UNKNOWN' });
  });
});

describe('Wallet list', () => {
  const renderList = async (props = {}) => {
    await loadConnectors();
    const { default: WalletConnectModal } = await import('../components/WalletConnectModal.jsx');
    const handlers = { onConnect: vi.fn(), onUsePractice: vi.fn(), onClose: vi.fn(), ...props };
    render(<WalletConnectModal networkName="Stellar Testnet" {...handlers} />);
    return handlers;
  };

  it('offers Varial, xBull, Albedo and the practice wallet', async () => {
    const { onConnect, onUsePractice, onClose } = await renderList();
    fireEvent.click(screen.getByRole('button', { name: /^Albedo/ }));
    expect(onConnect).toHaveBeenCalledWith(expect.objectContaining({ id: 'albedo' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^New practice wallet/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^New practice wallet/ }));
    expect(onUsePractice).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('offers the practice wallet this browser already holds instead of a new one', async () => {
    await renderList({ hasPracticeWallet: true });
    expect(screen.getByRole('button', { name: /^Practice wallet/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^New practice wallet/ })).not.toBeInTheDocument();
  });

  it('hides the practice wallet where it is not allowed (Mainnet)', async () => {
    await renderList({ onUsePractice: null, onRestorePractice: vi.fn() });
    expect(screen.getByRole('button', { name: /^Varial Wallet/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /practice wallet|restore/i })).not.toBeInTheDocument();
  });

  it('shows what went wrong in the list, with an install link when the wallet is missing', async () => {
    const onConnect = vi.fn()
      .mockRejectedValueOnce(new Error('WALLET_NOT_INSTALLED'))
      .mockRejectedValueOnce(new Error('Your browser blocked the xBull window.'));
    await renderList({ onConnect });
    fireEvent.click(screen.getByRole('button', { name: /^Varial Wallet/ }));
    expect(await screen.findByRole('link', { name: /Get Varial Wallet/ })).toHaveAttribute('href', 'https://varialwallet.com/');
    fireEvent.click(screen.getByRole('button', { name: /^xBull/ }));
    expect(await screen.findByText('Your browser blocked the xBull window.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Get / })).not.toBeInTheDocument();
  });
});
