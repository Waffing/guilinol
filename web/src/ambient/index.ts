import {createAmbientEngine} from './engine.ts'
import {buildFullAmbientGraph, ambientTransientSpawner} from './synth.ts'
import type {AmbientEngine, AmbientEngineOptions} from './types.ts'
import {createWorldAmbientSampler, type AmbientWorldSources} from './world-sampler.ts'

export * from './types.ts'
export * from './mixer.ts'
export * from './pref.ts'
export * from './synth.ts'
export * from './world-sampler.ts'

/** Create the full 7-layer procedural Guilin ambient audio engine. */
export function createFullAmbientEngine(opts: AmbientEngineOptions = {}): AmbientEngine {
  return createAmbientEngine(opts, {
    buildGraph: buildFullAmbientGraph,
    spawner: ambientTransientSpawner,
  })
}

export interface CityAmbientController {
  unlock: () => boolean
  step: (dt: number) => void
  syncPrefs: () => void
  getProbe: AmbientEngine['getProbe']
  dispose: () => void
}

/** High-level city integration controller combining spatial sampling + 7-layer WebAudio engine. */
export function createCityAmbient(
  sources: AmbientWorldSources,
  opts: AmbientEngineOptions = {},
): CityAmbientController {
  const engine = createFullAmbientEngine(opts)
  const sample = createWorldAmbientSampler(sources)
  let stepMs = 0
  return {
    unlock: () => engine.unlock(),
    step(dt: number) {
      // Off, muted or hidden: no world sampling and no per-frame work.
      if (!engine.audible()) return
      const start = performance.now()
      engine.tick(dt, sample(dt))
      stepMs += (performance.now() - start - stepMs) * 0.02
    },
    syncPrefs: () => engine.syncPrefs(),
    // Sampling included: this is everything ambient adds to a frame.
    getProbe: () => ({...engine.getProbe(), avgTickMs: +stepMs.toFixed(4)}),
    dispose: () => engine.dispose(),
  }
}
