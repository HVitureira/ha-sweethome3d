<script setup lang="ts">
import { computed } from 'vue'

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
        <span class="ai-stepper__timer" title="Elapsed time">{{ formattedTimer }}</span>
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
        <span class="ai-stepper__dot">{{ idx < activeIndex ? '✓' : idx + 1 }}</span>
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
  background: #181a32;
  border: 1px solid #3c4678;
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: system-ui, sans-serif;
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
  border: 2px solid #4d5fa8;
  border-top-color: #8ab4ff;
  border-radius: 50%;
  flex-shrink: 0;
  animation: ai-spin 0.8s linear infinite;
}

@keyframes ai-spin {
  to { transform: rotate(360deg); }
}

.ai-stepper__label {
  font-size: 13px;
  color: #e4e8ff;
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
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 12px;
  color: #9ba8d6;
}

.ai-stepper__cancel {
  background: #3a2334;
  border: 1px solid #7f3b54;
  color: #ffc5d4;
  border-radius: 4px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ai-stepper__cancel:hover {
  background: #4e2b42;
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
  gap: 5px;
  font-size: 11px;
  color: #7c85ab;
}

.ai-stepper__item.is-done {
  color: #72e0a8;
}

.ai-stepper__item.is-current {
  color: #dce4ff;
  font-weight: 600;
}

.ai-stepper__dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #272b4d;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
}

.ai-stepper__item.is-done .ai-stepper__dot {
  background: #1f5c41;
  color: #a9f5cb;
}

.ai-stepper__item.is-current .ai-stepper__dot {
  background: #3a5fff;
  color: #ffffff;
}

.ai-stepper__slow-cue {
  margin: 0;
  font-size: 12px;
  color: #f3c969;
  line-height: 1.4;
}
</style>
