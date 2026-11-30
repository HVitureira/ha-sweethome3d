import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { ensureParentSidebarIcon, type ParentWindowLike } from '../src/utils/ensureSidebarIcon'

const REPO_ROOT = path.resolve(__dirname, '../..')
const ADDON_ROOT = path.join(REPO_ROOT, 'sweethome3d')
const CONFIG_YAML = path.join(ADDON_ROOT, 'config.yaml')
const ICON_JS = path.join(ADDON_ROOT, 'www', 'ha-sweethome3d-icons.js')
const INIT_SH = path.join(ADDON_ROOT, 'rootfs', 'etc', 'cont-init.d', '00-sweethome3d.sh')
const REGISTER_PHP = path.join(ADDON_ROOT, 'www', 'lib', 'registerIcon.php')
const TAB_BAR_VUE = path.resolve(__dirname, '../src/components/layout/TabBar.vue')

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath)
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(buf.subarray(0, 8).equals(pngSig), `${path.basename(filePath)} must be a valid PNG`).toBe(true)
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  }
}

function getYamlScalar(yaml: string, key: string): string | null {
  const match = yaml.match(new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm'))
  return match ? match[1].replace(/^["']|["']$/g, '') : null
}

describe('Home Assistant Sidebar & Custom Icon Contract', () => {
  const configText = fs.readFileSync(CONFIG_YAML, 'utf-8')
  const panelIcon = getYamlScalar(configText, 'panel_icon')

  it('declares valid Ingress sidebar configuration in sweethome3d/config.yaml', () => {
    expect(getYamlScalar(configText, 'ingress')).toBe('true')
    expect(getYamlScalar(configText, 'ingress_port')).toBe('8099')
    expect(getYamlScalar(configText, 'panel_title')).toBe('HASweetHome3D')
    // Supervisor defaults panel_admin to true when omitted; keep false so non-admin users can access the sidebar
    expect(getYamlScalar(configText, 'panel_admin')).toBe('false')
    expect(getYamlScalar(configText, 'hassio_api')).toBe('true')
    expect(getYamlScalar(configText, 'homeassistant_api')).toBe('true')

    // HA Supervisor rejects static `ingress_panel:` in config.yaml (runtime option only)
    expect(configText).not.toMatch(/^\s*ingress_panel\s*:/m)

    // Modern Supervisor mount for /homeassistant (legacy config:rw mounted /config)
    expect(configText).toMatch(/^\s*-\s*homeassistant_config:rw\s*$/m)
    expect(configText).not.toMatch(/^\s*-\s*config:rw\s*$/m)
  })

  it('uses a valid single-colon prefix:name panel_icon matching HA <ha-icon> split(":", 2)', () => {
    expect(panelIcon).toBeTruthy()
    // Exactly two colon-separated segments (regression guard against custom:ha-sweethome3d:logo)
    expect(panelIcon).toMatch(/^[a-z0-9_-]+:[a-z0-9_-]+$/)
    expect(panelIcon!.split(':')).toHaveLength(2)
  })

  it('registers the exact config.yaml prefix on window.customIcons and window.customIconsets without clobbering existing packs', async () => {
    const [prefix, iconName] = panelIcon!.split(':')
    const code = fs.readFileSync(ICON_JS, 'utf-8')

    const existingPack = { getIcon: async () => ({ path: 'M0 0H1V1H0Z' }) }
    const existingLegacy = async () => ({ path: 'M0 0H1V1H0Z' })

    let loadIconCalled = 0
    let rafCallback: (() => void) | null = null
    const iconWithMethod = {
      tagName: 'HA-ICON',
      icon: `${prefix}:${iconName}`,
      _legacy: true,
      _loadIcon() {
        loadIconCalled += 1
      },
      children: [],
    }
    const iconFallback = {
      tagName: 'HA-ICON',
      icon: `${prefix}:${iconName}`,
      children: [],
    }
    const fakeHomeAssistant = {
      tagName: 'HOME-ASSISTANT',
      shadowRoot: {
        children: [
          {
            tagName: 'HOME-ASSISTANT-MAIN',
            shadowRoot: {
              children: [
                {
                  tagName: 'HA-DRAWER',
                  children: [
                    {
                      tagName: 'HA-SIDEBAR',
                      shadowRoot: {
                        children: [iconWithMethod, iconFallback],
                      },
                      children: [],
                    },
                  ],
                },
              ],
            },
            children: [],
          },
        ],
      },
      children: [],
    }

    const windowObj: Record<string, any> = {
      customIcons: { other: existingPack },
      customIconsets: { other: existingLegacy },
    }

    const sandbox: Record<string, any> = {
      window: windowObj,
      document: {
        querySelector: (sel: string) => (sel === 'home-assistant' ? fakeHomeAssistant : null),
      },
      queueMicrotask: (fn: () => void) => fn(),
      requestAnimationFrame: (fn: () => void) => {
        rafCallback = fn
      },
      setTimeout: () => 0,
    }

    vm.runInNewContext(code, sandbox, { filename: 'ha-sweethome3d-icons.js' })

    // Existing third-party icon packs remain untouched
    expect(windowObj.customIcons.other).toBe(existingPack)
    expect(windowObj.customIconsets.other).toBe(existingLegacy)

    // Modern window.customIcons API
    expect(windowObj.customIcons[prefix]).toBeDefined()
    expect(typeof windowObj.customIcons[prefix].getIcon).toBe('function')
    expect(typeof windowObj.customIcons[prefix].getIconList).toBe('function')

    const list = await windowObj.customIcons[prefix].getIconList()
    expect(list.map((x: { name: string }) => x.name)).toContain(iconName)

    const result = await windowObj.customIcons[prefix].getIcon(iconName)
    expect(result.viewBox).toBe('0 0 24 24')
    expect(typeof result.path).toBe('string')
    expect(result.path.trim().length).toBeGreaterThan(20)

    // Legacy window.customIconsets API returns identical payload
    expect(typeof windowObj.customIconsets[prefix]).toBe('function')
    const legacyResult = await windowObj.customIconsets[prefix](iconName)
    expect(legacyResult).toEqual(result)

    // Validate SVG path geometry: only valid commands, every subpath closed (no zero-area strokes)
    expect(result.path).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/)
    const subpaths = result.path
      .trim()
      .split(/(?=[Mm])/)
      .map((s: string) => s.trim())
      .filter(Boolean)
    expect(subpaths.length).toBeGreaterThanOrEqual(2)
    for (const sp of subpaths) {
      expect(sp, `Subpath must be closed with Z/z for <ha-svg-icon> fill: ${sp}`).toMatch(/[Zz]$/)
    }

    // Shadow DOM late-load refresh nudge works for both _loadIcon() and async Lit reset fallback
    expect(loadIconCalled).toBe(1)
    expect(iconWithMethod._legacy).toBe(false)
    expect(iconFallback.icon).toBe('mdi:blank')
    expect(rafCallback).toBeTypeOf('function')
    rafCallback!()
    expect(iconFallback.icon).toBe(`${prefix}:${iconName}`)
  })

  it('clears HA ha-icon _legacy=true latch when custom icon module loads after sidebar mount', async () => {
    const [prefix, iconName] = panelIcon!.split(':')
    const code = fs.readFileSync(ICON_JS, 'utf-8')

    // Faithful replica of home-assistant/frontend src/components/ha-icon.ts:
    // If _loadIcon() ran before window.customIcons[prefix] existed, _legacy latches to true
    // and _loadIcon() returns early on custom icons without resetting _legacy = false.
    const windowObj: Record<string, any> = {}
    const makeHaIcon = (exposePrivates: boolean) => {
      let currentIcon = `${prefix}:${iconName}`
      let legacy = true
      let resolvedPath: string | undefined
      const load = async () => {
        const [p, name] = currentIcon.split(':', 2)
        if (p === 'mdi') {
          legacy = false
          return
        }
        const custom = windowObj.customIcons?.[p]
        if (custom && typeof custom.getIcon === 'function') {
          const res = await custom.getIcon(name)
          resolvedPath = res.path
          return // Mirrors HA frontend bug: never resets legacy = false on custom icons
        }
        legacy = true
      }

      const el: Record<string, any> = {
        tagName: 'HA-ICON',
        children: [],
        get icon() {
          return currentIcon
        },
        set icon(val: string) {
          if (val !== currentIcon) {
            currentIcon = val
            void load()
          }
        },
        get renderedTag() {
          return legacy ? 'iron-icon' : 'ha-svg-icon'
        },
        get renderedPath() {
          return resolvedPath
        },
      }
      if (exposePrivates) {
        Object.defineProperty(el, '_legacy', {
          get: () => legacy,
          set: (v: boolean) => {
            legacy = v
          },
          enumerable: true,
        })
        el._loadIcon = load
      }
      return el
    }

    const iconDirect = makeHaIcon(true)
    const iconMinified = makeHaIcon(false)
    const rafQueue: Array<() => void> = []
    let timerCount = 0

    const sidebarNode = {
      tagName: 'HA-SIDEBAR',
      shadowRoot: { children: [iconDirect, iconMinified] },
      children: [],
    }
    const fakeHomeAssistant = {
      tagName: 'HOME-ASSISTANT',
      shadowRoot: {
        querySelector: (sel: string) =>
          sel === 'home-assistant-main'
            ? {
                tagName: 'HOME-ASSISTANT-MAIN',
                shadowRoot: {
                  querySelector: (s: string) => (s === 'ha-sidebar' ? sidebarNode : null),
                  children: [sidebarNode],
                },
                children: [],
              }
            : null,
        children: [sidebarNode],
      },
      children: [],
    }

    const sandbox: Record<string, any> = {
      window: windowObj,
      document: {
        querySelector: (sel: string) => (sel === 'home-assistant' ? fakeHomeAssistant : null),
      },
      queueMicrotask: (fn: () => void) => fn(),
      requestAnimationFrame: (fn: () => void) => {
        rafQueue.push(fn)
      },
      setTimeout: () => {
        timerCount += 1
        return timerCount
      },
    }

    vm.runInNewContext(code, sandbox, { filename: 'ha-sweethome3d-icons.js' })
    while (rafQueue.length > 0) rafQueue.shift()!()
    await new Promise((resolve) => setImmediate(resolve))

    expect(iconDirect.renderedTag).toBe('ha-svg-icon')
    expect(iconDirect.renderedPath).toBeTruthy()
    expect(iconMinified.renderedTag).toBe('ha-svg-icon')
    expect(iconMinified.renderedPath).toBeTruthy()
    // Short-circuit: when sidebar icon is already mounted, zero delayed timers are scheduled
    expect(timerCount).toBe(0)
  })

  it('schedules a bounded one-shot retry only when sidebar mounts after script load', async () => {
    const [prefix, iconName] = panelIcon!.split(':')
    const code = fs.readFileSync(ICON_JS, 'utf-8')

    let sidebarMounted = false
    let loadCalls = 0
    const delayedIcon = {
      tagName: 'HA-ICON',
      icon: `${prefix}:${iconName}`,
      _legacy: true,
      _loadIcon() {
        loadCalls += 1
      },
      children: [],
    }
    const timers: Array<{ fn: () => void; ms: number }> = []

    const sandbox: Record<string, any> = {
      window: {},
      document: {
        querySelector: (sel: string) => {
          if (sel !== 'home-assistant' || !sidebarMounted) return null
          return {
            tagName: 'HOME-ASSISTANT',
            shadowRoot: { children: [delayedIcon] },
            children: [],
          }
        },
      },
      queueMicrotask: (fn: () => void) => fn(),
      setTimeout: (fn: () => void, ms: number) => {
        timers.push({ fn, ms })
        return timers.length
      },
    }

    vm.runInNewContext(code, sandbox, { filename: 'ha-sweethome3d-icons.js' })
    // Not mounted yet -> schedules exactly one 300ms retry
    expect(timers).toHaveLength(1)
    expect(timers[0].ms).toBe(300)

    // Sidebar mounts before 300ms fires -> resolves icon and schedules NO further timer
    sidebarMounted = true
    timers[0].fn()
    expect(loadCalls).toBe(1)
    expect(delayedIcon._legacy).toBe(false)
    expect(timers).toHaveLength(1)
  })

  it('bootstraps parent HA sidebar icon on cold Ingress reload safely and idempotently', () => {
    const appended: Array<{ type: string; src: string; attrs: Record<string, string> }> = []
    let hasMarker = false

    const parentWin: ParentWindowLike = {
      customIcons: {},
      document: {
        head: {
          appendChild: (node: any) => {
            appended.push(node)
            hasMarker = true
            return node
          },
        },
        querySelector: (sel: string) => {
          if (sel === 'home-assistant') return {}
          if (sel === 'script[data-hasweethome3d-icons]') return hasMarker ? {} : null
          return null
        },
        createElement: () => {
          const el = {
            type: '',
            src: '',
            attrs: {} as Record<string, string>,
            setAttribute(k: string, v: string) {
              this.attrs[k] = v
            },
          }
          return el
        },
      },
    }

    // 1. Cold reload inside HA Ingress injects module script once
    expect(ensureParentSidebarIcon({ parent: parentWin })).toBe(true)
    expect(appended).toHaveLength(1)
    expect(appended[0].type).toBe('module')
    expect(appended[0].src).toBe('/local/ha-sweethome3d-icons.js')
    expect(appended[0].attrs['data-hasweethome3d-icons']).toBe('true')

    // 2. Second call is idempotent (marker present)
    expect(ensureParentSidebarIcon({ parent: parentWin })).toBe(false)
    expect(appended).toHaveLength(1)

    // 3. No-op when customIcons already registered
    parentWin.customIcons = { hasweethome3d: {} }
    hasMarker = false
    expect(ensureParentSidebarIcon({ parent: parentWin })).toBe(false)

    // 4. No-op in standalone mode (parent === self)
    const selfWin: { parent?: ParentWindowLike } = {}
    selfWin.parent = selfWin as unknown as ParentWindowLike
    expect(ensureParentSidebarIcon(selfWin)).toBe(false)

    // 5. Cross-origin SecurityError is safely swallowed
    const crossOriginParent = new Proxy(
      {},
      {
        get() {
          throw new Error('Blocked a frame with origin from accessing a cross-origin frame')
        },
      },
    ) as unknown as ParentWindowLike
    expect(ensureParentSidebarIcon({ parent: crossOriginParent })).toBe(false)
  })

  it('ships valid, square icon.png and optimized logo assets', () => {
    const iconDims = readPngDimensions(path.join(ADDON_ROOT, 'icon.png'))
    expect(iconDims.width).toBe(iconDims.height)
    expect(iconDims.width).toBeGreaterThanOrEqual(128)
    expect(iconDims.width).toBeLessThanOrEqual(512)

    const logoDims = readPngDimensions(path.join(ADDON_ROOT, 'logo.png'))
    expect(logoDims.width).toBeGreaterThanOrEqual(250)

    const tabLogoPath = path.join(ADDON_ROOT, 'www', 'ha-sweethome3d-logo.png')
    const tabLogoDims = readPngDimensions(tabLogoPath)
    expect(tabLogoDims.width).toBe(tabLogoDims.height)
    expect(fs.statSync(tabLogoPath).size).toBeLessThan(64 * 1024)
  })

  it('keeps 00-sweethome3d.sh LF-only, python3-free, and wired to registerIcon.php with CLI guard', () => {
    const rawInit = fs.readFileSync(INIT_SH)
    expect(rawInit.includes(Buffer.from('\r\n')), '00-sweethome3d.sh must use LF endings').toBe(false)

    const initText = rawInit.toString('utf-8')
    expect(initText).not.toMatch(/\bpython3\b/)
    expect(initText).toContain('ha-sweethome3d-icons.js')
    expect(initText).toContain('registerIcon.php')
    expect(initText).toContain('ingress_panel')
    // Guard against jq `//` treating JSON `false` as falsy
    expect(initText).not.toContain('.data.ingress_panel //')

    const registerPhpText = fs.readFileSync(REGISTER_PHP, 'utf-8')
    expect(registerPhpText).toContain("PHP_SAPI !== 'cli'")
  })

  it('uses an Ingress-safe relative logo path in TabBar.vue pointing to an existing web asset', () => {
    const tabBarText = fs.readFileSync(TAB_BAR_VUE, 'utf-8')
    // Must not use root-absolute src="/ha-sweethome3d-logo..." which 404s under HA Ingress
    expect(tabBarText).not.toMatch(/["']\/ha-sweethome3d-logo/)
    expect(tabBarText).toContain('ha-sweethome3d-logo.png')
    expect(fs.existsSync(path.join(ADDON_ROOT, 'www', 'ha-sweethome3d-logo.png'))).toBe(true)
  })
})
