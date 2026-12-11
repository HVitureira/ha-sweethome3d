import { ref } from 'vue'
import { isSmartDeviceFurniture } from '@/utils/deviceDetection'

export interface ExportConfirmState {
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  resolve: (confirmed: boolean) => void
}

// Module-scoped shared reactive state so ExportButtons.vue renders the in-DOM
// loading overlay & confirmation modal whether export is triggered from the
// corner button, Ctrl+E, or the AI Onboarding Wizard's "Save & Preview in 3D" CTA.
const isExporting = ref(false)
const loadingMessage = ref('')
const confirmDialog = ref<ExportConfirmState | null>(null)

function askConfirm(opts: {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
}): Promise<boolean> {
  return new Promise((resolve) => {
    confirmDialog.value = {
      title: opts.title,
      message: opts.message,
      confirmLabel: opts.confirmLabel ?? 'Continue',
      cancelLabel: opts.cancelLabel ?? 'Cancel',
      resolve,
    }
  })
}

function resolveConfirm(confirmed: boolean): void {
  const active = confirmDialog.value
  confirmDialog.value = null
  active?.resolve(confirmed)
}

function collectFurniture(furnitureList: SH3DFurniture[], out: SH3DFurniture[] = []): SH3DFurniture[] {
  if (!furnitureList) return out
  for (let i = 0; i < furnitureList.length; i++) {
    const piece = furnitureList[i]
    if (!piece) continue
    if (typeof piece.getFurniture === 'function') {
      const children = piece.getFurniture()
      if (children && children.length > 0) {
        collectFurniture(children, out)
        continue
      }
    }
    out.push(piece)
  }
  return out
}

function countHADevices(home: SH3DHome): number {
  let count = 0
  const UnityExportUtilities = (window as unknown as Record<string, any>).UnityExportUtilities
  if (home && typeof home.getFurniture === 'function') {
    const furniture = collectFurniture(home.getFurniture())
    for (let i = 0; i < furniture.length; i++) {
      const piece = furniture[i]
      const catalogId = UnityExportUtilities?.resolveCatalogId
        ? UnityExportUtilities.resolveCatalogId(piece)
        : (piece.getCatalogId ? piece.getCatalogId() : '')
      const matchedByExporter =
        UnityExportUtilities && UnityExportUtilities.isIoTDevice(catalogId, piece)
      if (matchedByExporter || isSmartDeviceFurniture(piece)) {
        count++
      }
    }
  }
  return count
}

export function getActiveHome(app: SH3DApplication | undefined): SH3DHome | null {
  const homes = app?.getHomes?.()
  if (!homes || homes.length === 0) return null
  return homes[homes.length - 1] ?? homes[0] ?? null
}

export function normalizeHomeName(rawName: unknown): string {
  if (typeof rawName !== 'string') return 'smart-home'
  const cleaned = rawName.trim().replace(/\.sh3x$/i, '').replace(/[/\\]+/g, '_')
  return cleaned.length > 0 ? cleaned : 'smart-home'
}

export function isUnsavedHome(app: SH3DApplication | undefined, rawName: unknown): boolean {
  if (typeof rawName !== 'string' || rawName.trim().length === 0) return true
  const defaultName = app?.configuration?.defaultHomeName
  return Boolean(defaultName && rawName === defaultName)
}

export function showExportNotification(
  message: string,
  type: 'success' | 'warning' | 'error' | 'info',
): void {
  console.log('[' + type + '] ' + message)
  const toast = document.createElement('div')
  toast.className = 'ha-toast ha-toast--' + type
  toast.textContent = message
  toast.title = 'Click to dismiss'
  toast.addEventListener('click', () => {
    if (toast.parentNode) toast.parentNode.removeChild(toast)
  })
  document.body.appendChild(toast)
  const durationMs = type === 'error' ? 9000 : 5000
  setTimeout(() => {
    if (toast.parentNode) toast.parentNode.removeChild(toast)
  }, durationMs)
}

function showError(message: string): void {
  console.error('❌ Export error:', message)
  showExportNotification('❌ ' + message, 'error')
}

export function useUnityExport() {
  async function exportForUnity(opts?: { skipUnsavedWarning?: boolean }): Promise<boolean> {
    if (isExporting.value || confirmDialog.value) return false

    console.log('📤 Starting Unity export to server...')
    const app = window.application
    const UnityExportUtilities = (window as unknown as Record<string, any>).UnityExportUtilities

    if (!app) {
      showError('Application not ready yet. Please wait a moment and try again.')
      return false
    }
    if (typeof UnityExportUtilities === 'undefined') {
      showError('Unity export utilities not loaded. Please refresh the page.')
      return false
    }

    try {
      const home = getActiveHome(app)
      if (!home) {
        showError('No home loaded yet. Please wait for the editor to finish loading or open a home.')
        return false
      }

      const rawHomeName = home.getName ? home.getName() : null
      if (!opts?.skipUnsavedWarning && isUnsavedHome(app, rawHomeName)) {
        const proceedUnsaved = await askConfirm({
          title: 'Home Not Saved Yet',
          message:
            'This floor plan has not been saved yet, so its exported files will not appear in the 3D Visualizer tab until you save the home first. Do you want to export anyway?',
          cancelLabel: 'Cancel (Save First)',
          confirmLabel: 'Export Anyway',
        })
        if (!proceedUnsaved) return false
      }

      const safeHomeName = normalizeHomeName(rawHomeName)
      const deviceCount = countHADevices(home)

      if (deviceCount === 0) {
        const proceedNoDevices = await askConfirm({
          title: 'No Smart Devices Found',
          message:
            'No smart devices were found in the floor plan. Add smart devices from the Smart Sensors, Smart Lights, Smart Switches, or Smart Thermostats catalog categories before exporting, or continue to export geometry only.',
          cancelLabel: 'Cancel',
          confirmLabel: 'Export Anyway',
        })
        if (!proceedNoDevices) return false
      }

      isExporting.value = true
      loadingMessage.value = 'Exporting for Unity: 3D model + device data → saving to server...'

      const result = await UnityExportUtilities.exportForUnity(
        home,
        window.homeComponent3D || null,
        safeHomeName,
        { download: false },
      )

      const files: { name: string; blob: Blob }[] = Array.isArray(result?.files) ? result.files : []
      if (files.length === 0) {
        showExportNotification('⚠️ Nothing exported — OBJExporter may not be loaded yet.', 'warning')
        return false
      }

      loadingMessage.value = `Uploading ${files.length} file(s) to server...`

      const succeeded: string[] = []
      const failed: string[] = []

      for (const { name, blob } of files) {
        try {
          const resp = await fetch(`writeData.php?path=${encodeURIComponent(name)}`, {
            method: 'POST',
            body: blob,
            credentials: 'same-origin',
          })
          if (resp.ok) {
            succeeded.push(`✓ ${name}`)
          } else {
            let detail = `HTTP ${resp.status}`
            try {
              const text = (await resp.text()).trim()
              if (text) detail += `: ${text.slice(0, 120)}`
            } catch {
              /* ignore */
            }
            failed.push(`✗ ${name} (${detail})`)
          }
        } catch (uploadErr: unknown) {
          failed.push(`✗ ${name} (${uploadErr instanceof Error ? uploadErr.message : 'network error'})`)
        }
      }

      const devCount = result?.devices ?? '?'
      if (failed.length === files.length) {
        showError(`Unity export upload failed: ${failed.join(', ')}`)
        return false
      } else if (failed.length > 0) {
        showExportNotification(
          `⚠️ Partial export — Saved: ${succeeded.join(', ')} · Failed: ${failed.join(', ')}`,
          'warning',
        )
        window.dispatchEvent(new CustomEvent('ha-home-exported', { detail: { homeId: safeHomeName } }))
        return true
      } else {
        showExportNotification(
          `✅ Exported for Unity — ${succeeded.join(', ')} · ${devCount} device(s)`,
          'success',
        )
        window.dispatchEvent(new CustomEvent('ha-home-exported', { detail: { homeId: safeHomeName } }))
        return true
      }
    } catch (e: unknown) {
      showError('Unity export failed: ' + (e instanceof Error ? e.message : String(e)))
      console.error('❌ Unity export error:', e)
      return false
    } finally {
      isExporting.value = false
      loadingMessage.value = ''
    }
  }

  async function exportToOBJ(): Promise<void> {
    if (isExporting.value || confirmDialog.value) return

    console.log('📦 Starting OBJ export...')
    const app = window.application
    const OBJExporter =
      (window as unknown as Record<string, any>).OBJExporter ||
      (globalThis as unknown as Record<string, any>).OBJExporter

    if (!app) {
      showError('Application not ready yet. Please wait a moment and try again.')
      return
    }
    if (typeof OBJExporter !== 'function') {
      showError('OBJExporter not loaded. Please refresh the page.')
      return
    }

    try {
      const home = getActiveHome(app)
      if (!home) {
        showError('No home loaded. Please create or open a home first.')
        return
      }

      const rawHomeName = home.getName ? home.getName() : null
      const safeHomeName = normalizeHomeName(rawHomeName)

      isExporting.value = true
      loadingMessage.value = 'Exporting 3D model to OBJ...'

      const exporter = new OBJExporter()
      const result = await exporter.exportToOBJ(
        home,
        window.homeComponent3D || null,
        safeHomeName + '.zip',
        { download: true },
      )

      console.log('✅ OBJ export complete:', result)
      showExportNotification(`Export successful! ${result.vertices} vertices, ${result.faces} faces`, 'success')
    } catch (e: unknown) {
      showError('OBJ export failed: ' + (e instanceof Error ? e.message : String(e)))
      console.error('❌ OBJ export error:', e)
    } finally {
      isExporting.value = false
      loadingMessage.value = ''
    }
  }

  function triggerSh3dSave(onSaved?: () => void): boolean {
    const app = window.application
    const home = getActiveHome(app)
    const ctrl = home ? app?.getHomeController?.(home) : null
    if (ctrl && typeof ctrl.save === 'function') {
      ctrl.save(onSaved)
      return true
    }
    return false
  }

  return {
    isExporting,
    loadingMessage,
    confirmDialog,
    resolveConfirm,
    exportForUnity,
    exportToOBJ,
    triggerSh3dSave,
  }
}
