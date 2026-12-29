import React, { useState } from 'react';
import type { ActionProposal } from '../orbit/types';

interface ApprovalQueueDrawerProps {
  open: boolean;
  proposals: ActionProposal[];
  onClose: () => void;
  onApprove: (proposalId: string) => void;
  onEditAndApprove: (proposalId: string, editedPayload: Record<string, unknown>) => void;
  onReject: (proposalId: string, reason?: string) => void;
}

export const ApprovalQueueDrawer: React.FC<ApprovalQueueDrawerProps> = ({
  open,
  proposals,
  onClose,
  onApprove,
  onEditAndApprove,
  onReject,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftJson, setDraftJson] = useState<string>('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');

  if (!open) return null;

  const startEdit = (proposal: ActionProposal) => {
    setEditingId(proposal.id);
    setDraftJson(JSON.stringify(proposal.editedPayload ?? proposal.payload, null, 2));
    setParseError(null);
  };

  const saveEdit = (proposalId: string) => {
    try {
      const parsed = JSON.parse(draftJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setParseError('Payload must be a JSON object.');
        return;
      }
      setParseError(null);
      setEditingId(null);
      onEditAndApprove(proposalId, parsed as Record<string, unknown>);
    } catch {
      setParseError('Invalid JSON payload.');
    }
  };

  const pendingProposals = proposals.filter((p) => p.status === 'pending');

  return (
    <aside
      aria-label="Approval Queue"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-zinc-700 bg-zinc-950 text-zinc-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Approval Queue</h2>
          <p className="text-xs text-zinc-400">
            {pendingProposals.length} pending dry-run{pendingProposals.length === 1 ? '' : 's'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-800"
        >
          Close
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {pendingProposals.length === 0 ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-xs text-zinc-400">
            No pending actions waiting for confirmation.
          </div>
        ) : (
          pendingProposals.map((proposal) => {
            const isEditing = editingId === proposal.id;
            return (
              <div
                key={proposal.id}
                className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/80 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-zinc-100">{proposal.title}</div>
                    <div className="text-[11px] text-zinc-400">
                      Tool: <span className="font-mono text-zinc-300">{proposal.tool}</span> · Target:{' '}
                      <span className="font-mono text-zinc-300">{proposal.dryRun.target}</span>
                    </div>
                  </div>
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    DRY-RUN
                  </span>
                </div>

                <p className="text-zinc-300">{proposal.dryRun.summary}</p>

                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      value={draftJson}
                      onChange={(e) => setDraftJson(e.target.value)}
                      rows={6}
                      aria-label="Edit proposal payload"
                      className="w-full rounded border border-zinc-700 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100"
                    />
                    {parseError && <div className="text-[11px] text-red-400">{parseError}</div>}
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => saveEdit(proposal.id)}
                        className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-500"
                      >
                        Save &amp; Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded border border-zinc-700 px-2.5 py-1 hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <pre className="max-h-36 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-300">
                      {proposal.dryRun.previewText}
                    </pre>

                    <ul className="space-y-0.5 text-[11px] text-zinc-400">
                      {proposal.dryRun.guardrails.map((note) => (
                        <li key={note}>• {note}</li>
                      ))}
                    </ul>

                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Optional rejection note..."
                      className="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-500"
                    />

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onApprove(proposal.id)}
                        className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-500"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(proposal)}
                        className="rounded border border-zinc-700 px-2.5 py-1 hover:bg-zinc-800"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onReject(proposal.id, rejectReason.trim() || undefined);
                          setRejectReason('');
                        }}
                        className="rounded border border-red-500/40 bg-red-950/40 px-2.5 py-1 text-red-200 hover:bg-red-900/50"
                      >
                        Reject
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};