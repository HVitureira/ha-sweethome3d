import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getEntityFieldHints } from '../src/ai/entityFieldHints'
import {
  AI_UI_SIZE_BOUNDS,
  clampDrawerWidth,
  clampWizardHeight,
  clampWizardWidth,
  useAiStore,
} from '../src/stores/aiStore'

const storageMap = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storageMap.get(k) ?? null,
  setItem: (k: string, v: string) => { storageMap.set(k, String(v)) },
  removeItem: (k: string) => { storageMap.delete(k) },
  clear: () => { storageMap.clear() },
})

describe('getEntityFieldHints (all 13 HA smart devices)', () => {
  it('maps climate, motion, combo motion+light, sensors, lights, and switches to expected domains and sibling flags', () => {
    expect(getEntityFieldHints('ha_climate_ac')).toMatchObject({
      preferredDomain: 'climate',
      isMotionSensor: false,
      isSwitchDevice: false,
    })
    expect(getEntityFieldHints('ha_sensor_motion')).toMatchObject({
      preferredDomain: 'binary_sensor',
      isMotionSensor: true,
      isMotionLightSensor: false,
    })
    expect(getEntityFieldHints('ha_sensor_motion_light')).toMatchObject({
      preferredDomain: 'binary_sensor',
      isMotionSensor: true,
      isMotionLightSensor: true,
    })
    expect(getEntityFieldHints('ha_sensor_temperature').preferredDomain).toBe('sensor')
    expect(getEntityFieldHints('ha_sensor_humidity').preferredDomain).toBe('sensor')
    expect(getEntityFieldHints('ha_sensor_temp_humidity').preferredDomain).toBe('sensor')
    expect(getEntityFieldHints('ha_sensor_light').preferredKeywords).toContain('illuminance')

    for (const lightId of ['ha_light_bulb', 'ha_light_dimmer', 'ha_light_ceiling']) {
      expect(getEntityFieldHints(lightId).preferredDomain).toBe('light')
    }
    expect(getEntityFieldHints('ha_switch_plug')).toMatchObject({
      preferredDomain: 'switch',
      isSwitchDevice: false,
    })
    for (const swId of ['ha_switch_regular', 'ha_switch_pressure']) {
      expect(getEntityFieldHints(swId)).toMatchObject({
        preferredDomain: 'switch',
        isSwitchDevice: true,
      })
    }
    expect(getEntityFieldHints('unknown_item').preferredDomain).toBe('')
  })
})

describe('aiStore resizable drawer and wizard sizing', () => {
  beforeEach(() => {
    storageMap.clear()
    setActivePinia(createPinia())
  })

  it('clamps drawer and wizard dimensions cleanly within bounds', () => {
    expect(clampDrawerWidth(100)).toBe(AI_UI_SIZE_BOUNDS.drawerMin)
    expect(clampDrawerWidth(2000)).toBe(AI_UI_SIZE_BOUNDS.drawerMax)
    expect(clampDrawerWidth(Number.NaN)).toBe(AI_UI_SIZE_BOUNDS.drawerDefault)

    expect(clampWizardWidth(200)).toBe(AI_UI_SIZE_BOUNDS.wizardMinW)
    expect(clampWizardWidth(3000)).toBe(AI_UI_SIZE_BOUNDS.wizardMaxW)
    expect(clampWizardHeight(100)).toBe(AI_UI_SIZE_BOUNDS.wizardMinH)
    expect(clampWizardHeight(3000)).toBe(AI_UI_SIZE_BOUNDS.wizardMaxH)
  })

  it('persists drawerWidth and wizard dimensions to localStorage and reloads them', () => {
    const store = useAiStore()
    expect(store.drawerWidth).toBe(440)
    expect(store.wizardWidth).toBe(920)

    store.setDrawerWidth(620)
    store.setWizardSize(1100, 820)
    expect(store.drawerWidth).toBe(620)
    expect(store.wizardWidth).toBe(1100)
    expect(store.wizardHeight).toBe(820)

    // New Pinia instance should restore saved sizes from localStorage
    setActivePinia(createPinia())
    const restored = useAiStore()
    expect(restored.drawerWidth).toBe(620)
    expect(restored.wizardWidth).toBe(1100)
    expect(restored.wizardHeight).toBe(820)
  })
})
