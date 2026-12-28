import type {
  BrevityBudget,
  ContextTTLs,
  LowEndModePreference,
  OrbitReplyLanguage,
  OrbitRouteMode,
  OrbitRouterConfig,
  PrivacyCeiling,
  RouteLockMode,
  SettingsState,
} from './types';
import {
  createDefaultTaskRouterConfig,
  isSafeFreeTierModel,
  TASK_INTENTS,
  type TaskRouterConfig,
} from './taskRouter';

export const SETTINGS_SCHEMA_VERSION = 2;
export const SETTINGS_STORAGE_KEY = 'orbit_settings_state_v2';

export const DEFAULT_BREVITY_BUDGET: BrevityBudget = {
  maxTokens: 512,
  conciseOnly: false,
  maxSpokenSentences: 3,
  maxCodeLines: 80,
};

export const DEFAULT_PRIVACY_CEILING: PrivacyCeiling = {
  routeLock: 'auto',
  allowLocationToCloud: false,
  allowClipboardToCloud: false,
  allowFileIndexToCloud: true,
  telemetryEnabled: false,
};

export const DEFAULT_CONTEXT_TTLS: ContextTTLs = {
  weatherSeconds: 900,
  locationSeconds: 300,
  errorSeconds: 600,
  longTermHours: 168,
};

export const DEFAULT_USER_TITLE = 'Mr. Cortez';
export const DEFAULT_MAX_ATTACHMENTS = 12;
export const DEFAULT_LOW_END_MODE: LowEndModePreference = 'auto';

export const DEFAULT_SETTINGS_STATE: SettingsState = {
  version: SETTINGS_SCHEMA_VERSION,
  brevityBudget: { ...DEFAULT_BREVITY_BUDGET },
  privacyCeiling: { ...DEFAULT_PRIVACY_CEILING },
  contextTTLs: { ...DEFAULT_CONTEXT_TTLS },
  userTitle: DEFAULT_USER_TITLE,
  maxAttachments: DEFAULT_MAX_ATTACHMENTS,
  lowEndMode: DEFAULT_LOW_END_MODE,
  deepCheckEnabled: false,
  replyLanguage: 'auto',
  autoCompactLongChats: true,
  autoLearnMemories: true,
  showReasoningDebug: false,
  taskRouter: createDefaultTaskRouterConfig(),
};

const VALID_ROUTE_LOCKS = new Set<RouteLockMode>([
  'auto',
  'cloud-only',
  'local-only',
  'queue-offline',
]);

const VALID_LOW_END_MODES = new Set<LowEndModePreference>(['auto', 'on', 'off']);
const VALID_REPLY_LANGUAGES = new Set<OrbitReplyLanguage>([
  'auto',
  'en-PH',
  'en-US',
  'tl',
  'es',
  'ja',
  'zh',
  'ko',
  'fr',
  'de',
]);

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function migrateTaskRouter(raw: unknown, legacyRouter?: Partial<OrbitRouterConfig>): TaskRouterConfig {
  const defaults = createDefaultTaskRouterConfig(
    legacyRouter?.cloudModel || 'gemini-3.5-flash-lite',
    legacyRouter?.local?.modelAlias || 'unsloth/gemma-4-E2B-it-GGUF'
  );
  if (!raw || typeof raw !== 'object') return defaults;
  const src = raw as Partial<TaskRouterConfig>;
  const rawSlots = (src.slots && typeof src.slots === 'object' ? src.slots : {}) as Record<
    string,
    Partial<TaskRouterConfig['slots']['quick-chat']>
  >;
  const nextSlots = { ...defaults.slots };
  for (const intent of TASK_INTENTS) {
    const incoming = rawSlots[intent];
    if (!incoming || typeof incoming !== 'object') continue;
    const freeModel =
      typeof incoming.freeModel === 'string' ? incoming.freeModel.trim() : defaults.slots[intent].freeModel;
    nextSlots[intent] = {
      cloudModel:
        typeof incoming.cloudModel === 'string' && incoming.cloudModel.trim()
          ? incoming.cloudModel.trim()
          : defaults.slots[intent].cloudModel,
      localModel:
        typeof incoming.localModel === 'string' && incoming.localModel.trim()
          ? incoming.localModel.trim()
          : defaults.slots[intent].localModel,
      freeModel,
      // Enforce zero-cost safety on migration: only enable free slot if it explicitly matches free tier
      freeEnabled: Boolean(incoming.freeEnabled && isSafeFreeTierModel(freeModel)),
    };
  }
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : defaults.enabled,
    slots: nextSlots,
  };
}

/**
 * Safely migrates legacy SettingsState (v1 / missing version / raw offlineOnly boolean)
 * into the versioned v2 SettingsState schema without breaking Auto Cloud mode.
 */
export function migrateSettingsState(
  raw: unknown,
  legacyRouter?: Partial<OrbitRouterConfig> & { offlineOnly?: boolean }
): SettingsState {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawBrevity = (
    src.brevityBudget && typeof src.brevityBudget === 'object' ? src.brevityBudget : {}
  ) as Partial<BrevityBudget>;
  const rawPrivacy = (
    src.privacyCeiling && typeof src.privacyCeiling === 'object' ? src.privacyCeiling : {}
  ) as Partial<PrivacyCeiling> & { offlineOnly?: boolean };
  const rawTtls = (
    src.contextTTLs && typeof src.contextTTLs === 'object' ? src.contextTTLs : {}
  ) as Partial<ContextTTLs>;

  const legacyOfflineOnly =
    typeof src.offlineOnly === 'boolean'
      ? src.offlineOnly
      : typeof rawPrivacy.offlineOnly === 'boolean'
        ? rawPrivacy.offlineOnly
        : typeof legacyRouter?.offlineOnly === 'boolean'
          ? legacyRouter.offlineOnly
          : false;

  let routeLock: RouteLockMode = DEFAULT_PRIVACY_CEILING.routeLock;
  if (typeof rawPrivacy.routeLock === 'string' && VALID_ROUTE_LOCKS.has(rawPrivacy.routeLock as RouteLockMode)) {
    routeLock = rawPrivacy.routeLock as RouteLockMode;
  } else if (legacyOfflineOnly || legacyRouter?.defaultRoute === 'local') {
    routeLock = 'local-only';
  } else if (legacyRouter?.defaultRoute === 'cloud') {
    routeLock = 'cloud-only';
  } else {
    routeLock = 'auto';
  }

  return {
    version: SETTINGS_SCHEMA_VERSION,
    brevityBudget: {
      maxTokens: clampInt(
        rawBrevity.maxTokens ?? legacyRouter?.local?.maxTokens,
        DEFAULT_BREVITY_BUDGET.maxTokens,
        96,
        2048
      ),
      conciseOnly:
        typeof rawBrevity.conciseOnly === 'boolean'
          ? rawBrevity.conciseOnly
          : DEFAULT_BREVITY_BUDGET.conciseOnly,
      maxSpokenSentences: clampInt(
        rawBrevity.maxSpokenSentences,
        DEFAULT_BREVITY_BUDGET.maxSpokenSentences,
        1,
        6
      ),
      maxCodeLines: clampInt(
        rawBrevity.maxCodeLines,
        DEFAULT_BREVITY_BUDGET.maxCodeLines,
        15,
        400
      ),
    },
    privacyCeiling: {
      routeLock,
      allowLocationToCloud:
        typeof rawPrivacy.allowLocationToCloud === 'boolean'
          ? rawPrivacy.allowLocationToCloud
          : DEFAULT_PRIVACY_CEILING.allowLocationToCloud,
      allowClipboardToCloud:
        typeof rawPrivacy.allowClipboardToCloud === 'boolean'
          ? rawPrivacy.allowClipboardToCloud
          : DEFAULT_PRIVACY_CEILING.allowClipboardToCloud,
      allowFileIndexToCloud:
        typeof rawPrivacy.allowFileIndexToCloud === 'boolean'
          ? rawPrivacy.allowFileIndexToCloud
          : DEFAULT_PRIVACY_CEILING.allowFileIndexToCloud,
      telemetryEnabled:
        typeof rawPrivacy.telemetryEnabled === 'boolean'
          ? rawPrivacy.telemetryEnabled
          : DEFAULT_PRIVACY_CEILING.telemetryEnabled,
    },
    contextTTLs: {
      weatherSeconds: clampInt(
        rawTtls.weatherSeconds,
        DEFAULT_CONTEXT_TTLS.weatherSeconds,
        60,
        7200
      ),
      locationSeconds: clampInt(
        rawTtls.locationSeconds,
        DEFAULT_CONTEXT_TTLS.locationSeconds,
        30,
        3600
      ),
      errorSeconds: clampInt(
        rawTtls.errorSeconds,
        DEFAULT_CONTEXT_TTLS.errorSeconds,
        30,
        7200
      ),
      longTermHours: clampInt(
        rawTtls.longTermHours,
        DEFAULT_CONTEXT_TTLS.longTermHours,
        1,
        8760
      ),
    },
    userTitle:
      typeof src.userTitle === 'string' && src.userTitle.trim().length > 0
        ? src.userTitle.trim().slice(0, 48)
        : DEFAULT_USER_TITLE,
    maxAttachments: clampInt(src.maxAttachments, DEFAULT_MAX_ATTACHMENTS, 1, 12),
    lowEndMode:
      typeof src.lowEndMode === 'string' && VALID_LOW_END_MODES.has(src.lowEndMode as LowEndModePreference)
        ? (src.lowEndMode as LowEndModePreference)
        : DEFAULT_LOW_END_MODE,
    technicalWords: typeof src.technicalWords === 'boolean' ? src.technicalWords : false,
    deepCheckEnabled: typeof src.deepCheckEnabled === 'boolean' ? src.deepCheckEnabled : false,
    replyLanguage:
      typeof src.replyLanguage === 'string' && VALID_REPLY_LANGUAGES.has(src.replyLanguage as OrbitReplyLanguage)
        ? (src.replyLanguage as OrbitReplyLanguage)
        : 'auto',
    autoCompactLongChats:
      typeof src.autoCompactLongChats === 'boolean' ? src.autoCompactLongChats : true,
    autoLearnMemories:
      typeof src.autoLearnMemories === 'boolean' ? src.autoLearnMemories : true,
    speakStatusReports:
      typeof src.speakStatusReports === 'boolean' ? src.speakStatusReports : undefined,
    showReasoningDebug:
      typeof src.showReasoningDebug === 'boolean' ? src.showReasoningDebug : false,
    taskRouter: migrateTaskRouter(src.taskRouter, legacyRouter),
  };
}

export function loadSettingsState(
  legacyRouter?: Partial<OrbitRouterConfig> & { offlineOnly?: boolean }
): SettingsState {
  if (typeof window === 'undefined') {
    return migrateSettingsState(null, legacyRouter);
  }
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      return migrateSettingsState(JSON.parse(raw), legacyRouter);
    }
  } catch {
    // Fall back safely to default migration
  }
  const migrated = migrateSettingsState(null, legacyRouter);
  saveSettingsState(migrated);
  return migrated;
}

export function saveSettingsState(settings: SettingsState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...settings, version: SETTINGS_SCHEMA_VERSION })
    );
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Keeps Route Lock and Router defaultRoute/cloudBoostEnabled aligned so
 * Auto (Cloud when online) never silently breaks cloud routing.
 */
export function syncRouterWithRouteLock(
  routeLock: RouteLockMode,
  currentRoute: OrbitRouteMode,
  cloudBoostEnabled: boolean
): { route: OrbitRouteMode; cloudBoostEnabled: boolean } {
  if (routeLock === 'local-only') {
    return { route: 'local', cloudBoostEnabled: false };
  }
  if (routeLock === 'cloud-only') {
    return { route: 'cloud', cloudBoostEnabled: true };
  }
  if (routeLock === 'queue-offline') {
    return {
      route: currentRoute === 'local' ? 'auto' : currentRoute,
      cloudBoostEnabled: true,
    };
  }
  // 'auto'
  return {
    route: currentRoute === 'local' ? 'auto' : currentRoute,
    cloudBoostEnabled: currentRoute === 'offline-first' ? cloudBoostEnabled : true,
  };
}

export function deriveRouteLockFromRoute(route: OrbitRouteMode): RouteLockMode {
  if (route === 'local') return 'local-only';
  if (route === 'cloud') return 'cloud-only';
  return 'auto';
}

export function getRouteGuardStatus(params: {
  routeLock: RouteLockMode;
  isOnline: boolean;
  defaultRoute: OrbitRouteMode;
  cloudBoostEnabled: boolean;
}): {
  blocked: boolean;
  queued: boolean;
  badgeLabel: string | null;
  reason: string | null;
  tone: 'warn' | 'info' | 'ok';
} {
  const { routeLock, isOnline } = params;
  if (routeLock === 'local-only') {
    return {
      blocked: isOnline,
      queued: false,
      badgeLabel: 'Locked · Local Only',
      reason: 'Privacy Ceiling locked to Local Custom — Cloud requests are blocked.',
      tone: 'warn',
    };
  }
  if (routeLock === 'cloud-only') {
    return {
      blocked: !isOnline,
      queued: false,
      badgeLabel: isOnline ? 'Locked · Cloud Only' : 'Blocked · Cloud Offline',
      reason: isOnline
        ? 'Route locked to Cloud Managed — local fallback is blocked.'
        : 'Route locked to Cloud Managed, but the network is offline.',
      tone: isOnline ? 'info' : 'warn',
    };
  }
  if (routeLock === 'queue-offline' && !isOnline) {
    return {
      blocked: false,
      queued: true,
      badgeLabel: 'Queue Offline Active',
      reason: 'Offline — prompts will queue safely until connectivity returns.',
      tone: 'warn',
    };
  }
  return {
    blocked: false,
    queued: false,
    badgeLabel: null,
    reason: null,
    tone: 'ok',
  };
}

export function buildBrevityRules(
  budget: BrevityBudget,
  options?: { voiceMode?: boolean }
): string[] {
  const rules: string[] = [];
  if (budget.conciseOnly) {
    rules.push(
      'Brevity Budget (Concise Only): Deliver only the essential answer, command, or fix with zero filler or preamble.'
    );
  }
  if (options?.voiceMode) {
    rules.push(
      `Spoken Reply Limit: Keep spoken output to at most ${budget.maxSpokenSentences} crisp ${
        budget.maxSpokenSentences === 1 ? 'sentence' : 'sentences'
      }.`
    );
  }
  if (budget.maxCodeLines > 0) {
    rules.push(
      `Code Budget: Keep inline code snippets focused and under roughly ${budget.maxCodeLines} lines unless the user asks for a full file.`
    );
  }
  return rules;
}

export function isContextFresh(
  timestampIso: string | undefined,
  ttlSeconds: number,
  nowMs: number = Date.now()
): boolean {
  if (!timestampIso) return false;
  const ts = Date.parse(timestampIso);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts <= Math.max(0, ttlSeconds) * 1000;
}
