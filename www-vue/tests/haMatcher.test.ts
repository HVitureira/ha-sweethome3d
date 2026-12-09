import { describe, it, expect } from 'vitest'
import { renderBlueprintSvgString } from '../src/ai/blueprintSvg'
import {
  generateQuickAutoLayoutFromHa,
  groupTopologyDevices,
  mapEntityToCatalogId,
  matchAreasToRooms,
  type HaTopology,
} from '../src/ai/haMatcher'

const sampleTopology: HaTopology = {
  ok: true,
  source: 'websocket+states',
  floors: [{ floor_id: 'ground', name: 'Ground Floor', level: 0 }],
  areas: [
    { area_id: 'living_room', name: 'Living Room', floor_id: 'ground', aliases: ['Lounge'] },
    { area_id: 'bedroom', name: 'Master Bedroom', floor_id: 'ground' },
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground' },
  ],
  devices: [
    {
      device_id: 'dev_shelly_motion',
      name: 'Living Room Shelly Motion',
      area_id: 'living_room',
      entity_ids: [
        'binary_sensor.living_motion',
        'sensor.living_illuminance',
        'sensor.living_motion_battery',
      ],
    },
    {
      device_id: 'dev_aqara_th',
      name: 'Bedroom Climate Sensor',
      area_id: 'bedroom',
      entity_ids: ['sensor.bedroom_temperature', 'sensor.bedroom_humidity'],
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
      device_id: 'dev_shelly_motion',
    },
    {
      entity_id: 'sensor.living_illuminance',
      domain: 'sensor',
      name: 'Living Illuminance',
      device_class: 'illuminance',
      unit: 'lx',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: 'dev_shelly_motion',
    },
    {
      entity_id: 'sensor.living_motion_battery',
      domain: 'sensor',
      name: 'Living Motion Battery',
      device_class: 'battery',
      unit: '%',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: 'dev_shelly_motion',
    },
    {
      entity_id: 'sensor.bedroom_temperature',
      domain: 'sensor',
      name: 'Bedroom Temp',
      device_class: 'temperature',
      unit: '°C',
      area_id: 'bedroom',
      area_name: 'Master Bedroom',
      device_id: 'dev_aqara_th',
    },
    {
      entity_id: 'sensor.bedroom_humidity',
      domain: 'sensor',
      name: 'Bedroom Humidity',
      device_class: 'humidity',
      unit: '%',
      area_id: 'bedroom',
      area_name: 'Master Bedroom',
      device_id: 'dev_aqara_th',
    },
    {
      entity_id: 'light.kitchen_ceiling',
      domain: 'light',
      name: 'Kitchen Ceiling Light',
      area_id: 'kitchen',
      area_name: 'Kitchen',
      device_id: null,
    },
    {
      entity_id: 'climate.living_ac',
      domain: 'climate',
      name: 'Living Room AC',
      area_id: 'living_room',
      area_name: 'Living Room',
      device_id: null,
    },
  ],
  aiTasks: [{ entity_id: 'ai_task.home_assistant', name: 'Home Assistant AI' }],
}

describe('haMatcher deterministic topology matching & quick auto-layout', () => {
  it('maps domains and device_classes to canonical ha_* catalog IDs and ignores battery sensors', () => {
    expect(mapEntityToCatalogId(sampleTopology.entities[0])).toBe('ha_sensor_motion')
    expect(mapEntityToCatalogId(sampleTopology.entities[1])).toBe('ha_sensor_light')
    expect(mapEntityToCatalogId(sampleTopology.entities[2])).toBeNull() // battery ignored
    expect(mapEntityToCatalogId(sampleTopology.entities[5])).toBe('ha_light_ceiling')
    expect(mapEntityToCatalogId(sampleTopology.entities[6])).toBe('ha_climate_ac')
  })

  it('groups Shelly motion + illuminance + battery siblings into one ha_sensor_motion_light and temp+humidity into ha_sensor_temp_humidity', () => {
    const grouped = groupTopologyDevices(sampleTopology)
    const ids = grouped.map((g) => g.catalogId).sort()
    expect(ids).toEqual([
      'ha_climate_ac',
      'ha_light_ceiling',
      'ha_sensor_motion_light',
      'ha_sensor_temp_humidity',
    ])

    const motionLight = grouped.find((g) => g.catalogId === 'ha_sensor_motion_light')
    expect(motionLight?.primaryEntityId).toBe('binary_sensor.living_motion')
    expect(motionLight?.illuminanceEntityId).toBe('sensor.living_illuminance')
    expect(motionLight?.batteryEntityId).toBe('sensor.living_motion_battery')
    expect(motionLight?.siblingEntityIds).toContain('sensor.living_illuminance')
    expect(motionLight?.defaultElevationM).toBe(2.2)
  })

  it('matches HA Areas to rooms via exact name, alias, and token overlap', () => {
    const matches = matchAreasToRooms(
      [
        { id: 'r1', name: 'Lounge', points: [[0, 0], [4, 0], [4, 4], [0, 4]] },
        { id: 'r2', name: 'Bedroom', points: [[4, 0], [8, 0], [8, 4], [4, 4]] },
      ],
      sampleTopology.areas,
    )
    expect(matches.find((m) => m.roomId === 'r1')?.areaId).toBe('living_room')
    expect(matches.find((m) => m.roomId === 'r2')?.areaId).toBe('bedroom')
  })

  it('generates a complete multi-room HomeSpec with shared walls, openings, and HA devices without any LLM call', () => {
    const spec = generateQuickAutoLayoutFromHa(sampleTopology, 'Auto Home')
    expect(spec.name).toBe('Auto Home')
    expect(spec.rooms.length).toBe(3)
    expect(spec.walls.length).toBeGreaterThanOrEqual(8)
    expect(spec.openings.some((o) => o.catalogId === 'eTeks#frontDoor')).toBe(true)
    // Every generated opening must have projected (x, y, angleDeg) so BlueprintPreview renders doors/windows!
    for (const o of spec.openings) {
      expect(typeof o.x).toBe('number')
      expect(typeof o.y).toBe('number')
      expect(typeof o.angleDeg).toBe('number')
    }
    const svg = renderBlueprintSvgString(spec)
    expect(svg).toContain('#f59e0b') // doors rendered in SVG
    expect(spec.items.length).toBe(4)
    const combo = spec.items.find((i) => i.catalogId === 'ha_sensor_motion_light')
    expect(combo?.haEntityId).toBe('binary_sensor.living_motion')
    expect(combo?.illuminanceEntityId).toBe('sensor.living_illuminance')
    expect(combo?.batteryEntityId).toBe('sensor.living_motion_battery')
    expect(spec.items.some((i) => i.catalogId === 'ha_climate_ac' && i.haEntityId === 'climate.living_ac')).toBe(true)
  })
})
