import { describe, it, expect } from 'vitest'
import {
  resolveCatalogId,
  isSmartDeviceFurniture,
  isSwitchFurniture,
  isClimateFurniture,
  isMotionSensorFurniture,
  isMotionLightSensorFurniture,
  suggestSiblingMotionEntities,
} from '../src/utils/deviceDetection'

describe('deviceDetection contract', () => {
  it('resolves catalogId across all 5 SH3D fallback paths', () => {
    expect(resolveCatalogId({ getCatalogId: () => 'ha_sensor_temperature' })).toBe('ha_sensor_temperature')
    expect(resolveCatalogId({ properties: { catalogId: 'ha_light_bulb' } })).toBe('ha_light_bulb')
    expect(resolveCatalogId({ getProperty: (k: string) => (k === 'catalogId' ? 'ha_switch_plug' : null) })).toBe('ha_switch_plug')
    expect(
      resolveCatalogId({
        getAdditionalProperties: () => ({
          entries: [{ getKey: () => 'catalogId', getValue: () => 'ha_sensor_motion' }],
        }),
      }),
    ).toBe('ha_sensor_motion')
    expect(
      resolveCatalogId({
        getCatalogPieceOfFurniture: () => ({ getId: () => 'ha_light_ceiling' }),
      }),
    ).toBe('ha_light_ceiling')
    expect(resolveCatalogId({})).toBeNull()
  })

  it('identifies HA smart devices and ignores ordinary furniture', () => {
    expect(isSmartDeviceFurniture({ getCatalogId: () => 'ha_sensor_humidity' })).toBe(true)
    expect(isSmartDeviceFurniture({ creator: 'HA' })).toBe(true)
    expect(isSmartDeviceFurniture({ getCategory: () => ({ getName: () => 'Smart Sensors' }) })).toBe(true)
    expect(isSmartDeviceFurniture({ getName: () => 'Living Room Thermostat' })).toBe(true)
    expect(isSmartDeviceFurniture({ getCatalogId: () => 'sh3d_sofa_01', getName: () => 'Armchair' })).toBe(false)
  })

  it('identifies switch and dimmer furniture accurately', () => {
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_switch_pressure' })).toBe(true)
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_switch_regular' })).toBe(true)
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_light_dimmer' })).toBe(true)
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_light_bulb' })).toBe(false)
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_sensor_temperature' })).toBe(false)
    expect(isSwitchFurniture({ getCatalogId: () => 'ha_climate_ac' })).toBe(false)
  })

  it('identifies climate / air conditioner furniture accurately without false positives', () => {
    expect(isSmartDeviceFurniture({ getCatalogId: () => 'ha_climate_ac' })).toBe(true)
    expect(isClimateFurniture({ getCatalogId: () => 'ha_climate_ac' })).toBe(true)
    expect(isClimateFurniture({ getProperty: (k: string) => (k === 'catalogId' ? 'ha_climate_ac' : null), getName: () => 'AC Sala' })).toBe(true)
    expect(isClimateFurniture({ getName: () => 'Mitsubishi Air Conditioner' })).toBe(true)
    expect(isClimateFurniture({ getCatalogId: () => 'ha_sensor_temperature', getName: () => 'Temp Sensor' })).toBe(false)
    expect(isClimateFurniture({ getCatalogId: () => 'sh3d_armchair', getName: () => 'Backrest Surface' })).toBe(false)
  })

  it('identifies motion / PIR sensor furniture and separates motion-only (#104) from motion+light (#106)', () => {
    expect(isMotionSensorFurniture({ getCatalogId: () => 'ha_sensor_motion' })).toBe(true)
    expect(isMotionSensorFurniture({ getCatalogId: () => 'ha_sensor_motion_light' })).toBe(true)
    expect(isMotionSensorFurniture({ getName: () => 'Hallway PIR Sensor' })).toBe(true)
    expect(isMotionSensorFurniture({ getName: () => 'Living Room Occupancy' })).toBe(true)
    expect(isMotionSensorFurniture({ getCatalogId: () => 'ha_sensor_temperature', getName: () => 'Temp Sensor' })).toBe(false)
    expect(isMotionSensorFurniture({ getCatalogId: () => 'ha_climate_ac', getName: () => 'Air Conditioner' })).toBe(false)

    // Only #106 combo motion+light sensors expose illuminance binding
    expect(isMotionLightSensorFurniture({ getCatalogId: () => 'ha_sensor_motion' })).toBe(false)
    expect(isMotionLightSensorFurniture({ getCatalogId: () => 'ha_sensor_motion', getName: () => 'Motion Sensor' })).toBe(false)
    expect(isMotionLightSensorFurniture({ getCatalogId: () => 'ha_sensor_motion_light' })).toBe(true)
    expect(isMotionLightSensorFurniture({ getName: () => 'Hallway Motion & Light Sensor' })).toBe(true)
    expect(isMotionLightSensorFurniture({ getName: () => 'PIR Illuminance Sensor' })).toBe(true)
    expect(isMotionLightSensorFurniture({ getName: () => 'Hallway Motion Sensor' })).toBe(false)
  })

  it('auto-suggests matching sibling illuminance and battery entities for Shelly BLU Motion and generic PIRs', () => {
    const haEntities = [
      { entity_id: 'binary_sensor.sbmo_003z_aa82_motion' },
      { entity_id: 'sensor.sbmo_003z_aa82_illuminance' },
      { entity_id: 'sensor.sbmo_003z_aa82_battery' },
      { entity_id: 'binary_sensor.sbmo_003z_aa82_battery_low' },
      { entity_id: 'binary_sensor.hallway_pir_occupancy' },
      { entity_id: 'sensor.hallway_pir_lux' },
      { entity_id: 'sensor.hallway_pir_battery_level' },
      { entity_id: 'sensor.other_room_illuminance' },
      { entity_id: 'sensor.other_room_battery' },
    ]

    expect(suggestSiblingMotionEntities('binary_sensor.sbmo_003z_aa82_motion', haEntities)).toEqual({
      illuminanceEntityId: 'sensor.sbmo_003z_aa82_illuminance',
      batteryEntityId: 'sensor.sbmo_003z_aa82_battery',
    })

    expect(suggestSiblingMotionEntities('binary_sensor.hallway_pir_occupancy', haEntities)).toEqual({
      illuminanceEntityId: 'sensor.hallway_pir_lux',
      batteryEntityId: 'sensor.hallway_pir_battery_level',
    })

    // Non-matching stem returns undefined siblings without false positives from other rooms
    expect(suggestSiblingMotionEntities('binary_sensor.garage_motion', haEntities)).toEqual({
      illuminanceEntityId: undefined,
      batteryEntityId: undefined,
    })
  })
})
