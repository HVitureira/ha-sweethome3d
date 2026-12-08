<template>
  <Teleport v-if="dialogOpen && teleportTarget" :to="(teleportTarget as unknown as string)">
    <div class="ha-vue-enhancer">

      <!-- HA Entity ID — shown for all smart devices -->
      <template v-if="store.isSmartDevice">
        <div class="label-cell ha-only">
          <div>{{ primaryEntityLabel }}</div>
        </div>
        <div class="ha-only">
          <EntitySelector
            :model-value="store.haEntityId"
            :placeholder="primaryEntityPlaceholder"
            :hint="primaryEntityHint"
            :preferred-domain="primaryPreferredDomain"
            :preferred-keywords="primaryPreferredKeywords"
            @update:model-value="onEntityIdChange"
          />
        </div>
      </template>

      <!-- Linked Illuminance entity — combo Motion & Light sensors (#106) only -->
      <template v-if="store.isMotionLightSensor">
        <div class="label-cell ha-motion-light-only">
          <div>☀️ Illuminance Entity:</div>
        </div>
        <div class="ha-motion-light-only">
          <EntitySelector
            :model-value="store.illuminanceEntityId"
            placeholder="sensor.sbmo_003z_aa82_illuminance"
            hint="Optional lux/illuminance sensor (auto-suggested from sibling entities; editable)"
            preferred-domain="sensor"
            :preferred-keywords="['illuminance', 'lux', 'light_level']"
            @update:model-value="onIlluminanceEntityChange"
          />
        </div>
      </template>

      <!-- Linked Battery entity — both Motion (#104) and Motion & Light (#106) sensors -->
      <template v-if="store.isMotionSensor">
        <div class="label-cell ha-motion-only">
          <div>🔋 Battery Entity:</div>
        </div>
        <div class="ha-motion-only">
          <EntitySelector
            :model-value="store.batteryEntityId"
            placeholder="sensor.sbmo_003z_aa82_battery"
            hint="Optional battery % sensor (auto-suggested from sibling entities; editable)"
            preferred-domain="sensor"
            :preferred-keywords="['battery']"
            @update:model-value="onBatteryEntityChange"
          />
        </div>
      </template>

      <!-- Controls Entity ID + Switch Type — switch devices only -->
      <template v-if="store.isSwitchDevice">
        <div class="label-cell ha-switch-only">
          <div>🔗 Controls Entity ID:</div>
        </div>
        <div class="ha-switch-only">
          <EntitySelector
            :model-value="store.controlsEntityId"
            placeholder="light.bedroom_ceiling"
            hint="The light entity this switch controls (e.g., light.bedroom_ceiling)"
            preferred-domain="light"
            @update:model-value="onControlsEntityChange"
          />
        </div>

        <div class="label-cell ha-switch-only">
          <div>⚡ Switch Type:</div>
        </div>
        <div class="ha-switch-only">
          <select
            class="ha-select"
            :value="store.switchType"
            @change="onSwitchTypeChange"
          >
            <option value="pressure">Pressure Switch (toggle + dimming)</option>
            <option value="fixed">Fixed Switch (toggle only)</option>
          </select>
          <div class="ha-hint">
            Pressure: long-press to dim. Regular: toggle only.
          </div>
        </div>
      </template>

    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useFurnitureDialog } from '@/composables/useFurnitureDialog'
import { useFurnitureStore } from '@/stores/furnitureStore'
import { fetchEntities } from '@/services/haApiService'
import { suggestSiblingMotionEntities } from '@/utils/deviceDetection'
import EntitySelector from '@/components/common/EntitySelector.vue'

const store = useFurnitureStore()
const { dialogOpen, teleportTarget } = useFurnitureDialog()

// Track last auto-suggested values so changing the motion entity updates auto-filled siblings
// without clobbering manual user overrides.
const lastAutoIlluminance = ref('')
const lastAutoBattery = ref('')

watch(
  () => store.activeController,
  () => {
    lastAutoIlluminance.value = ''
    lastAutoBattery.value = ''
  },
)

const primaryEntityLabel = computed(() => {
  if (store.isClimateDevice) return '❄️ HA Climate Entity:'
  if (store.isMotionSensor) return '🏃 HA Motion Entity:'
  return '🏠 HA Entity ID:'
})

const primaryEntityPlaceholder = computed(() => {
  if (store.isClimateDevice) return 'climate.living_room_ac'
  if (store.isMotionSensor) return 'binary_sensor.sbmo_003z_aa82_motion'
  return 'sensor.living_room_temperature'
})

const primaryEntityHint = computed(() => {
  if (store.isClimateDevice) {
    return 'Select your Home Assistant climate.* entity (e.g. Mitsubishi MELCloud)'
  }
  if (store.isMotionSensor) {
    return 'Select your Home Assistant binary_sensor.* motion entity (e.g. Shelly BLU Motion)'
  }
  return 'Enter the Home Assistant entity_id for this smart device'
})

const primaryPreferredDomain = computed(() => {
  if (store.isClimateDevice) return 'climate'
  if (store.isMotionSensor) return 'binary_sensor'
  return ''
})

const primaryPreferredKeywords = computed(() => {
  if (store.isMotionSensor) return ['motion', 'occupancy', 'presence', 'pir']
  return []
})

async function maybeSuggestMotionSiblings(motionEntityId: string): Promise<void> {
  if (!store.isMotionSensor || !motionEntityId.trim()) return
  try {
    const allEntities = await fetchEntities()
    const suggestions = suggestSiblingMotionEntities(motionEntityId, allEntities)

    if (
      store.isMotionLightSensor &&
      suggestions.illuminanceEntityId &&
      (!store.illuminanceEntityId || store.illuminanceEntityId === lastAutoIlluminance.value)
    ) {
      store.illuminanceEntityId = suggestions.illuminanceEntityId
      store.commitProperty('illuminanceEntityId', suggestions.illuminanceEntityId)
      lastAutoIlluminance.value = suggestions.illuminanceEntityId
    }

    if (
      suggestions.batteryEntityId &&
      (!store.batteryEntityId || store.batteryEntityId === lastAutoBattery.value)
    ) {
      store.batteryEntityId = suggestions.batteryEntityId
      store.commitProperty('batteryEntityId', suggestions.batteryEntityId)
      lastAutoBattery.value = suggestions.batteryEntityId
    }
  } catch {
    // HA entities unavailable — manual entry still works without interruption
  }
}

function onEntityIdChange(value: string): void {
  store.haEntityId = value
  store.commitProperty('haEntityId', value)
  void maybeSuggestMotionSiblings(value)
}

function onIlluminanceEntityChange(value: string): void {
  store.illuminanceEntityId = value
  store.commitProperty('illuminanceEntityId', value)
  if (value !== lastAutoIlluminance.value) {
    lastAutoIlluminance.value = ''
  }
}

function onBatteryEntityChange(value: string): void {
  store.batteryEntityId = value
  store.commitProperty('batteryEntityId', value)
  if (value !== lastAutoBattery.value) {
    lastAutoBattery.value = ''
  }
}

function onControlsEntityChange(value: string): void {
  store.controlsEntityId = value
  store.commitProperty('controlsEntityId', value)
}

function onSwitchTypeChange(e: Event): void {
  const value = (e.target as HTMLSelectElement).value as 'pressure' | 'fixed'
  store.switchType = value
  store.commitProperty('switchType', value)
}
</script>

<style scoped>
.ha-vue-enhancer {
  display: contents;
  pointer-events: auto;
}

.ha-hint {
  font-size: 0.85em;
  color: #666;
  margin-top: 0.3em;
}

.ha-select {
  padding: 4px 8px;
  font-size: 14px;
}
</style>
