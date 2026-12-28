import { searchIndexedFiles } from './fileIndex';
import { formatBriefSensorSummary } from './sensors';
import { isContextFresh } from './settings';
import type {
  MemoryHook,
  MemoryScope,
  OrbitBrainTarget,
  OrbitContextSliceKind,
  OrbitContextTraceItem,
  OrbitFileIndex,
  OrbitSensorSnapshot,
  OrbitSession,
  SettingsState,
} from './types';

export const OFFLINE_VOICE_QUEUE_KEY = 'orbit_offline_voice_queue_v1';

export interface OfflineQueuedVoicePrompt {
  id: string;
  text: string;
  createdAt: string;
}

export interface ScopedContextSelection {
  selectedMemoryHooks: MemoryHook[];
  extraContextRules: string[];
  contextUsed: OrbitContextTraceItem[];
  recalledCrossChat: boolean;
  blockedMemoryCount: number;
}

function scoreKeywordRelevance(text: string, queryWords: string[]): number {
  if (queryWords.length === 0) return 1;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const w of queryWords) {
    if (lower.includes(w)) hits += 1;
  }
  return hits;
}

/**
 * Selects relevant scoped memory hooks, recent voice takeaways, brief opt-in sensor summary,
 * and @file / keyword indexed workspace chunks, returning structured `contextUsed` items so
 * the user can inspect or toggle what influenced a reply.
 */
export function selectScopedContext(params: {
  prompt: string;
  memoryHooks: MemoryHook[];
  sessions?: OrbitSession[];
  sensorSnapshot?: OrbitSensorSnapshot | null;
  fileIndex?: OrbitFileIndex | null;
  disabledScopes?: MemoryScope[];
  disabledKinds?: OrbitContextSliceKind[];
  settings?: SettingsState;
  targetBrain?: OrbitBrainTarget;
  nowMs?: number;
}): ScopedContextSelection {
  const disabledScopes = new Set(params.disabledScopes ?? []);
  const disabledKinds = new Set(params.disabledKinds ?? []);
  const nowMs = params.nowMs ?? Date.now();
  const privacy = params.settings?.privacyCeiling;
  const ttls = params.settings?.contextTTLs;
  const isCloudTarget = (params.targetBrain ?? 'cloud') === 'cloud';
  const queryWords = params.prompt
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3);

  const selectedMemoryHooks: MemoryHook[] = [];
  const extraContextRules: string[] = [];
  const contextUsed: OrbitContextTraceItem[] = [];

  let blockedMemoryCount = 0;
  let recalledCrossChat = false;

  // 1) User-added/confirmed/auto-learned memories with scope, pin, sensitivity & TTL filtering
  if (!disabledKinds.has('memory')) {
    const longTermTtlSeconds = ttls ? ttls.longTermHours * 3600 : null;
    const activeMemories = params.memoryHooks.filter((hook) => {
      if (!hook.enabled) return false;
      const scope: MemoryScope = hook.scope ?? 'global';
      if (disabledScopes.has(scope)) return false;
      if (isCloudTarget && privacy) {
        if (hook.sensitivity === 'location' && !privacy.allowLocationToCloud) {
          blockedMemoryCount += 1;
          return false;
        }
        if (hook.sensitivity === 'clipboard' && !privacy.allowClipboardToCloud) {
          blockedMemoryCount += 1;
          return false;
        }
        if (hook.sensitivity === 'file' && !privacy.allowFileIndexToCloud) {
          blockedMemoryCount += 1;
          return false;
        }
      }
      if (!hook.pinned && longTermTtlSeconds !== null && hook.updatedAt) {
        if (!isContextFresh(hook.updatedAt, longTermTtlSeconds, nowMs)) return false;
      }
      return true;
    });

    const scoredMemories = activeMemories
      .map((hook) => {
        const scope = hook.scope ?? 'global';
        const base = hook.pinned ? 8 : scope === 'global' ? 3 : 1;
        const rel = scoreKeywordRelevance(`${hook.label} ${hook.content}`, queryWords);
        return { hook, score: base + rel * 2, rel };
      })
      .filter((x) => x.hook.pinned || x.hook.scope === 'global' || x.rel > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    for (const { hook, rel } of scoredMemories) {
      selectedMemoryHooks.push(hook);
      if (hook.pinned || hook.source === 'auto-chat' || (rel > 0 && queryWords.length > 0)) {
        recalledCrossChat = true;
      }
      contextUsed.push({
        id: `ctx-mem-${hook.id}`,
        kind: 'memory',
        label: hook.pinned ? `${hook.label} (Pinned)` : hook.label,
        detail: hook.content,
        scope: hook.scope ?? 'global',
      });
    }
  }

  // 2) Recent voice takeaways (scoped summary from most recent voice exchanges when relevant)
  if (!disabledKinds.has('voice') && !disabledScopes.has('voice') && params.sessions?.length) {
    const voiceMsgs = params.sessions
      .slice(0, 4)
      .flatMap((s) => s.messages)
      .filter((m) => m.source === 'voice' && m.role === 'assistant' && m.content.trim().length > 0)
      .slice(-2);

    if (voiceMsgs.length > 0) {
      const relevantVoice = voiceMsgs.filter(
        (m) =>
          queryWords.length === 0 ||
          scoreKeywordRelevance(m.content, queryWords) > 0 ||
          /\b(voice|call|earlier|said|previous|last)\b/i.test(params.prompt)
      );
      if (relevantVoice.length > 0) {
        const summary = relevantVoice
          .map((m) => m.content.trim().slice(0, 140))
          .join(' | ');
        extraContextRules.push(`Recent voice context: ${summary}`);
        contextUsed.push({
          id: 'ctx-voice-recent',
          kind: 'voice',
          label: 'Recent voice takeaway',
          detail: summary,
          scope: 'voice',
        });
      }
    }
  }

  // 3) Brief opt-in ambient/device sensor slice respecting privacyCeiling.allowLocationToCloud & TTLs
  if (
    !disabledKinds.has('sensor') &&
    !disabledScopes.has('ambient') &&
    params.sensorSnapshot
  ) {
    const locationAllowed = !isCloudTarget || (privacy?.allowLocationToCloud ?? false);
    const locationFresh =
      !ttls || isContextFresh(params.sensorSnapshot.capturedAt, ttls.locationSeconds, nowMs);
    const sanitizedSnapshot: OrbitSensorSnapshot = {
      ...params.sensorSnapshot,
      location:
        locationAllowed && locationFresh ? params.sensorSnapshot.location : undefined,
    };

    const sensorSummary = formatBriefSensorSummary(sanitizedSnapshot);
    const mentionsAmbient =
      /\b(battery|power|charge|offline|network|signal|wifi|lan|car|drive|location|weather|time|device|phone|screen)\b/i.test(
        params.prompt
      ) || Boolean(sanitizedSnapshot.battery && sanitizedSnapshot.battery.levelPct <= 22);

    if (sensorSummary && mentionsAmbient) {
      extraContextRules.push(sensorSummary);
      contextUsed.push({
        id: 'ctx-sensor-ambient',
        kind: 'sensor',
        label: 'Ambient device state',
        detail: sensorSummary,
        scope: 'ambient',
      });
    }
  }

  // 4) Opt-in bounded local file index respecting privacyCeiling.allowFileIndexToCloud
  const fileIndexAllowed = !isCloudTarget || (privacy?.allowFileIndexToCloud ?? true);
  if (
    fileIndexAllowed &&
    !disabledKinds.has('file') &&
    params.fileIndex &&
    params.fileIndex.chunks.length > 0
  ) {
    const matchedChunks = searchIndexedFiles(params.fileIndex, params.prompt, 3);
    if (matchedChunks.length > 0) {
      const formattedChunks = matchedChunks
        .map(
          (c) =>
            `[File: ${c.filePath} L${c.startLine}-${c.endLine}]\n${c.text.slice(0, 750)}`
        )
        .join('\n\n');
      extraContextRules.push(`Indexed local files:\n${formattedChunks}`);

      const seenFiles = new Set<string>();
      for (const chunk of matchedChunks) {
        if (seenFiles.has(chunk.filePath)) continue;
        seenFiles.add(chunk.filePath);
        contextUsed.push({
          id: `ctx-file-${chunk.filePath}`,
          kind: 'file',
          label: `@${chunk.fileName}`,
          detail: `${chunk.filePath} (lines ${chunk.startLine}-${chunk.endLine})`,
        });
      }
    }
  }

  return {
    selectedMemoryHooks,
    extraContextRules,
    contextUsed,
    recalledCrossChat,
    blockedMemoryCount,
  };
}

/**
 * Classifies whether a memory note contains sensitive location, clipboard, or @file data
 * so cloud privacy ceilings are always enforced during cross-chat recall.
 */
export function classifyMemorySensitivity(
  text: string
): 'normal' | 'location' | 'clipboard' | 'file' {
  if (/\b(clipboard|copied text|pasted from clipboard)\b/i.test(text)) return 'clipboard';
  if (/\b(gps|coordinates?|lat(?:itude)?|lon(?:gitude)?|my location|address is|live in|located in)\b/i.test(text) || /\b-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/.test(text)) {
    return 'location';
  }
  if (/@[A-Za-z0-9_./-]+/.test(text) || /\b(src\/|app\/|package\.json|\.env|server\.ts)\b/i.test(text)) {
    return 'file';
  }
  return 'normal';
}

/**
 * Lightweight, zero-cost local extractor that spots memorable facts or decisions from user turns
 * without any network call or background polling.
 */
export function extractAdaptiveMemoryCandidate(
  userText: string,
  sessionTitle?: string,
  existing: MemoryHook[] = []
): Omit<MemoryHook, 'id' | 'updatedAt'> | null {
  const clean = userText.replace(/\s+/g, ' ').trim();
  if (clean.length < 14 || clean.length > 260 || clean.startsWith('/')) return null;

  const rememberMatch = clean.match(
    /\b(?:remember(?: that)?|keep in mind(?: that)?|note that|don't forget(?: that)?)\s+(.+)/i
  );
  const decisionMatch = clean.match(
    /\b(?:we decided to|i decided to|let's always|i always prefer|i use|my phone is|my laptop is|my pc is)\s+(.+)/i
  );
  const rawFact = (rememberMatch?.[1] ?? decisionMatch?.[0] ?? '').trim().replace(/[.!?]+$/, '');
  if (rawFact.length < 8) return null;

  // Avoid saving obvious secrets or raw API keys
  if (/\b(AIza[0-9A-Za-z_-]{12,}|sk-[0-9A-Za-z_-]{12,}|password|api[_ -]?key|secret)\b/i.test(rawFact)) {
    return null;
  }

  const normalized = rawFact.toLowerCase();
  if (existing.some((m) => m.content.trim().toLowerCase() === normalized)) {
    return null;
  }

  const sensitivity = classifyMemorySensitivity(rawFact);
  const words = rawFact.split(/\s+/).slice(0, 4).join(' ');
  const label = words.length > 28 ? `${words.slice(0, 27)}…` : words;

  return {
    label: label.charAt(0).toUpperCase() + label.slice(1),
    content: rawFact.slice(0, 220),
    category: /\b(phone|pc|laptop|gpu|ram|redmi|android|device)\b/i.test(rawFact)
      ? 'hardware'
      : /\b(prefer|always|never|short|english|tagalog|tone)\b/i.test(rawFact)
        ? 'preference'
        : 'workflow',
    scope: sensitivity === 'normal' ? 'session' : 'session',
    source: 'auto-chat',
    pinned: Boolean(rememberMatch),
    sensitivity,
    sessionTitle,
    enabled: true,
  };
}

export function loadOfflineVoiceQueue(): OfflineQueuedVoicePrompt[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_VOICE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineVoicePrompt(text: string): OfflineQueuedVoicePrompt[] {
  const clean = text.trim();
  if (!clean) return loadOfflineVoiceQueue();
  const next: OfflineQueuedVoicePrompt[] = [
    ...loadOfflineVoiceQueue(),
    {
      id: `vq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: clean,
      createdAt: new Date().toISOString(),
    },
  ].slice(-20);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(OFFLINE_VOICE_QUEUE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function clearOfflineVoiceQueue(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(OFFLINE_VOICE_QUEUE_KEY);
  } catch {
    // ignore
  }
}
