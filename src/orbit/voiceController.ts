import type { OrbitVoiceConfig, OrbitVoicePresetId } from './types';
import { TTS_ECHO_GRACE_MS } from './statusReport';
import {
  formatSpokenCaption,
  getVoicePreset,
  resolveEffectiveVoiceTuning,
  selectSpeechSynthesisVoice,
  type SpeechSynthesisVoiceLike,
} from './voice';

export type OrbitAudioOwner = 'orbit' | null;
export type OrbitSpeechSource = 'idle' | 'hud' | 'status' | 'test' | 'reply';

export interface OrbitSpeechState {
  /** Single audio ownership lock so two voices can never overlap */
  activeAudioOwner: OrbitAudioOwner;
  isSpeaking: boolean;
  owner: OrbitSpeechSource;
  activeUtteranceId: number;
  lastSpokenText: string;
  lastEndedAtMs: number;
  selectedVoiceURI: string;
  selectedVoiceName: string;
  lastFallbackBlockedAtMs: number;
  lastFallbackBlockedReason: string;
}

export interface OrbitPrimaryAudioPlayer {
  id: string;
  isAvailable: () => boolean;
  playText: (
    text: string,
    options: { owner: Exclude<OrbitSpeechSource, 'idle'>; rawText: string }
  ) => boolean;
  stop: () => void;
}

export interface OrbitSpeakResult {
  ok: boolean;
  used: 'primary' | 'browser-tts' | 'none';
  blockedReason?:
    | 'disabled'
    | 'empty'
    | 'locked'
    | 'tts_fallback_blocked'
    | 'unavailable'
    | 'error';
  message?: string;
}

export interface SpeechUtteranceLike {
  text: string;
  voice: SpeechSynthesisVoiceLike | null;
  lang: string;
  pitch: number;
  rate: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export interface SpeechSynthLike {
  speaking?: boolean;
  pending?: boolean;
  getVoices: () => SpeechSynthesisVoiceLike[];
  speak: (utterance: SpeechUtteranceLike) => void;
  cancel: () => void;
}

export interface OrbitSpeakOptions {
  owner?: Exclude<OrbitSpeechSource, 'idle'>;
  presetId?: OrbitVoicePresetId;
  voiceConfig?: Partial<OrbitVoiceConfig>;
  preferredVoiceURI?: string;
  preferredLocale?: string;
  /** Strictly opt-in override; defaults to voiceConfig.allowBrowserTts (false) */
  allowBrowserTts?: boolean;
  enabled?: boolean;
  interrupt?: boolean;
  onStart?: (voice: SpeechSynthesisVoiceLike | null, used: 'primary' | 'browser-tts') => void;
  onEnd?: () => void;
  onError?: () => void;
  onFallbackBlocked?: (code: 'tts_fallback_blocked', message: string) => void;
}

export interface OrbitVoiceControllerDeps {
  getSynth?: () => SpeechSynthLike | null;
  createUtterance?: (text: string) => SpeechUtteranceLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface OrbitVoiceController {
  getState: () => OrbitSpeechState;
  subscribe: (listener: (state: OrbitSpeechState) => void) => () => void;
  subscribeDiagnostics: (
    listener: (event: { code: 'tts_fallback_blocked'; message: string; source: OrbitSpeechSource }) => void
  ) => () => void;
  registerPrimaryAudioPlayer: (player: OrbitPrimaryAudioPlayer | null) => () => void;
  registerExternalAudioStopper: (stopper: () => void) => () => void;
  acquireExternalLock: (source?: Exclude<OrbitSpeechSource, 'idle'>) => number;
  releaseExternalLock: (lockToken?: number) => void;
  speak: (rawText: string, options?: OrbitSpeakOptions) => OrbitSpeakResult;
  cancel: (options?: { notifyExternal?: boolean; stopPrimary?: boolean }) => void;
  stop: (options?: { notifyExternal?: boolean; stopPrimary?: boolean }) => void;
  shouldIgnoreCaption: (nowMs?: number, graceMs?: number) => boolean;
}

function getDefaultSynth(): SpeechSynthLike | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }
  return window.speechSynthesis as unknown as SpeechSynthLike;
}

function createDefaultUtterance(text: string): SpeechUtteranceLike {
  return new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike;
}

/**
 * Single owner for all O.R.B.I.T. spoken audio (Live Voice 24kHz PCM, status briefings,
 * and opt-in browser backup speech):
 * - Maintains a single `activeAudioOwner` lock (`"orbit" | null`) with `cancel()` before playback.
 * - Routes speech to the primary assistant voice player first (Gemini Live PCM / registered player).
 * - Keeps browser `speechSynthesis` strictly opt-in (`allowBrowserTts`, default OFF) and emits
 *   `tts_fallback_blocked` whenever primary audio is unavailable and browser fallback is disabled.
 */
export function createOrbitVoiceController(
  deps: OrbitVoiceControllerDeps = {}
): OrbitVoiceController {
  const getSynth = deps.getSynth ?? getDefaultSynth;
  const createUtterance = deps.createUtterance ?? createDefaultUtterance;
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle));

  const listeners = new Set<(state: OrbitSpeechState) => void>();
  const diagnosticListeners = new Set<
    (event: { code: 'tts_fallback_blocked'; message: string; source: OrbitSpeechSource }) => void
  >();
  const externalStoppers = new Set<() => void>();
  let primaryPlayer: OrbitPrimaryAudioPlayer | null = null;

  let generation = 0;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let state: OrbitSpeechState = {
    activeAudioOwner: null,
    isSpeaking: false,
    owner: 'idle',
    activeUtteranceId: 0,
    lastSpokenText: '',
    lastEndedAtMs: 0,
    selectedVoiceURI: '',
    selectedVoiceName: '',
    lastFallbackBlockedAtMs: 0,
    lastFallbackBlockedReason: '',
  };

  const emit = () => {
    const snapshot = { ...state };
    listeners.forEach((fn) => fn(snapshot));
  };

  const emitDiagnostic = (
    source: OrbitSpeechSource,
    message: string,
    callback?: (code: 'tts_fallback_blocked', msg: string) => void
  ) => {
    state = {
      ...state,
      lastFallbackBlockedAtMs: now(),
      lastFallbackBlockedReason: message,
    };
    emit();
    callback?.('tts_fallback_blocked', message);
    diagnosticListeners.forEach((fn) =>
      fn({ code: 'tts_fallback_blocked', message, source })
    );
  };

  const clearSafetyTimer = () => {
    if (safetyTimer !== null) {
      clearTimer(safetyTimer);
      safetyTimer = null;
    }
  };

  const runExternalStoppers = () => {
    externalStoppers.forEach((stopper) => {
      try {
        stopper();
      } catch {
        // Ignore cleanup errors from detached audio streams
      }
    });
  };

  const stopPrimaryPlayer = () => {
    if (!primaryPlayer) return;
    try {
      primaryPlayer.stop();
    } catch {
      // Ignore stop race on closing WebSocket/WebAudio player
    }
  };

  const finishPlayback = (tokenId: number, recordEnd: boolean) => {
    if (tokenId !== generation) return;
    clearSafetyTimer();
    const wasActive =
      state.activeAudioOwner !== null || state.isSpeaking || state.owner !== 'idle';
    state = {
      ...state,
      activeAudioOwner: null,
      isSpeaking: false,
      owner: 'idle',
      lastEndedAtMs: recordEnd ? now() : state.lastEndedAtMs,
    };
    if (wasActive) {
      emit();
    }
  };

  const cancel = (options?: { notifyExternal?: boolean; stopPrimary?: boolean }) => {
    generation += 1;
    clearSafetyTimer();
    if (options?.stopPrimary !== false) {
      stopPrimaryPlayer();
    }
    if (options?.notifyExternal !== false) {
      runExternalStoppers();
    }
    const synth = getSynth();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // Ignore browser cancel errors
      }
    }
    const wasActive =
      state.activeAudioOwner !== null || state.isSpeaking || state.owner !== 'idle';
    state = {
      ...state,
      activeAudioOwner: null,
      isSpeaking: false,
      owner: 'idle',
      lastEndedAtMs: wasActive ? now() : state.lastEndedAtMs,
    };
    if (wasActive) {
      emit();
    }
  };

  const acquireExternalLock = (source: Exclude<OrbitSpeechSource, 'idle'> = 'hud'): number => {
    // Cancel any existing browser TTS / queued audio so external PCM owns audio cleanly
    if (state.activeAudioOwner === 'orbit' && state.owner !== source) {
      cancel({ notifyExternal: false, stopPrimary: false });
    } else {
      const synth = getSynth();
      if (synth) {
        try {
          synth.cancel();
        } catch {
          // ignore
        }
      }
    }
    generation += 1;
    const token = generation;
    clearSafetyTimer();
    state = {
      ...state,
      activeAudioOwner: 'orbit',
      isSpeaking: true,
      owner: source,
      activeUtteranceId: token,
    };
    emit();
    return token;
  };

  const releaseExternalLock = (lockToken?: number) => {
    if (typeof lockToken === 'number' && lockToken !== generation) {
      return;
    }
    finishPlayback(generation, true);
  };

  const speak = (rawText: string, options: OrbitSpeakOptions = {}): OrbitSpeakResult => {
    const source: Exclude<OrbitSpeechSource, 'idle'> = options.owner ?? 'reply';
    if (options.enabled === false) {
      return { ok: false, used: 'none', blockedReason: 'disabled' };
    }
    const cleaned = formatSpokenCaption(rawText);
    if (!cleaned) {
      return { ok: false, used: 'none', blockedReason: 'empty' };
    }

    const interrupt = options.interrupt !== false;
    if (!interrupt && state.activeAudioOwner === 'orbit') {
      return { ok: false, used: 'none', blockedReason: 'locked' };
    }

    // Always cancel any prior audio owner/queue before starting new playback
    cancel({ notifyExternal: true, stopPrimary: true });

    // 1) Primary assistant voice player (O.R.B.I.T.'s own Live 24kHz PCM voice)
    if (primaryPlayer && primaryPlayer.isAvailable()) {
      generation += 1;
      const primaryToken = generation;
      state = {
        ...state,
        activeAudioOwner: 'orbit',
        isSpeaking: true,
        owner: source,
        activeUtteranceId: primaryToken,
        lastSpokenText: cleaned,
        selectedVoiceURI: primaryPlayer.id,
        selectedVoiceName: 'O.R.B.I.T. Primary Voice',
      };
      emit();

      // Safety unlock in case the remote audio stream closes without turnComplete
      safetyTimer = setTimer(() => {
        if (primaryToken === generation && state.activeAudioOwner === 'orbit') {
          finishPlayback(primaryToken, true);
          options.onEnd?.();
        }
      }, 25_000);

      let accepted = false;
      try {
        accepted = primaryPlayer.playText(cleaned, { owner: source, rawText });
      } catch {
        accepted = false;
      }
      if (accepted) {
        options.onStart?.(null, 'primary');
        return { ok: true, used: 'primary' };
      }
      finishPlayback(primaryToken, false);
    }

    // 2) Browser speechSynthesis fallback is STRICTLY opt-in (default OFF)
    const allowBrowserTts = Boolean(
      options.allowBrowserTts ?? options.voiceConfig?.allowBrowserTts ?? false
    );
    if (!allowBrowserTts) {
      const message =
        'tts_fallback_blocked: Primary O.R.B.I.T. voice is unavailable and backup phone/system voice is turned off.';
      emitDiagnostic(source, message, options.onFallbackBlocked);
      return {
        ok: false,
        used: 'none',
        blockedReason: 'tts_fallback_blocked',
        message,
      };
    }

    const synth = getSynth();
    if (!synth) {
      const message =
        'tts_fallback_blocked: No primary voice or phone/system speech engine is available here.';
      emitDiagnostic(source, message, options.onFallbackBlocked);
      return {
        ok: false,
        used: 'none',
        blockedReason: 'unavailable',
        message,
      };
    }

    generation += 1;
    const uttId = generation;
    clearSafetyTimer();

    const preset = getVoicePreset(options.presetId ?? options.voiceConfig?.presetId);
    const preferredVoiceURI =
      options.preferredVoiceURI ?? options.voiceConfig?.preferredVoiceURI ?? '';
    const preferredLocale =
      options.preferredLocale ?? options.voiceConfig?.locale ?? 'en-PH';

    let voices: SpeechSynthesisVoiceLike[] = [];
    try {
      voices = synth.getVoices() ?? [];
    } catch {
      voices = [];
    }

    const pickedVoice = selectSpeechSynthesisVoice(voices, preset, {
      preferredVoiceURI,
      preferredLocale,
    });
    const tuning = resolveEffectiveVoiceTuning(preset, pickedVoice);

    try {
      const utterance = createUtterance(cleaned);
      if (pickedVoice) {
        utterance.voice = pickedVoice;
      }
      utterance.lang = pickedVoice?.lang || (preferredLocale === 'auto' ? 'en-PH' : preferredLocale);
      utterance.pitch = tuning.pitch;
      utterance.rate = tuning.rate;

      state = {
        ...state,
        activeAudioOwner: 'orbit',
        isSpeaking: true,
        owner: source,
        activeUtteranceId: uttId,
        lastSpokenText: cleaned,
        selectedVoiceURI: pickedVoice?.voiceURI ?? '',
        selectedVoiceName: pickedVoice?.name ?? '',
      };
      emit();

      const maxDurationMs = Math.min(25_000, Math.max(5_000, cleaned.length * 95));
      safetyTimer = setTimer(() => {
        if (uttId === generation && state.activeAudioOwner === 'orbit') {
          finishPlayback(uttId, true);
          options.onEnd?.();
        }
      }, maxDurationMs);

      utterance.onstart = () => {
        if (uttId !== generation) return;
        options.onStart?.(pickedVoice, 'browser-tts');
      };
      utterance.onend = () => {
        if (uttId !== generation) return;
        finishPlayback(uttId, true);
        options.onEnd?.();
      };
      utterance.onerror = () => {
        if (uttId !== generation) return;
        finishPlayback(uttId, true);
        options.onError?.();
      };

      synth.speak(utterance);
      return { ok: true, used: 'browser-tts' };
    } catch {
      finishPlayback(uttId, false);
      const message = 'tts_fallback_blocked: Backup phone/system voice failed to start.';
      emitDiagnostic(source, message, options.onFallbackBlocked);
      options.onError?.();
      return { ok: false, used: 'none', blockedReason: 'error', message };
    }
  };

  const shouldIgnoreCaption = (
    nowMs: number = now(),
    graceMs: number = TTS_ECHO_GRACE_MS
  ): boolean => {
    if (state.activeAudioOwner === 'orbit' || state.isSpeaking) return true;
    if (state.lastEndedAtMs > 0 && nowMs - state.lastEndedAtMs < graceMs) return true;
    return false;
  };

  return {
    getState: () => ({ ...state }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeDiagnostics: (listener) => {
      diagnosticListeners.add(listener);
      return () => {
        diagnosticListeners.delete(listener);
      };
    },
    registerPrimaryAudioPlayer: (player) => {
      primaryPlayer = player;
      return () => {
        if (primaryPlayer === player) {
          primaryPlayer = null;
        }
      };
    },
    registerExternalAudioStopper: (stopper) => {
      externalStoppers.add(stopper);
      return () => {
        externalStoppers.delete(stopper);
      };
    },
    acquireExternalLock,
    releaseExternalLock,
    speak,
    cancel,
    stop: cancel,
    shouldIgnoreCaption,
  };
}

export const orbitVoiceController = createOrbitVoiceController();
