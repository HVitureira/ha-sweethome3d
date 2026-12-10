/**
 * Canonical HomeSpec & HomePatch domain model (ubiquitous language for
 * deterministic AI-assisted smart-home authoring & live SweetHome3D compilation).
 *
 * Coordinate System Contract (locked to SweetHome3D top-down 2D plan):
 *   - Units: METERS (compiled to SweetHome3D centimeters via `m * 100`)
 *   - Origin: (0, 0) at top-left (North-West)
 *   - +x: East (right), +y: South (down)
 *   - angleDeg: clockwise degrees (0 = facing South, 90 = West, 180 = North, 270 = East)
 *   - Default wall height: 2.5 m; default wall thickness: 0.12 m
 */

export const HOMESPEC_COORDINATE_CONTRACT = {
  units: 'meters',
  sh3dScaleFactor: 100, // 1 m = 100 cm in SweetHome3D
  defaultWallHeightM: 2.5,
  defaultWallThicknessM: 0.12,
  snapToleranceM: 0.15,
} as const

export interface HomeLevelSpec {
  id: string
  name: string
  elevation: number
  floorThickness: number
  height: number
}

export interface HomeWallSpec {
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  thickness?: number
  height?: number
  levelId?: string | null
}

export interface HomeRoomSpec {
  id: string
  name: string
  points: [number, number][]
  levelId?: string | null
  haAreaId?: string | null
}

export interface HomeOpeningSpec {
  id: string
  catalogId: string
  name?: string
  wallId?: string | null
  offset?: number | null // normalized [0..1] along wallId
  x?: number | null
  y?: number | null
  angleDeg?: number | null
  width?: number | null
  depth?: number | null
  height?: number | null
  elevation?: number | null
  levelId?: string | null
}

export interface HomeItemSpec {
  id: string
  catalogId: string
  name?: string
  x: number
  y: number
  elevation?: number | null
  angleDeg?: number | null
  width?: number | null
  depth?: number | null
  height?: number | null
  roomId?: string | null
  levelId?: string | null
  haEntityId?: string | null
  illuminanceEntityId?: string | null
  batteryEntityId?: string | null
  controlsEntityId?: string | null
  switchType?: 'regular' | 'pressure' | null
  displaySuffix?: string | null
  confidence?: number | null
}

export interface HomeSpec {
  version: number
  name: string
  wallHeight?: number
  levels?: HomeLevelSpec[]
  rooms: HomeRoomSpec[]
  walls: HomeWallSpec[]
  openings: HomeOpeningSpec[]
  items: HomeItemSpec[]
}

export type HomePatchOp =
  | { op: 'add_room'; room: HomeRoomSpec }
  | { op: 'update_room'; id: string; room: Partial<HomeRoomSpec> }
  | { op: 'remove_room'; id: string }
  | { op: 'add_wall'; wall: HomeWallSpec }
  | { op: 'update_wall'; id: string; wall: Partial<HomeWallSpec> }
  | { op: 'remove_wall'; id: string }
  | { op: 'add_opening'; opening: HomeOpeningSpec }
  | { op: 'add_item'; item: HomeItemSpec }
  | { op: 'update_item'; id: string; item: Partial<HomeItemSpec> }
  | { op: 'remove_item'; id: string }
  | {
      op: 'bind_ha_entity'
      itemId: string
      haEntityId: string
      controlsEntityId?: string | null
      switchType?: 'regular' | 'pressure' | null
    }

export interface HomePatch {
  summary?: string
  ops: HomePatchOp[]
}

/**
 * Flat JSON Schema for structured LLM outputs (HomeSpec).
 */
export const HOME_SPEC_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['name', 'rooms', 'walls', 'openings', 'items'],
  properties: {
    version: { type: 'integer' },
    name: { type: 'string' },
    wallHeight: { type: 'number' },
    rooms: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'points'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          haAreaId: { type: ['string', 'null'] },
          points: {
            type: 'array',
            items: {
              type: 'array',
              items: { type: 'number' },
              minItems: 2,
              maxItems: 2,
            },
          },
        },
      },
    },
    walls: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'x1', 'y1', 'x2', 'y2'],
        properties: {
          id: { type: 'string' },
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          thickness: { type: 'number' },
          height: { type: 'number' },
        },
      },
    },
    openings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'catalogId'],
        properties: {
          id: { type: 'string' },
          catalogId: { type: 'string' },
          name: { type: 'string' },
          wallId: { type: ['string', 'null'] },
          offset: { type: ['number', 'null'] },
          x: { type: ['number', 'null'] },
          y: { type: ['number', 'null'] },
          angleDeg: { type: ['number', 'null'] },
          elevation: { type: ['number', 'null'] },
        },
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'catalogId', 'x', 'y'],
        properties: {
          id: { type: 'string' },
          catalogId: { type: 'string' },
          name: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          elevation: { type: ['number', 'null'] },
          angleDeg: { type: ['number', 'null'] },
          roomId: { type: ['string', 'null'] },
          haEntityId: { type: ['string', 'null'] },
          illuminanceEntityId: { type: ['string', 'null'] },
          batteryEntityId: { type: ['string', 'null'] },
          controlsEntityId: { type: ['string', 'null'] },
          switchType: { type: ['string', 'null'] },
        },
      },
    },
  },
}

/**
 * Flat JSON Schema for structured LLM outputs (HomePatch).
 */
export const HOME_PATCH_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['summary', 'ops'],
  properties: {
    summary: { type: 'string' },
    ops: {
      type: 'array',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'add_room',
              'update_room',
              'remove_room',
              'add_wall',
              'update_wall',
              'remove_wall',
              'add_opening',
              'add_item',
              'update_item',
              'remove_item',
              'bind_ha_entity',
            ],
          },
          id: { type: 'string' },
          itemId: { type: 'string' },
          haEntityId: { type: 'string' },
          controlsEntityId: { type: ['string', 'null'] },
          switchType: { type: ['string', 'null'] },
          room: { type: 'object' },
          wall: { type: 'object' },
          opening: { type: 'object' },
          item: { type: 'object' },
        },
      },
    },
  },
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function resolvePieceCatalogId(piece: SH3DFurniture): string {
  const fromGetter = piece.getCatalogId?.()
  if (fromGetter) return fromGetter
  const fromProp = piece.getProperty?.('catalogId')
  if (fromProp) return fromProp
  const fromMap = piece.properties?.catalogId
  if (fromMap) return fromMap
  const fromCat = piece.getCatalogPieceOfFurniture?.()?.getId?.()
  if (fromCat) return fromCat
  return ''
}

/**
 * Extract canonical HomeSpec (meters) from a live SweetHome3D Home object.
 */
export function extractHomeSpecFromLiveHome(home: SH3DHome | null | undefined): HomeSpec {
  if (!home) {
    return { version: 1, name: 'Untitled Home', wallHeight: 2.5, rooms: [], walls: [], openings: [], items: [] }
  }

  const scale = HOMESPEC_COORDINATE_CONTRACT.sh3dScaleFactor
  const wallHeightCm = home.getWallHeight?.() ?? 250
  const wallHeight = round3(wallHeightCm / scale)

  const levels: HomeLevelSpec[] = (home.getLevels?.() ?? []).map((lvl, idx) => ({
    id: lvl.getId?.() || `level_${idx}`,
    name: lvl.getName?.() || `Level ${idx}`,
    elevation: round3((lvl.getElevation?.() ?? 0) / scale),
    floorThickness: round3((lvl.getFloorThickness?.() ?? 12) / scale),
    height: round3((lvl.getHeight?.() ?? wallHeightCm) / scale),
  }))

  const walls: HomeWallSpec[] = (home.getWalls?.() ?? []).map((w, idx) => ({
    id: w.getProperty?.('aiItemId') || w.getId?.() || `wall_${idx}`,
    x1: round3((w.getXStart?.() ?? 0) / scale),
    y1: round3((w.getYStart?.() ?? 0) / scale),
    x2: round3((w.getXEnd?.() ?? 0) / scale),
    y2: round3((w.getYEnd?.() ?? 0) / scale),
    thickness: round3((w.getThickness?.() ?? 12) / scale),
    height: round3(((w.getHeight?.() ?? wallHeightCm) || wallHeightCm) / scale),
    levelId: w.getLevel?.()?.getId?.() ?? null,
  }))

  const rooms: HomeRoomSpec[] = (home.getRooms?.() ?? []).map((r, idx) => ({
    id: r.getProperty?.('aiItemId') || r.getId?.() || `room_${idx}`,
    name: r.getName?.() || `Room ${idx + 1}`,
    points: (r.getPoints?.() ?? []).map((pt) => [round3((pt[0] ?? 0) / scale), round3((pt[1] ?? 0) / scale)]),
    levelId: r.getLevel?.()?.getId?.() ?? null,
  }))

  const openings: HomeOpeningSpec[] = []
  const items: HomeItemSpec[] = []

  const allFurniture = home.getFurniture?.() ?? []
  allFurniture.forEach((p, idx) => {
    const cid = resolvePieceCatalogId(p)
    const angleDeg = Math.round(((p.getAngle?.() ?? 0) * 180) / Math.PI)
    const base = {
      id: p.getProperty?.('aiItemId') || p.getId?.() || `item_${idx}`,
      catalogId: cid,
      name: p.getName?.() || cid || `Item ${idx + 1}`,
      x: round3((p.getX?.() ?? 0) / scale),
      y: round3((p.getY?.() ?? 0) / scale),
      elevation: round3((p.getElevation?.() ?? 0) / scale),
      angleDeg,
      width: p.getWidth ? round3(p.getWidth() / scale) : null,
      depth: p.getDepth ? round3(p.getDepth() / scale) : null,
      height: p.getHeight ? round3(p.getHeight() / scale) : null,
      levelId: p.getLevel?.()?.getId?.() ?? null,
    }
    if (p.isDoorOrWindow?.()) {
      openings.push(base)
    } else {
      items.push({
        ...base,
        haEntityId: p.getProperty?.('haEntityId') ?? p.properties?.haEntityId ?? null,
        illuminanceEntityId: p.getProperty?.('illuminanceEntityId') ?? p.properties?.illuminanceEntityId ?? null,
        batteryEntityId: p.getProperty?.('batteryEntityId') ?? p.properties?.batteryEntityId ?? null,
        controlsEntityId: p.getProperty?.('controlsEntityId') ?? p.properties?.controlsEntityId ?? null,
        switchType: (p.getProperty?.('switchType') as 'regular' | 'pressure' | null) ?? null,
        displaySuffix: p.getProperty?.('displaySuffix') ?? null,
      })
    }
  })

  return {
    version: 1,
    name: home.getName?.() || 'Untitled Home',
    wallHeight,
    levels: levels.length > 0 ? levels : undefined,
    rooms,
    walls,
    openings,
    items,
  }
}

export interface SelectedFurnitureContext {
  id: string
  name: string
  catalogId: string
  x: number
  y: number
  elevation: number
  haEntityId?: string | null
}

/**
 * Extract structured context for currently selected furniture pieces on the live
 * SweetHome3D canvas, skipping non-furniture selections (walls, rooms, labels)
 * and matching exact IDs produced by `extractHomeSpecFromLiveHome(home)`.
 */
export function extractSelectedItemsContext(home: SH3DHome | null | undefined): {
  names: string[]
  items: SelectedFurnitureContext[]
} {
  if (!home) return { names: [], items: [] }
  const scale = HOMESPEC_COORDINATE_CONTRACT.sh3dScaleFactor
  const selected = home.getSelectedItems?.() ?? []
  const allFurniture = home.getFurniture?.() ?? []
  const furnitureIndex = new Map<unknown, number>()
  allFurniture.forEach((p, idx) => furnitureIndex.set(p, idx))

  const allRooms = new Set<unknown>(home.getRooms?.() ?? [])
  const allWalls = new Set<unknown>(home.getWalls?.() ?? [])

  const names: string[] = []
  const items: SelectedFurnitureContext[] = []

  selected.forEach((raw) => {
    if (allWalls.has(raw)) {
      const w = raw as unknown as SH3DWall
      const wid = w.getProperty?.('aiItemId') || w.getId?.()
      names.push(wid ? `Wall (${wid})` : 'Wall')
      return
    }
    if (allRooms.has(raw)) {
      const r = raw as unknown as SH3DRoom
      names.push(r.getName?.() || 'Room')
      return
    }
    const piece = raw as SH3DFurniture
    const idx = furnitureIndex.get(piece)
    // Skip unknown non-furniture objects (e.g., labels/dimension lines) that lack furniture position APIs
    if (idx === undefined && typeof piece.getX !== 'function' && typeof piece.getCatalogId !== 'function') {
      const label = piece.getName?.()
      if (label) names.push(label)
      return
    }
    const catalogId = resolvePieceCatalogId(piece)
    const id =
      piece.getProperty?.('aiItemId') ||
      piece.getId?.() ||
      (idx !== undefined ? `item_${idx}` : piece.getName?.() || `selected_${items.length + 1}`)
    const name = piece.getName?.() || catalogId || 'Item'
    names.push(name)
    items.push({
      id,
      name,
      catalogId,
      x: round3((piece.getX?.() ?? 0) / scale),
      y: round3((piece.getY?.() ?? 0) / scale),
      elevation: round3((piece.getElevation?.() ?? 0) / scale),
      haEntityId: piece.getProperty?.('haEntityId') ?? piece.properties?.haEntityId ?? null,
    })
  })

  return { names, items }
}

/**
 * Apply a HomePatch immutably to a HomeSpec (for 2D blueprint diff preview & validation).
 */
export function applyHomePatchToSpec(spec: HomeSpec, patch: HomePatch): HomeSpec {
  const next: HomeSpec = {
    ...spec,
    rooms: spec.rooms.map((r) => ({ ...r, points: r.points.map((p) => [p[0], p[1]] as [number, number]) })),
    walls: spec.walls.map((w) => ({ ...w })),
    openings: spec.openings.map((o) => ({ ...o })),
    items: spec.items.map((i) => ({ ...i })),
  }

  const findItemIdx = (idOrName: string): number => {
    const byId = next.items.findIndex((it) => it.id === idOrName)
    return byId !== -1 ? byId : next.items.findIndex((it) => it.name === idOrName)
  }

  for (const op of patch.ops) {
    switch (op.op) {
      case 'add_room':
        next.rooms.push({ ...op.room })
        break
      case 'update_room': {
        const idx = next.rooms.findIndex((r) => r.id === op.id)
        if (idx !== -1) next.rooms[idx] = { ...next.rooms[idx], ...op.room, id: op.id }
        break
      }
      case 'remove_room':
        next.rooms = next.rooms.filter((r) => r.id !== op.id)
        break
      case 'add_wall':
        next.walls.push({ ...op.wall })
        break
      case 'update_wall': {
        const idx = next.walls.findIndex((w) => w.id === op.id)
        if (idx !== -1) next.walls[idx] = { ...next.walls[idx], ...op.wall, id: op.id }
        break
      }
      case 'remove_wall':
        next.walls = next.walls.filter((w) => w.id !== op.id)
        break
      case 'add_opening':
        next.openings.push({ ...op.opening })
        break
      case 'add_item':
        next.items.push({ ...op.item })
        break
      case 'update_item': {
        const idx = findItemIdx(op.id)
        if (idx !== -1) next.items[idx] = { ...next.items[idx], ...op.item, id: next.items[idx].id }
        break
      }
      case 'remove_item': {
        const idx = findItemIdx(op.id)
        if (idx !== -1) next.items.splice(idx, 1)
        break
      }
      case 'bind_ha_entity': {
        const idx = findItemIdx(op.itemId)
        if (idx !== -1) {
          next.items[idx] = {
            ...next.items[idx],
            haEntityId: op.haEntityId,
            controlsEntityId: op.controlsEntityId ?? next.items[idx].controlsEntityId ?? null,
            switchType: op.switchType ?? next.items[idx].switchType ?? null,
          }
        }
        break
      }
    }
  }

  return next
}
