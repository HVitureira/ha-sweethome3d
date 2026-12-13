<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import type { AiRecoveryActionId, AiUiError } from '@/ai/errors'
import ProviderIcon from './ProviderIcon.vue'

const props = defineProps<{
  error: AiUiError
}>()

const emit = defineEmits<{
  action: [actionId: AiRecoveryActionId]
  dismiss: []
}>()

const countdown = ref(0)
const showDetail = ref(false)
let intervalId: ReturnType<typeof setInterval> | null = null

function clearTimer() {
  if (intervalId !== null) {
    clearInterval(intervalId)
    intervalId = null
  }
}

watch(
  () => props.error,
  (err) => {
    clearTimer()
    showDetail.value = false
    countdown.value = err.retryAfterSec ?? 0
    if (countdown.value > 0) {
      intervalId = setInterval(() => {
        countdown.value = Math.max(0, countdown.value - 1)
        if (countdown.value <= 0) clearTimer()
      }, 1000)
    }
  },
  { immediate: true },
)

onUnmounted(clearTimer)
</script>

<template>
  <div
    class="ai-err"
    :class="error.code === 'VALIDATION_PARTIAL' || error.code === 'CANCELLED' ? 'ai-err--warn' : 'ai-err--danger'"
    role="alert"
  >
    <div class="ai-err__top">
      <div class="ai-err__heading">
        <strong class="ai-err__title">{{ error.title }}</strong>
        <span class="ai-err__code">{{ error.code }}</span>
      </div>
      <button type="button" class="ai-err__close" aria-label="Dismiss" @click="emit('dismiss')">
        <ProviderIcon name="close" :size="15" />
      </button>
    </div>

    <p class="ai-err__msg">{{ error.message }}</p>

    <ul v-if="error.warnings && error.warnings.length > 0" class="ai-err__warnings">
      <li v-for="(w, idx) in error.warnings.slice(0, 6)" :key="idx">{{ w }}</li>
    </ul>

    <div class="ai-err__actions">
      <button
        v-for="act in error.actions"
        :key="act.id"
        type="button"
        class="ai-err__btn"
        :class="{ 'ai-err__btn--primary': act.primary }"
        :disabled="act.id === 'retry' && countdown > 0"
        @click="emit('action', act.id)"
      >
        {{ act.id === 'retry' && countdown > 0 ? `Retry in ${countdown}s` : act.label }}
      </button>

      <button
        v-if="error.detail || error.rawOutput"
        type="button"
        class="ai-err__toggle"
        @click="showDetail = !showDetail"
      >
        {{ showDetail ? 'Hide technical details' : 'Technical details' }}
      </button>
    </div>

    <div v-if="showDetail" class="ai-err__detail">
      <pre v-if="error.detail">{{ error.detail }}</pre>
      <pre v-if="error.rawOutput" class="ai-err__raw">{{ error.rawOutput }}</pre>
    </div>
  </div>
</template>

<style scoped>
.ai-err {
  border-radius: var(--ai-r-md);
  padding: 12px 14px;
  font-family: var(--ai-font-sans);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ai-err--danger {
  background: #26131a;
  border: 1px solid var(--ai-danger-border);
  color: var(--ai-danger-ink);
}

.ai-err--danger .ai-err__title {
  color: #fff1f2;
}

.ai-err--danger .ai-err__msg {
  color: #fecdd3;
}

.ai-err--danger .ai-err__code {
  color: #ffe4e6;
  background: rgba(0, 0, 0, 0.35);
}

.ai-err--danger .ai-err__toggle {
  color: var(--ai-danger-ink);
}

.ai-err--danger .ai-err__toggle:hover {
  color: #ffe4e6;
}

.ai-err--danger .ai-err__close,
.ai-err--danger .ai-err__detail pre {
  color: #fff1f2;
}

.ai-err--warn {
  background: #241d11;
  border: 1px solid var(--ai-warn-border);
  color: var(--ai-warn-ink);
}

.ai-err--warn .ai-err__title {
  color: #fef3c7;
}

.ai-err--warn .ai-err__toggle {
  color: var(--ai-warn-ink);
}

.ai-err__top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.ai-err__heading {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ai-err__title {
  font-size: 13px;
}

.ai-err__code {
  font-family: var(--ai-font-mono);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.28);
}

.ai-err__close {
  background: none;
  border: none;
  color: inherit;
  padding: 2px;
  border-radius: 4px;
  cursor: pointer;
  opacity: 0.78;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ai-err__close:hover {
  opacity: 1;
}

.ai-err__msg {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
}

.ai-err__warnings {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.45;
  opacity: 0.94;
}

.ai-err__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.ai-err__btn {
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.08);
  color: #fff1f2;
  border-radius: var(--ai-r-sm);
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, transform 0.08s ease;
}

.ai-err--warn .ai-err__btn:not(.ai-err__btn--primary) {
  color: #fef3c7;
}

.ai-err__btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
}

.ai-err__btn:active:not(:disabled) {
  transform: translateY(1px);
}

.ai-err__btn:focus-visible,
.ai-err__toggle:focus-visible,
.ai-err__close:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 2px;
}

.ai-err__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ai-err__btn--primary {
  background: var(--ai-accent);
  border-color: var(--ai-accent-hover);
  color: #ffffff;
}

.ai-err__btn--primary:hover:not(:disabled) {
  background: var(--ai-accent-hover);
}

.ai-err__toggle {
  background: none;
  border: none;
  color: var(--ai-danger-ink);
  font-size: 12px;
  font-weight: 500;
  text-decoration: underline;
  cursor: pointer;
  margin-left: auto;
}

.ai-err__detail pre {
  margin: 4px 0 0;
  padding: 9px;
  background: rgba(0, 0, 0, 0.38);
  border-radius: var(--ai-r-sm);
  font-family: var(--ai-font-mono);
  font-size: 11px;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
