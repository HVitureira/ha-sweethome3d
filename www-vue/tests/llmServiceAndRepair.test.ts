import { describe, it, expect, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { buildCatalogIndexFromJson } from '../src/ai/catalogIndex'
import { HOME_PATCH_JSON_SCHEMA, HOME_SPEC_JSON_SCHEMA } from '../src/ai/homeSpec'
import {
  AiClientError,
  createLabelAnonymizer,
  parseSseEvents,
  streamLlmCompletion,
} from '../src/ai/llmService'
import { runWithPatchRepairLoop, runWithSpecRepairLoop } from '../src/ai/repairLoop'
import { runTwoStageVisionPipeline } from '../src/ai/multimodal'
import { useAiStore } from '../src/stores/aiStore'

const catalogPath = path.resolve(__dirname, '../../sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json')
const catalog = buildCatalogIndexFromJson(JSON.parse(fs.readFileSync(catalogPath, 'utf-8')))

describe('llmService, repairLoop & multimodal pipeline', () => {
  it('parses SSE events while ignoring : keepalive comments and handles buffered fallback', async () => {
    const parsed = parseSseEvents(
      ': keepalive\n\nevent: delta\ndata: {"text":"{\\"name\\":\\"Test\\"}"}\n\nevent: done\ndata: {"model":"gpt-4.1-mini"}\n\n',
    )
    expect(parsed.events.length).toBe(2)
    expect(parsed.events[0].event).toBe('delta')
    expect(parsed.events[1].event).toBe('done')

    // Buffered fallback test (non-SSE JSON text response)
    const mockFetch = vi.fn(async () => new Response('{"name":"Buffered","rooms":[],"walls":[],"openings":[],"items":[]}', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch

    const res = await streamLlmCompletion({
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: mockFetch,
    })
    expect((res.json as Record<string, unknown>)?.name).toBe('Buffered')
  })

  it('anonymizes and cleanly restores personal room names and HA entity IDs', () => {
    const anon = createLabelAnonymizer(['Alice Bedroom', 'sensor.alice_bedroom_temperature'])
    const masked = anon.anonymizeText('Place sensor.alice_bedroom_temperature inside Alice Bedroom')
    expect(masked).not.toContain('Alice')
    expect(masked).not.toContain('alice_bedroom')

    const restored = anon.restoreDeep({
      name: 'Alice Home',
      rooms: [{ name: anon.anonymizeText('Alice Bedroom') }],
      items: [{ haEntityId: anon.anonymizeText('sensor.alice_bedroom_temperature') }],
    })
    expect(restored.rooms[0].name).toBe('Alice Bedroom')
    expect(restored.items[0].haEntityId).toBe('sensor.alice_bedroom_temperature')
  })

  it('recovers via silent repair loop on invalid first turn (max 2 retries using editor role)', async () => {
    const rolesUsed: string[] = []
    let callIdx = 0
    const mockRunner = vi.fn(async (p) => {
      rolesUsed.push(p.role ?? 'architect')
      callIdx++
      if (callIdx === 1) {
        return { text: '{"name":"Broken","walls":[],"rooms":[],"openings":[],"items":[]}', json: null }
      }
      return {
        text: JSON.stringify({
          name: 'Repaired Home',
          walls: [{ id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 }],
          rooms: [{ id: 'r1', name: 'Office', points: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
          openings: [],
          items: [],
        }),
        json: null,
        model: 'fast-editor',
      }
    })

    const out = await runWithSpecRepairLoop({
      initialMessages: [{ role: 'user', content: 'Make an office' }],
      responseSchema: HOME_SPEC_JSON_SCHEMA,
      validateOpts: { catalog },
      streamRunner: mockRunner,
    })

    expect(out.repairAttempts).toBe(1)
    expect(rolesUsed).toEqual(['architect', 'editor'])
    expect(out.data.name).toBe('Repaired Home')
  })

  it('orchestrates 2-stage vision pipeline and blocks cleanly when visionSupported is false', async () => {
    await expect(
      runTwoStageVisionPipeline({
        imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        mode: 'floorplan',
        catalog,
        visionSupported: false,
      }),
    ).rejects.toMatchObject({ uiError: { code: 'VISION_UNSUPPORTED' } })

    const stages: string[] = []
    const mockRunner = vi.fn(async () => ({
      text: JSON.stringify({
        name: 'Sketch Plan',
        walls: [
          { id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 },
          { id: 'w2', x1: 4, y1: 0, x2: 4, y2: 4 },
        ],
        rooms: [{ id: 'r1', name: 'Living Room', points: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
        openings: [],
        items: [],
      }),
      json: null,
    }))

    const res = await runTwoStageVisionPipeline({
      imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      mode: 'floorplan',
      scaleAnchor: 'Living room width = 4m',
      catalog,
      visionSupported: true,
      topology: {
        ok: true,
        source: 'websocket+states',
        floors: [],
        areas: [{ area_id: 'living_room', name: 'Living Room', floor_id: null }],
        devices: [],
        entities: [
          { entity_id: 'light.living_main', domain: 'light', name: 'Living Light', area_id: 'living_room' },
        ],
        aiTasks: [],
      },
      onStage: (u) => stages.push(u.stage),
      streamRunner: mockRunner,
    })

    expect(stages).toContain('vision_geometry')
    expect(stages).toContain('populating_ha')
    expect(res.spec.items.some((i) => i.haEntityId === 'light.living_main')).toBe(true)
  })

  it('maintains per-conversation sessionId in aiStore and forwards it through streamLlmCompletion and repair loops', async () => {
    setActivePinia(createPinia())
    const store = useAiStore()
    const initialSid = store.sessionId
    expect(initialSid).toBeTruthy()
    expect(initialSid.length).toBeGreaterThan(8)

    // Resetting session for a new Wizard run generates a fresh sessionId
    const wizardSid = store.resetSession()
    expect(wizardSid).toBeTruthy()
    expect(wizardSid).not.toBe(initialSid)
    expect(store.sessionId).toBe(wizardSid)

    // Clearing Co-Editor chat history regenerates sessionId
    await store.clearHistory()
    expect(store.sessionId).toBeTruthy()
    expect(store.sessionId).not.toBe(wizardSid)

    // streamLlmCompletion includes sessionId when provided and omits it when blank
    let capturedBodies: Array<Record<string, unknown>> = []
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response('{"name":"Ok","rooms":[],"walls":[],"openings":[],"items":[]}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    await streamLlmCompletion({
      sessionId: store.sessionId,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: mockFetch,
    })
    expect(capturedBodies[0].sessionId).toBe(store.sessionId)

    await streamLlmCompletion({
      messages: [{ role: 'user', content: 'no session' }],
      fetchImpl: mockFetch,
    })
    expect('sessionId' in capturedBodies[1]).toBe(false)

    // Repair loops preserve the exact sessionId across initial and repair turns
    const seenSids: Array<string | undefined> = []
    let turn = 0
    await runWithPatchRepairLoop({
      initialMessages: [{ role: 'user', content: 'add room' }],
      currentSpec: { name: 'Demo', walls: [], rooms: [], openings: [], items: [] },
      responseSchema: HOME_PATCH_JSON_SCHEMA,
      validateOpts: { catalog },
      sessionId: 'patch-sess-999',
      streamRunner: async (p) => {
        seenSids.push(p.sessionId)
        turn++
        if (turn === 1) return { text: 'not json', json: null }
        return {
          text: JSON.stringify({
            summary: 'Add office room',
            ops: [{ op: 'add_room', room: { id: 'r1', name: 'Office', points: [[0, 0], [3, 0], [3, 3], [0, 3]] } }],
          }),
          json: null,
        }
      },
    })
    expect(seenSids).toEqual(['patch-sess-999', 'patch-sess-999'])
  })
})
