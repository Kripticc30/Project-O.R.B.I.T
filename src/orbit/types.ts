export type OrbitRouteMode = 'offline-first' | 'auto' | 'cloud' | 'local';
export type OrbitBrainTarget = 'cloud' | 'local';
export type OrbitExecutionMode = 'cloud' | 'local-text' | 'local-ocr' | 'local-vision';
export type OrbitSurface = 'pc' | 'phone' | 'commute';
export type OrbitSurfacePreference = 'auto' | OrbitSurface;
export type OrbitSurfaceSource = 'auto' | 'manual';

export interface OrbitSurfaceDetection {
  surface: OrbitSurface;
  reason: string;
}

export type OrbitSpeedMode = 'fast' | 'balanced';
export type OrbitDeviceProfileId = 'vivo-y19' | 'poco-x7-pro' | 'acer-7520u' | 'custom';
export type OrbitView = 'assistant' | 'memory' | 'router';
export type OrbitTaskTag = 'code' | 'debug' | 'image' | 'general';

export type OrbitVoicePresetId = 'jarvis-deep' | 'atlas-calm' | 'british-crisp' | 'neutral-clear';
export type OrbitVoiceTransport = 'live-cloud' | 'local-voice' | 'hybrid-voice';
export type OrbitVoicePhase = 'off' | 'standing-by' | 'listening' | 'thinking' | 'speaking';
export type OrbitEndpointPolicy = 'managed' | 'local-custom';
export type RouteLockMode = 'auto' | 'cloud-only' | 'local-only' | 'queue-offline';

export interface BrevityBudget {
  maxTokens: number;
  conciseOnly: boolean;
  maxSpokenSentences: number;
  maxCodeLines: number;
}

export interface PrivacyCeiling {
  routeLock: RouteLockMode;
  allowLocationToCloud: boolean;
  allowClipboardToCloud: boolean;
  allowFileIndexToCloud: boolean;
  telemetryEnabled: boolean;
}

export interface ContextTTLs {
  weatherSeconds: number;
  locationSeconds: number;
  errorSeconds: number;
  longTermHours: number;
}

export type LowEndModePreference = 'auto' | 'on' | 'off';
export type OrbitVoiceLocale = 'en-PH' | 'en-US' | 'en-GB' | 'auto';
export type OrbitReplyLanguage =
  | 'auto'
  | 'en-PH'
  | 'en-US'
  | 'tl'
  | 'es'
  | 'ja'
  | 'zh'
  | 'ko'
  | 'fr'
  | 'de';

export interface SettingsState {
  version: number;
  brevityBudget: BrevityBudget;
  privacyCeiling: PrivacyCeiling;
  contextTTLs: ContextTTLs;
  userTitle: string;
  maxAttachments: number;
  lowEndMode: LowEndModePreference;
  /** Optional developer terminology toggle (OFF by default for everyday English) */
  technicalWords?: boolean;
  /** Optional 2-step Deep Check pass for hard problems (OFF by default for speed/quota) */
  deepCheckEnabled?: boolean;
  /** Reply language preference (auto detects per prompt / session) */
  replyLanguage?: OrbitReplyLanguage;
  /** Zero-cost deterministic compaction of older turns in long threads */
  autoCompactLongChats?: boolean;
  /** Automatically save useful facts/decisions locally for cross-chat recall */
  autoLearnMemories?: boolean;
  /** Read short 1–2 sentence status reports aloud via TTS (foreground only) */
  speakStatusReports?: boolean;
  /** Debug toggle: show internal choices[0].message.reasoning_content by default (OFF by default) */
  showReasoningDebug?: boolean;
  taskRouter?: import('./taskRouter').TaskRouterConfig;
}

export interface OrbitVoiceConfig {
  presetId: OrbitVoicePresetId;
  wakeWordEnabled: boolean;
  ttsEnabled: boolean;
  /** End-of-turn silence pause delay in ms (1000..15000, default 7000ms = 7s) */
  silenceDelayMs: number;
  /** Speech-to-text locale (default en-PH with fallback to en-US) */
  locale?: OrbitVoiceLocale;
  /** Disables aggressive noise suppression if built-in processing clips soft syllables */
  rawMicMode?: boolean;
  /** Optional explicit SpeechSynthesisVoice URI chosen in Settings (empty = Auto best English) */
  preferredVoiceURI?: string;
  /** Strictly opt-in browser speechSynthesis backup (OFF by default to prevent robotic fallback voice) */
  allowBrowserTts?: boolean;
  /** Extra wait window after speech/onend before locking the final phrase (250..3000ms, default 900ms) */
  endGraceMs?: number;
  /** Hold-to-talk mode for noisy or low-end devices (capture while held, flush after grace delay on release) */
  holdToTalk?: boolean;
}

export type MemoryCategory = 'hardware' | 'workflow' | 'preference' | 'personal';
export type MemoryScope = 'global' | 'session' | 'voice' | 'ambient';
export type OrbitContextSliceKind = 'memory' | 'voice' | 'sensor' | 'file';

export interface OrbitContextTraceItem {
  id: string;
  kind: OrbitContextSliceKind;
  label: string;
  detail: string;
  scope?: MemoryScope;
}

export interface OrbitSensorPreferences {
  battery: boolean;
  network: boolean;
  motion: boolean;
  light: boolean;
  location: boolean;
}

export interface OrbitSensorSnapshot {
  capturedAt: string;
  battery?: { levelPct: number; charging: boolean };
  network?: { online: boolean; effectiveType?: string; downlinkMbps?: number; localReachable?: boolean };
  motion?: { posture: 'stationary' | 'moving' | 'vehicle-tilt'; carSuggested: boolean };
  light?: { level: 'dark' | 'dim' | 'bright' | 'unknown' };
  location?: { label: string; lat?: number; lon?: number };
}

export interface OrbitSensorChip {
  id: string;
  kind: 'battery' | 'network' | 'motion' | 'light' | 'location';
  label: string;
  tone: 'info' | 'warn' | 'ok';
}

export interface OrbitIndexedChunk {
  id: string;
  filePath: string;
  fileName: string;
  chunkIndex: number;
  startLine: number;
  endLine: number;
  text: string;
}

export interface OrbitIndexedFileMeta {
  path: string;
  name: string;
  sizeBytes: number;
  chunkCount: number;
  updatedAt: string;
}

export interface OrbitFileIndex {
  updatedAt: string;
  files: OrbitIndexedFileMeta[];
  chunks: OrbitIndexedChunk[];
  totalBytes: number;
  skippedCount: number;
}

export interface OrbitAttachment {
  id: string;
  name: string;
  mimeType: string;
  /** Base64 payload without data URL prefix */
  data: string;
  /** Data URL for thumbnail preview */
  previewUrl: string;
  /** Approximate raw bytes */
  sizeBytes: number;
}

export type OrbitAttachmentMeta = Pick<
  OrbitAttachment,
  'id' | 'name' | 'mimeType' | 'previewUrl' | 'sizeBytes'
>;

export interface MemoryHook {
  id: string;
  label: string;
  content: string;
  category: MemoryCategory;
  scope?: MemoryScope;
  source?: 'user' | 'voice-takeaway' | 'auto-chat';
  pinned?: boolean;
  sensitivity?: 'normal' | 'location' | 'clipboard' | 'file';
  sessionTitle?: string;
  enabled: boolean;
  updatedAt: string;
}

export type OrbitErrorRecovery =
  | 'new_chat'
  | 'trim_history'
  | 'resize_image'
  | 'retry'
  | 'switch_to_cloud'
  | 'queue_offline'
  | 'open_router';

export type OrbitErrorKind =
  | 'auth'
  | 'config'
  | 'rate-limit'
  | 'network'
  | 'timeout'
  | 'server'
  | 'safety'
  | 'context'
  | 'input'
  | 'local';

export interface OrbitFriendlyError {
  code: string;
  kind?: OrbitErrorKind;
  httpStatus?: number;
  routeLabel?: string;
  diagnostic?: string;
  message: string;
  recoverable: boolean;
  nextStep?: string;
  recoveryAction?: OrbitErrorRecovery;
}

export interface OrbitOcrResult {
  ok: boolean;
  engine: 'android-bridge' | 'text-detector' | 'tesseract' | 'none';
  text: string;
  error?: string;
}

export interface OrbitAndroidBridge {
  /** On-device Android OCR (ML Kit / bundled Tesseract) returning extracted code or error text */
  extractText?: (imageDataUrl: string, mimeType?: string) => Promise<string> | string;
  /** Optional embedded on-device LLM runner (zero PC server dependency) */
  generateLocal?: (payloadJson: string) => Promise<string> | string;
  /** Reports whether a matched vision model + mmproj projector is loaded on-device */
  isVisionReady?: () => boolean;
  /** Reports Android Auto / vehicle dashboard mode when available */
  isCarMode?: () => boolean;
  /** Optional explicit native surface override */
  getSurfaceMode?: () => OrbitSurface;
  /** Optional native wake-word hooks (e.g. Picovoice Porcupine on Android) */
  startWakeWord?: (phrase?: string) => void;
  stopWakeWord?: () => void;
  /** Optional Android back exit callback when no overlays are open */
  exitApp?: () => void;
}

export interface OrbitMessageMeta {
  brain: OrbitBrainTarget;
  policy?: OrbitEndpointPolicy;
  executionMode: OrbitExecutionMode;
  model: string;
  latencyMs: number;
  thinkingLevel?: string;
  maxTokens?: number;
  offline?: boolean;
  surface: OrbitSurface;
  voiceTransport?: OrbitVoiceTransport;
  fallbackFrom?: OrbitBrainTarget;
  fallbackFromPolicy?: OrbitEndpointPolicy;
  fallbackReason?: string;
  ocrEngine?: OrbitOcrResult['engine'];
  ocrText?: string;
  trimmedTurns?: number;
  imageOptimized?: boolean;
  batchCount?: number;
  contextWarning?: string;
  contextUsed?: OrbitContextTraceItem[];
  blockedSecurity?: boolean;
  taskIntent?: import('./taskRouter').OrbitTaskIntent;
  routedBadge?: string;
  fallbackReasonCode?: string;
  routeChainTrail?: string[];
  deepCheckUsed?: boolean;
  deepCheckPlan?: string;
  detectedLanguage?: string;
  bestEffortTranslation?: boolean;
  compacted?: boolean;
  compactedTurns?: number;
  savedCharsEstimate?: number;
  rememberedFromEarlier?: boolean;
  rememberedCount?: number;
  macroUsed?: string;
  liteOfflineMode?: boolean;
  localErrorCode?: string;
  endpointUrl?: string;
  /** Internal thinking text from choices[0].message.reasoning_content (hidden by default) */
  reasoningContent?: string;
  /** Completion finish_reason returned by local/cloud OpenAI-compatible server */
  finishReason?: string;
  /** Time spent waiting in local single-slot (-np 1) queue in ms */
  localQueueWaitMs?: number;
  /** True when hosted sandbox prevented calling 127.0.0.1 */
  sandboxLocalBlocked?: boolean;
}

export type OrbitReplyBranchId = 'concise' | 'deep' | 'local';

export interface OrbitReplyBranch {
  content: string;
  meta?: OrbitMessageMeta;
  createdAt: string;
}

export interface OrbitMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: 'text' | 'voice';
  voiceTransport?: OrbitVoiceTransport;
  attachment?: OrbitAttachmentMeta;
  attachments?: OrbitAttachmentMeta[];
  createdAt: string;
  meta?: OrbitMessageMeta;
  error?: OrbitFriendlyError;
  streaming?: boolean;
  activeBranch?: OrbitReplyBranchId;
  branches?: Partial<Record<OrbitReplyBranchId, OrbitReplyBranch>>;
}

export interface OrbitSession {
  id: string;
  title: string;
  titleManuallyEdited?: boolean;
  taskTag?: OrbitTaskTag;
  detectedLanguage?: string;
  surface: OrbitSurface;
  messages: OrbitMessage[];
  updatedAt: string;
}

export interface LocalRuntimeConfig {
  profileId: OrbitDeviceProfileId;
  endpointUrl: string;
  modelPath: string;
  modelAlias: string;
  quantLabel: string;
  gpuLayers: number;
  ctxSize: number;
  batchSize: number;
  threads: number;
  maxTokens: number;
  temperature: number;
  /** Enable raw image embeddings only when paired with a matched mmproj projector */
  visionEnabled: boolean;
  /** Path to the multimodal projector GGUF file (mmproj) */
  mmprojPath: string;
  /** Explicit confirmation that the loaded vision model and mmproj projector match */
  visionModelMatched: boolean;
  /** Queue/pace requests one at a time when local server runs in single-slot (-np 1) mode */
  singleSlot?: boolean;
  /** Disable Vulkan offload on CPU-only runners (GGML_VK_VISIBLE_DEVICES="" VK_ICD_FILENAMES="none") */
  disableVulkan?: boolean;
  /** Pass --no-mmproj-offload when running mmproj CPU-only */
  noMmprojOffload?: boolean;
}

export interface OrbitRouterConfig {
  defaultRoute: OrbitRouteMode;
  cloudBoostEnabled: boolean;
  speedMode: OrbitSpeedMode;
  timeoutMs: number;
  allowFallback: boolean;
  cloudModel: string;
  local: LocalRuntimeConfig;
  voice?: OrbitVoiceConfig;
  settings?: SettingsState;
}

export type OrbitOcrRunner = (
  attachment: OrbitAttachment,
  options?: { signal?: AbortSignal; timeoutMs?: number }
) => Promise<OrbitOcrResult>;

export interface OrbitContext {
  route: OrbitRouteMode;
  surface: OrbitSurface;
  speedMode: OrbitSpeedMode;
  isOnline?: boolean;
  cloudBoostEnabled: boolean;
  maxTokens: number;
  systemRules: string[];
  memoryHooks: MemoryHook[];
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  attachment?: OrbitAttachment;
  attachments?: OrbitAttachment[];
  timeoutMs: number;
  allowFallback: boolean;
  /** Must be explicitly true to ever permit switching from local-custom to managed Cloud */
  confirmCloudFallback?: boolean;
  cloudModel: string;
  local: LocalRuntimeConfig;
  settings?: SettingsState;
  security?: import('./security').SecurityRuntimeConfig;
  maxAttachments?: number;
  lowEndMode?: boolean;
  preferOcrOnly?: boolean;
  voiceMode?: boolean;
  hasLocationContext?: boolean;
  hasClipboardContext?: boolean;
  hasFileContext?: boolean;
  deepCheck?: boolean;
  replyLanguage?: OrbitReplyLanguage;
  sessionLanguage?: string | null;
  groundingNote?: string | null;
  enableLiteOfflineFallback?: boolean;
  cachedStatusSummary?: string;
  lastAssistantText?: string;
  signal?: AbortSignal;
  ocrRunner?: OrbitOcrRunner;
  onToken?: (chunk: string) => void;
  onStatus?: (status: OrbitRouteStatus) => void;
}

export interface OrbitRouteStatus {
  phase: 'routing' | 'ocr' | 'streaming' | 'fallback' | 'done' | 'error';
  target?: OrbitBrainTarget;
  policy?: OrbitEndpointPolicy;
  executionMode?: OrbitExecutionMode;
  message: string;
  detail?: string;
  ocrImageIndex?: number;
  ocrImageTotal?: number;
}

export interface OrbitResult {
  ok: boolean;
  text: string;
  meta: OrbitMessageMeta;
  error?: OrbitFriendlyError;
  newOfflineMemoryNote?: {
    label: string;
    content: string;
    category: MemoryCategory;
  };
  updatedChecklist?: import('./liteOffline').OfflineChecklistItem[];
}

export interface GuardrailFinding {
  ruleId: string;
  severity: 'warn' | 'error';
  matched: string;
  message: string;
  suggestion: string;
}

export interface CloudHealthResponse {
  ok: boolean;
  cloudConfigured: boolean;
  model: string;
  timestamp: string;
  latencyMs?: number;
  error?: string;
}

export interface LocalProbeResponse {
  ok: boolean;
  reachable: boolean;
  endpointUrl: string;
  latencyMs: number;
  models?: string[];
  error?: string;
}
