import { getAndroidBridge } from './ocr';

export interface WakeMatchResult {
  matched: boolean;
  phrase: string;
  trailingPrompt: string;
}

/**
 * Detects Alexa-style wake phrases ("Hey O.R.B.I.T.", "Okay Orbit", "Orbit, ...")
 * without firing on incidental words like "orbiting" or "earth's orbit".
 */
export function matchesWakePhrase(rawTranscript: string): WakeMatchResult {
  const cleaned = rawTranscript.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { matched: false, phrase: '', trailingPrompt: '' };
  }

  const normalized = cleaned.replace(/o\.?\s*r\.?\s*b\.?\s*i\.?\s*t\.?/gi, 'orbit');

  // 1) Explicit greeting + wake name anywhere in phrase ("hey orbit", "ok orbit", "okay orbit", "yo orbit")
  const explicitMatch = normalized.match(/\b((?:hey|ok|okay|yo|hello)\s+orbit)\b[\s,.:;-]*(.*)$/i);
  if (explicitMatch) {
    return {
      matched: true,
      phrase: explicitMatch[1],
      trailingPrompt: (explicitMatch[2] ?? '').trim(),
    };
  }

  // 2) Direct address at start of utterance ("Orbit", "Orbit, check the logs")
  const directMatch = normalized.match(/^(orbit)(?:[\s,.:;-]+(.*))?$/i);
  if (directMatch) {
    return {
      matched: true,
      phrase: directMatch[1],
      trailingPrompt: (directMatch[2] ?? '').trim(),
    };
  }

  return { matched: false, phrase: '', trailingPrompt: '' };
}

export type WakeAdapterStatus = 'idle' | 'listening' | 'unsupported' | 'paused';

export interface WakeWordAdapter {
  id: 'native-bridge' | 'web-speech';
  label: string;
  isSupported: () => boolean;
  start: (
    onDetected: (match: WakeMatchResult) => void,
    onStatus?: (status: WakeAdapterStatus) => void
  ) => void;
  stop: () => void;
}

interface WakeSpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex?: number; results: ArrayLike<{ isFinal?: boolean } & ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

/**
 * Pluggable Android native wake-word adapter (ready for Picovoice Porcupine or native foreground service).
 */
export function createNativeBridgeWakeAdapter(): WakeWordAdapter {
  let listener: ((ev: Event) => void) | null = null;

  return {
    id: 'native-bridge',
    label: 'Native Wake Engine',
    isSupported: () => {
      const bridge = getAndroidBridge();
      return Boolean(bridge?.startWakeWord && bridge?.stopWakeWord);
    },
    start: (onDetected, onStatus) => {
      const bridge = getAndroidBridge();
      if (!bridge?.startWakeWord) {
        onStatus?.('unsupported');
        return;
      }
      if (listener) {
        window.removeEventListener('orbit:wake', listener);
      }
      listener = (ev: Event) => {
        const detail = (ev as CustomEvent<{ phrase?: string; trailingPrompt?: string }>).detail;
        onDetected({
          matched: true,
          phrase: detail?.phrase || 'Hey O.R.B.I.T.',
          trailingPrompt: detail?.trailingPrompt || '',
        });
      };
      window.addEventListener('orbit:wake', listener);
      bridge.startWakeWord('hey orbit');
      onStatus?.('listening');
    },
    stop: () => {
      if (listener) {
        window.removeEventListener('orbit:wake', listener);
        listener = null;
      }
      getAndroidBridge()?.stopWakeWord?.();
    },
  };
}

/**
 * Lightweight browser continuous keyword-spotting adapter using Web SpeechRecognition.
 */
export function createWebSpeechWakeAdapter(): WakeWordAdapter {
  let active = false;
  let recognition: WakeSpeechRecognitionLike | null = null;
  let restartTimer: number | null = null;

  const getCtor = () => {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as {
      SpeechRecognition?: new () => WakeSpeechRecognitionLike;
      webkitSpeechRecognition?: new () => WakeSpeechRecognitionLike;
    };
    return win.SpeechRecognition || win.webkitSpeechRecognition || null;
  };

  return {
    id: 'web-speech',
    label: 'Device Wake Listener',
    isSupported: () => Boolean(getCtor()),
    start: (onDetected, onStatus) => {
      const Ctor = getCtor();
      if (!Ctor) {
        onStatus?.('unsupported');
        return;
      }
      if (active) return;
      active = true;

      const bootRecognition = () => {
        if (!active) return;
        try {
          const rec = new Ctor();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = 'en-US';
          rec.onresult = (event) => {
            const startIdx = event.resultIndex ?? 0;
            for (let i = startIdx; i < event.results.length; i += 1) {
              const transcript = event.results[i]?.[0]?.transcript ?? '';
              const res = matchesWakePhrase(transcript);
              if (res.matched) {
                active = false;
                try {
                  rec.stop();
                } catch {
                  // ignore stop race
                }
                onStatus?.('paused');
                onDetected(res);
                return;
              }
            }
          };
          rec.onerror = (err) => {
            if (!active) return;
            if (err?.error === 'not-allowed' || err?.error === 'service-not-allowed') {
              active = false;
              onStatus?.('unsupported');
              return;
            }
          };
          rec.onend = () => {
            if (!active) return;
            if (restartTimer !== null) window.clearTimeout(restartTimer);
            restartTimer = window.setTimeout(bootRecognition, 350);
          };
          recognition = rec;
          rec.start();
          onStatus?.('listening');
        } catch {
          active = false;
          onStatus?.('unsupported');
        }
      };

      bootRecognition();
    },
    stop: () => {
      active = false;
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.stop();
      } catch {
        // ignore
      }
      recognition = null;
    },
  };
}

export function selectWakeWordAdapter(): WakeWordAdapter {
  const nativeAdapter = createNativeBridgeWakeAdapter();
  if (nativeAdapter.isSupported()) return nativeAdapter;
  return createWebSpeechWakeAdapter();
}
