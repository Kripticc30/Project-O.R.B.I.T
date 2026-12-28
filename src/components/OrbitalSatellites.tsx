import { AlertTriangle, ClipboardPaste, ImagePlus, Network } from 'lucide-react';
import { getUiCopy } from '../orbit/uiCopy';

interface OrbitalSatellitesProps {
  visible: boolean;
  hasLastError: boolean;
  ocrQueueCount: number;
  routeLabel: string;
  routeWarn?: boolean;
  lowEndActive?: boolean;
  technicalWords?: boolean;
  onInspectLastError: () => void;
  onPasteClipboard: () => void;
  onOpenOcrQueue: () => void;
  onOpenRouteStatus: () => void;
}

/**
 * Lightweight SVG/CSS Orbital Context Satellites placed around the empty-state emblem.
 * Uses zero canvas loops so Low-End / Redmi 7A WebViews stay crisp and instant.
 */
export function OrbitalSatellites({
  visible,
  hasLastError,
  ocrQueueCount,
  routeLabel,
  routeWarn = false,
  lowEndActive = false,
  technicalWords = false,
  onInspectLastError,
  onPasteClipboard,
  onOpenOcrQueue,
  onOpenRouteStatus,
}: OrbitalSatellitesProps) {
  if (!visible) return null;
  const copy = getUiCopy(technicalWords);

  const chipBase =
    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-hud)] hover:bg-[var(--surface-subtle)] transition-colors whitespace-nowrap cursor-pointer min-h-[34px]';

  return (
    <div
      data-testid="orbital-satellites"
      className={`w-full max-w-2xl mx-auto relative pt-2 ${
        lowEndActive ? '' : 'transition-opacity duration-200'
      }`}
    >
      {/* Subtle static CSS/SVG orbital arcs on tablet/desktop */}
      <svg
        aria-hidden="true"
        viewBox="0 0 640 88"
        fill="none"
        className="hidden sm:block absolute inset-x-0 top-1 w-full h-[84px] pointer-events-none text-[var(--border-hud)]"
      >
        <path
          d="M 48 64 Q 320 -18 592 64"
          stroke="currentColor"
          strokeWidth="1"
          strokeOpacity="0.45"
          strokeDasharray="4 6"
        />
        <path
          d="M 110 74 Q 320 6 530 74"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeOpacity="0.3"
        />
        <circle cx="130" cy="40" r="2.2" fill="currentColor" fillOpacity="0.45" />
        <circle cx="510" cy="40" r="2.2" fill="currentColor" fillOpacity="0.45" />
      </svg>

      {/* 4 compact interactive satellites: arc layout on sm+, neat 2x2 grid on narrow phones */}
      <div className="relative z-10 grid grid-cols-2 sm:flex sm:items-center sm:justify-center gap-2 sm:gap-3 px-2 pt-1 sm:pt-4">
        <button
          type="button"
          data-testid="satellite-last-error"
          onClick={onInspectLastError}
          className={`${chipBase} justify-center sm:translate-y-2 ${
            hasLastError ? 'border-[var(--status-warn)]/45 text-[var(--status-warn)]' : ''
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{hasLastError ? 'Last Error' : 'No Errors'}</span>
        </button>

        <button
          type="button"
          data-testid="satellite-clipboard"
          onClick={onPasteClipboard}
          className={`${chipBase} justify-center sm:-translate-y-1`}
        >
          <ClipboardPaste className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
          <span>Clipboard</span>
        </button>

        <button
          type="button"
          data-testid="satellite-ocr-queue"
          onClick={onOpenOcrQueue}
          className={`${chipBase} justify-center sm:-translate-y-1`}
        >
          <ImagePlus className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
          <span className="tabular-nums">
            {ocrQueueCount > 0 ? `${copy.ocrQueueChip} (${ocrQueueCount})` : copy.ocrQueueChip}
          </span>
        </button>

        <button
          type="button"
          data-testid="satellite-route-status"
          onClick={onOpenRouteStatus}
          className={`${chipBase} justify-center sm:translate-y-2 ${
            routeWarn ? 'border-[var(--status-warn)]/45 text-[var(--status-warn)]' : ''
          }`}
        >
          <Network className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate max-w-[140px]">{routeLabel}</span>
        </button>
      </div>
    </div>
  );
}
