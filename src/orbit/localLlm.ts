import type { OrbitFriendlyError } from './types';

export const DEFAULT_LOCAL_LLM_ENDPOINT = 'http://127.0.0.1:9931';
export const DEFAULT_LOCAL_MODEL_ID = 'unsloth/gemma-4-E2B-it-GGUF';
export const DEFAULT_LOCAL_MMPROJ_PATH = './models/mmproj-BF16.gguf';
export const DEFAULT_LOCAL_CTX_SIZE = 2048;

/**
 * Gemma-4 E2B thinking models consume tokens on `reasoning_content` before emitting
 * `choices[0].message.content`, so local max_tokens should stay >= 256 and default
 * to 1024 for non-commute surfaces when ctxSize allows.
 */
export const MIN_LOCAL_REASONING_TOKENS = 256;
export const RECOMMENDED_LOCAL_MAX_TOKENS = 1024;
export const COMMUTE_MAX_TOKENS = 384;

export function resolveLocalMaxTokens(params: {
  requestedMaxTokens?: number;
  localMaxTokens?: number;
  ctxSize?: number;
  surface?: 'pc' | 'phone' | 'commute';
}): number {
  const ctxSize =
    typeof params.ctxSize === 'number' && Number.isFinite(params.ctxSize) && params.ctxSize > 0
      ? params.ctxSize
      : DEFAULT_LOCAL_CTX_SIZE;

  const capRatio = params.surface === 'commute' ? 0.35 : 0.6;
  const ctxCap = Math.max(MIN_LOCAL_REASONING_TOKENS, Math.floor(ctxSize * capRatio));

  const preferred =
    typeof params.requestedMaxTokens === 'number' &&
    Number.isFinite(params.requestedMaxTokens) &&
    params.requestedMaxTokens > 0
      ? params.requestedMaxTokens
      : typeof params.localMaxTokens === 'number' &&
          Number.isFinite(params.localMaxTokens) &&
          params.localMaxTokens > 0
        ? params.localMaxTokens
        : RECOMMENDED_LOCAL_MAX_TOKENS;

  const baseTarget =
    params.surface === 'commute'
      ? Math.max(MIN_LOCAL_REASONING_TOKENS, Math.min(preferred, COMMUTE_MAX_TOKENS))
      : Math.max(MIN_LOCAL_REASONING_TOKENS, preferred);

  return Math.min(baseTarget, ctxCap);
}

export interface LocalChoiceExtraction {
  content: string;
  reasoningContent: string;
  finishReason: string | null;
}

/**
 * Extracts `choices[0].message.content` (or streaming delta) as primary reply and keeps
 * `choices[0].message.reasoning_content` strictly separated as internal thinking.
 */
export function extractLocalOpenAiChoice(payload: unknown): LocalChoiceExtraction {
  if (!payload || typeof payload !== 'object') {
    return { content: '', reasoningContent: '', finishReason: null };
  }

  const parsed = payload as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: unknown; reasoning_content?: unknown };
      delta?: { content?: unknown; reasoning_content?: unknown };
    }>;
  };

  const first = parsed.choices?.[0];
  if (!first) {
    return { content: '', reasoningContent: '', finishReason: null };
  }

  const readText = (val: unknown): string => {
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) {
      return val
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && 'text' in part) {
            return String((part as { text?: unknown }).text ?? '');
          }
          return '';
        })
        .join('');
    }
    return '';
  };

  const content = readText(first.delta?.content) || readText(first.message?.content);
  const reasoningContent =
    readText(first.delta?.reasoning_content) || readText(first.message?.reasoning_content);

  const finishReason =
    typeof first.finish_reason === 'string' && first.finish_reason.trim()
      ? first.finish_reason.trim()
      : null;

  return { content, reasoningContent, finishReason };
}

export interface ParsedLocalSseStreamResult {
  content: string;
  reasoningContent: string;
  finishReason: string | null;
}

export interface LocalCompletionEvaluation {
  ok: boolean;
  truncated?: boolean;
  errorCode?: string;
  errorKind?: OrbitFriendlyError['kind'];
  errorMessage?: string;
  nextStep?: string;
  recoveryAction?: OrbitFriendlyError['recoveryAction'];
}

/**
 * Evaluates whether a local response completed cleanly, was truncated mid-output,
 * or hit `finish_reason === "length"` with empty visible `content`.
 */
export function evaluateLocalCompletion(params: {
  content: string;
  reasoningContent?: string;
  finishReason?: string | null;
  maxTokensSent: number;
  technicalWords?: boolean;
}): LocalCompletionEvaluation {
  const hasVisibleContent = params.content.trim().length > 0;
  const hitLengthLimit = params.finishReason === 'length';

  if (hasVisibleContent) {
    return {
      ok: true,
      truncated: hitLengthLimit,
    };
  }

  if (hitLengthLimit) {
    const technical = Boolean(params.technicalWords);
    return {
      ok: false,
      truncated: true,
      errorCode: 'LOCAL_REASONING_TRUNCATED',
      errorKind: 'context',
      errorMessage: technical
        ? `Local model stopped with finish_reason="length" (${params.maxTokensSent} max_tokens) before producing visible content.`
        : 'The local AI used all of its thinking space before writing a reply.',
      nextStep: technical
        ? 'Tap Retry to bump max_tokens (1024-2048+), shorten the prompt, or switch to Cloud / Queue.'
        : 'Tap Retry to give it more room, shorten your question, or use Cloud / Queue for later.',
      recoveryAction: 'retry',
    };
  }

  return {
    ok: false,
    truncated: false,
    errorCode: 'EMPTY_RESPONSE',
    errorKind: 'server',
    errorMessage: 'The local AI server returned an empty reply.',
    nextStep: 'Tap Retry, switch to Cloud, or queue this message for later.',
    recoveryAction: 'retry',
  };
}

export interface SandboxRuntimeEnv {
  hostname?: string;
  protocol?: string;
  hasNativeBridge?: boolean;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function isPrivateOrLocalOriginHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (!h || isLoopbackHost(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h.endsWith('.local')) return true;
  return false;
}

/**
 * Returns true only when O.R.B.I.T. is running inside a hosted web sandbox (such as Google AI Studio preview)
 * and the requested local endpoint points to loopback (`127.0.0.1` / `localhost`).
 */
export function detectHostedSandboxLoopbackBlock(
  endpointUrl: string,
  runtimeEnv?: SandboxRuntimeEnv
): { blocked: boolean; reason?: string } {
  let targetHost = '';
  try {
    targetHost = new URL(endpointUrl.trim()).hostname.toLowerCase();
  } catch {
    return { blocked: false };
  }
  if (!isLoopbackHost(targetHost)) {
    return { blocked: false };
  }

  let currentHost = runtimeEnv?.hostname?.toLowerCase();
  let currentProto = runtimeEnv?.protocol?.toLowerCase();
  let hasNativeBridge = runtimeEnv?.hasNativeBridge;

  if (runtimeEnv === undefined) {
    if (typeof window === 'undefined' || !window.location) {
      return { blocked: false };
    }
    const g = globalThis as unknown as {
      OrbitAndroidBridge?: unknown;
      OrbitAndroid?: unknown;
      Capacitor?: { isNativePlatform?: () => boolean };
    };
    currentHost = window.location.hostname?.toLowerCase() ?? '';
    currentProto = window.location.protocol?.toLowerCase() ?? '';
    hasNativeBridge = Boolean(
      g.OrbitAndroidBridge || g.OrbitAndroid || g.Capacitor?.isNativePlatform?.()
    );
  }

  if (hasNativeBridge) return { blocked: false };
  if (currentProto === 'file:' || currentProto === 'capacitor:') return { blocked: false };
  if (!currentHost || isPrivateOrLocalOriginHost(currentHost)) return { blocked: false };

  return {
    blocked: true,
    reason: `O.R.B.I.T. is running in a hosted web sandbox (${currentHost}), so your device's ${endpointUrl} cannot be reached from here.`,
  };
}

/**
 * Ensures audio/STT/TTS features never hit llama-server's experimental audio route.
 */
export function isForbiddenLocalAudioPath(url: string): boolean {
  return /\/v1\/audio\//i.test(url);
}

/**
 * Strict FIFO single-slot (`-np 1`) async queue for local OpenAI-compatible inference.
 * Ensures only one local LLM request runs at a time and respects AbortSignal while queued.
 */
class LocalSingleSlotQueue {
  private active = false;
  private waiters: Array<() => void> = [];

  getQueueDepth(): number {
    return this.waiters.length + (this.active ? 1 : 0);
  }

  async run<T>(
    enabled: boolean,
    task: () => Promise<T>,
    options?: {
      signal?: AbortSignal;
      onQueued?: (aheadCount: number) => void;
    }
  ): Promise<{ value: T; queueWaitMs: number }> {
    if (!enabled) {
      const value = await task();
      return { value, queueWaitMs: 0 };
    }

    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const waitStart = Date.now();
    if (this.active) {
      const ahead = this.waiters.length + 1;
      options?.onQueued?.(ahead);
      await new Promise<void>((resolve, reject) => {
        const entry = () => {
          options?.signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.waiters.indexOf(entry);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        options?.signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(entry);
      });
    }

    this.active = true;
    const queueWaitMs = Date.now() - waitStart;
    try {
      const value = await task();
      return { value, queueWaitMs };
    } finally {
      this.active = false;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export const localSingleSlotQueue = new LocalSingleSlotQueue();