export const COMMAND_MACROS_STORAGE_KEY = 'orbit_command_macros_v1';

export interface OrbitCommandMacro {
  id: string;
  /** Stored lowercase without leading slash, e.g. 'fix', 'explain-kid' */
  command: string;
  label: string;
  description: string;
  template: string;
  builtin?: boolean;
  enabled: boolean;
  updatedAt: string;
}

export const DEFAULT_COMMAND_MACROS: readonly OrbitCommandMacro[] = [
  {
    id: 'status',
    command: 'status',
    label: 'Status',
    description: 'On-demand check of device, Wi-Fi, brain, and safety (no background polling).',
    template: '/status',
    builtin: true,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'fix',
    command: 'fix',
    label: 'Fix bug',
    description: 'Focused bug-hunt with the smallest safe patch plan.',
    template: 'Find the root cause of the bug below and give the smallest safe fix plan.',
    builtin: true,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'explain-kid',
    command: 'explain-kid',
    label: 'Explain simply',
    description: 'Rewrite the last answer in simple, everyday English.',
    template: 'Rewrite the last answer in simple, everyday English that is super easy to follow.',
    builtin: true,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
] as const;

export function normalizeMacroCommand(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
}

export function createDefaultCommandMacros(): OrbitCommandMacro[] {
  return DEFAULT_COMMAND_MACROS.map((m) => ({ ...m }));
}

export function mergeWithDefaultMacros(raw: unknown): OrbitCommandMacro[] {
  const defaults = createDefaultCommandMacros();
  if (!Array.isArray(raw)) return defaults;

  const byId = new Map<string, OrbitCommandMacro>();
  for (const d of defaults) {
    byId.set(d.id, d);
  }

  const customs: OrbitCommandMacro[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<OrbitCommandMacro>;
    const command = normalizeMacroCommand(typeof rec.command === 'string' ? rec.command : '');
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 32) : '';
    const template = typeof rec.template === 'string' ? rec.template.trim().slice(0, 400) : '';
    if (!command || !label || !template) continue;

    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `macro-${command}`;
    const existingDefault = byId.get(id);
    if (existingDefault) {
      byId.set(id, {
        ...existingDefault,
        command: existingDefault.id === 'status' ? 'status' : command,
        label,
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim().slice(0, 140)
            : existingDefault.description,
        template: existingDefault.id === 'status' ? '/status' : template,
        enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : existingDefault.updatedAt,
      });
    } else {
      customs.push({
        id,
        command,
        label,
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim().slice(0, 140)
            : 'Custom shortcut',
        template,
        builtin: false,
        enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
      });
    }
  }

  return [...byId.values(), ...customs];
}

export function loadCommandMacros(): OrbitCommandMacro[] {
  if (typeof window === 'undefined') return createDefaultCommandMacros();
  try {
    const raw = window.localStorage.getItem(COMMAND_MACROS_STORAGE_KEY);
    if (!raw) return createDefaultCommandMacros();
    return mergeWithDefaultMacros(JSON.parse(raw));
  } catch {
    return createDefaultCommandMacros();
  }
}

export function saveCommandMacros(macros: OrbitCommandMacro[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COMMAND_MACROS_STORAGE_KEY, JSON.stringify(macros));
  } catch {
    // Ignore storage quota errors on constrained devices
  }
}

export function upsertCommandMacro(
  macros: OrbitCommandMacro[],
  input: {
    id?: string;
    command: string;
    label: string;
    description?: string;
    template: string;
    enabled?: boolean;
  }
): { ok: boolean; macros: OrbitCommandMacro[]; error?: string; saved?: OrbitCommandMacro } {
  const command = normalizeMacroCommand(input.command);
  const label = input.label.trim().slice(0, 32);
  const template = input.template.trim().slice(0, 400);
  if (!command) return { ok: false, macros, error: 'Shortcut name needs letters or numbers.' };
  if (!label) return { ok: false, macros, error: 'Add a short label for this shortcut.' };
  if (!template) return { ok: false, macros, error: 'Add what this shortcut should ask.' };

  const duplicate = macros.find(
    (m) => m.command === command && m.id !== input.id
  );
  if (duplicate) {
    return { ok: false, macros, error: `/${command} is already used.` };
  }

  const now = new Date().toISOString();
  const existing = input.id ? macros.find((m) => m.id === input.id) : undefined;
  const saved: OrbitCommandMacro = {
    id: existing?.id ?? `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    command: existing?.id === 'status' ? 'status' : command,
    label,
    description: (input.description ?? existing?.description ?? 'Custom shortcut').trim().slice(0, 140),
    template: existing?.id === 'status' ? '/status' : template,
    builtin: existing?.builtin ?? false,
    enabled: input.enabled ?? existing?.enabled ?? true,
    updatedAt: now,
  };

  const next = existing
    ? macros.map((m) => (m.id === existing.id ? saved : m))
    : [...macros, saved];

  return { ok: true, macros: next, saved };
}

export function deleteCommandMacro(
  macros: OrbitCommandMacro[],
  id: string
): OrbitCommandMacro[] {
  return macros.filter((m) => m.builtin || m.id !== id);
}

export interface MacroResolution {
  matched: boolean;
  macro?: OrbitCommandMacro;
  isStatusReport?: boolean;
  expandedPrompt: string;
  extraRules: string[];
  args: string;
}

/**
 * Resolves a leading `/macro [optional args]` command into its expanded prompt and rules.
 * Never triggers paid routes or overrides privacy ceilings.
 */
export function resolveMacroInvocation(
  rawInput: string,
  macros: OrbitCommandMacro[],
  lastAssistantText?: string
): MacroResolution {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('/')) {
    return { matched: false, expandedPrompt: rawInput, extraRules: [], args: '' };
  }
  const match = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (!match) {
    return { matched: false, expandedPrompt: rawInput, extraRules: [], args: '' };
  }
  const cmd = match[1].toLowerCase();
  const args = (match[2] ?? '').trim();
  const macro = macros.find((m) => m.enabled && m.command.toLowerCase() === cmd);
  if (!macro) {
    return { matched: false, expandedPrompt: rawInput, extraRules: [], args };
  }

  if (macro.id === 'status' || macro.command === 'status') {
    return {
      matched: true,
      macro,
      isStatusReport: true,
      expandedPrompt: trimmed,
      extraRules: [],
      args,
    };
  }

  const extraRules: string[] = [];
  if (macro.id === 'fix') {
    extraRules.push(
      'Macro /fix: Hunt for the bug first, explain the cause in one short line, then give the smallest safe patch plan.'
    );
  } else if (macro.id === 'explain-kid') {
    extraRules.push(
      'Macro /explain-kid: Rewrite in simple, everyday English a kid can follow. Avoid jargon and keep code or file names unchanged.'
    );
  }

  let expandedPrompt = macro.template;
  if (macro.id === 'explain-kid' && !args && lastAssistantText?.trim()) {
    const snippet = lastAssistantText.trim().slice(0, 1200);
    expandedPrompt = `${macro.template}\n\nPrevious answer:\n${snippet}`;
  } else if (args) {
    expandedPrompt = `${macro.template}\n\n${args}`;
  }

  return {
    matched: true,
    macro,
    isStatusReport: false,
    expandedPrompt,
    extraRules,
    args,
  };
}
