import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import * as StellarSdk from '@stellar/stellar-sdk';
import { V1_ESCROW_CONTRACT_ID, V2_ESCROW_CONTRACT_ID } from '../lib/stellar.js';
import useEscrowV2State, { emitEscrowV2Refresh } from '../hooks/useEscrowV2State.js';
import EscrowCountdown, { formatRemainingDuration } from '../components/EscrowCountdown.jsx';
import TaskProgress from '../components/TaskProgress.jsx';

const CLIENT = StellarSdk.Keypair.random().publicKey();
const FREELANCER = StellarSdk.Keypair.random().publicKey();

const HookHarness = ({ task, viewerWallet, readTask, nowSecs }) => {
  const state = useEscrowV2State(task, viewerWallet, {
    pollIntervalMs: 0,
    readTask,
    nowSecs,
  });
  return (
    <div>
      <span data-testid="is-v2">{String(state.isV2)}</span>
      <span data-testid="loading">{String(state.loading)}</span>
      <span data-testid="disabled">{String(state.actionsDisabled)}</span>
      <span data-testid="error">{state.error || ''}</span>
      <span data-testid="can-cancel">{String(Boolean(state.actions?.canCancel))}</span>
      <span data-testid="can-approve">{String(Boolean(state.actions?.canApprove))}</span>
      <EscrowCountdown countdown={state.actions?.countdown} nowSecsOverride={nowSecs} />
    </div>
  );
};

describe('Sprint 2 D3.2 — useEscrowV2State hook, EscrowCountdown, and TaskProgress', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acts as an immediate no-op for legacy v1 tasks without hitting RPC', () => {
    const readTask = vi.fn();
    render(
      <HookHarness
        task={{ id: 't-v1', contract_id: V1_ESCROW_CONTRACT_ID, on_chain_task_id: 12 }}
        viewerWallet={CLIENT}
        readTask={readTask}
      />
    );
    expect(screen.getByTestId('is-v2').textContent).toBe('false');
    expect(screen.getByTestId('disabled').textContent).toBe('false');
    expect(readTask).not.toHaveBeenCalled();
  });

  it('keeps actions disabled while verifying and resolves live v2 actions + countdown + refresh event', async () => {
    let resolveFirst;
    const readTask = vi.fn()
      .mockImplementationOnce(() => new Promise((res) => { resolveFirst = res; }))
      .mockResolvedValueOnce({
        id: 5,
        client: CLIENT,
        freelancer: FREELANCER,
        arbitrator: null,
        amountStroops: 1_000_000n,
        statusName: 'Accepted',
        acceptDeadline: 2000,
        deliveryDeadline: 5000,
        reviewDeadline: null,
        revisionCount: 0,
        clientDisputeCount: 0,
        freelancerDisputeCount: 0,
        clientPayoutStroops: 0n,
        freelancerPayoutStroops: 0n,
      });

    render(
      <HookHarness
        task={{
          id: 't-v2',
          contract_id: V2_ESCROW_CONTRACT_ID,
          on_chain_task_id: 5,
          amount: '0.1',
          client_wallet: CLIENT,
          freelancer_wallet: FREELANCER,
        }}
        viewerWallet={CLIENT}
        readTask={readTask}
        nowSecs={1500}
      />
    );

    expect(screen.getByTestId('disabled').textContent).toBe('true');

    await waitFor(() => {
      expect(readTask).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolveFirst({
        id: 5,
        client: CLIENT,
        freelancer: FREELANCER,
        arbitrator: null,
        amountStroops: 1_000_000n,
        statusName: 'Funded',
        acceptDeadline: 2000,
        deliveryDeadline: 5000,
        reviewDeadline: null,
        revisionCount: 0,
        clientDisputeCount: 0,
        freelancerDisputeCount: 0,
        clientPayoutStroops: 0n,
        freelancerPayoutStroops: 0n,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('disabled').textContent).toBe('false');
    });
    expect(screen.getByTestId('can-cancel').textContent).toBe('true');
    expect(screen.getByTestId('escrow-countdown').textContent).toMatch(/Accept closes in.*8m 20s/);

    await act(async () => {
      emitEscrowV2Refresh(5);
    });

    await waitFor(() => {
      expect(screen.getByTestId('can-approve').textContent).toBe('true');
    });
    expect(screen.getByTestId('can-cancel').textContent).toBe('false');
  });

  it('fails closed (actionsDisabled=true) when live RPC pre-check errors', async () => {
    const readTask = vi.fn().mockRejectedValue(new Error('RPC offline'));
    render(
      <HookHarness
        task={{ id: 't-err', contract_id: V2_ESCROW_CONTRACT_ID, on_chain_task_id: 6 }}
        viewerWallet={CLIENT}
        readTask={readTask}
        nowSecs={1500}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toMatch(/RPC offline/);
    });
    expect(screen.getByTestId('disabled').textContent).toBe('true');
  });

  it('formats durations cleanly and renders paused/expired countdowns and Refunded/Settled TaskProgress', () => {
    expect(formatRemainingDuration(90061)).toBe('1d 1h 1m');
    expect(formatRemainingDuration(3665)).toBe('1h 1m 05s');
    expect(formatRemainingDuration(45)).toBe('0m 45s');

    const { rerender } = render(
      <EscrowCountdown countdown={{ paused: true, label: 'Paused on-chain (disputed)' }} />
    );
    expect(screen.getByTestId('escrow-countdown').textContent).toMatch(/Paused on-chain/);

    rerender(
      <EscrowCountdown countdown={{ paused: false, deadlineUnix: 1000, label: 'Delivery overdue — refund claimable' }} nowSecsOverride={1200} />
    );
    expect(screen.getByTestId('escrow-countdown').textContent).toMatch(/Delivery overdue/);

    const { rerender: rerenderProgress } = render(<TaskProgress status="Refunded" />);
    expect(screen.getByText('Refunded')).toBeInTheDocument();

    rerenderProgress(<TaskProgress status="Settled" />);
    expect(screen.getByText('Settled')).toBeInTheDocument();

    rerenderProgress(<TaskProgress status="Completed" />);
    expect(screen.getByText('Paid')).toBeInTheDocument();
  });
});
