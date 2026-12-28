import type {
  LocalRuntimeConfig,
  OrbitBrainTarget,
  OrbitDeviceProfileId,
  OrbitEndpointPolicy,
  OrbitRouteMode,
  OrbitSpeedMode,
  RouteLockMode,
} from './types';

export interface RoutePlan {
  primary: OrbitBrainTarget;
  policy: OrbitEndpointPolicy;
  fallback: OrbitBrainTarget | null;
  fallbackPolicy: OrbitEndpointPolicy | null;
  thinkingLevel: 'minimal' | 'low' | 'medium';
  reason: string;
}

/**
 * Returns the real backend policy tier bound to a target brain:
 * - Cloud Gemini always runs under provider-managed safety (`managed`).
 * - Local / LAN-VPN servers reflect whatever model & policy is hosted locally (`local-custom`).
 */
export function getEndpointPolicy(brain: OrbitBrainTarget): OrbitEndpointPolicy {
  return brain === 'cloud' ? 'managed' : 'local-custom';
}

export function getPolicyShortLabel(policy?: OrbitEndpointPolicy): string {
  return policy === 'managed' ? 'Managed' : 'Local Custom';
}

export function getShellStatusBadge(params: {
  isOnline: boolean;
  routeMode: OrbitRouteMode;
  cloudBoostEnabled: boolean;
  routeLock?: RouteLockMode;
}): { label: string; shortLabel: string; policy: OrbitEndpointPolicy; isWarn: boolean } {
  const plan = resolveRoutePlan(params.routeMode, 'fast', false, {
    isOnline: params.isOnline,
    cloudBoostEnabled: params.cloudBoostEnabled,
    routeLock: params.routeLock,
  });

  if (params.routeLock === 'queue-offline' && !params.isOnline) {
    return {
      label: 'Offline · Queued',
      shortLabel: 'Queued',
      policy: 'local-custom',
      isWarn: true,
    };
  }

  if (params.routeLock === 'cloud-only' && !params.isOnline) {
    return {
      label: 'Cloud Locked · Offline',
      shortLabel: 'Blocked',
      policy: 'managed',
      isWarn: true,
    };
  }

  if (params.routeLock === 'local-only') {
    return {
      label: 'Local · Locked',
      shortLabel: 'Local Lock',
      policy: 'local-custom',
      isWarn: true,
    };
  }

  if (plan.primary === 'cloud') {
    return {
      label: params.routeLock === 'cloud-only' ? 'Cloud · Locked' : 'Online · Managed',
      shortLabel: params.routeLock === 'cloud-only' ? 'Cloud Lock' : 'Managed',
      policy: 'managed',
      isWarn: false,
    };
  }

  return {
    label: params.isOnline ? 'Local · Custom' : 'Offline · Local Custom',
    shortLabel: params.isOnline ? 'Local' : 'Offline',
    policy: 'local-custom',
    isWarn: !params.isOnline || params.routeMode === 'offline-first',
  };
}

/**
 * Calm, phase-aware cycling verbs displayed while waiting for the first response token.
 */
export function getCyclingStatusVerbs(params: {
  phase?: 'routing' | 'ocr' | 'streaming' | 'fallback' | 'done' | 'error';
  target?: OrbitBrainTarget;
}): string[] {
  if (params.phase === 'ocr') {
    return ['Scanning', 'Extracting text', 'Cross-checking', 'Analyzing'];
  }
  if (params.phase === 'fallback') {
    return ['Switching route', 'Evaluating', 'Reconnecting', 'Drafting response'];
  }
  return ['Analyzing', 'Evaluating', 'Synthesizing', 'Cross-checking', 'Drafting response'];
}

export interface DeviceProfilePreset {
  id: Exclude<OrbitDeviceProfileId, 'custom'>;
  name: string;
  hardware: string;
  targetRam: string;
  quantLabel: string;
  modelAlias: string;
  modelPath: string;
  gpuLayers: number;
  ctxSize: number;
  batchSize: number;
  threads: number;
  maxTokens: number;
  temperature: number;
}

export const DEVICE_PROFILE_PRESETS: DeviceProfilePreset[] = [
  {
    id: 'vivo-y19',
    name: 'Compact Mobile (Thermal-Safe)',
    hardware: 'Low-RAM mobile · Battery-first',
    targetRam: '~1.1 GB peak',
    quantLabel: '1.5B INT4 / Q4_K_S',
    modelAlias: 'qwen2.5-1.5b-q4ks',
    modelPath: '/storage/emulated/0/ORBIT/models/qwen2.5-1.5b-instruct-q4_k_s.gguf',
    gpuLayers: 0,
    ctxSize: 1024,
    batchSize: 64,
    threads: 4,
    maxTokens: 256,
    temperature: 0.2,
  },
  {
    id: 'poco-x7-pro',
    name: 'Standard Mobile (Balanced)',
    hardware: 'Mid/high-RAM mobile · Offline daily',
    targetRam: '~2.2 GB peak',
    quantLabel: '3B GGUF Q4_K_M',
    modelAlias: 'qwen2.5-3b-q4km',
    modelPath: '/storage/emulated/0/ORBIT/models/qwen2.5-3b-instruct-q4_k_m.gguf',
    gpuLayers: 0,
    ctxSize: 2048,
    batchSize: 128,
    threads: 6,
    maxTokens: 384,
    temperature: 0.2,
  },
  {
    id: 'acer-7520u',
    name: 'Gemma-4 E2B CPU-Safe (9931)',
    hardware: 'CPU-only · Vulkan off · Single-slot (-np 1)',
    targetRam: '~2.8 GB peak',
    quantLabel: 'Gemma-4 E2B Q4_K_M',
    modelAlias: 'unsloth/gemma-4-E2B-it-GGUF',
    modelPath: './models/gemma-4-E2B-it-Q4_K_M.gguf',
    gpuLayers: 0,
    ctxSize: 2048,
    batchSize: 128,
    threads: 4,
    maxTokens: 512,
    temperature: 0.2,
  },
];

export function applyDevicePreset(
  current: LocalRuntimeConfig,
  presetId: Exclude<OrbitDeviceProfileId, 'custom'>
): LocalRuntimeConfig {
  const preset = DEVICE_PROFILE_PRESETS.find((item) => item.id === presetId);
  if (!preset) return current;
  return {
    ...current,
    profileId: preset.id,
    modelAlias: preset.modelAlias,
    modelPath: preset.modelPath,
    quantLabel: preset.quantLabel,
    gpuLayers: preset.gpuLayers,
    ctxSize: preset.ctxSize,
    batchSize: preset.batchSize,
    threads: preset.threads,
    maxTokens: preset.maxTokens,
    temperature: preset.temperature,
  };
}

export interface LocalEndpointPreset {
  id: string;
  label: string;
  url: string;
}

export const LOCAL_ENDPOINT_PRESETS: LocalEndpointPreset[] = [
  { id: 'llama-cpp-9931', label: 'Gemma-4 (9931)', url: 'http://127.0.0.1:9931' },
  { id: 'llama-cpp', label: 'llama.cpp (8080)', url: 'http://127.0.0.1:8080' },
  { id: 'lm-studio', label: 'LM Studio (1234/v1)', url: 'http://127.0.0.1:1234/v1' },
];

/**
 * Keeps route mode and Cloud Boost flag mutually consistent so the header
 * and composer never contradict each other.
 */
export function reconcileRouteAndBoost(
  route: OrbitRouteMode,
  cloudBoostEnabled: boolean,
  changed: 'route' | 'boost'
): { route: OrbitRouteMode; cloudBoostEnabled: boolean } {
  if (changed === 'route') {
    if (route === 'auto' || route === 'cloud') {
      return { route, cloudBoostEnabled: true };
    }
    if (route === 'local') {
      return { route, cloudBoostEnabled: false };
    }
    return { route, cloudBoostEnabled };
  }

  // User toggled Cloud Boost directly
  if (!cloudBoostEnabled && (route === 'auto' || route === 'cloud')) {
    return { route: 'offline-first', cloudBoostEnabled: false };
  }
  return { route, cloudBoostEnabled };
}

/**
 * Computes primary brain, fallback target, and thinking depth from route preference,
 * real connectivity status, and explicit Cloud Boost opt-in.
 */
export function resolveRoutePlan(
  mode: OrbitRouteMode,
  speedMode: OrbitSpeedMode,
  allowFallback: boolean,
  options?: { isOnline?: boolean; cloudBoostEnabled?: boolean; routeLock?: RouteLockMode }
): RoutePlan {
  const isOnline = options?.isOnline ?? true;
  const cloudBoostEnabled = options?.cloudBoostEnabled ?? true;
  const routeLock = options?.routeLock;
  const thinkingLevel: 'minimal' | 'low' | 'medium' =
    speedMode === 'fast' ? 'minimal' : 'low';

  // Strict privacy-ceiling route locks take precedence cleanly
  if (routeLock === 'local-only') {
    return {
      primary: 'local',
      policy: 'local-custom',
      fallback: null,
      fallbackPolicy: null,
      thinkingLevel,
      reason: 'Local · Custom (Locked by Privacy Ceiling)',
    };
  }

  if (routeLock === 'cloud-only') {
    return {
      primary: 'cloud',
      policy: 'managed',
      fallback: null,
      fallbackPolicy: null,
      thinkingLevel: speedMode === 'fast' ? 'low' : 'medium',
      reason: isOnline
        ? 'Cloud · Managed (Locked)'
        : 'Cloud · Managed (Locked — currently offline)',
    };
  }

  if (mode === 'local') {
    return {
      primary: 'local',
      policy: 'local-custom',
      fallback: null,
      fallbackPolicy: null,
      thinkingLevel,
      reason: 'Using your on-device local runtime (local-custom).',
    };
  }

  if (mode === 'offline-first') {
    const canBoost = isOnline && cloudBoostEnabled;
    if (canBoost) {
      return {
        primary: 'cloud',
        policy: 'managed',
        fallback: allowFallback ? 'local' : null,
        fallbackPolicy: allowFallback ? 'local-custom' : null,
        thinkingLevel: speedMode === 'fast' ? 'low' : 'medium',
        reason: 'Cloud · Managed (Offline-First boost active)',
      };
    }
    return {
      primary: 'local',
      policy: 'local-custom',
      fallback: null,
      fallbackPolicy: null,
      thinkingLevel: 'minimal',
      reason: isOnline
        ? 'Local · Custom (Cloud Boost off)'
        : 'Local · Custom (Offline)',
    };
  }

  if (mode === 'cloud') {
    if (!isOnline) {
      return {
        primary: 'local',
        policy: 'local-custom',
        fallback: null,
        fallbackPolicy: null,
        thinkingLevel: 'minimal',
        reason: 'Local · Custom (No internet connection)',
      };
    }
    return {
      primary: 'cloud',
      policy: 'managed',
      fallback: allowFallback ? 'local' : null,
      fallbackPolicy: allowFallback ? 'local-custom' : null,
      thinkingLevel: speedMode === 'fast' ? 'low' : 'medium',
      reason: 'Cloud · Managed',
    };
  }

  // 'auto': route straight to Cloud when online + Cloud Boost enabled; otherwise on-device local
  if (!isOnline || !cloudBoostEnabled) {
    return {
      primary: 'local',
      policy: 'local-custom',
      fallback: null,
      fallbackPolicy: null,
      thinkingLevel: 'minimal',
      reason: !isOnline
        ? 'Local · Custom (Offline)'
        : 'Local · Custom (Cloud Boost off)',
    };
  }

  return {
    primary: 'cloud',
    policy: 'managed',
    fallback: allowFallback ? 'local' : null,
    fallbackPolicy: allowFallback ? 'local-custom' : null,
    thinkingLevel: speedMode === 'fast' ? 'low' : 'medium',
    reason: 'Cloud · Managed',
  };
}

/**
 * Classifies local runtime errors into short, plain-English messages
 * with actionable 1-tap recovery hints — never raw JSON dumps.
 */
export function classifyLocalRuntimeError(
  message: string,
  httpStatus?: number,
  endpointUrl?: string
): {
  code: string;
  userMessage: string;
  nextStep: string;
  recoveryAction: 'new_chat' | 'resize_image' | 'retry' | 'open_router';
} {
  const lower = message.toLowerCase();
  const hostHint = endpointUrl ? ` at ${normalizeBaseUrl(endpointUrl)}` : '';

  if (
    lower.includes('exceed_context_size') ||
    lower.includes('context size') ||
    lower.includes('context length') ||
    lower.includes('too many tokens') ||
    lower.includes('n_ctx')
  ) {
    return {
      code: 'CONTEXT_OVERFLOW',
      userMessage: 'This chat has grown too long for your local model memory.',
      nextStep: 'Start a fresh chat to keep responses fast and crisp.',
      recoveryAction: 'new_chat',
    };
  }

  if (
    httpStatus === 413 ||
    lower.includes('payload too large') ||
    lower.includes('image too large') ||
    lower.includes('entity too large')
  ) {
    return {
      code: 'IMAGE_TOO_LARGE',
      userMessage: 'That image is too large to process right now.',
      nextStep: 'Resize the image down so it sends quickly.',
      recoveryAction: 'resize_image',
    };
  }

  if (
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('cuda_error_out_of_memory') ||
    lower.includes('failed to allocate') ||
    lower.includes('kv cache') ||
    lower.includes('bad_alloc')
  ) {
    return {
      code: 'LOCAL_OOM',
      userMessage: 'Your local model ran out of memory on this device.',
      nextStep: 'Start a new chat or switch to the Compact Mobile preset in Router.',
      recoveryAction: 'open_router',
    };
  }

  if (
    httpStatus === 404 ||
    lower.includes('no such file') ||
    lower.includes('file not found') ||
    lower.includes('model not found') ||
    lower.includes('failed to load model') ||
    lower.includes('enoent')
  ) {
    return {
      code: 'LOCAL_MODEL_MISSING',
      userMessage: `No model is loaded${hostHint}.`,
      nextStep: 'Check the model path and server URL in Router, then retry.',
      recoveryAction: 'open_router',
    };
  }

  if (
    httpStatus === 400 ||
    lower.includes('protocol predict request') ||
    lower.includes('invalid_argument')
  ) {
    return {
      code: 'LOCAL_REQUEST_ERROR',
      userMessage: 'The local model could not accept this request size or format.',
      nextStep: 'Start a new chat or switch endpoint settings in Router.',
      recoveryAction: 'new_chat',
    };
  }

  if (
    (httpStatus !== undefined && httpStatus >= 500) ||
    lower.includes('sigsegv') ||
    lower.includes('segfault') ||
    lower.includes('connection reset') ||
    lower.includes('econnreset') ||
    lower.includes('crashed')
  ) {
    return {
      code: 'LOCAL_CRASH',
      userMessage: 'The local model server stopped responding.',
      nextStep: 'Restart your local server with CPU-safe settings or retry.',
      recoveryAction: 'retry',
    };
  }

  return {
    code: 'LOCAL_UNREACHABLE',
    userMessage: `Local LLM server${hostHint} is unreachable.`,
    nextStep: 'Start your local server (127.0.0.1:9931), switch to Cloud when online, or queue for later.',
    recoveryAction: 'open_router',
  };
}

/**
 * Joins a configurable base URL with an OpenAI-compatible API endpoint
 * without duplicating `/v1` (supports both `http://127.0.0.1:8080` and `http://127.0.0.1:1234/v1`).
 */
export function buildLocalApiUrl(rawBaseUrl: string, endpoint: 'chat/completions' | 'models'): string {
  const base = normalizeBaseUrl(rawBaseUrl);
  const cleanEndpoint = endpoint.replace(/^\/+/, '');
  if (/\/v1$/i.test(base)) {
    return `${base}/${cleanEndpoint}`;
  }
  return `${base}/v1/${cleanEndpoint}`;
}

/**
 * Validates that a local runtime URL only targets loopback or private LAN addresses
 * (preventing SSRF or accidental cloud metadata probes).
 */
export function isSafeLocalEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return true;
    }
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^26\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Returns true only when local vision is explicitly enabled AND paired with a matched mmproj projector.
 */
export function isLocalVisionReady(local: LocalRuntimeConfig): boolean {
  return Boolean(local.visionEnabled && local.visionModelMatched && local.mmprojPath?.trim());
}

/**
 * Generates a CPU-safe llama-server command tuned for 8 GB shared RAM laptops and Android local runners.
 * Appends --mmproj only when a matched vision projector is configured.
 */
export function buildLlamaServerCommand(config: LocalRuntimeConfig): string {
  let port = '9931';
  let host = '127.0.0.1';
  try {
    const parsed = new URL(config.endpointUrl);
    host = parsed.hostname || '127.0.0.1';
    port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  } catch {
    // Keep safe defaults
  }

  const binary = config.profileId === 'acer-7520u' ? 'llama-server.exe' : './llama-server';
  const cpuOnly = config.gpuLayers === 0 && config.disableVulkan !== false;
  const visionReady = isLocalVisionReady(config);

  const envPrefix = cpuOnly ? 'GGML_VK_VISIBLE_DEVICES="" VK_ICD_FILENAMES="none" ' : '';

  const args = [
    binary,
    `-m "${config.modelPath}"`,
    ...(visionReady ? [`--mmproj "${config.mmprojPath.trim()}"`] : []),
    ...(visionReady && (config.noMmprojOffload !== false || config.gpuLayers === 0)
      ? ['--no-mmproj-offload']
      : []),
    `--alias ${config.modelAlias}`,
    `--host ${host}`,
    `--port ${port}`,
    ...(config.singleSlot !== false ? ['-np 1'] : []),
    `-ngl ${config.gpuLayers}`,
    `-c ${config.ctxSize}`,
    `-b ${config.batchSize}`,
    `-t ${config.threads}`,
    `-n ${config.maxTokens}`,
    '--no-mmap',
    '--temp',
    String(config.temperature),
  ];

  return `${envPrefix}${args.join(' ')}`;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Something went wrong.';
}
