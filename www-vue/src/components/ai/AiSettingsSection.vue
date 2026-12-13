<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import {
  mapToAiUiError,
  resolveEffectiveModel,
  type AiRecoveryActionId,
  type AiUiError,
  type ModelOption,
} from '@/ai/errors'
import {
  AiClientError,
  deleteInAppLlmSecret,
  fetchProviderModels,
  resetLlmConfigToAddon,
  saveLlmConfig,
  testLlmConnection,
  type LlmCapabilities,
  type SavedKeyInfo,
} from '@/ai/llmService'
import { useAiStore } from '@/stores/aiStore'
import AiErrorBanner from './AiErrorBanner.vue'
import ProviderIcon from './ProviderIcon.vue'

interface ProviderTile {
  id: string
  name: string
  subtitle: string
  requiresKey: boolean
}

const PRIMARY_CLOUD_PROVIDERS: ProviderTile[] = [
  { id: 'openrouter', name: 'OpenRouter', subtitle: 'Multi-model router', requiresKey: true },
  { id: 'gemini', name: 'Google Gemini', subtitle: 'Gemini Flash & Pro', requiresKey: true },
  { id: 'anthropic', name: 'Anthropic Claude', subtitle: 'Claude Sonnet & Opus', requiresKey: true },
  { id: 'openai', name: 'OpenAI', subtitle: 'GPT-4.1 & GPT-5', requiresKey: true },
]

const SECONDARY_PROVIDERS: ProviderTile[] = [
  { id: 'home_assistant', name: 'Home Assistant AI', subtitle: 'Native ai_task entity', requiresKey: false },
  { id: 'opencode', name: 'OpenCode Zen', subtitle: 'Shared OpenCode key', requiresKey: true },
  { id: 'opencode_go', name: 'OpenCode Go', subtitle: 'Subscription endpoint', requiresKey: true },
  { id: 'ollama', name: 'Ollama', subtitle: 'Local or LAN models', requiresKey: false },
  { id: 'openai_compatible', name: 'Custom server', subtitle: 'OpenAI-compatible URL', requiresKey: false },
  { id: 'none', name: 'Disabled', subtitle: 'Quick Auto-Layout only', requiresKey: false },
]

const CURATED_MODEL_PREFIXES = [
  'openrouter/auto',
  'anthropic/claude-sonnet',
  'anthropic/claude-3.7',
  'google/gemini-2.5-flash',
  'google/gemini-2.5-pro',
  'openai/gpt-4.1',
  'openai/gpt-4o',
  'deepseek/deepseek',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-haiku-5',
  'claude-haiku-4-5',
  'gpt-4.1-mini',
]

const aiStore = useAiStore()

const draft = reactive({
  provider: 'none',
  apiKey: '',
  model: '',
  editorModel: '',
  baseUrl: '',
  anonymizeLabels: false,
})

const saving = ref(false)
const saveOk = ref(false)
const testing = ref(false)
const probeResult = ref<LlmCapabilities | null>(null)
const errorBanner = ref<AiUiError | null>(null)

const comboboxRef = ref<HTMLElement | null>(null)
const modelDropdownOpen = ref(false)
const modelsBusy = ref(false)
const models = ref<ModelOption[]>([])
const showAdvanced = ref(false)

const OPENCODE_PROVIDERS = new Set(['opencode', 'opencode_go'])

function sharesSavedKey(savedProvider?: string, targetProvider?: string): boolean {
  if (!savedProvider || !targetProvider) return false
  if (savedProvider === targetProvider) return true
  return OPENCODE_PROVIDERS.has(savedProvider) && OPENCODE_PROVIDERS.has(targetProvider)
}

function getSavedKeyInfo(providerId: string): SavedKeyInfo {
  const fromVault = aiStore.config?.savedKeys?.[providerId]
  if (fromVault) return fromVault
  if (aiStore.config?.hasApiKey && sharesSavedKey(aiStore.config.provider, providerId)) {
    return {
      hasApiKey: true,
      maskedApiKey: aiStore.config.maskedApiKey,
      apiKeySource: aiStore.config.apiKeySource,
    }
  }
  return { hasApiKey: false, maskedApiKey: '', apiKeySource: 'none' }
}

const draftSavedKey = computed<SavedKeyInfo>(() => getSavedKeyInfo(draft.provider))
const hasSavedKeyForDraft = computed(() => draftSavedKey.value.hasApiKey)
const canClearDraftKey = computed(
  () => draft.provider !== 'none' && draftSavedKey.value.hasApiKey && draftSavedKey.value.apiKeySource === 'in-app',
)

const savedVaultCount = computed(() => {
  const map = aiStore.config?.savedKeys
  if (!map) return aiStore.config?.hasApiKey ? 1 : 0
  let count = 0
  let countedOpenCode = false
  for (const [pid, info] of Object.entries(map)) {
    if (!info.hasApiKey) continue
    if (OPENCODE_PROVIDERS.has(pid)) {
      if (countedOpenCode) continue
      countedOpenCode = true
    }
    count++
  }
  return count
})

const activePreset = computed(() =>
  aiStore.config?.presets?.find((p) => p.id === draft.provider) ?? null,
)

const effectiveModelInfo = computed(() =>
  resolveEffectiveModel({
    provider: draft.provider,
    configuredModel: draft.model,
    availableModels: models.value,
    aiTaskEntities: aiStore.topology?.aiTasks?.map((t) => t.entity_id) ?? [],
  }),
)

function scoreModelMatch(m: ModelOption, query: string): number {
  const idLower = m.id.toLowerCase()
  const nameLower = m.name.toLowerCase()
  const curatedIdx = CURATED_MODEL_PREFIXES.findIndex((p) => idLower.startsWith(p))
  const curatedBoost = curatedIdx === -1 ? 0 : 120 - curatedIdx * 5

  if (!query) {
    return curatedBoost + (m.vision ? 15 : 0) + (m.free ? 8 : 0)
  }
  if (idLower === query) return 1000 + curatedBoost
  if (idLower.startsWith(query)) return 600 + curatedBoost
  if (nameLower.startsWith(query)) return 450 + curatedBoost
  if (idLower.includes(query)) return 260 + curatedBoost
  if (nameLower.includes(query)) return 180 + curatedBoost
  return -1
}

const allMatchingModels = computed(() => {
  const q = draft.model.trim().toLowerCase()
  const scored: Array<{ item: ModelOption; score: number }> = []
  for (const m of models.value) {
    const score = scoreModelMatch(m, q)
    if (score >= 0) scored.push({ item: m, score })
  }
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
  return scored.map((s) => s.item)
})

const filteredModels = computed(() => allMatchingModels.value.slice(0, 60))

function syncDraftFromStore() {
  const cfg = aiStore.config
  if (!cfg) return
  draft.provider = cfg.provider
  draft.apiKey = ''
  draft.model = cfg.model
  draft.editorModel = cfg.editorModel
  draft.baseUrl = cfg.baseUrl
  draft.anonymizeLabels = cfg.anonymizeLabels
  if (cfg.capabilities?.ok && (!cfg.capabilities.provider || cfg.capabilities.provider === cfg.provider)) {
    probeResult.value = cfg.capabilities
  } else {
    probeResult.value = null
  }
}

async function loadInitial() {
  await aiStore.refreshConfig()
  syncDraftFromStore()
  if (draft.provider !== 'none') {
    void loadModelsList()
  }
}

function handleDocumentPointerDown(ev: PointerEvent) {
  if (!modelDropdownOpen.value) return
  const root = comboboxRef.value
  if (root && ev.target instanceof Node && !root.contains(ev.target)) {
    modelDropdownOpen.value = false
  }
}

function handleComboboxFocusOut(ev: FocusEvent) {
  const root = comboboxRef.value
  const next = ev.relatedTarget
  if (root && (!next || !(next instanceof Node) || !root.contains(next))) {
    modelDropdownOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown, true)
  void loadInitial()
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
})

watch(
  () => draft.provider,
  (next, prev) => {
    if (prev && next !== prev) {
      probeResult.value = null
      errorBanner.value = null
      models.value = []
      modelDropdownOpen.value = false
      draft.apiKey = ''
      const matchesSaved = aiStore.config?.provider === next
      const remembered = aiStore.config?.providerModels?.[next]
      draft.baseUrl = matchesSaved ? (aiStore.config?.baseUrl ?? '') : ''
      draft.model = matchesSaved ? (aiStore.config?.model ?? '') : (remembered?.model ?? '')
      draft.editorModel = matchesSaved ? (aiStore.config?.editorModel ?? '') : (remembered?.editorModel ?? '')
      if (next !== 'none') {
        void loadModelsList()
      }
    }
  },
)

function selectProvider(providerId: string) {
  draft.provider = providerId
}

function buildDraftPayload() {
  return {
    provider: draft.provider,
    apiKey: draft.apiKey.trim() || undefined,
    model: draft.model.trim(),
    editorModel: draft.editorModel.trim(),
    baseUrl: draft.baseUrl.trim(),
    anonymizeLabels: draft.anonymizeLabels,
  }
}

async function loadModelsList() {
  if (draft.provider === 'none') return
  modelsBusy.value = true
  try {
    models.value = await fetchProviderModels(buildDraftPayload())
  } catch {
    // Non-blocking: user can still type any model ID manually or leave Automatic
  } finally {
    modelsBusy.value = false
  }
}

async function handleSave() {
  modelDropdownOpen.value = false
  saving.value = true
  errorBanner.value = null
  try {
    aiStore.config = await saveLlmConfig(buildDraftPayload())
    syncDraftFromStore()
    saveOk.value = true
    setTimeout(() => { saveOk.value = false }, 2500)
  } catch (err) {
    errorBanner.value = err instanceof AiClientError
      ? err.uiError
      : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    saving.value = false
  }
}

async function handleTest() {
  modelDropdownOpen.value = false
  testing.value = true
  errorBanner.value = null
  probeResult.value = null
  try {
    const res = await testLlmConnection(buildDraftPayload())
    probeResult.value = res
    if (aiStore.config && aiStore.config.provider === draft.provider) {
      aiStore.config = { ...aiStore.config, capabilities: res }
    }
    void loadModelsList()
  } catch (err) {
    errorBanner.value = err instanceof AiClientError
      ? err.uiError
      : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    testing.value = false
  }
}

async function handleRevertToAddon() {
  saving.value = true
  errorBanner.value = null
  try {
    aiStore.config = await resetLlmConfigToAddon()
    syncDraftFromStore()
    probeResult.value = null
  } catch (err) {
    errorBanner.value = err instanceof AiClientError
      ? err.uiError
      : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    saving.value = false
  }
}

async function handleClearInAppKey() {
  saving.value = true
  errorBanner.value = null
  const currentDraftProvider = draft.provider
  try {
    aiStore.config = await deleteInAppLlmSecret(currentDraftProvider)
    draft.apiKey = ''
    probeResult.value = null
    if (aiStore.config.provider === currentDraftProvider) {
      syncDraftFromStore()
      probeResult.value = null
    }
  } catch (err) {
    errorBanner.value = err instanceof AiClientError
      ? err.uiError
      : mapToAiUiError({ code: 'NETWORK_UNREACHABLE', detail: String(err) })
  } finally {
    saving.value = false
  }
}

function closeModelDropdown() {
  modelDropdownOpen.value = false
}

function pickModel(id: string) {
  draft.model = id
  modelDropdownOpen.value = false
}

function resetModelToAuto() {
  draft.model = ''
  modelDropdownOpen.value = false
}

async function resetModelAndRetest() {
  resetModelToAuto()
  if (
    aiStore.config &&
    aiStore.config.provider === draft.provider &&
    aiStore.config.model !== '' &&
    !draft.apiKey.trim() &&
    draft.baseUrl.trim() === aiStore.config.baseUrl
  ) {
    try {
      aiStore.config = await saveLlmConfig(buildDraftPayload())
      saveOk.value = true
      setTimeout(() => { saveOk.value = false }, 2500)
    } catch {
      // Non-fatal: still run test on the cleared draft model
    }
  }
  await handleTest()
}

function handleBannerAction(actionId: AiRecoveryActionId) {
  if (actionId === 'reset_model_auto') {
    resetModelToAuto()
    errorBanner.value = null
  } else if (actionId === 'test_connection' || actionId === 'retry') {
    void handleTest()
  } else if (actionId === 'edit_base_url') {
    errorBanner.value = null
  }
}
</script>

<template>
  <section class="ai-settings" @keydown.stop @keyup.stop>
    <div class="ai-settings__header">
      <div>
        <h3 class="section-title">AI authoring assistant</h3>
        <p class="ai-settings__sub">
          Store separate encrypted API keys for OpenRouter, Gemini, Claude, or OpenAI and switch providers without losing keys.
        </p>
      </div>
      <div class="header-badges">
        <span v-if="savedVaultCount > 0" class="vault-badge ai-tabular">
          <ProviderIcon name="key" :size="13" />
          {{ savedVaultCount }} {{ savedVaultCount === 1 ? 'key' : 'keys' }} saved
        </span>
        <span
          v-if="aiStore.config"
          class="source-badge"
          :class="`source-badge--${aiStore.config.source}`"
        >
          {{
            aiStore.config.source === 'in-app'
              ? 'In-app vault'
              : aiStore.config.source === 'addon-options'
                ? 'Add-on config'
                : 'Not configured'
          }}
        </span>
      </div>
    </div>

    <AiErrorBanner
      v-if="errorBanner"
      :error="errorBanner"
      @action="handleBannerAction"
      @dismiss="errorBanner = null"
    />

    <!-- First-class BYOK Cloud Provider Grid -->
    <div class="provider-group">
      <div class="provider-group__label">Cloud API keys (BYOK)</div>
      <div class="provider-grid provider-grid--primary" role="radiogroup" aria-label="Cloud AI providers">
        <button
          v-for="tile in PRIMARY_CLOUD_PROVIDERS"
          :key="tile.id"
          type="button"
          role="radio"
          :aria-checked="draft.provider === tile.id"
          class="provider-tile"
          :class="{ 'is-selected': draft.provider === tile.id }"
          @click="selectProvider(tile.id)"
        >
          <span class="provider-tile__icon">
            <ProviderIcon :name="tile.id" :size="18" />
          </span>
          <span class="provider-tile__body">
            <span class="provider-tile__top">
              <span class="provider-tile__name">{{ tile.name }}</span>
              <span
                v-if="getSavedKeyInfo(tile.id).hasApiKey"
                class="key-dot key-dot--saved"
                title="API key saved"
              />
            </span>
            <span class="provider-tile__sub">{{ tile.subtitle }}</span>
          </span>
        </button>
      </div>
    </div>

    <!-- Local, Home Assistant & Subscription Providers -->
    <div class="provider-group">
      <div class="provider-group__label">Local, Home Assistant and subscriptions</div>
      <div class="provider-grid provider-grid--secondary" role="radiogroup" aria-label="Local and subscription providers">
        <button
          v-for="tile in SECONDARY_PROVIDERS"
          :key="tile.id"
          type="button"
          role="radio"
          :aria-checked="draft.provider === tile.id"
          class="provider-tile provider-tile--compact"
          :class="{ 'is-selected': draft.provider === tile.id }"
          @click="selectProvider(tile.id)"
        >
          <span class="provider-tile__icon provider-tile__icon--sm">
            <ProviderIcon :name="tile.id" :size="16" />
          </span>
          <span class="provider-tile__body">
            <span class="provider-tile__top">
              <span class="provider-tile__name">{{ tile.name }}</span>
              <span
                v-if="tile.requiresKey && getSavedKeyInfo(tile.id).hasApiKey"
                class="key-dot key-dot--saved"
                title="API key saved"
              />
            </span>
            <span class="provider-tile__sub">{{ tile.subtitle }}</span>
          </span>
        </button>
      </div>
    </div>

    <!-- Custom Base URL (only for providers that support it) -->
    <label v-if="activePreset?.supportsCustomBaseUrl" class="field">
      <span class="field-label">Base URL</span>
      <input
        v-model="draft.baseUrl"
        type="url"
        class="field-input"
        :placeholder="activePreset.defaultBaseUrl || 'http://192.168.1.50:11434/v1'"
      />
    </label>

    <!-- API Key (hidden for home_assistant & disabled) -->
    <div v-if="draft.provider !== 'none' && draft.provider !== 'home_assistant'" class="field">
      <div class="field-label-row">
        <label class="field-label" for="ai-api-key-input">
          {{ activePreset?.label || 'Provider' }} API key {{ activePreset?.requiresKey ? '' : '(optional)' }}
        </label>
        <span v-if="hasSavedKeyForDraft" class="key-hint">
          <span class="key-dot key-dot--saved" />
          Saved: <code>{{ draftSavedKey.maskedApiKey }}</code>
          ({{
            draftSavedKey.apiKeySource === 'addon-options'
              ? 'Add-on config / env'
              : 'Encrypted vault'
          }}{{ aiStore.config?.provider !== draft.provider && OPENCODE_PROVIDERS.has(draft.provider) ? ' · shared OpenCode key' : '' }})
        </span>
      </div>
      <div class="key-input-row">
        <input
          id="ai-api-key-input"
          v-model="draft.apiKey"
          type="password"
          autocomplete="new-password"
          class="field-input"
          :placeholder="hasSavedKeyForDraft ? 'Leave blank to keep saved key' : `Paste ${activePreset?.label || 'provider'} API key`"
        />
        <button
          v-if="canClearDraftKey"
          type="button"
          class="btn-inline btn-inline--danger"
          :disabled="saving"
          title="Remove only this provider's saved key from the encrypted vault"
          @click="handleClearInAppKey"
        >
          <ProviderIcon name="trash" :size="14" />
          Clear key
        </button>
      </div>
    </div>

    <!-- Model (Automatic by default) with ranked searchable combobox -->
    <div v-if="draft.provider !== 'none'" class="field model-field">
      <div class="field-label-row">
        <label class="field-label" for="ai-model-combobox">Model</label>
        <span class="model-status">
          <span v-if="modelsBusy" class="inline-spin" title="Loading models" />
          <span>Active: <strong>{{ effectiveModelInfo.displayLabel }}</strong></span>
        </span>
      </div>

      <div
        ref="comboboxRef"
        class="combobox"
        @keydown.escape.stop="closeModelDropdown"
        @focusout="handleComboboxFocusOut"
      >
        <input
          id="ai-model-combobox"
          v-model="draft.model"
          type="text"
          class="field-input"
          role="combobox"
          :aria-expanded="modelDropdownOpen"
          aria-autocomplete="list"
          placeholder="Automatic (recommended) — click or type to filter models"
          @focus="modelDropdownOpen = true"
          @click="modelDropdownOpen = true"
          @keydown.escape.stop="closeModelDropdown"
        />
        <button
          v-if="draft.model.trim()"
          type="button"
          class="auto-chip"
          title="Clear override and use Automatic default"
          @click="resetModelToAuto"
        >
          Use automatic
        </button>
        <button
          type="button"
          class="refresh-models-btn"
          :disabled="modelsBusy"
          title="Refresh available models"
          aria-label="Refresh available models"
          @click="loadModelsList"
        >
          <ProviderIcon name="refresh" :size="14" />
        </button>

        <div v-if="modelDropdownOpen" class="combobox__menu" role="listbox">
          <div v-if="models.length > 0" class="combobox__count ai-tabular">
            Showing {{ filteredModels.length }} of {{ allMatchingModels.length }} matching
            <span v-if="allMatchingModels.length !== models.length">({{ models.length }} total)</span>
          </div>

          <button
            type="button"
            class="combobox__opt combobox__opt--auto"
            @mousedown.prevent
            @click="resetModelToAuto"
          >
            <span>Automatic (recommended)</span>
            <small>{{ activePreset?.autoModelLabel ?? 'Provider smart default' }}</small>
          </button>

          <button
            v-for="m in filteredModels"
            :key="m.id"
            type="button"
            class="combobox__opt"
            @mousedown.prevent
            @click="pickModel(m.id)"
          >
            <span class="combobox__id">{{ m.id }}</span>
            <span class="combobox__tags">
              <span v-if="m.vision" class="tag tag--vision">
                <ProviderIcon name="eye" :size="11" />
                Vision
              </span>
              <span v-if="m.free" class="tag tag--free">Free</span>
            </span>
          </button>

          <div v-if="filteredModels.length === 0 && !modelsBusy" class="combobox__empty">
            No listed match — type any custom model ID and save.
          </div>
        </div>
      </div>
    </div>

    <!-- Collapsed Advanced section -->
    <div v-if="draft.provider !== 'none'" class="advanced-box">
      <button type="button" class="advanced-toggle" @click="showAdvanced = !showAdvanced">
        <ProviderIcon :name="showAdvanced ? 'chevron-down' : 'chevron-right'" :size="14" />
        Advanced model and privacy options
      </button>

      <div v-if="showAdvanced" class="advanced-body">
        <label class="field">
          <span class="field-label">Fast editor and repair model override (optional)</span>
          <input
            v-model="draft.editorModel"
            type="text"
            class="field-input"
            placeholder="Leave blank to reuse primary model"
          />
        </label>

        <label class="checkbox-field">
          <input v-model="draft.anonymizeLabels" type="checkbox" />
          <span>Anonymize personal room names and entity IDs before sending to cloud providers</span>
        </label>
      </div>
    </div>

    <!-- Action buttons & live connection probe diagnostic -->
    <div class="ai-actions">
      <button type="button" class="btn btn--primary" :disabled="saving" @click="handleSave">
        {{ saving ? 'Saving…' : 'Save AI settings' }}
      </button>
      <button
        v-if="draft.provider !== 'none'"
        type="button"
        class="btn btn--secondary"
        :disabled="testing"
        @click="handleTest"
      >
        {{ testing ? 'Testing…' : 'Test connection' }}
      </button>
      <button
        v-if="aiStore.config?.source === 'in-app' && aiStore.config?.hasAddonBaseline"
        type="button"
        class="btn btn--secondary"
        :disabled="saving"
        @click="handleRevertToAddon"
      >
        Revert to add-on config
      </button>
      <span v-if="saveOk" class="save-ok" role="status">
        <ProviderIcon name="check" :size="14" />
        Saved
      </span>
    </div>

    <div
      v-if="probeResult?.ok"
      class="probe-card"
      :class="{ 'probe-card--warn': probeResult.modelFound === false }"
      role="status"
    >
      <template v-if="probeResult.modelFound === false">
        <div class="probe-card__warn-row">
          <div class="probe-card__warn-body">
            <span class="probe-inline-head">
              <ProviderIcon name="alert" :size="14" />
              <strong>Connected, model not in list</strong>
            </span>
            <span class="ai-tabular"> · {{ probeResult.latencyMs }} ms · {{ probeResult.modelCount }} models</span>
            <div class="probe-card__warn-detail">
              {{
                probeResult.modelWarning ||
                `Model '${probeResult.resolvedModel}' is not in the provider's returned model list.`
              }}
            </div>
          </div>
          <button
            type="button"
            class="probe-card__reset-btn"
            :disabled="testing"
            @click="resetModelAndRetest"
          >
            Reset to automatic
          </button>
        </div>
      </template>
      <template v-else>
        <span class="probe-inline-head">
          <ProviderIcon name="check" :size="14" />
          Connected
        </span>
        <span class="ai-tabular"> · <strong>{{ probeResult.latencyMs }} ms</strong> · {{ probeResult.modelCount }} models</span>
        · Active: <code>{{ probeResult.resolvedModel }}</code>
        ·
        <span class="probe-inline-head">
          <ProviderIcon v-if="probeResult.visionReady" name="eye" :size="13" />
          {{ probeResult.visionReady ? 'Vision ready' : 'Text only' }}
        </span>
      </template>
    </div>
  </section>
</template>

<style scoped>
.ai-settings {
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-lg);
  padding: 20px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  font-family: var(--ai-font-sans);
}

.ai-settings__header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}

.section-title {
  color: var(--ai-ink);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  margin: 0 0 4px;
}

.ai-settings__sub {
  margin: 0;
  font-size: 13px;
  color: var(--ai-ink-muted);
  line-height: 1.45;
  max-width: 56ch;
}

.header-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.vault-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border);
  color: var(--ai-ink-secondary);
}

.source-badge {
  font-size: 12px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 999px;
  white-space: nowrap;
}

.source-badge--in-app {
  background: var(--ai-accent-soft);
  color: var(--ai-accent-ink);
  border: 1px solid var(--ai-accent-border);
}

.source-badge--addon-options {
  background: var(--ai-success-bg);
  color: var(--ai-success-ink);
  border: 1px solid var(--ai-success-border);
}

.source-badge--none {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink-muted);
  border: 1px solid var(--ai-border);
}

.provider-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.provider-group__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ai-ink-muted);
}

.provider-grid {
  display: grid;
  gap: 8px;
}

.provider-grid--primary {
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
}

.provider-grid--secondary {
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
}

.provider-tile {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--ai-bg-surface);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-md);
  color: var(--ai-ink);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, transform 0.08s ease;
}

.provider-tile--compact {
  padding: 8px 10px;
}

.provider-tile:hover {
  background: var(--ai-bg-elevated);
  border-color: var(--ai-border-strong);
}

.provider-tile:active {
  transform: translateY(1px);
}

.provider-tile:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 2px;
}

.provider-tile.is-selected {
  background: var(--ai-accent-soft);
  border-color: var(--ai-accent-hover);
}

.provider-tile__icon {
  width: 32px;
  height: 32px;
  border-radius: var(--ai-r-sm);
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border-subtle);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--ai-ink-secondary);
}

.provider-tile__icon--sm {
  width: 28px;
  height: 28px;
}

.provider-tile__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.provider-tile__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.provider-tile__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ai-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-tile__sub {
  font-size: 11px;
  color: var(--ai-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.key-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.key-dot--saved {
  background: var(--ai-success);
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.22);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ai-ink-secondary);
}

.field-input {
  background: var(--ai-bg-input);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-sm);
  color: var(--ai-ink);
  padding: 8px 11px;
  font-size: 13px;
  font-family: var(--ai-font-mono);
  width: 100%;
  box-sizing: border-box;
  transition: border-color 0.14s ease;
}

.field-input:focus {
  outline: none;
  border-color: var(--ai-accent-hover);
}

.field-input:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 1px;
}

.field-input::placeholder {
  color: var(--ai-ink-muted);
  opacity: 0.8;
}

.key-hint,
.model-status {
  font-size: 12px;
  color: var(--ai-ink-muted);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.key-hint code,
.model-status strong {
  color: var(--ai-ink);
  font-weight: 600;
}

.key-input-row {
  display: flex;
  gap: 8px;
}

.combobox {
  position: relative;
  display: flex;
  gap: 6px;
  align-items: center;
}

.auto-chip {
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border-strong);
  color: var(--ai-ink-secondary);
  border-radius: var(--ai-r-sm);
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.auto-chip:hover {
  background: var(--ai-bg-hover);
  color: var(--ai-ink);
}

.refresh-models-btn {
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border);
  color: var(--ai-ink-secondary);
  border-radius: var(--ai-r-sm);
  padding: 8px 10px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.refresh-models-btn:hover:not(:disabled) {
  background: var(--ai-bg-hover);
  color: var(--ai-ink);
}

.combobox__menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 240px;
  overflow-y: auto;
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border-strong);
  border-radius: var(--ai-r-md);
  z-index: 40;
  box-shadow: var(--ai-shadow-menu);
}

.combobox__count {
  padding: 6px 12px;
  font-size: 11px;
  color: var(--ai-ink-muted);
  border-bottom: 1px solid var(--ai-border-subtle);
  background: var(--ai-bg-surface);
}

.combobox__opt {
  width: 100%;
  background: none;
  border: none;
  border-bottom: 1px solid var(--ai-border-subtle);
  color: var(--ai-ink);
  padding: 9px 12px;
  text-align: left;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.combobox__opt:hover {
  background: var(--ai-bg-hover);
}

.combobox__opt--auto {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink);
  font-weight: 600;
}

.combobox__opt--auto small {
  color: var(--ai-ink-muted);
  font-weight: 400;
}

.combobox__id {
  font-family: var(--ai-font-mono);
  color: var(--ai-ink);
  overflow: hidden;
  text-overflow: ellipsis;
}

.combobox__tags {
  display: inline-flex;
  gap: 4px;
  flex-shrink: 0;
}

.tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 4px;
}

.tag--vision {
  background: var(--ai-accent-soft);
  color: var(--ai-accent-ink);
}

.tag--free {
  background: var(--ai-success-bg);
  color: var(--ai-success-ink);
}

.combobox__empty {
  padding: 12px;
  font-size: 12px;
  color: var(--ai-ink-muted);
}

.inline-spin {
  width: 12px;
  height: 12px;
  border: 2px solid var(--ai-border-strong);
  border-top-color: var(--ai-accent-hover);
  border-radius: 50%;
  display: inline-block;
  animation: ai-spin 0.8s linear infinite;
}

@keyframes ai-spin {
  to { transform: rotate(360deg); }
}

.advanced-box {
  border-top: 1px solid var(--ai-border-subtle);
  padding-top: 12px;
}

.advanced-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  color: var(--ai-ink-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  padding: 2px 0;
}

.advanced-toggle:hover {
  color: var(--ai-ink);
}

.advanced-body {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.checkbox-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ai-ink-secondary);
  cursor: pointer;
}

.checkbox-field input[type='checkbox'] {
  accent-color: var(--ai-accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.ai-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.btn {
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
.btn-inline:focus-visible,
.auto-chip:focus-visible,
.refresh-models-btn:focus-visible,
.advanced-toggle:focus-visible,
.probe-card__reset-btn:focus-visible {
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

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-inline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: var(--ai-r-sm);
  padding: 7px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.btn-inline--danger {
  background: var(--ai-danger-bg);
  border: 1px solid var(--ai-danger-border);
  color: var(--ai-danger-ink);
}

.btn-inline--danger:hover:not(:disabled) {
  background: rgba(244, 63, 94, 0.2);
}

.save-ok {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  color: var(--ai-success-ink);
  font-weight: 600;
}

.probe-card {
  background: var(--ai-success-bg);
  border: 1px solid var(--ai-success-border);
  color: var(--ai-success-ink);
  border-radius: var(--ai-r-md);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.5;
}

.probe-inline-head {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  vertical-align: middle;
}

.probe-card--warn {
  background: var(--ai-warn-bg);
  border-color: var(--ai-warn-border);
  color: var(--ai-warn-ink);
}

.probe-card__warn-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.probe-card__warn-body {
  flex: 1;
  min-width: 200px;
}

.probe-card__warn-detail {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ai-warn-ink);
  line-height: 1.45;
}

.probe-card__reset-btn {
  background: #b45309;
  border: 1px solid var(--ai-warn);
  color: #ffffff;
  border-radius: var(--ai-r-sm);
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.probe-card__reset-btn:hover:not(:disabled) {
  background: #d97706;
}
</style>
