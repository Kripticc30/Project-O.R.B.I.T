import { useEffect, useRef, useState } from 'react';
import { Layers, ShieldCheck, X } from 'lucide-react';
import type { OrbitContextTraceItem, OrbitRouteStatus } from '../orbit/types';
import type { SecurityEvent } from '../orbit/security';

interface MobileInspectorSheetProps {
  open: boolean;
  onClose: () => void;
  routeLabel: string;
  routeStatus: OrbitRouteStatus | null;
  contextItems: OrbitContextTraceItem[];
  securityLedger: SecurityEvent[];
  lockdownActive: boolean;
  technicalWords?: boolean;
}

/**
 * Lazy-mounted drag-up bottom sheet inspector for mobile/Capacitor viewports.
 * Returns null when closed so zero offscreen split-pane DOM stays mounted.
 */
export function MobileInspectorSheet({
  open,
  onClose,
  routeLabel,
  routeStatus,
  contextItems,
  securityLedger,
  lockdownActive,
  technicalWords = false,
}: MobileInspectorSheetProps) {
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const startYRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setDragOffsetY(0);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    startYRef.current = e.clientY;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const delta = e.clientY - startYRef.current;
    if (delta > 0) setDragOffsetY(delta);
  };

  const handlePointerUp = () => {
    if (dragOffsetY > 88) {
      setDragOffsetY(0);
      onClose();
    } else {
      setDragOffsetY(0);
    }
    startYRef.current = null;
  };

  const recentEvents = [...securityLedger].slice(-8).reverse();

  return (
    <div
      data-testid="mobile-inspector-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Context and Route Inspector"
      className="fixed inset-0 z-40 flex flex-col justify-end"
    >
      <button
        type="button"
        aria-label="Close inspector"
        onClick={onClose}
        className="absolute inset-0 bg-[var(--scrim-bg)] cursor-pointer"
      />

      <div
        style={{
          transform: dragOffsetY > 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined,
        }}
        className="relative z-10 max-h-[78dvh] w-full max-w-2xl mx-auto rounded-t-xl border-t border-x border-[var(--border-hud)] bg-[var(--surface-panel)] shadow-[var(--shadow-panel)] flex flex-col overflow-hidden pb-[max(1rem,env(safe-area-inset-bottom,0px))]"
      >
        {/* Drag handle */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="pt-2.5 pb-1.5 flex justify-center touch-none cursor-grab active:cursor-grabbing shrink-0"
        >
          <span className="h-1 w-10 rounded-full bg-[var(--border-hairline)]" />
        </div>

        <div className="flex items-center justify-between gap-2 px-4 pb-3 border-b border-[var(--border-hairline)] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)] truncate">
              {technicalWords ? 'Inspector & Logs' : 'Details & Safety Log'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Dismiss inspector sheet"
            className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Route Diagnostics */}
          <section className="space-y-1.5 border-b border-[var(--border-hairline)] pb-3">
            <p className="font-medium text-[var(--ink-muted)]">
              {technicalWords ? 'Active Route' : 'Where answers come from'}
            </p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[var(--ink-primary)] tabular-nums">
              <span>{routeLabel}</span>
              <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
              <span className={lockdownActive ? 'text-[var(--status-err)]' : 'text-[var(--status-ok)]'}>
                {lockdownActive
                  ? technicalWords ? 'Lockdown Active' : 'Paused'
                  : technicalWords ? 'Nominal' : 'Running normally'}
              </span>
            </div>
            {routeStatus?.detail && (
              <p className="font-mono text-[11px] text-[var(--ink-secondary)]">{routeStatus.detail}</p>
            )}
          </section>

          {/* Context Trace */}
          <section className="space-y-2 border-b border-[var(--border-hairline)] pb-3">
            <p className="font-medium text-[var(--ink-muted)]">
              {technicalWords ? `Active Context (${contextItems.length})` : `Info used (${contextItems.length})`}
            </p>
            {contextItems.length === 0 ? (
              <p className="text-[var(--ink-secondary)]">
                {technicalWords
                  ? 'No context slices attached to the latest turn.'
                  : 'No extra notes were attached to the last message.'}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {contextItems.map((slice) => (
                  <li key={slice.id} className="text-[var(--ink-secondary)] leading-relaxed">
                    <span className="font-mono text-[10px] text-[var(--accent)] mr-1.5">
                      {slice.kind}
                    </span>
                    <span className="font-medium text-[var(--ink-primary)]">{slice.label}</span>
                    <span className="text-[var(--ink-muted)]"> — {slice.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Security Events */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-[var(--ink-muted)] font-medium">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>
                {technicalWords
                  ? `Recent Security Events (${recentEvents.length})`
                  : `Recent safety checks (${recentEvents.length})`}
              </span>
            </div>
            {recentEvents.length === 0 ? (
              <p className="text-[var(--ink-secondary)]">
                {technicalWords ? 'No security events logged.' : 'All clear — nothing flagged.'}
              </p>
            ) : (
              <ul className="space-y-2">
                {recentEvents.map((ev) => (
                  <li
                    key={ev.id}
                    className="border-b border-[var(--border-hairline)] last:border-b-0 pb-1.5 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--ink-primary)]">{ev.title}</span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                        {new Date(ev.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--ink-secondary)]">{ev.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
