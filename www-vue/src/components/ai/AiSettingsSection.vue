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
  fetchMcpSnippets,
  fetchProviderModels,
  resetLlmConfigToAddon,
  saveLlmConfig,
  testLlmConnection,
  type LlmCapabilities,
  type McpSnippetsResponse,
} from '@/ai/llmService'
import { useAiStore } from '@/stores/aiStore'
import AiErrorBanner from './AiErrorBanner.vue'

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

const hasSavedKeyForDraft = computed(
  () => Boolean(aiStore.config?.hasApiKey) && sharesSavedKey(aiStore.config?.provider, draft.provider),
)

const mcpSnippets = ref<McpSnippetsResponse | null>(null)
const mcpSnippetMode = ref<'streamableHttp' | 'mcpRemote'>('streamableHttp')
const copiedSnippet = ref(false)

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

const filteredModels = computed(() => {
  const q = draft.model.trim().toLowerCase()
  if (!q) return models.value.slice(0, 60)
  return models.value
    .filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
    .slice(0, 60)
})

const activeMcpJson = computed(() => {
  if (!mcpSnippets.value?.snippets) return ''
  return JSON.stringify(mcpSnippets.value.snippets[mcpSnippetMode.value], null, 2)
})

function syncDraftFromStore() {
  const cfg = aiStore.config
  if (!cfg) return
  draft.provider = cfg.provider
  draft.apiKey = ''
  draft.model = cfg.model
  draft.editorModel = cfg.editorModel
  draft.baseUrl = cfg.baseUrl
  draft.anonymizeLabels = cfg.anonymizeLabels
  if (cfg.capabilities?.ok) {
    probeResult.value = cfg.capabilities
  }
}

async function loadInitial() {
  await aiStore.refreshConfig()
  syncDraftFromStore()
  if (aiStore.config?.mcp?.enabled) {
    try {
      mcpSnippets.value = await fetchMcpSnippets(window.location.hostname || 'homeassistant.local')
    } catch {
      mcpSnippets.value = null
    }
  }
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
      const matchesSaved = aiStore.config?.provider === next
      draft.baseUrl = matchesSaved ? (aiStore.config?.baseUrl ?? '') : ''
      draft.model = matchesSaved ? (aiStore.config?.model ?? '') : ''
      draft.editorModel = matchesSaved ? (aiStore.config?.editorModel ?? '') : ''
      if (next !== 'none') {
        void loadModelsList()
      }
    }
  },
)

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
  try {
    aiStore.config = await deleteInAppLlmSecret()
    syncDraftFromStore()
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
  // Persist the reset immediately if the stale model was already saved for the active provider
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

async function copyMcpSnippet() {
  if (!activeMcpJson.value) return
  try {
    await navigator.clipboard.writeText(activeMcpJson.value)
    copiedSnippet.value = true
    setTimeout(() => { copiedSnippet.value = false }, 2000)
  } catch {
    // ignore clipboard errors
  }
}
</script>

<template>
  <section class="ai-settings" @keydown.stop @keyup.stop>
    <div class="ai-settings__header">
      <div>
        <h3 class="section-title">AI Authoring Assistant</h3>
        <p class="ai-settings__sub">
          Configure an AI provider here or declaratively in <strong>Home Assistant &rarr; Add-on Configuration</strong>.
        </p>
      </div>
      <span
        v-if="aiStore.config"
        class="source-badge"
        :class="`source-badge--${aiStore.config.source}`"
      >
        {{
          aiStore.config.source === 'in-app'
            ? 'Source: In-App Settings'
            : aiStore.config.source === 'addon-options'
              ? 'Source: Add-on Config'
              : 'Not Configured'
        }}
      </span>
    </div>

    <AiErrorBanner
      v-if="errorBanner"
      :error="errorBanner"
      @action="handleBannerAction"
      @dismiss="errorBanner = null"
    />

    <div class="field-row">
      <label class="field">
        <span class="field-label">Provider</span>
        <select v-model="draft.provider" class="field-input">
          <option value="none">Disabled (No AI)</option>
          <option value="home_assistant">Home Assistant AI (ai_task — no API key)</option>
          <option value="openrouter">OpenRouter</option>
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="gemini">Google Gemini</option>
          <option value="opencode">OpenCode Zen</option>
          <option value="opencode_go">OpenCode Go (Subscription)</option>
          <option value="ollama">Ollama (Local / LAN)</option>
          <option value="openai_compatible">OpenAI-Compatible Server</option>
        </select>
      </label>

      <label v-if="activePreset?.supportsCustomBaseUrl" class="field">
        <span class="field-label">Base URL</span>
        <input
          v-model="draft.baseUrl"
          type="url"
          class="field-input"
          :placeholder="activePreset.defaultBaseUrl || 'http://192.168.1.50:11434/v1'"
        />
      </label>
    </div>

    <!-- API Key (hidden for home_assistant & optional for local ollama) -->
    <div v-if="draft.provider !== 'none' && draft.provider !== 'home_assistant'" class="field">
      <div class="field-label-row">
        <span class="field-label">
          API Key {{ activePreset?.requiresKey ? '' : '(optional)' }}
        </span>
        <span v-if="hasSavedKeyForDraft" class="key-hint">
          Saved: <code>{{ aiStore.config?.maskedApiKey }}</code>
          ({{
            aiStore.config?.apiKeySource === 'addon-options'
              ? 'Add-on Config'
              : 'In-App'
          }}{{ aiStore.config?.provider !== draft.provider ? ' · shared OpenCode key' : '' }})
        </span>
      </div>
      <div class="key-input-row">
        <input
          v-model="draft.apiKey"
          type="password"
          autocomplete="new-password"
          class="field-input"
          :placeholder="hasSavedKeyForDraft ? 'Leave blank to keep saved key' : 'Paste API key…'"
        />
        <button
          v-if="aiStore.config?.apiKeySource === 'in-app' && aiStore.config?.provider === draft.provider"
          type="button"
          class="btn-inline btn-inline--danger"
          :disabled="saving"
          @click="handleClearInAppKey"
        >
          Clear Key
        </button>
      </div>
    </div>

    <!-- Model (Automatic by default) with noise-filtered searchable combobox -->
    <div v-if="draft.provider !== 'none'" class="field model-field">
      <div class="field-label-row">
        <span class="field-label">Model (Automatic by default)</span>
        <span class="model-status">
          <span v-if="modelsBusy" class="inline-spin" title="Loading models…" />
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
          v-model="draft.model"
          type="text"
          class="field-input"
          role="combobox"
          :aria-expanded="modelDropdownOpen"
          aria-autocomplete="list"
          placeholder="Automatic (recommended) — click or type to choose a specific model"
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
          Reset to Auto
        </button>
        <button
          type="button"
          class="refresh-models-btn"
          :disabled="modelsBusy"
          title="Refresh available models"
          @click="loadModelsList"
        >
          ↻
        </button>

        <div v-if="modelDropdownOpen" class="combobox__menu" role="listbox">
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
              <span v-if="m.vision" class="tag tag--vision">👁 Vision</span>
              <span v-if="m.free" class="tag tag--free">Free</span>
            </span>
          </button>

          <div v-if="filteredModels.length === 0 && !modelsBusy" class="combobox__empty">
            Type any custom model ID and click Save AI Settings.
          </div>
        </div>
      </div>
    </div>

    <!-- Collapsed Advanced section (optional fast editorModel + Privacy anonymizer) -->
    <div v-if="draft.provider !== 'none'" class="advanced-box">
      <button type="button" class="advanced-toggle" @click="showAdvanced = !showAdvanced">
        {{ showAdvanced ? '▾' : '▸' }} Advanced: Fast Model &amp; Privacy
      </button>

      <div v-if="showAdvanced" class="advanced-body">
        <label class="field">
          <span class="field-label">Fast Editor / Repair Model Override (optional)</span>
          <input
            v-model="draft.editorModel"
            type="text"
            class="field-input"
            placeholder="Leave blank to reuse primary model"
          />
        </label>

        <label class="checkbox-field">
          <input v-model="draft.anonymizeLabels" type="checkbox" />
          <span>Anonymize personal room names &amp; entity IDs before sending to cloud providers</span>
        </label>
      </div>
    </div>

    <!-- Action buttons & live connection probe diagnostic -->
    <div class="ai-actions">
      <button type="button" class="btn btn--primary" :disabled="saving" @click="handleSave">
        {{ saving ? 'Saving…' : 'Save AI Settings' }}
      </button>
      <button
        v-if="draft.provider !== 'none'"
        type="button"
        class="btn btn--secondary"
        :disabled="testing"
        @click="handleTest"
      >
        {{ testing ? 'Testing…' : 'Test Connection' }}
      </button>
      <button
        v-if="aiStore.config?.source === 'in-app' && aiStore.config?.hasAddonBaseline"
        type="button"
        class="btn btn--secondary"
        :disabled="saving"
        @click="handleRevertToAddon"
      >
        Revert to Add-on Config
      </button>
      <span v-if="saveOk" class="save-ok">✓ Saved</span>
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
            <strong>⚠ Connected, but model not found</strong> · {{ probeResult.latencyMs }} ms
            · {{ probeResult.modelCount }} chat model(s) available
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
            Reset to Automatic
          </button>
        </div>
      </template>
      <template v-else>
        ✓ Connected · <strong>{{ probeResult.latencyMs }} ms</strong>
        · {{ probeResult.modelCount }} chat model(s)
        · Active: <code>{{ probeResult.resolvedModel }}</code>
        · {{ probeResult.visionReady ? '👁 Vision ready' : 'Text only' }}
      </template>
    </div>

    <!-- Phase 3: Opt-In External MCP Server Status & Snippets -->
    <div class="mcp-box">
      <div class="mcp-box__header">
        <strong>External MCP Server (Port 8100)</strong>
        <span class="mcp-pill" :class="aiStore.config?.mcp?.enabled ? 'mcp-pill--on' : 'mcp-pill--off'">
          {{ aiStore.config?.mcp?.enabled ? 'Enabled' : 'Disabled' }}
        </span>
      </div>

      <p v-if="!aiStore.config?.mcp?.enabled" class="mcp-note">
        Disabled by default. To author homes from Claude Desktop, Cursor, or OpenCode, enable
        <code>mcp_enabled</code> and map port <code>8100</code> in Add-on Configuration.
      </p>

      <div v-else class="mcp-enabled">
        <p class="mcp-note">
          Endpoint: <code>{{ mcpSnippets?.endpointUrl || 'http://homeassistant.local:8100/mcp' }}</code>
          · Token: <code>{{ aiStore.config.mcp.maskedToken }}</code>
          ({{ aiStore.config.mcp.tokenSource }})
        </p>

        <div class="mcp-tabs">
          <button
            type="button"
            :class="{ active: mcpSnippetMode === 'streamableHttp' }"
            @click="mcpSnippetMode = 'streamableHttp'"
          >
            Streamable HTTP
          </button>
          <button
            type="button"
            :class="{ active: mcpSnippetMode === 'mcpRemote' }"
            @click="mcpSnippetMode = 'mcpRemote'"
          >
            mcp-remote (Claude Desktop)
          </button>
          <button type="button" class="mcp-copy-btn" @click="copyMcpSnippet">
            {{ copiedSnippet ? '✓ Copied' : 'Copy JSON' }}
          </button>
        </div>

        <pre v-if="activeMcpJson" class="mcp-pre">{{ activeMcpJson }}</pre>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ai-settings {
  background: #23233a;
  border: 1px solid #3a3a5c;
  border-radius: 8px;
  padding: 18px 20px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ai-settings__header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}

.section-title {
  color: #c4d0f0;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin: 0 0 4px;
}

.ai-settings__sub {
  margin: 0;
  font-size: 12px;
  color: #a8b4d4;
}

.source-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
  white-space: nowrap;
}

.source-badge--in-app { background: #1e3554; color: #93d0ff; border: 1px solid #346094; }
.source-badge--addon-options { background: #1e3d32; color: #7be3b5; border: 1px solid #2e6b54; }
.source-badge--none { background: #2c2c44; color: #c4d0f0; border: 1px solid #484870; }

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-row {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
}

.field-row .field {
  flex: 1;
  min-width: 180px;
}

.field-label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: #c4d0f0;
}

.field-input {
  background: #12122a;
  border: 1px solid #3a3a5c;
  border-radius: 4px;
  color: #eef2ff;
  padding: 7px 10px;
  font-size: 13px;
  font-family: 'Menlo', 'Consolas', monospace;
  width: 100%;
  box-sizing: border-box;
}

.field-input:focus {
  outline: none;
  border-color: #7c9fff;
}

.field-input::placeholder {
  color: #8c99be;
  opacity: 1;
}

.key-hint,
.model-status {
  font-size: 11px;
  color: #a8b4d4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.key-hint code,
.model-status strong {
  color: #e4ebff;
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
  background: #2b3560;
  border: 1px solid #485b9e;
  color: #cddaff;
  border-radius: 4px;
  padding: 6px 9px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.refresh-models-btn {
  background: #1b2242;
  border: 1px solid #3a3a5c;
  color: #b8c6f0;
  border-radius: 4px;
  padding: 6px 10px;
  font-size: 13px;
  cursor: pointer;
}

.combobox__menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 210px;
  overflow-y: auto;
  background: #14162c;
  border: 1px solid #475285;
  border-radius: 6px;
  z-index: 40;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
}

.combobox__opt {
  width: 100%;
  background: none;
  border: none;
  border-bottom: 1px solid #222645;
  color: #eef2ff;
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.combobox__opt:hover {
  background: #242b52;
}

.combobox__opt--auto {
  background: #1a2444;
  color: #eef2ff;
  font-weight: 600;
}

.combobox__opt--auto small {
  color: #9fb0d8;
  font-weight: 500;
}

.combobox__id {
  font-family: 'Menlo', 'Consolas', monospace;
  color: #eef2ff;
  overflow: hidden;
  text-overflow: ellipsis;
}

.combobox__tags {
  display: inline-flex;
  gap: 4px;
  flex-shrink: 0;
}

.tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  color: #9fb0d8;
}

.tag--vision { background: #1e3a5f; color: #bae6fd; }
.tag--free { background: #1a3f2f; color: #86efac; }

.combobox__empty {
  padding: 10px;
  font-size: 12px;
  color: #a8b4d4;
}

.inline-spin {
  width: 11px;
  height: 11px;
  border: 2px solid #4c5ea3;
  border-top-color: #93c5fd;
  border-radius: 50%;
  display: inline-block;
  animation: ai-spin 0.8s linear infinite;
}

@keyframes ai-spin {
  to { transform: rotate(360deg); }
}

.advanced-box {
  border-top: 1px solid #303052;
  padding-top: 10px;
}

.advanced-toggle {
  background: none;
  border: none;
  color: #c4d0f0;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}

.advanced-body {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.checkbox-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #d0daf5;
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
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border: none;
}

.btn--primary { background: #3a5fff; color: #fff; }
.btn--primary:hover:not(:disabled) { background: #5070ff; }
.btn--secondary { background: transparent; color: #c4d0f0; border: 1px solid #484870; }
.btn--secondary:hover:not(:disabled) { background: #2c2c4a; }
.btn-inline { border-radius: 4px; padding: 6px 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.btn-inline--danger { background: #3c1f2c; border: 1px solid #7d3650; color: #ffc0d0; }

.save-ok {
  font-size: 12px;
  color: #4caf90;
  font-weight: 600;
}

.probe-card {
  background: #173029;
  border: 1px solid #2b6b54;
  color: #a9f5d0;
  border-radius: 6px;
  padding: 9px 12px;
  font-size: 12px;
}

.probe-card--warn {
  background: #332510;
  border-color: #b47b24;
  color: #fef3c7;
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
  font-size: 11px;
  color: #fde68a;
  line-height: 1.4;
}

.probe-card__reset-btn {
  background: #b45309;
  border: 1px solid #f59e0b;
  color: #ffffff;
  border-radius: 5px;
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.probe-card__reset-btn:hover:not(:disabled) {
  background: #c9610b;
}

.mcp-box {
  border-top: 1px solid #333355;
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mcp-box__header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  color: #c4d0f0;
}

.mcp-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
}

.mcp-pill--on { background: #1c3f31; color: #6ee7b7; }
.mcp-pill--off { background: #2c2c44; color: #c4d0f0; }

.mcp-note {
  margin: 0;
  font-size: 12px;
  color: #a8b4d4;
  line-height: 1.45;
}

.mcp-note code {
  color: #e4ebff;
}

.mcp-tabs {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.mcp-tabs button {
  background: #191c34;
  border: 1px solid #424a7a;
  color: #c4d0f0;
  border-radius: 4px;
  padding: 4px 10px;
  font-size: 11px;
  cursor: pointer;
}

.mcp-tabs button.active {
  background: #2f4596;
  border-color: #5d78e0;
  color: #ffffff;
}

.mcp-copy-btn {
  margin-left: auto;
}

.mcp-pre {
  margin: 6px 0 0;
  padding: 10px;
  background: #111326;
  border: 1px solid #2c3258;
  border-radius: 6px;
  font-size: 11px;
  color: #cfe0ff;
  overflow-x: auto;
}
</style>
