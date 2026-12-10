import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

interface DevLlmStored {
  provider: string
  apiKey?: string
  keys?: Record<string, string>
  model?: string
  editorModel?: string
  baseUrl?: string
  anonymizeLabels?: boolean
  capabilities?: Record<string, unknown>
}

const PRESETS = [
  { id: 'home_assistant', label: 'Home Assistant AI (ai_task)', adapter: 'home_assistant', defaultBaseUrl: '', defaultModel: '', autoModelLabel: 'Automatic (first ai_task.* entity)', requiresKey: false, supportsCustomBaseUrl: false, supportsVision: false, supportsModelListing: true },
  { id: 'openrouter', label: 'OpenRouter', adapter: 'openai_compat', defaultBaseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openrouter/auto', autoModelLabel: 'Automatic (openrouter/auto)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'openai', label: 'OpenAI', adapter: 'openai_compat', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1-mini', autoModelLabel: 'Automatic (gpt-4.1-mini)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'anthropic', label: 'Anthropic (Claude)', adapter: 'anthropic', defaultBaseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-4-5', autoModelLabel: 'Automatic (claude-sonnet-4-5)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'gemini', label: 'Google Gemini', adapter: 'openai_compat', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.5-flash', autoModelLabel: 'Automatic (gemini-2.5-flash)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'opencode', label: 'OpenCode Zen', adapter: 'openai_compat', defaultBaseUrl: 'https://opencode.ai/zen/v1', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: true, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'opencode_go', label: 'OpenCode Go (Subscription)', adapter: 'openai_compat', defaultBaseUrl: 'https://opencode.ai/zen/go/v1', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: true, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'ollama', label: 'Ollama (Local / LAN)', adapter: 'openai_compat', defaultBaseUrl: 'http://localhost:11434/v1', defaultModel: '', autoModelLabel: 'Automatic (first installed model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'openai_compatible', label: 'OpenAI-Compatible Server', adapter: 'openai_compat', defaultBaseUrl: '', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
] as const

const NOISE_PATTERNS = ['whisper', 'tts', 'embedding', 'embed', 'dall-e', 'moderation', 'realtime', 'transcribe', 'speech', 'rerank']

const OPENCODE_FAMILY = new Set(['opencode', 'opencode_go'])

export const HASWEETHOME3D_USER_AGENT = 'HASweetHome3D/1.2.0'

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
    const decoded = JSON.parse(rawBody) as Record<string, any>
    if (decoded && typeof decoded === 'object') {
      const err = decoded.error
      if (err && typeof err === 'object') {
        if (typeof err.message === 'string' && err.message.trim()) detail = err.message.trim()
        if (typeof err.type === 'string' && err.type.trim()) errType = err.type.trim()
        if ((typeof err.code === 'string' || typeof err.code === 'number') && String(err.code).trim()) errCode = String(err.code).trim()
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

  if (status === 401 || status === 403) {
    return { code: 'AUTH_INVALID', httpStatus: status, message: 'API key was rejected by the provider.', detail }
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
  if (status === 429) {
    return { code: 'RATE_LIMITED', httpStatus: 429, message: 'Provider rate limit reached.', detail, retryAfterSec: retryAfterSec ?? 15 }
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

export function createDevAiMiddleware(repoRoot: string, dataDir: string) {
  const devCfgPath = path.join(repoRoot, '.llm-dev-config.json')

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
      } else if (saved.apiKey?.trim() && sharesApiKeyFamily(saved.provider || provider, provider)) {
        return { apiKey: saved.apiKey.trim(), apiKeySource: 'in-app' }
      }
    }
    if (envBase.apiKey.trim() && sharesApiKeyFamily(provider, envBase.provider)) {
      return { apiKey: envBase.apiKey.trim(), apiKeySource: 'addon-options' }
    }
    return { apiKey: '', apiKeySource: 'none' }
  }

  function loadEffective(): DevLlmStored & {
    apiKeySource: 'in-app' | 'addon-options' | 'none'
    source: 'in-app' | 'addon-options' | 'none'
    hasAddonBaseline: boolean
  } {
    const envProvider = process.env.LLM_PROVIDER || 'none'
    const envBase = {
      provider: envProvider,
      apiKey: process.env.LLM_API_KEY || '',
      model: process.env.LLM_MODEL || '',
      baseUrl: process.env.LLM_BASE_URL || '',
    }
    const hasEnv = envProvider !== 'none'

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
      return {
        ...envBase,
        apiKeySource: envBase.apiKey ? 'addon-options' : 'none',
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
    return {
      provider: eff.provider,
      hasApiKey: Boolean(eff.apiKey),
      maskedApiKey: maskKey(eff.apiKey ?? ''),
      apiKeySource: eff.apiKeySource,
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
      mcp: {
        enabled: false,
        port: 8100,
        endpoint: '/mcp',
        hasToken: false,
        tokenSource: 'none',
        maskedToken: '',
      },
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? '').split('?')[0]

    // --- /llms.txt ---
    if (urlPath === '/llms.txt') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('# HASweetHome3D — Dev /llms.txt\nCoordinate contract: meters, +x East, +y South, clockwise angleDeg.\n')
      return
    }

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
        if (fs.existsSync(devCfgPath)) {
          const cur = JSON.parse(fs.readFileSync(devCfgPath, 'utf-8')) as DevLlmStored
          delete cur.apiKey
          if (cur.keys && cur.provider) {
            for (const cand of getKeyLookupProviders(cur.provider)) {
              delete cur.keys[cand]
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
          const sameProv = nextProv === prev.provider
          const keys: Record<string, string> = { ...(prev.keys ?? {}) }
          if (!prev.keys && prev.apiKey && prev.apiKeySource === 'in-app' && prev.provider !== 'none') {
            keys[prev.provider] = prev.apiKey
          }
          if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
            keys[nextProv] = body.apiKey.trim()
          }
          const nextCfg: DevLlmStored = {
            provider: nextProv,
            keys,
            model: typeof body.model === 'string' ? body.model.trim() : sameProv ? prev.model : '',
            editorModel: typeof body.editorModel === 'string' ? body.editorModel.trim() : sameProv ? prev.editorModel : '',
            baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl.trim() : sameProv ? prev.baseUrl : '',
            anonymizeLabels: body.anonymizeLabels !== undefined ? Boolean(body.anonymizeLabels) : prev.anonymizeLabels,
          }
          fs.writeFileSync(devCfgPath, JSON.stringify(nextCfg, null, 2))
          res.end(JSON.stringify({ ok: true, config: toPublicConfig(loadEffective()) }))
          return
        }
        if (action === 'mcp_snippet') {
          res.end(JSON.stringify({ ok: true, enabled: false, snippets: null }))
          return
        }

        const savedEff = loadEffective()
        const rawInApp = readInAppFile()
        const draft = (body.draft || {}) as Record<string, any>
        const effProvider = draft.provider || savedEff.provider
        const envBase = { provider: process.env.LLM_PROVIDER || 'none', apiKey: process.env.LLM_API_KEY || '' }
        const inheritedKey = resolveStoredKey(effProvider, rawInApp, envBase)
        const draftKey = typeof draft.apiKey === 'string' && draft.apiKey.trim() ? draft.apiKey.trim() : ''
        const eff = {
          ...savedEff,
          provider: effProvider,
          model: draft.model !== undefined ? String(draft.model).trim() : savedEff.model,
          editorModel: draft.editorModel !== undefined ? String(draft.editorModel).trim() : savedEff.editorModel,
          baseUrl:
            draft.baseUrl !== undefined
              ? String(draft.baseUrl).trim()
              : effProvider === savedEff.provider
                ? savedEff.baseUrl
                : '',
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
                  .map((m) => ({ id: String(m.name || ''), name: String(m.name || ''), vision: true, free: true }))
                  .filter((m) => m.id && !NOISE_PATTERNS.some((p) => m.id.toLowerCase().includes(p)))
              }
            } catch { /* fall through to /models */ }
          }
          if (models.length === 0) {
            const resp = await fetch(`${baseUrl}/models`, { headers })
            if (!resp.ok) {
              const errText = await resp.text()
              const classified = classifyUpstreamHttpError(resp.status, errText, resp.headers.get('retry-after'))
              res.statusCode = classified.httpStatus
              res.end(JSON.stringify({ ok: false, error: { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider } }))
              return
            }
            const json = (await resp.json()) as Record<string, any>
            const rawList = (json.data || json.models || []) as Array<Record<string, any>>
            models = rawList
              .map((m) => ({ id: String(m.id || m.name || ''), name: String(m.name || m.id || ''), vision: true, free: String(m.id || '').includes(':free') }))
              .filter((m) => m.id && !NOISE_PATTERNS.some((p) => m.id.toLowerCase().includes(p)))
          }

          if (action === 'models') {
            res.end(JSON.stringify({ ok: true, models }))
            return
          }
          const explicitModel = (eff.model || '').trim()
          const resolvedModel = explicitModel || preset.defaultModel || pickAutoModel(eff.provider, models)
          let modelFound = true
          let modelWarning: string | null = null
          if (explicitModel && models.length > 0 && !models.some((m) => m.id === explicitModel)) {
            modelFound = false
            modelWarning = `Model '${explicitModel}' was not found in the ${preset.label} model list (${models.length} available). Reset to Automatic or pick a listed model.`
          }
          res.end(JSON.stringify({
            ok: true,
            probe: {
              ok: true,
              provider: eff.provider,
              resolvedModel,
              modelFound,
              modelWarning,
              latencyMs: Date.now() - start,
              modelCount: models.length,
              visionReady: true,
              structuredOutputTier: 1,
            },
          }))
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
                  .map((m) => ({ id: String(m.id || m.name || '') }))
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
        let content = ''
        if (preset.adapter === 'anthropic') {
          const msgs = (body.messages || []) as Array<{ role: string; content: any }>
          const system = msgs.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n\n')
          const anthMessages = msgs
            .filter((m) => m.role !== 'system')
            .map((m) => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: Array.isArray(m.content)
                ? m.content.map((p: any) => {
                    if (p.type === 'image_url') {
                      const match = String(p.image_url?.url || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s)
                      if (match) {
                        return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } }
                      }
                    }
                    return { type: 'text', text: String(p.text ?? '') }
                  })
                : String(m.content ?? ''),
            }))
          const upstream = await fetch(`${baseUrl}/messages`, {
            method: 'POST',
            headers: upstreamHeaders,
            body: JSON.stringify({ model, max_tokens: 4096, ...(system ? { system } : {}), messages: anthMessages }),
          })
          if (!upstream.ok) {
            const text = await upstream.text()
            const classified = classifyUpstreamHttpError(upstream.status, text, upstream.headers.get('retry-after'))
            emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
            res.end()
            return
          }
          const json = (await upstream.json()) as Record<string, any>
          content = ((json.content || []) as Array<Record<string, any>>)
            .map((b) => (b.type === 'text' ? String(b.text ?? '') : b.type === 'tool_use' ? JSON.stringify(b.input) : ''))
            .join('')
        } else {
          const upstream = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: upstreamHeaders,
            body: JSON.stringify({ model, messages: body.messages || [], stream: false }),
          })
          if (!upstream.ok) {
            const text = await upstream.text()
            const classified = classifyUpstreamHttpError(upstream.status, text, upstream.headers.get('retry-after'))
            emit('error', { ...classified, apiKeySource: eff.apiKeySource, provider: eff.provider })
            res.end()
            return
          }
          const json = (await upstream.json()) as Record<string, any>
          content = String(json.choices?.[0]?.message?.content ?? '')
        }
        emit('delta', { text: content })
        try {
          const parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1').trim())
          if (parsed && typeof parsed === 'object') emit('json', { data: parsed })
        } catch { /* non-JSON text */ }
        emit('done', { model, provider: eff.provider })
      } catch (err: unknown) {
        emit('error', { code: 'NETWORK_UNREACHABLE', detail: err instanceof Error ? err.message : String(err) })
      }
      res.end()
      return
    }

    next()
  }
}
