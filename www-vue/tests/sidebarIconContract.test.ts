import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'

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
      setTimeout,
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
    expect(iconFallback.icon).toBe('')
    expect(rafCallback).toBeTypeOf('function')
    rafCallback!()
    expect(iconFallback.icon).toBe(`${prefix}:${iconName}`)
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
