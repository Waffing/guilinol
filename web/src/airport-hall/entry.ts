import type * as THREE from 'three'
import { backgroundOpen } from '../after-entry.ts'
import { hallDistance, type HallXZ } from './frame.ts'
import type { HallHost, HallRuntime, HallSnapshot, HallState } from './runtime.ts'

/**
 * Liangjiang T2 arrivals hall (IDOK-902), lazy entry for main.ts. Only frame.ts numbers live in the main chunk; the
 * hall, its crowd and its look load when a walker comes within PREFETCH_M of the doors, or at once for the arrival
 * film's hand-over (`enter('spawn')`).
 */
export interface LazyAirportHall {
  step(dt: number): void
  render(): boolean
  isIndoor(): boolean
  enter(at: number | 'spawn'): Promise<boolean>
  exit(doorId?: number): Promise<boolean>
  abortToSurface(): { x: number; z: number; yaw: number } | null
  abandon(): void
  /** Floor guide line (新手引导, IDOK-903); kept until the hall loads if it is not loaded yet. */
  setGuide(points: readonly HallXZ[] | null): void
  getProbe(): { state(): HallState | 'unmounted'; player(): HallSnapshot | null; metrics(): ReturnType<HallRuntime['metrics']> | null; place(x: number, z: number, yaw: number, pitch?: number): HallSnapshot | null }
  dispose(): void
}

const PREFETCH_M = 120
/** Door number plates on the street side load this close. */
const PLATES_M = 600

export function mountLazyAirportHall(host: HallHost, opts: { eager?: boolean; worldScene?: THREE.Scene } = {}): LazyAirportHall {
  let runtime: HallRuntime | null = null
  let loading: Promise<HallRuntime> | null = null
  let plates: Promise<void> | null = null
  let platesGroup: THREE.Object3D | null = null
  let disposed = false
  let guide: readonly HallXZ[] | null = null

  function ensure(): Promise<HallRuntime> {
    if (runtime) return Promise.resolve(runtime)
    loading ??= import('./runtime.ts')
      .then(async mod => {
        const created = await mod.createHallRuntime(host)
        if (disposed) created.dispose()
        else { runtime = created; if (guide) created.setGuide(guide) }
        return created
      })
      .catch(error => {
        loading = null
        throw error
      })
    return loading
  }
  if (opts.eager) void ensure().catch(() => {})

  const isIndoor = () => !disposed && !!runtime && (runtime.state === 'entering' || runtime.state === 'inside' || runtime.state === 'exiting')

  return {
    step(dt) {
      if (disposed) return
      const w = runtime?.state === 'idle' || !runtime ? host.getWalker() : null
      if (!plates && opts.worldScene && hallDistance(host.worldCamera.position) <= PLATES_M) {
        plates = import('./plates.ts')
          .then(mod => { if (!disposed) { platesGroup = mod.createDoorPlates(); opts.worldScene!.add(platesGroup) } })
          .catch(error => { plates = null; console.warn('Airport door plates unavailable', error) })
      }
      if (runtime) { runtime.step(dt, w); return }
      if (w && backgroundOpen() && hallDistance(w.position) <= PREFETCH_M) void ensure().catch(error => console.warn('Airport hall unavailable', error))
    },
    render: () => (!disposed && runtime ? runtime.render() : false),
    isIndoor,
    enter: async at => (disposed ? false : (await ensure()).enter(at)),
    exit: async doorId => (disposed || !runtime ? false : runtime.exit(doorId)),
    abortToSurface: () => (disposed || !runtime ? null : runtime.abortToSurface()),
    abandon: () => runtime?.abandon(),
    setGuide(points) { guide = points; runtime?.setGuide(points) },
    getProbe: () => ({
      state: () => (disposed ? 'disposed' : runtime?.state ?? 'unmounted'),
      player: () => runtime?.snapshot() ?? null,
      metrics: () => runtime?.metrics() ?? null,
      place: (x, z, yaw, pitch) => runtime?.place(x, z, yaw, pitch) ?? null,
    }),
    dispose() {
      if (disposed) return
      disposed = true
      runtime?.dispose()
      runtime = null
      if (platesGroup) {
        platesGroup.removeFromParent()
        platesGroup.traverse(o => {
          const m = o as THREE.Mesh
          m.geometry?.dispose()
          const mat = m.material as THREE.MeshBasicMaterial | undefined
          mat?.map?.dispose()
          mat?.dispose()
        })
      }
    },
  }
}
