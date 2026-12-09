import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { describe, it, expect, vi } from 'vitest'
import { compileHomePatchToSh3d, compileHomeSpecToSh3d, type Sh3dRuntimeEnv } from '../src/ai/sh3dCompiler'
import type { HomeSpec } from '../src/ai/homeSpec'

function createMockSh3dEnv() {
  const walls: any[] = []
  const rooms: any[] = []
  const furniture: any[] = []
  const postedEdits: SH3DUndoableEdit[] = []
  let modified = false

  class MockWall {
    public height?: number
    public wallAtStart: any = null
    public wallAtEnd: any = null
    public props: Record<string, string | null> = {}
    constructor(
      public xStart: number,
      public yStart: number,
      public xEnd: number,
      public yEnd: number,
      public thickness: number,
      height?: number,
    ) {
      this.height = height
    }
    getXStart() { return this.xStart }
    getYStart() { return this.yStart }
    getXEnd() { return this.xEnd }
    getYEnd() { return this.yEnd }
    getThickness() { return this.thickness }
    getHeight() { return this.height ?? null }
    setXStart(v: number) { this.xStart = v }
    setYStart(v: number) { this.yStart = v }
    setXEnd(v: number) { this.xEnd = v }
    setYEnd(v: number) { this.yEnd = v }
    setThickness(v: number) { this.thickness = v }
    setHeight(h: number) { this.height = h }
    setWallAtStart(w: any) { this.wallAtStart = w }
    setWallAtEnd(w: any) { this.wallAtEnd = w }
    getProperty(k: string) { return this.props[k] ?? null }
    setProperty(k: string, v: string | null) { this.props[k] = v }
  }

  class MockRoom {
    public name = ''
    public props: Record<string, string | null> = {}
    constructor(public points: number[][]) {}
    setName(n: string) { this.name = n }
    getName() { return this.name }
    getPoints() { return this.points }
    setPoints(pts: number[][]) { this.points = pts }
    getProperty(k: string) { return this.props[k] ?? null }
    setProperty(k: string, v: string | null) { this.props[k] = v }
  }

  class MockCompoundEdit implements SH3DCompoundEdit {
    public edits: SH3DUndoableEdit[] = []
    public ended = false
    addEdit(e: SH3DUndoableEdit) {
      this.edits.push(e)
      return true
    }
    end() { this.ended = true }
    undo() { this.edits.forEach((e) => e.undo?.()) }
    redo() { this.edits.forEach((e) => e.redo?.()) }
    isSignificant() { return true }
  }

  const makePiece = (catPiece: SH3DCatalogPiece): SH3DFurniture => {
    const props: Record<string, string | null> = {}
    const state = {
      name: catPiece.getName?.() ?? '',
      x: 0,
      y: 0,
      elevation: 0,
      angle: 0,
      boundToWall: false,
    }
    return {
      getId: () => state.name,
      getName: () => state.name,
      setName: (n: string) => { state.name = n },
      getX: () => state.x,
      setX: (v: number) => { state.x = v },
      getY: () => state.y,
      setY: (v: number) => { state.y = v },
      getElevation: () => state.elevation,
      setElevation: (v: number) => { state.elevation = v },
      getAngle: () => state.angle,
      setAngle: (v: number) => { state.angle = v },
      setBoundToWall: (b: boolean) => { state.boundToWall = b },
      getProperty: (k: string) => props[k] ?? null,
      setProperty: (k: string, v: string | null) => { props[k] = v },
      properties: props as Record<string, string>,
    }
  }

  const createHomePieceOfFurniture = vi.fn((catPiece: SH3DCatalogPiece) => makePiece(catPiece))

  const staleHome: SH3DHome = {
    getName: () => 'StaleHome',
    getSelectedItems: () => [],
    addWall: vi.fn(),
  }

  const activeHome: SH3DHome = {
    getName: () => 'ActiveHome',
    isModified: () => modified,
    setModified: (m: boolean) => { modified = m },
    getSelectedItems: () => [],
    getWalls: () => walls,
    getRooms: () => rooms,
    getFurniture: () => furniture,
    addWall: (w) => { walls.push(w) },
    deleteWall: (w) => { const idx = walls.indexOf(w); if (idx !== -1) walls.splice(idx, 1) },
    addRoom: (r) => { rooms.push(r) },
    deleteRoom: (r) => { const idx = rooms.indexOf(r); if (idx !== -1) rooms.splice(idx, 1) },
    addPieceOfFurniture: (p) => { furniture.push(p) },
    deletePieceOfFurniture: (p) => { const idx = furniture.indexOf(p); if (idx !== -1) furniture.splice(idx, 1) },
  }

  const catalogPieces: SH3DCatalogPiece[] = [
    { getId: () => 'eTeks#frontDoor', getName: () => 'Front Door', isDoorOrWindow: () => true },
    {
      getId: () => null, // HA device #101..#113 has null getId(), exposes catalogId via property!
      getProperty: (k) => (k === 'catalogId' ? 'ha_sensor_temperature' : null),
      getName: () => 'Temperature Sensor',
      isDoorOrWindow: () => false,
    },
  ]

  const env: Sh3dRuntimeEnv = {
    Wall: MockWall as unknown as Window['Wall'],
    Room: MockRoom as unknown as Window['Room'],
    CompoundEdit: MockCompoundEdit,
    application: {
      getHomes: () => [staleHome, activeHome], // Must pick activeHome (homes[homes.length - 1])
      getHomeController: () => ({
        getFurnitureController: () => ({ createHomePieceOfFurniture }),
        getUndoableEditSupport: () => ({ postEdit: (e) => postedEdits.push(e) }),
      }),
      getUserPreferences: () => ({
        getFurnitureCatalog: () => ({
          getCategories: () => [{ getName: () => 'All', getFurniture: () => catalogPieces }],
        }),
      }),
    },
  }

  return { env, staleHome, activeHome, walls, rooms, furniture, postedEdits, createHomePieceOfFurniture, isModified: () => modified }
}

describe('sh3dCompiler live SweetHome3D compilation & atomic CompoundEdit undo', () => {
  it('compiles meters->cm into homes[homes.length-1], aligns doors via atan2, binds HA props, and supports 1-step Undo', () => {
    const mock = createMockSh3dEnv()
    const spec: HomeSpec = {
      version: 1,
      name: 'Two Room Test',
      wallHeight: 2.5,
      walls: [
        { id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0, thickness: 0.12, height: 2.5 },
        { id: 'w2', x1: 4, y1: 0, x2: 4, y2: 3, thickness: 0.12, height: 2.5 },
      ],
      rooms: [{ id: 'r1', name: 'Living Room', points: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
      openings: [{ id: 'door_1', catalogId: 'eTeks#frontDoor', wallId: 'w2', offset: 0.5 }],
      items: [
        {
          id: 'temp_1',
          catalogId: 'ha_sensor_temperature',
          name: 'Living Temp',
          x: 1.5,
          y: 0.2,
          elevation: 1.5,
          angleDeg: 90,
          haEntityId: 'sensor.living_temp',
        },
      ],
    }

    const result = compileHomeSpecToSh3d(spec, { env: mock.env })
    expect(result.ok).toBe(true)
    expect(mock.staleHome.addWall).not.toHaveBeenCalled()
    expect(mock.walls.length).toBe(2)
    expect(mock.walls[0].xEnd).toBe(400) // 4m -> 400cm
    expect(mock.walls[0].wallAtEnd).toBe(mock.walls[1]) // walls joined!
    expect(mock.rooms.length).toBe(1)
    expect(mock.rooms[0].name).toBe('Living Room')
    expect(mock.furniture.length).toBe(2)

    // Opening on vertical wall w2 (4,0)->(4,3) at offset 0.5 -> (400cm, 150cm), angle = +PI/2
    const door = mock.furniture[0]
    expect(door.getX?.()).toBe(400)
    expect(door.getY?.()).toBe(150)
    expect(door.getAngle?.()).toBeCloseTo(Math.PI / 2, 4)

    // HA smart sensor resolved via getProperty('catalogId') and bound with haEntityId
    const sensor = mock.furniture[1]
    expect(sensor.getX?.()).toBe(150)
    expect(sensor.getElevation?.()).toBe(150)
    expect(sensor.getProperty?.('catalogId')).toBe('ha_sensor_temperature')
    expect(sensor.getProperty?.('haEntityId')).toBe('sensor.living_temp')

    // Single CompoundEdit posted & modified flag set
    expect(mock.isModified()).toBe(true)
    expect(mock.postedEdits.length).toBe(1)

    // Single Ctrl+Z reverts the entire generation atomically!
    mock.postedEdits[0].undo?.()
    expect(mock.walls.length).toBe(0)
    expect(mock.rooms.length).toBe(0)
    expect(mock.furniture.length).toBe(0)
    expect(mock.isModified()).toBe(false)
  })

  it('applies incremental HomePatch bind_ha_entity with atomic Undo', () => {
    const mock = createMockSh3dEnv()
    const baseSpec: HomeSpec = {
      version: 1,
      name: 'Base',
      walls: [],
      rooms: [],
      openings: [],
      items: [{ id: 'Living Temp', catalogId: 'ha_sensor_temperature', x: 1, y: 1 }],
    }
    compileHomeSpecToSh3d(baseSpec, { env: mock.env })
    expect(mock.furniture[0].getProperty?.('haEntityId')).toBeNull()

    const patchRes = compileHomePatchToSh3d(
      {
        summary: 'Bind sensor',
        ops: [{ op: 'bind_ha_entity', itemId: 'Living Temp', haEntityId: 'sensor.new_temp' }],
      },
      baseSpec,
      mock.env,
    )
    expect(patchRes.ok).toBe(true)
    expect(mock.furniture[0].getProperty?.('haEntityId')).toBe('sensor.new_temp')

    patchRes.undo()
    expect(mock.furniture[0].getProperty?.('haEntityId')).toBeNull()
  })

  it('returns SH3D_NOT_READY gracefully when application is not initialized yet', () => {
    const res = compileHomeSpecToSh3d(
      { version: 1, name: 'Test', walls: [], rooms: [], openings: [], items: [] },
      { env: {} },
    )
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('SH3D_NOT_READY')
  })

  it('integrates with real SweetHome3D swingundo.min.js UndoManager without throwing on presentation names, undo, redo, or discard', () => {
    const swingUndoCode = fs.readFileSync(
      path.resolve(__dirname, '../../sweethome3d/www/lib/swingundo.min.js'),
      'utf-8',
    )
    const sandbox: Record<string, any> = {}
    vm.runInNewContext(swingUndoCode, sandbox)
    const swingUndo = sandbox.javax.swing.undo
    const undoSupport = new swingUndo.UndoableEditSupport()
    const undoManager = new swingUndo.UndoManager()
    undoSupport.addUndoableEditListener(undoManager)

    const mock = createMockSh3dEnv()
    const realUndoEnv: Sh3dRuntimeEnv = {
      ...mock.env,
      CompoundEdit: swingUndo.CompoundEdit,
      AbstractUndoableEdit: swingUndo.AbstractUndoableEdit,
      application: {
        ...mock.env.application!,
        getHomeController: () => ({
          getFurnitureController: () => ({ createHomePieceOfFurniture: mock.createHomePieceOfFurniture }),
          getUndoableEditSupport: () => undoSupport,
        }),
      },
    }

    const spec: HomeSpec = {
      version: 1,
      name: 'Real SwingUndo Home',
      walls: [{ id: 'w1', x1: 0, y1: 0, x2: 4, y2: 0 }],
      rooms: [{ id: 'r1', name: 'Office', points: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
      openings: [],
      items: [
        {
          id: 's1',
          catalogId: 'ha_sensor_temperature',
          x: 1,
          y: 1,
          haEntityId: 'binary_sensor.hall_motion',
          illuminanceEntityId: 'sensor.hall_lux',
          batteryEntityId: 'sensor.hall_bat',
        },
      ],
    }

    const res = compileHomeSpecToSh3d(spec, { env: realUndoEnv })
    expect(res.ok).toBe(true)
    expect(mock.furniture[0].getProperty?.('illuminanceEntityId')).toBe('sensor.hall_lux')
    expect(mock.furniture[0].getProperty?.('batteryEntityId')).toBe('sensor.hall_bat')

    // Real SH3D HomeController calls these immediately after postEdit & on Undo/Redo/Close!
    expect(undoManager.canUndo()).toBe(true)
    expect(undoManager.getUndoPresentationName()).toContain('AI Generate: Real SwingUndo Home')
    undoManager.undo()
    expect(mock.walls.length).toBe(0)
    expect(mock.rooms.length).toBe(0)
    expect(undoManager.canRedo()).toBe(true)
    expect(undoManager.getRedoPresentationName()).toContain('AI Generate: Real SwingUndo Home')
    undoManager.redo()
    expect(mock.walls.length).toBe(1)
    expect(mock.rooms.length).toBe(1)

    // Patch update_wall & update_room by aiItemId and verify undo + discardAllEdits (die())
    const patchRes = compileHomePatchToSh3d(
      {
        summary: 'Extend wall and resize room',
        ops: [
          { op: 'update_wall', id: 'w1', wall: { x2: 6 } },
          { op: 'update_room', id: 'r1', room: { name: 'Studio', points: [[0, 0], [6, 0], [6, 3], [0, 3]] } },
        ],
      },
      spec,
      realUndoEnv,
    )
    expect(patchRes.ok).toBe(true)
    expect(mock.walls[0].xEnd).toBe(600)
    expect(mock.rooms[0].name).toBe('Studio')
    expect(mock.rooms[0].points[1][0]).toBe(600)

    undoManager.undo()
    expect(mock.walls[0].xEnd).toBe(400)
    expect(mock.rooms[0].name).toBe('Office')

    expect(() => undoManager.discardAllEdits()).not.toThrow()
  })
})
