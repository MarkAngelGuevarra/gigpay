import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { V2RulesSummary, v2RulesLines } from '../components/V2RulesSummary';
import { buildV2Deadlines, V2_DEFAULT_WINDOWS } from '../lib/escrowV2';

// Sprint 2 D3.4 Commit 4: the plain-English rules on the Fund (client) and Accept (freelancer) screens.

const textOf = (lines, key) => lines.find((l) => l.key === key)?.text;

describe('v2RulesLines', () => {
  it('quotes the windows GigPay actually funds with', () => {
    expect(V2_DEFAULT_WINDOWS).toEqual({ ACCEPT_SECS: 172_800, DELIVERY_SECS: 604_800, REVIEW_SECS: 259_200 });
    // buildV2Deadlines uses the same defaults, so the copy can't drift from the funded escrow.
    const d = buildV2Deadlines({ nowSecs: 1_000_000 });
    expect(d.acceptDeadline - 1_000_000).toBe(V2_DEFAULT_WINDOWS.ACCEPT_SECS);
    expect(d.deliveryDeadline - d.acceptDeadline).toBe(V2_DEFAULT_WINDOWS.DELIVERY_SECS);
    expect(d.reviewWindowSecs).toBe(V2_DEFAULT_WINDOWS.REVIEW_SECS);

    const lines = v2RulesLines({ role: 'client' });
    expect(textOf(lines, 'accept')).toBe('The freelancer has 2 days to accept. Until they accept, you can cancel and get the full amount back.');
    expect(textOf(lines, 'delivery')).toMatch(/^Work is due 7 days after the accept window closes\. If nothing is submitted by then, the client can claim a full refund\.$/);
  });

  it('covers the 72-hour review auto-release, 5 submissions without pausing, and the two-party pause rules', () => {
    const lines = v2RulesLines({ role: 'client' });
    expect(textOf(lines, 'review')).toMatch(/client has 72 hours to approve/);
    expect(textOf(lines, 'review')).toMatch(/72-hour auto-release/);
    expect(textOf(lines, 'revisions')).toBe(
      "Changes don't need a pause: the freelancer can send up to 5 submissions in total, and each new one restarts the 72-hour review."
    );
    expect(textOf(lines, 'pause')).toMatch(/each side can pause up to 3 times/);
    expect(textOf(lines, 'pause')).toMatch(/whoever paused resumes, both sides agree on a split, or the freelancer refunds the client/);
    expect(textOf(lines, 'two-party')).toMatch(/no arbitrator and no automatic timeout during the Testnet pilot/);
    expect(textOf(lines, 'two-party')).toMatch(/the funds stay locked/);
    expect(lines.map((l) => l.text).join(' ')).not.toMatch(/request changes|Mainnet|audited/i);
  });

  it('states the 72-hour resume grace exactly as resolve_dispute applies it', () => {
    const resume = textOf(v2RulesLines({ role: 'freelancer' }), 'resume');
    expect(resume).toMatch(/a running review gets the time it had left, and at least 72 hours/);
    expect(resume).toMatch(/If the client paused before any work was submitted, the freelancer gets the delivery time they had left, and at least 72 hours/);
    expect(resume).toMatch(/A freelancer's own pause before submitting doesn't move the delivery deadline/);
  });

  it("uses the live escrow's own deadlines and review window on the Accept card", () => {
    const onChainTask = { acceptDeadline: 1_798_000_000, deliveryDeadline: 1_798_600_000, reviewWindowSecs: 345_600 };
    const lines = v2RulesLines({ role: 'freelancer', onChainTask });
    const acceptBy = new Date(1_798_000_000 * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    expect(textOf(lines, 'accept')).toBe(`You must accept by ${acceptBy}. Until you accept, the client can cancel and take the money back.`);
    expect(textOf(v2RulesLines({ role: 'freelancer' }), 'accept')).toMatch(/^You have 2 days to accept\./);
    expect(textOf(lines, 'delivery')).toMatch(/^Work is due by .+\. If nothing is submitted by then/);
    expect(textOf(lines, 'review')).toMatch(/client has 96 hours to approve/);
  });
});

describe('V2RulesSummary', () => {
  it('renders the same seven rules on the Fund and Accept screens', () => {
    const { unmount } = render(<V2RulesSummary role="client" />);
    let box = screen.getByTestId('v2-rules-summary');
    expect(box).toHaveTextContent('How this escrow works on Stellar Testnet');
    expect(within(box).getAllByRole('listitem')).toHaveLength(7);
    unmount();

    render(<V2RulesSummary role="freelancer" />);
    box = screen.getByTestId('v2-rules-summary');
    expect(box).toHaveTextContent('Before you accept: how this escrow works');
    expect(within(box).getAllByRole('listitem')).toHaveLength(7);
  });
});
