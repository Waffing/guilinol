// Guards attaching lazily-loaded high-tier post passes against WebGL context loss (IDOK-784).
// postprocessing reads renderer.getContext().getContextAttributes().alpha inside addPass();
// when the context is lost that returns null and throws. Results arriving mid-loss are discarded
// (high stays undefined) and reloaded via highLoader.maybeLoad() after webglcontextrestored.
// If attaching still fails on a live context, partial passes are rolled back and quality
// explicitly degrades to low so the player never lands on a silent black screen.

export interface PassHost<P> {
  addPass(pass: P, index?: number): void
  removePass(pass: P): void
}

export type HighDiscardStage = 'entry' | 'add_pass' | 'load_error'

export interface HighEffectsGuardOptions<T, P> {
  composer: PassHost<P>
  contextLost: () => boolean
  /** Ordered [pass, insertion index] pairs; index is evaluated immediately before addPass. */
  passes: (loaded: T) => ReadonlyArray<readonly [P, () => number]>
  resetLoader: () => void
  reloadHigh: () => void
  isHighRequested: () => boolean
  onDiscarded?: (stage: HighDiscardStage) => void
  onAttached?: (loaded: T) => void
  onFallbackLow?: (error: unknown) => void
}

export function createHighEffectsGuard<T, P>(options: HighEffectsGuardOptions<T, P>) {
  let high: T | undefined
  let awaitingRestore = false
  let failed = false

  function discardForContextLoss(stage: HighDiscardStage) {
    awaitingRestore = true
    options.onDiscarded?.(stage)
  }

  function failAndFallback(error: unknown) {
    failed = true
    awaitingRestore = false
    options.onFallbackLow?.(error)
  }

  return {
    get high() { return high },
    get awaitingRestore() { return awaitingRestore },
    get failed() { return failed },

    /** Guarded highLoader.onLoaded entry: discards if context is lost, attaches or rolls back cleanly. */
    onLoaded(loaded: T): boolean {
      if (high !== undefined || failed) return false
      if (options.contextLost()) {
        discardForContextLoss('entry')
        return false
      }
      const added: P[] = []
      try {
        for (const [pass, index] of options.passes(loaded)) {
          options.composer.addPass(pass, index())
          added.push(pass)
        }
        high = loaded
        awaitingRestore = false
        options.onAttached?.(loaded)
        return true
      } catch (error) {
        for (const pass of added.reverse()) {
          try { options.composer.removePass(pass) } catch { /**/ }
        }
        if (options.contextLost()) {
          discardForContextLoss('add_pass')
          return false
        }
        failAndFallback(error)
        return false
      }
    },

    /** Handles non-chunk errors from highLoader: waits for restore if context is lost, else degrades to low. */
    onLoadError(error: unknown, isChunkError: boolean): void {
      if (high !== undefined || failed || isChunkError) return
      if (options.contextLost()) {
        discardForContextLoss('load_error')
        return
      }
      failAndFallback(error)
    },

    /** Called on webglcontextrestored (and as a render-loop safety net) to re-run highLoader.maybeLoad(). */
    onContextRestored(): boolean {
      if (!awaitingRestore || high !== undefined || failed || options.contextLost()) return false
      awaitingRestore = false
      options.resetLoader()
      if (options.isHighRequested()) {
        options.reloadHigh()
        return true
      }
      return false
    },
  }
}
