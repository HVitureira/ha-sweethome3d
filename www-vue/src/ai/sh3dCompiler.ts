/**
 * Live SweetHome3D JS Runtime Compiler (`HomeSpec` / `HomePatch` -> Live Canvas).
 *
 * Key Invariants:
 *  1. Always selects active home via `homes[homes.length - 1]` (never hardcoded `[0]`).
 *  2. Converts meters -> SweetHome3D centimeters (`m * 100`) and clockwise `angleDeg` -> radians.
 *  3. Looks up catalog pieces via `piece.getId() || piece.getProperty('catalogId')` (#101..#113!)
 *     and instantiates via `homeController.getFurnitureController().createHomePieceOfFurniture(catalogPiece)`.
 *  4. Computes deterministic `HomeDoorOrWindow` centerline placement and `Math.atan2(y2 - y1, x2 - x1)`
 *     wall-cutout alignment when `wallId` is present.
 *  5. Wraps the entire batch in a single `CompoundEdit` posted to
 *     `homeController.getUndoableEditSupport().postEdit(edit)` so ONE `Ctrl+Z` reverts
 *     the entire AI turn cleanly, and sets `home.setModified(true)`.
 */

import {
  HOMESPEC_COORDINATE_CONTRACT,
  type HomeItemSpec,
  type HomeOpeningSpec,
  type HomePatch,
  type HomeRoomSpec,
  type HomeSpec,
  type HomeWallSpec,
} from './homeSpec'

export interface Sh3dRuntimeEnv {
  application?: SH3DApplication
  Wall?: Window['Wall']
  Room?: Window['Room']
  Level?: Window['Level']
  CompoundEdit?: new () => SH3DCompoundEdit
  AbstractUndoableEdit?: new () => SH3DUndoableEdit
}

export interface CompileResult {
  ok: boolean
  errorCode?: 'SH3D_NOT_READY' | 'COMPILE_FAILED'
  message: string
  addedWalls: number
  addedRooms: number
  addedOpenings: number
  addedItems: number
  updatedItems: number
  removedCount: number
  warnings: string[]
  undo: () => void
}

const SCALE = HOMESPEC_COORDINATE_CONTRACT.sh3dScaleFactor

function getDefaultEnv(): Sh3dRuntimeEnv {
  return {
    application: window.application,
    Wall: window.Wall ?? (globalThis as unknown as Window).Wall,
    Room: window.Room ?? (globalThis as unknown as Window).Room,
    Level: window.Level ?? (globalThis as unknown as Window).Level,
    CompoundEdit:
      window.javax?.swing?.undo?.CompoundEdit ??
      (globalThis as unknown as Window).javax?.swing?.undo?.CompoundEdit,
    AbstractUndoableEdit:
      window.javax?.swing?.undo?.AbstractUndoableEdit ??
      (globalThis as unknown as Window).javax?.swing?.undo?.AbstractUndoableEdit,
  }
}

export function getActiveSh3dHome(app?: SH3DApplication): SH3DHome | null {
  const homes = app?.getHomes?.()
  if (!homes || homes.length === 0) return null
  return homes[homes.length - 1] ?? homes[0] ?? null
}

function buildRuntimeCatalogLookup(app: SH3DApplication): Map<string, SH3DCatalogPiece> {
  const map = new Map<string, SH3DCatalogPiece>()
  const catalog = app.getUserPreferences?.()?.getFurnitureCatalog?.()
  const categories = catalog?.getCategories?.() ?? []
  for (const cat of categories) {
    for (const piece of cat.getFurniture?.() ?? []) {
      const id = (
        piece.getId?.() ||
        piece.getProperty?.('catalogId') ||
        piece.getCatalogId?.() ||
        ''
      ).trim()
      if (id) {
        map.set(id, piece)
      }
    }
  }
  return map
}

function createUndoRecord(
  undoFn: () => void,
  redoFn: () => void,
  label: string,
  AbstractUndoableEditCtor?: new () => SH3DUndoableEdit,
): SH3DUndoableEdit {
  let alive = true
  let undone = false

  // Instantiate real javax.swing.undo.AbstractUndoableEdit when available so
  // instanceof checks and all Swing UndoManager / CompoundEdit methods work natively.
  const base: SH3DUndoableEdit =
    typeof AbstractUndoableEditCtor === 'function' ? new AbstractUndoableEditCtor() : {}

  base.undo = () => {
    if (alive && !undone) {
      undoFn()
      undone = true
    }
  }
  base.redo = () => {
    if (alive && undone) {
      redoFn()
      undone = false
    }
  }
  base.canUndo = () => alive && !undone
  base.canRedo = () => alive && undone
  base.die = () => {
    alive = false
  }
  base.addEdit = () => false
  base.replaceEdit = () => false
  base.isSignificant = () => true
  base.getPresentationName = () => label
  base.getUndoPresentationName = () => `Undo ${label}`
  base.getRedoPresentationName = () => `Redo ${label}`
  return base
}

function postAtomicUndoBatch(
  homeController: SH3DHomeController | null | undefined,
  env: Sh3dRuntimeEnv,
  undoActions: (() => void)[],
  redoActions: (() => void)[],
  label: string,
): () => void {
  const runUndoAll = () => {
    for (let i = undoActions.length - 1; i >= 0; i--) {
      undoActions[i]()
    }
  }
  const runRedoAll = () => {
    for (let i = 0; i < redoActions.length; i++) {
      redoActions[i]()
    }
  }

  const undoSupport = homeController?.getUndoableEditSupport?.()
  if (undoSupport && undoActions.length > 0) {
    const batchEdit = createUndoRecord(runUndoAll, runRedoAll, label, env.AbstractUndoableEdit)
    if (typeof env.CompoundEdit === 'function') {
      const compound = new env.CompoundEdit()
      compound.addEdit(batchEdit)
      compound.end()
      undoSupport.postEdit(compound)
    } else {
      undoSupport.postEdit(batchEdit)
    }
  }

  return runUndoAll
}

function instantiateFurniturePiece(
  catalogPiece: SH3DCatalogPiece,
  homeController: SH3DHomeController | null | undefined,
): SH3DFurniture | null {
  const fc = homeController?.getFurnitureController?.()
  if (fc && typeof fc.createHomePieceOfFurniture === 'function') {
    return fc.createHomePieceOfFurniture(catalogPiece)
  }
  return null
}

function applyItemProperties(piece: SH3DFurniture, spec: HomeItemSpec | HomeOpeningSpec, isOpening: boolean): void {
  if (spec.name && piece.setName) {
    piece.setName(spec.name)
  }
  if (typeof spec.x === 'number' && piece.setX) {
    piece.setX(spec.x * SCALE)
  }
  if (typeof spec.y === 'number' && piece.setY) {
    piece.setY(spec.y * SCALE)
  }
  if (typeof spec.elevation === 'number' && piece.setElevation) {
    piece.setElevation(spec.elevation * SCALE)
  }
  if (typeof spec.angleDeg === 'number' && piece.setAngle) {
    piece.setAngle((spec.angleDeg * Math.PI) / 180)
  }
  if (typeof spec.width === 'number' && spec.width > 0 && piece.setWidth) {
    piece.setWidth(spec.width * SCALE)
  }
  if (typeof spec.depth === 'number' && spec.depth > 0 && piece.setDepth) {
    piece.setDepth(spec.depth * SCALE)
  }
  if (typeof spec.height === 'number' && spec.height > 0 && piece.setHeight) {
    piece.setHeight(spec.height * SCALE)
  }
  if (isOpening && piece.setBoundToWall) {
    piece.setBoundToWall(true)
  }

  if (spec.id && piece.setProperty) {
    piece.setProperty('aiItemId', spec.id)
  }
  // Persist catalogId property for HA devices (#101..#113) + HA entity bindings
  if (spec.catalogId.startsWith('ha_') && piece.setProperty) {
    piece.setProperty('catalogId', spec.catalogId)
  }
  if (!isOpening) {
    const item = spec as HomeItemSpec
    if (item.haEntityId && piece.setProperty) {
      piece.setProperty('haEntityId', item.haEntityId)
    }
    if (item.illuminanceEntityId && piece.setProperty) {
      piece.setProperty('illuminanceEntityId', item.illuminanceEntityId)
    }
    if (item.batteryEntityId && piece.setProperty) {
      piece.setProperty('batteryEntityId', item.batteryEntityId)
    }
    if (item.controlsEntityId && piece.setProperty) {
      piece.setProperty('controlsEntityId', item.controlsEntityId)
    }
    if (item.switchType && piece.setProperty) {
      piece.setProperty('switchType', item.switchType)
    }
    if (item.displaySuffix && piece.setProperty) {
      piece.setProperty('displaySuffix', item.displaySuffix)
    }
  }
}

function joinTouchingWalls(wallEntries: { spec: HomeWallSpec; obj: SH3DWall }[], tolCm = 15): void {
  const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by)
  for (let i = 0; i < wallEntries.length; i++) {
    const a = wallEntries[i]
    const ax1 = a.spec.x1 * SCALE
    const ay1 = a.spec.y1 * SCALE
    const ax2 = a.spec.x2 * SCALE
    const ay2 = a.spec.y2 * SCALE
    let startJoined = false
    let endJoined = false

    for (let j = 0; j < wallEntries.length; j++) {
      if (i === j) continue
      const b = wallEntries[j]
      const bx1 = b.spec.x1 * SCALE
      const by1 = b.spec.y1 * SCALE
      const bx2 = b.spec.x2 * SCALE
      const by2 = b.spec.y2 * SCALE

      if (!startJoined && (dist(ax1, ay1, bx1, by1) <= tolCm || dist(ax1, ay1, bx2, by2) <= tolCm)) {
        a.obj.setWallAtStart?.(b.obj)
        startJoined = true
      }
      if (!endJoined && (dist(ax2, ay2, bx1, by1) <= tolCm || dist(ax2, ay2, bx2, by2) <= tolCm)) {
        a.obj.setWallAtEnd?.(b.obj)
        endJoined = true
      }
      if (startJoined && endJoined) break
    }
  }
}

function resolveOpeningPlacement(
  opening: HomeOpeningSpec,
  wallsById: Map<string, HomeWallSpec>,
): HomeOpeningSpec {
  const hostWall = opening.wallId ? wallsById.get(opening.wallId) : undefined
  if (!hostWall) return opening
  const dx = hostWall.x2 - hostWall.x1
  const dy = hostWall.y2 - hostWall.y1
  const len = Math.hypot(dx, dy)
  if (len < 1e-4) return opening
  const t = typeof opening.offset === 'number' ? Math.max(0.05, Math.min(0.95, opening.offset)) : 0.5
  return {
    ...opening,
    x: hostWall.x1 + dx * t,
    y: hostWall.y1 + dy * t,
    angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
  }
}

/**
 * Compile a full validated HomeSpec into the active SweetHome3D home canvas
 * wrapped in a single atomic CompoundEdit (`Ctrl+Z` reverts entire generation).
 */
export function compileHomeSpecToSh3d(
  spec: HomeSpec,
  options: { replaceExisting?: boolean; env?: Sh3dRuntimeEnv } = {},
): CompileResult {
  const env = options.env ?? getDefaultEnv()
  const app = env.application
  const home = getActiveSh3dHome(app)
  if (!app || !home || !env.Wall || !env.Room) {
    return {
      ok: false,
      errorCode: 'SH3D_NOT_READY',
      message: 'SweetHome3D runtime is not ready yet.',
      addedWalls: 0,
      addedRooms: 0,
      addedOpenings: 0,
      addedItems: 0,
      updatedItems: 0,
      removedCount: 0,
      warnings: [],
      undo: () => {},
    }
  }

  const homeController = app.getHomeController?.(home)
  const catalogMap = buildRuntimeCatalogLookup(app)
  const undoActions: (() => void)[] = []
  const redoActions: (() => void)[] = []
  const warnings: string[] = []
  let removedCount = 0

  // Optionally clear previous objects when replacing an existing floor plan (all undoable)
  if (options.replaceExisting) {
    const prevFurniture = [...(home.getFurniture?.() ?? [])]
    const prevRooms = [...(home.getRooms?.() ?? [])]
    const prevWalls = [...(home.getWalls?.() ?? [])]

    for (const p of prevFurniture) {
      home.deletePieceOfFurniture?.(p)
      removedCount++
      undoActions.push(() => home.addPieceOfFurniture?.(p))
      redoActions.push(() => home.deletePieceOfFurniture?.(p))
    }
    for (const r of prevRooms) {
      home.deleteRoom?.(r)
      removedCount++
      undoActions.push(() => home.addRoom?.(r))
      redoActions.push(() => home.deleteRoom?.(r))
    }
    for (const w of prevWalls) {
      home.deleteWall?.(w)
      removedCount++
      undoActions.push(() => home.addWall?.(w))
      redoActions.push(() => home.deleteWall?.(w))
    }
  }

  const defaultWallHeightM = spec.wallHeight ?? HOMESPEC_COORDINATE_CONTRACT.defaultWallHeightM
  const createdWalls: { spec: HomeWallSpec; obj: SH3DWall }[] = []
  const wallsById = new Map<string, HomeWallSpec>()

  for (const wSpec of spec.walls) {
    wallsById.set(wSpec.id, wSpec)
    const thicknessCm = (wSpec.thickness ?? HOMESPEC_COORDINATE_CONTRACT.defaultWallThicknessM) * SCALE
    const heightCm = (wSpec.height ?? defaultWallHeightM) * SCALE
    const wall = new env.Wall(
      wSpec.x1 * SCALE,
      wSpec.y1 * SCALE,
      wSpec.x2 * SCALE,
      wSpec.y2 * SCALE,
      thicknessCm,
      heightCm,
    )
    wall.setHeight?.(heightCm)
    wall.setProperty?.('aiItemId', wSpec.id)
    home.addWall?.(wall)
    createdWalls.push({ spec: wSpec, obj: wall })
    undoActions.push(() => home.deleteWall?.(wall))
    redoActions.push(() => home.addWall?.(wall))
  }
  joinTouchingWalls(createdWalls)

  let addedRooms = 0
  for (const rSpec of spec.rooms) {
    const ptsCm = rSpec.points.map(([x, y]) => [x * SCALE, y * SCALE])
    const room = new env.Room(ptsCm)
    room.setName?.(rSpec.name)
    room.setProperty?.('aiItemId', rSpec.id)
    home.addRoom?.(room)
    addedRooms++
    undoActions.push(() => home.deleteRoom?.(room))
    redoActions.push(() => home.addRoom?.(room))
  }

  let addedOpenings = 0
  for (const oRaw of spec.openings) {
    const oSpec = resolveOpeningPlacement(oRaw, wallsById)
    const catPiece = catalogMap.get(oSpec.catalogId)
    if (!catPiece) {
      warnings.push(`Catalog piece '${oSpec.catalogId}' not found in live SH3D catalog; skipped opening '${oSpec.id}'.`)
      continue
    }
    const piece = instantiateFurniturePiece(catPiece, homeController)
    if (!piece) {
      warnings.push(`Could not instantiate opening '${oSpec.catalogId}'.`)
      continue
    }
    applyItemProperties(piece, oSpec, true)
    home.addPieceOfFurniture?.(piece)
    addedOpenings++
    undoActions.push(() => home.deletePieceOfFurniture?.(piece))
    redoActions.push(() => home.addPieceOfFurniture?.(piece))
  }

  let addedItems = 0
  for (const iSpec of spec.items) {
    const catPiece = catalogMap.get(iSpec.catalogId)
    if (!catPiece) {
      warnings.push(`Catalog piece '${iSpec.catalogId}' not found in live SH3D catalog; skipped item '${iSpec.name ?? iSpec.id}'.`)
      continue
    }
    const piece = instantiateFurniturePiece(catPiece, homeController)
    if (!piece) {
      warnings.push(`Could not instantiate item '${iSpec.catalogId}'.`)
      continue
    }
    applyItemProperties(piece, iSpec, false)
    home.addPieceOfFurniture?.(piece)
    addedItems++
    undoActions.push(() => home.deletePieceOfFurniture?.(piece))
    redoActions.push(() => home.addPieceOfFurniture?.(piece))
  }

  const prevModified = Boolean(home.isModified?.())
  home.setModified?.(true)
  undoActions.push(() => home.setModified?.(prevModified))
  redoActions.push(() => home.setModified?.(true))

  const undo = postAtomicUndoBatch(homeController, env, undoActions, redoActions, `AI Generate: ${spec.name}`)

  return {
    ok: true,
    message: `Applied ${createdWalls.length} walls, ${addedRooms} rooms, ${addedOpenings} openings, and ${addedItems} items.`,
    addedWalls: createdWalls.length,
    addedRooms,
    addedOpenings,
    addedItems,
    updatedItems: 0,
    removedCount,
    warnings,
    undo,
  }
}

/**
 * Compile an incremental HomePatch directly onto the active SweetHome3D home canvas
 * inside a single atomic CompoundEdit (`Ctrl+Z` reverts entire patch turn).
 */
export function compileHomePatchToSh3d(
  patch: HomePatch,
  currentSpec: HomeSpec,
  env: Sh3dRuntimeEnv = getDefaultEnv(),
): CompileResult {
  const app = env.application
  const home = getActiveSh3dHome(app)
  if (!app || !home || !env.Wall || !env.Room) {
    return {
      ok: false,
      errorCode: 'SH3D_NOT_READY',
      message: 'SweetHome3D runtime is not ready yet.',
      addedWalls: 0,
      addedRooms: 0,
      addedOpenings: 0,
      addedItems: 0,
      updatedItems: 0,
      removedCount: 0,
      warnings: [],
      undo: () => {},
    }
  }

  const homeController = app.getHomeController?.(home)
  const catalogMap = buildRuntimeCatalogLookup(app)
  const undoActions: (() => void)[] = []
  const redoActions: (() => void)[] = []
  const warnings: string[] = []
  const wallsById = new Map(currentSpec.walls.map((w) => [w.id, w]))

  let addedWalls = 0
  let addedRooms = 0
  let addedOpenings = 0
  let addedItems = 0
  let updatedItems = 0
  let removedCount = 0

  const findLivePiece = (id: string): SH3DFurniture | undefined => {
    const pieces = home.getFurniture?.() ?? []
    return (
      pieces.find((p) => p.getProperty?.('aiItemId') === id) ??
      pieces.find((p) => p.getId?.() === id) ??
      pieces.find((p) => p.getName?.() === id)
    )
  }

  const findLiveWall = (id: string): SH3DWall | undefined => {
    const walls = home.getWalls?.() ?? []
    return (
      walls.find((w) => w.getProperty?.('aiItemId') === id) ??
      walls.find((w) => w.getId?.() === id)
    )
  }

  const findLiveRoom = (id: string): SH3DRoom | undefined => {
    const rooms = home.getRooms?.() ?? []
    return (
      rooms.find((r) => r.getProperty?.('aiItemId') === id) ??
      rooms.find((r) => r.getId?.() === id) ??
      rooms.find((r) => r.getName?.() === id)
    )
  }

  for (const op of patch.ops) {
    switch (op.op) {
      case 'add_wall': {
        const wSpec = op.wall
        wallsById.set(wSpec.id, wSpec)
        const thicknessCm = (wSpec.thickness ?? HOMESPEC_COORDINATE_CONTRACT.defaultWallThicknessM) * SCALE
        const heightCm = (wSpec.height ?? currentSpec.wallHeight ?? 2.5) * SCALE
        const wall = new env.Wall(
          wSpec.x1 * SCALE,
          wSpec.y1 * SCALE,
          wSpec.x2 * SCALE,
          wSpec.y2 * SCALE,
          thicknessCm,
          heightCm,
        )
        wall.setHeight?.(heightCm)
        wall.setProperty?.('aiItemId', wSpec.id)
        home.addWall?.(wall)
        // Join with any existing walls touching this wall's endpoints
        const allWalls = (home.getWalls?.() ?? []).map((w) => ({
          spec: {
            id: w.getProperty?.('aiItemId') || w.getId?.() || '',
            x1: (w.getXStart?.() ?? 0) / SCALE,
            y1: (w.getYStart?.() ?? 0) / SCALE,
            x2: (w.getXEnd?.() ?? 0) / SCALE,
            y2: (w.getYEnd?.() ?? 0) / SCALE,
          },
          obj: w,
        }))
        joinTouchingWalls(allWalls)
        addedWalls++
        undoActions.push(() => home.deleteWall?.(wall))
        redoActions.push(() => home.addWall?.(wall))
        break
      }

      case 'update_wall': {
        const wall = findLiveWall(op.id)
        if (wall) {
          const prev = {
            x1: wall.getXStart?.(),
            y1: wall.getYStart?.(),
            x2: wall.getXEnd?.(),
            y2: wall.getYEnd?.(),
            thickness: wall.getThickness?.(),
            height: wall.getHeight?.(),
          }
          const applyNew = () => {
            if (typeof op.wall.x1 === 'number') wall.setXStart?.(op.wall.x1 * SCALE)
            if (typeof op.wall.y1 === 'number') wall.setYStart?.(op.wall.y1 * SCALE)
            if (typeof op.wall.x2 === 'number') wall.setXEnd?.(op.wall.x2 * SCALE)
            if (typeof op.wall.y2 === 'number') wall.setYEnd?.(op.wall.y2 * SCALE)
            if (typeof op.wall.thickness === 'number') wall.setThickness?.(op.wall.thickness * SCALE)
            if (typeof op.wall.height === 'number') wall.setHeight?.(op.wall.height * SCALE)
          }
          applyNew()
          updatedItems++
          undoActions.push(() => {
            if (prev.x1 !== undefined) wall.setXStart?.(prev.x1)
            if (prev.y1 !== undefined) wall.setYStart?.(prev.y1)
            if (prev.x2 !== undefined) wall.setXEnd?.(prev.x2)
            if (prev.y2 !== undefined) wall.setYEnd?.(prev.y2)
            if (prev.thickness !== undefined) wall.setThickness?.(prev.thickness)
            if (typeof prev.height === 'number') wall.setHeight?.(prev.height)
          })
          redoActions.push(applyNew)
        }
        break
      }

      case 'remove_wall': {
        const wall = findLiveWall(op.id)
        if (wall) {
          home.deleteWall?.(wall)
          removedCount++
          undoActions.push(() => home.addWall?.(wall))
          redoActions.push(() => home.deleteWall?.(wall))
        }
        break
      }

      case 'add_room': {
        const rSpec: HomeRoomSpec = op.room
        const room = new env.Room(rSpec.points.map(([x, y]) => [x * SCALE, y * SCALE]))
        room.setName?.(rSpec.name)
        room.setProperty?.('aiItemId', rSpec.id)
        home.addRoom?.(room)
        addedRooms++
        undoActions.push(() => home.deleteRoom?.(room))
        redoActions.push(() => home.addRoom?.(room))
        break
      }

      case 'update_room': {
        const room = findLiveRoom(op.id)
        if (room && (op.room.name || (op.room.points && op.room.points.length >= 3))) {
          const prevName = room.getName?.() ?? ''
          const prevPts = room.getPoints?.()?.map((pt) => [...pt]) ?? null
          const nextName = op.room.name
          const nextPts = op.room.points?.length && op.room.points.length >= 3
            ? op.room.points.map(([x, y]) => [x * SCALE, y * SCALE])
            : null
          const applyNew = () => {
            if (nextName) room.setName?.(nextName)
            if (nextPts) room.setPoints?.(nextPts)
          }
          applyNew()
          updatedItems++
          undoActions.push(() => {
            if (nextName) room.setName?.(prevName)
            if (nextPts && prevPts) room.setPoints?.(prevPts)
          })
          redoActions.push(applyNew)
        }
        break
      }

      case 'remove_room': {
        const room = findLiveRoom(op.id)
        if (room) {
          home.deleteRoom?.(room)
          removedCount++
          undoActions.push(() => home.addRoom?.(room))
          redoActions.push(() => home.deleteRoom?.(room))
        }
        break
      }

      case 'add_opening': {
        const oSpec = resolveOpeningPlacement(op.opening, wallsById)
        const catPiece = catalogMap.get(oSpec.catalogId)
        if (!catPiece) {
          warnings.push(`Unknown opening catalogId '${oSpec.catalogId}'.`)
          break
        }
        const piece = instantiateFurniturePiece(catPiece, homeController)
        if (piece) {
          applyItemProperties(piece, oSpec, true)
          home.addPieceOfFurniture?.(piece)
          addedOpenings++
          undoActions.push(() => home.deletePieceOfFurniture?.(piece))
          redoActions.push(() => home.addPieceOfFurniture?.(piece))
        }
        break
      }

      case 'add_item': {
        const catPiece = catalogMap.get(op.item.catalogId)
        if (!catPiece) {
          warnings.push(`Unknown catalogId '${op.item.catalogId}'.`)
          break
        }
        const piece = instantiateFurniturePiece(catPiece, homeController)
        if (piece) {
          applyItemProperties(piece, op.item, false)
          home.addPieceOfFurniture?.(piece)
          addedItems++
          undoActions.push(() => home.deletePieceOfFurniture?.(piece))
          redoActions.push(() => home.addPieceOfFurniture?.(piece))
        }
        break
      }

      case 'update_item': {
        const piece = findLivePiece(op.id)
        if (piece) {
          const prev = {
            name: piece.getName?.(),
            x: piece.getX?.(),
            y: piece.getY?.(),
            elev: piece.getElevation?.(),
            angle: piece.getAngle?.(),
            width: piece.getWidth?.(),
            depth: piece.getDepth?.(),
            height: piece.getHeight?.(),
            haEntityId: piece.getProperty?.('haEntityId') ?? null,
            illuminanceEntityId: piece.getProperty?.('illuminanceEntityId') ?? null,
            batteryEntityId: piece.getProperty?.('batteryEntityId') ?? null,
            controlsEntityId: piece.getProperty?.('controlsEntityId') ?? null,
            switchType: piece.getProperty?.('switchType') ?? null,
          }
          const applyNew = () => {
            if (typeof op.item.name === 'string') piece.setName?.(op.item.name)
            if (typeof op.item.x === 'number') piece.setX?.(op.item.x * SCALE)
            if (typeof op.item.y === 'number') piece.setY?.(op.item.y * SCALE)
            if (typeof op.item.elevation === 'number') piece.setElevation?.(op.item.elevation * SCALE)
            if (typeof op.item.angleDeg === 'number') piece.setAngle?.((op.item.angleDeg * Math.PI) / 180)
            if (typeof op.item.width === 'number' && op.item.width > 0) piece.setWidth?.(op.item.width * SCALE)
            if (typeof op.item.depth === 'number' && op.item.depth > 0) piece.setDepth?.(op.item.depth * SCALE)
            if (typeof op.item.height === 'number' && op.item.height > 0) piece.setHeight?.(op.item.height * SCALE)
            if (op.item.haEntityId !== undefined) piece.setProperty?.('haEntityId', op.item.haEntityId)
            if (op.item.illuminanceEntityId !== undefined) piece.setProperty?.('illuminanceEntityId', op.item.illuminanceEntityId)
            if (op.item.batteryEntityId !== undefined) piece.setProperty?.('batteryEntityId', op.item.batteryEntityId)
            if (op.item.controlsEntityId !== undefined) piece.setProperty?.('controlsEntityId', op.item.controlsEntityId)
            if (op.item.switchType !== undefined) piece.setProperty?.('switchType', op.item.switchType)
          }
          applyNew()
          updatedItems++
          undoActions.push(() => {
            if (prev.name !== undefined) piece.setName?.(prev.name)
            if (prev.x !== undefined) piece.setX?.(prev.x)
            if (prev.y !== undefined) piece.setY?.(prev.y)
            if (prev.elev !== undefined) piece.setElevation?.(prev.elev)
            if (prev.angle !== undefined) piece.setAngle?.(prev.angle)
            if (prev.width !== undefined) piece.setWidth?.(prev.width)
            if (prev.depth !== undefined) piece.setDepth?.(prev.depth)
            if (prev.height !== undefined) piece.setHeight?.(prev.height)
            if (op.item.haEntityId !== undefined) piece.setProperty?.('haEntityId', prev.haEntityId)
            if (op.item.illuminanceEntityId !== undefined) piece.setProperty?.('illuminanceEntityId', prev.illuminanceEntityId)
            if (op.item.batteryEntityId !== undefined) piece.setProperty?.('batteryEntityId', prev.batteryEntityId)
            if (op.item.controlsEntityId !== undefined) piece.setProperty?.('controlsEntityId', prev.controlsEntityId)
            if (op.item.switchType !== undefined) piece.setProperty?.('switchType', prev.switchType)
          })
          redoActions.push(applyNew)
        }
        break
      }

      case 'remove_item': {
        const piece = findLivePiece(op.id)
        if (piece) {
          home.deletePieceOfFurniture?.(piece)
          removedCount++
          undoActions.push(() => home.addPieceOfFurniture?.(piece))
          redoActions.push(() => home.deletePieceOfFurniture?.(piece))
        }
        break
      }

      case 'bind_ha_entity': {
        const piece = findLivePiece(op.itemId)
        if (piece && piece.setProperty) {
          const prevEntity = piece.getProperty?.('haEntityId') ?? null
          const prevControls = piece.getProperty?.('controlsEntityId') ?? null
          const prevSwitchType = piece.getProperty?.('switchType') ?? null
          const applyBind = () => {
            piece.setProperty?.('haEntityId', op.haEntityId)
            if (op.controlsEntityId !== undefined) piece.setProperty?.('controlsEntityId', op.controlsEntityId)
            if (op.switchType !== undefined) piece.setProperty?.('switchType', op.switchType)
          }
          applyBind()
          updatedItems++
          undoActions.push(() => {
            piece.setProperty?.('haEntityId', prevEntity)
            piece.setProperty?.('controlsEntityId', prevControls)
            piece.setProperty?.('switchType', prevSwitchType)
          })
          redoActions.push(applyBind)
        }
        break
      }
    }
  }

  const prevModified = Boolean(home.isModified?.())
  home.setModified?.(true)
  undoActions.push(() => home.setModified?.(prevModified))
  redoActions.push(() => home.setModified?.(true))

  const undo = postAtomicUndoBatch(homeController, env, undoActions, redoActions, patch.summary || 'AI Co-Edit Patch')

  return {
    ok: true,
    message: patch.summary || `Applied ${patch.ops.length} patch operation(s).`,
    addedWalls,
    addedRooms,
    addedOpenings,
    addedItems,
    updatedItems,
    removedCount,
    warnings,
    undo,
  }
}
