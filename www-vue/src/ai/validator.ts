/**
 * 4-Layer Deterministic HomeSpec & HomePatch Validator.
 *
 * Layer 1 — Schema & finite numbers (coordinates, dimensions, required fields).
 * Layer 2 — Referential integrity (catalogId alias resolution, unknown item stripping,
 *           live HA entity existence check + hallucinated entity stripping).
 * Layer 3 — Geometric sanity (endpoint snapping <= 0.15 m, min wall length >= 0.1 m,
 *           closed room polygons >= 3 pts, wall-projected openings with atan2 angle,
 *           elevation clamped to [0, wallHeight], furniture overlap warnings).
 * Layer 4 — Structured diagnostic payload formatted for silent LLM repair turns.
 */

import {
  HOMESPEC_COORDINATE_CONTRACT,
  type HomeItemSpec,
  type HomeOpeningSpec,
  type HomePatch,
  type HomePatchOp,
  type HomeRoomSpec,
  type HomeSpec,
  type HomeWallSpec,
} from './homeSpec'
import type { CatalogEntry, CatalogIndex } from './catalogIndex'

export interface ValidationIssue {
  layer: 1 | 2 | 3
  severity: 'error' | 'warning'
  path: string
  message: string
}

export interface ValidationResult<T> {
  valid: boolean
  sanitized: T
  errors: ValidationIssue[]
  warnings: ValidationIssue[]
  droppedCount: number
  repairPromptPayload: string | null
}

export interface ValidateOptions {
  catalog: CatalogIndex
  validHaEntityIds?: Set<string> | null
  snapToleranceM?: number
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function hypot(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy)
}

/**
 * Enforce strict ceiling-headroom invariant (bottom-origin vertical span
 * `[elevation, elevation + height]` must stay strictly below `wallHeight`).
 * Leaves dedicated ceiling clearance for ceiling lights (`ha_light_bulb`: 8 cm,
 * `ha_light_ceiling`: 5 cm) so Unity Point Lights never clip the ceiling plane.
 */
export function clampItemElevation(
  rawElev: number,
  catalogEntry: CatalogEntry | undefined,
  overrideHeight: number | null | undefined,
  wallHeight: number,
): { elevation: number; clamped: boolean; maxAllowed: number } {
  const effectiveHeight =
    isFiniteNum(overrideHeight) && overrideHeight > 0
      ? overrideHeight
      : catalogEntry?.heightM ?? 0
  const ceilingMargin =
    catalogEntry?.catalogId === 'ha_light_bulb'
      ? 0.08
      : catalogEntry?.catalogId === 'ha_light_ceiling'
        ? 0.05
        : 0
  const maxAllowed = Math.max(0, round3(wallHeight - effectiveHeight - ceilingMargin))
  const clamped = round3(Math.max(0, Math.min(maxAllowed, rawElev)))
  const wasClamped = Math.abs(clamped - round3(rawElev)) > 1e-6
  return { elevation: clamped, clamped: wasClamped, maxAllowed }
}

/**
 * Tolerantly extract wall endpoints from canonical { x1, y1, x2, y2 } as well as
 * common cheap-model variants like { start: [x1, y1], end: [x2, y2] }, { from, to },
 * or { xStart, yStart, xEnd, yEnd }.
 */
function extractWallCoords(wo: Record<string, unknown>): { x1: number; y1: number; x2: number; y2: number } | null {
  if (isFiniteNum(wo.x1) && isFiniteNum(wo.y1) && isFiniteNum(wo.x2) && isFiniteNum(wo.y2)) {
    return { x1: wo.x1, y1: wo.y1, x2: wo.x2, y2: wo.y2 }
  }
  if (isFiniteNum(wo.xStart) && isFiniteNum(wo.yStart) && isFiniteNum(wo.xEnd) && isFiniteNum(wo.yEnd)) {
    return { x1: wo.xStart, y1: wo.yStart, x2: wo.xEnd, y2: wo.yEnd }
  }
  const readPt = (val: unknown): [number, number] | null => {
    if (Array.isArray(val) && val.length >= 2 && isFiniteNum(val[0]) && isFiniteNum(val[1])) {
      return [val[0], val[1]]
    }
    if (val && typeof val === 'object') {
      const o = val as Record<string, unknown>
      if (isFiniteNum(o.x) && isFiniteNum(o.y)) return [o.x, o.y]
    }
    return null
  }
  const s = readPt(wo.start) ?? readPt(wo.from)
  const e = readPt(wo.end) ?? readPt(wo.to)
  if (s && e) {
    return { x1: s[0], y1: s[1], x2: e[0], y2: e[1] }
  }
  if (Array.isArray(wo.points) && wo.points.length >= 2) {
    const p0 = readPt(wo.points[0])
    const p1 = readPt(wo.points[1])
    if (p0 && p1) return { x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1] }
  }
  return null
}

function extractRoomPoints(ro: Record<string, unknown>): [number, number][] {
  const rawPts = Array.isArray(ro.points) ? ro.points : Array.isArray(ro.polygon) ? ro.polygon : []
  const pts: [number, number][] = []
  for (const p of rawPts) {
    if (Array.isArray(p) && p.length >= 2 && isFiniteNum(p[0]) && isFiniteNum(p[1])) {
      pts.push([round3(p[0]), round3(p[1])])
    } else if (p && typeof p === 'object') {
      const o = p as Record<string, unknown>
      if (isFiniteNum(o.x) && isFiniteNum(o.y)) {
        pts.push([round3(o.x), round3(o.y)])
      }
    }
  }
  return pts
}

function snapEndpoints(walls: HomeWallSpec[], tolM: number): { walls: HomeWallSpec[]; snappedCount: number } {
  const anchors: { x: number; y: number }[] = []
  let snappedCount = 0

  const snapPt = (x: number, y: number): [number, number] => {
    for (const a of anchors) {
      const dist = hypot(x - a.x, y - a.y)
      if (dist > 1e-6 && dist <= tolM) {
        snappedCount++
        return [a.x, a.y]
      }
      if (dist <= 1e-6) {
        return [a.x, a.y]
      }
    }
    const rx = round3(x)
    const ry = round3(y)
    anchors.push({ x: rx, y: ry })
    return [rx, ry]
  }

  const out = walls.map((w) => {
    const [x1, y1] = snapPt(w.x1, w.y1)
    const [x2, y2] = snapPt(w.x2, w.y2)
    return { ...w, x1, y1, x2, y2 }
  })

  return { walls: out, snappedCount }
}

function projectOpeningOntoWall(
  opening: HomeOpeningSpec,
  wall: HomeWallSpec,
): { x: number; y: number; angleDeg: number; offset: number } {
  const dx = wall.x2 - wall.x1
  const dy = wall.y2 - wall.y1
  const lenSq = dx * dx + dy * dy
  let t = 0.5
  if (isFiniteNum(opening.offset)) {
    t = Math.max(0.05, Math.min(0.95, opening.offset))
  } else if (isFiniteNum(opening.x) && isFiniteNum(opening.y) && lenSq > 1e-6) {
    const rawT = ((opening.x - wall.x1) * dx + (opening.y - wall.y1) * dy) / lenSq
    t = Math.max(0.05, Math.min(0.95, rawT))
  }
  const x = round3(wall.x1 + dx * t)
  const y = round3(wall.y1 + dy * t)
  const angleDeg = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) * 10) / 10
  return { x, y, angleDeg, offset: round3(t) }
}

function findNearestWall(x: number, y: number, walls: HomeWallSpec[]): { wall: HomeWallSpec; dist: number } | null {
  let best: { wall: HomeWallSpec; dist: number } | null = null
  for (const w of walls) {
    const dx = w.x2 - w.x1
    const dy = w.y2 - w.y1
    const lenSq = dx * dx + dy * dy
    if (lenSq < 1e-6) continue
    const t = Math.max(0, Math.min(1, ((x - w.x1) * dx + (y - w.y1) * dy) / lenSq))
    const px = w.x1 + dx * t
    const py = w.y1 + dy * t
    const dist = hypot(x - px, y - py)
    if (!best || dist < best.dist) {
      best = { wall: w, dist }
    }
  }
  return best
}

function buildRepairPayload(errors: ValidationIssue[], warnings: ValidationIssue[]): string | null {
  if (errors.length === 0) return null
  const lines = [
    'Validation failed with the following hard issues. Fix ONLY these errors and return the complete valid JSON:',
    ...errors.map((e) => `- [Layer ${e.layer}] ${e.path}: ${e.message}`),
  ]
  if (warnings.length > 0) {
    lines.push('Advisory warnings (fix if convenient):')
    lines.push(...warnings.slice(0, 6).map((w) => `- ${w.path}: ${w.message}`))
  }
  return lines.join('\n')
}

/**
 * Validate and sanitize a full HomeSpec across all 4 deterministic layers.
 */
export function validateHomeSpec(raw: unknown, opts: ValidateOptions): ValidationResult<HomeSpec> {
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  let droppedCount = 0
  const tolM = opts.snapToleranceM ?? HOMESPEC_COORDINATE_CONTRACT.snapToleranceM

  if (!raw || typeof raw !== 'object') {
    errors.push({ layer: 1, severity: 'error', path: '$', message: 'HomeSpec must be a JSON object.' })
    const empty: HomeSpec = { version: 1, name: 'Untitled Home', wallHeight: 2.5, rooms: [], walls: [], openings: [], items: [] }
    return { valid: false, sanitized: empty, errors, warnings, droppedCount: 1, repairPromptPayload: buildRepairPayload(errors, warnings) }
  }

  const obj = raw as Record<string, unknown>
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'AI Generated Home'
  const rawWallHeight = isFiniteNum(obj.wallHeight) ? obj.wallHeight : HOMESPEC_COORDINATE_CONTRACT.defaultWallHeightM
  const wallHeight = Math.max(1.8, Math.min(6.0, rawWallHeight))
  if (rawWallHeight !== wallHeight) {
    warnings.push({ layer: 3, severity: 'warning', path: 'wallHeight', message: `Clamped wallHeight from ${rawWallHeight}m to ${wallHeight}m.` })
  }

  // Layer 1 + 3: Walls
  const rawWalls = Array.isArray(obj.walls) ? obj.walls : []
  const validWalls: HomeWallSpec[] = []
  rawWalls.forEach((w, idx) => {
    if (!w || typeof w !== 'object') {
      errors.push({ layer: 1, severity: 'error', path: `walls[${idx}]`, message: 'Wall must be an object.' })
      droppedCount++
      return
    }
    const wo = w as Record<string, unknown>
    const id = typeof wo.id === 'string' && wo.id.trim() ? wo.id.trim() : `wall_${idx + 1}`
    const coords = extractWallCoords(wo)
    if (!coords) {
      errors.push({ layer: 1, severity: 'error', path: `walls[${idx}]`, message: `Wall '${id}' has non-finite coordinates.` })
      droppedCount++
      return
    }
    const len = hypot(coords.x2 - coords.x1, coords.y2 - coords.y1)
    if (len < 0.1) {
      errors.push({ layer: 3, severity: 'error', path: `walls[${idx}]`, message: `Wall '${id}' is shorter than 0.10m (${len.toFixed(2)}m).` })
      droppedCount++
      return
    }
    if (len > 100) {
      warnings.push({ layer: 3, severity: 'warning', path: `walls[${idx}]`, message: `Wall '${id}' is unusually long (${len.toFixed(1)}m).` })
    }
    const thickness = isFiniteNum(wo.thickness)
      ? Math.max(0.05, Math.min(0.6, wo.thickness))
      : HOMESPEC_COORDINATE_CONTRACT.defaultWallThicknessM
    const height = isFiniteNum(wo.height)
      ? Math.max(0.5, Math.min(6.0, wo.height))
      : wallHeight
    validWalls.push({
      id,
      x1: coords.x1,
      y1: coords.y1,
      x2: coords.x2,
      y2: coords.y2,
      thickness: round3(thickness),
      height: round3(height),
      levelId: typeof wo.levelId === 'string' ? wo.levelId : null,
    })
  })

  const snapped = snapEndpoints(validWalls, tolM)
  if (snapped.snappedCount > 0) {
    warnings.push({
      layer: 3,
      severity: 'warning',
      path: 'walls',
      message: `Snapped ${snapped.snappedCount} near-coincident wall endpoint(s) within ${Math.round(tolM * 100)} cm.`,
    })
  }
  const wallsById = new Map(snapped.walls.map((w) => [w.id, w]))

  // Layer 1 + 3: Rooms
  const rawRooms = Array.isArray(obj.rooms) ? obj.rooms : []
  const validRooms: HomeRoomSpec[] = []
  rawRooms.forEach((r, idx) => {
    if (!r || typeof r !== 'object') {
      errors.push({ layer: 1, severity: 'error', path: `rooms[${idx}]`, message: 'Room must be an object.' })
      droppedCount++
      return
    }
    const ro = r as Record<string, unknown>
    const id = typeof ro.id === 'string' && ro.id.trim() ? ro.id.trim() : `room_${idx + 1}`
    const rName = typeof ro.name === 'string' && ro.name.trim() ? ro.name.trim() : `Room ${idx + 1}`
    const pts = extractRoomPoints(ro)
    // Strip duplicate closing vertex if last == first
    if (pts.length >= 4) {
      const first = pts[0]
      const last = pts[pts.length - 1]
      if (hypot(first[0] - last[0], first[1] - last[1]) < 0.01) {
        pts.pop()
      }
    }
    if (pts.length < 3) {
      errors.push({ layer: 3, severity: 'error', path: `rooms[${idx}]`, message: `Room '${rName}' must have at least 3 valid polygon points.` })
      droppedCount++
      return
    }
    validRooms.push({
      id,
      name: rName,
      points: pts,
      haAreaId: typeof ro.haAreaId === 'string' ? ro.haAreaId : null,
      levelId: typeof ro.levelId === 'string' ? ro.levelId : null,
    })
  })

  if (snapped.walls.length === 0 && validRooms.length === 0) {
    errors.push({ layer: 1, severity: 'error', path: '$', message: 'HomeSpec must include at least one valid wall or room.' })
  }

  // Layer 2 + 3: Openings (doors & windows)
  const rawOpenings = Array.isArray(obj.openings) ? obj.openings : []
  const validOpenings: HomeOpeningSpec[] = []
  rawOpenings.forEach((o, idx) => {
    if (!o || typeof o !== 'object') return
    const oo = o as Record<string, unknown>
    const id = typeof oo.id === 'string' && oo.id.trim() ? oo.id.trim() : `opening_${idx + 1}`
    const rawCid = typeof oo.catalogId === 'string' ? oo.catalogId : 'eTeks#door'
    const resolvedCid = opts.catalog.resolveId(rawCid)
    if (!resolvedCid) {
      warnings.push({ layer: 2, severity: 'warning', path: `openings[${idx}]`, message: `Dropped opening '${id}' with unknown catalogId '${rawCid}'.` })
      droppedCount++
      return
    }
    const cat = opts.catalog.get(resolvedCid)
    if (resolvedCid !== rawCid) {
      warnings.push({ layer: 2, severity: 'warning', path: `openings[${idx}].catalogId`, message: `Normalized alias '${rawCid}' -> '${resolvedCid}'.` })
    }

    let wall = typeof oo.wallId === 'string' ? wallsById.get(oo.wallId) : undefined
    if (!wall && isFiniteNum(oo.x) && isFiniteNum(oo.y) && snapped.walls.length > 0) {
      const nearest = findNearestWall(oo.x, oo.y, snapped.walls)
      if (nearest && nearest.dist <= 0.75) {
        wall = nearest.wall
      }
    }

    const baseOpening: HomeOpeningSpec = {
      id,
      catalogId: resolvedCid,
      name: typeof oo.name === 'string' && oo.name.trim() ? oo.name.trim() : cat?.name ?? resolvedCid,
      wallId: wall?.id ?? (typeof oo.wallId === 'string' ? oo.wallId : null),
      offset: isFiniteNum(oo.offset) ? oo.offset : null,
      x: isFiniteNum(oo.x) ? oo.x : null,
      y: isFiniteNum(oo.y) ? oo.y : null,
      angleDeg: isFiniteNum(oo.angleDeg) ? oo.angleDeg : 0,
      elevation: isFiniteNum(oo.elevation) ? Math.max(0, Math.min(wallHeight, oo.elevation)) : cat?.elevationM ?? 0,
      width: isFiniteNum(oo.width) ? oo.width : null,
      depth: isFiniteNum(oo.depth) ? oo.depth : null,
      height: isFiniteNum(oo.height) ? oo.height : null,
      levelId: typeof oo.levelId === 'string' ? oo.levelId : null,
    }

    if (wall) {
      const proj = projectOpeningOntoWall(baseOpening, wall)
      baseOpening.x = proj.x
      baseOpening.y = proj.y
      baseOpening.angleDeg = proj.angleDeg
      baseOpening.offset = proj.offset
      baseOpening.wallId = wall.id
    } else if (!isFiniteNum(baseOpening.x) || !isFiniteNum(baseOpening.y)) {
      warnings.push({ layer: 3, severity: 'warning', path: `openings[${idx}]`, message: `Dropped opening '${id}' with neither valid wallId nor (x, y).` })
      droppedCount++
      return
    }

    validOpenings.push(baseOpening)
  })

  // Layer 2 + 3: Furniture & Smart Devices
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  const validItems: HomeItemSpec[] = []
  rawItems.forEach((it, idx) => {
    if (!it || typeof it !== 'object') {
      droppedCount++
      return
    }
    const io = it as Record<string, unknown>
    const id = typeof io.id === 'string' && io.id.trim() ? io.id.trim() : `item_${idx + 1}`
    if (!isFiniteNum(io.x) || !isFiniteNum(io.y)) {
      errors.push({ layer: 1, severity: 'error', path: `items[${idx}]`, message: `Item '${id}' has invalid (x, y) coordinates.` })
      droppedCount++
      return
    }

    const rawCid = typeof io.catalogId === 'string' ? io.catalogId : ''
    const resolvedCid = opts.catalog.resolveId(rawCid)
    if (!resolvedCid) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].catalogId`,
        message: `Stripped item '${id}' because catalogId '${rawCid}' does not exist in the 113-item catalog.`,
      })
      droppedCount++
      return
    }
    if (resolvedCid !== rawCid) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].catalogId`,
        message: `Normalized catalog alias '${rawCid}' -> '${resolvedCid}'.`,
      })
    }

    const cat = opts.catalog.get(resolvedCid)
    const overrideHeight = isFiniteNum(io.height) && io.height > 0 ? round3(io.height) : null
    const rawElev = isFiniteNum(io.elevation) ? io.elevation : cat?.elevationM ?? 0
    const elevResult = clampItemElevation(rawElev, cat, overrideHeight, wallHeight)
    const elevation = elevResult.elevation
    if (elevResult.clamped) {
      warnings.push({
        layer: 3,
        severity: 'warning',
        path: `items[${idx}].elevation`,
        message: `Clamped elevation of '${id}' from ${rawElev}m to ${elevation}m (ceiling headroom max ${elevResult.maxAllowed}m for wallHeight ${wallHeight}m).`,
      })
    }

    // Layer 2: Strip hallucinated HA entity IDs when live registry set is provided
    let haEntityId = typeof io.haEntityId === 'string' && io.haEntityId.trim() ? io.haEntityId.trim() : null
    if (haEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(haEntityId)) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].haEntityId`,
        message: `Stripped hallucinated HA entity '${haEntityId}' on '${id}' (not found in Home Assistant registry).`,
      })
      haEntityId = null
    }

    let controlsEntityId =
      typeof io.controlsEntityId === 'string' && io.controlsEntityId.trim() ? io.controlsEntityId.trim() : null
    if (controlsEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(controlsEntityId)) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].controlsEntityId`,
        message: `Stripped unknown controlsEntityId '${controlsEntityId}' on '${id}'.`,
      })
      controlsEntityId = null
    }

    let illuminanceEntityId =
      typeof io.illuminanceEntityId === 'string' && io.illuminanceEntityId.trim() ? io.illuminanceEntityId.trim() : null
    if (illuminanceEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(illuminanceEntityId)) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].illuminanceEntityId`,
        message: `Stripped unknown illuminanceEntityId '${illuminanceEntityId}' on '${id}'.`,
      })
      illuminanceEntityId = null
    }

    let batteryEntityId =
      typeof io.batteryEntityId === 'string' && io.batteryEntityId.trim() ? io.batteryEntityId.trim() : null
    if (batteryEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(batteryEntityId)) {
      warnings.push({
        layer: 2,
        severity: 'warning',
        path: `items[${idx}].batteryEntityId`,
        message: `Stripped unknown batteryEntityId '${batteryEntityId}' on '${id}'.`,
      })
      batteryEntityId = null
    }

    validItems.push({
      id,
      catalogId: resolvedCid,
      name: typeof io.name === 'string' && io.name.trim() ? io.name.trim() : cat?.name ?? resolvedCid,
      x: round3(io.x),
      y: round3(io.y),
      elevation: round3(elevation),
      angleDeg: isFiniteNum(io.angleDeg) ? Math.round(io.angleDeg * 10) / 10 : 0,
      width: isFiniteNum(io.width) && io.width > 0 ? round3(io.width) : null,
      depth: isFiniteNum(io.depth) && io.depth > 0 ? round3(io.depth) : null,
      height: isFiniteNum(io.height) && io.height > 0 ? round3(io.height) : null,
      roomId: typeof io.roomId === 'string' ? io.roomId : null,
      levelId: typeof io.levelId === 'string' ? io.levelId : null,
      haEntityId,
      illuminanceEntityId,
      batteryEntityId,
      controlsEntityId,
      switchType: io.switchType === 'regular' || io.switchType === 'pressure' ? io.switchType : null,
      displaySuffix: typeof io.displaySuffix === 'string' ? io.displaySuffix : null,
      confidence: isFiniteNum(io.confidence) ? io.confidence : null,
    })
  })

  // Layer 3: Overlap detection for floor-standing furniture (ignore elevated sensors/lights)
  for (let i = 0; i < validItems.length; i++) {
    const a = validItems[i]
    const catA = opts.catalog.get(a.catalogId)
    if ((a.elevation ?? 0) >= 1.0 || catA?.isSmartDevice) continue
    for (let j = i + 1; j < validItems.length; j++) {
      const b = validItems[j]
      const catB = opts.catalog.get(b.catalogId)
      if ((b.elevation ?? 0) >= 1.0 || catB?.isSmartDevice) continue
      const dist = hypot(a.x - b.x, a.y - b.y)
      const minDist = Math.min(a.width ?? catA?.widthM ?? 0.5, a.depth ?? catA?.depthM ?? 0.5) * 0.35
      if (dist < Math.max(0.2, minDist)) {
        warnings.push({
          layer: 3,
          severity: 'warning',
          path: `items[${j}]`,
          message: `Furniture '${a.name}' and '${b.name}' overlap closely (${dist.toFixed(2)}m apart).`,
        })
      }
    }
  }

  const sanitized: HomeSpec = {
    version: 1,
    name,
    wallHeight,
    rooms: validRooms,
    walls: snapped.walls,
    openings: validOpenings,
    items: validItems,
  }

  return {
    valid: errors.length === 0,
    sanitized,
    errors,
    warnings,
    droppedCount,
    repairPromptPayload: buildRepairPayload(errors, warnings),
  }
}

/**
 * Validate and sanitize a HomePatch payload (incremental co-editing).
 */
export function validateHomePatch(
  raw: unknown,
  currentSpec: HomeSpec,
  opts: ValidateOptions,
): ValidationResult<HomePatch> {
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  let droppedCount = 0

  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).ops)) {
    errors.push({ layer: 1, severity: 'error', path: '$', message: 'HomePatch must be an object containing an ops array.' })
    return {
      valid: false,
      sanitized: { summary: '', ops: [] },
      errors,
      warnings,
      droppedCount: 1,
      repairPromptPayload: buildRepairPayload(errors, warnings),
    }
  }

  const obj = raw as Record<string, unknown>
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : 'AI layout update'
  const rawOps = obj.ops as unknown[]
  const wallHeight = currentSpec.wallHeight ?? HOMESPEC_COORDINATE_CONTRACT.defaultWallHeightM
  const validOps: HomePatchOp[] = []

  rawOps.forEach((opRaw, idx) => {
    if (!opRaw || typeof opRaw !== 'object') {
      droppedCount++
      return
    }
    const op = opRaw as Record<string, unknown>
    const kind = typeof op.op === 'string' ? op.op : ''

    if (kind === 'add_item') {
      const it = (op.item && typeof op.item === 'object' ? op.item : op) as Record<string, unknown>
      const cid = opts.catalog.resolveId(String(it.catalogId ?? ''))
      if (!cid) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}]`, message: `Dropped add_item with unknown catalogId '${String(it.catalogId ?? '')}'.` })
        droppedCount++
        return
      }
      if (!isFiniteNum(it.x) || !isFiniteNum(it.y)) {
        errors.push({ layer: 1, severity: 'error', path: `ops[${idx}]`, message: 'add_item requires finite x and y.' })
        droppedCount++
        return
      }
      const cat = opts.catalog.get(cid)
      let haEntityId = typeof it.haEntityId === 'string' && it.haEntityId.trim() ? it.haEntityId.trim() : null
      if (haEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(haEntityId)) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}].item.haEntityId`, message: `Stripped hallucinated HA entity '${haEntityId}'.` })
        haEntityId = null
      }
      const overrideHeight = isFiniteNum(it.height) && it.height > 0 ? round3(it.height) : null
      const rawElev = isFiniteNum(it.elevation) ? it.elevation : cat?.elevationM ?? 0
      const elevResult = clampItemElevation(rawElev, cat, overrideHeight, wallHeight)
      if (elevResult.clamped) {
        warnings.push({
          layer: 3,
          severity: 'warning',
          path: `ops[${idx}].item.elevation`,
          message: `Clamped elevation of '${String(it.id ?? cid)}' from ${rawElev}m to ${elevResult.elevation}m (ceiling headroom max ${elevResult.maxAllowed}m).`,
        })
      }
      let illuminanceEntityId =
        typeof it.illuminanceEntityId === 'string' && it.illuminanceEntityId.trim() ? it.illuminanceEntityId.trim() : null
      if (illuminanceEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(illuminanceEntityId)) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}].item.illuminanceEntityId`, message: `Stripped unknown illuminanceEntityId '${illuminanceEntityId}'.` })
        illuminanceEntityId = null
      }
      let batteryEntityId =
        typeof it.batteryEntityId === 'string' && it.batteryEntityId.trim() ? it.batteryEntityId.trim() : null
      if (batteryEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(batteryEntityId)) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}].item.batteryEntityId`, message: `Stripped unknown batteryEntityId '${batteryEntityId}'.` })
        batteryEntityId = null
      }
      let controlsEntityId =
        typeof it.controlsEntityId === 'string' && it.controlsEntityId.trim() ? it.controlsEntityId.trim() : null
      if (controlsEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(controlsEntityId)) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}].item.controlsEntityId`, message: `Stripped unknown controlsEntityId '${controlsEntityId}'.` })
        controlsEntityId = null
      }
      validOps.push({
        op: 'add_item',
        item: {
          id: typeof it.id === 'string' && it.id.trim() ? it.id.trim() : `item_patch_${idx + 1}`,
          catalogId: cid,
          name: typeof it.name === 'string' && it.name.trim() ? it.name.trim() : cat?.name ?? cid,
          x: round3(it.x),
          y: round3(it.y),
          elevation: elevResult.elevation,
          angleDeg: isFiniteNum(it.angleDeg) ? Math.round(it.angleDeg * 10) / 10 : 0,
          width: isFiniteNum(it.width) && it.width > 0 ? round3(it.width) : null,
          depth: isFiniteNum(it.depth) && it.depth > 0 ? round3(it.depth) : null,
          height: overrideHeight,
          haEntityId,
          illuminanceEntityId,
          batteryEntityId,
          controlsEntityId,
          switchType: it.switchType === 'regular' || it.switchType === 'pressure' ? it.switchType : null,
        },
      })
      return
    }

    if (kind === 'bind_ha_entity') {
      const itemId = typeof op.itemId === 'string' ? op.itemId.trim() : typeof op.id === 'string' ? op.id.trim() : ''
      const haEntityId = typeof op.haEntityId === 'string' ? op.haEntityId.trim() : ''
      if (!itemId || !haEntityId) {
        errors.push({ layer: 1, severity: 'error', path: `ops[${idx}]`, message: 'bind_ha_entity requires itemId and haEntityId.' })
        droppedCount++
        return
      }
      if (opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(haEntityId)) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}]`, message: `Dropped bind_ha_entity for unknown entity '${haEntityId}'.` })
        droppedCount++
        return
      }
      let controlsEntityId =
        typeof op.controlsEntityId === 'string' && op.controlsEntityId.trim() ? op.controlsEntityId.trim() : null
      if (controlsEntityId && opts.validHaEntityIds && opts.validHaEntityIds.size > 0 && !opts.validHaEntityIds.has(controlsEntityId)) {
        warnings.push({
          layer: 2,
          severity: 'warning',
          path: `ops[${idx}].controlsEntityId`,
          message: `Stripped unknown controlsEntityId '${controlsEntityId}'.`,
        })
        controlsEntityId = null
      }
      validOps.push({
        op: 'bind_ha_entity',
        itemId,
        haEntityId,
        controlsEntityId,
        switchType: op.switchType === 'regular' || op.switchType === 'pressure' ? op.switchType : null,
      })
      return
    }

    if (kind === 'add_opening') {
      const oo = (op.opening && typeof op.opening === 'object' ? op.opening : op) as Record<string, unknown>
      const cid = opts.catalog.resolveId(String(oo.catalogId ?? 'eTeks#door'))
      if (!cid) {
        warnings.push({ layer: 2, severity: 'warning', path: `ops[${idx}]`, message: `Dropped add_opening with unknown catalogId.` })
        droppedCount++
        return
      }
      validOps.push({
        op: 'add_opening',
        opening: {
          id: typeof oo.id === 'string' && oo.id.trim() ? oo.id.trim() : `opening_patch_${idx + 1}`,
          catalogId: cid,
          name: typeof oo.name === 'string' ? oo.name : opts.catalog.get(cid)?.name,
          wallId: typeof oo.wallId === 'string' ? oo.wallId : null,
          offset: isFiniteNum(oo.offset) ? oo.offset : null,
          x: isFiniteNum(oo.x) ? oo.x : null,
          y: isFiniteNum(oo.y) ? oo.y : null,
          angleDeg: isFiniteNum(oo.angleDeg) ? oo.angleDeg : 0,
        },
      })
      return
    }

    if (kind === 'add_room') {
      const ro = (op.room && typeof op.room === 'object' ? op.room : op) as Record<string, unknown>
      const pts = extractRoomPoints(ro)
      if (pts.length < 3) {
        errors.push({ layer: 3, severity: 'error', path: `ops[${idx}].room.points`, message: 'add_room requires at least 3 valid polygon points.' })
        droppedCount++
        return
      }
      validOps.push({
        op: 'add_room',
        room: {
          id: typeof ro.id === 'string' && ro.id.trim() ? ro.id.trim() : `room_patch_${idx + 1}`,
          name: typeof ro.name === 'string' && ro.name.trim() ? ro.name.trim() : `Room ${idx + 1}`,
          points: pts,
          haAreaId: typeof ro.haAreaId === 'string' ? ro.haAreaId : null,
          levelId: typeof ro.levelId === 'string' ? ro.levelId : null,
        },
      })
      return
    }

    if (kind === 'update_room' && typeof op.id === 'string' && op.id.trim() && op.room && typeof op.room === 'object') {
      const ro = op.room as Record<string, unknown>
      const partial: Partial<HomeRoomSpec> = {}
      if (typeof ro.name === 'string' && ro.name.trim()) partial.name = ro.name.trim()
      if (Array.isArray(ro.points)) {
        const pts: [number, number][] = []
        for (const p of ro.points) {
          if (Array.isArray(p) && p.length >= 2 && isFiniteNum(p[0]) && isFiniteNum(p[1])) {
            pts.push([round3(p[0]), round3(p[1])])
          }
        }
        if (pts.length >= 3) partial.points = pts
      }
      validOps.push({ op: 'update_room', id: op.id.trim(), room: partial })
      return
    }

    if (kind === 'add_wall') {
      const wo = (op.wall && typeof op.wall === 'object' ? op.wall : op) as Record<string, unknown>
      const coords = extractWallCoords(wo)
      if (!coords) {
        errors.push({ layer: 1, severity: 'error', path: `ops[${idx}].wall`, message: 'add_wall requires finite x1, y1, x2, y2.' })
        droppedCount++
        return
      }
      if (hypot(coords.x2 - coords.x1, coords.y2 - coords.y1) < 0.1) {
        errors.push({ layer: 3, severity: 'error', path: `ops[${idx}].wall`, message: 'add_wall length must be >= 0.10m.' })
        droppedCount++
        return
      }
      validOps.push({
        op: 'add_wall',
        wall: {
          id: typeof wo.id === 'string' && wo.id.trim() ? wo.id.trim() : `wall_patch_${idx + 1}`,
          x1: round3(coords.x1),
          y1: round3(coords.y1),
          x2: round3(coords.x2),
          y2: round3(coords.y2),
          thickness: isFiniteNum(wo.thickness) ? round3(Math.max(0.05, Math.min(0.6, wo.thickness))) : HOMESPEC_COORDINATE_CONTRACT.defaultWallThicknessM,
          height: isFiniteNum(wo.height) ? round3(Math.max(0.5, Math.min(6.0, wo.height))) : wallHeight,
          levelId: typeof wo.levelId === 'string' ? wo.levelId : null,
        },
      })
      return
    }

    if (kind === 'update_wall' && typeof op.id === 'string' && op.id.trim() && op.wall && typeof op.wall === 'object') {
      const wo = op.wall as Record<string, unknown>
      const partial: Partial<HomeWallSpec> = {}
      if (isFiniteNum(wo.x1)) partial.x1 = round3(wo.x1)
      if (isFiniteNum(wo.y1)) partial.y1 = round3(wo.y1)
      if (isFiniteNum(wo.x2)) partial.x2 = round3(wo.x2)
      if (isFiniteNum(wo.y2)) partial.y2 = round3(wo.y2)
      if (isFiniteNum(wo.thickness)) partial.thickness = round3(Math.max(0.05, Math.min(0.6, wo.thickness)))
      if (isFiniteNum(wo.height)) partial.height = round3(Math.max(0.5, Math.min(6.0, wo.height)))
      validOps.push({ op: 'update_wall', id: op.id.trim(), wall: partial })
      return
    }

    if (kind === 'update_item' && typeof op.id === 'string' && op.id.trim() && op.item && typeof op.item === 'object') {
      const targetId = op.id.trim()
      const io = op.item as Record<string, unknown>
      const partial: Partial<HomeItemSpec> = {}
      const existingItem =
        currentSpec.items.find((it) => it.id === targetId) ??
        currentSpec.items.find((it) => it.name === targetId)
      const existingCat = existingItem ? opts.catalog.get(existingItem.catalogId) : undefined

      if (typeof io.name === 'string' && io.name.trim()) partial.name = io.name.trim()
      if (isFiniteNum(io.x)) partial.x = round3(io.x)
      if (isFiniteNum(io.y)) partial.y = round3(io.y)
      if (isFiniteNum(io.angleDeg)) partial.angleDeg = Math.round(io.angleDeg * 10) / 10
      if (isFiniteNum(io.width) && io.width > 0) partial.width = round3(io.width)
      if (isFiniteNum(io.depth) && io.depth > 0) partial.depth = round3(io.depth)
      if (isFiniteNum(io.height) && io.height > 0) partial.height = round3(io.height)

      const effectiveHeight = partial.height ?? existingItem?.height ?? null
      if (isFiniteNum(io.elevation)) {
        const elevResult = clampItemElevation(io.elevation, existingCat, effectiveHeight, wallHeight)
        partial.elevation = elevResult.elevation
        if (elevResult.clamped) {
          warnings.push({
            layer: 3,
            severity: 'warning',
            path: `ops[${idx}].item.elevation`,
            message: `Clamped elevation of '${targetId}' from ${io.elevation}m to ${elevResult.elevation}m (ceiling headroom max ${elevResult.maxAllowed}m).`,
          })
        }
      } else if (partial.height !== undefined && isFiniteNum(existingItem?.elevation)) {
        const elevResult = clampItemElevation(existingItem.elevation, existingCat, partial.height, wallHeight)
        if (elevResult.clamped) {
          partial.elevation = elevResult.elevation
          warnings.push({
            layer: 3,
            severity: 'warning',
            path: `ops[${idx}].item.elevation`,
            message: `Adjusted elevation of '${targetId}' to ${elevResult.elevation}m to preserve ceiling headroom after height update.`,
          })
        }
      }

      const validateOptionalEntityField = (
        field: 'haEntityId' | 'illuminanceEntityId' | 'batteryEntityId' | 'controlsEntityId',
      ) => {
        if (!(field in io)) return
        const val = io[field]
        if (val === null || val === '') {
          partial[field] = null
          return
        }
        if (typeof val === 'string' && val.trim()) {
          const eid = val.trim()
          if (!opts.validHaEntityIds || opts.validHaEntityIds.size === 0 || opts.validHaEntityIds.has(eid)) {
            partial[field] = eid
          } else {
            warnings.push({
              layer: 2,
              severity: 'warning',
              path: `ops[${idx}].item.${field}`,
              message: `Stripped hallucinated HA entity '${eid}'.`,
            })
          }
        }
      }

      validateOptionalEntityField('haEntityId')
      validateOptionalEntityField('illuminanceEntityId')
      validateOptionalEntityField('batteryEntityId')
      validateOptionalEntityField('controlsEntityId')

      if ('switchType' in io) {
        if (io.switchType === 'regular' || io.switchType === 'pressure' || io.switchType === null) {
          partial.switchType = io.switchType
        }
      }

      validOps.push({ op: 'update_item', id: targetId, item: partial })
      return
    }

    if (
      (kind === 'remove_room' || kind === 'remove_wall' || kind === 'remove_item') &&
      typeof op.id === 'string' &&
      op.id.trim()
    ) {
      validOps.push({ op: kind, id: op.id.trim() } as HomePatchOp)
      return
    }

    warnings.push({ layer: 1, severity: 'warning', path: `ops[${idx}]`, message: `Ignored unknown patch op '${kind}'.` })
    droppedCount++
  })

  if (validOps.length === 0 && rawOps.length > 0 && errors.length === 0) {
    errors.push({ layer: 2, severity: 'error', path: 'ops', message: 'All patch operations were invalid and dropped.' })
  }

  return {
    valid: errors.length === 0,
    sanitized: { summary, ops: validOps },
    errors,
    warnings,
    droppedCount,
    repairPromptPayload: buildRepairPayload(errors, warnings),
  }
}
