<template>
  <nav class="tab-bar">
    <div class="tab-logo">
      <img :src="logoSrc" alt="HASweetHome3D" class="logo-img" />
    </div>
    <RouterLink to="/"           class="tab-item">Floor Plan</RouterLink>
    <RouterLink to="/visualizer" class="tab-item">3D Visualizer</RouterLink>
    <RouterLink to="/settings"   class="tab-item">
      <ProviderIcon name="sliders" :size="14" />
      <span>Settings</span>
    </RouterLink>
    <button
      v-if="route.path === '/'"
      type="button"
      class="tab-ai-btn"
      :class="{ 'tab-ai-btn--active': aiStore.drawerOpen || aiStore.wizardOpen }"
      title="Open AI authoring assistant"
      @click="aiStore.openAssistantSmart()"
    >
      <ProviderIcon name="spark" :size="15" />
      <span>AI Assistant</span>
    </button>
  </nav>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useAiStore } from '@/stores/aiStore'
import ProviderIcon from '@/components/ai/ProviderIcon.vue'

const route = useRoute()
const aiStore = useAiStore()

// Relative URL (no leading '/') so the logo resolves under both local Vite dev
// and Home Assistant Ingress (/api/hassio_ingress/<token>/).
const logoSrc = 'ha-sweethome3d-logo.png'
</script>

<style scoped>
.tab-logo {
  display: flex;
  align-items: center;
  padding: 0 12px;
  border-right: 1px solid var(--ai-border);
  flex-shrink: 0;
}

.logo-img {
  height: 24px;
  width: auto;
  display: block;
}

.tab-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 40px;
  background: var(--ai-bg-surface);
  border-bottom: 1px solid var(--ai-border);
  display: flex;
  align-items: stretch;
  z-index: 2000;
  pointer-events: all;
  user-select: none;
  box-sizing: border-box;
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 20px;
  color: var(--ai-ink-muted);
  text-decoration: none;
  font-size: 13px;
  font-family: var(--ai-font-sans);
  font-weight: 500;
  border-right: 1px solid var(--ai-border);
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}

.tab-item:hover {
  background: var(--ai-bg-elevated);
  color: var(--ai-ink);
}

.tab-item:focus-visible,
.tab-ai-btn:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: -2px;
}

.tab-item.router-link-active {
  background: var(--ai-bg-panel);
  color: var(--ai-ink);
  box-shadow: inset 0 -2px 0 var(--ai-accent-hover);
}

.tab-ai-btn {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 16px;
  background: var(--ai-bg-panel);
  color: var(--ai-ink);
  border: none;
  border-left: 1px solid var(--ai-border);
  font-size: 13px;
  font-family: var(--ai-font-sans);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}

.tab-ai-btn:hover {
  background: var(--ai-bg-elevated);
  color: #ffffff;
}

.tab-ai-btn--active {
  background: var(--ai-accent);
  color: #ffffff;
}

.tab-ai-btn--active:hover {
  background: var(--ai-accent-hover);
}
</style>
