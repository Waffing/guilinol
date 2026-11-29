/**
 * IDOK-691 体力匣：紧贴「青玉气血匣」的跑步三档体力条。
 *
 * 这里只做两件事，零 CSS 导入、零 Three.js，node 可直接单测：
 * 1. `staminaMeterView`：把 `walk:stamina` 的 StaminaSnapshot 映射成要写进 DOM 的字符串；
 * 2. `bindStaminaMeter`：读-比-写，只写变了的那几项（无变化 0 次 DOM 写）。
 *
 * 视觉全部在 combat.css（`.cb-st`），只读这里写的：
 * - `--st`：剩余比例 0..1（三位小数），三枚档格各自算填充；
 * - `aria-valuenow`：剩余秒数向上取整，15..21 / 8..14 / 1..7 / 0 正好对应 满 / 中 / 低档 / 力竭；
 * - `aria-valuetext`：满档 / 中档 / 低档 / 力竭恢复中；
 * - `data-stamina-tier|phase|exhausted|draining|recovering`：样式与测试钩子（布尔值写 "1" / "0"）。
 */
import {STAMINA_MAX_SEC, STAMINA_TIERS, type StaminaPhase, type StaminaSnapshot, type StaminaTier} from '../walk/stamina'

export const WALK_STAMINA_EVENT = 'walk:stamina'

export type StaminaMeterInput = Pick<
  StaminaSnapshot,
  'value' | 'max' | 'ratio' | 'tier' | 'phase' | 'draining' | 'recovering' | 'exhausted'
>

export interface StaminaMeterView {
  /** `--st`：剩余比例 0..1，三位小数（21 s 槽里 0.021 s 一级，远小于一像素）。 */
  readonly fill: string
  readonly max: string
  readonly now: string
  readonly text: string
  readonly tier: string
  readonly phase: StaminaPhase
  readonly exhausted: '0' | '1'
  readonly draining: '0' | '1'
  readonly recovering: '0' | '1'
}

type AttrKey = Exclude<keyof StaminaMeterView, 'fill'>

/** 视图字段 → DOM 属性，HTML 初值与热路径写入共用这一张表，两边不会走样。 */
const ATTRS: ReadonlyArray<readonly [AttrKey, string]> = [
  ['max', 'aria-valuemax'],
  ['now', 'aria-valuenow'],
  ['text', 'aria-valuetext'],
  ['tier', 'data-stamina-tier'],
  ['phase', 'data-stamina-phase'],
  ['exhausted', 'data-stamina-exhausted'],
  ['draining', 'data-stamina-draining'],
  ['recovering', 'data-stamina-recovering'],
]

const TIER_TEXT = ['力竭恢复中', '低档', '中档', '满档'] as const
const PHASES: ReadonlySet<string> = new Set<StaminaPhase>(['full', 'draining', 'delay', 'recovering', 'exhausted'])

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
const flag = (on: boolean): '0' | '1' => (on ? '1' : '0')

/** 读屏文字：力竭锁止（含 tier 0）统一读「力竭恢复中」，否则按档。 */
export function staminaValueText(tier: StaminaTier, exhausted: boolean): string {
  return exhausted ? TIER_TEXT[0] : (TIER_TEXT[tier] ?? TIER_TEXT[0])
}

export function staminaMeterView(s: StaminaMeterInput): StaminaMeterView {
  const max = Number.isFinite(s.max) && s.max > 0 ? s.max : STAMINA_MAX_SEC
  const value = clamp(Number.isFinite(s.value) ? s.value : max, 0, max)
  const ratio = clamp(Number.isFinite(s.ratio) ? s.ratio : value / max, 0, 1)
  const tier: StaminaTier = s.tier === 0 || s.tier === 1 || s.tier === 2 || s.tier === 3 ? s.tier : 0
  const exhausted = Boolean(s.exhausted)
  return {
    fill: String(Math.round(ratio * 1000) / 1000),
    max: String(max),
    now: String(Math.ceil(value)),
    text: staminaValueText(tier, exhausted),
    tier: String(exhausted ? 0 : tier),
    phase: PHASES.has(s.phase) ? s.phase : exhausted ? 'exhausted' : 'recovering',
    exhausted: flag(exhausted),
    draining: flag(Boolean(s.draining)),
    recovering: flag(Boolean(s.recovering)),
  }
}

/** 满体力：HTML 初值与绑定缓存的起点，`walk:stamina` 首帧若仍是满体力则 0 次写。 */
export const STAMINA_METER_FULL: StaminaMeterView = staminaMeterView({
  value: STAMINA_MAX_SEC,
  max: STAMINA_MAX_SEC,
  ratio: 1,
  tier: 3,
  phase: 'full',
  draining: false,
  recovering: false,
  exhausted: false,
})

/** 体力匣标记：一个 meter + 三枚空档格，不放任何可见文字。`--st` 初值由 CSS 给（1）。 */
export function staminaMeterHtml(view: StaminaMeterView = STAMINA_METER_FULL): string {
  const attrs = ATTRS.map(([key, attr]) => ` ${attr}="${view[key]}"`).join('')
  return (
    `<div class="cb-st" role="meter" aria-label="体力" aria-valuemin="0"${attrs}>` +
    '<i class="cb-st-cell"></i>'.repeat(STAMINA_TIERS) +
    '</div>'
  )
}

export interface StaminaMeterTarget {
  setAttribute(name: string, value: string): void
  readonly style: {setProperty(name: string, value: string): void}
}

export interface StaminaMeterBinding {
  /** 应用一帧快照，返回本次 DOM 写入次数（无变化 = 0）。 */
  apply(s: StaminaMeterInput): number
  readonly view: StaminaMeterView
}

/** `initial` 必须与元素当前标记一致；默认配合 `staminaMeterHtml()` 的满体力初值。 */
export function bindStaminaMeter(
  el: StaminaMeterTarget,
  initial: StaminaMeterView = STAMINA_METER_FULL,
): StaminaMeterBinding {
  let last = initial
  return {
    apply(s) {
      const next = staminaMeterView(s)
      let writes = 0
      if (next.fill !== last.fill) {
        el.style.setProperty('--st', next.fill)
        writes++
      }
      for (const [key, attr] of ATTRS) {
        if (next[key] !== last[key]) {
          el.setAttribute(attr, next[key])
          writes++
        }
      }
      last = next
      return writes
    },
    get view() {
      return last
    },
  }
}

/** 订阅 `walk:stamina`（walk/index.ts 在 enter / resetWalk / 每帧变化 / ?verify setValue 时派发）。 */
export function mountStaminaMeter(
  el: StaminaMeterTarget,
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
): StaminaMeterBinding & {dispose(): void} {
  const meter = bindStaminaMeter(el)
  const onStamina = (event: Event) => {
    const detail = (event as CustomEvent<StaminaSnapshot | undefined>).detail
    if (detail) meter.apply(detail)
  }
  target.addEventListener(WALK_STAMINA_EVENT, onStamina)
  return {
    apply: meter.apply,
    get view() {
      return meter.view
    },
    dispose: () => target.removeEventListener(WALK_STAMINA_EVENT, onStamina),
  }
}
