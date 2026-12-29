import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Download, GitCompare } from 'lucide-react';
import type { OrbitContextTraceItem } from '../orbit/types';
import { resolveSentenceProvenance, summarizePatchBlock } from '../orbit/butler';

interface MarkdownTextProps {
  text: string;
  compact?: boolean;
  contextUsed?: OrbitContextTraceItem[];
}

export interface DiffLine {
  kind: 'same' | 'add' | 'remove' | 'meta';
  text: string;
}

const LANG_EXT_MAP: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  py: 'py',
  python: 'py',
  json: 'json',
  html: 'html',
  css: 'css',
  sh: 'sh',
  bash: 'sh',
  shell: 'sh',
  sql: 'sql',
  kt: 'kt',
  kotlin: 'kt',
  java: 'java',
  cs: 'cs',
  csharp: 'cs',
  diff: 'diff',
  patch: 'diff',
  md: 'md',
  markdown: 'md',
  yaml: 'yml',
  yml: 'yml',
  xml: 'xml',
};

export function getSnippetFileExtension(lang: string): string {
  const clean = lang.trim().toLowerCase().split(/\s+/)[0] ?? '';
  return LANG_EXT_MAP[clean] ?? 'txt';
}

/**
 * Computes line-by-line diff against a previous snippet, or parses unified diff markers (+/-)
 * when inspecting a standalone diff block.
 */
export function computeLineDiff(nextCode: string, prevCode?: string): DiffLine[] {
  const nextLines = nextCode.split('\n');

  if (!prevCode || prevCode === nextCode) {
    const looksLikeUnifiedDiff = nextLines.some((l) => /^[+-]{1}[^+-]|^@@/.test(l));
    if (looksLikeUnifiedDiff) {
      return nextLines.map((line) => {
        if (line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('---') || line.startsWith('+++')) {
          return { kind: 'meta', text: line };
        }
        if (line.startsWith('+')) return { kind: 'add', text: line.slice(1) };
        if (line.startsWith('-')) return { kind: 'remove', text: line.slice(1) };
        return { kind: 'same', text: line.startsWith(' ') ? line.slice(1) : line };
      });
    }
    return nextLines.map((line) => ({ kind: 'add', text: line }));
  }

  const prevLines = prevCode.split('\n');
  const m = prevLines.length;
  const n = nextLines.length;

  // Bounded LCS table so large snippets stay instantaneous
  if (m * n > 25000) {
    return [
      ...prevLines.map((text): DiffLine => ({ kind: 'remove', text })),
      ...nextLines.map((text): DiffLine => ({ kind: 'add', text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        prevLines[i] === nextLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (prevLines[i] === nextLines[j]) {
      result.push({ kind: 'same', text: nextLines[j] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'remove', text: prevLines[i] });
      i += 1;
    } else {
      result.push({ kind: 'add', text: nextLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ kind: 'remove', text: prevLines[i] });
    i += 1;
  }
  while (j < n) {
    result.push({ kind: 'add', text: nextLines[j] });
    j += 1;
  }
  return result;
}

function renderInline(line: string, keyPrefix: string) {
  const parts = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={key}
          className="font-mono text-[0.9em] px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-[var(--border-hairline)] text-[var(--ink-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={key} className="font-semibold text-[var(--ink-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={key}>{part}</span>;
  });
}

function CodeBlock({
  code,
  lang,
  previousCode,
}: {
  code: string;
  lang: string;
  previousCode?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [diffMode, setDiffMode] = useState(false);
  const [exported, setExported] = useState(false);

  const patchSummary = summarizePatchBlock(code, lang, previousCode);
  const [collapsed, setCollapsed] = useState(patchSummary.isPatch);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const handleExport = () => {
    try {
      const ext = getSnippetFileExtension(lang);
      const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `orbit-snippet.${ext}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExported(true);
      setTimeout(() => setExported(false), 1600);
    } catch {
      setExported(false);
    }
  };

  const effectiveDiffMode = diffMode || patchSummary.isPatch;
  const diffLines = !collapsed && effectiveDiffMode ? computeLineDiff(code, previousCode) : [];

  return (
    <div
      data-testid={patchSummary.isPatch ? 'diff-patch-card' : 'code-block-card'}
      className="my-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-xs text-[var(--ink-muted)]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
          {patchSummary.isPatch ? (
            <button
              type="button"
              data-testid="diff-patch-toggle"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-primary)] hover:text-[var(--accent)] cursor-pointer"
            >
              {collapsed ? (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>Before / After</span>
              <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
              <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                +{patchSummary.added}
              </span>
              <span className="font-mono tabular-nums text-red-700 dark:text-red-300">
                -{patchSummary.removed}
              </span>
              {patchSummary.files.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)] truncate max-w-[200px]">
                    {patchSummary.files.join(', ')}
                  </span>
                </>
              )}
            </button>
          ) : (
            <span className="font-mono">{lang || 'text'}</span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!patchSummary.isPatch && (
            <button
              type="button"
              onClick={() => setDiffMode((v) => !v)}
              aria-pressed={diffMode}
              aria-label="Toggle diff view"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                diffMode
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border-hud)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] border border-transparent'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span>{diffMode ? 'Raw' : 'Diff'}</span>
            </button>
          )}

          {patchSummary.isPatch && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="px-2 py-0.5 rounded text-xs font-medium text-[var(--accent)] hover:bg-[var(--surface-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {collapsed ? 'Expand diff' : 'Collapse'}
            </button>
          )}

          <button
            type="button"
            onClick={handleExport}
            aria-label="Export snippet"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {exported ? <Check className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
            <span>{exported ? 'Saved' : 'Export'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy code block"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {!collapsed &&
        (effectiveDiffMode ? (
          <pre
            data-testid="code-diff-view"
            className="py-2 overflow-x-auto text-[13px] leading-relaxed font-mono text-[var(--ink-primary)]"
          >
            <code>
              {diffLines.map((line, idx) => {
                const prefix =
                  line.kind === 'add'
                    ? '+'
                    : line.kind === 'remove'
                      ? '-'
                      : line.kind === 'meta' && line.text.startsWith('@@')
                        ? '@'
                        : ' ';
                const lineClass =
                  line.kind === 'add'
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                    : line.kind === 'remove'
                      ? 'bg-red-500/12 text-red-700 dark:text-red-300 line-through decoration-red-400/50'
                      : line.kind === 'meta'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--ink-secondary)]';
                return (
                  <div key={idx} className={`px-3 flex gap-2 ${lineClass}`}>
                    <span className="select-none w-3 shrink-0 opacity-75">{prefix}</span>
                    <span className="whitespace-pre">{line.text || ' '}</span>
                  </div>
                );
              })}
            </code>
          </pre>
        ) : (
          <pre className="p-3 overflow-x-auto text-[13px] leading-relaxed font-mono text-[var(--ink-primary)]">
            <code>{code}</code>
          </pre>
        ))}
    </div>
  );
}

export function MarkdownText({ text, compact = false, contextUsed }: MarkdownTextProps) {
  const [activeProvenanceKey, setActiveProvenanceKey] = useState<string | null>(null);
  if (!text) return null;

  const hasProvenance = Boolean(contextUsed && contextUsed.length > 0);
  const fenceMatches = text.match(/^```/gm) ?? [];
  const normalizedText = fenceMatches.length % 2 === 1 ? `${text}\n\`\`\`` : text;
  const blocks = normalizedText.split(/(```[\s\S]*?```)/g);
  let lastCodeSnippet: string | undefined;

  return (
    <div className={compact ? 'space-y-2 text-[15px] leading-relaxed' : 'space-y-2.5 text-[15px] leading-relaxed'}>
      {blocks.map((block, bIdx) => {
        if (block.startsWith('```') && block.endsWith('```')) {
          const inner = block.slice(3, -3);
          const newlineIndex = inner.indexOf('\n');
          const lang = newlineIndex >= 0 ? inner.slice(0, newlineIndex).trim() : '';
          const code = (newlineIndex >= 0 ? inner.slice(newlineIndex + 1) : inner).replace(/\n$/, '');
          const prev = lastCodeSnippet;
          lastCodeSnippet = code;
          return <CodeBlock key={`code-${bIdx}`} code={code} lang={lang} previousCode={prev} />;
        }

        const lines = block.split('\n');
        const elements: React.ReactNode[] = [];
        let listBuffer: Array<{ ordered: boolean; text: string }> = [];

        const flushList = (keySuffix: string) => {
          if (listBuffer.length === 0) return;
          const ordered = listBuffer[0].ordered;
          const Tag = ordered ? 'ol' : 'ul';
          elements.push(
            <Tag
              key={`list-${bIdx}-${keySuffix}`}
              className={`space-y-1.5 pl-5 ${ordered ? 'list-decimal' : 'list-disc'} text-[var(--ink-primary)]`}
            >
              {listBuffer.map((item, liIdx) => (
                <li key={liIdx}>{renderInline(item.text, `li-${bIdx}-${keySuffix}-${liIdx}`)}</li>
              ))}
            </Tag>
          );
          listBuffer = [];
        };

        lines.forEach((rawLine, lIdx) => {
          const line = rawLine.trimEnd();
          const trimmed = line.trim();

          if (!trimmed) {
            flushList(`br-${lIdx}`);
            return;
          }

          const bulletMatch = trimmed.match(/^[-*]\s+(.*)$/);
          const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/);

          if (bulletMatch) {
            if (listBuffer.length > 0 && listBuffer[0].ordered) flushList(`switch-${lIdx}`);
            listBuffer.push({ ordered: false, text: bulletMatch[1] });
            return;
          }

          if (orderedMatch) {
            if (listBuffer.length > 0 && !listBuffer[0].ordered) flushList(`switch-${lIdx}`);
            listBuffer.push({ ordered: true, text: orderedMatch[1] });
            return;
          }

          flushList(`p-${lIdx}`);

          const headingMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
          if (headingMatch) {
            elements.push(
              <h4
                key={`h-${bIdx}-${lIdx}`}
                className="font-display font-semibold text-[15px] text-[var(--ink-primary)] pt-1"
              >
                {renderInline(headingMatch[2], `ht-${bIdx}-${lIdx}`)}
              </h4>
            );
            return;
          }

          const provKey = `p-${bIdx}-${lIdx}`;
          if (hasProvenance) {
            const prov = resolveSentenceProvenance(trimmed, contextUsed);
            const isSelected = activeProvenanceKey === provKey;
            elements.push(
              <div key={provKey} className="space-y-1">
                <p
                  role="button"
                  tabIndex={0}
                  data-testid="provenance-sentence"
                  onClick={() => setActiveProvenanceKey((prev) => (prev === provKey ? null : provKey))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveProvenanceKey((prev) => (prev === provKey ? null : provKey));
                    }
                  }}
                  className={`text-[var(--ink-primary)] break-words underline decoration-dotted underline-offset-4 cursor-pointer transition-colors ${
                    isSelected
                      ? 'decoration-[var(--accent)] bg-[var(--accent-soft)] rounded px-1 -mx-1'
                      : 'decoration-[var(--border-hud)] hover:decoration-[var(--accent)]'
                  }`}
                >
                  {renderInline(trimmed, `pt-${bIdx}-${lIdx}`)}
                </p>
                {isSelected && (
                  <p
                    data-testid="provenance-origin-note"
                    className="text-[11px] font-mono text-[var(--ink-secondary)]"
                  >
                    <strong className="text-[var(--accent)]">{prov.origin}</strong>
                    <span aria-hidden="true"> · </span>
                    <span>{prov.detail}</span>
                  </p>
                )}
              </div>
            );
            return;
          }

          elements.push(
            <p key={provKey} className="text-[var(--ink-primary)] break-words">
              {renderInline(trimmed, `pt-${bIdx}-${lIdx}`)}
            </p>
          );
        });

        flushList('end');
        return (
          <div key={`blk-${bIdx}`} className="space-y-2">
            {elements}
          </div>
        );
      })}
    </div>
  );
}