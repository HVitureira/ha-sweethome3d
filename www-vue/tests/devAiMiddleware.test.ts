import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  createDevAiMiddleware,
  classifyUpstreamHttpError,
  buildUpstreamHeaders,
  HASWEETHOME3D_USER_AGENT,
} from '../devAiMiddleware'

function startTestServer(middleware: ReturnType<typeof createDevAiMiddleware>): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      void middleware(req, res, () => {
        res.statusCode = 404
        res.end('Not Found')
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` })
    })
  })
}

describe('devAiMiddleware live HTTP parity tests', () => {
  let tmpRoot: string
  let dataDir: string
  let server: http.Server
  let baseUrl: string

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sh3d-dev-mw-'))
    dataDir = path.join(tmpRoot, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const mw = createDevAiMiddleware(tmpRoot, dataDir)
    const started = await startTestServer(mw)
    server = started.server
    baseUrl = started.baseUrl
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('serves /llms.txt and dev sample /haRegistry.php cleanly', async () => {
    const llms = await fetch(`${baseUrl}/llms.txt`)
    expect(llms.status).toBe(200)
    expect(await llms.text()).toContain('Coordinate contract')

    const topoRes = await fetch(`${baseUrl}/haRegistry.php`)
    expect(topoRes.status).toBe(200)
    const topo = await topoRes.json()
    expect(topo.ok).toBe(true)
    expect(topo.areas.length).toBeGreaterThanOrEqual(3)
  })

  it('scopes API keys per provider on llmConfig.php so switching providers never leaks keys, and masks keys on GET', async () => {
    const saveOpenAi = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'openai', apiKey: 'sk-openai-secret-9999', model: '' }),
    })
    const openAiData = await saveOpenAi.json()
    expect(openAiData.ok).toBe(true)
    expect(openAiData.config.hasApiKey).toBe(true)
    expect(openAiData.config.maskedApiKey).toBe('sk-o…9999')
    expect(JSON.stringify(openAiData)).not.toContain('sk-openai-secret-9999')

    // Switch to anthropic without supplying a key -> must NOT inherit OpenAI key
    const switchAnth = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'anthropic', model: '' }),
    })
    const anthData = await switchAnth.json()
    expect(anthData.config.provider).toBe('anthropic')
    expect(anthData.config.hasApiKey).toBe(false)
    expect(anthData.config.configured).toBe(false)

    // Switch back to openai -> original OpenAI key is still preserved
    const backOpenAi = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'openai', model: '' }),
    })
    const backData = await backOpenAi.json()
    expect(backData.config.hasApiKey).toBe(true)
    expect(backData.config.maskedApiKey).toBe('sk-o…9999')
  })

  it('creates, lists, and restores snapshots and removes stale .homespec.json on restore', async () => {
    fs.writeFileSync(path.join(dataDir, 'demo.sh3x'), 'OLD_SH3X_BYTES')
    const createRes = await fetch(`${baseUrl}/homeSnapshot.php?action=create&home=demo`, { method: 'POST' })
    const created = await createRes.json()
    expect(created.ok).toBe(true)
    expect(created.created).toBe(true)

    // Mutate home + create stale sidecar
    fs.writeFileSync(path.join(dataDir, 'demo.sh3x'), 'NEW_SH3X_BYTES')
    fs.writeFileSync(path.join(dataDir, 'demo.homespec.json'), '{"stale":true}')

    const restoreRes = await fetch(
      `${baseUrl}/homeSnapshot.php?action=restore&home=demo&snapshot=${encodeURIComponent(created.snapshot.name)}`,
      { method: 'POST' },
    )
    expect((await restoreRes.json()).ok).toBe(true)
    expect(fs.readFileSync(path.join(dataDir, 'demo.sh3x'), 'utf-8')).toBe('OLD_SH3X_BYTES')
    expect(fs.existsSync(path.join(dataDir, 'demo.homespec.json'))).toBe(false)

    // Traversal must be rejected with 400
    const badRes = await fetch(`${baseUrl}/homeSnapshot.php?action=list&home=..%2Fsecret`)
    expect(badRes.status).toBe(400)
  })

  it('exposes opencode_go preset with custom base URL support and shares OpenCode API keys across Zen and Go (including env fallback)', async () => {
    const getRes = await fetch(`${baseUrl}/llmConfig.php`)
    const init = await getRes.json()
    const presets = init.config.presets as Array<Record<string, any>>
    const zen = presets.find((p) => p.id === 'opencode')
    const go = presets.find((p) => p.id === 'opencode_go')
    expect(zen).toMatchObject({
      label: 'OpenCode Zen',
      defaultBaseUrl: 'https://opencode.ai/zen/v1',
      defaultModel: '',
      supportsCustomBaseUrl: true,
    })
    expect(go).toMatchObject({
      label: 'OpenCode Go (Subscription)',
      defaultBaseUrl: 'https://opencode.ai/zen/go/v1',
      defaultModel: '',
      supportsCustomBaseUrl: true,
    })

    // Save key under opencode
    const saveZen = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'opencode', apiKey: 'oc-secret-key-8888', model: '' }),
    })
    expect((await saveZen.json()).config.hasApiKey).toBe(true)

    // Switch to opencode_go without re-typing key -> must reuse OpenCode key seamlessly
    const switchGo = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'opencode_go', model: '' }),
    })
    const goCfg = (await switchGo.json()).config
    expect(goCfg.provider).toBe('opencode_go')
    expect(goCfg.hasApiKey).toBe(true)
    expect(goCfg.maskedApiKey).toBe('oc-s…8888')
    expect(goCfg.configured).toBe(true)

    // Clear Key while active provider is opencode_go must clear the shared OpenCode family key
    const clearedGo = await fetch(`${baseUrl}/llmConfig.php`, { method: 'DELETE' })
    const clearedCfg = (await clearedGo.json()).config
    expect(clearedCfg.hasApiKey).toBe(false)
    expect(clearedCfg.apiKeySource).toBe('none')

    // Re-save opencode with custom baseUrl + model, then switch provider omitting baseUrl/model -> must not leak old baseUrl/model
    await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save',
        provider: 'opencode',
        apiKey: 'oc-secret-key-8888',
        baseUrl: 'https://proxy.example.com/zen/v1',
        model: 'gpt-5.4-mini',
      }),
    })
    const switchClean = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'opencode_go' }),
    })
    const cleanGoCfg = (await switchClean.json()).config
    expect(cleanGoCfg.baseUrl).toBe('')
    expect(cleanGoCfg.model).toBe('')
    expect(cleanGoCfg.hasApiKey).toBe(true)

    // Switch to unrelated provider (openai) -> must NOT inherit OpenCode key
    const switchOpenAi = await fetch(`${baseUrl}/llmConfig.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', provider: 'openai', model: '' }),
    })
    const openAiCfg = (await switchOpenAi.json()).config
    expect(openAiCfg.hasApiKey).toBe(false)
    expect(openAiCfg.configured).toBe(false)

    // Env / Add-on Config fallback: opencode env key reused when in-app switches to opencode_go
    const prevProv = process.env.LLM_PROVIDER
    const prevKey = process.env.LLM_API_KEY
    try {
      process.env.LLM_PROVIDER = 'opencode'
      process.env.LLM_API_KEY = 'oc-addon-env-key-4321'
      await fetch(`${baseUrl}/llmConfig.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset_to_addon' }),
      })
      const switchToGoFromEnv = await fetch(`${baseUrl}/llmConfig.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', provider: 'opencode_go', model: '' }),
      })
      const envGoCfg = (await switchToGoFromEnv.json()).config
      expect(envGoCfg.provider).toBe('opencode_go')
      expect(envGoCfg.hasApiKey).toBe(true)
      expect(envGoCfg.apiKeySource).toBe('addon-options')
      expect(envGoCfg.maskedApiKey).toBe('oc-a…4321')
    } finally {
      if (prevProv === undefined) delete process.env.LLM_PROVIDER
      else process.env.LLM_PROVIDER = prevProv
      if (prevKey === undefined) delete process.env.LLM_API_KEY
      else process.env.LLM_API_KEY = prevKey
    }
  })

  it('validates explicit model overrides in Test Connection and accurately classifies upstream 402/400/429 errors', async () => {
    let modelsMode: 'ok' | '401' | '402' = 'ok'
    let chatMode: 'ok' | '402' | '400_model' | '400_generic' | '429_free' = 'ok'
    let lastChatModel = ''
    const seenChatHeaders: Array<http.IncomingHttpHeaders> = []
    const seenModelsHeaders: Array<http.IncomingHttpHeaders> = []
    const mockUpstream = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        seenModelsHeaders.push({ ...req.headers })
        res.setHeader('Content-Type', 'application/json')
        if (modelsMode === '401') {
          res.statusCode = 401
          res.end(JSON.stringify({ error: { message: 'Invalid OpenCode API key' } }))
          return
        }
        if (modelsMode === '402') {
          res.statusCode = 402
          res.end(JSON.stringify({ error: { message: 'Balance is empty' } }))
          return
        }
        res.end(
          JSON.stringify({
            data: [
              { id: 'kimi-k2.5', name: 'Kimi K2.5' },
              { id: 'glm-4.5-flash', name: 'GLM 4.5 Flash' },
            ],
          }),
        )
        return
      }
      if (req.url === '/v1/chat/completions') {
        seenChatHeaders.push({ ...req.headers })
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}') as Record<string, any>
          lastChatModel = String(body.model || '')
          res.setHeader('Content-Type', 'application/json')
          if (chatMode === '402') {
            res.statusCode = 402
            res.end(
              JSON.stringify({
                error: {
                  message: `Balance is empty for this workspace. ${'Details about billing quota. '.repeat(12)}`,
                },
              }),
            )
            return
          }
          if (chatMode === '400_model') {
            res.statusCode = 400
            res.end(
              JSON.stringify({
                error: { type: 'ModelDeprecated', message: 'Model is unavailable: claude-sonnet-4-5' },
              }),
            )
            return
          }
          if (chatMode === '400_generic') {
            res.statusCode = 400
            res.end(
              JSON.stringify({
                error: { type: 'invalid_request_error', message: 'Unsupported parameter: temperature_override' },
              }),
            )
            return
          }
          if (chatMode === '429_free') {
            res.statusCode = 429
            res.end(
              JSON.stringify({
                error: { type: 'FreeUsageLimitError', message: 'Free usage limit exceeded' },
              }),
            )
            return
          }
          res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }))
        })
        return
      }
      res.statusCode = 404
      res.end()
    })

    await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', () => resolve()))
    const upstreamPort = (mockUpstream.address() as { port: number }).port
    const upstreamBase = `http://127.0.0.1:${upstreamPort}/v1`

    try {
      // Save opencode_go pointing at mock upstream
      await fetch(`${baseUrl}/llmConfig.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          provider: 'opencode_go',
          apiKey: 'oc-live-test-key',
          baseUrl: upstreamBase,
          model: '',
        }),
      })

      // 1. Test Connection with automatic model -> picks glm-4.5-flash & modelFound=true
      const autoProbeRes = await fetch(`${baseUrl}/llmConfig.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test', draft: { provider: 'opencode_go', baseUrl: upstreamBase, model: '' } }),
      })
      const autoProbe = await autoProbeRes.json()
      expect(autoProbe.ok).toBe(true)
      expect(autoProbe.probe.resolvedModel).toBe('glm-4.5-flash')
      expect(autoProbe.probe.modelFound).toBe(true)

      // 2. Test Connection with unknown explicit model -> modelFound=false + warning
      const badModelProbeRes = await fetch(`${baseUrl}/llmConfig.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test',
          draft: { provider: 'opencode_go', baseUrl: upstreamBase, model: 'claude-sonnet-4-5' },
        }),
      })
      const badModelProbe = await badModelProbeRes.json()
      expect(badModelProbe.ok).toBe(true)
      expect(badModelProbe.probe.modelFound).toBe(false)
      expect(badModelProbe.probe.modelWarning).toContain('claude-sonnet-4-5')

      // 3. Stream with explicit sessionId forwards honest User-Agent + x-opencode-session and auto-picks glm-4.5-flash
      chatMode = 'ok'
      const okStream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'conv-uuid-1234', messages: [{ role: 'user', content: 'hi' }] }),
      })
      expect(await okStream.text()).toContain('event: done')
      expect(lastChatModel).toBe('glm-4.5-flash')
      expect(seenChatHeaders[seenChatHeaders.length - 1]['user-agent']).toBe(HASWEETHOME3D_USER_AGENT)
      expect(seenChatHeaders[seenChatHeaders.length - 1]['x-opencode-session']).toBe('conv-uuid-1234')
      expect(seenModelsHeaders[seenModelsHeaders.length - 1]['user-agent']).toBe(HASWEETHOME3D_USER_AGENT)
      expect(seenModelsHeaders[seenModelsHeaders.length - 1]['x-opencode-session']).toBe('conv-uuid-1234')

      // 3b. Omitted sessionId generates distinct fresh random per-request session IDs (never static)
      await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'req 1' }] }),
      })
      const sid1 = String(seenChatHeaders[seenChatHeaders.length - 1]['x-opencode-session'] ?? '')
      await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'req 2' }] }),
      })
      const sid2 = String(seenChatHeaders[seenChatHeaders.length - 1]['x-opencode-session'] ?? '')
      expect(sid1.length).toBeGreaterThan(8)
      expect(sid2.length).toBeGreaterThan(8)
      expect(sid1).not.toBe(sid2)

      // 4. Upstream 402 -> QUOTA_EXCEEDED with full extracted message (>300 chars, <=600 chars)
      chatMode = '402'
      const quotaStream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
      const quotaText = await quotaStream.text()
      expect(quotaText).toContain('"code":"QUOTA_EXCEEDED"')
      expect(quotaText).toContain('Balance is empty for this workspace.')
      expect(quotaText).not.toContain('{\\"error\\"')

      // 5. Upstream 400 Model is unavailable -> MODEL_NOT_FOUND
      chatMode = '400_model'
      const modelErrStream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
      const modelErrText = await modelErrStream.text()
      expect(modelErrText).toContain('"code":"MODEL_NOT_FOUND"')
      expect(modelErrText).toContain('Model is unavailable: claude-sonnet-4-5')

      // 5b. Generic upstream 400 -> PROVIDER_REJECTED (NOT NETWORK_UNREACHABLE) with clean detail
      chatMode = '400_generic'
      const generic400Stream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
      const generic400Text = await generic400Stream.text()
      expect(generic400Text).toContain('"code":"PROVIDER_REJECTED"')
      expect(generic400Text).not.toContain('"code":"NETWORK_UNREACHABLE"')
      expect(generic400Text).toContain('Unsupported parameter: temperature_override')

      // 6. Upstream 429 FreeUsageLimitError -> RATE_LIMITED
      chatMode = '429_free'
      const rateStream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
      expect(await rateStream.text()).toContain('"code":"RATE_LIMITED"')

      // 7. Stream with blank model must propagate upstream 401/402 from /models instead of hiding as MODEL_NOT_FOUND
      modelsMode = '402'
      const modelsQuotaStream = await fetch(`${baseUrl}/llmStream.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
      expect(await modelsQuotaStream.text()).toContain('"code":"QUOTA_EXCEEDED"')

      // 8. Pure env/Add-on Config baseline (no in-app file): Test Connection 401 must report apiKeySource='addon-options'
      const prevProv = process.env.LLM_PROVIDER
      const prevKey = process.env.LLM_API_KEY
      try {
        process.env.LLM_PROVIDER = 'opencode'
        process.env.LLM_API_KEY = 'oc-env-only-key-1111'
        await fetch(`${baseUrl}/llmConfig.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reset_to_addon' }),
        })
        modelsMode = '401'
        const envProbeRes = await fetch(`${baseUrl}/llmConfig.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'test',
            draft: { provider: 'opencode_go', baseUrl: upstreamBase, model: '' },
          }),
        })
        const envProbe = await envProbeRes.json()
        expect(envProbe.ok).toBe(false)
        expect(envProbe.error.code).toBe('AUTH_INVALID')
        expect(envProbe.error.apiKeySource).toBe('addon-options')
      } finally {
        modelsMode = 'ok'
        if (prevProv === undefined) delete process.env.LLM_PROVIDER
        else process.env.LLM_PROVIDER = prevProv
        if (prevKey === undefined) delete process.env.LLM_API_KEY
        else process.env.LLM_API_KEY = prevKey
      }

      // Direct unit check on classifyUpstreamHttpError helper (including top-level type/detail payloads & generic 400)
      expect(classifyUpstreamHttpError(402, '{"error":{"message":"balance is empty"}}').code).toBe('QUOTA_EXCEEDED')
      expect(classifyUpstreamHttpError(400, '{"error":{"message":"Model is unavailable"}}').code).toBe('MODEL_NOT_FOUND')
      expect(classifyUpstreamHttpError(400, '{"error":{"type":"FreeUsageLimitError","message":"limit"}}').code).toBe('RATE_LIMITED')
      expect(classifyUpstreamHttpError(400, '{"type":"FreeUsageLimitError","message":"limit"}').code).toBe('RATE_LIMITED')
      expect(classifyUpstreamHttpError(400, '{"type":"ModelDeprecated","message":"retired"}').code).toBe('MODEL_NOT_FOUND')
      expect(classifyUpstreamHttpError(400, '{"detail":"Model does not exist"}').code).toBe('MODEL_NOT_FOUND')
      const generic400Classified = classifyUpstreamHttpError(400, '{"error":{"message":"Invalid request payload"}}')
      expect(generic400Classified.code).toBe('PROVIDER_REJECTED')
      expect(generic400Classified.httpStatus).toBe(400)
      expect(generic400Classified.detail).toBe('Invalid request payload')

      // Direct unit check on buildUpstreamHeaders (honest User-Agent, x-opencode-session scoping & CRLF sanitization)
      const ocHeaders = buildUpstreamHeaders('opencode', 'openai_compat', 'oc-key', 'sess-abc\r\nX-Evil: 1')
      expect(ocHeaders['User-Agent']).toBe('HASweetHome3D/1.2.0')
      expect(ocHeaders['x-opencode-session']).toBe('sess-abcX-Evil: 1')
      const openAiHeaders = buildUpstreamHeaders('openai', 'openai_compat', 'sk-key', 'sess-abc')
      expect(openAiHeaders['User-Agent']).toBe('HASweetHome3D/1.2.0')
      expect(openAiHeaders['x-opencode-session']).toBeUndefined()
      const randomA = buildUpstreamHeaders('opencode_go', 'openai_compat', 'oc-key')
      const randomB = buildUpstreamHeaders('opencode_go', 'openai_compat', 'oc-key')
      expect(randomA['x-opencode-session']).toBeTruthy()
      expect(randomA['x-opencode-session']).not.toBe(randomB['x-opencode-session'])
    } finally {
      await new Promise<void>((resolve) => mockUpstream.close(() => resolve()))
    }
  })
})
