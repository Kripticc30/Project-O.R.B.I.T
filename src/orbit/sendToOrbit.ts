import type {
  CloudHealthResponse,
  LocalProbeResponse,
  OrbitBrainTarget,
  OrbitContext,
  OrbitEndpointPolicy,
  OrbitErrorKind,
  OrbitExecutionMode,
  OrbitOcrResult,
  OrbitResult,
} from './types';
import {
  buildSystemInstruction,
  estimateBatchTokenPressure,
  trimHistoryToContextBudget,
  truncateOversizedPrompt,
} from './context';
import { normalizeAttachmentList, prepareBatchImages } from './image';
import {
  formatBatchOcrPrompt,
  getAndroidBridge,
  runBatchOnDeviceOcr,
  runOnDeviceOcr,
  selectOfflineImagePipeline,
} from './ocr';
import {
  buildLocalApiUrl,
  classifyLocalRuntimeError,
  describeError,
  getEndpointPolicy,
  isSafeLocalEndpoint,
  normalizeBaseUrl,
  resolveRoutePlan,
} from './router';
import {
  detectPromptInjection,
  inspectOutboundPayloadForExfiltration,
  looksLikePastedLogOrExternalSnippet,
  sanitizeResponseForExfiltration,
  verifyEndpointPin,
  verifyRouteIntegrity,
  wrapUntrustedContext,
} from './security';
import {
  buildTaskFallbackChain,
  classifyTaskIntent,
  evaluatePrivacyGate,
  formatTaskRouteBadge,
  shouldFallbackOnError,
} from './taskRouter';
import {
  buildDeepCheckFinalPrompt,
  buildDeepCheckPlanPrompt,
  buildMultilingualSystemRule,
  extractSnippetGroundingNote,
  resolveReplyLanguage,
  shouldRunDeepCheck,
  shouldShowBestEffortTranslationBadge,
} from './promptPipeline';
import {
  loadCachedStatusSummary,
  loadOfflineChecklist,
  runLiteOfflineButler,
  saveOfflineChecklist,
} from './liteOffline';
import {
  detectHostedSandboxLoopbackBlock,
  evaluateLocalCompletion,
  extractLocalOpenAiChoice,
  isForbiddenLocalAudioPath,
  localSingleSlotQueue,
  resolveLocalMaxTokens,
} from './localLlm';

interface AttemptOutcome {
  ok: boolean;
  text: string;
  model: string;
  executionMode: OrbitExecutionMode;
  latencyMs: number;
  thinkingLevel?: string;
  reasoningContent?: string;
  finishReason?: string;
  localQueueWaitMs?: number;
  sandboxLocalBlocked?: boolean;
  ocrEngine?: OrbitOcrResult['engine'];
  ocrText?: string;
  trimmedTurns?: number;
  imageOptimized?: boolean;
  batchCount?: number;
  contextWarning?: string;
  errorCode?: string;
  errorKind?: OrbitErrorKind;
  httpStatus?: number;
  diagnostic?: string;
  errorMessage?: string;
  nextStep?: string;
  recoveryAction?:
    | 'new_chat'
    | 'trim_history'
    | 'resize_image'
    | 'retry'
    | 'switch_to_cloud'
    | 'queue_offline'
    | 'open_router';
}

export function formatRouteLabel(
  brain: OrbitBrainTarget,
  policy?: OrbitEndpointPolicy
): string {
  const effectivePolicy = policy ?? getEndpointPolicy(brain);
  if (brain === 'cloud') {
    return effectivePolicy === 'managed' ? 'Cloud · Managed' : 'Cloud · Custom';
  }
  return 'Local · Custom';
}

export function buildDiagnosticLine(params: {
  httpStatus?: number;
  code: string;
  kind?: OrbitErrorKind;
  routeLabel: string;
}): string {
  const parts: string[] = [];
  if (typeof params.httpStatus === 'number' && Number.isFinite(params.httpStatus)) {
    parts.push(`HTTP ${params.httpStatus}`);
  } else if (params.code) {
    parts.push(params.code);
  }
  if (params.kind) {
    parts.push(params.kind);
  }
  parts.push(params.routeLabel);
  return parts.join(' · ');
}

function isTransportFailure(
  kind: OrbitErrorKind | undefined,
  code: string | undefined,
  isOnline: boolean
): boolean {
  if (!isOnline) return true;
  if (kind === 'network' || kind === 'timeout') return true;
  return (
    code === 'CLOUD_NETWORK_ERROR' ||
    code === 'CLOUD_TIMEOUT' ||
    code === 'LOCAL_UNREACHABLE' ||
    code === 'LOCAL_TIMEOUT' ||
    code === 'LOCAL_SANDBOX_UNREACHABLE' ||
    code === 'OFFLINE_NO_LOCAL'
  );
}

function createCombinedAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(2000, timeoutMs));

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export function mapCloudErrorToPlainEnglish(
  code: string,
  rawMsg: string,
  status?: number,
  options?: { isOnline?: boolean; isHtmlResponse?: boolean; isCors?: boolean }
): {
  code: string;
  kind: OrbitErrorKind;
  httpStatus?: number;
  routeLabel: string;
  diagnostic: string;
  message: string;
  nextStep: string;
  recoveryAction: 'new_chat' | 'trim_history' | 'resize_image' | 'retry' | 'open_router';
} {
  const lower = rawMsg.toLowerCase();
  const routeLabel = 'Cloud · Managed';
  const wrap = (res: {
    code: string;
    kind: OrbitErrorKind;
    httpStatus?: number;
    message: string;
    nextStep: string;
    recoveryAction: 'new_chat' | 'trim_history' | 'resize_image' | 'retry' | 'open_router';
  }) => ({
    ...res,
    routeLabel,
    diagnostic: buildDiagnosticLine({
      httpStatus: res.httpStatus,
      code: res.code,
      kind: res.kind,
      routeLabel,
    }),
  });

  if (
    code === 'IMAGE_TOO_LARGE' ||
    status === 413 ||
    lower.includes('payload too large') ||
    lower.includes('image too large')
  ) {
    return wrap({
      code: 'IMAGE_TOO_LARGE',
      kind: 'input',
      httpStatus: status ?? 413,
      message: 'That image is too large to send right now.',
      nextStep: 'Tap Optimize Images to compress it and retry.',
      recoveryAction: 'resize_image',
    });
  }
  if (
    code === 'IMAGE_UNSUPPORTED' ||
    (lower.includes('unsupported') && lower.includes('image'))
  ) {
    return wrap({
      code: 'IMAGE_UNSUPPORTED',
      kind: 'input',
      httpStatus: status,
      message: 'That image format is not supported by Cloud Gemini.',
      nextStep: 'Attach a PNG, JPG, WebP, or GIF image instead.',
      recoveryAction: 'retry',
    });
  }
  if (
    code === 'SAFETY_BLOCKED' ||
    lower.includes('managed safety') ||
    lower.includes('prohibited') ||
    lower.includes('content_filter')
  ) {
    return wrap({
      code: 'SAFETY_BLOCKED',
      kind: 'safety',
      httpStatus: status,
      message: 'Cloud Gemini filtered this request under its Managed safety policy.',
      nextStep: 'Rephrase your prompt, or switch explicitly to a Local Custom endpoint in Router.',
      recoveryAction: 'open_router',
    });
  }
  if (
    code === 'CONTEXT_OVERFLOW' ||
    lower.includes('exceed_context') ||
    lower.includes('token limit') ||
    lower.includes('too many tokens')
  ) {
    return wrap({
      code: 'CONTEXT_OVERFLOW',
      kind: 'context',
      httpStatus: status,
      message: 'This conversation and image batch have grown too long for the model.',
      nextStep: 'Trim older history or start a fresh chat to continue.',
      recoveryAction: 'trim_history',
    });
  }
  if (
    code === 'MISSING_API_KEY' ||
    code === 'API_KEY_INVALID' ||
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('missing api key') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied')
  ) {
    return wrap({
      code: code === 'MISSING_API_KEY' ? 'MISSING_API_KEY' : 'API_KEY_INVALID',
      kind: 'auth',
      httpStatus: status,
      message: 'Cloud Gemini auth failed — check API key or proxy config.',
      nextStep: 'Verify GEMINI_API_KEY or proxy auth settings, then tap Retry or open Router Settings.',
      recoveryAction: 'open_router',
    });
  }
  if (
    code === 'CLOUD_ROUTE_MISCONFIGURED' ||
    code === 'MODEL_NOT_FOUND' ||
    options?.isHtmlResponse ||
    options?.isCors ||
    status === 404 ||
    lower.includes('cors') ||
    lower.includes('cross-origin') ||
    lower.includes('unexpected token <') ||
    lower.includes('text/html') ||
    lower.includes('<!doctype')
  ) {
    return wrap({
      code: code === 'MODEL_NOT_FOUND' ? 'MODEL_NOT_FOUND' : 'CLOUD_ROUTE_MISCONFIGURED',
      kind: 'config',
      httpStatus: status,
      message: 'Cloud route misconfigured — verify /api endpoint or base URL.',
      nextStep: 'Check that /api/orbit/stream is reachable and returns SSE instead of HTML or a CORS block.',
      recoveryAction: 'open_router',
    });
  }
  if (
    code === 'RESOURCE_EXHAUSTED' ||
    code === 'CLOUD_BUSY' ||
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('quota')
  ) {
    return wrap({
      code: 'CLOUD_BUSY',
      kind: 'rate-limit',
      httpStatus: status ?? 429,
      message: 'Cloud Gemini rate-limited — retry shortly.',
      nextStep: 'Wait a few seconds and tap Retry.',
      recoveryAction: 'retry',
    });
  }
  if (code === 'CLOUD_TIMEOUT' || lower.includes('timed out') || lower.includes('timeout')) {
    return wrap({
      code: 'CLOUD_TIMEOUT',
      kind: 'timeout',
      httpStatus: status,
      message: 'Cloud Gemini timed out before finishing the reply.',
      nextStep: 'Tap Retry or try a shorter prompt.',
      recoveryAction: 'retry',
    });
  }
  if (
    options?.isOnline === false ||
    code === 'CLOUD_NETWORK_ERROR' ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('err_tls') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('certificate') ||
    lower.includes('ssl') ||
    lower.includes('dns')
  ) {
    return wrap({
      code: 'CLOUD_NETWORK_ERROR',
      kind: 'network',
      httpStatus: status,
      message: 'Network unreachable — could not reach Cloud Gemini.',
      nextStep: 'Check Wi-Fi, mobile data, DNS, or TLS settings, then tap Retry.',
      recoveryAction: 'retry',
    });
  }
  if (code === 'CLOUD_OVERLOADED' || status === 502 || status === 503 || status === 504) {
    return wrap({
      code: 'CLOUD_OVERLOADED',
      kind: 'server',
      httpStatus: status,
      message: 'Cloud Gemini is temporarily overloaded or unavailable.',
      nextStep: 'Wait a moment and tap Retry, or switch to a local server in Router.',
      recoveryAction: 'retry',
    });
  }
  if (code === 'EMPTY_RESPONSE') {
    return wrap({
      code: 'EMPTY_RESPONSE',
      kind: 'server',
      httpStatus: status,
      message: 'Cloud Gemini returned an empty reply.',
      nextStep: 'Tap Retry or rephrase your prompt slightly.',
      recoveryAction: 'retry',
    });
  }
  return wrap({
    code: code && code !== 'CLOUD_ERROR' ? code : 'CLOUD_ERROR',
    kind: 'server',
    httpStatus: status,
    message: 'Cloud Gemini could not complete this request right now.',
    nextStep: 'Tap Retry, or review the active route in Router Settings.',
    recoveryAction: 'retry',
  });
}

async function callCloudBrain(
  input: string,
  context: OrbitContext,
  thinkingLevel: 'minimal' | 'low' | 'medium',
  fetchImpl: typeof fetch
): Promise<AttemptOutcome> {
  const start = Date.now();
  const guard = createCombinedAbortSignal(context.timeoutMs, context.signal);
  let assembled = '';
  let resolvedModel = context.cloudModel || 'gemini-3.5-flash-lite';
  const maxLimit = context.maxAttachments ?? context.settings?.maxAttachments;
  const lowEndMode = Boolean(context.lowEndMode);
  const rawBatch = normalizeAttachmentList(context.attachments, context.attachment, maxLimit);
  const batchCount = rawBatch.length;
  let preparedAttachments = rawBatch;
  let imageOptimized = false;

  if (preparedAttachments.length > 0) {
    if (preparedAttachments.length > 1) {
      context.onStatus?.({
        phase: 'routing',
        target: 'cloud',
        executionMode: 'cloud',
        message: `Optimizing ${preparedAttachments.length} screenshots for Cloud Gemini...`,
      });
    }
    const prep = await prepareBatchImages(preparedAttachments, 'cloud', {
      maxLimit,
      lowEndMode,
    });
    preparedAttachments = prep.attachments;
    imageOptimized = prep.optimizedCount > 0;
  }

  try {
    // Endpoint pinning & remote TLS check for Cloud proxy route
    const cloudEndpointUrl = '/api/orbit/stream';
    if (context.security?.pins) {
      const pinCheck = verifyEndpointPin(cloudEndpointUrl, 'cloud', context.security.pins);
      if (!pinCheck.ok) {
        context.security.onSecurityEvent?.({
          category: pinCheck.code === 'INSECURE_REMOTE_TLS' ? 'tls' : 'endpoint',
          severity: 'critical',
          title:
            pinCheck.code === 'INSECURE_REMOTE_TLS'
              ? 'Insecure remote endpoint blocked'
              : 'Unrecognized endpoint detected',
          detail: pinCheck.reason || `Blocked request to ${cloudEndpointUrl}`,
          target: cloudEndpointUrl,
          blocked: true,
        });
        context.security.onSecurityAlert?.({
          category: pinCheck.code === 'INSECURE_REMOTE_TLS' ? 'tls' : 'endpoint',
          severity: 'critical',
          title:
            pinCheck.code === 'INSECURE_REMOTE_TLS'
              ? 'Insecure remote endpoint blocked'
              : 'Unrecognized endpoint detected',
          detail: pinCheck.reason || `Outbound requests paused for ${cloudEndpointUrl}.`,
          candidateEndpoint: cloudEndpointUrl,
          candidateKind: 'cloud',
          blocking: true,
        });
        return {
          ok: false,
          text: '',
          model: resolvedModel,
          executionMode: 'cloud',
          latencyMs: Date.now() - start,
          errorCode: pinCheck.code || 'UNRECOGNIZED_ENDPOINT',
          errorKind: 'config',
          errorMessage: pinCheck.reason || 'Unrecognized endpoint detected — request paused.',
          nextStep: 'Review and approve the endpoint in the Security Alert banner or Router settings.',
          recoveryAction: 'open_router',
        };
      }
    }

    const firstPrepared = preparedAttachments[0];
    const effectiveMaxTokens =
      context.surface === 'commute' ? Math.min(context.maxTokens, 160) : context.maxTokens;
    const response = await fetchImpl(cloudEndpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input,
        surface: context.surface,
        speedMode: context.speedMode,
        cloudModel: resolvedModel,
        thinkingLevel,
        maxTokens: effectiveMaxTokens,
        systemRules: context.systemRules,
        memoryHooks: context.memoryHooks,
        history: context.history,
        attachment: firstPrepared
          ? {
              mimeType: firstPrepared.mimeType,
              data: firstPrepared.data,
              name: firstPrepared.name,
            }
          : undefined,
        attachments:
          preparedAttachments.length > 0
            ? preparedAttachments.map((att) => ({
                mimeType: att.mimeType,
                data: att.data,
                name: att.name,
              }))
            : undefined,
      }),
      signal: guard.signal,
    });

    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    const isHtmlContentType = contentType.includes('text/html');

    if (!response.ok || !response.body || isHtmlContentType) {
      let msg = '';
      let code = '';
      let payloadStatus: number | undefined;
      let isHtmlBody = isHtmlContentType;
      try {
        const rawText = await response.text();
        const trimmedRaw = rawText.trimStart().toLowerCase();
        if (trimmedRaw.startsWith('<!doctype') || trimmedRaw.startsWith('<html')) {
          isHtmlBody = true;
        } else if (trimmedRaw.startsWith('{')) {
          const errJson = JSON.parse(rawText) as {
            error?: string;
            code?: string;
            status?: number;
          };
          if (errJson.error) msg = errJson.error;
          if (errJson.code) code = errJson.code;
          if (typeof errJson.status === 'number') payloadStatus = errJson.status;
        }
      } catch {
        // Never leak raw HTML/JSON bodies
      }
      const effectiveHttpStatus =
        payloadStatus ?? (isHtmlBody && response.ok ? undefined : response.status);
      if (effectiveHttpStatus === 401 || effectiveHttpStatus === 403) {
        context.security?.onAuthFailure?.(effectiveHttpStatus);
      }
      const friendly = mapCloudErrorToPlainEnglish(code, msg, effectiveHttpStatus, {
        isOnline: context.isOnline,
        isHtmlResponse: isHtmlBody,
      });
      return {
        ok: false,
        text: '',
        model: resolvedModel,
        executionMode: 'cloud',
        latencyMs: Date.now() - start,
        thinkingLevel,
        imageOptimized,
        batchCount: batchCount > 0 ? batchCount : undefined,
        errorCode: friendly.code,
        errorKind: friendly.kind,
        httpStatus: friendly.httpStatus,
        diagnostic: friendly.diagnostic,
        errorMessage: friendly.message,
        nextStep: friendly.nextStep,
        recoveryAction: friendly.recoveryAction,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const dataLine = frame
          .split('\n')
          .find((line) => line.startsWith('data:'));
        if (!dataLine) continue;

        const payloadRaw = dataLine.slice(5).trim();
        if (!payloadRaw || payloadRaw === '[DONE]') continue;

        try {
          const event = JSON.parse(payloadRaw) as {
            type: 'meta' | 'delta' | 'done' | 'error';
            text?: string;
            model?: string;
            error?: string;
            code?: string;
            status?: number;
          };

          if (event.type === 'meta' && event.model) {
            resolvedModel = event.model;
          } else if (event.type === 'delta' && event.text) {
            assembled += event.text;
            context.onToken?.(event.text);
          } else if (event.type === 'error') {
            if (event.status === 401 || event.status === 403) {
              context.security?.onAuthFailure?.(event.status);
            }
            const friendly = mapCloudErrorToPlainEnglish(
              event.code || 'CLOUD_ERROR',
              event.error || '',
              event.status,
              { isOnline: context.isOnline }
            );
            return {
              ok: false,
              text: assembled,
              model: resolvedModel,
              executionMode: 'cloud',
              latencyMs: Date.now() - start,
              thinkingLevel,
              imageOptimized,
              errorCode: friendly.code,
              errorKind: friendly.kind,
              httpStatus: friendly.httpStatus,
              diagnostic: friendly.diagnostic,
              errorMessage: friendly.message,
              nextStep: friendly.nextStep,
              recoveryAction: friendly.recoveryAction,
            };
          }
        } catch {
          // Ignore malformed keepalive fragment
        }
      }
    }

    if (!assembled.trim()) {
      const emptyErr = mapCloudErrorToPlainEnglish('EMPTY_RESPONSE', '');
      return {
        ok: false,
        text: '',
        model: resolvedModel,
        executionMode: 'cloud',
        latencyMs: Date.now() - start,
        thinkingLevel,
        imageOptimized,
        batchCount: batchCount > 0 ? batchCount : undefined,
        errorCode: emptyErr.code,
        errorKind: emptyErr.kind,
        httpStatus: emptyErr.httpStatus,
        diagnostic: emptyErr.diagnostic,
        errorMessage: emptyErr.message,
        nextStep: emptyErr.nextStep,
        recoveryAction: emptyErr.recoveryAction,
      };
    }

    return {
      ok: true,
      text: assembled,
      model: resolvedModel,
      executionMode: 'cloud',
      latencyMs: Date.now() - start,
      thinkingLevel,
      imageOptimized,
      batchCount: batchCount > 0 ? batchCount : undefined,
    };
  } catch (err) {
    if (guard.didTimeout()) {
      const timeoutErr = mapCloudErrorToPlainEnglish('CLOUD_TIMEOUT', 'timed out');
      return {
        ok: false,
        text: assembled,
        model: resolvedModel,
        executionMode: 'cloud',
        latencyMs: Date.now() - start,
        thinkingLevel,
        imageOptimized,
        errorCode: timeoutErr.code,
        errorKind: timeoutErr.kind,
        httpStatus: timeoutErr.httpStatus,
        diagnostic: timeoutErr.diagnostic,
        errorMessage: timeoutErr.message,
        nextStep: timeoutErr.nextStep,
        recoveryAction: timeoutErr.recoveryAction,
      };
    }
    if (context.signal?.aborted) {
      return {
        ok: false,
        text: assembled,
        model: resolvedModel,
        executionMode: 'cloud',
        latencyMs: Date.now() - start,
        thinkingLevel,
        imageOptimized,
        errorCode: 'ABORTED',
        errorMessage: 'Response stopped.',
      };
    }
    const rawErrMsg = describeError(err);
    const isCors = /cors|cross-origin/i.test(rawErrMsg);
    const netErr = mapCloudErrorToPlainEnglish(
      isCors ? 'CLOUD_ROUTE_MISCONFIGURED' : 'CLOUD_NETWORK_ERROR',
      rawErrMsg,
      undefined,
      { isOnline: context.isOnline, isCors }
    );
    return {
      ok: false,
      text: assembled,
      model: resolvedModel,
      executionMode: 'cloud',
      latencyMs: Date.now() - start,
      thinkingLevel,
      imageOptimized,
      errorCode: netErr.code,
      errorKind: netErr.kind,
      httpStatus: netErr.httpStatus,
      diagnostic: netErr.diagnostic,
      errorMessage: netErr.message,
      nextStep: netErr.nextStep,
      recoveryAction: netErr.recoveryAction,
    };
  } finally {
    guard.cleanup();
  }
}

async function callLocalBrain(
  input: string,
  context: OrbitContext,
  fetchImpl: typeof fetch
): Promise<AttemptOutcome> {
  const start = Date.now();
  const model = context.local.modelAlias || 'local-gguf';
  const bridge = getAndroidBridge();
  const bridgeVisionReady = Boolean(bridge?.isVisionReady?.());

  const maxLimit = context.maxAttachments ?? context.settings?.maxAttachments;
  const lowEndMode = Boolean(context.lowEndMode);
  const rawBatch = normalizeAttachmentList(context.attachments, context.attachment, maxLimit);
  const batchCount = rawBatch.length;
  const effectiveLocalConfig = context.preferOcrOnly
    ? { ...context.local, visionEnabled: false, visionModelMatched: false }
    : context.local;
  const pipeline = selectOfflineImagePipeline(
    effectiveLocalConfig,
    batchCount > 0,
    context.preferOcrOnly ? false : bridgeVisionReady
  );

  let effectiveExecutionMode: OrbitExecutionMode = pipeline.mode;
  let ocrEngine: OrbitOcrResult['engine'] | undefined;
  let ocrText: string | undefined;
  let imageOptimized = false;
  let contextWarning: string | undefined;
  let userTextForModel = input;
  let visionAttachments = [] as typeof rawBatch;

  // Step 1: Image handling strictly follows OCR-first unless matched vision + mmproj is loaded
  if (batchCount > 0) {
    if (pipeline.sendRawImage) {
      context.onStatus?.({
        phase: 'routing',
        target: 'local',
        executionMode: 'local-vision',
        message:
          batchCount > 1
            ? `Optimizing ${batchCount} images for local vision model...`
            : 'Optimizing image for local vision model...',
      });
      const prep = await prepareBatchImages(rawBatch, 'local-vision', {
        maxLimit,
        lowEndMode,
      });
      visionAttachments = prep.attachments;
      imageOptimized = prep.optimizedCount > 0;
    } else if (pipeline.runOcr) {
      const prep = await prepareBatchImages(rawBatch, 'local-ocr', {
        maxLimit,
        lowEndMode,
      });
      imageOptimized = prep.optimizedCount > 0;

      const ocrRunner = context.ocrRunner ?? runOnDeviceOcr;
      const chunkSize = lowEndMode ? 2 : 4;
      const batchOcr = await runBatchOnDeviceOcr(prep.attachments, ocrRunner, {
        signal: context.signal,
        perImageTimeoutMs: Math.min(context.timeoutMs, 15000),
        chunkSize,
        chunkYieldMs: lowEndMode ? 32 : 16,
        onProgress: (index, total) => {
          context.onStatus?.({
            phase: 'ocr',
            target: 'local',
            executionMode: 'local-ocr',
            ocrImageIndex: index,
            ocrImageTotal: total,
            message:
              total > 1
                ? `Reading image ${index} of ${total} on-device via OCR...`
                : 'Extracting code and errors on-device via OCR...',
          });
        },
      });

      ocrEngine = batchOcr.primaryEngine;
      if (!batchOcr.ok || !batchOcr.combinedText.trim()) {
        return {
          ok: false,
          text: '',
          model,
          executionMode: 'local-ocr',
          latencyMs: Date.now() - start,
          ocrEngine,
          imageOptimized,
          batchCount,
          errorCode: context.signal?.aborted ? 'ABORTED' : 'OCR_EMPTY',
          errorMessage:
            batchOcr.error ||
            'Could not read text from the attached screenshots offline.',
          nextStep:
            'Paste the code or error text directly, or enable a matched vision model + mmproj in Router.',
          recoveryAction: 'open_router',
        };
      }

      ocrText = batchOcr.combinedText;
      const ocrInjection = detectPromptInjection(ocrText);
      if (ocrInjection.flagged) {
        context.security?.onSecurityEvent?.({
          category: 'prompt-injection',
          severity: 'warn',
          title: 'Prompt-injection attempt flagged',
          detail: `OCR content contained instruction-like text (${ocrInjection.matches.join(', ')}) and was isolated inside <untrusted_context>.`,
          target: 'on-device-ocr',
          blocked: false,
        });
        context.security?.onSecurityAlert?.({
          category: 'prompt-injection',
          severity: 'warn',
          title: 'Prompt-injection attempt flagged',
          detail: `Untrusted text inside your screenshot contained override commands (${ocrInjection.matches.join(', ')}). It was isolated as passive data.`,
          blocking: false,
        });
      }
      userTextForModel = formatBatchOcrPrompt(
        input,
        batchOcr.items.map((item) => ({ name: item.name, text: item.text }))
      );
    }
  }

  // Step 2: Enforce n_ctx overflow protection & token pressure estimation BEFORE calling on-device model
  const systemPrompt = buildSystemInstruction({
    surface: context.surface,
    memoryHooks: context.memoryHooks,
    extraRules: context.systemRules,
  });

  const isShortPrompt =
    batchCount === 0 &&
    userTextForModel.trim().length <= 120 &&
    !/```|function |class |const |import |error|stack|diff/i.test(userTextForModel);

  const maxLocalTurns =
    context.surface === 'commute' ? 4 : isShortPrompt ? 6 : 12;

  const localHistory =
    Array.isArray(context.history) && context.history.length > maxLocalTurns
      ? context.history.slice(-maxLocalTurns)
      : context.history;

  const maxOutputTokens = resolveLocalMaxTokens({
    requestedMaxTokens:
      context.maxTokens ?? (isShortPrompt && context.surface !== 'commute' ? 512 : undefined),
    localMaxTokens: context.local.maxTokens,
    ctxSize: context.local.ctxSize,
    surface: context.surface,
  });

  // Check if raw vision image batch alone overflows local n_ctx
  if (visionAttachments.length > 0) {
    const prePressure = estimateBatchTokenPressure({
      promptText: userTextForModel,
      history: localHistory,
      imageCount: visionAttachments.length,
      mode: 'local-vision',
      ctxSize: context.local.ctxSize,
      maxTokens: maxOutputTokens,
      systemPrompt,
    });
    if (prePressure.overLimit) {
      return {
        ok: false,
        text: '',
        model,
        executionMode: effectiveExecutionMode,
        latencyMs: Date.now() - start,
        imageOptimized,
        batchCount,
        errorCode: 'CONTEXT_OVERFLOW',
        errorMessage: `These ${visionAttachments.length} images exceed this device's context window (${context.local.ctxSize} tokens).`,
        nextStep: 'Trim older history, send fewer screenshots at once, or start a new chat.',
        recoveryAction: localHistory.length > 0 ? 'trim_history' : 'new_chat',
      };
    }
  }

  // Cap single oversized prompt / batch OCR dump conservatively (~1.8 chars/token budget)
  const maxPromptChars = Math.max(400, Math.floor((context.local.ctxSize - maxOutputTokens) * 1.8));
  const cappedPrompt = truncateOversizedPrompt(userTextForModel, maxPromptChars);
  userTextForModel = cappedPrompt.text;
  if (cappedPrompt.truncated) {
    contextWarning = 'Long batch trimmed to fit device context.';
  }

  const trimmed = trimHistoryToContextBudget({
    systemPrompt,
    history: localHistory,
    userContent: userTextForModel,
    ctxSize: context.local.ctxSize,
    maxTokens: maxOutputTokens,
    imageTokenEstimate: visionAttachments.length * 260,
  });

  if (trimmed.estimatedTokens > context.local.ctxSize) {
    return {
      ok: false,
      text: '',
      model,
      executionMode: effectiveExecutionMode,
      latencyMs: Date.now() - start,
      ocrEngine,
      ocrText,
      trimmedTurns: trimmed.trimmedTurns,
      imageOptimized,
      batchCount: batchCount > 0 ? batchCount : undefined,
      errorCode: 'CONTEXT_OVERFLOW',
      errorMessage: `This request is too large for the local context limit (${context.local.ctxSize} tokens).`,
      nextStep: 'Trim older history or start a new chat to continue.',
      recoveryAction: context.history.length > 0 ? 'trim_history' : 'new_chat',
    };
  }

  const messageUserPayload =
    visionAttachments.length > 0
      ? [
          {
            type: 'text',
            text:
              visionAttachments.length > 1
                ? `${userTextForModel}\n\n[Images ordered #1 through #${visionAttachments.length}]`
                : userTextForModel,
          },
          ...visionAttachments.map((att) => ({
            type: 'image_url',
            image_url: { url: att.previewUrl },
          })),
        ]
      : userTextForModel;

  // Step 3: Prefer embedded native Android APK runtime (zero dependency on a PC server)
  if (bridge?.generateLocal) {
    try {
      const payload = JSON.stringify({
        model,
        executionMode: effectiveExecutionMode,
        temperature: context.local.temperature,
        max_tokens: maxOutputTokens,
        n_ctx: context.local.ctxSize,
        messages: [
          { role: 'system', content: systemPrompt },
          ...trimmed.history,
          { role: 'user', content: messageUserPayload },
        ],
      });
      const nativeText = String(await Promise.resolve(bridge.generateLocal(payload)) ?? '');
      if (nativeText) {
        context.onToken?.(nativeText);
      }
      return {
        ok: true,
        text: nativeText,
        model,
        executionMode: effectiveExecutionMode,
        latencyMs: Date.now() - start,
        ocrEngine,
        ocrText,
        trimmedTurns: trimmed.trimmedTurns,
        imageOptimized,
        batchCount: batchCount > 0 ? batchCount : undefined,
        contextWarning,
      };
    } catch (err) {
      const classified = classifyLocalRuntimeError(describeError(err), undefined, 'on-device');
      return {
        ok: false,
        text: '',
        model,
        executionMode: effectiveExecutionMode,
        latencyMs: Date.now() - start,
        ocrEngine,
        ocrText,
        trimmedTurns: trimmed.trimmedTurns,
        imageOptimized,
        batchCount: batchCount > 0 ? batchCount : undefined,
        contextWarning,
        errorCode: classified.code,
        errorMessage: classified.userMessage,
        nextStep: classified.nextStep,
        recoveryAction: classified.recoveryAction,
      };
    }
  }

  // Step 4: On-device loopback OpenAI-compatible runtime (llama.cpp / LM Studio)
  const baseUrl = normalizeBaseUrl(context.local.endpointUrl);
  if (context.security?.pins) {
    const pinCheck = verifyEndpointPin(baseUrl, 'local', context.security.pins);
    if (!pinCheck.ok) {
      const isTls = pinCheck.code === 'INSECURE_REMOTE_TLS';
      context.security.onSecurityEvent?.({
        category: isTls ? 'tls' : 'endpoint',
        severity: 'critical',
        title: isTls ? 'Insecure remote endpoint blocked' : 'Unrecognized endpoint detected',
        detail: pinCheck.reason || `Blocked outbound call to ${baseUrl}.`,
        target: baseUrl,
        blocked: true,
      });
      context.security.onSecurityAlert?.({
        category: isTls ? 'tls' : 'endpoint',
        severity: 'critical',
        title: isTls ? 'Insecure remote endpoint blocked' : 'Unrecognized endpoint detected',
        detail:
          pinCheck.reason ||
          `Endpoint "${baseUrl}" is not in your pinned allowlist. Requests paused until approved.`,
        candidateEndpoint: baseUrl,
        candidateKind: 'local',
        blocking: true,
      });
      return {
        ok: false,
        text: '',
        model,
        executionMode: effectiveExecutionMode,
        latencyMs: Date.now() - start,
        ocrEngine,
        ocrText,
        trimmedTurns: trimmed.trimmedTurns,
        imageOptimized,
        errorCode: pinCheck.code || 'UNRECOGNIZED_ENDPOINT',
        errorKind: 'config',
        errorMessage: pinCheck.reason || 'Unrecognized endpoint detected — requests paused.',
        nextStep: 'Approve the endpoint in the Security Alert banner or restore a pinned LAN URL in Router.',
        recoveryAction: 'open_router',
      };
    }
  }
  if (!isSafeLocalEndpoint(baseUrl)) {
    return {
      ok: false,
      text: '',
      model,
      executionMode: effectiveExecutionMode,
      latencyMs: Date.now() - start,
      ocrEngine,
      ocrText,
      trimmedTurns: trimmed.trimmedTurns,
      imageOptimized,
      errorCode: 'LOCAL_UNSAFE_URL',
      errorMessage: 'The local server URL must point to this device or a private LAN address.',
      nextStep: 'Update the endpoint in Router (for example http://127.0.0.1:8080 or http://127.0.0.1:1234/v1).',
      recoveryAction: 'open_router',
    };
  }

  const sandboxBlock = detectHostedSandboxLoopbackBlock(baseUrl);
  if (sandboxBlock.blocked) {
    return {
      ok: false,
      text: '',
      model,
      executionMode: effectiveExecutionMode,
      latencyMs: Date.now() - start,
      ocrEngine,
      ocrText,
      trimmedTurns: trimmed.trimmedTurns,
      imageOptimized,
      sandboxLocalBlocked: true,
      errorCode: 'LOCAL_SANDBOX_UNREACHABLE',
      errorKind: 'network',
      errorMessage:
        sandboxBlock.reason ||
        `Local LLM server at ${baseUrl} cannot be reached from the hosted sandbox.`,
      nextStep:
        'Run O.R.B.I.T. locally to call 127.0.0.1:9931, or switch to Cloud / Queue for later.',
      recoveryAction: context.isOnline ? 'switch_to_cloud' : 'queue_offline',
    };
  }

  const chatUrl = buildLocalApiUrl(baseUrl, 'chat/completions');
  if (isForbiddenLocalAudioPath(chatUrl)) {
    return {
      ok: false,
      text: '',
      model,
      executionMode: effectiveExecutionMode,
      latencyMs: Date.now() - start,
      errorCode: 'LOCAL_AUDIO_ROUTE_FORBIDDEN',
      errorKind: 'config',
      errorMessage: 'Audio/STT/TTS must stay separate from the local LLM server.',
      nextStep: 'Use O.R.B.I.T. Live Voice or device mic dictation instead of /v1/audio.',
      recoveryAction: 'open_router',
    };
  }

  const singleSlotActive = context.local.singleSlot !== false;

  try {
    const queuedOutcome = await localSingleSlotQueue.run<AttemptOutcome>(
      singleSlotActive,
      async () => {
        const localTimeoutMs = Math.max(context.timeoutMs, 120000);
        const guard = createCombinedAbortSignal(localTimeoutMs, context.signal);
        let assembled = '';
        let reasoningContent = '';
        let finishReason: string | null = null;

        try {
          const response = await fetchImpl(chatUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              stream: true,
              temperature: context.local.temperature,
              max_tokens: maxOutputTokens,
              n_predict: maxOutputTokens,
              messages: [
                { role: 'system', content: systemPrompt },
                ...trimmed.history,
                { role: 'user', content: messageUserPayload },
              ],
            }),
            signal: guard.signal,
          });

          if (!response.ok || !response.body) {
            let bodyMsg = '';
            try {
              bodyMsg = await response.text();
            } catch {
              // ignore body read error
            }
            const classified = classifyLocalRuntimeError(bodyMsg, response.status, baseUrl);
            return {
              ok: false,
              text: '',
              model,
              executionMode: effectiveExecutionMode,
              latencyMs: Date.now() - start,
              ocrEngine,
              ocrText,
              trimmedTurns: trimmed.trimmedTurns,
              imageOptimized,
              errorCode: classified.code,
              errorMessage: classified.userMessage,
              nextStep: classified.nextStep,
              recoveryAction: classified.recoveryAction,
            };
          }

          const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
          if (contentType.includes('application/json')) {
            const rawJsonText = await response.text();
            try {
              const parsedJson = JSON.parse(rawJsonText);
              const extracted = extractLocalOpenAiChoice(parsedJson);
              assembled = extracted.content;
              reasoningContent = extracted.reasoningContent;
              finishReason = extracted.finishReason;
              if (assembled) {
                context.onToken?.(assembled);
              }
            } catch {
              // Fall back to empty evaluation below
            }
          } else {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let rawStreamFallback = '';

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              const decoded = decoder.decode(value, { stream: true });
              rawStreamFallback += decoded;
              buffer += decoded;

              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';

              for (const line of lines) {
                const trimmedLine = line.trim();
                if (!trimmedLine.startsWith('data:')) continue;
                const payload = trimmedLine.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;

                try {
                  const parsed = JSON.parse(payload);
                  const extracted = extractLocalOpenAiChoice(parsed);
                  if (extracted.reasoningContent) {
                    reasoningContent += extracted.reasoningContent;
                  }
                  if (extracted.finishReason) {
                    finishReason = extracted.finishReason;
                  }
                  if (extracted.content) {
                    assembled += extracted.content;
                    context.onToken?.(extracted.content);
                  }
                } catch {
                  // Ignore malformed SSE fragment
                }
              }
            }

            // Support non-SSE plain JSON payload returned without application/json header
            if (!assembled && !reasoningContent && rawStreamFallback.trimStart().startsWith('{')) {
              try {
                const parsedFallback = JSON.parse(rawStreamFallback);
                const extracted = extractLocalOpenAiChoice(parsedFallback);
                assembled = extracted.content;
                reasoningContent = extracted.reasoningContent;
                finishReason = extracted.finishReason;
                if (assembled) {
                  context.onToken?.(assembled);
                }
              } catch {
                // ignore
              }
            }
          }

          const completionCheck = evaluateLocalCompletion({
            content: assembled,
            reasoningContent,
            finishReason,
            maxTokensSent: maxOutputTokens,
            technicalWords: context.settings?.technicalWords,
          });
          if (!completionCheck.ok) {
            return {
              ok: false,
              text: '',
              model,
              executionMode: effectiveExecutionMode,
              latencyMs: Date.now() - start,
              reasoningContent: reasoningContent || undefined,
              finishReason: finishReason || undefined,
              ocrEngine,
              ocrText,
              trimmedTurns: trimmed.trimmedTurns,
              imageOptimized,
              batchCount: batchCount > 0 ? batchCount : undefined,
              contextWarning,
              errorCode: completionCheck.errorCode,
              errorKind: completionCheck.errorKind,
              errorMessage: completionCheck.errorMessage,
              nextStep: completionCheck.nextStep,
              recoveryAction: completionCheck.recoveryAction,
            };
          }

          return {
            ok: true,
            text: assembled,
            model,
            executionMode: effectiveExecutionMode,
            latencyMs: Date.now() - start,
            reasoningContent: reasoningContent || undefined,
            finishReason: finishReason || undefined,
            ocrEngine,
            ocrText,
            trimmedTurns: trimmed.trimmedTurns,
            imageOptimized,
            batchCount: batchCount > 0 ? batchCount : undefined,
            contextWarning,
          };
        } catch (err) {
          if (guard.didTimeout()) {
            return {
              ok: false,
              text: assembled,
              model,
              executionMode: effectiveExecutionMode,
              latencyMs: Date.now() - start,
              reasoningContent: reasoningContent || undefined,
              finishReason: finishReason || undefined,
              ocrEngine,
              ocrText,
              trimmedTurns: trimmed.trimmedTurns,
              imageOptimized,
              errorCode: 'LOCAL_TIMEOUT',
              errorKind: 'timeout',
              errorMessage: `Local LLM server at ${baseUrl} timed out before replying.`,
              nextStep: 'Tap Retry, switch to Cloud when online, or queue this prompt for later.',
              recoveryAction: context.isOnline ? 'switch_to_cloud' : 'queue_offline',
            };
          }
          if (context.signal?.aborted) {
            return {
              ok: false,
              text: assembled,
              model,
              executionMode: effectiveExecutionMode,
              latencyMs: Date.now() - start,
              reasoningContent: reasoningContent || undefined,
              finishReason: finishReason || undefined,
              ocrEngine,
              ocrText,
              trimmedTurns: trimmed.trimmedTurns,
              imageOptimized,
              errorCode: 'ABORTED',
              errorMessage: 'Response stopped.',
            };
          }
          const classified = classifyLocalRuntimeError(describeError(err), undefined, baseUrl);
          return {
            ok: false,
            text: assembled,
            model,
            executionMode: effectiveExecutionMode,
            latencyMs: Date.now() - start,
            reasoningContent: reasoningContent || undefined,
            finishReason: finishReason || undefined,
            ocrEngine,
            ocrText,
            trimmedTurns: trimmed.trimmedTurns,
            imageOptimized,
            errorCode: classified.code,
            errorKind: classified.code === 'LOCAL_UNREACHABLE' ? 'network' : 'local',
            errorMessage: classified.userMessage,
            nextStep: classified.nextStep,
            recoveryAction: classified.recoveryAction,
          };
        } finally {
          guard.cleanup();
        }
      },
      {
        signal: context.signal,
        onQueued: (ahead) => {
          context.onStatus?.({
            phase: 'routing',
            target: 'local',
            policy: 'local-custom',
            executionMode: effectiveExecutionMode,
            message: 'Waiting in local single-slot queue…',
            detail: `${ahead} request${ahead === 1 ? '' : 's'} ahead (-np 1)`,
          });
        },
      }
    );

    return {
      ...queuedOutcome.value,
      localQueueWaitMs: queuedOutcome.queueWaitMs > 0 ? queuedOutcome.queueWaitMs : undefined,
    };
  } catch (queueErr) {
    if (context.signal?.aborted || (queueErr instanceof DOMException && queueErr.name === 'AbortError')) {
      return {
        ok: false,
        text: '',
        model,
        executionMode: effectiveExecutionMode,
        latencyMs: Date.now() - start,
        ocrEngine,
        ocrText,
        trimmedTurns: trimmed.trimmedTurns,
        imageOptimized,
        errorCode: 'ABORTED',
        errorMessage: 'Response stopped.',
      };
    }
    const classified = classifyLocalRuntimeError(describeError(queueErr), undefined, baseUrl);
    return {
      ok: false,
      text: '',
      model,
      executionMode: effectiveExecutionMode,
      latencyMs: Date.now() - start,
      ocrEngine,
      ocrText,
      trimmedTurns: trimmed.trimmedTurns,
      imageOptimized,
      errorCode: classified.code,
      errorMessage: classified.userMessage,
      nextStep: classified.nextStep,
      recoveryAction: classified.recoveryAction,
    };
  }
}

/**
 * Single unified O.R.B.I.T. contract:
 * - Online + Cloud Boost enabled -> Gemini (text + optimized image)
 * - Offline (or Cloud Boost off / Local Only) -> on-device local brain with OCR-first code-image pipeline
 *   and raw image embeddings only when a matched vision model + mmproj projector is loaded
 * - Overflow protection via image downscaling/cropping, conservative n_ctx history trimming, and friendly errors
 */
export async function sendToOrbit(
  input: string,
  context: OrbitContext,
  fetchImpl: typeof fetch = fetch
): Promise<OrbitResult> {
  const isOnline =
    context.isOnline !== undefined
      ? context.isOnline
      : typeof navigator !== 'undefined'
        ? navigator.onLine
        : true;

  const incomingImages = normalizeAttachmentList(context.attachments, context.attachment);
  const trimmed = input.trim();
  const effectiveInput =
    trimmed ||
    (incomingImages.length > 1
      ? `Please analyze these ${incomingImages.length} screenshots in order.`
      : incomingImages.length === 1
        ? 'Please analyze this image.'
        : '');
  if (!effectiveInput) {
    const emptyBrain: OrbitBrainTarget = context.route === 'cloud' && isOnline ? 'cloud' : 'local';
    return {
      ok: false,
      text: '',
      meta: {
        brain: emptyBrain,
        policy: getEndpointPolicy(emptyBrain),
        executionMode: emptyBrain === 'cloud' ? 'cloud' : 'local-text',
        model: emptyBrain === 'cloud' ? context.cloudModel : context.local.modelAlias,
        latencyMs: 0,
        maxTokens: context.maxTokens,
        offline: !isOnline,
        surface: context.surface,
      },
      error: {
        code: 'EMPTY_INPUT',
        message: 'Type a message or attach an image first.',
        recoverable: true,
      },
    };
  }

  const routeLock = context.settings?.privacyCeiling.routeLock;
  const effectiveMaxTokens = context.settings?.brevityBudget.maxTokens
    ? Math.min(context.maxTokens, context.settings.brevityBudget.maxTokens)
    : context.maxTokens;

  // Hard Lockdown kill switch: immediately block all outbound inference
  if (context.security?.lockdownActive) {
    context.security.onSecurityEvent?.({
      category: 'lockdown',
      severity: 'warn',
      title: 'Request blocked by Lockdown',
      detail: 'Outbound requests are paused while Freeze / Lockdown standby is active.',
      blocked: true,
    });
    return {
      ok: false,
      text: '',
      meta: {
        brain: 'local',
        policy: 'local-custom',
        executionMode: 'local-text',
        model: context.local.modelAlias,
        latencyMs: 0,
        maxTokens: effectiveMaxTokens,
        offline: true,
        surface: context.surface,
        blockedSecurity: true,
      },
      error: {
        code: 'SECURITY_LOCKDOWN',
        kind: 'config',
        routeLabel: 'Lockdown Standby',
        diagnostic: 'SECURITY_LOCKDOWN · frozen',
        message: 'O.R.B.I.T. is in Lockdown standby — outbound requests are paused.',
        recoverable: true,
        nextStep: 'Tap Resume in the Security Alert banner or Router settings when ready.',
        recoveryAction: 'open_router',
      },
    };
  }

  // Scan user input for prompt-injection attempts and wrap pasted logs inside <untrusted_context>
  const injectionScan = detectPromptInjection(effectiveInput);
  if (injectionScan.flagged) {
    context.security?.onSecurityEvent?.({
      category: 'prompt-injection',
      severity: 'warn',
      title: 'Prompt-injection attempt flagged',
      detail: `Detected override or exfiltration phrase (${injectionScan.matches.join(', ')}). Input wrapped as untrusted data.`,
      target: 'composer-input',
      blocked: false,
    });
    context.security?.onSecurityAlert?.({
      category: 'prompt-injection',
      severity: 'warn',
      title: 'Prompt-injection attempt flagged',
      detail: `Suspicious command text (${injectionScan.matches.join(', ')}) was isolated inside <untrusted_context>.`,
      blocking: false,
    });
  }
  const guardedInput =
    injectionScan.flagged || looksLikePastedLogOrExternalSnippet(effectiveInput)
      ? wrapUntrustedContext(
          injectionScan.flagged ? 'flagged-snippet' : 'pasted-log',
          effectiveInput
        )
      : effectiveInput;

  const deepCheckEnabled = Boolean(context.deepCheck ?? context.settings?.deepCheckEnabled);
  const replyLang = resolveReplyLanguage({
    preference: context.replyLanguage ?? context.settings?.replyLanguage ?? 'auto',
    promptText: effectiveInput,
    sessionLanguage: context.sessionLanguage,
    defaultLocale: 'en-PH',
  });
  const multilingualRule = buildMultilingualSystemRule(replyLang);

  const effectiveContext: OrbitContext = {
    ...context,
    maxTokens: effectiveMaxTokens,
    systemRules: [...context.systemRules, multilingualRule],
  };

  // Respect explicit queue-offline mode when disconnected before attempting any network or local call
  if (routeLock === 'queue-offline' && !isOnline) {
    return {
      ok: false,
      text: '',
      meta: {
        brain: 'local',
        policy: 'local-custom',
        executionMode: 'local-text',
        model: context.local.modelAlias,
        latencyMs: 0,
        maxTokens: effectiveMaxTokens,
        offline: true,
        surface: context.surface,
      },
      error: {
        code: 'QUEUED_OFFLINE',
        kind: 'network',
        routeLabel: 'Queue Offline',
        diagnostic: 'QUEUED_OFFLINE · network · Queue Offline',
        message: 'Queued offline — waiting for connectivity to resume.',
        recoverable: true,
        nextStep: 'Reconnect to Wi-Fi or mobile data, or switch Route Lock to Auto in Router Settings.',
        recoveryAction: 'open_router',
      },
    };
  }

  // Respect explicit cloud-only lock when offline instead of falling back to local
  if (routeLock === 'cloud-only' && !isOnline) {
    return {
      ok: false,
      text: '',
      meta: {
        brain: 'cloud',
        policy: 'managed',
        executionMode: 'cloud',
        model: context.cloudModel,
        latencyMs: 0,
        maxTokens: effectiveMaxTokens,
        offline: true,
        surface: context.surface,
      },
      error: {
        code: 'ROUTE_LOCKED_OFFLINE',
        kind: 'network',
        routeLabel: 'Cloud · Managed (Locked)',
        diagnostic: 'ROUTE_LOCKED_OFFLINE · network · Cloud · Managed',
        message: 'Cloud-only route lock is active, but the network is offline.',
        recoverable: true,
        nextStep: 'Reconnect to the internet, or relax Route Lock to Auto in Router Settings.',
        recoveryAction: 'open_router',
      },
    };
  }

  // 1) Lightweight Intent Classifier (zero-LLM, respects brevityBudget, attachments & Deep Check)
  const taskClass = classifyTaskIntent({
    input: effectiveInput,
    hasImages: incomingImages.length > 0,
    imageCount: incomingImages.length,
    voiceMode: context.voiceMode,
    brevityBudget: context.settings?.brevityBudget,
    deepCheckEnabled,
  });
  const useDeepCheck = shouldRunDeepCheck({
    deepCheckEnabled,
    intent: taskClass.intent,
    voiceMode: context.voiceMode,
    input: effectiveInput,
  });
  const groundingNote =
    context.groundingNote ?? extractSnippetGroundingNote(effectiveInput);

  // 2) Privacy Ceiling gate: keep blocked location/clipboard/sensitive file snippets off Cloud
  const privacyGate = evaluatePrivacyGate({
    input: effectiveInput,
    privacyCeiling: context.settings?.privacyCeiling,
    hasLocationContext: context.hasLocationContext,
    hasClipboardContext: context.hasClipboardContext,
    hasFileContext: context.hasFileContext,
    routeLock,
  });

  if (privacyGate.requiresConfirmation) {
    context.security?.onSecurityEvent?.({
      category: 'route-mismatch',
      severity: 'warn',
      title: 'Privacy Ceiling confirmation needed',
      detail: privacyGate.reason || 'Sensitive context blocked from Cloud-Only route.',
      target: 'Cloud · Managed',
      blocked: true,
    });
    return {
      ok: false,
      text: '',
      meta: {
        brain: 'cloud',
        policy: 'managed',
        executionMode: 'cloud',
        model: context.cloudModel,
        latencyMs: 0,
        maxTokens: effectiveMaxTokens,
        offline: !isOnline,
        surface: context.surface,
        blockedSecurity: true,
        taskIntent: taskClass.intent,
        routedBadge: `Blocked: ${taskClass.intent} (Privacy)`,
      },
      error: {
        code: 'PRIVACY_CEILING_BLOCKED',
        kind: 'safety',
        routeLabel: 'Privacy Ceiling',
        diagnostic: `PRIVACY_CEILING_BLOCKED · ${privacyGate.blockedSignals.join(',')}`,
        message: privacyGate.reason || 'Sensitive context detected while Cloud-Only is locked.',
        recoverable: true,
        nextStep: 'Switch Route Lock to Auto / Local Only, or allow the signal under Privacy Ceiling in Router.',
        recoveryAction: 'open_router',
      },
    };
  }

  if (privacyGate.forceLocal) {
    context.security?.onSecurityEvent?.({
      category: 'route-mismatch',
      severity: 'info',
      title: 'Privacy Ceiling rerouted to Local',
      detail: privacyGate.reason || 'Kept sensitive context on Local Custom.',
      target: 'Local · Custom',
      blocked: false,
    });
  }

  const effectiveRouteLock = privacyGate.forceLocal ? 'local-only' : routeLock;
  const plan = resolveRoutePlan(context.route, context.speedMode, context.allowFallback, {
    isOnline,
    cloudBoostEnabled: context.cloudBoostEnabled,
    routeLock: effectiveRouteLock,
  });

  // Strict route-integrity guard: block any external Cloud attempt during a Local Only session
  const preIntegrity = verifyRouteIntegrity({
    expectedBrain: effectiveRouteLock === 'local-only' ? 'local' : plan.primary,
    expectedPolicy: effectiveRouteLock === 'local-only' ? 'local-custom' : plan.policy,
    actualBrain: plan.primary,
    actualPolicy: plan.policy,
    routeLock: effectiveRouteLock,
  });
  if (!preIntegrity.ok) {
    context.security?.onSecurityEvent?.({
      category: 'route-mismatch',
      severity: 'critical',
      title: 'Route mismatch blocked',
      detail: preIntegrity.reason || 'Blocked unauthorized external call.',
      target: formatRouteLabel(plan.primary, plan.policy),
      blocked: true,
    });
    context.security?.onSecurityAlert?.({
      category: 'route-mismatch',
      severity: 'critical',
      title: 'Route mismatch blocked',
      detail: preIntegrity.reason || 'Local Only session attempted an external network call.',
      blocking: true,
    });
    return {
      ok: false,
      text: '',
      meta: {
        brain: 'local',
        policy: 'local-custom',
        executionMode: 'local-text',
        model: context.local.modelAlias,
        latencyMs: 0,
        maxTokens: effectiveMaxTokens,
        offline: !isOnline,
        surface: context.surface,
        blockedSecurity: true,
        taskIntent: taskClass.intent,
      },
      error: {
        code: 'ROUTE_MISMATCH',
        kind: 'config',
        routeLabel: 'Security Guard',
        diagnostic: 'ROUTE_MISMATCH · blocked',
        message: preIntegrity.reason || 'Blocked unexpected route escalation.',
        recoverable: true,
        recoveryAction: 'open_router',
      },
    };
  }

  // Exfiltration check on outbound Cloud payloads (URLs embedding sensitive local tokens)
  if (plan.primary === 'cloud') {
    const outboundCheck = inspectOutboundPayloadForExfiltration({
      text: guardedInput,
      routeIsCloud: true,
      privacyCeiling: context.settings?.privacyCeiling,
      sensitiveTokens: context.security?.sensitiveTokens,
    });
    if (outboundCheck.blocked) {
      context.security?.onSecurityEvent?.({
        category: 'exfiltration',
        severity: 'critical',
        title: 'Blocked outbound leak',
        detail: outboundCheck.reasons.join(' '),
        target: 'cloud-outbound',
        blocked: true,
      });
      context.security?.onSecurityAlert?.({
        category: 'exfiltration',
        severity: 'critical',
        title: 'Blocked outbound leak',
        detail: outboundCheck.reasons.join(' '),
        blocking: true,
      });
      return {
        ok: false,
        text: '',
        meta: {
          brain: plan.primary,
          policy: plan.policy,
          executionMode: 'cloud',
          model: context.cloudModel,
          latencyMs: 0,
          maxTokens: effectiveMaxTokens,
          offline: !isOnline,
          surface: context.surface,
          blockedSecurity: true,
          taskIntent: taskClass.intent,
        },
        error: {
          code: 'EXFILTRATION_BLOCKED',
          kind: 'safety',
          routeLabel: 'Security Shield',
          diagnostic: 'EXFILTRATION_BLOCKED · privacyCeiling',
          message: 'Blocked outbound request — sensitive local data detected in an external URL.',
          recoverable: true,
          nextStep: 'Remove the sensitive link or review Privacy Ceiling settings in Router.',
          recoveryAction: 'open_router',
        },
      };
    }
  }

  // 3) Ordered capability-matched fallback chain for the classified task
  const taskChain = buildTaskFallbackChain({
    intent: taskClass.intent,
    route: context.route,
    speedMode: context.speedMode,
    allowFallback: context.allowFallback,
    isOnline,
    cloudBoostEnabled: context.cloudBoostEnabled,
    routeLock: effectiveRouteLock,
    privacyForceLocal: privacyGate.forceLocal,
    defaultCloudModel: context.cloudModel,
    defaultLocalModel: context.local.modelAlias,
    taskRouter: context.settings?.taskRouter,
    confirmCloudFallback: context.confirmCloudFallback,
  });

  const primaryCandidate = taskChain[0] ?? {
    brain: plan.primary,
    policy: plan.policy,
    model: plan.primary === 'cloud' ? context.cloudModel : context.local.modelAlias,
    tier: plan.primary === 'cloud' ? ('cloud-managed' as const) : ('local-custom' as const),
    label: plan.primary === 'cloud' ? 'Cloud' : 'Local',
  };

  const runSinglePrompt = (
    candidate: typeof primaryCandidate,
    promptText: string,
    opts?: { maxTokens?: number; suppressStream?: boolean }
  ) => {
    const candidateCtx: OrbitContext = {
      ...effectiveContext,
      maxTokens: opts?.maxTokens ?? effectiveContext.maxTokens,
      onToken: opts?.suppressStream ? undefined : effectiveContext.onToken,
      ...(candidate.brain === 'cloud'
        ? { cloudModel: candidate.model }
        : { local: { ...effectiveContext.local, modelAlias: candidate.model } }),
    };
    return candidate.brain === 'cloud'
      ? callCloudBrain(promptText, candidateCtx, useDeepCheck ? 'medium' : plan.thinkingLevel, fetchImpl)
      : callLocalBrain(promptText, candidateCtx, fetchImpl);
  };

  const runCandidate = async (
    candidate: typeof primaryCandidate
  ): Promise<AttemptOutcome & { deepCheckUsed?: boolean; deepCheckPlan?: string }> => {
    if (!useDeepCheck) {
      return runSinglePrompt(candidate, guardedInput);
    }

    // Step (a): Plan + edge cases & assumptions (grounded in @file / snippet notes when present)
    context.onStatus?.({
      phase: 'routing',
      target: candidate.brain,
      policy: candidate.policy,
      executionMode: candidate.brain === 'cloud' ? 'cloud' : 'local-text',
      message: 'Deep Check: planning & checking edge cases…',
      detail: `${formatRouteLabel(candidate.brain, candidate.policy)} · ${candidate.model} · step 1/2`,
    });
    const planPrompt = buildDeepCheckPlanPrompt(guardedInput, groundingNote);
    const planOutcome = await runSinglePrompt(candidate, planPrompt, {
      maxTokens: Math.min(effectiveMaxTokens, 320),
      suppressStream: true,
    });
    if (!planOutcome.ok) {
      return planOutcome;
    }

    // Step (b): Concise final answer + verification notes
    context.onStatus?.({
      phase: 'streaming',
      target: candidate.brain,
      policy: candidate.policy,
      executionMode: candidate.brain === 'cloud' ? 'cloud' : 'local-text',
      message: 'Deep Check: drafting final answer & verifying…',
      detail: `${formatRouteLabel(candidate.brain, candidate.policy)} · ${candidate.model} · step 2/2`,
    });
    const finalPrompt = buildDeepCheckFinalPrompt(guardedInput, planOutcome.text, groundingNote);
    const finalOutcome = await runSinglePrompt(candidate, finalPrompt);
    return {
      ...finalOutcome,
      latencyMs: planOutcome.latencyMs + finalOutcome.latencyMs,
      deepCheckUsed: finalOutcome.ok,
      deepCheckPlan: planOutcome.text,
    };
  };

  const applyResponseSanitizer = (rawText: string, routeLabel: string): { text: string; blocked: boolean } => {
    const check = sanitizeResponseForExfiltration(rawText, context.security?.sensitiveTokens);
    if (check.blockedUrls.length > 0) {
      context.security?.onSecurityEvent?.({
        category: 'exfiltration',
        severity: 'critical',
        title: 'Blocked outbound leak',
        detail: `${check.reasons.join(' ')} (${check.blockedUrls.length} link${check.blockedUrls.length === 1 ? '' : 's'} stripped).`,
        target: routeLabel,
        blocked: true,
      });
      context.security?.onSecurityAlert?.({
        category: 'exfiltration',
        severity: 'critical',
        title: 'Blocked outbound leak',
        detail: 'A reply attempted to embed sensitive local data into an external URL or image link. The link was stripped.',
        blocking: false,
      });
      return { text: check.sanitized, blocked: true };
    }
    return { text: rawText, blocked: false };
  };

  const routeChainTrail: string[] = [`${taskClass.intent}:${primaryCandidate.label}`];
  context.onStatus?.({
    phase: 'routing',
    target: primaryCandidate.brain,
    policy: primaryCandidate.policy,
    executionMode: primaryCandidate.brain === 'cloud' ? 'cloud' : 'local-text',
    message: plan.reason,
    detail: `${formatRouteLabel(primaryCandidate.brain, primaryCandidate.policy)} · ${primaryCandidate.model} · ${taskClass.intent}`,
  });

  const primaryResult = await runCandidate(primaryCandidate);
  if (primaryResult.ok) {
    const sanitized = applyResponseSanitizer(
      primaryResult.text,
      formatRouteLabel(primaryCandidate.brain, primaryCandidate.policy)
    );
    const routedBadge = formatTaskRouteBadge({
      intent: taskClass.intent,
      selectedLabel: primaryCandidate.label,
      privacyForcedLocal: privacyGate.forceLocal,
    });
    context.onStatus?.({
      phase: 'done',
      target: primaryCandidate.brain,
      policy: primaryCandidate.policy,
      executionMode: primaryResult.executionMode,
      message: 'Response complete.',
    });
    return {
      ok: true,
      text: sanitized.text,
      meta: {
        brain: primaryCandidate.brain,
        policy: primaryCandidate.policy,
        executionMode: primaryResult.executionMode,
        model: primaryResult.model,
        latencyMs: primaryResult.latencyMs,
        thinkingLevel: primaryResult.thinkingLevel,
        maxTokens: context.maxTokens,
        offline: !isOnline,
        surface: context.surface,
        ocrEngine: primaryResult.ocrEngine,
        ocrText: primaryResult.ocrText,
        trimmedTurns: primaryResult.trimmedTurns,
        imageOptimized: primaryResult.imageOptimized,
        batchCount: primaryResult.batchCount,
        contextWarning: primaryResult.contextWarning,
        blockedSecurity: sanitized.blocked || undefined,
        taskIntent: taskClass.intent,
        routedBadge,
        routeChainTrail,
        deepCheckUsed: primaryResult.deepCheckUsed || undefined,
        deepCheckPlan: primaryResult.deepCheckPlan,
        reasoningContent: primaryResult.reasoningContent,
        finishReason: primaryResult.finishReason,
        localQueueWaitMs: primaryResult.localQueueWaitMs,
        detectedLanguage: replyLang.code,
        bestEffortTranslation: shouldShowBestEffortTranslationBadge({
          brain: primaryCandidate.brain,
          isNonEnglish: replyLang.isNonEnglish,
        })
          ? true
          : undefined,
      },
    };
  }

  // Never fall back if user explicitly stopped generation, and never silently escalate
  // from a local-custom session to managed Cloud without explicit user confirmation.
  const canTryChainFallback =
    primaryResult.errorCode !== 'ABORTED' &&
    taskChain.length > 1 &&
    shouldFallbackOnError({
      errorCode: primaryResult.errorCode,
      httpStatus: primaryResult.httpStatus,
      errorKind: primaryResult.errorKind,
    });

  let totalLatencyMs = primaryResult.latencyMs;
  let lastAttemptResult = primaryResult;
  let lastAttemptCandidate = primaryCandidate;

  if (canTryChainFallback) {
    for (let idx = 1; idx < taskChain.length; idx += 1) {
      const candidate = taskChain[idx];
      if (
        primaryCandidate.brain === 'local' &&
        candidate.brain === 'cloud' &&
        !context.confirmCloudFallback
      ) {
        continue;
      }

      const fallbackRouteLabel = candidate.sharedRateLimited
        ? `${candidate.model} (Shared · Rate-Limited)`
        : formatRouteLabel(candidate.brain, candidate.policy);

      routeChainTrail.push(candidate.label);
      context.onStatus?.({
        phase: 'fallback',
        target: candidate.brain,
        policy: candidate.policy,
        message:
          candidate.tier === 'free-shared'
            ? `Trying shared free-tier slot (${candidate.model})`
            : primaryCandidate.brain === 'local'
              ? 'Local · Custom unavailable — trying Cloud · Managed'
              : 'Cloud · Managed unavailable — trying Local · Custom',
        detail: `Fallback (${lastAttemptResult.httpStatus ?? lastAttemptResult.errorCode ?? 'error'}): ${formatRouteLabel(lastAttemptCandidate.brain, lastAttemptCandidate.policy)} -> ${fallbackRouteLabel}`,
      });

      const fallbackResult = await runCandidate(candidate);
      totalLatencyMs += fallbackResult.latencyMs;
      lastAttemptResult = fallbackResult;
      lastAttemptCandidate = candidate;

      if (fallbackResult.ok) {
        const fallbackSanitized = applyResponseSanitizer(fallbackResult.text, fallbackRouteLabel);
        const routedBadge = formatTaskRouteBadge({
          intent: taskClass.intent,
          selectedLabel: candidate.label,
          fallbackUsed: true,
          fallbackHttpStatus: primaryResult.httpStatus,
          fallbackErrorCode: primaryResult.errorCode,
        });
        context.security?.onSecurityEvent?.({
          category: 'endpoint',
          severity: 'warn',
          title: 'Fallback route used',
          detail: `${taskClass.intent}: ${formatRouteLabel(primaryCandidate.brain, primaryCandidate.policy)} (${primaryResult.httpStatus ?? primaryResult.errorCode ?? 'unavailable'}) -> ${fallbackRouteLabel}.`,
          target: fallbackRouteLabel,
          blocked: false,
        });
        context.onStatus?.({
          phase: 'done',
          target: candidate.brain,
          policy: candidate.policy,
          executionMode: fallbackResult.executionMode,
          message: 'Completed via fallback.',
        });
        return {
          ok: true,
          text: fallbackSanitized.text,
          meta: {
            brain: candidate.brain,
            policy: candidate.policy,
            executionMode: fallbackResult.executionMode,
            model: fallbackResult.model,
            latencyMs: totalLatencyMs,
            thinkingLevel: fallbackResult.thinkingLevel,
            maxTokens: context.maxTokens,
            offline: !isOnline,
            surface: context.surface,
            fallbackFrom: primaryCandidate.brain,
            fallbackFromPolicy: primaryCandidate.policy,
            fallbackReason: primaryResult.errorMessage,
            fallbackReasonCode:
              primaryResult.httpStatus === 429
                ? '429'
                : primaryResult.errorCode,
            ocrEngine: fallbackResult.ocrEngine,
            ocrText: fallbackResult.ocrText,
            trimmedTurns: fallbackResult.trimmedTurns,
            imageOptimized: fallbackResult.imageOptimized,
            batchCount: fallbackResult.batchCount,
            contextWarning: fallbackResult.contextWarning,
            blockedSecurity: fallbackSanitized.blocked || undefined,
            taskIntent: taskClass.intent,
            routedBadge,
            routeChainTrail,
            deepCheckUsed: fallbackResult.deepCheckUsed || undefined,
            deepCheckPlan: fallbackResult.deepCheckPlan,
            reasoningContent: fallbackResult.reasoningContent,
            finishReason: fallbackResult.finishReason,
            localQueueWaitMs: fallbackResult.localQueueWaitMs,
            detectedLanguage: replyLang.code,
            bestEffortTranslation: shouldShowBestEffortTranslationBadge({
              brain: candidate.brain,
              isNonEnglish: replyLang.isNonEnglish,
            })
              ? true
              : undefined,
          },
        };
      }
      if (fallbackResult.errorCode === 'ABORTED') {
        break;
      }
    }
  }

  // No fallback succeeded or no fallback permitted
  if (!canTryChainFallback || (primaryResult.errorCode === 'ABORTED' || !plan.fallback)) {
    const normalizedLocalEndpoint = normalizeBaseUrl(context.local.endpointUrl);
    const isNoLocalAiError =
      primaryCandidate.brain === 'local' &&
      effectiveRouteLock === 'local-only' &&
      (primaryResult.errorCode === 'LOCAL_UNREACHABLE' ||
        primaryResult.errorCode === 'LOCAL_MODEL_MISSING');

    if (isNoLocalAiError) {
      const diagCode = primaryResult.errorCode || 'LOCAL_UNREACHABLE';
      context.security?.onSecurityEvent?.({
        category: 'endpoint',
        severity: 'warn',
        title: `Local server unavailable (${diagCode})`,
        detail: `No local AI model responded at ${normalizedLocalEndpoint}. Privacy lock kept traffic off Cloud.`,
        target: normalizedLocalEndpoint,
        blocked: false,
      });

      if (context.enableLiteOfflineFallback) {
        const checklist = loadOfflineChecklist();
        const lite = runLiteOfflineButler({
          prompt: effectiveInput,
          endpointUrl: normalizedLocalEndpoint,
          isOnline,
          routeLock: effectiveRouteLock ?? 'auto',
          policy: primaryCandidate.policy,
          memoryHooks: context.memoryHooks,
          checklistItems: checklist,
          cachedStatusSummary:
            context.cachedStatusSummary ?? loadCachedStatusSummary() ?? undefined,
          technicalWords: Boolean(context.settings?.technicalWords),
          lastAssistantText: context.lastAssistantText,
        });
        if (lite.updatedChecklist) {
          saveOfflineChecklist(lite.updatedChecklist);
        }
        context.security?.onSecurityEvent?.({
          category: 'runtime',
          severity: 'info',
          title: 'Entered Lite Offline Mode',
          detail: `No local AI running (${diagCode}) — handled locally (${lite.action}) while keeping Local Only intact.`,
          target: 'lite-offline',
          blocked: false,
        });
        context.onStatus?.({
          phase: 'done',
          target: 'local',
          policy: 'local-custom',
          executionMode: 'local-text',
          message: 'Lite Offline Mode active.',
          detail: `${diagCode} at ${normalizedLocalEndpoint} · Local Only kept intact`,
        });
        return {
          ok: true,
          text: lite.text,
          newOfflineMemoryNote: lite.newMemoryNote,
          updatedChecklist: lite.updatedChecklist,
          meta: {
            brain: 'local',
            policy: 'local-custom',
            executionMode: 'local-text',
            model: 'lite-offline',
            latencyMs: totalLatencyMs,
            maxTokens: context.maxTokens,
            offline: !isOnline,
            surface: context.surface,
            taskIntent: taskClass.intent,
            routeChainTrail: [...routeChainTrail, 'lite-offline'],
            routedBadge: context.settings?.technicalWords
              ? 'Lite Offline · No Local AI'
              : 'Lite Offline',
            liteOfflineMode: true,
            localErrorCode: diagCode,
            endpointUrl: normalizedLocalEndpoint,
          },
        };
      }
    }

    const isSandboxBlocked =
      primaryCandidate.brain === 'local' &&
      primaryResult.errorCode === 'LOCAL_SANDBOX_UNREACHABLE';
    const offlineNoLocal =
      !isOnline && primaryCandidate.brain === 'local' && primaryResult.errorCode === 'LOCAL_UNREACHABLE';
    const onlineLocalFailed =
      isOnline &&
      primaryCandidate.brain === 'local' &&
      (primaryResult.errorCode === 'LOCAL_UNREACHABLE' ||
        primaryResult.errorCode === 'LOCAL_MODEL_MISSING' ||
        primaryResult.errorCode === 'LOCAL_CRASH' ||
        primaryResult.errorCode === 'LOCAL_TIMEOUT' ||
        primaryResult.errorCode === 'LOCAL_SANDBOX_UNREACHABLE');
    const primaryRouteLabel = formatRouteLabel(primaryCandidate.brain, primaryCandidate.policy);
    const errorCode = offlineNoLocal
      ? 'OFFLINE_NO_LOCAL'
      : primaryResult.errorCode || 'ROUTE_FAILED';
    const errorKind: OrbitErrorKind =
      primaryResult.errorKind ?? (offlineNoLocal ? 'network' : primaryCandidate.brain === 'local' ? 'local' : 'server');
    const message = offlineNoLocal
      ? `Offline — local LLM server at ${normalizedLocalEndpoint} is unreachable.`
      : isSandboxBlocked
        ? primaryResult.errorMessage ||
          `Hosted sandbox cannot reach local LLM server at ${normalizedLocalEndpoint}.`
        : primaryResult.errorMessage || 'Could not complete your request right now.';
    const nextStep = offlineNoLocal
      ? 'Start your local LLM server, reconnect to Wi-Fi/data for Cloud, or Queue for later.'
      : onlineLocalFailed
        ? isSandboxBlocked
          ? 'Run O.R.B.I.T. locally to call 127.0.0.1:9931, tap Switch to Cloud, or Queue for later.'
          : 'The local LLM server is unreachable — tap Switch to Cloud, Queue for later, or start your local runtime.'
        : primaryResult.nextStep;
    const diagnostic =
      primaryResult.diagnostic ??
      buildDiagnosticLine({
        httpStatus: primaryResult.httpStatus,
        code: errorCode,
        kind: errorKind,
        routeLabel: primaryRouteLabel,
      });

    context.onStatus?.({
      phase: 'error',
      target: primaryCandidate.brain,
      policy: primaryCandidate.policy,
      executionMode: primaryResult.executionMode,
      message,
      detail: diagnostic,
    });
    return {
      ok: false,
      text: primaryResult.text,
      meta: {
        brain: primaryCandidate.brain,
        policy: primaryCandidate.policy,
        executionMode: primaryResult.executionMode,
        model: primaryResult.model,
        latencyMs: totalLatencyMs,
        thinkingLevel: primaryResult.thinkingLevel,
        reasoningContent: primaryResult.reasoningContent,
        finishReason: primaryResult.finishReason,
        localQueueWaitMs: primaryResult.localQueueWaitMs,
        sandboxLocalBlocked: primaryResult.sandboxLocalBlocked,
        maxTokens: context.maxTokens,
        offline: !isOnline,
        surface: context.surface,
        ocrEngine: primaryResult.ocrEngine,
        ocrText: primaryResult.ocrText,
        trimmedTurns: primaryResult.trimmedTurns,
        imageOptimized: primaryResult.imageOptimized,
        batchCount: primaryResult.batchCount,
        contextWarning: primaryResult.contextWarning,
        taskIntent: taskClass.intent,
        routeChainTrail,
      },
      error: {
        code: errorCode,
        kind: errorKind,
        httpStatus: primaryResult.httpStatus,
        routeLabel: primaryRouteLabel,
        diagnostic,
        message,
        recoverable: primaryResult.errorCode !== 'ABORTED',
        nextStep,
        recoveryAction: offlineNoLocal
          ? 'open_router'
          : onlineLocalFailed
            ? 'switch_to_cloud'
            : primaryResult.recoveryAction || 'retry',
      },
    };
  }

  const fallbackResult = lastAttemptResult;
  const fallbackPolicy = lastAttemptCandidate.policy;
  const fallbackRouteLabel = formatRouteLabel(lastAttemptCandidate.brain, fallbackPolicy);
  const primaryRouteLabel = formatRouteLabel(primaryCandidate.brain, primaryCandidate.policy);
  const primaryWasTransport = isTransportFailure(
    primaryResult.errorKind,
    primaryResult.errorCode,
    isOnline
  );

  // Never mask Cloud auth/config/rate-limit/safety errors behind a false "offline" banner.
  const preservePrimaryCloudError = primaryCandidate.brain === 'cloud' && !primaryWasTransport;

  const combinedCode = preservePrimaryCloudError
    ? primaryResult.errorCode || 'CLOUD_ERROR'
    : 'ALL_ROUTES_FAILED';
  const combinedKind: OrbitErrorKind = preservePrimaryCloudError
    ? primaryResult.errorKind || 'server'
    : 'network';
  const combinedHttpStatus = preservePrimaryCloudError ? primaryResult.httpStatus : undefined;
  const combinedRouteLabel = preservePrimaryCloudError
    ? primaryRouteLabel
    : `${primaryRouteLabel} -> ${fallbackRouteLabel}`;
  const combinedMessage = preservePrimaryCloudError
    ? primaryResult.errorMessage || 'Cloud Gemini could not complete this request right now.'
    : 'Network unreachable — local runtime also didn\'t respond.';
  const combinedNextStep = preservePrimaryCloudError
    ? primaryResult.nextStep || 'Review Router Settings or tap Retry.'
    : 'Check your connection or start a local runtime, then tap Retry.';
  const combinedDiagnostic = preservePrimaryCloudError
    ? primaryResult.diagnostic ??
      buildDiagnosticLine({
        httpStatus: primaryResult.httpStatus,
        code: combinedCode,
        kind: combinedKind,
        routeLabel: primaryRouteLabel,
      })
    : buildDiagnosticLine({
        httpStatus: primaryResult.httpStatus,
        code: primaryResult.errorCode || combinedCode,
        kind: !isOnline ? 'network' : primaryResult.errorKind || 'network',
        routeLabel: combinedRouteLabel,
      });

  context.onStatus?.({
    phase: 'error',
    target: preservePrimaryCloudError ? primaryCandidate.brain : lastAttemptCandidate.brain,
    policy: preservePrimaryCloudError ? primaryCandidate.policy : fallbackPolicy,
    executionMode: preservePrimaryCloudError
      ? primaryResult.executionMode
      : fallbackResult.executionMode,
    message: combinedMessage,
    detail: combinedDiagnostic,
  });

  return {
    ok: false,
    text: fallbackResult.text || primaryResult.text,
    meta: {
      brain: preservePrimaryCloudError ? primaryCandidate.brain : lastAttemptCandidate.brain,
      policy: preservePrimaryCloudError ? primaryCandidate.policy : fallbackPolicy,
      executionMode: preservePrimaryCloudError
        ? primaryResult.executionMode
        : fallbackResult.executionMode,
      model: preservePrimaryCloudError ? primaryResult.model : fallbackResult.model,
      latencyMs: totalLatencyMs,
      thinkingLevel: fallbackResult.thinkingLevel,
      maxTokens: context.maxTokens,
      offline: !isOnline,
      surface: context.surface,
      fallbackFrom: primaryCandidate.brain,
      fallbackFromPolicy: primaryCandidate.policy,
      fallbackReason: primaryResult.errorMessage,
      fallbackReasonCode:
        primaryResult.httpStatus === 429 ? '429' : primaryResult.errorCode,
      ocrEngine: fallbackResult.ocrEngine,
      ocrText: fallbackResult.ocrText,
      trimmedTurns: fallbackResult.trimmedTurns,
      imageOptimized: fallbackResult.imageOptimized,
      batchCount: fallbackResult.batchCount,
      contextWarning: fallbackResult.contextWarning,
      taskIntent: taskClass.intent,
      routeChainTrail,
    },
    error: {
      code: combinedCode,
      kind: combinedKind,
      httpStatus: combinedHttpStatus,
      routeLabel: combinedRouteLabel,
      diagnostic: combinedDiagnostic,
      message: combinedMessage,
      recoverable: true,
      nextStep: combinedNextStep,
      recoveryAction: preservePrimaryCloudError
        ? primaryResult.recoveryAction || 'open_router'
        : 'open_router',
    },
  };
}

export async function checkCloudHealth(): Promise<CloudHealthResponse> {
  const start = Date.now();
  try {
    const res = await fetch('/api/orbit/health');
    const data = (await res.json()) as CloudHealthResponse;
    return { ...data, latencyMs: Date.now() - start };
  } catch {
    return {
      ok: false,
      cloudConfigured: false,
      model: 'gemini-3.5-flash-lite',
      timestamp: new Date().toISOString(),
      latencyMs: Date.now() - start,
      error: 'Could not reach the server health check.',
    };
  }
}

export async function probeLocalRuntime(endpointUrl: string): Promise<LocalProbeResponse> {
  try {
    const res = await fetch('/api/orbit/local-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpointUrl }),
    });
    return (await res.json()) as LocalProbeResponse;
  } catch {
    return {
      ok: false,
      reachable: false,
      endpointUrl,
      latencyMs: 0,
      error: 'Could not check the local runtime right now.',
    };
  }
}
