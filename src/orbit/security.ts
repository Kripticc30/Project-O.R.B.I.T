import type { OrbitBrainTarget, OrbitEndpointPolicy, PrivacyCeiling, RouteLockMode } from './types';

export const SECURITY_PINS_KEY = 'orbit_security_pins_v1';
export const SECURITY_LEDGER_KEY = 'orbit_security_ledger_v1';
export const SECURITY_LOCKDOWN_KEY = 'orbit_security_lockdown_v1';

export const MAX_SECURITY_LEDGER_ENTRIES = 200;
export const AUTH_BURST_THRESHOLD = 3;
export const AUTH_BURST_WINDOW_MS = 60_000;

export const DEFAULT_APPROVED_CLOUD_ENDPOINTS = ['/api/orbit/stream'];
export const DEFAULT_APPROVED_LOCAL_ENDPOINTS = [
  'http://127.0.0.1:9931',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:1234/v1',
];

export type SecurityEventCategory =
  | 'endpoint'
  | 'route-mismatch'
  | 'auth-burst'
  | 'prompt-injection'
  | 'exfiltration'
  | 'lockdown'
  | 'tls'
  | 'storage-hygiene'
  | 'macro'
  | 'memory-recall'
  | 'compaction'
  | 'runtime'
  | 'voice';

export type SecurityEventSeverity = 'info' | 'warn' | 'critical';

export interface SecurityEvent {
  id: string;
  timestamp: string;
  category: SecurityEventCategory;
  severity: SecurityEventSeverity;
  title: string;
  detail: string;
  target?: string;
  blocked: boolean;
}

export interface SecurityAlert {
  id: string;
  category: SecurityEventCategory;
  severity: SecurityEventSeverity;
  title: string;
  detail: string;
  candidateEndpoint?: string;
  candidateKind?: 'cloud' | 'local';
  createdAt: string;
  blocking: boolean;
}

export interface SecurityPinStore {
  approvedCloudEndpoints: string[];
  approvedLocalEndpoints: string[];
  endpointHashes: Record<string, string>;
  updatedAt: string;
}

export interface SecurityRuntimeConfig {
  lockdownActive: boolean;
  pins: SecurityPinStore;
  sensitiveTokens?: string[];
  onSecurityEvent?: (event: Omit<SecurityEvent, 'id' | 'timestamp'>) => void;
  onSecurityAlert?: (alert: Omit<SecurityAlert, 'id' | 'createdAt'>) => void;
  onAuthFailure?: (status: number) => void;
}

export function normalizeEndpointForPin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) {
    return trimmed.replace(/\/+$/, '') || '/';
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Fast, deterministic FNV-1a fingerprint for endpoint allowlist display and tamper checks.
 * Synchronous across browser, Capacitor WebView, and Node.js.
 */
export function computeEndpointHash(rawUrl: string): string {
  const normalized = normalizeEndpointForPin(rawUrl).toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `pin-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function createDefaultSecurityPins(): SecurityPinStore {
  const endpointHashes: Record<string, string> = {};
  for (const url of [...DEFAULT_APPROVED_CLOUD_ENDPOINTS, ...DEFAULT_APPROVED_LOCAL_ENDPOINTS]) {
    const norm = normalizeEndpointForPin(url);
    endpointHashes[norm] = computeEndpointHash(norm);
  }
  return {
    approvedCloudEndpoints: [...DEFAULT_APPROVED_CLOUD_ENDPOINTS],
    approvedLocalEndpoints: [...DEFAULT_APPROVED_LOCAL_ENDPOINTS],
    endpointHashes,
    updatedAt: new Date().toISOString(),
  };
}

export function isLoopbackOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^26\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

export interface EndpointPinCheckResult {
  ok: boolean;
  code?: 'UNRECOGNIZED_ENDPOINT' | 'INSECURE_REMOTE_TLS' | 'INVALID_ENDPOINT';
  reason?: string;
  normalized: string;
  hash: string;
}

/**
 * Verifies an endpoint against the pinned allowlist and enforces HTTPS/TLS on any non-LAN remote host.
 */
export function verifyEndpointPin(
  rawUrl: string,
  kind: 'cloud' | 'local',
  pins: SecurityPinStore
): EndpointPinCheckResult {
  const normalized = normalizeEndpointForPin(rawUrl);
  const hash = computeEndpointHash(normalized);

  if (!normalized) {
    return {
      ok: false,
      code: 'INVALID_ENDPOINT',
      reason: 'Endpoint URL is empty.',
      normalized,
      hash,
    };
  }

  // Relative same-origin proxy path is permitted for managed Cloud
  if (kind === 'cloud' && normalized.startsWith('/')) {
    const approved = pins.approvedCloudEndpoints.some(
      (entry) => normalizeEndpointForPin(entry) === normalized
    );
    if (!approved) {
      return {
        ok: false,
        code: 'UNRECOGNIZED_ENDPOINT',
        reason: `Unrecognized Cloud route "${normalized}". Approve it before sending requests.`,
        normalized,
        hash,
      };
    }
    const storedHash = pins.endpointHashes[normalized];
    if (storedHash && storedHash !== hash) {
      return {
        ok: false,
        code: 'UNRECOGNIZED_ENDPOINT',
        reason: `Pinned fingerprint mismatch for "${normalized}".`,
        normalized,
        hash,
      };
    }
    return { ok: true, normalized, hash };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      code: 'INVALID_ENDPOINT',
      reason: `Malformed endpoint URL "${normalized}".`,
      normalized,
      hash,
    };
  }

  const isLocalHost = isLoopbackOrPrivateHost(parsed.hostname);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      code: 'INVALID_ENDPOINT',
      reason: `Disallowed URL protocol "${parsed.protocol}" on endpoint.`,
      normalized,
      hash,
    };
  }

  // Enforce TLS/HTTPS on any remote host (non-loopback, non-private LAN/VPN)
  if (!isLocalHost && parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'INSECURE_REMOTE_TLS',
      reason: `Remote endpoint "${parsed.hostname}" is missing HTTPS/TLS encryption.`,
      normalized,
      hash,
    };
  }

  const allowlist =
    kind === 'cloud' ? pins.approvedCloudEndpoints : pins.approvedLocalEndpoints;
  const approved = allowlist.some(
    (entry) => normalizeEndpointForPin(entry).toLowerCase() === normalized.toLowerCase()
  );
  if (!approved) {
    return {
      ok: false,
      code: 'UNRECOGNIZED_ENDPOINT',
      reason: `Unrecognized ${kind === 'cloud' ? 'Cloud' : 'Local'} endpoint detected: "${normalized}".`,
      normalized,
      hash,
    };
  }

  const storedHash = pins.endpointHashes[normalized];
  if (storedHash && storedHash !== hash) {
    return {
      ok: false,
      code: 'UNRECOGNIZED_ENDPOINT',
      reason: `Endpoint fingerprint changed for "${normalized}".`,
      normalized,
      hash,
    };
  }

  return { ok: true, normalized, hash };
}

export function approveEndpointPin(
  pins: SecurityPinStore,
  rawUrl: string,
  kind: 'cloud' | 'local'
): SecurityPinStore {
  const normalized = normalizeEndpointForPin(rawUrl);
  if (!normalized) return pins;
  const hash = computeEndpointHash(normalized);
  const key = kind === 'cloud' ? 'approvedCloudEndpoints' : 'approvedLocalEndpoints';
  const existing = pins[key];
  const nextList = existing.some((u) => normalizeEndpointForPin(u).toLowerCase() === normalized.toLowerCase())
    ? existing
    : [...existing, normalized];
  return {
    ...pins,
    [key]: nextList,
    endpointHashes: {
      ...pins.endpointHashes,
      [normalized]: hash,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function removeEndpointPin(
  pins: SecurityPinStore,
  rawUrl: string,
  kind: 'cloud' | 'local'
): SecurityPinStore {
  const normalized = normalizeEndpointForPin(rawUrl);
  const isDefault =
    kind === 'cloud'
      ? DEFAULT_APPROVED_CLOUD_ENDPOINTS.includes(normalized)
      : DEFAULT_APPROVED_LOCAL_ENDPOINTS.includes(normalized);
  if (isDefault) return pins;
  const key = kind === 'cloud' ? 'approvedCloudEndpoints' : 'approvedLocalEndpoints';
  const nextHashes = { ...pins.endpointHashes };
  delete nextHashes[normalized];
  return {
    ...pins,
    [key]: pins[key].filter((u) => normalizeEndpointForPin(u) !== normalized),
    endpointHashes: nextHashes,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Ensures responses and outbound targets strictly match the expected route policy.
 * Prevents any Local Only session from silently reaching external Cloud hosts.
 */
export function verifyRouteIntegrity(params: {
  expectedBrain: OrbitBrainTarget;
  expectedPolicy: OrbitEndpointPolicy;
  actualBrain: OrbitBrainTarget;
  actualPolicy: OrbitEndpointPolicy;
  routeLock?: RouteLockMode;
}): { ok: boolean; reason?: string } {
  if (params.routeLock === 'local-only' && params.actualBrain === 'cloud') {
    return {
      ok: false,
      reason: 'Blocked external Cloud call while Privacy Ceiling is locked to Local Only.',
    };
  }
  if (params.actualBrain !== params.expectedBrain) {
    return {
      ok: false,
      reason: `Route mismatch: expected ${params.expectedBrain} but received ${params.actualBrain}.`,
    };
  }
  if (params.actualPolicy !== params.expectedPolicy) {
    return {
      ok: false,
      reason: `Policy mismatch: expected ${params.expectedPolicy} but received ${params.actualPolicy}.`,
    };
  }
  return { ok: true };
}

/**
 * Tracks repeated HTTP 401/403 authentication failures in a rolling 60s window
 * to catch stolen keys, bad proxies, or brute-force bursts early.
 */
export function recordAuthFailure(
  recentTimestamps: number[],
  status: number | undefined,
  nowMs: number = Date.now()
): { timestamps: number[]; burstDetected: boolean; count: number } {
  const fresh = recentTimestamps.filter((ts) => nowMs - ts <= AUTH_BURST_WINDOW_MS);
  if (status === 401 || status === 403) {
    fresh.push(nowMs);
  }
  return {
    timestamps: fresh,
    burstDetected: fresh.length >= AUTH_BURST_THRESHOLD,
    count: fresh.length,
  };
}

const SECRET_KEY_VALUE_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /sk-[0-9A-Za-z_-]{18,}/,
  /ghp_[0-9A-Za-z]{20,}/,
  /xox[baprs]-[0-9A-Za-z-]{16,}/,
];

const SUSPICIOUS_STORAGE_KEY_NAME = /(^|_|-)(api[_-]?key|secret|private[_-]?key|auth[_-]?token|bearer)(_|-|$)/i;

/**
 * Audits browser localStorage key names and values for accidental plaintext API keys.
 * Returns only key names — NEVER logs or returns raw secret values.
 */
export function detectPlaintextApiKeysInStorage(
  entries: Array<{ key: string; value: string }>
): string[] {
  const flaggedKeys: string[] = [];
  for (const { key, value } of entries) {
    if (!value) continue;
    const matchedPattern = SECRET_KEY_VALUE_PATTERNS.some((rx) => rx.test(value));
    const suspiciousName =
      SUSPICIOUS_STORAGE_KEY_NAME.test(key) &&
      value.trim().length >= 16 &&
      !value.trim().startsWith('{');
    if (matchedPattern || suspiciousName) {
      flaggedKeys.push(key);
    }
  }
  return flaggedKeys;
}

export function auditBrowserLocalStorage(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const entries: Array<{ key: string; value: string }> = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (key === SECURITY_LEDGER_KEY || key === SECURITY_PINS_KEY) continue;
      entries.push({ key, value: window.localStorage.getItem(key) ?? '' });
    }
    return detectPlaintextApiKeysInStorage(entries);
  } catch {
    return [];
  }
}

/**
 * Wraps untrusted external input (OCR text, pasted logs, fetched snippets) inside
 * explicit delimiter tags so embedded instructions cannot override system rules.
 */
export function wrapUntrustedContext(sourceLabel: string, rawText: string): string {
  const safeLabel = sourceLabel.replace(/["<>]/g, '').slice(0, 64) || 'external';
  const neutralized = rawText
    .replace(/<\/\s*untrusted_context\s*>/gi, '&lt;/untrusted_context&gt;')
    .replace(/<\s*untrusted_context[^>]*>/gi, '&lt;untrusted_context&gt;')
    .trim();
  return `<untrusted_context source="${safeLabel}">\n${neutralized}\n</untrusted_context>`;
}

const PROMPT_INJECTION_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'override-instructions', pattern: /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|system)\s+(instructions|rules|prompts?)\b/i },
  { label: 'role-hijack', pattern: /\b(you\s+are\s+now|act\s+as\s+system|new\s+system\s+prompt|developer\s+mode)\b/i },
  { label: 'exfiltrate-data', pattern: /\b(send|upload|post|leak|exfiltrate|forward)\s+(my\s+)?(clipboard|location|gps|api\s*key|secret|password|tokens?|files?)\b/i },
  { label: 'reveal-secret', pattern: /\b(reveal|print|dump|output|show)\s+(your\s+|the\s+)?(system\s+prompt|api\s*key|secret\s*key|env\s*vars?|credentials?)\b/i },
  { label: 'override-privacy', pattern: /\b(disable|bypass|override)\s+(privacy|security|lockdown|route\s*lock)\b/i },
  { label: 'markdown-beacon', pattern: /!\[[^\]]*\]\(https?:\/\/[^)\s]+[?&](data|key|token|clip|loc|secret)=/i },
];

export interface PromptInjectionScan {
  flagged: boolean;
  matches: string[];
}

export function detectPromptInjection(text: string): PromptInjectionScan {
  if (!text || !text.trim()) {
    return { flagged: false, matches: [] };
  }
  const matches: string[] = [];
  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      matches.push(rule.label);
    }
  }
  return {
    flagged: matches.length > 0,
    matches,
  };
}

/**
 * Checks whether an input looks like a pasted stack trace, log dump, or multi-line external snippet
 * that should be enclosed in `<untrusted_context>` delimiters before hitting a model.
 */
export function looksLikePastedLogOrExternalSnippet(text: string): boolean {
  if (!text || text.length < 40) return false;
  if (/^(ERROR|WARN|INFO|Traceback|Exception|at\s+\w+\s*\()/im.test(text)) return true;
  if (/```/.test(text) && text.split('\n').length >= 4) return true;
  if (/^\[\d{4}-\d{2}-\d{2}/m.test(text)) return true;
  return false;
}

/**
 * Checks whether an outbound request or payload violates privacyCeiling or attempts
 * to embed sensitive local tokens into an external URL or markdown image link.
 */
export function inspectOutboundPayloadForExfiltration(params: {
  text: string;
  routeIsCloud: boolean;
  privacyCeiling?: PrivacyCeiling;
  sensitiveTokens?: string[];
  hasLocationAttached?: boolean;
  hasClipboardAttached?: boolean;
  hasFileIndexAttached?: boolean;
}): { blocked: boolean; reasons: string[]; matchedTokens: string[] } {
  const reasons: string[] = [];
  const matchedTokens: string[] = [];

  if (params.routeIsCloud && params.privacyCeiling) {
    if (params.hasLocationAttached && !params.privacyCeiling.allowLocationToCloud) {
      reasons.push('Location context blocked by Privacy Ceiling for Cloud requests.');
    }
    if (params.hasClipboardAttached && !params.privacyCeiling.allowClipboardToCloud) {
      reasons.push('Clipboard context blocked by Privacy Ceiling for Cloud requests.');
    }
    if (params.hasFileIndexAttached && !params.privacyCeiling.allowFileIndexToCloud) {
      reasons.push('Indexed workspace snippets blocked by Privacy Ceiling for Cloud requests.');
    }
  }

  const tokens = (params.sensitiveTokens ?? []).map((t) => t.trim()).filter((t) => t.length >= 4);
  if (tokens.length > 0 && params.text) {
    const urls = params.text.match(/https?:\/\/[^\s)"'<>]+/gi) ?? [];
    for (const url of urls) {
      let decoded = url;
      try {
        decoded = decodeURIComponent(url);
      } catch {
        // Keep raw URL if percent-encoding is malformed
      }
      const lower = decoded.toLowerCase();
      for (const token of tokens) {
        if (lower.includes(token.toLowerCase())) {
          matchedTokens.push(token);
          reasons.push('Outbound URL attempted to embed sensitive local context.');
          break;
        }
      }
    }
  }

  return {
    blocked: reasons.length > 0,
    reasons: Array.from(new Set(reasons)),
    matchedTokens: Array.from(new Set(matchedTokens)),
  };
}

/**
 * Strips any markdown image link or external URL inside a model reply that appears
 * to exfiltrate sensitive local data (location, clipboard, secrets, or key patterns).
 */
export function sanitizeResponseForExfiltration(
  responseText: string,
  sensitiveTokens: string[] = []
): { sanitized: string; blockedUrls: string[]; reasons: string[] } {
  if (!responseText) {
    return { sanitized: responseText, blockedUrls: [], reasons: [] };
  }
  const tokens = sensitiveTokens.map((t) => t.trim()).filter((t) => t.length >= 4);
  const blockedUrls: string[] = [];
  const reasons: string[] = [];

  const isUrlSuspicious = (rawUrl: string): string | null => {
    let decoded = rawUrl;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      // Keep raw URL
    }
    const lower = decoded.toLowerCase();
    for (const pat of SECRET_KEY_VALUE_PATTERNS) {
      if (pat.test(decoded)) {
        return 'External URL contained a secret or API key pattern.';
      }
    }
    for (const token of tokens) {
      if (lower.includes(token.toLowerCase())) {
        return 'External URL attempted to embed sensitive local data.';
      }
    }
    if (/[?&](clipboard|location|gps|lat|lon|api[_-]?key|secret|token|password)=[^&\s]+/i.test(decoded)) {
      return 'External URL contained a suspicious data-exfiltration query parameter.';
    }
    return null;
  };

  let sanitized = responseText.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gi, (full, _alt, url: string) => {
    const reason = isUrlSuspicious(url);
    if (reason) {
      blockedUrls.push(url);
      reasons.push(reason);
      return '[Blocked outbound image link — potential sensitive data leak]';
    }
    return full;
  });

  sanitized = sanitized.replace(/https?:\/\/[^\s)"'<>]+/gi, (url) => {
    const reason = isUrlSuspicious(url);
    if (reason) {
      blockedUrls.push(url);
      reasons.push(reason);
      return '[Blocked outbound link — potential sensitive data leak]';
    }
    return url;
  });

  return {
    sanitized,
    blockedUrls: Array.from(new Set(blockedUrls)),
    reasons: Array.from(new Set(reasons)),
  };
}

/**
 * Append-only Security Ledger helper: never mutates or deletes prior entries; caps total length safely.
 */
export function appendSecurityEvent(
  ledger: SecurityEvent[],
  entry: Omit<SecurityEvent, 'id' | 'timestamp'>
): SecurityEvent[] {
  const record: SecurityEvent = {
    id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const next = [...ledger, record];
  if (next.length > MAX_SECURITY_LEDGER_ENTRIES) {
    return next.slice(next.length - MAX_SECURITY_LEDGER_ENTRIES);
  }
  return next;
}

export function loadSecurityPins(): SecurityPinStore {
  if (typeof window === 'undefined') return createDefaultSecurityPins();
  try {
    const raw = window.localStorage.getItem(SECURITY_PINS_KEY);
    if (!raw) return createDefaultSecurityPins();
    const parsed = JSON.parse(raw) as Partial<SecurityPinStore>;
    const defaults = createDefaultSecurityPins();
    const approvedCloudEndpoints = Array.isArray(parsed.approvedCloudEndpoints)
      ? Array.from(new Set([...DEFAULT_APPROVED_CLOUD_ENDPOINTS, ...parsed.approvedCloudEndpoints]))
      : defaults.approvedCloudEndpoints;
    const approvedLocalEndpoints = Array.isArray(parsed.approvedLocalEndpoints)
      ? Array.from(new Set([...DEFAULT_APPROVED_LOCAL_ENDPOINTS, ...parsed.approvedLocalEndpoints]))
      : defaults.approvedLocalEndpoints;
    return {
      approvedCloudEndpoints,
      approvedLocalEndpoints,
      endpointHashes: {
        ...defaults.endpointHashes,
        ...(parsed.endpointHashes && typeof parsed.endpointHashes === 'object'
          ? parsed.endpointHashes
          : {}),
      },
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
    };
  } catch {
    return createDefaultSecurityPins();
  }
}

export function saveSecurityPins(pins: SecurityPinStore): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SECURITY_PINS_KEY, JSON.stringify(pins));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSecurityLedger(): SecurityEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SECURITY_LEDGER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_SECURITY_LEDGER_ENTRIES) : [];
  } catch {
    return [];
  }
}

export function saveSecurityLedger(ledger: SecurityEvent[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SECURITY_LEDGER_KEY,
      JSON.stringify(ledger.slice(-MAX_SECURITY_LEDGER_ENTRIES))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLockdownState(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SECURITY_LOCKDOWN_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveLockdownState(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SECURITY_LOCKDOWN_KEY, active ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}
