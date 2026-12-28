import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Hand,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  MemoryHook,
  OrbitRouteMode,
  OrbitSurface,
  OrbitVoiceConfig,
  OrbitVoicePhase,
  OrbitVoiceTransport,
} from '../orbit/types';
import { clampEndGraceMs, clampSilenceDelayMs } from '../orbit/context';
import {
  isStatusReportPhrase,
  shouldSuppressStatusTrigger,
  STATUS_REPORT_COOLDOWN_MS,
  TTS_ECHO_GRACE_MS,
} from '../orbit/statusReport';
import {
  base64Pcm16ToFloat32,
  buildAudioCaptureConstraints,
  computeRmsLevel,
  formatGraceDelayMs,
  formatPauseCountdownLabel,
  formatSpokenCaption,
  getVoicePreset,
  getVoiceTransportBadge,
  pcmFloat32ToBase64,
  resolveVoiceLocaleCandidates,
  selectVoiceTransport,
} from '../orbit/voice';
import { orbitVoiceController } from '../orbit/voiceController';
import {
  combineTranscriptBuffers,
  detectVoiceClipping,
  mergeTranscriptChunk,
  processSpeechRecognitionResults,
} from '../orbit/voiceTranscripts';

export interface LiveVoiceTranscriptEvent {
  role: 'user' | 'assistant';
  text: string;
  transport: OrbitVoiceTransport;
  model: string;
  mode?: 'append' | 'replace';
  finalized?: boolean;
}

export interface LiveVoiceDiagnosticEntry {
  title: string;
  detail: string;
  severity?: 'info' | 'warn';
  code?: string;
}

interface LiveVoiceHudProps {
  open: boolean;
  surface: OrbitSurface;
  isOnline: boolean;
  routeMode: OrbitRouteMode;
  cloudBoostEnabled: boolean;
  cloudConfigured: boolean;
  wakeWordActive: boolean;
  voiceConfig: OrbitVoiceConfig;
  memoryHooks: MemoryHook[];
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
  onVoiceStateChange: (phase: OrbitVoicePhase, level: number) => void;
  onVoiceTranscriptEvent: (event: LiveVoiceTranscriptEvent) => void;
  onFlushVoiceTranscripts: (includeInFlight?: boolean) => void;
  onSendLocalTurn: (text: string) => Promise<{
    ok: boolean;
    reply: string;
    transport?: OrbitVoiceTransport;
    statusCard?: Array<{ label: string; value: string }>;
    shouldSpeak?: boolean;
  }>;
  onClose: () => void;
  onVoiceDiagnostic?: (entry: LiveVoiceDiagnosticEntry) => void;
  onUpdateVoiceConfig?: (patch: Partial<OrbitVoiceConfig>) => void;
  runtimeTag?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult:
    | ((event: {
        resultIndex?: number;
        results: ArrayLike<{ isFinal?: boolean } & ArrayLike<{ transcript: string }>>;
      }) => void)
    | null;
  onerror: ((ev?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const PRE_WARM_GRACE_MS = 180;

const TELEMETRY_LABELS: Record<OrbitVoicePhase, string> = {
  off: 'Standing by',
  'standing-by': 'Standing by',
  listening: 'Listening',
  thinking: 'Analyzing',
  speaking: 'Speaking',
};

/**
 * Full-duplex translucent Voice HUD rendered directly over the live animated OrbitCoreCanvas:
 * - Online + Cloud Boost: Gemini Live API WebSocket (/api/orbit/live) with 16kHz PCM input,
 *   24kHz gapless PCM output, live output amplitude sync, and instant barge-in interruption.
 * - Offline / Fallback: Browser/native Speech-to-Text -> local runtime -> J.A.R.V.I.S. deep male TTS
 *   with barge-in interruption.
 */
export function LiveVoiceHud({
  open,
  surface,
  isOnline,
  routeMode,
  cloudBoostEnabled,
  cloudConfigured,
  wakeWordActive,
  voiceConfig,
  memoryHooks,
  history,
  initialPrompt,
  onConsumeInitialPrompt,
  onVoiceStateChange,
  onVoiceTranscriptEvent,
  onFlushVoiceTranscripts,
  onSendLocalTurn,
  onClose,
  onVoiceDiagnostic,
  onUpdateVoiceConfig,
  runtimeTag = 'App / WebView',
}: LiveVoiceHudProps) {
  const baseSelection = useMemo(
    () =>
      selectVoiceTransport({
        isOnline,
        routeMode,
        cloudBoostEnabled,
        cloudConfigured,
      }),
    [isOnline, routeMode, cloudBoostEnabled, cloudConfigured]
  );

  const [fallbackForced, setFallbackForced] = useState(false);
  const [lastFallbackTransport, setLastFallbackTransport] = useState<OrbitVoiceTransport>('local-voice');
  const activeTransport: OrbitVoiceTransport = fallbackForced
    ? lastFallbackTransport
    : baseSelection.transport;
  const effectiveBadgeTransport: OrbitVoiceTransport =
    activeTransport === 'live-cloud' && !fallbackForced
      ? 'live-cloud'
      : lastFallbackTransport;
  const transportBadge = getVoiceTransportBadge(effectiveBadgeTransport);

  const preset = useMemo(
    () => getVoicePreset(voiceConfig.presetId),
    [voiceConfig.presetId]
  );

  const pauseWindowMs = clampSilenceDelayMs(voiceConfig.silenceDelayMs);
  const endGraceMs = clampEndGraceMs(voiceConfig.endGraceMs);
  const holdToTalkEnabled = Boolean(voiceConfig.holdToTalk);
  const localeCandidates = useMemo(
    () => resolveVoiceLocaleCandidates(voiceConfig.locale),
    [voiceConfig.locale]
  );

  const [phase, setPhase] = useState<OrbitVoicePhase>('standing-by');
  const [micState, setMicState] = useState<'warming' | 'ready' | 'unavailable'>('warming');
  const [activeLocale, setActiveLocale] = useState<string>(localeCandidates[0] ?? 'en-PH');
  const [muted, setMuted] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(voiceConfig.ttsEnabled);
  const [userCaption, setUserCaption] = useState('');
  const [interimCaption, setInterimCaption] = useState('');
  const [assistantCaption, setAssistantCaption] = useState('');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [clippingHint, setClippingHint] = useState<string | null>(null);
  const [pttPressed, setPttPressed] = useState(false);
  const [micAvailable, setMicAvailable] = useState(true);
  const [fallbackInput, setFallbackInput] = useState('');
  const [waitingPause, setWaitingPause] = useState(false);
  const [remainingSilenceMs, setRemainingSilenceMs] = useState(pauseWindowMs);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState(false);
  const [hudStatusCard, setHudStatusCard] = useState<Array<{ label: string; value: string }> | null>(null);

  const phaseRef = useRef<OrbitVoicePhase>('standing-by');
  const mutedRef = useRef(false);
  const micAvailableRef = useRef(true);
  const speakerEnabledRef = useRef(speakerEnabled);
  const pauseWindowMsRef = useRef(pauseWindowMs);
  const endGraceMsRef = useRef(endGraceMs);
  const holdToTalkRef = useRef(holdToTalkEnabled);
  const pttPressedRef = useRef(false);
  const rawMicModeRef = useRef(Boolean(voiceConfig.rawMicMode));
  const localeIndexRef = useRef(0);
  const userTurnTextRef = useRef('');
  const assistantTurnTextRef = useRef('');
  // Dedicated ref accumulators prevent stale closures from dropping leading finalized words
  const finalizedRef = useRef('');
  const interimRef = useRef('');
  const bestInterimRef = useRef('');
  const speechStartedAtRef = useRef(0);
  const lastDiagKeyRef = useRef('');
  const lastTtsEndedAtRef = useRef(0);
  const lastSpokenTextRef = useRef('');
  const lastStatusTriggerAtRef = useRef(0);
  const pauseDeadlineRef = useRef(0);
  const pauseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const preWarmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pttReleaseGraceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startSttFnRef = useRef<(() => void) | null>(null);
  const transcriptEventRef = useRef(onVoiceTranscriptEvent);
  const flushTranscriptsRef = useRef(onFlushVoiceTranscripts);
  const diagnosticRef = useRef(onVoiceDiagnostic);

  useEffect(() => {
    pauseWindowMsRef.current = pauseWindowMs;
    if (!waitingPause) {
      setRemainingSilenceMs(pauseWindowMs);
    }
  }, [pauseWindowMs, waitingPause]);

  useEffect(() => {
    endGraceMsRef.current = endGraceMs;
  }, [endGraceMs]);

  useEffect(() => {
    holdToTalkRef.current = holdToTalkEnabled;
    if (!holdToTalkEnabled && pttPressedRef.current) {
      pttPressedRef.current = false;
      setPttPressed(false);
    }
  }, [holdToTalkEnabled]);

  useEffect(() => {
    rawMicModeRef.current = Boolean(voiceConfig.rawMicMode);
  }, [voiceConfig.rawMicMode]);

  useEffect(() => {
    micAvailableRef.current = micAvailable;
  }, [micAvailable]);

  useEffect(() => {
    localeIndexRef.current = 0;
    setActiveLocale(localeCandidates[0] ?? 'en-PH');
  }, [localeCandidates]);

  useEffect(() => {
    transcriptEventRef.current = onVoiceTranscriptEvent;
  }, [onVoiceTranscriptEvent]);

  useEffect(() => {
    flushTranscriptsRef.current = onFlushVoiceTranscripts;
  }, [onFlushVoiceTranscripts]);

  useEffect(() => {
    diagnosticRef.current = onVoiceDiagnostic;
  }, [onVoiceDiagnostic]);

  // Live WebSocket + WebAudio refs
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef(0);
  const outputRafRef = useRef(0);
  const bargeFramesRef = useRef(0);
  const pcmLockTokenRef = useRef<number | null>(null);

  // Local STT / TTS refs
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const ttsWaveRafRef = useRef(0);
  const localBusyRef = useRef(false);

  const clearSilenceCountdown = () => {
    if (pauseTimeoutRef.current !== null) {
      clearTimeout(pauseTimeoutRef.current);
      pauseTimeoutRef.current = null;
    }
    if (pauseIntervalRef.current !== null) {
      clearInterval(pauseIntervalRef.current);
      pauseIntervalRef.current = null;
    }
    pauseDeadlineRef.current = 0;
    setWaitingPause(false);
    setRemainingSilenceMs(pauseWindowMsRef.current);
  };

  const drainCombinedTranscript = (): string => {
    const activeInterim = mergeTranscriptChunk(bestInterimRef.current, interimRef.current, 'replace');
    const combined = combineTranscriptBuffers(finalizedRef.current, activeInterim).trim();
    finalizedRef.current = '';
    interimRef.current = '';
    bestInterimRef.current = '';
    speechStartedAtRef.current = 0;
    setInterimCaption('');
    setHasBufferedSpeech(false);
    return combined;
  };

  const updatePhaseAndLevel = (nextPhase: OrbitVoicePhase, level: number) => {
    phaseRef.current = nextPhase;
    setPhase(nextPhase);
    onVoiceStateChange(nextPhase, level);
  };

  const finalizeCurrentLiveTurns = () => {
    if (userTurnTextRef.current.trim()) {
      transcriptEventRef.current({
        role: 'user',
        text: '',
        transport: activeTransport,
        model: activeTransport === 'live-cloud' ? 'gemini-4-live' : 'local-voice',
        finalized: true,
      });
    }
    if (assistantTurnTextRef.current.trim()) {
      transcriptEventRef.current({
        role: 'assistant',
        text: '',
        transport: activeTransport,
        model: activeTransport === 'live-cloud' ? 'gemini-4-live' : 'local-voice',
        finalized: true,
      });
    }
    userTurnTextRef.current = '';
    assistantTurnTextRef.current = '';
  };

  const stopPcmOutputOnly = () => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore stopped buffer
      }
    });
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
    if (pcmLockTokenRef.current !== null) {
      const tok = pcmLockTokenRef.current;
      pcmLockTokenRef.current = null;
      orbitVoiceController.releaseExternalLock(tok);
    }
  };

  const interruptPlayback = () => {
    // 1) Stop all scheduled 24kHz Gemini Live PCM buffers immediately
    stopPcmOutputOnly();

    // 2) Cancel primary voice controller lock & any queued audio immediately
    orbitVoiceController.cancel({ notifyExternal: false, stopPrimary: false });
    if (ttsWaveRafRef.current) {
      window.cancelAnimationFrame(ttsWaveRafRef.current);
      ttsWaveRafRef.current = 0;
    }

    bargeFramesRef.current = 0;
    if (open) {
      updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', mutedRef.current ? 0 : 0.12);
    }
  };

  useEffect(() => {
    if (!open) return;
    const detachStopper = orbitVoiceController.registerExternalAudioStopper(stopPcmOutputOnly);
    const detachPrimary = orbitVoiceController.registerPrimaryAudioPlayer({
      id: 'gemini-live-pcm',
      isAvailable: () =>
        wsRef.current?.readyState === WebSocket.OPEN && activeTransport === 'live-cloud',
      playText: (text, opts) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return false;
        const payload =
          opts.owner === 'status'
            ? `Please read this exact short status summary aloud calmly in 1 to 2 sentences, adding nothing extra: ${text}`
            : text;
        wsRef.current.send(JSON.stringify({ type: 'text', text: payload }));
        return true;
      },
      stop: stopPcmOutputOnly,
    });
    return () => {
      detachPrimary();
      detachStopper();
    };
  }, [open, activeTransport]);

  useEffect(() => {
    mutedRef.current = muted;
    if (muted && phaseRef.current === 'listening') {
      updatePhaseAndLevel('standing-by', 0);
    } else if (!muted && open && phaseRef.current === 'standing-by') {
      updatePhaseAndLevel('listening', 0.12);
    }
  }, [muted, open]);

  useEffect(() => {
    speakerEnabledRef.current = speakerEnabled;
    if (outputGainRef.current && outputCtxRef.current) {
      outputGainRef.current.gain.setValueAtTime(
        speakerEnabled ? 1 : 0,
        outputCtxRef.current.currentTime
      );
    }
    if (!speakerEnabled) {
      orbitVoiceController.stop({ notifyExternal: false });
    }
  }, [speakerEnabled]);

  const speakLocalTts = (rawText: string, owner: 'hud' | 'status' = 'hud') => {
    const cleaned = formatSpokenCaption(rawText);
    if (!cleaned || !speakerEnabledRef.current) {
      updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.1);
      return;
    }

    let wavePhase = 0;
    const animateTtsRings = () => {
      if (phaseRef.current !== 'speaking') return;
      wavePhase += 0.22;
      const amp = 0.34 + Math.abs(Math.sin(wavePhase)) * 0.42 + Math.abs(Math.cos(wavePhase * 0.7)) * 0.18;
      onVoiceStateChange('speaking', Math.min(1, amp));
      ttsWaveRafRef.current = window.requestAnimationFrame(animateTtsRings);
    };

    const finishSpeak = () => {
      lastTtsEndedAtRef.current = Date.now();
      if (ttsWaveRafRef.current) {
        window.cancelAnimationFrame(ttsWaveRafRef.current);
        ttsWaveRafRef.current = 0;
      }
      if (open) {
        updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
      }
    };

    const result = orbitVoiceController.speak(cleaned, {
      owner,
      voiceConfig,
      enabled: speakerEnabledRef.current,
      interrupt: true,
      onStart: (_voice, used) => {
        lastSpokenTextRef.current = cleaned;
        updatePhaseAndLevel('speaking', 0.55);
        if (used === 'browser-tts') {
          ttsWaveRafRef.current = window.requestAnimationFrame(animateTtsRings);
        }
      },
      onEnd: finishSpeak,
      onError: finishSpeak,
    });

    if (result.ok) {
      lastSpokenTextRef.current = cleaned;
      updatePhaseAndLevel('speaking', 0.55);
    } else {
      if (result.blockedReason === 'tts_fallback_blocked') {
        setStatusNote('Kept quiet — backup phone/system voice is off.');
      }
      updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
    }
  };

  const handleLocalTextTurn = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || localBusyRef.current) return;

    const isStatusCmd = isStatusReportPhrase(clean);
    if (isStatusCmd) {
      const speechState = orbitVoiceController.getState();
      const guard = shouldSuppressStatusTrigger({
        nowMs: Date.now(),
        lastTriggeredAtMs: lastStatusTriggerAtRef.current,
        isSpeaking:
          phaseRef.current === 'speaking' ||
          speechState.activeAudioOwner === 'orbit' ||
          speechState.isSpeaking,
        lastTtsEndedAtMs: Math.max(lastTtsEndedAtRef.current, speechState.lastEndedAtMs),
        transcript: clean,
        lastSpokenText: lastSpokenTextRef.current || speechState.lastSpokenText,
        cooldownMs: STATUS_REPORT_COOLDOWN_MS,
        echoGraceMs: TTS_ECHO_GRACE_MS,
      });
      if (guard.suppress) return;
      lastStatusTriggerAtRef.current = Date.now();
    } else {
      setHudStatusCard(null);
    }

    localBusyRef.current = true;
    interruptPlayback();
    setUserCaption(clean);
    updatePhaseAndLevel('thinking', 0.2);

    try {
      const res = await onSendLocalTurn(clean);
      if (res.transport) {
        setLastFallbackTransport(res.transport);
      }
      if (res.statusCard) {
        setHudStatusCard(res.statusCard);
      }
      if (isStatusCmd && !res.reply) {
        updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
        return;
      }
      const reply = res.reply || (res.ok ? 'Standing by, Sir.' : 'Unable to reach the local runtime right now.');
      setAssistantCaption(formatSpokenCaption(reply));
      if (res.shouldSpeak === false) {
        updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
      } else {
        speakLocalTts(reply, isStatusCmd ? 'status' : 'hud');
      }
    } finally {
      localBusyRef.current = false;
    }
  };

  const commitBufferedSpeechNow = () => {
    const localBuffered = drainCombinedTranscript();
    if (localBuffered) {
      clearSilenceCountdown();
      void handleLocalTextTurn(localBuffered);
      return;
    }
    if (activeTransport === 'live-cloud' && wsRef.current?.readyState === WebSocket.OPEN) {
      clearSilenceCountdown();
      wsRef.current.send(JSON.stringify({ type: 'audioStreamEnd' }));
      if (userTurnTextRef.current.trim()) {
        updatePhaseAndLevel('thinking', 0.22);
      }
    }
  };

  const resetSilenceCountdown = (scheduleLocalAutoSubmit: boolean) => {
    const delay = pauseWindowMsRef.current;
    if (pauseTimeoutRef.current !== null) {
      clearTimeout(pauseTimeoutRef.current);
      pauseTimeoutRef.current = null;
    }
    if (pauseIntervalRef.current !== null) {
      clearInterval(pauseIntervalRef.current);
      pauseIntervalRef.current = null;
    }

    pauseDeadlineRef.current = Date.now() + delay;
    setWaitingPause(true);
    setRemainingSilenceMs(delay);

    pauseIntervalRef.current = setInterval(() => {
      const rem = Math.max(0, pauseDeadlineRef.current - Date.now());
      setRemainingSilenceMs(rem);
      if (rem <= 0 && pauseIntervalRef.current !== null) {
        clearInterval(pauseIntervalRef.current);
        pauseIntervalRef.current = null;
      }
    }, 120);

    pauseTimeoutRef.current = setTimeout(() => {
      clearSilenceCountdown();
      // Always flush finalized + interim combined so trailing/leading words are never dropped
      const text = drainCombinedTranscript();
      if (scheduleLocalAutoSubmit && text) {
        void handleLocalTextTurn(text);
      }
    }, delay);
  };

  const submitVoicePrompt = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    drainCombinedTranscript();
    clearSilenceCountdown();
    if (activeTransport === 'live-cloud' && wsRef.current?.readyState === WebSocket.OPEN) {
      interruptPlayback();
      finalizeCurrentLiveTurns();
      userTurnTextRef.current = clean;
      assistantTurnTextRef.current = '';
      setUserCaption(clean);
      setAssistantCaption('');
      transcriptEventRef.current({
        role: 'user',
        text: clean,
        transport: 'live-cloud',
        model: 'gemini-4-live',
        mode: 'replace',
        finalized: true,
      });
      updatePhaseAndLevel('thinking', 0.25);
      wsRef.current.send(JSON.stringify({ type: 'text', text: clean }));
    } else {
      void handleLocalTextTurn(clean);
    }
  };

  // Main live voice lifecycle when HUD opens/closes or transport switches
  useEffect(() => {
    if (!open) {
      interruptPlayback();
      updatePhaseAndLevel('off', 0);
      setMicState('warming');
      setFallbackForced(false);
      setLastFallbackTransport('local-voice');
      return;
    }

    const isCloudLive = activeTransport === 'live-cloud';
    let disposed = false;
    setStatusNote(null);
    setMicAvailable(true);
    setMicState('warming');
    // Stay in standing-by until recognition.onstart / Cloud Live mic stream confirms audio is live
    updatePhaseAndLevel('standing-by', 0.06);

    const markMicReadyWithGrace = () => {
      if (preWarmTimeoutRef.current !== null) {
        clearTimeout(preWarmTimeoutRef.current);
      }
      preWarmTimeoutRef.current = setTimeout(() => {
        preWarmTimeoutRef.current = null;
        if (disposed || mutedRef.current) return;
        setMicState('ready');
        if (phaseRef.current === 'standing-by') {
          updatePhaseAndLevel('listening', 0.12);
        }
      }, PRE_WARM_GRACE_MS);
    };

    const cleanupMediaAndSockets = () => {
      disposed = true;
      startSttFnRef.current = null;
      if (preWarmTimeoutRef.current !== null) {
        clearTimeout(preWarmTimeoutRef.current);
        preWarmTimeoutRef.current = null;
      }
      if (restartTimeoutRef.current !== null) {
        clearTimeout(restartTimeoutRef.current);
        restartTimeoutRef.current = null;
      }
      if (graceTimeoutRef.current !== null) {
        clearTimeout(graceTimeoutRef.current);
        graceTimeoutRef.current = null;
      }
      if (pttReleaseGraceRef.current !== null) {
        clearTimeout(pttReleaseGraceRef.current);
        pttReleaseGraceRef.current = null;
      }
      clearSilenceCountdown();
      const pendingFlush = drainCombinedTranscript();
      if (pendingFlush) {
        transcriptEventRef.current({
          role: 'user',
          text: pendingFlush,
          transport: activeTransport,
          model: isCloudLive ? 'gemini-4-live' : 'local-voice',
          mode: 'replace',
          finalized: true,
        });
      }
      finalizeCurrentLiveTurns();
      flushTranscriptsRef.current(true);
      if (outputRafRef.current) {
        window.cancelAnimationFrame(outputRafRef.current);
        outputRafRef.current = 0;
      }
      if (ttsWaveRafRef.current) {
        window.cancelAnimationFrame(ttsWaveRafRef.current);
        ttsWaveRafRef.current = 0;
      }
      try {
        processorRef.current?.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      inputCtxRef.current?.close().catch(() => {});
      inputCtxRef.current = null;
      activeSourcesRef.current.forEach((src) => {
        try {
          src.stop();
        } catch {
          // ignore
        }
      });
      activeSourcesRef.current.clear();
      outputCtxRef.current?.close().catch(() => {});
      outputCtxRef.current = null;
      outputAnalyserRef.current = null;
      outputGainRef.current = null;

      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;

      if (wsRef.current) {
        try {
          if (wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'end' }));
          }
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };

    const hasSpeechRecognitionCtor = Boolean(
      typeof window !== 'undefined' &&
        ((window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ||
          (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition)
    );

    const startMicInputMonitor = async (onPcmFrame?: (samples: Float32Array) => void) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        if (isCloudLive || !hasSpeechRecognitionCtor) {
          setMicAvailable(false);
          setMicState('unavailable');
        }
        return false;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: buildAudioCaptureConstraints(rawMicModeRef.current),
        });
        if (disposed) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }
        mediaStreamRef.current = stream;
        const AudioCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtor) {
          if (isCloudLive) markMicReadyWithGrace();
          return false;
        }

        const inputCtx = new AudioCtor({ sampleRate: 16000 });
        inputCtxRef.current = inputCtx;
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(2048, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (ev) => {
          if (disposed) return;
          const samples = ev.inputBuffer.getChannelData(0);
          const rms = mutedRef.current ? 0 : computeRmsLevel(samples);

          // Barge-in detection: strong consecutive voice activity while O.R.B.I.T. is speaking
          if (!mutedRef.current && phaseRef.current === 'speaking') {
            if (rms > 0.28) {
              bargeFramesRef.current += 1;
              if (bargeFramesRef.current >= 3) {
                interruptPlayback();
              }
            } else {
              bargeFramesRef.current = 0;
            }
          } else if (!mutedRef.current && phaseRef.current === 'listening') {
            onVoiceStateChange('listening', Math.max(0.12, rms));
            // Speech activity during the silence countdown resets the pause window so soft syllables mid-thought aren't cut off
            const hasSpeechText =
              combineTranscriptBuffers(finalizedRef.current, interimRef.current).length > 0 ||
              userTurnTextRef.current.trim().length > 0;
            if (rms > 0.12 && hasSpeechText && (!holdToTalkRef.current || !pttPressedRef.current)) {
              resetSilenceCountdown(!isCloudLive);
            }
          }

          if (!mutedRef.current && onPcmFrame) {
            onPcmFrame(samples);
          }
        };

        source.connect(processor);
        // Connect through a silent gain node so scriptProcessor ticks without local mic feedback
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);
        if (isCloudLive) markMicReadyWithGrace();
        return true;
      } catch {
        if (isCloudLive || !hasSpeechRecognitionCtor) {
          setMicAvailable(false);
          setMicState('unavailable');
        }
        return false;
      }
    };

    if (activeTransport === 'live-cloud') {
      const AudioCtor =
        typeof window !== 'undefined'
          ? window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          : undefined;

      if (AudioCtor) {
        const outCtx = new AudioCtor({ sampleRate: 24000 });
        outputCtxRef.current = outCtx;
        const analyser = outCtx.createAnalyser();
        analyser.fftSize = 64;
        outputAnalyserRef.current = analyser;
        const gain = outCtx.createGain();
        gain.gain.value = speakerEnabledRef.current ? 1 : 0;
        outputGainRef.current = gain;
        analyser.connect(gain);
        gain.connect(outCtx.destination);
        nextStartTimeRef.current = outCtx.currentTime;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/api/orbit/live`);
      wsRef.current = ws;

      const outputBins = new Uint8Array(32);
      const sampleOutputAmplitude = () => {
        if (disposed) return;
        if (activeSourcesRef.current.size > 0 && outputAnalyserRef.current) {
          outputAnalyserRef.current.getByteFrequencyData(outputBins);
          let sum = 0;
          for (let i = 0; i < outputBins.length; i += 1) sum += outputBins[i];
          const level = Math.min(1, (sum / outputBins.length / 255) * 2.4);
          onVoiceStateChange('speaking', Math.max(0.24, level));
          outputRafRef.current = window.requestAnimationFrame(sampleOutputAmplitude);
        } else {
          outputRafRef.current = 0;
        }
      };

      const scheduleOutputAudio = (base64Pcm: string) => {
        const outCtx = outputCtxRef.current;
        const analyser = outputAnalyserRef.current;
        if (!outCtx || !analyser) return;
        if (outCtx.state === 'suspended') {
          outCtx.resume().catch(() => {});
        }

        const float32 = base64Pcm16ToFloat32(base64Pcm);
        if (float32.length === 0) return;

        const buffer = outCtx.createBuffer(1, float32.length, 24000);
        buffer.copyToChannel(new Float32Array(float32), 0);
        const source = outCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(analyser);

        const startAt = Math.max(outCtx.currentTime + 0.01, nextStartTimeRef.current);
        nextStartTimeRef.current = startAt + buffer.duration;
        if (activeSourcesRef.current.size === 0) {
          pcmLockTokenRef.current = orbitVoiceController.acquireExternalLock('hud');
        }
        activeSourcesRef.current.add(source);
        updatePhaseAndLevel('speaking', 0.45);
        if (!outputRafRef.current) {
          outputRafRef.current = window.requestAnimationFrame(sampleOutputAmplitude);
        }

        source.onended = () => {
          activeSourcesRef.current.delete(source);
          if (activeSourcesRef.current.size === 0 && !disposed) {
            if (pcmLockTokenRef.current !== null) {
              const tok = pcmLockTokenRef.current;
              pcmLockTokenRef.current = null;
              orbitVoiceController.releaseExternalLock(tok);
            }
            updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
          }
        };
        source.start(startAt);
      };

      ws.onopen = () => {
        if (disposed) return;
        ws.send(
          JSON.stringify({
            type: 'setup',
            voiceName: preset.geminiVoiceName,
            surface,
            silenceDurationMs: pauseWindowMsRef.current,
            memoryHooks,
            history: history.slice(-6),
          })
        );
        void startMicInputMonitor((samples) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'audio', data: pcmFloat32ToBase64(samples) }));
          }
        });
      };

      ws.onmessage = (ev) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            data?: string;
            text?: string;
            code?: string;
            message?: string;
          };
          if (msg.type === 'ready') {
            if (initialPrompt) {
              const prompt = initialPrompt;
              onConsumeInitialPrompt?.();
              submitVoicePrompt(prompt);
            }
          } else if (msg.type === 'audio' && msg.data) {
            clearSilenceCountdown();
            scheduleOutputAudio(msg.data);
          } else if (msg.type === 'inputTranscript' && msg.text) {
            if (phaseRef.current === 'speaking' || orbitVoiceController.shouldIgnoreCaption()) {
              return;
            }
            userTurnTextRef.current = mergeTranscriptChunk(
              userTurnTextRef.current,
              msg.text,
              'append'
            );
            setUserCaption(userTurnTextRef.current);
            setHasBufferedSpeech(Boolean(userTurnTextRef.current.trim()));
            resetSilenceCountdown(false);
            transcriptEventRef.current({
              role: 'user',
              text: msg.text,
              transport: 'live-cloud',
              model: 'gemini-4-live',
              mode: 'append',
              finalized: false,
            });
            if (isStatusReportPhrase(userTurnTextRef.current)) {
              const speechState = orbitVoiceController.getState();
              const guard = shouldSuppressStatusTrigger({
                nowMs: Date.now(),
                lastTriggeredAtMs: lastStatusTriggerAtRef.current,
                isSpeaking:
                  activeSourcesRef.current.size > 0 ||
                  speechState.isSpeaking,
                lastTtsEndedAtMs: Math.max(lastTtsEndedAtRef.current, speechState.lastEndedAtMs),
                transcript: userTurnTextRef.current,
                lastSpokenText: lastSpokenTextRef.current || speechState.lastSpokenText,
                cooldownMs: STATUS_REPORT_COOLDOWN_MS,
                echoGraceMs: TTS_ECHO_GRACE_MS,
              });
              if (!guard.suppress) {
                const spokenTrigger = userTurnTextRef.current.trim();
                userTurnTextRef.current = '';
                clearSilenceCountdown();
                void handleLocalTextTurn(spokenTrigger);
                return;
              }
            }
            if (activeSourcesRef.current.size === 0) {
              updatePhaseAndLevel('listening', 0.2);
            }
          } else if (msg.type === 'outputTranscript' && msg.text) {
            clearSilenceCountdown();
            setHasBufferedSpeech(false);
            if (userTurnTextRef.current.trim()) {
              transcriptEventRef.current({
                role: 'user',
                text: '',
                transport: 'live-cloud',
                model: 'gemini-4-live',
                finalized: true,
              });
              userTurnTextRef.current = '';
            }
            assistantTurnTextRef.current = mergeTranscriptChunk(
              assistantTurnTextRef.current,
              msg.text,
              'append'
            );
            setAssistantCaption(formatSpokenCaption(assistantTurnTextRef.current));
            transcriptEventRef.current({
              role: 'assistant',
              text: msg.text,
              transport: 'live-cloud',
              model: 'gemini-4-live',
              mode: 'append',
              finalized: false,
            });
          } else if (msg.type === 'interrupted') {
            interruptPlayback();
            finalizeCurrentLiveTurns();
            flushTranscriptsRef.current(true);
          } else if (msg.type === 'turnComplete') {
            finalizeCurrentLiveTurns();
            flushTranscriptsRef.current(false);
            if (activeSourcesRef.current.size === 0) {
              updatePhaseAndLevel(mutedRef.current ? 'standing-by' : 'listening', 0.12);
            }
          } else if (msg.type === 'error') {
            setStatusNote(msg.message || 'Switched to Local Voice fallback.');
            setFallbackForced(true);
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        if (!disposed) {
          setStatusNote('Cloud Live unreachable — switched to Local Voice.');
          setFallbackForced(true);
        }
      };

      return cleanupMediaAndSockets;
    }

    // Local / Offline Voice Path (STT -> local LLM -> TTS with barge-in)
    // Strict guard: never run browser SpeechRecognition while Cloud Live owns the mic
    if (isCloudLive) {
      return cleanupMediaAndSockets;
    }

    void startMicInputMonitor();

    const logVoiceDiag = (entry: LiveVoiceDiagnosticEntry, dedupeKey?: string) => {
      if (dedupeKey && lastDiagKeyRef.current === dedupeKey) return;
      if (dedupeKey) lastDiagKeyRef.current = dedupeKey;
      diagnosticRef.current?.(entry);
    };

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (SpeechCtor) {
      const startStt = () => {
        if (disposed || mutedRef.current || isCloudLive) return;
        if (holdToTalkRef.current && !pttPressedRef.current) return;
        if (graceTimeoutRef.current !== null) {
          clearTimeout(graceTimeoutRef.current);
          graceTimeoutRef.current = null;
        }
        try {
          const lang = localeCandidates[localeIndexRef.current] ?? 'en-US';
          setActiveLocale(lang);
          const rec = new SpeechCtor();
          rec.lang = lang;
          rec.continuous = true;
          rec.interimResults = true;
          rec.maxAlternatives = 1;
          rec.onstart = () => {
            if (disposed) return;
            speechStartedAtRef.current = Date.now();
            markMicReadyWithGrace();
            logVoiceDiag(
              {
                title: 'Voice capture started',
                detail: `Locale ${lang} · mode ${holdToTalkRef.current ? 'Hold-to-Talk' : 'Hands-free'} · grace ${formatGraceDelayMs(endGraceMsRef.current)}`,
                severity: 'info',
                code: 'stt_start',
              },
              `start:${lang}:${holdToTalkRef.current}`
            );
          };
          rec.onresult = (event) => {
            if (disposed || mutedRef.current) return;
            // Pause/ignore live captioning while O.R.B.I.T. is speaking (or in echo grace)
            // so TTS output cannot self-trigger, overlap, or interrupt itself.
            if (phaseRef.current === 'speaking' || orbitVoiceController.shouldIgnoreCaption()) {
              return;
            }
            const parsed = processSpeechRecognitionResults(
              finalizedRef.current,
              event.results,
              event.resultIndex ?? 0,
              { previousInterim: bestInterimRef.current }
            );
            if (!parsed.hasSpeech) return;

            if (parsed.interim.length >= bestInterimRef.current.length) {
              bestInterimRef.current = parsed.interim;
            }
            if (parsed.finalChunks.length > 0) {
              // Consume bestInterim once finalization safely absorbed or guarded it
              if (
                parsed.finalized.length >= bestInterimRef.current.length ||
                parsed.regressionGuardTriggered
              ) {
                bestInterimRef.current = '';
              }
              logVoiceDiag(
                {
                  title: parsed.regressionGuardTriggered
                    ? 'Recognizer overwrite blocked (kept fuller phrase)'
                    : 'Voice final chunk captured',
                  detail: parsed.regressionGuardTriggered
                    ? `Blocked short overwrite "${parsed.overwrittenFrom ?? ''}" -> preserved "${parsed.finalized}".`
                    : `Chunk: "${parsed.finalChunks.join(' | ')}" · total: "${parsed.finalized}"`,
                  severity: parsed.regressionGuardTriggered ? 'warn' : 'info',
                  code: parsed.regressionGuardTriggered ? 'stt_overwrite_blocked' : 'stt_final',
                },
                `final:${parsed.finalized}:${parsed.overwrittenFrom ?? ''}`
              );
            } else if (parsed.interim) {
              logVoiceDiag(
                {
                  title: 'Voice interim chunk',
                  detail: `Interim: "${parsed.interim}" · finalized so far: "${parsed.finalized || '(none)'}"`,
                  severity: 'info',
                  code: 'stt_interim',
                },
                `interim:${parsed.interim}`
              );
            }

            const clipCheck = detectVoiceClipping({
              finalized: parsed.finalized,
              interim: parsed.interim,
              bestInterim: bestInterimRef.current,
              isOfflineOrLocal: !isOnline || activeTransport === 'local-voice',
              regressionGuardTriggered: parsed.regressionGuardTriggered,
            });
            if (clipCheck.clipped && clipCheck.hint) {
              setClippingHint(clipCheck.hint);
            }

            finalizedRef.current = parsed.finalized;
            interimRef.current = parsed.interim;
            setHasBufferedSpeech(Boolean(parsed.combined.trim()));
            setUserCaption(parsed.combined);
            setInterimCaption(parsed.interim);
            transcriptEventRef.current({
              role: 'user',
              text: parsed.combined,
              transport: 'local-voice',
              model: 'local-voice',
              mode: 'replace',
              finalized: false,
            });
            // In Hold-to-Talk mode, wait until release instead of expiring mid-sentence on noise
            if (!holdToTalkRef.current || !pttPressedRef.current) {
              resetSilenceCountdown(true);
            }
          };
          rec.onerror = (ev) => {
            const code = ev?.error || 'unknown';
            logVoiceDiag(
              {
                title: `Voice recognition error (${code})`,
                detail: `Locale ${lang} · finalized "${finalizedRef.current || '(empty)'}" · interim "${interimRef.current || '(empty)'}"`,
                severity: code === 'no-speech' ? 'info' : 'warn',
                code: `stt_error:${code}`,
              },
              `error:${code}:${finalizedRef.current.length}`
            );
            const clipCheck = detectVoiceClipping({
              finalized: finalizedRef.current,
              interim: interimRef.current,
              bestInterim: bestInterimRef.current,
              isOfflineOrLocal: !isOnline || activeTransport === 'local-voice',
              errorCode: code,
            });
            if (clipCheck.clipped && clipCheck.hint) {
              setClippingHint(clipCheck.hint);
            }
            if (code === 'not-allowed' || code === 'service-not-allowed') {
              setMicAvailable(false);
              setMicState('unavailable');
              return;
            }
            // Fall back cleanly from en-PH -> en-US if device lacks the locale pack
            if (
              code === 'language-not-supported' &&
              localeIndexRef.current + 1 < localeCandidates.length
            ) {
              localeIndexRef.current += 1;
              setActiveLocale(localeCandidates[localeIndexRef.current]);
            }
          };
          rec.onend = () => {
            if (disposed || mutedRef.current || !micAvailableRef.current || isCloudLive) {
              return;
            }
            const elapsedMs = speechStartedAtRef.current
              ? Date.now() - speechStartedAtRef.current
              : 0;
            const trailingCandidate = mergeTranscriptChunk(
              bestInterimRef.current,
              interimRef.current,
              'replace'
            );
            logVoiceDiag(
              {
                title: 'Voice recognizer ended',
                detail: `Elapsed ${elapsedMs} ms · finalized "${finalizedRef.current || '(empty)'}" · trailing "${trailingCandidate || '(empty)'}" · waiting ${endGraceMsRef.current} ms grace`,
                severity: 'info',
                code: 'stt_end',
              }
            );
            // Wait configurable end-of-speech grace delay so trailing onresult syllables aren't dropped
            if (graceTimeoutRef.current !== null) {
              clearTimeout(graceTimeoutRef.current);
            }
            graceTimeoutRef.current = setTimeout(() => {
              graceTimeoutRef.current = null;
              if (disposed) return;
              const trailing = mergeTranscriptChunk(
                bestInterimRef.current,
                interimRef.current,
                'replace'
              );
              if (trailing.trim()) {
                finalizedRef.current = mergeTranscriptChunk(
                  finalizedRef.current,
                  trailing,
                  'append'
                );
                interimRef.current = '';
                bestInterimRef.current = '';
                setInterimCaption('');
                setUserCaption(finalizedRef.current);
                setHasBufferedSpeech(Boolean(finalizedRef.current.trim()));
              }
              const clipCheck = detectVoiceClipping({
                finalized: finalizedRef.current,
                interim: interimRef.current,
                bestInterim: bestInterimRef.current,
                isOfflineOrLocal: !isOnline || activeTransport === 'local-voice',
                endedEarly: true,
                speechDurationMs: elapsedMs,
              });
              if (clipCheck.clipped && clipCheck.hint) {
                setClippingHint(clipCheck.hint);
              }
              if (mutedRef.current || isCloudLive) return;
              if (holdToTalkRef.current && !pttPressedRef.current) return;
              if (restartTimeoutRef.current !== null) {
                clearTimeout(restartTimeoutRef.current);
              }
              restartTimeoutRef.current = setTimeout(() => {
                restartTimeoutRef.current = null;
                startStt();
              }, 80);
            }, endGraceMsRef.current);
          };
          recognitionRef.current = rec;
          rec.start();
        } catch {
          setMicAvailable(false);
          setMicState('unavailable');
        }
      };
      startSttFnRef.current = startStt;
      if (!holdToTalkRef.current) {
        startStt();
      } else {
        setMicState('ready');
        updatePhaseAndLevel('standing-by', 0.08);
      }
    } else {
      setMicAvailable(false);
      setMicState('unavailable');
    }

    if (initialPrompt) {
      const prompt = initialPrompt;
      onConsumeInitialPrompt?.();
      void handleLocalTextTurn(prompt);
    }

    return cleanupMediaAndSockets;
  }, [open, activeTransport, pauseWindowMs, localeCandidates, voiceConfig.rawMicMode, holdToTalkEnabled]);

  if (!open) return null;

  const isBusySpeaking = phase === 'speaking';
  const micStatusText =
    micState === 'unavailable'
      ? 'Mic unavailable'
      : muted
        ? 'Muted'
        : micState === 'warming'
          ? 'Warming mic…'
          : 'Ready · Listening';
  const telemetryLabel =
    !isOnline && activeTransport === 'local-voice'
      ? `${micState === 'ready' && phase === 'listening' ? micStatusText : TELEMETRY_LABELS[phase]} · Offline`
      : `${micState === 'warming' && !muted ? micStatusText : TELEMETRY_LABELS[phase]} · ${isOnline ? 'Online' : 'Offline'}`;
  const countdownLabel =
    micState === 'warming' && !muted && !waitingPause
      ? 'Warming mic…'
      : formatPauseCountdownLabel({
          phase,
          waitingPause,
          remainingMs: remainingSilenceMs,
          silenceDelayMs: pauseWindowMs,
          muted,
        });
  const countdownRatio =
    waitingPause && pauseWindowMs > 0
      ? Math.max(0, Math.min(1, remainingSilenceMs / pauseWindowMs))
      : 1;
  const ringRadius = 64;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - countdownRatio);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="O.R.B.I.T. Live Voice Session"
      data-testid="live-voice-hud"
      className="fixed inset-0 z-40 pointer-events-auto"
    >
      {/* Deep Glass Backdrop BELOW OrbitCoreCanvas (z-40 < z-[41]) so core stays crystal clear */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[var(--voice-backdrop)] backdrop-blur-md transition-colors duration-300"
      />

      {/* Foreground HUD Layer ABOVE OrbitCoreCanvas (z-[42] > z-[41]) */}
      <div className="relative z-[42] h-full w-full flex flex-col justify-between gap-2 text-[var(--voice-ink)] pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0.85rem,env(safe-area-inset-bottom,0px))] px-[max(1.15rem,env(safe-area-inset-left,0px))]">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2">
              <p className="font-display font-semibold text-base tracking-tight text-[var(--ink-primary)]">
                O.R.B.I.T. Voice
              </p>
              <span
                data-testid="voice-transport-pill"
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium leading-none ${
                  transportBadge.isCloudStreaming
                    ? 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : transportBadge.policy === 'managed'
                      ? 'border-[var(--border-hud)] bg-[var(--surface-subtle)] text-[var(--voice-sub)]'
                      : 'border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 text-[var(--status-ok)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    transportBadge.isCloudStreaming
                      ? 'bg-[var(--accent-primary)]'
                      : transportBadge.policy === 'managed'
                        ? 'bg-[var(--accent-cyan)]'
                        : 'bg-[var(--status-ok)]'
                  }`}
                />
                {transportBadge.label}
              </span>
              {wakeWordActive && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-mono text-[var(--accent-primary)]">
                  Wake Armed
                </span>
              )}
            </div>
            <p
              data-testid="voice-telemetry-line"
              className="text-xs font-mono text-[var(--voice-sub)]"
            >
              {telemetryLabel}
              {statusNote ? ` — ${statusNote}` : ''}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSpeakerEnabled((v) => !v)}
              aria-label={speakerEnabled ? 'Mute voice audio' : 'Unmute voice audio'}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-lg border border-[var(--border-hud)] bg-[var(--bg-elevated)]/85 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {speakerEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              <span className="hidden sm:inline">{speakerEnabled ? 'Audio On' : 'Audio Muted'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                interruptPlayback();
                clearSilenceCountdown();
                const flushedText = drainCombinedTranscript();
                if (flushedText) {
                  transcriptEventRef.current({
                    role: 'user',
                    text: flushedText,
                    transport: activeTransport,
                    model: activeTransport === 'live-cloud' ? 'gemini-4-live' : 'local-voice',
                    mode: 'replace',
                    finalized: true,
                  });
                }
                finalizeCurrentLiveTurns();
                flushTranscriptsRef.current(true);
                onClose();
              }}
              aria-label="End Voice Session"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-500/35 bg-red-500/12 text-xs font-medium text-red-700 hover:bg-red-500/20 dark:border-red-400/35 dark:bg-red-950/50 dark:text-red-200 dark:hover:bg-red-900/60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              <span>End Voice</span>
            </button>
          </div>
        </div>

        {/* Center Transparent Interactive Core Ring aligned directly over OrbitCoreCanvas */}
        <div className="flex-1 min-h-0 flex flex-col items-center justify-end pb-1 relative">
          <svg
            aria-hidden="true"
            viewBox="0 0 144 144"
            className={`pointer-events-none fixed left-1/2 top-[43%] -translate-x-1/2 -translate-y-1/2 h-[min(54vw,54vh,430px)] w-[min(54vw,54vh,430px)] -rotate-90 transition-opacity duration-200 ${
              waitingPause ? 'opacity-90' : 'opacity-25'
            }`}
          >
            <circle
              cx="72"
              cy="72"
              r={ringRadius}
              fill="none"
              stroke="var(--border-hud)"
              strokeWidth="1.25"
            />
            <circle
              cx="72"
              cy="72"
              r={ringRadius}
              fill="none"
              stroke="var(--accent-primary)"
              strokeOpacity={waitingPause ? 0.95 : 0.45}
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringDashOffset}
            />
          </svg>

          <button
            type="button"
            onClick={() => {
              if (isBusySpeaking) {
                interruptPlayback();
              } else {
                setMuted((m) => !m);
              }
            }}
            aria-label={
              isBusySpeaking
                ? 'Interrupt O.R.B.I.T.'
                : muted
                  ? 'Unmute microphone'
                  : 'Mute microphone'
            }
            className="group relative flex-1 w-44 sm:w-56 max-h-56 rounded-full border border-transparent hover:border-[var(--border-hud)] bg-transparent flex items-end justify-center pb-1 transition-colors cursor-pointer"
          >
            <span
              data-testid="voice-countdown-label"
              className="relative z-10 px-2.5 py-0.5 rounded-full bg-[var(--bg-elevated)]/90 border border-[var(--border-hud)] text-[11px] font-mono text-[var(--accent-primary)] group-hover:text-[var(--ink-primary)] transition-colors tabular-nums"
            >
              {countdownLabel}
            </span>
          </button>
        </div>

        {/* Bottom Rolling Captions + Controls */}
        <div className="max-w-2xl w-full mx-auto space-y-2 shrink-0">
          <div className="rounded-xl border border-[var(--border-hud)] bg-[var(--bg-elevated)]/88 backdrop-blur-md p-3.5 sm:p-4 space-y-2 shadow-[var(--shadow-panel)]">
            {userCaption && (
              <p
                data-testid="voice-user-caption"
                className="text-xs sm:text-sm text-[var(--ink-secondary)] line-clamp-3"
              >
                <span>You: </span>
                <span className="text-[var(--ink-primary)]">{userCaption}</span>
                {interimCaption && !userCaption.endsWith(interimCaption) && (
                  <span className="italic opacity-75"> {interimCaption}</span>
                )}
              </p>
            )}
            <p
              data-testid="voice-mic-status-meta"
              className="text-[10px] font-mono text-[var(--ink-muted)]"
            >
              {micStatusText}
              {' · '}
              {activeLocale}
              {holdToTalkEnabled ? ' · Hold-to-Talk' : ''}
              {voiceConfig.rawMicMode ? ' · Raw Mic' : ''}
              {runtimeTag ? ` · ${runtimeTag}` : ''}
            </p>
            {clippingHint && (
              <div
                data-testid="voice-clipping-hint"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200"
              >
                <span className="leading-snug flex-1 min-w-[200px]">{clippingHint}</span>
                <div className="flex items-center gap-2 shrink-0">
                  {!holdToTalkEnabled && onUpdateVoiceConfig && (
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateVoiceConfig({ holdToTalk: true });
                        setClippingHint(null);
                      }}
                      className="px-2 py-1 rounded border border-amber-500/50 bg-[var(--bg-elevated)] text-[11px] font-medium hover:bg-[var(--surface-subtle)] cursor-pointer"
                    >
                      Use Hold-to-Talk
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setClippingHint(null)}
                    aria-label="Dismiss speech hint"
                    className="text-[11px] underline underline-offset-2 opacity-80 hover:opacity-100 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            {hudStatusCard && hudStatusCard.length > 0 && (
              <div
                data-testid="voice-hud-status-card"
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 px-3 py-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-[11px]"
              >
                {hudStatusCard.map((row) => (
                  <div key={row.label} className="flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-[var(--ink-muted)] shrink-0">{row.label}</span>
                    <span className="font-mono text-[var(--ink-primary)] truncate">{row.value}</span>
                  </div>
                ))}
              </div>
            )}
            <p
              data-testid="car-hud-caption"
              className="text-base sm:text-lg font-medium text-[var(--ink-primary)] leading-snug max-h-24 sm:max-h-28 overflow-y-auto"
            >
              {assistantCaption ||
                (micAvailable
                  ? holdToTalkEnabled
                    ? 'Hold the button below while speaking, then release when finished.'
                    : 'Speak naturally anytime — interrupt O.R.B.I.T. mid-sentence whenever needed.'
                  : 'Microphone access is unavailable here. Type a quick spoken prompt below or adjust permissions.')}
            </p>

            {/* Quick Voice Prompt Fallback when mic isn't available */}
            {!micAvailable && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const val = fallbackInput.trim();
                  if (!val) return;
                  setFallbackInput('');
                  submitVoicePrompt(val);
                }}
                className="flex items-center gap-2 pt-1"
              >
                <label htmlFor="voice-hud-fallback-input" className="sr-only">
                  Speak via text prompt
                </label>
                <input
                  id="voice-hud-fallback-input"
                  type="text"
                  value={fallbackInput}
                  onChange={(e) => setFallbackInput(e.target.value)}
                  placeholder="Type a quick prompt for Voice reply..."
                  className="flex-1 min-w-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Send voice prompt"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-xs font-semibold cursor-pointer shrink-0"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  <span>Ask</span>
                </button>
              </form>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {holdToTalkEnabled && micAvailable && activeTransport !== 'live-cloud' && (
              <button
                type="button"
                data-testid="voice-hold-to-talk-btn"
                onPointerDown={() => {
                  if (pttReleaseGraceRef.current !== null) {
                    clearTimeout(pttReleaseGraceRef.current);
                    pttReleaseGraceRef.current = null;
                  }
                  clearSilenceCountdown();
                  pttPressedRef.current = true;
                  setPttPressed(true);
                  setMuted(false);
                  mutedRef.current = false;
                  updatePhaseAndLevel('listening', 0.2);
                  startSttFnRef.current?.();
                }}
                onPointerUp={() => {
                  if (!pttPressedRef.current) return;
                  pttPressedRef.current = false;
                  setPttPressed(false);
                  // Wait end-of-speech grace delay before stopping/flushing trailing words
                  pttReleaseGraceRef.current = setTimeout(() => {
                    pttReleaseGraceRef.current = null;
                    try {
                      recognitionRef.current?.stop();
                    } catch {
                      // ignore
                    }
                    commitBufferedSpeechNow();
                  }, endGraceMsRef.current);
                }}
                onPointerCancel={() => {
                  pttPressedRef.current = false;
                  setPttPressed(false);
                }}
                onKeyDown={(e) => {
                  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !pttPressedRef.current) {
                    e.preventDefault();
                    if (pttReleaseGraceRef.current !== null) {
                      clearTimeout(pttReleaseGraceRef.current);
                      pttReleaseGraceRef.current = null;
                    }
                    clearSilenceCountdown();
                    pttPressedRef.current = true;
                    setPttPressed(true);
                    setMuted(false);
                    mutedRef.current = false;
                    updatePhaseAndLevel('listening', 0.2);
                    startSttFnRef.current?.();
                  }
                }}
                onKeyUp={(e) => {
                  if ((e.key === ' ' || e.key === 'Enter') && pttPressedRef.current) {
                    e.preventDefault();
                    pttPressedRef.current = false;
                    setPttPressed(false);
                    pttReleaseGraceRef.current = setTimeout(() => {
                      pttReleaseGraceRef.current = null;
                      try {
                        recognitionRef.current?.stop();
                      } catch {
                        // ignore
                      }
                      commitBufferedSpeechNow();
                    }, endGraceMsRef.current);
                  }
                }}
                aria-pressed={pttPressed}
                aria-label="Hold to speak, release to send"
                className={`touch-none select-none inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                  pttPressed
                    ? 'border-emerald-500/70 bg-emerald-500/20 text-emerald-950 dark:border-emerald-400/75 dark:bg-emerald-500/25 dark:text-emerald-50'
                    : 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:opacity-90'
                }`}
              >
                <Mic className="w-4 h-4" />
                <span>{pttPressed ? 'Listening · Release to Send' : 'Hold to Talk'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                muted
                  ? 'border-[var(--status-warn)]/50 bg-[var(--status-warn)]/12 text-[var(--status-warn)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]'
              }`}
            >
              {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4 text-[var(--accent-primary)]" />}
              <span>{muted ? 'Unmute' : 'Mute'}</span>
            </button>

            {onUpdateVoiceConfig && activeTransport !== 'live-cloud' && (
              <button
                type="button"
                data-testid="voice-hud-ptt-toggle"
                aria-pressed={holdToTalkEnabled}
                onClick={() => onUpdateVoiceConfig({ holdToTalk: !holdToTalkEnabled })}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  holdToTalkEnabled
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span>Hold-to-Talk: {holdToTalkEnabled ? 'On' : 'Off'}</span>
              </button>
            )}

            {(waitingPause || hasBufferedSpeech) && !isBusySpeaking && (
              <button
                type="button"
                data-testid="voice-send-now"
                onClick={commitBufferedSpeechNow}
                aria-label="Send voice prompt now"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hud)] bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-primary)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                <ArrowUp className="w-4 h-4" />
                <span>Send now</span>
              </button>
            )}

            {isBusySpeaking && (
              <button
                type="button"
                onClick={interruptPlayback}
                aria-label="Interrupt speaking"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hud)] bg-[var(--accent-soft)] text-xs font-medium text-[var(--accent-primary)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Hand className="w-4 h-4" />
                <span>Interrupt</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
