import {record} from './telemetry'

/** 进城加载的四个真实阶段（IDOK-495）。资源层只往这里报真实事件：
 *  - `phaseProgress()` 报某段的 done / total，驱动进城卡的墨线与四枚节点；
 *  - `phaseStep()` 报阶段完成的那一刻，写 funnel 埋点（每个页面会话每步只报一次），并点亮对应节点。
 *  fullLoader 只是订阅者，不自己估算进度；没有订阅者时（进城卡已收起）事件照发，埋点照写。 */
export type LoadPhase = 'manifest' | 'landmark' | 'chunk' | 'playable'
export type LoadStep = 'manifestReady' | 'landmarkReady' | 'firstChunk' | 'playable'
export type PhaseProgress = {phase: LoadPhase; done: number; total: number; detail?: string}
export type StepEvent = {step: LoadStep; phase: LoadPhase; ms: number}

/** 顺序即进城卡上四枚节点的顺序。weight 决定墨线总进度里各段的份额。 */
export const LOAD_PHASES: readonly {id: LoadPhase; label: string; tag: string; weight: number}[] = [
  {id: 'manifest', label: '读取世界清单', tag: '清单', weight: 30},
  {id: 'landmark', label: '载入周边地标', tag: '地标', weight: 25},
  {id: 'chunk', label: '载入首个街区', tag: '首瓦片', weight: 35},
  {id: 'playable', label: '即将进入桂林', tag: '可操作', weight: 10},
]

/** 「清单」一段由三份真实字节拼成，按下载先后各占一截：引擎脚本 → opening.bin → manifest.json。
 *  没有 opening.bin 时 manifest.json 独占引擎之后的全部。 */
export const ENGINE_SHARE = .35
export const OPENING_SHARE = .35

const PHASE_OF: Record<LoadStep, LoadPhase> = {manifestReady: 'manifest', landmarkReady: 'landmark', firstChunk: 'chunk', playable: 'playable'}
const PHASE_EVENT = 'glol:loading-phase'
const STEP_EVENT = 'glol:loading-step'
const reported = new Map<LoadStep, number>()
const emit = <T>(type: string, detail: T) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<T>(type, {detail}))
}

export function phaseProgress(phase: LoadPhase, done: number, total: number, detail?: string) {
  emit<PhaseProgress>(PHASE_EVENT, {phase, done, total, detail})
}

/** 记录阶段完成。`ms` 是该事件真实发生时的 performance.now()（不是调用这里的时刻）。重复调用返回 false。 */
export function phaseStep(step: LoadStep, at = performance.now()): boolean {
  if (reported.has(step)) return false
  const ms = Math.round(at)
  reported.set(step, ms)
  // playable 沿用既有的 playable 事件（后台 playable.p50 / p95 与漏斗都读它），其余三步走 funnel。
  if (step === 'playable') record('playable', {ms})
  else record('funnel', {step, ms})
  emit<StepEvent>(STEP_EVENT, {step, phase: PHASE_OF[step], ms})
  return true
}

export function stepReported(step: LoadStep): boolean {
  return reported.has(step)
}

export function onPhaseProgress(listener: (event: PhaseProgress) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<PhaseProgress>).detail)
  window.addEventListener(PHASE_EVENT, handler)
  return () => window.removeEventListener(PHASE_EVENT, handler)
}

/** 订阅阶段完成；订阅时已经完成的阶段会立刻补发一次，进城卡晚建也不会漏点亮。 */
export function onPhaseStep(listener: (event: StepEvent) => void): () => void {
  for (const [step, ms] of reported) listener({step, phase: PHASE_OF[step], ms})
  const handler = (event: Event) => listener((event as CustomEvent<StepEvent>).detail)
  window.addEventListener(STEP_EVENT, handler)
  return () => window.removeEventListener(STEP_EVENT, handler)
}
