/**
 * Device-aware Home Assistant entity search hints for every `ha_*` smart-device
 * catalog entry, matching FurnitureDialogEnhancer.vue domain & keyword ranking.
 */

export interface EntityFieldHints {
  primaryLabel: string
  placeholder: string
  preferredDomain: string
  preferredKeywords: string[]
  isMotionSensor: boolean
  isMotionLightSensor: boolean
  isSwitchDevice: boolean
}

export function getEntityFieldHints(catalogId: string): EntityFieldHints {
  const cid = (catalogId || '').trim().toLowerCase()

  switch (cid) {
    case 'ha_climate_ac':
      return {
        primaryLabel: '❄️ Climate Entity',
        placeholder: 'Search climate.* entity (e.g. climate.living_room_ac)',
        preferredDomain: 'climate',
        preferredKeywords: ['ac', 'climate', 'hvac', 'air'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_sensor_motion':
      return {
        primaryLabel: '🏃 Motion Entity',
        placeholder: 'Search binary_sensor.* motion entity',
        preferredDomain: 'binary_sensor',
        preferredKeywords: ['motion', 'occupancy', 'presence', 'pir'],
        isMotionSensor: true,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_sensor_motion_light':
      return {
        primaryLabel: '🏃 Motion Entity',
        placeholder: 'Search binary_sensor.* motion entity',
        preferredDomain: 'binary_sensor',
        preferredKeywords: ['motion', 'occupancy', 'presence', 'pir'],
        isMotionSensor: true,
        isMotionLightSensor: true,
        isSwitchDevice: false,
      }
    case 'ha_sensor_temperature':
      return {
        primaryLabel: '🌡️ Temperature Entity',
        placeholder: 'Search sensor.* temperature entity',
        preferredDomain: 'sensor',
        preferredKeywords: ['temperature', 'temp'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_sensor_humidity':
      return {
        primaryLabel: '💧 Humidity Entity',
        placeholder: 'Search sensor.* humidity entity',
        preferredDomain: 'sensor',
        preferredKeywords: ['humidity', 'humid'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_sensor_temp_humidity':
      return {
        primaryLabel: '🌡️ Temp / Humidity Entity',
        placeholder: 'Search sensor.* temperature/humidity entity',
        preferredDomain: 'sensor',
        preferredKeywords: ['temperature', 'temp', 'humidity'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_sensor_light':
      return {
        primaryLabel: '☀️ Illuminance Entity',
        placeholder: 'Search sensor.* illuminance / lux entity',
        preferredDomain: 'sensor',
        preferredKeywords: ['illuminance', 'lux', 'light_level', 'light'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_light_bulb':
    case 'ha_light_dimmer':
    case 'ha_light_ceiling':
      return {
        primaryLabel: '💡 Light Entity',
        placeholder: 'Search light.* entity',
        preferredDomain: 'light',
        preferredKeywords: ['light', 'lamp', 'ceiling', 'bulb', 'dimmer'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_switch_plug':
      return {
        primaryLabel: '🔌 Plug / Switch Entity',
        placeholder: 'Search switch.* smart plug entity',
        preferredDomain: 'switch',
        preferredKeywords: ['plug', 'outlet', 'socket'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
    case 'ha_switch_regular':
    case 'ha_switch_pressure':
      return {
        primaryLabel: '⚡ Switch Entity',
        placeholder: 'Search switch.* entity',
        preferredDomain: 'switch',
        preferredKeywords: ['switch', 'button'],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: true,
      }
    default:
      return {
        primaryLabel: '🏠 HA Entity',
        placeholder: 'Search Home Assistant entity_id…',
        preferredDomain: '',
        preferredKeywords: [],
        isMotionSensor: false,
        isMotionLightSensor: false,
        isSwitchDevice: false,
      }
  }
}
