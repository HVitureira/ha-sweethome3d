<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { loadCatalogIndex } from '@/ai/catalogIndex'
import { getEntityFieldHints } from '@/ai/entityFieldHints'
import { mapToAiUiError, type AiRecoveryActionId } from '@/ai/errors'
import { autoPlaceHaDevicesIntoSpec } from '@/ai/haMatcher'
import {
  applyHomePatchToSpec,
  extractHomeSpecFromLiveHome,
  HOME_PATCH_JSON_SCHEMA,
  type HomePatch,
  type HomePatchOp,
  type HomeSpec,
} from '@/ai/homeSpec'
import {
  AiClientError,
  createHomeSnapshot,
  createLabelAnonymizer,
  restoreHomeSnapshot,
  saveLlmConfig,
} from '@/ai/llmService'
import { buildHomePatchMessages, type CoEditorTurnSummary, type SelectedItemContext } from '@/ai/prompts'
import { runWithPatchRepairLoop } from '@/ai/repairLoop'
import { compileHomePatchToSh3d, getActiveSh3dHome } from '@/ai/sh3dCompiler'
import EntitySelector from '@/components/common/EntitySelector.vue'
import { normalizeHomeName, showExportNotification } from '@/composables/useUnityExport'
import { fetchEntities, type HAEntity } from '@/services/haApiService'
import { useAiStore } from '@/stores/aiStore'
import { suggestSiblingMotionEntities } from '@/utils/deviceDetection'
import AiErrorBanner from './AiErrorBanner.vue'
import AiProgressStepper from './AiProgressStepper.vue'
import BlueprintPreview from './BlueprintPreview.vue'

const router = useRouter()
const aiStore = useAiStore()

const draftPrompt = ref('')
const pendingPatch = ref<HomePatch | null>(null)
const pendingBaseSpec = ref<HomeSpec | null>(null)
const showSnapshots = ref(false)
const restoringSnap = ref(false)

const selectedNames = ref<string[]>([])
const selectedContexts = ref<SelectedItemContext[]>([])
let selectionPollId: ReturnType<typeof setInterval> | null = null

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function refreshSelectedNames() {
  const home = getActiveSh3dHome(window.application)
  const items = home?.getSelectedItems?.() ?? []
  selectedNames.value = items
    .map((i) => i.getName?.() || i.getCatalogId?.() || 'Item')
    .filter(Boolean)
  selectedContexts.value = items.map((i, idx) => {
    const piece = i as SH3DFurniture
    const id =
      piece.getProperty?.('aiItemId') ||
      piece.getId?.() ||
      piece.getName?.() ||
      `selected_${idx + 1}`
    const catalogId =
      piece.getCatalogId?.() ||
      piece.getProperty?.('catalogId') ||
      piece.properties?.catalogId ||
      ''
    return {
      id,
      name: piece.getName?.() || catalogId || 'Item',
      catalogId,
      x: round3((piece.getX?.() ?? 0) / 100),
      y: round3((piece.getY?.() ?? 0) / 100),
      elevation: round3((piece.getElevation?.() ?? 0) / 100),
      haEntityId: piece.getProperty?.('haEntityId') ?? piece.properties?.haEntityId ?? null,
    }
  })
}

function stopSelectionPolling() {
  if (selectionPollId !== null) {
    clearInterval(selectionPollId)
    selectionPollId = null
  }
}

const patchedPreviewSpec = computed(() => {
  if (!pendingBaseSpec.value || !pendingPatch.value) return null
  return applyHomePatchToSpec(pendingBaseSpec.value, pendingPatch.value)
})

const fallbackHaEntities = computed<HAEntity[]>(() =>
  (aiStore.topology?.entities ?? []).map((e) => ({
    entity_id: e.entity_id,
    state: e.state ?? '',
    friendly_name: e.name ?? '',
  })),
)

interface PatchBindingTarget {
  key: string
  label: string
  catalogId: string
  op: Extract<HomePatchOp, { op: 'add_item' } | { op: 'bind_ha_entity' }>
}

const patchBindingTargets = computed<PatchBindingTarget[]>(() => {
  if (!pendingPatch.value) return []
  const targets: PatchBindingTarget[] = []
  pendingPatch.value.ops.forEach((op, idx) => {
    if (op.op === 'add_item' && op.item.catalogId.startsWith('ha_')) {
      targets.push({
        key: `add_${idx}_${op.item.id}`,
        label: op.item.name || op.item.catalogId,
        catalogId: op.item.catalogId,
        op,
      })
    } else if (op.op === 'bind_ha_entity') {
      const existing = pendingBaseSpec.value?.items.find((i) => i.id === op.itemId)
      targets.push({
        key: `bind_${idx}_${op.itemId}`,
        label: existing?.name || op.itemId,
        catalogId: existing?.catalogId ?? 'ha_sensor_temperature',
        op,
      })
    }
  })
  return targets
})

async function onPatchEntityChange(target: PatchBindingTarget, rawValue: string) {
  const val = rawValue.trim()
  if (target.op.op === 'bind_ha_entity') {
    target.op.haEntityId = val
    return
  }
  target.op.item.haEntityId = val || null
  const hints = getEntityFieldHints(target.catalogId)
  if (hints.isMotionSensor && val) {
    try {
      const liveList = await fetchEntities().catch(() => fallbackHaEntities.value)
      const siblings = suggestSiblingMotionEntities(val, liveList)
      if (hints.isMotionLightSensor && siblings.illuminanceEntityId && !target.op.item.illuminanceEntityId) {
        target.op.item.illuminanceEntityId = siblings.illuminanceEntityId
      }
      if (siblings.batteryEntityId && !target.op.item.batteryEntityId) {
        target.op.item.batteryEntityId = siblings.batteryEntityId
      }
    } catch {
      // ignore sibling auto-suggestion errors
    }
  }
}

// Left-edge drag resize & quick expand toggle
const isResizingDrawer = ref(false)
let drawerResizeCleanup: (() => void) | null = null

const isDrawerExpanded = computed(() => aiStore.drawerWidth >= 600)

function toggleDrawerWidthPreset() {
  aiStore.setDrawerWidth(isDrawerExpanded.value ? 440 : 660)
}

function startDrawerResize(ev: PointerEvent) {
  if (ev.button !== 0) return
  ev.preventDefault()
  const startX = ev.clientX
  const startW = aiStore.drawerWidth
  isResizingDrawer.value = true

  const onMove = (moveEv: PointerEvent) => {
    const delta = startX - moveEv.clientX
    aiStore.setDrawerWidth(startW + delta)
  }
  const onUp = () => {
    isResizingDrawer.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    drawerResizeCleanup = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  drawerResizeCleanup = onUp
}

onMounted(() => {
  void aiStore.ensureTurnsLoaded()
})

onUnmounted(() => {
  stopSelectionPolling()
  drawerResizeCleanup?.()
})

watch(
  () => aiStore.drawerOpen,
  async (open) => {
    stopSelectionPolling()
    if (!open) return
    refreshSelectedNames()
    selectionPollId = setInterval(refreshSelectedNames, 600)
    await Promise.all([aiStore.ensureTurnsLoaded(), aiStore.refreshConfig()])
    const home = getActiveSh3dHome(window.application)
    const rawName = home?.getName?.()
    if (rawName) {
      void aiStore.refreshSnapshots(normalizeHomeName(rawName))
    }
  },
)

function opBadge(op: HomePatchOp): { sign: '+' | '~' | '-'; label: string; cls: string } {
  switch (op.op) {
    case 'add_room':
      return { sign: '+', label: `Room: ${op.room.name}`, cls: 'chip--add' }
    case 'add_wall':
      return { sign: '+', label: `Wall ${op.wall.id}`, cls: 'chip--add' }
    case 'add_opening':
      return { sign: '+', label: `${op.opening.name || op.opening.catalogId}`, cls: 'chip--add' }
    case 'add_item':
      return { sign: '+', label: `${op.item.name || op.item.catalogId}`, cls: 'chip--add' }
    case 'remove_room':
    case 'remove_wall':
    case 'remove_item':
      return { sign: '-', label: `${op.op.replace('remove_', '')} ${op.id}`, cls: 'chip--del' }
    case 'bind_ha_entity':
      return { sign: '~', label: `Bind ${op.haEntityId}`, cls: 'chip--mod' }
    default:
      return { sign: '~', label: `${op.op.replace('update_', '')} ${op.id}`, cls: 'chip--mod' }
  }
}

async function submitPatchRequest() {
  if (aiStore.busy) return
  const text = draftPrompt.value.trim()
  if (!text) return

  aiStore.preservedPrompt = text
  if (!aiStore.isConfigured) {
    aiStore.lastError = mapToAiUiError({
      code: 'NOT_CONFIGURED',
      hasHaAiTask: aiStore.hasHaAiTask,
    })
    return
  }

  const home = getActiveSh3dHome(window.application)
  if (!home) {
    aiStore.lastError = mapToAiUiError({ code: 'SH3D_NOT_READY' })
    return
  }

  const signal = aiStore.startOperation(
    ['Reading selection & room context', 'Drafting patch', 'Validating'],
    'Reading selection & room context…',
  )

  try {
    if (!aiStore.topology) {
      await aiStore.refreshTopology()
    }
    const catalog = await loadCatalogIndex()
    refreshSelectedNames()
    const currentSpec = extractHomeSpecFromLiveHome(home)
    pendingBaseSpec.value = currentSpec

    const anonymize = Boolean(aiStore.config?.anonymizeLabels && aiStore.config?.provider !== 'ollama' && aiStore.config?.provider !== 'home_assistant')
    const activePreset = aiStore.config?.presets?.find((p) => p.id === aiStore.config?.provider)
    const isOpenAiCompat = activePreset?.adapter === 'openai_compat'
    const enableTools = !anonymize && isOpenAiCompat && (aiStore.topology?.entities.length ?? 0) > 250

    const recentTurns: CoEditorTurnSummary[] = aiStore.turns.slice(-4).map((t) => ({
      role: t.role,
      text: t.text,
      opTargets: t.patch?.ops.map((op) => {
        if ('item' in op && op.item && 'id' in op.item && op.item.id) return `${op.op}:${op.item.id}`
        if ('room' in op && op.room && 'id' in op.room && op.room.id) return `${op.op}:${op.room.id}`
        if ('wall' in op && op.wall && 'id' in op.wall && op.wall.id) return `${op.op}:${op.wall.id}`
        if ('opening' in op && op.opening && 'id' in op.opening && op.opening.id) return `${op.op}:${op.opening.id}`
        if ('itemId' in op) return `${op.op}:${op.itemId}`
        if ('id' in op) return `${op.op}:${op.id}`
        return op.op
      }),
    }))

    let messages = buildHomePatchMessages({
      userInstruction: text,
      currentSpec,
      selectedItemNames: selectedNames.value,
      selectedItems: selectedContexts.value,
      recentTurns,
      catalog,
      topology: aiStore.topology,
      toolsEnabled: enableTools,
    })

    const anonymizer = anonymize
      ? createLabelAnonymizer([
          ...currentSpec.rooms.map((r) => r.name),
          ...(aiStore.topology?.entities.map((e) => e.entity_id) ?? []),
        ])
      : null
    if (anonymizer) {
      messages = messages.map((m) =>
        typeof m.content === 'string' ? { ...m, content: anonymizer.anonymizeText(m.content) } : m,
      )
    }

    const validHaEntityIds = aiStore.topology?.ok
      ? new Set(aiStore.topology.entities.map((e) => e.entity_id))
      : null

    const res = await runWithPatchRepairLoop({
      initialMessages: messages,
      currentSpec,
      responseSchema: HOME_PATCH_JSON_SCHEMA,
      validateOpts: { catalog, validHaEntityIds: anonymizer ? null : validHaEntityIds },
      sessionId: aiStore.sessionId,
      enableTools,
      signal,
      onDelta: () => aiStore.noteTokenDelta(),
      onStage: (s, attempt) => {
        if (s === 'generating') aiStore.advanceStage(1, 'Drafting patch…')
        else if (s === 'validating') aiStore.advanceStage(2, 'Validating…')
        else if (s === 'repairing') aiStore.advanceStage(2, `Auto-repairing (${attempt ?? 1}/2)…`)
      },
    })

    const finalPatch = anonymizer ? anonymizer.restoreDeep(res.data) : res.data
    pendingPatch.value = finalPatch
    draftPrompt.value = ''

    await aiStore.appendTurn({ role: 'user', text })
    await aiStore.appendTurn({
      role: 'assistant',
      text: finalPatch.summary || `Drafted ${finalPatch.ops.length} change(s).`,
      patch: finalPatch,
      applied: false,
      warnings: res.warnings,
    })

    if (res.partial) {
      aiStore.lastError = mapToAiUiError({ code: 'VALIDATION_PARTIAL', warnings: res.warnings })
    }
  } catch (err) {
    // Preserve draft prompt on error or cancel
    draftPrompt.value = aiStore.preservedPrompt
    aiStore.lastError =
      err instanceof AiClientError
        ? err.uiError
        : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    aiStore.stopOperation()
  }
}

async function applyPendingPatch() {
  if (!pendingPatch.value || !pendingBaseSpec.value) return
  const home = getActiveSh3dHome(window.application)
  const rawName = home?.getName?.()
  if (rawName) {
    await createHomeSnapshot(normalizeHomeName(rawName), 'ai-patch')
    void aiStore.refreshSnapshots(normalizeHomeName(rawName))
  }

  const res = compileHomePatchToSh3d(pendingPatch.value, pendingBaseSpec.value)
  if (!res.ok) {
    aiStore.lastError = mapToAiUiError({ code: res.errorCode ?? 'SH3D_NOT_READY', detail: res.message })
    return
  }

  aiStore.pushUndo(pendingPatch.value.summary || 'AI Patch', res.undo)
  const lastTurn = aiStore.turns[aiStore.turns.length - 1]
  if (lastTurn && lastTurn.role === 'assistant') {
    lastTurn.applied = true
  }
  pendingPatch.value = null
  showExportNotification(`✅ ${res.message} (Ctrl+Z to undo)`, 'success')
}

async function runZeroLlmAutoLinkHa() {
  aiStore.lastError = null
  const home = getActiveSh3dHome(window.application)
  if (!home) {
    aiStore.lastError = mapToAiUiError({ code: 'SH3D_NOT_READY' })
    return
  }
  const topo = aiStore.topology ?? (await aiStore.refreshTopology())
  if (!topo || !topo.ok) {
    aiStore.lastError = mapToAiUiError({ code: 'HA_REGISTRY_UNAVAILABLE' })
    return
  }

  const currentSpec = extractHomeSpecFromLiveHome(home)
  if (currentSpec.rooms.length === 0) {
    showExportNotification('⚠️ Draw or generate at least one room first so HA devices can be placed inside rooms.', 'warning')
    return
  }

  const newItems = autoPlaceHaDevicesIntoSpec(currentSpec, topo)
  if (newItems.length === 0) {
    showExportNotification('✓ All matching Home Assistant devices are already linked in this floor plan.', 'info')
    return
  }

  pendingBaseSpec.value = currentSpec
  pendingPatch.value = {
    summary: `Auto-link ${newItems.length} HA device(s) into matched rooms (Zero-LLM)`,
    ops: newItems.map((item) => ({ op: 'add_item', item })),
  }
}

function handleUndo() {
  const entry = aiStore.undoLastApply()
  if (entry) {
    showExportNotification(`↩ Reverted: ${entry.label}`, 'info')
  }
}

async function handleRestoreSnapshot(name: string) {
  const home = getActiveSh3dHome(window.application)
  const rawName = home?.getName?.()
  if (!rawName) return
  restoringSnap.value = true
  try {
    const ok = await restoreHomeSnapshot(normalizeHomeName(rawName), name)
    if (ok) {
      showExportNotification(`✅ Restored snapshot ${name}. Re-open the home from File → Open to reload it.`, 'success')
    }
  } finally {
    restoringSnap.value = false
  }
}

async function handleBannerAction(actionId: AiRecoveryActionId) {
  if (actionId === 'open_settings') {
    aiStore.drawerOpen = false
    void router.push('/settings')
  } else if (actionId === 'quick_auto_layout') {
    aiStore.openWizard()
  } else if (actionId === 'use_ha_ai') {
    aiStore.config = await saveLlmConfig({ provider: 'home_assistant', model: '' })
    aiStore.lastError = null
  } else if (actionId === 'reset_model_auto' && aiStore.config) {
    aiStore.config = await saveLlmConfig({ provider: aiStore.config.provider, model: '' })
    aiStore.lastError = null
  } else if (actionId === 'retry' || actionId === 'regenerate') {
    aiStore.lastError = null
    if (!draftPrompt.value && aiStore.preservedPrompt) {
      draftPrompt.value = aiStore.preservedPrompt
    }
    await submitPatchRequest()
  } else if (actionId === 'apply_valid_items') {
    aiStore.lastError = null
    await applyPendingPatch()
  }
}
</script>

<template>
  <aside
    v-if="aiStore.drawerOpen"
    class="ai-drawer"
    :class="{ 'ai-drawer--resizing': isResizingDrawer }"
    :style="{ width: `min(${aiStore.drawerWidth}px, 92vw)` }"
    aria-label="AI Co-Editing Assistant"
    @keydown.stop
    @keyup.stop
  >
    <div
      class="drawer-resize-handle"
      title="Drag to resize panel width"
      @pointerdown="startDrawerResize"
    />
    <header class="drawer-header">
      <div>
        <strong>✨ AI Co-Editor</strong>
        <span class="drawer-model">{{ aiStore.config?.effectiveModelLabel || 'Configure in Settings' }}</span>
      </div>
      <div class="drawer-header-btns">
        <button
          type="button"
          :title="isDrawerExpanded ? 'Restore standard width' : 'Expand panel width'"
          :aria-label="isDrawerExpanded ? 'Restore standard width' : 'Expand panel width'"
          @click="toggleDrawerWidthPreset"
        >
          {{ isDrawerExpanded ? '⤡' : '⤢' }}
        </button>
        <button type="button" title="Open Onboarding Wizard" @click="aiStore.openWizard()">Wizard</button>
        <button type="button" title="Close Drawer" @click="aiStore.drawerOpen = false">×</button>
      </div>
    </header>

    <div class="drawer-tools">
      <button type="button" class="tool-btn" @click="runZeroLlmAutoLinkHa">
        🔗 Auto-Link My HA Devices
      </button>
      <button type="button" class="tool-btn" :disabled="!aiStore.canUndo" @click="handleUndo">
        ↩ Undo
      </button>
      <button type="button" class="tool-btn" @click="showSnapshots = !showSnapshots">
        🕒 Snapshots ({{ aiStore.snapshots.length }})
      </button>
    </div>

    <div v-if="showSnapshots" class="snap-panel">
      <div v-if="aiStore.snapshots.length === 0" class="snap-empty">No saved snapshots for this home yet.</div>
      <div v-for="s in aiStore.snapshots" :key="s.name" class="snap-row">
        <span class="snap-name" :title="s.createdAt">{{ s.name }}</span>
        <button type="button" :disabled="restoringSnap" @click="handleRestoreSnapshot(s.name)">Restore</button>
      </div>
    </div>

    <div v-if="selectedNames.length > 0" class="sel-context">
      Selected: <strong>{{ selectedNames.join(', ') }}</strong>
    </div>

    <div class="drawer-scroll">
      <AiProgressStepper
        v-if="aiStore.busy"
        compact
        :steps="aiStore.stageSteps"
        :active-index="aiStore.activeStepIndex"
        :current-label="aiStore.stageLabel"
        :elapsed-sec="aiStore.elapsedSec"
        :show-slow-cue="aiStore.showSlowCue"
        @cancel="aiStore.cancelActiveRequest()"
      />

      <AiErrorBanner
        v-if="aiStore.lastError"
        :error="aiStore.lastError"
        @action="handleBannerAction"
        @dismiss="aiStore.lastError = null"
      />

      <!-- Pending Patch Preview & Diff Chips -->
      <div v-if="pendingPatch" class="patch-card">
        <div class="patch-card__title">{{ pendingPatch.summary || 'Proposed Changes' }}</div>
        <div class="chip-list">
          <span
            v-for="(op, idx) in pendingPatch.ops"
            :key="idx"
            class="diff-chip"
            :class="opBadge(op).cls"
          >
            {{ opBadge(op).sign }} {{ opBadge(op).label }}
          </span>
        </div>

        <BlueprintPreview
          v-if="patchedPreviewSpec"
          :spec="patchedPreviewSpec"
          :patch="pendingPatch"
          height="220px"
        />

        <!-- Inline searchable HA Entity binding pickers for smart devices in this patch -->
        <div v-if="patchBindingTargets.length > 0" class="patch-bindings">
          <div class="patch-bindings__title">Smart Device HA Bindings</div>
          <div v-for="target in patchBindingTargets" :key="target.key" class="patch-binding-row">
            <div class="patch-binding-row__head">
              <span>{{ target.label }}</span>
              <span class="patch-binding-row__type">{{ getEntityFieldHints(target.catalogId).primaryLabel }}</span>
            </div>
            <EntitySelector
              :model-value="target.op.op === 'bind_ha_entity' ? target.op.haEntityId : (target.op.item.haEntityId ?? '')"
              :placeholder="getEntityFieldHints(target.catalogId).placeholder"
              :preferred-domain="getEntityFieldHints(target.catalogId).preferredDomain"
              :preferred-keywords="getEntityFieldHints(target.catalogId).preferredKeywords"
              :fallback-entities="fallbackHaEntities"
              theme="dark"
              teleport-dropdown
              clearable
              @update:model-value="(val) => onPatchEntityChange(target, val)"
            />
          </div>
        </div>

        <div class="patch-actions">
          <button type="button" class="btn-apply" @click="applyPendingPatch">✓ Apply Patch</button>
          <button type="button" class="btn-discard" @click="pendingPatch = null">Discard</button>
        </div>
      </div>

      <!-- Conversation Turns (IndexedDB-backed) -->
      <div v-if="aiStore.turns.length === 0 && !pendingPatch" class="empty-chat">
        Ask for incremental edits like:
        <ul>
          <li>"Add a motion sensor near the hallway entrance"</li>
          <li>"Furnish the living room with a sofa, coffee table, and TV"</li>
          <li>"Bind my bedroom AC to climate.bedroom_ac"</li>
        </ul>
      </div>

      <div v-for="t in aiStore.turns" :key="t.id" class="turn" :class="`turn--${t.role}`">
        <div class="turn__text">{{ t.text }}</div>
        <div v-if="t.patch" class="turn__meta">
          {{ t.patch.ops.length }} op(s) · {{ t.applied ? '✓ Applied' : 'Drafted' }}
        </div>
      </div>
    </div>

    <form class="drawer-input" @submit.prevent="submitPatchRequest">
      <textarea
        v-model="draftPrompt"
        rows="2"
        placeholder="Describe a change to your floor plan…"
        :disabled="aiStore.busy"
        @keydown.enter.exact.prevent="submitPatchRequest"
      />
      <div class="drawer-input__row">
        <button
          v-if="aiStore.turns.length > 0"
          type="button"
          class="btn-clear"
          @click="aiStore.clearHistory()"
        >
          Clear chat
        </button>
        <button type="submit" class="btn-send" :disabled="aiStore.busy || !draftPrompt.trim()">
          {{ aiStore.busy ? 'Working…' : 'Send' }}
        </button>
      </div>
    </form>
  </aside>
</template>

<style scoped>
.ai-drawer {
  position: fixed;
  top: 40px;
  right: 0;
  bottom: 0;
  width: 440px;
  max-width: 92vw;
  background: #16172a;
  border-left: 1px solid #353a66;
  z-index: 1600;
  pointer-events: all;
  display: flex;
  flex-direction: column;
  color: #dce2ff;
  font-family: system-ui, sans-serif;
  box-shadow: -6px 0 24px rgba(0, 0, 0, 0.4);
}

.ai-drawer--resizing {
  user-select: none;
}

.drawer-resize-handle {
  position: absolute;
  top: 0;
  left: -4px;
  bottom: 0;
  width: 8px;
  cursor: ew-resize;
  z-index: 10;
  transition: background 0.12s;
}

.drawer-resize-handle:hover,
.ai-drawer--resizing .drawer-resize-handle {
  background: rgba(124, 159, 255, 0.35);
}

.drawer-header {
  padding: 10px 14px;
  background: #1d1f38;
  border-bottom: 1px solid #2e3259;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.drawer-model {
  display: block;
  font-size: 11px;
  color: #8c98c4;
}

.drawer-header-btns {
  display: flex;
  gap: 6px;
}

.drawer-header-btns button {
  background: #272b4d;
  border: 1px solid #3f4678;
  color: #d0d8ff;
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 12px;
  cursor: pointer;
}

.drawer-tools {
  padding: 8px 10px;
  border-bottom: 1px solid #272b4c;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tool-btn {
  background: #202442;
  border: 1px solid #3a4272;
  color: #c7d4ff;
  border-radius: 5px;
  padding: 5px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.tool-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.tool-btn:hover:not(:disabled) { background: #2c325a; }

.snap-panel {
  padding: 8px 12px;
  background: #121426;
  border-bottom: 1px solid #292d50;
  max-height: 130px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.snap-empty { font-size: 11px; color: #8590b8; }

.snap-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.snap-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'Menlo', 'Consolas', monospace;
}

.snap-row button {
  background: #2d3e7a;
  border: none;
  color: #fff;
  border-radius: 4px;
  padding: 3px 7px;
  font-size: 11px;
  cursor: pointer;
}

.sel-context {
  padding: 6px 12px;
  font-size: 11px;
  background: #1b2240;
  border-bottom: 1px solid #2a335c;
  color: #9bb4f5;
}

.drawer-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.patch-card {
  background: #1d213d;
  border: 1px solid #3d4b82;
  border-radius: 8px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.patch-card__title {
  font-size: 12px;
  font-weight: 700;
  color: #ffffff;
}

.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.diff-chip {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  font-weight: 600;
}

.chip--add { background: #163d2c; color: #6ee7b7; border: 1px solid #246b4c; }
.chip--mod { background: #3f3116; color: #fcd34d; border: 1px solid #755922; }
.chip--del { background: #421c28; color: #fda4af; border: 1px solid #7f2f46; }

.patch-actions {
  display: flex;
  gap: 8px;
}

.patch-bindings {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 4px;
  border-top: 1px solid #2b3460;
}

.patch-bindings__title {
  font-size: 11px;
  font-weight: 700;
  color: #9cb0df;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.patch-binding-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.patch-binding-row__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 11px;
  color: #e4e9ff;
}

.patch-binding-row__type {
  color: #96a8d6;
  font-size: 10px;
}

.btn-apply {
  flex: 1;
  background: #2e8b57;
  color: #fff;
  border: none;
  border-radius: 5px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.btn-discard {
  background: #2b2d4d;
  color: #bcc5e8;
  border: 1px solid #444978;
  border-radius: 5px;
  padding: 7px 10px;
  font-size: 12px;
  cursor: pointer;
}

.empty-chat {
  font-size: 12px;
  color: #cbd5f0;
  line-height: 1.5;
}

.empty-chat ul {
  margin: 6px 0 0;
  padding-left: 16px;
}

.turn {
  padding: 8px 10px;
  border-radius: 7px;
  font-size: 12px;
  line-height: 1.45;
}

.turn--user {
  background: #283666;
  color: #eef2ff;
  align-self: flex-end;
  max-width: 90%;
}

.turn--assistant {
  background: #20233d;
  border: 1px solid #30355d;
  color: #d6ddfa;
  align-self: flex-start;
  max-width: 95%;
}

.turn__meta {
  margin-top: 4px;
  font-size: 10px;
  color: #8492c2;
}

.drawer-input {
  padding: 10px;
  border-top: 1px solid #2c3056;
  background: #1a1c33;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.drawer-input textarea {
  background: #101225;
  border: 1px solid #373d6a;
  border-radius: 6px;
  color: #e6ebff;
  padding: 8px;
  font-size: 12px;
  font-family: system-ui, sans-serif;
  resize: none;
}

.drawer-input__row {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.btn-clear {
  background: none;
  border: none;
  color: #8b95be;
  font-size: 11px;
  cursor: pointer;
  margin-right: auto;
}

.btn-send {
  background: #3a5fff;
  color: #fff;
  border: none;
  border-radius: 5px;
  padding: 6px 16px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.btn-send:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
