import { useMemo, useState } from 'react';
import { Lock, Shield, X } from 'lucide-react';
import type { SecurityEvent, SecurityEventCategory } from '../orbit/security';

interface SecurityLogDrawerProps {
  open: boolean;
  onClose: () => void;
  ledger: SecurityEvent[];
  technicalWords?: boolean;
}

type LogFilter = 'all' | 'endpoint' | 'exfiltration' | 'auth-burst' | 'prompt-injection' | 'voice' | 'context';

const FILTER_OPTIONS: Array<{ id: LogFilter; label: string; techLabel: string }> = [
  { id: 'all', label: 'All', techLabel: 'All' },
  { id: 'voice', label: 'Voice', techLabel: 'Voice STT' },
  { id: 'endpoint', label: 'Addresses', techLabel: 'Endpoints' },
  { id: 'exfiltration', label: 'Blocked leaks', techLabel: 'Leaks' },
  { id: 'auth-burst', label: 'Sign-in', techLabel: 'Auth' },
  { id: 'prompt-injection', label: 'Tricky text', techLabel: 'Injections' },
  { id: 'context', label: 'Shortcuts & notes', techLabel: 'Context' },
];

function categoryMatches(cat: SecurityEventCategory, filter: LogFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'voice') return cat === 'voice';
  if (filter === 'endpoint') return cat === 'endpoint' || cat === 'tls' || cat === 'route-mismatch';
  if (filter === 'auth-burst') return cat === 'auth-burst' || cat === 'storage-hygiene';
  if (filter === 'context') {
    return cat === 'macro' || cat === 'memory-recall' || cat === 'compaction' || cat === 'runtime';
  }
  return cat === filter;
}

function formatLogTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function categoryLabel(cat: SecurityEventCategory): string {
  switch (cat) {
    case 'endpoint':
      return 'Endpoint';
    case 'tls':
      return 'TLS';
    case 'route-mismatch':
      return 'Route';
    case 'auth-burst':
      return 'Auth';
    case 'prompt-injection':
      return 'Injection';
    case 'exfiltration':
      return 'Data Leak';
    case 'lockdown':
      return 'Lockdown';
    case 'storage-hygiene':
      return 'Hygiene';
    case 'macro':
      return 'Shortcut';
    case 'memory-recall':
      return 'Memory';
    case 'compaction':
      return 'Compacted';
    case 'runtime':
      return 'Runtime';
    case 'voice':
      return 'Voice STT';
  }
}

export function SecurityLogDrawer({
  open,
  onClose,
  ledger,
  technicalWords = false,
}: SecurityLogDrawerProps) {
  const [filter, setFilter] = useState<LogFilter>('all');

  const visibleEvents = useMemo(() => {
    const filtered = ledger.filter((ev) => categoryMatches(ev.category, filter));
    return [...filtered].reverse();
  }, [ledger, filter]);

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
      aria-hidden={!open}
    >
      <button
        type="button"
        aria-label="Close security log"
        onClick={onClose}
        className="absolute inset-0 bg-[var(--scrim-bg)] backdrop-blur-[2px] cursor-pointer"
      />

      <aside
        data-testid="security-log-drawer"
        aria-label="Security Ledger"
        className={`absolute inset-y-0 right-0 w-[min(26rem,94vw)] flex flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-drawer)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="px-4 py-3.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)] truncate">
                {technicalWords ? 'Security Ledger' : 'Safety Log'}
              </h2>
              <p className="text-[11px] text-[var(--ink-muted)] inline-flex items-center gap-1">
                <Lock className="w-2.5 h-2.5" />
                {technicalWords
                  ? `Append-only · Read-only (${ledger.length})`
                  : `History kept safe · Read-only (${ledger.length})`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close security log drawer"
            className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] flex flex-wrap gap-1.5">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                filter === opt.id
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)]/60 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {technicalWords ? opt.techLabel : opt.label}
            </button>
          ))}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
          {visibleEvents.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-hairline)] px-4 py-8 text-center space-y-1">
              <p className="text-xs font-medium text-[var(--ink-primary)]">
                {technicalWords ? 'No security events logged' : 'All clear — nothing flagged yet'}
              </p>
              <p className="text-[11px] text-[var(--ink-muted)]">
                {technicalWords
                  ? 'Endpoint changes, auth bursts, injection flags, blocked leaks, and lockdowns appear here automatically.'
                  : 'Address changes, sign-in errors, tricky text warnings, blocked leaks, and pauses show up here.'}
              </p>
            </div>
          ) : (
            visibleEvents.map((ev) => (
              <div
                key={ev.id}
                data-testid="security-log-entry"
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        ev.severity === 'critical'
                          ? 'bg-red-500'
                          : ev.severity === 'warn'
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                      }`}
                    />
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--ink-muted)]">
                      {categoryLabel(ev.category)}
                    </span>
                    {ev.blocked && (
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-red-500/12 text-red-700 dark:text-red-300 border border-red-500/30">
                        Blocked
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-mono text-[var(--ink-muted)] tabular-nums shrink-0">
                    {formatLogTime(ev.timestamp)}
                  </span>
                </div>

                <p className="text-xs font-medium text-[var(--ink-primary)] leading-snug">
                  {ev.title}
                </p>
                <p className="text-[11px] text-[var(--ink-secondary)] leading-relaxed break-words">
                  {ev.detail}
                </p>
                {ev.target && (
                  <p className="text-[10px] font-mono text-[var(--ink-muted)] break-all">
                    Target: {ev.target}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
