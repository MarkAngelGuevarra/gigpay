import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as StellarSdk from '@stellar/stellar-sdk';
import { ToastProvider } from '../context/ToastContext';

// Sprint 2 D3.4 Commit 2: v2 task cards show the live on-chain state and only offer what Stellar allows.

const V2_ID = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const FREELANCER_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_WALLET = StellarSdk.Keypair.random().publicKey();
const FREELANCER_WALLET = StellarSdk.Keypair.random().publicKey();
const TX = 'a'.repeat(64);
const PROOF = 'c'.repeat(64);

const mockAuthState = {
  user: { id: CLIENT_ID, email: 'client-test@example.com' },
  publicKey: CLIENT_WALLET,
  connectTesterWallet: vi.fn(),
  switchRole: vi.fn(),
  isSimulationMode: false,
};

const mockTaskState = {
  tasks: [],
  refreshTasks: vi.fn(async () => true),
  addTask: vi.fn(),
  updateTaskStatus: vi.fn(async () => ({ success: true, hash: TX })),
  raiseDispute: vi.fn(),
  resolveDispute: vi.fn(),
  submitProofOfWork: vi.fn(),
  cancelV2Task: vi.fn(async () => ({})),
  claimV2DeliveryTimeout: vi.fn(async () => ({})),
  claimV2ReviewTimeout: vi.fn(async () => ({})),
  claimV2Payout: vi.fn(async () => ({})),
};

// Live state per task id, set by each test.
let liveById = {};
const emptyActions = {
  canCancel: false,
  canAccept: false,
  arbitratorBlocked: false,
  canSubmitWork: false,
  canApprove: false,
  canClaimDeliveryTimeout: false,
  canClaimReviewTimeout: false,
  canRaiseDispute: false,
  canResolveDispute: false,
  canRefundByFreelancer: false,
  canProposeSettlement: false,
  canAcceptSettlement: false,
  canClaimPayout: false,
  claimableStroops: 0n,
  remainingRevisions: 5,
  remainingDisputes: 3,
  countdown: null,
};
const loadedLive = (statusName, actions = {}, onChain = {}) => ({
  isV2: true,
  isUnsupportedContract: false,
  mismatchError: null,
  contractId: V2_ID,
  onChainTaskId: 7,
  onChainTask: { statusName, proofHashHex: null, clientPayoutStroops: 0n, freelancerPayoutStroops: 0n, ...onChain },
  actions: { ...emptyActions, ...actions },
  loading: false,
  error: null,
  actionsDisabled: false,
  refresh: vi.fn(),
});
const loadingLive = () => ({
  ...loadedLive('Submitted'),
  onChainTask: null,
  actions: null,
  loading: true,
  actionsDisabled: true,
});

vi.mock('../context/AuthContext', () => ({ useAuth: () => mockAuthState }));
vi.mock('../context/TaskContext', () => ({ useTasks: () => mockTaskState }));
vi.mock('../hooks/useEscrowV2State', () => {
  const inactive = { isV2: false, isUnsupportedContract: false, actions: null, actionsDisabled: false, onChainTask: null };
  const hook = (task) => liveById[task?.id] || inactive;
  return { default: hook, useEscrowV2State: hook, emitEscrowV2Refresh: () => {} };
});

import ClientDashboard from '../pages/ClientDashboard';
import FreelancerDashboard from '../pages/FreelancerDashboard';
import { v2ActionAllowed, describeLiveStatus } from '../components/EscrowLiveState';

const v2Task = (overrides = {}) => ({
  id: 't-v2',
  title: 'v2 logo',
  amount: '10',
  status: 'Under Review',
  client_id: CLIENT_ID,
  freelancer_id: FREELANCER_ID,
  client_wallet: CLIENT_WALLET,
  freelancer_wallet: FREELANCER_WALLET,
  contract_id: V2_ID,
  on_chain_task_id: 7,
  tx_hash: TX,
  proof_attached: true,
  doc_url: 'https://example.com/logo',
  is_simulated: false,
  ...overrides,
});

const renderClient = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <ClientDashboard />
      </ToastProvider>
    </MemoryRouter>
  );

const renderFreelancer = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <FreelancerDashboard />
      </ToastProvider>
    </MemoryRouter>
  );

describe('v2ActionAllowed', () => {
  it('uses the database rule for v1 and simulated tasks, and only the live state for real v2 escrows', () => {
    const v1Live = { isV2: false, isUnsupportedContract: false };
    expect(v2ActionAllowed(v1Live, {}, 'canApprove', true)).toBe(true);
    expect(v2ActionAllowed(v1Live, {}, 'canApprove', false)).toBe(false);

    expect(v2ActionAllowed(loadedLive('Submitted'), { is_simulated: true }, 'canApprove', true)).toBe(true);

    expect(v2ActionAllowed(loadedLive('Submitted', { canApprove: true }), {}, 'canApprove', false)).toBe(true);
    expect(v2ActionAllowed(loadedLive('Submitted', { canApprove: false }), {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed(loadingLive(), {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed({ ...loadedLive('Submitted', { canApprove: true }), actionsDisabled: true }, {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed({ isV2: false, isUnsupportedContract: true }, {}, 'canApprove', true)).toBe(false);
  });

  it('describes the live status in plain words', () => {
    expect(describeLiveStatus({ statusName: 'Submitted' })).toMatch(/client is reviewing/);
    expect(describeLiveStatus({ statusName: 'Settled', clientPayoutStroops: 100n, freelancerPayoutStroops: 0n })).toMatch(/waiting to be claimed/);
    expect(describeLiveStatus({ statusName: 'Settled', clientPayoutStroops: 0n, freelancerPayoutStroops: 0n })).toMatch(/all payouts claimed/);
  });
});

describe('Client cards on Escrow v2', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    mockAuthState.user = { id: CLIENT_ID, email: 'client-test@example.com' };
    mockAuthState.publicKey = CLIENT_WALLET;
  });

  it('releases with the live proof hash the client is shown', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted', { canApprove: true, canRaiseDispute: true }, { proofHashHex: PROOF });
    renderClient();

    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('Work submitted, client is reviewing');
    // The v1 app-level dispute button is never offered on a v2 escrow.
    expect(screen.queryByRole('button', { name: /Pause Release & Dispute/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Release/i }));
    expect(screen.getByTestId('release-proof-hash')).toHaveTextContent(PROOF);
    // The dialog names the v2 contract that holds these funds, not the app's default contract.
    expect(screen.getByRole('dialog')).toHaveTextContent('CATD5O…EUPB');

    fireEvent.change(screen.getByLabelText(/Type CONFIRM to release the payment/i), { target: { value: 'CONFIRM' } });
    const releaseButtons = screen.getAllByRole('button', { name: /release/i });
    fireEvent.click(releaseButtons[releaseButtons.length - 1]);

    await waitFor(() => {
      expect(mockTaskState.updateTaskStatus).toHaveBeenCalledWith('t-v2', 'Completed', false, { expectedProofHash: PROOF });
    });
  });

  it('offers no v2 action while Stellar is still being read', () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadingLive();
    renderClient();
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('Checking this escrow on Stellar');
    expect(screen.queryByTestId('v2-client-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve & Release/i })).toBeNull();
  });

  it('shows cancel only while the escrow is still unaccepted on-chain', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canCancel: true });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: /Cancel & Get Refund/i }));
    await waitFor(() => expect(mockTaskState.cancelV2Task).toHaveBeenCalledWith('t-v2'));
  });
});

describe('Freelancer cards on Escrow v2', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    mockAuthState.user = { id: FREELANCER_ID, email: 'freelancer-test@example.com' };
    mockAuthState.publicKey = FREELANCER_WALLET;
  });

  it('disables Accept when Stellar says the escrow can no longer be accepted', () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canAccept: false });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Accept Work/i })).toBeDisabled();
  });

  it('refuses an escrow that names an arbitrator', () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canAccept: false, arbitratorBlocked: true });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Accept Work/i })).toBeDisabled();
    expect(screen.getByText(/Testnet pilot is two-party only/i)).toBeInTheDocument();
  });

  it('lets the freelancer claim after the review window ends and blocks new submissions', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted', { canClaimReviewTimeout: true, canSubmitWork: false });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Update Proof of Work/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Claim Payment \(review window ended\)/i }));
    await waitFor(() => expect(mockTaskState.claimV2ReviewTimeout).toHaveBeenCalledWith('t-v2'));
  });

  it('shows a settled payout to claim', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Settled' })];
    liveById['t-v2'] = loadedLive('Settled', { canClaimPayout: true, claimableStroops: 60_000_000n }, { freelancerPayoutStroops: 60_000_000n });
    renderFreelancer();
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('You can claim 6 XLM');
    expect(screen.queryByRole('button', { name: /Proof of Work/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Claim Payout/i }));
    await waitFor(() => expect(mockTaskState.claimV2Payout).toHaveBeenCalledWith('t-v2'));
  });
});
