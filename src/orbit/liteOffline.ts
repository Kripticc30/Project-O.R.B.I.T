import type { MemoryHook, OrbitEndpointPolicy, RouteLockMode } from './types';

export const OFFLINE_CHECKLIST_STORAGE_KEY = 'orbit_offline_checklists_v1';
export const CACHED_STATUS_STORAGE_KEY = 'orbit_cached_status_v1';

export interface OfflineChecklistItem {
  id: string;
  text: string;
  done: boolean;
  updatedAt: string;
}

export type LiteOfflineActionKind =
  | 'notes-save'
  | 'notes-list'
  | 'checklist'
  | 'cached-status'
  | 'slash-command'
  | 'notice';

export interface LiteOfflineButlerInput {
  prompt: string;
  endpointUrl: string;
  isOnline: boolean;
  routeLock: RouteLockMode;
  policy?: OrbitEndpointPolicy;
  memoryHooks?: MemoryHook[];
  checklistItems?: OfflineChecklistItem[];
  cachedStatusSummary?: string;
  availableCommands?: Array<{ command: string; label: string; description: string }>;
  technicalWords?: boolean;
  lastAssistantText?: string;
  now?: Date;
}

export interface LiteOfflineButlerResult {
  action: LiteOfflineActionKind;
  text: string;
  spoken: string;
  updatedChecklist?: OfflineChecklistItem[];
  newMemoryNote?: {
    label: string;
    content: string;
    category: MemoryHook['category'];
  };
}

export function loadOfflineChecklist(): OfflineChecklistItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_CHECKLIST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineChecklistItem =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.text === 'string' &&
        typeof item.done === 'boolean'
    );
  } catch {
    return [];
  }
}

export function saveOfflineChecklist(items: OfflineChecklistItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OFFLINE_CHECKLIST_STORAGE_KEY, JSON.stringify(items.slice(0, 60)));
  } catch {
    // Ignore storage quota restrictions
  }
}

export function loadCachedStatusSummary(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHED_STATUS_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveCachedStatusSummary(summary: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHED_STATUS_STORAGE_KEY, summary.trim().slice(0, 1200));
  } catch {
    // Ignore storage quota restrictions
  }
}

function formatChecklistMarkdown(items: OfflineChecklistItem[]): string {
  if (items.length === 0) {
    return 'No offline checklist items saved yet. Try `checklist: check battery, back up notes` to start one.';
  }
  const doneCount = items.filter((i) => i.done).length;
  const lines = items.map(
    (item, idx) => `${idx + 1}. [${item.done ? 'x' : ' '}] ${item.text}`
  );
  return [
    `**Offline Checklist** (${doneCount}/${items.length} done)`,
    '',
    ...lines,
    '',
    '_Tip: say `done 1` to check off an item, `checklist: item` to add, or `clear done` to clean up._',
  ].join('\n');
}

function parseChecklistAdditions(raw: string): string[] {
  const withoutPrefix = raw
    .replace(/^\/?checklist\b[:\s-]*/i, '')
    .replace(/^(?:add\s+(?:to\s+)?(?:checklist|todo|tasks?)|todos?|tasks?)\b[:\s-]*/i, '')
    .trim();
  if (!withoutPrefix) return [];

  const bulletLines = withoutPrefix
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s*(?:\[[ xX]\]\s*)?/, '').trim())
    .filter(Boolean);

  if (bulletLines.length > 1) {
    return bulletLines.slice(0, 15);
  }
  return withoutPrefix
    .split(/\s*[,;]\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 15);
}

function buildFallbackNoticeFooter(params: {
  endpointUrl: string;
  isOnline: boolean;
  technicalWords?: boolean;
}): string {
  if (params.technicalWords) {
    return [
      `Lite Offline Mode · No local runtime responded at \`${params.endpointUrl}\` (LOCAL_UNREACHABLE).`,
      params.isOnline
        ? 'Tap **Retry Local Server**, **Switch to Cloud**, or open **Router Settings** below.'
        : 'Start your local server and tap **Retry Local Server**, or open **Router Settings** below.',
    ].join(' ');
  }
  return [
    `**Lite Offline Mode** — No local AI model is currently running on this device (\`${params.endpointUrl}\`).`,
    params.isOnline
      ? 'Your privacy stay-on-device lock is still on. Tap **Switch to Cloud** for online AI answers, **Retry Local Server** if you start one, or **Router Settings**.'
      : 'Your privacy stay-on-device lock is still on. Start a local model and tap **Retry Local Server**, or adjust options in **Router Settings**.',
  ].join(' ');
}

/**
 * Handles offline butler commands cleanly whenever O.R.B.I.T. enters Lite Offline Mode
 * (e.g. Route Lock is Local Only and no local AI server is running at 127.0.0.1:8080).
 * Never triggers network requests or escalates to Cloud.
 */
export function runLiteOfflineButler(input: LiteOfflineButlerInput): LiteOfflineButlerResult {
  const raw = input.prompt.trim();
  const lower = raw.toLowerCase();
  const nowIso = (input.now ?? new Date()).toISOString();
  const existingChecklist = [...(input.checklistItems ?? [])];
  const enabledNotes = (input.memoryHooks ?? []).filter((m) => m.enabled);

  // 1) Save a local note explicitly: "save note: ...", "remember: ...", "note: ...", "/notes add ..."
  const saveNoteMatch = raw.match(
    /^(?:\/?notes?\s+(?:add|save)|save\s+(?:a\s+)?note|remember(?:\s+that)?|note)\s*[:\-]\s*([\s\S]+)$/i
  );
  if (saveNoteMatch?.[1]?.trim()) {
    const content = saveNoteMatch[1].trim().slice(0, 320);
    const label =
      content.split(/[.!?\n]/)[0]?.trim().slice(0, 42) || 'Offline note';
    return {
      action: 'notes-save',
      newMemoryNote: {
        label,
        content,
        category: 'workflow',
      },
      text: [
        `**Saved locally (Lite Offline Mode):** "${content}"`,
        '',
        'Kept strictly on this device. Say `/notes` anytime to view your saved notes.',
      ].join('\n'),
      spoken: `Saved note locally: ${label}.`,
    };
  }

  // 2) Checklist management: add, toggle, clear done, or view
  const clearDoneMatch = /^(?:\/?checklist\s+clear\s+done|clear\s+(?:done|completed)\s*(?:tasks?|checklist)?)$/i.test(raw);
  if (clearDoneMatch) {
    const remaining = existingChecklist.filter((i) => !i.done);
    return {
      action: 'checklist',
      updatedChecklist: remaining,
      text: [
        `Cleared completed items. ${remaining.length} item${remaining.length === 1 ? '' : 's'} left.`,
        '',
        formatChecklistMarkdown(remaining),
      ].join('\n'),
      spoken: `Cleared finished checklist items. ${remaining.length} left.`,
    };
  }

  const toggleMatch = raw.match(
    /^(?:done|check(?:\s+off)?|complete|finish|uncheck)\s+(.+)$/i
  );
  if (toggleMatch?.[1] && existingChecklist.length > 0) {
    const target = toggleMatch[1].trim();
    const markDone = !/^uncheck/i.test(raw);
    const num = Number.parseInt(target, 10);
    let matchedName = '';
    const updated = existingChecklist.map((item, idx) => {
      if (Number.isFinite(num) && String(num) === target && idx + 1 === num) {
        matchedName = item.text;
        return { ...item, done: markDone, updatedAt: nowIso };
      }
      if (!Number.isFinite(num) && item.text.toLowerCase().includes(target.toLowerCase())) {
        matchedName = item.text;
        return { ...item, done: markDone, updatedAt: nowIso };
      }
      return item;
    });

    if (matchedName) {
      return {
        action: 'checklist',
        updatedChecklist: updated,
        text: [
          `${markDone ? 'Checked off' : 'Reopened'} **${matchedName}**.`,
          '',
          formatChecklistMarkdown(updated),
        ].join('\n'),
        spoken: `${markDone ? 'Checked off' : 'Reopened'} ${matchedName}.`,
      };
    }
  }

  const isChecklistAdd =
    /^(?:\/?checklist\b[:\s-]+\S|(?:add\s+(?:to\s+)?)?(?:checklist|todo|tasks?)\s*[:\-]\s*\S|-\s*\[\s*\])/i.test(
      raw
    );
  const isChecklistView =
    /^\/?checklist\s*$/i.test(raw) ||
    /^(?:show|view|my|open)\s+(?:the\s+)?(?:checklist|todo|tasks?)$/i.test(raw) ||
    /^(?:todo|tasks?)$/i.test(raw);

  if (isChecklistAdd || isChecklistView) {
    if (isChecklistAdd) {
      const toAdd = parseChecklistAdditions(raw);
      if (toAdd.length > 0) {
        const addedItems: OfflineChecklistItem[] = toAdd.map((text, idx) => ({
          id: `chk-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          text,
          done: false,
          updatedAt: nowIso,
        }));
        const nextList = [...existingChecklist, ...addedItems];
        return {
          action: 'checklist',
          updatedChecklist: nextList,
          text: [
            `Added ${addedItems.length} item${addedItems.length === 1 ? '' : 's'} to your offline checklist.`,
            '',
            formatChecklistMarkdown(nextList),
          ].join('\n'),
          spoken: `Added ${addedItems.length} item${addedItems.length === 1 ? '' : 's'} to your offline checklist.`,
        };
      }
    }
    return {
      action: 'checklist',
      updatedChecklist: existingChecklist,
      text: formatChecklistMarkdown(existingChecklist),
      spoken:
        existingChecklist.length === 0
          ? 'Your offline checklist is empty.'
          : `You have ${existingChecklist.filter((i) => !i.done).length} open items on your offline checklist.`,
    };
  }

  // 3) Saved notes lookup / listing
  const notesQueryMatch = raw.match(
    /^(?:\/?notes?\s*(?:find|search)?|(?:show|find|list|search|my)\s+(?:saved\s+)?notes?(?:\s+about)?)\s*(.*)$/i
  );
  if (notesQueryMatch || /^\/?notes?$/i.test(raw)) {
    const query = (notesQueryMatch?.[1] ?? '').trim().toLowerCase();
    const matches = query
      ? enabledNotes.filter(
          (m) =>
            m.label.toLowerCase().includes(query) ||
            m.content.toLowerCase().includes(query)
        )
      : enabledNotes.slice(0, 8);

    if (matches.length === 0) {
      return {
        action: 'notes-list',
        text: [
          query
            ? `No saved notes matched "${query}".`
            : 'No saved notes on this device yet.',
          '',
          'Try `save note: back up project config` to save a note offline.',
        ].join('\n'),
        spoken: query
          ? `No saved notes matched ${query}.`
          : 'You have no saved notes yet.',
      };
    }

    return {
      action: 'notes-list',
      text: [
        `**Saved Notes on Device** (${matches.length})`,
        '',
        ...matches.map((m) => `- **${m.label}**: ${m.content}`),
        '',
        '_Tip: say `save note: ...` to add another note offline._',
      ].join('\n'),
      spoken: `Found ${matches.length} saved note${matches.length === 1 ? '' : 's'} on this device.`,
    };
  }

  // 4) Cached status query
  if (
    /^\/?status$/i.test(raw) ||
    /\b(?:cached|offline|device|system)\s+status\b/i.test(lower)
  ) {
    const statusBody =
      input.cachedStatusSummary?.trim() ||
      [
        `- **Mode:** ${input.routeLock === 'local-only' ? 'Always on this device (Local Only)' : input.routeLock}`,
        `- **Network:** ${input.isOnline ? 'Wi-Fi / Online (kept on device by lock)' : 'Offline'}`,
        `- **Local AI Server:** Not running at \`${input.endpointUrl}\` (Lite Offline Mode active)`,
        `- **Saved notes:** ${enabledNotes.length} · **Checklist items:** ${existingChecklist.length}`,
      ].join('\n');

    return {
      action: 'cached-status',
      text: [
        '**Cached Device & Route Status** (Lite Offline Mode)',
        '',
        statusBody,
        '',
        buildFallbackNoticeFooter({
          endpointUrl: input.endpointUrl,
          isOnline: input.isOnline,
          technicalWords: input.technicalWords,
        }),
      ].join('\n'),
      spoken: 'Lite Offline Mode is active. Saved notes, checklists, cached status, and slash commands are ready.',
    };
  }

  // 5) Slash commands help / offline / commands
  if (
    raw === '/' ||
    /^\/?(?:help|commands|slash\s*commands)$/i.test(raw)
  ) {
    const cmdLines = (input.availableCommands && input.availableCommands.length > 0
      ? input.availableCommands
      : [
          { command: '/status', label: 'Status', description: 'Device, network, and safety check' },
          { command: '/notes', label: 'Saved notes', description: 'View or save notes locally' },
          { command: '/checklist', label: 'Checklist', description: 'Track offline tasks and check them off' },
          { command: '/clear', label: 'New Chat', description: 'Start a fresh chat' },
          { command: '/router', label: 'Settings', description: 'Switch to online or adjust local server' },
          { command: '/audit', label: 'Safety Log', description: 'Review blocked actions and checks' },
        ]
    ).map((c) => `- \`${c.command}\` — **${c.label}**: ${c.description}`);

    return {
      action: 'slash-command',
      text: [
        '**Offline Butler Commands (Lite Offline Mode)**',
        '',
        ...cmdLines,
        '',
        buildFallbackNoticeFooter({
          endpointUrl: input.endpointUrl,
          isOnline: input.isOnline,
          technicalWords: input.technicalWords,
        }),
      ].join('\n'),
      spoken: 'Here are the slash commands available right now in Lite Offline Mode.',
    };
  }

  // Special handling when a macro like /fix or /explain-kid is sent while no local AI server is running
  if (/^\/fix\b/i.test(raw) || /Macro \/fix:/i.test(raw)) {
    return {
      action: 'slash-command',
      text: [
        '**Offline Fix Checklist** (Lite Offline Mode)',
        '',
        'No local AI model is currently running, so here is a quick local triage checklist:',
        '1. Check the exact error line and file path.',
        '2. Reproduce with the smallest input or turn on `/notes` / `@file` context.',
        '3. If you want AI patch help, start your local model and tap **Retry Local Server**, or tap **Switch to Cloud**.',
        '',
        buildFallbackNoticeFooter({
          endpointUrl: input.endpointUrl,
          isOnline: input.isOnline,
          technicalWords: input.technicalWords,
        }),
      ].join('\n'),
      spoken: 'No local AI model is running. Added a quick offline fix checklist and options below.',
    };
  }

  if (/^\/explain-kid\b/i.test(raw) || /Rewrite the last answer in simple/i.test(raw)) {
    const snippet = (input.lastAssistantText ?? '').trim();
    const firstSentence = snippet
      ? snippet.replace(/[*_`#>-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220)
      : '';
    return {
      action: 'slash-command',
      text: [
        firstSentence
          ? `**Quick Summary (Offline):** ${firstSentence}`
          : '**Explain Simply (Lite Offline Mode)**',
        '',
        buildFallbackNoticeFooter({
          endpointUrl: input.endpointUrl,
          isOnline: input.isOnline,
          technicalWords: input.technicalWords,
        }),
      ].join('\n'),
      spoken: 'Lite Offline Mode cannot run a full AI rewrite right now without a local or online model.',
    };
  }

  // 6) General prompt fallback: calm, jargon-free Lite Offline Mode notice
  const notice = buildFallbackNoticeFooter({
    endpointUrl: input.endpointUrl,
    isOnline: input.isOnline,
    technicalWords: input.technicalWords,
  });

  return {
    action: 'notice',
    text: [
      notice,
      '',
      '**What works offline right now:**',
      '- **Saved notes** — `save note: test battery` or `/notes`',
      '- **Checklists** — `checklist: charger, cables` or `done 1`',
      '- **Cached status** — `/status` or `cached status`',
      '- **Quick commands** — `/help`, `/clear`, `/router`, `/audit`, `/export`',
    ].join('\n'),
    spoken:
      'Lite Offline Mode is active because no local AI model is running. Notes, checklists, cached status, and slash commands are ready.',
  };
}
