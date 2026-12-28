import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  ImagePlus,
  Layers,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import type {
  MemoryHook,
  MemoryScope,
  OrbitAttachment,
  OrbitEndpointPolicy,
  OrbitExecutionMode,
  OrbitFileIndex,
  OrbitMessage,
  OrbitReplyBranchId,
  OrbitRouteMode,
  OrbitRouteStatus,
  OrbitSensorChip,
  OrbitSurface,
  OrbitVoiceConfig,
  OrbitVoicePhase,
  OrbitVoiceTransport,
} from '../orbit/types';
import {
  CREATOR_SECONDARY_LINES,
  clampEndGraceMs,
  estimateBatchTokenPressure,
  formatCreatorGreeting,
  parseSlashCommand,
  pickSecondaryGreetingLine,
} from '../orbit/context';
import {
  filterButlerCommands,
  formatVoiceTurnReceipt,
  groupButlerCommands,
} from '../orbit/butler';
import type { OrbitCommandMacro } from '../orbit/macros';
import {
  buildAudioCaptureConstraints,
  formatGraceDelayMs,
  resolveVoiceLocaleCandidates,
} from '../orbit/voice';
import {
  combineTranscriptBuffers,
  detectVoiceClipping,
  mergeTranscriptChunk,
  processSpeechRecognitionResults,
} from '../orbit/voiceTranscripts';
import {
  LiveVoiceHud,
  type LiveVoiceDiagnosticEntry,
  type LiveVoiceTranscriptEvent,
} from './LiveVoiceHud';
import { OrbitalSatellites } from './OrbitalSatellites';
import {
  fileToAttachment,
  formatBytes,
  MAX_BATCH_IMAGES,
  MAX_IMAGE_BYTES,
  resizeAttachment,
} from '../orbit/image';
import { getCyclingStatusVerbs, getPolicyShortLabel } from '../orbit/router';
import { getVoiceTransportBadge } from '../orbit/voice';
import { getUiCopy } from '../orbit/uiCopy';
import { MarkdownText } from './MarkdownText';

interface AssistantViewProps {
  messages: OrbitMessage[];
  surface: OrbitSurface;
  routeMode: OrbitRouteMode;
  onRouteModeChange: (route: OrbitRouteMode) => void;
  isOnline: boolean;
  cloudBoostEnabled: boolean;
  cloudConfigured: boolean;
  onToggleCloudBoost: (enabled: boolean) => void;
  isStreaming: boolean;
  routeStatus: OrbitRouteStatus | null;
  localCtxSize?: number;
  bootReady?: boolean;
  userTitle?: string;
  maxAttachments?: number;
  lowEndActive?: boolean;
  liveVoiceOpen?: boolean;
  onToggleLiveVoice?: (open: boolean) => void;
  wakeWordActive?: boolean;
  voiceConfig: OrbitVoiceConfig;
  memoryHooks: MemoryHook[];
  fileIndex?: OrbitFileIndex;
  sensorChips?: OrbitSensorChip[];
  onDismissSensorChip?: (id: string) => void;
  disabledContextScopes?: MemoryScope[];
  onToggleContextScope?: (scope: MemoryScope) => void;
  offlineVoiceQueueCount?: number;
  routeGuardBadge?: {
    label: string;
    reason: string | null;
    tone: 'warn' | 'info' | 'ok';
  } | null;
  liveVoiceInitialPrompt?: string | null;
  onConsumeLiveVoiceInitialPrompt?: () => void;
  onVoiceStateChange?: (listening: boolean, level: number) => void;
  onLiveVoicePhaseChange: (phase: OrbitVoicePhase, level: number) => void;
  onVoiceTranscriptEvent: (event: LiveVoiceTranscriptEvent) => void;
  onFlushVoiceTranscripts: (includeInFlight?: boolean) => void;
  onSendVoiceTurn: (text: string) => Promise<{
    ok: boolean;
    reply: string;
    transport?: OrbitVoiceTransport;
    statusCard?: Array<{ label: string; value: string }>;
    shouldSpeak?: boolean;
  }>;
  onSend: (
    input: string,
    attachments?: OrbitAttachment[],
    options?: { extraRules?: string[]; preferOcrOnly?: boolean }
  ) => void;
  onStop: () => void;
  onRetryLast: () => void;
  onSwitchToCloud: () => void;
  onQueueLast?: () => void;
  showReasoningDebug?: boolean;
  onTrimHistory: () => void;
  onNewChat: () => void;
  onOpenRouter: () => void;
  routeLabel?: string;
  routeWarn?: boolean;
  onOpenInspector?: () => void;
  onLockdown?: () => void;
  onOpenSecurityLog?: () => void;
  onExportChat?: () => void;
  onForkReply?: (messageId: string, branch: OrbitReplyBranchId) => void;
  onSwitchReplyBranch?: (messageId: string, branch: OrbitReplyBranchId) => void;
  technicalWords?: boolean;
  deepCheckEnabled?: boolean;
  onToggleDeepCheck?: () => void;
  onStatusReport?: () => void;
  macros?: OrbitCommandMacro[];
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

function getExecutionBadge(
  mode: OrbitExecutionMode | undefined,
  brain: 'cloud' | 'local',
  policy: OrbitEndpointPolicy | undefined,
  batchCount?: number,
  latencyMs?: number,
  technicalWords = false
): {
  label: string;
  tone: string;
} {
  const copy = getUiCopy(technicalWords);
  const effectivePolicy: OrbitEndpointPolicy =
    policy ?? (brain === 'cloud' ? 'managed' : 'local-custom');
  const policyLabel = getPolicyShortLabel(effectivePolicy);
  const countPart =
    typeof batchCount === 'number' && batchCount > 0
      ? ` · ${batchCount} ${batchCount === 1 ? 'img' : 'imgs'}`
      : '';
  const timePart =
    typeof latencyMs === 'number' && latencyMs > 0 ? ` · ${(latencyMs / 1000).toFixed(1)}s` : '';

  if (mode === 'local-ocr') {
    return {
      label: technicalWords
        ? `Local OCR · Custom${countPart}${timePart}`
        : `${copy.localCheck}${countPart}${timePart}`,
      tone: 'border-[var(--accent)]/40 text-[var(--accent)] bg-[var(--accent-soft)]',
    };
  }
  if (mode === 'local-vision') {
    return {
      label: technicalWords
        ? `Local Vision · Custom${countPart}${timePart}`
        : `Offline vision${countPart}${timePart}`,
      tone: 'border-[var(--status-ok)]/40 text-[var(--status-ok)] bg-[var(--surface-subtle)]',
    };
  }
  if (mode === 'local-text' || brain === 'local') {
    return {
      label: technicalWords
        ? `Local · Custom${countPart}${timePart}`
        : `${copy.localCustom}${countPart}${timePart}`,
      tone: 'border-[var(--border-hairline)] text-[var(--ink-secondary)] bg-[var(--surface-subtle)]',
    };
  }
  return {
    label: technicalWords
      ? `Cloud · ${policyLabel}${countPart}${timePart}`
      : `${copy.onlineManaged}${countPart}${timePart}`,
    tone: 'border-[var(--border-hud)] text-[var(--ink-secondary)] bg-[var(--surface-subtle)]',
  };
}

function OrbitMark() {
  return (
    <svg
      width="44"
      height="44"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="orbit-empty-mark text-[var(--accent)] mx-auto"
    >
      <circle cx="12" cy="12" r="9.2" stroke="currentColor" strokeWidth="1.25" strokeOpacity="0.8" />
      <ellipse
        cx="12"
        cy="12"
        rx="9.2"
        ry="3.6"
        stroke="currentColor"
        strokeWidth="1.2"
        transform="rotate(-24 12 12)"
      />
      <circle cx="12" cy="12" r="2.1" fill="currentColor" />
    </svg>
  );
}

export function AssistantView({
  messages,
  surface,
  routeMode,
  onRouteModeChange,
  isOnline,
  cloudBoostEnabled,
  cloudConfigured,
  onToggleCloudBoost,
  isStreaming,
  routeStatus,
  localCtxSize = 2048,
  bootReady = true,
  userTitle = 'Mr. Cortez',
  maxAttachments = MAX_BATCH_IMAGES,
  lowEndActive = false,
  liveVoiceOpen = false,
  onToggleLiveVoice,
  wakeWordActive = false,
  voiceConfig,
  memoryHooks,
  fileIndex,
  sensorChips = [],
  onDismissSensorChip,
  disabledContextScopes = [],
  onToggleContextScope,
  offlineVoiceQueueCount = 0,
  routeGuardBadge = null,
  liveVoiceInitialPrompt,
  onConsumeLiveVoiceInitialPrompt,
  onVoiceStateChange,
  onLiveVoicePhaseChange,
  onVoiceTranscriptEvent,
  onFlushVoiceTranscripts,
  onSendVoiceTurn,
  onSend,
  onStop,
  onRetryLast,
  onSwitchToCloud,
  onQueueLast,
  showReasoningDebug = false,
  onTrimHistory,
  onNewChat,
  onOpenRouter,
  routeLabel = 'Online',
  routeWarn = false,
  onOpenInspector,
  onLockdown,
  onOpenSecurityLog,
  onExportChat,
  onForkReply,
  onSwitchReplyBranch,
  technicalWords = false,
  deepCheckEnabled = false,
  onToggleDeepCheck,
  onStatusReport,
  macros = [],
  onVoiceDiagnostic,
  onUpdateVoiceConfig,
  runtimeTag,
}: AssistantViewProps) {
  const copy = getUiCopy(technicalWords);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<OrbitAttachment[]>([]);
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const [composerClippingHint, setComposerClippingHint] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);

  const [listening, setListening] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [speechSupported, setSpeechSupported] = useState(false);

  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [expandedContextMsgId, setExpandedContextMsgId] = useState<string | null>(null);
  const [expandedVoiceReceiptId, setExpandedVoiceReceiptId] = useState<string | null>(null);
  const [expandedReasoningIds, setExpandedReasoningIds] = useState<Record<string, boolean>>({});
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [statusVerbIndex, setStatusVerbIndex] = useState(0);
  const [showLoadingDetails, setShowLoadingDetails] = useState(false);
  const [secondaryLineIndex, setSecondaryLineIndex] = useState(0);
  const initialWindowSize = lowEndActive ? 20 : 60;
  const loadMoreStep = lowEndActive ? 15 : 40;
  const [visibleMessageCount, setVisibleMessageCount] = useState(initialWindowSize);
  const effectiveMaxAttachments = Math.min(MAX_BATCH_IMAGES, Math.max(1, Math.round(maxAttachments)));

  useEffect(() => {
    setVisibleMessageCount(lowEndActive ? 20 : 60);
  }, [lowEndActive]);

  const statusVerbs = useMemo(
    () =>
      getCyclingStatusVerbs({
        phase: routeStatus?.phase,
        target: routeStatus?.target,
      }),
    [routeStatus?.phase, routeStatus?.target]
  );

  const lastMessage = messages[messages.length - 1];
  const awaitingFirstToken = Boolean(isStreaming && lastMessage?.streaming && !lastMessage.content);

  useEffect(() => {
    if (!awaitingFirstToken) {
      setStatusVerbIndex(0);
      setShowLoadingDetails(false);
      return;
    }
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || statusVerbs.length <= 1) return;

    const timer = window.setInterval(() => {
      setStatusVerbIndex((prev) => (prev + 1) % statusVerbs.length);
    }, 1400);
    return () => window.clearInterval(timer);
  }, [awaitingFirstToken, statusVerbs.length]);

  const activeStatusVerb = statusVerbs[statusVerbIndex % statusVerbs.length] ?? 'Analyzing';

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const composerBaseDraftRef = useRef('');
  const composerFinalizedRef = useRef('');
  const composerInterimRef = useRef('');
  const composerBestInterimRef = useRef('');
  const composerGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composerSpeechStartRef = useRef(0);
  const composerHoldActiveRef = useRef(false);
  const lastBatchRef = useRef<OrbitAttachment[]>([]);
  const voiceMeterCleanupRef = useRef<(() => void) | null>(null);
  const userScrolledUpRef = useRef(userScrolledUp);

  useEffect(() => {
    userScrolledUpRef.current = userScrolledUp;
  }, [userScrolledUp]);

  const greetingHeadline = useMemo(
    () => formatCreatorGreeting(new Date(), userTitle),
    [userTitle]
  );

  useEffect(() => {
    if (messages.length > 0) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || lowEndActive) return;
    const timer = window.setInterval(() => {
      setSecondaryLineIndex((prev) => (prev + 1) % CREATOR_SECONDARY_LINES.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [messages.length, lowEndActive]);

  const secondaryGreetingLine = useMemo(
    () => pickSecondaryGreetingLine(secondaryLineIndex),
    [secondaryLineIndex]
  );

  useEffect(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    setSpeechSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
  }, []);

  useEffect(() => {
    onVoiceStateChange?.(listening, voiceLevel);
  }, [listening, voiceLevel, onVoiceStateChange]);

  useEffect(() => {
    return () => {
      voiceMeterCleanupRef.current?.();
      recognitionRef.current?.stop();
    };
  }, []);

  // Smart auto-scroll: yield immediately when user scrolls up
  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 96);
  };

  const scrollToLatest = () => {
    setUserScrolledUp(false);
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  useEffect(() => {
    if (!userScrolledUp) {
      scrollEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth', block: 'end' });
    }
  }, [messages.length, messages[messages.length - 1]?.content, isStreaming, userScrolledUp]);

  // Content-measured auto-expanding composer height (switches to internal scrolling at cap)
  useEffect(() => {
    const syncHeight = () => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const vh = window.innerHeight || 800;
      const isShortLandscape = vh <= 500;
      const maxH = composerExpanded
        ? isShortLandscape
          ? Math.min(vh * 0.46, 170)
          : Math.min(vh * 0.58, 420)
        : isShortLandscape
          ? Math.min(vh * 0.38, 140)
          : Math.min(vh * 0.44, 300);
      const minH = composerExpanded
        ? isShortLandscape
          ? Math.min(vh * 0.3, 108)
          : Math.min(vh * 0.36, 220)
        : isShortLandscape
          ? 36
          : 44;
      const targetH = Math.max(minH, Math.min(el.scrollHeight, maxH));
      el.style.height = `${targetH}px`;
      el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
    };

    syncHeight();
    window.addEventListener('resize', syncHeight);
    return () => window.removeEventListener('resize', syncHeight);
  }, [draft, composerExpanded, surface]);

  // Keep message list pinned cleanly when the composer grows upward
  useEffect(() => {
    const wrap = composerWrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    let prevHeight = wrap.getBoundingClientRect().height;
    const ro = new ResizeObserver((entries) => {
      const nextHeight = entries[0]?.contentRect.height ?? prevHeight;
      if (Math.abs(nextHeight - prevHeight) > 2 && !userScrolledUpRef.current) {
        scrollEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
      }
      prevHeight = nextHeight;
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (fileList.length === 0) return;

    const remainingSlots = effectiveMaxAttachments - attachments.length;
    if (remainingSlots <= 0) {
      setAttachNotice(`Maximum ${effectiveMaxAttachments} screenshots per batch. Remove one to add more.`);
      return;
    }

    const toLoad = fileList.slice(0, remainingSlots);
    const skippedCount = fileList.length - toLoad.length;
    setAttachNotice(null);

    const loadedBatch: OrbitAttachment[] = [];
    let firstError: string | null = null;
    for (const file of toLoad) {
      try {
        const loaded = await fileToAttachment(file);
        loadedBatch.push(loaded);
      } catch (err) {
        if (!firstError) {
          firstError = err instanceof Error ? err.message : 'Could not attach one of those images.';
        }
      }
    }

    if (loadedBatch.length > 0) {
      setAttachments((prev) => {
        const next = [...prev, ...loadedBatch].slice(0, effectiveMaxAttachments);
        lastBatchRef.current = next;
        return next;
      });
    }

    const hasOversized = loadedBatch.some((item) => item.sizeBytes > MAX_IMAGE_BYTES);
    if (skippedCount > 0) {
      setAttachNotice(
        `Added ${loadedBatch.length} screenshot${loadedBatch.length === 1 ? '' : 's'} (limit is ${effectiveMaxAttachments}; skipped ${skippedCount}).`
      );
    } else if (hasOversized) {
      setAttachNotice('One or more images are large. Tap Optimize to compress before sending.');
    } else if (firstError) {
      setAttachNotice(firstError);
    }
  };

  const handleMoveAttachment = (index: number, delta: -1 | 1) => {
    setAttachments((prev) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      lastBatchRef.current = next;
      return next;
    });
  };

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => {
      const next = prev.filter((item) => item.id !== id);
      lastBatchRef.current = next;
      if (next.length === 0) setAttachNotice(null);
      return next;
    });
  };

  const handleClearAttachments = () => {
    setAttachments([]);
    lastBatchRef.current = [];
    setAttachNotice(null);
  };

  const handleOptimizeBatch = async (source?: OrbitAttachment[]) => {
    const targetList = source && source.length > 0 ? source : attachments.length > 0 ? attachments : lastBatchRef.current;
    if (targetList.length === 0 || resizing) return;
    setResizing(true);
    setAttachNotice(null);
    try {
      const compressed: OrbitAttachment[] = [];
      for (const item of targetList) {
        const res = await resizeAttachment(item, targetList.length >= 3 ? 960 : 1024, 0.78);
        compressed.push(res);
      }
      setAttachments(compressed);
      lastBatchRef.current = compressed;
      const total = compressed.reduce((acc, item) => acc + item.sizeBytes, 0);
      setAttachNotice(
        `Optimized ${compressed.length} image${compressed.length === 1 ? '' : 's'} (${formatBytes(total)} total). Ready to send.`
      );
    } catch {
      setAttachNotice('Unable to compress these images. Try removing one or picking smaller photos.');
    } finally {
      setResizing(false);
    }
  };

  const submitMessage = (rawText: string, outgoingAttachments?: OrbitAttachment[]) => {
    const cleanCmd = rawText.trim().toLowerCase();
    if (cleanCmd === '/status' || cleanCmd === '/audit' || cleanCmd === '/lock' || cleanCmd === '/context') {
      applySlashCommand(cleanCmd.slice(1));
      return;
    }

    const parsed = parseSlashCommand(rawText);

    if (parsed.command === 'clear') {
      setDraft('');
      setComposerExpanded(false);
      setAttachments([]);
      setAttachNotice(null);
      onNewChat();
      return;
    }

    if (parsed.command === 'router') {
      setDraft('');
      setAttachNotice(null);
      onOpenRouter();
      return;
    }

    const bodyText =
      parsed.command === 'debug' || parsed.command === 'short' ? parsed.rest : rawText.trim();

    if (
      parsed.command &&
      !bodyText &&
      (!outgoingAttachments || outgoingAttachments.length === 0)
    ) {
      setDraft(`/${parsed.command} `);
      setAttachNotice(
        parsed.command === 'debug'
          ? 'Add a question or attach screenshots after /debug.'
          : 'Add your question after /short for a concise answer.'
      );
      textareaRef.current?.focus();
      return;
    }

    const finalPrompt =
      bodyText ||
      (parsed.command === 'debug' && outgoingAttachments && outgoingAttachments.length > 0
        ? 'Debug the attached screenshots step by step.'
        : '');

    if ((!finalPrompt && (!outgoingAttachments || outgoingAttachments.length === 0)) || isStreaming) {
      return;
    }

    onSend(finalPrompt, outgoingAttachments, {
      extraRules: parsed.extraRule ? [parsed.extraRule] : undefined,
      preferOcrOnly: parsed.preferOcrOnly,
    });
  };

  const handleSubmit = () => {
    const trimmed = draft.trim();
    const parsed = parseSlashCommand(trimmed);
    if ((!trimmed && attachments.length === 0) || isStreaming) return;
    if (attachments.some((item) => item.sizeBytes > MAX_IMAGE_BYTES * 2.2)) {
      setAttachNotice('One image is very large. Tap Optimize first so it stays safe in memory.');
      return;
    }
    if (
      (parsed.command === 'debug' || parsed.command === 'short') &&
      !parsed.rest &&
      attachments.length === 0
    ) {
      submitMessage(trimmed, undefined);
      return;
    }

    const outgoing = attachments.length > 0 ? [...attachments] : undefined;
    lastBatchRef.current = [...attachments];
    setDraft('');
    setComposerExpanded(false);
    setAttachments([]);
    setAttachNotice(null);
    setUserScrolledUp(false);
    submitMessage(trimmed, outgoing);
  };

  const startVoiceLevelMeter = () => {
    voiceMeterCleanupRef.current?.();
    let stopped = false;
    let raf = 0;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let phase = 0;

    const runFallbackWave = () => {
      if (stopped) return;
      phase += 0.14;
      setVoiceLevel(0.28 + Math.abs(Math.sin(phase)) * 0.45);
      raf = window.requestAnimationFrame(runFallbackWave);
    };

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && typeof AudioContext !== 'undefined') {
      navigator.mediaDevices
        .getUserMedia({ audio: buildAudioCaptureConstraints(voiceConfig.rawMicMode) })
        .then((s) => {
          if (stopped) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          audioCtx = new AudioContext();
          const source = audioCtx.createMediaStreamSource(s);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const sample = () => {
            if (stopped) return;
            analyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i += 1) sum += data[i];
            const avg = sum / Math.max(1, data.length) / 255;
            setVoiceLevel(Math.min(1, avg * 2.2));
            raf = window.requestAnimationFrame(sample);
          };
          sample();
        })
        .catch(() => {
          if (!stopped) runFallbackWave();
        });
    } else {
      runFallbackWave();
    }

    voiceMeterCleanupRef.current = () => {
      stopped = true;
      window.cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      audioCtx?.close().catch(() => {});
      setVoiceLevel(0);
    };
  };

  const clearComposerVoiceTimers = () => {
    if (composerGraceTimerRef.current !== null) {
      clearTimeout(composerGraceTimerRef.current);
      composerGraceTimerRef.current = null;
    }
  };

  const finishComposerVoiceCleanup = () => {
    clearComposerVoiceTimers();
    voiceMeterCleanupRef.current?.();
    voiceMeterCleanupRef.current = null;
    recognitionRef.current = null;
    composerSpeechStartRef.current = 0;
    setListening(false);
    setVoiceLevel(0);
  };

  const stopVoiceInput = (waitGrace = false) => {
    composerHoldActiveRef.current = false;
    const graceMs = clampEndGraceMs(voiceConfig.endGraceMs);
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    if (waitGrace) {
      clearComposerVoiceTimers();
      composerGraceTimerRef.current = setTimeout(() => {
        const trailing = mergeTranscriptChunk(
          composerBestInterimRef.current,
          composerInterimRef.current,
          'replace'
        );
        const fullSpoken = combineTranscriptBuffers(composerFinalizedRef.current, trailing).trim();
        if (fullSpoken) {
          const base = composerBaseDraftRef.current.trim();
          setDraft(base ? `${base} ${fullSpoken}` : fullSpoken);
        }
        composerFinalizedRef.current = '';
        composerInterimRef.current = '';
        composerBestInterimRef.current = '';
        finishComposerVoiceCleanup();
      }, graceMs);
      return;
    }
    finishComposerVoiceCleanup();
  };

  const startComposerVoiceCapture = () => {
    if (recognitionRef.current) return;
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) return;

    clearComposerVoiceTimers();
    composerBaseDraftRef.current = draft.trim();
    composerFinalizedRef.current = '';
    composerInterimRef.current = '';
    composerBestInterimRef.current = '';
    composerSpeechStartRef.current = Date.now();
    setComposerClippingHint(null);

    const recognition = new SpeechCtor();
    const locales = resolveVoiceLocaleCandidates(voiceConfig.locale);
    const activeLocale = locales[0] ?? 'en-US';
    const graceMs = clampEndGraceMs(voiceConfig.endGraceMs);
    recognition.lang = activeLocale;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      composerSpeechStartRef.current = Date.now();
      onVoiceDiagnostic?.({
        title: 'Composer voice capture started',
        detail: `Locale ${activeLocale} · mode ${voiceConfig.holdToTalk ? 'Hold-to-Talk' : 'Tap-to-Dictate'} · grace ${formatGraceDelayMs(graceMs)}`,
        severity: 'info',
        code: 'composer_stt_start',
      });
    };

    recognition.onresult = (event) => {
      const parsed = processSpeechRecognitionResults(
        composerFinalizedRef.current,
        event.results,
        event.resultIndex ?? 0,
        { previousInterim: composerBestInterimRef.current }
      );
      if (!parsed.hasSpeech) return;

      if (parsed.interim.length >= composerBestInterimRef.current.length) {
        composerBestInterimRef.current = parsed.interim;
      }
      if (parsed.finalChunks.length > 0) {
        if (
          parsed.finalized.length >= composerBestInterimRef.current.length ||
          parsed.regressionGuardTriggered
        ) {
          composerBestInterimRef.current = '';
        }
        onVoiceDiagnostic?.({
          title: parsed.regressionGuardTriggered
            ? 'Composer overwrite blocked (kept fuller phrase)'
            : 'Composer voice final chunk',
          detail: parsed.regressionGuardTriggered
            ? `Blocked short overwrite "${parsed.overwrittenFrom ?? ''}" -> kept "${parsed.finalized}".`
            : `Chunk: "${parsed.finalChunks.join(' | ')}" · total: "${parsed.finalized}"`,
          severity: parsed.regressionGuardTriggered ? 'warn' : 'info',
          code: parsed.regressionGuardTriggered ? 'composer_stt_overwrite_blocked' : 'composer_stt_final',
        });
      } else if (parsed.interim) {
        onVoiceDiagnostic?.({
          title: 'Composer voice interim chunk',
          detail: `Interim: "${parsed.interim}" · finalized so far: "${parsed.finalized || '(none)'}"`,
          severity: 'info',
          code: 'composer_stt_interim',
        });
      }

      const clipCheck = detectVoiceClipping({
        finalized: parsed.finalized,
        interim: parsed.interim,
        bestInterim: composerBestInterimRef.current,
        isOfflineOrLocal: !isOnline || routeMode === 'local',
        regressionGuardTriggered: parsed.regressionGuardTriggered,
      });
      if (clipCheck.clipped && clipCheck.hint) {
        setComposerClippingHint(clipCheck.hint);
      }

      composerFinalizedRef.current = parsed.finalized;
      composerInterimRef.current = parsed.interim;
      const base = composerBaseDraftRef.current;
      const fullSpoken = parsed.combined.trim();
      if (fullSpoken) {
        setDraft(base ? `${base} ${fullSpoken}` : fullSpoken);
      }
    };

    recognition.onerror = (ev) => {
      const code = ev?.error || 'unknown';
      onVoiceDiagnostic?.({
        title: `Composer voice error (${code})`,
        detail: `Locale ${activeLocale} · finalized "${composerFinalizedRef.current || '(empty)'}" · interim "${composerInterimRef.current || '(empty)'}"`,
        severity: code === 'no-speech' ? 'info' : 'warn',
        code: `composer_stt_error:${code}`,
      });
      const clipCheck = detectVoiceClipping({
        finalized: composerFinalizedRef.current,
        interim: composerInterimRef.current,
        bestInterim: composerBestInterimRef.current,
        isOfflineOrLocal: !isOnline || routeMode === 'local',
        errorCode: code,
      });
      if (clipCheck.clipped && clipCheck.hint) {
        setComposerClippingHint(clipCheck.hint);
      }
      stopVoiceInput(true);
    };

    recognition.onend = () => {
      const elapsedMs = composerSpeechStartRef.current
        ? Date.now() - composerSpeechStartRef.current
        : 0;
      const trailing = mergeTranscriptChunk(
        composerBestInterimRef.current,
        composerInterimRef.current,
        'replace'
      );
      onVoiceDiagnostic?.({
        title: 'Composer voice recognizer ended',
        detail: `Elapsed ${elapsedMs} ms · finalized "${composerFinalizedRef.current || '(empty)'}" · trailing "${trailing || '(empty)'}" · waiting ${graceMs} ms grace`,
        severity: 'info',
        code: 'composer_stt_end',
      });

      clearComposerVoiceTimers();
      composerGraceTimerRef.current = setTimeout(() => {
        const finalTrailing = mergeTranscriptChunk(
          composerBestInterimRef.current,
          composerInterimRef.current,
          'replace'
        );
        const fullSpoken = combineTranscriptBuffers(
          composerFinalizedRef.current,
          finalTrailing
        ).trim();
        if (fullSpoken) {
          const base = composerBaseDraftRef.current;
          setDraft(base ? `${base} ${fullSpoken}` : fullSpoken);
        }
        const clipCheck = detectVoiceClipping({
          finalized: composerFinalizedRef.current,
          interim: composerInterimRef.current,
          bestInterim: composerBestInterimRef.current,
          isOfflineOrLocal: !isOnline || routeMode === 'local',
          endedEarly: true,
          speechDurationMs: elapsedMs,
        });
        if (clipCheck.clipped && clipCheck.hint) {
          setComposerClippingHint(clipCheck.hint);
        }
        composerFinalizedRef.current = '';
        composerInterimRef.current = '';
        composerBestInterimRef.current = '';
        finishComposerVoiceCleanup();
      }, graceMs);
    };

    recognitionRef.current = recognition;
    setListening(true);
    startVoiceLevelMeter();
    recognition.start();
  };

  const toggleVoiceInput = () => {
    if (listening && recognitionRef.current) {
      stopVoiceInput(true);
      return;
    }
    startComposerVoiceCapture();
  };

  const applySlashCommand = (cmdId: string) => {
    if (cmdId === 'status') {
      setDraft('');
      setComposerExpanded(false);
      setAttachNotice(null);
      onStatusReport?.();
      return;
    }
    if (cmdId === 'clear') {
      setDraft('');
      setComposerExpanded(false);
      setAttachments([]);
      setAttachNotice(null);
      onNewChat();
      return;
    }
    if (cmdId === 'router') {
      setDraft('');
      setAttachNotice(null);
      onOpenRouter();
      return;
    }
    if (cmdId === 'context') {
      setDraft('');
      setAttachNotice(null);
      onOpenInspector?.();
      return;
    }
    if (cmdId === 'lock') {
      setDraft('');
      setAttachNotice(null);
      onLockdown?.();
      return;
    }
    if (cmdId === 'audit') {
      setDraft('');
      setAttachNotice(null);
      onOpenSecurityLog?.();
      return;
    }
    if (cmdId === 'export') {
      setDraft('');
      setAttachNotice(null);
      onExportChat?.();
      return;
    }
    if (cmdId === 'notes') {
      setDraft('');
      setComposerExpanded(false);
      setAttachNotice(null);
      onSend('/notes');
      return;
    }
    if (cmdId === 'explain-kid') {
      setDraft('');
      setComposerExpanded(false);
      setAttachNotice(null);
      onSend('/explain-kid');
      return;
    }
    setDraft(`/${cmdId} `);
    setAttachNotice(null);
    textareaRef.current?.focus();
  };

  const handleSatelliteClipboard = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const text = (await navigator.clipboard.readText()).trim();
        if (text) {
          setDraft((prev) => (prev ? `${prev}\n${text}` : text));
          setAttachNotice(null);
          textareaRef.current?.focus();
          return;
        }
      }
      setAttachNotice('Clipboard is empty or blocked — paste directly into the box below.');
    } catch {
      setAttachNotice('Clipboard permission unavailable — paste directly with Ctrl+V.');
    }
    textareaRef.current?.focus();
  };

  const handleSatelliteLastError = () => {
    const errMsg = [...messages].reverse().find((m) => Boolean(m.error));
    if (errMsg?.error) {
      setDraft(`/debug Explain and fix: ${errMsg.error.message}`);
      textareaRef.current?.focus();
    } else if (onOpenInspector) {
      onOpenInspector();
    } else {
      setAttachNotice('No errors logged in the current session.');
    }
  };

  const isCommute = surface === 'commute';
  const isPhone = surface === 'phone';
  const containerMaxWidth = isCommute ? 'max-w-xl' : isPhone ? 'max-w-md' : 'max-w-3xl';
  const canSend = (draft.trim().length > 0 || attachments.length > 0) && !isStreaming;
  const totalBatchBytes = useMemo(
    () => attachments.reduce((sum, item) => sum + item.sizeBytes, 0),
    [attachments]
  );
  const hasOversizedInBatch = useMemo(
    () => attachments.some((item) => item.sizeBytes > MAX_IMAGE_BYTES),
    [attachments]
  );

  // Subtle offline/local context pressure hint before user sends a large screenshot batch
  const batchPressure = useMemo(() => {
    if (attachments.length === 0) return null;
    const isCloudLikely =
      isOnline &&
      routeMode !== 'local' &&
      (routeMode === 'auto' || routeMode === 'cloud' || cloudBoostEnabled);
    if (isCloudLikely) return null;
    const historyForEst = messages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));
    return estimateBatchTokenPressure({
      promptText: draft,
      history: historyForEst,
      imageCount: attachments.length,
      mode: 'local-ocr',
      ctxSize: localCtxSize,
      maxTokens: 320,
    });
  }, [attachments.length, isOnline, routeMode, cloudBoostEnabled, messages, draft, localCtxSize]);

  const hiddenMessageCount = Math.max(0, messages.length - visibleMessageCount);
  const renderedMessages = useMemo(
    () => (hiddenMessageCount > 0 ? messages.slice(hiddenMessageCount) : messages),
    [messages, hiddenMessageCount]
  );

  const readySubtitle = !isOnline
    ? technicalWords ? 'Offline — ready on local runtime.' : 'Offline — ready on this device.'
    : routeMode === 'local'
      ? technicalWords ? 'Local runtime standing by.' : 'Running on this device.'
      : cloudBoostEnabled
        ? secondaryGreetingLine
        : technicalWords ? 'Local-first mode active.' : 'Checking this device first.';

  const slashSuggestions = useMemo(() => {
    const trimmedStart = draft.trimStart();
    if (!trimmedStart.startsWith('/') || /\s/.test(trimmedStart)) return [];
    const query = trimmedStart.slice(1).toLowerCase();
    const base = filterButlerCommands(query).map((cmd) => {
      const override = macros.find((m) => m.id === cmd.id || m.command === cmd.id);
      if (!override) return { ...cmd, id: String(cmd.id), command: String(cmd.command) };
      if (!override.enabled) return null;
      return {
        ...cmd,
        id: override.command,
        command: `/${override.command}`,
        label: override.label,
        description: override.description,
      };
    }).filter((x): x is NonNullable<typeof x> => Boolean(x));

    const existingCmds = new Set(base.map((c) => c.command.toLowerCase()));
    const customHits = macros
      .filter((m) => m.enabled && !m.builtin)
      .filter(
        (m) =>
          !query ||
          m.command.toLowerCase().includes(query) ||
          m.label.toLowerCase().includes(query)
      )
      .filter((m) => !existingCmds.has(`/${m.command}`.toLowerCase()))
      .map((m, idx) => ({
        id: m.command,
        command: `/${m.command}`,
        group: 'Inspect' as const,
        label: m.label,
        description: m.description,
        shortcut: String(Math.min(9, base.length + idx + 1)),
      }));

    return [...base, ...customHits];
  }, [draft, macros]);

  const groupedSlashSuggestions = useMemo(() => {
    const baseGroups = groupButlerCommands(
      slashSuggestions as unknown as ReturnType<typeof filterButlerCommands>
    );
    return baseGroups;
  }, [slashSuggestions]);

  const atFileSuggestions = useMemo(() => {
    if (!fileIndex || fileIndex.files.length === 0) return [];
    const match = draft.match(/(?:^|\s)@([A-Za-z0-9_./-]*)$/);
    if (!match) return [];
    const q = (match[1] ?? '').toLowerCase();
    return fileIndex.files
      .filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
      .slice(0, 6);
  }, [draft, fileIndex]);

  const applyAtFileSuggestion = (fileName: string) => {
    setDraft((prev) => prev.replace(/(^|\s)@[A-Za-z0-9_./-]*$/, `$1@${fileName} `));
    textareaRef.current?.focus();
  };

  const recentVoiceHistory = useMemo(
    () =>
      messages
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content })),
    [messages]
  );

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 relative">
      <LiveVoiceHud
        open={liveVoiceOpen}
        surface={surface}
        isOnline={isOnline}
        routeMode={routeMode}
        cloudBoostEnabled={cloudBoostEnabled}
        cloudConfigured={cloudConfigured}
        wakeWordActive={wakeWordActive}
        voiceConfig={voiceConfig}
        memoryHooks={memoryHooks}
        history={recentVoiceHistory}
        initialPrompt={liveVoiceInitialPrompt}
        onConsumeInitialPrompt={onConsumeLiveVoiceInitialPrompt}
        onVoiceStateChange={onLiveVoicePhaseChange}
        onVoiceTranscriptEvent={onVoiceTranscriptEvent}
        onFlushVoiceTranscripts={onFlushVoiceTranscripts}
        onSendLocalTurn={onSendVoiceTurn}
        onClose={() => onToggleLiveVoice?.(false)}
        onVoiceDiagnostic={onVoiceDiagnostic}
        onUpdateVoiceConfig={onUpdateVoiceConfig}
        runtimeTag={runtimeTag}
      />
      {/* Conversation Thread */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        aria-hidden={liveVoiceOpen}
        className={`flex-1 min-h-0 overflow-y-auto flex flex-col orbit-safe-scroll transition-opacity duration-200 ${
          liveVoiceOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
        } ${isPhone ? 'py-3 sm:py-4' : 'py-4 sm:py-6'}`}
      >
        <div
          className={`mx-auto w-full ${containerMaxWidth} flex-1 flex flex-col ${
            messages.length === 0 ? 'justify-center' : ''
          }`}
        >
          {messages.length === 0 ? (
            <div
              className={`orbit-empty-hero text-center space-y-4 sm:space-y-5 py-6 sm:py-10 flex flex-col items-center orbit-shell-stage-delay-1 ${
                bootReady ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'
              }`}
            >
              <OrbitMark />
              <div className="space-y-1.5 sm:space-y-2 max-w-xl">
                <h1
                  data-testid="empty-state-greeting"
                  className="orbit-empty-title font-display text-xl sm:text-3xl font-semibold tracking-tight text-[var(--ink-primary)] text-balance"
                >
                  {greetingHeadline}
                </h1>
                <p
                  data-testid="empty-state-secondary"
                  className="text-sm sm:text-base font-medium text-[var(--ink-secondary)] transition-opacity duration-300"
                >
                  {readySubtitle}
                </p>
                <p
                  data-testid="empty-state-helper"
                  className="orbit-empty-subtitle text-xs sm:text-sm text-[var(--ink-muted)]"
                >
                  {copy.emptyStateHint}
                </p>
              </div>
              <OrbitalSatellites
                visible={messages.length === 0}
                hasLastError={messages.some((m) => Boolean(m.error))}
                ocrQueueCount={attachments.length}
                routeLabel={routeLabel}
                routeWarn={routeWarn}
                lowEndActive={lowEndActive}
                technicalWords={technicalWords}
                onInspectLastError={handleSatelliteLastError}
                onPasteClipboard={handleSatelliteClipboard}
                onOpenOcrQueue={() => fileInputRef.current?.click()}
                onOpenRouteStatus={onOpenRouter}
              />
            </div>
          ) : (
            <div className={`${isPhone ? 'space-y-4 pb-4' : 'space-y-6 pb-6'}`}>
              {hiddenMessageCount > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid="load-earlier-messages-btn"
                    onClick={() => setVisibleMessageCount((prev) => prev + loadMoreStep)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                  >
                    <span>Load earlier messages ({hiddenMessageCount} remaining)</span>
                  </button>
                </div>
              )}
              {renderedMessages.map((msg) => (
                <article
                  key={msg.id}
                  className={
                    msg.role === 'user'
                      ? 'flex justify-end'
                      : 'border-b border-[var(--border-hairline)] pb-5 last-of-type:border-b-0 last-of-type:pb-0'
                  }
                >
                  {msg.role === 'user' ? (
                    <div
                      className={`max-w-[85%] rounded-lg bg-[var(--surface-panel-glass)] backdrop-blur-md border border-[var(--border-hairline)] px-4 py-3 text-[var(--ink-primary)] space-y-2 ${
                        isCommute ? 'text-base' : 'text-[15px]'
                      } leading-relaxed`}
                    >
                      {(() => {
                        const msgImages =
                          msg.attachments && msg.attachments.length > 0
                            ? msg.attachments
                            : msg.attachment
                              ? [msg.attachment]
                              : [];
                        if (msgImages.length === 0) return null;
                        if (msgImages.length === 1) {
                          return (
                            <img
                              src={msgImages[0].previewUrl}
                              alt={msgImages[0].name}
                              referrerPolicy="no-referrer"
                              className="max-h-56 rounded-md border border-[var(--border-hairline)] object-contain"
                            />
                          );
                        }
                        return (
                          <div className="flex flex-wrap gap-2">
                            {msgImages.map((img, idx) => (
                              <figure key={img.id} className="relative">
                                <img
                                  src={img.previewUrl}
                                  alt={img.name}
                                  referrerPolicy="no-referrer"
                                  className="h-20 w-20 sm:h-24 sm:w-24 rounded-md border border-[var(--border-hairline)] object-cover"
                                />
                                <figcaption className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/70 text-[10px] font-mono font-semibold text-white leading-none tabular-nums">
                                  #{idx + 1}
                                </figcaption>
                              </figure>
                            ))}
                          </div>
                        );
                      })()}
                      {msg.source === 'voice' && (() => {
                        const vb = getVoiceTransportBadge(msg.voiceTransport ?? msg.meta?.voiceTransport);
                        return (
                          <div className="flex items-center gap-1.5 text-[10px] font-mono text-[var(--accent)]">
                            <AudioLines className="w-3 h-3 shrink-0" />
                            <span
                              data-testid="voice-source-badge"
                              className="uppercase tracking-wider font-medium"
                            >
                              {vb.label}
                            </span>
                          </div>
                        );
                      })()}
                      {msg.content && <p className="whitespace-pre-wrap break-words">{msg.content}</p>}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-muted)] tabular-nums">
                        <span className="font-display font-semibold text-[var(--ink-secondary)]">
                          O.R.B.I.T.
                        </span>
                        {msg.source === 'voice' && (() => {
                          const vb = getVoiceTransportBadge(msg.voiceTransport ?? msg.meta?.voiceTransport);
                          return (
                            <span
                              data-testid="voice-source-badge"
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium leading-none font-mono ${
                                vb.isCloudStreaming
                                  ? 'border-sky-400/40 bg-sky-500/10 text-sky-400'
                                  : vb.policy === 'managed'
                                    ? 'border-cyan-400/40 bg-cyan-500/10 text-cyan-400'
                                    : 'border-emerald-400/40 bg-emerald-500/10 text-emerald-400'
                              }`}
                            >
                              <AudioLines className="w-2.5 h-2.5 shrink-0" />
                              <span>{vb.shortLabel}</span>
                            </span>
                          );
                        })()}
                        {msg.meta && !msg.error && (() => {
                          const badge = getExecutionBadge(
                            msg.meta.executionMode,
                            msg.meta.brain,
                            msg.meta.policy,
                            msg.meta.batchCount,
                            msg.meta.latencyMs,
                            technicalWords
                          );
                          return (
                            <>
                              {msg.meta.model !== 'local-status' && !msg.meta.liteOfflineMode && (
                                <span
                                  data-testid="reply-telemetry-pill"
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-medium leading-none font-mono tabular-nums ${badge.tone}`}
                                >
                                  {badge.label}
                                </span>
                              )}
                              {msg.meta.liteOfflineMode && (
                                <span
                                  data-testid="reply-lite-offline-badge"
                                  title="No local AI server is running — using Lite Offline Mode (saved notes, checklists, cached status, and / commands)"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[10px] font-medium leading-none text-[var(--status-warn)]"
                                >
                                  {technicalWords ? 'Lite Offline · No Local AI' : 'Lite Offline'}
                                </span>
                              )}
                              {msg.meta.deepCheckUsed && (
                                <span
                                  data-testid="reply-deep-check-badge"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-mono leading-none text-[var(--accent)]"
                                >
                                  {copy.deepCheckBadge}
                                </span>
                              )}
                              {msg.meta.bestEffortTranslation && (
                                <span
                                  data-testid="reply-translation-badge"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[10px] font-medium leading-none text-[var(--status-warn)]"
                                >
                                  {copy.bestEffortTranslationBadge}
                                </span>
                              )}
                              {msg.meta.compacted && (
                                <span
                                  data-testid="reply-compacted-badge"
                                  title={`Shortened ${msg.meta.compactedTurns ?? 0} older messages (saved ~${msg.meta.savedCharsEstimate ?? 0} chars)`}
                                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-medium leading-none text-[var(--ink-secondary)]"
                                >
                                  {copy.compactedBadge}
                                </span>
                              )}
                              {msg.meta.rememberedFromEarlier && (
                                <span
                                  data-testid="reply-remembered-badge"
                                  title={`Used ${msg.meta.rememberedCount ?? 1} saved note${msg.meta.rememberedCount === 1 ? '' : 's'} from earlier chats`}
                                  className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-hud)] bg-[var(--accent-soft)] text-[10px] font-medium leading-none text-[var(--accent)]"
                                >
                                  {copy.rememberedBadge}
                                </span>
                              )}
                              {msg.meta.routedBadge && (
                                <span
                                  data-testid="reply-routed-badge"
                                  title={msg.meta.routeChainTrail?.join(' -> ')}
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-mono leading-none ${
                                    msg.meta.fallbackFrom
                                      ? 'border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[var(--status-warn)]'
                                      : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                                  }`}
                                >
                                  {msg.meta.routedBadge}
                                </span>
                              )}
                              {msg.meta.fallbackFrom && !msg.meta.routedBadge && (
                                <span
                                  data-testid="reply-fallback-badge"
                                  className="text-[11px] font-mono text-[var(--status-warn)]"
                                >
                                  fallback from {msg.meta.fallbackFromPolicy ?? msg.meta.fallbackFrom}
                                </span>
                              )}
                              {typeof msg.meta.trimmedTurns === 'number' && msg.meta.trimmedTurns > 0 && (
                                <span className="text-[11px] text-[var(--ink-muted)]">
                                  trimmed {msg.meta.trimmedTurns} older
                                </span>
                              )}
                              {msg.meta.contextWarning && (
                                <span className="text-[11px] text-[var(--status-warn)]">
                                  {msg.meta.contextWarning}
                                </span>
                              )}
                            </>
                          );
                        })()}
                      </div>

                      {msg.meta?.deepCheckPlan && (
                        <details
                          data-testid="deep-check-plan-details"
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs"
                        >
                          <summary className="px-3 py-1.5 cursor-pointer text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] select-none">
                            {copy.deepCheckPlanLabel}
                          </summary>
                          <div className="px-3 pb-2.5 pt-1 text-[12px] text-[var(--ink-secondary)] border-t border-[var(--border-hairline)] whitespace-pre-wrap leading-relaxed">
                            {msg.meta.deepCheckPlan}
                          </div>
                        </details>
                      )}

                      {msg.meta?.reasoningContent && (() => {
                        const isReasoningOpen = expandedReasoningIds[msg.id] ?? showReasoningDebug;
                        return (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              data-testid="toggle-reasoning-btn"
                              aria-expanded={isReasoningOpen}
                              onClick={() =>
                                setExpandedReasoningIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !(prev[msg.id] ?? showReasoningDebug),
                                }))
                              }
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] text-[11px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                            >
                              <span>{isReasoningOpen ? copy.hideThinkingToggle : copy.showThinkingToggle}</span>
                              <ChevronDown
                                className={`w-3 h-3 transition-transform ${
                                  isReasoningOpen ? 'rotate-180' : ''
                                }`}
                              />
                            </button>
                            {isReasoningOpen && (
                              <div
                                data-testid="reasoning-debug-panel"
                                className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-[12px] text-[var(--ink-secondary)] whitespace-pre-wrap break-words leading-relaxed"
                              >
                                <div className="text-[10px] font-mono uppercase tracking-wide text-[var(--ink-muted)] mb-1">
                                  {copy.internalThinkingTitle}
                                </div>
                                {msg.meta.reasoningContent}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {msg.meta?.ocrText && (
                        <details className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs">
                          <summary className="px-3 py-1.5 cursor-pointer text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] select-none">
                            {copy.extractedImageText}
                          </summary>
                          <pre className="px-3 pb-2.5 pt-1 text-[11px] font-mono text-[var(--ink-secondary)] whitespace-pre-wrap break-words max-h-40 overflow-y-auto border-t border-[var(--border-hairline)]">
                            {msg.meta.ocrText}
                          </pre>
                        </details>
                      )}

                      {msg.streaming && !msg.content ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <div
                              data-testid="streaming-status-verb"
                              aria-live="polite"
                              className="inline-flex items-center gap-2 text-sm text-[var(--ink-secondary)]"
                            >
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse"
                              />
                              <span className="transition-opacity duration-300">
                                {routeStatus?.phase === 'ocr' && routeStatus.ocrImageTotal && routeStatus.ocrImageTotal > 1
                                  ? routeStatus.message
                                  : activeStatusVerb}
                              </span>
                            </div>
                            <button
                              type="button"
                              data-testid="loading-details-toggle"
                              aria-expanded={showLoadingDetails}
                              onClick={() => setShowLoadingDetails((prev) => !prev)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-mono text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
                            >
                              <span>Details</span>
                              <ChevronDown
                                className={`w-3 h-3 transition-transform ${
                                  showLoadingDetails ? 'rotate-180' : ''
                                }`}
                              />
                            </button>
                          </div>
                          {showLoadingDetails && (
                            <div
                              data-testid="loading-details-panel"
                              className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2 text-[11px] font-mono text-[var(--ink-secondary)] space-y-0.5 max-w-md"
                            >
                              <div>
                                Route:{' '}
                                <span className="text-[var(--ink-primary)]">
                                  {routeStatus?.detail ||
                                    (routeStatus?.target === 'local'
                                      ? copy.localCustom
                                      : copy.onlineManaged)}
                                </span>
                              </div>
                              <div>
                                Phase:{' '}
                                <span className="text-[var(--ink-primary)]">
                                  {routeStatus?.phase || 'routing'}
                                </span>
                                {routeStatus?.executionMode
                                  ? ` · ${routeStatus.executionMode}`
                                  : ''}
                              </div>
                              {routeStatus?.message &&
                                !(routeStatus.detail || '').startsWith(routeStatus.message) && (
                                  <div className="text-[var(--ink-muted)]">{routeStatus.message}</div>
                                )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <MarkdownText
                          text={msg.content}
                          compact={isCommute}
                          contextUsed={msg.meta?.contextUsed}
                        />
                      )}

                      {!msg.streaming &&
                        !msg.error &&
                        msg.meta?.liteOfflineMode && (
                        <div
                          data-testid="lite-offline-actions"
                          className="flex flex-wrap items-center gap-2 pt-1.5"
                        >
                          {isOnline && (
                            <button
                              type="button"
                              data-testid="lite-offline-switch-cloud-btn"
                              disabled={isStreaming}
                              onClick={onSwitchToCloud}
                              className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-ink)] transition-colors cursor-pointer"
                            >
                              Switch to Cloud
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="lite-offline-retry-btn"
                            disabled={isStreaming}
                            onClick={onRetryLast}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            Retry Local Server
                          </button>
                          {onQueueLast && (
                            <button
                              type="button"
                              data-testid="lite-offline-queue-btn"
                              disabled={isStreaming}
                              onClick={onQueueLast}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {copy.queueForLaterLabel}
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="lite-offline-router-btn"
                            onClick={onOpenRouter}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            Router Settings
                          </button>
                        </div>
                      )}

                      {/* Inline Reply Fork Strip (A: Concise, B: Deep, C: Local) */}
                      {!msg.streaming &&
                        !msg.error &&
                        !msg.meta?.liteOfflineMode &&
                        msg.meta?.model !== 'local-status' &&
                        msg.content.trim().length > 0 &&
                        (onForkReply || onSwitchReplyBranch) && (
                        <div
                          data-testid="reply-fork-strip"
                          className="flex flex-wrap items-center gap-1.5 pt-1"
                        >
                          {([
                            { id: 'concise', label: 'A: Concise' },
                            { id: 'deep', label: 'B: Deep' },
                            { id: 'local', label: 'C: Local' },
                          ] as Array<{ id: OrbitReplyBranchId; label: string }>).map((branch) => {
                            const isActive = (msg.activeBranch ?? 'concise') === branch.id;
                            const cached = Boolean(msg.branches?.[branch.id]);
                            return (
                              <button
                                key={branch.id}
                                type="button"
                                data-testid={`fork-branch-${branch.id}`}
                                disabled={isStreaming}
                                onClick={() => {
                                  if (cached && onSwitchReplyBranch) {
                                    onSwitchReplyBranch(msg.id, branch.id);
                                  } else if (onForkReply) {
                                    onForkReply(msg.id, branch.id);
                                  }
                                }}
                                className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors cursor-pointer disabled:opacity-50 ${
                                  isActive
                                    ? 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                                    : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]'
                                }`}
                              >
                                {branch.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Voice Turn Receipt Pill (expands into raw caption log) */}
                      {!msg.streaming && msg.source === 'voice' && (
                        <div className="pt-1">
                          <button
                            type="button"
                            data-testid="voice-turn-receipt"
                            aria-expanded={expandedVoiceReceiptId === msg.id}
                            onClick={() =>
                              setExpandedVoiceReceiptId((prev) => (prev === msg.id ? null : msg.id))
                            }
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] text-[11px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            <span>
                              {formatVoiceTurnReceipt({
                                latencyMs: msg.meta?.latencyMs,
                                silenceDelayMs: voiceConfig.silenceDelayMs,
                                flushed: true,
                              })}
                            </span>
                            <ChevronDown
                              className={`w-3 h-3 transition-transform ${
                                expandedVoiceReceiptId === msg.id ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                          {expandedVoiceReceiptId === msg.id && (
                            <pre
                              data-testid="voice-turn-caption-log"
                              className="mt-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5 text-[11px] font-mono text-[var(--ink-secondary)] whitespace-pre-wrap break-words"
                            >
                              {JSON.stringify(
                                {
                                  role: msg.role,
                                  transport: msg.voiceTransport ?? msg.meta?.voiceTransport ?? 'local-voice',
                                  model: msg.meta?.model ?? 'voice',
                                  timestamp: msg.createdAt,
                                  caption: msg.content,
                                },
                                null,
                                2
                              )}
                            </pre>
                          )}
                        </div>
                      )}

                      {!msg.streaming && !msg.error && msg.meta?.contextUsed && msg.meta.contextUsed.length > 0 && (
                        <div className="pt-1">
                          <button
                            type="button"
                            data-testid="context-used-toggle"
                            aria-expanded={expandedContextMsgId === msg.id}
                            onClick={() =>
                              setExpandedContextMsgId((prev) => (prev === msg.id ? null : msg.id))
                            }
                            className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] hover:bg-[var(--surface-subtle)] text-[11px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            <Layers className="w-3 h-3 text-[var(--accent)]" />
                            <span>
                              {technicalWords
                                ? `Context Used · ${msg.meta.contextUsed.length}`
                                : `Info used · ${msg.meta.contextUsed.length}`}
                            </span>
                            <ChevronDown
                              className={`w-3 h-3 transition-transform ${
                                expandedContextMsgId === msg.id ? 'rotate-180' : ''
                              }`}
                            />
                          </button>

                          {expandedContextMsgId === msg.id && (
                            <div
                              data-testid="context-used-panel"
                              className="mt-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3 space-y-2 text-xs"
                            >
                              <ul className="space-y-1.5">
                                {msg.meta.contextUsed.map((slice) => (
                                  <li
                                    key={slice.id}
                                    className="flex flex-wrap items-baseline gap-1.5 text-[var(--ink-secondary)]"
                                  >
                                    <span className="px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-[var(--border-hairline)] text-[10px] font-mono uppercase text-[var(--accent)]">
                                      {slice.kind}
                                    </span>
                                    <span className="font-medium text-[var(--ink-primary)]">
                                      {slice.label}
                                    </span>
                                    <span className="text-[var(--ink-muted)] truncate max-w-md">
                                      — {slice.detail}
                                    </span>
                                  </li>
                                ))}
                              </ul>

                              {onToggleContextScope && (
                                <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-1.5 text-[11px]">
                                  <span className="text-[var(--ink-muted)] mr-1">Active scopes:</span>
                                  {(['global', 'voice', 'ambient'] as MemoryScope[]).map((scopeKey) => {
                                    const isOff = disabledContextScopes.includes(scopeKey);
                                    return (
                                      <button
                                        key={scopeKey}
                                        type="button"
                                        onClick={() => onToggleContextScope(scopeKey)}
                                        className={`px-2 py-0.5 rounded border font-mono text-[10px] transition-colors cursor-pointer ${
                                          isOff
                                            ? 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] line-through'
                                            : 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                        }`}
                                      >
                                        {scopeKey}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {msg.error && (
                        <div
                          role="alert"
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 text-sm space-y-2.5"
                        >
                          <div className="flex items-start gap-2.5 text-[var(--ink-primary)] font-medium">
                            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--status-warn)]" />
                            <span>{msg.error.message}</span>
                          </div>
                          {msg.error.nextStep && (
                            <p className="text-xs text-[var(--ink-secondary)] pl-6">
                              {msg.error.nextStep}
                            </p>
                          )}
                          {(msg.error.diagnostic || msg.error.code) && (
                            <p
                              data-testid="error-diagnostic-line"
                              className="text-[11px] font-mono text-[var(--ink-muted)] pl-6 break-all"
                            >
                              {msg.error.diagnostic ||
                                [
                                  msg.error.httpStatus
                                    ? `HTTP ${msg.error.httpStatus}`
                                    : msg.error.code,
                                  msg.error.kind,
                                  msg.error.routeLabel ??
                                    (msg.meta?.brain === 'local'
                                      ? copy.localCustom
                                      : copy.onlineManaged),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2 pl-6 pt-0.5">
                            {(msg.error.recoveryAction === 'trim_history' ||
                              msg.error.recoveryAction === 'new_chat') && (
                              <>
                                {msg.error.recoveryAction === 'trim_history' && (
                                  <button
                                    type="button"
                                    onClick={onTrimHistory}
                                    className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] transition-colors cursor-pointer"
                                  >
                                    Trim History
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={onNewChat}
                                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                    msg.error.recoveryAction === 'new_chat'
                                      ? 'bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)]'
                                      : 'border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
                                  }`}
                                >
                                  Start New Chat
                                </button>
                              </>
                            )}
                            {msg.error.recoveryAction === 'resize_image' && (
                              <button
                                type="button"
                                onClick={() => handleOptimizeBatch(lastBatchRef.current)}
                                className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] transition-colors cursor-pointer"
                              >
                                Optimize Images
                              </button>
                            )}
                            {(msg.error.recoveryAction === 'switch_to_cloud' ||
                              (msg.meta?.brain === 'local' &&
                                [
                                  'OFFLINE_NO_LOCAL',
                                  'LOCAL_UNREACHABLE',
                                  'LOCAL_TIMEOUT',
                                  'LOCAL_SANDBOX_UNREACHABLE',
                                  'LOCAL_REASONING_TRUNCATED',
                                  'LOCAL_MODEL_MISSING',
                                ].includes(msg.error.code))) &&
                              isOnline && (
                              <button
                                type="button"
                                data-testid="error-switch-cloud-btn"
                                onClick={onSwitchToCloud}
                                className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] transition-colors cursor-pointer"
                              >
                                Switch to Cloud
                              </button>
                            )}
                            {onQueueLast &&
                              (msg.error.recoveryAction === 'queue_offline' ||
                                msg.error.recoveryAction === 'switch_to_cloud' ||
                                msg.meta?.brain === 'local' ||
                                [
                                  'OFFLINE_NO_LOCAL',
                                  'LOCAL_UNREACHABLE',
                                  'LOCAL_TIMEOUT',
                                  'LOCAL_SANDBOX_UNREACHABLE',
                                  'LOCAL_REASONING_TRUNCATED',
                                ].includes(msg.error.code)) && (
                                <button
                                  type="button"
                                  data-testid="error-queue-offline-btn"
                                  onClick={onQueueLast}
                                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                                >
                                  {copy.queueForLaterLabel}
                                </button>
                              )}
                            {msg.error.recoverable && (
                              <button
                                type="button"
                                onClick={onRetryLast}
                                className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                              >
                                Retry
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={onOpenRouter}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                            >
                              Router Settings
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              ))}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Smart Auto-Scroll Resume Button */}
      {userScrolledUp && messages.length > 0 && (
        <div className="flex justify-center pb-2 -mt-10 relative z-10 pointer-events-none">
          <button
            type="button"
            onClick={scrollToLatest}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] shadow-sm transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>Jump to latest</span>
          </button>
        </div>
      )}

      {/* Composer */}
      <div
        ref={composerWrapRef}
        aria-hidden={liveVoiceOpen}
        className={`border-t border-[var(--border-hairline)] bg-[var(--surface-panel-glass)] backdrop-blur-md orbit-safe-composer shrink-0 orbit-shell-stage-delay-2 transition-opacity duration-200 ${
          liveVoiceOpen
            ? 'opacity-0 pointer-events-none'
            : bootReady
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-3'
        }`}
      >
        <div className={`mx-auto ${containerMaxWidth} space-y-2`}>
          {routeGuardBadge && (
            <div
              data-testid="route-guard-badge"
              title={routeGuardBadge.reason ?? undefined}
              className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] font-mono ${
                routeGuardBadge.tone === 'warn'
                  ? 'border-[var(--status-warn)]/40 bg-[var(--surface-subtle)] text-[var(--status-warn)]'
                  : 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
              }`}
            >
              <span className="truncate">
                <strong className="font-semibold">{routeGuardBadge.label}</strong>
                {routeGuardBadge.reason ? ` — ${routeGuardBadge.reason}` : ''}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                {isOnline &&
                  (routeMode === 'local' ||
                    /local|offline only/i.test(routeGuardBadge.label)) && (
                    <button
                      type="button"
                      data-testid="route-guard-switch-cloud-btn"
                      disabled={isStreaming}
                      onClick={onSwitchToCloud}
                      className="underline underline-offset-2 font-semibold hover:opacity-80 disabled:opacity-50 cursor-pointer"
                    >
                      Switch to Cloud
                    </button>
                  )}
                <button
                  type="button"
                  onClick={onOpenRouter}
                  className="underline underline-offset-2 hover:opacity-80 cursor-pointer"
                >
                  Adjust
                </button>
              </div>
            </div>
          )}
          {/* Multi-Image Horizontal Thumbnail Strip */}
          {attachments.length > 0 && (
            <div className="rounded-lg border border-[var(--border-hud)] bg-[var(--surface-panel-glass)] p-2 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px] px-0.5">
                <span className="font-medium text-[var(--ink-secondary)] tabular-nums">
                  {attachments.length} / {effectiveMaxAttachments} screenshot{attachments.length === 1 ? '' : 's'}
                  <span className="text-[var(--ink-muted)]"> · {formatBytes(totalBatchBytes)}</span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {hasOversizedInBatch && (
                    <button
                      type="button"
                      onClick={() => handleOptimizeBatch()}
                      disabled={resizing}
                      className="text-[11px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                    >
                      {resizing ? 'Optimizing...' : 'Optimize'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClearAttachments}
                    className="text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--status-err)] whitespace-nowrap cursor-pointer"
                  >
                    Clear all
                  </button>
                </div>
              </div>

              <div
                className="flex items-start gap-2 overflow-x-auto pb-1"
                role="list"
                aria-label="Attached screenshots"
              >
                {attachments.map((item, idx) => (
                  <div
                    key={item.id}
                    role="listitem"
                    className="relative shrink-0 w-[86px] rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] overflow-hidden group"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.name}
                      referrerPolicy="no-referrer"
                      className="h-16 w-full object-cover"
                    />
                    <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/75 text-[10px] font-mono font-semibold text-white leading-none tabular-nums">
                      #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(item.id)}
                      aria-label={`Remove image ${idx + 1}`}
                      className="absolute top-1 right-1 h-5 w-5 inline-flex items-center justify-center rounded bg-black/75 text-white hover:bg-red-600 transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                    <div className="flex items-center justify-between px-1 py-0.5 border-t border-[var(--border-hairline)] bg-[var(--surface-panel)]">
                      <button
                        type="button"
                        onClick={() => handleMoveAttachment(idx, -1)}
                        disabled={idx === 0}
                        aria-label={`Move image ${idx + 1} left`}
                        className="p-0.5 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="w-3 h-3" />
                      </button>
                      <span className="text-[9px] text-[var(--ink-muted)] truncate max-w-[36px]" title={item.name}>
                        {formatBytes(item.sizeBytes)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleMoveAttachment(idx, 1)}
                        disabled={idx === attachments.length - 1}
                        aria-label={`Move image ${idx + 1} right`}
                        className="p-0.5 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <ChevronRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Early Context Pressure Guardrail */}
          {batchPressure && (batchPressure.nearLimit || batchPressure.overLimit) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--status-warn)]/40 bg-[var(--surface-subtle)] px-3 py-1.5 text-xs">
              <span className="text-[var(--status-warn)]">
                {batchPressure.overLimit
                  ? 'Near local context limit — older turns may not fit with this batch.'
                  : `Tight local context (${batchPressure.trimmedTurns} older turn${batchPressure.trimmedTurns === 1 ? '' : 's'} will trim automatically).`}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onTrimHistory}
                  className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Trim History
                </button>
                <span aria-hidden="true" className="text-[var(--ink-muted)]">/</span>
                <button
                  type="button"
                  onClick={onNewChat}
                  className="font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
                >
                  New Chat
                </button>
              </div>
            </div>
          )}

          {attachNotice && (
            <p className="text-xs text-[var(--status-warn)] px-1">{attachNotice}</p>
          )}

          {composerClippingHint && (
            <div
              data-testid="composer-voice-clipping-hint"
              className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <span className="flex-1 min-w-[200px] leading-snug">{composerClippingHint}</span>
              <div className="flex items-center gap-2 shrink-0">
                {!voiceConfig.holdToTalk && onUpdateVoiceConfig && (
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateVoiceConfig({ holdToTalk: true });
                      setComposerClippingHint(null);
                    }}
                    className="px-2 py-0.5 rounded border border-amber-500/50 bg-[var(--surface-panel)] text-[11px] font-medium hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    Use Hold-to-Talk
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setComposerClippingHint(null)}
                  className="text-[11px] underline underline-offset-2 opacity-80 hover:opacity-100 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {(sensorChips.length > 0 || offlineVoiceQueueCount > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 px-0.5">
              {sensorChips.map((chip) => (
                <span
                  key={chip.id}
                  data-testid="sensor-chip"
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                    chip.tone === 'warn'
                      ? 'border-[var(--status-warn)]/40 bg-[var(--surface-subtle)] text-[var(--status-warn)]'
                      : chip.tone === 'ok'
                        ? 'border-[var(--status-ok)]/40 bg-[var(--surface-subtle)] text-[var(--status-ok)]'
                        : 'border-[var(--border-hud)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                  }`}
                >
                  <span>{chip.label}</span>
                  {onDismissSensorChip && (
                    <button
                      type="button"
                      onClick={() => onDismissSensorChip(chip.id)}
                      aria-label={`Dismiss ${chip.label}`}
                      className="hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </span>
              ))}
              {offlineVoiceQueueCount > 0 && (
                <span
                  data-testid="offline-voice-queue-pill"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--status-warn)]/40 bg-[var(--surface-subtle)] text-[11px] font-mono text-[var(--status-warn)]"
                >
                  {offlineVoiceQueueCount} prompt{offlineVoiceQueueCount === 1 ? '' : 's'} queued
                </span>
              )}
            </div>
          )}

          {/* @file Workspace Index Autocomplete */}
          {atFileSuggestions.length > 0 && (
            <div
              role="listbox"
              data-testid="at-file-menu"
              aria-label="Indexed workspace files"
              className="rounded-lg border border-[var(--border-hud)] bg-[var(--surface-panel)] p-1.5 shadow-lg space-y-1"
            >
              {atFileSuggestions.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  role="option"
                  data-testid="at-file-option"
                  aria-selected={false}
                  onClick={() => applyAtFileSuggestion(file.path)}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md text-left hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-[var(--accent)] truncate">
                    <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">@{file.path}</span>
                  </span>
                  <span className="text-[11px] text-[var(--ink-muted)] font-mono shrink-0">
                    {file.chunkCount} chunks
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Grouped / Butler Command Palette */}
          {groupedSlashSuggestions.length > 0 && (
            <div
              role="listbox"
              data-testid="butler-command-palette"
              aria-label="Butler command palette"
              className="rounded-lg border border-[var(--border-hud)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-panel)] space-y-1.5 max-h-[min(28rem,55dvh)] overflow-y-auto"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2">
                {groupedSlashSuggestions.map(({ group, items }) => (
                  <div key={group} className="space-y-0.5">
                    <div className="px-2 pb-0.5 text-[10px] font-mono font-semibold text-[var(--ink-muted)]">
                      {group}
                    </div>
                    {items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        data-testid={`butler-cmd-${item.id}`}
                        title={item.description}
                        aria-selected={false}
                        onClick={() => applySlashCommand(String(item.id))}
                        className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-left hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer min-h-[34px]"
                      >
                        <div className="min-w-0">
                          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[var(--accent)]">
                            <Terminal className="w-3 h-3 shrink-0" />
                            <span>{item.command}</span>
                          </div>
                          <p className="text-[11px] text-[var(--ink-secondary)] truncate">
                            {item.label}
                          </p>
                        </div>
                        <kbd className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[10px] font-mono text-[var(--ink-muted)] shrink-0">
                          {item.shortcut}
                        </kbd>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="orbit-composer-box rounded-lg border border-[var(--border-hud)] bg-[var(--surface-panel-glass)] backdrop-blur-md focus-within:border-[var(--accent)] transition-colors p-2 flex flex-col gap-2">
            <label htmlFor="orbit-prompt-input" className="sr-only">
              Message O.R.B.I.T.
            </label>
            <textarea
              ref={textareaRef}
              id="orbit-prompt-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && atFileSuggestions.length === 1) {
                  e.preventDefault();
                  applyAtFileSuggestion(atFileSuggestions[0].path);
                  return;
                }
                if (e.key === 'Tab' && slashSuggestions.length === 1) {
                  e.preventDefault();
                  applySlashCommand(slashSuggestions[0].id);
                  return;
                }
                if (slashSuggestions.length > 0 && /^[1-9]$/.test(e.key) && draft.trim() === '/') {
                  const hit = slashSuggestions.find((c) => c.shortcut === e.key);
                  if (hit) {
                    e.preventDefault();
                    applySlashCommand(hit.id);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              rows={1}
              placeholder={
                isCommute
                  ? 'Speak or type a short question (/short, /debug)...'
                  : 'Ask O.R.B.I.T. anything or type / for commands...'
              }
              className={`orbit-composer-textarea ${
                composerExpanded ? 'orbit-composer-textarea-expanded' : ''
              } w-full resize-none bg-transparent px-2 py-1 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none ${
                isCommute ? 'text-base' : 'text-[15px]'
              } leading-relaxed`}
            />

            <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 pt-1.5 border-t border-[var(--border-hairline)] shrink-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleFileSelected}
                  className="hidden"
                  aria-label="Attach images"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={
                    attachments.length > 0
                      ? `Attach more images (${attachments.length} of ${effectiveMaxAttachments})`
                      : 'Attach images'
                  }
                  title={`Attach up to ${effectiveMaxAttachments} screenshots`}
                  className="relative inline-flex items-center justify-center h-8 w-8 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] transition-colors shrink-0 cursor-pointer"
                >
                  <ImagePlus className="w-4 h-4" />
                  {attachments.length > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent)] text-[var(--accent-ink)] text-[10px] font-bold leading-4 text-center tabular-nums">
                      {attachments.length}
                    </span>
                  )}
                </button>

                <label htmlFor="composer-route" className="sr-only">
                  Model routing mode
                </label>
                <select
                  id="composer-route"
                  value={routeMode}
                  onChange={(e) => onRouteModeChange(e.target.value as OrbitRouteMode)}
                  className="min-w-0 max-w-[148px] sm:max-w-none text-xs font-medium bg-[var(--surface-panel)] text-[var(--ink-primary)] border border-[var(--border-hairline)] rounded-md px-2 sm:px-2.5 py-1.5 focus:outline-none truncate cursor-pointer"
                >
                  <option value="auto">Auto (Cloud when online)</option>
                  <option value="offline-first">Offline-First</option>
                  <option value="local">Local Only</option>
                  <option value="cloud">Cloud Only</option>
                </select>

                {routeMode === 'offline-first' && (
                  <button
                    type="button"
                    onClick={() => onToggleCloudBoost(!cloudBoostEnabled)}
                    className="text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] px-1.5 py-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Cloud Boost: {cloudBoostEnabled ? 'On' : 'Off'}
                  </button>
                )}
                {onToggleDeepCheck && (
                  <button
                    type="button"
                    data-testid="composer-deep-check-toggle"
                    aria-pressed={deepCheckEnabled}
                    onClick={onToggleDeepCheck}
                    title={copy.deepCheckHelp}
                    className={`inline-flex items-center gap-1 px-2 h-8 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      deepCheckEnabled
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]'
                    }`}
                  >
                    <span>Deep Check</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="composer-expand-toggle"
                  onClick={() => {
                    setComposerExpanded((prev) => !prev);
                    textareaRef.current?.focus();
                  }}
                  aria-label={composerExpanded ? 'Collapse editor' : 'Expand editor'}
                  aria-pressed={composerExpanded}
                  title={composerExpanded ? 'Return to compact input' : 'Expand drafting editor'}
                  className={`inline-flex items-center justify-center h-8 w-8 rounded-md border transition-colors shrink-0 cursor-pointer ${
                    composerExpanded
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  {composerExpanded ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 ml-auto shrink-0">
                {onToggleLiveVoice && (
                  <button
                    type="button"
                    onClick={() => onToggleLiveVoice(!liveVoiceOpen)}
                    aria-label="Live Voice"
                    aria-pressed={liveVoiceOpen}
                    title="Open real-time full-duplex Live Voice HUD"
                    className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isCommute ? 'h-10 sm:h-11' : 'h-8'
                    } ${
                      liveVoiceOpen
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--border-hud)] bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--surface-subtle)]'
                    }`}
                  >
                    <AudioLines className="w-3.5 h-3.5 shrink-0" />
                    <span>Live Voice</span>
                  </button>
                )}

                {speechSupported && (
                  <button
                    type="button"
                    data-testid="composer-mic-btn"
                    onClick={() => {
                      if (voiceConfig.holdToTalk) return;
                      toggleVoiceInput();
                    }}
                    onPointerDown={() => {
                      if (!voiceConfig.holdToTalk) return;
                      composerHoldActiveRef.current = true;
                      startComposerVoiceCapture();
                    }}
                    onPointerUp={() => {
                      if (!voiceConfig.holdToTalk || !composerHoldActiveRef.current) return;
                      stopVoiceInput(true);
                    }}
                    onPointerCancel={() => {
                      if (!voiceConfig.holdToTalk || !composerHoldActiveRef.current) return;
                      stopVoiceInput(true);
                    }}
                    onKeyDown={(e) => {
                      if (voiceConfig.holdToTalk && (e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                        e.preventDefault();
                        composerHoldActiveRef.current = true;
                        startComposerVoiceCapture();
                      }
                    }}
                    onKeyUp={(e) => {
                      if (voiceConfig.holdToTalk && (e.key === ' ' || e.key === 'Enter') && composerHoldActiveRef.current) {
                        e.preventDefault();
                        stopVoiceInput(true);
                      }
                    }}
                    title={
                      voiceConfig.holdToTalk
                        ? 'Hold to speak, release to finish'
                        : listening
                          ? 'Stop voice dictation'
                          : 'Start voice dictation'
                    }
                    aria-label={
                      voiceConfig.holdToTalk
                        ? 'Hold mic button to speak'
                        : listening
                          ? 'Stop voice dictation'
                          : 'Start voice dictation'
                    }
                    className={`touch-none select-none inline-flex items-center justify-center rounded-md border transition-colors shrink-0 cursor-pointer ${
                      isCommute ? 'h-10 w-10 sm:h-11 sm:w-11' : 'h-8 w-8'
                    } ${
                      listening
                        ? 'border-[var(--status-err)] bg-[var(--surface-subtle)] text-[var(--status-err)]'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                )}

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={onStop}
                    className={`inline-flex items-center gap-1.5 rounded-md bg-[var(--surface-hover)] text-[var(--ink-primary)] border border-[var(--border-hairline)] font-medium text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isCommute ? 'px-4 h-10 sm:h-11' : 'px-3 sm:px-3.5 h-8'
                    }`}
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSend}
                    aria-label="Send message"
                    className={`inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--accent-ink)] font-medium text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isCommute ? 'px-4 sm:px-5 h-10 sm:h-11' : 'px-3 sm:px-3.5 h-8'
                    }`}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {routeStatus && isStreaming && (
            <p className="text-xs text-[var(--ink-muted)] px-1">{routeStatus.message}</p>
          )}
        </div>
      </div>
    </div>
  );
}
