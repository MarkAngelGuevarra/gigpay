import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Horizon, Keypair } from '@stellar/stellar-sdk';
import { openPaymentsForWallet } from '../lib/taskLifecycle';
import { V2_CONTRACT } from './helpers/signingFixtures';

// The practice wallet's Back up, Restore, Delete and Sign Out rules, driven through the real top bar (Sprint 2 D2).

const ALICE = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com', user_metadata: { role: 'client' } };
const BOB = { id: '33333333-3333-4333-8333-333333333333', email: 'bob@example.com', user_metadata: { role: 'client' } };
const PASSWORD = 'correct horse battery';
const PUB = (user) => `gigpay_ephemeral_pubkey:${user.id}`;
const SEC = (user) => `gigpay_ephemeral_seckey:${user.id}`;

const giveWallet = (user, keypair = Keypair.random()) => {
  localStorage.setItem(PUB(user), keypair.publicKey());
  localStorage.setItem(SEC(user), keypair.secret());
  return keypair;
};

const paymentFrom = (keypair, overrides = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Logo design',
  amount: '5',
  status: 'In Progress',
  client_wallet: keypair.publicKey(),
  freelancer_wallet: Keypair.random().publicKey(),
  contract_id: V2_CONTRACT,
  created_at: new Date().toISOString(),
  ...overrides,
});

let auth;
let authListener;
let downloads;

const openApp = async ({ user = ALICE, tasks = [], tasksError = null } = {}) => {
  const builder = {};
  Object.assign(builder, {
    select: () => builder,
    eq: () => builder,
    maybeSingle: () => Promise.resolve({ data: { role: 'client' }, error: null }),
    order: () => Promise.resolve(tasksError ? { data: null, error: tasksError } : { data: tasks, error: null }),
  });
  const channel = { on: () => channel, subscribe: () => channel };
  vi.doMock('../lib/supabase.js', () => ({
    supabase: {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: user ? { user } : null }, error: null }),
        onAuthStateChange: vi.fn((listener) => {
          authListener = listener;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        signOut: vi.fn().mockResolvedValue({ error: null }),
        updateUser: vi.fn().mockResolvedValue({ data: {}, error: null }),
      },
      from: () => builder,
      channel: () => channel,
      removeChannel: vi.fn(),
      functions: { invoke: vi.fn() },
    },
  }));
  const { AuthProvider, useAuth } = await import('../context/AuthContext.jsx');
  const { ToastProvider } = await import('../context/ToastContext.jsx');
  const { TaskProvider } = await import('../context/TaskContext.jsx');
  const { default: Navbar } = await import('../components/Navbar.jsx');
  const Probe = () => {
    auth = useAuth();
    return null;
  };
  render(
    <MemoryRouter initialEntries={['/client']}>
      <AuthProvider>
        <ToastProvider>
          <TaskProvider>
            <Probe />
            <Navbar />
          </TaskProvider>
        </ToastProvider>
      </AuthProvider>
    </MemoryRouter>
  );
  await waitFor(() => expect(auth.isLoading).toBe(false));
};

const button = (name) => screen.getByRole('button', { name });
const openPracticeMenu = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /Testnet/ }));
  fireEvent.click(button(/Back up, restore or delete/i));
  return screen.findByRole('dialog', { name: 'Practice wallet' });
};
const fillBackup = async () => {
  fireEvent.change(screen.getByLabelText(/^Backup password/), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: PASSWORD } });
  fireEvent.click(button('Download backup file'));
  fireEvent.click(await screen.findByRole('button', { name: "I've saved the file" }, { timeout: 8000 }));
};
const chooseFile = (text) =>
  fireEvent.change(screen.getByLabelText(/Your GigPay backup file/), {
    target: { files: [Object.assign(new File([text], 'backup.json', { type: 'application/json' }), { text: async () => text })] },
  });
const backupOf = async (keypair, network = 'TESTNET') => {
  const { createPracticeWalletBackup } = await import('../lib/practiceWalletBackup.js');
  return createPracticeWalletBackup({ secretKey: keypair.secret(), network, password: PASSWORD });
};

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
  localStorage.clear();
  sessionStorage.clear();
  downloads = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(Horizon.Server.prototype, 'loadAccount').mockResolvedValue({
    balances: [{ asset_type: 'native', balance: '100.0000000' }],
  });
  URL.createObjectURL = vi.fn((blob) => {
    downloads.push(blob);
    return 'blob:backup';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.doUnmock('../lib/supabase.js');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Practice wallet: back up, restore and delete', () => {
  it('downloads a backup, deletes the wallet without making a new one, and restores the same wallet', async () => {
    const wallet = giveWallet(ALICE);
    await openApp();
    await openPracticeMenu();

    fireEvent.click(button(/^Back up/));
    await fillBackup();
    expect(downloads).toHaveLength(1);
    const text = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(downloads[0]);
    });
    expect(JSON.parse(text).publicKey).toBe(wallet.publicKey());
    expect(text).not.toContain(wallet.secret());

    fireEvent.click(button(/^Delete/));
    await screen.findByText(/No open payments use this wallet/);
    expect(button('Delete practice wallet')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'delete' } });
    fireEvent.click(button('Delete practice wallet'));

    await waitFor(() => expect(auth.publicKey).toBeNull());
    expect(localStorage.getItem(SEC(ALICE))).toBeNull();
    expect(localStorage.getItem(PUB(ALICE))).toBeNull();
    act(() => { auth.connectTesterWallet(); });
    expect(auth.publicKey).toBeNull();
    expect(localStorage.getItem(PUB(ALICE))).toBeNull();

    fireEvent.click(button('Connect Wallet'));
    expect(button(/New practice wallet/)).toBeInTheDocument();
    fireEvent.click(button(/Restore from a backup/));
    chooseFile(text);
    await screen.findByText(/This file holds practice wallet/);
    fireEvent.change(screen.getByLabelText('Backup password'), { target: { value: 'not the password' } });
    fireEvent.click(button('Restore wallet'));
    await screen.findByText(/doesn't open this backup/, {}, { timeout: 8000 });
    expect(localStorage.getItem(SEC(ALICE))).toBeNull();
    fireEvent.change(screen.getByLabelText('Backup password'), { target: { value: PASSWORD } });
    fireEvent.click(button('Restore wallet'));
    await waitFor(() => expect(auth.publicKey).toBe(wallet.publicKey()), { timeout: 8000 });
    expect(localStorage.getItem(SEC(ALICE))).toBe(wallet.secret());
  }, 40000);

  it('needs a backup before deleting a wallet that still has an open payment', async () => {
    const wallet = giveWallet(ALICE);
    await openApp({ tasks: [paymentFrom(wallet)] });
    await openPracticeMenu();
    fireEvent.click(button(/^Delete/));

    await screen.findByText(/1 payment still needs this wallet/);
    expect(screen.getByText(/Logo design \(5 XLM, In Progress\)/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/to confirm/)).not.toBeInTheDocument();
    fireEvent.click(button('Back up this wallet first'));
    await fillBackup();
    expect(await screen.findByLabelText(/to confirm/)).toBeInTheDocument();
  }, 30000);

  it('treats the wallet as in use when the payments cannot be loaded', async () => {
    giveWallet(ALICE);
    await openApp({ tasksError: { message: 'offline' } });
    await openPracticeMenu();
    fireEvent.click(button(/^Delete/));
    await screen.findByText(/couldn't load your payments/);
    expect(button('Back up this wallet first')).toBeEnabled();
    expect(screen.queryByLabelText(/to confirm/)).not.toBeInTheDocument();
  }, 20000);

  it('needs a backup before a restore replaces a wallet that still has an open payment', async () => {
    const wallet = giveWallet(ALICE);
    const other = Keypair.random();
    const text = await backupOf(other);
    await openApp({ tasks: [paymentFrom(wallet)] });
    await openPracticeMenu();
    fireEvent.click(button(/^Restore/));
    chooseFile(text);
    await screen.findByText(/It will replace/);
    expect(await screen.findByRole('button', { name: /Back up .* first/ })).toBeEnabled();
    expect(screen.queryByLabelText('Backup password')).not.toBeInTheDocument();
    expect(localStorage.getItem(PUB(ALICE))).toBe(wallet.publicKey());
  }, 20000);

  it('refuses a pasted-key file and a backup from another network', async () => {
    const wallet = giveWallet(ALICE);
    const mainnetBackup = await backupOf(Keypair.random(), 'PUBLIC');
    await openApp();
    await openPracticeMenu();
    fireEvent.click(button(/^Restore/));
    chooseFile(Keypair.random().secret());
    await screen.findByText(/not a GigPay practice wallet backup/);
    chooseFile(mainnetBackup);
    await screen.findByText(/another Stellar network/);
    expect(button('Restore wallet')).toBeDisabled();
    expect(localStorage.getItem(PUB(ALICE))).toBe(wallet.publicKey());
  }, 20000);

  it('shows the secret key only after a click, and hides it again', async () => {
    const wallet = giveWallet(ALICE);
    await openApp();
    await openPracticeMenu();
    fireEvent.click(button(/^Back up/));
    expect(document.body.textContent).not.toContain(wallet.secret());
    fireEvent.click(button(/Show secret key/));
    expect(screen.getByTestId('practice-secret-key')).toHaveTextContent(wallet.secret());
    fireEvent.click(button('Hide'));
    expect(document.body.textContent).not.toContain(wallet.secret());
  }, 20000);
});

describe('Practice wallet: signing out', () => {
  it('warns first; Cancel keeps the wallet, and signing out clears it for good', async () => {
    const wallet = giveWallet(ALICE);
    await openApp();
    fireEvent.click(button('Sign Out'));
    const dialog = await screen.findByRole('dialog', { name: /Sign out and clear this wallet/ });
    await within(dialog).findByText(/No open payments/);
    expect(dialog).toHaveTextContent(/haven't saved a backup/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(auth.user?.id).toBe(ALICE.id);
    expect(localStorage.getItem(SEC(ALICE))).toBe(wallet.secret());

    fireEvent.click(button('Sign Out'));
    await waitFor(() => expect(button('Sign out and clear')).toBeEnabled());
    fireEvent.click(button('Sign out and clear'));
    await waitFor(() => expect(auth.user).toBeNull());
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(wallet.secret());

    // Signing back in does not quietly start a different wallet.
    await act(async () => { authListener('SIGNED_IN', { user: ALICE }); });
    await waitFor(() => expect(auth.user?.id).toBe(ALICE.id));
    expect(auth.publicKey).toBeNull();
    expect(localStorage.getItem(PUB(ALICE))).toBeNull();
    fireEvent.click(button('Connect Wallet'));
    fireEvent.click(button(/New practice wallet/));
    await waitFor(() => expect(auth.publicKey).toMatch(/^G[A-Z2-7]{55}$/));
    expect(auth.publicKey).not.toBe(wallet.publicKey());
  }, 30000);

  it('needs a tick to leave open payments without a backup, and no tick once one is saved', async () => {
    const wallet = giveWallet(ALICE);
    await openApp({ tasks: [paymentFrom(wallet)] });
    fireEvent.click(button('Sign Out'));
    await screen.findByText(/1 payment still needs this wallet/);
    expect(button('Sign out and clear')).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('Sign out and clear')).toBeEnabled();
    fireEvent.click(button('Back up first'));
    await fillBackup();
    expect(await screen.findByText(/You saved a backup file/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(button('Sign out and clear')).toBeEnabled();
  }, 30000);

  it('keeps the key when a session ends by itself, because nobody was warned', async () => {
    const wallet = giveWallet(ALICE);
    await openApp();
    await act(async () => { authListener('SIGNED_OUT', null); });
    await waitFor(() => expect(auth.user).toBeNull());
    expect(localStorage.getItem(SEC(ALICE))).toBe(wallet.secret());
  }, 20000);

  it("leaves another account's wallet on the same computer alone", async () => {
    giveWallet(ALICE);
    const bobs = giveWallet(BOB);
    await openApp();
    fireEvent.click(button('Sign Out'));
    await waitFor(() => expect(button('Sign out and clear')).toBeEnabled());
    fireEvent.click(button('Sign out and clear'));
    await waitFor(() => expect(auth.user).toBeNull());
    expect(localStorage.getItem(SEC(ALICE))).toBeNull();
    expect(localStorage.getItem(SEC(BOB))).toBe(bobs.secret());
    await act(async () => { authListener('SIGNED_IN', { user: BOB }); });
    await waitFor(() => expect(auth.publicKey).toBe(bobs.publicKey()));
  }, 20000);
});

describe('Practice wallet: other tabs and payments', () => {
  const storageEvent = (oldValue, newValue) =>
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: PUB(ALICE), oldValue, newValue })); });

  it('follows a delete or restore made in another tab, but leaves a connected wallet alone', async () => {
    const wallet = giveWallet(ALICE);
    await openApp();
    await waitFor(() => expect(auth.publicKey).toBe(wallet.publicKey()));
    const restored = Keypair.random().publicKey();
    storageEvent(Keypair.random().publicKey(), null);
    expect(auth.publicKey).toBe(wallet.publicKey());
    storageEvent(wallet.publicKey(), null);
    expect(auth.publicKey).toBeNull();
    storageEvent(null, restored);
    expect(auth.publicKey).toBe(restored);
  }, 20000);

  it('never shows a pretend payment to someone who removed their wallet', async () => {
    giveWallet(ALICE);
    await openApp();
    act(() => { auth.removePracticeWallet(); });
    // With no wallet connected, the app passes this placeholder address to the funding and signing steps.
    const { DEMO_PUBLIC_KEY, NO_WALLET_MESSAGE, requestWalletSignature, submitFundTask } = await import('../lib/stellar.js');
    const { submitV2FundTask } = await import('../lib/escrowV2.js');
    const payment = { clientAddress: DEMO_PUBLIC_KEY, freelancerAddress: Keypair.random().publicKey(), amount: '1' };
    await expect(submitFundTask(payment)).rejects.toThrow(NO_WALLET_MESSAGE);
    await expect(submitV2FundTask(payment)).rejects.toThrow(NO_WALLET_MESSAGE);
    await expect(requestWalletSignature(DEMO_PUBLIC_KEY, 'Accept')).rejects.toThrow(NO_WALLET_MESSAGE);
    expect(localStorage.getItem(PUB(ALICE))).toBeNull();
  }, 20000);

  it('counts every payment that still needs the wallet, and nothing that is finished', () => {
    const me = 'GME';
    const task = (status, extra = {}) => ({ id: status, status, client_wallet: me, freelancer_wallet: 'GOTHER', ...extra });
    const open = ['Confirming', 'Available', 'In Progress', 'Under Review', 'Disputed'].map((status) => task(status));
    const closed = ['Completed', 'Paid', 'Refunded', 'Failed'].map((status) => task(status));
    expect(openPaymentsForWallet([...open, ...closed], me)).toEqual(open);

    const settled = task('Settled', { client_payout_stroops: '0', freelancer_payout_stroops: '30000000' });
    expect(openPaymentsForWallet([settled], me)).toEqual([]);
    expect(openPaymentsForWallet([settled], 'GOTHER')).toEqual([settled]);
    // The app marks rows without a transaction hash as simulated; one of those can still be a real payment.
    expect(openPaymentsForWallet([task('In Progress', { is_simulated: true })], me)).toHaveLength(1);
    expect(openPaymentsForWallet(open, 'GSTRANGER')).toEqual([]);
    expect(openPaymentsForWallet(open, null)).toEqual([]);
  });
});
