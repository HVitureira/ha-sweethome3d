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
  { id: 'opencode', label: 'OpenCode Zen', adapter: 'openai_compat', defaultBaseUrl: 'https://opencode.ai/zen/v1', defaultModel: 'claude-sonnet-4-5', autoModelLabel: 'Automatic (provider default)', requiresKey: true, supportsCustomBaseUrl: false, supportsVision: true, supportsModelListing: true },
  { id: 'ollama', label: 'Ollama (Local / LAN)', adapter: 'openai_compat', defaultBaseUrl: 'http://localhost:11434/v1', defaultModel: '', autoModelLabel: 'Automatic (first installed model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
  { id: 'openai_compatible', label: 'OpenAI-Compatible Server', adapter: 'openai_compat', defaultBaseUrl: '', defaultModel: '', autoModelLabel: 'Automatic (first available model)', requiresKey: false, supportsCustomBaseUrl: true, supportsVision: true, supportsModelListing: true },
] as const

const NOISE_PATTERNS = ['whisper', 'tts', 'embedding', 'embed', 'dall-e', 'moderation', 'realtime', 'transcribe', 'speech', 'rerank']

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

  function loadEffective(): DevLlmStored & { source: 'in-app' | 'addon-options' | 'none'; hasAddonBaseline: boolean } {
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
        const savedKey = saved.keys?.[prov] || (saved.keys ? '' : (saved.apiKey || ''))
        return {
          provider: prov,
          apiKey: savedKey || (prov === envBase.provider ? envBase.apiKey : ''),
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
      return { ...envBase, editorModel: '', anonymizeLabels: false, capabilities: {}, source: 'addon-options', hasAddonBaseline: true }
    }
    return { provider: 'none', apiKey: '', model: '', editorModel: '', baseUrl: '', anonymizeLabels: false, capabilities: {}, source: 'none', hasAddonBaseline: false }
  }

  function toPublicConfig(eff: ReturnType<typeof loadEffective>) {
    const preset = PRESETS.find((p) => p.id === eff.provider)
    return {
      provider: eff.provider,
      hasApiKey: Boolean(eff.apiKey),
      maskedApiKey: maskKey(eff.apiKey ?? ''),
      apiKeySource: eff.apiKey ? (eff.source === 'addon-options' ? 'addon-options' : 'in-app') : 'none',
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
          if (cur.keys && cur.provider) delete cur.keys[cur.provider]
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
          const keys: Record<string, string> = { ...(prev.keys ?? {}) }
          if (!prev.keys && prev.apiKey && prev.provider !== 'none') {
            keys[prev.provider] = prev.apiKey
          }
          if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
            keys[nextProv] = body.apiKey.trim()
          }
          const nextCfg: DevLlmStored = {
            provider: nextProv,
            keys,
            model: typeof body.model === 'string' ? body.model.trim() : prev.model,
            editorModel: typeof body.editorModel === 'string' ? body.editorModel.trim() : prev.editorModel,
            baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl.trim() : prev.baseUrl,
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
        const draft = (body.draft || {}) as Record<string, any>
        const effProvider = draft.provider || savedEff.provider
        const eff = {
          ...savedEff,
          provider: effProvider,
          model: draft.model !== undefined ? String(draft.model).trim() : savedEff.model,
          editorModel: draft.editorModel !== undefined ? String(draft.editorModel).trim() : savedEff.editorModel,
          baseUrl: draft.baseUrl !== undefined ? String(draft.baseUrl).trim() : savedEff.baseUrl,
          apiKey:
            typeof draft.apiKey === 'string' && draft.apiKey.trim()
              ? draft.apiKey.trim()
              : effProvider === savedEff.provider
                ? savedEff.apiKey
                : savedEff.keys?.[effProvider] || '',
        }
        const preset = PRESETS.find((p) => p.id === eff.provider)
        if (!preset) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'No provider selected' } }))
          return
        }
        let baseUrl = (eff.baseUrl || preset.defaultBaseUrl).replace(/\/+$/, '')
        if (eff.provider === 'ollama' && baseUrl && !baseUrl.endsWith('/v1')) {
          baseUrl += '/v1'
        }
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (preset.adapter === 'anthropic') {
          headers['x-api-key'] = eff.apiKey || ''
          headers['anthropic-version'] = '2023-06-01'
        } else if (eff.apiKey) {
          headers.Authorization = `Bearer ${eff.apiKey}`
        }

        const start = Date.now()
        try {
          let models: Array<{ id: string; name: string; vision: boolean; free: boolean }> = []
          if (eff.provider === 'ollama') {
            try {
              const tagsResp = await fetch(`${baseUrl.replace(/\/v1$/, '')}/api/tags`)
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
              res.statusCode = resp.status
              res.end(JSON.stringify({ ok: false, error: { code: resp.status === 401 || resp.status === 403 ? 'AUTH_INVALID' : 'NETWORK_UNREACHABLE', httpStatus: resp.status, message: `HTTP ${resp.status}` } }))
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
          res.end(JSON.stringify({
            ok: true,
            probe: {
              ok: true,
              provider: eff.provider,
              resolvedModel: eff.model || preset.defaultModel || models[0]?.id || '',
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
      const model = (body.role === 'editor' && eff.editorModel ? eff.editorModel : eff.model) || preset.defaultModel
      try {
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
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': eff.apiKey || '',
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({ model, max_tokens: 4096, ...(system ? { system } : {}), messages: anthMessages }),
          })
          if (!upstream.ok) {
            const text = await upstream.text()
            emit('error', {
              code: upstream.status === 401 || upstream.status === 403 ? 'AUTH_INVALID' : upstream.status === 429 ? 'RATE_LIMITED' : 'NETWORK_UNREACHABLE',
              httpStatus: upstream.status,
              detail: text.slice(0, 300),
            })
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
            headers: {
              'Content-Type': 'application/json',
              ...(eff.apiKey ? { Authorization: `Bearer ${eff.apiKey}` } : {}),
            },
            body: JSON.stringify({ model, messages: body.messages || [], stream: false }),
          })
          if (!upstream.ok) {
            const text = await upstream.text()
            emit('error', {
              code: upstream.status === 401 || upstream.status === 403 ? 'AUTH_INVALID' : upstream.status === 429 ? 'RATE_LIMITED' : 'NETWORK_UNREACHABLE',
              httpStatus: upstream.status,
              detail: text.slice(0, 300),
            })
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
