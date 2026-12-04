// Prepare a copy of the same build to serve on localhost on a physical phone.
import assert from 'node:assert/strict'
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {join, resolve, sep} from 'node:path'
import {glHookScript} from '../gl-perf.mjs'
import {routes, seedRandom, placeWalker, settle, snapshot, measure} from './routes.mjs'

const [dist, destination] = process.argv.slice(2)
assert(dist && destination, 'Usage: node scripts/perf-gate/device.mjs DIST NEW_DIRECTORY')
assert(!resolve(destination).startsWith(resolve(dist) + sep), 'Choose a directory outside DIST')
await mkdir(destination)
await cp(dist, destination, {recursive: true, dereference: true})
const index = join(destination, 'index.html')
const html = await readFile(index, 'utf8')
assert(html.includes('<head>'), 'Missing game HTML head')
await writeFile(index, html.replace('<head>', '<head><script src="/route-device.js"></script>'))
const {sha} = JSON.parse(await readFile(join(dist, 'version.json')))

// All dependencies below are also used by the Metal sampler. The phone drives its own
// animation frames, including Safari where CDP heap collection is unavailable.
async function runOnDevice(routes, sha) {
  const index = Number(new URLSearchParams(location.search).get('route'))
  const route = routes[index]
  const storageKey = 'route-perf-' + sha
  const navigate = i => location.assign('/?verify&perfSeed=926&flow=0&time=17&' + routes[i].query + '&route=' + i)
  if (!new URLSearchParams(location.search).has('route')) {
    sessionStorage.removeItem(storageKey)
    navigate(0)
    return
  }
  async function wait(test) {
    const start = performance.now()
    while (!test()) {
      if (performance.now() - start > 150000) throw Error('Scene readiness timeout: ' + route.id)
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  await wait(() => window.viewer?.stats.firstMs && (route.id === 'fly' || window.viewer.walk?.active))
  if (route.id !== 'fly') {
    await settle({ground:true, spawn:true})
    await placeWalker(route)
  }
  await wait(() => !document.querySelector('.ld-veil.in') && window.viewer.stats.loaded > 0)
  if (route.id === 'drive') {
    for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, {code: 'KeyF', key: 'f'}))
    await wait(() => window.viewer.walk.vehicle === 'car' && window.viewer.trafficProbe?.loads?.length)
  }
  await settle({ground: route.id !== 'fly'})
  const result = await measure({id: route.id, durationMs: 30000})
  if (result.distance <= 1 || result.calls <= 0) throw Error('Route did not move or draw: ' + route.id)
  result.heap = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null
  const report = JSON.parse(sessionStorage.getItem(storageKey) || '{}')
  report[route.id] = result
  sessionStorage.setItem(storageKey, JSON.stringify(report))
  if (index + 1 < routes.length) return navigate(index + 1)
  const data = {sha, date: new Date().toISOString(), browser: navigator.userAgent,
    viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, seed: 926, durationMs: 30000, routes: report}
  const link = document.createElement('a')
  link.textContent = '保存三条路线的真机测量结果'
  link.download = 'route-perf-' + data.date.slice(0,10) + '.json'
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}))
  document.body.replaceChildren(link)
  link.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:white;color:black;padding:2em'
}
const script = [glHookScript, seedRandom, placeWalker, settle, snapshot, measure, runOnDevice].join('\n')
await writeFile(join(destination, 'route-device.js'), script + '\nwindow.routeSnapshot = snapshot; glHookScript(); seedRandom(926);\n' +
  'window.addEventListener("load", () => runOnDevice(' + JSON.stringify(routes) + ',' + JSON.stringify(sha) +
  ').catch(error => {document.body.innerText = String(error)}))')
