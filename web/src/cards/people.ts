/**
 * 牌桌边的四家：主城同款角色（figure.glb + 捏脸、发型、穿搭，与街上路人、米粉店顾客同源）坐在鼓凳上打牌。
 * 全程程序摆姿势：坐姿、呼吸、扭头看出牌的人；轮到谁身子前探，摸牌伸手，出牌甩腕，
 * 碰杠起身拍桌，胡牌蹦起来振臂，输了趴桌。动作故意演得夸张一点，跟漫画特效一个调子。
 * 角色按「1 米 = PER_M 个牌桌单位」缩放：麻将牌宽 1 单位 ≈ 3.8 厘米，桌面 y=0 离地 0.75 米。
 */
import * as THREE from 'three'
import type {FigureInstance, FigureLook, FigureTemplate} from '../mifen/figure-people'
import type {Age} from '../traffic/crowd'

export const PER_M = 26
export const TABLE_M = .75
/** 地面高度（牌桌单位）。 */
export const FLOOR_Y = -TABLE_M * PER_M
/** 鼓凳中心到桌心的水平距离（牌桌单位），桌沿外 0.42 米（手搭桌边不穿立牌）。 */
export const SEAT_R = 12.7 + .42 * PER_M
/** 坐着时头顶离地（米），镜头构图用。 */
export const HEAD_TOP_M = 1.34
const SEAT_H = .47

export type Act = 'draw' | 'discard' | 'meld' | 'gang' | 'win' | 'lose'
export interface SeatSpec {name: string; angle: number; self: boolean}

interface Person {
  key: string
  angle: number
  self: boolean
  seat: THREE.Group
  body: THREE.Group
  inst: FigureInstance | null
  shoulder: number
  /** 前臂搭在桌沿时的屈肘角 */
  rest: number
  phase: number
  lean: number
  yaw: number
  act: {kind: Act; start: number; ms: number} | null
  /** 输了趴着、赢了得意，直到下一局 */
  mood: 'none' | 'win' | 'lose'
}

const DUR: Record<Act, number> = {draw: 620, discard: 520, meld: 900, gang: 1250, win: 2600, lose: 1400}
const ease = (t: number): number => t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
/** 0→1→0 的鼓包，峰在 at。 */
const bump = (t: number, at = .5): number => t <= 0 || t >= 1 ? 0 : t < at ? ease(t / at) : 1 - ease((t - at) / (1 - at))

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

/** 名字里带辈分就照着长：阿婆是老太太、阿秀是年轻姑娘、老表是中年汉子；其余按名字定一张脸。 */
function hintOf(name: string): {age?: Age; body?: 'm' | 'f'} {
  if (/婆|奶|姥|嬷/.test(name)) return {age: 'elder', body: 'f'}
  if (/公|爷|伯/.test(name)) return {age: 'elder', body: 'm'}
  if (/秀|妹|姐|娟|芳|丽|妞/.test(name)) return {age: 'young', body: 'f'}
  if (/表|叔|哥|佬/.test(name)) return {age: 'middle', body: 'm'}
  return {}
}

/** 鼓凳：朱漆鼓身、两道铜箍、软垫。 */
/** 鼓凳零件：几何和软垫材质整桌共用一份，换座重建不再新建。 */
function stoolParts(own: <T extends {dispose(): void}>(x: T) => T) {
  const h = SEAT_H * PER_M
  return {
    drum: own(new THREE.CylinderGeometry(.17 * PER_M, .15 * PER_M, h - .6, 20, 1)),
    pad: own(new THREE.CylinderGeometry(.175 * PER_M, .175 * PER_M, .9, 20, 1)),
    padMat: own(new THREE.MeshStandardMaterial({color: 0x6e1a14, roughness: .85})),
    band: own(new THREE.TorusGeometry(.168 * PER_M, .16, 6, 28).rotateX(Math.PI / 2)),
  }
}

function stool(parts: ReturnType<typeof stoolParts>, lacquer: THREE.Material, brass: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const h = SEAT_H * PER_M
  const drum = new THREE.Mesh(parts.drum, lacquer)
  drum.position.y = (h - .6) / 2
  const pad = new THREE.Mesh(parts.pad, parts.padMat)
  pad.position.y = h - .45
  g.add(drum, pad)
  for (const y of [.9, h - 1.8]) {
    const band = new THREE.Mesh(parts.band, brass)
    band.position.y = y
    g.add(band)
  }
  g.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true })
  return g
}

export function createPeople(opts: {
  own: <T extends {dispose(): void}>(x: T) => T
  lacquer: THREE.Material
  brass: THREE.Material
  /** 角色模型异步到位后要求重画一帧 */
  kick(): void
}) {
  const group = new THREE.Group()
  group.name = 'cards.people'
  const people: Person[] = []
  let selfHidden = false
  let turnRel = -1
  let lookRel = -1
  let disposed = false
  const parts = stoolParts(opts.own)
  const templates = new Map<string, Promise<FigureTemplate | null>>()
  const loaded = new Set<FigureTemplate>()
  let disposeParts: ((root: THREE.Object3D) => void) | null = null
  let mods: Promise<[typeof import('../mifen/figure-people'), typeof import('../traffic/crowd'), typeof import('../walk/character')]> | null = null

  function disposeTemplate(t: FigureTemplate, free: (root: THREE.Object3D) => void): void {
    t.scene.traverse(node => { if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose() })
    free(t.scene)
  }

  function lookFor(name: string, self: boolean): Promise<FigureTemplate | null> {
    const key = self ? '\u0000self' : name
    let made = templates.get(key)
    if (made) return made
    // 分包偶发加载失败时清掉缓存，下次换座或重开还能再试，不会永久空凳。
    mods ??= Promise.all([import('../mifen/figure-people'), import('../traffic/crowd'), import('../walk/character')]).catch(error => { mods = null; throw error })
    made = mods.then(async ([fig, crowd, character]) => {
      disposeParts = character.disposeCharacterParts
      if (disposed) return null
      let look: FigureLook | null = null
      if (self) {
        const mine = character.currentAvatar()
        if (mine) look = {...mine, height: 1, girth: 1}
      }
      if (!look) {
        const hint = hintOf(name)
        let seed = hash(name || 'guest')
        const random = (): number => { seed = Math.imul(seed, 1664525) + 1013904223 >>> 0; return seed / 2 ** 32 }
        // 先按名字定年龄，再抽到性别对上为止（最多抽 24 次）。
        for (let i = 0; i < 24; i++) {
          const pick = crowd.randomPasserby(random, hint.age)
          look = pick
          if (!hint.body || pick.body === hint.body) break
        }
      }
      const t = await fig.loadFigureTemplate(look!)
      if (disposed) { disposeTemplate(t, character.disposeCharacterParts); return null }
      loaded.add(t)
      return t
    }).catch(error => { console.warn('cards figure unavailable', error); templates.delete(key); return null })
    templates.set(key, made)
    return made
  }

  function place(p: Person): void {
    p.seat.position.set(Math.sin(p.angle) * SEAT_R, FLOOR_Y, Math.cos(p.angle) * SEAT_R)
    p.seat.rotation.y = p.angle
  }

  function build(spec: SeatSpec): Person {
    const seat = new THREE.Group()
    seat.add(stool(parts, opts.lacquer, opts.brass))
    const body = new THREE.Group()
    body.scale.setScalar(PER_M)
    body.rotation.y = Math.PI
    seat.add(body)
    group.add(seat)
    const key = spec.self ? '\u0000self' : spec.name
    const p: Person = {key, angle: spec.angle, self: spec.self, seat, body, inst: null, shoulder: 1, rest: 1.2, phase: hash(key) % 628 / 100, lean: 0, yaw: 0, act: null, mood: 'none'}
    place(p)
    void lookFor(spec.name, spec.self).then(t => {
      if (!t || disposed || !people.includes(p)) return
      import('../mifen/figure-people').then(fig => {
        if (disposed || !people.includes(p)) return
        const inst = fig.instantiateFigure(t)
        inst.holder.traverse(o => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true } })
        // 骨盆落在凳面上
        inst.holder.position.y = SEAT_H - inst.pelvisY
        const shoulder = inst.arm.shoulderY + SEAT_H - inst.pelvisY
        p.shoulder = shoulder
        p.rest = fig.solveForearm(inst, .28, TABLE_M + .04, shoulder)
        p.inst = inst
        body.add(inst.holder)
        body.visible = !(p.self && selfHidden)
        opts.kick()
      }).catch(() => {})
    })
    return p
  }

  /** 座位变了（人数、名字、自己坐哪）才重建；同一桌人换局只换动作。 */
  function setSeats(list: SeatSpec[]): void {
    const keys = list.map(s => s.self ? '\u0000self' : s.name).join('|')
    if (keys === people.map(p => p.key).join('|')) {
      list.forEach((s, i) => { people[i].angle = s.angle; place(people[i]) })
      return
    }
    for (const p of people) { p.inst?.dispose(); group.remove(p.seat) }
    people.length = 0
    for (const s of list) people.push(build(s))
  }

  function act(rel: number, kind: Act): void {
    const p = people[rel]
    if (!p) return
    // 结算的心情先记下；胡牌、拍桌不被随手的小动作打断，但结算（胡/输）可以打断杠。
    if (kind === 'win' || kind === 'lose') p.mood = kind
    const final = kind === 'win' || kind === 'lose'
    if (p.act && (p.act.kind === 'win' || p.act.kind === 'gang') && !final && performance.now() < p.act.start + p.act.ms) return
    p.act = {kind, start: performance.now(), ms: DUR[kind]}
  }

  function reset(): void {
    for (const p of people) { p.act = null; p.mood = 'none' }
  }

  /** 人看向谁：轮到谁看谁，自己的回合大家盯着牌河。 */
  function focus(turn: number, look: number): void { turnRel = turn; lookRel = look }

  function hideSelf(hide: boolean): void {
    selfHidden = hide
    for (const p of people) if (p.self) p.body.visible = !hide
  }

  /** 头顶上方 lift 米处（世界坐标），座牌跟着人头走；模型还没到位时按坐姿估。 */
  function anchorOf(rel: number, out: THREE.Vector3, lift = .3): THREE.Vector3 {
    const p = people[rel]
    if (!p) return out.set(0, 0, 0)
    const head = p.inst ? p.inst.rig.attachments.head ?? p.inst.rig.attachmentAt?.('head') : undefined
    if (head && p.body.visible) {
      head.getWorldPosition(out)
      out.y += lift * PER_M
      return out
    }
    return out.set(p.seat.position.x, FLOOR_Y + (HEAD_TOP_M - .2 + lift) * PER_M, p.seat.position.z)
  }

  const tmp = new THREE.Vector3()
  function yawTo(p: Person, rel: number): number {
    const q = people[rel]
    if (!q || q === p) return 0
    const fx = -Math.sin(p.angle), fz = -Math.cos(p.angle)
    tmp.subVectors(q.seat.position, p.seat.position).setY(0).normalize()
    return Math.atan2(fz * tmp.x - fx * tmp.z, fx * tmp.x + fz * tmp.z)
  }

  /** 每帧摆姿势；有人在做动作时返回 true（要继续出帧）。 */
  function step(now: number, dt: number, calm: boolean): boolean {
    const t = now / 1000
    let moving = false
    people.forEach((p, rel) => {
      const inst = p.inst
      if (!inst || !p.body.visible) return
      const j = inst.rig.joints
      // 轮到自己的人往前探；其余的人看轮到的人，轮到的人低头看牌。
      const turnMine = rel === turnRel
      const leanAim = turnMine ? 1 : 0
      p.lean += (leanAim - p.lean) * (1 - Math.exp(-dt * 5))
      const target = turnMine || lookRel < 0 ? 0 : THREE.MathUtils.clamp(yawTo(p, lookRel), -1.15, 1.15)
      p.yaw += (target - p.yaw) * (1 - Math.exp(-dt * 4))
      if (Math.abs(leanAim - p.lean) > .004 || Math.abs(target - p.yaw) > .004) moving = true
      const breathe = calm ? 0 : Math.sin(t * 1.7 + p.phase)
      const sway = calm ? 0 : Math.sin(t * .53 + p.phase * 2)

      let torsoX = -.1 - .2 * p.lean + breathe * .018, torsoY = p.yaw * .28, torsoZ = sway * .025
      // 抬着点头，第一视角里能看见对家的脸；轮到自己时才低头看牌。
      let headX = -.14 - .22 * p.lean, headY = p.yaw * .72, headZ = 0
      let armR = .28 + .1 * p.lean, armL = .28 + .1 * p.lean
      let foreR = p.rest, foreL = p.rest
      let inR = -.16, inL = .16
      let lift = 0
      if (p.mood === 'lose') { torsoX -= .26; headX -= .22; armR -= .1; armL -= .1 }
      if (p.mood === 'win') { torsoX += .08; headX += .2 }

      const a = p.act
      if (a) {
        const k = (now - a.start) / a.ms
        if (k >= 1) p.act = null
        else {
          moving = true
          if (a.kind === 'draw') {
            // 伸手到牌墙摸一张，收回来瞄一眼。
            const r = bump(k, .45)
            armR += .75 * r; foreR -= .7 * r; torsoX -= .16 * r; headX -= .1 * r
          } else if (a.kind === 'discard') {
            // 抬腕、甩出、手掌拍下。
            const up = bump(k, .32), out = bump((k - .25) / .75, .3)
            armR += .9 * up + .55 * out; foreR += .5 * up - 1.1 * out; torsoX -= .2 * out; headX -= .12 * out
          } else if (a.kind === 'meld' || a.kind === 'gang') {
            // 喊一声站起半个身子，双手高举再重重拍到桌上。
            const big = a.kind === 'gang' ? 1.35 : 1
            const rise = bump(k, .3), slam = bump((k - .28) / .72, .2)
            lift = .09 * big * rise
            armR += (1.9 * rise + .4 * slam) * big; armL += (1.9 * rise + .4 * slam) * big
            foreR += .7 * rise - 1 * slam; foreL += .7 * rise - 1 * slam
            inR -= .25 * rise; inL += .25 * rise
            torsoX += .22 * rise - .32 * slam; headX += .35 * rise - .2 * slam
          } else if (a.kind === 'win') {
            // 蹦起来振臂，拳头连挥三下，再坐回去得意地后仰。
            const up = bump(k, .2) * .6 + (k > .15 && k < .85 ? .4 : 0)
            const pump = k > .15 && k < .85 ? Math.abs(Math.sin((k - .15) * Math.PI * 4.3)) : 0
            lift = .24 * up
            armR += 2.35 * up + .35 * pump; armL += 2.35 * up + .35 * pump
            foreR += .9 * up - .4 * pump; foreL += .9 * up - .4 * pump
            inR += .45 * up; inL -= .45 * up
            torsoX += .32 * up; headX += .55 * up
          } else if (a.kind === 'lose') {
            // 一拍脑门，顺势趴下。
            const hit = bump(k, .35)
            armR += 1.6 * hit; foreR += 1.2 * hit; headX -= .2 * hit
          }
        }
      }

      inst.rig.batch?.(true)
      j.Torso?.rotation.set(torsoX, torsoY, torsoZ)
      j.Head?.rotation.set(headX, headY, headZ)
      j.ArmR?.rotation.set(armR, .25, inR)
      j.ArmL?.rotation.set(armL, -.25, inL)
      j.ForearmR?.rotation.set(Math.max(.05, foreR), 0, 0)
      j.ForearmL?.rotation.set(Math.max(.05, foreL), 0, 0)
      j.ThighR?.rotation.set(1.45, 0, .06)
      j.ThighL?.rotation.set(1.45, 0, -.06)
      j.ShinR?.rotation.set(-1.45, 0, 0)
      j.ShinL?.rotation.set(-1.45, 0, 0)
      inst.rig.batch?.(false)
      inst.holder.position.y = SEAT_H - inst.pelvisY + lift
    })
    return moving
  }

  function dispose(): void {
    disposed = true
    for (const p of people) p.inst?.dispose()
    people.length = 0
    if (disposeParts) for (const t of loaded) disposeTemplate(t, disposeParts)
    loaded.clear()
    templates.clear()
    group.removeFromParent()
  }

  return {group, setSeats, act, reset, focus, hideSelf, anchorOf, step, dispose, count: () => people.length, ready: () => people.filter(p => p.inst).length}
}

export type People = ReturnType<typeof createPeople>
