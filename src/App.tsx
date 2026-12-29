import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeft } from 'lucide-react';
import type {
  MemoryHook,
  MemoryScope,
  OrbitAttachment,
  OrbitFileIndex,
  OrbitMessage,
  OrbitReplyBranchId,
  OrbitRouteMode,
  OrbitRouteStatus,
  OrbitRouterConfig,
  OrbitSensorPreferences,
  OrbitSensorSnapshot,
  OrbitSession,
  OrbitSurface,
  OrbitSurfaceDetection,
  OrbitSurfacePreference,
  OrbitTaskTag,
  OrbitView,
  OrbitVoicePhase,
  OrbitVoiceTransport,
  RouteLockMode,
  SettingsState,
} from './orbit/types';
import {
  classifyTaskTag,
  CORE_SYSTEM_RULES,
  DEFAULT_ROUTER_CONFIG,
  DEFAULT_VOICE_END_GRACE_MS,
  DEFAULT_VOICE_SILENCE_MS,
  deriveSessionTitle,
  detectDeviceSurface,
  generateSmartSessionMeta,
  getBrowserSurfaceEnvironment,
  hydrateSessionsFromNativeStorage,
  loadMemories,
  loadRouterConfig,
  loadSessions,
  loadSurfacePreference,
  loadTheme,
  resolveHardwareBackAction,
  saveMemories,
  saveRouterConfig,
  saveSessions,
  saveSurfacePreference,
  saveTheme,
  TASK_TAG_ORDER,
  VOICE_SYSTEM_RULE,
} from './orbit/context';
import {
  buildBrevityRules,
  deriveRouteLockFromRoute,
  getRouteGuardStatus,
  loadSettingsState,
  saveSettingsState,
  syncRouterWithRouteLock,
} from './orbit/settings';
import {
  clearOfflineVoiceQueue,
  enqueueOfflineVoicePrompt,
  extractAdaptiveMemoryCandidate,
  loadOfflineVoiceQueue,
  selectScopedContext,
  type OfflineQueuedVoicePrompt,
} from './orbit/contextRetrieval';
import {
  clearFileIndex,
  indexBrowserFileList,
  loadFileIndex,
  saveFileIndex,
} from './orbit/fileIndex';
import { getAndroidBridge } from './orbit/ocr';
import {
  detectAppRuntime,
  detectDeviceTier,
  getAppRuntimeEnv,
  getBrowserDeviceTierEnv,
  getTierBudgets,
} from './orbit/deviceTier';
import { getShellStatusBadge, reconcileRouteAndBoost, resolveRoutePlan } from './orbit/router';
import { checkCloudHealth, sendToOrbit } from './orbit/sendToOrbit';
import {
  collectDeviceSignals,
  getRelevantSensorChips,
  loadDismissedSensorChips,
  loadSensorPreferences,
  saveDismissedSensorChips,
  saveSensorPreferences,
} from './orbit/sensors';
import { playWakeChime, resolveFallbackVoiceTransport, resolveReadStatusOutLoud } from './orbit/voice';
import { orbitVoiceController } from './orbit/voiceController';
import {
  createVoiceCallBuffer,
  flushVoiceBufferToSessions,
  persistPendingVoiceBuffer,
  restorePendingVoiceBuffer,
  upsertVoiceBufferTurn,
  type VoiceCallBuffer,
} from './orbit/voiceTranscripts';
import { selectWakeWordAdapter } from './orbit/wakeWord';
import { AssistantView } from './components/AssistantView';
import type { LiveVoiceTranscriptEvent } from './components/LiveVoiceHud';
import { BootIntro } from './components/BootIntro';
import { HistoryDrawer } from './components/HistoryDrawer';
import { MemoryView } from './components/MemoryView';
import {
  OrbitCoreCanvas,
  type OrbitBootPhase,
  type OrbitCoreActivity,
  type OrbitCoreBrainTone,
} from './components/OrbitCoreCanvas';
import {
  appendSecurityEvent,
  approveEndpointPin,
  auditBrowserLocalStorage,
  loadLockdownState,
  loadSecurityLedger,
  loadSecurityPins,
  recordAuthFailure,
  removeEndpointPin,
  saveLockdownState,
  saveSecurityLedger,
  saveSecurityPins,
  verifyEndpointPin,
  type SecurityAlert,
  type SecurityEvent,
  type SecurityPinStore,
} from './orbit/security';
import { SecurityAlertBanner } from './components/SecurityAlertBanner';
import { SecurityLogDrawer } from './components/SecurityLogDrawer';
import { MobileInspectorSheet } from './components/MobileInspectorSheet';
import { RouterView } from './components/RouterView';
import { ApprovalQueueDrawer } from './components/ApprovalQueueDrawer';
import { DeskEscalationBanner } from './components/DeskEscalationBanner';
import { ScopedDigestCard } from './components/ScopedDigestCard';
import { useApprovalDesk } from './orbit/useApprovalDesk';
import { buildReplyForkPrompt, formatSessionExportMarkdown } from './orbit/butler';
import {
  collectStatusSnapshot,
  formatStatusReportCard,
  isStatusReportPhrase,
  shouldSuppressStatusTrigger,
  STATUS_REPORT_COOLDOWN_MS,
} from './orbit/statusReport';
import {
  loadCachedStatusSummary,
  saveCachedStatusSummary,
} from './orbit/liteOffline';
import { formatFriendlyRouteBadge } from './orbit/uiCopy';
import { extractSnippetGroundingNote } from './orbit/promptPipeline';
import {
  createDefaultCommandMacros,
  deleteCommandMacro,
  loadCommandMacros,
  resolveMacroInvocation,
  saveCommandMacros,
  upsertCommandMacro,
  type OrbitCommandMacro,
} from './orbit/macros';
import { compactConversationHistory } from './orbit/compactor';
import { classifyTaskIntent } from './orbit/taskRouter';

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function nextTaskTag(current: OrbitTaskTag): OrbitTaskTag {
  const idx = TASK_TAG_ORDER.indexOf(current);
  return TASK_TAG_ORDER[(idx + 1) % TASK_TAG_ORDER.length];
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme());
  const [view, setView] = useState<OrbitView>('assistant');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [memories, setMemories] = useState<MemoryHook[]>(() => loadMemories());
  const [macros, setMacros] = useState<OrbitCommandMacro[]>(() => loadCommandMacros());
  const [routerConfig, setRouterConfig] = useState<OrbitRouterConfig>(() => loadRouterConfig());
  const [settings, setSettings] = useState<SettingsState>(() =>
    loadSettingsState(loadRouterConfig())
  );
  const [sessions, setSessions] = useState<OrbitSession[]>(() => loadSessions());

  useEffect(() => {
    saveCommandMacros(macros);
  }, [macros]);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const existing = loadSessions();
    return existing[0]?.id ?? null;
  });

  const [surfacePreference, setSurfacePreference] = useState<OrbitSurfacePreference>(() =>
    loadSurfacePreference()
  );
  const [detectedSurface, setDetectedSurface] = useState<OrbitSurfaceDetection>(() =>
    detectDeviceSurface(getBrowserSurfaceEnvironment())
  );
  const surface: OrbitSurface =
    surfacePreference === 'auto' ? detectedSurface.surface : surfacePreference;
    const approvalDesk = useApprovalDesk({
  surface,
  digestScopeLabel: 'assistant',
});
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isStreaming, setIsStreaming] = useState(false);
  const [routeStatus, setRouteStatus] = useState<OrbitRouteStatus | null>(null);
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false);
  const [liveVoiceInitialPrompt, setLiveVoiceInitialPrompt] = useState<string | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voicePhase, setVoicePhase] = useState<OrbitVoicePhase>('off');
  const [cloudConfigured, setCloudConfigured] = useState(true);
  const [wakeStatus, setWakeStatus] = useState<'idle' | 'listening' | 'unsupported' | 'paused'>('idle');
  const [ttsSpeaking, setTtsSpeaking] = useState(false);
  const [sensorPrefs, setSensorPrefs] = useState<OrbitSensorPreferences>(() => loadSensorPreferences());
  const [sensorSnapshot, setSensorSnapshot] = useState<OrbitSensorSnapshot>({
    capturedAt: new Date().toISOString(),
  });
  const [dismissedSensorChips, setDismissedSensorChips] = useState<string[]>(() =>
    loadDismissedSensorChips()
  );
  const [fileIndex, setFileIndex] = useState<OrbitFileIndex>(() => loadFileIndex());
  const [disabledContextScopes, setDisabledContextScopes] = useState<MemoryScope[]>([]);
  const [lowBattery, setLowBattery] = useState(false);
  const [offlineVoiceQueue, setOfflineVoiceQueue] = useState<OfflineQueuedVoicePrompt[]>(() =>
    loadOfflineVoiceQueue()
  );

  // Security & Hijack-Detection layer state
  const [securityPins, setSecurityPins] = useState<SecurityPinStore>(() => loadSecurityPins());
  const [securityLedger, setSecurityLedger] = useState<SecurityEvent[]>(() => loadSecurityLedger());
  const [lockdownActive, setLockdownActive] = useState<boolean>(() => loadLockdownState());
  const [activeSecurityAlert, setActiveSecurityAlert] = useState<SecurityAlert | null>(null);
  const [securityLogOpen, setSecurityLogOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [storageKeyWarnings, setStorageKeyWarnings] = useState<string[]>([]);
  const authFailuresRef = useRef<number[]>([]);
  const lastStatusTriggerRef = useRef<number>(0);
  const lastStatusSpokenRef = useRef<string>('');
  const securityLogOpenRef = useRef(securityLogOpen);
  useEffect(() => {
    securityLogOpenRef.current = securityLogOpen;
  }, [securityLogOpen]);

  // Root-level launch intro: guaranteed to run on every fresh launch unless OS reports reduced motion
  const [showIntro, setShowIntro] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return !(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  });
  const [introExiting, setIntroExiting] = useState(false);
  const [introRunKey, setIntroRunKey] = useState(0);

  const bootPhase: OrbitBootPhase = !showIntro
    ? 'ready'
    : introExiting
      ? 'morphing'
      : 'booting';

  const abortRef = useRef<AbortController | null>(null);
  const sessionsRef = useRef<OrbitSession[]>(sessions);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  const surfaceRef = useRef<OrbitSurface>(surface);
  const voiceCallBufferRef = useRef<VoiceCallBuffer | null>(null);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    surfaceRef.current = surface;
  }, [surface]);

  const flushActiveVoiceBuffer = (includeInFlight = false) => {
    const currentBuffer = voiceCallBufferRef.current;
    if (!currentBuffer) return;

    const flushed = flushVoiceBufferToSessions(sessionsRef.current, currentBuffer, {
      includeInFlight,
    });
    voiceCallBufferRef.current = flushed.buffer;
    persistPendingVoiceBuffer(flushed.buffer);

    if (flushed.flushedCount > 0) {
      sessionsRef.current = flushed.sessions;
      setSessions(flushed.sessions);
      saveSessions(flushed.sessions);
      if (flushed.activeSessionId) {
        activeSessionIdRef.current = flushed.activeSessionId;
        setActiveSessionId(flushed.activeSessionId);
      }
    }
  };

  const openLiveVoiceCall = (initialPrompt?: string | null) => {
    if (!voiceCallBufferRef.current) {
      voiceCallBufferRef.current = createVoiceCallBuffer(
        activeSessionIdRef.current,
        surfaceRef.current
      );
    }
    if (initialPrompt !== undefined) {
      setLiveVoiceInitialPrompt(initialPrompt);
    }
    setView('assistant');
    setDrawerOpen(false);
    setLiveVoiceOpen(true);
  };

  const endLiveVoiceCall = () => {
    flushActiveVoiceBuffer(true);
    voiceCallBufferRef.current = null;
    persistPendingVoiceBuffer(null);
    setLiveVoiceOpen(false);
  };

  // Recover any un-flushed voice call buffer from an interrupted/crashed session or APK WebView restart,
  // and flush live call transcripts automatically when backgrounded or unloading.
  useEffect(() => {
    let cancelled = false;
    const recoverPending = async () => {
      let baseSessions = sessionsRef.current;
      if (baseSessions.length === 0) {
        const nativeSessions = await hydrateSessionsFromNativeStorage();
        if (!cancelled && nativeSessions && nativeSessions.length > 0) {
          baseSessions = nativeSessions;
          sessionsRef.current = nativeSessions;
          setSessions(nativeSessions);
          if (!activeSessionIdRef.current) {
            activeSessionIdRef.current = nativeSessions[0].id;
            setActiveSessionId(nativeSessions[0].id);
          }
        }
      }

      const pending = restorePendingVoiceBuffer();
      if (!cancelled && pending) {
        const recovered = flushVoiceBufferToSessions(baseSessions, pending, {
          includeInFlight: true,
        });
        persistPendingVoiceBuffer(null);
        if (recovered.flushedCount > 0) {
          sessionsRef.current = recovered.sessions;
          setSessions(recovered.sessions);
          saveSessions(recovered.sessions);
          if (recovered.activeSessionId) {
            activeSessionIdRef.current = recovered.activeSessionId;
            setActiveSessionId(recovered.activeSessionId);
          }
        }
      }
    };
    void recoverPending();

    const handleBackgroundFlush = () => {
      if (document.visibilityState === 'hidden') {
        flushActiveVoiceBuffer(true);
      }
    };
    const handlePageHide = () => {
      flushActiveVoiceBuffer(true);
    };

    document.addEventListener('visibilitychange', handleBackgroundFlush);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);
    return () => {
      cancelled = true;
      flushActiveVoiceBuffer(true);
      document.removeEventListener('visibilitychange', handleBackgroundFlush);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
    };
  }, []);

  const handleBeginBootExit = () => {
    setIntroExiting(true);
  };

  const handleBootComplete = () => {
    setShowIntro(false);
    setIntroExiting(false);
  };

  const handleReplayIntro = () => {
    setDrawerOpen(false);
    setIntroExiting(false);
    setIntroRunKey((k) => k + 1);
    setShowIntro(true);
  };

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!isOnline || lockdownActive) return;
    checkCloudHealth()
      .then((res) => {
        if (typeof res.cloudConfigured === 'boolean') {
          setCloudConfigured(res.cloudConfigured);
        }
      })
      .catch(() => {});
  }, [isOnline, lockdownActive]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveSessions(sessions);
  }, [sessions]);

  useEffect(() => {
    saveMemories(memories);
  }, [memories]);

  useEffect(() => {
    saveRouterConfig(routerConfig);
  }, [routerConfig]);

  useEffect(() => {
    saveSettingsState(settings);
  }, [settings]);

  useEffect(() => {
    saveSurfacePreference(surfacePreference);
  }, [surfacePreference]);

  useEffect(() => {
    saveSensorPreferences(sensorPrefs);
  }, [sensorPrefs]);

  useEffect(() => {
    saveDismissedSensorChips(dismissedSensorChips);
  }, [dismissedSensorChips]);

  useEffect(() => {
    saveSecurityPins(securityPins);
  }, [securityPins]);

  useEffect(() => {
    saveSecurityLedger(securityLedger);
  }, [securityLedger]);

  useEffect(() => {
    saveLockdownState(lockdownActive);
  }, [lockdownActive]);

  const logSecurityEvent = (entry: Omit<SecurityEvent, 'id' | 'timestamp'>) => {
    setSecurityLedger((prev) => appendSecurityEvent(prev, entry));
  };

  const raiseSecurityAlert = (alert: Omit<SecurityAlert, 'id' | 'createdAt'>) => {
    setActiveSecurityAlert({
      id: makeId('sec-alert'),
      createdAt: new Date().toISOString(),
      ...alert,
    });
  };

  const handleAuthFailure = (status: number) => {
    const tracked = recordAuthFailure(authFailuresRef.current, status);
    authFailuresRef.current = tracked.timestamps;
    if (tracked.burstDetected) {
      logSecurityEvent({
        category: 'auth-burst',
        severity: 'critical',
        title: `Auth burst ${status} (${tracked.count} in 60s)`,
        detail: `Repeated HTTP ${status} auth failures detected. Check API key or proxy integrity.`,
        target: '/api/orbit/stream',
        blocked: false,
      });
      raiseSecurityAlert({
        category: 'auth-burst',
        severity: 'critical',
        title: `Repeated HTTP ${status} auth failures detected`,
        detail: `${tracked.count} failures in the last minute — possible invalid key, revoked proxy auth, or brute-force attempt.`,
        blocking: false,
      });
    }
  };

  const handleApproveEndpoint = (url: string, kind: 'cloud' | 'local') => {
    setSecurityPins((prev) => approveEndpointPin(prev, url, kind));
    logSecurityEvent({
      category: 'endpoint',
      severity: 'info',
      title: 'Endpoint approved & pinned',
      detail: `Added ${kind === 'cloud' ? 'Cloud' : 'Local'} endpoint to pinned allowlist.`,
      target: url,
      blocked: false,
    });
    setActiveSecurityAlert((prev) =>
      prev?.candidateEndpoint &&
      prev.candidateEndpoint.trim().replace(/\/+$/, '').toLowerCase() ===
        url.trim().replace(/\/+$/, '').toLowerCase()
        ? null
        : prev
    );
  };

  const handleRemoveEndpointPin = (url: string, kind: 'cloud' | 'local') => {
    setSecurityPins((prev) => removeEndpointPin(prev, url, kind));
    logSecurityEvent({
      category: 'endpoint',
      severity: 'info',
      title: 'Endpoint pin removed',
      detail: `Removed custom ${kind === 'cloud' ? 'Cloud' : 'Local'} endpoint from allowlist.`,
      target: url,
      blocked: false,
    });
  };

  const handleLockdown = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setRouteStatus(null);
    if (liveVoiceOpen) {
      endLiveVoiceCall();
    }
    setVoiceActive(false);
    setVoicePhase('off');
    setVoiceLevel(0);
    setWakeStatus('paused');
    clearOfflineVoiceQueue();
    setOfflineVoiceQueue([]);
    setLockdownActive(true);
    setSettings((prev) => ({
      ...prev,
      privacyCeiling: { ...prev.privacyCeiling, routeLock: 'local-only' },
    }));
    setRouterConfig((prev) => ({
      ...prev,
      defaultRoute: 'local',
      cloudBoostEnabled: false,
      voice: prev.voice ? { ...prev.voice, wakeWordEnabled: false } : prev.voice,
    }));
    logSecurityEvent({
      category: 'lockdown',
      severity: 'critical',
      title: 'Lockdown (Freeze) activated',
      detail: 'Stopped voice listening, cancelled active requests and offline queue, and entered offline standby.',
      blocked: true,
    });
    raiseSecurityAlert({
      category: 'lockdown',
      severity: 'critical',
      title: 'Lockdown active — outbound traffic frozen',
      detail: 'Voice listening, queued jobs, and outbound network requests are paused in offline standby.',
      blocking: true,
    });
  };

  const handleResumeLockdown = () => {
    setLockdownActive(false);
    setActiveSecurityAlert((prev) => (prev?.category === 'lockdown' ? null : prev));
    logSecurityEvent({
      category: 'lockdown',
      severity: 'info',
      title: 'Lockdown lifted',
      detail: 'Resumed normal operations in Local Only standby until you change Route Lock.',
      blocked: false,
    });
  };

  // Audit localStorage for accidental plaintext API keys once on mount
  useEffect(() => {
    const warnings = auditBrowserLocalStorage();
    setStorageKeyWarnings(warnings);
    if (warnings.length > 0) {
      logSecurityEvent({
        category: 'storage-hygiene',
        severity: 'warn',
        title: 'Plaintext key detected in storage',
        detail: `Flagged key name(s): ${warnings.join(', ')}. Raw values were not logged.`,
        blocked: false,
      });
      raiseSecurityAlert({
        category: 'storage-hygiene',
        severity: 'warn',
        title: 'API key hygiene warning',
        detail: `Key-like value detected in on-device storage (${warnings.join(', ')}). Use server proxy or secure native storage.`,
        blocking: false,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Immediately warn if the configured Local endpoint is unrecognized or fails remote TLS
  const lastFlaggedEndpointRef = useRef<string | null>(null);
  useEffect(() => {
    const candidate = routerConfig.local.endpointUrl.trim();
    if (!candidate) return;
    const check = verifyEndpointPin(candidate, 'local', securityPins);
    if (!check.ok) {
      if (lastFlaggedEndpointRef.current !== check.normalized) {
        lastFlaggedEndpointRef.current = check.normalized;
        logSecurityEvent({
          category: check.code === 'INSECURE_REMOTE_TLS' ? 'tls' : 'endpoint',
          severity: 'critical',
          title:
            check.code === 'INSECURE_REMOTE_TLS'
              ? 'Insecure remote endpoint detected'
              : 'Endpoint changed',
          detail: check.reason || `Unrecognized endpoint "${check.normalized}".`,
          target: check.normalized,
          blocked: true,
        });
      }
      raiseSecurityAlert({
        category: check.code === 'INSECURE_REMOTE_TLS' ? 'tls' : 'endpoint',
        severity: 'critical',
        title:
          check.code === 'INSECURE_REMOTE_TLS'
            ? 'Insecure remote endpoint detected'
            : 'Unrecognized endpoint detected',
        detail: check.reason || 'Outbound requests are paused until you approve this endpoint.',
        candidateEndpoint:
          check.code === 'INSECURE_REMOTE_TLS' ? undefined : check.normalized,
        candidateKind: check.code === 'INSECURE_REMOTE_TLS' ? undefined : 'local',
        blocking: true,
      });
    } else {
      lastFlaggedEndpointRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routerConfig.local.endpointUrl, securityPins]);

  // Track low-battery stealth state cleanly when Battery Status API is supported
  useEffect(() => {
    let batteryObj: {
      level: number;
      charging: boolean;
      addEventListener?: (e: string, cb: () => void) => void;
      removeEventListener?: (e: string, cb: () => void) => void;
    } | null = null;
    const refreshBattery = () => {
      if (!batteryObj) return;
      setLowBattery(!batteryObj.charging && batteryObj.level <= 0.2);
    };
    const navAny = navigator as unknown as { getBattery?: () => Promise<typeof batteryObj> };
    navAny.getBattery?.().then((bat) => {
      if (!bat) return;
      batteryObj = bat;
      refreshBattery();
      bat.addEventListener?.('levelchange', refreshBattery);
      bat.addEventListener?.('chargingchange', refreshBattery);
    }).catch(() => {});
    return () => {
      batteryObj?.removeEventListener?.('levelchange', refreshBattery);
      batteryObj?.removeEventListener?.('chargingchange', refreshBattery);
    };
  }, []);

  const deviceTierReport = useMemo(
    () => detectDeviceTier(getBrowserDeviceTierEnv({ lowBattery }), settings.lowEndMode),
    [lowBattery, settings.lowEndMode]
  );

  const runtimeReport = useMemo(
    () => detectAppRuntime(getAppRuntimeEnv(deviceTierReport)),
    [deviceTierReport]
  );

  const runtimeFallbackLoggedRef = useRef(false);
  useEffect(() => {
    if (runtimeFallbackLoggedRef.current || !runtimeReport.fallbackNote) return;
    runtimeFallbackLoggedRef.current = true;
    const expectedTitle = `Runtime mode: ${runtimeReport.shortTag}`;
    const alreadyLogged = securityLedger.some((ev) => ev.title === expectedTitle);
    if (!alreadyLogged) {
      logSecurityEvent({
        category: 'runtime',
        severity: 'info',
        title: expectedTitle,
        detail: runtimeReport.fallbackNote,
        target: 'app-runtime',
        blocked: false,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtimeReport.shortTag, runtimeReport.fallbackNote]);

  const tierBudgets = useMemo(
    () => getTierBudgets(deviceTierReport.lowEnd, { lowBattery }),
    [deviceTierReport.lowEnd, lowBattery]
  );

  useEffect(() => {
    let active = true;
    const refreshSignals = async () => {
      const snap = await collectDeviceSignals(sensorPrefs, { isOnline });
      if (active) setSensorSnapshot(snap);
    };
    void refreshSignals();
    const timer = window.setInterval(() => {
      void refreshSignals();
    }, tierBudgets.sensorPollMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [sensorPrefs, isOnline, tierBudgets.sensorPollMs]);

  const sensorChips = useMemo(
    () => getRelevantSensorChips(sensorSnapshot, dismissedSensorChips),
    [sensorSnapshot, dismissedSensorChips]
  );

  const handleDismissSensorChip = (id: string) => {
    setDismissedSensorChips((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const handleToggleContextScope = (scopeToToggle: MemoryScope) => {
    setDisabledContextScopes((prev) =>
      prev.includes(scopeToToggle)
        ? prev.filter((s) => s !== scopeToToggle)
        : [...prev, scopeToToggle]
    );
  };

  const handleIndexBrowserFiles = async (files: FileList | File[]) => {
    const nextIndex = await indexBrowserFileList(files);
    saveFileIndex(nextIndex);
    setFileIndex(nextIndex);
  };

  const handleClearFileIndex = () => {
    setFileIndex(clearFileIndex());
  };

  const handleClearAppData = () => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const keysToRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith('orbit_')) {
            keysToRemove.push(k);
          }
        }
        keysToRemove.forEach((k) => window.localStorage.removeItem(k));
      }
    } catch {
      // Ignore restricted storage removal
    }
    clearOfflineVoiceQueue();
    setOfflineVoiceQueue([]);
    setSessions([]);
    setActiveSessionId(null);
    setMemories([]);
    setMacros(createDefaultCommandMacros());
    setFileIndex(clearFileIndex());
    setDismissedSensorChips([]);
    setRouterConfig(DEFAULT_ROUTER_CONFIG);
    setSettings(loadSettingsState(DEFAULT_ROUTER_CONFIG));
    setSurfacePreference('auto');
    setActiveSecurityAlert(null);
    setStorageKeyWarnings(auditBrowserLocalStorage());
    logSecurityEvent({
      category: 'runtime',
      severity: 'info',
      title: 'Cleared app data',
      detail: `Removed saved chats, memories, shortcuts, and preferences from ${runtimeReport.storageLabel.toLowerCase()}.`,
      target: 'app-storage',
      blocked: false,
    });
  };

  // Auto-detect PC / Phone / Car surface dynamically on viewport, orientation, or car audio device changes
  useEffect(() => {
    let mounted = true;
    const refreshSurface = async () => {
      const env = getBrowserSurfaceEnvironment();
      try {
        if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const hasCarAudio = devices.some(
            (d) =>
              d.kind === 'audiooutput' &&
              /car|automotive|android\s*auto|hands[- ]?free|head\s*unit/i.test(d.label || '')
          );
          if (hasCarAudio) env.carAudioConnected = true;
        }
      } catch {
        // Ignore restricted media device enumeration
      }
      if (mounted) {
        setDetectedSurface(detectDeviceSurface(env));
      }
    };

    refreshSurface();
    window.addEventListener('resize', refreshSurface);
    window.addEventListener('orientationchange', refreshSurface);
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    mediaDevices?.addEventListener?.('devicechange', refreshSurface);

    return () => {
      mounted = false;
      window.removeEventListener('resize', refreshSurface);
      window.removeEventListener('orientationchange', refreshSurface);
      mediaDevices?.removeEventListener?.('devicechange', refreshSurface);
    };
  }, []);

  const wakeWordEnabled = Boolean(routerConfig.voice?.wakeWordEnabled);

  useEffect(() => {
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = orbitVoiceController.subscribe((speech) => {
      if (resumeTimer !== null) {
        clearTimeout(resumeTimer);
        resumeTimer = null;
      }
      if (speech.activeAudioOwner === 'orbit' || speech.isSpeaking) {
        setTtsSpeaking(true);
      } else {
        // Keep wake listener paused briefly after speech ends so tail echoes cannot re-trigger
        resumeTimer = setTimeout(() => {
          resumeTimer = null;
          const latest = orbitVoiceController.getState();
          if (latest.activeAudioOwner === null && !latest.isSpeaking) {
            setTtsSpeaking(false);
          }
        }, 2500);
      }
    });
    const unsubscribeDiag = orbitVoiceController.subscribeDiagnostics((ev) => {
      logSecurityEvent({
        category: 'macro',
        severity: 'info',
        title: ev.code,
        detail: `${ev.message} (source: ${ev.source})`,
        target: 'voice-controller',
        blocked: true,
      });
    });
    return () => {
      if (resumeTimer !== null) clearTimeout(resumeTimer);
      unsubscribe();
      unsubscribeDiag();
    };
  }, []);

  useEffect(() => {
    if (!wakeWordEnabled || liveVoiceOpen || lockdownActive || ttsSpeaking) {
      setWakeStatus(wakeWordEnabled ? 'paused' : 'idle');
      return;
    }
    const adapter = selectWakeWordAdapter();
    adapter.start(
      (match) => {
        if (orbitVoiceController.shouldIgnoreCaption()) return;
        playWakeChime();
        openLiveVoiceCall(match.trailingPrompt || null);
      },
      (status) => {
        setWakeStatus(status);
      }
    );
    return () => {
      adapter.stop();
    };
  }, [wakeWordEnabled, liveVoiceOpen, lockdownActive, ttsSpeaking]);

  // Android hardware back button + Escape + WebView history stack handler:
  // closes overlays/drawers/HUD before returning to chat or exiting.
  const backStateRef = useRef({ showIntro, carHudOpen: liveVoiceOpen, drawerOpen, view });
  useEffect(() => {
    backStateRef.current = { showIntro, carHudOpen: liveVoiceOpen, drawerOpen, view };
  }, [showIntro, liveVoiceOpen, drawerOpen, view]);

  const hasOverlayOpen = drawerOpen || liveVoiceOpen || view !== 'assistant';
  const pushedHistoryRef = useRef(false);
  useEffect(() => {
    if (hasOverlayOpen && !pushedHistoryRef.current) {
      try {
        window.history.pushState({ orbitOverlay: true }, '');
        pushedHistoryRef.current = true;
      } catch {
        // Ignore restricted history API
      }
    } else if (!hasOverlayOpen) {
      pushedHistoryRef.current = false;
    }
  }, [hasOverlayOpen]);

  useEffect(() => {
    const handleHardwareBack = (ev?: Event) => {
      const action = resolveHardwareBackAction(backStateRef.current);
      if (action === 'exit_app') {
        getAndroidBridge()?.exitApp?.();
        return;
      }
      ev?.preventDefault?.();
      if (action === 'skip_intro') {
        setIntroExiting(true);
      } else if (action === 'close_car_hud') {
        endLiveVoiceCall();
      } else if (action === 'close_drawer') {
        setDrawerOpen(false);
      } else if (action === 'return_to_chat') {
        setView('assistant');
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (securityLogOpenRef.current) {
          setSecurityLogOpen(false);
        } else if (backStateRef.current.carHudOpen) {
          endLiveVoiceCall();
        } else if (backStateRef.current.drawerOpen) {
          setDrawerOpen(false);
        }
      }
    };

    const onBackButton = (e: Event) => handleHardwareBack(e);
    const onPopState = () => {
      pushedHistoryRef.current = false;
      const action = resolveHardwareBackAction(backStateRef.current);
      if (action !== 'exit_app') {
        handleHardwareBack();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('backbutton', onBackButton);
    window.addEventListener('popstate', onPopState);

    let capRemove: (() => void) | undefined;
    const capApp = (
      window as unknown as {
        Capacitor?: {
          Plugins?: {
            App?: {
              addListener?: (
                event: string,
                cb: () => void
              ) => Promise<{ remove: () => void }> | { remove: () => void };
            };
          };
        };
      }
    ).Capacitor?.Plugins?.App;

    if (capApp?.addListener) {
      Promise.resolve(capApp.addListener('backButton', () => handleHardwareBack()))
        .then((handle) => {
          capRemove = handle?.remove;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('backbutton', onBackButton);
      window.removeEventListener('popstate', onPopState);
      capRemove?.();
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const activeMessages = activeSession?.messages ?? [];

  const shellBadge = useMemo(
    () =>
      getShellStatusBadge({
        isOnline,
        routeMode: routerConfig.defaultRoute,
        cloudBoostEnabled: routerConfig.cloudBoostEnabled,
        routeLock: settings.privacyCeiling.routeLock,
      }),
    [isOnline, routerConfig.defaultRoute, routerConfig.cloudBoostEnabled, settings.privacyCeiling.routeLock]
  );

  const routeGuard = useMemo(
    () =>
      getRouteGuardStatus({
        routeLock: settings.privacyCeiling.routeLock,
        isOnline,
        defaultRoute: routerConfig.defaultRoute,
        cloudBoostEnabled: routerConfig.cloudBoostEnabled,
      }),
    [settings.privacyCeiling.routeLock, isOnline, routerConfig.defaultRoute, routerConfig.cloudBoostEnabled]
  );

  const technicalWords = Boolean(settings.technicalWords);
  const statusPillLabel = formatFriendlyRouteBadge(
    shellBadge.policy,
    isOnline,
    settings.privacyCeiling.routeLock,
    technicalWords
  );
  const isStatusWarn = shellBadge.isWarn;

  const handleRouteModeChange = (nextRoute: OrbitRouteMode) => {
    const synced = reconcileRouteAndBoost(nextRoute, routerConfig.cloudBoostEnabled, 'route');
    setRouterConfig((prev) => ({
      ...prev,
      defaultRoute: synced.route,
      cloudBoostEnabled: synced.cloudBoostEnabled,
    }));
    setSettings((prev) => {
      // Preserve explicit queue-offline lock when user picks auto/offline-first
      const nextLock =
        prev.privacyCeiling.routeLock === 'queue-offline' &&
        (synced.route === 'auto' || synced.route === 'offline-first')
          ? 'queue-offline'
          : deriveRouteLockFromRoute(synced.route);
      return {
        ...prev,
        privacyCeiling: { ...prev.privacyCeiling, routeLock: nextLock },
      };
    });
  };

  const handleRouteLockChange = (nextLock: RouteLockMode) => {
    const synced = syncRouterWithRouteLock(
      nextLock,
      routerConfig.defaultRoute,
      routerConfig.cloudBoostEnabled
    );
    setSettings((prev) => ({
      ...prev,
      privacyCeiling: { ...prev.privacyCeiling, routeLock: nextLock },
    }));
    setRouterConfig((prev) => ({
      ...prev,
      defaultRoute: synced.route,
      cloudBoostEnabled: synced.cloudBoostEnabled,
    }));
  };

  const handleToggleCloudBoost = (enabled: boolean) => {
    const synced = reconcileRouteAndBoost(routerConfig.defaultRoute, enabled, 'boost');
    setRouterConfig((prev) => ({
      ...prev,
      defaultRoute: synced.route,
      cloudBoostEnabled: synced.cloudBoostEnabled,
    }));
  };

  const startNewChat = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setRouteStatus(null);
    setActiveSessionId(null);
    setView('assistant');
    setDrawerOpen(false);
  };

  const selectSession = (session: OrbitSession) => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setRouteStatus(null);
    setActiveSessionId(session.id);
    setView('assistant');
    setDrawerOpen(false);
  };

  const deleteSession = (id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
    if (activeSessionId === id) {
      setActiveSessionId(null);
    }
  };

  const commitRename = (id: string, nextTitle: string) => {
    const cleaned = nextTitle.trim();
    if (cleaned) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, title: cleaned, titleManuallyEdited: true } : s
        )
      );
    }
  };

  const cycleSessionTaskTag = (id: string) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, taskTag: nextTaskTag(s.taskTag ?? 'general') } : s
      )
    );
  };

  const handleStatusReport = async (options?: {
    triggerText?: string;
    source?: 'text' | 'voice';
  }) => {
    const source = options?.source ?? 'text';
    const nowMs = Date.now();
    const speechState = orbitVoiceController.getState();
    const suppress = shouldSuppressStatusTrigger({
      nowMs,
      lastTriggeredAtMs: lastStatusTriggerRef.current,
      cooldownMs: STATUS_REPORT_COOLDOWN_MS,
      isSpeaking:
        source === 'voice'
          ? speechState.activeAudioOwner === 'orbit' || speechState.isSpeaking
          : false,
      lastTtsEndedAtMs: source === 'voice' ? speechState.lastEndedAtMs : 0,
      transcript: source === 'voice' ? options?.triggerText : undefined,
      lastSpokenText:
        source === 'voice' ? lastStatusSpokenRef.current || speechState.lastSpokenText : undefined,
    });
    if (suppress.suppress) {
      return null;
    }
    lastStatusTriggerRef.current = nowMs;

    const activeModel =
      !isOnline ||
      settings.privacyCeiling.routeLock === 'local-only' ||
      routerConfig.defaultRoute === 'local'
        ? routerConfig.local.modelAlias || routerConfig.local.quantLabel
        : routerConfig.cloudModel;
    const snap = await collectStatusSnapshot({
      isOnline,
      routeLock: settings.privacyCeiling.routeLock,
      activeModel,
      privacyCeiling: settings.privacyCeiling,
      securityLedger,
      lockdownActive,
      technicalWords,
      runtimeTag: runtimeReport.shortTag,
    });
    const report = formatStatusReportCard(snap, {
      technicalWords,
      maxSpokenSentences: Math.min(2, settings.brevityBudget.maxSpokenSentences),
    });
    lastStatusSpokenRef.current = report.spoken;
    saveCachedStatusSummary(report.markdown);

    const shouldSpeak = resolveReadStatusOutLoud(settings, routerConfig.voice);
    logSecurityEvent({
      category: 'macro',
      severity: 'info',
      title: `Ran status report (${source})`,
      detail: `Foreground snapshot only (${snap.online ? 'online' : 'offline'}, ${snap.routeLock}); no route changed or private data sent.`,
      target: 'local-status',
      blocked: false,
    });

    const now = new Date().toISOString();
    const sessionId = activeSessionIdRef.current ?? makeId('chat');
    const trigger = options?.triggerText?.trim() || '/status';
    const userMsg: OrbitMessage = {
      id: makeId('msg-u'),
      role: 'user',
      content: trigger,
      source: source === 'voice' ? 'voice' : 'text',
      createdAt: now,
    };
    const assistantMsg: OrbitMessage = {
      id: makeId('msg-a'),
      role: 'assistant',
      content: report.markdown,
      source: source === 'voice' ? 'voice' : 'text',
      createdAt: now,
      meta: {
        brain: 'local',
        model: 'local-status',
        latencyMs: 1,
        surface,
        policy: 'local-custom',
        executionMode: 'local-text',
        routedBadge: technicalWords ? 'Local · Status' : 'Local check',
      },
    };
    setActiveSessionId(sessionId);
    setSessions((prev) => {
      const existing = prev.find((s) => s.id === sessionId);
      if (existing) {
        return prev
          .map((s) =>
            s.id === sessionId
              ? { ...s, surface, messages: [...s.messages, userMsg, assistantMsg], updatedAt: now }
              : s
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
      const created: OrbitSession = {
        id: sessionId,
        title: 'Status Report',
        taskTag: 'general',
        surface,
        messages: [userMsg, assistantMsg],
        updatedAt: now,
      };
      return [created, ...prev];
    });

    // Speak short 1–2 sentence summary through O.R.B.I.T.'s single voice controller (Voice HUD owns voice turns)
    if (source === 'text' && shouldSpeak) {
      orbitVoiceController.speak(report.spoken, {
        owner: 'status',
        voiceConfig: routerConfig.voice,
        enabled: true,
        interrupt: true,
      });
    }

    return { ...report, shouldSpeak };
  };

  const runSend = async (
    rawInput: string,
    incomingAttachments?: OrbitAttachment[],
    baseMessages?: OrbitMessage[],
    overrideSessionId?: string | null,
    overrideOptions?: {
      extraRules?: string[];
      preferOcrOnly?: boolean;
      routerOverride?: OrbitRouterConfig;
      settingsOverride?: SettingsState;
    }
  ) => {
    const input = rawInput.trim();
    const batch = incomingAttachments?.filter(Boolean) ?? [];
    if ((!input && batch.length === 0) || isStreaming) return;

    if (batch.length === 0 && isStatusReportPhrase(input)) {
      await handleStatusReport({ triggerText: input });
      return;
    }

    const effectiveRouter = overrideOptions?.routerOverride ?? routerConfig;
    const effectiveSettings = overrideOptions?.settingsOverride ?? settings;
    const now = new Date().toISOString();
    const targetSessionId = overrideSessionId !== undefined ? overrideSessionId : activeSessionId;
    const sessionId = targetSessionId ?? makeId('chat');
    const priorMessages = baseMessages ?? (targetSessionId ? activeMessages : []);
    const isFirstExchange = priorMessages.length === 0;

    const compactMeta = batch.map((att) => ({
      id: att.id,
      name: att.name,
      mimeType: att.mimeType,
      previewUrl: att.previewUrl,
      sizeBytes: att.sizeBytes,
    }));

    const userMsg: OrbitMessage = {
      id: makeId('msg-u'),
      role: 'user',
      content: input,
      attachment: compactMeta[0],
      attachments: compactMeta.length > 0 ? compactMeta : undefined,
      createdAt: now,
    };

    const assistantMsgId = makeId('msg-a');
    const placeholderMsg: OrbitMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: now,
      streaming: true,
    };

    const lastAssistantText = [...priorMessages]
      .reverse()
      .find((m) => m.role === 'assistant' && !m.error && m.content.trim().length > 0)?.content;
    const macroRes = resolveMacroInvocation(input, macros, lastAssistantText);
    if (macroRes.matched && macroRes.isStatusReport) {
      logSecurityEvent({
        category: 'macro',
        severity: 'info',
        title: `Ran shortcut /${macroRes.macro?.command ?? 'status'}`,
        detail: 'On-demand local device, network, route, and safety briefing.',
        target: 'local-status',
        blocked: false,
      });
      await handleStatusReport({ triggerText: input });
      return;
    }
    const dispatchPrompt = macroRes.matched ? macroRes.expandedPrompt : input;
    if (macroRes.matched && macroRes.macro) {
      logSecurityEvent({
        category: 'macro',
        severity: 'info',
        title: `Ran shortcut /${macroRes.macro.command}`,
        detail: `${macroRes.macro.label} applied (no route escalation).`,
        target: `/${macroRes.macro.command}`,
        blocked: false,
      });
    }

    const rawHistoryForModel = priorMessages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-24)
      .map((m) => ({ role: m.role, content: m.content }));

    const nextMessages = [...priorMessages, userMsg, placeholderMsg];

    setActiveSessionId(sessionId);
    setSessions((prev) => {
      const existing = prev.find((s) => s.id === sessionId);
      if (existing) {
        return prev
          .map((s) =>
            s.id === sessionId ? { ...s, surface, messages: nextMessages, updatedAt: now } : s
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
      const created: OrbitSession = {
        id: sessionId,
        title: deriveSessionTitle(
          input ||
            (batch.length > 1
              ? `${batch.length} screenshots`
              : batch[0]?.name || 'Image chat')
        ),
        taskTag: classifyTaskTag(input, batch.length > 0),
        surface,
        messages: nextMessages,
        updatedAt: now,
      };
      return [created, ...prev];
    });

    const predictedPlan = resolveRoutePlan(
      effectiveRouter.defaultRoute,
      effectiveRouter.speedMode,
      effectiveRouter.allowFallback,
      {
        isOnline,
        cloudBoostEnabled: effectiveRouter.cloudBoostEnabled,
        routeLock: effectiveSettings.privacyCeiling.routeLock,
      }
    );

    const scopedContext = selectScopedContext({
      prompt: dispatchPrompt,
      memoryHooks: memories,
      sessions: sessionsRef.current,
      sensorSnapshot,
      fileIndex,
      disabledScopes: disabledContextScopes,
      settings: effectiveSettings,
      targetBrain: predictedPlan.primary,
    });

    if (scopedContext.recalledCrossChat || scopedContext.blockedMemoryCount > 0) {
      const recalledCount = scopedContext.selectedMemoryHooks.length;
      const blockedCount = scopedContext.blockedMemoryCount;
      logSecurityEvent({
        category: 'memory-recall',
        severity: blockedCount > 0 ? 'warn' : 'info',
        title: blockedCount > 0 ? 'Memory recall filtered by privacy' : 'Recalled notes from earlier',
        detail: `Used ${recalledCount} note${recalledCount === 1 ? '' : 's'}${
          blockedCount > 0
            ? `; kept ${blockedCount} sensitive note${blockedCount === 1 ? '' : 's'} off online route.`
            : '.'
        }`,
        target: predictedPlan.primary,
        blocked: blockedCount > 0,
      });
    }

    const taskClassForCompact = classifyTaskIntent({
      input: dispatchPrompt,
      hasImages: batch.length > 0,
      imageCount: batch.length,
      deepCheckEnabled: Boolean(effectiveSettings.deepCheckEnabled),
    });
    const compaction = compactConversationHistory({
      history: rawHistoryForModel,
      enabled: effectiveSettings.autoCompactLongChats !== false,
      keepRecentTurns: deviceTierReport.lowEnd ? 4 : 6,
      brevityBudget: effectiveSettings.brevityBudget,
      taskIntent: taskClassForCompact.intent,
      isCloudTarget: predictedPlan.primary === 'cloud',
      privacyCeiling: effectiveSettings.privacyCeiling,
      pinnedMemories: memories.filter((m) => m.enabled && m.pinned),
    });
    if (compaction.compacted) {
      logSecurityEvent({
        category: 'compaction',
        severity: 'info',
        title: `Shortened ${compaction.compactedTurnCount} older messages`,
        detail: `Saved ~${compaction.savedCharsEstimate} chars locally (zero cost)${
          compaction.redactedCategories.length > 0
            ? `; removed ${compaction.redactedCategories.join(', ')}`
            : ''
        }.`,
        target: taskClassForCompact.intent,
        blocked: false,
      });
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    let liveText = '';

    const result = await sendToOrbit(dispatchPrompt, {
      route: effectiveRouter.defaultRoute,
      surface,
      speedMode: effectiveRouter.speedMode,
      isOnline,
      cloudBoostEnabled: effectiveRouter.cloudBoostEnabled,
      maxTokens: Math.min(effectiveRouter.local.maxTokens, effectiveSettings.brevityBudget.maxTokens),
      systemRules: [
        ...CORE_SYSTEM_RULES,
        ...buildBrevityRules(effectiveSettings.brevityBudget),
        ...(compaction.summaryRule ? [compaction.summaryRule] : []),
        ...scopedContext.extraContextRules,
        ...macroRes.extraRules,
        ...(overrideOptions?.extraRules ?? []),
      ],
      memoryHooks: scopedContext.selectedMemoryHooks,
      history: compaction.recentHistory,
      attachment: batch[0],
      attachments: batch.length > 0 ? batch : undefined,
      timeoutMs: effectiveRouter.timeoutMs,
      allowFallback: effectiveRouter.allowFallback,
      cloudModel: effectiveRouter.cloudModel,
      local: effectiveRouter.local,
      settings: effectiveSettings,
      maxAttachments: effectiveSettings.maxAttachments,
      lowEndMode: deviceTierReport.lowEnd,
      security: {
        lockdownActive,
        pins: securityPins,
        sensitiveTokens: sensorSnapshot.location?.label
          ? [sensorSnapshot.location.label]
          : undefined,
        onSecurityEvent: logSecurityEvent,
        onSecurityAlert: raiseSecurityAlert,
        onAuthFailure: handleAuthFailure,
      },
      preferOcrOnly: overrideOptions?.preferOcrOnly,
      hasLocationContext: scopedContext.contextUsed.some((item) => item.kind === 'sensor' && item.label.toLowerCase().includes('location')),
      hasFileContext: scopedContext.contextUsed.some((item) => item.kind === 'file'),
      deepCheck: Boolean(effectiveSettings.deepCheckEnabled),
      replyLanguage: effectiveSettings.replyLanguage ?? 'auto',
      sessionLanguage:
        sessionsRef.current.find((s) => s.id === sessionId)?.detectedLanguage ?? null,
      groundingNote: extractSnippetGroundingNote(dispatchPrompt, scopedContext.contextUsed),
      enableLiteOfflineFallback: true,
      cachedStatusSummary: loadCachedStatusSummary() ?? undefined,
      lastAssistantText,
      signal: controller.signal,
      onStatus: (status) => {
        setRouteStatus(status);
      },
      onToken: (chunk) => {
        liveText += chunk;
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === assistantMsgId ? { ...m, content: liveText } : m
                  ),
                }
              : s
          )
        );
      },
    });

    setIsStreaming(false);
    abortRef.current = null;

    if (result.ok && offlineVoiceQueue.length > 0) {
      clearOfflineVoiceQueue();
      setOfflineVoiceQueue([]);
    }

    const finalText = result.text || liveText;
    const resultMetaWithContext = {
      ...result.meta,
      ...(scopedContext.contextUsed.length > 0 ? { contextUsed: scopedContext.contextUsed } : {}),
      ...(compaction.compacted
        ? {
            compacted: true,
            compactedTurns: compaction.compactedTurnCount,
            savedCharsEstimate: compaction.savedCharsEstimate,
          }
        : {}),
      ...(scopedContext.recalledCrossChat && scopedContext.selectedMemoryHooks.length > 0
        ? {
            rememberedFromEarlier: true,
            rememberedCount: scopedContext.selectedMemoryHooks.length,
          }
        : {}),
      ...(macroRes.matched && macroRes.macro ? { macroUsed: `/${macroRes.macro.command}` } : {}),
    };
    const smartMeta =
      isFirstExchange && result.ok
        ? generateSmartSessionMeta({
            prompt: input,
            reply: finalText,
            hasAttachment: batch.length > 0,
          })
        : null;

    if (result.ok && result.newOfflineMemoryNote) {
      const savedNote = result.newOfflineMemoryNote;
      setMemories((prev) => [
        {
          id: makeId('mem'),
          label: savedNote.label,
          content: savedNote.content,
          category: savedNote.category,
          scope: 'global',
          source: 'user',
          enabled: true,
          updatedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
    } else if (result.ok && effectiveSettings.autoLearnMemories !== false) {
      const currentSessionTitle =
        smartMeta?.title ?? sessionsRef.current.find((s) => s.id === sessionId)?.title;
      const candidate = extractAdaptiveMemoryCandidate(input, currentSessionTitle, memories);
      if (candidate) {
        setMemories((prev) => [
          {
            ...candidate,
            id: makeId('mem'),
            updatedAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
    }

    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              title: smartMeta && !s.titleManuallyEdited ? smartMeta.title : s.title,
              taskTag: smartMeta ? smartMeta.taskTag : s.taskTag,
              detectedLanguage: result.meta.detectedLanguage ?? s.detectedLanguage,
              updatedAt: new Date().toISOString(),
              messages: s.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: finalText,
                      streaming: false,
                      meta: resultMetaWithContext,
                      error: result.error,
                    }
                  : m
              ),
            }
          : s
      )
    );
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleRetryLast = () => {
    if (!activeSession || isStreaming) return;
    const lastUserIndex = [...activeSession.messages]
      .map((m, idx) => ({ role: m.role, idx }))
      .filter((x) => x.role === 'user')
      .pop()?.idx;
    if (lastUserIndex === undefined) return;
    const prompt = activeSession.messages[lastUserIndex].content;
    const prior = activeSession.messages.slice(0, lastUserIndex);
    runSend(prompt, undefined, prior, activeSession.id);
  };

  const handleSwitchToCloud = () => {
    if (isStreaming) return;
    const nextRouter: OrbitRouterConfig = {
      ...routerConfig,
      defaultRoute: 'auto',
      cloudBoostEnabled: true,
    };
    const nextSettings: SettingsState = {
      ...settings,
      privacyCeiling: { ...settings.privacyCeiling, routeLock: 'auto' },
    };
    setRouterConfig(nextRouter);
    setSettings(nextSettings);
    logSecurityEvent({
      category: 'route-mismatch',
      severity: 'info',
      title: 'Switched to Online (Cloud) mode',
      detail: 'Changed mode from Always on this device (Local Only) to Auto (Cloud when online).',
      target: 'Cloud · Managed',
      blocked: false,
    });

    if (!activeSession) return;
    const lastUserIndex = [...activeSession.messages]
      .map((m, idx) => ({ role: m.role, idx }))
      .filter((x) => x.role === 'user')
      .pop()?.idx;
    if (lastUserIndex === undefined) return;
    const lastAssistant = activeSession.messages[activeSession.messages.length - 1];
    const shouldReplayLast =
      lastAssistant?.role === 'assistant' &&
      (Boolean(lastAssistant.error) || Boolean(lastAssistant.meta?.liteOfflineMode));
    if (!shouldReplayLast) return;
    const prompt = activeSession.messages[lastUserIndex].content;
    const prior = activeSession.messages.slice(0, lastUserIndex);
    runSend(prompt, undefined, prior, activeSession.id, {
      routerOverride: nextRouter,
      settingsOverride: nextSettings,
    });
  };

  const handleQueueLastPrompt = () => {
    if (!activeSession || isStreaming) return;
    const lastUserMsg = [...activeSession.messages]
      .reverse()
      .find((m) => m.role === 'user' && m.content.trim().length > 0);
    if (!lastUserMsg) return;
    const prompt = lastUserMsg.content.trim();
    const updated = enqueueOfflineVoicePrompt(prompt);
    setOfflineVoiceQueue(updated);
    logSecurityEvent({
      category: 'runtime',
      severity: 'info',
      title: 'Queued prompt for later',
      detail: `Saved "${prompt.slice(0, 72)}" to the pending prompt queue while local server is unreachable.`,
      target: 'offline-queue',
      blocked: false,
    });
    const lastMsg = activeSession.messages[activeSession.messages.length - 1];
    if (lastMsg?.role === 'assistant') {
      setSessions((prev) =>
        prev.map((s) =>
          s.id !== activeSession.id
            ? s
            : {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === lastMsg.id
                    ? {
                        ...m,
                        error: m.error
                          ? {
                              ...m.error,
                              nextStep:
                                'Queued for later — tap Retry when your local LLM is online, or Switch to Cloud.',
                            }
                          : undefined,
                      }
                    : m
                ),
              }
        )
      );
    }
  };

  const handleTrimHistory = () => {
    if (!activeSession || isStreaming) return;
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== activeSession.id) return s;
        // Keep the latest 2 messages (most recent turn) so context opens up immediately
        const trimmedMessages = s.messages.length > 2 ? s.messages.slice(-2) : s.messages;
        return {
          ...s,
          messages: trimmedMessages.map((m) => (m.error ? { ...m, error: undefined } : m)),
          updatedAt: new Date().toISOString(),
        };
      })
    );
  };

  const handleExportActiveChat = () => {
    if (!activeSession) return;
    try {
      const md = formatSessionExportMarkdown({
        title: activeSession.title,
        taskTag: activeSession.taskTag,
        messages: activeSession.messages.map((m) => ({
          role: m.role,
          content: m.content,
          createdAt: m.createdAt,
        })),
      });
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `orbit-${activeSession.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'chat'}.md`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // Ignore download failure
    }
  };

  const handleSwitchReplyBranch = (messageId: string, branch: OrbitReplyBranchId) => {
    if (!activeSession) return;
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== activeSession.id) return s;
        return {
          ...s,
          messages: s.messages.map((m) => {
            if (m.id !== messageId || !m.branches?.[branch]) return m;
            const picked = m.branches[branch]!;
            return {
              ...m,
              content: picked.content,
              meta: picked.meta ?? m.meta,
              activeBranch: branch,
            };
          }),
        };
      })
    );
  };

  const handleForkReply = async (messageId: string, branch: OrbitReplyBranchId) => {
    if (!activeSession || isStreaming) return;
    const msgIdx = activeSession.messages.findIndex((m) => m.id === messageId);
    if (msgIdx < 0) return;
    const targetMsg = activeSession.messages[msgIdx];
    const priorUser = [...activeSession.messages.slice(0, msgIdx)]
      .reverse()
      .find((m) => m.role === 'user');
    if (!priorUser) return;

    const existingBranches = {
      ...(targetMsg.branches ?? {}),
      [targetMsg.activeBranch ?? 'concise']: {
        content: targetMsg.content,
        meta: targetMsg.meta,
        createdAt: targetMsg.createdAt,
      },
    };
    const { prompt, extraRules } = buildReplyForkPrompt(priorUser.content, branch);
    const branchRouter: OrbitRouterConfig =
      branch === 'local'
        ? { ...routerConfig, defaultRoute: 'local', cloudBoostEnabled: false }
        : routerConfig;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    const res = await sendToOrbit(prompt, {
      route: branchRouter.defaultRoute,
      surface,
      speedMode: branchRouter.speedMode,
      isOnline,
      cloudBoostEnabled: branchRouter.cloudBoostEnabled,
      maxTokens: Math.min(branchRouter.local.maxTokens, settings.brevityBudget.maxTokens),
      systemRules: [...CORE_SYSTEM_RULES, ...extraRules],
      memoryHooks: memories.filter((m) => m.enabled),
      history: [],
      timeoutMs: branchRouter.timeoutMs,
      allowFallback: branchRouter.allowFallback,
      cloudModel: branchRouter.cloudModel,
      local: branchRouter.local,
      settings,
      lowEndMode: deviceTierReport.lowEnd,
      signal: controller.signal,
    });

    setIsStreaming(false);
    abortRef.current = null;
    if (!res.ok) return;

    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== activeSession.id) return s;
        return {
          ...s,
          updatedAt: new Date().toISOString(),
          messages: s.messages.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  content: res.text,
                  meta: res.meta,
                  activeBranch: branch,
                  branches: {
                    ...existingBranches,
                    [branch]: {
                      content: res.text,
                      meta: res.meta,
                      createdAt: new Date().toISOString(),
                    },
                  },
                }
              : m
          ),
        };
      })
    );
  };

  const handleAddMemory = (hook: Omit<MemoryHook, 'id' | 'updatedAt'>) => {
    const created: MemoryHook = {
      ...hook,
      id: makeId('mem'),
      updatedAt: new Date().toISOString(),
    };
    setMemories((prev) => [created, ...prev]);
  };

  const handleToggleMemory = (id: string) => {
    setMemories((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, enabled: !m.enabled, updatedAt: new Date().toISOString() } : m
      )
    );
  };

  const handleDeleteMemory = (id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
  };

  const handleTogglePinMemory = (id: string) => {
    setMemories((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, pinned: !m.pinned, updatedAt: new Date().toISOString() } : m
      )
    );
  };

  const handleEditMemory = (
    id: string,
    patch: { label: string; content: string; sensitivity?: MemoryHook['sensitivity'] }
  ) => {
    setMemories((prev) =>
      prev.map((m) =>
        m.id === id
          ? {
              ...m,
              label: patch.label.trim() || m.label,
              content: patch.content.trim() || m.content,
              sensitivity: patch.sensitivity ?? m.sensitivity,
              updatedAt: new Date().toISOString(),
            }
          : m
      )
    );
  };

  const handleClearMemories = () => {
    setMemories([]);
  };

  const handleSaveMacro = (input: {
    id?: string;
    command: string;
    label: string;
    description?: string;
    template: string;
    enabled?: boolean;
  }): { ok: boolean; error?: string } => {
    const res = upsertCommandMacro(macros, input);
    if (res.ok) {
      setMacros(res.macros);
      logSecurityEvent({
        category: 'macro',
        severity: 'info',
        title: `Saved shortcut /${res.saved?.command ?? input.command}`,
        detail: `Updated local Command Deck shortcut "${res.saved?.label ?? input.label}".`,
        target: `/${res.saved?.command ?? input.command}`,
        blocked: false,
      });
    }
    return { ok: res.ok, error: res.error };
  };

  const handleDeleteMacro = (id: string) => {
    setMacros((prev) => deleteCommandMacro(prev, id));
  };

  const handleToggleMacro = (id: string) => {
    setMacros((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, enabled: !m.enabled, updatedAt: new Date().toISOString() } : m
      )
    );
  };

  const handleResetMacros = () => {
    setMacros(createDefaultCommandMacros());
  };

  const handleVoiceTranscriptEvent = (event: LiveVoiceTranscriptEvent) => {
    if (!voiceCallBufferRef.current) {
      voiceCallBufferRef.current = createVoiceCallBuffer(
        activeSessionIdRef.current,
        surfaceRef.current
      );
    }
    const nextBuffer = upsertVoiceBufferTurn(voiceCallBufferRef.current, {
      ...event,
      surface: surfaceRef.current,
    });
    voiceCallBufferRef.current = nextBuffer;
    persistPendingVoiceBuffer(nextBuffer);

    if (event.finalized) {
      flushActiveVoiceBuffer(false);
    }
  };

  const handleSendVoiceTurn = async (
    text: string
  ): Promise<{
    ok: boolean;
    reply: string;
    transport?: OrbitVoiceTransport;
    statusCard?: Array<{ label: string; value: string }>;
    shouldSpeak?: boolean;
  }> => {
    const clean = text.trim();
    if (!clean) return { ok: false, reply: '' };

    if (isStatusReportPhrase(clean)) {
      const report = await handleStatusReport({ triggerText: clean, source: 'voice' });
      if (!report) {
        return { ok: true, reply: '', transport: 'local-voice', shouldSpeak: false };
      }
      return {
        ok: true,
        reply: report.spoken,
        transport: 'local-voice',
        statusCard: report.lines,
        shouldSpeak: report.shouldSpeak,
      };
    }

    const activeSess =
      sessionsRef.current.find((s) => s.id === activeSessionIdRef.current) ?? null;
    const historyForModel = (activeSess?.messages ?? [])
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    if (!voiceCallBufferRef.current) {
      voiceCallBufferRef.current = createVoiceCallBuffer(
        activeSessionIdRef.current,
        surfaceRef.current
      );
    }
    voiceCallBufferRef.current = upsertVoiceBufferTurn(voiceCallBufferRef.current, {
      role: 'user',
      text: clean,
      transport: 'local-voice',
      model: 'local-voice',
      surface: surfaceRef.current,
      mode: 'replace',
      finalized: true,
    });
    persistPendingVoiceBuffer(voiceCallBufferRef.current);

    const predictedVoicePlan = resolveRoutePlan(
      routerConfig.defaultRoute,
      routerConfig.speedMode,
      routerConfig.allowFallback,
      {
        isOnline,
        cloudBoostEnabled: routerConfig.cloudBoostEnabled,
        routeLock: settings.privacyCeiling.routeLock,
      }
    );

    const scopedVoiceContext = selectScopedContext({
      prompt: clean,
      memoryHooks: memories,
      sessions: sessionsRef.current,
      sensorSnapshot,
      fileIndex,
      disabledScopes: disabledContextScopes,
      settings,
      targetBrain: predictedVoicePlan.primary,
    });

    const result = await sendToOrbit(clean, {
      route: routerConfig.defaultRoute,
      surface: surfaceRef.current,
      speedMode: routerConfig.speedMode,
      isOnline,
      cloudBoostEnabled: routerConfig.cloudBoostEnabled,
      maxTokens: Math.min(
        384,
        Math.max(256, Math.min(routerConfig.local.maxTokens, settings.brevityBudget.maxTokens))
      ),
      systemRules: [
        ...CORE_SYSTEM_RULES,
        VOICE_SYSTEM_RULE,
        ...buildBrevityRules(settings.brevityBudget, { voiceMode: true }),
        ...scopedVoiceContext.extraContextRules,
      ],
      memoryHooks: scopedVoiceContext.selectedMemoryHooks,
      history: historyForModel,
      timeoutMs: routerConfig.timeoutMs,
      allowFallback: routerConfig.allowFallback,
      cloudModel: routerConfig.cloudModel,
      local: routerConfig.local,
      settings,
      voiceMode: true,
      replyLanguage: settings.replyLanguage ?? 'auto',
      sessionLanguage: activeSess?.detectedLanguage ?? null,
      enableLiteOfflineFallback: true,
      cachedStatusSummary: loadCachedStatusSummary() ?? undefined,
      security: {
        lockdownActive,
        pins: securityPins,
        sensitiveTokens: sensorSnapshot.location?.label
          ? [sensorSnapshot.location.label]
          : undefined,
        onSecurityEvent: logSecurityEvent,
        onSecurityAlert: raiseSecurityAlert,
        onAuthFailure: handleAuthFailure,
      },
    });

    if (result.ok && result.newOfflineMemoryNote) {
      const savedNote = result.newOfflineMemoryNote;
      setMemories((prev) => [
        {
          id: makeId('mem'),
          label: savedNote.label,
          content: savedNote.content,
          category: savedNote.category,
          scope: 'global',
          source: 'voice-takeaway',
          enabled: true,
          updatedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
    }

    let replyText = result.ok
      ? result.text
      : result.error?.message || 'Unable to reach the local runtime right now, Sir.';
    if (!result.ok && !isOnline) {
      const updatedQueue = enqueueOfflineVoicePrompt(clean);
      setOfflineVoiceQueue(updatedQueue);
      replyText =
        'No local or cloud runtime is reachable offline right now, Sir. Your prompt is queued and saved to this thread.';
    } else if (result.ok && offlineVoiceQueue.length > 0) {
      clearOfflineVoiceQueue();
      setOfflineVoiceQueue([]);
    }

    const resolvedTransport: OrbitVoiceTransport = resolveFallbackVoiceTransport(
      result.meta.brain
    );

    if (!voiceCallBufferRef.current) {
      voiceCallBufferRef.current = createVoiceCallBuffer(
        activeSessionIdRef.current,
        surfaceRef.current
      );
    }
    // Tag user turn with the resolved transport too, then record assistant reply and flush immediately
    voiceCallBufferRef.current = upsertVoiceBufferTurn(voiceCallBufferRef.current, {
      role: 'user',
      text: clean,
      transport: resolvedTransport,
      model: result.meta.model,
      surface: surfaceRef.current,
      mode: 'replace',
      finalized: true,
    });
    voiceCallBufferRef.current = upsertVoiceBufferTurn(voiceCallBufferRef.current, {
      role: 'assistant',
      text: replyText,
      transport: resolvedTransport,
      model: result.meta.model,
      surface: surfaceRef.current,
      mode: 'replace',
      finalized: true,
    });
    persistPendingVoiceBuffer(voiceCallBufferRef.current);
    flushActiveVoiceBuffer(false);
    return { ok: result.ok, reply: replyText, transport: resolvedTransport };
  };

  const coreActivity: OrbitCoreActivity =
    voicePhase === 'thinking'
      ? 'thinking'
      : isStreaming
        ? routeStatus?.phase === 'routing' ||
          routeStatus?.phase === 'ocr' ||
          routeStatus?.phase === 'fallback'
          ? 'routing'
          : 'thinking'
        : 'idle';

  const coreBrainTone: OrbitCoreBrainTone = useMemo(() => {
    if (isStreaming && routeStatus?.target) {
      return routeStatus.target;
    }
    if (!isOnline || routerConfig.defaultRoute === 'local') return 'local';
    if (routerConfig.defaultRoute === 'offline-first' && !routerConfig.cloudBoostEnabled) {
      return 'local';
    }
    return 'cloud';
  }, [isStreaming, routeStatus?.target, isOnline, routerConfig.defaultRoute, routerConfig.cloudBoostEnabled]);

 return (
    <div className="h-dvh min-h-screen w-full flex flex-col relative overflow-hidden bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Reactive J.A.R.V.I.S. core node-net & orbital rings driven by live routing, brain target, and audio amplitude */}
      <OrbitCoreCanvas
        theme={theme}
        bootPhase={bootPhase}
        surface={surface}
        activity={coreActivity}
        brainTone={coreBrainTone}
        voiceActive={voiceActive || liveVoiceOpen}
        voiceLevel={voiceLevel}
        voicePhase={liveVoiceOpen ? voicePhase : voiceActive ? 'listening' : 'off'}
        hudActive={liveVoiceOpen}
        lowEndActive={deviceTierReport.lowEnd}
        lockdownActive={lockdownActive}
      />

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
        <div className="min-w-0 flex-1">
          <DeskEscalationBanner
            alerts={approvalDesk.alerts}
            onAppendChecklist={(alert) => {
              if (!alert.checklistItem?.label) return;
              approvalDesk.enqueueProposal(
                'append_checklist',
                {
                  label: alert.checklistItem.label,
                  category: alert.checklistItem.category ?? 'Escalations',
                },
                alert.source,
              );
              approvalDesk.setDrawerOpen(true);
            }}
            onHandoffLiveVoice={() => {
              setLiveVoiceOpen(true);
            }}
            onDismiss={approvalDesk.dismissAlert}
          />
        </div>
        <button
          type="button"
          onClick={() => approvalDesk.setDrawerOpen(true)}
          className="rounded border border-zinc-700 bg-zinc-900/90 px-2.5 py-1 text-xs text-zinc-100 hover:bg-zinc-800"
        >
          Approvals ({approvalDesk.pendingCount})
        </button>
      </div>

      {approvalDesk.digest.enabled && (
        <div className="relative z-10 px-3 pt-2">
          <ScopedDigestCard
            digest={approvalDesk.digest}
            onToggleEnabled={approvalDesk.toggleDigest}
            onRefresh={approvalDesk.refreshDigest}
          />
        </div>
      )}

      <ApprovalQueueDrawer
        open={approvalDesk.drawerOpen}
        proposals={approvalDesk.proposals}
        onClose={() => approvalDesk.setDrawerOpen(false)}
        onApprove={approvalDesk.approveProposal}
        onEditAndApprove={approvalDesk.editAndApproveProposal}
        onReject={approvalDesk.rejectProposal}
      />

      {/* Root-level BootIntro overlay (z-50, guaranteed fresh-launch animation & unmounts cleanly on exit) */}
      {showIntro && (
        <BootIntro
          key={introRunKey}
          isOnline={isOnline}
          cloudBoostEnabled={routerConfig.cloudBoostEnabled}
          localEndpointUrl={routerConfig.local.endpointUrl}
          exiting={introExiting}
          onBeginExit={handleBeginBootExit}
          onComplete={handleBootComplete}
        />
      )}

      {/* Flagship GPU-composited Slide-Over History & Navigation Drawer */}
      <HistoryDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        view={view}
        onSelectView={setView}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onNewChat={startNewChat}
        onSelectSession={selectSession}
        onDeleteSession={deleteSession}
        onRenameSession={commitRename}
        onCycleTaskTag={cycleSessionTaskTag}
        technicalWords={technicalWords}
      />

      {/* Read-only Append-Only Security Ledger Drawer */}
      <SecurityLogDrawer
        open={securityLogOpen}
        onClose={() => setSecurityLogOpen(false)}
        ledger={securityLedger}
        technicalWords={technicalWords}
      />

      {/* Lazy-mounted Mobile Drag-Up Inspector & Logs Sheet */}
      <MobileInspectorSheet
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        routeLabel={statusPillLabel}
        routeStatus={routeStatus}
        contextItems={
          [...activeMessages].reverse().find((m) => m.meta?.contextUsed?.length)?.meta?.contextUsed ?? []
        }
        securityLedger={securityLedger}
        lockdownActive={lockdownActive}
        technicalWords={technicalWords}
      />

      {/* Clean Full-Viewport Responsive Shell with subtle desktop/tablet push parallax */}
      <div
        className={`relative z-10 flex-1 min-h-0 w-full flex flex-col min-w-0 orbit-shell-reveal orbit-shell-push ${
          bootPhase === 'booting'
            ? 'opacity-0 translate-y-3 pointer-events-none'
            : drawerOpen
              ? 'opacity-95 md:translate-x-6 md:scale-[0.992]'
              : 'opacity-100 translate-y-0 translate-x-0 scale-100'
        }`}
      >
        {/* Minimal Top Bar: Drawer icon, O.R.B.I.T. logo/title, and status pill */}
        <header className="orbit-safe-header border-b border-[var(--border-hairline)] bg-[var(--surface-panel-glass)] backdrop-blur-md shrink-0">
          <div className="h-14 orbit-header-inner flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open chat history drawer"
                className="p-1.5 -ml-1 rounded-md text-[var(--ink-secondary)] hover:text-[var(--accent)] hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer shrink-0"
              >
                <PanelLeft className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => setView('assistant')}
                className="inline-flex items-center gap-2 text-[var(--ink-primary)] cursor-pointer whitespace-nowrap shrink-0"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                  className="text-[var(--accent)] shrink-0"
                >
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
                  <ellipse
                    cx="12"
                    cy="12"
                    rx="9"
                    ry="3.6"
                    stroke="currentColor"
                    strokeWidth="1.35"
                    transform="rotate(-24 12 12)"
                  />
                  <circle cx="12" cy="12" r="2" fill="currentColor" />
                </svg>
                <span className="font-display font-semibold text-sm tracking-tight whitespace-nowrap shrink-0">
                  {view === 'assistant' ? 'O.R.B.I.T.' : view === 'memory' ? 'Memory' : 'Router'}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
              {wakeWordEnabled && (
                <button
                  type="button"
                  onClick={() => setView('router')}
                  data-testid="wake-listening-pill"
                  title="Hands-free wake listener ('Hey O.R.B.I.T.') active — tap to configure"
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-emerald-400/40 bg-emerald-500/10 text-[11px] font-medium text-emerald-400 hover:bg-emerald-500/15 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full bg-emerald-400 ${
                      wakeStatus === 'listening' ? 'animate-pulse' : ''
                    }`}
                  />
                  <span className="hidden sm:inline">
                    {wakeStatus === 'unsupported'
                      ? 'Wake · Ready'
                      : wakeStatus === 'paused'
                        ? 'Wake · Paused'
                        : 'Wake · Hey O.R.B.I.T.'}
                  </span>
                  <span className="sm:hidden">Wake</span>
                </button>
              )}

              <span
                data-testid="header-status-pill"
                title={`${statusPillLabel} · Device mode: ${
                  surface === 'commute' ? 'Car' : surface === 'phone' ? 'Phone' : 'PC'
                }${surfacePreference === 'auto' ? ' (Auto)' : ' (Manual)'}`}
                className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full border text-[11px] font-medium whitespace-nowrap shrink-0 ${
                  isStatusWarn
                    ? 'border-[var(--status-warn)]/45 text-[var(--status-warn)] bg-[var(--surface-subtle)]'
                    : 'border-[var(--border-hud)] text-[var(--ink-secondary)] bg-[var(--surface-subtle)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    isStatusWarn ? 'bg-[var(--status-warn)]' : 'bg-[var(--accent)]'
                  }`}
                />
                <span className="sm:hidden">{statusPillLabel}</span>
                <span className="hidden sm:inline">{statusPillLabel}</span>
              </span>
            </div>
          </div>
        </header>

        <SecurityAlertBanner
          alert={activeSecurityAlert}
          lockdownActive={lockdownActive}
          onApproveEndpoint={handleApproveEndpoint}
          onLockdown={handleLockdown}
          onResumeLockdown={handleResumeLockdown}
          onOpenLog={() => setSecurityLogOpen(true)}
          onDismiss={() => setActiveSecurityAlert(null)}
        />

        <main className="flex-1 min-h-0 overflow-hidden flex flex-col">
          {view === 'assistant' && (
            <AssistantView
              messages={activeMessages}
              surface={surface}
              routeMode={routerConfig.defaultRoute}
              onRouteModeChange={handleRouteModeChange}
              isOnline={isOnline}
              cloudBoostEnabled={routerConfig.cloudBoostEnabled}
              cloudConfigured={cloudConfigured}
              onToggleCloudBoost={handleToggleCloudBoost}
              isStreaming={isStreaming}
              routeStatus={routeStatus}
              localCtxSize={routerConfig.local.ctxSize}
              bootReady={bootPhase !== 'booting'}
              userTitle={settings.userTitle}
              maxAttachments={settings.maxAttachments}
              lowEndActive={deviceTierReport.lowEnd}
              liveVoiceOpen={liveVoiceOpen}
              onToggleLiveVoice={(nextOpen) => {
                if (nextOpen) {
                  openLiveVoiceCall();
                } else {
                  endLiveVoiceCall();
                }
              }}
              wakeWordActive={wakeWordEnabled}
              voiceConfig={
                routerConfig.voice ?? {
                  presetId: 'jarvis-deep',
                  wakeWordEnabled: false,
                  ttsEnabled: true,
                  silenceDelayMs: DEFAULT_VOICE_SILENCE_MS,
                  locale: 'en-PH',
                  rawMicMode: false,
                  preferredVoiceURI: '',
                  allowBrowserTts: false,
                  endGraceMs: DEFAULT_VOICE_END_GRACE_MS,
                  holdToTalk: false,
                }
              }
              onUpdateVoiceConfig={(patch) =>
                setRouterConfig((prev) => ({
                  ...prev,
                  voice: {
                    ...(prev.voice ?? {
                      presetId: 'jarvis-deep',
                      wakeWordEnabled: false,
                      ttsEnabled: true,
                      silenceDelayMs: DEFAULT_VOICE_SILENCE_MS,
                    }),
                    ...patch,
                  },
                }))
              }
              onVoiceDiagnostic={(entry) =>
                logSecurityEvent({
                  category: 'voice',
                  severity: entry.severity ?? 'info',
                  title: entry.title,
                  detail: entry.detail,
                  target: entry.code,
                  blocked: false,
                })
              }
              memoryHooks={memories}
              fileIndex={fileIndex}
              sensorChips={sensorChips}
              onDismissSensorChip={handleDismissSensorChip}
              disabledContextScopes={disabledContextScopes}
              onToggleContextScope={handleToggleContextScope}
              offlineVoiceQueueCount={offlineVoiceQueue.length}
              routeGuardBadge={
                routeGuard.badgeLabel
                  ? {
                      label: routeGuard.badgeLabel,
                      reason: routeGuard.reason,
                      tone: routeGuard.tone,
                    }
                  : null
              }
              liveVoiceInitialPrompt={liveVoiceInitialPrompt}
              onConsumeLiveVoiceInitialPrompt={() => setLiveVoiceInitialPrompt(null)}
              onVoiceStateChange={(listening, level) => {
                setVoiceActive(listening);
                setVoiceLevel(level);
              }}
              onLiveVoicePhaseChange={(nextPhase, level) => {
                setVoicePhase(nextPhase);
                setVoiceLevel(level);
              }}
              onVoiceTranscriptEvent={handleVoiceTranscriptEvent}
              onFlushVoiceTranscripts={flushActiveVoiceBuffer}
              onSendVoiceTurn={handleSendVoiceTurn}
              onSend={(text, atts, opts) => runSend(text, atts, undefined, undefined, opts)}
              onStop={handleStop}
              onRetryLast={handleRetryLast}
              onSwitchToCloud={handleSwitchToCloud}
              onQueueLast={handleQueueLastPrompt}
              showReasoningDebug={Boolean(settings.showReasoningDebug)}
              onTrimHistory={handleTrimHistory}
              onNewChat={startNewChat}
              onOpenRouter={() => setView('router')}
              routeLabel={statusPillLabel}
              routeWarn={isStatusWarn}
              onOpenInspector={() => setInspectorOpen(true)}
              onLockdown={handleLockdown}
              onOpenSecurityLog={() => setSecurityLogOpen(true)}
              onExportChat={handleExportActiveChat}
              onForkReply={handleForkReply}
              onSwitchReplyBranch={handleSwitchReplyBranch}
              technicalWords={technicalWords}
              deepCheckEnabled={Boolean(settings.deepCheckEnabled)}
              onToggleDeepCheck={() =>
                setSettings((prev) => ({ ...prev, deepCheckEnabled: !prev.deepCheckEnabled }))
              }
              onStatusReport={() => {
                void handleStatusReport();
              }}
              macros={macros}
              runtimeTag={runtimeReport.shortTag}
            />
          )}

          {view === 'memory' && (
            <MemoryView
              memories={memories}
              onAddMemory={handleAddMemory}
              onToggleMemory={handleToggleMemory}
              onTogglePinMemory={handleTogglePinMemory}
              onEditMemory={handleEditMemory}
              onDeleteMemory={handleDeleteMemory}
              onClearMemories={handleClearMemories}
              autoLearnMemories={settings.autoLearnMemories !== false}
              onToggleAutoLearnMemories={() =>
                setSettings((prev) => ({
                  ...prev,
                  autoLearnMemories: prev.autoLearnMemories === false,
                }))
              }
              macros={macros}
              onSaveMacro={handleSaveMacro}
              onToggleMacro={handleToggleMacro}
              onDeleteMacro={handleDeleteMacro}
              onResetMacros={handleResetMacros}
              technicalWords={technicalWords}
            />
          )}

          {view === 'router' && (
            <RouterView
              config={routerConfig}
              onChangeConfig={setRouterConfig}
              settings={settings}
              onChangeSettings={setSettings}
              onRouteLockChange={handleRouteLockChange}
              theme={theme}
              onChangeTheme={setTheme}
              isOnline={isOnline}
              detectedSurface={detectedSurface}
              surfacePreference={surfacePreference}
              onChangeSurfacePreference={setSurfacePreference}
              sensorPrefs={sensorPrefs}
              onChangeSensorPrefs={setSensorPrefs}
              sensorSnapshot={sensorSnapshot}
              fileIndex={fileIndex}
              onIndexBrowserFiles={handleIndexBrowserFiles}
              onClearFileIndex={handleClearFileIndex}
              onReplayIntro={handleReplayIntro}
              securityPins={securityPins}
              securityLedgerCount={securityLedger.length}
              lockdownActive={lockdownActive}
              storageKeyWarnings={storageKeyWarnings}
              onApproveEndpoint={handleApproveEndpoint}
              onRemoveEndpointPin={handleRemoveEndpointPin}
              onLockdown={handleLockdown}
              onResumeLockdown={handleResumeLockdown}
              onOpenSecurityLog={() => setSecurityLogOpen(true)}
              deviceTierReport={deviceTierReport}
              runtimeReport={runtimeReport}
              onClearAppData={handleClearAppData}
              onLocalProbeResult={(probe) => {
                logSecurityEvent({
                  category: 'endpoint',
                  severity: probe.reachable ? 'info' : 'warn',
                  title: probe.reachable
                    ? 'Local AI server reachable'
                    : 'LOCAL_UNREACHABLE · No local AI running',
                  detail: probe.reachable
                    ? `Connected to ${probe.endpointUrl} (${probe.latencyMs} ms).`
                    : `Checked ${probe.endpointUrl} — no local AI model responded. Lite Offline Mode remains active.`,
                  target: probe.endpointUrl,
                  blocked: false,
                });
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
