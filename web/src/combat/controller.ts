import { Vector3, type Camera, type Group } from 'three'
import { safeSetPointerCapture } from '../lib/dom-guards'
import type { AvatarRig } from '../walk/avatar-rig'
import type { Player } from '../net-players'
import { hits, isDutyScopeActive } from '../input/keymap'
import { isGlobalHotkeyBlocked } from '../walk/input-guard'
import { Fighter, timing, type Step, type Zone } from './state'
import { config, type CombatPacket, type Kind, type Side } from './net'
import { hud } from './hud'
import { pose, poseDebug } from './poses'
import { contact } from './hitdetect'
import { impact, unlockAudio, whoosh } from './fx'

/** 调试 / 截图预览：只摆本地模型，不发包、不改真实战斗状态。window.viewer.walk.combat.preview({...}) */
export interface PreviewSpec {
  /** 定格出拳；不给则只摆架势 */
  move?: 'jab' | 'cross' | 'hook'
  /** 出拳手（默认 jab/hook 左手、cross 右手） */
  side?: Side
  /** 目标距离 m（0 / 不给 = 空挥） */
  aim?: number
  /** 定格受击：from 为攻击者相对朝向的角度（0 正前、90 右、180 背后、-90 左） */
  hit?: { from?: number; zone?: Zone; kind?: Kind; heavy?: boolean; ko?: boolean }
  /** 是否在架势里（默认是） */
  guard?: boolean
  /** 定格在动作开始后的毫秒数；不给则实时播放 */
  at?: number
  /** 循环播放周期 ms */
  loop?: number
}
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
/** 预览用的虚拟时间原点（独立 Fighter，和真实时钟无关） */
const PREVIEW_T0 = 100000

interface Host {
  canvas: HTMLCanvasElement
  figure: Group
  camera: Camera
  rig: AvatarRig
  allowed: () => boolean
  peers: () => Player[]
  send: (packet: object) => void
  onDown: () => void
  align: (p: Player) => boolean
}
const touch = typeof matchMedia === 'function' && matchMedia('(pointer:coarse) and (not (any-pointer:fine))').matches
export const isPunchBlockedByDuty = isDutyScopeActive
export function combatController(h: Host) {
  const f = new Fighter(),
    ui = hud(),
    screen = new Vector3(),
    ahead = new Vector3(),
    shown = new Fighter()
  let preview: { spec: PreviewSpec; t0: number } | undefined,
    lastPhase = 'idle'
  let seq = 0,
    combo = 0,
    last = -Infinity,
    pending = false,
    posed = false,
    drop = 0,
    requested = '',
    selfId = ''
  function free() {
    return h.allowed() && !f.down && !isGlobalHotkeyBlocked(document.activeElement)
  }
  function punch() {
    if (isDutyScopeActive()) return
    const now = performance.now()
    if (
      !free() ||
      f.helping ||
      requested ||
      now - last < config.punchCooldownMs[f.kind] ||
      f.phase(now, false) === 'rising'
    )
      return
    unlockAudio()
    combo = now - last <= config.comboWindowMs ? (combo + 1) % 3 : 0
    last = now
    seq++
    pending = true
    aim()
    f.swing(combo === 2 ? 'hook' : 'jab', seq % 2 ? 'l' : 'r', now, combo as Step)
    h.send({ t: 'windup', kind: f.kind, s: seq })
    whoosh(f.comboStep, f.comboStep === 2 ? (f.side === 'l' ? -0.3 : 0.3) : 0)
  }
  /** 出拳瞄准：和 hitdetect 同一套过滤，取正前方最近的人；只影响拳路落点（Jab/Hook 打头、Cross 打身） */
  function aim() {
    const pos = h.figure.position,
      yaw = h.figure.rotation.y,
      s = Math.sin(yaw),
      c = Math.cos(yaw),
      baseY = pos.y + drop
    let best = Infinity
    f.aim = f.aimX = f.aimY = 0
    for (const p of h.peers()) {
      if (p.foot === false || p.dn || p.bike || !p.gr) continue
      const dx = p.x - pos.x,
        dz = p.z - pos.z,
        fwd = -(dx * s + dz * c),
        right = dx * c - dz * s
      if (fwd < 0.15 || Math.hypot(dx, dz) > config.reachM + 0.15 || Math.abs(right) > 1.2 * fwd || fwd >= best) continue
      best = fwd
      f.aim = fwd
      f.aimX = clamp(right, -0.3, 0.3)
      f.aimY = clamp(p.y - baseY, -0.4, 0.4)
    }
  }
  let press: { x: number; y: number; t: number; id: number } | undefined
  h.canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.pointerType === 'mouse' && free() && !isDutyScopeActive())
      press = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId }
  })
  h.canvas.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 6) press = undefined
  })
  window.addEventListener('pointerup', (e) => {
    if (
      press &&
      e.pointerId === press.id &&
      e.target === h.canvas &&
      e.timeStamp - press.t < 200 &&
      !isDutyScopeActive() &&
      hits('Mouse0', 'punch')
    )
      punch()
    press = undefined
  })
  h.canvas.addEventListener('pointercancel', () => {
    press = undefined
  })
  window.addEventListener('keydown', (e) => {
    if (!e.repeat && !isDutyScopeActive() && hits(e.code, 'punch') && !isGlobalHotkeyBlocked(e.target)) punch()
  })
  function nearest(closerThan = Infinity) {
    let best: Player | undefined,
      limit = config.reviveRangeM
    for (const p of h.peers()) {
      if (!p.dn) continue
      const d = Math.hypot(p.x - h.figure.position.x, p.y - h.figure.position.y, p.z - h.figure.position.z)
      if (d < closerThan && d <= limit) {
        best = p
        limit = d
      }
    }
    return best
  }
  function start(closerThan = Infinity) {
    if (!free() || requested || performance.now() - last < config.punchCooldownMs[f.kind]) return false
    const p = nearest(closerThan)
    if (!p || p.helper || !h.align(p)) return false
    requested = p.id
    h.send({ t: 'rescue-start', id: p.id })
    return true
  }
  function stop() {
    if (requested || f.helping) h.send({ t: 'rescue-stop' })
    requested = ''
  }
  window.addEventListener('pointerdown', unlockAudio, { once: true })
  window.addEventListener('keydown', unlockAudio, { once: true })
  ui.punch.onclick = punch
  ui.revive.onpointerdown = (e) => {
    safeSetPointerCapture(ui.revive, e.pointerId)
    start()
  }
  ui.revive.onlostpointercapture = stop
  window.addEventListener('blur', stop)
  function receive(p: CombatPacket, self: string) {
    selfId = self
    const now = performance.now(),
      own = p.id === self
    if (own) {
      const was = f.down
      f.receive(p, now, true)
      if (p.dmg) {
        pending = false
        stop()
      }
      if (!was && f.down) h.onDown()
    }
    if (p.helper && p.helper === self) {
      f.helping = p.id
      f.assistProgress = p.progress
    } else if (f.helping === p.id) {
      f.helping = ''
      requested = ''
    }
    if (!p.dmg) return
    const peer = h.peers().find((peer) => peer.id === p.id)
    screen.copy(h.figure.position)
    if (!own && peer) screen.set(peer.x, peer.y, peer.z)
    const distance = screen.distanceTo(h.figure.position)
    if (p.contact) {
      screen.x += p.contact[0]
      screen.y += p.contact[1]
      screen.z += p.contact[2]
    } else screen.y += p.zone === 'head' ? 1.62 : 1.18
    // 受击者被推离攻击者：世界方向 -(sin dir, cos dir)，投到屏幕上给特效 / 屏震定向
    const dir = p.dir ?? 0
    ahead.set(screen.x - Math.sin(dir) * 0.35, screen.y, screen.z - Math.cos(dir) * 0.35).project(h.camera)
    screen.project(h.camera)
    const x = ((1 + screen.x) * innerWidth) / 2,
      y = ((1 - screen.y) * innerHeight) / 2
    if (distance < 25)
      impact({
        x,
        y,
        push: [((1 + ahead.x) * innerWidth) / 2 - x, ((1 - ahead.y) * innerHeight) / 2 - y],
        strength: Math.min(1, p.dmg / (config.damage.hook * config.zone.head)),
        kind: p.kind ?? 'jab',
        zone: p.zone ?? 'body',
        heavy: !!p.heavy,
        distance,
        self: own,
        confirm: !own && p.by === self,
        canvas: h.canvas,
        silent: screen.z > 1 || ahead.z > 1,
      })
    if (!own && p.by === self) window.dispatchEvent(new CustomEvent('glol:punch-landed'))
    if (own || p.by === self)
      window.dispatchEvent(
        new CustomEvent('combat:hit', { detail: { dmg: p.dmg, heavy: !!p.heavy, dir: p.dir } }),
      )
  }
  function resetPose() {
    if (posed) {
      h.rig.clearPose()
      h.figure.position.y += drop
      drop = 0
      posed = false
    }
  }
  function tick(moving: boolean) {
    const now = performance.now()
    // 切表情 / 起跳 / 掏烟 / 换道具 / 上车 / 交通倒地等场景下立即收架，绝不盖住 Emote 或其他全身动作
    if ((!h.allowed() || document.body.dataset.tdKnockdown === '1') && f.guardUntil > now) f.guardUntil = now
    const phase = f.phase(now, moving)
    lastPhase = phase
    if (isDutyScopeActive()) pending = false
    if (pending && now - last >= 100) {
      if (free() && !isDutyScopeActive()) {
        pose(h.rig, f, 'strike', f.punched + 120, h.figure.rotation.y)
        posed = true
        const hand =
          h.rig.attachmentAt?.('hand_' + f.side) ??
          h.figure.getObjectByName(f.side === 'l' ? 'ForearmL' : 'ForearmR')
        const hit = contact(hand, h.figure.position, h.peers())
        h.send({
          t: 'punch',
          kind: f.kind,
          zone: 'body',
          s: seq,
          ...hit,
        })
        // 预判打中：出拳方在击打帧顿一下（只冻结姿态时钟）
        if (hit)
          f.hitstop(
            Math.max(now, f.punched + timing.impact),
            f.kind === 'hook' ? (hit.zone === 'head' ? 55 : 42) : 30,
          )
      }
      pending = false
    }
    if (preview) {
      const { spec, t0 } = preview,
        at = spec.loop ? (now - t0) % spec.loop : (spec.at ?? now - t0),
        yaw = h.figure.rotation.y
      if (spec.hit) shown.dir = yaw + Math.PI - ((spec.hit.from ?? 0) * Math.PI) / 180
      const ph = shown.phase(PREVIEW_T0 + at, false)
      drop = pose(h.rig, shown, ph === 'idle' ? 'guard' : ph, PREVIEW_T0 + at, yaw, h.figure)
      h.figure.position.y -= drop
      posed = true
    } else if (phase !== 'idle') {
      drop = pose(h.rig, f, phase, now, h.figure.rotation.y, h.figure)
      h.figure.position.y -= drop
      posed = true
    }
    const p = nearest(),
      prompt =
        f.down || !p || !h.allowed() ? '' : p.helper && p.helper !== selfId ? '正在被救援' : touch ? '按住「扶」救援' : '长按 E 救援'
    if (prompt && p) {
      screen.set(p.x, p.y + 1.6, p.z).project(h.camera)
      ui.tip.style.left = ((1 + screen.x) * innerWidth) / 2 + 'px'
      ui.tip.style.top = ((1 - screen.y) * innerHeight) / 2 + 'px'
    }
    // 架势只是表现层：对外（combat:state / HUD）仍报 idle，保持事件词表不变
    ui.update(f, phase === 'guard' ? 'idle' : phase, now, prompt, f.down ? f.progress : (p?.progress ?? 0))
    ui.punch.hidden ||= !h.allowed() || isDutyScopeActive()
  }
  function hide() {
    stop()
    resetPose()
    ui.root.hidden = true
    pending = false
  }
  /** 预览：给 spec 摆一个独立的假人状态（下一帧生效）；null 退出预览。返回实时更新的 poseDebug。 */
  function showPreview(spec?: PreviewSpec | null) {
    if (!spec) {
      preview = undefined
      return poseDebug
    }
    const T = PREVIEW_T0,
      guard = spec.guard !== false
    Object.assign(shown, new Fighter())
    shown.guardUntil = guard ? Infinity : -Infinity
    if (spec.move) {
      const step: Step = spec.move === 'jab' ? 0 : spec.move === 'cross' ? 1 : 2,
        side = spec.side ?? (step === 1 ? 'r' : 'l'),
        lead = step === 1 ? (side === 'l' ? 'r' : 'l') : side
      shown.lead = shown.leadPrev = lead
      shown.aim = spec.aim ?? 0
      shown.swing(step === 2 ? 'hook' : 'jab', side, T, step)
      shown.leadAt = -Infinity
      if (guard) shown.guardUntil = Infinity
    }
    if (spec.hit) {
      const kind = spec.hit.kind ?? 'jab',
        zone = spec.hit.zone ?? 'head',
        heavy = spec.hit.heavy ?? (kind === 'hook' && zone === 'head')
      const ko = !!spec.hit.ko,
        packet: CombatPacket = {
          id: 'preview',
          hp: ko ? 0 : config.hpMax,
          dn: ko ? 1 : 0,
          remaining: ko ? config.downSeconds * 1000 : 0,
          helper: '',
          progress: 0,
          dmg: config.damage[kind] * config.zone[zone],
          kind,
          zone,
          heavy,
          dir: 0,
        }
      shown.receive(packet, T, true)
      if (guard && !spec.hit.ko) shown.guardUntil = Infinity
    }
    preview = { spec, t0: performance.now() }
    return poseDebug
  }
  return {
    f,
    start,
    stop,
    receive,
    tick,
    hide,
    resetPose,
    get drop() {
      return drop
    },
    preview: showPreview,
    /** 只读快照，便于 devtools / 截图脚本核对（不改任何状态） */
    get debug() {
      const now = performance.now()
      return {
        phase: lastPhase,
        comboStep: f.comboStep,
        lead: f.lead,
        guard: f.guardLevel(now),
        clockLag: now - f.clock(now),
        aim: f.aim,
        preview: preview?.spec ?? null,
        pose: poseDebug,
      }
    },
    reset() {
      hide()
      Object.assign(f, new Fighter())
      requested = ''
      preview = undefined
    },
  }
}
