import type {
  ActionProposal,
  ActionProposalSource,
  AlertEvent,
  AllowlistedActionKind,
  OrbitSurface,
  OrbitToolContractStub,
  OrbitV11ToolName,
  ScopedDigestState,
} from './types';

const ALLOWED_ACTION_KINDS = new Set<AllowlistedActionKind>([
  'clipboard_copy',
  'open_view',
  'export_markdown_note',
]);

const FORBIDDEN_KEY_PATTERN =
  /(password|passwd|secret|token|apikey|api_key|credential|sudo|shell|exec|chmod)/i;

function findForbiddenKey(input: Record<string, unknown>): string | null {
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) return key;
  }
  return null;
}

export const ORBIT_V11_TOOL_CONTRACTS: Record<OrbitV11ToolName, OrbitToolContractStub> = {
  draft_reply: {
    name: 'draft_reply',
    description: 'Stage a draft reply for human review; never sends messages autonomously.',
    requiresUserConfirmation: true,
    sideEffecting: false,
    parameters: {
      type: 'object',
      required: ['channel', 'body'],
      properties: {
        channel: { type: 'string', description: 'Draft destination label (e.g., notes, ticket)' },
        body: { type: 'string', description: 'Draft text to review or edit' },
      },
    },
    validate(args) {
      const blocked = findForbiddenKey(args);
      if (blocked) return { ok: false, error: `Blocked forbidden key: ${blocked}` };
      const channel = typeof args.channel === 'string' ? args.channel.trim() : '';
      const body = typeof args.body === 'string' ? args.body.trim() : '';
      if (!channel || !body) return { ok: false, error: 'draft_reply requires channel and body.' };
      return { ok: true, value: { channel, body } };
    },
  },
  queue_alert: {
    name: 'queue_alert',
    description: 'Queue a Desk Escalation alert from manual, webhook, or OCR triggers.',
    requiresUserConfirmation: true,
    sideEffecting: true,
    parameters: {
      type: 'object',
      required: ['severity', 'source', 'summary'],
      properties: {
        severity: { type: 'string', description: 'Alert severity', enum: ['info', 'warning', 'critical'] },
        source: { type: 'string', description: 'Trigger source', enum: ['manual', 'webhook', 'ocr'] },
        summary: { type: 'string', description: 'Single-line alert summary' },
      },
    },
    validate(args) {
      const blocked = findForbiddenKey(args);
      if (blocked) return { ok: false, error: `Blocked forbidden key: ${blocked}` };
      const severity = args.severity;
      const source = args.source;
      const summary = typeof args.summary === 'string' ? args.summary.replace(/\s+/g, ' ').trim() : '';
      if (severity !== 'info' && severity !== 'warning' && severity !== 'critical') {
        return { ok: false, error: 'Invalid alert severity.' };
      }
      if (source !== 'manual' && source !== 'webhook' && source !== 'ocr') {
        return { ok: false, error: 'Invalid alert source.' };
      }
      if (!summary) return { ok: false, error: 'queue_alert requires a non-empty summary.' };
      return { ok: true, value: { severity, source, summary: summary.slice(0, 180) } };
    },
  },
  append_checklist: {
    name: 'append_checklist',
    description: 'Append a checklist item only after explicit user approval.',
    requiresUserConfirmation: true,
    sideEffecting: true,
    parameters: {
      type: 'object',
      required: ['label'],
      properties: {
        label: { type: 'string', description: 'Checklist item text' },
        category: { type: 'string', description: 'Optional checklist category' },
      },
    },
    validate(args) {
      const blocked = findForbiddenKey(args);
      if (blocked) return { ok: false, error: `Blocked forbidden key: ${blocked}` };
      const label = typeof args.label === 'string' ? args.label.trim() : '';
      if (!label) return { ok: false, error: 'append_checklist requires a label.' };
      return {
        ok: true,
        value: {
          label: label.slice(0, 160),
          category: typeof args.category === 'string' ? args.category.trim() : 'Approval Queue',
        },
      };
    },
  },
  open_allowlisted_action: {
    name: 'open_allowlisted_action',
    description: 'Execute an allowlisted UI, clipboard, or markdown export action after approval.',
    requiresUserConfirmation: true,
    sideEffecting: true,
    parameters: {
      type: 'object',
      required: ['kind', 'target'],
      properties: {
        kind: {
          type: 'string',
          description: 'Allowlisted action kind',
          enum: ['clipboard_copy', 'open_view', 'export_markdown_note'],
        },
        target: { type: 'string', description: 'Target view id, clipboard text, or note title' },
      },
    },
    validate(args) {
      const blocked = findForbiddenKey(args);
      if (blocked) return { ok: false, error: `Blocked forbidden key: ${blocked}` };
      const kind = args.kind as AllowlistedActionKind;
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      if (!ALLOWED_ACTION_KINDS.has(kind)) {
        return { ok: false, error: `Action "${String(kind)}" is not allowlisted.` };
      }
      if (!target) return { ok: false, error: 'open_allowlisted_action requires a target.' };
      return { ok: true, value: { kind, target } };
    },
  },
};

export function buildActionProposal(
  tool: OrbitV11ToolName,
  args: Record<string, unknown>,
  options: { source?: ActionProposalSource; surface?: OrbitSurface } = {},
): { ok: true; proposal: ActionProposal } | { ok: false; error: string } {
  const contract = ORBIT_V11_TOOL_CONTRACTS[tool];
  const checked = contract.validate(args);
  if (!checked.ok) return checked;

  const payload = checked.value;
  const surface = options.surface ?? 'pc';
  const source = options.source ?? 'assistant';
  const id = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    ok: true,
    proposal: {
      id,
      tool,
      title: `${tool.replace(/_/g, ' ')} dry-run`,
      status: 'pending',
      createdAt: new Date().toISOString(),
      source,
      surface,
      payload,
      dryRun: {
        summary: contract.description,
        target: String(payload.target ?? payload.channel ?? payload.category ?? 'desk'),
        previewText: JSON.stringify(payload, null, 2),
        requiresConfirmation: true,
        guardrails: [
          'Requires explicit user Approve or Edit & Approve.',
          'No shell execution or credential mutation allowed.',
        ],
      },
    },
  };
}

export function isScopedDigestFresh(digest: ScopedDigestState, nowMs = Date.now()): boolean {
  if (!digest.enabled || !digest.cachedAt) return false;
  const cachedMs = Date.parse(digest.cachedAt);
  if (Number.isNaN(cachedMs)) return false;
  return nowMs - cachedMs < digest.ttlMs;
}

export function formatAlertSummaryLine(alert: AlertEvent): string {
  const clean = alert.summary.replace(/\s+/g, ' ').trim();
  return `[${alert.severity.toUpperCase()}/${alert.source}] ${clean}`;
}