<script setup lang="ts">
import { computed } from 'vue'
import ProviderIcon from './ProviderIcon.vue'

const props = defineProps<{
  steps: string[]
  activeIndex: number
  currentLabel: string
  elapsedSec: number
  showSlowCue: boolean
  compact?: boolean
}>()

const emit = defineEmits<{
  cancel: []
}>()

const formattedTimer = computed(() => {
  const mins = Math.floor(props.elapsedSec / 60)
  const secs = props.elapsedSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
})
</script>

<template>
  <div class="ai-stepper" :class="{ 'ai-stepper--compact': compact }" role="status" aria-live="polite">
    <div class="ai-stepper__header">
      <div class="ai-stepper__active">
        <span class="ai-stepper__spinner" aria-hidden="true" />
        <span class="ai-stepper__label">{{ currentLabel }}</span>
      </div>
      <div class="ai-stepper__controls">
        <span class="ai-stepper__timer ai-tabular" title="Elapsed time">{{ formattedTimer }}</span>
        <button type="button" class="ai-stepper__cancel" @click="emit('cancel')">
          Cancel
        </button>
      </div>
    </div>

    <ol v-if="!compact && steps.length > 1" class="ai-stepper__list">
      <li
        v-for="(step, idx) in steps"
        :key="step"
        class="ai-stepper__item"
        :class="{
          'is-done': idx < activeIndex,
          'is-current': idx === activeIndex,
        }"
      >
        <span class="ai-stepper__dot ai-tabular">
          <ProviderIcon v-if="idx < activeIndex" name="check" :size="10" />
          <template v-else>{{ idx + 1 }}</template>
        </span>
        <span>{{ step }}</span>
      </li>
    </ol>

    <p v-if="showSlowCue" class="ai-stepper__slow-cue">
      Still waiting on provider — reasoning or local models can take 30–60s. You can cancel anytime; your prompt is preserved.
    </p>
  </div>
</template>

<style scoped>
.ai-stepper {
  background: var(--ai-bg-surface);
  border: 1px solid var(--ai-border-strong);
  border-radius: var(--ai-r-md);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: var(--ai-font-sans);
}

.ai-stepper--compact {
  padding: 9px 12px;
  gap: 6px;
}

.ai-stepper__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ai-stepper__active {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ai-stepper__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--ai-border-strong);
  border-top-color: var(--ai-accent-hover);
  border-radius: 50%;
  flex-shrink: 0;
  animation: ai-spin 0.8s linear infinite;
}

@keyframes ai-spin {
  to { transform: rotate(360deg); }
}

.ai-stepper__label {
  font-size: 13px;
  color: var(--ai-ink);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-stepper__controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.ai-stepper__timer {
  font-family: var(--ai-font-mono);
  font-size: 12px;
  color: var(--ai-ink-muted);
}

.ai-stepper__cancel {
  background: var(--ai-danger-bg);
  border: 1px solid var(--ai-danger-border);
  color: var(--ai-danger-ink);
  border-radius: var(--ai-r-sm);
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ai-stepper__cancel:hover {
  background: rgba(244, 63, 94, 0.22);
}

.ai-stepper__cancel:focus-visible {
  outline: 2px solid var(--ai-accent-hover);
  outline-offset: 2px;
}

.ai-stepper__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.ai-stepper__item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ai-ink-muted);
}

.ai-stepper__item.is-done {
  color: var(--ai-success-ink);
}

.ai-stepper__item.is-current {
  color: var(--ai-ink);
  font-weight: 600;
}

.ai-stepper__dot {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--ai-bg-elevated);
  border: 1px solid var(--ai-border);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
}

.ai-stepper__item.is-done .ai-stepper__dot {
  background: var(--ai-success-bg);
  border-color: var(--ai-success-border);
  color: var(--ai-success-ink);
}

.ai-stepper__item.is-current .ai-stepper__dot {
  background: var(--ai-accent);
  border-color: var(--ai-accent-hover);
  color: #ffffff;
}

.ai-stepper__slow-cue {
  margin: 0;
  font-size: 12px;
  color: var(--ai-warn-ink);
  line-height: 1.45;
}
</style>
