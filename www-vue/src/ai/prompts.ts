/**
 * System & User Prompt Builders for HomeSpec Generation, HomePatch Co-Editing,
 * and 2-Stage Multimodal Floor Plan Extraction.
 */

import type { CatalogIndex } from './catalogIndex'
import { groupTopologyDevices, type HaTopology, type MappedSmartDevice } from './haMatcher'
import type { HomeSpec } from './homeSpec'
import type { LlmMessage } from './llmService'

export interface FormatTopologyOptions {
  maxDevices?: number
  boundEntityIds?: Set<string> | null
  toolsEnabled?: boolean
}

export interface SelectedItemContext {
  id: string
  name: string
  catalogId: string
  x: number
  y: number
  elevation: number
  haEntityId?: string | null
}

export interface CoEditorTurnSummary {
  role: 'user' | 'assistant'
  text: string
  opTargets?: string[]
}

const COORDINATE_RULES = `COORDINATE & MOUNTING CONTRACT (STRICT):
- All coordinates & dimensions are in METERS (e.g., 4.5, not 450). Default wallHeight is 2.5 m.
- Origin (0, 0) is top-left (North-West). +x goes East (right), +y goes South (down).
- Bottom-origin elevation: every item spans [elevation, elevation + height] and MUST satisfy elevation + height <= wallHeight.
  * Ceiling lights: ha_light_bulb at wallHeight - 0.25 (2.25 m for 2.5 m ceiling), ha_light_ceiling at wallHeight - 0.10 (2.40 m).
  * Floor furniture: elevation = 0.
- Wall-mounted devices (AC, sensors, wall switches, plugs): place ~0.10-0.15 m INSIDE the interior wall face and orient inward into the room:
  * North wall (y = minY) -> angleDeg: 0 (facing South)
  * East wall (x = maxX) -> angleDeg: 90 (facing West)
  * South wall (y = maxY) -> angleDeg: 180 (facing North)
  * West wall (x = minX) -> angleDeg: 270 (facing East)
- Adjacent rooms MUST share exact wall coordinates so walls join cleanly.
- Every room polygon must have >= 3 clockwise [x, y] points matching its enclosing walls.
- Doors & windows go in "openings" with wallId referencing a wall id + offset in [0.1..0.9].
- Only use catalogId values from the provided SMART HOME DEVICES, OPENINGS, and FURNITURE sections.
- Only bind haEntityId (and sibling illuminanceEntityId / batteryEntityId / controlsEntityId) from the provided HOME ASSISTANT TOPOLOGY; never invent entity IDs.`

export function formatTopologyForPrompt(
  topology: HaTopology | null | undefined,
  maxOrOpts: number | FormatTopologyOptions = 120,
): string {
  if (!topology || !topology.ok) {
    return 'HOME ASSISTANT TOPOLOGY: Unavailable (author geometry and furniture only; leave haEntityId null).'
  }

  const opts: FormatTopologyOptions =
    typeof maxOrOpts === 'number' ? { maxDevices: maxOrOpts } : maxOrOpts
  const maxDevices = opts.maxDevices ?? 120
  const boundSet = opts.boundEntityIds ?? null
  const toolsEnabled = Boolean(opts.toolsEnabled)

  const areaNameById = new Map<string, string>()
  for (const a of topology.areas) {
    areaNameById.set(a.area_id, a.name)
  }
  const areasStr = topology.areas.map((a) => `${a.area_id}("${a.name}")`).join(', ')

  const grouped = groupTopologyDevices(topology)
  const shown = grouped.slice(0, maxDevices)

  const byArea = new Map<string, MappedSmartDevice[]>()
  for (const dev of shown) {
    const key = dev.areaId ?? '__unassigned__'
    const list = byArea.get(key) ?? []
    list.push(dev)
    byArea.set(key, list)
  }

  const lines: string[] = [`HOME ASSISTANT AREAS: ${areasStr || 'none'}`]
  if (shown.length === 0) {
    lines.push('HOME ASSISTANT SMART DEVICES: none detected (leave haEntityId null).')
  } else {
    lines.push('HOME ASSISTANT SMART DEVICES (grouped by physical unit & area; use exact entity IDs):')
    const orderedAreaKeys = [
      ...topology.areas.map((a) => a.area_id).filter((id) => byArea.has(id)),
      ...Array.from(byArea.keys()).filter((k) => k !== '__unassigned__' && !areaNameById.has(k)),
      ...(byArea.has('__unassigned__') ? ['__unassigned__'] : []),
    ]
    for (const areaKey of orderedAreaKeys) {
      const list = byArea.get(areaKey) ?? []
      if (list.length === 0) continue
      const header =
        areaKey === '__unassigned__'
          ? '[Unassigned Area]'
          : `[Area: ${areaKey} ("${areaNameById.get(areaKey) ?? list[0]?.areaName ?? areaKey}")]`
      lines.push(header)
      for (const dev of list) {
        const isBound =
          boundSet !== null &&
          (boundSet.has(dev.primaryEntityId) || dev.siblingEntityIds.some((sid) => boundSet.has(sid)))
        const tag = boundSet !== null ? (isBound ? '[BOUND] ' : '[UNBOUND] ') : ''
        const extras: string[] = []
        if (dev.illuminanceEntityId) extras.push(`illuminanceEntityId=${dev.illuminanceEntityId}`)
        if (dev.batteryEntityId) extras.push(`batteryEntityId=${dev.batteryEntityId}`)
        if (dev.switchType) extras.push(`switchType=${dev.switchType}`)
        const extraStr = extras.length > 0 ? ` | ${extras.join(', ')}` : ''
        lines.push(`  - ${tag}${dev.name} -> catalogId=${dev.catalogId}, haEntityId=${dev.primaryEntityId}${extraStr}`)
      }
    }
  }

  if (grouped.length > maxDevices) {
    lines.push(
      toolsEnabled
        ? `(Showing first ${maxDevices} of ${grouped.length} smart devices; use search_entities/list_areas/inspect_room tools to inspect more.)`
        : `(Showing first ${maxDevices} of ${grouped.length} smart devices.)`,
    )
  } else if (toolsEnabled && topology.entities.length > 250) {
    lines.push('(Large HA installation: search_entities, list_areas, search_catalog, and inspect_room tools are enabled.)')
  }

  return lines.join('\n')
}

export const HOMESPEC_JSON_EXAMPLE = `REQUIRED JSON SHAPE (use these exact field names):
{
  "version": 1,
  "name": "My Home",
  "wallHeight": 2.5,
  "rooms": [
    { "id": "room_living", "name": "Living Room", "points": [[0, 0], [5, 0], [5, 4], [0, 4]], "haAreaId": "living_room" }
  ],
  "walls": [
    { "id": "wall_n", "x1": 0, "y1": 0, "x2": 5, "y2": 0, "thickness": 0.12 },
    { "id": "wall_e", "x1": 5, "y1": 0, "x2": 5, "y2": 4, "thickness": 0.12 },
    { "id": "wall_s", "x1": 5, "y1": 4, "x2": 0, "y2": 4, "thickness": 0.12 },
    { "id": "wall_w", "x1": 0, "y1": 4, "x2": 0, "y2": 0, "thickness": 0.12 }
  ],
  "openings": [
    { "id": "door_1", "wallId": "wall_e", "catalogId": "eTeks#door", "offset": 0.5 }
  ],
  "items": [
    { "id": "item_sofa", "catalogId": "eTeks#sofa", "name": "Sofa", "x": 2.5, "y": 1.0, "elevation": 0, "angleDeg": 0, "haEntityId": null },
    { "id": "item_ceiling_1", "catalogId": "ha_light_ceiling", "name": "Living Room Ceiling", "x": 2.5, "y": 2.0, "elevation": 2.4, "angleDeg": 0, "haEntityId": null },
    { "id": "item_ac_1", "catalogId": "ha_climate_ac", "name": "Living Room AC", "x": 2.5, "y": 0.15, "elevation": 2.1, "angleDeg": 0, "haEntityId": null }
  ]
}`

const HOMEPATCH_JSON_EXAMPLE = `REQUIRED JSON SHAPE (always nest item/wall/room/opening inside the op):
{
  "summary": "Added motion sensor on West wall facing East",
  "ops": [
    {
      "op": "add_item",
      "item": { "id": "item_motion_1", "catalogId": "ha_sensor_motion", "name": "Entrance Motion Sensor", "x": 0.15, "y": 2.0, "elevation": 2.2, "angleDeg": 270, "haEntityId": null }
    }
  ]
}`

export function filterTopologyBySelectedAreas(
  topology: HaTopology | null | undefined,
  selectedAreaIds?: string[],
): HaTopology | null | undefined {
  if (!topology || !selectedAreaIds || selectedAreaIds.length === 0) {
    return topology
  }
  const allowed = new Set(selectedAreaIds)
  const matchedAreas = topology.areas.filter((a) => allowed.has(a.area_id))
  const isStrictSubset = topology.areas.length > 0 && matchedAreas.length < topology.areas.length
  return {
    ...topology,
    areas: matchedAreas,
    devices: topology.devices.filter((d) =>
      isStrictSubset ? Boolean(d.area_id && allowed.has(d.area_id)) : !d.area_id || allowed.has(d.area_id),
    ),
    entities: topology.entities.filter((e) =>
      isStrictSubset ? Boolean(e.area_id && allowed.has(e.area_id)) : !e.area_id || allowed.has(e.area_id),
    ),
  }
}

function buildCompactHomeSummary(spec: HomeSpec): string {
  const wallHeight = spec.wallHeight ?? 2.5
  const lines: string[] = [`HOME SUMMARY: name="${spec.name}", wallHeight=${wallHeight}m, rooms=${spec.rooms.length}, walls=${spec.walls.length}, openings=${spec.openings.length}, items=${spec.items.length}`]

  if (spec.rooms.length > 0) {
    lines.push('ROOMS (id | name | bounds [minX..maxX, minY..maxY] | centroid):')
    for (const r of spec.rooms) {
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const [px, py] of r.points) {
        if (px < minX) minX = px
        if (px > maxX) maxX = px
        if (py < minY) minY = py
        if (py > maxY) maxY = py
      }
      if (Number.isFinite(minX)) {
        const cx = Math.round(((minX + maxX) / 2) * 100) / 100
        const cy = Math.round(((minY + maxY) / 2) * 100) / 100
        lines.push(`  - ${r.id} ("${r.name}"): x=[${minX}..${maxX}], y=[${minY}..${maxY}], center=(${cx}, ${cy})`)
      } else {
        lines.push(`  - ${r.id} ("${r.name}")`)
      }
    }
  }

  const bound = spec.items
    .filter((i) => i.haEntityId)
    .map((i) => `${i.id}(${i.catalogId})=${i.haEntityId}`)
  lines.push(`BOUND HA ENTITIES IN HOME: ${bound.length > 0 ? bound.join(', ') : 'none'}`)
  return lines.join('\n')
}

export function buildHomeSpecMessages(params: {
  userPrompt: string
  catalog: CatalogIndex
  topology?: HaTopology | null
  selectedAreaIds?: string[]
  toolsEnabled?: boolean
}): LlmMessage[] {
  const filteredTopology = filterTopologyBySelectedAreas(params.topology, params.selectedAreaIds)

  const system = [
    'You are an expert smart-home architect for HASweetHome3D.',
    'Generate a clean, realistic, watertight floor plan as a single raw JSON object conforming to HomeSpec.',
    COORDINATE_RULES,
    HOMESPEC_JSON_EXAMPLE,
    params.catalog.toCompactPromptTable(),
    formatTopologyForPrompt(filteredTopology, { toolsEnabled: params.toolsEnabled }),
    'Return ONLY valid JSON (no markdown fences, no commentary).',
  ].join('\n\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: params.userPrompt.trim() },
  ]
}

export function buildHomePatchMessages(params: {
  userInstruction: string
  currentSpec: HomeSpec
  selectedItemNames?: string[]
  selectedItems?: SelectedItemContext[]
  recentTurns?: CoEditorTurnSummary[]
  catalog: CatalogIndex
  topology?: HaTopology | null
  toolsEnabled?: boolean
}): LlmMessage[] {
  let selectionCtx = 'CURRENTLY SELECTED ITEMS: none'
  if (params.selectedItems && params.selectedItems.length > 0) {
    const selLines = params.selectedItems.map(
      (s) =>
        `  - id=${s.id} | name="${s.name}" | catalogId=${s.catalogId} | pos=(${s.x}, ${s.y}, elev=${s.elevation}m) | haEntityId=${s.haEntityId ?? 'null'}`,
    )
    selectionCtx = `CURRENTLY SELECTED ITEMS (use exact id in update_item/remove_item/bind_ha_entity):\n${selLines.join('\n')}`
  } else if (params.selectedItemNames && params.selectedItemNames.length > 0) {
    selectionCtx = `CURRENTLY SELECTED ITEMS: ${params.selectedItemNames.join(', ')}`
  }

  const boundEntityIds = new Set<string>()
  for (const item of params.currentSpec.items) {
    if (item.haEntityId) boundEntityIds.add(item.haEntityId)
    if (item.illuminanceEntityId) boundEntityIds.add(item.illuminanceEntityId)
    if (item.batteryEntityId) boundEntityIds.add(item.batteryEntityId)
    if (item.controlsEntityId) boundEntityIds.add(item.controlsEntityId)
  }

  const system = [
    'You are an interactive smart-home co-editor for HASweetHome3D.',
    'Respond with a minimal JSON HomePatch `{ "summary": "...", "ops": [...] }` modifying ONLY what the user asked for.',
    'Valid ops: add_room, update_room, remove_room, add_wall, update_wall, remove_wall, add_opening, add_item, update_item, remove_item, bind_ha_entity.',
    'Prefer binding [UNBOUND] Home Assistant devices when adding new smart devices; avoid duplicating [BOUND] entities unless explicitly requested.',
    COORDINATE_RULES,
    HOMEPATCH_JSON_EXAMPLE,
    params.catalog.toCompactPromptTable(),
    formatTopologyForPrompt(params.topology, {
      boundEntityIds,
      toolsEnabled: params.toolsEnabled,
    }),
    'Return ONLY valid JSON.',
  ].join('\n\n')

  const messages: LlmMessage[] = [{ role: 'system', content: system }]

  // Include last 4 compact turns normalized to strict user/assistant alternation
  // (starts with user, ends with assistant before appending the new user message)
  // so Anthropic Messages API and strict OpenAI-compat servers never reject the transcript.
  const rawHistory = (params.recentTurns ?? []).slice(-4)
  const normalizedHistory: LlmMessage[] = []
  for (const turn of rawHistory) {
    const trimmed = turn.text.trim()
    if (!trimmed) continue
    const content =
      turn.role === 'assistant' && turn.opTargets && turn.opTargets.length > 0
        ? `${trimmed} [ops: ${turn.opTargets.join(', ')}]`
        : trimmed
    if (normalizedHistory.length === 0 && turn.role !== 'user') {
      continue
    }
    const prev = normalizedHistory[normalizedHistory.length - 1]
    if (prev && prev.role === turn.role && typeof prev.content === 'string') {
      prev.content = `${prev.content}\n${content}`
    } else {
      normalizedHistory.push({ role: turn.role, content })
    }
  }
  while (normalizedHistory.length > 0 && normalizedHistory[normalizedHistory.length - 1].role === 'user') {
    normalizedHistory.pop()
  }
  messages.push(...normalizedHistory)

  const user = [
    buildCompactHomeSummary(params.currentSpec),
    `CURRENT HOME SPEC (meters):\n${JSON.stringify(params.currentSpec)}`,
    selectionCtx,
    `USER REQUEST: ${params.userInstruction.trim()}`,
  ].join('\n\n')

  messages.push({ role: 'user', content: user })
  return messages
}
