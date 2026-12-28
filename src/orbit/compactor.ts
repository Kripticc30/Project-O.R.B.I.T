import type { BrevityBudget, MemoryHook, PrivacyCeiling } from './types';
import type { OrbitTaskIntent } from './taskRouter';

export interface CompactionTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompactHistoryParams {
  history: CompactionTurn[];
  enabled?: boolean;
  keepRecentTurns?: number;
  maxSummaryChars?: number;
  brevityBudget?: BrevityBudget;
  taskIntent?: OrbitTaskIntent;
  isCloudTarget?: boolean;
  privacyCeiling?: PrivacyCeiling;
  pinnedMemories?: MemoryHook[];
}

export interface CompactHistoryResult {
  compacted: boolean;
  recentHistory: CompactionTurn[];
  summaryRule: string | null;
  summaryText: string;
  compactedTurnCount: number;
  savedCharsEstimate: number;
  redactedCategories: Array<'clipboard' | 'location' | 'file' | 'secret'>;
}

const SECRET_OR_TOKEN_RE = /\b(AIza[0-9A-Za-z_-]{16,}|sk-[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{16,}|bearer\s+[0-9A-Za-z._-]{16,})\b/gi;
const CLIPBOARD_MARKER_RE = /(?:clipboard|copied text)\s*[:=-]\s*[^\n.;]{6,}/gi;
const LOCATION_COORD_RE = /\b-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/g;
const AT_FILE_RE = /@[A-Za-z0-9_./-]+/g;

function sanitizeForPrivacy(
  text: string,
  isCloudTarget: boolean,
  privacyCeiling: PrivacyCeiling | undefined,
  redacted: Set<'clipboard' | 'location' | 'file' | 'secret'>
): string {
  let out = text.replace(/```[\s\S]*?```/g, '[code snippet]');

  if (SECRET_OR_TOKEN_RE.test(out)) {
    redacted.add('secret');
    out = out.replace(SECRET_OR_TOKEN_RE, '[redacted-key]');
  }
  SECRET_OR_TOKEN_RE.lastIndex = 0;

  if (isCloudTarget && privacyCeiling) {
    if (!privacyCeiling.allowClipboardToCloud && CLIPBOARD_MARKER_RE.test(out)) {
      redacted.add('clipboard');
      out = out.replace(CLIPBOARD_MARKER_RE, '[clipboard omitted]');
    }
    CLIPBOARD_MARKER_RE.lastIndex = 0;

    if (!privacyCeiling.allowLocationToCloud && LOCATION_COORD_RE.test(out)) {
      redacted.add('location');
      out = out.replace(LOCATION_COORD_RE, '[location omitted]');
    }
    LOCATION_COORD_RE.lastIndex = 0;

    if (!privacyCeiling.allowFileIndexToCloud && AT_FILE_RE.test(out)) {
      redacted.add('file');
      out = out.replace(AT_FILE_RE, '[file omitted]');
    }
    AT_FILE_RE.lastIndex = 0;
  }

  return out.replace(/\s+/g, ' ').trim();
}

function summarizeSingleTurn(
  turn: CompactionTurn,
  maxLineChars: number,
  taskIntent: OrbitTaskIntent | undefined,
  isCloudTarget: boolean,
  privacyCeiling: PrivacyCeiling | undefined,
  redacted: Set<'clipboard' | 'location' | 'file' | 'secret'>
): string {
  const clean = sanitizeForPrivacy(turn.content, isCloudTarget, privacyCeiling, redacted);
  if (!clean) return '';

  // Bias toward error/file lines for debugging or decision lines for planning
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  let picked = sentences[0] ?? clean;
  if (taskIntent === 'code-debug') {
    const bugSentence = sentences.find((s) => /\b(error|bug|fail|crash|exception|fix|patch|line|typeerror)\b/i.test(s));
    if (bugSentence) picked = bugSentence;
  } else if (taskIntent === 'deep-reasoning') {
    const planSentence = sentences.find((s) => /\b(decide|decision|plan|because|trade-?off|option|should|edge case)\b/i.test(s));
    if (planSentence) picked = planSentence;
  }

  const clipped = picked.length > maxLineChars ? `${picked.slice(0, maxLineChars - 1).trim()}…` : picked;
  return `- ${turn.role === 'user' ? 'User' : 'O.R.B.I.T.'}: ${clipped}`;
}

/**
 * Lightweight, zero-cost, non-blocking conversation compactor.
 * Compresses older turns into concise bullets while honoring brevityBudget, taskIntent,
 * privacyCeiling, and keeping pinned cross-chat memories intact.
 */
export function compactConversationHistory(params: CompactHistoryParams): CompactHistoryResult {
  const keepRecent = Math.max(2, Math.min(10, params.keepRecentTurns ?? 6));
  const enabled = params.enabled !== false;
  if (!enabled || params.history.length <= keepRecent) {
    return {
      compacted: false,
      recentHistory: params.history,
      summaryRule: null,
      summaryText: '',
      compactedTurnCount: 0,
      savedCharsEstimate: 0,
      redactedCategories: [],
    };
  }

  const isCloudTarget = Boolean(params.isCloudTarget);
  const redacted = new Set<'clipboard' | 'location' | 'file' | 'secret'>();
  const olderTurns = params.history.slice(0, params.history.length - keepRecent);
  const recentHistory = params.history.slice(params.history.length - keepRecent);

  const originalOlderChars = olderTurns.reduce((sum, t) => sum + t.content.length, 0);
  const concise = Boolean(params.brevityBudget?.conciseOnly);
  const tokenFactor = params.brevityBudget?.maxTokens
    ? Math.max(0.5, Math.min(1.2, params.brevityBudget.maxTokens / 512))
    : 1;
  const maxTotalChars = Math.round(
    (params.maxSummaryChars ?? (concise ? 420 : 680)) * tokenFactor
  );
  const maxLineChars = concise ? 78 : 110;

  const bullets: string[] = [];

  // Always preserve pinned cross-chat memories that pass privacyCeiling
  const pinnedAllowed = (params.pinnedMemories ?? []).filter((m) => {
    if (!m.enabled || !m.pinned) return false;
    if (!isCloudTarget || !params.privacyCeiling) return true;
    if (m.sensitivity === 'clipboard' && !params.privacyCeiling.allowClipboardToCloud) {
      redacted.add('clipboard');
      return false;
    }
    if (m.sensitivity === 'location' && !params.privacyCeiling.allowLocationToCloud) {
      redacted.add('location');
      return false;
    }
    if (m.sensitivity === 'file' && !params.privacyCeiling.allowFileIndexToCloud) {
      redacted.add('file');
      return false;
    }
    return true;
  });

  for (const pin of pinnedAllowed.slice(0, 3)) {
    const cleanPin = sanitizeForPrivacy(pin.content, isCloudTarget, params.privacyCeiling, redacted);
    if (cleanPin) {
      bullets.push(`- Pinned (${pin.label}): ${cleanPin.slice(0, maxLineChars)}`);
    }
  }

  let runningLen = bullets.join('\n').length;
  // Prefer most recent older turns if summary hits budget
  const turnBullets: string[] = [];
  for (let i = olderTurns.length - 1; i >= 0; i -= 1) {
    const line = summarizeSingleTurn(
      olderTurns[i],
      maxLineChars,
      params.taskIntent,
      isCloudTarget,
      params.privacyCeiling,
      redacted
    );
    if (!line) continue;
    if (runningLen + line.length + 1 > maxTotalChars && turnBullets.length > 0) break;
    turnBullets.unshift(line);
    runningLen += line.length + 1;
  }

  const allBullets = [...bullets, ...turnBullets];
  if (allBullets.length === 0) {
    return {
      compacted: false,
      recentHistory,
      summaryRule: null,
      summaryText: '',
      compactedTurnCount: 0,
      savedCharsEstimate: 0,
      redactedCategories: Array.from(redacted),
    };
  }

  const summaryText = allBullets.join('\n');
  const savedCharsEstimate = Math.max(0, originalOlderChars - summaryText.length);
  const summaryRule = `Earlier chat summary (${olderTurns.length} older turns compacted${
    params.taskIntent ? ` for ${params.taskIntent}` : ''
  }):\n${summaryText}`;

  return {
    compacted: true,
    recentHistory,
    summaryRule,
    summaryText,
    compactedTurnCount: olderTurns.length,
    savedCharsEstimate,
    redactedCategories: Array.from(redacted),
  };
}
