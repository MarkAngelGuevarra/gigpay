import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  PauseDisputeDialog,
  RefundClientControl,
  revisionsCopy,
  stroopsToXlm,
  liveProposal,
  pausedByViewer,
} from '../components/V2DisputeControls';

// Sprint 2 D3.4 Commit 3: revisions copy and the Pause & Dispute confirmation (PR #15 copy rules).

describe('revisionsCopy', () => {
  it('tells the freelancer how many submissions are left and that each restarts the 72-hour review', () => {
    expect(revisionsCopy({ role: 'freelancer', statusName: 'Accepted', revisionCount: 0 })).toBe(
      "You can send up to 5 versions of your work in total. Each new version restarts the client's 72-hour review."
    );
    expect(revisionsCopy({ role: 'freelancer', statusName: 'Submitted', revisionCount: 2 })).toMatch(
      /^Submission 2 of 5 sent\. You can send 3 more .*restarts their 72-hour review\.$/
    );
    expect(revisionsCopy({ role: 'freelancer', statusName: 'Submitted', revisionCount: 5 })).toMatch(/which was the last one/);
    expect(revisionsCopy({ role: 'freelancer', statusName: 'Disputed', revisionCount: 1 })).toBeNull();
  });

  it('tells the client to message the freelancer for changes instead of pausing', () => {
    const note = revisionsCopy({ role: 'client', statusName: 'Submitted', revisionCount: 1 });
    expect(note).toMatch(/^Submission 1 of 5\. Need changes\? Message the freelancer/);
    expect(note).toMatch(/4 left/);
    expect(note).toMatch(/You don't need to pause the escrow/);
    expect(revisionsCopy({ role: 'client', statusName: 'Submitted', revisionCount: 5 })).toMatch(/last one/);
    expect(revisionsCopy({ role: 'client', statusName: 'Accepted', revisionCount: 0 })).toBeNull();
  });
});

describe('amount and live-offer helpers', () => {
  it('formats stroops as XLM without trailing zeros', () => {
    expect(stroopsToXlm(25_000_000n)).toBe('2.5');
    expect(stroopsToXlm(100_000_000n)).toBe('10');
    expect(stroopsToXlm(1n)).toBe('0.0000001');
    expect(stroopsToXlm(0)).toBe('0');
    expect(stroopsToXlm('60000000')).toBe('6');
  });

  it('reads the live split offer and who paused', () => {
    const me = 'GME';
    const onChain = {
      statusName: 'Disputed',
      proposalProposer: 'GOTHER',
      proposalClientStroops: 40_000_000n,
      proposalFreelancerStroops: 60_000_000n,
      disputedBy: me,
    };
    expect(liveProposal(onChain, me)).toEqual({ clientStroops: 40_000_000n, freelancerStroops: 60_000_000n, byMe: false });
    expect(liveProposal({ ...onChain, proposalProposer: null }, me)).toBeNull();
    expect(liveProposal({ ...onChain, statusName: 'Settled' }, me)).toBeNull();
    expect(pausedByViewer({ onChainTask: onChain, viewerWallet: me })).toBe(true);
    expect(pausedByViewer({ onChainTask: onChain, viewerWallet: 'GOTHER' })).toBe(false);
    expect(pausedByViewer({ onChainTask: null, task: { disputed_by: 'u1' }, userId: 'u1', simulated: true })).toBe(true);
    expect(pausedByViewer({ onChainTask: null, task: { disputed_by: 'u1' }, userId: 'u1', simulated: false })).toBeNull();
  });
});

describe('PauseDisputeDialog', () => {
  const renderDialog = (props = {}) => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const onReasonChange = vi.fn();
    const utils = render(
      <PauseDisputeDialog
        open
        role="client"
        taskTitle="Logo"
        remainingDisputes={3}
        reason=""
        onReasonChange={onReasonChange}
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...props}
      />
    );
    return { ...utils, onConfirm, onCancel, onReasonChange };
  };

  it('states all four consequences before signing', () => {
    renderDialog();
    const dialog = screen.getByRole('dialog', { name: 'Pause & Dispute' });
    const terms = screen.getByTestId('pause-dispute-terms');
    // (a) timers stop
    expect(terms).toHaveTextContent(/automatic timers stop/i);
    expect(terms).toHaveTextContent(/72-hour review auto-release/);
    // (b) submissions blocked until resume / agreed split / freelancer refund
    expect(terms).toHaveTextContent(
      'New submissions are blocked until one of three things happens: whoever paused resumes the escrow, you both agree on a split, or the freelancer refunds the client.'
    );
    // (c) 1 of 3 pauses, with the live count
    expect(terms).toHaveTextContent('This uses 1 of your 3 pauses for this task. You have 3 left, so 2 after this one.');
    // (d) no automatic timeout, no arbitrator
    expect(terms).toHaveTextContent('There is no automatic timeout and no arbitrator in the Testnet pilot.');
    // Never framed as a change request.
    expect(dialog).not.toHaveTextContent(/request changes/i);
    expect(dialog).toHaveTextContent(/Only want changes\? You don't need to pause/);
  });

  it('needs a reason before it can be confirmed', () => {
    const { rerender, onConfirm, onCancel, onReasonChange } = renderDialog();
    const confirm = screen.getByRole('button', { name: 'Pause escrow on Stellar' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason for pausing/), { target: { value: 'Wrong file format' } });
    expect(onReasonChange).toHaveBeenCalledWith('Wrong file format');

    rerender(
      <PauseDisputeDialog
        open
        role="client"
        remainingDisputes={3}
        reason="Wrong file format"
        onReasonChange={onReasonChange}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pause escrow on Stellar' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it running' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows the freelancer hint and omits the count when it is unknown', () => {
    renderDialog({ role: 'freelancer', remainingDisputes: null, simulated: true });
    expect(screen.getByTestId('pause-dispute-terms')).toHaveTextContent('This uses 1 of your 3 pauses for this task.');
    expect(screen.getByTestId('pause-dispute-terms')).not.toHaveTextContent(/left, so/);
    expect(screen.getByRole('dialog')).toHaveTextContent(/Waiting on the client\?/);
    expect(screen.getByRole('dialog')).toHaveTextContent(/Simulation: nothing is sent to Stellar/);
  });

  it("tells a freelancer their own pause doesn't move the delivery deadline (resolve_dispute rule)", () => {
    renderDialog({ role: 'freelancer' });
    const terms = screen.getByTestId('pause-dispute-terms');
    expect(terms).toHaveTextContent(/If you pause before submitting, your delivery deadline does not move/);
    expect(terms).toHaveTextContent(/review stops while paused; on resume it gets the time it had left, and at least 72 hours/);
    expect(terms).not.toHaveTextContent(/automatic timers stop/i);
  });

  it('renders nothing while closed', () => {
    renderDialog({ open: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('RefundClientControl', () => {
  it('asks for a second confirmation and stays open when the refund fails', async () => {
    const onConfirm = vi.fn(async () => false);
    render(<RefundClientControl amount="10" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refund the client…' }));
    expect(screen.getByTestId('refund-confirm')).toHaveTextContent(
      "You give up the full 10 XLM. The escrow settles on Stellar and the client collects the money with Claim Payout. This can't be undone."
    );
    fireEvent.click(screen.getByRole('button', { name: 'Yes, refund the client' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('refund-confirm')).toBeInTheDocument();
  });
});
