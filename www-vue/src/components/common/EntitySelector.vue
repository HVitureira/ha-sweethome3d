<template>
  <div class="entity-selector" :class="{ 'entity-selector--dark': theme === 'dark' }">
    <div ref="wrapRef" class="entity-selector__input-wrap">
      <input
        ref="inputRef"
        type="text"
        :size="theme === 'dark' ? undefined : 50"
        :value="query"
        :placeholder="placeholder"
        class="entity-selector__input"
        autocomplete="off"
        @input="onInput"
        @focus="onFocus"
        @blur="onBlur"
        @keydown="onKeydown"
      />
      <button
        v-if="clearable && query"
        type="button"
        class="entity-selector__clear"
        title="Clear entity binding"
        aria-label="Clear entity binding"
        @mousedown.prevent="clearEntity"
      >
        ×
      </button>
      <span v-if="isLoading" class="entity-selector__status" title="Loading entities...">...</span>
      <button
        v-else-if="error"
        type="button"
        class="entity-selector__retry"
        :title="`${error} — click to retry`"
        @mousedown.prevent="retryFetch"
      >
        &#9888;
      </button>
    </div>

    <!-- Teleported dropdown (avoids overflow clipping inside scrollable AI modals/drawers) -->
    <Teleport v-if="teleportDropdown" to="body">
      <div
        v-if="isOpen && (filtered.length > 0 || showEmptyState)"
        ref="dropdownRef"
        class="entity-selector__dropdown entity-selector__dropdown--portal"
        :class="{ 'entity-selector__dropdown--dark': theme === 'dark' }"
        :style="portalStyle"
        @mousedown.prevent
      >
        <div v-if="usingFallback" class="entity-selector__fallback-note">
          <span>HA API unavailable — showing fallback list</span>
          <button type="button" class="entity-selector__retry-link" @mousedown.prevent="retryFetch">Retry</button>
        </div>

        <template v-if="filtered.length > 0">
          <div
            v-for="(entity, i) in filtered"
            :key="entity.entity_id"
            :ref="(el) => { if (i === highlightedIndex) activeOptionEl = el as HTMLElement | null }"
            :class="['entity-selector__option', { 'entity-selector__option--active': i === highlightedIndex }]"
            @mousedown.prevent="selectEntity(entity)"
            @mouseenter="highlightedIndex = i"
          >
            <span class="entity-selector__id">{{ entity.entity_id }}</span>
            <span v-if="entity.friendly_name" class="entity-selector__name">{{ entity.friendly_name }}</span>
          </div>
        </template>

        <div v-else class="entity-selector__message">
          <span>{{ error || 'No matching entities' }}</span>
          <button v-if="error" type="button" class="entity-selector__retry-link" @mousedown.prevent="retryFetch">Retry</button>
        </div>
      </div>
    </Teleport>

    <!-- Inline dropdown (default for SweetHome3D Furniture Dialog) -->
    <template v-else>
      <div
        v-if="isOpen && filtered.length > 0"
        ref="dropdownRef"
        class="entity-selector__dropdown"
        :class="{ 'entity-selector__dropdown--dark': theme === 'dark' }"
      >
        <div
          v-for="(entity, i) in filtered"
          :key="entity.entity_id"
          :ref="(el) => { if (i === highlightedIndex) activeOptionEl = el as HTMLElement | null }"
          :class="['entity-selector__option', { 'entity-selector__option--active': i === highlightedIndex }]"
          @mousedown.prevent="selectEntity(entity)"
          @mouseenter="highlightedIndex = i"
        >
          <span class="entity-selector__id">{{ entity.entity_id }}</span>
          <span v-if="entity.friendly_name" class="entity-selector__name">{{ entity.friendly_name }}</span>
        </div>
      </div>

      <!-- Empty/error message inside dropdown area -->
      <div
        v-else-if="isOpen && !isLoading && effectiveEntities.length === 0 && error"
        class="entity-selector__dropdown entity-selector__message"
        :class="{ 'entity-selector__dropdown--dark': theme === 'dark' }"
      >
        {{ error }}
        <button type="button" class="entity-selector__retry-link" @mousedown.prevent="retryFetch">Retry</button>
      </div>
    </template>

    <div v-if="hint" class="ha-hint">{{ hint }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue'
import { fetchEntities, type HAEntity } from '@/services/haApiService'

const props = withDefaults(defineProps<{
  modelValue: string
  placeholder?: string
  hint?: string
  preferredDomain?: string
  preferredKeywords?: string[]
  theme?: 'light' | 'dark'
  teleportDropdown?: boolean
  clearable?: boolean
  fallbackEntities?: HAEntity[]
}>(), {
  placeholder: '',
  hint: '',
  preferredDomain: '',
  preferredKeywords: () => [],
  theme: 'light',
  teleportDropdown: false,
  clearable: false,
  fallbackEntities: () => [],
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'entities-loaded': [payload: { count: number; live: boolean }]
}>()

const query = ref(props.modelValue)
const entities = ref<HAEntity[]>([])
const isOpen = ref(false)
const isLoading = ref(false)
const error = ref<string | null>(null)
const highlightedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const wrapRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
const activeOptionEl = ref<HTMLElement | null>(null)
const portalStyle = ref<Record<string, string>>({})

// Sync query when modelValue changes externally
watch(() => props.modelValue, (v) => { query.value = v })

const usingFallback = computed(() => entities.value.length === 0 && (props.fallbackEntities?.length ?? 0) > 0)

const effectiveEntities = computed<HAEntity[]>(() => {
  if (entities.value.length > 0) return entities.value
  return props.fallbackEntities ?? []
})

const filtered = computed(() => {
  const q = query.value.toLowerCase().trim()
  const source = effectiveEntities.value
  const matched = q
    ? source.filter(
        (e) => e.entity_id.toLowerCase().includes(q) || e.friendly_name.toLowerCase().includes(q),
      )
    : source

  const domainPrefix = props.preferredDomain ? `${props.preferredDomain.toLowerCase()}.` : ''
  const keywords = (props.preferredKeywords ?? []).map((kw) => kw.toLowerCase()).filter(Boolean)
  if (!domainPrefix && keywords.length === 0) return matched.slice(0, 100)

  const domainAndKeyword: HAEntity[] = []
  const domainOnly: HAEntity[] = []
  const keywordOnly: HAEntity[] = []
  const others: HAEntity[] = []

  for (const entity of matched) {
    const idLower = entity.entity_id.toLowerCase()
    const nameLower = entity.friendly_name.toLowerCase()
    const inDomain = domainPrefix ? idLower.startsWith(domainPrefix) : false
    const hasKeyword = keywords.length > 0 && keywords.some((kw) => idLower.includes(kw) || nameLower.includes(kw))

    if (inDomain && hasKeyword) domainAndKeyword.push(entity)
    else if (inDomain) domainOnly.push(entity)
    else if (hasKeyword) keywordOnly.push(entity)
    else others.push(entity)
  }

  return [...domainAndKeyword, ...domainOnly, ...keywordOnly, ...others].slice(0, 100)
})

const showEmptyState = computed(() => !isLoading.value && (filtered.value.length === 0 || Boolean(error.value)))

function updatePortalPosition() {
  if (!props.teleportDropdown || !wrapRef.value) return
  const rect = wrapRef.value.getBoundingClientRect()
  const maxDropH = 240
  const spaceBelow = window.innerHeight - rect.bottom - 8
  const openUpward = spaceBelow < 160 && rect.top > spaceBelow
  const style: Record<string, string> = {
    position: 'fixed',
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 260) - 8))}px`,
    width: `${Math.max(rect.width, 260)}px`,
    maxHeight: `${Math.min(maxDropH, openUpward ? rect.top - 12 : Math.max(120, spaceBelow))}px`,
    zIndex: '10050',
  }
  if (openUpward) {
    style.bottom = `${window.innerHeight - rect.top + 2}px`
  } else {
    style.top = `${rect.bottom + 2}px`
  }
  portalStyle.value = style
}

function attachPositionListeners() {
  if (!props.teleportDropdown) return
  window.addEventListener('scroll', updatePortalPosition, true)
  window.addEventListener('resize', updatePortalPosition)
}

function detachPositionListeners() {
  window.removeEventListener('scroll', updatePortalPosition, true)
  window.removeEventListener('resize', updatePortalPosition)
}

watch(isOpen, (open) => {
  if (open) {
    nextTick(updatePortalPosition)
    attachPositionListeners()
  } else {
    detachPositionListeners()
  }
})

onUnmounted(detachPositionListeners)

async function loadEntities(force = false) {
  isLoading.value = true
  error.value = null
  try {
    entities.value = await fetchEntities(force)
    error.value = null
    emit('entities-loaded', { count: entities.value.length, live: true })
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load entities'
    emit('entities-loaded', { count: props.fallbackEntities?.length ?? 0, live: false })
  } finally {
    isLoading.value = false
  }
}

function onInput(e: Event) {
  query.value = (e.target as HTMLInputElement).value
  isOpen.value = true
  highlightedIndex.value = 0
  if (props.teleportDropdown) nextTick(updatePortalPosition)
}

function onFocus() {
  isOpen.value = true
  highlightedIndex.value = 0
  if (props.teleportDropdown) nextTick(updatePortalPosition)
  if (entities.value.length === 0) void loadEntities()
}

function onBlur() {
  setTimeout(() => {
    isOpen.value = false
    if (query.value !== props.modelValue) {
      emit('update:modelValue', query.value.trim())
    }
  }, 150)
}

function onKeydown(e: KeyboardEvent) {
  const list = filtered.value
  if (!isOpen.value || list.length === 0) {
    if (e.key === 'Enter') {
      emit('update:modelValue', query.value.trim())
    }
    return
  }

  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      highlightedIndex.value = (highlightedIndex.value + 1) % list.length
      scrollToActive()
      break
    case 'ArrowUp':
      e.preventDefault()
      highlightedIndex.value = (highlightedIndex.value - 1 + list.length) % list.length
      scrollToActive()
      break
    case 'Enter':
      e.preventDefault()
      selectEntity(list[highlightedIndex.value])
      break
    case 'Escape':
      e.preventDefault()
      e.stopPropagation()
      isOpen.value = false
      break
  }
}

function selectEntity(entity: HAEntity) {
  query.value = entity.entity_id
  emit('update:modelValue', entity.entity_id)
  isOpen.value = false
}

function clearEntity() {
  query.value = ''
  emit('update:modelValue', '')
  isOpen.value = false
}

function scrollToActive() {
  nextTick(() => {
    activeOptionEl.value?.scrollIntoView({ block: 'nearest' })
  })
}

async function retryFetch() {
  await loadEntities(true)
}

// Load eagerly on mount (cached from prefetch if already loaded)
void loadEntities()
</script>

<style scoped>
.entity-selector {
  position: relative;
  width: 100%;
}

.entity-selector__input-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  position: relative;
}

.entity-selector--dark .entity-selector__input {
  width: 100%;
  box-sizing: border-box;
  background: #101226;
  border: 1px solid #383e6a;
  border-radius: 6px;
  color: #e6ebff;
  padding: 7px 26px 7px 10px;
  font-size: 12px;
  font-family: 'Menlo', 'Consolas', monospace;
}

.entity-selector--dark .entity-selector__input::placeholder {
  color: #7d89b4;
  font-family: system-ui, sans-serif;
}

.entity-selector--dark .entity-selector__input:focus {
  outline: none;
  border-color: #6f8fff;
}

.entity-selector__clear {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  color: #9ba8d6;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 4px;
}

.entity-selector__clear:hover {
  color: #ffffff;
}

.entity-selector__status {
  font-size: 12px;
  color: #888;
}

.entity-selector__retry {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 16px;
  padding: 0 2px;
  color: #c00;
}

.entity-selector--dark .entity-selector__retry {
  color: #fbbf24;
}

.entity-selector__dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 9999;
  max-height: 240px;
  overflow-y: auto;
  background: #fff;
  border: 1px solid #ccc;
  border-top: none;
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.15);
  font-size: 13px;
}

.entity-selector__message {
  padding: 8px 10px;
  color: #888;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.entity-selector__retry-link {
  background: none;
  border: none;
  color: #0066cc;
  cursor: pointer;
  text-decoration: underline;
  font-size: 12px;
  padding: 0;
}

.entity-selector__option {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 4px 8px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
}

.entity-selector__option:hover,
.entity-selector__option--active {
  background: #e3f0ff;
}

.entity-selector__id {
  font-family: monospace;
  font-size: 12px;
  flex-shrink: 0;
}

.entity-selector__name {
  color: #888;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>

<!-- Global styles for Teleported dark dropdowns -->
<style>
.entity-selector__dropdown--portal {
  overflow-y: auto;
  border-radius: 6px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  pointer-events: all;
  font-family: system-ui, sans-serif;
  box-sizing: border-box;
}

.entity-selector__dropdown.entity-selector__dropdown--dark {
  background: #161830;
  border: 1px solid #444d82;
  color: #eef2ff;
}

.entity-selector__dropdown.entity-selector__dropdown--dark * {
  color: inherit;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__option {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  background: transparent;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__option:hover,
.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__option--active {
  background: #283366;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__id {
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 12px;
  color: #eef2ff;
  flex-shrink: 0;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__name {
  color: #9eb0df;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__fallback-note {
  padding: 6px 10px;
  font-size: 11px;
  color: #fde68a;
  background: #2b2416;
  border-bottom: 1px solid #594822;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__message {
  padding: 8px 10px;
  font-size: 12px;
  color: #b4c0e8;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.entity-selector__dropdown.entity-selector__dropdown--dark .entity-selector__retry-link {
  background: none;
  border: none;
  color: #8ab4ff;
  cursor: pointer;
  text-decoration: underline;
  font-size: 11px;
  padding: 0;
}
</style>
