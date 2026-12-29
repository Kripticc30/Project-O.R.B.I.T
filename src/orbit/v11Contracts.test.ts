import test from 'node:test';
import assert from 'node:assert/strict';
import type { AlertEvent, ScopedDigestState } from './types';
import {
  ORBIT_V11_TOOL_CONTRACTS,
  buildActionProposal,
  formatAlertSummaryLine,
  isScopedDigestFresh,
} from './v11Contracts';

test('all v1.1 tool contracts require explicit user confirmation', () => {
  for (const contract of Object.values(ORBIT_V11_TOOL_CONTRACTS)) {
    assert.equal(contract.requiresUserConfirmation, true);
  }
});

test('rejects forbidden credential and shell keys', () => {
  for (const key of ['password', 'shell', 'exec', 'token', 'api_key']) {
    const res = buildActionProposal('draft_reply', {
      channel: 'notes',
      body: 'hello',
      [key]: 'blocked',
    });
    assert.equal(res.ok, false);
  }
});

test('enforces allowlist on open_allowlisted_action', () => {
  const denied = buildActionProposal('open_allowlisted_action', {
    kind: 'run_powershell',
    target: 'calc.exe',
  });
  assert.equal(denied.ok, false);

  const allowed = buildActionProposal('open_allowlisted_action', {
    kind: 'clipboard_copy',
    target: 'draft-1',
  });
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.proposal.status, 'pending');
    assert.equal(allowed.proposal.dryRun.requiresConfirmation, true);
  }
});

test('isScopedDigestFresh respects enabled state and TTL', () => {
  const base: ScopedDigestState = {
    id: 'digest-1',
    enabled: true,
    scopeLabel: 'desk',
    cachedAt: '2026-12-29T06:00:00.000Z',
    ttlMs: 60_000,
    bullets: ['Item A'],
    refreshMode: 'opt-in-manual',
  };
  const cachedMs = Date.parse(base.cachedAt!);

  assert.equal(isScopedDigestFresh(base, cachedMs + 30_000), true);
  assert.equal(isScopedDigestFresh(base, cachedMs + 60_000), false);
  assert.equal(isScopedDigestFresh({ ...base, enabled: false }, cachedMs + 1_000), false);
});

test('formatAlertSummaryLine normalizes whitespace and tags severity/source', () => {
  const alert: AlertEvent = {
    id: 'alert-1',
    severity: 'critical',
    source: 'ocr',
    summary: '  Build failed   on line 42  ',
    createdAt: '2026-12-29T06:00:00.000Z',
    acknowledged: false,
  };

  assert.equal(formatAlertSummaryLine(alert), '[CRITICAL/ocr] Build failed on line 42');
});