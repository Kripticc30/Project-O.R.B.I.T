import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  FolderOpen,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Volume2,
} from 'lucide-react';
import type {
  CloudHealthResponse,
  LocalProbeResponse,
  LowEndModePreference,
  OrbitDeviceProfileId,
  OrbitFileIndex,
  OrbitReplyLanguage,
  OrbitRouteMode,
  OrbitRouterConfig,
  OrbitSensorPreferences,
  OrbitSensorSnapshot,
  OrbitSpeedMode,
  OrbitSurface,
  OrbitSurfaceDetection,
  OrbitSurfacePreference,
  OrbitVoiceConfig,
  OrbitVoicePresetId,
  RouteLockMode,
  SettingsState,
} from '../orbit/types';
import type { AppRuntimeReport, DeviceTierReport } from '../orbit/deviceTier';
import {
  clampEndGraceMs,
  clampSilenceDelayMs,
  DEFAULT_VOICE_END_GRACE_MS,
  DEFAULT_VOICE_SILENCE_MS,
} from '../orbit/context';
import {
  applyDevicePreset,
  buildLlamaServerCommand,
  DEVICE_PROFILE_PRESETS,
  isLocalVisionReady,
  isSafeLocalEndpoint,
  LOCAL_ENDPOINT_PRESETS,
  reconcileRouteAndBoost,
} from '../orbit/router';
import { formatBriefSensorSummary } from '../orbit/sensors';
import { DEFAULT_SETTINGS_STATE, getRouteGuardStatus } from '../orbit/settings';
import { formatBytes } from '../orbit/image';
import {
  formatGraceDelayMs,
  formatSilenceSeconds,
  formatVoiceOptionLabel,
  getVoicePreset,
  listAvailableEnglishVoices,
  resolveReadStatusOutLoud,
  selectSpeechSynthesisVoice,
  type SpeechSynthesisVoiceLike,
  VOICE_LOCALE_OPTIONS,
  VOICE_PRESETS,
} from '../orbit/voice';
import { orbitVoiceController } from '../orbit/voiceController';
import {
  createDefaultTaskRouterConfig,
  isSafeFreeTierModel,
  TASK_INTENT_LABELS,
  TASK_INTENTS,
  type OrbitTaskIntent,
  type TaskModelSlot,
} from '../orbit/taskRouter';
import {
  computeEndpointHash,
  createDefaultSecurityPins,
  DEFAULT_APPROVED_CLOUD_ENDPOINTS,
  DEFAULT_APPROVED_LOCAL_ENDPOINTS,
  type SecurityPinStore,
} from '../orbit/security';
import { checkCloudHealth, probeLocalRuntime } from '../orbit/sendToOrbit';
import { getUiCopy } from '../orbit/uiCopy';
import { REPLY_LANGUAGE_OPTIONS } from '../orbit/promptPipeline';
import { detectHostedSandboxLoopbackBlock } from '../orbit/localLlm';

interface RouterViewProps {
  config: OrbitRouterConfig;
  onChangeConfig: (next: OrbitRouterConfig) => void;
  settings?: SettingsState;
  onChangeSettings?: (next: SettingsState) => void;
  onRouteLockChange?: (nextLock: RouteLockMode) => void;
  theme?: 'dark' | 'light';
  onChangeTheme?: (next: 'dark' | 'light') => void;
  isOnline?: boolean;
  detectedSurface: OrbitSurfaceDetection;
  surfacePreference: OrbitSurfacePreference;
  onChangeSurfacePreference: (pref: OrbitSurfacePreference) => void;
  sensorPrefs: OrbitSensorPreferences;
  onChangeSensorPrefs: (next: OrbitSensorPreferences) => void;
  sensorSnapshot: OrbitSensorSnapshot;
  fileIndex: OrbitFileIndex;
  onIndexBrowserFiles: (files: FileList | File[]) => Promise<void>;
  onClearFileIndex: () => void;
  onReplayIntro?: () => void;
  securityPins?: SecurityPinStore;
  securityLedgerCount?: number;
  lockdownActive?: boolean;
  storageKeyWarnings?: string[];
  onApproveEndpoint?: (url: string, kind: 'cloud' | 'local') => void;
  onRemoveEndpointPin?: (url: string, kind: 'cloud' | 'local') => void;
  onLockdown?: () => void;
  onResumeLockdown?: () => void;
  onOpenSecurityLog?: () => void;
  deviceTierReport?: DeviceTierReport;
  runtimeReport?: AppRuntimeReport;
  onClearAppData?: () => void;
  onLocalProbeResult?: (result: LocalProbeResponse) => void;
}

const SURFACE_LABELS: Record<OrbitSurface, string> = {
  pc: 'PC',
  phone: 'Phone',
  commute: 'Car',
};

export function RouterView({
  config,
  onChangeConfig,
  settings = DEFAULT_SETTINGS_STATE,
  onChangeSettings,
  onRouteLockChange,
  theme = 'dark',
  onChangeTheme,
  isOnline = true,
  detectedSurface,
  surfacePreference,
  onChangeSurfacePreference,
  sensorPrefs,
  onChangeSensorPrefs,
  sensorSnapshot,
  fileIndex,
  onIndexBrowserFiles,
  onClearFileIndex,
  onReplayIntro,
  securityPins,
  securityLedgerCount = 0,
  lockdownActive = false,
  storageKeyWarnings = [],
  onApproveEndpoint,
  onRemoveEndpointPin,
  onLockdown,
  onResumeLockdown,
  onOpenSecurityLog,
  deviceTierReport,
  runtimeReport,
  onClearAppData,
  onLocalProbeResult,
}: RouterViewProps) {
  const effectivePins = useMemo(
    () => securityPins ?? createDefaultSecurityPins(),
    [securityPins]
  );
  const [cloudResult, setCloudResult] = useState<CloudHealthResponse | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [localResult, setLocalResult] = useState<LocalProbeResponse | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [voiceTested, setVoiceTested] = useState(false);
  const [indexingBusy, setIndexingBusy] = useState(false);
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [clearedDataNotice, setClearedDataNotice] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  const routeGuard = useMemo(
    () =>
      getRouteGuardStatus({
        routeLock: settings.privacyCeiling.routeLock,
        isOnline,
        defaultRoute: config.defaultRoute,
        cloudBoostEnabled: config.cloudBoostEnabled,
      }),
    [settings.privacyCeiling.routeLock, isOnline, config.defaultRoute, config.cloudBoostEnabled]
  );

  const updateSettings = (updater: (prev: SettingsState) => SettingsState) => {
    onChangeSettings?.(updater(settings));
  };
  const technicalWords = Boolean(settings.technicalWords);
  const copy = getUiCopy(technicalWords);

  const voiceSettings: OrbitVoiceConfig = {
    presetId: config.voice?.presetId ?? 'jarvis-deep',
    wakeWordEnabled: config.voice?.wakeWordEnabled ?? false,
    ttsEnabled: config.voice?.ttsEnabled ?? true,
    silenceDelayMs: clampSilenceDelayMs(config.voice?.silenceDelayMs ?? DEFAULT_VOICE_SILENCE_MS),
    locale: config.voice?.locale ?? 'en-PH',
    rawMicMode: Boolean(config.voice?.rawMicMode),
    preferredVoiceURI: config.voice?.preferredVoiceURI ?? '',
    allowBrowserTts: Boolean(config.voice?.allowBrowserTts),
    endGraceMs: clampEndGraceMs(config.voice?.endGraceMs ?? DEFAULT_VOICE_END_GRACE_MS),
    holdToTalk: Boolean(config.voice?.holdToTalk),
  };

  const [voiceTestBlocked, setVoiceTestBlocked] = useState(false);

  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoiceLike[]>([]);
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    const loadVoices = () => {
      try {
        setAvailableVoices(synth.getVoices() ?? []);
      } catch {
        setAvailableVoices([]);
      }
    };
    loadVoices();
    synth.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      synth.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, []);

  const englishVoices = useMemo(
    () =>
      listAvailableEnglishVoices(
        availableVoices,
        getVoicePreset(voiceSettings.presetId),
        voiceSettings.locale
      ),
    [availableVoices, voiceSettings.presetId, voiceSettings.locale]
  );

  const activeAutoVoice = useMemo(
    () =>
      selectSpeechSynthesisVoice(availableVoices, getVoicePreset(voiceSettings.presetId), {
        preferredVoiceURI: voiceSettings.preferredVoiceURI,
        preferredLocale: voiceSettings.locale,
      }),
    [availableVoices, voiceSettings.presetId, voiceSettings.preferredVoiceURI, voiceSettings.locale]
  );

  const taskRouterConfig =
    settings.taskRouter ??
    createDefaultTaskRouterConfig(config.cloudModel, config.local.modelAlias);

  const updateTaskSlot = (intent: OrbitTaskIntent, patch: Partial<TaskModelSlot>) => {
    updateSettings((prev) => {
      const current =
        prev.taskRouter ??
        createDefaultTaskRouterConfig(config.cloudModel, config.local.modelAlias);
      const nextSlot: TaskModelSlot = {
        ...current.slots[intent],
        ...patch,
      };
      // Enforce zero-cost safety: only permit enabling freeEnabled for explicit :free / openrouter/free
      if (nextSlot.freeEnabled && !isSafeFreeTierModel(nextSlot.freeModel)) {
        nextSlot.freeEnabled = false;
      }
      return {
        ...prev,
        taskRouter: {
          ...current,
          slots: {
            ...current.slots,
            [intent]: nextSlot,
          },
        },
      };
    });
  };

  const updateVoice = (patch: Partial<OrbitVoiceConfig>) => {
    onChangeConfig({
      ...config,
      voice: {
        ...voiceSettings,
        ...patch,
      },
    });
  };

  const handleTestVoice = () => {
    const res = orbitVoiceController.speak(
      'Right away, Sir. O.R.B.I.T. systems are online and standing by.',
      {
        owner: 'test',
        voiceConfig: voiceSettings,
        enabled: true,
        interrupt: true,
      }
    );
    if (!res.ok && res.blockedReason === 'tts_fallback_blocked') {
      setVoiceTestBlocked(true);
      setTimeout(() => setVoiceTestBlocked(false), 3200);
      return;
    }
    setVoiceTestBlocked(false);
    setVoiceTested(true);
    setTimeout(() => setVoiceTested(false), 1800);
  };

  const llamaCommand = useMemo(() => buildLlamaServerCommand(config.local), [config.local]);
  const endpointValid = useMemo(
    () => isSafeLocalEndpoint(config.local.endpointUrl),
    [config.local.endpointUrl]
  );
  const visionReady = useMemo(() => isLocalVisionReady(config.local), [config.local]);

  const runCloudCheck = async () => {
    setCloudBusy(true);
    const res = await checkCloudHealth();
    setCloudResult(res);
    setCloudBusy(false);
  };

  const runLocalProbe = async () => {
    setLocalBusy(true);
    const res = await probeLocalRuntime(config.local.endpointUrl);
    setLocalResult(res);
    onLocalProbeResult?.(res);
    setLocalBusy(false);
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(llamaCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      setCopiedCmd(false);
    }
  };

  const updateLocal = (patch: Partial<OrbitRouterConfig['local']>, keepProfile = false) => {
    onChangeConfig({
      ...config,
      local: {
        ...config.local,
        ...(keepProfile ? {} : { profileId: 'custom' as const }),
        ...patch,
      },
    });
  };

  const selectPreset = (presetId: Exclude<OrbitDeviceProfileId, 'custom'>) => {
    onChangeConfig({
      ...config,
      local: applyDevicePreset(config.local, presetId),
    });
  };

  const handleRouteChange = (nextRoute: OrbitRouteMode) => {
    const synced = reconcileRouteAndBoost(nextRoute, config.cloudBoostEnabled, 'route');
    onChangeConfig({
      ...config,
      defaultRoute: synced.route,
      cloudBoostEnabled: synced.cloudBoostEnabled,
    });
  };

  const handleBoostToggle = (checked: boolean) => {
    const synced = reconcileRouteAndBoost(config.defaultRoute, checked, 'boost');
    onChangeConfig({
      ...config,
      defaultRoute: synced.route,
      cloudBoostEnabled: synced.cloudBoostEnabled,
    });
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6 sm:py-8 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
      <div className="max-w-4xl mx-auto space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-5">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
              Router & Connections
            </h1>
            <p className="text-sm text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
              Configure your local model endpoint (llama.cpp or LM Studio) and how O.R.B.I.T. balances offline inference with Cloud Gemini when online.
            </p>
          </div>

          {onReplayIntro && (
            <button
              type="button"
              onClick={onReplayIntro}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Replay Intro</span>
            </button>
          )}
        </div>

        {/* Live Endpoint Checks */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[var(--ink-muted)]">
                  {technicalWords ? 'Cloud Model' : 'Online Brain'}
                </p>
                <span
                  data-testid="router-cloud-policy-badge"
                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-mono font-medium text-[var(--accent)]"
                >
                  {technicalWords ? 'Managed · Safety Active' : 'Online · Safe'}
                </span>
              </div>
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                Gemini ({config.cloudModel})
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                {technicalWords
                  ? 'Used automatically in Auto mode when online, or as fallback in Offline-First mode when Cloud Boost is on. Provider safety rules always apply.'
                  : 'Used when Wi-Fi is on, or as a backup when you allow online help.'}
              </p>
            </div>

            <button
              type="button"
              onClick={runCloudCheck}
              disabled={cloudBusy}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-[var(--accent-ink)] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>{cloudBusy ? 'Checking...' : 'Check Cloud'}</span>
            </button>

            {cloudResult && (
              <div className="text-xs border-t border-[var(--border-hairline)] pt-3 space-y-1 tabular-nums">
                <div
                  className={`flex items-center gap-1.5 font-medium ${
                    cloudResult.cloudConfigured ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'
                  }`}
                >
                  {cloudResult.cloudConfigured ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {cloudResult.cloudConfigured
                      ? `Ready (${cloudResult.latencyMs ?? 0} ms)`
                      : 'Cloud key not configured'}
                  </span>
                </div>
                {cloudResult.error && <p className="text-[var(--ink-muted)]">{cloudResult.error}</p>}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[var(--ink-muted)]">
                  {technicalWords ? 'Optional Local AI Server' : 'Optional Local AI Add-On'}
                </p>
                <span
                  data-testid="router-local-policy-badge"
                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-emerald-600/35 dark:border-emerald-400/40 bg-emerald-500/12 dark:bg-emerald-500/10 text-[10px] font-mono font-medium text-emerald-800 dark:text-emerald-300"
                >
                  {technicalWords ? 'Optional · Device-Dependent' : 'Optional · Device-Dependent'}
                </span>
              </div>
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                {config.local.quantLabel}
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                {technicalWords ? 'OpenAI-compatible endpoint:' : 'Local AI address:'}{' '}
                <code className="font-mono break-all">{config.local.endpointUrl}</code>.
              </p>
              <p
                data-testid="router-local-optional-note"
                className="text-[11px] text-[var(--ink-muted)] leading-relaxed"
              >
                Optional add-on — not required to open O.R.B.I.T. Without a local server, Lite Offline Mode keeps saved notes, checklists, cached status, and / commands working. Low-RAM phones (like Redmi 7A) work best in Lite Offline or Cloud, while heavier devices can run local .gguf models.
              </p>
            </div>

            <button
              type="button"
              data-testid="router-check-local-btn"
              onClick={runLocalProbe}
              disabled={localBusy || !endpointValid}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] disabled:opacity-50 text-xs font-medium text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>
                {localBusy
                  ? 'Checking...'
                  : localResult && !localResult.reachable
                    ? 'Retry Local Server'
                    : 'Check Local Server'}
              </span>
            </button>

            {localResult && (
              <div className="text-xs border-t border-[var(--border-hairline)] pt-3 space-y-1 tabular-nums">
                <div
                  className={`flex items-center gap-1.5 font-medium ${
                    localResult.reachable ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'
                  }`}
                >
                  {localResult.reachable ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {localResult.reachable
                      ? `Connected (${localResult.latencyMs} ms)`
                      : 'Not running (Lite Offline Mode ready)'}
                  </span>
                </div>
                {localResult.models && localResult.models.length > 0 && (
                  <p className="text-[var(--ink-secondary)] font-mono truncate">
                    {localResult.models.join(', ')}
                  </p>
                )}
                {localResult.error && <p className="text-[var(--ink-muted)]">{localResult.error}</p>}
              </div>
            )}
          </div>
        </section>

        {/* Routing Policy */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
              Routing Policy
            </h2>
            <span
              className="inline-flex items-center px-2 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[11px] font-medium text-[var(--ink-secondary)]"
              title={`Detected environment: ${detectedSurface.reason}`}
            >
              Detected: {SURFACE_LABELS[detectedSurface.surface]} ({detectedSurface.reason})
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="router-default" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Default mode
              </label>
              <select
                id="router-default"
                value={config.defaultRoute}
                onChange={(e) => handleRouteChange(e.target.value as OrbitRouteMode)}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="auto">Auto (Cloud when online)</option>
                <option value="offline-first">Offline-First</option>
                <option value="local">Local Only</option>
                <option value="cloud">Cloud Only</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="router-speed" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Response speed
              </label>
              <select
                id="router-speed"
                value={config.speedMode}
                onChange={(e) =>
                  onChangeConfig({ ...config, speedMode: e.target.value as OrbitSpeedMode })
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="fast">Fast</option>
                <option value="balanced">Balanced</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="router-model" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Cloud model
              </label>
              <select
                id="router-model"
                value={config.cloudModel}
                onChange={(e) => onChangeConfig({ ...config, cloudModel: e.target.value })}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Fast)</option>
                <option value="gemini-helium">gemini-helium</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="router-device-surface" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Device layout & tone
              </label>
              <select
                id="router-device-surface"
                value={surfacePreference}
                onChange={(e) => onChangeSurfacePreference(e.target.value as OrbitSurfacePreference)}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="auto">Auto (Detected: {SURFACE_LABELS[detectedSurface.surface]})</option>
                <option value="pc">PC (Desktop layout)</option>
                <option value="phone">Phone (Compact & low-particle)</option>
                <option value="commute">Car (Short voice-friendly)</option>
              </select>
            </div>

            <div className="space-y-1 sm:col-span-2 max-w-xs">
              <label htmlFor="router-timeout" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Timeout (ms)
              </label>
              <input
                id="router-timeout"
                type="number"
                min={3000}
                max={60000}
                step={1000}
                value={config.timeoutMs}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    timeoutMs: Math.min(60000, Math.max(3000, Number(e.target.value) || 25000)),
                  })
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm font-mono tabular-nums text-[var(--ink-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2.5">
            <label className="inline-flex items-center gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={config.cloudBoostEnabled}
                onChange={(e) => handleBoostToggle(e.target.checked)}
                className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>Allow Cloud Boost when online</span>
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={config.allowFallback}
                onChange={(e) => onChangeConfig({ ...config, allowFallback: e.target.checked })}
                className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>Fall back automatically if the primary server is unreachable</span>
            </label>
          </div>

          <div
            data-testid="router-policy-boundary-note"
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)] leading-relaxed space-y-1"
          >
            <p className="font-medium text-[var(--ink-primary)]">
              {technicalWords ? 'Endpoint Policy & Persona Separation' : 'How Tone & Privacy Work Together'}
            </p>
            <p>
              {technicalWords ? (
                <>
                  O.R.B.I.T.’s J.A.R.V.I.S. tone only adjusts speaking style and brevity — it never alters backend filtering. Cloud (<span className="font-mono text-[var(--accent)]">managed</span>) requests send no uncensor overrides, and <span className="font-mono text-emerald-800 dark:text-emerald-300">local-custom</span> sessions never escalate to Cloud without your explicit action.
                </>
              ) : (
                <>
                  O.R.B.I.T.’s polite butler style only changes how replies sound. Online answers follow standard safety rules, and on-device chats never go online unless you ask.
                </>
              )}
            </p>
          </div>
        </section>

        {/* Privacy Ceiling, Route Lock, Brevity Budget, Context TTLs & Theme */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-5 shadow-[var(--shadow-panel)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                {copy.privacyAndLengthHeading}
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                {copy.privacyAndLengthSub}
              </p>
            </div>
            {routeGuard.badgeLabel && (
              <span
                data-testid="router-lock-badge"
                className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-mono font-medium ${
                  routeGuard.tone === 'warn'
                    ? 'border-[var(--status-warn)]/40 text-[var(--status-warn)] bg-[var(--surface-subtle)]'
                    : 'border-[var(--border-hud)] text-[var(--accent-primary)] bg-[var(--accent-soft)]'
                }`}
              >
                {technicalWords
                  ? routeGuard.badgeLabel
                  : routeGuard.badgeLabel.replace(/Cloud Locked/i, 'Online only').replace(/Local Locked/i, 'Offline only').replace(/Queued/i, 'Saved offline')}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="settings-route-lock" className="block text-xs font-medium text-[var(--ink-secondary)]">
                {copy.modeLabel}
              </label>
              <select
                id="settings-route-lock"
                value={settings.privacyCeiling.routeLock}
                onChange={(e) => {
                  const nextLock = e.target.value as RouteLockMode;
                  if (onRouteLockChange) {
                    onRouteLockChange(nextLock);
                  } else {
                    updateSettings((prev) => ({
                      ...prev,
                      privacyCeiling: { ...prev.privacyCeiling, routeLock: nextLock },
                    }));
                  }
                }}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="auto">{copy.modeOptionAuto}</option>
                <option value="cloud-only">{copy.modeOptionCloudOnly}</option>
                <option value="local-only">{copy.modeOptionLocalOnly}</option>
                <option value="queue-offline">{copy.modeOptionQueueOffline}</option>
              </select>
              <p className="text-[11px] text-[var(--ink-muted)]">{copy.modeHelper}</p>
            </div>

            {onChangeTheme && (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {technicalWords ? 'Console theme' : 'Look & feel'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="theme-pick-dark"
                    onClick={() => onChangeTheme('dark')}
                    className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                      theme === 'dark'
                        ? 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {copy.darkThemeName}
                  </button>
                  <button
                    type="button"
                    data-testid="theme-pick-light"
                    onClick={() => onChangeTheme('light')}
                    className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                      theme === 'light'
                        ? 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {copy.lightThemeName}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm text-[var(--ink-primary)]">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.privacyCeiling.allowLocationToCloud}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    privacyCeiling: { ...prev.privacyCeiling, allowLocationToCloud: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.allowLocationLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.allowLocationHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.privacyCeiling.allowClipboardToCloud}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    privacyCeiling: { ...prev.privacyCeiling, allowClipboardToCloud: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.allowClipboardLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.allowClipboardHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.privacyCeiling.allowFileIndexToCloud}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    privacyCeiling: { ...prev.privacyCeiling, allowFileIndexToCloud: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.allowFilesLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.allowFilesHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.privacyCeiling.telemetryEnabled}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    privacyCeiling: { ...prev.privacyCeiling, telemetryEnabled: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.showDiagnosticsLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.showDiagnosticsHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)]">
              <input
                type="checkbox"
                data-testid="settings-technical-words-toggle"
                checked={technicalWords}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    technicalWords: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.technicalWordsLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.technicalWordsHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)]">
              <input
                type="checkbox"
                data-testid="settings-deep-check-toggle"
                checked={Boolean(settings.deepCheckEnabled)}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    deepCheckEnabled: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.deepCheckLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.deepCheckHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)]">
              <input
                type="checkbox"
                data-testid="settings-auto-compact-toggle"
                checked={settings.autoCompactLongChats !== false}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    autoCompactLongChats: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.autoCompactLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.autoCompactHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)]">
              <input
                type="checkbox"
                data-testid="settings-auto-memory-toggle"
                checked={settings.autoLearnMemories !== false}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    autoLearnMemories: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.autoLearnMemoryLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.autoLearnMemoryHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)] sm:col-span-2">
              <input
                type="checkbox"
                data-testid="settings-speak-status-toggle"
                checked={resolveReadStatusOutLoud(settings, voiceSettings)}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    speakStatusReports: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.speakStatusReportsLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.speakStatusReportsHelp}</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-[var(--border-hairline)] sm:col-span-2">
              <input
                type="checkbox"
                data-testid="settings-show-reasoning-toggle"
                checked={Boolean(settings.showReasoningDebug)}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    showReasoningDebug: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-4 w-4"
              />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">{copy.showReasoningDebugLabel}</span>
                <span className="block text-[11px] text-[var(--ink-muted)]">{copy.showReasoningDebugHelp}</span>
              </span>
            </label>
            <div className="sm:col-span-2 pt-2 border-t border-[var(--border-hairline)] grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="settings-reply-language"
                  className="block text-xs font-medium text-[var(--ink-secondary)]"
                >
                  {copy.replyLanguageLabel}
                </label>
                <select
                  id="settings-reply-language"
                  data-testid="settings-reply-language-select"
                  value={settings.replyLanguage ?? 'auto'}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      replyLanguage: e.target.value as OrbitReplyLanguage,
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
                >
                  {REPLY_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[var(--ink-muted)]">{copy.replyLanguageHelp}</p>
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                {copy.replyLengthHeading}
              </h3>
              <label className="inline-flex items-center gap-2 text-xs text-[var(--ink-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.brevityBudget.conciseOnly}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      brevityBudget: { ...prev.brevityBudget, conciseOnly: e.target.checked },
                    }))
                  }
                  className="rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] h-3.5 w-3.5"
                />
                <span>{copy.shortRepliesOnlyLabel}</span>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.maxLengthLabel}</span>
                <input
                  type="number"
                  min={96}
                  max={2048}
                  step={32}
                  value={settings.brevityBudget.maxTokens}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      brevityBudget: {
                        ...prev.brevityBudget,
                        maxTokens: Math.min(2048, Math.max(96, Number(e.target.value) || 512)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.maxSpokenLabel}</span>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={settings.brevityBudget.maxSpokenSentences}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      brevityBudget: {
                        ...prev.brevityBudget,
                        maxSpokenSentences: Math.min(6, Math.max(1, Number(e.target.value) || 3)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.maxCodeLinesLabel}</span>
                <input
                  type="number"
                  min={15}
                  max={400}
                  step={5}
                  value={settings.brevityBudget.maxCodeLines}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      brevityBudget: {
                        ...prev.brevityBudget,
                        maxCodeLines: Math.min(400, Math.max(15, Number(e.target.value) || 80)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
            </div>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              {copy.infoFreshnessHeading}
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.weatherRefreshLabel}</span>
                <input
                  type="number"
                  min={60}
                  max={7200}
                  step={60}
                  value={settings.contextTTLs.weatherSeconds}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      contextTTLs: {
                        ...prev.contextTTLs,
                        weatherSeconds: Math.min(7200, Math.max(60, Number(e.target.value) || 900)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.locationRefreshLabel}</span>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  step={30}
                  value={settings.contextTTLs.locationSeconds}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      contextTTLs: {
                        ...prev.contextTTLs,
                        locationSeconds: Math.min(3600, Math.max(30, Number(e.target.value) || 300)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.errorRefreshLabel}</span>
                <input
                  type="number"
                  min={30}
                  max={7200}
                  step={30}
                  value={settings.contextTTLs.errorSeconds}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      contextTTLs: {
                        ...prev.contextTTLs,
                        errorSeconds: Math.min(7200, Math.max(30, Number(e.target.value) || 600)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">{copy.longTermMemoryLabel}</span>
                <input
                  type="number"
                  min={1}
                  max={8760}
                  step={24}
                  value={settings.contextTTLs.longTermHours}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      contextTTLs: {
                        ...prev.contextTTLs,
                        longTermHours: Math.min(8760, Math.max(1, Number(e.target.value) || 168)),
                      },
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>
            </div>
          </div>

          <div
            data-testid="router-personalization-performance"
            className="border-t border-[var(--border-hairline)] pt-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Personalization &amp; Device Tier
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {runtimeReport && (
                  <span
                    data-testid="app-runtime-tag"
                    className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-mono font-medium text-[var(--accent-primary)]"
                  >
                    {runtimeReport.shortTag}
                  </span>
                )}
                {deviceTierReport && (
                  <span
                    data-testid="device-tier-status-badge"
                    className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium ${
                      deviceTierReport.lowEnd
                        ? 'border-[var(--status-warn)]/40 bg-[var(--surface-subtle)] text-[var(--status-warn)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    {deviceTierReport.lowEnd ? 'Low-End Guardrails Active' : 'Standard Performance Tier'}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">Creator title</span>
                <input
                  id="settings-user-title"
                  type="text"
                  maxLength={48}
                  value={settings.userTitle}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      userTitle: e.target.value,
                    }))
                  }
                  placeholder="Mr. Cortez"
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">Max screenshots per prompt</span>
                <input
                  id="settings-max-attachments"
                  type="number"
                  min={1}
                  max={12}
                  value={settings.maxAttachments}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      maxAttachments: Math.min(12, Math.max(1, Math.round(Number(e.target.value) || 12))),
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-primary)]"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-[var(--ink-secondary)] block">Low-End / Legacy APK</span>
                <select
                  id="settings-low-end-mode"
                  value={settings.lowEndMode}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      lowEndMode: e.target.value as LowEndModePreference,
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] pl-2.5 pr-7 py-1.5 text-[var(--ink-primary)] cursor-pointer"
                >
                  <option value="auto">Auto (Detect device)</option>
                  <option value="on">Force On (Redmi 7A safe)</option>
                  <option value="off">Off (Full effects)</option>
                </select>
              </label>
            </div>

            {deviceTierReport && (
              <p
                data-testid="device-tier-summary"
                className="text-[11px] font-mono text-[var(--ink-muted)] leading-relaxed"
              >
                {deviceTierReport.deviceMemoryGb ? `${deviceTierReport.deviceMemoryGb} GB RAM` : 'RAM unknown'}
                {' · '}
                {deviceTierReport.hardwareConcurrency ? `${deviceTierReport.hardwareConcurrency} cores` : 'Cores unknown'}
                {' · '}
                {deviceTierReport.hasSpeechRecognition ? 'STT ready' : 'STT fallback'}
                {' · '}
                {deviceTierReport.hasLiveAudio ? 'Live Audio ready' : 'Live Audio fallback'}
                {runtimeReport ? ` · ${runtimeReport.storageLabel}` : ''}
                {deviceTierReport.reasons.length > 0 ? ` — ${deviceTierReport.reasons.join(', ')}` : ''}
              </p>
            )}
            {runtimeReport && (
              <p
                data-testid="app-runtime-capability-hint"
                className="text-[11px] text-[var(--ink-secondary)] leading-relaxed"
              >
                {runtimeReport.capabilityHint}
              </p>
            )}
            {onClearAppData && (
              <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {clearedDataNotice
                    ? 'Saved chats, notes, and app preferences cleared from this device.'
                    : 'Reset chats, saved memories, custom shortcuts, and preferences stored on this device.'}
                </span>
                {confirmClearData ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="confirm-clear-app-data-btn"
                      onClick={() => {
                        onClearAppData();
                        setConfirmClearData(false);
                        setClearedDataNotice(true);
                      }}
                      className="px-2.5 py-1 rounded-md border border-red-600/50 bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                    >
                      Confirm clear
                    </button>
                    <button
                      type="button"
                      data-testid="cancel-clear-app-data-btn"
                      onClick={() => setConfirmClearData(false)}
                      className="px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="clear-app-data-btn"
                    onClick={() => {
                      setClearedDataNotice(false);
                      setConfirmClearData(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)] hover:text-red-600 hover:border-red-500/40 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{copy.clearAppDataLabel}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Task-Aware Model Router */}
        <section
          data-testid="router-task-aware-section"
          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4 shadow-[var(--shadow-panel)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                {copy.taskRouterHeading}
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
                {copy.taskRouterSub}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--ink-primary)] cursor-pointer shrink-0">
              <input
                type="checkbox"
                data-testid="task-router-enabled-toggle"
                checked={taskRouterConfig.enabled}
                onChange={(e) =>
                  updateSettings((prev) => ({
                    ...prev,
                    taskRouter: {
                      ...(prev.taskRouter ??
                        createDefaultTaskRouterConfig(config.cloudModel, config.local.modelAlias)),
                      enabled: e.target.checked,
                    },
                  }))
                }
                className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>Auto-route by task</span>
            </label>
          </div>

          <div className="space-y-2.5">
            {TASK_INTENTS.map((intent) => {
              const slot = taskRouterConfig.slots[intent];
              const freeValid = isSafeFreeTierModel(slot.freeModel);
              return (
                <div
                  key={intent}
                  data-testid={`task-slot-${intent}`}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--ink-primary)]">
                        {TASK_INTENT_LABELS[intent]}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                        {intent}
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(slot.freeEnabled && freeValid)}
                        disabled={!freeValid}
                        onChange={(e) => updateTaskSlot(intent, { freeEnabled: e.target.checked })}
                        className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-3.5 w-3.5 disabled:opacity-40"
                      />
                      <span>Use free slot</span>
                      <span className="px-1.5 py-0.5 rounded-full border border-[var(--status-warn)]/40 text-[9px] font-mono text-[var(--status-warn)]">
                        {copy.freeSlotTag}
                      </span>
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    <label className="space-y-1">
                      <span className="text-[10px] font-mono text-[var(--ink-muted)] block">
                        {copy.cloudSlotLabel}
                      </span>
                      <input
                        type="text"
                        value={slot.cloudModel}
                        onChange={(e) => updateTaskSlot(intent, { cloudModel: e.target.value })}
                        className="w-full rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 font-mono text-[11px] text-[var(--ink-primary)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] font-mono text-[var(--ink-muted)] block">
                        {copy.localSlotLabel}
                      </span>
                      <input
                        type="text"
                        value={slot.localModel}
                        onChange={(e) => updateTaskSlot(intent, { localModel: e.target.value })}
                        className="w-full rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 font-mono text-[11px] text-[var(--ink-primary)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] font-mono text-[var(--ink-muted)] block">
                        {copy.freeSlotLabel}
                      </span>
                      <input
                        type="text"
                        value={slot.freeModel ?? ''}
                        onChange={(e) => updateTaskSlot(intent, { freeModel: e.target.value })}
                        placeholder="openrouter/free"
                        className={`w-full rounded border bg-[var(--surface-panel)] px-2 py-1 font-mono text-[11px] text-[var(--ink-primary)] ${
                          slot.freeModel && !freeValid
                            ? 'border-[var(--status-err)]'
                            : 'border-[var(--border-hairline)]'
                        }`}
                      />
                    </label>
                  </div>
                  {slot.freeModel && !freeValid && (
                    <p className="text-[10px] text-[var(--status-err)]">
                      Only zero-cost models (<code className="font-mono">openrouter/free</code> or ending in <code className="font-mono">:free</code>) are permitted here.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Security & Hijack Detection */}
        <section
          data-testid="router-security-section"
          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-5 shadow-[var(--shadow-panel)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                  {copy.securityHeading}
                </h2>
                <span
                  data-testid="router-security-status-badge"
                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium ${
                    lockdownActive
                      ? 'border-red-500/45 bg-red-500/12 text-red-800 dark:text-red-300'
                      : 'border-emerald-600/35 dark:border-emerald-400/40 bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                  }`}
                >
                  {lockdownActive ? copy.securityPausedBadge : copy.securityActiveBadge}
                </span>
              </div>
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                {copy.securitySub}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onOpenSecurityLog && (
                <button
                  type="button"
                  data-testid="open-security-log-btn"
                  onClick={onOpenSecurityLog}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>{technicalWords ? `Security Log (${securityLedgerCount})` : `Safety Log (${securityLedgerCount})`}</span>
                </button>
              )}

              {lockdownActive ? (
                onResumeLockdown && (
                  <button
                    type="button"
                    data-testid="router-resume-btn"
                    onClick={onResumeLockdown}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-600/45 bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Resume Operations</span>
                  </button>
                )
              ) : (
                onLockdown && (
                  <button
                    type="button"
                    data-testid="router-lockdown-btn"
                    onClick={onLockdown}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-red-600/50 bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Lockdown (Freeze)</span>
                  </button>
                )
              )}
            </div>
          </div>

          {/* Auth & Storage Hygiene */}
          <div
            data-testid="storage-hygiene-card"
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3.5 py-2.5 text-xs space-y-1"
          >
            <div className="flex items-center justify-between gap-2 font-medium text-[var(--ink-primary)]">
              <span className="inline-flex items-center gap-2">
                {storageKeyWarnings.length > 0 ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-300 shrink-0" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 shrink-0" />
                )}
                <span>{copy.storageHygieneTitle}</span>
              </span>
              {runtimeReport && (
                <span className="text-[10px] font-mono text-[var(--ink-muted)]">
                  {runtimeReport.storageLabel}
                </span>
              )}
            </div>
            {storageKeyWarnings.length > 0 ? (
              <p className="text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
                {copy.storageHygieneWarnPrefix}{' '}
                <span className="font-mono">{storageKeyWarnings.join(', ')}</span>. Move secrets to the server proxy or secure native storage.
              </p>
            ) : (
              <p className="text-[11px] text-[var(--ink-secondary)] leading-relaxed">
                {copy.storageHygieneClean}
              </p>
            )}
          </div>

          {/* Pinned Endpoint Allowlist */}
          <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Pinned Endpoint Allowlist
              </h3>
              {onApproveEndpoint &&
                config.local.endpointUrl.trim() &&
                !effectivePins.approvedLocalEndpoints.some(
                  (u) => u.trim().replace(/\/+$/, '').toLowerCase() ===
                    config.local.endpointUrl.trim().replace(/\/+$/, '').toLowerCase()
                ) && (
                  <button
                    type="button"
                    data-testid="router-pin-current-endpoint-btn"
                    onClick={() => onApproveEndpoint(config.local.endpointUrl, 'local')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-600/40 bg-emerald-500/12 text-[11px] font-medium text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>Pin Current Local URL</span>
                  </button>
                )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-[var(--ink-secondary)]">Cloud Endpoints</p>
                {effectivePins.approvedCloudEndpoints.map((url) => {
                  const isDefault = DEFAULT_APPROVED_CLOUD_ENDPOINTS.includes(url);
                  const hash = effectivePins.endpointHashes[url] ?? computeEndpointHash(url);
                  return (
                    <div
                      key={`cloud-${url}`}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-mono text-[var(--ink-primary)] truncate">{url}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[10px] text-[var(--ink-muted)]">{hash}</span>
                        {!isDefault && onRemoveEndpointPin && (
                          <button
                            type="button"
                            onClick={() => onRemoveEndpointPin(url, 'cloud')}
                            aria-label={`Remove pinned cloud endpoint ${url}`}
                            className="p-0.5 text-[var(--ink-muted)] hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-[var(--ink-secondary)]">Local / LAN Endpoints</p>
                {effectivePins.approvedLocalEndpoints.map((url) => {
                  const isDefault = DEFAULT_APPROVED_LOCAL_ENDPOINTS.includes(url);
                  const hash = effectivePins.endpointHashes[url] ?? computeEndpointHash(url);
                  return (
                    <div
                      key={`local-${url}`}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-mono text-[var(--ink-primary)] truncate">{url}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[10px] text-[var(--ink-muted)]">{hash}</span>
                        {!isDefault && onRemoveEndpointPin && (
                          <button
                            type="button"
                            onClick={() => onRemoveEndpointPin(url, 'local')}
                            aria-label={`Remove pinned local endpoint ${url}`}
                            className="p-0.5 text-[var(--ink-muted)] hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* J.A.R.V.I.S. Voice Persona & Wake Word */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                Voice Persona & Wake Word
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
                Configure O.R.B.I.T.’s calm British butler voice register for Live Voice and offline TTS, or enable optional hands-free “Hey O.R.B.I.T.” listening.
              </p>
            </div>
            <button
              type="button"
              data-testid="router-test-voice-btn"
              onClick={handleTestVoice}
              aria-label="Test voice"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{voiceTested ? copy.testVoicePlayingLabel : copy.testVoiceLabel}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
            <div className="sm:col-span-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3.5 space-y-1.5">
              <label
                htmlFor="router-allow-browser-tts"
                className="inline-flex items-start gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <input
                  id="router-allow-browser-tts"
                  data-testid="router-allow-browser-tts"
                  type="checkbox"
                  checked={Boolean(voiceSettings.allowBrowserTts)}
                  onChange={(e) => {
                    setVoiceTestBlocked(false);
                    updateVoice({ allowBrowserTts: e.target.checked });
                  }}
                  className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>
                  <span className="block font-medium">{copy.allowBrowserTtsLabel}</span>
                  <span className="block text-xs text-[var(--ink-muted)]">
                    {copy.allowBrowserTtsHelp}
                  </span>
                </span>
              </label>
              {voiceTestBlocked && (
                <p
                  data-testid="router-voice-blocked-note"
                  className="text-xs font-medium text-[var(--status-warn)] pl-6"
                >
                  {copy.browserTtsBlockedNote}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label htmlFor="router-voice-picker" className="block text-xs font-medium text-[var(--ink-secondary)]">
                {copy.voicePickerLabel}
              </label>
              <select
                id="router-voice-picker"
                data-testid="router-voice-picker"
                disabled={!voiceSettings.allowBrowserTts}
                value={voiceSettings.preferredVoiceURI ?? ''}
                onChange={(e) =>
                  updateVoice({ preferredVoiceURI: e.target.value })
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
              >
                <option value="">{copy.voiceAutoOption}</option>
                {englishVoices.map((v) => (
                  <option key={v.voiceURI || v.name} value={v.voiceURI || v.name}>
                    {formatVoiceOptionLabel(v)}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[var(--ink-muted)]">
                {!voiceSettings.allowBrowserTts
                  ? 'Used only if backup phone/system voice is turned on above.'
                  : activeAutoVoice
                    ? `Using: ${formatVoiceOptionLabel(activeAutoVoice)}`
                    : copy.voicePickerHelp}
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="router-voice-preset" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Voice style
              </label>
              <select
                id="router-voice-preset"
                value={voiceSettings.presetId}
                onChange={(e) =>
                  updateVoice({ presetId: e.target.value as OrbitVoicePresetId })
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                {VOICE_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label} ({preset.geminiVoiceName})
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[var(--ink-muted)]">
                {getVoicePreset(voiceSettings.presetId).subtitle}
              </p>
            </div>

            <div className="space-y-2.5 pt-1 sm:pt-5">
              <label
                htmlFor="router-wake-word"
                className="inline-flex items-start gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <input
                  id="router-wake-word"
                  type="checkbox"
                  checked={voiceSettings.wakeWordEnabled}
                  onChange={(e) => updateVoice({ wakeWordEnabled: e.target.checked })}
                  className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>
                  <span className="block font-medium">Wake Word (Hey O.R.B.I.T.)</span>
                  <span className="block text-xs text-[var(--ink-muted)]">
                    Off by default to save battery. Triggers Live Voice hands-free while open or via Android native wake bridge.
                  </span>
                </span>
              </label>

              <label
                htmlFor="router-voice-tts"
                className="inline-flex items-center gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <input
                  id="router-voice-tts"
                  type="checkbox"
                  checked={voiceSettings.ttsEnabled}
                  onChange={(e) => updateVoice({ ttsEnabled: e.target.checked })}
                  className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>Speak replies automatically in Voice Mode</span>
              </label>
            </div>

            {/* Configurable End-of-Turn Pause Delay (1s..15s, default 7s) */}
            <div className="sm:col-span-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="router-silence-delay"
                  className="text-xs font-medium text-[var(--ink-primary)]"
                >
                  End-of-turn pause delay
                </label>
                <span
                  data-testid="router-silence-delay-value"
                  className="text-xs font-mono font-semibold text-[var(--accent)] tabular-nums"
                >
                  {formatSilenceSeconds(voiceSettings.silenceDelayMs)}
                </span>
              </div>
              <input
                id="router-silence-delay"
                type="range"
                min={1000}
                max={15000}
                step={500}
                value={voiceSettings.silenceDelayMs}
                onChange={(e) =>
                  updateVoice({ silenceDelayMs: clampSilenceDelayMs(Number(e.target.value)) })
                }
                className="w-full accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                <span>1s (Quick)</span>
                <span>Default: 7s (Mid-thought safe)</span>
                <span>15s (Long pause)</span>
              </div>
            </div>

            {/* Configurable End-of-Speech Grace Delay (250ms..3000ms, default 900ms) */}
            <div className="sm:col-span-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="router-end-grace-delay"
                  className="text-xs font-medium text-[var(--ink-primary)]"
                >
                  End-of-speech grace delay
                </label>
                <span
                  data-testid="router-end-grace-delay-value"
                  className="text-xs font-mono font-semibold text-[var(--accent)] tabular-nums"
                >
                  {formatGraceDelayMs(voiceSettings.endGraceMs ?? DEFAULT_VOICE_END_GRACE_MS)}
                </span>
              </div>
              <input
                id="router-end-grace-delay"
                data-testid="router-end-grace-delay"
                type="range"
                min={250}
                max={3000}
                step={50}
                value={clampEndGraceMs(voiceSettings.endGraceMs)}
                onChange={(e) =>
                  updateVoice({ endGraceMs: clampEndGraceMs(Number(e.target.value)) })
                }
                className="w-full accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                <span>250 ms (Fast)</span>
                <span>Default: 900 ms (Keeps final words)</span>
                <span>3s (Extra wait)</span>
              </div>
              <p className="text-[11px] text-[var(--ink-muted)]">
                Extra wait after speech ends before locking the last word so trailing syllables are not clipped.
              </p>
            </div>

            {/* Voice Locale & Raw Mic Capture Controls */}
            <div className="space-y-1">
              <label htmlFor="router-voice-locale" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Voice Locale (STT)
              </label>
              <select
                id="router-voice-locale"
                data-testid="router-voice-locale"
                value={voiceSettings.locale ?? 'en-PH'}
                onChange={(e) =>
                  updateVoice({
                    locale: e.target.value as OrbitVoiceConfig['locale'],
                  })
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] pl-3 pr-8 py-2 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                {VOICE_LOCALE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[var(--ink-muted)]">
                Defaults to en-PH with automatic fallback to en-US if unsupported.
              </p>
            </div>

            <div className="space-y-3 pt-1 sm:pt-5">
              <label
                htmlFor="router-raw-mic"
                className="inline-flex items-start gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <input
                  id="router-raw-mic"
                  data-testid="router-raw-mic"
                  type="checkbox"
                  checked={Boolean(voiceSettings.rawMicMode)}
                  onChange={(e) => updateVoice({ rawMicMode: e.target.checked })}
                  className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>
                  <span className="block font-medium">Low-Noise / Raw Mic</span>
                  <span className="block text-xs text-[var(--ink-muted)]">
                    Disables aggressive noise suppression if soft opening syllables get clipped. Keeps auto-gain and echo cancellation on.
                  </span>
                </span>
              </label>

              <label
                htmlFor="router-hold-to-talk"
                className="inline-flex items-start gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer"
              >
                <input
                  id="router-hold-to-talk"
                  data-testid="router-hold-to-talk"
                  type="checkbox"
                  checked={Boolean(voiceSettings.holdToTalk)}
                  onChange={(e) => updateVoice({ holdToTalk: e.target.checked })}
                  className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>
                  <span className="block font-medium">Hold-to-Talk (Noisy / Low-End Devices)</span>
                  <span className="block text-xs text-[var(--ink-muted)]">
                    Hold the mic button while speaking and release when finished so background noise or short pauses never clip words.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* Opt-In Local Sensor Signals */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)] inline-flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--accent)]" />
                <span>Device Signals (Opt-In & Safe)</span>
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
                Permission-gated hardware awareness. Only brief non-raw summaries are shared when relevant (battery alerts, LAN/offline state, vehicle orientation).
              </p>
            </div>
            <span className="text-[11px] font-mono text-[var(--ink-muted)]">
              {formatBriefSensorSummary(sensorSnapshot) || 'No active signals'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
            {(
              [
                { key: 'battery', label: 'Battery & Charging', note: 'Low-battery warning & mode hints' },
                { key: 'network', label: 'Network & LAN Status', note: 'Online / offline & local link' },
                { key: 'motion', label: 'Motion / Vehicle Posture', note: 'Opt-in dash orientation hint' },
                { key: 'light', label: 'Ambient Light', note: 'Dim / dark display awareness' },
                { key: 'location', label: 'Location (Permission-Gated)', note: 'Coarse coords only if allowed' },
              ] as const
            ).map((item) => (
              <label
                key={item.key}
                htmlFor={`sensor-toggle-${item.key}`}
                className="flex items-start gap-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 cursor-pointer hover:bg-[var(--surface-subtle)]/50 transition-colors"
              >
                <input
                  id={`sensor-toggle-${item.key}`}
                  type="checkbox"
                  checked={sensorPrefs[item.key]}
                  onChange={(e) =>
                    onChangeSensorPrefs({ ...sensorPrefs, [item.key]: e.target.checked })
                  }
                  className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                />
                <span>
                  <span className="block text-xs font-medium text-[var(--ink-primary)]">
                    {item.label}
                  </span>
                  <span className="block text-[11px] text-[var(--ink-muted)]">{item.note}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        {/* Opt-In Bounded Local Workspace File Index */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                Local Workspace File Index (Opt-In)
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
                Index project source files locally so you can reference them with <code className="font-mono">@filename</code> in chat. Automatically skips <code className="font-mono">node_modules</code>, <code className="font-mono">.git</code>, <code className="font-mono">dist</code>, and binaries (256 KB/file, 1.5 MB cap).
              </p>
            </div>
            <span
              data-testid="file-index-stats"
              className="inline-flex items-center px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[11px] font-mono tabular-nums text-[var(--ink-secondary)]"
            >
              {fileIndex.files.length} files · {fileIndex.chunks.length} chunks · {formatBytes(fileIndex.totalBytes)}
            </span>
          </div>

          <input
            ref={folderInputRef}
            type="file"
            multiple
            webkitdirectory=""
            onChange={async (e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                setIndexingBusy(true);
                await onIndexBrowserFiles(files);
                setIndexingBusy(false);
              }
              e.target.value = '';
            }}
            className="hidden"
            aria-label="Select folder to index"
          />
          <input
            ref={filesInputRef}
            data-testid="router-file-index-input"
            type="file"
            multiple
            onChange={async (e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                setIndexingBusy(true);
                await onIndexBrowserFiles(files);
                setIndexingBusy(false);
              }
              e.target.value = '';
            }}
            className="hidden"
            aria-label="Select files to index"
          />

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              disabled={indexingBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-[var(--accent-ink)] text-xs font-semibold transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{indexingBusy ? 'Indexing...' : 'Index Folder'}</span>
            </button>

            <button
              type="button"
              onClick={() => filesInputRef.current?.click()}
              disabled={indexingBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] disabled:opacity-60 text-xs font-medium text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Index Files</span>
            </button>

            {fileIndex.files.length > 0 && (
              <button
                type="button"
                onClick={onClearFileIndex}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--status-err)] transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Index</span>
              </button>
            )}
          </div>
        </section>

        {/* Configurable Local Endpoint */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                Optional Local AI Endpoint &amp; Hardware Presets
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">
                For testing <code className="font-mono">llama-server</code> (.gguf) or heavier devices. Basic app startup works without a local server.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {LOCAL_ENDPOINT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => updateLocal({ endpointUrl: preset.url }, true)}
                  className={`px-2.5 py-1 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    config.local.endpointUrl.replace(/\/+$/, '') === preset.url
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="local-url" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Base URL (with or without /v1)
              </label>
              <input
                id="local-url"
                type="url"
                value={config.local.endpointUrl}
                onChange={(e) => updateLocal({ endpointUrl: e.target.value }, true)}
                placeholder="http://127.0.0.1:9931"
                className={`w-full rounded-md border bg-[var(--surface-canvas)] px-3 py-2 text-sm font-mono text-[var(--ink-primary)] ${
                  endpointValid ? 'border-[var(--border-hairline)]' : 'border-[var(--status-err)]'
                }`}
              />
              {!endpointValid && (
                <p className="text-xs text-[var(--status-err)]">
                  Enter a localhost, private LAN, or Radmin VPN address.
                </p>
              )}
              {(() => {
                const sandboxBlock = detectHostedSandboxLoopbackBlock(config.local.endpointUrl);
                if (!sandboxBlock.blocked) return null;
                return (
                  <p
                    data-testid="router-sandbox-local-note"
                    className="text-xs text-[var(--status-warn)] leading-relaxed"
                  >
                    {sandboxBlock.reason}
                  </p>
                );
              })()}
            </div>

            <div className="space-y-1">
              <label htmlFor="local-model-path" className="block text-xs font-medium text-[var(--ink-secondary)]">
                Local model path
              </label>
              <input
                id="local-model-path"
                type="text"
                value={config.local.modelPath}
                onChange={(e) => updateLocal({ modelPath: e.target.value })}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm font-mono text-[var(--ink-primary)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {DEVICE_PROFILE_PRESETS.map((preset) => {
              const active = config.local.profileId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => selectPreset(preset.id)}
                  className={`text-left rounded-lg border p-3.5 space-y-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  <p className="font-display text-xs font-semibold text-[var(--ink-primary)]">
                    {preset.name}
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-[var(--ink-secondary)]">
                    {preset.quantLabel} · {preset.targetRam}
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-[var(--ink-muted)]">
                    ctx {preset.ctxSize} · batch {preset.batchSize} · cap {preset.maxTokens}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="inline-flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                data-testid="router-local-single-slot"
                checked={config.local.singleSlot !== false}
                onChange={(e) => updateLocal({ singleSlot: e.target.checked })}
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>
                <span className="block font-medium text-[var(--ink-primary)]">
                  Single-slot queue (-np 1)
                </span>
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  Queues one request at a time so llama-server never collides.
                </span>
              </span>
            </label>
            <label className="inline-flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                data-testid="router-local-disable-vulkan"
                checked={config.local.disableVulkan !== false}
                onChange={(e) => updateLocal({ disableVulkan: e.target.checked })}
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>
                <span className="block font-medium text-[var(--ink-primary)]">
                  CPU-only (Vulkan off)
                </span>
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  Forces -ngl 0 and disables Vulkan ICD probing.
                </span>
              </span>
            </label>
            <label className="inline-flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                data-testid="router-local-no-mmproj-offload"
                checked={config.local.noMmprojOffload !== false}
                onChange={(e) => updateLocal({ noMmprojOffload: e.target.checked })}
                className="mt-0.5 rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>
                <span className="block font-medium text-[var(--ink-primary)]">
                  --no-mmproj-offload
                </span>
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  Keeps vision projector on CPU; STT/TTS stays separate from LLM.
                </span>
              </span>
            </label>
          </div>

          <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-[var(--ink-muted)]">Launch command</span>
              <button
                type="button"
                onClick={copyCommand}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
              >
                {copiedCmd ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <code className="block text-xs font-mono text-[var(--ink-primary)] break-all leading-relaxed">
              {llamaCommand}
            </code>
          </div>
        </section>

        {/* Offline Image Understanding: OCR-first vs Matched Vision + mmproj */}
        <section className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
                {copy.offlineImagesHeading}
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] max-w-2xl leading-relaxed">
                {copy.offlineImagesSub}
              </p>
            </div>
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded border text-[11px] font-medium whitespace-nowrap shrink-0 ${
                visionReady
                  ? 'border-[var(--status-ok)]/40 text-[var(--status-ok)] bg-[var(--surface-subtle)]'
                  : 'border-[var(--accent)]/40 text-[var(--accent)] bg-[var(--accent-soft)]'
              }`}
            >
              {visionReady
                ? technicalWords ? 'Offline · Vision + mmproj' : 'Offline · Vision ready'
                : technicalWords ? 'Offline · OCR First' : copy.localCheck}
            </span>
          </div>

          <div className="space-y-3">
            <label className="inline-flex items-center gap-2.5 text-sm text-[var(--ink-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={config.local.visionEnabled}
                onChange={(e) =>
                  updateLocal({ visionEnabled: e.target.checked }, true)
                }
                className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
              />
              <span>Enable local vision embeddings</span>
            </label>

            {config.local.visionEnabled && (
              <div className="space-y-3 pl-6 border-l border-[var(--border-hairline)]">
                <div className="space-y-1 max-w-xl">
                  <label
                    htmlFor="local-mmproj-path"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Projector path (mmproj GGUF)
                  </label>
                  <input
                    id="local-mmproj-path"
                    type="text"
                    value={config.local.mmprojPath}
                    onChange={(e) => updateLocal({ mmprojPath: e.target.value }, true)}
                    placeholder="/storage/emulated/0/ORBIT/models/mmproj-qwen2.5-vl-3b-f16.gguf"
                    className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-sm font-mono text-[var(--ink-primary)]"
                  />
                </div>

                <label className="inline-flex items-center gap-2.5 text-xs text-[var(--ink-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.local.visionModelMatched}
                    onChange={(e) =>
                      updateLocal({ visionModelMatched: e.target.checked }, true)
                    }
                    className="rounded border-[var(--border-hairline)] accent-[var(--accent)] h-4 w-4"
                  />
                  <span>Matched vision model and mmproj projector are loaded</span>
                </label>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
