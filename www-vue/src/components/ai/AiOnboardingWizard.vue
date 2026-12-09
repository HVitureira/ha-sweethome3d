<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { loadCatalogIndex } from '@/ai/catalogIndex'
import { mapToAiUiError, type AiRecoveryActionId } from '@/ai/errors'
import { generateQuickAutoLayoutFromHa } from '@/ai/haMatcher'
import { HOME_SPEC_JSON_SCHEMA, type HomeSpec } from '@/ai/homeSpec'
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
import { buildHomeSpecMessages } from '@/ai/prompts'
import { runWithSpecRepairLoop } from '@/ai/repairLoop'
import { compileHomeSpecToSh3d, getActiveSh3dHome } from '@/ai/sh3dCompiler'
import { isVoiceInputSupported, startVoiceDictation, type VoiceSession } from '@/ai/voiceInput'
import { normalizeHomeName, useUnityExport } from '@/composables/useUnityExport'
import { useAiStore } from '@/stores/aiStore'
import AiErrorBanner from './AiErrorBanner.vue'
import AiProgressStepper from './AiProgressStepper.vue'
import BlueprintPreview from './BlueprintPreview.vue'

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

const haEntityOptions = computed(() => aiStore.topology?.entities ?? [])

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
  const filteredTopo =
    selectedAreaIds.value.length > 0 && topo.areas.length > 0
      ? {
          ...topo,
          areas: topo.areas.filter((a) => selectedAreaIds.value.includes(a.area_id)),
        }
      : topo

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
    let messages = buildHomeSpecMessages({
      userPrompt: prompt,
      catalog,
      topology: aiStore.topology,
      selectedAreaIds: selectedAreaIds.value,
    })

    // Optional privacy label anonymization before cloud LLM calls
    const anonymize = Boolean(aiStore.config?.anonymizeLabels && aiStore.config?.provider !== 'ollama' && aiStore.config?.provider !== 'home_assistant')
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

    const enableTools = !anonymizer && (aiStore.topology?.entities.length ?? 0) > 250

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
      <div class="wiz-modal">
        <header class="wiz-header">
          <div>
            <h2>✨ AI Smart-Home Authoring Wizard</h2>
            <div class="wiz-steps">
              <span :class="{ active: step === 1, done: step > 1 }">1. HA Topology</span>
              <span :class="{ active: step === 2, done: step > 2 }">2. Describe / Sketch</span>
              <span :class="{ active: step === 3, done: step > 3 }">3. Blueprint Preview</span>
              <span :class="{ active: step === 4 }">4. Apply &amp; 3D Export</span>
            </div>
          </div>
          <button type="button" class="wiz-close" aria-label="Close" @click="aiStore.closeWizard()">×</button>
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
              <span>🤖 Home Assistant AI Task detected (<code>{{ aiStore.topology?.aiTasks[0]?.entity_id }}</code>) — zero API key needed!</span>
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
              <button type="button" class="btn btn--secondary" @click="aiStore.refreshTopology()">↻ Refresh HA</button>
              <button type="button" class="btn btn--primary" @click="step = 2">Next: Input Mode →</button>
            </div>
          </div>

          <!-- STEP 2: Describe / Voice / Sketch / Quick Auto-Layout -->
          <div v-else-if="step === 2" class="wiz-step">
            <div class="mode-tabs">
              <button type="button" :class="{ active: inputMode === 'text' }" @click="inputMode = 'text'">
                ✍ Describe / Voice
              </button>
              <button type="button" :class="{ active: inputMode === 'image' }" @click="inputMode = 'image'">
                📐 Floor Plan / Photo
              </button>
              <button type="button" :class="{ active: inputMode === 'quick' }" @click="inputMode = 'quick'">
                ⚡ Quick Auto-Layout (No AI)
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
                  {{ listening ? '⏹ Stop Dictation' : '🎙 Voice Input' }}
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
                  <span>Floor Plan / Hand Sketch (2-stage geometry + HA devices)</span>
                </label>
                <label>
                  <input v-model="aiStore.preservedImageMode" type="radio" value="room_photo" />
                  <span>Room Photo (single-room furnishing; approximate dimensions)</span>
                </label>
              </div>

              <label class="upload-zone">
                <input type="file" accept="image/*" @change="onFileSelected" />
                <span v-if="!aiStore.preservedImage">Click to upload floor plan, hand-drawn sketch, or room photo (auto-resized ≤1536px)</span>
                <span v-else>
                  ✓ Image ready ({{ aiStore.preservedImage.width }}×{{ aiStore.preservedImage.height }} ·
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
                Generate a clean, wall-joined multi-room floor plan directly from your selected Home Assistant areas and smart devices —
                <strong>100% deterministic, instant, and requires zero AI API keys</strong>.
              </p>
            </div>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" @click="step = 1">← Back</button>
              <button
                v-if="inputMode === 'quick'"
                type="button"
                class="btn btn--primary"
                @click="runQuickAutoLayout"
              >
                ⚡ Generate Quick Layout
              </button>
              <button
                v-else
                type="button"
                class="btn btn--primary"
                :disabled="aiStore.busy"
                @click="runAiGeneration"
              >
                ✨ Generate Blueprint
              </button>
            </div>
          </div>

          <!-- STEP 3: 2D SVG Blueprint Preview & HA Binding Review -->
          <div v-else-if="step === 3 && aiStore.previewSpec" class="wiz-step">
            <BlueprintPreview :spec="aiStore.previewSpec" height="270px" />

            <div v-if="aiStore.previewWarnings.length > 0" class="warn-list">
              <strong>Validation notes ({{ aiStore.previewWarnings.length }}):</strong>
              <ul>
                <li v-for="(w, i) in aiStore.previewWarnings.slice(0, 5)" :key="i">{{ w }}</li>
              </ul>
            </div>

            <div v-if="haDevicesInPreview.length > 0" class="ha-bindings">
              <strong class="field-label">Smart Device HA Bindings ({{ haDevicesInPreview.length }})</strong>
              <div class="binding-list">
                <div v-for="item in haDevicesInPreview" :key="item.id" class="binding-row">
                  <span class="binding-name">{{ item.name || item.catalogId }}</span>
                  <select v-model="item.haEntityId" class="wiz-select">
                    <option :value="null">— Unbound —</option>
                    <option v-for="e in haEntityOptions" :key="e.entity_id" :value="e.entity_id">
                      {{ e.entity_id }} ({{ e.name }})
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <label class="replace-opt">
              <input v-model="replaceExisting" type="checkbox" />
              <span>Replace existing walls/rooms/furniture on canvas (can be reverted with Ctrl+Z)</span>
            </label>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" @click="step = 2">← Edit Prompt</button>
              <button type="button" class="btn btn--primary" @click="applyPreviewToCanvas">
                ✓ Apply to SweetHome3D Canvas
              </button>
            </div>
          </div>

          <!-- STEP 4: Applied with Atomic Undo & 3D Visualizer Export CTA -->
          <div v-else-if="step === 4" class="wiz-step">
            <div class="apply-success">
              <h3>✅ Applied to Floor Plan</h3>
              <p>{{ applyMessage }}</p>
              <p class="wiz-hint">
                Everything was applied as a single undoable batch — press <strong>Ctrl+Z</strong> or click Undo below to revert cleanly.
                Remember to save your home before opening the 3D Visualizer.
              </p>
            </div>

            <div class="wiz-footer">
              <button type="button" class="btn btn--secondary" :disabled="!aiStore.canUndo" @click="handleUndoApplied">
                ↩ Undo Apply
              </button>
              <button type="button" class="btn btn--secondary" @click="aiStore.closeWizard()">
                Continue Editing in 2D
              </button>
              <button type="button" class="btn btn--success" @click="handleSaveAndPreview3D">
                📦 Save &amp; Preview in 3D Visualizer
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wiz-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 10, 22, 0.72);
  z-index: 9500;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: all;
}

.wiz-modal {
  width: 720px;
  max-width: 94vw;
  max-height: 90vh;
  background: #17182c;
  border: 1px solid #3c4270;
  border-radius: 10px;
  color: #dde3ff;
  font-family: system-ui, sans-serif;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.55);
}

.wiz-header {
  padding: 16px 20px 12px;
  border-bottom: 1px solid #2d3154;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  background: #1d1f38;
}

.wiz-header h2 {
  margin: 0 0 8px;
  font-size: 17px;
  color: #ffffff;
}

.wiz-steps {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: #7c85ab;
}

.wiz-steps span.active { color: #8ab4ff; font-weight: 700; }
.wiz-steps span.done { color: #6ee7b7; }

.wiz-close {
  background: none;
  border: none;
  color: #9ba4cc;
  font-size: 22px;
  cursor: pointer;
  line-height: 1;
}

.wiz-body {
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

.wiz-desc,
.wiz-muted,
.wiz-hint {
  margin: 0;
  font-size: 12px;
  color: #a1abd2;
  line-height: 1.5;
}

.ha-ai-callout {
  background: #17342b;
  border: 1px solid #2c6d56;
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: #c3fae0;
}

.area-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.area-chip {
  background: #232645;
  border: 1px solid #3a4070;
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.topo-summary {
  font-size: 12px;
  color: #8ab4ff;
}

.mode-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mode-tabs button {
  background: #222542;
  border: 1px solid #3b4070;
  color: #b4bee6;
  border-radius: 6px;
  padding: 7px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.mode-tabs button.active {
  background: #334cb0;
  border-color: #6985ff;
  color: #ffffff;
}

.mode-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: #9ba6cf;
}

.wiz-textarea,
.wiz-input,
.wiz-select {
  background: #101226;
  border: 1px solid #383e6a;
  border-radius: 6px;
  color: #e6ebff;
  padding: 9px 11px;
  font-size: 13px;
  font-family: system-ui, sans-serif;
  width: 100%;
  box-sizing: border-box;
}

.voice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.img-mode-radios {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}

.img-mode-radios label {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.upload-zone {
  border: 1px dashed #4e5a96;
  background: #131630;
  border-radius: 8px;
  padding: 16px;
  text-align: center;
  font-size: 12px;
  color: #a9b7e8;
  cursor: pointer;
}

.upload-zone input {
  display: none;
}

.img-thumb {
  max-height: 150px;
  object-fit: contain;
  border-radius: 6px;
  border: 1px solid #313863;
  background: #0d0f20;
}

.warn-list {
  background: #2b2416;
  border: 1px solid #7d6229;
  border-radius: 6px;
  padding: 8px 12px;
  font-size: 11px;
  color: #fde68a;
}

.warn-list ul {
  margin: 4px 0 0;
  padding-left: 16px;
}

.ha-bindings {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.binding-list {
  max-height: 135px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.binding-row {
  display: grid;
  grid-template-columns: 1fr 1.4fr;
  gap: 8px;
  align-items: center;
  font-size: 12px;
}

.replace-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #c7d1f5;
  cursor: pointer;
}

.apply-success {
  background: #163329;
  border: 1px solid #2b6b54;
  border-radius: 8px;
  padding: 14px 16px;
}

.apply-success h3 {
  margin: 0 0 6px;
  color: #86efac;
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
  padding: 8px 16px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border: none;
}

.btn--primary { background: #3a5fff; color: #fff; }
.btn--primary:hover:not(:disabled) { background: #5273ff; }
.btn--secondary { background: #26294a; color: #ccd4f5; border: 1px solid #41487a; }
.btn--success { background: #2e8b57; color: #fff; }
.btn--success:hover { background: #37a165; }
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
</style>
