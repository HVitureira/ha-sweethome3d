<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { loadCatalogIndex } from '@/ai/catalogIndex'
import { getEntityFieldHints } from '@/ai/entityFieldHints'
import { mapToAiUiError, type AiRecoveryActionId } from '@/ai/errors'
import { generateQuickAutoLayoutFromHa } from '@/ai/haMatcher'
import { HOME_SPEC_JSON_SCHEMA, type HomeItemSpec, type HomeSpec } from '@/ai/homeSpec'
import {
  AiClientError,
  createHomeSnapshot,
  createLabelAnonymizer,
  saveLlmConfig,
} from '@/ai/llmService'
import {
  formatBytesCompact,
  preprocessImageForVision,
  runTwoStageVisionPipeline,
} from '@/ai/multimodal'
import { buildHomeSpecMessages, filterTopologyBySelectedAreas } from '@/ai/prompts'
import { runWithSpecRepairLoop } from '@/ai/repairLoop'
import { compileHomeSpecToSh3d, getActiveSh3dHome } from '@/ai/sh3dCompiler'
import { isVoiceInputSupported, startVoiceDictation, type VoiceSession } from '@/ai/voiceInput'
import EntitySelector from '@/components/common/EntitySelector.vue'
import { normalizeHomeName, useUnityExport } from '@/composables/useUnityExport'
import { fetchEntities, type HAEntity } from '@/services/haApiService'
import { useAiStore } from '@/stores/aiStore'
import { suggestSiblingMotionEntities } from '@/utils/deviceDetection'
import AiErrorBanner from './AiErrorBanner.vue'
import AiProgressStepper from './AiProgressStepper.vue'
import BlueprintPreview from './BlueprintPreview.vue'
import ProviderIcon from './ProviderIcon.vue'

const router = useRouter()
const aiStore = useAiStore()
const { exportForUnity, triggerSh3dSave } = useUnityExport()

const step = ref<1 | 2 | 3 | 4>(1)
const inputMode = ref<'text' | 'image' | 'quick'>('text')
const selectedAreaIds = ref<string[]>([])
const replaceExisting = ref(false)
const applyMessage = ref('')
const applyDone = ref(false)

const voiceSupported = isVoiceInputSupported()
const listening = ref(false)
let voiceSession: VoiceSession | null = null

const haDevicesInPreview = computed(() =>
  (aiStore.previewSpec?.items ?? []).filter((i) => i.catalogId.startsWith('ha_')),
)

const fallbackHaEntities = computed<HAEntity[]>(() =>
  (aiStore.topology?.entities ?? []).map((e) => ({
    entity_id: e.entity_id,
    state: e.state ?? '',
    friendly_name: e.name ?? '',
  })),
)

const liveEntitiesStatus = ref<{ count: number; live: boolean; refreshing: boolean }>({
  count: 0,
  live: false,
  refreshing: false,
})

function onEntitiesLoaded(payload: { count: number; live: boolean }) {
  liveEntitiesStatus.value.count = payload.count
  liveEntitiesStatus.value.live = payload.live
}

async function refreshLiveHaEntities() {
  liveEntitiesStatus.value.refreshing = true
  try {
    const list = await fetchEntities(true)
    liveEntitiesStatus.value = { count: list.length, live: true, refreshing: false }
  } catch {
    liveEntitiesStatus.value.live = false
    liveEntitiesStatus.value.refreshing = false
  }
}

async function onPreviewPrimaryEntityChange(item: HomeItemSpec, rawValue: string) {
  const val = rawValue.trim()
  item.haEntityId = val || null
  const hints = getEntityFieldHints(item.catalogId)
  if (hints.isMotionSensor && val) {
    try {
      const liveList = await fetchEntities().catch(() => fallbackHaEntities.value)
      const siblings = suggestSiblingMotionEntities(val, liveList)
      if (hints.isMotionLightSensor && siblings.illuminanceEntityId && !item.illuminanceEntityId) {
        item.illuminanceEntityId = siblings.illuminanceEntityId
      }
      if (siblings.batteryEntityId && !item.batteryEntityId) {
        item.batteryEntityId = siblings.batteryEntityId
      }
    } catch {
      // ignore sibling auto-suggestion errors
    }
  }
}

// Resizable wizard modal state
const modalRef = ref<HTMLElement | null>(null)
const isResizing = ref(false)
let resizeCleanup: (() => void) | null = null

const isWideStep3 = computed(() => aiStore.wizardMaximized || aiStore.wizardWidth >= 860)

const modalStyle = computed<Record<string, string>>(() => {
  if (aiStore.wizardMaximized) {
    return {
      width: '96vw',
      height: '94vh',
      maxWidth: '96vw',
      maxHeight: '94vh',
    }
  }
  return {
    width: `min(${aiStore.wizardWidth}px, 96vw)`,
    height: `min(${aiStore.wizardHeight}px, 94vh)`,
    maxWidth: '96vw',
    maxHeight: '94vh',
  }
})

function startWizardResize(axis: 'x' | 'y' | 'xy', ev: PointerEvent) {
  if (ev.button !== 0) return
  ev.preventDefault()
  const rect = modalRef.value?.getBoundingClientRect()
  const startW = rect ? rect.width : aiStore.wizardWidth
  const startH = rect ? rect.height : aiStore.wizardHeight
  const startX = ev.clientX
  const startY = ev.clientY
  isResizing.value = true

  const onMove = (moveEv: PointerEvent) => {
    // Modal is centered, so dragging right edge outward expands both sides by 2*dx
    const nextW = axis === 'y' ? startW : startW + (moveEv.clientX - startX) * 2
    const nextH = axis === 'x' ? startH : startH + (moveEv.clientY - startY) * 2
    aiStore.setWizardSize(nextW, nextH)
  }
  const onUp = () => {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    resizeCleanup = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  resizeCleanup = onUp
}

watch(
  () => aiStore.wizardOpen,
  async (open) => {
    if (!open) return
    step.value = 1
    applyDone.value = false
    applyMessage.value = ''
    aiStore.lastError = null
    await Promise.all([aiStore.refreshConfig(), aiStore.refreshTopology()])
    if (aiStore.topology?.areas) {
      selectedAreaIds.value = aiStore.topology.areas.map((a) => a.area_id)
    }
  },
)

onUnmounted(() => {
  voiceSession?.stop()
  resizeCleanup?.()
})

function toggleArea(areaId: string) {
  const idx = selectedAreaIds.value.indexOf(areaId)
  if (idx === -1) selectedAreaIds.value.push(areaId)
  else selectedAreaIds.value.splice(idx, 1)
}

function toggleVoice() {
  if (listening.value) {
    voiceSession?.stop()
    listening.value = false
    return
  }
  listening.value = true
  voiceSession = startVoiceDictation({
    onFinal: (text) => {
      aiStore.preservedPrompt = aiStore.preservedPrompt
        ? `${aiStore.preservedPrompt.trim()} ${text}`
        : text
    },
    onError: () => {
      listening.value = false
    },
    onEnd: () => {
      listening.value = false
    },
  })
}

async function onFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  aiStore.lastError = null
  try {
    aiStore.preservedImage = await preprocessImageForVision(file)
  } catch (err) {
    aiStore.lastError = mapToAiUiError({
      code: 'INVALID_AI_OUTPUT',
      detail: err instanceof Error ? err.message : 'Could not decode image',
    })
  } finally {
    input.value = ''
  }
}

async function runQuickAutoLayout() {
  aiStore.lastError = null
  const topo = aiStore.topology ?? {
    ok: true,
    source: 'offline',
    floors: [],
    areas: [],
    devices: [],
    entities: [],
    aiTasks: [],
  }
  const filteredTopo = filterTopologyBySelectedAreas(topo, selectedAreaIds.value) ?? topo

  const spec = generateQuickAutoLayoutFromHa(filteredTopo, 'Smart Home Layout')
  aiStore.previewSpec = spec
  aiStore.previewWarnings = []
  aiStore.isPartialPreview = false
  step.value = 3
}

async function runAiGeneration() {
  if (aiStore.busy) return

  if (!aiStore.isConfigured) {
    aiStore.lastError = mapToAiUiError({
      code: 'NOT_CONFIGURED',
      hasHaAiTask: aiStore.hasHaAiTask,
    })
    return
  }

  if (inputMode.value === 'image') {
    if (!aiStore.preservedImage) {
      aiStore.lastError = mapToAiUiError({
        code: 'INVALID_AI_OUTPUT',
        detail: 'Upload a floor plan, hand-drawn sketch, or room photo first.',
      })
      return
    }
    const runSessionId = aiStore.resetSession()
    const signal = aiStore.startOperation(
      [
        `Optimizing image (${formatBytesCompact(aiStore.preservedImage.originalBytes)} → ${formatBytesCompact(aiStore.preservedImage.compressedBytes)})`,
        'Analyzing floor plan geometry (Stage 1/2)',
        'Linking HA devices (Stage 2/2)',
        'Validating geometry & entities',
      ],
      'Analyzing floor plan geometry (Stage 1/2)…',
    )
    aiStore.advanceStage(1)

    try {
      const catalog = await loadCatalogIndex()
      const visionSupported =
        aiStore.config?.provider === 'home_assistant'
          ? false
          : aiStore.config?.capabilities?.visionReady !== false

      const res = await runTwoStageVisionPipeline({
        imageDataUrl: aiStore.preservedImage.dataUrl,
        mode: aiStore.preservedImageMode,
        scaleAnchor: aiStore.preservedScaleAnchor,
        userNotes: aiStore.preservedPrompt,
        catalog,
        topology: aiStore.topology,
        selectedAreaIds: selectedAreaIds.value,
        visionSupported,
        sessionId: runSessionId,
        signal,
        onDelta: () => aiStore.noteTokenDelta(),
        onStage: (u) => {
          if (u.stage === 'vision_geometry') aiStore.advanceStage(1, u.detail)
          else if (u.stage === 'populating_ha') aiStore.advanceStage(2, u.detail)
          else if (u.stage === 'validating') aiStore.advanceStage(3, 'Validating geometry & entities…')
          else if (u.stage === 'repairing') aiStore.advanceStage(3, `Auto-fixing layout issues (Attempt ${u.attempt ?? 1}/2)…`)
        },
      })

      aiStore.previewSpec = res.spec
      aiStore.previewWarnings = res.warnings
      aiStore.isPartialPreview = res.partial
      if (res.partial) {
        aiStore.lastError = mapToAiUiError({ code: 'VALIDATION_PARTIAL', warnings: res.warnings })
      }
      step.value = 3
    } catch (err) {
      aiStore.lastError =
        err instanceof AiClientError
          ? err.uiError
          : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
    } finally {
      aiStore.stopOperation()
    }
    return
  }

  // Text / Voice description -> HomeSpec
  const prompt = aiStore.preservedPrompt.trim()
  if (!prompt) {
    aiStore.lastError = mapToAiUiError({
      code: 'INVALID_AI_OUTPUT',
      detail: 'Describe your home layout or switch to Quick Auto-Layout.',
    })
    return
  }

  const runSessionId = aiStore.resetSession()
  const signal = aiStore.startOperation(
    ['Preparing catalog & HA topology', 'Generating layout & linking HA devices', 'Validating geometry & entities', 'Preview ready'],
    'Preparing catalog & HA topology…',
  )

  try {
    const catalog = await loadCatalogIndex()

    // Optional privacy label anonymization before cloud LLM calls
    const anonymize = Boolean(aiStore.config?.anonymizeLabels && aiStore.config?.provider !== 'ollama' && aiStore.config?.provider !== 'home_assistant')
    const activePreset = aiStore.config?.presets?.find((p) => p.id === aiStore.config?.provider)
    const isOpenAiCompat = activePreset?.adapter === 'openai_compat'
    const enableTools = !anonymize && isOpenAiCompat && (aiStore.topology?.entities.length ?? 0) > 250

    let messages = buildHomeSpecMessages({
      userPrompt: prompt,
      catalog,
      topology: aiStore.topology,
      selectedAreaIds: selectedAreaIds.value,
      toolsEnabled: enableTools,
    })

    const labels = anonymize
      ? [
          ...(aiStore.topology?.areas.map((a) => a.name) ?? []),
          ...(aiStore.topology?.entities.map((e) => e.entity_id) ?? []),
        ]
      : []
    const anonymizer = anonymize ? createLabelAnonymizer(labels) : null
    if (anonymizer) {
      messages = messages.map((m) =>
        typeof m.content === 'string' ? { ...m, content: anonymizer.anonymizeText(m.content) } : m,
      )
    }

    const validHaEntityIds = aiStore.topology?.ok
      ? new Set(aiStore.topology.entities.map((e) => e.entity_id))
      : null

    const res = await runWithSpecRepairLoop({
      initialMessages: messages,
      responseSchema: HOME_SPEC_JSON_SCHEMA,
      validateOpts: { catalog, validHaEntityIds: anonymizer ? null : validHaEntityIds },
      role: 'architect',
      sessionId: runSessionId,
      enableTools,
      signal,
      onDelta: () => aiStore.noteTokenDelta(),
      onStage: (s, attempt) => {
        if (s === 'generating') aiStore.advanceStage(1, 'Generating layout & linking HA devices…')
        else if (s === 'validating') aiStore.advanceStage(2, 'Validating geometry & entities…')
        else if (s === 'repairing') aiStore.advanceStage(2, `Auto-fixing layout issues (Attempt ${attempt ?? 1}/2)…`)
      },
    })

    const finalSpec: HomeSpec = anonymizer ? anonymizer.restoreDeep(res.data) : res.data
    aiStore.previewSpec = finalSpec
    aiStore.previewWarnings = res.warnings
    aiStore.isPartialPreview = res.partial
    if (res.partial) {
      aiStore.lastError = mapToAiUiError({ code: 'VALIDATION_PARTIAL', warnings: res.warnings })
    }
    step.value = 3
  } catch (err) {
    aiStore.lastError =
      err instanceof AiClientError
        ? err.uiError
        : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    aiStore.stopOperation()
  }
}

async function applyPreviewToCanvas() {
  if (!aiStore.previewSpec) return
  aiStore.lastError = null

  const activeHome = getActiveSh3dHome(window.application)
  const rawName = activeHome?.getName?.()
  if (rawName) {
    await createHomeSnapshot(normalizeHomeName(rawName), 'ai-wizard')
  }

  const result = compileHomeSpecToSh3d(aiStore.previewSpec, { replaceExisting: replaceExisting.value })
  if (!result.ok) {
    aiStore.lastError = mapToAiUiError({ code: result.errorCode ?? 'SH3D_NOT_READY', detail: result.message })
    return
  }

  aiStore.pushUndo(`AI Generate: ${aiStore.previewSpec.name}`, result.undo)
  applyMessage.value = result.message
  applyDone.value = true
  step.value = 4
}

function handleUndoApplied() {
  const undone = aiStore.undoLastApply()
  if (undone) {
    applyDone.value = false
    applyMessage.value = `Reverted "${undone.label}".`
    step.value = 3
  }
}

async function handleSaveAndPreview3D() {
  // Close the wizard first so SweetHome3D's Save / Save As dialog is never hidden behind the modal backdrop
  aiStore.closeWizard()
  const startedSave = triggerSh3dSave(async () => {
    const ok = await exportForUnity({ skipUnsavedWarning: true })
    if (ok) {
      void router.push('/visualizer')
    }
  })
  if (!startedSave) {
    const ok = await exportForUnity()
    if (ok) {
      void router.push('/visualizer')
    }
  }
}

async function handleBannerAction(actionId: AiRecoveryActionId) {
  switch (actionId) {
    case 'open_settings':
    case 'pick_vision_model':
      aiStore.closeWizard()
      void router.push('/settings')
      break
    case 'use_ha_ai':
      try {
        aiStore.config = await saveLlmConfig({ provider: 'home_assistant', model: '' })
        aiStore.lastError = null
      } catch {
        aiStore.closeWizard()
        void router.push('/settings')
      }
      break
    case 'quick_auto_layout':
      inputMode.value = 'quick'
      await runQuickAutoLayout()
      break
    case 'switch_to_text':
      inputMode.value = 'text'
      aiStore.lastError = null
      break
    case 'reset_model_auto':
      if (aiStore.config) {
        aiStore.config = await saveLlmConfig({ provider: aiStore.config.provider, model: '' })
        aiStore.lastError = null
      }
      break
    case 'retry':
    case 'regenerate':
      aiStore.lastError = null
      await runAiGeneration()
      break
    case 'apply_valid_items':
      aiStore.lastError = null
      await applyPreviewToCanvas()
      break
    case 'continue_without_ha':
      aiStore.topologyError = null
      step.value = 2
      break
    case 'retry_ha_sync':
      await aiStore.refreshTopology()
      break
    case 'retry_apply':
      await applyPreviewToCanvas()
      break
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="aiStore.wizardOpen"
      class="wiz-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI Smart-Home Onboarding Wizard"
      @keydown.stop
      @keyup.stop
      @click.self="aiStore.closeWizard()"
    >
      <div
        ref="modalRef"
        class="wiz-modal"
        :class="{ 'wiz-modal--resizing': isResizing }"
        :style="modalStyle"
      >
        <header class="wiz-header">
          <div>
            <h2 class="wiz-title">
              <ProviderIcon name="spark" :size="17" />
              <span>Smart-home authoring wizard</span>
            </h2>
            <div class="wiz-steps">
              <span :class="{ active: step === 1, done: step > 1 }">1. HA topology</span>
              <span :class="{ active: step === 2, done: step > 2 }">2. Describe or sketch</span>
              <span :class="{ active: step === 3, done: step > 3 }">3. Blueprint preview</span>
              <span :class="{ active: step === 4 }">4. Apply and export</span>
            </div>
          </div>
          <div class="wiz-header-actions">
            <button
              type="button"
              class="wiz-icon-btn"
              :title="aiStore.wizardMaximized ? 'Restore default size' : 'Maximize window'"
              :aria-label="aiStore.wizardMaximized ? 'Restore default size' : 'Maximize window'"
              @click="aiStore.toggleWizardMaximized()"
            >
              <ProviderIcon :name="aiStore.wizardMaximized ? 'minimize' : 'maximize'" :size="14" />
            </button>
            <button type="button" class="wiz-close" aria-label="Close" @click="aiStore.closeWizard()">
              <ProviderIcon name="close" :size="17" />
            </button>
          </div>
        </header>

        <div class="wiz-body">
          <AiProgressStepper
            v-if="aiStore.busy"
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

          <!-- STEP 1: HA Registry Checklist -->
          <div v-if="step === 1" class="wiz-step">
            <div v-if="aiStore.hasHaAiTask && !aiStore.isConfigured" class="ha-ai-callout">
              <span class="inline-row">
                <ProviderIcon name="home_assistant" :size="16" />
                <span>Home Assistant AI Task detected (<code>{{ aiStore.topology?.aiTasks[0]?.entity_id }}</code>) — no API key needed.</span>
              </span>
              <button type="button" class="btn btn--primary" @click="handleBannerAction('use_ha_ai')">
                Use Home Assistant AI
              </button>
            </div>

            <AiErrorBanner
              v-if="aiStore.topologyError"
              :error="aiStore.topologyError"
              @action="handleBannerAction"
              @dismiss="aiStore.topologyError = null"
            />

            <p class="wiz-desc">
              Select the Home Assistant areas to include when generating your smart home (or continue offline without HA devices).
            </p>

            <div v-if="aiStore.topologyLoading" class="wiz-muted">Discovering Home Assistant topology…</div>

            <div v-else-if="aiStore.topology?.areas.length" class="area-grid">
              <label v-for="area in aiStore.topology.areas" :key="area.area_id" class="area-chip">
                <input
                  type="checkbox"
                  :checked="selectedAreaIds.includes(area.area_id)"
                  @change="toggleArea(area.area_id)"
                />
                <span>{{ area.name }}</span>
              </label>
            </div>
            <p v-else class="wiz-muted">
              No Home Assistant areas found — you can still describe or sketch any floor plan from scratch.
            </p>

            <div v-if="aiStore.topology?.ok" class="topo-summary">
              Found <strong>{{ aiStore.topology.areas.length }}</strong> area(s),
              <strong>{{ aiStore.topology.devices.length }}</strong> device(s),
              <strong>{{ aiStore.topology.entities.length }}</strong> smart-home entit(ies).
            </div>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" @click="aiStore.refreshTopology()">
                <ProviderIcon name="refresh" :size="13" />
                Refresh HA
              </button>
              <button type="button" class="btn btn--primary" @click="step = 2">
                Choose input mode
                <ProviderIcon name="arrow-right" :size="14" />
              </button>
            </div>
          </div>

          <!-- STEP 2: Describe / Voice / Sketch / Quick Auto-Layout -->
          <div v-else-if="step === 2" class="wiz-step">
            <div class="mode-tabs">
              <button type="button" :class="{ active: inputMode === 'text' }" @click="inputMode = 'text'">
                <ProviderIcon name="pen" :size="14" />
                Describe or dictate
              </button>
              <button type="button" :class="{ active: inputMode === 'image' }" @click="inputMode = 'image'">
                <ProviderIcon name="plan" :size="14" />
                Floor plan or photo
              </button>
              <button type="button" :class="{ active: inputMode === 'quick' }" @click="inputMode = 'quick'">
                <ProviderIcon name="bolt" :size="14" />
                Quick Auto-Layout (no AI)
              </button>
            </div>

            <div v-if="inputMode === 'text'" class="mode-panel">
              <label class="field-label">Describe your rooms, rough dimensions, and smart devices</label>
              <textarea
                v-model="aiStore.preservedPrompt"
                rows="5"
                class="wiz-textarea"
                placeholder="Example: 2-bedroom apartment (~75 m²). Living room (5x4m) on the south-west with front door, sofa, TV, ceiling light, AC and temp sensor. Kitchen (3.5x4m) east of living room. Two bedrooms on the north side with hallway and bathroom."
              />
              <div class="voice-row">
                <button
                  v-if="voiceSupported"
                  type="button"
                  class="btn btn--secondary"
                  @click="toggleVoice"
                >
                  <ProviderIcon :name="listening ? 'stop' : 'mic'" :size="14" />
                  {{ listening ? 'Stop dictation' : 'Voice input' }}
                </button>
                <span class="wiz-hint">
                  Active model: <strong>{{ aiStore.config?.effectiveModelLabel || 'Not configured' }}</strong>
                </span>
              </div>
            </div>

            <div v-else-if="inputMode === 'image'" class="mode-panel">
              <div class="img-mode-radios">
                <label>
                  <input v-model="aiStore.preservedImageMode" type="radio" value="floorplan" />
                  <span>Floor plan or hand sketch (2-stage geometry and HA devices)</span>
                </label>
                <label>
                  <input v-model="aiStore.preservedImageMode" type="radio" value="room_photo" />
                  <span>Room photo (single-room furnishing with approximate dimensions)</span>
                </label>
              </div>

              <label class="upload-zone">
                <input type="file" accept="image/*" @change="onFileSelected" />
                <span v-if="!aiStore.preservedImage">Click to upload floor plan, hand-drawn sketch, or room photo (auto-resized ≤1536px)</span>
                <span v-else class="inline-row ai-tabular">
                  <ProviderIcon name="check" :size="14" />
                  Image ready ({{ aiStore.preservedImage.width }}×{{ aiStore.preservedImage.height }} ·
                  {{ formatBytesCompact(aiStore.preservedImage.originalBytes) }} →
                  {{ formatBytesCompact(aiStore.preservedImage.compressedBytes) }}) — click to replace
                </span>
              </label>

              <img
                v-if="aiStore.preservedImage"
                :src="aiStore.preservedImage.dataUrl"
                alt="Uploaded floor plan preview"
                class="img-thumb"
              />

              <label class="field-label">Optional 1-dimension scale anchor (improves metric accuracy)</label>
              <input
                v-model="aiStore.preservedScaleAnchor"
                type="text"
                class="wiz-input"
                placeholder="e.g., Living room width = 4.5 m"
              />
            </div>

            <div v-else class="mode-panel">
              <p class="wiz-desc">
                Generate a wall-joined multi-room floor plan directly from your selected Home Assistant areas and smart devices —
                <strong>deterministic, instant, and requires no AI API keys</strong>.
              </p>
            </div>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" @click="step = 1">
                <ProviderIcon name="arrow-left" :size="14" />
                Back
              </button>
              <button
                v-if="inputMode === 'quick'"
                type="button"
                class="btn btn--primary"
                @click="runQuickAutoLayout"
              >
                <ProviderIcon name="bolt" :size="14" />
                Generate quick layout
              </button>
              <button
                v-else
                type="button"
                class="btn btn--primary"
                :disabled="aiStore.busy"
                @click="runAiGeneration"
              >
                <ProviderIcon name="spark" :size="14" />
                Generate blueprint
              </button>
            </div>
          </div>

          <!-- STEP 3: 2D SVG Blueprint Preview & HA Binding Review -->
          <div v-else-if="step === 3 && aiStore.previewSpec" class="wiz-step wiz-step--preview">
            <div class="preview-layout" :class="{ 'preview-layout--split': isWideStep3 && haDevicesInPreview.length > 0 }">
              <div class="preview-pane">
                <BlueprintPreview
                  :spec="aiStore.previewSpec"
                  :height="isWideStep3 ? '400px' : '300px'"
                />

                <div v-if="aiStore.previewWarnings.length > 0" class="warn-list">
                  <strong>Validation notes ({{ aiStore.previewWarnings.length }}):</strong>
                  <ul>
                    <li v-for="(w, i) in aiStore.previewWarnings.slice(0, 5)" :key="i">{{ w }}</li>
                  </ul>
                </div>
              </div>

              <div v-if="haDevicesInPreview.length > 0" class="ha-bindings">
                <div class="ha-bindings__header">
                  <strong class="field-label">Smart Device HA Bindings ({{ haDevicesInPreview.length }})</strong>
                  <div class="ha-bindings__meta">
                    <span class="ha-live-badge" :class="{ 'ha-live-badge--live': liveEntitiesStatus.live }">
                      {{ liveEntitiesStatus.live ? `Live HA (${liveEntitiesStatus.count})` : 'Fallback list' }}
                    </span>
                    <button
                      type="button"
                      class="ha-refresh-btn"
                      :disabled="liveEntitiesStatus.refreshing"
                      title="Reload live Home Assistant entities"
                      aria-label="Reload live Home Assistant entities"
                      @click="refreshLiveHaEntities"
                    >
                      <ProviderIcon name="refresh" :size="13" />
                    </button>
                  </div>
                </div>

                <div class="binding-list">
                  <div v-for="item in haDevicesInPreview" :key="item.id" class="binding-card">
                    <div class="binding-card__head">
                      <span class="binding-name">{{ item.name || item.catalogId }}</span>
                      <span class="binding-type">{{ getEntityFieldHints(item.catalogId).primaryLabel }}</span>
                    </div>

                    <EntitySelector
                      :model-value="item.haEntityId ?? ''"
                      :placeholder="getEntityFieldHints(item.catalogId).placeholder"
                      :preferred-domain="getEntityFieldHints(item.catalogId).preferredDomain"
                      :preferred-keywords="getEntityFieldHints(item.catalogId).preferredKeywords"
                      :fallback-entities="fallbackHaEntities"
                      theme="dark"
                      teleport-dropdown
                      clearable
                      @update:model-value="(val) => onPreviewPrimaryEntityChange(item, val)"
                      @entities-loaded="onEntitiesLoaded"
                    />

                    <!-- Optional linked illuminance entity for combo motion+light (#106) -->
                    <div v-if="getEntityFieldHints(item.catalogId).isMotionLightSensor" class="binding-sub">
                      <span class="binding-sub__label">
                        <ProviderIcon name="sun" :size="12" />
                        Illuminance
                      </span>
                      <EntitySelector
                        :model-value="item.illuminanceEntityId ?? ''"
                        placeholder="Optional sensor.* illuminance / lux"
                        preferred-domain="sensor"
                        :preferred-keywords="['illuminance', 'lux', 'light_level']"
                        :fallback-entities="fallbackHaEntities"
                        theme="dark"
                        teleport-dropdown
                        clearable
                        @update:model-value="(val) => { item.illuminanceEntityId = val.trim() || null }"
                      />
                    </div>

                    <!-- Optional linked battery entity for motion sensors (#104/#106) -->
                    <div v-if="getEntityFieldHints(item.catalogId).isMotionSensor" class="binding-sub">
                      <span class="binding-sub__label">
                        <ProviderIcon name="battery" :size="12" />
                        Battery
                      </span>
                      <EntitySelector
                        :model-value="item.batteryEntityId ?? ''"
                        placeholder="Optional sensor.* battery %"
                        preferred-domain="sensor"
                        :preferred-keywords="['battery']"
                        :fallback-entities="fallbackHaEntities"
                        theme="dark"
                        teleport-dropdown
                        clearable
                        @update:model-value="(val) => { item.batteryEntityId = val.trim() || null }"
                      />
                    </div>

                    <!-- Optional controlled light entity for wall switches -->
                    <div v-if="getEntityFieldHints(item.catalogId).isSwitchDevice" class="binding-sub">
                      <span class="binding-sub__label">
                        <ProviderIcon name="link" :size="12" />
                        Controls
                      </span>
                      <EntitySelector
                        :model-value="item.controlsEntityId ?? ''"
                        placeholder="Optional light.* controlled by this switch"
                        preferred-domain="light"
                        :fallback-entities="fallbackHaEntities"
                        theme="dark"
                        teleport-dropdown
                        clearable
                        @update:model-value="(val) => { item.controlsEntityId = val.trim() || null }"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <label class="replace-opt">
              <input v-model="replaceExisting" type="checkbox" />
              <span>Replace existing walls, rooms, and furniture on canvas (undoable with Ctrl+Z)</span>
            </label>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" @click="step = 2">
                <ProviderIcon name="arrow-left" :size="14" />
                Edit prompt
              </button>
              <button type="button" class="btn btn--primary" @click="applyPreviewToCanvas">
                <ProviderIcon name="check" :size="14" />
                Apply to canvas
              </button>
            </div>
          </div>

          <!-- STEP 4: Applied with Atomic Undo & 3D Visualizer Export CTA -->
          <div v-else-if="step === 4" class="wiz-step">
            <div class="apply-success">
              <h3 class="inline-row">
                <ProviderIcon name="check" :size="16" />
                <span>Applied to floor plan</span>
              </h3>
              <p>{{ applyMessage }}</p>
              <p class="wiz-hint">
                Everything was applied as a single undoable batch — press <strong>Ctrl+Z</strong> or click Undo apply below to revert.
                Save your home before opening the 3D Visualizer.
              </p>
            </div>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" :disabled="!aiStore.canUndo" @click="handleUndoApplied">
                <ProviderIcon name="undo" :size="14" />
                Undo apply
              </button>
              <button type="button" class="btn btn--secondary" @click="aiStore.closeWizard()">
                Continue editing in 2D
              </button>
              <button type="button" class="btn btn--success" @click="handleSaveAndPreview3D">
                <ProviderIcon name="cube" :size="14" />
                Save and preview in 3D
              </button>
            </div>
          </div>
        </div>
        <!-- Drag-resize handles (right edge, bottom edge, bottom-right corner) -->
        <div
          v-if="!aiStore.wizardMaximized"
          class="wiz-resize-e"
          title="Drag to resize width"
          @pointerdown="startWizardResize('x', $event)"
        />
        <div
          v-if="!aiStore.wizardMaximized"
          class="wiz-resize-s"
          title="Drag to resize height"
          @pointerdown="startWizardResize('y', $event)"
        />
        <div
          v-if="!aiStore.wizardMaximized"
          class="wiz-resize-se"
          title="Drag to resize window"
          @pointerdown="startWizardResize('xy', $event)"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wiz-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(7, 9, 14, 0.76);
  z-index: 9500;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: all;
}

.wiz-modal {
  position: relative;
  width: 920px;
  max-width: 96vw;
  max-height: 94vh;
  background: var(--ai-bg-surface);
  border: 1px solid var(--ai-border-strong);
  border-radius: var(--ai-r-lg);
  color: var(--ai-ink);
  font-family: var(--ai-font-sans);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--ai-shadow-modal);
}

.wiz-modal--resizing {
  user-select: none;
}

.inline-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.wiz-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ai-ink);
}

.wiz-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wiz-icon-btn {
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border);
  color: var(--ai-ink-secondary);
  border-radius: var(--ai-r-sm);
  width: 28px;
  height: 28px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.wiz-icon-btn:hover {
  background: var(--ai-bg-hover);
  color: var(--ai-ink);
}

.wiz-resize-e {
  position: absolute;
  top: 12px;
  right: 0;
  bottom: 16px;
  width: 6px;
  cursor: ew-resize;
}

.wiz-resize-s {
  position: absolute;
  left: 12px;
  right: 16px;
  bottom: 0;
  height: 6px;
  cursor: ns-resize;
}

.wiz-resize-se {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  background: linear-gradient(135deg, transparent 50%, var(--ai-border-strong) 50%, var(--ai-border-strong) 65%, transparent 65%, transparent 78%, var(--ai-border-strong) 78%);
  opacity: 0.75;
}

.wiz-resize-se:hover {
  opacity: 1;
}

.wiz-header {
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--ai-border);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  background: var(--ai-bg-panel);
}

.wiz-steps {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ai-ink-muted);
}

.wiz-steps span.active {
  color: var(--ai-accent-ink);
  font-weight: 600;
}

.wiz-steps span.done {
  color: var(--ai-success-ink);
}

.wiz-close {
  background: none;
  border: none;
  color: var(--ai-ink-muted);
  padding: 4px;
  border-radius: var(--ai-r-sm);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.wiz-close:hover {
  color: var(--ai-ink);
  background: var(--ai-bg-elevated);
}

.wiz-body {
  flex: 1;
  min-height: 0;
  padding: 18px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wiz-step {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wiz-step--preview {
  flex: 1;
  min-height: 0;
}

.preview-layout {
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1;
  min-height: 0;
}

.preview-layout--split {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(300px, 1fr);
  gap: 16px;
  align-items: start;
}

.preview-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.wiz-desc,
.wiz-muted,
.wiz-hint {
  margin: 0;
  font-size: 13px;
  color: var(--ai-ink-muted);
  line-height: 1.5;
}

.wiz-desc strong,
.wiz-hint strong {
  color: var(--ai-ink-secondary);
}

.ha-ai-callout {
  background: var(--ai-success-bg);
  border: 1px solid var(--ai-success-border);
  border-radius: var(--ai-r-md);
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--ai-success-ink);
  flex-wrap: wrap;
}

.area-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.area-chip {
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-sm);
  padding: 6px 11px;
  font-size: 13px;
  color: var(--ai-ink-secondary);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.area-chip:hover {
  background: var(--ai-bg-elevated);
  border-color: var(--ai-border-strong);
}

.area-chip input[type='checkbox'] {
  accent-color: var(--ai-accent);
}

.topo-summary {
  font-size: 13px;
  color: var(--ai-accent-ink);
  font-variant-numeric: tabular-nums;
}

.mode-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mode-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  color: var(--ai-ink-secondary);
  border-radius: var(--ai-r-sm);
  padding: 8px 13px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.mode-tabs button:hover {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink);
}

.mode-tabs button.active {
  background: var(--ai-accent-soft);
  border-color: var(--ai-accent-hover);
  color: var(--ai-ink);
  font-weight: 600;
}

.mode-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ai-ink-secondary);
}

.wiz-textarea,
.wiz-input,
.wiz-select {
  background: var(--ai-bg-input);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-sm);
  color: var(--ai-ink);
  padding: 9px 11px;
  font-size: 13px;
  font-family: var(--ai-font-sans);
  width: 100%;
  box-sizing: border-box;
  line-height: 1.5;
}

.wiz-textarea:focus,
.wiz-input:focus {
  outline: none;
  border-color: var(--ai-accent-hover);
}

.voice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.img-mode-radios {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  color: var(--ai-ink-secondary);
}

.img-mode-radios label {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.img-mode-radios input[type='radio'] {
  accent-color: var(--ai-accent);
}

.upload-zone {
  border: 1px dashed var(--ai-border-strong);
  background: var(--ai-bg-panel);
  border-radius: var(--ai-r-md);
  padding: 18px;
  text-align: center;
  font-size: 13px;
  color: var(--ai-ink-secondary);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.upload-zone:hover {
  border-color: var(--ai-accent-hover);
  background: var(--ai-bg-elevated);
}

.upload-zone input {
  display: none;
}

.img-thumb {
  max-height: 150px;
  object-fit: contain;
  border-radius: var(--ai-r-sm);
  border: 1px solid var(--ai-border);
  background: var(--ai-bg-canvas);
}

.warn-list {
  background: var(--ai-warn-bg);
  border: 1px solid var(--ai-warn-border);
  border-radius: var(--ai-r-sm);
  padding: 9px 12px;
  font-size: 12px;
  color: var(--ai-warn-ink);
}

.warn-list ul {
  margin: 4px 0 0;
  padding-left: 16px;
}

.ha-bindings {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.ha-bindings__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ha-bindings__meta {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ha-live-badge {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--ai-warn-bg);
  border: 1px solid var(--ai-warn-border);
  color: var(--ai-warn-ink);
  font-variant-numeric: tabular-nums;
}

.ha-live-badge--live {
  background: var(--ai-success-bg);
  border-color: var(--ai-success-border);
  color: var(--ai-success-ink);
}

.ha-refresh-btn {
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border);
  color: var(--ai-ink-secondary);
  border-radius: 4px;
  padding: 4px 7px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ha-refresh-btn:hover:not(:disabled) {
  background: var(--ai-bg-hover);
  color: var(--ai-ink);
}

.binding-list {
  max-height: 390px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 4px;
}

.binding-card {
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-md);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.binding-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.binding-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ai-ink);
}

.binding-type {
  font-size: 11px;
  color: var(--ai-ink-muted);
  white-space: nowrap;
}

.binding-sub {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 6px;
  align-items: center;
}

.binding-sub__label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--ai-ink-muted);
}

.replace-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ai-ink-secondary);
  cursor: pointer;
}

.replace-opt input[type='checkbox'] {
  accent-color: var(--ai-accent);
}

.apply-success {
  background: var(--ai-success-bg);
  border: 1px solid var(--ai-success-border);
  border-radius: var(--ai-r-md);
  padding: 14px 16px;
}

.apply-success h3 {
  margin: 0 0 6px;
  color: var(--ai-success-ink);
  font-size: 15px;
}

.wiz-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border-radius: var(--ai-r-sm);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.14s ease, border-color 0.14s ease, transform 0.08s ease;
}

.btn:active:not(:disabled) {
  transform: translateY(1px);
}

.btn:focus-visible,
.wiz-icon-btn:focus-visible,
.wiz-close:focus-visible,
.mode-tabs button:focus-visible,
.ha-refresh-btn:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 2px;
}

.btn--primary {
  background: var(--ai-accent);
  color: #ffffff;
}

.btn--primary:hover:not(:disabled) {
  background: var(--ai-accent-hover);
}

.btn--secondary {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink);
  border-color: var(--ai-border-strong);
}

.btn--secondary:hover:not(:disabled) {
  background: var(--ai-bg-hover);
}

.btn--success {
  background: var(--ai-success-hover);
  color: #ffffff;
}

.btn--success:hover:not(:disabled) {
  background: var(--ai-success);
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
