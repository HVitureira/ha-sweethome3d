/**
 * Typed error taxonomy, model noise filtering, and Automatic-by-default
 * model resolution helpers for the AI Authoring Assistant UI.
 */

export type AiErrorCode =
  | 'NOT_CONFIGURED'
  | 'AUTH_INVALID'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'MODEL_NOT_FOUND'
  | 'VISION_UNSUPPORTED'
  | 'PROVIDER_REJECTED'
  | 'NETWORK_UNREACHABLE'
  | 'TIMEOUT'
  | 'STREAM_INTERRUPTED'
  | 'SSRF_BLOCKED'
  | 'VALIDATION_PARTIAL'
  | 'INVALID_AI_OUTPUT'
  | 'HA_REGISTRY_UNAVAILABLE'
  | 'SH3D_NOT_READY'
  | 'CANCELLED'

export type AiRecoveryActionId =
  | 'open_settings'
  | 'use_ha_ai'
  | 'quick_auto_layout'
  | 'test_connection'
  | 'retry'
  | 'reset_model_auto'
  | 'pick_vision_model'
  | 'switch_to_text'
  | 'edit_base_url'
  | 'apply_valid_items'
  | 'regenerate'
  | 'continue_without_ha'
  | 'retry_ha_sync'
  | 'retry_apply'

export interface AiRecoveryAction {
  id: AiRecoveryActionId
  label: string
  primary?: boolean
}

export interface AiUiError {
  code: AiErrorCode
  title: string
  message: string
  detail?: string
  retryable: boolean
  retryAfterSec?: number
  warnings?: string[]
  rawOutput?: string
  actions: AiRecoveryAction[]
}

export interface ModelOption {
  id: string
  name: string
  vision?: boolean
  free?: boolean
}

export interface RawBackendError {
  code?: string
  message?: string
  detail?: string
  httpStatus?: number
  retryAfterSec?: number | null
  apiKeySource?: 'in-app' | 'addon-options' | 'none' | string
  provider?: string
  warnings?: string[]
  rawOutput?: string
  hasHaAiTask?: boolean
}

const NOISE_MODEL_PATTERNS = [
  'whisper',
  'tts',
  'embedding',
  'embed',
  'dall-e',
  'moderation',
  'realtime',
  'transcribe',
  'speech',
  'rerank',
  'bge-',
  'audio-preview',
  'imagen',
  'veo-',
  'sora',
  'omni-moderation',
  'aqa',
  'learnlm',
  'image-generation',
  'robotics',
  'computer-use',
  'lyria',
  'nano-banana',
  '-live',
  '-image',
  'native-audio',
  'genie-',
  'antigravity-',
  'deep-research-',
  'decision-',
]

export function normalizeModelId(rawId: string): string {
  const trimmed = rawId.trim()
  return trimmed.startsWith('models/') ? trimmed.slice(7) : trimmed
}

/**
 * Strip non-chat models (whisper, tts, embedding, dall-e, moderation, realtime, etc.)
 * from provider `/models` responses so the searchable combobox stays clean.
 */
export function filterChatModels(models: ModelOption[]): ModelOption[] {
  const seen = new Set<string>()
  const out: ModelOption[] = []
  for (const m of models) {
    const id = normalizeModelId(m.id ?? '')
    if (!id || seen.has(id)) continue
    const lower = id.toLowerCase()
    if (NOISE_MODEL_PATTERNS.some((p) => lower.includes(p))) continue
    seen.add(id)
    out.push({
      id,
      name: (m.name ?? id).trim() || id,
      vision: Boolean(m.vision),
      free: Boolean(m.free || lower.includes(':free')),
    })
  }
  return out
}

const PROVIDER_AUTO_DEFAULTS: Record<string, string> = {
  openrouter: 'openrouter/auto',
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-flash-latest',
}

/**
 * Pick an automatic model from `/models` for dynamic-default providers
 * (`anthropic`, `opencode_go`, `opencode`, `ollama`, `openai_compatible`).
 */
export function pickAutomaticModelId(provider: string, availableModels: ModelOption[] = []): string {
  if (provider === 'anthropic') {
    const sonnet = availableModels.find((m) => m.id.toLowerCase().includes('claude-sonnet'))
    if (sonnet) return sonnet.id
    const haiku = availableModels.find((m) => m.id.toLowerCase().includes('claude-haiku'))
    if (haiku) return haiku.id
    if (availableModels[0]?.id) return availableModels[0].id
    return 'claude-sonnet-4-6'
  }
  if (provider === 'opencode_go') {
    const deepseekFlash = availableModels.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('deepseek') && l.includes('flash')
    })
    if (deepseekFlash) return deepseekFlash.id
    const flashPreferred = availableModels.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('flash') && (l.includes('qwen') || l.includes('glm'))
    })
    if (flashPreferred) return flashPreferred.id
    const qwenOrGlm = availableModels.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('qwen') || l.includes('glm')
    })
    if (qwenOrGlm) return qwenOrGlm.id
  }
  if (availableModels[0]?.id) return availableModels[0].id
  if (provider === 'opencode') return 'gpt-5.4-mini'
  return ''
}

/**
 * Extract a clean human-readable error message from a raw JSON/text error payload
 * (up to 600 chars) instead of displaying raw truncated JSON.
 */
export function extractCleanErrorDetail(rawText?: string, maxLen = 600): { detail?: string; errorType?: string; errorCode?: string } {
  const trimmed = (rawText ?? '').trim()
  if (!trimmed) return {}
  let detail = trimmed
  let errorType: string | undefined
  let errorCode: string | undefined
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const rawParsed = JSON.parse(trimmed) as unknown
      const parsed = (Array.isArray(rawParsed) && rawParsed[0] && typeof rawParsed[0] === 'object'
        ? rawParsed[0]
        : rawParsed) as Record<string, unknown>
      const err = parsed?.error
      if (err && typeof err === 'object') {
        const errObj = err as Record<string, unknown>
        if (typeof errObj.message === 'string' && errObj.message.trim()) {
          detail = errObj.message.trim()
        }
        if (typeof errObj.type === 'string' && errObj.type.trim()) {
          errorType = errObj.type.trim()
        }
        if (typeof errObj.status === 'string' && errObj.status.trim()) {
          errorType = `${errorType ?? ''} ${errObj.status.trim()}`.trim()
        }
        if ((typeof errObj.code === 'string' || typeof errObj.code === 'number') && String(errObj.code).trim()) {
          errorCode = String(errObj.code).trim()
        }
        if (Array.isArray(errObj.details)) {
          for (const item of errObj.details) {
            if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).reason === 'string') {
              errorCode = `${errorCode ?? ''} ${String((item as Record<string, unknown>).reason).trim()}`.trim()
            }
          }
        }
      } else if (typeof err === 'string' && err.trim()) {
        detail = err.trim()
      }
      if (detail === trimmed && typeof parsed?.message === 'string' && parsed.message.trim()) {
        detail = parsed.message.trim()
      }
      if (detail === trimmed && typeof parsed?.detail === 'string' && parsed.detail.trim()) {
        detail = parsed.detail.trim()
      }
      if (!errorType && typeof parsed?.type === 'string' && parsed.type.trim()) {
        errorType = parsed.type.trim()
      }
      if (!errorCode && (typeof parsed?.code === 'string' || typeof parsed?.code === 'number') && String(parsed.code).trim()) {
        errorCode = String(parsed.code).trim()
      }
    } catch {
      // keep raw text fallback
    }
  }
  if (detail.length > maxLen) {
    detail = `${detail.slice(0, maxLen - 3)}...`
  }
  return { detail, errorType, errorCode }
}

/**
 * Resolve effective model display/value when Model field is blank ("Automatic by default").
 */
export function resolveEffectiveModel(params: {
  provider: string
  configuredModel?: string | null
  availableModels?: ModelOption[]
  aiTaskEntities?: string[]
}): { isAutomatic: boolean; modelId: string; displayLabel: string } {
  const explicit = (params.configuredModel ?? '').trim()
  if (explicit) {
    return { isAutomatic: false, modelId: explicit, displayLabel: explicit }
  }

  if (params.provider === 'home_assistant') {
    const firstTask = params.aiTaskEntities?.[0] ?? ''
    return {
      isAutomatic: true,
      modelId: firstTask,
      displayLabel: firstTask ? `Automatic (${firstTask})` : 'Automatic (first ai_task.* entity)',
    }
  }

  const presetDefault = PROVIDER_AUTO_DEFAULTS[params.provider]
  if (presetDefault) {
    return {
      isAutomatic: true,
      modelId: presetDefault,
      displayLabel: `Automatic (${presetDefault})`,
    }
  }

  const picked = pickAutomaticModelId(params.provider, params.availableModels ?? [])
  return {
    isAutomatic: true,
    modelId: picked,
    displayLabel: picked ? `Automatic (${picked})` : 'Automatic (first available model)',
  }
}

const KNOWN_SPECIFIC_CODES = new Set<AiErrorCode>([
  'NOT_CONFIGURED',
  'AUTH_INVALID',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'MODEL_NOT_FOUND',
  'VISION_UNSUPPORTED',
  'TIMEOUT',
  'STREAM_INTERRUPTED',
  'SSRF_BLOCKED',
  'VALIDATION_PARTIAL',
  'INVALID_AI_OUTPUT',
  'HA_REGISTRY_UNAVAILABLE',
  'SH3D_NOT_READY',
  'CANCELLED',
])

function resolveErrorCode(raw: RawBackendError, cleanDetail: string | undefined, extraMeta: string): AiErrorCode {
  const rawCode = raw.code as AiErrorCode | undefined
  const status = raw.httpStatus
  const lower = `${cleanDetail ?? ''} ${raw.message ?? ''} ${extraMeta}`.toLowerCase()

  // Trust explicit recognized backend codes unless generic/unknown (e.g. NETWORK_UNREACHABLE, BAD_REQUEST)
  if (rawCode && KNOWN_SPECIFIC_CODES.has(rawCode)) {
    return rawCode
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key')
  ) {
    return 'AUTH_INVALID'
  }
  if (lower.includes('freeusagelimiterror')) return 'RATE_LIMITED'
  if (
    status === 402 ||
    lower.includes('balance is empty') ||
    lower.includes('insufficient_quota') ||
    lower.includes('credit balance') ||
    lower.includes('billing') ||
    (status !== 429 && lower.includes('quota'))
  ) {
    return 'QUOTA_EXCEEDED'
  }
  if (status === 429 || status === 529 || lower.includes('overloaded_error') || lower.includes('overloaded')) {
    return 'RATE_LIMITED'
  }
  if (
    status === 404 ||
    ((status === 400 || status === 404 || status === 422 || status === undefined) &&
      (lower.includes('model is unavailable') ||
        lower.includes('modeldeprecated') ||
        lower.includes('model_not_found') ||
        lower.includes('model not found') ||
        lower.includes('does not exist')))
  ) {
    return 'MODEL_NOT_FOUND'
  }
  if (lower.includes('vision') || lower.includes('image_url') || lower.includes('does not support image') || lower.includes('multimodal')) {
    return 'VISION_UNSUPPORTED'
  }
  if (status === 504 || status === 408) return 'TIMEOUT'
  if (status === 400 || status === 422 || rawCode === 'PROVIDER_REJECTED') {
    return 'PROVIDER_REJECTED'
  }

  return rawCode ?? 'NETWORK_UNREACHABLE'
}

/**
 * Map any backend/client error payload into a typed, actionable AiUiError.
 */
export function mapToAiUiError(raw: RawBackendError): AiUiError {
  const extracted = extractCleanErrorDetail(raw.detail || raw.message)
  const detail = extracted.detail
  const extraMeta = `${extracted.errorType ?? ''} ${extracted.errorCode ?? ''}`
  const code = resolveErrorCode(raw, detail, extraMeta)
  const retryAfterSec =
    typeof raw.retryAfterSec === 'number' && raw.retryAfterSec > 0
      ? Math.round(raw.retryAfterSec)
      : undefined

  switch (code) {
    case 'NOT_CONFIGURED': {
      const actions: AiRecoveryAction[] = [
        { id: 'open_settings', label: 'Open AI Settings', primary: true },
      ]
      if (raw.hasHaAiTask) {
        actions.push({ id: 'use_ha_ai', label: 'Use Home Assistant AI' })
      }
      actions.push({ id: 'quick_auto_layout', label: 'Quick Auto-Layout (No AI)' })
      return {
        code,
        title: 'AI Provider Not Configured',
        message: 'Choose an AI provider in Settings (or use Quick Auto-Layout without any API key).',
        detail,
        retryable: false,
        actions,
      }
    }

    case 'AUTH_INVALID': {
      const sourceText =
        raw.apiKeySource === 'addon-options'
          ? 'Add-on Configuration'
          : raw.apiKeySource === 'in-app'
            ? 'In-App Settings'
            : 'your AI Settings'
      return {
        code,
        title: 'API Key Rejected',
        message: `Your provider rejected the API key from ${sourceText}. Verify the key or switch providers.`,
        detail,
        retryable: false,
        actions: [
          { id: 'open_settings', label: 'Open AI Settings', primary: true },
          { id: 'test_connection', label: 'Test Connection' },
        ],
      }
    }

    case 'RATE_LIMITED':
      return {
        code,
        title: 'Provider Rate Limit Reached',
        message: retryAfterSec
          ? `Too many requests right now. You can retry automatically in ${retryAfterSec}s or pick another model.`
          : 'Too many requests right now. Wait a moment and retry, or switch to another model.',
        detail,
        retryable: true,
        retryAfterSec: retryAfterSec ?? 15,
        actions: [
          { id: 'retry', label: 'Retry', primary: true },
          { id: 'open_settings', label: 'Switch Model in Settings' },
        ],
      }

    case 'QUOTA_EXCEEDED':
      return {
        code,
        title: 'Provider Quota Exceeded',
        message: 'Your AI provider reported exhausted billing credits or quota. Top up credits or choose a different provider/model.',
        detail,
        retryable: false,
        actions: [
          { id: 'open_settings', label: 'Switch Model in Settings', primary: true },
        ],
      }

    case 'MODEL_NOT_FOUND':
      return {
        code,
        title: 'Model Not Found',
        message: 'The selected model ID was not found or was retired by the provider. Resetting to Automatic lets the provider choose a working default.',
        detail,
        retryable: true,
        actions: [
          { id: 'reset_model_auto', label: 'Reset Model to Automatic', primary: true },
          { id: 'open_settings', label: 'Open AI Settings' },
        ],
      }

    case 'VISION_UNSUPPORTED':
      return {
        code,
        title: 'Model Does Not Support Images',
        message: 'Your active model cannot inspect floor-plan images or room photos. Pick a vision-capable model or describe your home in text.',
        detail,
        retryable: false,
        actions: [
          { id: 'pick_vision_model', label: 'Pick Vision Model', primary: true },
          { id: 'switch_to_text', label: 'Switch to Text Description' },
        ],
      }

    case 'SSRF_BLOCKED':
      return {
        code,
        title: 'Custom Endpoint Blocked for Security',
        message: 'That Base URL points to a protected internal address (such as Home Assistant Supervisor or cloud metadata) and was blocked.',
        detail,
        retryable: false,
        actions: [{ id: 'edit_base_url', label: 'Edit Base URL', primary: true }],
      }

    case 'VALIDATION_PARTIAL':
      return {
        code,
        title: 'Layout Validated With Minor Fixes',
        message: 'Most of the generated home is valid, while a few invalid or unknown items were automatically stripped for safety.',
        detail,
        retryable: true,
        warnings: raw.warnings ?? [],
        actions: [
          { id: 'apply_valid_items', label: 'Apply Valid Items', primary: true },
          { id: 'regenerate', label: 'Regenerate' },
        ],
      }

    case 'INVALID_AI_OUTPUT':
      return {
        code,
        title: 'Could Not Parse AI Output',
        message: 'The AI response did not match the floor-plan format even after automatic repair attempts. Your prompt and image have been preserved.',
        detail,
        retryable: true,
        rawOutput: raw.rawOutput,
        actions: [
          { id: 'retry', label: 'Retry', primary: true },
          { id: 'open_settings', label: 'Switch Model in Settings' },
        ],
      }

    case 'HA_REGISTRY_UNAVAILABLE':
      return {
        code,
        title: 'Home Assistant Registry Unavailable',
        message: 'Could not load HA Areas and Devices right now. You can continue authoring geometry offline without HA bindings or retry sync.',
        detail,
        retryable: true,
        actions: [
          { id: 'continue_without_ha', label: 'Continue Without HA Devices', primary: true },
          { id: 'retry_ha_sync', label: 'Retry HA Sync' },
        ],
      }

    case 'SH3D_NOT_READY':
      return {
        code,
        title: 'SweetHome3D Editor Still Loading',
        message: 'The floor-plan canvas is still initializing. Wait a second and retry Apply.',
        detail,
        retryable: true,
        actions: [{ id: 'retry_apply', label: 'Retry Apply', primary: true }],
      }

    case 'CANCELLED':
      return {
        code,
        title: 'Request Cancelled',
        message: 'Generation was stopped. Your prompt and uploaded image are still here whenever you want to try again.',
        retryable: true,
        actions: [{ id: 'retry', label: 'Run Again', primary: true }],
      }

    case 'PROVIDER_REJECTED': {
      const statusSuffix = raw.httpStatus ? ` (HTTP ${raw.httpStatus})` : ''
      return {
        code,
        title: `AI Provider Rejected Request${statusSuffix}`,
        message: 'The AI provider rejected this request. Check the technical details below, verify your selected model or settings, or retry.',
        detail,
        retryable: true,
        actions: [
          { id: 'retry', label: 'Retry', primary: true },
          { id: 'open_settings', label: 'Open AI Settings' },
        ],
      }
    }

    case 'TIMEOUT':
    case 'STREAM_INTERRUPTED':
    case 'NETWORK_UNREACHABLE':
    default: {
      const isOllama = raw.provider === 'ollama'
      const tip = isOllama
        ? ' For local Ollama over LAN, ensure Ollama is running with OLLAMA_HOST=0.0.0.0 and reachable from Home Assistant.'
        : ''
      return {
        code: code === 'TIMEOUT' || code === 'STREAM_INTERRUPTED' ? code : 'NETWORK_UNREACHABLE',
        title:
          code === 'TIMEOUT'
            ? 'AI Provider Timed Out'
            : code === 'STREAM_INTERRUPTED'
              ? 'Response Stream Interrupted'
              : 'Could Not Reach AI Provider',
        message: `The request did not complete.${tip} Your prompt and uploaded image have been preserved.`,
        detail,
        retryable: true,
        actions: [
          { id: 'retry', label: 'Retry', primary: true },
          { id: 'open_settings', label: 'Open AI Settings' },
        ],
      }
    }
  }
}
