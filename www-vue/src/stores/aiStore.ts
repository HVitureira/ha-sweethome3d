import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { AiUiError, ModelOption } from '@/ai/errors'
import type { HaTopology } from '@/ai/haMatcher'
import type { HomePatch, HomeSpec } from '@/ai/homeSpec'
import {
  AiClientError,
  fetchHaTopology,
  fetchLlmConfig,
  fetchProviderModels,
  listHomeSnapshots,
  type HomeSnapshotEntry,
  type PublicLlmConfig,
} from '@/ai/llmService'
import type { PreprocessedImage } from '@/ai/multimodal'

export interface AiChatTurn {
  id: string
  timestamp: string
  role: 'user' | 'assistant'
  text: string
  patch?: HomePatch | null
  applied?: boolean
  warnings?: string[]
}

export interface UndoHistoryEntry {
  id: string
  label: string
  timestamp: string
  undo: () => void
}

const IDB_NAME = 'hasweethome3d-ai-history'
const IDB_STORE = 'turns'
const UI_SIZE_STORAGE_KEY = 'hasweethome3d-ai-ui-size'

export const AI_UI_SIZE_BOUNDS = {
  drawerMin: 340,
  drawerMax: 780,
  drawerDefault: 440,
  wizardMinW: 640,
  wizardMaxW: 1600,
  wizardDefaultW: 920,
  wizardMinH: 520,
  wizardMaxH: 1200,
  wizardDefaultH: 720,
} as const

export function clampDrawerWidth(width: number): number {
  if (!Number.isFinite(width)) return AI_UI_SIZE_BOUNDS.drawerDefault
  return Math.round(Math.max(AI_UI_SIZE_BOUNDS.drawerMin, Math.min(AI_UI_SIZE_BOUNDS.drawerMax, width)))
}

export function clampWizardWidth(width: number): number {
  if (!Number.isFinite(width)) return AI_UI_SIZE_BOUNDS.wizardDefaultW
  return Math.round(Math.max(AI_UI_SIZE_BOUNDS.wizardMinW, Math.min(AI_UI_SIZE_BOUNDS.wizardMaxW, width)))
}

export function clampWizardHeight(height: number): number {
  if (!Number.isFinite(height)) return AI_UI_SIZE_BOUNDS.wizardDefaultH
  return Math.round(Math.max(AI_UI_SIZE_BOUNDS.wizardMinH, Math.min(AI_UI_SIZE_BOUNDS.wizardMaxH, height)))
}

function loadSavedUiSizes(): { drawerWidth: number; wizardWidth: number; wizardHeight: number } {
  const defaults = {
    drawerWidth: AI_UI_SIZE_BOUNDS.drawerDefault,
    wizardWidth: AI_UI_SIZE_BOUNDS.wizardDefaultW,
    wizardHeight: AI_UI_SIZE_BOUNDS.wizardDefaultH,
  }
  if (typeof localStorage === 'undefined') return defaults
  try {
    const raw = localStorage.getItem(UI_SIZE_STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      drawerWidth: clampDrawerWidth(Number(parsed.drawerWidth ?? defaults.drawerWidth)),
      wizardWidth: clampWizardWidth(Number(parsed.wizardWidth ?? defaults.wizardWidth)),
      wizardHeight: clampWizardHeight(Number(parsed.wizardHeight ?? defaults.wizardHeight)),
    }
  } catch {
    return defaults
  }
}

function persistUiSizes(sizes: { drawerWidth: number; wizardWidth: number; wizardHeight: number }): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(UI_SIZE_STORAGE_KEY, JSON.stringify(sizes))
  } catch {
    // ignore storage quota errors
  }
}

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function persistTurnToIdb(turn: AiChatTurn): Promise<void> {
  const db = await openHistoryDb()
  if (!db) return
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(JSON.parse(JSON.stringify(turn)))
  } catch {
    // ignore IndexedDB quota errors
  } finally {
    db.close()
  }
}

async function loadTurnsFromIdb(): Promise<AiChatTurn[]> {
  const db = await openHistoryDb()
  if (!db) return []
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).getAll()
      req.onsuccess = () => {
        const items = (Array.isArray(req.result) ? req.result : []) as AiChatTurn[]
        items.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        resolve(items.slice(-40))
      }
      req.onerror = () => resolve([])
      tx.oncomplete = () => db.close()
    } catch {
      db.close()
      resolve([])
    }
  })
}

async function clearTurnsInIdb(): Promise<void> {
  const db = await openHistoryDb()
  if (!db) return
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).clear()
  } catch {
    // ignore
  } finally {
    db.close()
  }
}

export function createSessionId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  }
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`
}

export const useAiStore = defineStore('ai', () => {
  // Per-conversation session identifier (regenerated on new Wizard run or clearing Co-Editor chat)
  const sessionId = ref<string>(createSessionId())

  // Provider & HA registry state
  const config = ref<PublicLlmConfig | null>(null)
  const configLoading = ref(false)
  const availableModels = ref<ModelOption[]>([])
  const modelsLoading = ref(false)

  const topology = ref<HaTopology | null>(null)
  const topologyLoading = ref(false)
  const topologyError = ref<AiUiError | null>(null)

  // UI surface visibility & persisted sizing (observed by ExportButtons.vue to avoid overlap)
  const initialSizes = loadSavedUiSizes()
  const wizardOpen = ref(false)
  const drawerOpen = ref(false)
  const drawerWidth = ref(initialSizes.drawerWidth)
  const wizardWidth = ref(initialSizes.wizardWidth)
  const wizardHeight = ref(initialSizes.wizardHeight)
  const wizardMaximized = ref(false)

  // Staged progress, elapsed timer, slow-model cue & AbortController
  const busy = ref(false)
  const stageSteps = ref<string[]>([])
  const activeStepIndex = ref(0)
  const stageLabel = ref('')
  const elapsedSec = ref(0)
  const showSlowCue = ref(false)
  const lastError = ref<AiUiError | null>(null)

  let abortCtrl: AbortController | null = null
  let timerHandle: ReturnType<typeof setInterval> | null = null
  let lastDeltaAt = 0

  // Preserved user inputs (never lost on error or cancel)
  const preservedPrompt = ref('')
  const preservedScaleAnchor = ref('')
  const preservedImage = ref<PreprocessedImage | null>(null)
  const preservedImageMode = ref<'floorplan' | 'room_photo'>('floorplan')

  // Preview, diff & history state
  const previewSpec = ref<HomeSpec | null>(null)
  const previewPatch = ref<HomePatch | null>(null)
  const previewWarnings = ref<string[]>([])
  const isPartialPreview = ref(false)
  const turns = ref<AiChatTurn[]>([])
  const turnsLoaded = ref(false)
  const undoStack = ref<UndoHistoryEntry[]>([])
  const snapshots = ref<HomeSnapshotEntry[]>([])

  const hasHaAiTask = computed(() => (topology.value?.aiTasks?.length ?? 0) > 0)
  const isConfigured = computed(() => Boolean(config.value?.configured))
  const canUndo = computed(() => undoStack.value.length > 0)

  async function refreshConfig(): Promise<PublicLlmConfig | null> {
    configLoading.value = true
    try {
      config.value = await fetchLlmConfig()
      return config.value
    } catch {
      return null
    } finally {
      configLoading.value = false
    }
  }

  async function refreshModels(draft?: Record<string, unknown>): Promise<ModelOption[]> {
    modelsLoading.value = true
    try {
      availableModels.value = await fetchProviderModels(draft)
      return availableModels.value
    } catch {
      return availableModels.value
    } finally {
      modelsLoading.value = false
    }
  }

  async function refreshTopology(): Promise<HaTopology | null> {
    topologyLoading.value = true
    topologyError.value = null
    try {
      topology.value = await fetchHaTopology()
      return topology.value
    } catch (err) {
      if (err instanceof AiClientError) {
        topologyError.value = err.uiError
      }
      return null
    } finally {
      topologyLoading.value = false
    }
  }

  async function refreshSnapshots(homeId: string): Promise<void> {
    try {
      snapshots.value = await listHomeSnapshots(homeId)
    } catch {
      snapshots.value = []
    }
  }

  function startOperation(steps: string[], initialLabel?: string): AbortSignal {
    stopOperation()
    lastError.value = null
    busy.value = true
    stageSteps.value = steps
    activeStepIndex.value = 0
    stageLabel.value = initialLabel ?? steps[0] ?? 'Working…'
    elapsedSec.value = 0
    showSlowCue.value = false
    lastDeltaAt = Date.now()
    abortCtrl = new AbortController()

    const startedAt = Date.now()
    timerHandle = setInterval(() => {
      elapsedSec.value = Math.floor((Date.now() - startedAt) / 1000)
      if (Date.now() - lastDeltaAt >= 12000) {
        showSlowCue.value = true
      }
    }, 500)

    return abortCtrl.signal
  }

  function advanceStage(stepIndex: number, label?: string): void {
    activeStepIndex.value = Math.max(0, Math.min(stepIndex, Math.max(0, stageSteps.value.length - 1)))
    if (label) {
      stageLabel.value = label
    } else if (stageSteps.value[activeStepIndex.value]) {
      stageLabel.value = stageSteps.value[activeStepIndex.value]
    }
  }

  function noteTokenDelta(): void {
    lastDeltaAt = Date.now()
    showSlowCue.value = false
  }

  function stopOperation(): void {
    busy.value = false
    showSlowCue.value = false
    if (timerHandle !== null) {
      clearInterval(timerHandle)
      timerHandle = null
    }
    abortCtrl = null
  }

  function cancelActiveRequest(): void {
    if (abortCtrl) {
      abortCtrl.abort()
    }
    stopOperation()
  }

  function openWizard(): void {
    drawerOpen.value = false
    wizardOpen.value = true
  }

  function closeWizard(): void {
    wizardOpen.value = false
  }

  function setDrawerWidth(width: number): void {
    drawerWidth.value = clampDrawerWidth(width)
    persistUiSizes({
      drawerWidth: drawerWidth.value,
      wizardWidth: wizardWidth.value,
      wizardHeight: wizardHeight.value,
    })
  }

  function setWizardSize(width: number, height: number): void {
    wizardMaximized.value = false
    wizardWidth.value = clampWizardWidth(width)
    wizardHeight.value = clampWizardHeight(height)
    persistUiSizes({
      drawerWidth: drawerWidth.value,
      wizardWidth: wizardWidth.value,
      wizardHeight: wizardHeight.value,
    })
  }

  function toggleWizardMaximized(): void {
    wizardMaximized.value = !wizardMaximized.value
  }

  function toggleDrawer(): void {
    if (wizardOpen.value) wizardOpen.value = false
    drawerOpen.value = !drawerOpen.value
  }

  function openAssistantSmart(): void {
    // Open Wizard if the active home is empty; otherwise toggle Co-Editing Drawer
    const homes = window.application?.getHomes?.()
    const home = homes && homes.length > 0 ? homes[homes.length - 1] : null
    const wallCount = home?.getWalls?.()?.length ?? 0
    const roomCount = home?.getRooms?.()?.length ?? 0
    const furnCount = home?.getFurniture?.()?.length ?? 0
    if (wallCount === 0 && roomCount === 0 && furnCount === 0) {
      openWizard()
    } else {
      toggleDrawer()
    }
  }

  async function ensureTurnsLoaded(): Promise<void> {
    if (turnsLoaded.value) return
    turnsLoaded.value = true
    turns.value = await loadTurnsFromIdb()
  }

  async function appendTurn(turn: Omit<AiChatTurn, 'id' | 'timestamp'>): Promise<AiChatTurn> {
    const full: AiChatTurn = {
      ...turn,
      id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    }
    turns.value.push(full)
    if (turns.value.length > 40) {
      turns.value = turns.value.slice(-40)
    }
    await persistTurnToIdb(full)
    return full
  }

  function resetSession(): string {
    sessionId.value = createSessionId()
    return sessionId.value
  }

  async function clearHistory(): Promise<void> {
    turns.value = []
    sessionId.value = createSessionId()
    await clearTurnsInIdb()
  }

  function pushUndo(label: string, undoFn: () => void): void {
    undoStack.value.push({
      id: `undo_${Date.now()}`,
      label,
      timestamp: new Date().toISOString(),
      undo: undoFn,
    })
    if (undoStack.value.length > 15) {
      undoStack.value.shift()
    }
  }

  function undoLastApply(): UndoHistoryEntry | null {
    const entry = undoStack.value.pop() ?? null
    if (entry) {
      entry.undo()
    }
    return entry
  }

  return {
    sessionId,
    config,
    configLoading,
    availableModels,
    modelsLoading,
    topology,
    topologyLoading,
    topologyError,
    wizardOpen,
    drawerOpen,
    drawerWidth,
    wizardWidth,
    wizardHeight,
    wizardMaximized,
    busy,
    stageSteps,
    activeStepIndex,
    stageLabel,
    elapsedSec,
    showSlowCue,
    lastError,
    preservedPrompt,
    preservedScaleAnchor,
    preservedImage,
    preservedImageMode,
    previewSpec,
    previewPatch,
    previewWarnings,
    isPartialPreview,
    turns,
    turnsLoaded,
    undoStack,
    snapshots,
    hasHaAiTask,
    isConfigured,
    canUndo,
    refreshConfig,
    refreshModels,
    refreshTopology,
    refreshSnapshots,
    startOperation,
    advanceStage,
    noteTokenDelta,
    stopOperation,
    cancelActiveRequest,
    openWizard,
    closeWizard,
    toggleDrawer,
    setDrawerWidth,
    setWizardSize,
    toggleWizardMaximized,
    openAssistantSmart,
    ensureTurnsLoaded,
    appendTurn,
    resetSession,
    clearHistory,
    pushUndo,
    undoLastApply,
  }
})
