import * as THREE from 'three'
import type { AvatarRig } from '../../walk/avatar-rig.ts'

export interface StaffUniformPalette {
  readonly shirtBlackHex: string
  readonly apronRedHex: string
  readonly apronWhiteHex: string
  readonly capBlackHex: string
  readonly mixueRedHex: string
  readonly badgeGoldHex: string
}

/**
 * 结合门店实拍 `recruit_uniform_11/12.jpg` 与老板「红白围裙 + 员工帽」要求：
 * 黑色圆领短袖内搭 + 黑色弯檐鸭舌帽（正中红底雪王皇冠徽章）+ 醒目蜜雪红白配色围裙（白边口袋、白色肩带、雪王胸徽）。
 */
export const DEFAULT_STAFF_UNIFORM_PALETTE: StaffUniformPalette = {
  shirtBlackHex: '#181a1f',
  apronRedHex: '#d91624',
  apronWhiteHex: '#fffcf7',
  capBlackHex: '#15171c',
  mixueRedHex: '#e60012',
  badgeGoldHex: '#f6c33e',
}

export interface StaffUniformController {
  equip(figure: THREE.Object3D, rigOverride?: AvatarRig | null): boolean
  unequip(): void
  isEquipped(): boolean
  getRootObjects(): readonly THREE.Object3D[]
  getTriangles(): number
  dispose(): void
}

function createApronChestBadgeTexture(palette: StaffUniformPalette): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 208
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.fillStyle = palette.apronRedHex
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  // Crisp white top trim & side piping
  ctx.fillStyle = palette.apronWhiteHex
  ctx.fillRect(0, 0, canvas.width, 14)
  ctx.fillRect(0, 0, 10, canvas.height)
  ctx.fillRect(canvas.width - 10, 0, 10, canvas.height)

  // Center Snow-King emblem circle + crown silhouette
  const cx = canvas.width * 0.5
  ctx.fillStyle = palette.apronWhiteHex
  ctx.beginPath()
  ctx.arc(cx, 74, 34, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = palette.mixueRedHex
  ctx.beginPath()
  ctx.arc(cx, 74, 29, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = palette.apronWhiteHex
  ctx.beginPath()
  ctx.moveTo(cx - 15, 81)
  ctx.lineTo(cx - 16, 63)
  ctx.lineTo(cx - 5, 70)
  ctx.lineTo(cx, 56)
  ctx.lineTo(cx + 5, 70)
  ctx.lineTo(cx + 16, 63)
  ctx.lineTo(cx + 15, 81)
  ctx.closePath()
  ctx.fill()

  ctx.fillStyle = palette.badgeGoldHex
  ctx.fillRect(cx - 13, 83, 26, 4)

  // Brand title + clean role tag
  ctx.fillStyle = palette.apronWhiteHex
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold 30px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText('蜜雪冰城', cx, 134)

  ctx.fillStyle = palette.apronWhiteHex
  ctx.beginPath()
  ctx.roundRect(cx - 52, 158, 104, 30, 12)
  ctx.fill()
  ctx.fillStyle = palette.apronRedHex
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText('调饮值班', cx, 173)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

function createCapCrestTexture(palette: StaffUniformPalette): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.clearRect(0, 0, 128, 128)
  ctx.fillStyle = palette.mixueRedHex
  ctx.beginPath()
  ctx.arc(64, 64, 48, 0, Math.PI * 2)
  ctx.fill()
  ctx.lineWidth = 6
  ctx.strokeStyle = palette.apronWhiteHex
  ctx.stroke()

  ctx.fillStyle = palette.apronWhiteHex
  ctx.beginPath()
  ctx.moveTo(40, 76)
  ctx.lineTo(38, 46)
  ctx.lineTo(54, 58)
  ctx.lineTo(64, 36)
  ctx.lineTo(74, 58)
  ctx.lineTo(90, 46)
  ctx.lineTo(88, 76)
  ctx.closePath()
  ctx.fill()

  ctx.fillStyle = palette.badgeGoldHex
  ctx.fillRect(42, 79, 44, 7)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/**
 * 独立于 `walk/outfits.ts` 的员工装穿戴控制器（严禁修改或导入 `walk/outfits.ts`，零动态光源）：
 * 佩戴于玩家 `AvatarRig` 的头、胸与双上臂挂点，离班或卸载时完整剥离释放。
 */
export function createStaffUniformController(palettePatch?: Partial<StaffUniformPalette>): StaffUniformController {
  const palette: StaffUniformPalette = { ...DEFAULT_STAFF_UNIFORM_PALETTE, ...(palettePatch ?? {}) }
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const textures: THREE.Texture[] = []

  const ownGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g)
    return g
  }
  const ownMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m)
    return m
  }
  const ownTex = <T extends THREE.Texture | null>(t: T): T => {
    if (t) textures.push(t)
    return t
  }

  const shirtBlackMat = ownMat(new THREE.MeshStandardMaterial({ color: palette.shirtBlackHex, roughness: 0.84, flatShading: true }))
  const apronRedMat = ownMat(new THREE.MeshStandardMaterial({ color: palette.apronRedHex, roughness: 0.72, flatShading: true }))
  const apronWhiteMat = ownMat(new THREE.MeshStandardMaterial({ color: palette.apronWhiteHex, roughness: 0.68, flatShading: true }))
  const capBlackMat = ownMat(new THREE.MeshStandardMaterial({ color: palette.capBlackHex, roughness: 0.74, flatShading: true }))

  const apronTex = ownTex(createApronChestBadgeTexture(palette))
  const apronChestMat = ownMat(
    new THREE.MeshStandardMaterial({
      ...(apronTex ? { map: apronTex } : { color: palette.apronRedHex }),
      roughness: 0.62,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: apronTex ?? null,
      emissiveIntensity: 0.14,
    }),
  )
  const capCrestTex = ownTex(createCapCrestTexture(palette))
  const capCrestMat = ownMat(
    new THREE.MeshStandardMaterial({
      ...(capCrestTex ? { map: capCrestTex, transparent: true } : { color: palette.mixueRedHex }),
      roughness: 0.5,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: capCrestTex ?? null,
      emissiveIntensity: 0.18,
    }),
  )

  // Head cap assembly (-Z forward)
  const headUniform = new THREE.Group()
  headUniform.name = 'drinks-staff-uniform-head'
  const capCrownGeo = ownGeo(new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.54))
  capCrownGeo.scale(0.122, 0.114, 0.14)
  capCrownGeo.translate(0, 0.112, 0.014)
  const capCrown = new THREE.Mesh(capCrownGeo, capBlackMat)

  const capBandGeo = ownGeo(new THREE.CylinderGeometry(0.123, 0.124, 0.024, 16))
  capBandGeo.scale(1, 1, 1.15)
  capBandGeo.translate(0, 0.11, 0.014)
  const capBand = new THREE.Mesh(capBandGeo, capBlackMat)

  const capPipingGeo = ownGeo(new THREE.CylinderGeometry(0.125, 0.125, 0.008, 16))
  capPipingGeo.scale(1, 1, 1.15)
  capPipingGeo.translate(0, 0.101, 0.014)
  const capPiping = new THREE.Mesh(capPipingGeo, apronRedMat)

  const capVisorGeo = ownGeo(new THREE.BoxGeometry(0.16, 0.012, 0.098))
  capVisorGeo.rotateX(-0.08)
  capVisorGeo.translate(0, 0.104, -0.146)
  const capVisor = new THREE.Mesh(capVisorGeo, capBlackMat)

  const capCrest = new THREE.Mesh(ownGeo(new THREE.PlaneGeometry(0.06, 0.06)), capCrestMat)
  capCrest.position.set(0, 0.145, -0.127)
  capCrest.rotation.y = Math.PI
  headUniform.add(capCrown, capBand, capPiping, capVisor, capCrest)

  // Torso: black short-sleeve crew-neck tee + Mixue red-white apron
  const torsoUniform = new THREE.Group()
  torsoUniform.name = 'drinks-staff-uniform-torso'

  const workTeeShell = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.386, 0.566, 0.226)), shirtBlackMat)
  const collarTrim = new THREE.Mesh(ownGeo(new THREE.CylinderGeometry(0.088, 0.095, 0.032, 14)), shirtBlackMat)
  collarTrim.position.set(0, 0.285, 0)

  const sleeveL = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.122, 0.228, 0.126)), shirtBlackMat)
  sleeveL.name = 'drinks-staff-uniform-sleeve-l'
  const sleeveR = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.122, 0.228, 0.126)), shirtBlackMat)
  sleeveR.name = 'drinks-staff-uniform-sleeve-r'
  torsoUniform.add(workTeeShell, collarTrim)

  const apronBib = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.264, 0.292, 0.022)), apronRedMat)
  apronBib.position.set(0, 0.028, -0.126)
  const apronChestPrint = new THREE.Mesh(ownGeo(new THREE.PlaneGeometry(0.228, 0.184)), apronChestMat)
  apronChestPrint.position.set(0, 0.044, -0.139)
  apronChestPrint.rotation.y = Math.PI

  const apronWaist = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.348, 0.282, 0.024)), apronRedMat)
  apronWaist.position.set(0, -0.22, -0.128)
  const apronBottomHem = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.352, 0.022, 0.026)), apronWhiteMat)
  apronBottomHem.position.set(0, -0.352, -0.128)

  const apronPocket = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.242, 0.114, 0.018)), apronRedMat)
  apronPocket.position.set(0, -0.215, -0.143)
  const pocketTrim = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.244, 0.018, 0.02)), apronWhiteMat)
  pocketTrim.position.set(0, -0.156, -0.144)

  const strapL = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.028, 0.155, 0.022)), apronWhiteMat)
  strapL.position.set(-0.088, 0.215, -0.112)
  strapL.rotation.x = 0.22
  const strapR = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.028, 0.155, 0.022)), apronWhiteMat)
  strapR.position.set(0.088, 0.215, -0.112)
  strapR.rotation.x = 0.22

  const waistBand = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.4, 0.032, 0.238)), apronWhiteMat)
  waistBand.position.set(0, -0.105, 0)

  const backStrapL = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.024, 0.34, 0.014)), apronWhiteMat)
  backStrapL.position.set(-0.04, 0.08, 0.119)
  backStrapL.rotation.z = -0.26
  const backStrapR = new THREE.Mesh(ownGeo(new THREE.BoxGeometry(0.024, 0.34, 0.014)), apronWhiteMat)
  backStrapR.position.set(0.04, 0.08, 0.119)
  backStrapR.rotation.z = 0.26

  torsoUniform.add(
    apronBib,
    apronChestPrint,
    apronWaist,
    apronBottomHem,
    apronPocket,
    pocketTrim,
    strapL,
    strapR,
    waistBand,
    backStrapL,
    backStrapR,
  )

  let equipped = false
  let disposed = false

  function equip(figure: THREE.Object3D, rigOverride?: AvatarRig | null): boolean {
    if (disposed) return false
    const rig = rigOverride ?? (figure.userData.avatarRig as AvatarRig | undefined)
    const headTarget = rig?.attachments?.head ?? figure.getObjectByName('Head') ?? figure
    const torsoTarget = rig?.attachments?.torso ?? figure.getObjectByName('Torso') ?? figure

    headUniform.position.set(0, headTarget === figure ? 1.568 : 0, 0)
    torsoUniform.position.set(0, torsoTarget === figure ? 1.15 : 0, 0)

    if (headUniform.parent !== headTarget) {
      headUniform.removeFromParent()
      headTarget.add(headUniform)
    }
    if (torsoUniform.parent !== torsoTarget) {
      torsoUniform.removeFromParent()
      torsoTarget.add(torsoUniform)
    }

    const armLTarget = rig?.attachmentAt?.('upperarm_l') ?? figure.getObjectByName('ArmL')
    const armRTarget = rig?.attachmentAt?.('upperarm_r') ?? figure.getObjectByName('ArmR')
    if (armLTarget && armRTarget) {
      if (sleeveL.parent !== armLTarget) {
        sleeveL.removeFromParent()
        armLTarget.add(sleeveL)
      }
      if (sleeveR.parent !== armRTarget) {
        sleeveR.removeFromParent()
        armRTarget.add(sleeveR)
      }
      const isNamedArm = !rig?.isSkinned
      sleeveL.position.set(0, isNamedArm ? -0.095 : 0.01, 0)
      sleeveR.position.set(0, isNamedArm ? -0.095 : 0.01, 0)
    } else {
      if (sleeveL.parent !== torsoUniform) {
        sleeveL.removeFromParent()
        torsoUniform.add(sleeveL)
      }
      if (sleeveR.parent !== torsoUniform) {
        sleeveR.removeFromParent()
        torsoUniform.add(sleeveR)
      }
      sleeveL.position.set(-0.242, 0.145, 0)
      sleeveR.position.set(0.242, 0.145, 0)
    }

    headUniform.visible = true
    torsoUniform.visible = true
    sleeveL.visible = true
    sleeveR.visible = true
    equipped = true
    return true
  }

  function unequip(): void {
    headUniform.removeFromParent()
    torsoUniform.removeFromParent()
    sleeveL.removeFromParent()
    sleeveR.removeFromParent()
    equipped = false
  }

  function getTriangles(): number {
    let tris = 0
    for (const root of [headUniform, torsoUniform, sleeveL, sleeveR]) {
      if (root !== headUniform && root !== torsoUniform && root.parent === torsoUniform) continue
      root.traverse(obj => {
        const m = obj as THREE.Mesh
        if (m.isMesh && m.geometry) {
          const idx = m.geometry.index
          tris += idx ? idx.count / 3 : m.geometry.attributes.position.count / 3
        }
      })
    }
    return Math.round(tris)
  }

  return {
    equip,
    unequip,
    isEquipped: () => equipped,
    getRootObjects: () => [headUniform, torsoUniform, sleeveL, sleeveR],
    getTriangles,
    dispose() {
      if (disposed) return
      disposed = true
      unequip()
      for (const g of geometries) g.dispose()
      for (const m of materials) m.dispose()
      for (const t of textures) t.dispose()
    },
  }
}
