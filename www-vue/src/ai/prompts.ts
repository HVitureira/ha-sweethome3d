/**
 * System & User Prompt Builders for HomeSpec Generation, HomePatch Co-Editing,
 * and 2-Stage Multimodal Floor Plan Extraction.
 */

import type { CatalogIndex } from './catalogIndex'
import type { HaTopology } from './haMatcher'
import type { HomeSpec } from './homeSpec'
import type { LlmMessage } from './llmService'

const COORDINATE_RULES = `COORDINATE CONTRACT (STRICT):
- All coordinates & dimensions are in METERS (e.g., 4.5, not 450).
- Origin (0, 0) is top-left (North-West). +x goes East (right), +y goes South (down).
- angleDeg is clockwise degrees (0 = facing South, 90 = West, 180 = North, 270 = East).
- Adjacent rooms MUST share exact wall coordinates so walls join cleanly.
- Every room polygon must have >= 3 clockwise [x, y] points matching its enclosing walls.
- Doors & windows go in "openings" with wallId referencing a wall id + offset in [0.1..0.9].
- Only use catalogId values from the provided CATALOG.
- Only bind haEntityId values from the provided HOME ASSISTANT ENTITIES list; never invent entity IDs.`

export function formatTopologyForPrompt(topology: HaTopology | null | undefined, maxEntities = 200): string {
  if (!topology || !topology.ok) {
    return 'HOME ASSISTANT TOPOLOGY: Unavailable (author geometry and furniture only; leave haEntityId null).'
  }
  const areasStr = topology.areas.map((a) => `${a.area_id}("${a.name}")`).join(', ')
  const entities = topology.entities.slice(0, maxEntities)
  const entityLines = entities.map(
    (e) => `${e.entity_id} | ${e.name} | area=${e.area_id ?? 'none'} | class=${e.device_class ?? e.domain}`,
  )
  const truncatedNote =
    topology.entities.length > maxEntities
      ? `\n(Showing first ${maxEntities} of ${topology.entities.length} entities; use search_entities/list_areas tools to inspect more.)`
      : ''
  return `HOME ASSISTANT AREAS: ${areasStr || 'none'}\nHOME ASSISTANT ENTITIES:\n${entityLines.join('\n')}${truncatedNote}`
}

const HOMESPEC_JSON_EXAMPLE = `REQUIRED JSON SHAPE (use these exact field names):
{
  "version": 1,
  "name": "My Home",
  "wallHeight": 2.5,
  "rooms": [
    { "id": "room_living", "name": "Living Room", "points": [[0, 0], [5, 0], [5, 4], [0, 4]], "haAreaId": null }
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
    { "id": "item_1", "catalogId": "eTeks#sofa", "name": "Sofa", "x": 2.5, "y": 1.0, "elevation": 0, "angleDeg": 0, "haEntityId": null },
    { "id": "item_2", "catalogId": "ha_light_ceiling", "name": "Living Room Ceiling", "x": 2.5, "y": 2.0, "elevation": 2.4, "angleDeg": 0, "haEntityId": null }
  ]
}`

const HOMEPATCH_JSON_EXAMPLE = `REQUIRED JSON SHAPE (always nest item/wall/room/opening inside the op):
{
  "summary": "Added motion sensor near living room entrance",
  "ops": [
    {
      "op": "add_item",
      "item": { "id": "item_motion_1", "catalogId": "ha_sensor_motion", "name": "Entrance Motion Sensor", "x": 0.4, "y": 2.0, "elevation": 2.2, "angleDeg": 90, "haEntityId": null }
    }
  ]
}`

export function buildHomeSpecMessages(params: {
  userPrompt: string
  catalog: CatalogIndex
  topology?: HaTopology | null
  selectedAreaIds?: string[]
}): LlmMessage[] {
  let filteredTopology = params.topology
  if (filteredTopology && params.selectedAreaIds && params.selectedAreaIds.length > 0) {
    const allowed = new Set(params.selectedAreaIds)
    filteredTopology = {
      ...filteredTopology,
      areas: filteredTopology.areas.filter((a) => allowed.has(a.area_id)),
      entities: filteredTopology.entities.filter((e) => !e.area_id || allowed.has(e.area_id)),
    }
  }

  const system = [
    'You are an expert smart-home architect for HASweetHome3D.',
    'Generate a clean, realistic, watertight floor plan as a single raw JSON object conforming to HomeSpec.',
    COORDINATE_RULES,
    HOMESPEC_JSON_EXAMPLE,
    params.catalog.toCompactPromptTable(),
    formatTopologyForPrompt(filteredTopology),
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
  selectedItemNames: string[]
  catalog: CatalogIndex
  topology?: HaTopology | null
}): LlmMessage[] {
  const selectionCtx =
    params.selectedItemNames.length > 0
      ? `CURRENTLY SELECTED ITEMS: ${params.selectedItemNames.join(', ')}`
      : 'CURRENTLY SELECTED ITEMS: none'

  const system = [
    'You are an interactive smart-home co-editor for HASweetHome3D.',
    'Respond with a minimal JSON HomePatch `{ "summary": "...", "ops": [...] }` modifying ONLY what the user asked for.',
    'Valid ops: add_room, update_room, remove_room, add_wall, update_wall, remove_wall, add_opening, add_item, update_item, remove_item, bind_ha_entity.',
    COORDINATE_RULES,
    HOMEPATCH_JSON_EXAMPLE,
    params.catalog.toCompactPromptTable(),
    formatTopologyForPrompt(params.topology),
    'Return ONLY valid JSON.',
  ].join('\n\n')

  const user = [
    `CURRENT HOME SPEC (meters):\n${JSON.stringify(params.currentSpec)}`,
    selectionCtx,
    `USER REQUEST: ${params.userInstruction.trim()}`,
  ].join('\n\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}
