import * as THREE from 'three'
import { HOLD_AIM_REST, HOLD_AIM_SIP } from '../hold/hold-controller.ts'
import type { ClerkSnapshot, CustomerSnapshot, InteractionGesture, OrderSnapshot } from '../sim/types.ts'
import { BUBBLE_MAX_VISIBLE, DrinksBubbleLayer, type BubbleCandidate, type BubbleViewInfo } from './bubbles.ts'
import {
  deriveShoulderForward,
  DrinksFigurePool,
  type ArmAim,
  type NpcFigure,
  type NpcFigureKind,
} from './figure-pool.ts'
import { getInteractionBadgeVisual, resolveDrinksNpcSkin } from './palette.ts'
import type {
  DrinksNpcFacingProbe,
  DrinksNpcMetrics,
  DrinksNpcRenderer,
  DrinksNpcRendererOptions,
  DrinksNpcSkinConfig,
} from './types.ts'

/** 并发上限：5 店员 + 8 顾客 */
export const DRINKS_NPC_MAX_TOTAL = 13
/** NPC 层 draw call 红线 */
export const DRINKS_NPC_DRAW_CALL_BUDGET = 160

// 右臂覆写目标（胸口参考系，米）：前伸 / 上抬 / 右偏
const AIM_HANDOVER: ArmAim = { forward: 0.44, up: 0.06, side: 0.1 }
const AIM_PHOTO: ArmAim = { forward: 0.3, up: 0.3, side: 0.04 }
const AIM_WAVE: ArmAim = { forward: 0.14, up: 0.5, side: 0.3 }
const AIM_RAISE_CUP: ArmAim = { forward: 0.3, up: 0.34, side: 0.16 }
const AIM_REMIND: ArmAim = { forward: 0.38, up: 0.2, side: 0.16 }
const AIM_WIPE: ArmAim = { forward: 0.46, up: -0.18, side: 0.06 }
const AIM_MAKING: ArmAim = { forward: 0.36, up: -0.04, side: 0.1 }
const AIM_CRATE: ArmAim = { forward: 0.32, up: -0.06, side: 0.04 }

const HANDOVER_GESTURES: ReadonlySet<InteractionGesture> = new Set<InteractionGesture>([
  'handover_cup',
  'receive_cup',
  'give_change',
  'receive_change',
])
const WAVE_GESTURES: ReadonlySet<InteractionGesture> = new Set<InteractionGesture>(['greet_wave', 'claim_wave', 'urge_wave'])

const OUTLINE_GUARD_INTERVAL_SEC = 0.5
const WHITE = new THREE.Color('#ffffff')

interface SmoothedTransform {
  x: number
  z: number
  yaw: number
}

interface NpcActor {
  readonly key: string
  readonly isClerk: boolean
  readonly kind: NpcFigureKind
  readonly variant: number
  readonly root: THREE.Group
  figure: NpcFigure
  readonly sm: SmoothedTransform
  readonly anchor: THREE.Vector3
  readonly aim: ArmAim
  cup: THREE.Mesh | null
  cam: THREE.Mesh | null
  crate: THREE.Mesh | null
  seenFrame: number
  simYaw: number
  speed: number
  seated: boolean
  phase: number
  dist: number
  outlinesHidden: boolean
}

interface ActorIntent {
  aim: ArmAim | null
  cup: boolean
  cupColor: string | null
  camera: boolean
  crate: boolean
}

function lerpAngle(a: number, b: number, t: number): number {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a))
  return a + diff * t
}

function setAim(out: ArmAim, src: ArmAim): ArmAim {
  out.forward = src.forward
  out.up = src.up
  out.side = src.side
  return out
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function createDrinksNpcRenderer(options: DrinksNpcRendererOptions): DrinksNpcRenderer {
  const { scene, sim } = options
  let skin: DrinksNpcSkinConfig = resolveDrinksNpcSkin(options.skin)
  const origin = options.worldOrigin ?? [0, 0, 0]
  const worldYaw = options.worldYaw ?? 0
  const cosY = Math.cos(worldYaw)
  const sinY = Math.sin(worldYaw)
  const sampleGroundY = options.sampleGroundY ?? (() => origin[1])
  const maxNpcs = Math.max(0, Math.min(DRINKS_NPC_MAX_TOTAL, Math.floor(options.maxNpcs ?? DRINKS_NPC_MAX_TOTAL)))

  const group = new THREE.Group()
  group.name = 'drinks-npc-root'
  const actorsGroup = new THREE.Group()
  actorsGroup.name = 'drinks-npc-actors'
  group.add(actorsGroup)

  const pool = new DrinksFigurePool({ skin, figures: options.figures, loader: options.figureLoader })
  const readyPromise = pool.load()

  const bubbles = new DrinksBubbleLayer({
    maxVisible: Math.min(BUBBLE_MAX_VISIBLE, options.maxVisibleBadges ?? BUBBLE_MAX_VISIBLE),
    enabled: options.showBadges ?? true,
    canvasFactory: options.bubbleCanvasFactory,
  })
  group.add(bubbles.group)

  // 桌面脏杯：两层共享 InstancedMesh（杯身按 cupColor 着色 + 杯盖吸管），合计 <= 2 draw call
  let tableBody: THREE.InstancedMesh | null = null
  let tableTrim: THREE.InstancedMesh | null = null
  const tableMatrix = new THREE.Matrix4()
  const tableColor = new THREE.Color()

  ;(options.parent ?? scene).add(group)

  const actors = new Map<string, NpcActor>()
  const anchors = new Map<string, THREE.Vector3>()
  const candidates: BubbleCandidate[] = []
  const orderById = new Map<string, OrderSnapshot>()
  const playerTickets = new Set<string>()
  const view: BubbleViewInfo = { fovRad: THREE.MathUtils.degToRad(50), viewportHeightPx: 720 }
  let frame = 0
  let peakTotal = 0
  let outlineGuardTimer = 0
  let disposed = false
  let lastMetrics: DrinksNpcMetrics = emptyMetrics()

  function emptyMetrics(): DrinksNpcMetrics {
    return {
      activeTotal: 0,
      clerksCount: 0,
      customersCount: 0,
      visibleCount: 0,
      visibleBadgeCount: 0,
      holdingCupCount: 0,
      seatedCount: 0,
      dirtySeatsCount: 0,
      drawCallLayers: 0,
      lastUpdateMs: 0,
      peakTotal: 0,
      figureReadyCount: 0,
      fallbackCount: 0,
      drawCallsEstimate: 0,
      bubbleTextureCount: 0,
      figureTemplateCount: 0,
      figurePoolStatus: pool.status,
    }
  }

  function toWorld(lx: number, lz: number) {
    const wx = origin[0] + lx * cosY + lz * sinY
    const wz = origin[2] - lx * sinY + lz * cosY
    return { wx, wy: sampleGroundY(wx, wz), wz }
  }

  function smooth(actor: NpcActor, tx: number, tz: number, tyaw: number, alpha: number, fresh: boolean): void {
    const cur = actor.sm
    const distSq = (tx - cur.x) ** 2 + (tz - cur.z) ** 2
    if (fresh || distSq > 9) {
      cur.x = tx
      cur.z = tz
      cur.yaw = tyaw
      return
    }
    cur.x += (tx - cur.x) * alpha
    cur.z += (tz - cur.z) * alpha
    cur.yaw = lerpAngle(cur.yaw, tyaw, alpha)
  }

  function mountFigure(actor: NpcActor): void {
    actor.root.add(actor.figure.holder)
    if (actor.cup) actor.figure.handAnchor.add(actor.cup)
    if (actor.cam) actor.figure.handAnchor.add(actor.cam)
    if (actor.crate) actor.figure.torsoAnchor.add(actor.crate)
  }

  function createActor(key: string, isClerk: boolean, kind: NpcFigureKind, variant: number): NpcActor {
    const root = new THREE.Group()
    root.name = `drinks-npc:${key}`
    const actor: NpcActor = {
      key,
      isClerk,
      kind,
      variant,
      root,
      figure: pool.acquire(kind, variant),
      sm: { x: 0, z: 0, yaw: 0 },
      anchor: new THREE.Vector3(),
      aim: { forward: 0, up: 0, side: 0 },
      cup: null,
      cam: null,
      crate: null,
      seenFrame: frame,
      simYaw: 0,
      speed: 0,
      seated: false,
      phase: (variant * 1.37) % (Math.PI * 2),
      dist: 0,
      outlinesHidden: false,
    }
    mountFigure(actor)
    actorsGroup.add(root)
    actors.set(key, actor)
    return actor
  }

  function dropProp(mesh: THREE.Mesh | null): null {
    if (mesh) {
      mesh.removeFromParent()
      pool.accessories.forget(mesh)
    }
    return null
  }

  function removeActor(actor: NpcActor): void {
    actor.cup = dropProp(actor.cup)
    actor.cam = dropProp(actor.cam)
    actor.crate = dropProp(actor.crate)
    actor.figure.setOutlinesVisible(true)
    pool.release(actor.figure)
    actor.root.removeFromParent()
    actors.delete(actor.key)
    anchors.delete(actor.key)
  }

  function upgradeIfReady(actor: NpcActor): void {
    if (actor.figure.isFigure || !pool.hasTemplates()) return
    const next = pool.acquire(actor.kind, actor.variant)
    if (!next.isFigure) return
    const old = actor.figure
    // 道具先摘下，避免随占位容器一起被释放
    actor.cup?.removeFromParent()
    actor.cam?.removeFromParent()
    actor.crate?.removeFromParent()
    actor.figure = next
    old.holder.removeFromParent()
    pool.release(old)
    actor.outlinesHidden = false
    mountFigure(actor)
  }

  function applyProps(actor: NpcActor, intent: ActorIntent): void {
    const acc = pool.accessories
    if (intent.cup && intent.cupColor) {
      if (!actor.cup) {
        actor.cup = acc.makeCupMesh(intent.cupColor)
        actor.figure.handAnchor.add(actor.cup)
      } else {
        acc.setCupColor(actor.cup, intent.cupColor)
      }
      actor.cup.visible = true
    } else if (actor.cup) {
      actor.cup.visible = false
    }
    if (intent.camera) {
      if (!actor.cam) {
        actor.cam = acc.makeMesh(acc.camera, 'drinks-npc-camera')
        actor.figure.handAnchor.add(actor.cam)
      }
      actor.cam.visible = true
    } else if (actor.cam) {
      actor.cam.visible = false
    }
    if (intent.crate) {
      if (!actor.crate) {
        actor.crate = acc.makeMesh(acc.crate, 'drinks-npc-crate')
        actor.figure.torsoAnchor.add(actor.crate)
      }
      actor.crate.visible = true
    } else if (actor.crate) {
      actor.crate.visible = false
    }
  }

  function oscillate(actor: NpcActor, base: ArmAim, t: number, rate: number, upAmp: number, sideAmp: number): ArmAim {
    const out = setAim(actor.aim, base)
    out.up += Math.sin(t * rate + actor.phase) * upAmp
    out.side += Math.sin(t * rate * 0.5 + actor.phase) * sideAmp
    return out
  }

  function clerkIntent(actor: NpcActor, cl: ClerkSnapshot, t: number): ActorIntent {
    const g = cl.interactionGesture
    let aim: ArmAim | null = null
    if (HANDOVER_GESTURES.has(g)) aim = AIM_HANDOVER
    else if (WAVE_GESTURES.has(g)) aim = cl.holdingCup ? AIM_RAISE_CUP : oscillate(actor, AIM_WAVE, t, 9, 0.03, 0.07)
    else if (g === 'remind_gesture') aim = AIM_REMIND
    else if (g === 'clean_wipe' || cl.state === 'cleaning_table') aim = oscillate(actor, AIM_WIPE, t, 6, 0.0, 0.1)
    else if (cl.state === 'making') aim = oscillate(actor, AIM_MAKING, t, 14, 0.035, 0.0)
    else if (cl.holdingCrate || cl.state === 'restocking') aim = AIM_CRATE
    else if (cl.holdingCup) aim = HOLD_AIM_REST
    return {
      aim,
      cup: cl.holdingCup,
      cupColor: cl.holdingCupColor,
      camera: false,
      crate: cl.holdingCrate,
    }
  }

  function customerIntent(actor: NpcActor, cu: CustomerSnapshot, t: number): ActorIntent {
    const g = cu.interactionGesture
    const photo = g === 'take_photo' && cu.cameraProp
    let aim: ArmAim | null = null
    if (HANDOVER_GESTURES.has(g)) aim = AIM_HANDOVER
    else if (photo) aim = AIM_PHOTO
    else if (WAVE_GESTURES.has(g)) aim = cu.holdingCup ? AIM_RAISE_CUP : oscillate(actor, AIM_WAVE, t, 9, 0.03, 0.07)
    else if (g === 'remind_gesture') aim = AIM_REMIND
    else if (cu.holdingCup) {
      const s = THREE.MathUtils.clamp(Number.isFinite(cu.sipProgress) ? cu.sipProgress : 0, 0, 1)
      const out = actor.aim
      out.forward = HOLD_AIM_REST.forward + (HOLD_AIM_SIP.forward - HOLD_AIM_REST.forward) * s
      out.up = HOLD_AIM_REST.up + (HOLD_AIM_SIP.up - HOLD_AIM_REST.up) * s
      out.side = HOLD_AIM_REST.side + (HOLD_AIM_SIP.side - HOLD_AIM_REST.side) * s
      aim = out
    }
    return {
      aim,
      cup: cu.holdingCup && !photo,
      cupColor: cu.cupColor,
      camera: photo,
      crate: false,
    }
  }

  function updateAnchor(actor: NpcActor): void {
    const h = actor.figure.heightScale
    const top = actor.seated ? 1.34 * h : 1.8 * h
    actor.anchor.set(actor.root.position.x, actor.root.position.y + top + 0.16, actor.root.position.z)
    anchors.set(actor.key, actor.anchor)
  }

  function driveActor(
    key: string,
    isClerk: boolean,
    kind: NpcFigureKind,
    variant: number,
    x: number,
    z: number,
    yaw: number,
    speed: number,
    seated: boolean,
    alpha: number,
  ): NpcActor {
    let actor = actors.get(key)
    let fresh = false
    if (!actor) {
      actor = createActor(key, isClerk, kind, variant)
      fresh = true
    }
    actor.seenFrame = frame
    upgradeIfReady(actor)
    smooth(actor, x, z, yaw, alpha, fresh)
    const w = toWorld(actor.sm.x, actor.sm.z)
    actor.root.position.set(w.wx, w.wy, w.wz)
    // 外层节点朝向严格对齐 sim：本地 +Z → (sin yaw, cos yaw)
    actor.root.rotation.set(0, actor.sm.yaw + worldYaw, 0)
    actor.simYaw = yaw + worldYaw
    actor.speed = speed
    actor.seated = seated
    return actor
  }

  function resolveView(): void {
    const cam = options.camera as THREE.PerspectiveCamera | undefined
    if (cam && cam.isPerspectiveCamera && Number.isFinite(cam.fov)) view.fovRad = THREE.MathUtils.degToRad(cam.fov)
    let vh = 0
    try {
      vh = options.viewportHeightPx?.() ?? (typeof window !== 'undefined' ? Number(window.innerHeight) : 0)
    } catch {
      vh = 0
    }
    view.viewportHeightPx = Number.isFinite(vh) && vh > 0 ? vh : 720
  }

  function ensureTableCups(capacity: number): void {
    if (tableBody && tableBody.instanceMatrix.count >= capacity) return
    tableBody?.removeFromParent()
    tableBody?.dispose()
    tableTrim?.removeFromParent()
    tableTrim?.dispose()
    const cap = Math.max(8, capacity)
    const acc = pool.accessories
    tableBody = new THREE.InstancedMesh(acc.tableCupBody, acc.tableCupMaterial, cap)
    tableTrim = new THREE.InstancedMesh(acc.tableCupTrim, acc.tableCupMaterial, cap)
    for (const m of [tableBody, tableTrim]) {
      m.name = m === tableBody ? 'drinks-npc-table-cups' : 'drinks-npc-table-cup-lids'
      m.count = 0
      m.castShadow = false
      m.receiveShadow = false
      m.frustumCulled = false
      group.add(m)
    }
    tableBody.setColorAt(0, tableColor.set('#ffffff'))
  }

  function guardDrawCalls(bubbleCalls: number, tableCalls: number, dt: number): number {
    let total = bubbleCalls + tableCalls
    let reclaimable = 0
    for (const a of actors.values()) {
      total += a.figure.baseDrawCalls + (a.cup?.visible ? 1 : 0) + (a.cam?.visible ? 1 : 0) + (a.crate?.visible ? 1 : 0)
      reclaimable += a.figure.outlines.length
    }
    outlineGuardTimer -= dt
    const changed = outlineGuardTimer <= 0
    if (changed) {
      outlineGuardTimer = OUTLINE_GUARD_INTERVAL_SEC
      // 超红线时由远到近摘掉描边壳，直到回到预算内；预算内全部恢复
      let excess = total - DRINKS_NPC_DRAW_CALL_BUDGET
      const order = [...actors.values()].filter(a => a.figure.outlines.length > 0).sort((a, b) => b.dist - a.dist)
      for (const a of order) {
        const hide = excess > 0 && reclaimable > 0
        if (hide) excess -= a.figure.outlines.length
        if (a.outlinesHidden !== hide) {
          a.figure.setOutlinesVisible(!hide)
          a.outlinesHidden = hide
        }
      }
    }
    for (const a of actors.values()) if (a.outlinesHidden) total -= a.figure.outlines.length
    return total
  }

  function step(dtSec: number, cameraPos?: THREE.Vector3): void {
    if (disposed) return
    const t0 = now()
    const dt = Math.max(0, Number.isFinite(dtSec) ? dtSec : 0)
    frame++
    const snap = sim.getSnapshot()
    const t = snap.timeSec
    const alpha = dt > 0 ? Math.min(1, 1 - Math.exp(-16 * dt)) : 1

    orderById.clear()
    playerTickets.clear()
    for (const o of snap.orders) {
      orderById.set(o.id, o)
      if (o.source === 'player' && (o.status === 'ready_for_pickup' || o.status === 'preparing' || o.status === 'queued')) {
        playerTickets.add(o.ticketNo)
      }
    }

    candidates.length = 0
    let budget = maxNpcs
    let holdingCupCount = 0
    let seatedCount = 0
    let clerksShown = 0
    let customersShown = 0

    for (let i = 0; i < snap.clerks.length && budget > 0; i++, budget--) {
      const cl = snap.clerks[i]!
      const actor = driveActor(cl.id, true, 'clerk', i, cl.x, cl.z, cl.yaw, cl.speed, false, alpha)
      clerksShown++
      if (cl.holdingCup) holdingCupCount++
      const intent = clerkIntent(actor, cl, t)
      applyProps(actor, intent)
      actor.figure.drive({ speed: cl.speed, seated: false, aim: intent.aim, gripCup: intent.cup }, dt)
      updateAnchor(actor)
      if (cl.interactionKind) {
        const ord = cl.activeOrderId ? orderById.get(cl.activeOrderId) : undefined
        const playerCall =
          cl.interactionKind === 'call_number' &&
          ((ord?.source === 'player') || (cl.interactionTextVar !== null && playerTickets.has(cl.interactionTextVar)))
        const badge = getInteractionBadgeVisual(cl.interactionKind, skin, cl.interactionTextVar, i, {
          playerCall,
          towardPlayer: ord?.source === 'player',
        })
        if (badge) candidates.push({ entityKey: cl.id, badge })
      }
    }

    for (let i = 0; i < snap.customers.length && budget > 0; i++, budget--) {
      const cu = snap.customers[i]!
      const kind: NpcFigureKind = cu.roleKind
      const actor = driveActor(cu.id, false, kind, cu.variant, cu.x, cu.z, cu.yaw, cu.speed, cu.seated, alpha)
      customersShown++
      if (cu.holdingCup) holdingCupCount++
      if (cu.seated) seatedCount++
      const intent = customerIntent(actor, cu, t)
      applyProps(actor, intent)
      actor.figure.drive({ speed: cu.speed, seated: cu.seated, aim: intent.aim, gripCup: intent.cup }, dt)
      updateAnchor(actor)
      if (cu.interactionKind) {
        const badge = getInteractionBadgeVisual(cu.interactionKind, skin, cu.interactionTextVar, cu.variant)
        if (badge) candidates.push({ entityKey: cu.id, badge })
      }
    }

    for (const actor of [...actors.values()]) {
      if (actor.seenFrame !== frame) removeActor(actor)
    }

    // 桌面脏杯
    let dirtySeatsCount = 0
    ensureTableCups(snap.seats.length)
    for (const seat of snap.seats) {
      if (seat.state !== 'dirty' || !seat.dirtyCupColor) continue
      const w = toWorld(seat.x + Math.sin(seat.yaw) * 0.56, seat.z + Math.cos(seat.yaw) * 0.56)
      tableMatrix.makeTranslation(w.wx, w.wy + 0.76, w.wz)
      tableBody!.setMatrixAt(dirtySeatsCount, tableMatrix)
      tableTrim!.setMatrixAt(dirtySeatsCount, tableMatrix)
      tableBody!.setColorAt(dirtySeatsCount, tableColor.set(seat.dirtyCupColor).lerp(WHITE, 0.35))
      dirtySeatsCount++
      if (dirtySeatsCount >= tableBody!.instanceMatrix.count) break
    }
    tableBody!.count = dirtySeatsCount
    tableTrim!.count = dirtySeatsCount
    tableBody!.instanceMatrix.needsUpdate = true
    tableTrim!.instanceMatrix.needsUpdate = true
    if (tableBody!.instanceColor) tableBody!.instanceColor.needsUpdate = true

    // 气泡
    resolveView()
    for (const a of actors.values()) a.dist = cameraPos ? a.root.position.distanceTo(cameraPos) : 0
    const visibleBadgeCount = bubbles.update(candidates, anchors, t, cameraPos, view)

    const drawCallsEstimate = guardDrawCalls(visibleBadgeCount, dirtySeatsCount > 0 ? 2 : 0, dt > 0 ? dt : 1)

    let figureReadyCount = 0
    for (const a of actors.values()) if (a.figure.isFigure) figureReadyCount++
    const activeTotal = snap.clerks.length + snap.customers.length
    if (activeTotal > peakTotal) peakTotal = activeTotal
    const shown = clerksShown + customersShown

    lastMetrics = {
      activeTotal,
      clerksCount: snap.clerks.length,
      customersCount: snap.customers.length,
      visibleCount: shown,
      visibleBadgeCount,
      holdingCupCount,
      seatedCount,
      dirtySeatsCount,
      drawCallLayers: drawCallsEstimate,
      lastUpdateMs: Math.round((now() - t0) * 1000) / 1000,
      peakTotal,
      figureReadyCount,
      fallbackCount: shown - figureReadyCount,
      drawCallsEstimate,
      bubbleTextureCount: bubbles.cache.size,
      figureTemplateCount: pool.templateCount,
      figurePoolStatus: pool.status,
    }
  }

  step(0)

  return {
    group,
    step,
    getMetrics(): DrinksNpcMetrics {
      return { ...lastMetrics }
    },
    getFacingProbes(): DrinksNpcFacingProbe[] {
      const out: DrinksNpcFacingProbe[] = []
      group.updateWorldMatrix(true, true)
      for (const a of actors.values()) {
        const f = deriveShoulderForward(a.figure.shoulderL, a.figure.shoulderR, group)
        out.push({
          id: a.key,
          isClerk: a.isClerk,
          isFigure: a.figure.isFigure,
          seated: a.seated,
          speed: a.speed,
          x: a.root.position.x,
          z: a.root.position.z,
          simYaw: a.simYaw,
          forwardX: f.x,
          forwardZ: f.z,
          dot: f.x * Math.sin(a.simYaw) + f.z * Math.cos(a.simYaw),
        })
      }
      return out
    },
    getVisibleBubbles() {
      return bubbles.getVisible()
    },
    whenFiguresReady() {
      return readyPromise
    },
    setSkin(patch: Partial<DrinksNpcSkinConfig>): void {
      if (disposed) return
      skin = resolveDrinksNpcSkin(patch)
      pool.setSkin(skin)
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      for (const actor of [...actors.values()]) removeActor(actor)
      actors.clear()
      anchors.clear()
      bubbles.dispose()
      tableBody?.removeFromParent()
      tableBody?.dispose()
      tableTrim?.removeFromParent()
      tableTrim?.dispose()
      tableBody = null
      tableTrim = null
      pool.dispose()
      group.removeFromParent()
      lastMetrics = { ...emptyMetrics(), peakTotal, figurePoolStatus: pool.status }
    },
  }
}
