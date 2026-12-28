import type { LowEndModePreference } from './types';

export interface DeviceTierEnv {
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
  userAgent?: string;
  usedJsHeapBytes?: number;
  jsHeapSizeLimitBytes?: number;
  hasSpeechRecognition?: boolean;
  hasLiveAudio?: boolean;
  hasBackdropFilter?: boolean;
  lowBattery?: boolean;
  saveData?: boolean;
}

export interface DeviceTierReport {
  lowEnd: boolean;
  preference: LowEndModePreference;
  reasons: string[];
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
  memoryPressureHigh: boolean;
  legacyWebView: boolean;
  hasSpeechRecognition: boolean;
  hasLiveAudio: boolean;
  hasBackdropFilter: boolean;
  lowBattery: boolean;
  saveData: boolean;
}

export interface TierBudgets {
  ocrChunkSize: number;
  ocrConcurrency: 1;
  ocrMaxDim: number;
  ocrQuality: number;
  visionMaxDim: number;
  cloudMaxDim: number;
  initialVisibleMessages: number;
  loadMoreStep: number;
  sensorPollMs: number;
  sphereNodes: number;
  ambientNodes: number;
  targetFrameMs: number;
  maxDpr: number;
  skipExtraHarmonics: boolean;
}

const LEGACY_ANDROID_UA_RE = /redmi\s*7a|pine|android\s+[1-9](?:\.|\b)|chrome\/[4-7]\d\./i;

export function detectDeviceTier(
  env: DeviceTierEnv,
  preference: LowEndModePreference = 'auto'
): DeviceTierReport {
  const reasons: string[] = [];
  const memoryGb =
    typeof env.deviceMemoryGb === 'number' && Number.isFinite(env.deviceMemoryGb)
      ? env.deviceMemoryGb
      : undefined;
  const cores =
    typeof env.hardwareConcurrency === 'number' && Number.isFinite(env.hardwareConcurrency)
      ? env.hardwareConcurrency
      : undefined;
  const ua = env.userAgent ?? '';

  const memoryPressureHigh =
    typeof env.usedJsHeapBytes === 'number' &&
    typeof env.jsHeapSizeLimitBytes === 'number' &&
    env.jsHeapSizeLimitBytes > 0 &&
    env.usedJsHeapBytes / env.jsHeapSizeLimitBytes >= 0.8;

  const legacyWebView = ua.length > 0 && LEGACY_ANDROID_UA_RE.test(ua);
  const lowBattery = Boolean(env.lowBattery);
  const saveData = Boolean(env.saveData);

  if (preference === 'on') {
    reasons.push('Manual Low-End / Legacy APK mode enabled');
  } else if (preference === 'auto') {
    if (memoryGb !== undefined && memoryGb <= 3) {
      reasons.push(`Low RAM (${memoryGb} GB)`);
    }
    if (cores !== undefined && cores <= 4) {
      reasons.push(`Limited CPU cores (${cores})`);
    }
    if (memoryPressureHigh) {
      reasons.push('High heap memory pressure');
    }
    if (legacyWebView) {
      reasons.push('Legacy Android WebView detected');
    }
    if (lowBattery) {
      reasons.push('Low battery stealth throttle');
    }
    if (saveData) {
      reasons.push('Data saver active');
    }
  }

  const lowEnd = preference === 'on' ? true : preference === 'off' ? false : reasons.length > 0;

  return {
    lowEnd,
    preference,
    reasons,
    deviceMemoryGb: memoryGb,
    hardwareConcurrency: cores,
    memoryPressureHigh,
    legacyWebView,
    hasSpeechRecognition: Boolean(env.hasSpeechRecognition),
    hasLiveAudio: Boolean(env.hasLiveAudio),
    hasBackdropFilter: env.hasBackdropFilter !== false,
    lowBattery,
    saveData,
  };
}

export function getBrowserDeviceTierEnv(options?: { lowBattery?: boolean }): DeviceTierEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      hasSpeechRecognition: false,
      hasLiveAudio: false,
      hasBackdropFilter: true,
      lowBattery: Boolean(options?.lowBattery),
      saveData: false,
    };
  }

  const navAny = navigator as unknown as {
    deviceMemory?: number;
    hardwareConcurrency?: number;
    connection?: { saveData?: boolean };
  };
  const perfAny = performance as unknown as {
    memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number };
  };
  const winAny = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
  };

  const hasSpeechRecognition = Boolean(winAny.SpeechRecognition || winAny.webkitSpeechRecognition);
  const hasLiveAudio = Boolean(
    (winAny.AudioContext || winAny.webkitAudioContext) && navigator.mediaDevices?.getUserMedia
  );
  const hasBackdropFilter =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
      ? CSS.supports('backdrop-filter', 'blur(2px)') ||
        CSS.supports('-webkit-backdrop-filter', 'blur(2px)')
      : false;

  return {
    deviceMemoryGb: navAny.deviceMemory,
    hardwareConcurrency: navAny.hardwareConcurrency,
    userAgent: navigator.userAgent || '',
    usedJsHeapBytes: perfAny?.memory?.usedJSHeapSize,
    jsHeapSizeLimitBytes: perfAny?.memory?.jsHeapSizeLimit,
    hasSpeechRecognition,
    hasLiveAudio,
    hasBackdropFilter,
    lowBattery: Boolean(options?.lowBattery),
    saveData: Boolean(navAny.connection?.saveData),
  };
}

export function getTierBudgets(lowEnd: boolean, options?: { lowBattery?: boolean }): TierBudgets {
  const stealth = lowEnd || Boolean(options?.lowBattery);
  if (stealth) {
    return {
      ocrChunkSize: 2,
      ocrConcurrency: 1,
      ocrMaxDim: 960,
      ocrQuality: 0.74,
      visionMaxDim: 512,
      cloudMaxDim: 768,
      initialVisibleMessages: 20,
      loadMoreStep: 15,
      sensorPollMs: 120000,
      sphereNodes: 16,
      ambientNodes: 5,
      targetFrameMs: options?.lowBattery ? 125 : 85,
      maxDpr: 1,
      skipExtraHarmonics: true,
    };
  }
  return {
    ocrChunkSize: 4,
    ocrConcurrency: 1,
    ocrMaxDim: 1280,
    ocrQuality: 0.82,
    visionMaxDim: 640,
    cloudMaxDim: 960,
    initialVisibleMessages: 60,
    loadMoreStep: 40,
    sensorPollMs: 30000,
    sphereNodes: 52,
    ambientNodes: 22,
    targetFrameMs: 33,
    maxDpr: 1.5,
    skipExtraHarmonics: false,
  };
}

export type AppRuntimeKind = 'apk-webview' | 'app-webview';

export interface AppRuntimeEnv {
  userAgent?: string;
  hasAndroidBridge?: boolean;
  hasCapacitorNative?: boolean;
  lowEnd?: boolean;
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
}

export interface AppRuntimeReport {
  kind: AppRuntimeKind;
  tag: 'APK / Native Wrapper' | 'App / WebView';
  shortTag: 'APK App' | 'App / WebView';
  storageLabel: 'On-device storage';
  capabilityHint: string;
  fallbackNote: string | null;
}

const ANDROID_WEBVIEW_RE = /;\s*wv\)|capacitor|cordova|crosswalk/i;

export function detectAppRuntime(env: AppRuntimeEnv): AppRuntimeReport {
  const ua = env.userAgent ?? '';
  const isNativeApk =
    Boolean(env.hasAndroidBridge) ||
    Boolean(env.hasCapacitorNative) ||
    ANDROID_WEBVIEW_RE.test(ua);

  const kind: AppRuntimeKind = isNativeApk ? 'apk-webview' : 'app-webview';
  const tag = isNativeApk ? 'APK / Native Wrapper' : 'App / WebView';
  const shortTag = isNativeApk ? 'APK App' : 'App / WebView';

  const hasHeavierHeadroom =
    !env.lowEnd &&
    ((typeof env.deviceMemoryGb === 'number' && env.deviceMemoryGb >= 6) ||
      (typeof env.hardwareConcurrency === 'number' && env.hardwareConcurrency >= 6));

  let capabilityHint: string;
  if (env.lowEnd) {
    capabilityHint = isNativeApk
      ? 'Foreground-light mode active (Redmi 7A / low-RAM safe).'
      : 'Foreground-light mode active (battery & low-RAM safe).';
  } else if (hasHeavierHeadroom) {
    capabilityHint = isNativeApk
      ? 'APK runtime with extra headroom for heavier on-device tasks.'
      : 'App / WebView with extra headroom for heavier devices.';
  } else {
    capabilityHint = isNativeApk
      ? 'APK foreground mode active (scales cleanly on stronger devices).'
      : 'Foreground mode active (scales cleanly on stronger devices).';
  }

  const fallbackNote = isNativeApk
    ? null
    : 'Running in App / WebView without native APK bridge; foreground-only device signals and opt-in phone/system voice apply (no route escalation).';

  return {
    kind,
    tag,
    shortTag,
    storageLabel: 'On-device storage',
    capabilityHint,
    fallbackNote,
  };
}

export function getAppRuntimeEnv(tier?: Pick<DeviceTierReport, 'lowEnd' | 'deviceMemoryGb' | 'hardwareConcurrency'>): AppRuntimeEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      hasAndroidBridge: false,
      hasCapacitorNative: false,
      lowEnd: tier?.lowEnd,
      deviceMemoryGb: tier?.deviceMemoryGb,
      hardwareConcurrency: tier?.hardwareConcurrency,
    };
  }
  const winAny = window as unknown as {
    OrbitAndroid?: unknown;
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  return {
    userAgent: navigator.userAgent || '',
    hasAndroidBridge: Boolean(winAny.OrbitAndroid),
    hasCapacitorNative: Boolean(winAny.Capacitor?.isNativePlatform?.()),
    lowEnd: tier?.lowEnd,
    deviceMemoryGb: tier?.deviceMemoryGb,
    hardwareConcurrency: tier?.hardwareConcurrency,
  };
}

