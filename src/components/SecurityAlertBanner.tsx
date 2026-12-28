import { AlertTriangle, Check, Lock, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { SecurityAlert } from '../orbit/security';

interface SecurityAlertBannerProps {
  alert: SecurityAlert | null;
  lockdownActive: boolean;
  onApproveEndpoint?: (url: string, kind: 'cloud' | 'local') => void;
  onLockdown: () => void;
  onResumeLockdown: () => void;
  onOpenLog: () => void;
  onDismiss: () => void;
}

export function SecurityAlertBanner({
  alert,
  lockdownActive,
  onApproveEndpoint,
  onLockdown,
  onResumeLockdown,
  onOpenLog,
  onDismiss,
}: SecurityAlertBannerProps) {
  if (!lockdownActive && !alert) return null;

  const isCritical = lockdownActive || alert?.severity === 'critical';
  const title = lockdownActive
    ? 'Lockdown active — outbound traffic frozen'
    : alert?.title ?? 'Security alert';
  const detail = lockdownActive
    ? 'Voice listening, queued jobs, and outbound network requests are paused in offline standby.'
    : alert?.detail ?? '';

  return (
    <div
      role="alert"
      data-testid="security-alert-banner"
      className={`shrink-0 border-b px-3 sm:px-5 py-2.5 backdrop-blur-md transition-colors ${
        isCritical
          ? 'border-red-500/40 bg-red-500/12 text-red-900 dark:border-red-400/40 dark:bg-red-950/65 dark:text-red-100'
          : 'border-amber-500/40 bg-amber-500/12 text-amber-950 dark:border-amber-400/40 dark:bg-amber-950/55 dark:text-amber-100'
      }`}
    >
      <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {lockdownActive ? (
            <Lock className="w-4 h-4 mt-0.5 shrink-0 text-red-700 dark:text-red-300" />
          ) : isCritical ? (
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-red-700 dark:text-red-300" />
          ) : (
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" />
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-tight leading-snug">{title}</p>
            {detail && (
              <p className="text-[11px] opacity-85 leading-snug break-words">{detail}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!lockdownActive &&
            alert?.candidateEndpoint &&
            alert.candidateKind &&
            onApproveEndpoint && (
              <button
                type="button"
                data-testid="security-approve-endpoint-btn"
                onClick={() => onApproveEndpoint(alert.candidateEndpoint!, alert.candidateKind!)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-600/40 dark:border-emerald-400/40 bg-emerald-500/15 text-[11px] font-medium text-emerald-900 dark:text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>Approve</span>
              </button>
            )}

          <button
            type="button"
            data-testid="security-view-log-btn"
            onClick={onOpenLog}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-current/25 bg-[var(--bg-elevated)]/65 text-[11px] font-medium hover:bg-[var(--bg-elevated)] cursor-pointer"
          >
            <span>View Log</span>
          </button>

          {lockdownActive ? (
            <button
              type="button"
              data-testid="security-resume-btn"
              onClick={onResumeLockdown}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-600/45 bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700 cursor-pointer"
            >
              <ShieldCheck className="w-3 h-3" />
              <span>Resume</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="security-lockdown-btn"
              onClick={onLockdown}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-600/50 bg-red-600 text-white text-[11px] font-semibold hover:bg-red-700 cursor-pointer"
            >
              <Lock className="w-3 h-3" />
              <span>Lockdown</span>
            </button>
          )}

          {!lockdownActive && !alert?.blocking && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss security alert"
              className="p-1 rounded-md hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
