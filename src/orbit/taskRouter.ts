import type {
  BrevityBudget,
  OrbitBrainTarget,
  OrbitEndpointPolicy,
  OrbitRouteMode,
  PrivacyCeiling,
  RouteLockMode,
} from './types';
import { getEndpointPolicy, resolveRoutePlan } from './router';

export type OrbitTaskIntent =
  | 'quick-chat'
  | 'voice-reply'
  | 'vision-ocr'
  | 'code-debug'
  | 'deep-reasoning';

export const TASK_INTENTS: readonly OrbitTaskIntent[] = [
  'quick-chat',
  'voice-reply',
  'vision-ocr',
  'code-debug',
  'deep-reasoning',
] as const;

export interface TaskModelSlot {
  /** Cloud Managed model ID (e.g., gemini-3.5-flash-lite) */
  cloudModel: string;
  /** Local Custom model alias */
  localModel: string;
  /** Optional zero-cost shared free-tier model (strictly openrouter/free or :free suffix) */
  freeModel?: string;
  /** Opt-in flag; shared free-tier endpoints are rate-limited and never used silently */
  freeEnabled?: boolean;
}

export interface TaskRouterConfig {
  enabled: boolean;
  slots: Record<OrbitTaskIntent, TaskModelSlot>;
}

export const TASK_INTENT_LABELS: Record<OrbitTaskIntent, string> = {
  'quick-chat': 'Quick Chat',
  'voice-reply': 'Voice Reply',
  'vision-ocr': 'Vision / OCR',
  'code-debug': 'Code / Debug',
  'deep-reasoning': 'Deep Reasoning',
};

export function createDefaultTaskRouterConfig(
  cloudModel = 'gemini-3.5-flash-lite',
  localModel = 'unsloth/gemma-4-E2B-it-GGUF'
): TaskRouterConfig {
  return {
    enabled: true,
    slots: {
      'quick-chat': {
        cloudModel,
        localModel,
        freeModel: 'openrouter/free',
        freeEnabled: false,
      },
      'voice-reply': {
        cloudModel,
        localModel,
        freeModel: 'openrouter/free',
        freeEnabled: false,
      },
      'vision-ocr': {
        cloudModel,
        localModel,
        freeModel: '',
        freeEnabled: false,
      },
      'code-debug': {
        cloudModel,
        localModel,
        freeModel: 'openrouter/free',
        freeEnabled: false,
      },
      'deep-reasoning': {
        cloudModel,
        localModel,
        freeModel: 'openrouter/free',
        freeEnabled: false,
      },
    },
  };
}

/**
 * Ensures zero-cost safety: only explicit `openrouter/free` or `:free` suffix models are allowed
 * in the shared/rate-limited free-tier slot. Never permits silent escalation to paid models.
 */
export function isSafeFreeTierModel(modelId?: string): boolean {
  if (!modelId) return false;
  const clean = modelId.trim().toLowerCase();
  if (!clean) return false;
  return clean === 'openrouter/free' || clean.endsWith(':free');
}

export interface TaskClassification {
  intent: OrbitTaskIntent;
  confidence: number;
  reason: string;
}

const CODE_DEBUG_RE =
  /```|\b(error|exception|traceback|stack trace|typeerror|referenceerror|syntaxerror|undefined|nullpointer|segfault|compile|build failed|tsc|eslint|npm run|gradle|capacitor|kotlin|tsx|typescript|javascript|python|patch|diff|bug|fix|crash|logcat|http\s*(4\d\d|5\d\d))\b/i;

const DEEP_REASONING_RE =
  /\b(architect|architecture|trade-?offs?|compare|benchmark|design system|step by step|prove|derive|root cause analysis|deep dive|evaluate|strategy|plan out|system design|refactor plan|explain why)\b/i;

/**
 * Fast, deterministic, zero-LLM intent classifier using prompt length, attachment flags,
 * voice mode, and brevityBudget.
 */
export function classifyTaskIntent(params: {
  input: string;
  hasImages?: boolean;
  imageCount?: number;
  voiceMode?: boolean;
  brevityBudget?: BrevityBudget;
  deepCheckEnabled?: boolean;
}): TaskClassification {
  const text = params.input.trim();
  const hasImages = Boolean(params.hasImages || (params.imageCount ?? 0) > 0);

  if (hasImages) {
    return {
      intent: 'vision-ocr',
      confidence: 0.96,
      reason:
        (params.imageCount ?? 0) > 1
          ? `Multi-image batch (${params.imageCount}) routed to Vision / OCR.`
          : 'Image attachment detected — routed to Vision / OCR.',
    };
  }

  if (params.voiceMode) {
    return {
      intent: 'voice-reply',
      confidence: 0.92,
      reason: 'Live Voice turn — tuned for fast spoken cadence.',
    };
  }

  if (params.deepCheckEnabled && !params.voiceMode) {
    return {
      intent: CODE_DEBUG_RE.test(text) ? 'code-debug' : 'deep-reasoning',
      confidence: 0.9,
      reason: 'Deep Check mode active — using 2-step plan and verification pass.',
    };
  }

  if (CODE_DEBUG_RE.test(text) || /[\w/-]+\.(tsx?|jsx?|py|kt|java|cs|json|sql|gradle|yml)\b/i.test(text)) {
    return {
      intent: 'code-debug',
      confidence: 0.88,
      reason: 'Code, error trace, or source file reference detected.',
    };
  }

  const wordCount = text ? text.split(/\s+/).length : 0;
  if (
    !params.brevityBudget?.conciseOnly &&
    (DEEP_REASONING_RE.test(text) || wordCount >= 90 || text.length >= 520)
  ) {
    return {
      intent: 'deep-reasoning',
      confidence: 0.82,
      reason: 'Complex prompt length or analytical reasoning keywords detected.',
    };
  }

  return {
    intent: 'quick-chat',
    confidence: 0.78,
    reason: params.brevityBudget?.conciseOnly
      ? 'Concise brevity budget active — using Quick Chat.'
      : 'Short conversational prompt.',
  };
}

export interface PrivacyGateResult {
  forceLocal: boolean;
  requiresConfirmation: boolean;
  blockedSignals: Array<'location' | 'clipboard' | 'file-index'>;
  reason: string | null;
}

const CLIPBOARD_HINT_RE = /\b(clipboard|copied from|paste[d]?\s+from\s+clipboard)\b/i;
const LOCATION_HINT_RE = /\b(gps|coordinates|my location|current location|lat\s*[:=]|lon\s*[:=])\b/i;
const SENSITIVE_FILE_RE =
  /(@[\w./-]+\.(env|pem|key|crt|p12|keystore|secret)|BEGIN [A-Z ]*PRIVATE KEY|AIza[0-9A-Za-z_-]{16,}|sk-[0-9A-Za-z_-]{16,})/i;

/**
 * Evaluates Privacy Ceiling before selecting any Cloud or shared free-tier model candidate.
 */
export function evaluatePrivacyGate(params: {
  input: string;
  privacyCeiling?: PrivacyCeiling;
  hasLocationContext?: boolean;
  hasClipboardContext?: boolean;
  hasFileContext?: boolean;
  routeLock?: RouteLockMode;
}): PrivacyGateResult {
  const ceiling = params.privacyCeiling;
  if (!ceiling) {
    return { forceLocal: false, requiresConfirmation: false, blockedSignals: [], reason: null };
  }

  const blockedSignals: Array<'location' | 'clipboard' | 'file-index'> = [];
  if (
    !ceiling.allowLocationToCloud &&
    (params.hasLocationContext || LOCATION_HINT_RE.test(params.input))
  ) {
    blockedSignals.push('location');
  }
  if (
    !ceiling.allowClipboardToCloud &&
    (params.hasClipboardContext || CLIPBOARD_HINT_RE.test(params.input))
  ) {
    blockedSignals.push('clipboard');
  }
  if (
    !ceiling.allowFileIndexToCloud &&
    (params.hasFileContext || SENSITIVE_FILE_RE.test(params.input))
  ) {
    blockedSignals.push('file-index');
  } else if (SENSITIVE_FILE_RE.test(params.input)) {
    blockedSignals.push('file-index');
  }

  if (blockedSignals.length === 0) {
    return { forceLocal: false, requiresConfirmation: false, blockedSignals: [], reason: null };
  }

  const signalLabel = blockedSignals.join(', ');
  const lockedToCloud = (params.routeLock ?? ceiling.routeLock) === 'cloud-only';
  return {
    forceLocal: !lockedToCloud,
    requiresConfirmation: lockedToCloud,
    blockedSignals,
    reason: lockedToCloud
      ? `Sensitive context (${signalLabel}) detected while Cloud-Only is locked — confirmation required.`
      : `Privacy Ceiling kept ${signalLabel} on Local Custom.`,
  };
}

export interface TaskRouteCandidate {
  brain: OrbitBrainTarget;
  policy: OrbitEndpointPolicy;
  model: string;
  tier: 'cloud-managed' | 'local-custom' | 'free-shared';
  sharedRateLimited?: boolean;
  label: string;
}

/**
 * Builds an ordered, privacy-safe, zero-cost-safe candidate chain for a classified task.
 */
export function buildTaskFallbackChain(params: {
  intent: OrbitTaskIntent;
  route: OrbitRouteMode;
  speedMode: 'fast' | 'balanced';
  allowFallback: boolean;
  isOnline: boolean;
  cloudBoostEnabled: boolean;
  routeLock?: RouteLockMode;
  privacyForceLocal?: boolean;
  defaultCloudModel: string;
  defaultLocalModel: string;
  taskRouter?: TaskRouterConfig;
  confirmCloudFallback?: boolean;
}): TaskRouteCandidate[] {
  const slot = params.taskRouter?.enabled
    ? params.taskRouter.slots[params.intent]
    : undefined;
  const cloudModel = slot?.cloudModel?.trim() || params.defaultCloudModel || 'gemini-3.5-flash-lite';
  const localModel = slot?.localModel?.trim() || params.defaultLocalModel || 'unsloth/gemma-4-E2B-it-GGUF';
  const freeModel =
    slot?.freeEnabled && isSafeFreeTierModel(slot.freeModel) ? slot.freeModel!.trim() : null;

  const basePlan = resolveRoutePlan(params.route, params.speedMode, params.allowFallback, {
    isOnline: params.isOnline,
    cloudBoostEnabled: params.cloudBoostEnabled,
    routeLock: params.privacyForceLocal ? 'local-only' : params.routeLock,
  });

  const chain: TaskRouteCandidate[] = [];
  const pushUnique = (candidate: TaskRouteCandidate) => {
    if (
      chain.some(
        (c) =>
          c.brain === candidate.brain &&
          c.tier === candidate.tier &&
          c.model === candidate.model
      )
    ) {
      return;
    }
    chain.push(candidate);
  };

  if (basePlan.primary === 'cloud') {
    pushUnique({
      brain: 'cloud',
      policy: 'managed',
      model: cloudModel,
      tier: 'cloud-managed',
      label: 'Cloud',
    });

    if (params.allowFallback && freeModel && params.isOnline) {
      pushUnique({
        brain: 'cloud',
        policy: 'managed',
        model: freeModel,
        tier: 'free-shared',
        sharedRateLimited: true,
        label: `${freeModel} (shared)`,
      });
    }

    if (basePlan.fallback === 'local') {
      pushUnique({
        brain: 'local',
        policy: 'local-custom',
        model: localModel,
        tier: 'local-custom',
        label: 'Local',
      });
    }
  } else {
    pushUnique({
      brain: 'local',
      policy: 'local-custom',
      model: localModel,
      tier: 'local-custom',
      label: 'Local',
    });

    if (
      basePlan.fallback === 'cloud' &&
      params.confirmCloudFallback &&
      !params.privacyForceLocal &&
      params.routeLock !== 'local-only' &&
      params.isOnline
    ) {
      pushUnique({
        brain: 'cloud',
        policy: getEndpointPolicy('cloud'),
        model: cloudModel,
        tier: 'cloud-managed',
        label: 'Cloud',
      });
    }
  }

  return chain;
}

export function shouldFallbackOnError(params: {
  errorCode?: string;
  httpStatus?: number;
  errorKind?: string;
}): boolean {
  if (params.errorCode === 'ABORTED' || params.errorCode === 'SECURITY_LOCKDOWN') {
    return false;
  }
  if (params.httpStatus === 429 || params.errorCode === 'CLOUD_BUSY' || params.errorKind === 'rate-limit') {
    return true;
  }
  if (
    params.errorCode === 'CLOUD_TIMEOUT' ||
    params.errorCode === 'LOCAL_TIMEOUT' ||
    params.errorKind === 'timeout'
  ) {
    return true;
  }
  if (
    params.errorCode === 'MODEL_NOT_FOUND' ||
    params.errorCode === 'LOCAL_MODEL_MISSING' ||
    params.errorCode === 'CLOUD_OVERLOADED' ||
    params.errorCode === 'LOCAL_UNREACHABLE' ||
    params.errorCode === 'LOCAL_CRASH' ||
    params.errorCode === 'CLOUD_NETWORK_ERROR'
  ) {
    return true;
  }
  return false;
}

export function formatTaskRouteBadge(params: {
  intent: OrbitTaskIntent;
  selectedLabel: string;
  fallbackUsed?: boolean;
  fallbackHttpStatus?: number;
  fallbackErrorCode?: string;
  privacyForcedLocal?: boolean;
}): string {
  if (params.fallbackUsed) {
    const code =
      params.fallbackHttpStatus === 429 || params.fallbackErrorCode === 'CLOUD_BUSY'
        ? '429'
        : params.fallbackErrorCode === 'CLOUD_TIMEOUT' || params.fallbackErrorCode === 'LOCAL_TIMEOUT'
          ? 'timeout'
          : params.fallbackErrorCode === 'MODEL_NOT_FOUND' ||
              params.fallbackErrorCode === 'LOCAL_MODEL_MISSING'
            ? 'unavailable'
            : 'fallback';
    return `Fallback: ${code} -> ${params.selectedLabel}`;
  }
  if (params.privacyForcedLocal) {
    return `Routed: ${params.intent} -> Local (Privacy)`;
  }
  return `Routed: ${params.intent} -> ${params.selectedLabel}`;
}
