const IOT_KEYWORDS = ['sensor', 'camera', 'dimmer', 'thermostat', 'motion', 'lock', 'plug', 'bulb', 'hub', 'climate', 'hvac', 'air conditioner']

export function resolveCatalogId(furniture: SH3DFurniture): string | null {
  try {
    const direct = furniture.getCatalogId?.()
    if (direct) return direct

    if (furniture.properties?.catalogId) return furniture.properties.catalogId

    const prop = furniture.getProperty?.('catalogId')
    if (prop) return prop

    const entries = furniture.getAdditionalProperties?.()?.entries
    if (entries) {
      for (const entry of entries) {
        if (entry.getKey?.() === 'catalogId') {
          const val = entry.getValue?.()
          if (val) return val
        }
      }
    }

    const pieceId = furniture.getCatalogPieceOfFurniture?.()?.getId?.()
    if (pieceId) return pieceId
  } catch {
    // untyped SH3D object — ignore
  }
  return null
}

export function isSmartDeviceFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)
    if (catalogId?.startsWith('ha_')) return true

    if (furniture.creator === 'HA') return true

    const categoryName = furniture.getCategory?.()?.getName?.()?.toLowerCase() ?? ''
    if (categoryName.includes('smart')) return true

    const name = furniture.getName?.()?.toLowerCase() ?? ''
    const id = catalogId?.toLowerCase() ?? ''
    if (IOT_KEYWORDS.some(kw => name.includes(kw) || id.includes(kw))) return true
  } catch {
    // ignore
  }
  return false
}

export function isSwitchFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)
    if (!catalogId) return false
    return catalogId.startsWith('ha_switch') || catalogId === 'ha_light_dimmer'
  } catch {
    return false
  }
}

export function isClimateFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)?.toLowerCase() ?? ''
    if (catalogId === 'ha_climate_ac' || catalogId.startsWith('ha_climate') || catalogId.startsWith('ha_thermostat')) {
      return true
    }
    const name = furniture.getName?.()?.toLowerCase() ?? ''
    return name.includes('air conditioner') || name.includes('climate') || name.includes('hvac')
  } catch {
    return false
  }
}

const MOTION_KEYWORD_RE = /motion|pir|occupancy|presence/i
const LIGHT_KEYWORD_RE = /light|lux|luminance|illuminance/i
const MOTION_SUFFIX_RE = /_(motion|occupancy|presence|pir|movement)$/i

export function isMotionSensorFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)?.toLowerCase() ?? ''
    if (catalogId.startsWith('ha_sensor_motion')) return true
    return MOTION_KEYWORD_RE.test(furniture.getName?.() ?? '')
  } catch {
    return false
  }
}

/** True only for combo Motion + Light sensors (#106), never standalone motion (#104). */
export function isMotionLightSensorFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)?.toLowerCase() ?? ''
    if (catalogId === 'ha_sensor_motion_light') return true
    if (catalogId === 'ha_sensor_motion') return false
    if (catalogId.includes('motion') && LIGHT_KEYWORD_RE.test(catalogId)) return true
    const name = furniture.getName?.() ?? ''
    return MOTION_KEYWORD_RE.test(name) && LIGHT_KEYWORD_RE.test(name)
  } catch {
    return false
  }
}

export interface MotionSiblingSuggestions {
  illuminanceEntityId?: string
  batteryEntityId?: string
}

/**
 * Matches sibling `sensor.<stem>_*` illuminance and battery entities from a primary motion entity
 * (e.g. `binary_sensor.sbmo_003z_aa82_motion`) to pre-fill empty optional fields.
 */
export function suggestSiblingMotionEntities(
  motionEntityId: string,
  entities: ReadonlyArray<{ entity_id: string }>,
): MotionSiblingSuggestions {
  const trimmed = motionEntityId.trim().toLowerCase()
  if (!trimmed || entities.length === 0) return {}

  const objectId = trimmed.includes('.') ? trimmed.slice(trimmed.indexOf('.') + 1) : trimmed
  const stem = objectId.replace(MOTION_SUFFIX_RE, '') || objectId
  const prefix = `sensor.${stem}_`

  const prefixed = new Map<string, string>()
  for (const { entity_id } of entities) {
    const lower = entity_id?.toLowerCase()
    if (lower?.startsWith(prefix)) prefixed.set(lower, entity_id)
  }
  if (prefixed.size === 0) return {}

  const pick = (suffixes: string[], fallback: (lower: string) => boolean): string | undefined => {
    for (const suffix of suffixes) {
      const hit = prefixed.get(prefix + suffix)
      if (hit) return hit
    }
    for (const [lower, original] of prefixed) {
      if (fallback(lower)) return original
    }
    return undefined
  }

  return {
    illuminanceEntityId: pick(
      ['illuminance', 'illuminance_lux', 'lux', 'light_level', 'brightness'],
      (id) => id.includes('illuminance') || id.includes('lux') || id.includes('light_level'),
    ),
    batteryEntityId: pick(
      ['battery', 'battery_level', 'battery_percent'],
      (id) => id.includes('battery') && !id.includes('voltage') && !id.includes('low'),
    ),
  }
}
