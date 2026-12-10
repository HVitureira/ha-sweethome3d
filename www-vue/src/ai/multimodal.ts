/**
 * Phase 2 — Multimodal Floor-Plan / Sketch / Room-Photo Import Pipeline.
 *
 * 1. Client-side Canvas Pre-Processor:
 *    Downscales uploaded images to <= 1536 px long edge, JPEG quality 0.82 (~120–350 KB)
 *    to protect Raspberry Pi memory and Nginx 8M body limits.
 *
 * 2. 2-Stage Vision Pipeline:
 *    - Stage 1 (Geometry Only, `architect` vision model):
 *      Sends ONLY the resized image + optional 1-dimension scale anchor (e.g. "Living room width = 4.5 m")
 *      with a compact wall/room/opening prompt to prevent vision+deep-schema truncation.
 *    - Stage 2 (Population & HA Binding):
 *      Deterministically places/binds HA smart devices via `haMatcher.autoPlaceHaDevicesIntoSpec`
 *      and optionally runs a fast `editor` furnishing pass.
 *
 * 3. Mode Distinction:
 *    - `floorplan`: Extracts multi-room walls, rooms, and door/window openings.
 *    - `room_photo`: Single-room furnishing & visible smart devices (informs user that photos
 *      do not establish exact metric wall lengths).
 */

import type { CatalogIndex } from './catalogIndex'
import { mapToAiUiError } from './errors'
import { autoPlaceHaDevicesIntoSpec, type HaTopology } from './haMatcher'
import { HOME_SPEC_JSON_SCHEMA, type HomeSpec } from './homeSpec'
import { AiClientError, type LlmMessage } from './llmService'
import { filterTopologyBySelectedAreas, HOMESPEC_JSON_EXAMPLE } from './prompts'
import { runWithSpecRepairLoop, type StreamRunner } from './repairLoop'

export type MultimodalImageMode = 'floorplan' | 'room_photo'

export interface PreprocessedImage {
  dataUrl: string
  width: number
  height: number
  originalBytes: number
  compressedBytes: number
}

export interface MultimodalStageUpdate {
  stage: 'compressing' | 'vision_geometry' | 'populating_ha' | 'validating' | 'repairing'
  detail?: string
  attempt?: number
}

export const MAX_IMAGE_EDGE_PX = 1536
export const JPEG_QUALITY = 0.82

/**
 * Downscale a File/Blob image in browser Canvas to <= 1536px JPEG q=0.82.
 */
export async function preprocessImageForVision(file: File | Blob): Promise<PreprocessedImage> {
  const originalBytes = file.size
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not decode uploaded image'))
      el.src = objectUrl
    })

    const srcW = img.naturalWidth || img.width
    const srcH = img.naturalHeight || img.height
    const scale = Math.min(1, MAX_IMAGE_EDGE_PX / Math.max(srcW, srcH, 1))
    const width = Math.max(1, Math.round(srcW * scale))
    const height = Math.max(1, Math.round(srcH * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable')
    }
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)

    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY)
    const base64Len = dataUrl.split(',')[1]?.length ?? 0
    const compressedBytes = Math.round((base64Len * 3) / 4)

    return { dataUrl, width, height, originalBytes, compressedBytes }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function formatBytesCompact(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Execute the 2-Stage Vision Pipeline:
 *   Stage 1: Extract clean wall/room/opening geometry from image (+ optional scale anchor).
 *   Stage 2: Deterministically bind & place HA devices into matched rooms.
 */
export async function runTwoStageVisionPipeline(params: {
  imageDataUrl: string
  mode: MultimodalImageMode
  scaleAnchor?: string
  userNotes?: string
  catalog: CatalogIndex
  topology?: HaTopology | null
  selectedAreaIds?: string[]
  visionSupported?: boolean
  sessionId?: string
  signal?: AbortSignal
  onStage?: (update: MultimodalStageUpdate) => void
  onDelta?: (text: string) => void
  streamRunner?: StreamRunner
}): Promise<{ spec: HomeSpec; warnings: string[]; partial: boolean; repairAttempts: number }> {
  if (params.visionSupported === false) {
    throw new AiClientError(
      mapToAiUiError({
        code: 'VISION_UNSUPPORTED',
        detail: 'Active model is flagged as text-only.',
      }),
    )
  }

  const scopedTopology = filterTopologyBySelectedAreas(params.topology, params.selectedAreaIds)

  const scaleHint = params.scaleAnchor?.trim()
    ? `KNOWN SCALE ANCHOR: ${params.scaleAnchor.trim()} (scale all walls proportionally to match this exact measurement).`
    : 'No explicit scale anchor provided — infer realistic standard room dimensions in meters (e.g., doorways ~0.9m, bedrooms ~3.5x3.5m, living room ~4.5x4m).'

  const areaLabelHint =
    scopedTopology?.ok && scopedTopology.areas.length > 0
      ? `PREFERRED ROOM LABELS (match these Home Assistant area names when visible so Stage 2 links devices accurately): ${scopedTopology.areas.map((a) => `${a.name} (haAreaId="${a.area_id}")`).join(', ')}.`
      : ''

  const modePrompt =
    params.mode === 'floorplan'
      ? [
          'STAGE 1 — FLOOR PLAN GEOMETRY EXTRACTION ONLY.',
          'Trace every visible exterior and interior wall, enclosed room polygon, and door/window opening from the uploaded floor plan or hand-drawn sketch.',
          'Return a HomeSpec JSON with accurate walls, rooms, and openings (using eTeks#frontDoor, eTeks#door, eTeks#window85x163, eTeks#doubleWindow126x163). Keep "items" empty or include only major built-in furniture; smart devices will be placed in Stage 2.',
          scaleHint,
          areaLabelHint,
        ]
          .filter(Boolean)
          .join('\n')
      : [
          'STAGE 1 — SINGLE ROOM PHOTO FURNISHING.',
          'The uploaded image is a room photograph (not a metric architectural plan). Estimate a plausible single rectangular room enclosing the visible space and place matching catalog furniture + visible smart devices.',
          'Keep elevation + height <= wallHeight (ha_light_bulb at 2.25m, ha_light_ceiling at 2.40m). Orient wall-mounted devices inward (North=0, East=90, South=180, West=270).',
          scaleHint,
          areaLabelHint,
        ]
          .filter(Boolean)
          .join('\n')

  const extraNotes = params.userNotes?.trim() ? `\nUSER NOTES: ${params.userNotes.trim()}` : ''
  const messages: LlmMessage[] = [
    {
      role: 'system',
      content: [
        'You are a computer-vision architectural draftsman for HASweetHome3D.',
        'Coordinate contract: meters, origin (0,0) top-left, +x East, +y South, clockwise angleDeg (North wall -> 0, East -> 90, South -> 180, West -> 270). Bottom-origin elevation: elevation + height <= wallHeight.',
        modePrompt,
        params.mode === 'floorplan'
          ? HOMESPEC_JSON_EXAMPLE
          : params.catalog.toCompactPromptTable({ includeOpenings: false }),
        'Return ONLY raw valid HomeSpec JSON.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: `Analyze this ${params.mode === 'floorplan' ? 'floor plan / sketch' : 'room photo'} and output canonical HomeSpec JSON.${extraNotes}` },
        { type: 'image_url', image_url: { url: params.imageDataUrl } },
      ],
    },
  ]

  params.onStage?.({ stage: 'vision_geometry', detail: 'Analyzing floor plan geometry (Stage 1/2)…' })

  const validHaEntityIds =
    scopedTopology?.ok ? new Set(scopedTopology.entities.map((e) => e.entity_id)) : null

  const stage1 = await runWithSpecRepairLoop({
    initialMessages: messages,
    responseSchema: HOME_SPEC_JSON_SCHEMA,
    validateOpts: { catalog: params.catalog, validHaEntityIds },
    role: 'architect',
    sessionId: params.sessionId,
    signal: params.signal,
    streamRunner: params.streamRunner,
    onDelta: params.onDelta,
    onStage: (s, attempt) => {
      if (s === 'validating') params.onStage?.({ stage: 'validating' })
      if (s === 'repairing') params.onStage?.({ stage: 'repairing', attempt })
    },
  })

  const warnings = [...stage1.warnings]
  if (params.mode === 'room_photo') {
    warnings.unshift(
      'Room photos do not establish exact metric wall lengths — review and adjust room dimensions in the 2D editor if needed.',
    )
  }

  // Stage 2: Deterministic HA device population & area binding
  const spec: HomeSpec = {
    ...stage1.data,
    items: [...stage1.data.items],
  }
  if (scopedTopology?.ok && scopedTopology.entities.length > 0) {
    params.onStage?.({ stage: 'populating_ha', detail: 'Linking Home Assistant devices (Stage 2/2)…' })
    const placedHa = autoPlaceHaDevicesIntoSpec(spec, scopedTopology, {
      skipUnassigned: params.mode === 'room_photo',
    })
    spec.items.push(...placedHa)
  }

  return {
    spec,
    warnings,
    partial: stage1.partial,
    repairAttempts: stage1.repairAttempts,
  }
}
