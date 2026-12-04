// IDOK-781: timing marks along the "enter the world" path, plus the longest main-thread stall per phase.
// Reported as a Sentry breadcrumb and attached to the WebGL watchdog report. A page iOS kills sends nothing
// itself, so the last mark is also kept in sessionStorage: the next page's `foreground-crash` signal carries it.
//
// Long tasks come from PerformanceObserver('longtask') where supported (Chromium). Safari has no
// longtask entries, so there a 100 ms heartbeat measures how late it fires instead.
import {breadcrumb, captureSignal} from './sentry'
import {record} from './telemetry'

export type EntryStall = {phase: string; at: number; ms: number}
export type EntrySnapshot = {
  mode: string
  /** ms since the trace started, per mark (first occurrence only). */
  marks: Record<string, number>
  phase: string
  elapsed: number
  /** Longest stall per phase. */
  worst: Record<string, number>
  /** The few longest stalls overall, longest first. */
  stalls: EntryStall[]
  source: 'longtask' | 'heartbeat'
}

const STALL_MS = 200
/** Entries with a stall over this are reported as their own Sentry signal. */
const SIGNAL_MS = 2000
const KEEP = 6
const TAIL_MS = 8000

const LAST = 'glol.entryLast'
export type LastEntry = {mode: string; phase: string; ms: number}
let previous: LastEntry | null = null
/** Where the previous page in this tab had got to (only meaningful when the crash guard says it died). */
export function previousEntry(): LastEntry | null { return previous }
function remember(ms: number) {
  try { sessionStorage.setItem(LAST, JSON.stringify({mode, phase, ms})) } catch { /* storage blocked */ }
}

let startedAt = -1
let mode = ''
let phase = 'idle'
let finished = false
const marks = new Map<string, number>()
/** [phase, start, duration] for every stall over STALL_MS. */
let stalls: [string, number, number][] = []
let stop: (() => void) | undefined
let source: EntrySnapshot['source'] = 'heartbeat'

function phaseAt(time: number): string {
  let current = 'start'
  let best = -Infinity
  for (const [name, at] of marks) if (at <= time && at >= best) { best = at; current = name }
  return current
}

function note(start: number, duration: number) {
  if (duration < STALL_MS || startedAt < 0) return
  stalls.push([phaseAt(start - startedAt), Math.round(start - startedAt), Math.round(duration)])
  if (stalls.length > 64) stalls = stalls.sort((a, b) => b[2] - a[2]).slice(0, 32)
}

function observe(): () => void {
  const types = typeof PerformanceObserver !== 'undefined' ? PerformanceObserver.supportedEntryTypes ?? [] : []
  if (types.includes('longtask')) {
    source = 'longtask'
    const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) note(entry.startTime, entry.duration) })
    observer.observe({type: 'longtask'})
    return () => observer.disconnect()
  }
  source = 'heartbeat'
  const period = 100
  let last = performance.now()
  const timer = window.setInterval(() => {
    const now = performance.now()
    // A hidden page throttles timers; that is not a stall.
    if (document.visibilityState === 'visible') note(last + period, now - last - period)
    last = now
  }, period)
  const onVisible = () => { last = performance.now() }
  document.addEventListener('visibilitychange', onVisible)
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
}

/** Starts (or restarts, on a second entry in the same page) the trace. */
export function traceEntry(playMode: string) {
  stop?.()
  if (startedAt < 0) try { previous = JSON.parse(sessionStorage.getItem(LAST) ?? 'null') } catch { previous = null }
  startedAt = performance.now()
  mode = playMode
  phase = 'start'
  finished = false
  marks.clear()
  marks.set('start', 0)
  remember(0)
  stalls = []
  try { stop = observe() } catch { stop = undefined }
  if (typeof performance.mark === 'function') try { performance.mark('glol:entry:start') } catch { /* old Safari */ }
}

/** Marks the start of a phase of the entry. No-op when no entry is being traced. */
export function traceMark(name: string) {
  if (startedAt < 0 || finished || marks.has(name)) return
  const now = performance.now()
  marks.set(name, Math.round(now - startedAt))
  phase = name
  remember(Math.round(now - startedAt))
  if (typeof performance.mark === 'function') try { performance.mark(`glol:entry:${name}`) } catch { /* old Safari */ }
}

export function entrySnapshot(): EntrySnapshot | null {
  if (startedAt < 0) return null
  const worst: Record<string, number> = {}
  for (const [name, , ms] of stalls) worst[name] = Math.max(worst[name] ?? 0, ms)
  return {
    mode,
    marks: Object.fromEntries(marks),
    phase,
    elapsed: Math.round(performance.now() - startedAt),
    worst,
    stalls: [...stalls].sort((a, b) => b[2] - a[2]).slice(0, KEEP).map(([name, at, ms]) => ({phase: name, at, ms})),
    source,
  }
}

/** Called once the player can move: keeps watching a little longer, then reports and stops. */
export function finishEntry() {
  if (startedAt < 0 || finished) return
  traceMark('playable')
  const token = startedAt
  window.setTimeout(() => {
    if (token !== startedAt || finished) return
    traceMark('settled')
    finished = true
    stop?.(); stop = undefined
    const snapshot = entrySnapshot()
    if (!snapshot) return
    breadcrumb('entryTrace', {...snapshot, stalls: snapshot.stalls.map(s => `${s.phase}@${s.at}:${s.ms}`).join(' ')})
    const worst = snapshot.stalls[0]
    // IDOK-846: every entry, stalled or not, so each platform has a denominator (release canary compares builds).
    record('entryStall', {ms: worst?.ms ?? 0, total: snapshot.stalls.reduce((sum, s) => sum + s.ms, 0), phase: worst?.phase ?? 'none'})
    if (worst && worst.ms >= SIGNAL_MS) {
      captureSignal('entry_main_thread_stall', {...snapshot}, {fingerprint: ['entry_main_thread_stall', worst.phase]})
    }
  }, TAIL_MS)
}

declare global {
  interface Window { __entryTrace?: () => EntrySnapshot | null }
}
if (typeof window !== 'undefined') window.__entryTrace = entrySnapshot
