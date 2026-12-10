import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { buildCatalogIndexFromJson } from '../src/ai/catalogIndex'
import type { HaTopology } from '../src/ai/haMatcher'
import {
  applyHomePatchToSpec,
  extractSelectedItemsContext,
  type HomeSpec,
} from '../src/ai/homeSpec'
import { runTwoStageVisionPipeline } from '../src/ai/multimodal'
import {
  buildHomePatchMessages,
  buildHomeSpecMessages,
  filterTopologyBySelectedAreas,
  formatTopologyForPrompt,
  HOMESPEC_JSON_EXAMPLE,
} from '../src/ai/prompts'

const catalogPath = path.resolve(__dirname, '../../sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json')
const catalog = buildCatalogIndexFromJson(JSON.parse(fs.readFileSync(catalogPath, 'utf-8')))

const richTopology: HaTopology = {
  ok: true,
  source: 'websocket+states',
  floors: [{ floor_id: 'ground', name: 'Ground Floor', level: 0 }],
  areas: [
    { area_id: 'living_room', name: 'Living Room', floor_id: 'ground' },
    { area_id: 'garage', name: 'Garage', floor_id: 'ground' },
  ],
  devices: [
    {
      device_id: 'dev_shelly',
      name: 'Living Shelly Motion',
      area_id: 'living_room',
      entity_ids: ['binary_sensor.living_motion', 'sensor.living_lux', 'sensor.living_batt'],
    },
  ],
  entities: [
    {
      entity_id: 'binary_sensor.living_motion',
      domain: 'binary_sensor',
      name: 'Living Motion',
      device_class: 'motion',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: 'dev_shelly',
    },
    {
      entity_id: 'sensor.living_lux',
      domain: 'sensor',
      name: 'Living Lux',
      device_class: 'illuminance',
      unit: 'lx',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: 'dev_shelly',
    },
    {
      entity_id: 'sensor.living_batt',
      domain: 'sensor',
      name: 'Living Battery',
      device_class: 'battery',
      unit: '%',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: 'dev_shelly',
    },
    {
      entity_id: 'light.living_ceiling',
      domain: 'light',
      name: 'Living Ceiling Light',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: null,
    },
    {
      entity_id: 'media_player.living_tv',
      domain: 'media_player',
      name: 'Living TV',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: null,
    },
    {
      entity_id: 'sensor.wifi_rssi',
      domain: 'sensor',
      name: 'WiFi RSSI',
      device_class: 'signal_strength',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: null,
    },
    {
      entity_id: 'light.garage_bulb',
      domain: 'light',
      name: 'Garage Bulb',
      area_id: 'garage',
      area_name: 'Garage',
      device_id: null,
    },
    {
      entity_id: 'switch.unassigned_plug',
      domain: 'switch',
      name: 'Mystery Plug',
      device_class: 'outlet',
      area_id: null,
      area_name: null,
      device_id: null,
    },
  ],
  aiTasks: [],
}

describe('calibrated AI authoring prompts & multimodal grounding', () => {
  it('groups physical multi-entity HA hardware, filters unsupported/diagnostic entities, tags [BOUND]/[UNBOUND], and gates tool hints', () => {
    const bound = new Set(['light.living_ceiling'])
    const noTools = formatTopologyForPrompt(richTopology, {
      boundEntityIds: bound,
      toolsEnabled: false,
      maxDevices: 2,
    })

    expect(noTools).toContain('catalogId=ha_sensor_motion_light')
    expect(noTools).toContain('haEntityId=binary_sensor.living_motion')
    expect(noTools).toContain('illuminanceEntityId=sensor.living_lux')
    expect(noTools).toContain('batteryEntityId=sensor.living_batt')
    expect(noTools).toContain('[BOUND] Living Ceiling Light')
    expect(noTools).toContain('[UNBOUND] Living Shelly Motion')
    // Unsupported domains & diagnostic-only sensors excluded
    expect(noTools).not.toContain('media_player.living_tv')
    expect(noTools).not.toContain('sensor.wifi_rssi')
    // Tool instructions must NOT appear when toolsEnabled=false
    expect(noTools).not.toContain('search_entities')

    const withTools = formatTopologyForPrompt(richTopology, {
      boundEntityIds: bound,
      toolsEnabled: true,
      maxDevices: 2,
    })
    expect(withTools).toContain('search_entities')
  })

  it('includes inward wall-normal & headroom rules and prevents unassigned entity leakage on strict area subset', () => {
    const msgs = buildHomeSpecMessages({
      userPrompt: 'Build my living room',
      catalog,
      topology: richTopology,
      selectedAreaIds: ['living_room'],
      toolsEnabled: false,
    })

    const sys = String(msgs[0].content)
    expect(sys).toContain('elevation + height <= wallHeight')
    expect(sys).toContain('North wall (y = minY) -> angleDeg: 0')
    expect(sys).toContain('East wall (x = maxX) -> angleDeg: 90')
    expect(sys).toContain('South wall (y = maxY) -> angleDeg: 180')
    expect(sys).toContain('West wall (x = minX) -> angleDeg: 270')
    expect(sys).toContain('ha_light_bulb at wallHeight - 0.25')
    expect(sys).toContain('ha_climate_ac')
    // Selected strict subset ['living_room'] must NOT leak garage or unassigned entities
    expect(sys).toContain('binary_sensor.living_motion')
    expect(sys).not.toContain('light.garage_bulb')
    expect(sys).not.toContain('switch.unassigned_plug')
  })

  it('injects HOME SUMMARY, structured selectedItems, [BOUND]/[UNBOUND] tags, and last 4 turns in Co-Editor prompts', () => {
    const currentSpec: HomeSpec = {
      version: 1,
      name: 'Demo Home',
      wallHeight: 2.5,
      rooms: [{ id: 'room_1', name: 'Living Room', points: [[0, 0], [5, 0], [5, 4], [0, 4]] }],
      walls: [],
      openings: [],
      items: [
        {
          id: 'item_ceil_1',
          catalogId: 'ha_light_ceiling',
          name: 'Living Ceiling',
          x: 2.5,
          y: 2,
          elevation: 2.4,
          haEntityId: 'light.living_ceiling',
        },
      ],
    }

    const msgs = buildHomePatchMessages({
      userInstruction: 'Move it 15 cm lower',
      currentSpec,
      selectedItems: [
        {
          id: 'item_ceil_1',
          name: 'Living Ceiling',
          catalogId: 'ha_light_ceiling',
          x: 2.5,
          y: 2,
          elevation: 2.4,
          haEntityId: 'light.living_ceiling',
        },
      ],
      recentTurns: [
        { role: 'user', text: 'Turn 1' },
        { role: 'assistant', text: 'Did turn 1', opTargets: ['add_item:old_1'] },
        { role: 'user', text: 'Turn 2' },
        { role: 'assistant', text: 'Did turn 2', opTargets: ['add_item:item_ceil_1'] },
        { role: 'user', text: 'Turn 3' },
        { role: 'assistant', text: 'Did turn 3', opTargets: ['update_item:item_ceil_1'] },
      ],
      catalog,
      topology: richTopology,
    })

    // system + 4 recent turns + current user prompt = 6 messages
    expect(msgs.length).toBe(6)
    expect(String(msgs[0].content)).toContain('[BOUND] Living Ceiling Light')
    expect(String(msgs[0].content)).toContain('[UNBOUND] Living Shelly Motion')
    expect(String(msgs[1].content)).toBe('Turn 2')
    expect(String(msgs[4].content)).toContain('update_item:item_ceil_1')

    const finalUser = String(msgs[5].content)
    expect(finalUser).toContain('HOME SUMMARY:')
    expect(finalUser).toContain('center=(2.5, 2)')
    expect(finalUser).toContain('id=item_ceil_1')
    expect(finalUser).toContain('haEntityId=light.living_ceiling')
  })

  it('grounds floorplan Stage 1 with example + HA area hints, and omits openings / scopes HA in room_photo mode', async () => {
    let capturedSystem = ''
    const mockStream = async (params: any) => {
      capturedSystem = String(params.messages[0].content)
      return {
        text: '',
        json: {
          version: 1,
          name: 'Vision Home',
          wallHeight: 2.5,
          rooms: [{ id: 'room_1', name: 'Living Room', haAreaId: 'living_room', points: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
          walls: [{ id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 }],
          openings: [],
          items: [],
        },
      }
    }

    await runTwoStageVisionPipeline({
      imageDataUrl: 'data:image/jpeg;base64,AA==',
      mode: 'floorplan',
      catalog,
      topology: richTopology,
      selectedAreaIds: ['living_room'],
      streamRunner: mockStream,
    })
    expect(capturedSystem).toContain(HOMESPEC_JSON_EXAMPLE.slice(0, 40))
    expect(capturedSystem).toContain('Living Room (haAreaId="living_room")')
    expect(capturedSystem).not.toContain('Garage')

    const photoRes = await runTwoStageVisionPipeline({
      imageDataUrl: 'data:image/jpeg;base64,AA==',
      mode: 'room_photo',
      catalog,
      topology: richTopology,
      streamRunner: mockStream,
    })
    expect(capturedSystem).not.toContain('OPENINGS (use ONLY')
    expect(capturedSystem).toContain('SMART HOME DEVICES')
    // room_photo Stage 2 must NOT dump garage or unassigned devices into the single room
    expect(photoRes.spec.items.some((i) => i.haEntityId === 'light.garage_bulb')).toBe(false)
    expect(photoRes.spec.items.some((i) => i.haEntityId === 'switch.unassigned_plug')).toBe(false)
    expect(photoRes.spec.items.some((i) => i.haEntityId === 'light.living_ceiling')).toBe(true)
  })

  it('normalizes malformed recentTurns to strict user/assistant alternation (Anthropic-safe) and treats unknown area IDs as strict subsets', () => {
    const filtered = filterTopologyBySelectedAreas(richTopology, ['living_room', 'deleted_area_id'])
    expect(filtered?.areas.map((a) => a.area_id)).toEqual(['living_room'])
    expect(filtered?.entities.some((e) => e.entity_id === 'switch.unassigned_plug')).toBe(false)

    const currentSpec: HomeSpec = {
      version: 1,
      name: 'Demo',
      wallHeight: 2.5,
      rooms: [],
      walls: [],
      openings: [],
      items: [],
    }
    const msgs = buildHomePatchMessages({
      userInstruction: 'Move it',
      currentSpec,
      recentTurns: [
        { role: 'assistant', text: 'Orphan assistant reply' },
        { role: 'user', text: 'First ask' },
        { role: 'assistant', text: 'First answer' },
        { role: 'user', text: 'Dangling user turn without reply' },
      ],
      catalog,
      topology: richTopology,
    })
    // Must strictly alternate after system: user, assistant, user (current)
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(msgs[1].content).toBe('First ask')
    expect(msgs[2].content).toBe('First answer')
  })

  it('extracts selected furniture with exact HomeSpec IDs and excludes selected walls/rooms from furniture context', () => {
    const wallObj = { getId: () => 'w1', getProperty: () => 'wall_1' } as unknown as SH3DWall
    const roomObj = { getName: () => 'Living Room', getPoints: () => [] } as unknown as SH3DRoom
    const manualPiece = {
      getName: () => 'Smart Light Bulb',
      getCatalogId: () => 'ha_light_bulb',
      getX: () => 250,
      getY: () => 200,
      getElevation: () => 225,
      getProperty: (k: string) => (k === 'haEntityId' ? 'light.living_ceiling' : null),
    } as unknown as SH3DFurniture
    const otherPiece = { getName: () => 'Sofa', getCatalogId: () => 'eTeks#sofa' } as unknown as SH3DFurniture

    const mockHome = {
      getWalls: () => [wallObj],
      getRooms: () => [roomObj],
      getFurniture: () => [otherPiece, manualPiece],
      getSelectedItems: () => [wallObj, roomObj, manualPiece] as unknown as SH3DFurniture[],
    } as unknown as SH3DHome

    const ctx = extractSelectedItemsContext(mockHome)
    expect(ctx.names).toEqual(['Wall (wall_1)', 'Living Room', 'Smart Light Bulb'])
    expect(ctx.items).toHaveLength(1)
    expect(ctx.items[0]).toMatchObject({
      id: 'item_1', // matches extractHomeSpecFromLiveHome index!
      name: 'Smart Light Bulb',
      catalogId: 'ha_light_bulb',
      x: 2.5,
      y: 2,
      elevation: 2.25,
      haEntityId: 'light.living_ceiling',
    })

    // applyHomePatchToSpec resolves exact id before name when updating
    const patched = applyHomePatchToSpec(
      {
        version: 1,
        name: 'Dup',
        wallHeight: 2.5,
        rooms: [],
        walls: [],
        openings: [],
        items: [
          { id: 'item_0', catalogId: 'eTeks#sofa', name: 'item_1', x: 1, y: 1 },
          { id: 'item_1', catalogId: 'ha_light_bulb', name: 'Bulb', x: 2, y: 2, elevation: 2.25 },
        ],
      },
      { summary: 'lower bulb', ops: [{ op: 'update_item', id: 'item_1', item: { elevation: 2.1 } }] },
    )
    expect(patched.items[0].elevation).toBeUndefined()
    expect(patched.items[1].elevation).toBe(2.1)
  })
})
