// IDOK-619 任务一键导航（联机模式）：米粉外卖 / 出租车任务进行中时，导航目标自动跟着当前 step 走。
//
//  - 开关存在 localStorage `glol.missionNav`（默认开），任务 HUD 的「导航」按钮切换它；
//  - 接单 / step 切换（取餐→送达、接客→送客）安静地改目标（不弹「路线已规划」，任务自己会提示 step 文案）；
//  - 任务完成 / 失败 / 放弃 → 结束任务导航；
//  - 玩家在地图上手动「标记导航」时让位给手动路线，手动路线结束（取消、到达、点 ×）后回到任务导航。
//
// 这里不碰 three / DOM，只依赖导航对象的一小块接口，单测直接用假对象跑（scripts/test-mission-nav.mjs）。

import type {NavSetOptions,NavSource,NavTarget} from './nav'

export const MISSION_NAV_KEY = 'glol.missionNav'
export const MISSION_NAV_EVENT = 'glol:mission-nav'
/** 只有这两条任务线有「地点到地点」的导航意义（竞速有自己的赛道，跑腿另说）。 */
export const MISSION_NAV_LINES = ['noodle','taxi'] as const

export function missionNavEnabled():boolean {
  try { return localStorage.getItem(MISSION_NAV_KEY) !== '0' } catch { return true }
}
export function setMissionNavEnabled(on:boolean) {
  try { localStorage.setItem(MISSION_NAV_KEY, on ? '1' : '0') } catch {}
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(MISSION_NAV_EVENT, {detail: {on}}))
}

/** 任务 id 的线别（`taxi-01` → taxi）。 */
export const missionLine = (id:string) => id.split('-')[0]

/**
 * 从 step 文案里拿地点名：「开车到十字街接客」→ 十字街，「送客到象鼻山北门」→ 象鼻山北门，
 * 「在正阳路口老粉摊取餐打包」→ 正阳路口老粉摊，「送达 杉湖北路双塔观景口」→ 杉湖北路双塔观景口。拿不到就「任务地点」。
 */
export function placeFromStep(text:string|undefined):string {
  const t = (text ?? '').trim()
  const rules:RegExp[] = [
    /^开车到(.+?)接客$/,
    /^(?:送客|稳稳送|送|开车|骑车|前往|去)到\s*(.+)$/,
    /^在(.+?)(?:取|接|买|拿)/,
    /^(?:送达|途经|到达|前往|抵达)\s*(.+)$/,
  ]
  for (const re of rules) {
    const m = re.exec(t)
    const name = m?.[1]?.trim()
    if (name) return name
  }
  return '任务地点'
}

export interface MissionNavPort {
  set(target:NavTarget|null, opt?:NavSetOptions):void
  readonly target:NavTarget|null
  readonly source:NavSource
  setMeta?(text:string):void
}
export interface MissionNavView {id:string; step:string; target?:[number,number]; timer?:number}

export function createMissionNav(nav:MissionNavPort, env:{solo():boolean; enabled?():boolean}) {
  const enabled = env.enabled ?? missionNavEnabled
  let want:NavTarget|null = null, line = ''

  const sameTarget = (a:NavTarget|null, b:NavTarget|null) => !!a && !!b && Math.hypot(a.x-b.x, a.z-b.z) < 1
  const manualActive = () => !!nav.target && nav.source === 'map'

  function apply(quiet:boolean) {
    if (want && enabled()) {
      if (manualActive()) return
      if (!(nav.source === 'mission' && sameTarget(nav.target, want))) nav.set(want, {source:'mission', quiet})
    } else if (nav.source === 'mission' && nav.target) nav.set(null)
  }

  return {
    /** 每次任务状态变化调用（onState 'mission'）。 */
    update(m:MissionNavView|null) {
      line = m ? missionLine(m.id) : ''
      const ok = !!m?.target && env.solo() && (MISSION_NAV_LINES as readonly string[]).includes(line)
      const next = ok ? {x:m!.target![0], z:m!.target![1], name:placeFromStep(m!.step)} : null
      if (line === 'taxi' && m?.timer !== undefined) nav.setMeta?.(`限时 ${Math.floor(m.timer/60)}:${String(Math.floor(m.timer%60)).padStart(2,'0')}`)
      else nav.setMeta?.('')
      if (sameTarget(next, want) || (!next && !want)) return
      want = next
      apply(true)
    },
    /** 地图「标记导航 / 取消导航」之后调用；取消时回到任务导航。 */
    mapNav(target:NavTarget|null) { if (!target) apply(true) },
    /** 导航自己结束（点 × / 手动路线到达）时调用。 */
    navEnded(source:NavSource) {
      if (source === 'mission') { if (want && enabled()) setMissionNavEnabled(false) }
      else apply(true)
    },
    /** 任务 HUD 按钮：手动打开时照常弹「路线已规划」。 */
    toggle(on = !enabled()) { setMissionNavEnabled(on); if (on && want && !manualActive()) nav.set(want, {source:'mission', quiet:false}); else apply(true) },
    /** 开关在别处改了（另一个标签页 / 设置）时同步一次。 */
    sync() { apply(true) },
    get target() { return want },
    get available() { return !!want },
  }
}
