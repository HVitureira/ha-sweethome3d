<script setup lang="ts">
export type IconName =
  | 'openrouter'
  | 'gemini'
  | 'anthropic'
  | 'openai'
  | 'home_assistant'
  | 'opencode'
  | 'opencode_go'
  | 'ollama'
  | 'openai_compatible'
  | 'none'
  | 'spark'
  | 'sliders'
  | 'pen'
  | 'plan'
  | 'bolt'
  | 'link'
  | 'undo'
  | 'history'
  | 'eye'
  | 'cube'
  | 'refresh'
  | 'mic'
  | 'stop'
  | 'check'
  | 'alert'
  | 'sun'
  | 'battery'
  | 'maximize'
  | 'minimize'
  | 'close'
  | 'chevron-down'
  | 'chevron-right'
  | 'key'
  | 'trash'
  | 'arrow-right'
  | 'arrow-left'

withDefaults(
  defineProps<{
    name: IconName | string
    size?: number
  }>(),
  { size: 16 },
)
</script>

<template>
  <svg
    class="ai-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <!-- Provider marks (recognizable geometric brand marks in authentic colours) -->
    <template v-if="name === 'openrouter'">
      <path d="M4 12h4.5l3.5-5.5h8" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M4 12h4.5l3.5 5.5h8" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M17.5 4.2 20 6.5l-2.5 2.3" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M17.5 15.2 20 17.5l-2.5 2.3" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="4.5" cy="12" r="2" fill="#93c5fd" />
    </template>

    <template v-else-if="name === 'gemini'">
      <path
        d="M12 2.5c1.2 5.4 4.1 8.3 9.5 9.5-5.4 1.2-8.3 4.1-9.5 9.5-1.2-5.4-4.1-8.3-9.5-9.5 5.4-1.2 8.3-4.1 9.5-9.5Z"
        fill="url(#gemini-grad)"
      />
      <defs>
        <linearGradient id="gemini-grad" x1="2.5" y1="2.5" x2="21.5" y2="21.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#4285f4" />
          <stop offset="55%" stop-color="#38bdf8" />
          <stop offset="100%" stop-color="#34a853" />
        </linearGradient>
      </defs>
    </template>

    <template v-else-if="name === 'anthropic'">
      <path
        d="M13.7 4.5h2.9L21 19.5h-2.9l-1-3.3H13l-1 3.3h-2.8l4.5-15Zm.2 9h2.4l-1.2-4.2-1.2 4.2Z"
        fill="#d97757"
      />
      <path d="M7.6 4.5h2.8L6 19.5H3.1l4.5-15Z" fill="#f0a287" />
    </template>

    <template v-else-if="name === 'openai'">
      <circle cx="12" cy="12" r="8.5" stroke="#10a37f" stroke-width="1.8" />
      <path
        d="M12 6.5v11M7.2 9.25l9.6 5.5M16.8 9.25l-9.6 5.5"
        stroke="#10a37f"
        stroke-width="1.7"
        stroke-linecap="round"
      />
      <circle cx="12" cy="12" r="2.2" fill="#111318" stroke="#10a37f" stroke-width="1.6" />
    </template>

    <template v-else-if="name === 'home_assistant'">
      <path
        d="M3.5 11.2 12 3.5l8.5 7.7V20a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-8.8Z"
        stroke="#18bcf2"
        stroke-width="1.8"
        stroke-linejoin="round"
      />
      <path d="M12 10v7M12 15l-3-2.5M12 13.5l3-2.5" stroke="#18bcf2" stroke-width="1.8" stroke-linecap="round" />
      <circle cx="12" cy="9.5" r="1.3" fill="#18bcf2" />
      <circle cx="8.6" cy="12.2" r="1.2" fill="#18bcf2" />
      <circle cx="15.4" cy="10.8" r="1.2" fill="#18bcf2" />
    </template>

    <template v-else-if="name === 'opencode' || name === 'opencode_go'">
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke="#93c5fd" stroke-width="1.8" />
      <path d="m8 9.5 3 2.5-3 2.5M13 14.5h3.5" stroke="#93c5fd" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'ollama'">
      <rect x="4" y="5" width="16" height="14" rx="3" stroke="#e2e8f0" stroke-width="1.8" />
      <path d="M8 10h8M8 14h5" stroke="#e2e8f0" stroke-width="1.8" stroke-linecap="round" />
      <circle cx="16.5" cy="14" r="1.2" fill="#10b981" />
    </template>

    <template v-else-if="name === 'openai_compatible'">
      <rect x="4" y="4" width="16" height="6" rx="1.8" stroke="#9aa4b4" stroke-width="1.75" />
      <rect x="4" y="14" width="16" height="6" rx="1.8" stroke="#9aa4b4" stroke-width="1.75" />
      <circle cx="7.5" cy="7" r="1" fill="#9aa4b4" />
      <circle cx="7.5" cy="17" r="1" fill="#9aa4b4" />
    </template>

    <template v-else-if="name === 'none'">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.75" />
      <path d="m6.5 6.5 11 11" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </template>

    <!-- UI Glyphs (uniform 1.75px monochrome stroke inheriting currentColor) -->
    <template v-else-if="name === 'spark'">
      <path
        d="M12 3v3.5M12 17.5V21M3 12h3.5M17.5 12H21M6.3 6.3l2.2 2.2M15.5 15.5l2.2 2.2M17.7 6.3l-2.2 2.2M8.5 15.5l-2.2 2.2"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
      <circle cx="12" cy="12" r="2.2" stroke="currentColor" stroke-width="1.75" />
    </template>

    <template v-else-if="name === 'sliders'">
      <path
        d="M4 6h16M4 12h16M4 18h16"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
      <circle cx="9" cy="6" r="2" fill="#111318" stroke="currentColor" stroke-width="1.75" />
      <circle cx="15" cy="12" r="2" fill="#111318" stroke="currentColor" stroke-width="1.75" />
      <circle cx="10" cy="18" r="2" fill="#111318" stroke="currentColor" stroke-width="1.75" />
    </template>

    <template v-else-if="name === 'pen'">
      <path
        d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'plan'">
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.8" stroke="currentColor" stroke-width="1.75" />
      <path d="M10.5 4.5v15M10.5 12h10" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'bolt'">
      <path
        d="M13 2.5 4.5 13h6.5l-1 8.5L19.5 11H13l0-8.5Z"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'link'">
      <path
        d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.2"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
      <path
        d="M14 11a5 5 0 0 0-7.07 0L4.81 13.1a5 5 0 0 0 7.07 7.07l1.42-1.4"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </template>

    <template v-else-if="name === 'undo'">
      <path
        d="M9 7 4 12l5 5"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M4 12h10.5a4.5 4.5 0 1 1 0 9H11"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </template>

    <template v-else-if="name === 'history'">
      <path
        d="M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'eye'">
      <path
        d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linejoin="round"
      />
      <circle cx="12" cy="12" r="2.5" stroke="currentColor" stroke-width="1.75" />
    </template>

    <template v-else-if="name === 'cube'">
      <path
        d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linejoin="round"
      />
      <path d="M4 7.5 12 12l8-4.5M12 12v9" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'refresh'">
      <path
        d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'mic'">
      <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="1.75" />
      <path
        d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </template>

    <template v-else-if="name === 'stop'">
      <rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.75" />
    </template>

    <template v-else-if="name === 'check'">
      <path
        d="m5 12.5 4.5 4.5L19 7.5"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'alert'">
      <path
        d="M12 3.5 21 19.5H3L12 3.5Z"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linejoin="round"
      />
      <path d="M12 9.5v4.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
      <circle cx="12" cy="16.8" r="0.9" fill="currentColor" />
    </template>

    <template v-else-if="name === 'sun'">
      <circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.75" />
      <path
        d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </template>

    <template v-else-if="name === 'battery'">
      <rect x="3" y="7" width="16" height="10" rx="2" stroke="currentColor" stroke-width="1.75" />
      <path d="M21 10v4M7 10.5v3M11 10.5v3" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'maximize'">
      <path
        d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'minimize'">
      <path
        d="M14 10h5M14 10V5M10 14H5M10 14v5M20 4l-6 6M4 20l6-6"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'close'">
      <path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'chevron-down'">
      <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'chevron-right'">
      <path d="m9 6 6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'key'">
      <circle cx="8" cy="14" r="4" stroke="currentColor" stroke-width="1.75" />
      <path d="m11 11 8.5-8.5M16 6l2.5 2.5M18.5 3.5 21 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'trash'">
      <path
        d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 17 20l1-13M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="name === 'arrow-right'">
      <path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'arrow-left'">
      <path d="M19 12H5M11 6l-6 6 6 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
    </template>
  </svg>
</template>

<style scoped>
.ai-icon {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}
</style>
