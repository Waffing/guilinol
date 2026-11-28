import { look } from './look'
import type { Kind } from './net'
import type { Step, Zone } from './state'

// —— 音频：全部程序化生成（离线可用），噪声缓冲在解锁时生成一次并复用 ——
let audio: AudioContext | undefined
let noise: AudioBuffer | undefined
const voices = new Float64Array(8).fill(-1)
let voiceAt = 0
export function unlockAudio() {
  try {
    audio ??= new AudioContext()
    void audio.resume().catch(() => {})
    if (!noise && typeof audio.createBuffer === 'function') {
      const rate = audio.sampleRate || 44100,
        n = Math.floor(rate * 0.6),
        buffer = audio.createBuffer(1, n, rate),
        data = buffer.getChannelData(0)
      let seed = 0x2f6b1
      for (let i = 0; i < n; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        data[i] = seed / 0x3fffffff - 1
      }
      noise = buffer
    }
  } catch {
    // 没有 WebAudio 就静音，画面照常
  }
}
/** 发声限流：任意 120 ms 内最多 6 个声部 */
function voice(at: number) {
  let busy = 0
  for (let i = 0; i < voices.length; i++) if (at - voices[i] < 0.12) busy++
  if (busy >= 6) return false
  voiceAt = (voiceAt + 1) % voices.length
  voices[voiceAt] = at
  return true
}
function ready() {
  return audio && audio.state === 'running' && noise ? audio : undefined
}
const attenuate = (distance: number) => 1 / (1 + 0.35 * Math.max(0, distance))
/** 挥拳破风：带通扫频噪声，三种拳的长短 / 音高 / 力度各不相同；摆拳带一点声像横移 */
export function whoosh(step: Step, pan = 0, distance = 0) {
  const ctx = ready()
  if (!ctx) return
  try {
    const at = ctx.currentTime + (step === 0 ? 0.06 : step === 1 ? 0.075 : 0.08)
    if (!voice(at)) return
    const dur = step === 0 ? 0.09 : step === 1 ? 0.12 : 0.18,
      f0 = step === 0 ? 1800 : step === 1 ? 1400 : 900,
      f1 = step === 0 ? 900 : step === 1 ? 600 : 350,
      peak = (step === 0 ? 0.06 : step === 1 ? 0.075 : 0.08) * attenuate(distance)
    const src = ctx.createBufferSource(),
      band = ctx.createBiquadFilter(),
      gain = ctx.createGain()
    src.buffer = noise!
    band.type = 'bandpass'
    band.Q.value = 1.4
    band.frequency.setValueAtTime(f0, at)
    band.frequency.exponentialRampToValueAtTime(f1, at + dur)
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(peak, at + dur * 0.35)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
    src.connect(band).connect(gain)
    if (pan && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner()
      panner.pan.setValueAtTime(pan, at)
      panner.pan.linearRampToValueAtTime(0, at + dur)
      gain.connect(panner).connect(ctx.destination)
    } else gain.connect(ctx.destination)
    src.start(at, Math.random() * 0.4)
    src.stop(at + dur + 0.02)
  } catch {}
}
/** 打击声：低频闷响 + 瞬态拍击噪声；打头再加一道亮尾音 */
function hitSound(heavy: boolean, head: boolean, self: boolean, strength: number, distance: number) {
  const ctx = ready()
  if (!ctx) return
  try {
    const at = ctx.currentTime
    if (!voice(at)) return
    const att = attenuate(distance) * (0.75 + 0.25 * strength),
      dur = heavy ? 0.16 : 0.12
    const osc = ctx.createOscillator(),
      body = ctx.createGain()
    osc.type = heavy ? 'triangle' : 'sine'
    osc.frequency.setValueAtTime((heavy ? 110 : 140) * (self ? 0.8 : 1), at)
    osc.frequency.exponentialRampToValueAtTime(heavy ? 40 : 48, at + dur)
    body.gain.setValueAtTime((heavy ? 0.3 : 0.22) * att, at)
    body.gain.exponentialRampToValueAtTime(0.001, at + dur + 0.02)
    osc.connect(body).connect(ctx.destination)
    osc.start(at)
    osc.stop(at + dur + 0.04)
    const slap = ctx.createBufferSource(),
      hp = ctx.createBiquadFilter(),
      sg = ctx.createGain()
    slap.buffer = noise!
    hp.type = 'highpass'
    hp.frequency.value = head ? 2200 : 1500
    sg.gain.setValueAtTime(0.14 * att, at)
    sg.gain.exponentialRampToValueAtTime(0.001, at + 0.04)
    slap.connect(hp).connect(sg).connect(ctx.destination)
    slap.start(at, Math.random() * 0.4)
    slap.stop(at + 0.05)
    if (head) {
      const tick = ctx.createOscillator(),
        tg = ctx.createGain()
      tick.type = 'triangle'
      tick.frequency.setValueAtTime(1250, at)
      tick.frequency.exponentialRampToValueAtTime(900, at + 0.07)
      tg.gain.setValueAtTime(0.05 * att * (heavy ? 1.3 : 1), at)
      tg.gain.exponentialRampToValueAtTime(0.001, at + 0.07)
      tick.connect(tg).connect(ctx.destination)
      tick.start(at)
      tick.stop(at + 0.08)
    }
  } catch {}
}

// —— 画面：漫画爆星 / 气浪弧 / 速度线，统一放进一个懒创建的 .cb-fx 层 ——
let layer: HTMLElement | undefined
let active = 0
let motionQuery: MediaQueryList | undefined
const calm = () => {
  if (typeof matchMedia !== 'function') return false
  motionQuery ??= matchMedia('(prefers-reduced-motion: reduce)')
  return motionQuery.matches
}
const starShape = (() => {
  const r = [50, 17, 38, 19, 47, 17, 41, 18, 50, 17, 36, 19, 45, 17, 40, 18]
  const pts = r.map((radius, i) => {
    const a = (i / r.length) * Math.PI * 2 - Math.PI / 2
    return `${(50 + radius * Math.cos(a)).toFixed(1)}% ${(50 + radius * Math.sin(a)).toFixed(1)}%`
  })
  return `polygon(${pts.join(',')})`
})()
const sparkShape = 'polygon(50% 0,61% 39%,100% 50%,61% 61%,50% 100%,39% 61%,0 50%,39% 39%)'
/** 漫画锥形速度线：外端宽锐、内端收尖，告别等宽火柴棍 */
const streakShape = 'polygon(0 50%, 92% 0, 100% 50%, 92% 100%)'
function piece(css: string, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  if (!layer) return
  const node = document.createElement('i')
  node.style.cssText = css
  layer.append(node)
  if (typeof node.animate !== 'function') {
    node.remove()
    return
  }
  active++
  node.animate(frames, { fill: 'backwards', ...opts }).onfinish = () => {
    node.remove()
    active--
  }
}
const box = (x: number, y: number, w: number, h = w) =>
  `left:${(x - w / 2).toFixed(1)}px;top:${(y - h / 2).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;`

export interface Impact {
  x: number
  y: number
  /** 屏幕上的受力方向（受击者被推开的方向，可不归一） */
  push: [number, number]
  strength: number
  kind: Kind
  zone: Zone
  heavy: boolean
  distance: number
  /** 自己挨打 */
  self: boolean
  /** 自己打中别人 */
  confirm: boolean
  canvas: HTMLElement
  /** 只播声音 / 屏震（击中点不在画面里） */
  silent?: boolean
}
export function impact(o: Impact) {
  const heavy = o.heavy,
    head = o.zone === 'head',
    still = calm(),
    near = Math.min(1.15, Math.max(0.55, 4 / (o.distance + 2))),
    s = look.radius * (0.6 + o.strength) * near * (heavy ? 1.25 : 1),
    T = look.duration * (heavy ? 1.55 : o.kind === 'hook' ? 1.25 : 1),
    len = Math.hypot(o.push[0], o.push[1]),
    px = len > 1e-3 ? o.push[0] / len : 0,
    py = len > 1e-3 ? o.push[1] / len : -1,
    deg = (Math.atan2(py, px) * 180) / Math.PI,
    { x, y } = o
  if (!o.silent && !layer && typeof document !== 'undefined') {
    layer = document.createElement('div')
    layer.className = 'cb-fx'
    document.body.append(layer)
  }
  const room = layer && !o.silent ? look.cap - active : 0
  if (room > 0) {
    const main = head ? look.gold : look.paper,
      soft = head ? look.goldSoft : look.paperSoft,
      spin = Math.random() * 40 - 20
    // 紧实亮核闪点（克制小径向核，不再大面积雾晕糊住人物脸部）
    piece(
      box(x, y, s * 0.78) + `border-radius:50%;background:radial-gradient(circle,${look.paper} 0,${soft} 50%,transparent 75%)`,
      still
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { transform: 'scale(.45)', opacity: 0.96 },
            { transform: 'scale(1.05)', opacity: 0 },
          ],
      { duration: T * 0.45, easing: 'ease-out' },
    )
    // 漫画墨青描边底层爆星：确保纯白衣 / 蓝天 / 暗树荫背景下全锐利可读，且尺度克制不遮满全身
    if (room > 2)
      piece(
        box(x, y, s * (heavy ? 1.52 : head ? 1.38 : 1.18)) + `clip-path:${starShape};background:${look.ink}`,
        still
          ? [{ opacity: 0.92 }, { opacity: 0 }]
          : [
              { transform: `rotate(${spin + (heavy ? 22 : 0)}deg) scale(.42)`, opacity: 0.94 },
              { transform: `rotate(${spin + (heavy ? 28 : 8)}deg) scale(1.04)`, opacity: 0.9, offset: 0.34 },
              { transform: `rotate(${spin + (heavy ? 32 : 12)}deg) scale(1.1)`, opacity: 0 },
            ],
        { duration: T * (heavy ? 0.88 : 0.8), easing: 'cubic-bezier(.18,.92,.28,1)' },
      )
    // 爆星：打头暖金，打身纸白；重击叠一层克制朱砂外星
    if (heavy && room > 3)
      piece(
        box(x, y, s * 1.38) + `clip-path:${starShape};background:${look.cinnabar}`,
        still
          ? [{ opacity: 0.95 }, { opacity: 0 }]
          : [
              { transform: `rotate(${spin + 22}deg) scale(.4)`, opacity: 1 },
              { transform: `rotate(${spin + 28}deg) scale(1)`, opacity: 0.96, offset: 0.36 },
              { transform: `rotate(${spin + 32}deg) scale(1.06)`, opacity: 0 },
            ],
        { duration: T * 0.85, delay: 8, easing: 'cubic-bezier(.18,.92,.28,1)' },
      )
    piece(
      box(x, y, s * (head ? 1.18 : 1.0)) + `clip-path:${starShape};background:${main}`,
      still
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { transform: `rotate(${spin}deg) scale(.42)`, opacity: 1 },
            { transform: `rotate(${spin + 8}deg) scale(1)`, opacity: 1, offset: 0.32 },
            { transform: `rotate(${spin + 12}deg) scale(1.06)`, opacity: 0 },
          ],
      { duration: T * 0.78, easing: 'cubic-bezier(.18,.92,.28,1)' },
    )
    if (!still) {
      let budget = room - 4
      // 冲击环（重击追一圈朱砂；半缺口笔锋弧而非死板正圆）
      const rings = heavy ? 2 : 1
      for (let i = 0; i < rings && budget > 0; i++, budget--)
        piece(
          box(x, y, s * 1.05) +
            `border-radius:50%;border:${heavy ? 2.8 : 2}px solid transparent;` +
            `border-top-color:${i ? look.cinnabar : look.ring};border-right-color:${i ? look.cinnabar : look.ring};` +
            `filter:drop-shadow(0 0 1.8px ${look.ink})`,
          [
            { transform: `rotate(${deg + i * 135}deg) scale(.38)`, opacity: 0.96 },
            { transform: `rotate(${deg + i * 135 + 22}deg) scale(${1.52 + i * 0.4})`, opacity: 0 },
          ],
          { duration: T * 0.95, delay: i * 50, easing: 'cubic-bezier(.2,.8,.2,1)' },
        )
      // 气浪弧：沿受力方向推出去的笔锋月牙弧（墨影衬底，白衣前同样清晰）
      const arcs = head ? 1 : 2
      for (let i = 0; i < arcs && budget > 0; i++, budget--) {
        const d = s * (1.28 + i * 0.34)
        piece(
          box(x, y, d) +
            `border-radius:50%;border:${4.2 - i * 1}px solid transparent;border-top-color:${i === 0 && !head ? look.gold : look.paper};` +
            `filter:drop-shadow(0 0 2px ${look.ink})`,
          [
            { transform: `translate(0,0) rotate(${deg + 90}deg) scale(.55)`, opacity: 0.98 },
            {
              transform: `translate(${(px * s * 0.95).toFixed(1)}px,${(py * s * 0.95).toFixed(1)}px) rotate(${deg + 90}deg) scale(1.22)`,
              opacity: 0,
            },
          ],
          { duration: T * (0.85 + i * 0.18), delay: i * 35, easing: 'ease-out' },
        )
      }
      // 锥形漫画速度线：尖锐收锋放射甩出（有粗细变化，告别等宽火柴棍）
      const lines = look.lines + (heavy ? 3 : 0)
      for (let i = 0; i < lines && budget > 0; i++, budget--) {
        const along = i < lines * 0.65,
          a = along ? deg + (Math.random() * 2 - 1) * 52 : (i / lines) * 360 + Math.random() * 28,
          w = s * (0.42 + Math.random() * 0.38) * (along ? 1.15 : 0.85),
          h = 3.5 + (i % 3) * 1.4,
          reach = s * (0.88 + Math.random() * 0.48)
        piece(
          `left:${x.toFixed(1)}px;top:${(y - h / 2).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;` +
            `clip-path:${streakShape};background:${i % 2 === 0 && head ? look.gold : look.paper};` +
            `filter:drop-shadow(0 0 1.4px ${look.ink});transform-origin:0 50%`,
          [
            { transform: `rotate(${a}deg) translateX(${(s * 0.22).toFixed(1)}px) scaleX(1)`, opacity: 0.98 },
            { transform: `rotate(${a}deg) translateX(${reach.toFixed(1)}px) scaleX(.32)`, opacity: 0 },
          ],
          { duration: T * (0.72 + Math.random() * 0.32), easing: 'ease-out' },
        )
      }
      // 重击：喜剧感四芒金星（墨边衬底）+ 轻快纸色小气团
      if (heavy) {
        for (let i = 0; i < 4 && budget > 0; i++, budget--) {
          const a = ((deg + (i - 1.5) * 42) * Math.PI) / 180,
            r = s * (0.95 + (i % 2) * 0.26),
            d = 11 + (i % 2) * 4
          piece(
            box(x, y, d) + `clip-path:${sparkShape};background:${look.gold};filter:drop-shadow(0 0 1.6px ${look.ink})`,
            [
              { transform: 'translate(0,0) scale(.5)', opacity: 1 },
              {
                transform: `translate(${(Math.cos(a) * r).toFixed(1)}px,${(Math.sin(a) * r).toFixed(1)}px) scale(1.05) rotate(45deg)`,
                opacity: 0,
              },
            ],
            { duration: T * 1.05, delay: 16 * i, easing: 'cubic-bezier(.1,.7,.3,1)' },
          )
        }
      }
    }
  }
  // 屏震：自己挨打沿受力方向推一下再回弹；自己打中只给很轻的确认震
  const amp = still ? 0 : o.self ? look.shake * o.strength * (heavy ? 1.3 : 1) : o.confirm ? look.confirmShake : 0
  if (amp > 0.1 && typeof o.canvas.animate === 'function')
    o.canvas.animate(
      [
        { translate: '0 0' },
        { translate: `${(px * amp).toFixed(2)}px ${(py * amp).toFixed(2)}px` },
        { translate: `${(-px * amp * 0.4).toFixed(2)}px ${(-py * amp * 0.4).toFixed(2)}px` },
        { translate: '0 0' },
      ],
      { duration: heavy ? 220 : 160, easing: 'ease-out' },
    )
  hitSound(heavy, head, o.self, o.strength, o.distance)
}
