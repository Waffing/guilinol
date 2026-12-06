import * as THREE from 'three'

// Procedural 1024x1024 (4x4 grid of 256x256 cells) botanical albedo+alpha atlas & matching normal map.
// IDOK-1038 Round-3 calibrated to authentic Guilin daylight botanical photography:
//   - Deep desaturated species-specific foliage palettes (no neon grass-green!)
//   - Pinpoint 4-petal Osmanthus axillary blossoms (JinGui honey-gold / DanGui warm terracotta-amber / YinGui soft ivory)
//   - Smooth silvery-grey horizontal-lenticel Banyan bark + bundled fibrous aerial-root curtains (no comb teeth!)
//   - Lush two-ranked radiating Chinese Fir needle tufts + warm cinnamon-brown fibrous peeling bark
//   - Airy silver-olive Pagoda odd-pinnate compound leaves (40% sky lacework) + nodding warm cream panicles + smooth olive shoots
//
// Atlas layout (col, row — row 0 at top in Canvas2D, mapped to WebGL v = 1 - y):
//   Row 0 (seamless opaque barks):
//     (0,0) banyan bark (smooth silvery grey-brown, subtle horizontal lenticels, soft sinew)
//     (1,0) fir bark    (warm cinnamon-brown soft fibrous vertical peeling strips)
//     (2,0) osmanthus   (warm grey-brown fine shallow fissures + pale grey-green lichen)
//     (3,0) pagoda bark (rugged dark-charcoal interlocking longitudinal furrows & grey ridges)
//   Row 1 (alpha-cutout foliage sprigs):
//     (0,1) banyan deep glossy subtropical emerald-jade small oval-elliptical leaf cluster
//     (1,1) fir dense somber cool-pine two-ranked radiating needle-spray bough
//     (2,1) osmanthus deep leathery dark holly-green opposite evergreen leaf cluster
//     (3,1) pagoda airy silver-olive odd-pinnate compound leaves (11-13 matte leaflets, ~40% open gaps)
//   Row 2 (alpha-cutout blossoming foliage & panicles):
//     (0,2) osmanthus JinGui (金桂: pinpoint honey-gold axillary blossom micro-clusters)
//     (1,2) osmanthus DanGui (丹桂: pinpoint understated warm terracotta-amber axillary micro-clusters)
//     (2,2) osmanthus YinGui (银桂: whisper-soft ~10% pale ivory axillary specks)
//     (3,2) pagoda terminal conical flower panicle (花穗: feathery warm cream-ivory branching raceme)
//   Row 3 (special botanical layers):
//     (0,3) banyan clustered aerial-root curtain (气根帘: organic bundled fibrous tendrils, full drop)
//     (1,3) pagoda smooth olive-emerald young shoot bark (国槐光滑绿嫩枝)
//     (2,3) generic subtropical broadleaf cluster
//     (3,3) solid white fallback (untextured legacy parts & inner canopy volume)

export const ATLAS_GRID = 4
const CELL = 256
const SIZE = CELL * ATLAS_GRID

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function rgbStr(r: number, g: number, b: number, a = 1) {
  return `rgba(${Math.max(0, Math.min(255, Math.round(r)))},${Math.max(0, Math.min(255, Math.round(g)))},${Math.max(0, Math.min(255, Math.round(b)))},${a})`
}

function drawLeafBlade(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, ang: number, len: number, wid: number,
  fill: string, edge?: string, midrib?: string,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(ang)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.quadraticCurveTo(len * 0.45, -wid, len, 0)
  ctx.quadraticCurveTo(len * 0.45, wid, 0, 0)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  if (edge) {
    ctx.strokeStyle = edge
    ctx.lineWidth = 0.85
    ctx.stroke()
  }
  if (midrib) {
    ctx.beginPath()
    ctx.moveTo(len * 0.08, 0)
    ctx.lineTo(len * 0.86, 0)
    ctx.strokeStyle = midrib
    ctx.lineWidth = 0.75
    ctx.stroke()
  }
  ctx.restore()
}

function paintSeamlessBark(
  colCtx: CanvasRenderingContext2D,
  hgtCtx: CanvasRenderingContext2D,
  cx: number, cy: number,
  kind: 'banyan' | 'fir' | 'osmanthus' | 'pagoda' | 'shoot',
) {
  const ox = cx * CELL, oy = cy * CELL
  const cImg = colCtx.createImageData(CELL, CELL)
  const hImg = hgtCtx.createImageData(CELL, CELL)
  const cd = cImg.data, hd = hImg.data
  const tau = Math.PI * 2

  const hash2 = (ix: number, iy: number, s: number) => {
    let n = Math.imul(((ix % 64) + 64) % 64, 374761393)
      ^ Math.imul(((iy % 64) + 64) % 64, 668265263)
      ^ Math.imul(s, 1442695041)
    n = Math.imul(n ^ (n >>> 13), 1274126177)
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296
  }
  const tileNoise = (u: number, v: number, fx: number, fy: number, s: number) => {
    const x = u * fx, y = v * fy
    const ix = Math.floor(x), iy = Math.floor(y)
    const tx = x - ix, ty = y - iy
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty)
    const p00 = hash2(ix % fx, iy % fy, s)
    const p10 = hash2((ix + 1) % fx, iy % fy, s)
    const p01 = hash2(ix % fx, (iy + 1) % fy, s)
    const p11 = hash2((ix + 1) % fx, (iy + 1) % fy, s)
    return (p00 + (p10 - p00) * sx) * (1 - sy) + (p01 + (p11 - p01) * sx) * sy
  }

  for (let py = 0; py < CELL; py++) {
    const v = py / CELL
    for (let px = 0; px < CELL; px++) {
      const u = px / CELL
      const idx = (py * CELL + px) * 4
      let r = 128, g = 120, b = 112, h = 0.5

      if (kind === 'banyan') {
        // Authentic Ficus microcarpa bark: smooth silvery grey-brown + sculptural muscular flutes +
        // CRISP horizontal lenticel dashes & subtle mossy mottling (clearly readable in close-up!)
        const sinew = tileNoise(u, v, 4, 2, 11) * 0.55 + tileNoise(u, v, 8, 4, 17) * 0.45
        const grain = tileNoise(u, v, 20, 20, 23)
        const lent = tileNoise(u, v, 7, 56, 31)
        const lentDark = tileNoise(u, v + 0.008, 7, 56, 31)
        const lentMask = lent > 0.68 ? Math.pow((lent - 0.68) / 0.32, 0.8) : 0
        const lentShadow = lentDark > 0.72 && lent <= 0.68 ? 0.18 : 0
        const patch = tileNoise(u, v, 4, 4, 43)
        const base = 132 + (sinew - 0.5) * 44 + (grain - 0.5) * 18 - lentShadow * 90
        r = base + 5; g = base + 1; b = base - 5
        r = r * (1 - lentMask * 0.38) + 196 * (lentMask * 0.38)
        g = g * (1 - lentMask * 0.38) + 188 * (lentMask * 0.38)
        b = b * (1 - lentMask * 0.38) + 174 * (lentMask * 0.38)
        if (patch > 0.66) {
          const m = (patch - 0.66) * 0.90
          r = r * (1 - m) + 94 * m; g = g * (1 - m) + 110 * m; b = b * (1 - m) + 80 * m
        }
        h = 0.44 + sinew * 0.28 + lentMask * 0.24 - lentShadow * 0.35 + grain * 0.08
      } else if (kind === 'fir') {
        // Chinese Fir / Metasequoia: weathered greyish-cinnamon fibrous vertical peeling strips
        // (desaturated from bright orange so trunk matches real Cunninghamia / Metasequoia!)
        const w1 = tileNoise(u, v, 8, 4, 51) * 0.24
        const strip = Math.sin((u * 10 + w1 * 2.6) * tau) * 0.5 + 0.5
        const fiber = tileNoise(u, v, 24, 4, 61)
        const flake = tileNoise(u, v, 12, 8, 73)
        const ridge = Math.max(0, Math.min(1, strip * 0.50 + fiber * 0.32 + flake * 0.18))
        const groove = Math.pow(ridge, 1.12)
        // Weathered greyish-cinnamon outer peeling strips over muted russet crevices (authentic Cunninghamia!)
        r = 84 + groove * 44
        g = 68 + groove * 40
        b = 56 + groove * 36
        h = 0.24 + groove * 0.58
      } else if (kind === 'osmanthus') {
        // Mature Osmanthus bark: crisp warm grey-brown reticulated fissures + prominent crusty pale sage-grey lichen!
        const n1 = tileNoise(u, v, 12, 8, 81)
        const n2 = tileNoise(u, v, 28, 18, 89)
        const crack = tileNoise(u, v, 18, 6, 97)
        const cMask = crack < 0.32 ? Math.pow((0.32 - crack) / 0.32, 0.85) : 0
        const lichen = tileNoise(u, v, 7, 7, 103)
        const lFine = tileNoise(u, v, 24, 24, 107)
        const base = 112 + (n1 - 0.5) * 38 + (n2 - 0.5) * 22 - cMask * 54
        r = base + 5; g = base; b = base - 7
        if (lichen > 0.56) {
          const lm = Math.min(1, (lichen - 0.56) * 2.4) * (0.65 + 0.35 * lFine)
          r = r * (1 - lm * 0.68) + 174 * (lm * 0.68)
          g = g * (1 - lm * 0.68) + 184 * (lm * 0.68)
          b = b * (1 - lm * 0.68) + 162 * (lm * 0.68)
        }
        h = 0.50 + (n1 - 0.5) * 0.30 - cMask * 0.42 + (lichen > 0.56 ? 0.12 : 0)
      } else if (kind === 'pagoda') {
        // Pagoda (国槐): deep interlocking rugged dark-grey furrows & weathered ash-brown ridges
        const warp = (tileNoise(u, v, 4, 4, 111) - 0.5) * 1.15
        const d1 = Math.sin((u * 7 + v * 1.0 + warp) * tau)
        const d2 = Math.sin((u * 7 - v * 1.0 - warp * 0.8) * tau)
        const net = Math.max(Math.abs(d1), Math.abs(d2))
        const rough = tileNoise(u, v, 24, 12, 127)
        const ridge = Math.max(0, Math.min(1, net * 0.68 + rough * 0.32))
        const f = Math.pow(ridge, 1.35)
        r = 56 + f * 78
        g = 53 + f * 73
        b = 48 + f * 66
        h = 0.16 + f * 0.72
      } else {
        // Pagoda muted matte olive-sage young shoot bark (blends organically with fissured grey bark!)
        const g1 = tileNoise(u, v, 8, 8, 139)
        const lent = tileNoise(u, v, 12, 24, 149)
        const lm = lent > 0.78 ? 1 : 0
        r = 86 + g1 * 22 + lm * 22
        g = 106 + g1 * 24 + lm * 18
        b = 62 + g1 * 16 + lm * 14
        h = 0.52 + g1 * 0.10 + lm * 0.12
      }

      cd[idx] = Math.max(0, Math.min(255, Math.round(r)))
      cd[idx + 1] = Math.max(0, Math.min(255, Math.round(g)))
      cd[idx + 2] = Math.max(0, Math.min(255, Math.round(b)))
      cd[idx + 3] = 255
      const hv = Math.max(0, Math.min(255, Math.round(h * 255)))
      hd[idx] = hv; hd[idx + 1] = hv; hd[idx + 2] = hv; hd[idx + 3] = 255
    }
  }
  colCtx.putImageData(cImg, ox, oy)
  hgtCtx.putImageData(hImg, ox, oy)
}

function paintBanyanCluster(
  colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D,
  cx: number, cy: number, generic = false,
) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(generic ? 8812 : 1729)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  const cx0 = ox + CELL * 0.5, cy0 = oy + CELL * 0.52
  // Fine woody inner twigs
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rng() * 0.35
    const l = 56 + rng() * 54
    colCtx.beginPath()
    colCtx.moveTo(cx0, cy0)
    colCtx.lineTo(cx0 + Math.cos(a) * l, cy0 + Math.sin(a) * l)
    colCtx.strokeStyle = '#4e473c'
    colCtx.lineWidth = 2.4
    colCtx.stroke()
  }

  // Dense rounded subtropical Banyan glossy leaf cluster (warmer/desaturated -8%, full rounded silhouette!)
  const count = generic ? 102 : 148
  for (let i = 0; i < count; i++) {
    const rFrac = Math.pow(rng(), 0.62)
    const rad = rFrac * 92
    const theta = rng() * Math.PI * 2
    const lx = cx0 + Math.cos(theta) * rad
    const ly = cy0 + Math.sin(theta) * rad * 0.96
    const ang = theta + (rng() - 0.5) * 1.25
    const len = (generic ? 24 : 22) + rng() * 13
    const wid = len * (0.40 + rng() * 0.11)
    const lit = Math.min(1, 0.16 + rFrac * 0.56 + rng() * 0.28)
    // Photoreal Guilin Banyan jade-olive palette (slightly warmer/desaturated to match daylight atmosphere!)
    const rr = 38 + lit * 56
    const gg = 66 + lit * 62
    const bb = 30 + lit * 30
    drawLeafBlade(
      colCtx, lx, ly, ang, len, wid,
      rgbStr(rr, gg, bb),
      rgbStr(rr * 0.74, gg * 0.78, bb * 0.74),
      lit > 0.52 ? rgbStr(rr + 20, gg + 22, bb + 12, 0.42) : undefined,
    )
    const hv = 82 + lit * 155
    drawLeafBlade(hgtCtx, lx, ly, ang, len, wid, rgbStr(hv, hv, hv), rgbStr(hv * 0.65, hv * 0.65, hv * 0.65))
  }
  colCtx.restore(); hgtCtx.restore()
}

function paintFirNeedleSpray(colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D, cx: number, cy: number) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(4409)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  const drawShoot = (x0: number, y0: number, ang: number, len: number, needleMax: number) => {
    const x1 = x0 + Math.cos(ang) * len, y1 = y0 + Math.sin(ang) * len
    // Soft inner foliage spine backing preserves mipmap alpha coverage at 64-340m without losing close-up bristles!
    colCtx.save()
    colCtx.lineCap = 'round'
    colCtx.beginPath(); colCtx.moveTo(x0, y0); colCtx.lineTo(x0 + (x1 - x0) * 0.88, y0 + (y1 - y0) * 0.88)
    colCtx.lineWidth = Math.max(7.5, needleMax * 0.46)
    colCtx.strokeStyle = 'rgba(48, 76, 39, 0.82)'
    colCtx.stroke()
    hgtCtx.save()
    hgtCtx.lineCap = 'round'
    hgtCtx.beginPath(); hgtCtx.moveTo(x0, y0); hgtCtx.lineTo(x0 + (x1 - x0) * 0.88, y0 + (y1 - y0) * 0.88)
    hgtCtx.lineWidth = Math.max(7.5, needleMax * 0.46)
    hgtCtx.strokeStyle = 'rgba(118, 118, 118, 0.82)'
    hgtCtx.stroke()
    colCtx.restore(); hgtCtx.restore()

    colCtx.beginPath(); colCtx.moveTo(x0, y0); colCtx.lineTo(x1, y1)
    colCtx.lineWidth = 2.6; colCtx.strokeStyle = '#5c4636'; colCtx.stroke()
    const steps = Math.round(len / 3.5)
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const px = x0 + (x1 - x0) * t, py = y0 + (y1 - y0) * t
      const env = Math.sin(Math.min(1, t * 1.05) * Math.PI * 0.92) * (1 - 0.16 * t)
      const nLen = needleMax * (0.54 + 0.66 * env) * (0.86 + rng() * 0.28)
      // Radiating Cunninghamia lanceolate bristles (thick enough to hold mipmap alpha coverage at mid distance!)
      const nWid = 2.25 + rng() * 0.95
      for (const side of [-1, 1]) {
        const nAng = ang + side * (0.46 + 0.42 * (1 - t) + (rng() - 0.5) * 0.20)
        const lit = Math.min(1, 0.20 + 0.54 * t + rng() * 0.28)
        // Lifted warm desaturated olive-pine (#284424 -> #6e8846 — balanced daylight exposure, zero black crush!)
        const r = 46 + lit * 68, g = 74 + lit * 66, b = 38 + lit * 34
        drawLeafBlade(colCtx, px, py, nAng, nLen, nWid, rgbStr(r, g, b), rgbStr(r * 0.66, g * 0.70, b * 0.68))
        const hv = 96 + lit * 145
        drawLeafBlade(hgtCtx, px, py, nAng, nLen, nWid, rgbStr(hv, hv, hv), rgbStr(hv * 0.55, hv * 0.55, hv * 0.55))
      }
    }
  }

  // Crisp radiating Cunninghamia needle spray with natural bristle gaps between side shoots
  const bx = ox + CELL * 0.5, by = oy + CELL * 0.95
  drawShoot(bx, by, -Math.PI * 0.5, 228, 38)
  const branches: [number, number, number, number][] = [
    [0.10, -0.86, 118, 33], [0.14, 0.84, 116, 33],
    [0.25, -0.74, 124, 32], [0.28, 0.72, 122, 32],
    [0.41, -0.64, 114, 30], [0.44, 0.62, 114, 30],
    [0.57, -0.54, 100, 27], [0.60, 0.52, 98, 27],
    [0.72, -0.44, 78, 24],  [0.74, 0.42, 76, 24],
    [0.85, -0.32, 50, 20],  [0.86, 0.30, 48, 20],
  ]
  for (const [t, dAng, bl, nm] of branches) {
    drawShoot(bx, by - t * 216, -Math.PI * 0.5 + dAng, bl, nm)
  }
  colCtx.restore(); hgtCtx.restore()
}

function paintOsmanthusCluster(
  colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D,
  cx: number, cy: number,
  bloom: 'none' | 'gold' | 'orange' | 'ivory',
) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(bloom === 'gold' ? 3101 : bloom === 'orange' ? 3107 : bloom === 'ivory' ? 3119 : 3137)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  const cx0 = ox + CELL * 0.5, cy0 = oy + CELL * 0.52
  const stems: {x: number; y: number; a: number; l: number}[] = []
  // Subtle dark woody inner stem bits (ZERO radial grey asterisk/starburst spokes!)
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + (rng() - 0.5) * 0.30
    const l = 58 + rng() * 22
    stems.push({x: cx0, y: cy0, a, l})
    if (i % 3 === 0) {
      colCtx.beginPath()
      colCtx.moveTo(cx0, cy0)
      colCtx.lineTo(cx0 + Math.cos(a) * l * 0.55, cy0 + Math.sin(a) * l * 0.55)
      colCtx.strokeStyle = '#5c574d'
      colCtx.lineWidth = 1.5
      colCtx.stroke()
    }
  }

  // Dense plump dark leathery holly-green opposite leaves (full rounded dome cluster, zero spiky flaps!)
  for (const st of stems) {
    for (let k = 1; k <= 5; k++) {
      const t = k / 5.2
      const px = st.x + Math.cos(st.a) * st.l * t
      const py = st.y + Math.sin(st.a) * st.l * t
      for (const side of [-1, 1]) {
        const la = st.a + side * (0.72 + (rng() - 0.5) * 0.26)
        const len = 24 + rng() * 10
        const wid = len * 0.38
        const lit = Math.min(1, 0.18 + t * 0.54 + rng() * 0.28)
        const rr = 26 + lit * 46
        const gg = 50 + lit * 54
        const bb = 26 + lit * 24
        drawLeafBlade(
          colCtx, px, py, la, len, wid,
          rgbStr(rr, gg, bb),
          rgbStr(rr * 0.72, gg * 0.76, bb * 0.72),
          rgbStr(rr + 22, gg + 26, bb + 12, 0.45),
        )
        const hv = 86 + lit * 145
        drawLeafBlade(hgtCtx, px, py, la, len, wid, rgbStr(hv, hv, hv), rgbStr(hv * 0.62, hv * 0.62, hv * 0.62))
      }
    }
  }
  // Plump rounded core infill leaves (no hollow gaps when coreScale = 0!)
  for (let i = 0; i < 64; i++) {
    const a = rng() * Math.PI * 2, rad = Math.pow(rng(), 0.58) * 82
    const lx = cx0 + Math.cos(a) * rad, ly = cy0 + Math.sin(a) * rad
    const len = 20 + rng() * 10, wid = len * 0.40
    const lit = 0.20 + rng() * 0.62
    const rr = 26 + lit * 44, gg = 50 + lit * 52, bb = 26 + lit * 22
    drawLeafBlade(colCtx, lx, ly, a + (rng() - 0.5) * 1.2, len, wid, rgbStr(rr, gg, bb), rgbStr(rr * 0.74, gg * 0.78, bb * 0.74))
    const hv = 96 + lit * 135
    drawLeafBlade(hgtCtx, lx, ly, a, len, wid, rgbStr(hv, hv, hv))
  }

  // PINPOINT crisp 4-petal axillary Osmanthus flower micro-clusters (YinGui v2 boosted +20% readability!)
  if (bloom !== 'none') {
    const palette = bloom === 'gold'
      ? ['#e4b626', '#cfa01c', '#f2cf58']       // JinGui: warm honey gold
      : bloom === 'orange'
        ? ['#d6671a', '#c25414', '#e58330']     // DanGui: understated warm terracotta-amber
        : ['#faf7e2', '#f0ebc6', '#fffdf0']     // YinGui: crisp pinpoint ivory-silver (+20% readability!)
    const clusterProb = bloom === 'gold' ? 0.54 : bloom === 'orange' ? 0.38 : 0.44
    const floretsPerAxil = bloom === 'gold' ? 4 : bloom === 'orange' ? 3 : 3

    for (const st of stems) {
      for (let k = 1; k <= 3; k++) {
        if (rng() > clusterProb) continue
        const t = 0.22 + k * 0.21
        const ax = st.x + Math.cos(st.a) * st.l * t + (rng() - 0.5) * 6
        const ay = st.y + Math.sin(st.a) * st.l * t + (rng() - 0.5) * 6
        for (let f = 0; f < floretsPerAxil; f++) {
          const fa = rng() * Math.PI * 2
          const fd = 2.0 + rng() * 5.2
          const fx = ax + Math.cos(fa) * fd, fy = ay + Math.sin(fa) * fd
          const fr = 1.5 + rng() * 1.1
          colCtx.fillStyle = palette[Math.floor(rng() * palette.length)]
          // Tiny crisp 4-petal floret cross (pinpoint blossom look!)
          for (let p = 0; p < 4; p++) {
            const pa = fa + p * (Math.PI * 0.5)
            colCtx.beginPath()
            colCtx.ellipse(fx + Math.cos(pa) * fr * 0.85, fy + Math.sin(pa) * fr * 0.85, fr * 0.95, fr * 0.60, pa, 0, Math.PI * 2)
            colCtx.fill()
          }
          hgtCtx.beginPath(); hgtCtx.arc(fx, fy, fr * 1.3, 0, Math.PI * 2)
          hgtCtx.fillStyle = '#dadada'; hgtCtx.fill()
        }
      }
    }
  }
  colCtx.restore(); hgtCtx.restore()
}

function paintPagodaPinnate(colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D, cx: number, cy: number) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(1147)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  const cx0 = ox + CELL * 0.5, cy0 = oy + CELL * 0.52
  // 7 radiating graceful odd-pinnate compound leaves (11-13 delicate silver-olive leaflets, ~40% sky lacework!)
  for (let i = 0; i < 7; i++) {
    const baseA = (i / 7) * Math.PI * 2 + (rng() - 0.5) * 0.25
    const rLen = 78 + rng() * 34
    const ex = cx0 + Math.cos(baseA) * rLen, ey = cy0 + Math.sin(baseA) * rLen
    colCtx.beginPath(); colCtx.moveTo(cx0, cy0); colCtx.lineTo(ex, ey)
    colCtx.strokeStyle = '#62803a'; colCtx.lineWidth = 1.6; colCtx.stroke()

    const pairs = 5 + (i % 2)
    for (let k = 1; k <= pairs; k++) {
      const t = k / (pairs + 0.8)
      const px = cx0 + (ex - cx0) * t, py = cy0 + (ey - cy0) * t
      const env = Math.sin(Math.min(1, t * 1.05) * Math.PI * 0.92)
      const ll = (13 + env * 10) * (0.9 + rng() * 0.2)
      const lw = ll * 0.36
      for (const side of [-1, 1]) {
        const la = baseA + side * (1.02 + (rng() - 0.5) * 0.22)
        const lit = Math.min(1, 0.20 + t * 0.52 + rng() * 0.28)
        // Authentic Pagoda tender silver-olive green (#45652e -> #8aa654, desaturated 18% from neon!)
        const rr = 66 + lit * 68, gg = 96 + lit * 68, bb = 44 + lit * 36
        drawLeafBlade(colCtx, px, py, la, ll, lw, rgbStr(rr, gg, bb), rgbStr(rr * 0.76, gg * 0.80, bb * 0.76))
        const hv = 104 + lit * 124
        drawLeafBlade(hgtCtx, px, py, la, ll, lw, rgbStr(hv, hv, hv), rgbStr(hv * 0.65, hv * 0.65, hv * 0.65))
      }
    }
    const tLit = 0.68 + rng() * 0.25
    drawLeafBlade(colCtx, ex, ey, baseA, 15, 5.5, rgbStr(66 + tLit * 68, 96 + tLit * 68, 44 + tLit * 36))
    drawLeafBlade(hgtCtx, ex, ey, baseA, 15, 5.5, '#d4d4d4')
  }
  colCtx.restore(); hgtCtx.restore()
}

function paintPagodaPanicle(colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D, cx: number, cy: number) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(11991)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  // Soft feathery airy branching spray cloud of greenish-cream Pagoda blossoms (ZERO pointy triangle cone!)
  const bx = ox + CELL * 0.50, by = oy + CELL * 0.86
  // Basal tender silver-olive leaflets seamlessly integrating flowering spray into foliage crown
  for (const [da, dl] of [[-1.15, 42], [-0.62, 34], [0.65, 34], [1.12, 42]]) {
    drawLeafBlade(colCtx, bx, by - 14, -Math.PI * 0.5 + da, dl, 11, '#68863e', '#4b642a')
    drawLeafBlade(hgtCtx, bx, by - 14, -Math.PI * 0.5 + da, dl, 11, '#b4b4b4', '#787878')
  }

  // 5 airy irregularly forked wispy raceme branchlets forming a soft rounded flowering veil!
  const sprays: [number, number, number][] = [
    [-0.68, 124, 52], [-0.30, 152, 62], [0.05, 162, 66], [0.38, 146, 58], [0.74, 118, 48],
  ]
  for (const [dAng, sLen, spread] of sprays) {
    const ang = -Math.PI * 0.5 + dAng + (rng() - 0.5) * 0.14
    const ex = bx + Math.cos(ang) * sLen, ey = by - 12 + Math.sin(ang) * sLen
    colCtx.beginPath(); colCtx.moveTo(bx, by - 8); colCtx.lineTo(ex, ey)
    colCtx.lineWidth = 1.4; colCtx.strokeStyle = '#8fa45c'; colCtx.stroke()
    const sprigs = 5
    for (let i = 1; i <= sprigs; i++) {
      const t = i / (sprigs + 0.3)
      const px = bx + (ex - bx) * t, py = by - 8 + (ey - (by - 8)) * t
      const subLen = (1 - t * 0.45) * spread * (0.65 + rng() * 0.45)
      for (const side of [-1, 1]) {
        const sa = ang + side * (0.65 + rng() * 0.35)
        const sx = px + Math.cos(sa) * subLen, sy = py + Math.sin(sa) * subLen
        colCtx.beginPath(); colCtx.moveTo(px, py); colCtx.lineTo(sx, sy)
        colCtx.lineWidth = 0.9; colCtx.strokeStyle = '#9db06a'; colCtx.stroke()
        const florets = 4 + Math.floor(rng() * 4)
        for (let f = 0; f < florets; f++) {
          const u = 0.2 + (f / florets) * 0.85
          const fx = px + (sx - px) * u + (rng() - 0.5) * 14
          const fy = py + (sy - py) * u + (rng() - 0.5) * 14
          const fr = 2.4 + rng() * 2.5
          const roll = rng()
          colCtx.beginPath()
          colCtx.ellipse(fx, fy, fr * 1.15, fr * 0.82, rng() * Math.PI, 0, Math.PI * 2)
          // Soft greenish-cream flowering veil (#e2e4b0 -> #cfd892 -> #b4c278, NEVER chalk white cones!)
          colCtx.fillStyle = roll > 0.48 ? '#e3e4b2' : roll > 0.22 ? '#d2d896' : '#b2c278'
          colCtx.fill()
          hgtCtx.beginPath(); hgtCtx.arc(fx, fy, fr, 0, Math.PI * 2)
          hgtCtx.fillStyle = roll > 0.35 ? '#d8d8d8' : '#aeaeae'; hgtCtx.fill()
        }
      }
    }
  }
  colCtx.restore(); hgtCtx.restore()
}

function paintAerialCurtain(colCtx: CanvasRenderingContext2D, hgtCtx: CanvasRenderingContext2D, cx: number, cy: number) {
  const ox = cx * CELL, oy = cy * CELL
  const rng = mulberry32(9907)
  colCtx.save(); hgtCtx.save()
  colCtx.beginPath(); colCtx.rect(ox, oy, CELL, CELL); colCtx.clip()
  hgtCtx.beginPath(); hgtCtx.rect(ox, oy, CELL, CELL); hgtCtx.clip()

  // 4 organic bundled clusters of 5-6 sinuous braided aerial roots (ZERO uniform comb teeth!)
  // Thick enough (4.5-8.5px at top -> 2.0-3.4px at tips) to stay unmistakable at 30m hero distance!
  const bundleXs = [ox + 44, ox + 104, ox + 162, ox + 214]
  for (let b = 0; b < bundleXs.length; b++) {
    const bx = bundleXs[b] + (rng() - 0.5) * 10
    const strands = 5 + (b % 2)
    for (let i = 0; i < strands; i++) {
      const x0 = bx + (rng() - 0.5) * 26
      const len = CELL * (0.72 + rng() * 0.26) // Full dramatic 72-98% drop!
      const w0 = 4.4 + rng() * 4.4
      const sway1 = (rng() - 0.5) * 22, sway2 = (rng() - 0.5) * 20
      const base = 112 + rng() * 34
      const segs = 12
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs, t1 = (s + 1) / segs
        const px0 = x0 + Math.sin(t0 * Math.PI * 1.15) * sway1 + t0 * sway2 * 0.35
        const py0 = oy + t0 * len
        const px1 = x0 + Math.sin(t1 * Math.PI * 1.15) * sway1 + t1 * sway2 * 0.35
        const py1 = oy + t1 * len
        const w = w0 * (1 - 0.55 * t0)
        colCtx.beginPath(); colCtx.moveTo(px0, py0); colCtx.lineTo(px1, py1)
        colCtx.lineWidth = w; colCtx.lineCap = 'round'
        colCtx.strokeStyle = rgbStr(base + 4, base * 0.92, base * 0.80, 0.96)
        colCtx.stroke()
        hgtCtx.beginPath(); hgtCtx.moveTo(px0, py0); hgtCtx.lineTo(px1, py1)
        hgtCtx.lineWidth = w; hgtCtx.lineCap = 'round'
        hgtCtx.strokeStyle = '#cecece'; hgtCtx.stroke()
      }
      // Fine forked lower whisker tendrils
      if (rng() > 0.35) {
        const ft = 0.48 + rng() * 0.28
        const fx = x0 + Math.sin(ft * Math.PI * 1.15) * sway1 + ft * sway2 * 0.35
        const fy = oy + ft * len
        colCtx.beginPath(); colCtx.moveTo(fx, fy)
        colCtx.lineTo(fx + (rng() - 0.5) * 22, Math.min(oy + CELL - 3, fy + 38 + rng() * 46))
        colCtx.lineWidth = 2.2; colCtx.strokeStyle = rgbStr(base - 4, (base - 4) * 0.90, (base - 4) * 0.78, 0.92)
        colCtx.stroke()
      }
    }
  }
  colCtx.restore(); hgtCtx.restore()
}

// Only alpha-cutout cells need transparent RGB bleeding (skip 6 100%-opaque bark & white cells -> 15x faster!)
const ALPHA_CELLS: [number, number][] = [
  [0, 1], [1, 1], [2, 1], [3, 1],
  [0, 2], [1, 2], [2, 2], [3, 2],
  [0, 3], [2, 3],
]

function bleedTransparentRgb(canvas: HTMLCanvasElement, passes = 3) {
  const ctx = canvas.getContext('2d')!
  const img = ctx.getImageData(0, 0, SIZE, SIZE)
  let src = new Uint8ClampedArray(img.data)
  let dst = new Uint8ClampedArray(img.data)
  const stride = SIZE * 4
  for (let pass = 0; pass < passes; pass++) {
    dst.set(src)
    for (let c = 0; c < ALPHA_CELLS.length; c++) {
      const x0 = ALPHA_CELLS[c][0] * CELL, y0 = ALPHA_CELLS[c][1] * CELL
      const x1 = x0 + CELL - 1, y1 = y0 + CELL - 1
      for (let y = y0; y <= y1; y++) {
        const row = y * stride
        const hasU = y > y0, hasD = y < y1
        for (let x = x0; x <= x1; x++) {
          const i = row + (x << 2)
          if (src[i + 3] > 20) continue
          const hasL = x > x0, hasR = x < x1
          let sr = 0, sg = 0, sb = 0, cnt = 0
          let ni: number
          if (hasL) { ni = i - 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
          if (hasR) { ni = i + 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
          if (hasU) {
            ni = i - stride; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ }
            if (hasL) { ni = i - stride - 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
            if (hasR) { ni = i - stride + 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
          }
          if (hasD) {
            ni = i + stride; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ }
            if (hasL) { ni = i + stride - 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
            if (hasR) { ni = i + stride + 4; if (src[ni + 3] > 20) { sr += src[ni]; sg += src[ni + 1]; sb += src[ni + 2]; cnt++ } }
          }
          if (cnt > 0) {
            dst[i] = (sr / cnt) | 0
            dst[i + 1] = (sg / cnt) | 0
            dst[i + 2] = (sb / cnt) | 0
          }
        }
      }
    }
    const tmp = src; src = dst; dst = tmp
  }
  img.data.set(src)
  ctx.putImageData(img, 0, 0)
}

function buildNormalCanvas(heightCanvas: HTMLCanvasElement, strength = 2.6): HTMLCanvasElement {
  const hData = heightCanvas.getContext('2d')!.getImageData(0, 0, SIZE, SIZE).data
  const out = document.createElement('canvas')
  out.width = SIZE; out.height = SIZE
  const oCtx = out.getContext('2d')!
  const oImg = oCtx.createImageData(SIZE, SIZE)
  const od = oImg.data
  const inv255 = strength / 255
  for (let y = 0; y < SIZE; y++) {
    const cyOff = y & ~255
    const ly = y & 255
    const yu = (cyOff + ((ly - 1) & 255)) * SIZE
    const yd = (cyOff + ((ly + 1) & 255)) * SIZE
    const ym = y * SIZE
    for (let x = 0; x < SIZE; x++) {
      const cxOff = x & ~255
      const lx = x & 255
      const xl = cxOff + ((lx - 1) & 255)
      const xr = cxOff + ((lx + 1) & 255)
      const dx = (hData[(ym + xl) << 2] - hData[(ym + xr) << 2]) * inv255
      const dy = (hData[(yd + x) << 2] - hData[(yu + x) << 2]) * inv255
      const invL = 1 / Math.sqrt(dx * dx + dy * dy + 1.0)
      const i = (ym + x) << 2
      od[i] = ((dx * invL * 0.5 + 0.5) * 255) | 0
      od[i + 1] = ((dy * invL * 0.5 + 0.5) * 255) | 0
      od[i + 2] = ((invL * 0.5 + 0.5) * 255) | 0
      od[i + 3] = 255
    }
  }
  oCtx.putImageData(oImg, 0, 0)
  return out
}

export type TreeAtlasTextures = {
  map: THREE.CanvasTexture
  normalMap: THREE.CanvasTexture
}

let cachedAtlas: TreeAtlasTextures | null = null

export function getTreeAtlas(): TreeAtlasTextures | null {
  if (typeof document === 'undefined') return null
  if (cachedAtlas) return cachedAtlas

  const colCanvas = document.createElement('canvas')
  colCanvas.width = SIZE; colCanvas.height = SIZE
  const colCtx = colCanvas.getContext('2d')!
  colCtx.clearRect(0, 0, SIZE, SIZE)

  const hgtCanvas = document.createElement('canvas')
  hgtCanvas.width = SIZE; hgtCanvas.height = SIZE
  const hgtCtx = hgtCanvas.getContext('2d')!
  hgtCtx.fillStyle = '#808080'; hgtCtx.fillRect(0, 0, SIZE, SIZE)

  // Row 0: Seamless high-relief barks
  paintSeamlessBark(colCtx, hgtCtx, 0, 0, 'banyan')
  paintSeamlessBark(colCtx, hgtCtx, 1, 0, 'fir')
  paintSeamlessBark(colCtx, hgtCtx, 2, 0, 'osmanthus')
  paintSeamlessBark(colCtx, hgtCtx, 3, 0, 'pagoda')

  // Row 1: Species-specific crisp desaturated alpha-cutout leaf & needle clusters
  paintBanyanCluster(colCtx, hgtCtx, 0, 1, false)
  paintFirNeedleSpray(colCtx, hgtCtx, 1, 1)
  paintOsmanthusCluster(colCtx, hgtCtx, 2, 1, 'none')
  paintPagodaPinnate(colCtx, hgtCtx, 3, 1)

  // Row 2: Pinpoint Osmanthus blossoms (JinGui/DanGui/YinGui) + Pagoda warm cream panicles
  paintOsmanthusCluster(colCtx, hgtCtx, 0, 2, 'gold')
  paintOsmanthusCluster(colCtx, hgtCtx, 1, 2, 'orange')
  paintOsmanthusCluster(colCtx, hgtCtx, 2, 2, 'ivory')
  paintPagodaPanicle(colCtx, hgtCtx, 3, 2)

  // Row 3: Clustered Banyan aerial-root curtain + Pagoda smooth green young shoots + generic broadleaf + solid white
  paintAerialCurtain(colCtx, hgtCtx, 0, 3)
  paintSeamlessBark(colCtx, hgtCtx, 1, 3, 'shoot')
  paintBanyanCluster(colCtx, hgtCtx, 2, 3, true)
  colCtx.fillStyle = '#ffffff'; colCtx.fillRect(3 * CELL, 3 * CELL, CELL, CELL)

  bleedTransparentRgb(colCanvas, 3)
  const normCanvas = buildNormalCanvas(hgtCanvas, 2.5)

  const map = new THREE.CanvasTexture(colCanvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = 4
  map.needsUpdate = true

  const normalMap = new THREE.CanvasTexture(normCanvas)
  normalMap.generateMipmaps = true
  normalMap.minFilter = THREE.LinearMipmapLinearFilter
  normalMap.magFilter = THREE.LinearFilter
  normalMap.anisotropy = 4
  normalMap.needsUpdate = true

  cachedAtlas = {map, normalMap}
  return cachedAtlas
}
