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

export function isMotionSensorFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)?.toLowerCase() ?? ''
    if (
      catalogId === 'ha_sensor_motion' ||
      catalogId === 'ha_sensor_motion_light' ||
      catalogId.startsWith('ha_sensor_motion')
    ) {
      return true
    }
    const name = furniture.getName?.()?.toLowerCase() ?? ''
    return (
      name.includes('motion') ||
      name.includes('pir') ||
      name.includes('occupancy') ||
      name.includes('presence')
    )
  } catch {
    return false
  }
}

/**
 * True only for combo Motion + Illuminance/Light sensors (#106 ha_sensor_motion_light),
 * never for standalone motion-only sensors (#104 ha_sensor_motion).
 */
export function isMotionLightSensorFurniture(furniture: SH3DFurniture): boolean {
  try {
    const catalogId = resolveCatalogId(furniture)?.toLowerCase() ?? ''
    if (catalogId === 'ha_sensor_motion_light') {
      return true
    }
    if (catalogId === 'ha_sensor_motion') {
      return false
    }
    if (
      catalogId.includes('motion') &&
      (catalogId.includes('light') || catalogId.includes('lux') || catalogId.includes('illuminance'))
    ) {
      return true
    }
    const name = furniture.getName?.()?.toLowerCase() ?? ''
    const hasMotion =
      name.includes('motion') ||
      name.includes('pir') ||
      name.includes('occupancy') ||
      name.includes('presence')
    const hasLight =
      name.includes('light') ||
      name.includes('lux') ||
      name.includes('luminance') ||
      name.includes('illuminance')
    return hasMotion && hasLight
  } catch {
    return false
  }
}

export interface MotionSiblingSuggestions {
  illuminanceEntityId?: string
  batteryEntityId?: string
}

const MOTION_SUFFIX_RE = /_(motion|occupancy|presence|pir|movement)$/i

/**
 * Given a primary motion binary_sensor entity (e.g. `binary_sensor.sbmo_003z_aa82_motion`),
 * find matching sibling illuminance (`sensor.<stem>_illuminance` / `_lux`) and battery
 * (`sensor.<stem>_battery`) entities from the Home Assistant entity list.
 * Non-restrictive helper used only to pre-fill empty optional fields.
 */
export function suggestSiblingMotionEntities(
  motionEntityId: string,
  entities: ReadonlyArray<{ entity_id: string }>,
): MotionSiblingSuggestions {
  const trimmed = motionEntityId.trim().toLowerCase()
  if (!trimmed || entities.length === 0) return {}

  const dotIdx = trimmed.indexOf('.')
  const objectId = dotIdx >= 0 ? trimmed.slice(dotIdx + 1) : trimmed
  const stem = objectId.replace(MOTION_SUFFIX_RE, '')
  if (!stem || stem === objectId) {
    // Still allow exact stem matching if the entity had no standard suffix
    if (!objectId) return {}
  }

  const effectiveStem = stem || objectId
  const prefix = `sensor.${effectiveStem}_`
  const sensorIds = new Set<string>()
  const matchingPrefixed: string[] = []

  for (const entity of entities) {
    const id = entity.entity_id?.toLowerCase()
    if (!id || !id.startsWith('sensor.')) continue
    sensorIds.add(id)
    if (id.startsWith(prefix)) {
      matchingPrefixed.push(entity.entity_id)
    }
  }

  const findExact = (candidates: string[]): string | undefined => {
    for (const candidate of candidates) {
      if (sensorIds.has(candidate)) {
        const original = entities.find((e) => e.entity_id.toLowerCase() === candidate)
        return original?.entity_id ?? candidate
      }
    }
    return undefined
  }

  const illuminanceEntityId =
    findExact([
      `${prefix}illuminance`,
      `${prefix}illuminance_lux`,
      `${prefix}lux`,
      `${prefix}light_level`,
      `${prefix}brightness`,
    ]) ??
    matchingPrefixed.find((id) => {
      const lower = id.toLowerCase()
      return lower.includes('illuminance') || lower.includes('lux') || lower.includes('light_level')
    })

  const batteryEntityId =
    findExact([
      `${prefix}battery`,
      `${prefix}battery_level`,
      `${prefix}battery_percent`,
    ]) ??
    matchingPrefixed.find((id) => {
      const lower = id.toLowerCase()
      return lower.includes('battery') && !lower.includes('voltage') && !lower.includes('low')
    })

  return { illuminanceEntityId, batteryEntityId }
}
