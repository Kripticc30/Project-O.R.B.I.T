import type { OrbitRouteMode, OrbitVoicePresetId, OrbitVoiceTransport } from './types';

export interface OrbitVoicePreset {
  id: OrbitVoicePresetId;
  label: string;
  subtitle: string;
  geminiVoiceName: string;
  langPreferences: string[];
  preferredVoiceTokens: string[];
  pitch: number;
  rate: number;
}

export const VOICE_PRESETS: OrbitVoicePreset[] = [
  {
    id: 'jarvis-deep',
    label: 'J.A.R.V.I.S. Deep Male',
    subtitle: 'Calm, composed, low British register (Default)',
    geminiVoiceName: 'Charon',
    langPreferences: ['en-GB', 'en-AU', 'en-US'],
    preferredVoiceTokens: [
      'george',
      'daniel',
      'arthur',
      'ryan',
      'oliver',
      'uk english male',
      'british',
      'male',
    ],
    pitch: 0.88,
    rate: 0.98,
  },
  {
    id: 'atlas-calm',
    label: 'Atlas Measured',
    subtitle: 'Warm, steady studio baritone',
    geminiVoiceName: 'Orus',
    langPreferences: ['en-US', 'en-GB'],
    preferredVoiceTokens: ['david', 'mark', 'guy', 'christopher', 'matthew', 'male'],
    pitch: 0.92,
    rate: 0.99,
  },
  {
    id: 'british-crisp',
    label: 'Butlers Crisp',
    subtitle: 'Slightly faster, dry executive cadence',
    geminiVoiceName: 'Fenrir',
    langPreferences: ['en-GB', 'en-US'],
    preferredVoiceTokens: ['daniel', 'alfie', 'george', 'uk english male', 'male'],
    pitch: 0.94,
    rate: 1.04,
  },
  {
    id: 'neutral-clear',
    label: 'Neutral Clear',
    subtitle: 'Balanced mid-register clarity for noisy cabins',
    geminiVoiceName: 'Puck',
    langPreferences: ['en-US', 'en-GB'],
    preferredVoiceTokens: ['andrew', 'aria', 'natural', 'google us english'],
    pitch: 1.0,
    rate: 1.01,
  },
];

export function getVoicePreset(id?: OrbitVoicePresetId): OrbitVoicePreset {
  return VOICE_PRESETS.find((p) => p.id === id) ?? VOICE_PRESETS[0];
}

export function selectVoiceTransport(params: {
  isOnline: boolean;
  routeMode: OrbitRouteMode;
  cloudBoostEnabled: boolean;
  cloudConfigured: boolean;
}): { transport: OrbitVoiceTransport; label: string; policy: 'managed' | 'local-custom' } {
  const canUseCloud =
    params.isOnline &&
    params.cloudConfigured &&
    params.routeMode !== 'local' &&
    (params.routeMode === 'auto' ||
      params.routeMode === 'cloud' ||
      params.cloudBoostEnabled);

  if (canUseCloud) {
    return { transport: 'live-cloud', label: 'Live · Cloud', policy: 'managed' };
  }
  return { transport: 'local-voice', label: 'Voice · Local', policy: 'local-custom' };
}

/**
 * Classifies a completed turn from the device STT -> LLM -> TTS path honestly:
 * - Only real Gemini Live WebSocket streaming should be tagged `live-cloud`.
 * - STT/TTS on-device + local LLM is `local-voice` (`Voice · Local`).
 * - STT/TTS on-device + Cloud text LLM is `hybrid-voice` (`Voice · Hybrid`).
 */
export function resolveFallbackVoiceTransport(
  llmBrain: 'cloud' | 'local'
): OrbitVoiceTransport {
  return llmBrain === 'cloud' ? 'hybrid-voice' : 'local-voice';
}

export function getVoiceTransportBadge(transport?: OrbitVoiceTransport): {
  label: string;
  shortLabel: string;
  isCloudStreaming: boolean;
  policy: 'managed' | 'local-custom';
} {
  if (transport === 'live-cloud') {
    return {
      label: 'Live · Cloud',
      shortLabel: 'Live',
      isCloudStreaming: true,
      policy: 'managed',
    };
  }
  if (transport === 'hybrid-voice') {
    return {
      label: 'Voice · Hybrid',
      shortLabel: 'Hybrid',
      isCloudStreaming: false,
      policy: 'managed',
    };
  }
  return {
    label: 'Voice · Local',
    shortLabel: 'Voice',
    isCloudStreaming: false,
    policy: 'local-custom',
  };
}

export interface SpeechSynthesisVoiceLike {
  voiceURI: string;
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

const NEURAL_VOICE_TOKENS = [
  'neural',
  'natural',
  'online',
  'wavenet',
  'studio',
  'enhanced',
  'premium',
  'siri',
  'google',
  'angelo',
  'blessica',
  'rosa',
  'andrew',
  'aria',
  'ava',
  'brian',
  'emma',
  'guy',
  'jenny',
  'christopher',
  'ryan',
];

const ROBOTIC_VOICE_TOKENS = [
  'espeak',
  'festival',
  'compact',
  'pico',
  'eloquence',
  'novelty',
  'whisper',
  'zarvox',
  'albert',
  'fred',
  'ralph',
  'kathy',
  'trinoids',
  'boing',
  'bubbles',
  'bad news',
  'good news',
  'organ',
  'robot',
];

export function isNeuralOrNaturalVoice(voice: Pick<SpeechSynthesisVoiceLike, 'name'>): boolean {
  const nameLower = voice.name.toLowerCase();
  return NEURAL_VOICE_TOKENS.some((token) => nameLower.includes(token));
}

export function isRoboticVoice(voice: Pick<SpeechSynthesisVoiceLike, 'name'>): boolean {
  const nameLower = voice.name.toLowerCase();
  return ROBOTIC_VOICE_TOKENS.some((token) => nameLower.includes(token));
}

function normalizeLangTag(lang?: string): string {
  return (lang ?? '').trim().replace(/_/g, '-').toLowerCase();
}

function getEnglishLocaleTier(lang?: string): number {
  const tag = normalizeLangTag(lang);
  if (tag === 'en-ph' || tag.startsWith('en-ph-')) return 3;
  if (tag === 'en-us' || tag.startsWith('en-us-')) return 2;
  if (tag === 'en' || tag.startsWith('en-')) return 1;
  return 0;
}

function scoreEnglishVoice(
  voice: SpeechSynthesisVoiceLike,
  preset: OrbitVoicePreset,
  preferredLocale?: string
): number {
  const tier = getEnglishLocaleTier(voice.lang);
  const nameLower = voice.name.toLowerCase();
  const langNorm = normalizeLangTag(voice.lang);

  // Strict tier separation ensures en-PH > en-US > other English > non-English
  let score = tier * 100;

  if (preferredLocale && preferredLocale !== 'auto') {
    const prefNorm = normalizeLangTag(preferredLocale);
    if (prefNorm && prefNorm !== 'en-ph' && prefNorm !== 'en-us' && langNorm === prefNorm) {
      // Only gently boost non-default explicit locale within English without overriding neural quality heavily
      score += 40;
    }
  }

  // Strongly prefer neural / natural / non-robotic voices inside the same locale tier
  if (isNeuralOrNaturalVoice(voice)) score += 35;
  if (isRoboticVoice(voice)) score -= 60;

  // Mild preset persona matching (never pushes a robotic voice over a natural one)
  for (const token of preset.preferredVoiceTokens) {
    if (nameLower.includes(token)) {
      score += 6;
      break;
    }
  }
  if (/female|samantha|victoria|karen|zira|hazel|susan|fiona/i.test(nameLower)) {
    if (preset.id !== 'neutral-clear') score -= 4;
  }

  // Prefer remote neural voices slightly over bare localService when both are English
  if (voice.localService === false && isNeuralOrNaturalVoice(voice)) score += 8;

  return score;
}

export function selectSpeechSynthesisVoice<T extends SpeechSynthesisVoiceLike>(
  voices: T[],
  preset: OrbitVoicePreset,
  options?: {
    preferredVoiceURI?: string;
    preferredLocale?: string;
  }
): T | null {
  if (!voices || voices.length === 0) return null;

  const preferredURI = options?.preferredVoiceURI?.trim();
  if (preferredURI) {
    const exactMatch = voices.find(
      (v) => v.voiceURI === preferredURI || v.name === preferredURI
    );
    if (exactMatch) return exactMatch;
  }

  const englishVoices = voices.filter((v) => getEnglishLocaleTier(v.lang) > 0);
  const pool = englishVoices.length > 0 ? englishVoices : voices;

  let bestVoice: T | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const voice of pool) {
    const score = scoreEnglishVoice(voice, preset, options?.preferredLocale);
    if (score > bestScore) {
      bestScore = score;
      bestVoice = voice;
    }
  }

  return bestVoice;
}

export function listAvailableEnglishVoices<T extends SpeechSynthesisVoiceLike>(
  voices: T[],
  preset?: OrbitVoicePreset,
  preferredLocale?: string
): T[] {
  const activePreset = preset ?? VOICE_PRESETS[0];
  const english = (voices ?? []).filter((v) => getEnglishLocaleTier(v.lang) > 0);
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const v of english) {
    const key = v.voiceURI || `${v.name}|${v.lang}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(v);
  }
  return deduped.sort((a, b) => {
    const diff =
      scoreEnglishVoice(b, activePreset, preferredLocale) -
      scoreEnglishVoice(a, activePreset, preferredLocale);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
}

export function formatVoiceOptionLabel(voice: SpeechSynthesisVoiceLike): string {
  const cleanName = voice.name
    .replace(/^Microsoft\s+/i, '')
    .replace(/\s+Online\s+\(Natural\)\s*-\s*/i, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  const tag = isNeuralOrNaturalVoice(voice) ? ' · Natural' : '';
  const langLabel = voice.lang ? voice.lang.replace(/_/g, '-') : 'en';
  return `${cleanName} (${langLabel}${tag})`;
}

/**
 * Keeps natural/neural voices smooth and undistorted (avoiding robotic pitch shifts)
 * while preserving slight warmth for traditional local voices.
 */
export function resolveEffectiveVoiceTuning(
  preset: OrbitVoicePreset,
  voice: SpeechSynthesisVoiceLike | null
): { pitch: number; rate: number } {
  if (voice && isNeuralOrNaturalVoice(voice)) {
    return {
      pitch: Math.max(0.95, Math.min(1.02, preset.pitch + 0.08)),
      rate: Math.max(0.96, Math.min(1.05, preset.rate)),
    };
  }
  return {
    pitch: Math.max(0.9, Math.min(1.05, preset.pitch)),
    rate: Math.max(0.94, Math.min(1.06, preset.rate)),
  };
}

/**
 * Resolves whether status reports should be read aloud, defaulting to the
 * user's normal Voice Mode reply-voice setting (`voice.ttsEnabled`) when unset.
 */
export function resolveReadStatusOutLoud(
  settings?: { speakStatusReports?: boolean },
  voice?: { ttsEnabled?: boolean }
): boolean {
  if (typeof settings?.speakStatusReports === 'boolean') {
    return settings.speakStatusReports;
  }
  if (typeof voice?.ttsEnabled === 'boolean') {
    return voice.ttsEnabled;
  }
  return true;
}

/**
 * Converts browser Float32 mono audio (-1..1) into base64-encoded 16-bit signed PCM (little-endian),
 * matching Gemini Live API's `audio/pcm;rate=16000` expectation.
 */
export function pcmFloat32ToBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(i * 2, Math.round(int16), true);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Decodes base64-encoded 16-bit signed PCM (little-endian) from Gemini Live (24kHz) into Float32Array.
 */
export function base64Pcm16ToFloat32(base64: string): Float32Array {
  let bytes: Uint8Array;
  if (typeof Buffer !== 'undefined') {
    bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  } else {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  }
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < sampleCount; i += 1) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 / 32768;
  }
  return out;
}

export function computeRmsLevel(samples: Float32Array): number {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return Math.max(0, Math.min(1, rms * 3.8));
}

export function formatSpokenCaption(rawText: string): string {
  return rawText
    .replace(/```[\s\S]*?```/g, '[code snippet]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Plays a subtle, futuristic two-note harmonic chime when the wake phrase activates.
 */
export function playWakeChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return;

  try {
    const ctx = new AudioCtor();
    const now = ctx.currentTime;
    const notes = [587.33, 880]; // D5 -> A5 subtle fifth interval
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.085 + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.26);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Ignore autoplay-blocked audio context
  }
}

export const DEFAULT_SILENCE_DELAY_MS = 7000;

export function formatSilenceSeconds(ms: number): string {
  const clamped = Math.min(15000, Math.max(1000, Math.round(ms)));
  const sec = clamped / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function formatGraceDelayMs(ms: number): string {
  const clamped = Math.min(3000, Math.max(250, Math.round(ms)));
  return clamped >= 1000 ? `${(clamped / 1000).toFixed(2).replace(/\.?0+$/, '')}s` : `${clamped} ms`;
}

export function formatPauseCountdownLabel(params: {
  phase: 'off' | 'standing-by' | 'listening' | 'thinking' | 'speaking';
  waitingPause: boolean;
  remainingMs: number;
  silenceDelayMs: number;
  muted?: boolean;
}): string {
  if (params.phase === 'speaking') return 'Tap to interrupt';
  if (params.muted) return 'Mic muted · Tap';
  if (params.phase === 'thinking') return 'Analyzing...';
  const configuredSec = formatSilenceSeconds(params.silenceDelayMs);
  if (params.waitingPause) {
    const remSec = Math.max(1, Math.ceil(params.remainingMs / 1000));
    return `Paused · ${remSec}s`;
  }
  return `Listening · ${configuredSec}`;
}

export const VOICE_LOCALE_OPTIONS: Array<{ value: 'en-PH' | 'en-US' | 'en-GB' | 'auto'; label: string }> = [
  { value: 'en-PH', label: 'English (Philippines) · en-PH' },
  { value: 'en-US', label: 'English (US) · en-US' },
  { value: 'en-GB', label: 'English (UK) · en-GB' },
  { value: 'auto', label: 'Device Default' },
];

/**
 * Returns an ordered SpeechRecognition locale list (defaulting to en-PH with en-US fallback).
 */
export function resolveVoiceLocaleCandidates(preferred?: string): string[] {
  const clean = (preferred ?? 'en-PH').trim();
  if (!clean || clean === 'auto') {
    const navLang =
      typeof navigator !== 'undefined' && navigator.language ? navigator.language.trim() : '';
    const candidates = [navLang || 'en-PH', 'en-US'];
    return Array.from(new Set(candidates.filter(Boolean)));
  }
  const list = [clean];
  if (clean.toLowerCase() !== 'en-us') {
    list.push('en-US');
  }
  return Array.from(new Set(list));
}

/**
 * Explicit getUserMedia audio constraints with tunable Low-Noise / Raw Mic mode
 * so soft leading syllables ("today") aren't clipped by aggressive noise suppression.
 */
export function buildAudioCaptureConstraints(rawMicMode?: boolean): MediaTrackConstraints {
  return {
    autoGainControl: true,
    noiseSuppression: !rawMicMode,
    echoCancellation: true,
  };
}
