<template>
  <nav class="tab-bar">
    <div class="tab-logo">
      <img :src="logoSrc" alt="HASweetHome3D" class="logo-img" />
    </div>
    <RouterLink to="/"           class="tab-item">Floor Plan</RouterLink>
    <RouterLink to="/visualizer" class="tab-item">3D Visualizer</RouterLink>
    <RouterLink to="/settings"   class="tab-item">&#9881; Settings</RouterLink>
    <button
      v-if="route.path === '/'"
      type="button"
      class="tab-ai-btn"
      :class="{ 'tab-ai-btn--active': aiStore.drawerOpen || aiStore.wizardOpen }"
      title="Open AI Authoring Assistant"
      @click="aiStore.openAssistantSmart()"
    >
      &#10024; AI Assistant
    </button>
  </nav>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useAiStore } from '@/stores/aiStore'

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
  padding: 0 10px;
  border-right: 1px solid #3a3a5c;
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
  background: #1e1e2e;
  border-bottom: 2px solid #3a3a5c;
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
  padding: 0 22px;
  color: #a0a0c0;
  text-decoration: none;
  font-size: 13px;
  font-family: system-ui, sans-serif;
  font-weight: 500;
  border-right: 1px solid #3a3a5c;
  white-space: nowrap;
  transition: background 0.12s, color 0.12s;
}

.tab-item:hover {
  background: #2a2a4a;
  color: #e0e0ff;
}

.tab-item.router-link-active {
  background: #2a2a4a;
  color: #7c9fff;
  box-shadow: inset 0 -2px 0 #7c9fff;
}

.tab-ai-btn {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 16px;
  background: #252b54;
  color: #c9d6ff;
  border: none;
  border-left: 1px solid #3a3a5c;
  font-size: 13px;
  font-family: system-ui, sans-serif;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, color 0.12s;
}

.tab-ai-btn:hover {
  background: #33407d;
  color: #ffffff;
}

.tab-ai-btn--active {
  background: #3a5fff;
  color: #ffffff;
}
</style>
