import { useRef, useState } from 'react';
import {
  Brain,
  Check,
  MessageSquare,
  Moon,
  Pencil,
  Plus,
  Route,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { OrbitSession, OrbitTaskTag, OrbitView } from '../orbit/types';
import { formatRelativeTime, TASK_TAG_LABELS } from '../orbit/context';
import { getUiCopy } from '../orbit/uiCopy';

interface HistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  view: OrbitView;
  onSelectView: (view: OrbitView) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  sessions: OrbitSession[];
  activeSessionId: string | null;
  onNewChat: () => void;
  onSelectSession: (session: OrbitSession) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, nextTitle: string) => void;
  onCycleTaskTag: (id: string) => void;
  technicalWords?: boolean;
}

function getTaskBadgeClass(tag: OrbitTaskTag): string {
  switch (tag) {
    case 'debug':
      return 'border-[var(--status-warn)]/40 text-[var(--status-warn)] bg-[var(--surface-subtle)]';
    case 'code':
      return 'border-[var(--border-hud)] text-[var(--accent-primary)] bg-[var(--accent-soft)]';
    case 'image':
      return 'border-[var(--status-ok)]/40 text-[var(--status-ok)] bg-[var(--surface-subtle)]';
    default:
      return 'border-[var(--border-hairline)] text-[var(--ink-secondary)] bg-[var(--surface-subtle)]';
  }
}

const DRAWER_WIDTH_FALLBACK = 320;
const SWIPE_CLOSE_THRESHOLD = -72;
const SWIPE_CLOSE_VELOCITY = -0.35; // px/ms

/**
 * Flagship slide-over history drawer with GPU-composited transform/opacity motion,
 * capped staggered chat item reveals, and mobile swipe-to-close with rubberband physics.
 */
export function HistoryDrawer({
  open,
  onClose,
  view,
  onSelectView,
  theme,
  onToggleTheme,
  sessions,
  activeSessionId,
  onNewChat,
  onSelectSession,
  onDeleteSession,
  onRenameSession,
  onCycleTaskTag,
  technicalWords = false,
}: HistoryDrawerProps) {
  const copy = getUiCopy(technicalWords);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Pointer drag state for GPU-composited swipe-to-close / rubberband resistance
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    lockedAxis: 'none' | 'x' | 'y';
  } | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!open || e.button > 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;
    dragStartRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      lockedAxis: 'none',
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const start = dragStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.startX;
    const dy = e.clientY - start.startY;

    if (start.lockedAxis === 'none') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      start.lockedAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (start.lockedAxis === 'y') {
        dragStartRef.current = null;
        return;
      }
      setIsDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }

    // Track left swipe 1:1; apply tactile rubberband damping when pulling right past origin
    if (dx <= 0) {
      setDragOffsetX(dx);
    } else {
      setDragOffsetX(Math.min(28, dx * 0.18));
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLElement>) => {
    const start = dragStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.startX;
    const elapsed = Math.max(16, performance.now() - start.startTime);
    const velocityX = dx / elapsed;
    const wasHorizontal = start.lockedAxis === 'x';

    dragStartRef.current = null;
    setIsDragging(false);
    setDragOffsetX(0);

    if (wasHorizontal && (dx < SWIPE_CLOSE_THRESHOLD || velocityX < SWIPE_CLOSE_VELOCITY)) {
      onClose();
    }
  };

  const drawerWidth = asideRef.current?.offsetWidth || DRAWER_WIDTH_FALLBACK;
  const openProgress = open
    ? Math.max(0, Math.min(1, 1 + Math.min(0, dragOffsetX) / drawerWidth))
    : 0;

  const panelTransform = open
    ? `translate3d(${dragOffsetX}px, 0, 0)`
    : 'translate3d(-104%, 0, 0)';

  const scrimOpacity = open ? openProgress : 0;

  return (
    <div
      data-testid="history-drawer-root"
      aria-hidden={!open}
      className={`fixed inset-0 z-50 flex ${open ? 'pointer-events-auto' : 'pointer-events-none'}`}
    >
      {/* Smooth GPU-composited scrim fade */}
      <button
        type="button"
        tabIndex={open ? 0 : -1}
        aria-label="Close history drawer backdrop"
        onClick={onClose}
        style={{
          opacity: scrimOpacity,
          transition: isDragging ? 'none' : 'opacity 320ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        className="fixed inset-0 bg-[var(--scrim-bg)] backdrop-blur-[2px] cursor-pointer will-change-[opacity]"
      />

      {/* Drawer Rail / Panel */}
      <aside
        ref={asideRef}
        aria-label="Chat history drawer"
        data-state={open ? 'open' : 'closed'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        style={{
          transform: panelTransform,
          opacity: open ? 1 : 0.96,
          boxShadow: 'var(--shadow-drawer)',
          transition: isDragging
            ? 'none'
            : 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        className="relative z-10 w-80 max-w-[88vw] h-full flex flex-col bg-[var(--bg-elevated)]/95 backdrop-blur-xl border-r border-[var(--border-hud)] touch-pan-y will-change-[transform,opacity] pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)]"
      >
        {/* Subtle drag handle rail cue for mobile/APK touch */}
        <div
          aria-hidden="true"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 h-12 w-1 rounded-full bg-[var(--border-hairline)]/60 sm:hidden pointer-events-none"
        />

        {/* Drawer Header */}
        <div className="h-14 px-4 flex items-center justify-between border-b border-[var(--border-hairline)] shrink-0">
          <button
            type="button"
            onClick={() => {
              onSelectView('assistant');
              onClose();
            }}
            className="inline-flex items-center gap-2 text-[var(--ink-primary)] cursor-pointer"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="text-[var(--accent-primary)] shrink-0"
            >
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
              <ellipse
                cx="12"
                cy="12"
                rx="9"
                ry="3.6"
                stroke="currentColor"
                strokeWidth="1.4"
                transform="rotate(-24 12 12)"
              />
              <circle cx="12" cy="12" r="2.2" fill="currentColor" />
            </svg>
            <span className="font-display font-bold text-base tracking-tight whitespace-nowrap shrink-0">
              O.R.B.I.T.
            </span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close history drawer"
            className="p-1.5 rounded-md text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sole New Chat Action (header keeps zero duplicate + New Chat) */}
        <div className="px-3 pt-3 pb-2 shrink-0">
          <button
            type="button"
            onClick={onNewChat}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-semibold text-xs transition-colors cursor-pointer shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>

        {/* Chronological Chat History List with Capped Staggered Reveal */}
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2 min-h-0">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              History
            </span>
            {sessions.length > 0 && (
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                {sessions.length}
              </span>
            )}
          </div>

          {sessions.length === 0 ? (
            <p className="px-1 py-4 text-xs text-[var(--ink-muted)] leading-relaxed">
              No past chats yet. Conversations, task tags, and device mode stay saved on this device.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {sessions.map((session, index) => {
                const isCurrent = session.id === activeSessionId && view === 'assistant';
                const isRenaming = renamingId === session.id;
                const tag = session.taskTag ?? 'general';
                const staggerMs = Math.min(index, 8) * 28;

                return (
                  <li
                    key={session.id}
                    style={{
                      transform: open ? 'translate3d(0, 0, 0)' : 'translate3d(-12px, 0, 0)',
                      opacity: open ? 1 : 0,
                      transitionDelay: open ? `${staggerMs}ms` : '0ms',
                    }}
                    className={`group rounded-lg border orbit-drawer-item ${
                      isCurrent
                        ? 'border-[var(--border-hud)] bg-[var(--accent-soft)]'
                        : 'border-transparent hover:border-[var(--border-hairline)] hover:bg-[var(--surface-subtle)]'
                    }`}
                  >
                    {isRenaming ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const cleaned = renameDraft.trim();
                          if (cleaned) onRenameSession(session.id, cleaned);
                          setRenamingId(null);
                          setRenameDraft('');
                        }}
                        className="flex items-center gap-1 p-2"
                      >
                        <label htmlFor={`rename-${session.id}`} className="sr-only">
                          Rename chat
                        </label>
                        <input
                          id={`rename-${session.id}`}
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setRenamingId(null);
                              setRenameDraft('');
                            }
                          }}
                          className="flex-1 min-w-0 rounded border border-[var(--accent-primary)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--ink-primary)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Save chat name"
                          className="p-1.5 rounded text-[var(--accent-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(null);
                            setRenameDraft('');
                          }}
                          aria-label="Cancel rename"
                          className="p-1.5 rounded text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    ) : (
                      <div className="p-2 space-y-1.5">
                        <div className="flex items-start gap-1">
                          <button
                            type="button"
                            onClick={() => onSelectSession(session)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <span className="block text-xs font-medium text-[var(--ink-primary)] truncate">
                              {session.title}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingId(session.id);
                              setRenameDraft(session.title);
                            }}
                            aria-label={`Rename chat ${session.title}`}
                            className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] opacity-80 sm:opacity-60 sm:group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteSession(session.id)}
                            aria-label={`Delete chat ${session.title}`}
                            className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--status-err)] opacity-80 sm:opacity-60 sm:group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => onCycleTaskTag(session.id)}
                            aria-label={`Change task tag for ${session.title}, currently ${TASK_TAG_LABELS[tag]}`}
                            className={`inline-flex items-center px-1.5 py-0.5 rounded border font-medium leading-none cursor-pointer transition-opacity hover:opacity-80 ${getTaskBadgeClass(tag)}`}
                          >
                            {TASK_TAG_LABELS[tag]}
                          </button>
                          <span className="text-[var(--ink-muted)] tabular-nums">
                            {formatRelativeTime(session.updatedAt)}
                          </span>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Compact Secondary Nav + Theme Toggle */}
        <nav
          className="p-2.5 border-t border-[var(--border-hairline)] flex items-center justify-between gap-1 shrink-0"
          aria-label="Workspace"
        >
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'assistant', label: 'Chat', icon: MessageSquare },
                { id: 'memory', label: 'Memory', icon: Brain },
                { id: 'router', label: 'Router', icon: Route },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onSelectView(id);
                  onClose();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  view === id
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hud)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="theme-toggle-btn"
            onClick={onToggleTheme}
            title={
              theme === 'dark'
                ? `Switch to ${copy.lightThemeName}`
                : `Switch to ${copy.darkThemeName}`
            }
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="p-1.5 rounded-md border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer shrink-0"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </nav>
      </aside>
    </div>
  );
}
