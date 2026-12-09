import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { buildCatalogIndexFromJson, buildCatalogIndexFromRuntime } from '../src/ai/catalogIndex'

const catalogPath = path.resolve(__dirname, '../../sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json')
const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as Record<string, string>

describe('catalogIndex (113-item DefaultFurnitureCatalog.json)', () => {
  const index = buildCatalogIndexFromJson(rawCatalog)

  it('indexes all 113 catalog entries without drops', () => {
    expect(index.entries.length).toBe(113)
    expect(index.byId.size).toBe(113)
  })

  it('resolves all 13 HA smart devices (#101-#113) via catalogId#N even though id#N is absent', () => {
    const expectedHaIds = [
      'ha_sensor_temperature',
      'ha_sensor_humidity',
      'ha_sensor_temp_humidity',
      'ha_sensor_motion',
      'ha_sensor_light',
      'ha_sensor_motion_light',
      'ha_light_bulb',
      'ha_light_dimmer',
      'ha_switch_plug',
      'ha_switch_regular',
      'ha_switch_pressure',
      'ha_light_ceiling',
      'ha_climate_ac',
    ]

    for (let i = 101; i <= 113; i++) {
      expect(rawCatalog[`id#${i}`]).toBeUndefined()
      expect(rawCatalog[`catalogId#${i}`]).toBeTruthy()
    }

    for (const id of expectedHaIds) {
      const entry = index.get(id)
      expect(entry, `Missing HA device ${id}`).toBeDefined()
      expect(entry?.isSmartDevice).toBe(true)
      expect(index.resolveId(id)).toBe(id)
    }
  })

  it('resolves common LLM aliases to canonical catalog IDs', () => {
    expect(index.resolveId('sofa')).toBe('eTeks#sofa')
    expect(index.resolveId('temperature_sensor')).toBe('ha_sensor_temperature')
    expect(index.resolveId('motion_illuminance_sensor')).toBe('ha_sensor_motion_light')
    expect(index.resolveId('air_conditioner')).toBe('ha_climate_ac')
    expect(index.resolveId('front_door')).toBe('eTeks#frontDoor')
    expect(index.resolveId('totally_fake_hovercraft')).toBeNull()
    // Short / hallucinated IDs must NEVER false-match via substring (e.g. 'ha' in 'armchair')
    expect(index.resolveId('ha')).toBeNull()
    expect(index.resolveId('a')).toBeNull()
    expect(index.resolveId('in')).toBeNull()
    expect(index.resolveId('xyz')).toBeNull()
  })

  it('extracts runtime FurnitureCatalog items using getId() || getProperty("catalogId")', () => {
    const mockCatalog: SH3DFurnitureCatalog = {
      getCategories: () => [
        {
          getName: () => 'Living room',
          getFurniture: () => [
            {
              getId: () => 'eTeks#sofa',
              getName: () => 'Sofa',
              getWidth: () => 200,
              getDepth: () => 90,
              getHeight: () => 85,
              getElevation: () => 0,
              isDoorOrWindow: () => false,
            },
          ],
        },
        {
          getName: () => 'Smart Sensors',
          getFurniture: () => [
            {
              getId: () => null,
              getProperty: (k: string) => (k === 'catalogId' ? 'ha_sensor_motion_light' : null),
              getName: () => 'Motion & Light Sensor',
              getWidth: () => 6,
              getDepth: () => 6,
              getHeight: () => 5,
              getElevation: () => 220,
              isDoorOrWindow: () => false,
              getCreator: () => 'HA',
            },
          ],
        },
      ],
    }

    const runtimeIdx = buildCatalogIndexFromRuntime(mockCatalog)
    expect(runtimeIdx.entries.length).toBe(2)
    expect(runtimeIdx.get('ha_sensor_motion_light')?.elevationM).toBe(2.2)
    expect(runtimeIdx.get('ha_sensor_motion_light')?.isSmartDevice).toBe(true)
  })

  it('builds a compact prompt table containing both furniture and HA smart devices', () => {
    const table = index.toCompactPromptTable()
    expect(table).toContain('eTeks#sofa')
    expect(table).toContain('ha_sensor_temperature')
    expect(table).toContain('ha_climate_ac')
    expect(table.length).toBeLessThan(9000)
  })
})
