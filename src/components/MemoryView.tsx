import { useMemo, useState } from 'react';
import { Check, Pencil, Pin, Plus, RotateCcw, Search, Terminal, Trash2, X } from 'lucide-react';
import type { MemoryCategory, MemoryHook, MemoryScope } from '../orbit/types';
import type { OrbitCommandMacro } from '../orbit/macros';
import { getUiCopy } from '../orbit/uiCopy';

interface MemoryViewProps {
  memories: MemoryHook[];
  onAddMemory: (hook: Omit<MemoryHook, 'id' | 'updatedAt'>) => void;
  onToggleMemory: (id: string) => void;
  onTogglePinMemory?: (id: string) => void;
  onEditMemory?: (
    id: string,
    patch: { label: string; content: string; sensitivity?: MemoryHook['sensitivity'] }
  ) => void;
  onDeleteMemory: (id: string) => void;
  onClearMemories: () => void;
  autoLearnMemories?: boolean;
  onToggleAutoLearnMemories?: () => void;
  macros?: OrbitCommandMacro[];
  onSaveMacro?: (input: {
    id?: string;
    command: string;
    label: string;
    description?: string;
    template: string;
    enabled?: boolean;
  }) => { ok: boolean; error?: string };
  onToggleMacro?: (id: string) => void;
  onDeleteMacro?: (id: string) => void;
  onResetMacros?: () => void;
  technicalWords?: boolean;
}

const CATEGORIES: Array<{ value: MemoryCategory | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'hardware', label: 'Hardware' },
  { value: 'workflow', label: 'Workflow' },
  { value: 'preference', label: 'Preference' },
  { value: 'personal', label: 'Personal' },
];

const SCOPE_LABELS: Record<MemoryScope, string> = {
  global: 'Always on',
  session: 'When helpful',
  voice: 'Voice',
  ambient: 'Device',
};

const SENSITIVITY_LABELS: Record<NonNullable<MemoryHook['sensitivity']>, string> = {
  normal: 'Normal',
  location: 'Location',
  clipboard: 'Copied text',
  file: 'File note',
};

export function MemoryView({
  memories,
  onAddMemory,
  onToggleMemory,
  onTogglePinMemory,
  onEditMemory,
  onDeleteMemory,
  onClearMemories,
  autoLearnMemories = true,
  onToggleAutoLearnMemories,
  macros = [],
  onSaveMacro,
  onToggleMacro,
  onDeleteMacro,
  onResetMacros,
  technicalWords = false,
}: MemoryViewProps) {
  const copy = getUiCopy(technicalWords);
  const [sectionTab, setSectionTab] = useState<'memory' | 'macros'>('memory');

  // Memory state
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'all'>('all');
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('workflow');
  const [scope, setScope] = useState<MemoryScope>('global');
  const [sensitivity, setSensitivity] = useState<NonNullable<MemoryHook['sensitivity']>>('normal');
  const [formError, setFormError] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editSensitivity, setEditSensitivity] =
    useState<NonNullable<MemoryHook['sensitivity']>>('normal');

  // Macro editor state
  const [editingMacroId, setEditingMacroId] = useState<string | null>(null);
  const [macroCmd, setMacroCmd] = useState('');
  const [macroLabel, setMacroLabel] = useState('');
  const [macroDesc, setMacroDesc] = useState('');
  const [macroTemplate, setMacroTemplate] = useState('');
  const [macroError, setMacroError] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...memories]
      .filter((hook) => {
        if (categoryFilter !== 'all' && hook.category !== categoryFilter) return false;
        if (!q) return true;
        return (
          hook.label.toLowerCase().includes(q) ||
          hook.content.toLowerCase().includes(q) ||
          hook.category.toLowerCase().includes(q) ||
          (hook.sessionTitle ?? '').toLowerCase().includes(q) ||
          (hook.scope ?? 'global').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }, [memories, search, categoryFilter]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !content.trim()) {
      setFormError('Please add both a short label and what to remember.');
      return;
    }
    setFormError('');
    onAddMemory({
      label: label.trim(),
      content: content.trim(),
      category,
      scope,
      sensitivity,
      source: 'user',
      enabled: true,
    });
    setLabel('');
    setContent('');
    setSensitivity('normal');
  };

  const startEdit = (hook: MemoryHook) => {
    setEditingId(hook.id);
    setEditLabel(hook.label);
    setEditContent(hook.content);
    setEditSensitivity(hook.sensitivity ?? 'normal');
  };

  const saveEdit = () => {
    if (!editingId || !onEditMemory) return;
    onEditMemory(editingId, {
      label: editLabel,
      content: editContent,
      sensitivity: editSensitivity,
    });
    setEditingId(null);
  };

  const resetMacroForm = () => {
    setEditingMacroId(null);
    setMacroCmd('');
    setMacroLabel('');
    setMacroDesc('');
    setMacroTemplate('');
    setMacroError('');
  };

  const startMacroEdit = (macro: OrbitCommandMacro) => {
    setEditingMacroId(macro.id);
    setMacroCmd(macro.command);
    setMacroLabel(macro.label);
    setMacroDesc(macro.description);
    setMacroTemplate(macro.template);
    setMacroError('');
  };

  const handleMacroSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveMacro) return;
    const res = onSaveMacro({
      id: editingMacroId ?? undefined,
      command: macroCmd,
      label: macroLabel,
      description: macroDesc,
      template: macroTemplate,
    });
    if (!res.ok) {
      setMacroError(res.error ?? 'Could not save shortcut.');
      return;
    }
    resetMacroForm();
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6 sm:py-8 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
              {sectionTab === 'memory' ? 'Memory' : copy.macrosHeading}
            </h1>
            <p className="text-sm text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
              {sectionTab === 'memory'
                ? 'Notes stay on this device. Pin important facts, edit or forget them anytime, and sensitive notes stay off online replies unless allowed.'
                : copy.macrosSub}
            </p>
          </div>

          <div className="inline-flex items-center p-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] shrink-0">
            <button
              type="button"
              data-testid="memory-tab-notes"
              onClick={() => setSectionTab('memory')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                sectionTab === 'memory'
                  ? 'bg-[var(--surface-panel)] text-[var(--ink-primary)] border border-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
              }`}
            >
              Memory ({memories.length})
            </button>
            <button
              type="button"
              data-testid="memory-tab-macros"
              onClick={() => setSectionTab('macros')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                sectionTab === 'macros'
                  ? 'bg-[var(--surface-panel)] text-[var(--ink-primary)] border border-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
              }`}
            >
              <Terminal className="w-3 h-3" />
              <span>Shortcuts ({macros.length})</span>
            </button>
          </div>
        </div>

        {sectionTab === 'memory' ? (
          <>
            {onToggleAutoLearnMemories && (
              <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="memory-auto-learn-toggle"
                  checked={autoLearnMemories}
                  onChange={onToggleAutoLearnMemories}
                  className="mt-0.5 h-4 w-4 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)]"
                />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-[var(--ink-primary)]">
                    {copy.autoLearnMemoryLabel}
                  </span>
                  <span className="block text-xs text-[var(--ink-muted)]">
                    {copy.autoLearnMemoryHelp}
                  </span>
                </span>
              </label>
            )}

            <form
              onSubmit={handleSubmit}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                  Add a note
                </h2>
                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                  {memories.filter((m) => m.enabled).length} of {memories.length} active
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="space-y-1 md:col-span-2">
                  <label htmlFor="memory-label" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    Short label
                  </label>
                  <input
                    id="memory-label"
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. Prefer short answers"
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="memory-category" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    Group
                  </label>
                  <select
                    id="memory-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
                  >
                    <option value="hardware">Hardware</option>
                    <option value="workflow">Workflow</option>
                    <option value="preference">Preference</option>
                    <option value="personal">Personal</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="memory-sensitivity" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    Privacy tag
                  </label>
                  <select
                    id="memory-sensitivity"
                    value={sensitivity}
                    onChange={(e) =>
                      setSensitivity(e.target.value as NonNullable<MemoryHook['sensitivity']>)
                    }
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
                  >
                    <option value="normal">Normal</option>
                    <option value="location">Location (private)</option>
                    <option value="clipboard">Copied text (private)</option>
                    <option value="file">File note</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="space-y-1 md:col-span-3">
                  <label htmlFor="memory-content" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    What to remember
                  </label>
                  <textarea
                    id="memory-content"
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    rows={2}
                    placeholder="Write a fact, decision, or preference O.R.B.I.T. should recall later."
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="memory-scope" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    When to use
                  </label>
                  <select
                    id="memory-scope"
                    value={scope}
                    onChange={(e) => setScope(e.target.value as MemoryScope)}
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
                  >
                    <option value="global">Always on</option>
                    <option value="session">When relevant</option>
                    <option value="voice">Voice only</option>
                    <option value="ambient">Device</option>
                  </select>
                </div>
              </div>

              {formError && <p className="text-xs text-[var(--status-err)]">{formError}</p>}

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Save note</span>
                </button>
              </div>
            </form>

            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--surface-subtle)] border border-[var(--border-hairline)]">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat.value}
                      type="button"
                      onClick={() => setCategoryFilter(cat.value)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        categoryFilter === cat.value
                          ? 'bg-[var(--surface-panel)] text-[var(--ink-primary)] border border-[var(--border-hairline)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-64">
                    <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <label htmlFor="memory-search" className="sr-only">
                      Search memory notes
                    </label>
                    <input
                      id="memory-search"
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search notes..."
                      className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] pl-8 pr-3 py-1.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                  </div>

                  {memories.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearMemories}
                      className="px-3 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--status-err)] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Clear all
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] divide-y divide-[var(--border-hairline)]">
                {filtered.length === 0 ? (
                  <p className="p-6 text-sm text-[var(--ink-muted)] text-center">
                    {memories.length === 0
                      ? 'No saved notes yet. Add one above or mention a decision in chat to keep it handy.'
                      : 'No notes match your search.'}
                  </p>
                ) : (
                  filtered.map((hook) => (
                    <div
                      key={hook.id}
                      data-testid={`memory-item-${hook.id}`}
                      className="p-4 flex flex-col gap-3 hover:bg-[var(--surface-subtle)]/40 transition-colors"
                    >
                      {editingId === hook.id ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={editLabel}
                              onChange={(e) => setEditLabel(e.target.value)}
                              aria-label="Edit memory label"
                              className="sm:col-span-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-1.5 text-sm text-[var(--ink-primary)]"
                            />
                            <select
                              value={editSensitivity}
                              onChange={(e) =>
                                setEditSensitivity(e.target.value as NonNullable<MemoryHook['sensitivity']>)
                              }
                              aria-label="Edit memory privacy tag"
                              className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                            >
                              <option value="normal">Normal</option>
                              <option value="location">Location</option>
                              <option value="clipboard">Copied text</option>
                              <option value="file">File note</option>
                            </select>
                          </div>
                          <textarea
                            rows={2}
                            value={editContent}
                            onChange={(e) => setEditContent(e.target.value)}
                            aria-label="Edit memory text"
                            className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-1.5 text-sm text-[var(--ink-primary)]"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={saveEdit}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[var(--accent)] text-[var(--accent-ink)] text-xs font-medium cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span
                                className={`font-display font-semibold text-sm ${
                                  hook.enabled
                                    ? 'text-[var(--ink-primary)]'
                                    : 'text-[var(--ink-muted)] line-through'
                                }`}
                              >
                                {hook.label}
                              </span>
                              {hook.pinned && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-medium text-[var(--accent)]">
                                  <Pin className="w-2.5 h-2.5" />
                                  Pinned
                                </span>
                              )}
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[10px] font-mono text-[var(--ink-secondary)]">
                                {SCOPE_LABELS[hook.scope ?? 'global']}
                              </span>
                              {hook.sensitivity && hook.sensitivity !== 'normal' && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[10px] font-medium text-[var(--status-warn)]">
                                  {SENSITIVITY_LABELS[hook.sensitivity]}
                                </span>
                              )}
                              {hook.source === 'auto-chat' && (
                                <span className="text-[10px] text-[var(--ink-muted)]">
                                  {hook.sessionTitle ? `From "${hook.sessionTitle}"` : 'From earlier chat'}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                              {hook.content}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {onTogglePinMemory && (
                              <button
                                type="button"
                                onClick={() => onTogglePinMemory(hook.id)}
                                aria-label={hook.pinned ? `Unpin ${hook.label}` : `Pin ${hook.label}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer ${
                                  hook.pinned
                                    ? 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                    : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                                }`}
                              >
                                <Pin className="w-3 h-3" />
                                <span>{hook.pinned ? 'Pinned' : 'Pin'}</span>
                              </button>
                            )}
                            {onEditMemory && (
                              <button
                                type="button"
                                onClick={() => startEdit(hook)}
                                aria-label={`Edit ${hook.label}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onToggleMemory(hook.id)}
                              className="px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {hook.enabled ? 'Pause' : 'Use'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteMemory(hook.id)}
                              aria-label={`Forget ${hook.label}`}
                              title="Forget"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--status-err)] hover:bg-[var(--surface-canvas)] transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Forget</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        ) : (
          <div className="space-y-5">
            {onSaveMacro && (
              <form
                onSubmit={handleMacroSubmit}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                    {editingMacroId ? 'Edit shortcut' : 'New shortcut'}
                  </h2>
                  {editingMacroId && (
                    <button
                      type="button"
                      onClick={resetMacroForm}
                      className="text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      Cancel edit
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="macro-cmd" className="block text-xs font-medium text-[var(--ink-secondary)]">
                      Slash word
                    </label>
                    <input
                      id="macro-cmd"
                      data-testid="macro-cmd-input"
                      type="text"
                      value={macroCmd}
                      disabled={editingMacroId === 'status'}
                      onChange={(e) => setMacroCmd(e.target.value)}
                      placeholder="e.g. tldr"
                      className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm font-mono text-[var(--ink-primary)] disabled:opacity-60"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="macro-label" className="block text-xs font-medium text-[var(--ink-secondary)]">
                      Short label
                    </label>
                    <input
                      id="macro-label"
                      data-testid="macro-label-input"
                      type="text"
                      value={macroLabel}
                      onChange={(e) => setMacroLabel(e.target.value)}
                      placeholder="e.g. Quick summary"
                      className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="macro-desc" className="block text-xs font-medium text-[var(--ink-secondary)]">
                      Hint tooltip
                    </label>
                    <input
                      id="macro-desc"
                      type="text"
                      value={macroDesc}
                      onChange={(e) => setMacroDesc(e.target.value)}
                      placeholder="Short tip shown in chat"
                      className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="macro-template" className="block text-xs font-medium text-[var(--ink-secondary)]">
                    What it sends
                  </label>
                  <textarea
                    id="macro-template"
                    data-testid="macro-template-input"
                    rows={2}
                    disabled={editingMacroId === 'status'}
                    value={macroTemplate}
                    onChange={(e) => setMacroTemplate(e.target.value)}
                    placeholder="e.g. Give me 3 simple bullet points summarizing the text below."
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)] disabled:opacity-60"
                  />
                </div>

                {macroError && <p className="text-xs text-[var(--status-err)]">{macroError}</p>}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {onResetMacros ? (
                    <button
                      type="button"
                      onClick={onResetMacros}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset built-ins
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="submit"
                    data-testid="macro-save-btn"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{editingMacroId ? 'Save changes' : 'Add shortcut'}</span>
                  </button>
                </div>
              </form>
            )}

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] divide-y divide-[var(--border-hairline)]">
              {macros.map((macro) => (
                <div
                  key={macro.id}
                  data-testid={`macro-row-${macro.command}`}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                        /{macro.command}
                      </span>
                      <span className="text-sm font-medium text-[var(--ink-primary)]">
                        {macro.label}
                      </span>
                      {macro.builtin && (
                        <span className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[10px] text-[var(--ink-muted)]">
                          Built-in
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--ink-secondary)]">{macro.description}</p>
                    <p className="text-[11px] font-mono text-[var(--ink-muted)] truncate">
                      {macro.template}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => startMacroEdit(macro)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Edit</span>
                    </button>
                    {onToggleMacro && (
                      <button
                        type="button"
                        onClick={() => onToggleMacro(macro.id)}
                        className="px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-primary)] cursor-pointer"
                      >
                        {macro.enabled ? 'Pause' : 'Use'}
                      </button>
                    )}
                    {!macro.builtin && onDeleteMacro && (
                      <button
                        type="button"
                        onClick={() => onDeleteMacro(macro.id)}
                        aria-label={`Delete /${macro.command}`}
                        className="p-2 rounded-md border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--status-err)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
