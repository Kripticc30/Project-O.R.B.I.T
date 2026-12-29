import React from 'react';
import type { AlertEvent } from '../orbit/types';
import { formatAlertSummaryLine } from '../orbit/v11Contracts';

interface DeskEscalationBannerProps {
  alerts: AlertEvent[];
  onAppendChecklist: (alert: AlertEvent) => void;
  onHandoffLiveVoice: (alert: AlertEvent) => void;
  onDismiss: (alertId: string) => void;
}

const SEVERITY_RANK: Record<AlertEvent['severity'], number> = {
  critical: 3,
  warning: 2,
  info: 1,
};

export const DeskEscalationBanner: React.FC<DeskEscalationBannerProps> = ({
  alerts,
  onAppendChecklist,
  onHandoffLiveVoice,
  onDismiss,
}) => {
  const activeAlert = [...alerts]
    .filter((a) => !a.acknowledged)
    .sort((a, b) => {
      const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (rankDiff !== 0) return rankDiff;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    })[0];

  if (!activeAlert) return null;

  const toneClass =
    activeAlert.severity === 'critical'
      ? 'border-red-500/50 bg-red-950/60 text-red-100'
      : activeAlert.severity === 'warning'
        ? 'border-amber-500/50 bg-amber-950/60 text-amber-100'
        : 'border-sky-500/40 bg-sky-950/50 text-sky-100';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${toneClass}`}
    >
      <div className="min-w-0 flex-1 truncate font-medium">
        {formatAlertSummaryLine(activeAlert)}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onAppendChecklist(activeAlert)}
          className="rounded border border-current/30 bg-black/25 px-2 py-1 hover:bg-black/40"
        >
          + Checklist
        </button>
        <button
          type="button"
          onClick={() => onHandoffLiveVoice(activeAlert)}
          className="rounded border border-current/30 bg-black/25 px-2 py-1 hover:bg-black/40"
        >
          Live Voice
        </button>
        <button
          type="button"
          onClick={() => onDismiss(activeAlert.id)}
          className="rounded border border-current/20 px-2 py-1 opacity-80 hover:opacity-100"
          aria-label="Acknowledge alert"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
};