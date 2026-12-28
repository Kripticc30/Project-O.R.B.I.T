import type { OrbitEndpointPolicy, RouteLockMode } from './types';

export interface UiCopyDictionary {
  // Header / Shell status badges
  onlineManaged: string;
  localCustom: string;
  offlineLocal: string;
  backupBrain: string;
  localCheck: string;
  // Settings section headers
  privacyAndLengthHeading: string;
  privacyAndLengthSub: string;
  modeLabel: string;
  modeOptionAuto: string;
  modeOptionCloudOnly: string;
  modeOptionLocalOnly: string;
  modeOptionQueueOffline: string;
  modeHelper: string;
  darkThemeName: string;
  lightThemeName: string;
  allowLocationLabel: string;
  allowLocationHelp: string;
  allowClipboardLabel: string;
  allowClipboardHelp: string;
  allowFilesLabel: string;
  allowFilesHelp: string;
  showDiagnosticsLabel: string;
  showDiagnosticsHelp: string;
  technicalWordsLabel: string;
  technicalWordsHelp: string;
  replyLengthHeading: string;
  shortRepliesOnlyLabel: string;
  maxLengthLabel: string;
  maxSpokenLabel: string;
  maxCodeLinesLabel: string;
  infoFreshnessHeading: string;
  weatherRefreshLabel: string;
  locationRefreshLabel: string;
  errorRefreshLabel: string;
  longTermMemoryLabel: string;
  taskRouterHeading: string;
  taskRouterSub: string;
  freeSlotTag: string;
  cloudSlotLabel: string;
  localSlotLabel: string;
  freeSlotLabel: string;
  securityHeading: string;
  securitySub: string;
  securityActiveBadge: string;
  securityPausedBadge: string;
  offlineImagesHeading: string;
  offlineImagesSub: string;
  emptyStateHint: string;
  ocrQueueChip: string;
  extractedImageText: string;
  voiceDebugLabel: string;
  deepCheckLabel: string;
  deepCheckHelp: string;
  deepCheckBadge: string;
  deepCheckPlanLabel: string;
  replyLanguageLabel: string;
  replyLanguageHelp: string;
  bestEffortTranslationBadge: string;
  compactedBadge: string;
  rememberedBadge: string;
  autoCompactLabel: string;
  autoCompactHelp: string;
  autoLearnMemoryLabel: string;
  autoLearnMemoryHelp: string;
  macrosHeading: string;
  macrosSub: string;
  speakStatusReportsLabel: string;
  speakStatusReportsHelp: string;
  voicePickerLabel: string;
  voicePickerHelp: string;
  voiceAutoOption: string;
  testVoiceLabel: string;
  testVoicePlayingLabel: string;
  allowBrowserTtsLabel: string;
  allowBrowserTtsHelp: string;
  browserTtsBlockedNote: string;
  storageHygieneTitle: string;
  storageHygieneClean: string;
  storageHygieneWarnPrefix: string;
  clearAppDataLabel: string;
  showThinkingToggle: string;
  hideThinkingToggle: string;
  internalThinkingTitle: string;
  showReasoningDebugLabel: string;
  showReasoningDebugHelp: string;
  queueForLaterLabel: string;
}

/**
 * Plain everyday English UI copy (default) with optional Technical Words mode
 * while keeping all internal state keys, schemas, and logic untouched.
 */
export function getUiCopy(technicalWords = false): UiCopyDictionary {
  if (technicalWords) {
    return {
      onlineManaged: 'Online · Managed',
      localCustom: 'Local · Custom',
      offlineLocal: 'Offline · Local Custom',
      backupBrain: 'Fallback route',
      localCheck: 'Local OCR',
      privacyAndLengthHeading: 'Privacy Ceiling & Budgets',
      privacyAndLengthSub:
        'Configure route lock, cloud context permissions, brevity budgets, and context freshness TTLs.',
      modeLabel: 'Route lock',
      modeOptionAuto: 'Auto (Cloud when online)',
      modeOptionCloudOnly: 'Cloud Only (Managed lock)',
      modeOptionLocalOnly: 'Local Only (Custom lock)',
      modeOptionQueueOffline: 'Queue Offline (Defer until online)',
      modeHelper: 'Controls allowed inference targets and offline fallback policy.',
      darkThemeName: 'Obsidian Telemetry',
      lightThemeName: 'Drafting Paper',
      allowLocationLabel: 'Allow location context to Cloud',
      allowLocationHelp: 'Includes coarse device location in Cloud prompts.',
      allowClipboardLabel: 'Allow clipboard context to Cloud',
      allowClipboardHelp: 'Permits clipboard snippets in outbound Cloud calls.',
      allowFilesLabel: 'Allow @file index snippets to Cloud',
      allowFilesHelp: 'Shares matched local file chunks when online.',
      showDiagnosticsLabel: 'Show quiet diagnostic telemetry',
      showDiagnosticsHelp: 'Displays model latency and transport metadata pills.',
      technicalWordsLabel: 'Technical words',
      technicalWordsHelp: 'Show engineering terms (TTL, route lock, OCR, telemetry).',
      replyLengthHeading: 'Brevity Budget',
      shortRepliesOnlyLabel: 'Concise only',
      maxLengthLabel: 'Max tokens',
      maxSpokenLabel: 'Max spoken sentences',
      maxCodeLinesLabel: 'Max code lines',
      infoFreshnessHeading: 'Context Freshness TTLs',
      weatherRefreshLabel: 'Weather (s)',
      locationRefreshLabel: 'Location (s)',
      errorRefreshLabel: 'Error (s)',
      longTermMemoryLabel: 'Long-term (h)',
      taskRouterHeading: 'Task-Aware Model Router',
      taskRouterSub:
        'Classifies each prompt locally before dispatch and preserves Privacy Ceiling & Route Lock. Optional :free slots are shared/rate-limited and never escalate to paid or unpinned endpoints.',
      freeSlotTag: 'Shared · Rate-Limited',
      cloudSlotLabel: 'Cloud (Managed)',
      localSlotLabel: 'Local (Custom)',
      freeSlotLabel: 'Optional :free Slot',
      securityHeading: 'Security & Hijack Detection',
      securitySub:
        'Endpoint pinning, remote TLS enforcement, untrusted OCR/log isolation, exfiltration blocking, and one-tap kill switch.',
      securityActiveBadge: 'Shield Active',
      securityPausedBadge: 'Frozen · Lockdown',
      offlineImagesHeading: 'Offline Images: OCR & Vision Projector (mmproj)',
      offlineImagesSub:
        'By default, attached screenshots run through on-device OCR first so code and errors go as plain text to your local coding model. Raw image embeddings are only sent when a matched vision model and mmproj projector are loaded.',
      emptyStateHint: 'Ask anything below, or attach screenshots for Cloud or offline OCR debugging.',
      ocrQueueChip: 'OCR Queue',
      extractedImageText: 'Extracted OCR text',
      voiceDebugLabel: 'OCR-First Debug',
      deepCheckLabel: 'Deep Check (deep-reasoning)',
      deepCheckHelp: 'Off by default for speed/quota. Runs 2-step plan + edge cases before final answer & verification.',
      deepCheckBadge: 'deep-reasoning · 2-step',
      deepCheckPlanLabel: 'Step 1 · Plan & edge cases',
      replyLanguageLabel: 'Reply language',
      replyLanguageHelp: 'Auto-detects per prompt/session; keeps code blocks, commands, and file names untranslated.',
      bestEffortTranslationBadge: 'Best-effort translation',
      compactedBadge: 'Compacted',
      rememberedBadge: 'Remembered from earlier',
      autoCompactLabel: 'Context Compactor',
      autoCompactHelp: 'Summarizes older turns into short bullets honoring brevityBudget and privacyCeiling.',
      autoLearnMemoryLabel: 'Adaptive Cross-Chat Memory',
      autoLearnMemoryHelp: 'Indexes facts/decisions locally across chats with privacyCeiling filtering.',
      macrosHeading: 'Command Deck Macros (/)',
      macrosSub: 'Editable slash shortcuts with autocomplete hints. Stable IDs; never escalates to paid endpoints.',
      speakStatusReportsLabel: 'Read status aloud (TTS)',
      speakStatusReportsHelp: 'Defaults to your Voice Mode TTS setting. Routes through the single voice controller with echo lock.',
      voicePickerLabel: 'Voice',
      voicePickerHelp: 'Selects en-PH -> en-US -> English neural voices when Auto is chosen.',
      voiceAutoOption: 'Auto (Best English · en-PH → en-US)',
      testVoiceLabel: 'Test voice',
      testVoicePlayingLabel: 'Playing sample…',
      allowBrowserTtsLabel: 'Allow WebView / phone system voice fallback (opt-in)',
      allowBrowserTtsHelp: 'OFF by default. Logs tts_fallback_blocked in Diagnostics instead of silently using a robotic OS voice.',
      browserTtsBlockedNote: 'tts_fallback_blocked: Enable WebView / phone system voice fallback above to preview when Live Voice is closed.',
      storageHygieneTitle: 'API Key & On-Device Storage Hygiene',
      storageHygieneClean: 'No raw API keys detected in on-device storage. Cloud requests run through the server-side proxy boundary and repeated 401/403 bursts trigger an alert.',
      storageHygieneWarnPrefix: 'Warning: plaintext key-like value detected in on-device storage:',
      clearAppDataLabel: 'Clear app data',
      showThinkingToggle: 'Show reasoning_content (debug)',
      hideThinkingToggle: 'Hide reasoning_content',
      internalThinkingTitle: 'Internal thinking (choices[0].message.reasoning_content)',
      showReasoningDebugLabel: 'Expand reasoning_content by default (debug)',
      showReasoningDebugHelp: 'Hidden by default. Only reveal internal model thinking in replies when debugging.',
      queueForLaterLabel: 'Queue offline',
    };
  }

  return {
    onlineManaged: 'Online',
    localCustom: 'Offline',
    offlineLocal: 'Offline',
    backupBrain: 'Backup brain',
    localCheck: 'Local check',
    privacyAndLengthHeading: 'Privacy & Reply Length',
    privacyAndLengthSub:
      'Choose where O.R.B.I.T. thinks, what stays on your device, and how short answers should be.',
    modeLabel: 'Where to answer',
    modeOptionAuto: 'Auto (Online when Wi-Fi is on)',
    modeOptionCloudOnly: 'Always online',
    modeOptionLocalOnly: 'Always on this device',
    modeOptionQueueOffline: 'Save for later when offline',
    modeHelper: 'Uses internet when Wi-Fi is on, and your device when Wi-Fi is off.',
    darkThemeName: 'Dark mode',
    lightThemeName: 'Light mode',
    allowLocationLabel: 'Share location online',
    allowLocationHelp: 'Off keeps your place strictly on this device.',
    allowClipboardLabel: 'Share copied text online',
    allowClipboardHelp: 'Off keeps pasted clipboard notes private.',
    allowFilesLabel: 'Share @file notes online',
    allowFilesHelp: 'Lets online answers read small snippets of picked files.',
    showDiagnosticsLabel: 'Show speed & source badges',
    showDiagnosticsHelp: 'Shows small tags like Online, Offline, and reply time.',
    technicalWordsLabel: 'Technical words',
    technicalWordsHelp: 'Turn on to show developer terms instead of everyday English.',
    replyLengthHeading: 'Reply Length',
    shortRepliesOnlyLabel: 'Short answers only',
    maxLengthLabel: 'Longest reply size',
    maxSpokenLabel: 'Spoken sentences',
    maxCodeLinesLabel: 'Lines of code',
    infoFreshnessHeading: 'How Long Info Stays Fresh',
    weatherRefreshLabel: 'Weather (sec)',
    locationRefreshLabel: 'Location (sec)',
    errorRefreshLabel: 'Recent error (sec)',
    longTermMemoryLabel: 'Saved notes (hrs)',
    taskRouterHeading: 'Smart Helper Picker',
    taskRouterSub:
      'Picks the best brain for each job while keeping your privacy rules first. Optional free backups are shared and can slow down when busy.',
    freeSlotTag: 'Shared · Free',
    cloudSlotLabel: 'Online brain',
    localSlotLabel: 'On-device brain',
    freeSlotLabel: 'Free backup',
    securityHeading: 'Safety & Privacy',
    securitySub:
      'Checks server addresses, blocks hidden leaks, protects against tricky text, and lets you pause everything in one tap.',
    securityActiveBadge: 'Protected',
    securityPausedBadge: 'Paused',
    offlineImagesHeading: 'Reading Screenshots Offline',
    offlineImagesSub:
      'When offline, O.R.B.I.T. reads text out of screenshots right on your device so it stays fast and light.',
    emptyStateHint: 'Ask anything below, or attach screenshots to read errors online or offline.',
    ocrQueueChip: 'Screenshots',
    extractedImageText: 'Text read from image',
    voiceDebugLabel: 'Fix from screenshot',
    deepCheckLabel: 'Deep Check',
    deepCheckHelp: 'Off by default to stay fast. On hard problems, plans first and double-checks before answering.',
    deepCheckBadge: 'Deep Check',
    deepCheckPlanLabel: 'Plan & checks',
    replyLanguageLabel: 'Reply language',
    replyLanguageHelp: 'Matches your message language while keeping code, commands, and file names as-is.',
    bestEffortTranslationBadge: 'Best-effort translation',
    compactedBadge: 'Compacted',
    rememberedBadge: 'Remembered from earlier',
    autoCompactLabel: 'Shorten long chats',
    autoCompactHelp: 'Turns older messages into quick notes so replies stay fast, light, and free.',
    autoLearnMemoryLabel: 'Remember across chats',
    autoLearnMemoryHelp: 'Saves helpful facts and choices on this device so new chats can recall them.',
    macrosHeading: 'Quick Shortcuts (/)',
    macrosSub: 'Edit built-in shortcuts or add your own. Type / in chat to use them fast.',
    speakStatusReportsLabel: 'Read status out loud',
    speakStatusReportsHelp: 'Matches your normal reply-voice setting until you change it. Turn off to keep status cards silent.',
    voicePickerLabel: 'Voice',
    voicePickerHelp: 'Picks the clearest English voice (Philippines first, then US, then other natural English voices).',
    voiceAutoOption: 'Auto (Best English voice)',
    testVoiceLabel: 'Test voice',
    testVoicePlayingLabel: 'Playing sample…',
    allowBrowserTtsLabel: 'Allow backup phone/system voice',
    allowBrowserTtsHelp: 'Off by default so no robotic voice reads answers. Turn on only if you want your phone or system voice as a backup.',
    browserTtsBlockedNote: 'Kept quiet because backup phone/system voice is off. Turn it on above to test it.',
    storageHygieneTitle: 'On-Device Storage & Key Safety',
    storageHygieneClean: 'No raw API keys found in on-device storage. Cloud replies go through the server proxy and repeated sign-in errors trigger a warning.',
    storageHygieneWarnPrefix: 'Warning: key-like value found in on-device storage:',
    clearAppDataLabel: 'Clear app data',
    showThinkingToggle: 'Show thinking',
    hideThinkingToggle: 'Hide thinking',
    internalThinkingTitle: 'Internal thinking (hidden by default)',
    showReasoningDebugLabel: 'Show internal thinking by default (debug)',
    showReasoningDebugHelp: 'Off by default so replies stay clean. Turn on to expand internal thinking steps.',
    queueForLaterLabel: 'Queue for later',
  };
}

export function formatFriendlyRouteBadge(
  policy: OrbitEndpointPolicy | undefined,
  isOnline: boolean,
  routeLock: RouteLockMode | undefined,
  technicalWords = false
): string {
  const copy = getUiCopy(technicalWords);
  if (routeLock === 'queue-offline' && !isOnline) {
    return technicalWords ? 'Offline · Queued' : 'Saved offline';
  }
  if (routeLock === 'cloud-only' && !isOnline) {
    return technicalWords ? 'Cloud Locked · Offline' : 'Offline (waiting)';
  }
  if (routeLock === 'local-only') {
    return technicalWords ? 'Local · Locked' : 'Offline only';
  }
  if (!isOnline) {
    return copy.offlineLocal;
  }
  return policy === 'local-custom' ? copy.localCustom : copy.onlineManaged;
}
