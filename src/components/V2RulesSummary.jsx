import { V2_DEFAULT_WINDOWS, V2_LIMITS } from '../lib/escrowV2';

// Plain-English Escrow v2 rules, shown before money moves: on the client's Fund form and on the freelancer's
// Accept card (Sprint 2 D3.4, PR #15). Every number comes from V2_LIMITS / V2_DEFAULT_WINDOWS or the live
// escrow, so the copy can't drift from what the contract enforces.

const hours = (secs) => Math.round(Number(secs) / 3600);

const spanText = (secs) => {
  const h = hours(secs);
  if (h % 24 === 0 && h >= 48) return `${h / 24} days`;
  return `${h} hours`;
};

const formatDeadline = (unixSecs) => {
  const n = Number(unixSecs);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    return new Date(n * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return null;
  }
};

/**
 * The rules as a list of { key, text } so tests and both screens share one source.
 * role: 'client' (Fund) | 'freelancer' (Accept). onChainTask: the live escrow, when there is one; its real
 * deadlines and review window replace the defaults GigPay funds with.
 */
export const v2RulesLines = ({ role, onChainTask = null } = {}) => {
  const isClient = role === 'client';
  const reviewHours = hours(onChainTask?.reviewWindowSecs || V2_DEFAULT_WINDOWS.REVIEW_SECS);
  const graceHours = hours(V2_LIMITS.RESUME_REVIEW_GRACE_SECS);
  const deliveryGraceHours = hours(V2_LIMITS.RESUME_DELIVERY_GRACE_SECS);
  const acceptBy = formatDeadline(onChainTask?.acceptDeadline);
  const deliverBy = formatDeadline(onChainTask?.deliveryDeadline);
  const maxSubs = V2_LIMITS.MAX_PROOF_REVISIONS;
  const maxPauses = V2_LIMITS.MAX_DISPUTES_PER_PARTY;

  const who = isClient ? 'The freelancer has' : 'You have';
  const accept = acceptBy
    ? `${isClient ? 'The freelancer must' : 'You must'} accept by ${acceptBy}.`
    : `${who} ${spanText(V2_DEFAULT_WINDOWS.ACCEPT_SECS)} to accept.`;
  const delivery = deliverBy
    ? `Work is due by ${deliverBy}.`
    : `Work is due ${spanText(V2_DEFAULT_WINDOWS.DELIVERY_SECS)} after the accept window closes.`;

  return [
    {
      key: 'accept',
      text: isClient
        ? `${accept} Until they accept, you can cancel and get the full amount back.`
        : `${accept} Until you accept, the client can cancel and take the money back.`,
    },
    {
      key: 'delivery',
      text: `${delivery} If nothing is submitted by then, the client can claim a full refund.`,
    },
    {
      key: 'review',
      text: `After each submission the client has ${reviewHours} hours to approve. If they neither approve nor pause in that time, the freelancer can claim the payment with one signature (the ${reviewHours}-hour auto-release).`,
    },
    {
      key: 'revisions',
      text: `Changes don't need a pause: the freelancer can send up to ${maxSubs} submissions in total, and each new one restarts the ${reviewHours}-hour review.`,
    },
    {
      key: 'pause',
      text: `Pause & Dispute: each side can pause up to ${maxPauses} times. While paused, new submissions are blocked and the review clock stops. A pause ends only when whoever paused resumes, both sides agree on a split, or the freelancer refunds the client.`,
    },
    {
      key: 'resume',
      text: `On resume, a running review gets the time it had left, and at least ${graceHours} hours. If the client paused before any work was submitted, the freelancer gets the delivery time they had left, and at least ${deliveryGraceHours} hours. A freelancer's own pause before submitting doesn't move the delivery deadline.`,
    },
    {
      key: 'two-party',
      text: 'Two parties only: there is no arbitrator and no automatic timeout during the Testnet pilot. If nobody acts while the escrow is paused, the funds stay locked.',
    },
  ];
};

export const V2RulesSummary = ({ role, onChainTask = null, className = '' }) => {
  const lines = v2RulesLines({ role, onChainTask });
  return (
    <section
      data-testid="v2-rules-summary"
      aria-label="Escrow v2 rules"
      className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)] ${className}`}
    >
      <p className="m-0 mb-1.5 font-semibold text-[var(--text-primary)]">
        {role === 'client' ? 'How this escrow works on Stellar Testnet' : 'Before you accept: how this escrow works'}
      </p>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
        {lines.map((line) => (
          <li key={line.key} data-rule={line.key}>
            {line.text}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default V2RulesSummary;
