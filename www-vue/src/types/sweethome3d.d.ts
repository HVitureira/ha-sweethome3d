interface SH3DCategory {
  getName?(): string
  getFurniture?(): SH3DCatalogPiece[]
}

interface SH3DAdditionalPropertyEntry {
  getKey?(): string
  getValue?(): string
}

interface SH3DAdditionalProperties {
  entries?: SH3DAdditionalPropertyEntry[]
}

interface SH3DCatalogPiece {
  getId?(): string | null
  getCatalogId?(): string | null
  getName?(): string
  getWidth?(): number
  getDepth?(): number
  getHeight?(): number
  getElevation?(): number
  isDoorOrWindow?(): boolean
  getCategory?(): SH3DCategory | null
  getProperty?(key: string): string | null
  getCreator?(): string | null
}

interface SH3DFurnitureCatalog {
  getCategories?(): SH3DCategory[]
}

interface SH3DUserPreferences {
  getFurnitureCatalog?(): SH3DFurnitureCatalog | null
  getNewWallHeight?(): number
  getNewWallThickness?(): number
}

interface SH3DLevel {
  getId?(): string
  getName?(): string
  getElevation?(): number
  getFloorThickness?(): number
  getHeight?(): number
}

interface SH3DWall {
  getId?(): string
  getXStart?(): number
  getYStart?(): number
  getXEnd?(): number
  getYEnd?(): number
  getThickness?(): number
  getHeight?(): number | null
  getLevel?(): SH3DLevel | null
  setHeight?(h: number): void
  setThickness?(t: number): void
  setXStart?(x: number): void
  setYStart?(y: number): void
  setXEnd?(x: number): void
  setYEnd?(y: number): void
  setLevel?(level: SH3DLevel | null): void
  setWallAtStart?(wall: SH3DWall | null): void
  setWallAtEnd?(wall: SH3DWall | null): void
  getProperty?(key: string): string | null
  setProperty?(key: string, value: string | null): void
}

interface SH3DRoom {
  getId?(): string
  getName?(): string | null
  setName?(name: string): void
  getPoints?(): number[][]
  setPoints?(points: number[][]): void
  getLevel?(): SH3DLevel | null
  setLevel?(level: SH3DLevel | null): void
  getProperty?(key: string): string | null
  setProperty?(key: string, value: string | null): void
}

interface SH3DFurniture {
  getId?(): string
  getCatalogId?(): string
  getName?(): string
  setName?(name: string): void
  getX?(): number
  setX?(x: number): void
  getY?(): number
  setY?(y: number): void
  getElevation?(): number
  setElevation?(e: number): void
  getAngle?(): number
  setAngle?(rad: number): void
  getWidth?(): number
  setWidth?(w: number): void
  getDepth?(): number
  setDepth?(d: number): void
  getHeight?(): number
  setHeight?(h: number): void
  isDoorOrWindow?(): boolean
  setBoundToWall?(bound: boolean): void
  getLevel?(): SH3DLevel | null
  setLevel?(level: SH3DLevel | null): void
  getProperty?(key: string): string | null
  setProperty?(key: string, value: string | null): void
  getPropertyNames?(): string[]
  getCategory?(): SH3DCategory | null
  getAdditionalProperties?(): SH3DAdditionalProperties | null
  getCatalogPieceOfFurniture?(): SH3DCatalogPiece | null
  getFurniture?(): SH3DFurniture[]
  creator?: string
  properties?: Record<string, string>
}

interface SH3DUndoableEdit {
  undo?(): void
  redo?(): void
  canUndo?(): boolean
  canRedo?(): boolean
  die?(): void
  addEdit?(edit: SH3DUndoableEdit): boolean
  replaceEdit?(edit: SH3DUndoableEdit): boolean
  isSignificant?(): boolean
  getPresentationName?(): string
  getUndoPresentationName?(): string
  getRedoPresentationName?(): string
}

interface SH3DCompoundEdit extends SH3DUndoableEdit {
  addEdit(edit: SH3DUndoableEdit): boolean
  end(): void
}

interface SH3DUndoableEditSupport {
  postEdit(edit: SH3DUndoableEdit): void
}

interface SH3DFurnitureController {
  createHomePieceOfFurniture(piece: SH3DCatalogPiece): SH3DFurniture
}

interface SH3DHomeController {
  getFurnitureController?(): SH3DFurnitureController | null
  getUndoableEditSupport?(): SH3DUndoableEditSupport | null
  save?(onSaved?: () => void): void
}

interface SH3DHome {
  getName?(): string | null
  isModified?(): boolean
  setModified?(modified: boolean): void
  getWallHeight?(): number
  getSelectedItems(): SH3DFurniture[]
  getWalls?(): SH3DWall[]
  getRooms?(): SH3DRoom[]
  getFurniture?(): SH3DFurniture[]
  getLevels?(): SH3DLevel[]
  addWall?(wall: SH3DWall): void
  deleteWall?(wall: SH3DWall): void
  addRoom?(room: SH3DRoom): void
  deleteRoom?(room: SH3DRoom): void
  addPieceOfFurniture?(piece: SH3DFurniture): void
  deletePieceOfFurniture?(piece: SH3DFurniture): void
  addLevel?(level: SH3DLevel): void
}

interface SH3DApplication {
  getHomes(): SH3DHome[]
  getHomeController?(home: SH3DHome): SH3DHomeController | null
  getUserPreferences?(): SH3DUserPreferences | null
  configuration?: {
    defaultHomeName?: string
  }
}

interface Window {
  application: SH3DApplication
  homeComponent3D?: unknown
  Wall?: new (
    xStart: number,
    yStart: number,
    xEnd: number,
    yEnd: number,
    thickness: number,
    height?: number,
  ) => SH3DWall
  Room?: new (points: number[][]) => SH3DRoom
  Level?: new (
    name: string,
    elevation: number,
    floorThickness: number,
    height: number,
  ) => SH3DLevel
  javax?: {
    swing?: {
      undo?: {
        CompoundEdit?: new () => SH3DCompoundEdit
        AbstractUndoableEdit?: new () => SH3DUndoableEdit
      }
    }
  }
}
