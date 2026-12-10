/**
 * Deterministic Home Assistant Topology Matcher & Zero-LLM Quick Auto-Layout Generator.
 *
 * Responsibilities:
 *  1. Match HA Areas <-> HomeSpec Rooms (exact, normalized, alias, fuzzy token overlap).
 *  2. Map HA entity domains + device_classes -> canonical `ha_*` catalog IDs (#101..#113).
 *  3. Group sibling entities sharing a `device_id` (e.g. Shelly Motion + Illuminance + Battery
 *     -> single `ha_sensor_motion_light`; Temp + Humidity -> single `ha_sensor_temp_humidity`).
 *  4. Generate a clean, ready-to-apply multi-room HomeSpec directly from HA Areas & Entities
 *     with ZERO LLM calls ("Quick Auto-Layout from HA Areas").
 */

import type { HomeItemSpec, HomeOpeningSpec, HomeRoomSpec, HomeSpec, HomeWallSpec } from './homeSpec'

export interface HaFloor {
  floor_id: string
  name: string
  level: number
}

export interface HaArea {
  area_id: string
  name: string
  floor_id: string | null
  aliases?: string[]
}

export interface HaDevice {
  device_id: string
  name: string
  area_id: string | null
  manufacturer?: string | null
  model?: string | null
  entity_ids: string[]
}

export interface HaEntity {
  entity_id: string
  domain: string
  name: string
  device_class?: string | null
  unit?: string | null
  state?: string | null
  area_id?: string | null
  area_name?: string | null
  device_id?: string | null
}

export interface HaAiTask {
  entity_id: string
  name: string
  state?: string
}

export interface HaTopology {
  ok: boolean
  source: string
  warning?: string | null
  floors: HaFloor[]
  areas: HaArea[]
  devices: HaDevice[]
  entities: HaEntity[]
  aiTasks: HaAiTask[]
}

export interface MappedSmartDevice {
  catalogId: string
  name: string
  primaryEntityId: string
  siblingEntityIds: string[]
  areaId: string | null
  areaName: string | null
  deviceId: string | null
  defaultElevationM: number
  confidence: number
  illuminanceEntityId?: string | null
  batteryEntityId?: string | null
  controlsEntityId?: string | null
  switchType?: 'regular' | 'pressure' | null
}

export interface RoomAreaMatch {
  roomId: string
  roomName: string
  areaId: string
  areaName: string
  confidence: number
}

const DEFAULT_DEVICE_ELEVATIONS: Record<string, number> = {
  ha_sensor_temperature: 1.5,
  ha_sensor_humidity: 1.5,
  ha_sensor_temp_humidity: 1.5,
  ha_sensor_motion: 2.2,
  ha_sensor_light: 1.5,
  ha_sensor_motion_light: 2.2,
  ha_light_bulb: 2.25,
  ha_light_dimmer: 1.2,
  ha_light_ceiling: 2.4,
  ha_switch_plug: 0.5,
  ha_switch_regular: 1.2,
  ha_switch_pressure: 1.2,
  ha_climate_ac: 2.1,
}

const DEFAULT_DEVICE_HEIGHTS: Record<string, number> = {
  ha_sensor_temperature: 0.05,
  ha_sensor_humidity: 0.05,
  ha_sensor_temp_humidity: 0.05,
  ha_sensor_motion: 0.05,
  ha_sensor_light: 0.01,
  ha_sensor_motion_light: 0.05,
  ha_light_bulb: 0.12,
  ha_light_dimmer: 0.01,
  ha_light_ceiling: 0.015,
  ha_switch_plug: 0.08,
  ha_switch_regular: 0.07,
  ha_switch_pressure: 0.07,
  ha_climate_ac: 0.3,
}

const CEILING_CLEARANCE_M: Record<string, number> = {
  ha_light_bulb: 0.08,
  ha_light_ceiling: 0.05,
}

function clampDeviceElevationForCeiling(catalogId: string, rawElevationM: number, wallHeightM: number): number {
  const heightM = DEFAULT_DEVICE_HEIGHTS[catalogId] ?? 0.05
  const marginM = CEILING_CLEARANCE_M[catalogId] ?? 0
  const maxAllowed = Math.max(0, Math.round((wallHeightM - heightM - marginM) * 1000) / 1000)
  return Math.round(Math.max(0, Math.min(maxAllowed, rawElevationM)) * 1000) / 1000
}

function normLabel(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(normLabel(a).split(' ').filter(Boolean))
  const tb = new Set(normLabel(b).split(' ').filter(Boolean))
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const t of ta) {
    if (tb.has(t)) hits++
  }
  return (2 * hits) / (ta.size + tb.size)
}

/**
 * Map a single HA entity to its best canonical `ha_*` catalog ID (or null if ignored
 * like battery/signal diagnostic sensors).
 */
export function mapEntityToCatalogId(entity: HaEntity): string | null {
  const domain = (entity.domain || entity.entity_id.split('.')[0] || '').toLowerCase()
  const dc = (entity.device_class || '').toLowerCase()
  const nameLower = `${entity.name} ${entity.entity_id}`.toLowerCase()

  if (domain === 'climate') {
    return 'ha_climate_ac'
  }

  if (domain === 'light') {
    if (nameLower.includes('ceiling') || nameLower.includes('chandelier') || nameLower.includes('overhead') || nameLower.includes('pendant')) {
      return 'ha_light_ceiling'
    }
    if (nameLower.includes('dimmer')) {
      return 'ha_light_dimmer'
    }
    return 'ha_light_bulb'
  }

  if (domain === 'switch') {
    if (dc === 'outlet' || nameLower.includes('plug') || nameLower.includes('outlet') || nameLower.includes('socket')) {
      return 'ha_switch_plug'
    }
    if (nameLower.includes('dimmer') || nameLower.includes('pressure') || nameLower.includes('push')) {
      return 'ha_switch_pressure'
    }
    return 'ha_switch_regular'
  }

  if (domain === 'binary_sensor') {
    if (dc === 'motion' || dc === 'occupancy' || dc === 'presence' || nameLower.includes('motion') || nameLower.includes('pir')) {
      return 'ha_sensor_motion'
    }
    return null
  }

  if (domain === 'sensor') {
    if (dc === 'battery' || dc === 'signal_strength' || dc === 'voltage' || dc === 'timestamp') {
      return null
    }
    if (dc === 'temperature' || entity.unit === '°C' || entity.unit === '°F' || nameLower.includes('temperature') || nameLower.includes('temp')) {
      return 'ha_sensor_temperature'
    }
    if (dc === 'humidity' || nameLower.includes('humidity')) {
      return 'ha_sensor_humidity'
    }
    if (dc === 'illuminance' || entity.unit === 'lx' || entity.unit === 'lux' || nameLower.includes('illuminance') || nameLower.includes('lux')) {
      return 'ha_sensor_light'
    }
    return null
  }

  return null
}

/**
 * Group sibling HA entities by `device_id` so multi-sensor hardware (e.g., Shelly
 * Motion + Illuminance + Battery, or Temp + Humidity) produces ONE physical 3D
 * smart device instead of stacked duplicates.
 */
export function groupTopologyDevices(topology: HaTopology): MappedSmartDevice[] {
  const entitiesByDevice = new Map<string, HaEntity[]>()
  const standalone: HaEntity[] = []

  for (const entity of topology.entities) {
    if (entity.device_id) {
      const list = entitiesByDevice.get(entity.device_id) ?? []
      list.push(entity)
      entitiesByDevice.set(entity.device_id, list)
    } else {
      standalone.push(entity)
    }
  }

  const deviceMetaById = new Map<string, HaDevice>()
  for (const d of topology.devices) {
    deviceMetaById.set(d.device_id, d)
  }

  const mapped: MappedSmartDevice[] = []

  for (const [deviceId, group] of entitiesByDevice.entries()) {
    const devMeta = deviceMetaById.get(deviceId)
    const classified = group
      .map((e) => ({ entity: e, catalogId: mapEntityToCatalogId(e) }))
      .filter((x): x is { entity: HaEntity; catalogId: string } => x.catalogId !== null)

    if (classified.length === 0) continue

    const hasMotion = classified.find((c) => c.catalogId === 'ha_sensor_motion')
    const hasLight = classified.find((c) => c.catalogId === 'ha_sensor_light')
    const hasTemp = classified.find((c) => c.catalogId === 'ha_sensor_temperature')
    const hasHumidity = classified.find((c) => c.catalogId === 'ha_sensor_humidity')
    const batterySibling = group.find(
      (e) => (e.device_class || '').toLowerCase() === 'battery' && !e.entity_id.toLowerCase().includes('voltage'),
    )

    const consumedIds = new Set<string>()

    // Combine Motion + Illuminance (+ Battery sibling) -> ha_sensor_motion_light
    if (hasMotion && hasLight) {
      consumedIds.add(hasMotion.entity.entity_id)
      consumedIds.add(hasLight.entity.entity_id)
      mapped.push({
        catalogId: 'ha_sensor_motion_light',
        name: devMeta?.name || hasMotion.entity.name,
        primaryEntityId: hasMotion.entity.entity_id,
        siblingEntityIds: group.map((e) => e.entity_id),
        illuminanceEntityId: hasLight.entity.entity_id,
        batteryEntityId: batterySibling?.entity_id ?? null,
        areaId: hasMotion.entity.area_id ?? devMeta?.area_id ?? null,
        areaName: hasMotion.entity.area_name ?? null,
        deviceId,
        defaultElevationM: DEFAULT_DEVICE_ELEVATIONS.ha_sensor_motion_light,
        confidence: 0.95,
      })
    }

    // Combine Temperature + Humidity -> ha_sensor_temp_humidity
    if (hasTemp && hasHumidity) {
      consumedIds.add(hasTemp.entity.entity_id)
      consumedIds.add(hasHumidity.entity.entity_id)
      mapped.push({
        catalogId: 'ha_sensor_temp_humidity',
        name: devMeta?.name || hasTemp.entity.name,
        primaryEntityId: hasTemp.entity.entity_id,
        siblingEntityIds: group.map((e) => e.entity_id),
        areaId: hasTemp.entity.area_id ?? devMeta?.area_id ?? null,
        areaName: hasTemp.entity.area_name ?? null,
        deviceId,
        defaultElevationM: DEFAULT_DEVICE_ELEVATIONS.ha_sensor_temp_humidity,
        confidence: 0.95,
      })
    }

    // Emit any remaining unmerged actionable entities on the device
    for (const c of classified) {
      if (consumedIds.has(c.entity.entity_id)) continue
      mapped.push({
        catalogId: c.catalogId,
        name: c.entity.name,
        primaryEntityId: c.entity.entity_id,
        siblingEntityIds: [c.entity.entity_id],
        batteryEntityId: c.catalogId === 'ha_sensor_motion' ? (batterySibling?.entity_id ?? null) : null,
        areaId: c.entity.area_id ?? devMeta?.area_id ?? null,
        areaName: c.entity.area_name ?? null,
        deviceId,
        defaultElevationM: DEFAULT_DEVICE_ELEVATIONS[c.catalogId] ?? 1.5,
        confidence: 0.9,
        switchType:
          c.catalogId === 'ha_switch_pressure'
            ? 'pressure'
            : c.catalogId === 'ha_switch_regular'
              ? 'regular'
              : null,
      })
    }
  }

  for (const entity of standalone) {
    const cid = mapEntityToCatalogId(entity)
    if (!cid) continue
    mapped.push({
      catalogId: cid,
      name: entity.name,
      primaryEntityId: entity.entity_id,
      siblingEntityIds: [entity.entity_id],
      areaId: entity.area_id ?? null,
      areaName: entity.area_name ?? null,
      deviceId: null,
      defaultElevationM: DEFAULT_DEVICE_ELEVATIONS[cid] ?? 1.5,
      confidence: 0.85,
      switchType:
        cid === 'ha_switch_pressure'
          ? 'pressure'
          : cid === 'ha_switch_regular'
            ? 'regular'
            : null,
    })
  }

  return mapped
}

/**
 * Match HomeSpec rooms against Home Assistant areas deterministically.
 */
export function matchAreasToRooms(rooms: HomeRoomSpec[], areas: HaArea[]): RoomAreaMatch[] {
  const matches: RoomAreaMatch[] = []

  for (const room of rooms) {
    if (room.haAreaId) {
      const explicit = areas.find((a) => a.area_id === room.haAreaId)
      if (explicit) {
        matches.push({
          roomId: room.id,
          roomName: room.name,
          areaId: explicit.area_id,
          areaName: explicit.name,
          confidence: 1.0,
        })
        continue
      }
    }

    const rNorm = normLabel(room.name)
    let best: { area: HaArea; score: number } | null = null

    for (const area of areas) {
      const candidates = [area.name, area.area_id, ...(area.aliases ?? [])]
      let score = 0
      for (const c of candidates) {
        const cNorm = normLabel(c)
        if (!cNorm) continue
        if (cNorm === rNorm) {
          score = Math.max(score, 1.0)
        } else if (cNorm.includes(rNorm) || rNorm.includes(cNorm)) {
          score = Math.max(score, 0.82)
        } else {
          score = Math.max(score, tokenOverlap(rNorm, cNorm) * 0.78)
        }
      }
      if (score >= 0.45 && (!best || score > best.score)) {
        best = { area, score }
      }
    }

    if (best) {
      matches.push({
        roomId: room.id,
        roomName: room.name,
        areaId: best.area.area_id,
        areaName: best.area.name,
        confidence: Math.round(best.score * 100) / 100,
      })
    }
  }

  return matches
}

function getRoomCentroid(room: HomeRoomSpec): { x: number; y: number; minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [px, py] of room.points) {
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  if (!Number.isFinite(minX)) {
    return { x: 2, y: 2, minX: 0, maxX: 4, minY: 0, maxY: 4 }
  }
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    minX,
    maxX,
    minY,
    maxY,
  }
}

export interface AutoPlaceHaOptions {
  /** Restrict placement to these HA area IDs (devices in other areas or unassigned are skipped). */
  allowedAreaIds?: Set<string> | string[]
  /** When true, unassigned devices (area_id == null) are not dropped into rooms[0]. */
  skipUnassigned?: boolean
}

/**
 * Deterministically bind / place unplaced HA smart devices into matching rooms
 * of an existing HomeSpec (powers both "Auto-Link My HA Devices" and Stage 2 Vision).
 */
export function autoPlaceHaDevicesIntoSpec(
  spec: HomeSpec,
  topology: HaTopology,
  options?: AutoPlaceHaOptions,
): HomeItemSpec[] {
  const alreadyBound = new Set(
    spec.items.map((i) => i.haEntityId).filter((id): id is string => Boolean(id)),
  )
  const roomMatches = matchAreasToRooms(spec.rooms, topology.areas)
  const roomByAreaId = new Map<string, HomeRoomSpec>()
  for (const m of roomMatches) {
    const room = spec.rooms.find((r) => r.id === m.roomId)
    if (room) roomByAreaId.set(m.areaId, room)
  }

  const allowedSet =
    options?.allowedAreaIds instanceof Set
      ? options.allowedAreaIds
      : Array.isArray(options?.allowedAreaIds) && options.allowedAreaIds.length > 0
        ? new Set(options.allowedAreaIds)
        : null

  const wallHeight = spec.wallHeight ?? 2.5
  const devices = groupTopologyDevices(topology)
  const created: HomeItemSpec[] = []
  const perRoomCounter = new Map<string, number>()

  for (const dev of devices) {
    if (alreadyBound.has(dev.primaryEntityId)) continue
    if (dev.siblingEntityIds.some((sid) => alreadyBound.has(sid))) continue

    if (allowedSet && allowedSet.size > 0) {
      if (!dev.areaId || !allowedSet.has(dev.areaId)) continue
    }

    let targetRoom: HomeRoomSpec | undefined
    if (dev.areaId) {
      // Never dump devices from an explicit unmatched HA area (e.g., garage) into rooms[0]
      targetRoom = roomByAreaId.get(dev.areaId)
    } else if (!options?.skipUnassigned) {
      targetRoom = spec.rooms[0]
    }
    if (!targetRoom) continue

    const box = getRoomCentroid(targetRoom)
    const idx = perRoomCounter.get(targetRoom.id) ?? 0
    perRoomCounter.set(targetRoom.id, idx + 1)

    // Distribute smart devices cleanly: ceiling lights near center, wall devices near north wall facing South (inward, angleDeg=0)
    let x = box.x
    let y = box.y
    if (dev.catalogId === 'ha_light_ceiling' || dev.catalogId === 'ha_light_bulb') {
      x = box.x + ((idx % 2) * 0.6 - 0.3)
      y = box.y
    } else {
      const spanX = Math.max(0.6, box.maxX - box.minX - 0.6)
      x = box.minX + 0.3 + ((idx * 0.65) % spanX)
      y = box.minY + 0.18
    }

    const safeElevation = clampDeviceElevationForCeiling(dev.catalogId, dev.defaultElevationM, wallHeight)

    created.push({
      id: `ha_auto_${created.length + 1}`,
      catalogId: dev.catalogId,
      name: dev.name,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      elevation: safeElevation,
      angleDeg: 0,
      roomId: targetRoom.id,
      haEntityId: dev.primaryEntityId,
      illuminanceEntityId: dev.illuminanceEntityId ?? null,
      batteryEntityId: dev.batteryEntityId ?? null,
      switchType: dev.switchType ?? null,
      confidence: dev.confidence,
    })
  }

  return created
}

/**
 * Zero-LLM "Quick Auto-Layout from HA Areas":
 * Generates a clean, wall-joined multi-room HomeSpec directly from HA Areas
 * and populates all discovered smart devices with zero API calls.
 */
export function generateQuickAutoLayoutFromHa(topology: HaTopology, homeName = 'My Smart Home'): HomeSpec {
  const areas: HaArea[] =
    topology.areas.length > 0
      ? topology.areas
      : [
          { area_id: 'living_room', name: 'Living Room', floor_id: null },
          { area_id: 'bedroom', name: 'Bedroom', floor_id: null },
          { area_id: 'kitchen', name: 'Kitchen', floor_id: null },
        ]

  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(areas.length))))
  const roomW = 4.2
  const roomD = 3.6
  const wallH = 2.5
  const wallT = 0.12

  const rooms: HomeRoomSpec[] = []
  const walls: HomeWallSpec[] = []
  const openings: HomeOpeningSpec[] = []
  const wallKeySet = new Set<string>()

  const addWallUnique = (x1: number, y1: number, x2: number, y2: number): string => {
    const a = `${x1.toFixed(2)},${y1.toFixed(2)}`
    const b = `${x2.toFixed(2)},${y2.toFixed(2)}`
    const key = a < b ? `${a}|${b}` : `${b}|${a}`
    if (wallKeySet.has(key)) {
      const existing = walls.find((w) => {
        const wa = `${w.x1.toFixed(2)},${w.y1.toFixed(2)}`
        const wb = `${w.x2.toFixed(2)},${w.y2.toFixed(2)}`
        const wk = wa < wb ? `${wa}|${wb}` : `${wb}|${wa}`
        return wk === key
      })
      return existing?.id ?? ''
    }
    wallKeySet.add(key)
    const id = `wall_${walls.length + 1}`
    walls.push({
      id,
      x1: Math.round(x1 * 100) / 100,
      y1: Math.round(y1 * 100) / 100,
      x2: Math.round(x2 * 100) / 100,
      y2: Math.round(y2 * 100) / 100,
      thickness: wallT,
      height: wallH,
    })
    return id
  }

  areas.forEach((area, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    const x0 = col * roomW
    const y0 = row * roomD
    const x1 = x0 + roomW
    const y1 = y0 + roomD

    const roomId = `room_${area.area_id}`
    rooms.push({
      id: roomId,
      name: area.name,
      haAreaId: area.area_id,
      points: [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
    })

    const topId = addWallUnique(x0, y0, x1, y0)
    const rightId = addWallUnique(x1, y0, x1, y1)
    const bottomId = addWallUnique(x1, y1, x0, y1)
    const leftId = addWallUnique(x0, y1, x0, y0)

    // Place a front door on the very first room's outer north wall, windows on outer walls,
    // and interior doors on shared left/top walls between adjacent rooms.
    const pushOpeningOnWall = (id: string, catalogId: string, name: string, wallId: string, offset = 0.5) => {
      const host = walls.find((w) => w.id === wallId)
      if (!host) return
      const dx = host.x2 - host.x1
      const dy = host.y2 - host.y1
      openings.push({
        id,
        catalogId,
        name,
        wallId,
        offset,
        x: Math.round((host.x1 + dx * offset) * 1000) / 1000,
        y: Math.round((host.y1 + dy * offset) * 1000) / 1000,
        angleDeg: Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) * 10) / 10,
      })
    }

    if (i === 0 && topId) {
      pushOpeningOnWall('opening_front', 'eTeks#frontDoor', 'Front Door', topId, 0.5)
    } else if (row === 0 && topId) {
      pushOpeningOnWall(`opening_win_${i}`, 'eTeks#window85x163', 'Window', topId, 0.5)
    }

    if (col > 0 && leftId) {
      pushOpeningOnWall(`opening_door_h_${i}`, 'eTeks#door', 'Door', leftId, 0.5)
    }
    if (row > 0 && topId) {
      pushOpeningOnWall(`opening_door_v_${i}`, 'eTeks#door', 'Door', topId, 0.5)
    }
    if (col === cols - 1 && rightId && i === areas.length - 1) {
      pushOpeningOnWall(`opening_win_r_${i}`, 'eTeks#window85x163', 'Window', rightId, 0.5)
    }
    void bottomId
  })

  const baseSpec: HomeSpec = {
    version: 1,
    name: homeName,
    wallHeight: wallH,
    rooms,
    walls,
    openings,
    items: [],
  }

  baseSpec.items = autoPlaceHaDevicesIntoSpec(baseSpec, topology)
  return baseSpec
}
