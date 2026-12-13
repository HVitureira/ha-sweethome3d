<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  computeBlueprintBounds,
  computeRoomLabelPosition,
  extractDiffIds,
  resolveOpeningCoords,
} from '@/ai/blueprintSvg'
import type { HomePatch, HomeSpec } from '@/ai/homeSpec'

const props = defineProps<{
  spec: HomeSpec
  patch?: HomePatch | null
  height?: string
}>()

const zoom = ref(1)
const panX = ref(0)
const panY = ref(0)
const dragging = ref(false)
let dragStartX = 0
let dragStartY = 0
let startPanX = 0
let startPanY = 0

const bounds = computed(() => computeBlueprintBounds(props.spec, 0.9))
const diff = computed(() => extractDiffIds(props.patch))
const resolvedOpenings = computed(() =>
  props.spec.openings
    .map((o) => {
      const pos = resolveOpeningCoords(o, props.spec.walls)
      return pos ? { ...o, rx: pos.x, ry: pos.y, rAngle: pos.angleDeg } : null
    })
    .filter((x): x is NonNullable<typeof x> => x !== null),
)

const activeViewBox = computed(() => {
  const b = bounds.value
  const w = b.width / zoom.value
  const h = b.height / zoom.value
  const cx = b.minX + b.width / 2 - panX.value
  const cy = b.minY + b.height / 2 - panY.value
  return `${(cx - w / 2).toFixed(3)} ${(cy - h / 2).toFixed(3)} ${w.toFixed(3)} ${h.toFixed(3)}`
})

function zoomIn() {
  zoom.value = Math.min(4, Math.round((zoom.value * 1.25) * 100) / 100)
}

function zoomOut() {
  zoom.value = Math.max(0.5, Math.round((zoom.value / 1.25) * 100) / 100)
}

function resetView() {
  zoom.value = 1
  panX.value = 0
  panY.value = 0
}

function onPointerDown(e: PointerEvent) {
  dragging.value = true
  dragStartX = e.clientX
  dragStartY = e.clientY
  startPanX = panX.value
  startPanY = panY.value
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  const scale = bounds.value.width / (360 * zoom.value)
  panX.value = startPanX + (e.clientX - dragStartX) * scale
  panY.value = startPanY + (e.clientY - dragStartY) * scale
}

function onPointerUp() {
  dragging.value = false
}

const renderRooms = computed(() =>
  props.spec.rooms
    .filter((r) => r.points.length >= 3)
    .map((r) => {
      const [lx, ly] = computeRoomLabelPosition(r.points, props.spec.items, r.name)
      return {
        ...r,
        pointsAttr: r.points.map(([x, y]) => `${x},${y}`).join(' '),
        labelX: lx,
        labelY: ly,
      }
    }),
)

function deviceColor(catalogId: string): string {
  if (catalogId.startsWith('ha_light_')) return '#f5c542'
  if (catalogId.startsWith('ha_sensor_')) return '#38bdf8'
  if (catalogId.startsWith('ha_switch_')) return '#2dd4bf'
  if (catalogId.startsWith('ha_climate_')) return '#fb7185'
  return '#94a3b8'
}
</script>

<template>
  <div class="bp-wrap">
    <div class="bp-toolbar">
      <span class="bp-stats ai-tabular">
        {{ spec.rooms.length }} room(s) · {{ spec.walls.length }} wall(s) · {{ spec.openings.length }} opening(s) · {{ spec.items.length }} item(s)
      </span>
      <div class="bp-btns">
        <button type="button" @click="zoomOut" title="Zoom out">−</button>
        <button type="button" @click="resetView" title="Reset view">1:1</button>
        <button type="button" @click="zoomIn" title="Zoom in">+</button>
      </div>
    </div>

    <div
      class="bp-canvas"
      :style="{ height: height ?? '280px' }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onPointerUp"
    >
      <svg :viewBox="activeViewBox" width="100%" height="100%" class="bp-svg">
        <defs>
          <pattern id="bp-grid-1m" width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M 1 0 L 0 0 0 1" fill="none" stroke="#1e293b" stroke-width="0.03" />
          </pattern>
        </defs>

        <rect
          :x="bounds.minX - 20"
          :y="bounds.minY - 20"
          :width="bounds.width + 40"
          :height="bounds.height + 40"
          fill="url(#bp-grid-1m)"
        />

        <!-- Rooms -->
        <g v-for="room in renderRooms" :key="room.id">
          <polygon
            :points="room.pointsAttr"
            :fill="diff.addedIds.has(room.id) ? 'rgba(34,197,94,0.22)' : diff.modifiedIds.has(room.id) ? 'rgba(245,158,11,0.2)' : 'rgba(59,130,246,0.13)'"
            :stroke="diff.addedIds.has(room.id) ? '#22c55e' : diff.modifiedIds.has(room.id) ? '#f59e0b' : '#334155'"
            stroke-width="0.04"
          />
          <text
            :x="room.labelX"
            :y="room.labelY"
            fill="#cbd5e1"
            font-size="0.26"
            font-family="system-ui, sans-serif"
            text-anchor="start"
            dominant-baseline="hanging"
          >
            {{ room.name }}
          </text>
        </g>

        <!-- Walls -->
        <line
          v-for="w in spec.walls"
          :key="w.id"
          :x1="w.x1"
          :y1="w.y1"
          :x2="w.x2"
          :y2="w.y2"
          :stroke="diff.addedIds.has(w.id) ? '#4ade80' : diff.modifiedIds.has(w.id) ? '#fbbf24' : '#e2e8f0'"
          :stroke-width="Math.max(0.08, w.thickness ?? 0.12)"
          stroke-linecap="square"
        />

        <!-- Doors & Windows -->
        <g
          v-for="o in resolvedOpenings"
          :key="o.id"
          :transform="`translate(${o.rx},${o.ry}) rotate(${o.rAngle})`"
        >
          <rect
            :x="-((o.width ?? 0.9) / 2)"
            y="-0.09"
            :width="o.width ?? 0.9"
            height="0.18"
            rx="0.02"
            :fill="diff.addedIds.has(o.id) ? '#4ade80' : o.catalogId.toLowerCase().includes('window') ? '#60a5fa' : '#f59e0b'"
          />
        </g>

        <!-- Furniture & HA Smart Devices -->
        <g v-for="it in spec.items" :key="it.id" :transform="`translate(${it.x},${it.y})`">
          <template v-if="it.catalogId.startsWith('ha_')">
            <circle
              r="0.19"
              :fill="deviceColor(it.catalogId)"
              :stroke="diff.addedIds.has(it.id) ? '#4ade80' : diff.modifiedIds.has(it.id) ? '#fbbf24' : '#0f172a'"
              stroke-width="0.05"
            />
            <text
              y="0.36"
              fill="#f1f5f9"
              font-size="0.17"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              {{ it.name || it.catalogId }}
            </text>
          </template>
          <template v-else>
            <g :transform="`rotate(${it.angleDeg ?? 0})`">
              <rect
                :x="-Math.max(0.35, it.width ?? 0.8) / 2"
                :y="-Math.max(0.35, it.depth ?? 0.6) / 2"
                :width="Math.max(0.35, it.width ?? 0.8)"
                :height="Math.max(0.35, it.depth ?? 0.6)"
                rx="0.05"
                fill="rgba(148,163,184,0.34)"
                :stroke="diff.addedIds.has(it.id) ? '#4ade80' : diff.modifiedIds.has(it.id) ? '#fbbf24' : '#64748b'"
                stroke-width="0.04"
              />
            </g>
          </template>
        </g>
      </svg>
    </div>

    <div class="bp-legend">
      <span><i style="background:#f5c542" /> Lights</span>
      <span><i style="background:#38bdf8" /> Sensors</span>
      <span><i style="background:#2dd4bf" /> Switches</span>
      <span><i style="background:#fb7185" /> Climate</span>
      <span><i style="background:#60a5fa" /> Windows</span>
      <span><i style="background:#f59e0b" /> Doors</span>
    </div>
  </div>
</template>

<style scoped>
.bp-wrap {
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-md);
  overflow: hidden;
  background: var(--ai-bg-canvas);
}

.bp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: var(--ai-bg-panel);
  border-bottom: 1px solid var(--ai-border-subtle);
  font-family: var(--ai-font-sans);
}

.bp-stats {
  font-size: 12px;
  color: var(--ai-ink-muted);
}

.bp-btns {
  display: flex;
  gap: 4px;
}

.bp-btns button {
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border-strong);
  color: var(--ai-ink);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
}

.bp-btns button:hover {
  background: var(--ai-bg-hover);
}

.bp-btns button:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 1px;
}

.bp-canvas {
  width: 100%;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.bp-canvas:active {
  cursor: grabbing;
}

.bp-svg {
  display: block;
}

.bp-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 7px 10px;
  background: var(--ai-bg-surface);
  border-top: 1px solid var(--ai-border-subtle);
  font-size: 11px;
  color: var(--ai-ink-muted);
  font-family: var(--ai-font-sans);
}

.bp-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.bp-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
</style>
