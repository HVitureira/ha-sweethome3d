/**
 * Frontend Client for PHP AI Backend Endpoints:
 *   - llmConfig.php (GET / POST save | reset_to_addon | models | test | mcp_snippet / DELETE)
 *   - llmStream.php (SSE ReadableStream parser + `: keepalive` tolerance + buffered JSON fallback + AbortController)
 *   - haRegistry.php (normalized HA floors, areas, devices, entities, aiTasks)
 *   - homeSnapshot.php (pre-apply `.sh3x` safety snapshots & restore)
 *   - Reversible privacy label anonymizer before cloud LLM calls
 */

import { filterChatModels, mapToAiUiError, type AiUiError, type ModelOption } from './errors'
import type { HaTopology } from './haMatcher'

export interface ProviderPreset {
  id: string
  label: string
  adapter: 'openai_compat' | 'anthropic' | 'home_assistant'
  defaultBaseUrl: string
  defaultModel: string
  autoModelLabel: string
  requiresKey: boolean
  supportsCustomBaseUrl: boolean
  supportsVision: boolean
  supportsModelListing: boolean
}

export interface LlmCapabilities {
  ok?: boolean
  provider?: string
  resolvedModel?: string
  modelFound?: boolean
  modelWarning?: string | null
  latencyMs?: number
  modelCount?: number
  visionReady?: boolean
  structuredOutputTier?: number
  checkedAt?: string
}

export interface McpStatus {
  enabled: boolean
  port: number
  endpoint: string
  hasToken: boolean
  tokenSource: 'addon-options' | 'auto-generated' | 'none'
  maskedToken: string
}

export interface PublicLlmConfig {
  provider: string
  hasApiKey: boolean
  maskedApiKey: string
  apiKeySource: 'in-app' | 'addon-options' | 'none'
  model: string
  editorModel: string
  effectiveModelLabel: string
  baseUrl: string
  anonymizeLabels: boolean
  source: 'in-app' | 'addon-options' | 'none'
  hasAddonBaseline: boolean
  configured: boolean
  capabilities: LlmCapabilities
  presets: ProviderPreset[]
  mcp: McpStatus
}

export interface LlmMessagePart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | LlmMessagePart[]
}

export interface StreamCompletionParams {
  task?: string
  role?: 'architect' | 'editor'
  sessionId?: string
  messages: LlmMessage[]
  responseSchema?: Record<string, unknown>
  enableTools?: boolean
  topology?: HaTopology | null
  signal?: AbortSignal
  onDelta?: (text: string) => void
  onToolCall?: (name: string, args: Record<string, unknown>) => void
  fetchImpl?: typeof fetch
}

export interface StreamCompletionResult {
  text: string
  json: unknown | null
  model?: string
  provider?: string
  usage?: Record<string, unknown> | null
}

export interface HomeSnapshotEntry {
  name: string
  size: number
  createdAt: string
}

export interface McpSnippetsResponse {
  ok: boolean
  enabled: boolean
  token?: string
  tokenSource?: string
  endpointUrl?: string
  snippets: {
    streamableHttp: Record<string, unknown>
    mcpRemote: Record<string, unknown>
  } | null
}

export class AiClientError extends Error {
  public readonly uiError: AiUiError
  constructor(uiError: AiUiError) {
    super(uiError.message)
    this.name = 'AiClientError'
    this.uiError = uiError
  }
}

export function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim()
  const match = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/)
  return match ? match[1].trim() : trimmed
}

export function extractJsonFromText(raw: string): unknown | null {
  const cleaned = stripJsonCodeFences(raw)
  if (!cleaned) return null
  try {
    return JSON.parse(cleaned)
  } catch {
    // Try extracting the outermost JSON object block if prose wrapped it
    const first = cleaned.indexOf('{')
    const last = cleaned.lastIndexOf('}')
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(cleaned.slice(first, last + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

/**
 * Parse a complete SSE text chunk sequence (handles `event:`, `data:`, and `: keepalive` comments).
 */
export function parseSseEvents(
  buffer: string,
): { events: { event: string; data: string }[]; remainder: string } {
  const normalized = buffer.replace(/\r\n/g, '\n')
  const blocks = normalized.split('\n\n')
  const remainder = blocks.pop() ?? ''
  const events: { event: string; data: string }[] = []

  for (const block of blocks) {
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue // Ignore `: keepalive` comments
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join('\n') })
    }
  }

  return { events, remainder }
}

/**
 * Reversible label anonymizer so users can opt into pseudonymizing personal room
 * names and HA entity IDs before calling cloud LLM providers.
 */
export interface LabelAnonymizer {
  anonymizeText(input: string): string
  restoreText(input: string): string
  restoreDeep<T>(value: T): T
  mappingCount: number
}

export function createLabelAnonymizer(labels: string[]): LabelAnonymizer {
  const forward = new Map<string, string>()
  const reverse = new Map<string, string>()

  // Sort longest first so partial substrings don't clobber longer entity IDs/names
  const unique = Array.from(new Set(labels.map((l) => l.trim()).filter((l) => l.length >= 3))).sort(
    (a, b) => b.length - a.length,
  )

  let entityCounter = 1
  let roomCounter = 1
  for (const orig of unique) {
    const isEntity = /^[a-z_]+\.[a-z0-9_]+$/i.test(orig)
    const domain = isEntity ? orig.split('.')[0] : ''
    const token = isEntity ? `${domain}.ha_entity_${entityCounter++}` : `Room_${roomCounter++}`
    forward.set(orig, token)
    reverse.set(token, orig)
  }

  function anonymizeText(input: string): string {
    let out = input
    for (const [orig, token] of forward.entries()) {
      out = out.split(orig).join(token)
    }
    return out
  }

  function restoreText(input: string): string {
    let out = input
    for (const [token, orig] of reverse.entries()) {
      out = out.split(token).join(orig)
    }
    return out
  }

  function restoreDeep<T>(value: T): T {
    if (typeof value === 'string') {
      return restoreText(value) as unknown as T
    }
    if (Array.isArray(value)) {
      return value.map((item) => restoreDeep(item)) as unknown as T
    }
    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        result[k] = restoreDeep(v)
      }
      return result as T
    }
    return value
  }

  return {
    anonymizeText,
    restoreText,
    restoreDeep,
    mappingCount: forward.size,
  }
}

export async function fetchLlmConfig(fetchImpl: typeof fetch = fetch): Promise<PublicLlmConfig> {
  const res = await fetchImpl('llmConfig.php', { credentials: 'same-origin' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return data.config as PublicLlmConfig
}

export async function saveLlmConfig(
  payload: {
    provider: string
    apiKey?: string
    model?: string
    editorModel?: string
    baseUrl?: string
    anonymizeLabels?: boolean
  },
  fetchImpl: typeof fetch = fetch,
): Promise<PublicLlmConfig> {
  const res = await fetchImpl('llmConfig.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'save', ...payload }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return data.config as PublicLlmConfig
}

export async function resetLlmConfigToAddon(fetchImpl: typeof fetch = fetch): Promise<PublicLlmConfig> {
  const res = await fetchImpl('llmConfig.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'reset_to_addon' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return data.config as PublicLlmConfig
}

export async function deleteInAppLlmSecret(fetchImpl: typeof fetch = fetch): Promise<PublicLlmConfig> {
  const res = await fetchImpl('llmConfig.php', { method: 'DELETE', credentials: 'same-origin' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return data.config as PublicLlmConfig
}

export async function fetchProviderModels(
  draft?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelOption[]> {
  const res = await fetchImpl('llmConfig.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'models', draft }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return filterChatModels(Array.isArray(data.models) ? data.models : [])
}

export async function testLlmConnection(
  draft?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmCapabilities> {
  const res = await fetchImpl('llmConfig.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'test', draft }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok) {
    throw new AiClientError(mapToAiUiError(data?.error ?? { code: 'NETWORK_UNREACHABLE', message: `HTTP ${res.status}` }))
  }
  return data.probe as LlmCapabilities
}

export async function fetchMcpSnippets(host: string, fetchImpl: typeof fetch = fetch): Promise<McpSnippetsResponse> {
  const res = await fetchImpl('llmConfig.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'mcp_snippet', host }),
  })
  return (await res.json()) as McpSnippetsResponse
}

export async function fetchHaTopology(fetchImpl: typeof fetch = fetch): Promise<HaTopology> {
  try {
    const res = await fetchImpl('haRegistry.php', { credentials: 'same-origin' })
    const data = (await res.json().catch(() => null)) as HaTopology | null
    if (!data || !data.ok) {
      throw new AiClientError(
        mapToAiUiError({
          code: 'HA_REGISTRY_UNAVAILABLE',
          detail: data?.warning || `HTTP ${res.status}`,
        }),
      )
    }
    return data
  } catch (err) {
    if (err instanceof AiClientError) throw err
    throw new AiClientError(
      mapToAiUiError({
        code: 'HA_REGISTRY_UNAVAILABLE',
        detail: err instanceof Error ? err.message : String(err),
      }),
    )
  }
}

export async function createHomeSnapshot(
  homeId: string,
  label = 'ai-apply',
  fetchImpl: typeof fetch = fetch,
): Promise<HomeSnapshotEntry | null> {
  if (!homeId.trim()) return null
  try {
    const res = await fetchImpl(
      `homeSnapshot.php?action=create&home=${encodeURIComponent(homeId)}&label=${encodeURIComponent(label)}`,
      { method: 'POST', credentials: 'same-origin' },
    )
    const data = await res.json().catch(() => null)
    return data?.snapshot ?? null
  } catch {
    return null
  }
}

export async function listHomeSnapshots(
  homeId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HomeSnapshotEntry[]> {
  if (!homeId.trim()) return []
  const res = await fetchImpl(`homeSnapshot.php?action=list&home=${encodeURIComponent(homeId)}`, {
    credentials: 'same-origin',
  })
  const data = await res.json().catch(() => ({}))
  return Array.isArray(data?.snapshots) ? data.snapshots : []
}

export async function restoreHomeSnapshot(
  homeId: string,
  snapshot: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchImpl(
    `homeSnapshot.php?action=restore&home=${encodeURIComponent(homeId)}&snapshot=${encodeURIComponent(snapshot)}`,
    { method: 'POST', credentials: 'same-origin' },
  )
  const data = await res.json().catch(() => ({}))
  return Boolean(res.ok && data?.ok)
}

/**
 * Stream completion from `llmStream.php` via ReadableStream SSE parser with buffered
 * fallback and full AbortController cancellation.
 */
export async function streamLlmCompletion(params: StreamCompletionParams): Promise<StreamCompletionResult> {
  const fetchImpl = params.fetchImpl ?? fetch
  let res: Response
  try {
    res = await fetchImpl('llmStream.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      credentials: 'same-origin',
      signal: params.signal,
      body: JSON.stringify({
        task: params.task ?? 'authoring',
        role: params.role ?? 'architect',
        ...(params.sessionId?.trim() ? { sessionId: params.sessionId.trim() } : {}),
        messages: params.messages,
        responseSchema: params.responseSchema,
        enableTools: params.enableTools ?? false,
        topology: params.topology ?? undefined,
      }),
    })
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new AiClientError(mapToAiUiError({ code: 'CANCELLED' }))
    }
    throw new AiClientError(
      mapToAiUiError({
        code: 'NETWORK_UNREACHABLE',
        detail: err instanceof Error ? err.message : String(err),
      }),
    )
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase()

  if (!res.ok && !contentType.includes('text/event-stream')) {
    const errJson = await res.json().catch(() => ({}))
    throw new AiClientError(
      mapToAiUiError(
        errJson?.error
          ? { httpStatus: res.status, ...errJson.error }
          : { code: 'NETWORK_UNREACHABLE', httpStatus: res.status },
      ),
    )
  }

  let accText = ''
  let parsedJson: unknown | null = null
  let model: string | undefined
  let provider: string | undefined
  let usage: Record<string, unknown> | null = null

  const handleEvent = (evt: { event: string; data: string }) => {
    let payload: Record<string, unknown> = {}
    try {
      payload = JSON.parse(evt.data) as Record<string, unknown>
    } catch {
      payload = { text: evt.data }
    }

    if (evt.event === 'delta' && typeof payload.text === 'string') {
      accText += payload.text
      params.onDelta?.(payload.text)
    } else if (evt.event === 'json') {
      parsedJson = payload.data ?? payload
    } else if (evt.event === 'tool_call' && typeof payload.name === 'string') {
      params.onToolCall?.(payload.name, (payload.arguments as Record<string, unknown>) ?? {})
    } else if (evt.event === 'usage') {
      usage = payload
    } else if (evt.event === 'done') {
      if (typeof payload.model === 'string') model = payload.model
      if (typeof payload.provider === 'string') provider = payload.provider
    } else if (evt.event === 'error') {
      throw new AiClientError(mapToAiUiError(payload))
    }
  }

  if (contentType.includes('text/event-stream') && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const { events, remainder } = parseSseEvents(buf)
        buf = remainder
        for (const evt of events) {
          handleEvent(evt)
        }
      }
      buf += decoder.decode()
      if (buf.trim()) {
        const { events } = parseSseEvents(buf + '\n\n')
        for (const evt of events) {
          handleEvent(evt)
        }
      }
    } catch (err: unknown) {
      if (err instanceof AiClientError) throw err
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new AiClientError(mapToAiUiError({ code: 'CANCELLED' }))
      }
      throw new AiClientError(
        mapToAiUiError({
          code: 'STREAM_INTERRUPTED',
          detail: err instanceof Error ? err.message : String(err),
        }),
      )
    }
  } else {
    // Buffered fallback (handles non-streaming responses or environments without ReadableStream)
    const rawText = await res.text()
    if (rawText.includes('event:') && rawText.includes('data:')) {
      const { events } = parseSseEvents(rawText + '\n\n')
      for (const evt of events) {
        handleEvent(evt)
      }
    } else {
      accText = rawText
      parsedJson = extractJsonFromText(rawText)
    }
  }

  if (parsedJson === null && accText) {
    parsedJson = extractJsonFromText(accText)
  }

  return { text: accText, json: parsedJson, model, provider, usage }
}
