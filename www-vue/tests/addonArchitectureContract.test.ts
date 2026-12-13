import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

const repoRoot = path.resolve(__dirname, '../..')
const addonRoot = path.join(repoRoot, 'sweethome3d')

describe('HASweetHome3D add-on architectural invariants contract', () => {
  it('enforces ceiling headroom (elevation + height <= 250 cm) across all ha_* items in DefaultFurnitureCatalog.json', () => {
    const catalogPath = path.join(addonRoot, 'www/lib/resources/DefaultFurnitureCatalog.json')
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as Record<string, string>

    const haIndices: number[] = []
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('catalogId#') && String(v).startsWith('ha_')) {
        haIndices.push(Number(k.split('#')[1]))
      }
    }
    expect(haIndices.length).toBe(13)

    for (const idx of haIndices) {
      const id = raw[`catalogId#${idx}`]
      const elev = Number(raw[`elevation#${idx}`] ?? 0)
      const height = Number(raw[`height#${idx}`] ?? 0)
      expect(elev, `${id} elevation must be >= 0`).toBeGreaterThanOrEqual(0)
      expect(elev + height, `${id} (${elev} + ${height} cm) exceeds 250 cm ceiling`).toBeLessThanOrEqual(250)
    }

    // Specific verified clearance for smart lights
    expect(Number(raw['elevation#107'])).toBe(225)
    expect(Number(raw['elevation#107']) + Number(raw['height#107'])).toBeLessThanOrEqual(240)
    expect(Number(raw['elevation#112'])).toBe(240)
    expect(Number(raw['elevation#112']) + Number(raw['height#112'])).toBeLessThanOrEqual(245)
  })

  it('maintains strict zero-exposed-host-port Ingress posture in config.yaml', () => {
    const configYaml = fs.readFileSync(path.join(addonRoot, 'config.yaml'), 'utf-8')
    expect(configYaml).toMatch(/^ingress:\s*true/m)
    expect(configYaml).toMatch(/^ingress_port:\s*8099/m)
    expect(configYaml).not.toMatch(/^ports:/m)
    expect(configYaml).not.toMatch(/^ports_description:/m)
    expect(configYaml).not.toContain('mcp_enabled')
    expect(configYaml).not.toContain('mcp_token')
    expect(configYaml).not.toContain('8100')
  })

  it('exposes only Ingress port 8099 and omits php82-dom/php82-xml in Dockerfile', () => {
    const dockerfile = fs.readFileSync(path.join(addonRoot, 'Dockerfile'), 'utf-8')
    expect(dockerfile).toMatch(/^EXPOSE\s+8099\s*$/m)
    expect(dockerfile).not.toContain('8100')
    expect(dockerfile).not.toContain('php82-dom')
    expect(dockerfile).not.toContain('php82-xml')
  })

  it('hardens nginx.conf (blocks /lib/*.php with 403, streams llmStream.php, serves /unity-visualizer/ without alias+try_files bug, no :8100 MCP server)', () => {
    const nginxConf = fs.readFileSync(path.join(addonRoot, 'rootfs/etc/nginx/nginx.conf'), 'utf-8')
    expect(nginxConf).toContain('listen 8099 default_server;')
    expect(nginxConf).toMatch(/location\s+~\s+\^\/lib\/.*\\\.php\$\s*\{[\s\S]*?return\s+403;/)
    expect(nginxConf).toContain('location = /llmStream.php')
    expect(nginxConf).toContain('fastcgi_buffering off;')
    expect(nginxConf).not.toContain('alias /var/www/html/unity-visualizer/;')
    expect(nginxConf).toMatch(/location\s+~\*\s+\\\.wasm\\\.br\$\s*\{[\s\S]*?types\s*\{\}[\s\S]*?default_type\s+application\/wasm;[\s\S]*?add_header\s+Content-Encoding\s+br\s+always;/)
    expect(nginxConf).not.toContain('listen 8100')
    expect(nginxConf).not.toContain('/mcp.php')
    expect(nginxConf).not.toContain('/llms.txt')
  })

  it('confirms production MCP files are removed while core Phase 1-2 hardening remains', () => {
    expect(fs.existsSync(path.join(addonRoot, 'www/mcp.php'))).toBe(false)
    expect(fs.existsSync(path.join(addonRoot, 'www/lib/HomeSpecSh3x.php'))).toBe(false)
    expect(fs.existsSync(path.join(addonRoot, 'www/llms.php'))).toBe(false)

    // Core Phase 1-2 AI & hardening files must remain present
    expect(fs.existsSync(path.join(addonRoot, 'www/lib/PathGuard.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/lib/LlmClient.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/lib/LlmConfigStore.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/lib/ToolSearch.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/homeSnapshot.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/llmStream.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/llmConfig.php'))).toBe(true)
    expect(fs.existsSync(path.join(addonRoot, 'www/haRegistry.php'))).toBe(true)
  })

  it('keeps ToolSearch.php catalog dimensions in meters and filters diagnostic/unsupported HA entities', () => {
    const toolSearch = fs.readFileSync(path.join(addonRoot, 'www/lib/ToolSearch.php'), 'utf-8')
    expect(toolSearch).toContain("'widthM'")
    expect(toolSearch).toContain("'depthM'")
    expect(toolSearch).toContain("'heightM'")
    expect(toolSearch).toContain("'elevationM'")
    expect(toolSearch).not.toContain("'widthCm'")
    expect(toolSearch).toContain('SUPPORTED_DOMAINS')
    expect(toolSearch).toContain('DIAGNOSTIC_DEVICE_CLASSES')
    expect(toolSearch).toContain('resolveEntityDomain')

    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf-8')
    expect(readme).not.toContain('/llms.txt')
    expect(readme).not.toContain('mcp.php')
  })
})
