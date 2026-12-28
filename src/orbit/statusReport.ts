import type { PrivacyCeiling, RouteLockMode } from './types';
import type { SecurityEvent } from './security';

export interface OrbitStatusSnapshot {
  capturedAt: string;
  online: boolean;
  connectionType: string;
  battery: string;
  routeLock: RouteLockMode;
  activeModel: string;
  recentFallbackNote: string | null;
  privacySummary: string;
  lockdownActive: boolean;
  heatHint?: string;
  runtimeTag?: string;
}

export interface StatusReportOutput {
  lines: Array<{ label: string; value: string }>;
  markdown: string;
  spoken: string;
}

export const STATUS_REPORT_COOLDOWN_MS = 6000;
export const TTS_ECHO_GRACE_MS = 2500;
const DEFAULT_FIELD_TIMEOUT_MS = 350;

/**
 * Matches `/status` or spoken phrases like "status report" / "system status".
 */
export function isStatusReportPhrase(input: string): boolean {
  const clean = input.trim().toLowerCase().replace(/[?.!,]+$/g, '').replace(/\s+/g, ' ');
  if (!clean) return false;
  if (clean === '/status' || clean === 'status') return true;
  if (/\b(?:orbit|o\.r\.b\.i\.t\.)\s+status\s+report\b/i.test(clean)) return true;
  return /^(give me a |show |run |check )?(butler |system |orbit |o\.r\.b\.i\.t\. )?status( report| check| briefing)?$/i.test(
    clean
  );
}

/**
 * Pure guardrail preventing spoken status briefings from re-triggering via cooldown
 * or TTS self-echo while O.R.B.I.T. is speaking (or right after it finishes).
 */
export function shouldSuppressStatusTrigger(params: {
  nowMs: number;
  lastTriggeredAtMs: number;
  isSpeaking?: boolean;
  lastTtsEndedAtMs?: number;
  transcript?: string;
  lastSpokenText?: string;
  cooldownMs?: number;
  echoGraceMs?: number;
}): { suppress: boolean; reason?: 'cooldown' | 'tts-speaking' | 'tts-echo-grace' | 'tts-echo-match' } {
  const cooldownMs = params.cooldownMs ?? STATUS_REPORT_COOLDOWN_MS;
  const echoGraceMs = params.echoGraceMs ?? TTS_ECHO_GRACE_MS;

  if (params.isSpeaking) {
    return { suppress: true, reason: 'tts-speaking' };
  }
  if (
    params.lastTtsEndedAtMs &&
    params.lastTtsEndedAtMs > 0 &&
    params.nowMs - params.lastTtsEndedAtMs < echoGraceMs
  ) {
    return { suppress: true, reason: 'tts-echo-grace' };
  }
  if (params.lastTriggeredAtMs > 0 && params.nowMs - params.lastTriggeredAtMs < cooldownMs) {
    return { suppress: true, reason: 'cooldown' };
  }

  const spokenClean = (params.lastSpokenText ?? '').trim().toLowerCase();
  const transcriptClean = (params.transcript ?? '').trim().toLowerCase();
  if (spokenClean && transcriptClean && transcriptClean.length >= 10) {
    if (spokenClean.includes(transcriptClean)) {
      return { suppress: true, reason: 'tts-echo-match' };
    }
  }

  return { suppress: false };
}

async function withFieldTimeout<T>(
  promise: Promise<T>,
  timeoutMs = DEFAULT_FIELD_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function extractRecentFallbackNote(params: {
  securityLedger?: SecurityEvent[];
  lastFallbackReason?: string | null;
  technicalWords?: boolean;
}): string | null {
  if (params.lastFallbackReason?.trim()) {
    return params.lastFallbackReason.trim();
  }
  const ledger = params.securityLedger ?? [];
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    const ev = ledger[i];
    if (
      ev.title.toLowerCase().includes('fallback') ||
      ev.detail.includes('429') ||
      ev.category === 'auth-burst'
    ) {
      if (params.technicalWords) return ev.detail;
      if (ev.detail.includes('429')) {
        return 'Switched to backup brain after busy limit (429).';
      }
      return 'Recently used backup brain.';
    }
  }
  return null;
}

export interface CollectStatusOptions {
  isOnline?: boolean;
  routeLock: RouteLockMode;
  activeModel: string;
  privacyCeiling?: PrivacyCeiling;
  securityLedger?: SecurityEvent[];
  lastFallbackReason?: string | null;
  lockdownActive?: boolean;
  technicalWords?: boolean;
  runtimeTag?: string;
  timeoutMs?: number;
  /** Optional injectable reader overrides for unit testing */
  getBatteryFn?: () => Promise<{ level?: number; charging?: boolean }>;
  getConnectionInfoFn?: () => { effectiveType?: string; type?: string } | null;
}

/**
 * Collects a lightweight, on-demand, non-blocking status snapshot.
 * Zero background polling; every browser/device probe degrades cleanly to "unavailable".
 */
export async function collectStatusSnapshot(
  opts: CollectStatusOptions
): Promise<OrbitStatusSnapshot> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FIELD_TIMEOUT_MS;
  const online =
    typeof opts.isOnline === 'boolean'
      ? opts.isOnline
      : typeof navigator !== 'undefined'
        ? navigator.onLine
        : true;

  let connectionType = 'unavailable';
  try {
    const conn = opts.getConnectionInfoFn
      ? opts.getConnectionInfoFn()
      : typeof navigator !== 'undefined'
        ? ((navigator as unknown as { connection?: { effectiveType?: string; type?: string } })
            .connection ?? null)
        : null;
    const label = conn?.type || conn?.effectiveType;
    if (label && typeof label === 'string') {
      connectionType = label.toUpperCase() === 'WIFI' ? 'Wi-Fi' : label;
    }
  } catch {
    connectionType = 'unavailable';
  }

  let battery = 'unavailable';
  try {
    const reader =
      opts.getBatteryFn ??
      (typeof navigator !== 'undefined' &&
      typeof (navigator as unknown as { getBattery?: () => Promise<{ level?: number; charging?: boolean }> }).getBattery ===
        'function'
        ? () =>
            (
              navigator as unknown as {
                getBattery: () => Promise<{ level?: number; charging?: boolean }>;
              }
            ).getBattery()
        : null);
    if (reader) {
      const info = await withFieldTimeout(reader(), timeoutMs);
      if (typeof info?.level === 'number' && Number.isFinite(info.level)) {
        const pct = Math.max(0, Math.min(100, Math.round(info.level * 100)));
        battery = info.charging ? `${pct}% (charging)` : `${pct}%`;
      }
    }
  } catch {
    battery = 'unavailable';
  }

  const ceiling = opts.privacyCeiling;
  const keptLocal: string[] = [];
  if (!ceiling || !ceiling.allowLocationToCloud) keptLocal.push('location');
  if (!ceiling || !ceiling.allowClipboardToCloud) keptLocal.push('clipboard');
  if (ceiling && !ceiling.allowFileIndexToCloud) keptLocal.push('files');

  const privacySummary =
    keptLocal.length > 0
      ? `Kept on this device: ${keptLocal.join(', ')}`
      : 'All optional context allowed online';

  const recentFallbackNote = extractRecentFallbackNote({
    securityLedger: opts.securityLedger,
    lastFallbackReason: opts.lastFallbackReason,
    technicalWords: opts.technicalWords,
  });

  let heatHint = 'normal';
  try {
    const devMem =
      typeof navigator !== 'undefined'
        ? (navigator as unknown as { deviceMemory?: number }).deviceMemory
        : undefined;
    if (battery.includes('charging') && /100%|9[0-9]%/.test(battery)) {
      heatHint = 'warm check (charging high)';
    } else if (typeof devMem === 'number' && devMem <= 2) {
      heatHint = 'light mode (low RAM)';
    } else if (battery === 'unavailable') {
      heatHint = 'unavailable';
    }
  } catch {
    heatHint = 'unavailable';
  }

  return {
    capturedAt: new Date().toISOString(),
    online,
    connectionType,
    battery,
    routeLock: opts.routeLock,
    activeModel: opts.activeModel || 'Default',
    recentFallbackNote,
    privacySummary,
    lockdownActive: Boolean(opts.lockdownActive),
    heatHint,
    runtimeTag: opts.runtimeTag,
  };
}

function describeRouteLock(lock: RouteLockMode, technicalWords: boolean): string {
  if (technicalWords) return lock;
  switch (lock) {
    case 'cloud-only':
      return 'Online only';
    case 'local-only':
      return 'Offline only (this device)';
    case 'queue-offline':
      return 'Save drafts when offline';
    default:
      return 'Auto (Online when Wi-Fi is on)';
  }
}

/**
 * Formats a compact Jarvis-style status card + short spoken line honoring maxSpokenSentences.
 */
export function formatStatusReportCard(
  snapshot: OrbitStatusSnapshot,
  options?: { technicalWords?: boolean; maxSpokenSentences?: number }
): StatusReportOutput {
  const technical = Boolean(options?.technicalWords);
  const maxSentences = Math.max(1, Math.min(2, options?.maxSpokenSentences ?? 2));

  const connectionLine = snapshot.online
    ? snapshot.connectionType !== 'unavailable'
      ? `Online (${snapshot.connectionType})`
      : 'Online'
    : 'Offline';

  const batteryAndHeat =
    snapshot.heatHint && snapshot.heatHint !== 'unavailable' && snapshot.heatHint !== 'normal'
      ? `${snapshot.battery} · ${snapshot.heatHint}`
      : snapshot.battery;

  const lines: Array<{ label: string; value: string }> = [
    { label: 'Connection', value: connectionLine },
    ...(snapshot.runtimeTag
      ? [{ label: technical ? 'Runtime' : 'App mode', value: snapshot.runtimeTag }]
      : []),
    { label: technical ? 'Active model slot' : 'Active brain', value: snapshot.activeModel },
    { label: technical ? 'Route lock' : 'Privacy lock', value: describeRouteLock(snapshot.routeLock, technical) },
    { label: technical ? 'Battery / thermal' : 'Battery / heat', value: batteryAndHeat },
    { label: technical ? 'Privacy ceiling' : 'Data kept local', value: snapshot.privacySummary },
    {
      label: technical ? 'Fallback / 429 notes' : 'Safety & route note',
      value: snapshot.recentFallbackNote ?? 'All clear',
    },
  ];

  if (snapshot.lockdownActive) {
    lines.unshift({
      label: 'Safety pause',
      value: 'Paused — outbound requests stopped',
    });
  }

  const header = snapshot.lockdownActive
    ? '**Status Report — Paused**'
    : '**Status Report — Standing By**';
  const markdown = [
    header,
    ...lines.map((l) => `- **${l.label}:** ${l.value}`),
    '',
    'Foreground only · kept on this device.',
  ].join('\n');

  const firstLine = snapshot.lockdownActive
    ? 'Systems are paused for safety right now.'
    : snapshot.online
      ? `You are online${snapshot.connectionType !== 'unavailable' ? ` on ${snapshot.connectionType}` : ''}, using ${snapshot.activeModel}.`
      : `You are offline, running on this device with ${snapshot.activeModel}.`;
  const secondLine = snapshot.recentFallbackNote
    ? snapshot.recentFallbackNote
    : snapshot.battery !== 'unavailable'
      ? `Battery is at ${snapshot.battery} and safety checks are clear.`
      : 'Safety checks are clear with no backup switches.';

  const spokenParts = [firstLine, secondLine];

  return {
    lines,
    markdown,
    spoken: spokenParts.slice(0, maxSentences).join(' '),
  };
}

/**
 * Produces a strictly redacted 1-line summary only if Privacy Ceiling permits online context.
 * Returns null in local-only mode so hardware snapshots stay on-device by default.
 */
export function formatRedactedStatusForCloud(
  snapshot: OrbitStatusSnapshot,
  privacyCeiling?: PrivacyCeiling
): string | null {
  if (!privacyCeiling || privacyCeiling.routeLock === 'local-only') return null;
  if (!snapshot.online) return null;
  // Redacts raw identifiers, connection details, and battery stats unless needed
  return `Status: online, mode=${snapshot.routeLock}, fallback=${snapshot.recentFallbackNote ? 'recent' : 'none'}.`;
}
