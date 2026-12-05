export const routes = [
  {id: 'walk', query: 'solo=1', x: -850, z: -130, heading: .66},
  {id: 'drive', query: 'solo=1&traffic=1', x: -432.7, z: -59, heading: 1.256},
  {id: 'fly', query: 'cam=overview'},
].map(route => {
  if (route.id === 'fly') return route
  const door = route.id === 'drive' ? 1.38 : 0
  const x = route.x - door * Math.cos(route.heading)
  const z = route.z + door * Math.sin(route.heading)
  return {...route, spawn: {x,z}, query: route.query + '&perfStart=' + [x,z,route.heading].join(',')}
})

export function seedRandom(seed) {
  // The offline bus fleet uses epoch time even when sky time is pinned.
  const epoch = Date.UTC(2026, 11, 4, 9)
  const start = performance.now()
  Date.now = () => Math.floor(epoch + performance.now() - start)
  window.addEventListener('glol:loading-step', event => {
    if (event.detail.step === 'playable') window.routePlayableMs = event.detail.ms
  })
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

export async function placeWalker(route) {
  const {walkTo} = window.viewer
  const {x,z} = route.spawn
  if (!await walkTo(x, z, route.heading, 'perf-route')) throw Error('Could not place walker')
}

export function snapshot() {
  const {stream, trafficProbe} = window.viewer
  let visibleMeshes = 0
  stream.scene.traverseVisible(object => { if (object.isMesh) visibleMeshes++ })
  return {
    simTime: trafficProbe?.simTime ?? null, prepared: trafficProbe?.routeReady ?? false,
    radius: stream.radius, landmarkPending: stream.updateLandmarks?.pendingCount() ?? 0, tiles: stream.loaded.size, queued: stream.queuedTiles, pending: stream.pending.size,
    forestQueued: stream.forest.queue.length, forestPending: stream.forest.pending.size,
    cars: trafficProbe?.motorLanes?.length ?? 0, pedestrians: trafficProbe?.pedestriansDetail?.length ?? 0,
    visibleCars: trafficProbe?.motors ?? 0, visiblePeople: trafficProbe?.pedestrians ?? 0, visibleMeshes,
    trafficCell: trafficProbe?.loads?.at(-1)?.key ?? null,
  }
}

export async function measure({id, durationMs}) {
  const viewer = window.viewer
  const position = () => (id === 'fly' ? viewer.camera : viewer.walk).position.clone()
  const before = window.routeSnapshot()
  const origin = position()
  const raf = () => new Promise(requestAnimationFrame)
  const frames = []
  const windows = []
  let windowStart = 0
  let renderer
  const scene = viewer.stream.scene
  const afterRender = scene.onAfterRender
  scene.onAfterRender = function (...args) {
    renderer = args[0]
    scene.onAfterRender = afterRender
    return afterRender.apply(this, args)
  }
  let calls = 0, triangles = 0
  await raf()
  window.__glPerf.resetFrame()
  await raf()
  const draws = window.__glPerf.readFrame()
  const counts = {calls: draws.totalCalls, triangles: draws.totalTriangles,
    geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures}
  viewer.trafficProbe?.startRoute?.()
  const start = await raf()
  let last = start
  window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyW', key: 'w'}))
  while (last - start < durationMs) {
    window.__glPerf.resetFrame()
    const now = await raf()
    const draw = window.__glPerf.readFrame()
    calls += draw.totalCalls
    triangles += draw.totalTriangles
    frames.push(now - last)
    if (now - start >= (windows.length + 1) * 10000) {
      const intervals = frames.slice(windowStart).sort((a,b) => a-b)
      const elapsed = intervals.reduce((sum, ms) => sum + ms, 0)
      const info = renderer.info
      const memory = window.__glPerf.memory()
      windows.push({fps: intervals.length * 1000 / elapsed,
        frameP95: intervals[Math.ceil(intervals.length * .95)-1], longFrames: intervals.filter(ms => ms > 50).length,
        calls: info.render.calls, triangles: info.render.triangles, textures: info.memory.textures,
        gpuMiB: memory.bufferMB + memory.textureOnlyMB, heapMiB: performance.memory?.usedJSHeapSize / 1048576})
      windowStart = frames.length
    }
    last = now
  }
  window.dispatchEvent(new KeyboardEvent('keyup', {code: 'KeyW', key: 'w'}))
  frames.sort((a,b) => a-b)
  const n = frames.length
  return {fps: n * 1000 / (last - start), frameP95: frames[Math.ceil(n * .95)-1],
    counts, windows, firstMs: viewer.stats.firstMs, playableMs: window.routePlayableMs,
    before, after: window.routeSnapshot(), frameCount: n, longFramePct: 100 * frames.filter(ms => ms > 50).length/n, calls: calls/n, triangles: triangles/n,
    distance: position().distanceTo(origin), start: origin.toArray(), end: position().toArray(),
    systems: window.__glolPerf?.systems?.()}
}

// Streaming can still populate a stationary scene after the landing veil disappears.
export async function settle({ground = false, spawn = false} = {}) {
  const start = performance.now()
  let idleSince = start
  let samePopulationSince = start
  let previous
  let prepared = false
  while (performance.now() - start < 90000) {
    const {stream, trafficProbe} = window.viewer
    const now = performance.now()
    const busy = (stream.updateLandmarks?.pendingCount() ?? 0) || stream.queuedTiles || stream.pending.size || stream.forest.queue.length || stream.forest.pending.size
    if (busy) idleSince = now
    const population = [trafficProbe?.motorLanes?.length, trafficProbe?.pedestriansDetail?.length].join('/')
    if (population !== previous) samePopulationSince = now
    previous = population
    if (ground && !trafficProbe?.loads?.length) idleSince = now
    if (now - start > 5000 && now - idleSince >= 2000) {
      if (spawn) return
      if (!prepared && trafficProbe?.prepareRoute && trafficProbe.loads?.length) {
        await trafficProbe.prepareRoute()
        prepared = true
        samePopulationSince = idleSince = performance.now()
      } else if ((!prepared || trafficProbe.routeReady) && now - samePopulationSince >= 400) return
    }
    await new Promise(done => setTimeout(done, 200))
  }
  throw Error('Scene did not settle: ' + JSON.stringify(window.routeSnapshot()))
}
