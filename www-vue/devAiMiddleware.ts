import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

interface DevLlmStored {
  provider: string
  apiKey?: string
  apiKeyProvider?: string
  keys?: Record<string, string>
  providerModels?: Record<string, { model: string; editorModel: string }>
  model?: string
  editorModel?: string
  baseUrl?: string
  anonymizeLabels?: boolean
  capabilities?: Record<string, unknown>
}

export interface DevAiMiddlewareOptions {
  env?: NodeJS.ProcessEnv
  readLocalTestConfig?: boolean
}

const PROVIDER_ENV_KEYS: Record<string, string[]> = {
  openrouter: ['OPENROUTER_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
}

const PRESETS = [
  { id: 'home_assistant', label: 'Home Assistant AI (ai_task)', adapter: 'home_assistant', defaultBaseUrl: '', defaultModel: '', autoModelLabel: 'Automatic (first ai_task.* entity)', requiresKey: false, supportsCustomBaseUrl: false, supportsVision: false, supportsModelListing: true },
  { id: 'openrouter', label: 'OpenRouter', adapter: 'openai_compat', defaultBaseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openrouter/auto', autoModelLabel: 'Automatic (openrouter/auto)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'openai', label: 'OpenAI', adapter: 'openai_compat', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1-mini', autoModelLabel: 'Automatic (gpt-4.1-mini)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'anthropic', label: 'Anthropic (Claude)', adapter: 'anthropic', defaultBaseUrl: 'https://api.anthropic.com/v1', defaultModel: '', autoModelLabel: 'Automatic (latest Claude Sonnet)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'gemini', label: 'Google Gemini', adapter: 'openai_compat', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-flash-latest', autoModelLabel: 'Automatic (gemini-flash-latest)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'opencode', label: 'OpenCode Zen', adapter: 'openai_compat', defaultBaseUrl: 'https://opencode.ai/zen/v1', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: true, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'opencode_go', label: 'OpenCode Go (Subscription)', adapter: 'openai_compat', defaultBaseUrl: 'https://opencode.ai/zen/go/v1', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: true, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'ollama', label: 'Ollama (Local / LAN)', adapter: 'openai_compat', defaultBaseUrl: 'http://localhost:11434/v1', defaultModel: '', autoModelLabel: 'Automatic (first installed model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'openai_compatible', label: 'OpenAI-Compatible Server', adapter: 'openai_compat', defaultBaseUrl: '', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
] as const

const NOISE_PATTERNS = [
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

const VALID_PROVIDER_IDS = new Set(['none', ...PRESETS.map((p) => p.id)])

const OPENCODE_FAMILY = new Set(['opencode', 'opencode_go'])

export const HASWEETHOME3D_USER_AGENT = 'HASweetHome3D/1.2.0'

export function normalizeModelId(rawId: string): string {
  const trimmed = rawId.trim()
  return trimmed.startsWith('models/') ? trimmed.slice(7) : trimmed
}

export function inferVisionSupport(lowerId: string): boolean {
  const hints = [
    'gpt-4o',
    'gpt-4.1',
    'gpt-5',
    'claude-3',
    'claude-4',
    'claude-sonnet',
    'claude-opus',
    'claude-haiku',
    'gemini-',
    'llava',
    'qwen2.5-vl',
    'qwen-vl',
    'pixtral',
    'llama-3.2-11b-vision',
    'llama-3.2-90b-vision',
    'openrouter/auto',
  ]
  return hints.some((k) => lowerId.includes(k))
}

export function schemaHasUnconstrainedObject(schema: Record<string, unknown> | null | undefined): boolean {
  if (!schema || typeof schema !== 'object') return false
  const t = schema.type
  const isObj = t === 'object' || (Array.isArray(t) && t.includes('object'))
  if (isObj) {
    const props = schema.properties
    if (!props || typeof props !== 'object' || Object.keys(props as Record<string, unknown>).length === 0) {
      return true
    }
    for (const val of Object.values(props as Record<string, unknown>)) {
      if (val && typeof val === 'object' && schemaHasUnconstrainedObject(val as Record<string, unknown>)) {
        return true
      }
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    if (schemaHasUnconstrainedObject(schema.items as Record<string, unknown>)) return true
  }
  for (const comb of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = schema[comb]
    if (Array.isArray(list)) {
      for (const sub of list) {
        if (sub && typeof sub === 'object' && schemaHasUnconstrainedObject(sub as Record<string, unknown>)) {
          return true
        }
      }
    }
  }
  return false
}

export function normalizeSchemaForAnthropic(
  schema: Record<string, unknown>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...schema }
  delete out.maxItems
  delete out.uniqueItems
  delete out.$schema
  delete out.$id
  delete out.title
  delete out.default
  if (typeof out.minItems === 'number' && out.minItems > 1) {
    delete out.minItems
  }

  const t = out.type
  const isObj = t === 'object' || (Array.isArray(t) && t.includes('object'))
  if (isObj) {
    const props = out.properties
    if (!props || typeof props !== 'object' || Object.keys(props as Record<string, unknown>).length === 0) {
      return null
    }
    const normProps: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const norm = normalizeSchemaForAnthropic(v as Record<string, unknown>)
        if (norm === null) return null
        normProps[k] = norm
      } else {
        normProps[k] = v
      }
    }
    out.properties = normProps
    out.additionalProperties = false
  }

  if (out.items && typeof out.items === 'object' && !Array.isArray(out.items)) {
    const normItems = normalizeSchemaForAnthropic(out.items as Record<string, unknown>)
    if (normItems === null) return null
    out.items = normItems
  }

  for (const comb of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = out[comb]
    if (Array.isArray(list)) {
      const normSubs: unknown[] = []
      for (const sub of list) {
        if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
          const norm = normalizeSchemaForAnthropic(sub as Record<string, unknown>)
          if (norm === null) return null
          normSubs.push(norm)
        }
      }
      out[comb] = normSubs
    }
  }

  return out
}

export function normalizeAnthropicMessages(
  messages: Array<{ role?: string; content?: unknown }>,
): { system: string; messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> } {
  const systemParts: string[] = []
  const anthMessages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = []

  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    const role = String(m.role ?? 'user')
    const content = m.content ?? ''
    if (role === 'system') {
      const sysText = (typeof content === 'string' ? content : JSON.stringify(content)).trim()
      if (sysText) systemParts.push(sysText)
      continue
    }

    const blocks: Array<Record<string, unknown>> = []
    if (Array.isArray(content)) {
      for (const p of content) {
        if (!p || typeof p !== 'object') continue
        const part = p as Record<string, any>
        if (part.type === 'text') {
          const txt = String(part.text ?? '')
          if (txt.trim()) blocks.push({ type: 'text', text: txt })
        } else if (part.type === 'image_url') {
          const match = String(part.image_url?.url || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s)
          if (match) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: match[1], data: match[2] },
            })
          }
        }
      }
    } else {
      const txt = String(content ?? '')
      if (txt.trim()) blocks.push({ type: 'text', text: txt })
    }

    if (blocks.length === 0) continue

    const normRole: 'user' | 'assistant' = role === 'assistant' ? 'assistant' : 'user'
    const last = anthMessages[anthMessages.length - 1]
    if (last && last.role === normRole) {
      last.content.push(...blocks)
    } else {
      anthMessages.push({ role: normRole, content: blocks })
    }
  }

  if (anthMessages.length === 0 || anthMessages[0].role !== 'user') {
    anthMessages.unshift({
      role: 'user',
      content: [{ type: 'text', text: 'Continue.' }],
    })
  }

  return {
    system: systemParts.join('\n\n'),
    messages: anthMessages,
  }
}

export function resolveSessionId(rawSessionId?: unknown): string {
  if (typeof rawSessionId === 'string') {
    const cleaned = rawSessionId.replace(/[\r\n\t\x00-\x1f\x7f]+/g, '').trim().slice(0, 128)
    if (cleaned) return cleaned
  }
  return crypto.randomUUID()
}

export function buildUpstreamHeaders(
  provider: string,
  adapter: string,
  apiKey?: string,
  sessionId?: unknown,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': HASWEETHOME3D_USER_AGENT,
  }
  if (adapter === 'anthropic') {
    headers['x-api-key'] = apiKey || ''
    headers['anthropic-version'] = '2023-06-01'
  } else {
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/HVitureira/ha-sweethome3d'
      headers['X-Title'] = 'HASweetHome3D AI Authoring Assistant'
    }
  }
  if (OPENCODE_FAMILY.has(provider)) {
    headers['x-opencode-session'] = resolveSessionId(sessionId)
  }
  return headers
}

export function sharesApiKeyFamily(providerA: string, providerB: string): boolean {
  if (providerA === providerB) return true
  return OPENCODE_FAMILY.has(providerA) && OPENCODE_FAMILY.has(providerB)
}

function getKeyLookupProviders(provider: string): string[] {
  if (provider === 'opencode') return ['opencode', 'opencode_go']
  if (provider === 'opencode_go') return ['opencode_go', 'opencode']
  return [provider]
}

export function pickAutoModel(provider: string, models: Array<{ id: string }>): string {
  if (provider === 'anthropic') {
    const sonnet = models.find((m) => m.id.toLowerCase().includes('claude-sonnet'))
    if (sonnet) return sonnet.id
    const haiku = models.find((m) => m.id.toLowerCase().includes('claude-haiku'))
    if (haiku) return haiku.id
    if (models[0]?.id) return models[0].id
    return 'claude-sonnet-4-6'
  }
  if (provider === 'opencode_go') {
    const deepseekFlash = models.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('deepseek') && l.includes('flash')
    })
    if (deepseekFlash) return deepseekFlash.id
    const flashPreferred = models.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('flash') && (l.includes('qwen') || l.includes('glm'))
    })
    if (flashPreferred) return flashPreferred.id
    const qwenOrGlm = models.find((m) => {
      const l = m.id.toLowerCase()
      return l.includes('qwen') || l.includes('glm')
    })
    if (qwenOrGlm) return qwenOrGlm.id
  }
  if (models[0]?.id) return models[0].id
  if (provider === 'opencode') return 'gpt-5.4-mini'
  return ''
}

export function classifyUpstreamHttpError(
  status: number,
  rawBody: string,
  retryAfterHeader?: string | null,
): { code: string; httpStatus: number; message: string; detail: string; retryAfterSec?: number } {
  let detail = ''
  let errType = ''
  let errCode = ''
  try {
    const rawDecoded = JSON.parse(rawBody) as unknown
    const decoded = (Array.isArray(rawDecoded) && rawDecoded[0] && typeof rawDecoded[0] === 'object'
      ? rawDecoded[0]
      : rawDecoded) as Record<string, any>
    if (decoded && typeof decoded === 'object') {
      const err = decoded.error
      if (err && typeof err === 'object') {
        if (typeof err.message === 'string' && err.message.trim()) detail = err.message.trim()
        if (typeof err.type === 'string' && err.type.trim()) errType = err.type.trim()
        if (typeof err.status === 'string' && err.status.trim()) errType = `${errType} ${err.status.trim()}`.trim()
        if ((typeof err.code === 'string' || typeof err.code === 'number') && String(err.code).trim()) errCode = String(err.code).trim()
        if (Array.isArray(err.details)) {
          for (const d of err.details) {
            if (d && typeof d === 'object' && typeof d.reason === 'string' && d.reason.trim()) {
              errCode = `${errCode} ${d.reason.trim()}`.trim()
            }
          }
        }
      } else if (typeof err === 'string' && err.trim()) {
        detail = err.trim()
      }
      if (!detail && typeof decoded.message === 'string' && decoded.message.trim()) {
        detail = decoded.message.trim()
      }
      if (!detail && typeof decoded.detail === 'string' && decoded.detail.trim()) {
        detail = decoded.detail.trim()
      }
      if (!errType && typeof decoded.type === 'string' && decoded.type.trim()) {
        errType = decoded.type.trim()
      }
      if (!errCode && (typeof decoded.code === 'string' || typeof decoded.code === 'number') && String(decoded.code).trim()) {
        errCode = String(decoded.code).trim()
      }
    }
  } catch {
    // non-JSON error payload
  }
  if (!detail) {
    detail = rawBody.trim() || `HTTP ${status}`
  }
  if (detail.length > 600) {
    detail = `${detail.slice(0, 597)}...`
  }

  const lower = `${detail} ${errType} ${errCode}`.toLowerCase()
  let retryAfterSec: number | undefined
  if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
    retryAfterSec = Math.max(1, Math.min(300, Number(retryAfterHeader.trim())))
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key')
  ) {
    return { code: 'AUTH_INVALID', httpStatus: status || 401, message: 'API key was rejected by the provider.', detail }
  }
  if (lower.includes('freeusagelimiterror')) {
    return { code: 'RATE_LIMITED', httpStatus: status || 429, message: 'Provider rate limit or free usage limit reached.', detail, retryAfterSec: retryAfterSec ?? 15 }
  }
  if (
    status === 402 ||
    lower.includes('balance is empty') ||
    lower.includes('insufficient_quota') ||
    lower.includes('credit balance') ||
    lower.includes('billing') ||
    (status !== 429 && lower.includes('quota'))
  ) {
    return { code: 'QUOTA_EXCEEDED', httpStatus: status || 402, message: 'Provider account quota or credits exhausted.', detail }
  }
  if (status === 429 || status === 529 || lower.includes('overloaded_error') || lower.includes('overloaded')) {
    return { code: 'RATE_LIMITED', httpStatus: status || 429, message: 'Provider rate limit or temporary overload reached.', detail, retryAfterSec: retryAfterSec ?? 15 }
  }
  if (
    status === 404 ||
    ((status === 400 || status === 404 || status === 422) &&
      (lower.includes('model is unavailable') ||
        lower.includes('modeldeprecated') ||
        lower.includes('model_not_found') ||
        lower.includes('model not found') ||
        lower.includes('does not exist')))
  ) {
    return { code: 'MODEL_NOT_FOUND', httpStatus: status || 404, message: 'The selected model was not found or is unavailable on the provider.', detail }
  }
  if (lower.includes('vision') || lower.includes('image_url') || lower.includes('does not support image') || lower.includes('multimodal')) {
    return { code: 'VISION_UNSUPPORTED', httpStatus: 400, message: 'The active model does not support image analysis.', detail }
  }
  if (status === 504 || status === 408) {
    return { code: 'TIMEOUT', httpStatus: status, message: 'The AI provider timed out.', detail }
  }
  if (status === 400 || status === 422) {
    return {
      code: 'PROVIDER_REJECTED',
      httpStatus: status,
      message: `AI Provider Rejected Request (HTTP ${status}).`,
      detail,
      ...(retryAfterSec ? { retryAfterSec } : {}),
    }
  }
  return { code: 'NETWORK_UNREACHABLE', httpStatus: status || 502, message: `Provider returned HTTP ${status}.`, detail, ...(retryAfterSec ? { retryAfterSec } : {}) }
}

function maskKey(k: string): string {
  const t = k.trim()
  if (!t) return ''
  return t.length <= 8 ? '••••••' : `${t.slice(0, 4)}…${t.slice(-4)}`
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
  })
}

export function createDevAiMiddleware(
  repoRoot: string,
  dataDir: string,
  options?: DevAiMiddlewareOptions,
) {
  const devCfgPath = path.join(repoRoot, '.llm-dev-config.json')
  const localTestConfigPath = path.join(repoRoot, 'test-config.local')
  const getEnv = () => options?.env ?? process.env

  function readLocalTestConfigKeys(): Record<string, string> {
    if (options?.readLocalTestConfig === false || !fs.existsSync(localTestConfigPath)) return {}
    try {
      const parsed = JSON.parse(fs.readFileSync(localTestConfigPath, 'utf-8')) as Record<string, any>
      const out: Record<string, string> = {}
      if (parsed.llm_keys && typeof parsed.llm_keys === 'object') {
        for (const [k, v] of Object.entries(parsed.llm_keys as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) out[k] = v.trim()
        }
      }
      for (const pid of ['openrouter', 'gemini', 'anthropic', 'openai', 'opencode', 'opencode_go']) {
        const direct = parsed[`${pid}_api_key`] ?? parsed[`llm_${pid}_api_key`]
        if (typeof direct === 'string' && direct.trim() && !out[pid]) {
          out[pid] = direct.trim()
        }
      }
      return out
    } catch {
      return {}
    }
  }

  function readInAppFile(): DevLlmStored | null {
    if (!fs.existsSync(devCfgPath)) return null
    try {
      return JSON.parse(fs.readFileSync(devCfgPath, 'utf-8')) as DevLlmStored
    } catch {
      return null
    }
  }

  function resolveStoredKey(
    provider: string,
    saved: DevLlmStored | null,
    envBase: { provider: string; apiKey: string },
  ): { apiKey: string; apiKeySource: 'in-app' | 'addon-options' | 'none' } {
    if (saved) {
      if (saved.keys) {
        for (const cand of getKeyLookupProviders(provider)) {
          const k = saved.keys[cand]?.trim()
          if (k) return { apiKey: k, apiKeySource: 'in-app' }
        }
      }
      if (saved.apiKey?.trim()) {
        const legacyOwner = saved.apiKeyProvider || saved.provider || provider
        if (sharesApiKeyFamily(legacyOwner, provider)) {
          return { apiKey: saved.apiKey.trim(), apiKeySource: 'in-app' }
        }
      }
    }
    if (envBase.apiKey.trim() && sharesApiKeyFamily(provider, envBase.provider)) {
      return { apiKey: envBase.apiKey.trim(), apiKeySource: 'addon-options' }
    }
    const env = getEnv()
    for (const cand of getKeyLookupProviders(provider)) {
      const envVars = PROVIDER_ENV_KEYS[cand] ?? []
      for (const vName of envVars) {
        const val = env[vName]?.trim()
        if (val) return { apiKey: val, apiKeySource: 'addon-options' }
      }
    }
    const localKeys = readLocalTestConfigKeys()
    for (const cand of getKeyLookupProviders(provider)) {
      if (localKeys[cand]) {
        return { apiKey: localKeys[cand], apiKeySource: 'addon-options' }
      }
    }
    return { apiKey: '', apiKeySource: 'none' }
  }

  function getEnvBase() {
    const env = getEnv()
    return {
      provider: env.LLM_PROVIDER || 'none',
      apiKey: env.LLM_API_KEY || '',
      model: env.LLM_MODEL || '',
      baseUrl: env.LLM_BASE_URL || '',
    }
  }

  function loadEffective(): DevLlmStored & {
    apiKeySource: 'in-app' | 'addon-options' | 'none'
    source: 'in-app' | 'addon-options' | 'none'
    hasAddonBaseline: boolean
  } {
    const envBase = getEnvBase()
    const hasEnv = envBase.provider !== 'none'

    if (fs.existsSync(devCfgPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(devCfgPath, 'utf-8')) as DevLlmStored
        const prov = saved.provider || 'none'
        const keyInfo = resolveStoredKey(prov, saved, envBase)
        return {
          provider: prov,
          apiKey: keyInfo.apiKey,
          apiKeySource: keyInfo.apiKeySource,
          keys: saved.keys,
          providerModels: saved.providerModels,
          model: saved.model ?? '',
          editorModel: saved.editorModel ?? '',
          baseUrl: saved.baseUrl ?? '',
          anonymizeLabels: Boolean(saved.anonymizeLabels),
          capabilities: saved.capabilities ?? {},
          source: 'in-app',
          hasAddonBaseline: hasEnv,
        }
      } catch {
        // fall through
      }
    }

    if (hasEnv) {
      const keyInfo = resolveStoredKey(envBase.provider, null, envBase)
      return {
        ...envBase,
        apiKey: keyInfo.apiKey,
        apiKeySource: keyInfo.apiKeySource,
        editorModel: '',
        anonymizeLabels: false,
        capabilities: {},
        source: 'addon-options',
        hasAddonBaseline: true,
      }
    }
    return {
      provider: 'none',
      apiKey: '',
      apiKeySource: 'none',
      model: '',
      editorModel: '',
      baseUrl: '',
      anonymizeLabels: false,
      capabilities: {},
      source: 'none',
      hasAddonBaseline: false,
    }
  }

  function toPublicConfig(eff: ReturnType<typeof loadEffective>) {
    const preset = PRESETS.find((p) => p.id === eff.provider)
    const rawInApp = readInAppFile()
    const envBase = getEnvBase()
    const savedKeys: Record<string, { hasApiKey: boolean; maskedApiKey: string; apiKeySource: 'in-app' | 'addon-options' | 'none' }> = {}
    for (const p of PRESETS) {
      const resolved = resolveStoredKey(p.id, rawInApp, envBase)
      savedKeys[p.id] = {
        hasApiKey: Boolean(resolved.apiKey),
        maskedApiKey: maskKey(resolved.apiKey),
        apiKeySource: resolved.apiKeySource,
      }
    }
    return {
      provider: eff.provider,
      hasApiKey: Boolean(eff.apiKey),
      maskedApiKey: maskKey(eff.apiKey ?? ''),
      apiKeySource: eff.apiKeySource,
      savedKeys,
      providerModels: eff.providerModels ?? {},
      model: eff.model ?? '',
      editorModel: eff.editorModel ?? '',
      effectiveModelLabel: eff.model || preset?.autoModelLabel || 'Automatic (recommended)',
      baseUrl: eff.baseUrl ?? '',
      anonymizeLabels: Boolean(eff.anonymizeLabels),
      source: eff.source,
      hasAddonBaseline: eff.hasAddonBaseline,
      configured:
        eff.provider !== 'none' &&
        (!preset?.requiresKey || Boolean(eff.apiKey)) &&
        (eff.provider !== 'openai_compatible' || Boolean(eff.baseUrl)),
      capabilities: eff.capabilities ?? {},
      presets: PRESETS,
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? '').split('?')[0]

    // --- homeSnapshot.php ---
    if (urlPath === '/homeSnapshot.php') {
      const urlObj = new URL(req.url!, `http://${req.headers.host}`)
      const action = urlObj.searchParams.get('action') || (req.method === 'GET' ? 'list' : 'create')
      const homeId = (urlObj.searchParams.get('home') || '').replace(/[/\\]+/g, '')
      res.setHeader('Content-Type', 'application/json')
      if (!homeId || homeId.startsWith('.') || homeId.includes('..')) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: 'Invalid home id' }))
        return
      }
      const snapDir = path.join(dataDir, '.snapshots', homeId)
      if (action === 'list') {
        const list = fs.existsSync(snapDir)
          ? fs.readdirSync(snapDir)
              .filter((f) => f.endsWith('.sh3x'))
              .sort()
              .reverse()
              .map((name) => {
                const st = fs.statSync(path.join(snapDir, name))
                return { name, size: st.size, createdAt: st.mtime.toISOString() }
              })
          : []
        res.end(JSON.stringify({ ok: true, home: homeId, snapshots: list }))
        return
      }
      if (action === 'create') {
        const src = path.join(dataDir, `${homeId}.sh3x`)
        if (!fs.existsSync(src)) {
          res.end(JSON.stringify({ ok: true, created: false, snapshot: null }))
          return
        }
        fs.mkdirSync(snapDir, { recursive: true })
        const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-dev.sh3x`
        fs.copyFileSync(src, path.join(snapDir, name))
        const st = fs.statSync(path.join(snapDir, name))
        res.end(JSON.stringify({ ok: true, created: true, snapshot: { name, size: st.size, createdAt: st.mtime.toISOString() } }))
        return
      }
      if (action === 'restore') {
        const snapName = urlObj.searchParams.get('snapshot') || ''
        const snapPath = path.join(snapDir, path.basename(snapName))
        if (!snapName || !fs.existsSync(snapPath)) {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: 'Snapshot not found' }))
          return
        }
        fs.copyFileSync(snapPath, path.join(dataDir, `${homeId}.sh3x`))
        const snapSpec = snapPath.replace(/\.sh3x$/, '.homespec.json')
        const targetSpec = path.join(dataDir, `${homeId}.homespec.json`)
        if (fs.existsSync(snapSpec)) {
          fs.copyFileSync(snapSpec, targetSpec)
        } else if (fs.existsSync(targetSpec)) {
          fs.unlinkSync(targetSpec)
        }
        res.end(JSON.stringify({ ok: true, restored: snapName }))
        return
      }
      res.statusCode = 400
      res.end(JSON.stringify({ ok: false, error: 'Unknown action' }))
      return
    }

    // --- haRegistry.php ---
    if (urlPath === '/haRegistry.php') {
      res.setHeader('Content-Type', 'application/json')
      const configPath = path.join(dataDir, 'ha-config.json')
      let addr = ''
      let token = ''
      let useSSL = true
      if (fs.existsSync(configPath)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
          addr = cfg.homeAssistantAddress || ''
          token = cfg.homeAssistantAccessToken || ''
          if (cfg.useSSL !== undefined) useSSL = Boolean(cfg.useSSL)
        } catch { /* ignore */ }
      }
      if (!addr || !token) {
        // Dev convenience: return sample offline topology so UI is immediately testable
        res.end(JSON.stringify({
          ok: true,
          source: 'dev-sample',
          warning: 'Using local dev sample HA topology (configure test-data/ha-config.json for live HA).',
          floors: [{ floor_id: 'ground', name: 'Ground Floor', level: 0 }],
          areas: [
            { area_id: 'living_room', name: 'Living Room', floor_id: 'ground', aliases: [] },
            { area_id: 'bedroom', name: 'Bedroom', floor_id: 'ground', aliases: [] },
            { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground', aliases: [] },
          ],
          devices: [],
          entities: [
            { entity_id: 'sensor.living_room_temperature', domain: 'sensor', name: 'Living Room Temp', device_class: 'temperature', unit: '°C', area_id: 'living_room', area_name: 'Living Room', device_id: null },
            { entity_id: 'light.living_room_ceiling', domain: 'light', name: 'Living Room Ceiling', device_class: null, unit: null, area_id: 'living_room', area_name: 'Living Room', device_id: null },
            { entity_id: 'climate.living_room_ac', domain: 'climate', name: 'Living Room AC', device_class: null, unit: null, area_id: 'living_room', area_name: 'Living Room', device_id: null },
            { entity_id: 'binary_sensor.bedroom_motion', domain: 'binary_sensor', name: 'Bedroom Motion', device_class: 'motion', unit: null, area_id: 'bedroom', area_name: 'Bedroom', device_id: null },
            { entity_id: 'light.kitchen_main', domain: 'light', name: 'Kitchen Light', device_class: null, unit: null, area_id: 'kitchen', area_name: 'Kitchen', device_id: null },
          ],
          aiTasks: [],
        }))
        return
      }
      const mod = useSSL ? https : http
      const targetUrl = `${useSSL ? 'https' : 'http'}://${addr.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}/api/states`
      const proxyReq = mod.get(targetUrl, { headers: { Authorization: `Bearer ${token}` }, rejectUnauthorized: false }, (proxyRes) => {
        const chunks: Buffer[] = []
        proxyRes.on('data', (c: Buffer) => chunks.push(c))
        proxyRes.on('end', () => {
          try {
            const states = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Array<Record<string, any>>
            const relevant = new Set(['light', 'switch', 'sensor', 'binary_sensor', 'climate', 'ai_task'])
            const entities = []
            const aiTasks = []
            for (const st of states) {
              const eid = String(st.entity_id || '')
              const domain = eid.split('.')[0]
              if (!relevant.has(domain)) continue
              const attrs = st.attributes || {}
              if (domain === 'ai_task') {
                aiTasks.push({ entity_id: eid, name: attrs.friendly_name || eid, state: st.state })
              } else {
                entities.push({
                  entity_id: eid,
                  domain,
                  name: attrs.friendly_name || eid,
                  device_class: attrs.device_class || null,
                  unit: attrs.unit_of_measurement || null,
                  state: st.state,
                  area_id: null,
                  area_name: null,
                  device_id: null,
                })
              }
            }
            res.end(JSON.stringify({ ok: true, source: 'dev-states', floors: [], areas: [], devices: [], entities, aiTasks }))
          } catch {
            res.statusCode = 502
            res.end(JSON.stringify({ ok: false, warning: 'Invalid HA JSON' }))
          }
        })
      })
      proxyReq.on('error', (err) => {
        res.statusCode = 502
        res.end(JSON.stringify({ ok: false, warning: err.message }))
      })
      return
    }

    // --- llmConfig.php ---
    if (urlPath === '/llmConfig.php') {
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, config: toPublicConfig(loadEffective()) }))
        return
      }
      if (req.method === 'DELETE') {
        const urlObj = new URL(req.url!, `http://${req.headers.host || 'localhost'}`)
        const targetParam = urlObj.searchParams.get('provider')?.trim() || ''
        if (targetParam && !VALID_PROVIDER_IDS.has(targetParam)) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: { code: 'BAD_REQUEST', message: `Unsupported provider: ${targetParam}` } }))
          return
        }
        if (fs.existsSync(devCfgPath)) {
          const cur = JSON.parse(fs.readFileSync(devCfgPath, 'utf-8')) as DevLlmStored
          const target = targetParam || cur.provider || ''
          if (cur.keys && target) {
            for (const cand of getKeyLookupProviders(target)) {
              delete cur.keys[cand]
            }
          }
          if (cur.apiKey) {
            const legacyOwner = cur.apiKeyProvider || cur.provider || target
            if (!target || sharesApiKeyFamily(legacyOwner, target)) {
              delete cur.apiKey
              delete cur.apiKeyProvider
            }
          }
          fs.writeFileSync(devCfgPath, JSON.stringify(cur, null, 2))
        }
        res.end(JSON.stringify({ ok: true, config: toPublicConfig(loadEffective()) }))
        return
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as Record<string, any>
        const action = body.action || 'save'
        if (action === 'reset_to_addon') {
          if (fs.existsSync(devCfgPath)) fs.unlinkSync(devCfgPath)
          res.end(JSON.stringify({ ok: true, config: toPublicConfig(loadEffective()) }))
          return
        }
        if (action === 'save') {
          const prev = loadEffective()
          const nextProv = String(body.provider || 'none')
          if (!VALID_PROVIDER_IDS.has(nextProv)) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: { code: 'BAD_REQUEST', message: `Unsupported provider: ${nextProv}` } }))
            return
          }
          const sameProv = nextProv === prev.provider
          const keys: Record<string, string> = { ...(prev.keys ?? {}) }
          if (!prev.keys && prev.apiKey && prev.apiKeySource === 'in-app' && prev.provider !== 'none') {
            keys[prev.provider] = prev.apiKey
          }
          if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
            keys[nextProv] = body.apiKey.trim()
          }
          const providerModels: Record<string, { model: string; editorModel: string }> = {
            ...(prev.providerModels ?? {}),
          }
          if (prev.provider && prev.provider !== 'none' && !providerModels[prev.provider]) {
            providerModels[prev.provider] = {
              model: prev.model ?? '',
              editorModel: prev.editorModel ?? '',
            }
          }
          const remembered = providerModels[nextProv] ?? { model: '', editorModel: '' }
          const nextModel =
            typeof body.model === 'string'
              ? body.model.trim()
              : sameProv
                ? (prev.model ?? '')
                : remembered.model
          const nextEditorModel =
            typeof body.editorModel === 'string'
              ? body.editorModel.trim()
              : sameProv
                ? (prev.editorModel ?? '')
                : remembered.editorModel
          if (nextProv !== 'none') {
            providerModels[nextProv] = { model: nextModel, editorModel: nextEditorModel }
          }
          const nextCfg: DevLlmStored = {
            provider: nextProv,
            keys,
            providerModels,
            model: nextModel,
            editorModel: nextEditorModel,
            baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl.trim() : sameProv ? prev.baseUrl : '',
            anonymizeLabels: body.anonymizeLabels !== undefined ? Boolean(body.anonymizeLabels) : prev.anonymizeLabels,
            capabilities: sameProv ? prev.capabilities : {},
          }
          fs.writeFileSync(devCfgPath, JSON.stringify(nextCfg, null, 2))
          res.end(JSON.stringify({ ok: true, config: toPublicConfig(loadEffective()) }))
          return
        }

        const savedEff = loadEffective()
        const rawInApp = readInAppFile()
        const draft = (body.draft || {}) as Record<string, any>
        const effProvider = draft.provider || savedEff.provider
        const providerChanged = effProvider !== savedEff.provider
        const envBase = getEnvBase()
        const inheritedKey = resolveStoredKey(effProvider, rawInApp, envBase)
        const draftKey = typeof draft.apiKey === 'string' && draft.apiKey.trim() ? draft.apiKey.trim() : ''
        const nextModel =
          draft.model !== undefined
            ? String(draft.model).trim()
            : providerChanged
              ? ''
              : (savedEff.model ?? '')
        const nextEditorModel =
          draft.editorModel !== undefined
            ? String(draft.editorModel).trim()
            : providerChanged
              ? ''
              : (savedEff.editorModel ?? '')
        const nextBaseUrl =
          draft.baseUrl !== undefined
            ? String(draft.baseUrl).trim()
            : providerChanged
              ? ''
              : (savedEff.baseUrl ?? '')
        const hasDraftOverride =
          providerChanged ||
          Boolean(draftKey) ||
          nextModel !== (savedEff.model ?? '') ||
          nextBaseUrl !== (savedEff.baseUrl ?? '')

        const eff = {
          ...savedEff,
          provider: effProvider,
          model: nextModel,
          editorModel: nextEditorModel,
          baseUrl: nextBaseUrl,
          apiKey: draftKey || inheritedKey.apiKey,
          apiKeySource: draftKey ? ('in-app' as const) : inheritedKey.apiKeySource,
        }
        const preset = PRESETS.find((p) => p.id === eff.provider)
        if (!preset) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'No provider selected' } }))
          return
        }
        if (preset.requiresKey && !eff.apiKey) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: `An API key is required for ${preset.label}.` } }))
          return
        }
        let baseUrl = (eff.baseUrl || preset.defaultBaseUrl).replace(/\/+$/, '')
        if (eff.provider === 'ollama' && baseUrl && !baseUrl.endsWith('/v1')) {
          baseUrl += '/v1'
        }
        const headers = buildUpstreamHeaders(eff.provider, preset.adapter, eff.apiKey)

        const start = Date.now()
        try {
          let models: Array<{ id: string; name: string; vision: boolean; free: boolean }> = []
          if (eff.provider === 'ollama') {
            try {
              const tagsResp = await fetch(`${baseUrl.replace(/\/v1$/, '')}/api/tags`, {
                headers: { 'User-Agent': HASWEETHOME3D_USER_AGENT },
              })
              if (tagsResp.ok) {
                const tagsJson = (await tagsResp.json()) as Record<string, any>
                models = ((tagsJson.models || []) as Array<Record<string, any>>)
                  .map((m) => {
                    const id = normalizeModelId(String(m.name || ''))
                    return { id, name: id, vision: inferVisionSupport(id.toLowerCase()), free: true }
                  })
                  .filter((m) => m.id && !NOISE_PATTERNS.some((p) => m.id.toLowerCase().includes(p)))
              }
            } catch { /* fall through to /models */ }
          }
          if (models.length === 0) {
            const resp = await fetch(`${baseUrl}/models`, { headers })
            if (!resp.ok) {
              if (preset.adapter === 'anthropic' && resp.status === 404) {
                models = [
                  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', vision: true, free: false },
                  { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', vision: true, free: false },
                  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', vision: true, free: false },
                ]
              } else {
                const errText = await resp.text()
                const classified = classifyUpstreamHttpError(resp.status, errText, resp.headers.get('retry-after'))
                res.statusCode = classified.httpStatus
                res.end(JSON.stringify({ ok: false, error: { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider } }))
                return
              }
            } else {
              const json = (await resp.json()) as Record<string, any>
              const rawList = (json.data || json.models || []) as Array<Record<string, any>>
              const seen = new Set<string>()
              models = []
              for (const m of rawList) {
                const id = normalizeModelId(String(m.id || m.name || ''))
                if (!id || seen.has(id)) continue
                const lower = id.toLowerCase()
                if (NOISE_PATTERNS.some((p) => lower.includes(p))) continue
                seen.add(id)
                const arch = m.architecture && typeof m.architecture === 'object' ? m.architecture : {}
                const modality = String(arch.modality || '').toLowerCase()
                const inputMods = Array.isArray(arch.input_modalities) ? arch.input_modalities : []
                const hasVision =
                  modality.includes('image') ||
                  inputMods.includes('image') ||
                  inferVisionSupport(lower)
                const pricing = m.pricing && typeof m.pricing === 'object' ? m.pricing : {}
                const isFree =
                  lower.includes(':free') ||
                  (pricing.prompt !== undefined &&
                    pricing.completion !== undefined &&
                    Number(pricing.prompt) === 0 &&
                    Number(pricing.completion) === 0)
                models.push({
                  id,
                  name: String(m.display_name || m.name || id),
                  vision: hasVision,
                  free: isFree,
                })
              }
            }
          }

          if (action === 'models') {
            res.end(JSON.stringify({ ok: true, models }))
            return
          }
          const explicitModel = (eff.model || '').trim()
          const resolvedModel = explicitModel || preset.defaultModel || pickAutoModel(eff.provider, models)
          const normExplicit = normalizeModelId(explicitModel)
          const normResolved = normalizeModelId(resolvedModel)
          let modelFound = true
          let modelWarning: string | null = null
          if (explicitModel && models.length > 0 && !models.some((m) => normalizeModelId(m.id) === normExplicit)) {
            modelFound = false
            modelWarning = `Model '${explicitModel}' was not found in the ${preset.label} model list (${models.length} available). Reset to Automatic or pick a listed model.`
          }
          const matchedResolved = models.find((m) => normalizeModelId(m.id) === normResolved)
          const visionReady = matchedResolved
            ? matchedResolved.vision
            : preset.adapter !== 'home_assistant' && inferVisionSupport(normResolved.toLowerCase())

          const probe = {
            ok: true,
            provider: eff.provider,
            resolvedModel,
            modelFound,
            modelWarning,
            latencyMs: Date.now() - start,
            modelCount: models.length,
            visionReady,
            structuredOutputTier: preset.adapter === 'home_assistant' ? 2 : 1,
            checkedAt: new Date().toISOString(),
          }
          if (!hasDraftOverride && rawInApp) {
            rawInApp.capabilities = probe
            fs.writeFileSync(devCfgPath, JSON.stringify(rawInApp, null, 2))
          }
          res.end(JSON.stringify({ ok: true, probe }))
        } catch (err: unknown) {
          res.statusCode = 502
          res.end(JSON.stringify({ ok: false, error: { code: 'NETWORK_UNREACHABLE', message: err instanceof Error ? err.message : String(err) } }))
        }
        return
      }
    }

    // --- llmStream.php ---
    if (urlPath === '/llmStream.php' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}') as Record<string, any>
      const eff = loadEffective()
      const preset = PRESETS.find((p) => p.id === eff.provider)
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache')
      const emit = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      if (!preset || (preset.requiresKey && !eff.apiKey)) {
        emit('error', { code: 'NOT_CONFIGURED', message: 'Configure an AI provider in Settings first.' })
        res.end()
        return
      }

      let baseUrl = (eff.baseUrl || preset.defaultBaseUrl).replace(/\/+$/, '')
      if (eff.provider === 'ollama' && baseUrl && !baseUrl.endsWith('/v1')) {
        baseUrl += '/v1'
      }
      let model = (body.role === 'editor' && eff.editorModel ? eff.editorModel : eff.model) || preset.defaultModel
      const effectiveSessionId = resolveSessionId(body.sessionId)
      const upstreamHeaders = buildUpstreamHeaders(eff.provider, preset.adapter, eff.apiKey, effectiveSessionId)
      try {
        if (!model && preset.adapter !== 'home_assistant') {
          if (eff.provider === 'ollama') {
            try {
              const tagsResp = await fetch(`${baseUrl.replace(/\/v1$/, '')}/api/tags`, {
                headers: { 'User-Agent': HASWEETHOME3D_USER_AGENT },
              })
              if (tagsResp.ok) {
                const tagsJson = (await tagsResp.json()) as Record<string, any>
                const ollamaModels = ((tagsJson.models || []) as Array<Record<string, any>>)
                  .map((m) => ({ id: String(m.name || '') }))
                  .filter((m) => m.id && !NOISE_PATTERNS.some((p) => m.id.toLowerCase().includes(p)))
                model = pickAutoModel(eff.provider, ollamaModels)
              }
            } catch {
              // fall through to /models
            }
          }
          if (!model) {
            try {
              const mResp = await fetch(`${baseUrl}/models`, { headers: upstreamHeaders })
              if (mResp.ok) {
                const mJson = (await mResp.json()) as Record<string, any>
                const rawList = (mJson.data || mJson.models || []) as Array<Record<string, any>>
                const chatModels = rawList
                  .map((m) => ({ id: normalizeModelId(String(m.id || m.name || '')) }))
                  .filter((m) => m.id && !NOISE_PATTERNS.some((p) => m.id.toLowerCase().includes(p)))
                model = pickAutoModel(eff.provider, chatModels)
              } else {
                const errText = await mResp.text()
                const classified = classifyUpstreamHttpError(mResp.status, errText, mResp.headers.get('retry-after'))
                // Propagate auth/quota/rate-limit errors immediately instead of hiding them behind MODEL_NOT_FOUND
                if (
                  classified.code === 'AUTH_INVALID' ||
                  classified.code === 'QUOTA_EXCEEDED' ||
                  classified.code === 'RATE_LIMITED' ||
                  (mResp.status !== 404 && !pickAutoModel(eff.provider, []))
                ) {
                  emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
                  res.end()
                  return
                }
              }
            } catch {
              // fall through to provider fallback
            }
          }
          if (!model) {
            model = pickAutoModel(eff.provider, [])
          }
          if (!model) {
            emit('error', { code: 'MODEL_NOT_FOUND', httpStatus: 404, message: `No models detected from ${preset.label}. Enter a model ID in AI Settings.` })
            res.end()
            return
          }
        }
        const responseSchema =
          body.responseSchema && typeof body.responseSchema === 'object'
            ? (body.responseSchema as Record<string, unknown>)
            : null
        let content = ''
        let usage: Record<string, unknown> | null = null
        let doneMeta: Record<string, unknown> = { model, provider: eff.provider }

        if (preset.adapter === 'anthropic') {
          const normalized = normalizeAnthropicMessages((body.messages || []) as Array<{ role?: string; content?: unknown }>)
          const normalizedSchema = responseSchema ? normalizeSchemaForAnthropic(responseSchema) : null
          const modes: Array<'output_config' | 'forced_tool' | 'plain'> = !responseSchema
            ? ['plain']
            : normalizedSchema
              ? ['output_config', 'forced_tool', 'plain']
              : ['forced_tool', 'plain']

          let completed = false
          for (const mode of modes) {
            const payload: Record<string, unknown> = {
              model,
              max_tokens: 8192,
              ...(normalized.system ? { system: normalized.system } : {}),
              messages: normalized.messages,
            }
            if (mode === 'output_config' && normalizedSchema) {
              payload.output_config = {
                format: { type: 'json_schema', schema: normalizedSchema },
              }
            } else if (mode === 'forced_tool' && responseSchema) {
              payload.tools = [
                {
                  name: 'emit_home_authoring',
                  description: 'Return the structured HomeSpec or HomePatch JSON output.',
                  input_schema: responseSchema,
                },
              ]
              payload.tool_choice = { type: 'tool', name: 'emit_home_authoring' }
            }

            const upstream = await fetch(`${baseUrl}/messages`, {
              method: 'POST',
              headers: upstreamHeaders,
              body: JSON.stringify(payload),
            })
            if (!upstream.ok) {
              const text = await upstream.text()
              const classified = classifyUpstreamHttpError(upstream.status, text, upstream.headers.get('retry-after'))
              const canDowngrade =
                mode !== 'plain' &&
                !['AUTH_INVALID', 'VISION_UNSUPPORTED', 'MODEL_NOT_FOUND', 'QUOTA_EXCEEDED', 'RATE_LIMITED'].includes(
                  classified.code,
                ) &&
                (upstream.status === 400 || upstream.status === 422)
              if (canDowngrade) continue
              emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
              res.end()
              return
            }
            const json = (await upstream.json()) as Record<string, any>
            if (json.type === 'error' || json.error) {
              const errType = String(json.error?.type || '').toLowerCase()
              const errStatus = errType === 'overloaded_error' ? 529 : 502
              const classified = classifyUpstreamHttpError(errStatus, JSON.stringify(json), null)
              emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
              res.end()
              return
            }
            let textContent = ''
            let toolJson = ''
            for (const b of (json.content || []) as Array<Record<string, any>>) {
              if (b.type === 'text' && typeof b.text === 'string') {
                textContent += b.text
              } else if (b.type === 'tool_use' && b.input !== undefined) {
                toolJson += JSON.stringify(b.input)
              }
            }
            content = toolJson || textContent
            if (json.usage && typeof json.usage === 'object') {
              usage = {
                ...json.usage,
                ...(typeof json.usage.input_tokens === 'number' && typeof json.usage.output_tokens === 'number'
                  ? { total_tokens: json.usage.input_tokens + json.usage.output_tokens }
                  : {}),
              }
            }
            doneMeta = { model, provider: eff.provider, mode }
            completed = true
            break
          }
          if (!completed) {
            emit('error', { code: 'PROVIDER_REJECTED', message: 'Anthropic rejected all structured output modes.' })
            res.end()
            return
          }
        } else {
          const tiers: Array<1 | 2 | 3> = !responseSchema
            ? [3]
            : eff.provider === 'gemini' && schemaHasUnconstrainedObject(responseSchema)
              ? [2, 3]
              : [1, 2, 3]

          let completed = false
          for (const tier of tiers) {
            const payload: Record<string, unknown> = {
              model,
              messages: body.messages || [],
              stream: false,
            }
            if (tier === 1 && responseSchema) {
              payload.response_format = {
                type: 'json_schema',
                json_schema: {
                  name: 'home_authoring_response',
                  strict: false,
                  schema: responseSchema,
                },
              }
            } else if (tier === 2) {
              payload.response_format = { type: 'json_object' }
            }

            const upstream = await fetch(`${baseUrl}/chat/completions`, {
              method: 'POST',
              headers: upstreamHeaders,
              body: JSON.stringify(payload),
            })
            if (!upstream.ok) {
              const text = await upstream.text()
              const classified = classifyUpstreamHttpError(upstream.status, text, upstream.headers.get('retry-after'))
              const lowerDetail = classified.detail.toLowerCase()
              const isFormatReject =
                (upstream.status === 400 || upstream.status === 422) &&
                !['AUTH_INVALID', 'MODEL_NOT_FOUND', 'QUOTA_EXCEEDED', 'RATE_LIMITED', 'VISION_UNSUPPORTED'].includes(
                  classified.code,
                ) &&
                ((tier === 1 && eff.provider === 'gemini') ||
                  lowerDetail.includes('response_format') ||
                  lowerDetail.includes('json_schema') ||
                  lowerDetail.includes('json_object') ||
                  lowerDetail.includes('structured') ||
                  lowerDetail.includes('response_schema') ||
                  lowerDetail.includes('generation_config') ||
                  lowerDetail.includes('invalid json payload') ||
                  lowerDetail.includes('schema') ||
                  lowerDetail.includes('properties: should be non-empty') ||
                  lowerDetail.includes('invalid_argument') ||
                  lowerDetail.includes('additionalproperties') ||
                  lowerDetail.includes('nullable'))
              if (tier < 3 && isFormatReject) continue
              emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
              res.end()
              return
            }
            const json = (await upstream.json()) as Record<string, any>
            if (json.error) {
              const rawCode = Number(json.error?.code)
              const errStatus = rawCode >= 400 && rawCode < 600 ? rawCode : 502
              const classified = classifyUpstreamHttpError(errStatus, JSON.stringify(json), null)
              emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
              res.end()
              return
            }
            content = String(json.choices?.[0]?.message?.content ?? '')
            if (json.usage && typeof json.usage === 'object') {
              usage = json.usage as Record<string, unknown>
            }
            doneMeta = { model, provider: eff.provider, tier }
            completed = true
            break
          }
          if (!completed) {
            emit('error', { code: 'PROVIDER_REJECTED', message: 'Provider rejected all structured output tiers.' })
            res.end()
            return
          }
        }
        emit('delta', { text: content })
        try {
          const parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1').trim())
          if (parsed && typeof parsed === 'object') emit('json', { data: parsed })
        } catch { /* non-JSON text */ }
        if (usage) emit('usage', usage)
        emit('done', doneMeta)
      } catch (err: unknown) {
        emit('error', { code: 'NETWORK_UNREACHABLE', detail: err instanceof Error ? err.message : String(err) })
      }
      res.end()
      return
    }

    next()
  }
}
