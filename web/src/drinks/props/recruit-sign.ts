import * as THREE from 'three'
import { DRINKS_SHOP_ANCHORS } from '../shop/anchors.ts'
import { disposeDrinkProp } from './builder.ts'

export interface RecruitStandeeSpec {
  readonly widthM: number
  readonly heightM: number
  readonly boardWidthM: number
  readonly boardHeightM: number
  readonly spreadDepthM: number
  readonly tiltRad: number
  readonly primaryRedHex: string
  readonly cardWhiteHex: string
  readonly frameDarkHex: string
  readonly goldAccentHex: string
}

/** 严格按实拍 `recruit_photo_08.jpg` 校准：极细炭黑金属管落地 A 字架、高约及腰 1.12m、2:3 竖板、下沿留空约 1/7。 */
export const DEFAULT_RECRUIT_STANDEE_SPEC: RecruitStandeeSpec = {
  widthM: 0.56,
  heightM: 1.12,
  boardWidthM: 0.5,
  boardHeightM: 0.82,
  spreadDepthM: 0.4,
  tiltRad: 0.14,
  primaryRedHex: '#e60012',
  cardWhiteHex: '#fffcf7',
  frameDarkHex: '#1c1f24',
  goldAccentHex: '#f6c33e',
}

/** 默认锚点直接派生自 `IDOK-313`/`314` 冻结的 `DRINKS_SHOP_ANCHORS.recruitSign`（门外东侧平地，彻底避开 2.8m 门洞净空）。 */
export const RECRUIT_STANDEE_LOCAL_ANCHOR = {
  x: DRINKS_SHOP_ANCHORS.recruitSign.x,
  z: DRINKS_SHOP_ANCHORS.recruitSign.z,
  yaw: DRINKS_SHOP_ANCHORS.recruitSign.yaw,
} as const

export interface RecruitStandeeOptions {
  brandName?: string
  headline?: string
  rolesLine?: string
  salaryLine?: string
  actionHint?: string
  spec?: Partial<RecruitStandeeSpec>
}

export interface RecruitStandeeController {
  readonly group: THREE.Group
  readonly boardGroup: THREE.Group
  readonly spec: RecruitStandeeSpec
  setHighlighted(near: boolean, onDuty?: boolean): void
  getBounds(): { widthM: number; heightM: number; depthM: number; minY: number; maxY: number }
  getTriangles(): number
  dispose(): void
}

function drawCrownMascotBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  goldHex: string,
): void {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(scale, scale)

  ctx.fillStyle = '#c8101e'
  ctx.beginPath()
  ctx.roundRect(-34, 18, 68, 28, 12)
  ctx.fill()

  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(0, 6, 30, 0, Math.PI * 2)
  ctx.fill()
  ctx.lineWidth = 3
  ctx.strokeStyle = '#18181b'
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.moveTo(-20, -18)
  ctx.lineTo(-22, -38)
  ctx.lineTo(-8, -28)
  ctx.lineTo(0, -44)
  ctx.lineTo(8, -28)
  ctx.lineTo(22, -38)
  ctx.lineTo(20, -18)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  ctx.fillStyle = goldHex
  ctx.fillRect(-18, -20, 36, 5)

  ctx.fillStyle = '#1434a4'
  ctx.beginPath()
  ctx.arc(-10, 4, 4, 0, Math.PI * 2)
  ctx.arc(10, 4, 4, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#f59e0b'
  ctx.beginPath()
  ctx.moveTo(0, 8)
  ctx.lineTo(13, 12)
  ctx.lineTo(0, 15)
  ctx.closePath()
  ctx.fill()

  ctx.restore()
}

export function createRecruitSignTexture(options: RecruitStandeeOptions = {}): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 840
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const spec: RecruitStandeeSpec = { ...DEFAULT_RECRUIT_STANDEE_SPEC, ...(options.spec ?? {}) }
  const brandName = options.brandName ?? '蜜雪冰城'
  const headline = options.headline ?? '招聘'
  const rolesLine = options.rolesLine ?? '调饮师 · 全/兼职'
  const salaryLine = options.salaryLine ?? '单班现结 · 带薪上岗'
  const actionHint = options.actionHint ?? '门店直招 · 换装进吧台'

  ctx.fillStyle = spec.primaryRedHex
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)'
  ctx.lineWidth = 6
  ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28)

  drawCrownMascotBadge(ctx, canvas.width * 0.5, 108, 1.25, spec.goldAccentHex)

  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold 52px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText(brandName, canvas.width * 0.5, 206)

  // Hero white card with bold red headline
  ctx.fillStyle = spec.cardWhiteHex
  ctx.beginPath()
  ctx.roundRect(72, 256, canvas.width - 144, 108, 18)
  ctx.fill()

  ctx.fillStyle = spec.primaryRedHex
  ctx.font = '900 72px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText(headline, canvas.width * 0.5, 312)

  // Central white info card
  ctx.fillStyle = spec.cardWhiteHex
  ctx.beginPath()
  ctx.roundRect(40, 392, canvas.width - 80, 312, 20)
  ctx.fill()

  const rows: readonly { tag: string; value: string }[] = [
    { tag: '岗位', value: rolesLine },
    { tag: '待遇', value: salaryLine },
    { tag: '工装', value: '工帽围裙 · 免费配发' },
  ]
  rows.forEach((row, idx) => {
    const ry = 446 + idx * 96
    ctx.fillStyle = spec.primaryRedHex
    ctx.beginPath()
    ctx.roundRect(64, ry - 22, 86, 44, 8)
    ctx.fill()

    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(row.tag, 107, ry + 1)

    ctx.fillStyle = '#18181b'
    ctx.font = 'bold 25px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(row.value, 168, ry + 1)

    if (idx < rows.length - 1) {
      ctx.strokeStyle = 'rgba(230, 0, 18, 0.24)'
      ctx.setLineDash([8, 6])
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(64, ry + 48)
      ctx.lineTo(canvas.width - 64, ry + 48)
      ctx.stroke()
      ctx.setLineDash([])
    }
  })

  // Bottom dark contrast strip
  ctx.fillStyle = '#141416'
  ctx.beginPath()
  ctx.roundRect(52, 734, canvas.width - 104, 72, 12)
  ctx.fill()
  ctx.lineWidth = 3
  ctx.strokeStyle = spec.goldAccentHex
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText(actionHint, canvas.width * 0.5, 771)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/**
 * 构建门口双面 A 字金属招聘立牌（零外部贴图、零动态光源）：
 * 细炭黑扁方管双腿直落地，画板下沿留空约 1/7，靠近时微亮描边反馈。
 */
export function buildRecruitStandee(options: RecruitStandeeOptions = {}): RecruitStandeeController {
  const spec: RecruitStandeeSpec = { ...DEFAULT_RECRUIT_STANDEE_SPEC, ...(options.spec ?? {}) }
  const group = new THREE.Group()
  group.name = 'drinks-recruit-standee'

  const boardGroup = new THREE.Group()
  boardGroup.name = 'drinks-recruit-board-assembly'
  group.add(boardGroup)

  const frameMat = new THREE.MeshStandardMaterial({
    color: spec.frameDarkHex,
    roughness: 0.45,
    metalness: 0.42,
    flatShading: true,
  })
  const trimRedMat = new THREE.MeshStandardMaterial({
    color: spec.primaryRedHex,
    roughness: 0.46,
    metalness: 0.08,
    emissive: new THREE.Color('#2a0406'),
    emissiveIntensity: 0.22,
    flatShading: true,
  })
  const signTex = createRecruitSignTexture(options)
  const faceMat = new THREE.MeshStandardMaterial({
    ...(signTex ? { map: signTex } : { color: spec.primaryRedHex }),
    roughness: 0.42,
    metalness: 0.04,
    emissive: new THREE.Color('#ffffff'),
    emissiveMap: signTex ?? null,
    emissiveIntensity: 0.2,
  })
  const crownGoldMat = new THREE.MeshStandardMaterial({
    color: spec.goldAccentHex,
    roughness: 0.34,
    metalness: 0.28,
    emissive: new THREE.Color('#3b2800'),
    emissiveIntensity: 0.18,
    flatShading: true,
  })

  const legLen = spec.heightM - 0.03
  const legW = 0.02
  const legGeo = new THREE.BoxGeometry(legW, legLen, legW)
  const footGeo = new THREE.BoxGeometry(0.038, 0.018, 0.044)
  const topBarGeo = new THREE.BoxGeometry(spec.widthM + 0.015, 0.024, 0.028)
  const boardGeo = new THREE.BoxGeometry(spec.boardWidthM, spec.boardHeightM, 0.018)
  const faceGeo = new THREE.PlaneGeometry(spec.boardWidthM - 0.018, spec.boardHeightM - 0.018)
  const crestGeo = new THREE.BoxGeometry(spec.boardWidthM * 0.66, 0.056, 0.028)

  const hingeY = spec.heightM - 0.03
  // Leave ~1/7 clear leg gap at bottom matching photo_08
  const panelCenterY = -spec.boardHeightM * 0.5 - 0.042
  for (const sgnZ of [1, -1] as const) {
    const legWing = new THREE.Group()
    legWing.position.set(0, hingeY, sgnZ * 0.01)
    legWing.rotation.x = sgnZ * -spec.tiltRad

    for (const sgnX of [-1, 1] as const) {
      const leg = new THREE.Mesh(legGeo, frameMat)
      leg.position.set(sgnX * (spec.widthM * 0.5 - 0.012), -legLen * 0.5, 0)
      legWing.add(leg)

      const foot = new THREE.Mesh(footGeo, frameMat)
      foot.position.set(sgnX * (spec.widthM * 0.5 - 0.012), -legLen + 0.009, 0)
      legWing.add(foot)
    }

    const panel = new THREE.Mesh(boardGeo, trimRedMat)
    panel.position.set(0, panelCenterY, sgnZ * 0.012)
    legWing.add(panel)

    const face = new THREE.Mesh(faceGeo, faceMat)
    face.position.set(0, panelCenterY, sgnZ * 0.024)
    if (sgnZ < 0) face.rotation.y = Math.PI
    legWing.add(face)

    boardGroup.add(legWing)
  }

  const topBar = new THREE.Mesh(topBarGeo, frameMat)
  topBar.position.set(0, hingeY, 0)
  const crest = new THREE.Mesh(crestGeo, crownGoldMat)
  crest.position.set(0, hingeY + 0.036, 0)
  boardGroup.add(topBar, crest)

  group.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(group)
  if (Number.isFinite(box.min.y) && Math.abs(box.min.y) > 1e-4) {
    boardGroup.position.y -= box.min.y
  }

  let highlighted = false
  let onDutyState = false

  function setHighlighted(near: boolean, onDuty = false): void {
    if (highlighted === near && onDutyState === onDuty) return
    highlighted = near
    onDutyState = onDuty
    if (onDuty) {
      faceMat.emissiveIntensity = 0.16
      trimRedMat.emissiveIntensity = 0.18
      crownGoldMat.emissiveIntensity = 0.15
    } else if (near) {
      faceMat.emissiveIntensity = 0.4
      trimRedMat.emissiveIntensity = 0.55
      crownGoldMat.emissiveIntensity = 0.5
    } else {
      faceMat.emissiveIntensity = 0.2
      trimRedMat.emissiveIntensity = 0.22
      crownGoldMat.emissiveIntensity = 0.18
    }
  }

  function getBounds() {
    group.updateMatrixWorld(true)
    const b = new THREE.Box3().setFromObject(group)
    const size = b.getSize(new THREE.Vector3())
    return {
      widthM: Math.round(size.x * 1000) / 1000,
      heightM: Math.round(size.y * 1000) / 1000,
      depthM: Math.round(size.z * 1000) / 1000,
      minY: Math.round(b.min.y * 1000) / 1000,
      maxY: Math.round(b.max.y * 1000) / 1000,
    }
  }

  function getTriangles(): number {
    let tris = 0
    group.traverse(obj => {
      const m = obj as THREE.Mesh
      if (m.isMesh && m.geometry) {
        const idx = m.geometry.index
        tris += idx ? idx.count / 3 : m.geometry.attributes.position.count / 3
      }
    })
    return Math.round(tris)
  }

  return {
    group,
    boardGroup,
    spec,
    setHighlighted,
    getBounds,
    getTriangles,
    dispose() {
      disposeDrinkProp(group)
    },
  }
}
