// When HASweetHome3D is opened directly via Home Assistant Ingress (e.g. cold reload
// on /hasweethome3d before any Lovelace dashboard has loaded), Home Assistant will not
// have evaluated Lovelace resources yet. Because the Ingress iframe shares the exact
// same origin as the parent Home Assistant frontend, we can idempotently inject our
// /local/ha-sweethome3d-icons.js module into the parent <head> so both admin and
// non-admin users see the custom sidebar icon without needing configuration.yaml edits.

const ICON_MODULE_URL = '/local/ha-sweethome3d-icons.js'
const SCRIPT_MARKER_ATTR = 'data-hasweethome3d-icons'

export interface ParentWindowLike {
  customIcons?: Record<string, unknown>
  document?: {
    head?: { appendChild: (node: unknown) => unknown } | null
    querySelector: (selector: string) => unknown
    createElement: (tag: string) => {
      type: string
      src: string
      setAttribute: (name: string, value: string) => void
    }
  }
}

export function ensureParentSidebarIcon(
  win: { parent?: ParentWindowLike | null } = window,
): boolean {
  try {
    const parentWin = win.parent
    if (!parentWin || parentWin === win) return false
    if (parentWin.customIcons?.hasweethome3d) return false

    const parentDoc = parentWin.document
    if (!parentDoc?.head) return false
    if (!parentDoc.querySelector('home-assistant')) return false
    if (parentDoc.querySelector(`script[${SCRIPT_MARKER_ATTR}]`)) return false

    const script = parentDoc.createElement('script')
    script.type = 'module'
    script.src = ICON_MODULE_URL
    script.setAttribute(SCRIPT_MARKER_ATTR, 'true')
    parentDoc.head.appendChild(script)
    return true
  } catch {
    // Cross-origin iframe (e.g. standalone embed) — safely ignore
    return false
  }
}
