<template>
  <div class="settings-view">
    <div class="settings-panel">
      <h2 class="settings-title">Settings</h2>

      <div class="addon-config-note">
        Connection settings (HA address, token, tracked entities) are configured in
        <strong>Home Assistant &rarr; Add-ons &rarr; SweetHome3D &rarr; Configuration</strong>.
      </div>

      <!-- AI Authoring Assistant -->
      <AiSettingsSection />

      <!-- Visualization -->
      <section class="settings-section">
        <h3 class="section-title">Visualization</h3>

        <div class="field-row">
          <label class="field">
            <span class="field-label">Min Temperature (&#176;C)</span>
            <input type="number" v-model.number="local.minTemp"
              class="field-input" step="0.5" />
          </label>
          <label class="field">
            <span class="field-label">Max Temperature (&#176;C)</span>
            <input type="number" v-model.number="local.maxTemp"
              class="field-input" step="0.5" />
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span class="field-label">Interpolation Power</span>
            <input type="number" v-model.number="local.interpolationPower"
              class="field-input" step="0.05" min="0.1" />
          </label>
          <label class="field">
            <span class="field-label">Update Interval (s)</span>
            <input type="number" v-model.number="local.updateInterval"
              class="field-input" step="0.1" min="0.1" />
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span class="field-label">Max Particles</span>
            <input type="number" v-model.number="local.maxParticles"
              class="field-input" step="500" min="100" />
          </label>
          <label class="field checkbox-field" style="align-self: flex-end; padding-bottom: 4px;">
            <input type="checkbox" v-model="local.optimizeForWebGL" />
            <span>Optimize for WebGL</span>
          </label>
        </div>
      </section>

      <!-- Connection Tuning -->
      <section class="settings-section">
        <h3 class="section-title">Connection tuning</h3>
        <div class="field-row">
          <label class="field">
            <span class="field-label">Reconnect Delay (s)</span>
            <input type="number" v-model.number="local.reconnectDelay"
              class="field-input" min="1" />
          </label>
          <label class="field">
            <span class="field-label">Max Reconnect Attempts</span>
            <input type="number" v-model.number="local.maxReconnectAttempts"
              class="field-input" min="1" />
          </label>
          <label class="field">
            <span class="field-label">Connection Timeout (s)</span>
            <input type="number" v-model.number="local.connectionTimeout"
              class="field-input" min="5" />
          </label>
        </div>
      </section>

      <!-- Actions -->
      <div class="settings-actions">
        <button class="btn btn--primary" @click="save">Save settings</button>
        <button class="btn btn--secondary" @click="resetToDefaults">Reset to defaults</button>
        <Transition name="fade">
          <span v-if="saved" class="save-feedback">Saved</span>
        </Transition>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, watch } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import AiSettingsSection from '@/components/ai/AiSettingsSection.vue'

const store = useSettingsStore()
const saved = ref(false)

// Only expose viz + connection tuning fields for local editing
const local = reactive({
  minTemp: store.settings.minTemp,
  maxTemp: store.settings.maxTemp,
  interpolationPower: store.settings.interpolationPower,
  updateInterval: store.settings.updateInterval,
  maxParticles: store.settings.maxParticles,
  optimizeForWebGL: store.settings.optimizeForWebGL,
  reconnectDelay: store.settings.reconnectDelay,
  maxReconnectAttempts: store.settings.maxReconnectAttempts,
  connectionTimeout: store.settings.connectionTimeout,
})

watch(() => store.settings, (val) => {
  local.minTemp = val.minTemp
  local.maxTemp = val.maxTemp
  local.interpolationPower = val.interpolationPower
  local.updateInterval = val.updateInterval
  local.maxParticles = val.maxParticles
  local.optimizeForWebGL = val.optimizeForWebGL
  local.reconnectDelay = val.reconnectDelay
  local.maxReconnectAttempts = val.maxReconnectAttempts
  local.connectionTimeout = val.connectionTimeout
}, { deep: true })

function save() {
  store.update({ ...local })
  saved.value = true
  setTimeout(() => { saved.value = false }, 2500)
}

function resetToDefaults() {
  store.reset()
  local.minTemp = store.settings.minTemp
  local.maxTemp = store.settings.maxTemp
  local.interpolationPower = store.settings.interpolationPower
  local.updateInterval = store.settings.updateInterval
  local.maxParticles = store.settings.maxParticles
  local.optimizeForWebGL = store.settings.optimizeForWebGL
  local.reconnectDelay = store.settings.reconnectDelay
  local.maxReconnectAttempts = store.settings.maxReconnectAttempts
  local.connectionTimeout = store.settings.connectionTimeout
}
</script>

<style scoped>
.settings-view {
  position: fixed;
  top: 40px;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--ai-bg-surface);
  overflow-y: auto;
  pointer-events: all;
  z-index: 1500;
}

.settings-panel {
  max-width: 760px;
  margin: 0 auto;
  padding: 28px 20px 64px;
  color: var(--ai-ink-secondary);
  font-family: var(--ai-font-sans);
}

.settings-title {
  color: var(--ai-ink);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  margin: 0 0 14px;
}

.addon-config-note {
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-md);
  padding: 12px 16px;
  font-size: 13px;
  color: var(--ai-ink-muted);
  line-height: 1.5;
  margin-bottom: 18px;
}

.addon-config-note strong {
  color: var(--ai-ink);
  font-weight: 500;
}

.settings-section {
  background: var(--ai-bg-panel);
  border: 1px solid var(--ai-border);
  border-radius: var(--ai-r-lg);
  padding: 20px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.section-title {
  color: var(--ai-ink);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  margin: 0 0 4px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-row {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}

.field-row .field {
  flex: 1;
  min-width: 150px;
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
  transition: border-color 0.14s ease;
  box-sizing: border-box;
  width: 100%;
}

.field-input:focus {
  outline: none;
  border-color: var(--ai-accent-hover);
}

.field-input:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 1px;
}

.checkbox-field {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ai-ink-secondary);
  cursor: pointer;
}

.checkbox-field input[type="checkbox"] {
  accent-color: var(--ai-accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.settings-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 20px;
}

.btn {
  padding: 8px 18px;
  border-radius: var(--ai-r-sm);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.14s ease, transform 0.08s ease;
}

.btn:active {
  transform: translateY(1px);
}

.btn:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 2px;
}

.btn--primary {
  background: var(--ai-accent);
  color: #ffffff;
}

.btn--primary:hover {
  background: var(--ai-accent-hover);
}

.btn--secondary {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink);
  border-color: var(--ai-border-strong);
}

.btn--secondary:hover {
  background: var(--ai-bg-hover);
}

.save-feedback {
  font-size: 13px;
  color: var(--ai-success-ink);
  font-weight: 600;
}

.fade-enter-active, .fade-leave-active { transition: opacity 0.35s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
