/**
 * 113-item SweetHome3D + Home Assistant Smart Device Catalog Indexer.
 *
 * CRITICAL INVARIANT:
 * In DefaultFurnitureCatalog.json, standard eTeks furniture (#1..#100) uses
 * `id#N`, whereas HA smart devices (#101..#113) use `catalogId#N` (with `id#N`
 * absent). In runtime SweetHome3D JS, those pieces expose `getProperty('catalogId')`
 * when `getId()` is null/empty. Always resolve via `id#N || catalogId#N` and
 * `piece.getId() || piece.getProperty('catalogId')`.
 */

export interface CatalogEntry {
  index: number
  catalogId: string
  name: string
  category: string
  widthM: number
  depthM: number
  heightM: number
  elevationM: number
  doorOrWindow: boolean
  isSmartDevice: boolean
  creator?: string
}

export interface CompactPromptTableOptions {
  includeOpenings?: boolean
  includeDecorativeFurniture?: boolean
}

export interface CatalogIndex {
  entries: CatalogEntry[]
  byId: Map<string, CatalogEntry>
  resolveId(rawIdOrAlias: string): string | null
  get(catalogId: string): CatalogEntry | undefined
  toCompactPromptTable(opts?: CompactPromptTableOptions): string
}

const STATIC_ALIASES: Record<string, string> = {
  // Furniture common LLM aliases
  sofa: 'eTeks#sofa',
  couch: 'eTeks#sofa',
  armchair: 'eTeks#armchair',
  bed: 'eTeks#bed140x190',
  double_bed: 'eTeks#bed140x190',
  queen_bed: 'eTeks#bed140x190',
  single_bed: 'eTeks#bed90x190',
  bedside_table: 'eTeks#bedsideTable',
  nightstand: 'eTeks#bedsideTable',
  wardrobe: 'eTeks#wardrobe',
  closet: 'eTeks#wardrobe',
  desk: 'eTeks#desk',
  office_chair: 'eTeks#officeChair',
  chair: 'eTeks#chair',
  dining_table: 'eTeks#table',
  table: 'eTeks#table',
  round_table: 'eTeks#roundTable',
  coffee_table: 'eTeks#coffeeTable',
  bookcase: 'eTeks#bookcase',
  bookshelf: 'eTeks#bookcase',
  tv: 'eTeks#tv',
  television: 'eTeks#tv',
  tv_unit: 'eTeks#tvUnit',
  plant: 'eTeks#plant',
  toilet: 'eTeks#toiletUnit',
  sink: 'eTeks#washbasin',
  washbasin: 'eTeks#washbasin',
  bath: 'eTeks#bath',
  bathtub: 'eTeks#bath',
  shower: 'eTeks#shower',
  fridge: 'eTeks#fridge',
  refrigerator: 'eTeks#fridge',
  oven: 'eTeks#oven',
  stove: 'eTeks#cooker',
  kitchen_sink: 'eTeks#kitchenSink',
  washing_machine: 'eTeks#washingMachine',

  // Doors & windows
  door: 'eTeks#door',
  interior_door: 'eTeks#door',
  open_door: 'eTeks#openDoor',
  front_door: 'eTeks#frontDoor',
  entrance_door: 'eTeks#frontDoor',
  door_frame: 'eTeks#doorFrame',
  garage_door: 'eTeks#garageDoor',
  window: 'eTeks#window85x163',
  small_window: 'eTeks#window85x123',
  double_window: 'eTeks#doubleWindow126x163',
  french_window: 'eTeks#frenchWindow85x200',
  sliding_window: 'eTeks#sliderWindow126x200',

  // All 13 HA smart devices (#101..#113)
  temperature_sensor: 'ha_sensor_temperature',
  temp_sensor: 'ha_sensor_temperature',
  humidity_sensor: 'ha_sensor_humidity',
  temp_humidity_sensor: 'ha_sensor_temp_humidity',
  temperature_humidity_sensor: 'ha_sensor_temp_humidity',
  motion_sensor: 'ha_sensor_motion',
  pir_sensor: 'ha_sensor_motion',
  light_sensor: 'ha_sensor_light',
  illuminance_sensor: 'ha_sensor_light',
  lux_sensor: 'ha_sensor_light',
  motion_light_sensor: 'ha_sensor_motion_light',
  motion_illuminance_sensor: 'ha_sensor_motion_light',
  smart_light: 'ha_light_bulb',
  light_bulb: 'ha_light_bulb',
  smart_bulb: 'ha_light_bulb',
  bulb: 'ha_light_bulb',
  ceiling_light: 'ha_light_ceiling',
  smart_ceiling_light: 'ha_light_ceiling',
  dimmer: 'ha_light_dimmer',
  smart_dimmer: 'ha_light_dimmer',
  smart_plug: 'ha_switch_plug',
  plug: 'ha_switch_plug',
  outlet: 'ha_switch_plug',
  wall_switch: 'ha_switch_regular',
  light_switch: 'ha_switch_regular',
  switch: 'ha_switch_regular',
  regular_switch: 'ha_switch_regular',
  pressure_switch: 'ha_switch_pressure',
  dimmer_switch: 'ha_switch_pressure',
  ac: 'ha_climate_ac',
  air_conditioner: 'ha_climate_ac',
  hvac: 'ha_climate_ac',
  thermostat: 'ha_climate_ac',
  climate: 'ha_climate_ac',
}

function normalizeKey(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9#]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

const SMART_DEVICE_PROMPT_META: Record<string, { zone: string; bindings: string }> = {
  ha_light_bulb: { zone: 'ceiling', bindings: 'haEntityId' },
  ha_light_ceiling: { zone: 'ceiling', bindings: 'haEntityId' },
  ha_light_dimmer: { zone: 'wall-mid', bindings: 'haEntityId' },
  ha_sensor_motion: { zone: 'wall-high', bindings: 'haEntityId,batteryEntityId' },
  ha_sensor_motion_light: { zone: 'wall-high', bindings: 'haEntityId,illuminanceEntityId,batteryEntityId' },
  ha_sensor_temperature: { zone: 'wall-mid', bindings: 'haEntityId' },
  ha_sensor_humidity: { zone: 'wall-mid', bindings: 'haEntityId' },
  ha_sensor_temp_humidity: { zone: 'wall-mid', bindings: 'haEntityId' },
  ha_sensor_light: { zone: 'wall-mid', bindings: 'haEntityId' },
  ha_switch_plug: { zone: 'wall-low', bindings: 'haEntityId' },
  ha_switch_regular: { zone: 'wall-mid', bindings: 'haEntityId,controlsEntityId,switchType' },
  ha_switch_pressure: { zone: 'wall-mid', bindings: 'haEntityId,controlsEntityId,switchType' },
  ha_climate_ac: { zone: 'wall-high', bindings: 'haEntityId' },
}

const INVISIBLE_SH3D_LIGHT_SOURCE_RE = /^eTeks#.*lightsource$/i

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/**
 * Parse raw DefaultFurnitureCatalog.json properties map into CatalogIndex.
 */
export function buildCatalogIndexFromJson(raw: Record<string, string>): CatalogIndex {
  const indexSet = new Set<number>()
  for (const key of Object.keys(raw)) {
    const hash = key.lastIndexOf('#')
    if (hash === -1) continue
    const numStr = key.slice(hash + 1)
    if (/^\d+$/.test(numStr)) {
      indexSet.add(Number(numStr))
    }
  }
  const sortedIndices = Array.from(indexSet).sort((a, b) => a - b)
  const entries: CatalogEntry[] = []

  for (const i of sortedIndices) {
    // Critical: #1..#100 use `id#N`; #101..#113 (HA devices) use `catalogId#N`
    const catalogId = (raw[`id#${i}`] || raw[`catalogId#${i}`] || '').trim()
    if (!catalogId) continue
    const name = (raw[`name#${i}`] || catalogId).trim()
    const category = (raw[`category#${i}`] || 'Miscellaneous').trim()
    const widthCm = Number(raw[`width#${i}`] ?? 50)
    const depthCm = Number(raw[`depth#${i}`] ?? 50)
    const heightCm = Number(raw[`height#${i}`] ?? 50)
    const elevCm = Number(raw[`elevation#${i}`] ?? 0)
    const doorOrWindow = raw[`doorOrWindow#${i}`] === 'true'
    const creator = raw[`creator#${i}`]

    entries.push({
      index: i,
      catalogId,
      name,
      category,
      widthM: round2((Number.isFinite(widthCm) ? widthCm : 50) / 100),
      depthM: round2((Number.isFinite(depthCm) ? depthCm : 50) / 100),
      heightM: round3((Number.isFinite(heightCm) ? heightCm : 50) / 100),
      elevationM: round2((Number.isFinite(elevCm) ? elevCm : 0) / 100),
      doorOrWindow,
      isSmartDevice: catalogId.startsWith('ha_') || creator === 'HA' || category.toLowerCase().includes('smart'),
      creator,
    })
  }

  return createCatalogIndex(entries)
}

/**
 * Build CatalogIndex from a live SweetHome3D runtime FurnitureCatalog.
 */
export function buildCatalogIndexFromRuntime(catalog: SH3DFurnitureCatalog | null | undefined): CatalogIndex {
  const entries: CatalogEntry[] = []
  const categories = catalog?.getCategories?.() ?? []
  let idx = 1
  for (const cat of categories) {
    const catName = cat.getName?.() ?? 'Miscellaneous'
    for (const piece of cat.getFurniture?.() ?? []) {
      const catalogId = (
        piece.getId?.() ||
        piece.getProperty?.('catalogId') ||
        piece.getCatalogId?.() ||
        ''
      ).trim()
      if (!catalogId) continue
      const creator = piece.getCreator?.() ?? undefined
      entries.push({
        index: idx++,
        catalogId,
        name: (piece.getName?.() || catalogId).trim(),
        category: catName,
        widthM: round2((piece.getWidth?.() ?? 50) / 100),
        depthM: round2((piece.getDepth?.() ?? 50) / 100),
        heightM: round3((piece.getHeight?.() ?? 50) / 100),
        elevationM: round2((piece.getElevation?.() ?? 0) / 100),
        doorOrWindow: Boolean(piece.isDoorOrWindow?.()),
        isSmartDevice: catalogId.startsWith('ha_') || creator === 'HA' || catName.toLowerCase().includes('smart'),
        creator,
      })
    }
  }
  return createCatalogIndex(entries)
}

export function createCatalogIndex(entries: CatalogEntry[]): CatalogIndex {
  const byId = new Map<string, CatalogEntry>()
  const byLowerId = new Map<string, string>()
  const byNormName = new Map<string, string>()

  for (const entry of entries) {
    byId.set(entry.catalogId, entry)
    byLowerId.set(entry.catalogId.toLowerCase(), entry.catalogId)
    const stripped = entry.catalogId.replace(/^eTeks#/i, '')
    byLowerId.set(stripped.toLowerCase(), entry.catalogId)
    byNormName.set(normalizeKey(entry.name), entry.catalogId)
  }

  function resolveId(rawIdOrAlias: string): string | null {
    const trimmed = (rawIdOrAlias ?? '').trim()
    if (!trimmed) return null
    if (byId.has(trimmed)) return trimmed

    const lower = trimmed.toLowerCase()
    if (byLowerId.has(lower)) return byLowerId.get(lower)!

    const norm = normalizeKey(trimmed)
    const aliasTarget = STATIC_ALIASES[norm]
    if (aliasTarget && byId.has(aliasTarget)) return aliasTarget
    if (byNormName.has(norm)) return byNormName.get(norm)!

    // Whole-token fallback on entry names (guarded by min length >= 4 so short/hallucinated IDs never false-match)
    if (norm.length >= 4) {
      const normTokens = norm.split('_').filter(Boolean)
      for (const entry of entries) {
        const entryNorm = normalizeKey(entry.name)
        if (entryNorm === norm) {
          return entry.catalogId
        }
        const entryTokens = entryNorm.split('_').filter(Boolean)
        if (
          entryTokens.length > 0 &&
          normTokens.length > 0 &&
          entryTokens.every((t) => normTokens.includes(t)) &&
          entryNorm.length >= 4
        ) {
          return entry.catalogId
        }
      }
    }

    return null
  }

  function toCompactPromptTable(opts?: CompactPromptTableOptions): string {
    const includeOpenings = opts?.includeOpenings !== false
    const includeFurniture = opts?.includeDecorativeFurniture !== false

    const smartDevices = entries.filter((e) => e.isSmartDevice)
    const openings = entries.filter((e) => !e.isSmartDevice && e.doorOrWindow)
    const furniture = entries.filter(
      (e) => !e.isSmartDevice && !e.doorOrWindow && !INVISIBLE_SH3D_LIGHT_SOURCE_RE.test(e.catalogId),
    )

    const lines: string[] = []

    if (smartDevices.length > 0) {
      lines.push('SMART HOME DEVICES (ha_* — exported to Unity 3D & bound to HA; use in "items[]"):')
      for (const e of smartDevices) {
        const meta = SMART_DEVICE_PROMPT_META[e.catalogId] ?? { zone: 'wall-mid', bindings: 'haEntityId' }
        lines.push(
          `- ${e.catalogId} | ${e.name} | ${e.widthM}x${e.depthM}x${e.heightM}m | elev=${e.elevationM}m | zone=${meta.zone} | keys=${meta.bindings}`,
        )
      }
    }

    if (includeOpenings && openings.length > 0) {
      lines.push('')
      lines.push('OPENINGS (use ONLY in "openings[]" with wallId + offset in [0.1..0.9]):')
      const openingsStr = openings
        .map((e) => {
          const elevPart = e.elevationM > 0 ? `@${e.elevationM}` : ''
          return `${e.catalogId}(${e.name},${e.widthM}x${e.depthM}x${e.heightM}${elevPart})`
        })
        .join('; ')
      lines.push(openingsStr)
    }

    if (includeFurniture && furniture.length > 0) {
      lines.push('')
      lines.push('FURNITURE (decorative only in "items[]", elevation=0 unless wall/table-mounted):')
      const byCat = new Map<string, CatalogEntry[]>()
      for (const e of furniture) {
        const arr = byCat.get(e.category) ?? []
        arr.push(e)
        byCat.set(e.category, arr)
      }
      for (const [cat, list] of byCat.entries()) {
        const itemsStr = list
          .map((e) => {
            const elevPart = e.elevationM > 0 ? `@${e.elevationM}` : ''
            return `${e.catalogId}(${e.name},${e.widthM}x${e.depthM}x${e.heightM}${elevPart})`
          })
          .join('; ')
        lines.push(`[${cat}] ${itemsStr}`)
      }
    }

    return lines.join('\n')
  }

  return {
    entries,
    byId,
    resolveId,
    get: (id: string) => byId.get(id),
    toCompactPromptTable,
  }
}

let cachedCatalogPromise: Promise<CatalogIndex> | null = null

/**
 * Load the 113-item catalog (prefers live SH3D runtime FurnitureCatalog if loaded,
 * otherwise fetches `lib/resources/DefaultFurnitureCatalog.json` via relative URL).
 */
export async function loadCatalogIndex(): Promise<CatalogIndex> {
  const runtimeCat = window.application?.getUserPreferences?.()?.getFurnitureCatalog?.()
  if (runtimeCat && (runtimeCat.getCategories?.()?.length ?? 0) > 0) {
    const idx = buildCatalogIndexFromRuntime(runtimeCat)
    if (idx.entries.length > 0) {
      return idx
    }
  }
  if (!cachedCatalogPromise) {
    cachedCatalogPromise = fetch('lib/resources/DefaultFurnitureCatalog.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch catalog: HTTP ${res.status}`)
        return res.json()
      })
      .then((json: Record<string, string>) => buildCatalogIndexFromJson(json))
  }
  return cachedCatalogPromise
}
