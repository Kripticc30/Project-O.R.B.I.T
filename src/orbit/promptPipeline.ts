import type { OrbitBrainTarget, OrbitContextTraceItem, OrbitReplyLanguage } from './types';
import type { OrbitTaskIntent } from './taskRouter';

export interface ReplyLanguageOption {
  value: OrbitReplyLanguage;
  label: string;
}

export const REPLY_LANGUAGE_OPTIONS: readonly ReplyLanguageOption[] = [
  { value: 'auto', label: 'Auto (Match my message)' },
  { value: 'en-PH', label: 'English (Philippines)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'tl', label: 'Tagalog / Filipino' },
  { value: 'es', label: 'Spanish' },
  { value: 'ja', label: 'Japanese' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ko', label: 'Korean' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
] as const;

export interface DetectedLanguage {
  code: string;
  label: string;
  isNonEnglish: boolean;
  confidence: number;
}

export interface ResolvedReplyLanguage extends DetectedLanguage {
  source: 'user-setting' | 'prompt' | 'session' | 'default';
}

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  'en-PH': 'English (Philippines)',
  'en-US': 'English (US)',
  tl: 'Tagalog / Filipino',
  es: 'Spanish',
  ja: 'Japanese',
  zh: 'Chinese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
};

const TAGALOG_MARKERS_RE =
  /\b(ano|paano|bakit|saan|kailan|sino|salamat|hindi|pwede|puwede|meron|mayroon|wala|naman|talaga|lang|po|opo|yung|iyan|iyon|ito|natin|namin|kami|tayo|kayo|sila|mali|ayusin|tulong|paki|pakisuri|gumagana|ayaw|maganda|kumusta|kamusta)\b/gi;
const SPANISH_MARKERS_RE =
  /\b(hola|gracias|por favor|cómo|como|qué|que|dónde|donde|cuándo|cuando|porque|puedes|ayuda|error|archivo|código|codigo|solución|solucion|quiero|necesito|para|con|pero|está|esta|tengo)\b/gi;
const FRENCH_MARKERS_RE =
  /\b(bonjour|merci|comment|pourquoi|où|quand|pouvez|besoin|avec|mais|dans|pour|fichier|erreur|corriger|s'il vous plaît|explique|est-ce)\b/gi;
const GERMAN_MARKERS_RE =
  /\b(hallo|danke|bitte|wie|warum|wann|kannst|hilfe|datei|fehler|nicht|und|aber|oder|warum|erkläre|lösung)\b/gi;

function stripCodeBlocks(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[\w./-]+/g, ' ');
}

function countMatches(text: string, re: RegExp): number {
  const hits = text.match(re);
  return hits ? hits.length : 0;
}

/**
 * Lightweight, zero-network language detector that ignores code blocks, inline code,
 * URLs, and @file tokens so technical English code never confuses user language detection.
 */
export function detectPromptLanguage(input: string): DetectedLanguage {
  const prose = stripCodeBlocks(input).trim();
  if (!prose) {
    return { code: 'en', label: LANGUAGE_LABELS.en, isNonEnglish: false, confidence: 0.4 };
  }

  // Script-first detection (highest precision)
  if (/[\u3040-\u30ff]/.test(prose)) {
    return { code: 'ja', label: LANGUAGE_LABELS.ja, isNonEnglish: true, confidence: 0.96 };
  }
  if (/[\uac00-\ud7af]/.test(prose)) {
    return { code: 'ko', label: LANGUAGE_LABELS.ko, isNonEnglish: true, confidence: 0.96 };
  }
  if (/[\u4e00-\u9fff]/.test(prose)) {
    return { code: 'zh', label: LANGUAGE_LABELS.zh, isNonEnglish: true, confidence: 0.9 };
  }

  // Lexical & diacritic detection for Latin-script languages
  const tlCount = countMatches(prose, TAGALOG_MARKERS_RE);
  const esCount = countMatches(prose, SPANISH_MARKERS_RE) + (/[¿¡ñ]/i.test(prose) ? 2 : 0);
  const frCount = countMatches(prose, FRENCH_MARKERS_RE) + (/[çœ]/i.test(prose) ? 2 : 0);
  const deCount = countMatches(prose, GERMAN_MARKERS_RE) + (/[ßäöü]/i.test(prose) ? 2 : 0);

  const ranked: Array<{ code: string; score: number }> = [
    { code: 'tl', score: tlCount },
    { code: 'es', score: esCount },
    { code: 'fr', score: frCount },
    { code: 'de', score: deCount },
  ].sort((a, b) => b.score - a.score);

  const top = ranked[0];
  if (top.score >= 2) {
    return {
      code: top.code,
      label: LANGUAGE_LABELS[top.code] ?? top.code,
      isNonEnglish: true,
      confidence: Math.min(0.95, 0.65 + top.score * 0.08),
    };
  }

  return { code: 'en', label: LANGUAGE_LABELS.en, isNonEnglish: false, confidence: 0.8 };
}

export function resolveReplyLanguage(params: {
  preference?: OrbitReplyLanguage;
  promptText: string;
  sessionLanguage?: string | null;
  defaultLocale?: string;
}): ResolvedReplyLanguage {
  const pref = params.preference ?? 'auto';
  if (pref !== 'auto') {
    const isNonEnglish = !pref.startsWith('en');
    return {
      code: pref,
      label: LANGUAGE_LABELS[pref] ?? pref,
      isNonEnglish,
      confidence: 1,
      source: 'user-setting',
    };
  }

  const detected = detectPromptLanguage(params.promptText);
  if (detected.isNonEnglish) {
    return { ...detected, source: 'prompt' };
  }

  if (params.sessionLanguage && !params.sessionLanguage.startsWith('en')) {
    return {
      code: params.sessionLanguage,
      label: LANGUAGE_LABELS[params.sessionLanguage] ?? params.sessionLanguage,
      isNonEnglish: true,
      confidence: 0.75,
      source: 'session',
    };
  }

  const fallbackCode = params.defaultLocale || 'en-PH';
  return {
    code: fallbackCode,
    label: LANGUAGE_LABELS[fallbackCode] ?? 'English',
    isNonEnglish: false,
    confidence: detected.confidence,
    source: 'default',
  };
}

/**
 * Generates concise multilingual prompt instructions while strictly protecting
 * code blocks, commands, identifiers, URLs, and file names from translation.
 */
export function buildMultilingualSystemRule(target: ResolvedReplyLanguage): string {
  const protect =
    'Always keep fenced code blocks, inline code, shell commands, error traces, identifiers, URLs, and file names strictly untranslated.';
  if (target.isNonEnglish) {
    return `Reply naturally in ${target.label}. ${protect}`;
  }
  if (target.code === 'en-PH') {
    return `Reply in clear, natural English (en-PH friendly). ${protect}`;
  }
  return `Reply in clear, natural ${target.label}. ${protect}`;
}

/**
 * Shows a small "Best-effort translation" badge only when running on an offline/local
 * model for non-English replies.
 */
export function shouldShowBestEffortTranslationBadge(params: {
  brain: OrbitBrainTarget;
  isNonEnglish: boolean;
}): boolean {
  return params.brain === 'local' && params.isNonEnglish;
}

/**
 * Decides whether to execute the 2-step Deep Check pass (plan + edge cases -> final answer + verification).
 * Always OFF unless the user explicitly enables `deepCheckEnabled`.
 */
export function shouldRunDeepCheck(params: {
  deepCheckEnabled?: boolean;
  intent: OrbitTaskIntent;
  voiceMode?: boolean;
  input: string;
}): boolean {
  if (!params.deepCheckEnabled || params.voiceMode) return false;
  if (params.intent === 'deep-reasoning' || params.intent === 'code-debug') return true;
  const clean = params.input.trim();
  const wordCount = clean ? clean.split(/\s+/).length : 0;
  return wordCount >= 35 || /```|\b(why|compare|design|debug|fix|prove|edge case|trade-?off|logic|bug)\b/i.test(clean);
}

/**
 * Summarizes @file / snippet grounding notes before solving code or logic problems.
 */
export function extractSnippetGroundingNote(
  input: string,
  contextUsed?: OrbitContextTraceItem[]
): string | null {
  const fileMentions = input.match(/@[A-Za-z0-9_./-]+/g) ?? [];
  const fileSlices = (contextUsed ?? []).filter((item) => item.kind === 'file');
  const uniqueNames = Array.from(
    new Set([
      ...fileMentions.map((m) => m.slice(1)),
      ...fileSlices.map((s) => s.label),
    ])
  ).slice(0, 6);

  if (uniqueNames.length === 0) return null;
  return `Grounded files/snippets: ${uniqueNames.join(', ')}.`;
}

/**
 * Step (a) prompt for Deep Check: concise plan, assumptions, and edge cases before coding/answering.
 */
export function buildDeepCheckPlanPrompt(input: string, groundingNote?: string | null): string {
  const groundingLine = groundingNote
    ? `\n\n${groundingNote} Reference only details actually present in the provided file snippets or prompt.`
    : '';
  return [
    'DEEP CHECK — STEP 1 (PLAN ONLY):',
    'Before giving the final answer, output a concise structured analysis with:',
    '1. Plan (2–4 short bullets)',
    '2. Assumptions & edge cases to watch (2–4 short bullets)',
    'Keep it brief. Do NOT write the final code dump or full answer yet.',
    groundingLine,
    '',
    'User request:',
    input,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

/**
 * Step (b) prompt for Deep Check: concise final answer + brief verification notes.
 */
export function buildDeepCheckFinalPrompt(
  input: string,
  planText: string,
  groundingNote?: string | null
): string {
  const groundingLine = groundingNote ? `\n${groundingNote}\n` : '';
  return [
    'DEEP CHECK — STEP 2 (FINAL ANSWER + VERIFICATION):',
    'Using the plan and edge cases below, give the concise final answer.',
    'End with a short "Verification Notes" section (2–3 bullets checking edge cases/assumptions).',
    'Keep code blocks, commands, and file names strictly exact.',
    groundingLine,
    'Step 1 Plan & Edge Cases:',
    planText.trim(),
    '',
    'Original User Request:',
    input,
  ].join('\n');
}
