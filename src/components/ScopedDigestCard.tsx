import React from 'react';
import type { ScopedDigestState } from '../orbit/types';
import { isScopedDigestFresh } from '../orbit/v11Contracts';

interface ScopedDigestCardProps {
  digest: ScopedDigestState;
  onToggleEnabled: (enabled: boolean) => void;
  onRefresh: () => void;
}

function formatAge(cachedAt: string | null): string {
  if (!cachedAt) return 'Never cached';
  const parsed = Date.parse(cachedAt);
  if (Number.isNaN(parsed)) return 'Cached';
  const mins = Math.max(0, Math.floor((Date.now() - parsed) / 60_000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

export const ScopedDigestCard: React.FC<ScopedDigestCardProps> = ({
  digest,
  onToggleEnabled,
  onRefresh,
}) => {
  const fresh = isScopedDigestFresh(digest);

  return (
    <section
      aria-label="Scoped Digest"
      className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 text-xs text-zinc-100"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold">Scoped Digest</h3>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
            {digest.scopeLabel}
          </span>
          {digest.enabled && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] ${
                fresh
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-zinc-800 text-zinc-400'
              }`}
            >
              {fresh ? 'Cached' : 'Stale'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-zinc-300">
            <input
              type="checkbox"
              checked={digest.enabled}
              onChange={(e) => onToggleEnabled(e.target.checked)}
              className="accent-emerald-500"
            />
            Opt-in
          </label>
          <button
            type="button"
            disabled={!digest.enabled}
            onClick={onRefresh}
            className="rounded border border-zinc-700 px-2 py-0.5 text-[11px] hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="mt-1 text-[11px] text-zinc-400">
        {digest.enabled
          ? `Manual refresh only · ${formatAge(digest.cachedAt)}`
          : 'Off (no background polling or quota checks)'}
      </div>

      {digest.enabled && (
        <ul className="mt-2 space-y-1 text-zinc-200">
          {digest.bullets.length === 0 ? (
            <li className="text-zinc-400">No cached bullets yet. Click Refresh to build one.</li>
          ) : (
            digest.bullets.map((bullet, idx) => (
              <li key={`${idx}-${bullet.slice(0, 16)}`} className="flex gap-1.5">
                <span className="text-zinc-500">•</span>
                <span>{bullet}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </section>
  );
};