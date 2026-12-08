import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  isSmartDeviceFurniture,
  isSwitchFurniture,
  isClimateFurniture,
  isMotionSensorFurniture,
  isMotionLightSensorFurniture,
} from '@/utils/deviceDetection'
import { getCustomProperty, setCustomProperty } from '@/services/furnitureService'

export const useFurnitureStore = defineStore('furniture', () => {
  const activeController = ref<SH3DFurniture | null>(null)
  const haEntityId = ref('')
  const controlsEntityId = ref('')
  const illuminanceEntityId = ref('')
  const batteryEntityId = ref('')
  const switchType = ref<'pressure' | 'fixed'>('fixed')
  const pendingProps = ref<Record<string, string>>({})

  const isSmartDevice = computed(() =>
    activeController.value ? isSmartDeviceFurniture(activeController.value) : false,
  )
  const isSwitchDevice = computed(() =>
    activeController.value ? isSwitchFurniture(activeController.value) : false,
  )
  const isClimateDevice = computed(() =>
    activeController.value ? isClimateFurniture(activeController.value) : false,
  )
  const isMotionSensor = computed(() =>
    activeController.value ? isMotionSensorFurniture(activeController.value) : false,
  )
  const isMotionLightSensor = computed(() =>
    activeController.value ? isMotionLightSensorFurniture(activeController.value) : false,
  )

  function loadFromController(controller: SH3DFurniture): void {
    activeController.value = controller
    haEntityId.value = getCustomProperty(controller, 'haEntityId') ?? ''
    controlsEntityId.value = getCustomProperty(controller, 'controlsEntityId') ?? ''
    illuminanceEntityId.value = getCustomProperty(controller, 'illuminanceEntityId') ?? ''
    batteryEntityId.value = getCustomProperty(controller, 'batteryEntityId') ?? ''
    const storedType = getCustomProperty(controller, 'switchType')
    switchType.value = storedType === 'pressure' ? 'pressure' : 'fixed'
    pendingProps.value = {}
  }

  function commitProperty(key: string, value: string): void {
    if (!activeController.value) return
    setCustomProperty(activeController.value, key, value)
    pendingProps.value[key] = value
  }

  function flushPendingProps(): void {
    if (!activeController.value) return
    for (const [key, value] of Object.entries(pendingProps.value)) {
      setCustomProperty(activeController.value, key, value)
    }
  }

  function reset(): void {
    activeController.value = null
    haEntityId.value = ''
    controlsEntityId.value = ''
    illuminanceEntityId.value = ''
    batteryEntityId.value = ''
    switchType.value = 'fixed'
    pendingProps.value = {}
  }

  return {
    activeController,
    haEntityId,
    controlsEntityId,
    illuminanceEntityId,
    batteryEntityId,
    switchType,
    pendingProps,
    isSmartDevice,
    isSwitchDevice,
    isClimateDevice,
    isMotionSensor,
    isMotionLightSensor,
    loadFromController,
    commitProperty,
    flushPendingProps,
    reset,
  }
})
