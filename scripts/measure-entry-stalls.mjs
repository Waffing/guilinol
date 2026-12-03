// IDOK-781: main-thread stalls and peak memory while entering the world (单人模式).
// usage: node scripts/measure-entry-stalls.mjs [cpuThrottle=6] [label=entry] [url-suffix=?verify&play=solo]
//   PROFILE=1 adds a CPU profile and prints the hot call paths of the longest tasks (do not compare those timings).
// Needs a built dist. Works on builds without entry-trace.ts too, so two commits can be compared.
// - Tasks: PerformanceObserver('longtask'), split at the page's own `playable` loading step.
// - Memory: every 250 ms, PSS from /proc (Linux) of this browser's renderer and GPU processes. Under SwiftShader the
//   GPU process holds textures and buffers in RAM. Peaks are reported up to `playable` and for the 20 s after it.
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {preview} from 'vite'
import {chromium} from 'playwright'

const [rate = '6', label = 'entry', suffix = '?verify&play=solo'] = process.argv.slice(2)
const profiling = process.env.PROFILE === '1'
mkdirSync('captures/entry-stalls', {recursive: true})
const server = await preview({root: 'web', configFile: 'web/vite.config.ts', logLevel: 'error', preview: {host: '127.0.0.1', port: 0}})
const port = server.httpServer.address().port
const browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']})

/** PSS in MB of all descendants of this process whose command line has --type=<type>. */
function pss(type) {
  const parents = new Map()
  for (const pid of readdirSync('/proc')) if (/^\d+$/.test(pid)) try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    parents.set(Number(pid), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
  } catch {}
  let total = 0
  for (const pid of parents.keys()) {
    let up = pid
    while (up && up !== process.pid) up = parents.get(up)
    if (!up) continue
    try {
      if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`--type=${type}`)) continue
      total += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]) / 1024
    } catch {}
  }
  return total
}

let sampler
try {
  const context = await browser.newContext({viewport: {width: 844, height: 390}, deviceScaleFactor: 1, hasTouch: true})
  await context.addInitScript(() => {
    try { sessionStorage.setItem('glol.portraitOk', '1') } catch {}
    window.__tasks = []; window.__lost = 0
    new PerformanceObserver(list => { for (const e of list.getEntries()) window.__tasks.push([Math.round(e.startTime), Math.round(e.duration)]) }).observe({type: 'longtask', buffered: true})
    addEventListener('webglcontextlost', () => window.__lost++, true)
    addEventListener('glol:loading-step', event => { if (event.detail.step === 'playable') window.__playable = performance.now() })
  })
  const page = await context.newPage()
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', {rate: Number(rate)})
  const memory = []
  let after = false
  sampler = setInterval(() => memory.push([after, pss('renderer'), pss('gpu-process')]), 250)
  if (profiling) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', {interval: 1000}) }
  await page.goto(`http://127.0.0.1:${port}/${suffix}`, {waitUntil: 'commit'})
  if (profiling) await cdp.send('Profiler.start')
  const anchor = profiling ? await page.evaluate(() => performance.now()) : 0
  await page.waitForFunction(() => window.__playable, null, {timeout: 480000, polling: 250})
  after = true
  await page.waitForTimeout(20000)
  clearInterval(sampler)
  const {tasks, playable, lost, trace} = await page.evaluate(() => ({tasks: window.__tasks, playable: Math.round(window.__playable), lost: window.__lost, trace: window.__entryTrace?.() ?? null}))
  const profile = profiling ? (await cdp.send('Profiler.stop')).profile : null
  const longest = list => Math.max(0, ...list.map(task => task[1]))
  const before = tasks.filter(task => task[0] < playable), later = tasks.filter(task => task[0] >= playable && task[0] < playable + 20000)
  const peak = flag => {
    const rows = memory.filter(row => row[0] === flag)
    return {renderer: Math.round(Math.max(0, ...rows.map(r => r[1]))), gpu: Math.round(Math.max(0, ...rows.map(r => r[2]))), total: Math.round(Math.max(0, ...rows.map(r => r[1] + r[2])))}
  }
  const out = {
    label, rate: Number(rate), playable, lost,
    entry: {longest: longest(before), over1s: before.filter(task => task[1] >= 1000).length, blocked: before.reduce((sum, task) => sum + Math.max(0, task[1] - 50), 0)},
    after20s: {longest: longest(later), over1s: later.filter(task => task[1] >= 1000).length},
    peakMB: {entry: peak(false), after20s: peak(true)},
    top: [...tasks].sort((a, b) => b[1] - a[1]).slice(0, 10), trace, errors,
  }
  if (profile) {
    const nodes = new Map(profile.nodes.map(node => [node.id, node])), parent = new Map()
    for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
    let time = 0
    const samples = profile.samples.map((id, i) => [anchor + (time += profile.timeDeltas[i]) / 1000, id, profile.timeDeltas[i] / 1000])
    out.hot = out.top.slice(0, 6).map(([start, duration]) => {
      const totals = new Map()
      for (const [at, id, ms] of samples) {
        if (at < start || at > start + duration) continue
        const path = []
        for (let cur = id; cur; cur = parent.get(cur)) { const f = nodes.get(cur).callFrame; if (f.functionName && !f.functionName.startsWith('(')) path.unshift(f.functionName) }
        for (let depth = 1; depth <= Math.min(path.length, 12); depth++) { const key = path.slice(0, depth).join(' > '); totals.set(key, (totals.get(key) ?? 0) + ms) }
      }
      return {start, duration, paths: [...totals].filter(([, ms]) => ms > duration * .06).map(([key, ms]) => `${String(Math.round(ms)).padStart(6)} ${'  '.repeat(key.split(' > ').length - 1)}${key.split(' > ').at(-1)}`)}
    })
  }
  writeFileSync(`captures/entry-stalls/${label}.json`, JSON.stringify(out, null, 1))
  const {trace: _trace, hot, ...summary} = out
  console.log(JSON.stringify(summary))
  for (const row of hot ?? []) console.log(`== ${row.start} +${row.duration}\n${row.paths.join('\n')}`)
} finally {
  clearInterval(sampler)
  await browser.close()
  await server.close()
}
