import { classifyTaskTag, deriveSessionTitle, generateSmartSessionMeta } from './context';
import type {
  OrbitMessage,
  OrbitSession,
  OrbitSurface,
  OrbitVoiceTransport,
} from './types';

export interface VoiceBufferTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  transport: OrbitVoiceTransport;
  model: string;
  surface: OrbitSurface;
  lang?: string;
  finalized: boolean;
  committed: boolean;
}

export interface VoiceCallBuffer {
  callId: string;
  targetSessionId: string | null;
  surface: OrbitSurface;
  startedAt: string;
  turns: VoiceBufferTurn[];
}

export const PENDING_VOICE_STORAGE_KEY = 'orbit_pending_voice_call_v1';

function makeVoiceTurnId(role: 'user' | 'assistant'): string {
  return `msg-v-${role === 'user' ? 'u' : 'a'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createVoiceCallBuffer(
  targetSessionId: string | null,
  surface: OrbitSurface
): VoiceCallBuffer {
  return {
    callId: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    targetSessionId,
    surface,
    startedAt: new Date().toISOString(),
    turns: [],
  };
}

function tokenizeNormalizedWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Detects when a speech recognizer attempts to overwrite a multi-word spoken phrase
 * with a truncated stem or tiny fragment (e.g. "I'm still programming you" -> "program"),
 * while allowing normal word-by-word incremental finalization ("I'm still" + "programming").
 */
export function isStemOrPrefixClipRegression(
  richExisting: string,
  candidateIncoming: string
): boolean {
  const cleanExisting = richExisting.replace(/\s+/g, ' ').trim();
  const cleanIncoming = candidateIncoming.replace(/\s+/g, ' ').trim();
  if (!cleanExisting || !cleanIncoming) return false;

  const lowerExisting = cleanExisting.toLowerCase();
  const lowerIncoming = cleanIncoming.toLowerCase();
  if (lowerExisting === lowerIncoming) return false;

  // Shorter prefix or suffix of the exact existing phrase (e.g. dropped trailing "you")
  if (
    (lowerExisting.startsWith(lowerIncoming) || lowerExisting.endsWith(lowerIncoming)) &&
    cleanExisting.length > cleanIncoming.length + 4
  ) {
    return true;
  }

  const existingWords = tokenizeNormalizedWords(cleanExisting);
  const incomingWords = tokenizeNormalizedWords(cleanIncoming);
  if (existingWords.length < 2 || incomingWords.length === 0) return false;

  // True stem truncation: incoming single word is a strict prefix of a longer word we already heard
  if (incomingWords.length === 1) {
    const stem = incomingWords[0];
    if (
      stem.length >= 2 &&
      existingWords.some((w) => w.length > stem.length && w.startsWith(stem))
    ) {
      return true;
    }
  }

  // Multi-word phrase collapsing into an unrelated 1-word short fragment when not matching a leading/next exact word
  if (
    existingWords.length >= 3 &&
    incomingWords.length === 1 &&
    cleanExisting.length > cleanIncoming.length + 8 &&
    !existingWords.includes(incomingWords[0])
  ) {
    return true;
  }

  return false;
}

/**
 * Merges incoming partial/interim or cumulative caption text without duplicating
 * overlapping prefixes/suffixes or letting clipped hypotheses erase richer phrases.
 */
export function mergeTranscriptChunk(
  existing: string,
  incoming: string,
  mode: 'append' | 'replace' = 'append'
): string {
  const cleanIncoming = incoming.replace(/\s+/g, ' ').trim();
  const cleanExisting = existing.replace(/\s+/g, ' ').trim();
  if (!cleanIncoming) return cleanExisting;
  if (!cleanExisting) return cleanIncoming;

  if (mode === 'replace') {
    if (isStemOrPrefixClipRegression(cleanExisting, cleanIncoming)) {
      return cleanExisting;
    }
    return cleanIncoming;
  }

  const lowerExisting = cleanExisting.toLowerCase();
  const lowerIncoming = cleanIncoming.toLowerCase();

  // Exact duplicate or incoming already contained at the end
  if (lowerExisting === lowerIncoming || lowerExisting.endsWith(lowerIncoming)) {
    return cleanExisting;
  }
  // Cumulative hypothesis supersedes existing prefix ("check" -> "check the logs")
  if (lowerIncoming.startsWith(lowerExisting)) {
    return cleanIncoming;
  }

  // Guard against appending a late clipped stem of a word we already captured ("programming" -> ignore stray "program")
  const existingWords = cleanExisting.split(' ');
  const incomingWords = cleanIncoming.split(' ');
  if (incomingWords.length === 1 && existingWords.length >= 2) {
    const normCand = tokenizeNormalizedWords(cleanIncoming)[0];
    const normExisting = tokenizeNormalizedWords(cleanExisting);
    if (
      normCand &&
      normCand.length >= 2 &&
      normExisting.some((w) => w.length > normCand.length && w.startsWith(normCand))
    ) {
      return cleanExisting;
    }
  }

  // Word-level suffix/prefix overlap deduplication
  const maxOverlap = Math.min(existingWords.length, incomingWords.length, 8);
  for (let k = maxOverlap; k >= 1; k -= 1) {
    const tail = existingWords.slice(-k).join(' ').toLowerCase();
    const head = incomingWords.slice(0, k).join(' ').toLowerCase();
    if (tail === head) {
      const rest = incomingWords.slice(k).join(' ');
      return rest ? `${cleanExisting} ${rest}` : cleanExisting;
    }
  }

  // Join cleanly (avoid inserting space before punctuation)
  if (/^[,.;:!?'\])]/.test(cleanIncoming)) {
    return `${cleanExisting}${cleanIncoming}`;
  }
  return `${cleanExisting} ${cleanIncoming}`;
}

/**
 * Combines finalized accumulator and live interim hypothesis cleanly for display or flush.
 * Never returns only interim when finalized words are present.
 */
export function combineTranscriptBuffers(finalized: string, interim: string): string {
  const cleanFinal = finalized.replace(/\s+/g, ' ').trim();
  const cleanInterim = interim.replace(/\s+/g, ' ').trim();
  if (!cleanFinal) return cleanInterim;
  if (!cleanInterim) return cleanFinal;
  return mergeTranscriptChunk(cleanFinal, cleanInterim, 'append');
}

export interface SpeechRecognitionBatchResult {
  finalized: string;
  interim: string;
  combined: string;
  hasSpeech: boolean;
  finalChunks: string[];
  interimChunks: string[];
  regressionGuardTriggered: boolean;
  overwrittenFrom?: string;
}

/**
 * Processes a SpeechRecognition onresult batch cleanly against a persistent finalized accumulator.
 * Separates finalized chunks from volatile interim text so leading words are never overwritten
 * by stale closures, cumulative interim updates, or clipped stem overwrites.
 */
export function processSpeechRecognitionResults(
  currentFinalized: string,
  results: ArrayLike<{ isFinal?: boolean } & ArrayLike<{ transcript: string }>>,
  startIdx = 0,
  options?: { previousInterim?: string }
): SpeechRecognitionBatchResult {
  let nextFinalized = currentFinalized.replace(/\s+/g, ' ').trim();
  let nextInterim = '';
  let hasSpeech = false;
  const finalChunks: string[] = [];
  const interimChunks: string[] = [];
  let regressionGuardTriggered = false;
  let overwrittenFrom: string | undefined;
  let richPriorInterim = (options?.previousInterim ?? '').replace(/\s+/g, ' ').trim();

  for (let i = Math.max(0, startIdx); i < results.length; i += 1) {
    const res = results[i];
    const transcript = res?.[0]?.transcript?.trim() ?? '';
    if (!transcript) continue;
    hasSpeech = true;
    if (res.isFinal) {
      finalChunks.push(transcript);
      const interimRefText = (richPriorInterim || nextInterim).replace(/\s+/g, ' ').trim();
      const interimWords = interimRefText ? tokenizeNormalizedWords(interimRefText) : [];
      const incomingWords = tokenizeNormalizedWords(transcript);
      const isTrueStemTruncation =
        incomingWords.length === 1 &&
        incomingWords[0].length >= 2 &&
        interimWords.some((w) => w.length > incomingWords[0].length && w.startsWith(incomingWords[0]));
      const isLastResultInBatch = i === results.length - 1;
      const collapsedMultiWordInterim =
        isLastResultInBatch &&
        interimWords.length >= 3 &&
        incomingWords.length === 1 &&
        !interimWords.includes(incomingWords[0]);

      if (interimRefText && (isTrueStemTruncation || collapsedMultiWordInterim)) {
        regressionGuardTriggered = true;
        overwrittenFrom = transcript;
        nextFinalized = mergeTranscriptChunk(nextFinalized, interimRefText, 'append');
        richPriorInterim = '';
      } else {
        nextFinalized = mergeTranscriptChunk(nextFinalized, transcript, 'append');
      }
    } else {
      interimChunks.push(transcript);
      nextInterim = mergeTranscriptChunk(nextInterim, transcript, 'append');
      if (nextInterim.length >= richPriorInterim.length) {
        richPriorInterim = nextInterim;
      }
    }
  }

  return {
    finalized: nextFinalized,
    interim: nextInterim,
    combined: combineTranscriptBuffers(nextFinalized, nextInterim),
    hasSpeech,
    finalChunks,
    interimChunks,
    regressionGuardTriggered,
    overwrittenFrom,
  };
}

export interface VoiceClippingDetectionInput {
  finalized: string;
  interim: string;
  bestInterim?: string;
  isOfflineOrLocal: boolean;
  errorCode?: string;
  endedEarly?: boolean;
  speechDurationMs?: number;
  regressionGuardTriggered?: boolean;
}

export interface VoiceClippingDetectionResult {
  clipped: boolean;
  reason?: 'stem-overwrite' | 'short-offline-phrase' | 'early-silence-cutoff';
  hint: string | null;
}

/**
 * Surfaces a clear, plain-English hint whenever on-device/offline speech recognition
 * clips short phrases, overwrites longer interims with a single stem, or ends early.
 */
export function detectVoiceClipping(
  input: VoiceClippingDetectionInput
): VoiceClippingDetectionResult {
  if (input.regressionGuardTriggered) {
    return {
      clipped: true,
      reason: 'stem-overwrite',
      hint: 'Speech recognition tried to clip your phrase to a shorter word, so O.R.B.I.T. kept the full words. Try Hold-to-Talk if short phrases still clip.',
    };
  }

  const combined = combineTranscriptBuffers(input.finalized, input.interim);
  const words = tokenizeNormalizedWords(combined);
  const bestWords = tokenizeNormalizedWords(input.bestInterim ?? '');

  if (bestWords.length >= 3 && words.length <= 1) {
    return {
      clipped: true,
      reason: 'stem-overwrite',
      hint: 'On-device speech tried to shorten your sentence. O.R.B.I.T. saved the fuller phrase — Hold-to-Talk keeps noisy rooms from cutting you off.',
    };
  }

  if (input.errorCode === 'no-speech' || input.errorCode === 'aborted') {
    if (input.isOfflineOrLocal) {
      return {
        clipped: true,
        reason: 'early-silence-cutoff',
        hint: 'On-device speech stopped early during a pause. Turn on Hold-to-Talk or Low-Noise Mic in Voice Settings to capture full phrases.',
      };
    }
  }

  if (
    input.isOfflineOrLocal &&
    input.endedEarly &&
    words.length > 0 &&
    words.length <= 2 &&
    (input.speechDurationMs ?? 0) >= 1100
  ) {
    return {
      clipped: true,
      reason: 'short-offline-phrase',
      hint: 'Offline speech recognition clipped a short phrase. Try Hold-to-Talk, raise the grace delay, or speak slightly closer to the mic.',
    };
  }

  return { clipped: false, hint: null };
}

/**
 * Updates or creates the active unfinalized turn for a role inside the shared call buffer.
 * When `finalized` is true, seals the turn so the next utterance starts a fresh turn entry.
 */
export function upsertVoiceBufferTurn(
  buffer: VoiceCallBuffer,
  params: {
    role: 'user' | 'assistant';
    text: string;
    transport: OrbitVoiceTransport;
    model: string;
    surface?: OrbitSurface;
    lang?: string;
    mode?: 'append' | 'replace';
    finalized?: boolean;
  }
): VoiceCallBuffer {
  const cleanText = params.text.replace(/\s+/g, ' ').trim();
  if (!cleanText && !params.finalized) return buffer;

  const lastIdx = buffer.turns.length - 1;
  const lastTurn = lastIdx >= 0 ? buffer.turns[lastIdx] : null;

  // If the current in-flight turn matches role and is not yet finalized, update it in place
  if (lastTurn && lastTurn.role === params.role && !lastTurn.finalized && !lastTurn.committed) {
    const merged = cleanText
      ? mergeTranscriptChunk(lastTurn.content, cleanText, params.mode ?? 'append')
      : lastTurn.content;
    const updatedTurn: VoiceBufferTurn = {
      ...lastTurn,
      content: merged,
      transport: params.transport,
      model: params.model,
      surface: params.surface ?? lastTurn.surface,
      lang: params.lang ?? lastTurn.lang,
      finalized: Boolean(params.finalized),
    };
    const nextTurns = [...buffer.turns];
    nextTurns[lastIdx] = updatedTurn;
    return { ...buffer, turns: nextTurns };
  }

  if (!cleanText) return buffer;

  // Guard against consecutive duplicate finalized turn emission
  if (
    lastTurn &&
    lastTurn.role === params.role &&
    lastTurn.content.trim().toLowerCase() === cleanText.toLowerCase()
  ) {
    if (params.finalized && !lastTurn.finalized) {
      const nextTurns = [...buffer.turns];
      nextTurns[lastIdx] = { ...lastTurn, finalized: true };
      return { ...buffer, turns: nextTurns };
    }
    return buffer;
  }

  const newTurn: VoiceBufferTurn = {
    id: makeVoiceTurnId(params.role),
    role: params.role,
    content: cleanText,
    createdAt: new Date().toISOString(),
    transport: params.transport,
    model: params.model,
    surface: params.surface ?? buffer.surface,
    lang: params.lang,
    finalized: Boolean(params.finalized),
    committed: false,
  };

  return {
    ...buffer,
    turns: [...buffer.turns, newTurn],
  };
}

/**
 * Promotes any pending non-empty in-flight turn to finalized before flushing on endCall / background.
 */
export function finalizeInFlightVoiceTurns(buffer: VoiceCallBuffer): VoiceCallBuffer {
  let changed = false;
  const nextTurns = buffer.turns
    .filter((t) => t.content.trim().length > 0)
    .map((t) => {
      if (!t.finalized) {
        changed = true;
        return { ...t, finalized: true };
      }
      return t;
    });
  if (!changed && nextTurns.length === buffer.turns.length) return buffer;
  return { ...buffer, turns: nextTurns };
}

function isDefaultSessionTitle(title: string | undefined): boolean {
  if (!title) return true;
  const normalized = title.trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === 'new chat' ||
    normalized === 'saved chat' ||
    normalized === 'quick assistant chat' ||
    normalized === 'voice session' ||
    normalized === '[voice prompt]'
  );
}

/**
 * Idempotently flushes all finalized (or optionally all non-empty) voice turns from the shared
 * call buffer into the persisted sessions list, creating a session if starting from blank state
 * and triggering smart 3-5 word auto-titling when the chat still has a default title.
 */
export function flushVoiceBufferToSessions(
  sessions: OrbitSession[],
  buffer: VoiceCallBuffer,
  options?: { includeInFlight?: boolean }
): {
  sessions: OrbitSession[];
  activeSessionId: string | null;
  buffer: VoiceCallBuffer;
  flushedCount: number;
} {
  const prepared = options?.includeInFlight ? finalizeInFlightVoiceTurns(buffer) : buffer;
  const readyTurns = prepared.turns.filter(
    (t) => t.finalized && !t.committed && t.content.trim().length > 0
  );

  if (readyTurns.length === 0) {
    return {
      sessions,
      activeSessionId: prepared.targetSessionId,
      buffer: prepared,
      flushedCount: 0,
    };
  }

  const now = new Date().toISOString();
  const targetId =
    prepared.targetSessionId ?? `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const existing = sessions.find((s) => s.id === targetId) ?? null;
  const existingIds = new Set((existing?.messages ?? []).map((m) => m.id));

  const newOrbitMessages: OrbitMessage[] = [];
  for (const turn of readyTurns) {
    if (existingIds.has(turn.id)) continue;
    const isCloud = turn.transport === 'live-cloud';
    const msg: OrbitMessage = {
      id: turn.id,
      role: turn.role,
      content: turn.content.trim(),
      source: 'voice',
      voiceTransport: turn.transport,
      createdAt: turn.createdAt,
      meta:
        turn.role === 'assistant'
          ? {
              brain: isCloud ? 'cloud' : 'local',
              executionMode: isCloud ? 'cloud' : 'local-text',
              model: turn.model,
              latencyMs: 280,
              surface: turn.surface,
              voiceTransport: turn.transport,
            }
          : undefined,
    };
    newOrbitMessages.push(msg);
  }

  const mergedMessages = [...(existing?.messages ?? []), ...newOrbitMessages];
  const firstUserMsg = mergedMessages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  const firstAssistantMsg = mergedMessages.find(
    (m) => m.role === 'assistant' && m.content.trim().length > 0
  );

  const shouldAutoTitle =
    !existing?.titleManuallyEdited &&
    (existing == null || isDefaultSessionTitle(existing.title) || existing.messages.length === 0);

  const smartMeta =
    shouldAutoTitle && firstUserMsg
      ? generateSmartSessionMeta({
          prompt: firstUserMsg.content,
          reply: firstAssistantMsg?.content,
          hasAttachment: false,
        })
      : null;

  const fallbackTitle = firstUserMsg
    ? deriveSessionTitle(firstUserMsg.content)
    : 'Live Voice Call';

  const nextSessions = existing
    ? sessions
        .map((s) =>
          s.id === targetId
            ? {
                ...s,
                title: smartMeta ? smartMeta.title : s.title,
                taskTag: smartMeta ? smartMeta.taskTag : s.taskTag,
                surface: prepared.surface,
                messages: mergedMessages,
                updatedAt: now,
              }
            : s
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : [
        {
          id: targetId,
          title: smartMeta?.title ?? fallbackTitle,
          taskTag:
            smartMeta?.taskTag ?? classifyTaskTag(firstUserMsg?.content ?? '', false),
          surface: prepared.surface,
          messages: mergedMessages,
          updatedAt: now,
        },
        ...sessions,
      ];

  const flushedIds = new Set(readyTurns.map((t) => t.id));
  const nextBuffer: VoiceCallBuffer = {
    ...prepared,
    targetSessionId: targetId,
    turns: prepared.turns.map((t) =>
      flushedIds.has(t.id) ? { ...t, committed: true } : t
    ),
  };

  return {
    sessions: nextSessions,
    activeSessionId: targetId,
    buffer: nextBuffer,
    flushedCount: newOrbitMessages.length,
  };
}

function getCapacitorPreferences(): {
  get?: (opts: { key: string }) => Promise<{ value: string | null }>;
  set?: (opts: { key: string; value: string }) => Promise<void>;
  remove?: (opts: { key: string }) => Promise<void>;
} | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    Capacitor?: {
      Plugins?: {
        Preferences?: {
          get?: (opts: { key: string }) => Promise<{ value: string | null }>;
          set?: (opts: { key: string; value: string }) => Promise<void>;
          remove?: (opts: { key: string }) => Promise<void>;
        };
      };
    };
  };
  return g.Capacitor?.Plugins?.Preferences ?? null;
}

export function persistPendingVoiceBuffer(buffer: VoiceCallBuffer | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!buffer || buffer.turns.every((t) => t.committed || !t.content.trim())) {
      window.localStorage.removeItem(PENDING_VOICE_STORAGE_KEY);
      void getCapacitorPreferences()?.remove?.({ key: PENDING_VOICE_STORAGE_KEY }).catch(() => {});
      return;
    }
    const serialized = JSON.stringify(buffer);
    window.localStorage.setItem(PENDING_VOICE_STORAGE_KEY, serialized);
    void getCapacitorPreferences()
      ?.set?.({ key: PENDING_VOICE_STORAGE_KEY, value: serialized })
      .catch(() => {});
  } catch {
    // Ignore storage quota restrictions
  }
}

export function restorePendingVoiceBuffer(): VoiceCallBuffer | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_VOICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VoiceCallBuffer;
    if (!parsed || !Array.isArray(parsed.turns)) return null;
    return parsed;
  } catch {
    return null;
  }
}
