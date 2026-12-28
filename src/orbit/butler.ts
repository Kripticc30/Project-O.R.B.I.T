import type { OrbitContextTraceItem, OrbitTaskTag } from './types';

export type ButlerCommandGroup = 'Inspect' | 'Guard' | 'Trim' | 'Export';

export type ButlerCommandId =
  | 'status'
  | 'notes'
  | 'checklist'
  | 'fix'
  | 'explain-kid'
  | 'debug'
  | 'context'
  | 'router'
  | 'lock'
  | 'audit'
  | 'short'
  | 'clear'
  | 'export';

export interface ButlerCommandSpec {
  id: ButlerCommandId;
  command: `/${ButlerCommandId}`;
  group: ButlerCommandGroup;
  label: string;
  description: string;
  shortcut: string;
}

export const BUTLER_COMMAND_GROUPS: readonly ButlerCommandGroup[] = [
  'Inspect',
  'Guard',
  'Trim',
  'Export',
] as const;

export const BUTLER_SLASH_COMMANDS: ButlerCommandSpec[] = [
  {
    id: 'status',
    command: '/status',
    group: 'Inspect',
    label: 'Status',
    description: 'Quick check of device, Wi-Fi, brain, and safety',
    shortcut: '1',
  },
  {
    id: 'notes',
    command: '/notes',
    group: 'Inspect',
    label: 'Saved notes',
    description: 'View or save notes locally (works offline)',
    shortcut: '2',
  },
  {
    id: 'checklist',
    command: '/checklist',
    group: 'Inspect',
    label: 'Checklist',
    description: 'Track and check off offline tasks locally',
    shortcut: '3',
  },
  {
    id: 'fix',
    command: '/fix',
    group: 'Inspect',
    label: 'Fix bug',
    description: 'Find the bug and plan the smallest safe fix',
    shortcut: '4',
  },
  {
    id: 'explain-kid',
    command: '/explain-kid',
    group: 'Trim',
    label: 'Explain simply',
    description: 'Rewrite the last answer in simple everyday English',
    shortcut: '5',
  },
  {
    id: 'debug',
    command: '/debug',
    group: 'Inspect',
    label: 'Fix from screenshot',
    description: 'Read errors from a screenshot and suggest a fix',
    shortcut: '6',
  },
  {
    id: 'context',
    command: '/context',
    group: 'Inspect',
    label: 'Open Details',
    description: 'See what info was used and recent notes',
    shortcut: '7',
  },
  {
    id: 'router',
    command: '/router',
    group: 'Inspect',
    label: 'Settings',
    description: 'Change online/offline mode, voice, and privacy',
    shortcut: '8',
  },
  {
    id: 'lock',
    command: '/lock',
    group: 'Guard',
    label: 'Pause everything',
    description: 'Stop all online calls, voice, and queued messages',
    shortcut: '5',
  },
  {
    id: 'audit',
    command: '/audit',
    group: 'Guard',
    label: 'Safety Log',
    description: 'Review safety checks and blocked actions',
    shortcut: '6',
  },
  {
    id: 'short',
    command: '/short',
    group: 'Trim',
    label: 'Short answer',
    description: 'Keep the reply to 2–4 short sentences',
    shortcut: '7',
  },
  {
    id: 'clear',
    command: '/clear',
    group: 'Trim',
    label: 'New Chat',
    description: 'Start a fresh conversation',
    shortcut: '8',
  },
  {
    id: 'export',
    command: '/export',
    group: 'Export',
    label: 'Save chat',
    description: 'Download this conversation as a text file',
    shortcut: '9',
  },
];

export function filterButlerCommands(query: string): ButlerCommandSpec[] {
  const q = query.trim().toLowerCase().replace(/^\//, '');
  if (!q) return BUTLER_SLASH_COMMANDS;
  return BUTLER_SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.id.includes(q) ||
      cmd.label.toLowerCase().includes(q) ||
      cmd.group.toLowerCase().includes(q)
  );
}

export function groupButlerCommands(
  commands: ButlerCommandSpec[]
): Array<{ group: ButlerCommandGroup; items: ButlerCommandSpec[] }> {
  return BUTLER_COMMAND_GROUPS.map((group) => ({
    group,
    items: commands.filter((cmd) => cmd.group === group),
  })).filter((entry) => entry.items.length > 0);
}

export interface PatchSummary {
  isPatch: boolean;
  files: string[];
  added: number;
  removed: number;
  unchanged: number;
}

/**
 * Detects whether a fenced code block represents a patch/diff/fix output and
 * extracts affected file names plus added/removed line counts for Diff-First Patch Cards.
 */
export function summarizePatchBlock(
  code: string,
  lang: string,
  previousCode?: string
): PatchSummary {
  const cleanLang = lang.trim().toLowerCase();
  const lines = code.split('\n');
  const hasUnifiedHeaders = lines.some(
    (l) => l.startsWith('@@ ') || l.startsWith('diff --git ') || l.startsWith('--- ') || l.startsWith('+++ ')
  );
  const hasPlusMinusLines =
    lines.some((l) => /^\+[^+]/.test(l)) && lines.some((l) => /^-[^-]/.test(l));
  const isDiffLang = cleanLang === 'diff' || cleanLang === 'patch';
  const hasPrevious = Boolean(previousCode && previousCode.trim() && previousCode !== code);

  if (!isDiffLang && !hasUnifiedHeaders && !hasPlusMinusLines && !hasPrevious) {
    return { isPatch: false, files: [], added: 0, removed: 0, unchanged: lines.length };
  }

  const fileSet = new Set<string>();
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  if (hasPrevious && !isDiffLang && !hasUnifiedHeaders && !hasPlusMinusLines) {
    const prevSet = new Set((previousCode ?? '').split('\n'));
    const nextSet = new Set(lines);
    for (const line of lines) {
      if (prevSet.has(line)) unchanged += 1;
      else added += 1;
    }
    for (const line of (previousCode ?? '').split('\n')) {
      if (!nextSet.has(line)) removed += 1;
    }
    return {
      isPatch: added > 0 || removed > 0,
      files: [],
      added,
      removed,
      unchanged,
    };
  }

  for (const line of lines) {
    const gitMatch = line.match(/^diff --git a\/(.+?)\s+b\/(.+)$/);
    if (gitMatch?.[2]) {
      fileSet.add(gitMatch[2].trim());
      continue;
    }
    const plusFile = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
    if (plusFile?.[1] && plusFile[1].trim() !== '/dev/null') {
      fileSet.add(plusFile[1].trim());
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('@@ ')) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed += 1;
    } else {
      unchanged += 1;
    }
  }

  return {
    isPatch: added > 0 || removed > 0 || fileSet.size > 0,
    files: Array.from(fileSet).slice(0, 4),
    added,
    removed,
    unchanged,
  };
}

export type ProvenanceOrigin = 'Live Context' | 'Local File' | 'Inference';

export interface SentenceProvenance {
  origin: ProvenanceOrigin;
  detail: string;
}

/**
 * Lightweight provenance matcher: links a sentence back to active context traces
 * without requiring extra model round-trips or heavy NLP bundles.
 */
export function resolveSentenceProvenance(
  sentence: string,
  contextUsed?: OrbitContextTraceItem[]
): SentenceProvenance {
  if (!contextUsed || contextUsed.length === 0) {
    return { origin: 'Inference', detail: 'Model reasoning without attached context trace.' };
  }

  const lower = sentence.toLowerCase();

  for (const item of contextUsed) {
    if (item.kind === 'file') {
      const token = item.label.replace(/^@/, '').toLowerCase();
      const baseName = token.split('/').pop() ?? token;
      if ((token && lower.includes(token)) || (baseName.length > 3 && lower.includes(baseName))) {
        return { origin: 'Local File', detail: `${item.label} — ${item.detail}` };
      }
    }
  }

  for (const item of contextUsed) {
    if (item.kind === 'sensor' || item.kind === 'voice' || item.kind === 'memory') {
      const words = `${item.label} ${item.detail}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);
      const matched = words.some((w) => lower.includes(w));
      if (matched) {
        return { origin: 'Live Context', detail: `${item.label} — ${item.detail}` };
      }
    }
  }

  return {
    origin: 'Inference',
    detail: `Synthesized from prompt & active ${contextUsed[0].kind} context.`,
  };
}

/**
 * Formats a compact single-line Voice Turn Receipt pill label.
 */
export function formatVoiceTurnReceipt(params: {
  latencyMs?: number;
  silenceDelayMs?: number;
  flushed?: boolean;
}): string {
  const sec =
    typeof params.latencyMs === 'number' && params.latencyMs > 0
      ? `${(params.latencyMs / 1000).toFixed(1)}s`
      : '0.0s';
  const graceSec = Math.round(Math.max(1000, params.silenceDelayMs ?? 7000) / 1000);
  const status = params.flushed === false ? 'Pending' : 'Flushed';
  return `${sec} · ${graceSec}s grace · ${status}`;
}

export interface WaveformRouteProfile {
  label: string;
  coreRgb: [number, number, number];
  altRgb: [number, number, number];
  tension: number;
  speedMultiplier: number;
  flatPulse: boolean;
}

/**
 * Maps active route state (Cloud Managed / Local Custom / Lockdown) to distinct
 * spatial waveform color & harmonic tension profiles.
 */
export function getWaveformRouteProfile(params: {
  brainTone: 'cloud' | 'local';
  isDark: boolean;
  lockdownActive?: boolean;
}): WaveformRouteProfile {
  if (params.lockdownActive) {
    return {
      label: 'Lockdown',
      coreRgb: params.isDark ? [248, 113, 113] : [164, 44, 44],
      altRgb: params.isDark ? [148, 163, 184] : [100, 116, 139],
      tension: 0.15,
      speedMultiplier: 0.35,
      flatPulse: true,
    };
  }
  if (params.brainTone === 'local') {
    return {
      label: 'Local · Custom',
      coreRgb: params.isDark ? [245, 158, 11] : [154, 88, 18],
      altRgb: params.isDark ? [167, 139, 250] : [109, 40, 217],
      tension: 1.55,
      speedMultiplier: 1.35,
      flatPulse: false,
    };
  }
  return {
    label: 'Cloud · Managed',
    coreRgb: params.isDark ? [56, 189, 248] : [27, 101, 114],
    altRgb: params.isDark ? [34, 211, 238] : [45, 95, 118],
    tension: 1.0,
    speedMultiplier: 1.0,
    flatPulse: false,
  };
}

export function buildReplyForkPrompt(
  originalPrompt: string,
  fork: 'concise' | 'deep' | 'local'
): { prompt: string; extraRules: string[] } {
  if (fork === 'concise') {
    return {
      prompt: originalPrompt,
      extraRules: [
        'Reply Fork A (Concise): Respond in 2–4 crisp sentences or a single minimal snippet. Zero preamble.',
      ],
    };
  }
  if (fork === 'deep') {
    return {
      prompt: originalPrompt,
      extraRules: [
        'Reply Fork B (Deep): Provide root cause, trade-offs, edge cases, and verification steps in clear sections.',
      ],
    };
  }
  return {
    prompt: originalPrompt,
    extraRules: [
      'Reply Fork C (Local): Focus on offline/local execution practicality and minimal memory footprint.',
    ],
  };
}

export function formatSessionExportMarkdown(params: {
  title: string;
  taskTag?: OrbitTaskTag;
  messages: Array<{ role: 'user' | 'assistant'; content: string; createdAt: string }>;
}): string {
  const header = [
    `# ${params.title}`,
    params.taskTag ? `Task: ${params.taskTag}` : null,
    `Exported: ${new Date().toISOString()}`,
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  const body = params.messages
    .map((m) => `## ${m.role === 'user' ? 'You' : 'O.R.B.I.T.'} (${m.createdAt})\n\n${m.content}`)
    .join('\n\n---\n\n');

  return `${header}\n${body}\n`;
}
