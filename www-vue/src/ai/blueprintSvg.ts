/**
 * Pure deterministic 2D SVG Blueprint Renderer for HomeSpec + Visual Diff Overlays.
 * Uses locked SweetHome3D top-down coordinates: +x East, +y South, clockwise angleDeg.
 */

import type { HomePatch, HomeSpec } from './homeSpec'

export interface BlueprintBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
  viewBox: string
}

export interface BlueprintDiffIds {
  addedIds: Set<string>
  modifiedIds: Set<string>
  removedIds: Set<string>
}

export function extractDiffIds(patch?: HomePatch | null): BlueprintDiffIds {
  const addedIds = new Set<string>()
  const modifiedIds = new Set<string>()
  const removedIds = new Set<string>()
  if (!patch) return { addedIds, modifiedIds, removedIds }

  for (const op of patch.ops) {
    switch (op.op) {
      case 'add_room':
        addedIds.add(op.room.id)
        break
      case 'update_room':
        modifiedIds.add(op.id)
        break
      case 'remove_room':
        removedIds.add(op.id)
        break
      case 'add_wall':
        addedIds.add(op.wall.id)
        break
      case 'update_wall':
        modifiedIds.add(op.id)
        break
      case 'remove_wall':
        removedIds.add(op.id)
        break
      case 'add_opening':
        addedIds.add(op.opening.id)
        break
      case 'add_item':
        addedIds.add(op.item.id)
        break
      case 'update_item':
        modifiedIds.add(op.id)
        break
      case 'remove_item':
        removedIds.add(op.id)
        break
      case 'bind_ha_entity':
        modifiedIds.add(op.itemId)
        break
    }
  }
  return { addedIds, modifiedIds, removedIds }
}

export function computeBlueprintBounds(spec: HomeSpec, paddingM = 0.8): BlueprintBounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const pushPt = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  for (const w of spec.walls) {
    pushPt(w.x1, w.y1)
    pushPt(w.x2, w.y2)
  }
  for (const r of spec.rooms) {
    for (const [px, py] of r.points) pushPt(px, py)
  }
  for (const it of spec.items) {
    pushPt(it.x, it.y)
  }

  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 8
    maxY = 6
  }

  const x0 = minX - paddingM
  const y0 = minY - paddingM
  const width = Math.max(2, maxX - minX + paddingM * 2)
  const height = Math.max(2, maxY - minY + paddingM * 2)

  return {
    minX: x0,
    minY: y0,
    maxX: x0 + width,
    maxY: y0 + height,
    width,
    height,
    viewBox: `${x0.toFixed(2)} ${y0.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)}`,
  }
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function getDeviceColor(catalogId: string): string {
  if (catalogId.startsWith('ha_light_')) return '#f5c542'
  if (catalogId.startsWith('ha_sensor_')) return '#38bdf8'
  if (catalogId.startsWith('ha_switch_')) return '#a78bfa'
  if (catalogId.startsWith('ha_climate_')) return '#fb7185'
  return '#94a3b8'
}

export function resolveOpeningCoords(
  o: HomeSpec['openings'][number],
  walls: HomeSpec['walls'],
): { x: number; y: number; angleDeg: number } | null {
  if (typeof o.x === 'number' && typeof o.y === 'number') {
    return { x: o.x, y: o.y, angleDeg: o.angleDeg ?? 0 }
  }
  if (o.wallId) {
    const host = walls.find((w) => w.id === o.wallId)
    if (host) {
      const t = typeof o.offset === 'number' ? Math.max(0.05, Math.min(0.95, o.offset)) : 0.5
      const dx = host.x2 - host.x1
      const dy = host.y2 - host.y1
      return {
        x: host.x1 + dx * t,
        y: host.y1 + dy * t,
        angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
      }
    }
  }
  return null
}

function pointInPolygon(px: number, py: number, pts: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]
    const [xj, yj] = pts[j]
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

/**
 * Compute a clean top-left interior anchor point for a room label so it stays clear
 * of ceiling lights / smart devices placed near the room centroid (and nudges below
 * north-wall sensors if a smart device sits directly on the top-left corner).
 */
export function computeRoomLabelPosition(
  points: [number, number][],
  items?: Array<{ x: number; y: number }>,
  labelText?: string,
): [number, number] {
  if (points.length === 0) return [0, 0]

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  const w = Math.max(0.1, maxX - minX)
  const h = Math.max(0.1, maxY - minY)
  const padX = Math.min(0.24, Math.max(0.1, w * 0.08))
  const padY = Math.min(0.24, Math.max(0.1, h * 0.08))

  const estLabelW = Math.min(w * 0.85, Math.max(0.8, (labelText?.length ?? 10) * 0.145))
  const labelH = 0.28

  const collidesWithItems = (lx: number, ly: number): boolean => {
    if (!items || items.length === 0) return false
    for (const it of items) {
      // Device marker circle (r ~ 0.19) + its caption underneath (y + 0.38)
      const ix0 = it.x - 0.26
      const ix1 = it.x + 0.26
      const iy0 = it.y - 0.22
      const iy1 = it.y + 0.44
      if (lx < ix1 && lx + estLabelW > ix0 && ly < iy1 && ly + labelH > iy0) {
        return true
      }
    }
    return false
  }

  const candX = minX + padX
  const candY = minY + padY
  if (points.length >= 3 && pointInPolygon(candX, candY, points)) {
    if (!collidesWithItems(candX, candY)) {
      return [candX, candY]
    }
    // Try nudging down inside the upper-left interior (below north-wall sensors, above center ceiling light)
    for (const altY of [minY + Math.min(0.76, h * 0.26), maxY - padY - labelH]) {
      if (altY > minY && altY < maxY && pointInPolygon(candX, altY, points) && !collidesWithItems(candX, altY)) {
        return [candX, altY]
      }
    }
    return [candX, candY]
  }

  // Non-rectangular / L-shaped rooms where top-left bbox corner is outside the polygon:
  // scan top interior horizontal slices and anchor near the leftmost interior edge.
  if (points.length >= 3) {
    let firstInterior: [number, number] | null = null
    for (const yFrac of [padY / h, 0.22, 0.4, 0.72]) {
      const scanY = minY + h * Math.min(0.85, Math.max(0.05, yFrac))
      const xs: number[] = []
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [x1, y1] = points[i]
        const [x2, y2] = points[j]
        if ((y1 > scanY) !== (y2 > scanY)) {
          xs.push(x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1))
        }
      }
      xs.sort((a, b) => a - b)
      if (xs.length >= 2) {
        const segW = xs[1] - xs[0]
        const segPad = Math.min(padX, Math.max(0.06, segW * 0.12))
        const pos: [number, number] = [xs[0] + segPad, scanY]
        if (!firstInterior) firstInterior = pos
        if (!collidesWithItems(pos[0], pos[1])) {
          return pos
        }
      }
    }
    if (firstInterior) return firstInterior
  }

  const cx = points.reduce((s, p) => s + p[0], 0) / points.length
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length
  return [cx, cy]
}

export function renderBlueprintSvgString(spec: HomeSpec, patch?: HomePatch | null): string {
  const bounds = computeBlueprintBounds(spec)
  const diff = extractDiffIds(patch)
  const parts: string[] = []

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bounds.viewBox}" width="100%" height="100%" style="background:#0f172a">`,
  )

  // 1-meter subtle grid pattern
  parts.push(
    '<defs><pattern id="grid1m" width="1" height="1" patternUnits="userSpaceOnUse">' +
      '<path d="M 1 0 L 0 0 0 1" fill="none" stroke="#1e293b" stroke-width="0.03"/>' +
      '</pattern></defs>',
  )
  parts.push(
    `<rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="url(#grid1m)"/>`,
  )

  // Rooms
  for (const room of spec.rooms) {
    if (room.points.length < 3) continue
    const ptsAttr = room.points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
    const isAdded = diff.addedIds.has(room.id)
    const isMod = diff.modifiedIds.has(room.id)
    const fill = isAdded ? 'rgba(34,197,94,0.18)' : isMod ? 'rgba(245,158,11,0.18)' : 'rgba(59,130,246,0.12)'
    const stroke = isAdded ? '#22c55e' : isMod ? '#f59e0b' : '#334155'
    parts.push(`<polygon points="${ptsAttr}" fill="${fill}" stroke="${stroke}" stroke-width="0.04"/>`)

    const [lx, ly] = computeRoomLabelPosition(room.points, spec.items, room.name)
    parts.push(
      `<text x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" fill="#cbd5e1" font-size="0.26" font-family="system-ui,sans-serif" text-anchor="start" dominant-baseline="hanging">${escapeXml(room.name)}</text>`,
    )
  }

  // Walls
  for (const w of spec.walls) {
    const isAdded = diff.addedIds.has(w.id)
    const isMod = diff.modifiedIds.has(w.id)
    const stroke = isAdded ? '#4ade80' : isMod ? '#fbbf24' : '#e2e8f0'
    const sw = Math.max(0.08, w.thickness ?? 0.12)
    parts.push(
      `<line x1="${w.x1.toFixed(2)}" y1="${w.y1.toFixed(2)}" x2="${w.x2.toFixed(2)}" y2="${w.y2.toFixed(2)}" stroke="${stroke}" stroke-width="${sw.toFixed(2)}" stroke-linecap="square"/>`,
    )
  }

  // Openings (doors & windows)
  for (const o of spec.openings) {
    const pos = resolveOpeningCoords(o, spec.walls)
    if (!pos) continue
    const isWindow = o.catalogId.toLowerCase().includes('window')
    const color = diff.addedIds.has(o.id) ? '#4ade80' : isWindow ? '#60a5fa' : '#f59e0b'
    const w = o.width ?? (isWindow ? 1.0 : 0.9)
    parts.push(
      `<g transform="translate(${pos.x.toFixed(2)},${pos.y.toFixed(2)}) rotate(${pos.angleDeg.toFixed(1)})">` +
        `<rect x="${(-w / 2).toFixed(2)}" y="-0.09" width="${w.toFixed(2)}" height="0.18" fill="${color}" rx="0.02"/>` +
        '</g>',
    )
  }

  // Furniture & Smart Devices
  for (const it of spec.items) {
    const isHa = it.catalogId.startsWith('ha_')
    const isAdded = diff.addedIds.has(it.id)
    const isMod = diff.modifiedIds.has(it.id)
    const stroke = isAdded ? '#4ade80' : isMod ? '#fbbf24' : '#0f172a'

    if (isHa) {
      const fill = getDeviceColor(it.catalogId)
      parts.push(
        `<g transform="translate(${it.x.toFixed(2)},${it.y.toFixed(2)})">` +
          `<circle r="0.18" fill="${fill}" stroke="${stroke}" stroke-width="0.05"/>` +
          `<text y="0.34" fill="#f8fafc" font-size="0.18" font-family="system-ui,sans-serif" text-anchor="middle">${escapeXml(it.name || it.catalogId)}</text>` +
          '</g>',
      )
    } else {
      const w = Math.max(0.35, it.width ?? 0.8)
      const d = Math.max(0.35, it.depth ?? 0.6)
      const rot = it.angleDeg ?? 0
      parts.push(
        `<g transform="translate(${it.x.toFixed(2)},${it.y.toFixed(2)}) rotate(${rot.toFixed(1)})">` +
          `<rect x="${(-w / 2).toFixed(2)}" y="${(-d / 2).toFixed(2)}" width="${w.toFixed(2)}" height="${d.toFixed(2)}" fill="rgba(148,163,184,0.35)" stroke="${stroke}" stroke-width="0.04" rx="0.05"/>` +
          '</g>',
      )
    }
  }

  parts.push('</svg>')
  return parts.join('')
}
