import { useEffect, useState } from 'react';

export const formatRemainingDuration = (totalSeconds) => {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const remSecs = secs % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${String(remSecs).padStart(2, '0')}s`;
  return `${minutes}m ${String(remSecs).padStart(2, '0')}s`;
};

/**
 * 1-second visibility-aware on-chain deadline countdown chip for Escrow v2 tasks.
 * Renders null when no countdown applies (legacy v1 or terminal tasks).
 */
const EscrowCountdown = ({ countdown, nowSecsOverride = null }) => {
  const [nowSecs, setNowSecs] = useState(() =>
    nowSecsOverride != null ? nowSecsOverride : Math.floor(Date.now() / 1000)
  );

  useEffect(() => {
    if (nowSecsOverride != null) {
      setNowSecs(nowSecsOverride);
      return undefined;
    }
    if (!countdown || countdown.paused || !countdown.deadlineUnix) return undefined;

    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNowSecs(Math.floor(Date.now() / 1000));
    };

    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [countdown, nowSecsOverride]);

  if (!countdown) return null;

  if (countdown.paused) {
    return (
      <span
        className="gp-countdown gp-countdown--paused"
        role="status"
        data-testid="escrow-countdown"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          padding: '4px 10px',
          borderRadius: '999px',
          fontSize: '0.75rem',
          fontFamily: 'var(--font-mono, monospace)',
          background: 'rgba(239, 68, 68, 0.14)',
          border: '1px solid rgba(239, 68, 68, 0.4)',
          color: '#fca5a5',
        }}
      >
        {countdown.label || 'Paused on-chain (disputed)'}
      </span>
    );
  }

  const remaining = countdown.deadlineUnix
    ? Math.max(0, Number(countdown.deadlineUnix) - nowSecs)
    : Math.max(0, Number(countdown.remainingSecs) || 0);
  const expired = remaining <= 0;

  const tone = expired
    ? {
        bg: 'rgba(245, 158, 11, 0.16)',
        border: 'rgba(245, 158, 11, 0.45)',
        color: '#fcd34d',
      }
    : {
        bg: 'rgba(0, 240, 255, 0.10)',
        border: 'rgba(0, 240, 255, 0.35)',
        color: '#67e8f9',
      };

  return (
    <span
      className={`gp-countdown ${expired ? 'gp-countdown--expired' : 'gp-countdown--active'}`}
      role="timer"
      data-testid="escrow-countdown"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 10px',
        borderRadius: '999px',
        fontSize: '0.75rem',
        fontFamily: 'var(--font-mono, monospace)',
        background: tone.bg,
        border: `1px solid ${tone.border}`,
        color: tone.color,
      }}
    >
      <span>{expired ? (countdown.label || 'Expired — ready to claim') : `${countdown.label}:`}</span>
      {!expired && <strong>{formatRemainingDuration(remaining)}</strong>}
    </span>
  );
};

export default EscrowCountdown;
