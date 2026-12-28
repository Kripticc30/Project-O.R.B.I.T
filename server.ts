import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, type LiveServerMessage, Modality } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import { buildSystemInstruction, clampSilenceDelayMs } from './src/orbit/context';
import { buildLocalApiUrl, isSafeLocalEndpoint, normalizeBaseUrl } from './src/orbit/router';
import type { MemoryHook, OrbitSurface } from './src/orbit/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const DEFAULT_CLOUD_MODEL = 'gemini-3.5-flash-lite';
const MAX_IMAGE_BASE64_BYTES = 4 * 1024 * 1024; // ~3 MB decoded binary cap per image
const MAX_TOTAL_IMAGE_BASE64_BYTES = 14 * 1024 * 1024; // Safe batch ceiling
const MAX_BATCH_IMAGES = 6;

const ALLOWED_MODELS = new Set(['gemini-helium', 'gemini-3.5-flash-lite']);
const ALLOWED_SURFACES = new Set<OrbitSurface>(['pc', 'phone', 'commute']);
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const LIVE_VOICE_MODEL = 'gemini-4-live';
const ALLOWED_LIVE_VOICES = new Set(['Charon', 'Orus', 'Fenrir', 'Puck', 'Kore', 'Zephyr']);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
}

// Live API (BidiGenerateContent) requires v1beta at module scope
const liveAi: GoogleGenAI | null = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
    })
  : null;

function sendSseEvent(res: Response, payload: Record<string, unknown>): void {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
}

function mapApiError(err: unknown): { code: string; message: string; status?: number } {
  const raw = err instanceof Error ? err.message : String(err);
  const parsedStatus =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  const status = Number.isFinite(parsedStatus) ? parsedStatus : undefined;

  if (status === 413 || /payload too large|entity too large/i.test(raw)) {
    return {
      code: 'IMAGE_TOO_LARGE',
      message: 'That image is too large to process right now.',
      status: 413,
    };
  }
  if (/SAFETY|PROHIBITED|CONTENT_FILTER|BLOCKED/i.test(raw)) {
    return {
      code: 'SAFETY_BLOCKED',
      message: 'Cloud Gemini filtered this response under its Managed safety policy.',
      status,
    };
  }
  if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID|unauthenticated/i.test(raw)) {
    return {
      code: 'API_KEY_INVALID',
      message: 'Cloud Gemini auth failed — check API key or proxy config.',
      status: status ?? 401,
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return {
      code: 'RESOURCE_EXHAUSTED',
      message: 'Cloud Gemini rate-limited — retry shortly.',
      status: 429,
    };
  }
  if (status === 503 || status === 502 || status === 504 || /UNAVAILABLE|overloaded|high demand/i.test(raw)) {
    return {
      code: 'CLOUD_OVERLOADED',
      message: 'Cloud Gemini is temporarily busy or unavailable.',
      status: status ?? 503,
    };
  }
  if (/DEADLINE_EXCEEDED|timed out|timeout/i.test(raw)) {
    return {
      code: 'CLOUD_TIMEOUT',
      message: 'Cloud Gemini timed out before finishing the reply.',
      status: 504,
    };
  }
  if (/exceed_context|token limit|too many tokens|context length/i.test(raw)) {
    return {
      code: 'CONTEXT_OVERFLOW',
      message: 'This conversation is too long for the model.',
      status: status ?? 400,
    };
  }
  if (status === 404 || /NOT_FOUND|model.*not.*found/i.test(raw)) {
    return {
      code: 'MODEL_NOT_FOUND',
      message: 'Cloud route misconfigured — verify /api endpoint or base URL.',
      status: 404,
    };
  }
  return {
    code: 'CLOUD_ERROR',
    message: 'Cloud Gemini could not answer right now.',
    status,
  };
}

function formatConversationPrompt(
  input: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>
): string {
  const cleanHistory = history
    .filter(
      (msg) =>
        (msg.role === 'user' || msg.role === 'assistant') &&
        typeof msg.content === 'string' &&
        msg.content.trim().length > 0
    )
    .slice(-10);

  if (cleanHistory.length === 0) {
    return input;
  }

  const transcript = cleanHistory
    .map((msg) => `${msg.role === 'user' ? 'Xyrelle' : 'O.R.B.I.T.'}: ${msg.content.trim()}`)
    .join('\n\n');

  return `Recent context:\n${transcript}\n\nLatest message from Xyrelle:\n${input}`;
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  // Clean JSON parse error handler so oversized payloads return plain English
  app.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({
        code: 'IMAGE_TOO_LARGE',
        error: 'That image is too large to send right now.',
      });
      return;
    }
    next(err);
  });

  app.get('/api/orbit/health', (_req: Request, res: Response) => {
    const cloudConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      ok: true,
      cloudConfigured,
      model: DEFAULT_CLOUD_MODEL,
      policy: 'managed',
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/orbit/local-probe', async (req: Request, res: Response) => {
    const endpointUrl =
      typeof req.body?.endpointUrl === 'string'
        ? normalizeBaseUrl(req.body.endpointUrl)
        : 'http://127.0.0.1:9931';

    if (!isSafeLocalEndpoint(endpointUrl)) {
      res.status(400).json({
        ok: false,
        reachable: false,
        endpointUrl,
        latencyMs: 0,
        error: 'Only localhost, private LAN, or Radmin VPN addresses can be checked.',
      });
      return;
    }

    const originHeader = String(req.headers.origin || req.headers['x-forwarded-host'] || '').toLowerCase();
    const isRemoteHostedOrigin =
      Boolean(originHeader) &&
      !originHeader.includes('127.0.0.1') &&
      !originHeader.includes('localhost');
    const isTargetLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(
      endpointUrl
    );
    if (isRemoteHostedOrigin && isTargetLoopback && Boolean(process.env.K_SERVICE)) {
      res.json({
        ok: false,
        reachable: false,
        sandboxBlocked: true,
        endpointUrl,
        latencyMs: 0,
        error: `Hosted sandbox cannot reach ${endpointUrl} on your device. Run O.R.B.I.T. locally or switch to Cloud.`,
      });
      return;
    }

    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const modelsUrl = buildLocalApiUrl(endpointUrl, 'models');

    try {
      const response = await fetch(modelsUrl, {
        method: 'GET',
        signal: controller.signal,
      });

      const latencyMs = Date.now() - start;
      if (!response.ok) {
        res.json({
          ok: false,
          reachable: false,
          endpointUrl,
          latencyMs,
          error: `Server responded with status ${response.status}.`,
        });
        return;
      }

      let parsed: { data?: Array<{ id?: string }>; object?: string; models?: unknown } | null = null;
      try {
        parsed = (await response.json()) as {
          data?: Array<{ id?: string }>;
          object?: string;
          models?: unknown;
        };
      } catch {
        parsed = null;
      }
      if (!parsed || (!Array.isArray(parsed.data) && !Array.isArray(parsed.models) && parsed.object !== 'list')) {
        res.json({
          ok: false,
          reachable: false,
          endpointUrl,
          latencyMs,
          error: 'Port responded, but it is not an OpenAI-compatible local AI server.',
        });
        return;
      }
      const models = Array.isArray(parsed.data)
        ? parsed.data.map((item) => item.id).filter((id): id is string => Boolean(id))
        : [];

      res.json({
        ok: true,
        reachable: true,
        endpointUrl,
        latencyMs,
        models,
      });
    } catch (err) {
      const latencyMs = Date.now() - start;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      res.json({
        ok: false,
        reachable: false,
        endpointUrl,
        latencyMs,
        error: isAbort
          ? 'Timed out — no local model server responded.'
          : 'No local model server is listening at that address.',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.post('/api/orbit/stream', async (req: Request, res: Response) => {
    const rawInput = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    const rawAttachment = req.body?.attachment as
      | { mimeType?: string; data?: string; name?: string }
      | undefined;
    const rawAttachments = Array.isArray(req.body?.attachments)
      ? (req.body.attachments as Array<{ mimeType?: string; data?: string; name?: string }>)
      : [];

    const incomingImages = rawAttachments.length > 0
      ? rawAttachments.filter((item) => Boolean(item && item.data)).slice(0, MAX_BATCH_IMAGES)
      : rawAttachment?.data
        ? [rawAttachment]
        : [];

    if (!rawInput && incomingImages.length === 0) {
      res.status(400).json({
        code: 'EMPTY_INPUT',
        error: 'Type a message or attach an image first.',
      });
      return;
    }

    let totalBase64Bytes = 0;
    for (const img of incomingImages) {
      const mime = String(img.mimeType || '').toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mime)) {
        res.status(400).json({
          code: 'IMAGE_UNSUPPORTED',
          error: 'Please use standard PNG, JPG, WebP, or GIF images.',
        });
        return;
      }
      const len = String(img.data || '').length;
      if (len > MAX_IMAGE_BASE64_BYTES) {
        res.status(413).json({
          code: 'IMAGE_TOO_LARGE',
          error: 'One of the attached images is too large to send right now.',
        });
        return;
      }
      totalBase64Bytes += len;
    }

    if (totalBase64Bytes > MAX_TOTAL_IMAGE_BASE64_BYTES) {
      res.status(413).json({
        code: 'IMAGE_TOO_LARGE',
        error: 'This image batch is too large to send right now.',
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(401).json({
        code: 'MISSING_API_KEY',
        error: 'Cloud Gemini auth failed — check API key or proxy config.',
        status: 401,
      });
      return;
    }

    const requestedModel =
      typeof req.body?.cloudModel === 'string' ? req.body.cloudModel.trim() : DEFAULT_CLOUD_MODEL;
    const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_CLOUD_MODEL;

    const rawSurface = typeof req.body?.surface === 'string' ? req.body.surface : 'pc';
    const surface: OrbitSurface = ALLOWED_SURFACES.has(rawSurface as OrbitSurface)
      ? (rawSurface as OrbitSurface)
      : 'pc';

    const thinkingLevel: 'low' | 'medium' | 'minimal' =
      req.body?.thinkingLevel === 'medium'
        ? 'medium'
        : req.body?.thinkingLevel === 'minimal'
          ? 'minimal'
          : 'low';

    const memoryHooks: MemoryHook[] = Array.isArray(req.body?.memoryHooks)
      ? req.body.memoryHooks.slice(0, 40)
      : [];

    const extraRules: string[] = Array.isArray(req.body?.systemRules)
      ? req.body.systemRules.filter((r: unknown): r is string => typeof r === 'string').slice(0, 20)
      : [];

    const history = Array.isArray(req.body?.history) ? req.body.history : [];

    const maxTokens =
      typeof req.body?.maxTokens === 'number' && Number.isFinite(req.body.maxTokens)
        ? Math.min(1024, Math.max(96, Math.round(req.body.maxTokens)))
        : 384;

    const systemInstruction = `${buildSystemInstruction({
      surface,
      memoryHooks,
      extraRules,
    })}\n\nResponse budget: aim to stay concise and within roughly ${maxTokens} tokens unless the user explicitly asks for full code or a deep dive.`;

    const defaultImagePrompt =
      incomingImages.length > 1
        ? `Please analyze these ${incomingImages.length} images in sequence (#1 through #${incomingImages.length}).`
        : 'Please analyze the attached image.';
    const userPromptWithBatchNote =
      incomingImages.length > 1 && rawInput
        ? `${rawInput}\n\n[Note: ${incomingImages.length} attached images are provided in order #1 through #${incomingImages.length}.]`
        : rawInput || defaultImagePrompt;

    const promptText = formatConversationPrompt(userPromptWithBatchNote, history);

    const interactionInput =
      incomingImages.length > 0
        ? [
            ...incomingImages.map((img) => ({
              type: 'image' as const,
              mime_type: String(img.mimeType || 'image/jpeg'),
              data: String(img.data || ''),
            })),
            {
              type: 'text' as const,
              text: promptText,
            },
          ]
        : promptText;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    sendSseEvent(res, { type: 'meta', model, policy: 'managed', thinkingLevel, surface });

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    try {
      const effectiveThinkingLevel =
        model === 'gemini-3.5-flash-lite' && thinkingLevel === 'low' ? 'minimal' : thinkingLevel;

      const stream = await ai.interactions.create({
        model,
        input: interactionInput,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: effectiveThinkingLevel,
        },
        stream: true,
        store: false,
      });

      let emittedText = false;
      let streamErrorCode: string | null = null;
      let streamErrorMessage: string | null = null;
      let streamErrorStatus: number | undefined;

      for await (const event of stream) {
        if (clientClosed || res.writableEnded) break;
        if (
          event.event_type === 'step.delta' &&
          event.delta.type === 'text' &&
          event.delta.text
        ) {
          emittedText = true;
          sendSseEvent(res, { type: 'delta', text: event.delta.text });
        } else if (event.event_type === 'error') {
          console.error('[orbit/stream] SSE error event:', event);
          const rawErr =
            'error' in event && event.error
              ? typeof event.error === 'string'
                ? event.error
                : (event.error as { message?: string }).message ?? 'Cloud stream error'
              : 'Cloud stream error';
          const mapped = mapApiError(new Error(rawErr));
          streamErrorCode = mapped.code;
          streamErrorMessage = mapped.message;
          streamErrorStatus = mapped.status;
          break;
        }
      }

      if (!clientClosed && !res.writableEnded) {
        if (streamErrorMessage) {
          sendSseEvent(res, {
            type: 'error',
            code: streamErrorCode || 'CLOUD_ERROR',
            status: streamErrorStatus,
            error: streamErrorMessage,
          });
        } else if (!emittedText) {
          sendSseEvent(res, {
            type: 'error',
            code: 'EMPTY_RESPONSE',
            error: 'Cloud Gemini returned an empty response. Try again shortly.',
          });
        } else {
          sendSseEvent(res, { type: 'done', model, policy: 'managed' });
        }
      }
    } catch (err) {
      console.error('[orbit/stream] Gemini error:', err);
      if (!clientClosed && !res.writableEnded) {
        const mapped = mapApiError(err);
        sendSseEvent(res, {
          type: 'error',
          code: mapped.code,
          status: mapped.status,
          error: mapped.message,
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, fs.existsSync(path.resolve(__dirname, 'index.html')) ? '.' : 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/api/orbit/live') {
      liveWss.handleUpgrade(req, socket, head, (ws) => {
        liveWss.emit('connection', ws, req);
      });
    }
  });

  liveWss.on('connection', (clientWs: WebSocket, req: http.IncomingMessage) => {
    if (!liveAi) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'MISSING_API_KEY',
          message: 'Cloud Live voice is not configured on this server.',
        })
      );
      clientWs.close(1008, 'Cloud key missing');
      return;
    }

    const reqUrl = new URL(req.url || '/api/orbit/live', 'http://localhost');
    const initialVoice = reqUrl.searchParams.get('voice') || 'Charon';
    const initialSurfaceRaw = reqUrl.searchParams.get('surface') || 'pc';
    const initialSurface: OrbitSurface = ALLOWED_SURFACES.has(initialSurfaceRaw as OrbitSurface)
      ? (initialSurfaceRaw as OrbitSurface)
      : 'pc';

    type LiveSession = Awaited<ReturnType<typeof liveAi.live.connect>>;
    let sessionPromise: Promise<LiveSession> | null = null;
    let activeSession: LiveSession | null = null;
    let closed = false;

    const sendJson = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === 1) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const startLiveSession = (opts: {
      voiceName?: string;
      surface?: OrbitSurface;
      silenceDurationMs?: number;
      memoryHooks?: MemoryHook[];
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    }) => {
      if (sessionPromise || closed) return;
      const chosenVoice = ALLOWED_LIVE_VOICES.has(opts.voiceName || '')
        ? (opts.voiceName as string)
        : ALLOWED_LIVE_VOICES.has(initialVoice)
          ? initialVoice
          : 'Charon';
      const chosenSurface = ALLOWED_SURFACES.has(opts.surface as OrbitSurface)
        ? (opts.surface as OrbitSurface)
        : initialSurface;
      const silenceDurationMs = clampSilenceDelayMs(opts.silenceDurationMs);
      const memoryHooks = Array.isArray(opts.memoryHooks) ? opts.memoryHooks.slice(0, 30) : [];
      const historyList = Array.isArray(opts.history) ? opts.history.slice(-6) : [];
      const historySummary =
        historyList.length > 0
          ? `\n\nRecent conversation context:\n${historyList
              .filter((m) => typeof m.content === 'string' && m.content.trim())
              .map((m) => `${m.role === 'user' ? 'User' : 'O.R.B.I.T.'}: ${m.content.trim()}`)
              .join('\n')}`
          : '';

      const systemInstruction = `${buildSystemInstruction({
        surface: chosenSurface,
        memoryHooks,
        voiceMode: true,
      })}${historySummary}`;

      sendJson({ type: 'status', phase: 'connecting', model: LIVE_VOICE_MODEL });

      sessionPromise = liveAi.live
        .connect({
          model: LIVE_VOICE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: chosenVoice },
              },
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                silenceDurationMs,
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              sendJson({ type: 'ready', model: LIVE_VOICE_MODEL, voice: chosenVoice });
            },
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                sendJson({ type: 'inputTranscript', text: content.inputTranscription.text });
              }
              if (content?.outputTranscription?.text) {
                sendJson({ type: 'outputTranscript', text: content.outputTranscription.text });
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  sendJson({ type: 'audio', data: part.inlineData.data });
                }
              }
              if (content?.interrupted) {
                sendJson({ type: 'interrupted' });
              }
              if (content?.turnComplete) {
                sendJson({ type: 'turnComplete' });
              }
            },
            onerror: (err: unknown) => {
              console.error('[orbit/live] session error:', err);
              const mapped = mapApiError(err);
              sendJson({ type: 'error', code: mapped.code, message: mapped.message });
            },
            onclose: () => {
              sendJson({ type: 'closed' });
            },
          },
        })
        .then((sess) => {
          activeSession = sess;
          if (closed) {
            sess.close();
          }
          return sess;
        })
        .catch((err) => {
          console.error('[orbit/live] connect failed:', err);
          const mapped = mapApiError(err);
          sendJson({ type: 'error', code: mapped.code, message: mapped.message });
          throw err;
        });
    };

    clientWs.on('message', (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          text?: string;
          voiceName?: string;
          surface?: OrbitSurface;
          silenceDurationMs?: number;
          memoryHooks?: MemoryHook[];
          history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        };

        if (msg.type === 'setup') {
          startLiveSession({
            voiceName: msg.voiceName,
            surface: msg.surface,
            silenceDurationMs: msg.silenceDurationMs,
            memoryHooks: msg.memoryHooks,
            history: msg.history,
          });
          return;
        }

        if (!sessionPromise) {
          startLiveSession({});
        }

        if (msg.type === 'audio' && msg.data) {
          sessionPromise
            ?.then((sess) => {
              if (!closed) {
                sess.sendRealtimeInput({
                  audio: { data: msg.data as string, mimeType: 'audio/pcm;rate=16000' },
                });
              }
            })
            .catch(() => {});
        } else if (msg.type === 'audioStreamEnd') {
          sessionPromise
            ?.then((sess) => {
              if (!closed) {
                sess.sendRealtimeInput({ audioStreamEnd: true });
              }
            })
            .catch(() => {});
        } else if (msg.type === 'text' && msg.text) {
          sessionPromise
            ?.then((sess) => {
              if (!closed) {
                sess.sendRealtimeInput({ text: msg.text as string });
              }
            })
            .catch(() => {});
        } else if (msg.type === 'end') {
          closed = true;
          activeSession?.close();
          clientWs.close();
        }
      } catch {
        // Ignore malformed control packet
      }
    });

    clientWs.on('close', () => {
      closed = true;
      try {
        activeSession?.close();
      } catch {
        // ignore close error
      }
    });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`O.R.B.I.T. server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start O.R.B.I.T. server:', err);
  process.exit(1);
});