import { useCallback, useMemo, useState } from 'react';
import type {
  ActionProposal,
  AlertEvent,
  OrbitSurface,
  ScopedDigestState,
} from './types';
import {
  buildActionProposal,
  ORBIT_V11_TOOL_CONTRACTS,
} from './v11Contracts';

interface UseApprovalDeskOptions {
  surface?: OrbitSurface;
  digestScopeLabel?: string;
  digestTtlMs?: number;
  buildDigestBullets?: () => string[];
}

export function useApprovalDesk(options: UseApprovalDeskOptions = {}) {
  const surface = options.surface ?? 'pc';
  const digestScopeLabel = options.digestScopeLabel ?? 'desk';
  const digestTtlMs = options.digestTtlMs ?? 15 * 60 * 1000;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [proposals, setProposals] = useState<ActionProposal[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [digest, setDigest] = useState<ScopedDigestState>({
    id: 'orbit-v11-scoped-digest',
    enabled: false,
    scopeLabel: digestScopeLabel,
    cachedAt: null,
    ttlMs: digestTtlMs,
    bullets: [],
    refreshMode: 'opt-in-manual',
  });

  const pendingCount = useMemo(
    () => proposals.filter((item) => item.status === 'pending').length,
    [proposals],
  );

  const enqueueProposal = useCallback(
    (
      tool: keyof typeof ORBIT_V11_TOOL_CONTRACTS,
      args: Record<string, unknown>,
      source: ActionProposal['source'] = 'assistant',
    ) => {
      const built = buildActionProposal(tool, args, { source, surface });
      if (!built.ok) return built;
      setProposals((prev) => [built.proposal, ...prev]);
      return built;
    },
    [surface],
  );

  const approveProposal = useCallback((proposalId: string) => {
    setProposals((prev) =>
      prev.map((item) =>
        item.id === proposalId ? { ...item, status: 'approved' } : item,
      ),
    );
  }, []);

  const editAndApproveProposal = useCallback(
    (proposalId: string, editedPayload: Record<string, unknown>) => {
      setProposals((prev) =>
        prev.map((item) => {
          if (item.id !== proposalId) return item;
          const validation = ORBIT_V11_TOOL_CONTRACTS[item.tool].validate(editedPayload);
          if (!validation.ok) return item;
          return {
            ...item,
            status: 'edited',
            editedPayload: validation.value,
            dryRun: {
              ...item.dryRun,
              previewText: JSON.stringify(validation.value, null, 2),
            },
          };
        }),
      );
    },
    [],
  );

  const rejectProposal = useCallback((proposalId: string, rejectionReason?: string) => {
    setProposals((prev) =>
      prev.map((item) =>
        item.id === proposalId
          ? { ...item, status: 'rejected', rejectionReason }
          : item,
      ),
    );
  }, []);

  const queueAlertFromProposal = useCallback(
    (proposal: ActionProposal) => {
      const summary =
        typeof proposal.payload.summary === 'string'
          ? proposal.payload.summary
          : `${proposal.tool} staged for ${proposal.dryRun.target}`;
      const source: AlertEvent['source'] =
        proposal.source === 'webhook' || proposal.source === 'ocr'
          ? proposal.source
          : 'manual';

      const alert: AlertEvent = {
        id: `alert_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        severity: 'warning',
        source,
        summary,
        createdAt: new Date().toISOString(),
        acknowledged: false,
        proposalId: proposal.id,
        checklistItem:
          typeof proposal.payload.label === 'string'
            ? { label: proposal.payload.label }
            : undefined,
      };
      setAlerts((prev) => [alert, ...prev]);
    },
    [],
  );

  const pushAlert = useCallback((alert: AlertEvent) => {
    setAlerts((prev) => [alert, ...prev]);
  }, []);

  const dismissAlert = useCallback((alertId: string) => {
    setAlerts((prev) =>
      prev.map((item) =>
        item.id === alertId ? { ...item, acknowledged: true } : item,
      ),
    );
  }, []);

  const toggleDigest = useCallback((enabled: boolean) => {
    setDigest((prev) => ({ ...prev, enabled }));
  }, []);

  const refreshDigest = useCallback(() => {
    const nextBullets = options.buildDigestBullets
      ? options.buildDigestBullets()
      : [
          `Pending approvals: ${proposals.filter((p) => p.status === 'pending').length}`,
          `Open alerts: ${alerts.filter((a) => !a.acknowledged).length}`,
        ];

    setDigest((prev) => ({
      ...prev,
      enabled: true,
      cachedAt: new Date().toISOString(),
      bullets: nextBullets,
    }));
  }, [alerts, options, proposals]);

  return {
    drawerOpen,
    setDrawerOpen,
    proposals,
    pendingCount,
    enqueueProposal,
    approveProposal,
    editAndApproveProposal,
    rejectProposal,
    alerts,
    pushAlert,
    dismissAlert,
    queueAlertFromProposal,
    digest,
    toggleDigest,
    refreshDigest,
  };
}