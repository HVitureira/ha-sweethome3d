<template>
  <Teleport to="body">
    <div
      id="ha-export-buttons"
      :class="{ 'ha-export-buttons--shifted': isDrawerOpen }"
      :style="{ right: isDrawerOpen ? `calc(min(${aiStore.drawerWidth}px, 92vw) + 20px)` : '20px' }"
    >
      <button
        id="ha-export-unity-btn"
        :disabled="isExporting"
        @click="() => exportForUnity()"
        title="Export for Unity (Ctrl+E)"
      >
        {{ isExporting ? '⏳ Exporting…' : '📦 Export for Unity' }}
      </button>
      <button
        id="ha-export-obj-btn"
        :disabled="isExporting"
        @click="exportToOBJ"
        title="Export to OBJ (Ctrl+Shift+E)"
      >
        🔷 Export to OBJ
      </button>
    </div>

    <!-- In-DOM loading overlay (covers TabBar to prevent mid-export unmount) -->
    <div v-if="isExporting" id="ha-loading-overlay" class="ha-loading-overlay">
      <div class="ha-loading-spinner">
        <div class="ha-loading-icon">⏳</div>
        <div>{{ loadingMessage }}</div>
      </div>
    </div>

    <!-- In-DOM confirmation modal (replaces native window.confirm blocked in HA Ingress iframes) -->
    <div
      v-if="confirmDialog"
      class="ha-confirm-backdrop"
      role="dialog"
      aria-modal="true"
      @click.self="resolveConfirm(false)"
    >
      <div class="ha-confirm-dialog">
        <h3 class="ha-confirm-title">{{ confirmDialog.title }}</h3>
        <p class="ha-confirm-message">{{ confirmDialog.message }}</p>
        <div class="ha-confirm-actions">
          <button type="button" class="ha-confirm-cancel" @click="resolveConfirm(false)">
            {{ confirmDialog.cancelLabel }}
          </button>
          <button type="button" class="ha-confirm-ok" @click="resolveConfirm(true)">
            {{ confirmDialog.confirmLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useUnityExport } from '@/composables/useUnityExport'
import { useAiStore } from '@/stores/aiStore'

const aiStore = useAiStore()
const isDrawerOpen = computed(() => aiStore.drawerOpen)
const {
  isExporting,
  loadingMessage,
  confirmDialog,
  resolveConfirm,
  exportForUnity,
  exportToOBJ,
} = useUnityExport()

function onKeyDown(e: KeyboardEvent) {
  if (confirmDialog.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      resolveConfirm(false)
    }
    return
  }
  if (isExporting.value) return

  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault()
    exportToOBJ()
  } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault()
    exportForUnity()
  }
}

onMounted(() => { document.addEventListener('keydown', onKeyDown) })
onUnmounted(() => {
  document.removeEventListener('keydown', onKeyDown)
  if (confirmDialog.value) resolveConfirm(false)
})
</script>

<!-- Global styles for dynamically appended toast elements -->
<style>
.ha-toast {
  position: fixed;
  top: 52px;
  right: 20px;
  z-index: 10001;
  padding: 12px 20px;
  border-radius: 4px;
  color: white;
  font-size: 14px;
  font-family: system-ui, sans-serif;
  max-width: 440px;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.3);
  cursor: pointer;
  pointer-events: all;
  word-break: break-word;
}

.ha-toast--success { background-color: #4CAF50; }
.ha-toast--warning { background-color: #FF9800; }
.ha-toast--error   { background-color: #F44336; }
.ha-toast--info    { background-color: #2196F3; }

.ha-loading-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: all;
}

.ha-loading-spinner {
  background: white;
  color: #222;
  padding: 28px 32px;
  border-radius: 8px;
  text-align: center;
  font-family: system-ui, sans-serif;
  font-size: 14px;
  max-width: 420px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.ha-loading-icon {
  font-size: 22px;
  margin-bottom: 10px;
}

.ha-confirm-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.65);
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: all;
}

.ha-confirm-dialog {
  background: #161630;
  color: #e0e0f5;
  border: 1px solid #3a3a6a;
  border-radius: 8px;
  padding: 20px 24px;
  width: 420px;
  max-width: 90vw;
  font-family: system-ui, sans-serif;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
}

.ha-confirm-title {
  margin: 0 0 10px;
  font-size: 16px;
  color: #ffffff;
}

.ha-confirm-message {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.5;
  color: #c0c0e0;
}

.ha-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.ha-confirm-cancel,
.ha-confirm-ok {
  border: none;
  border-radius: 4px;
  padding: 7px 14px;
  font-size: 13px;
  cursor: pointer;
}

.ha-confirm-cancel {
  background: #2a2a4a;
  color: #c0c0e0;
}

.ha-confirm-cancel:hover {
  background: #3a3a60;
}

.ha-confirm-ok {
  background: #4CAF50;
  color: #ffffff;
}

.ha-confirm-ok:hover {
  background: #45a049;
}
</style>

<style scoped>
#ha-export-buttons {
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  gap: 10px;
  pointer-events: all;
}

#ha-export-buttons.ha-export-buttons--shifted {
  right: calc(min(380px, 92vw) + 20px);
}

#ha-export-unity-btn {
  background-color: #4CAF50;
  color: white;
  border: none;
  padding: 10px 16px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  box-shadow: 0 2px 4px rgba(0,0,0,0.3);
}

#ha-export-unity-btn:hover:not(:disabled) {
  background-color: #45a049;
}

#ha-export-unity-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

#ha-export-obj-btn {
  background-color: #2196F3;
  color: white;
  border: none;
  padding: 10px 16px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  box-shadow: 0 2px 4px rgba(0,0,0,0.3);
}

#ha-export-obj-btn:hover:not(:disabled) {
  background-color: #1976D2;
}

#ha-export-obj-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}
</style>
