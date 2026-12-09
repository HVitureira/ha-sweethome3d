import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { createDevAiMiddleware } from '../devAiMiddleware'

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
})
