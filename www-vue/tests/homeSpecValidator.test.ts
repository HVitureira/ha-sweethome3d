import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { buildCatalogIndexFromJson } from '../src/ai/catalogIndex'
import { validateHomePatch, validateHomeSpec } from '../src/ai/validator'

const catalogPath = path.resolve(__dirname, '../../sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json')
const catalog = buildCatalogIndexFromJson(JSON.parse(fs.readFileSync(catalogPath, 'utf-8')))

describe('4-layer deterministic HomeSpec validator', () => {
  it('snaps near-coincident wall endpoints within 15cm and validates closed room polygons', () => {
    const res = validateHomeSpec(
      {
        name: 'Test Apartment',
        wallHeight: 2.5,
        walls: [
          { id: 'w1', x1: 0, y1: 0, x2: 5, y2: 0 },
          { id: 'w2', x1: 5.08, y1: 0.05, x2: 5, y2: 4 }, // 9.4cm away from (5,0) -> snaps!
          { id: 'w3', x1: 5, y1: 4, x2: 0, y2: 4 },
          { id: 'w4', x1: 0, y1: 4, x2: 0, y2: 0 },
        ],
        rooms: [
          { id: 'r1', name: 'Living Room', points: [[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]] },
        ],
        openings: [{ id: 'd1', catalogId: 'front_door', wallId: 'w1', offset: 0.5 }],
        items: [],
      },
      { catalog },
    )

    expect(res.valid).toBe(true)
    expect(res.sanitized.walls[1].x1).toBe(5)
    expect(res.sanitized.walls[1].y1).toBe(0)
    expect(res.sanitized.rooms[0].points.length).toBe(4) // stripped duplicate closing vertex
    expect(res.sanitized.openings[0].catalogId).toBe('eTeks#frontDoor')
    expect(res.sanitized.openings[0].x).toBe(2.5)
    expect(res.sanitized.openings[0].y).toBe(0)
    expect(res.sanitized.openings[0].angleDeg).toBe(0)
  })

  it('normalizes catalog aliases, strips unknown items, strips hallucinated HA entities, and clamps elevation', () => {
    const liveEntities = new Set(['sensor.living_room_temperature', 'light.living_room_main'])

    const res = validateHomeSpec(
      {
        name: 'Validation Stress Test',
        wallHeight: 2.5,
        walls: [{ id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 }],
        rooms: [{ id: 'r1', name: 'Living', points: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
        openings: [],
        items: [
          { id: 'i1', catalogId: 'sofa', x: 2, y: 2 },
          { id: 'i2', catalogId: 'sofa', x: 2.05, y: 2.02 }, // overlap warning!
          { id: 'i3', catalogId: 'temperature_sensor', x: 0.2, y: 1, elevation: 9.5, haEntityId: 'sensor.living_room_temperature' },
          { id: 'i4', catalogId: 'ha_light_bulb', x: 2, y: 2, haEntityId: 'light.hallucinated_entity' },
          { id: 'i5', catalogId: 'nonexistent_spaceship', x: 1, y: 1 },
        ],
      },
      { catalog, validHaEntityIds: liveEntities },
    )

    expect(res.valid).toBe(true)
    expect(res.droppedCount).toBe(1) // i5 dropped
    expect(res.sanitized.items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3', 'i4'])
    expect(res.sanitized.items[0].catalogId).toBe('eTeks#sofa')
    expect(res.sanitized.items[2].catalogId).toBe('ha_sensor_temperature')
    expect(res.sanitized.items[2].elevation).toBe(2.45) // clamped from 9.5 to wallHeight 2.5 - height 0.05
    expect(res.sanitized.items[2].haEntityId).toBe('sensor.living_room_temperature')
    expect(res.sanitized.items[3].haEntityId).toBeNull() // hallucinated entity stripped
    expect(res.warnings.some((w) => w.message.includes('overlap'))).toBe(true)
    expect(res.warnings.some((w) => w.message.includes('hallucinated'))).toBe(true)
  })

  it('rejects degenerate walls and <3-point rooms with Layer 4 repair prompt payload', () => {
    const res = validateHomeSpec(
      {
        name: 'Broken',
        walls: [{ id: 'w_short', x1: 0, y1: 0, x2: 0.02, y2: 0 }],
        rooms: [{ id: 'r_bad', name: 'LineRoom', points: [[0, 0], [3, 0]] }],
        openings: [],
        items: [],
      },
      { catalog },
    )

    expect(res.valid).toBe(false)
    expect(res.errors.length).toBeGreaterThanOrEqual(2)
    expect(res.repairPromptPayload).toContain('w_short')
    expect(res.repairPromptPayload).toContain('LineRoom')
  })

  it('validates HomePatch ops and drops invalid catalog or hallucinated bind_ha_entity', () => {
    const baseSpec = {
      version: 1,
      name: 'Base',
      wallHeight: 2.5,
      rooms: [],
      walls: [],
      openings: [],
      items: [{ id: 'ac_1', catalogId: 'ha_climate_ac', x: 1, y: 1 }],
    }
    const res = validateHomePatch(
      {
        summary: 'Bind AC and add sofa',
        ops: [
          { op: 'add_item', item: { id: 's1', catalogId: 'couch', x: 2, y: 2 } },
          { op: 'bind_ha_entity', itemId: 'ac_1', haEntityId: 'climate.living_room_ac' },
          { op: 'bind_ha_entity', itemId: 'ac_1', haEntityId: 'climate.fake_unit' },
        ],
      },
      baseSpec,
      { catalog, validHaEntityIds: new Set(['climate.living_room_ac']) },
    )

    expect(res.valid).toBe(true)
    expect(res.sanitized.ops.length).toBe(2)
    expect(res.droppedCount).toBe(1)
  })

  it('rejects malformed add_wall / add_room ops in validateHomePatch instead of passing them unvalidated', () => {
    const baseSpec = {
      version: 1,
      name: 'Base',
      wallHeight: 2.5,
      rooms: [],
      walls: [],
      openings: [],
      items: [],
    }
    const res = validateHomePatch(
      {
        summary: 'Broken geometry patch',
        ops: [
          { op: 'add_wall', wall: { id: 'w_bad', x1: Number.NaN, y1: 0, x2: 4, y2: 0 } },
          { op: 'add_room', room: { id: 'r_bad', name: 'Bad', points: [[0, 0]] } },
          { op: 'update_item', id: 'i1', item: { x: 2, haEntityId: 'sensor.hallucinated' } },
        ],
      },
      baseSpec,
      { catalog, validHaEntityIds: new Set(['sensor.real']) },
    )
    expect(res.valid).toBe(false)
    expect(res.errors.length).toBe(2)
    expect(res.sanitized.ops.length).toBe(1)
    expect((res.sanitized.ops[0] as any).item.haEntityId).toBeUndefined()
  })

  it('tolerantly normalizes cheap-model start/end wall arrays, polygon room aliases, and flat patch ops', () => {
    const specRes = validateHomeSpec(
      {
        version: 1,
        name: 'Cheap Model Home',
        wallHeight: 2.5,
        walls: [
          { id: 'w1', start: [0, 0], end: [5, 0] },
          { id: 'w2', from: { x: 5, y: 0 }, to: { x: 5, y: 4 } },
        ],
        rooms: [
          { id: 'r1', name: 'Living Room', polygon: [[0, 0], [5, 0], [5, 4], [0, 4]] },
        ],
        openings: [],
        items: [],
      },
      { catalog },
    )
    expect(specRes.valid).toBe(true)
    expect(specRes.sanitized.walls).toHaveLength(2)
    expect(specRes.sanitized.walls[0]).toMatchObject({ x1: 0, y1: 0, x2: 5, y2: 0 })
    expect(specRes.sanitized.walls[1]).toMatchObject({ x1: 5, y1: 0, x2: 5, y2: 4 })
    expect(specRes.sanitized.rooms[0].points).toHaveLength(4)

    const patchRes = validateHomePatch(
      {
        summary: 'Flat ops from cheap model',
        ops: [
          { op: 'add_item', catalogId: 'ha_sensor_motion', name: 'Motion', x: 1, y: 2 },
          { op: 'add_wall', start: [0, 4], end: [5, 4] },
        ],
      },
      specRes.sanitized,
      { catalog },
    )
    expect(patchRes.valid).toBe(true)
    expect(patchRes.sanitized.ops).toHaveLength(2)
    expect(patchRes.sanitized.ops[0]).toMatchObject({
      op: 'add_item',
      item: { catalogId: 'ha_sensor_motion', x: 1, y: 2 },
    })
    expect(patchRes.sanitized.ops[1]).toMatchObject({
      op: 'add_wall',
      wall: { x1: 0, y1: 4, x2: 5, y2: 4 },
    })
  })

  it('enforces ceiling-headroom elevation clamping across validateHomeSpec, add_item, and update_item', () => {
    const specRes = validateHomeSpec(
      {
        name: 'Low Ceiling Home',
        wallHeight: 2.2,
        walls: [{ id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 }],
        rooms: [{ id: 'r1', name: 'Room', points: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
        openings: [],
        items: [
          { id: 'bulb_1', catalogId: 'ha_light_bulb', x: 2, y: 2, elevation: 2.5 },
          { id: 'ceil_1', catalogId: 'ha_light_ceiling', x: 2.5, y: 2, elevation: 2.5 },
          { id: 'ac_1', catalogId: 'ha_climate_ac', x: 2, y: 0.15, elevation: 2.1 },
        ],
      },
      { catalog },
    )
    expect(specRes.valid).toBe(true)
    // wallHeight 2.2 - bulb height 0.12 - margin 0.08 = 2.0
    expect(specRes.sanitized.items[0].elevation).toBe(2.0)
    // wallHeight 2.2 - ceiling height 0.015 - margin 0.05 = 2.135
    expect(specRes.sanitized.items[1].elevation).toBe(2.135)
    // wallHeight 2.2 - AC height 0.30 = 1.9
    expect(specRes.sanitized.items[2].elevation).toBe(1.9)

    const patchRes = validateHomePatch(
      {
        summary: 'Add bulb & raise existing bulb + update switch bindings',
        ops: [
          {
            op: 'add_item',
            item: {
              id: 'bulb_2',
              catalogId: 'ha_light_bulb',
              x: 1,
              y: 1,
              elevation: 2.5,
              controlsEntityId: 'light.hallucinated_lamp',
            },
          },
          {
            op: 'update_item',
            id: 'bulb_1',
            item: {
              elevation: 2.48,
              haEntityId: null,
              illuminanceEntityId: 'sensor.real_lux',
              batteryEntityId: 'sensor.real_batt',
              controlsEntityId: 'light.real_lamp',
              switchType: 'pressure',
            },
          },
        ],
      },
      specRes.sanitized,
      {
        catalog,
        validHaEntityIds: new Set(['sensor.real_lux', 'sensor.real_batt', 'light.real_lamp']),
      },
    )
    expect(patchRes.valid).toBe(true)
    const addOp = patchRes.sanitized.ops[0] as Extract<(typeof patchRes.sanitized.ops)[number], { op: 'add_item' }>
    expect(addOp.item.elevation).toBe(2.0)
    expect(addOp.item.controlsEntityId).toBeNull()

    const updOp = patchRes.sanitized.ops[1] as Extract<(typeof patchRes.sanitized.ops)[number], { op: 'update_item' }>
    expect(updOp.item.elevation).toBe(2.0)
    expect(updOp.item.haEntityId).toBeNull()
    expect(updOp.item.illuminanceEntityId).toBe('sensor.real_lux')
    expect(updOp.item.batteryEntityId).toBe('sensor.real_batt')
    expect(updOp.item.controlsEntityId).toBe('light.real_lamp')
    expect(updOp.item.switchType).toBe('pressure')
  })

  it('strips hallucinated controlsEntityId in bind_ha_entity and prioritizes exact id over name in update_item', () => {
    const baseSpec = {
      version: 1,
      name: 'Priority Test',
      wallHeight: 2.5,
      rooms: [],
      walls: [],
      openings: [],
      items: [
        { id: 'item_a', catalogId: 'eTeks#sofa', name: 'bulb_target', x: 1, y: 1, elevation: 0 },
        { id: 'bulb_target', catalogId: 'ha_light_bulb', name: 'Ceiling Bulb', x: 2, y: 2, elevation: 2.25 },
      ],
    }

    const res = validateHomePatch(
      {
        summary: 'Bind switch & raise bulb',
        ops: [
          {
            op: 'bind_ha_entity',
            itemId: 'item_a',
            haEntityId: 'switch.real_wall',
            controlsEntityId: 'light.hallucinated_target',
          },
          {
            op: 'update_item',
            id: 'bulb_target',
            item: { elevation: 2.5 },
          },
        ],
      },
      baseSpec,
      { catalog, validHaEntityIds: new Set(['switch.real_wall']) },
    )

    expect(res.valid).toBe(true)
    const bindOp = res.sanitized.ops[0] as Extract<(typeof res.sanitized.ops)[number], { op: 'bind_ha_entity' }>
    expect(bindOp.haEntityId).toBe('switch.real_wall')
    expect(bindOp.controlsEntityId).toBeNull()

    // Must match bulb_target (ha_light_bulb: 2.5 - 0.12 - 0.08 = 2.3), NOT item_a (eTeks#sofa: 2.5 - 0.85 = 1.65)!
    const updOp = res.sanitized.ops[1] as Extract<(typeof res.sanitized.ops)[number], { op: 'update_item' }>
    expect(updOp.item.elevation).toBe(2.3)
  })
})
