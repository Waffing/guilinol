export type WalkPhase = 'control' | 'vehicle:tick' | 'walk:tick' | 'present'
type Step = (request: 'vehicle:tick' | 'walk:tick') => void

export function createPhysicsFrame(step: Step, epoch: () => number, ready: () => boolean) {
  let frame: Generator<WalkPhase, void, boolean | undefined> | undefined
  let phase: WalkPhase | void
  let preparedEpoch = 0

  function resume(committed?: boolean) {
    phase = undefined
    const result = frame?.next(committed)
    phase = result?.value
    if (result?.done) frame = undefined
  }

  return {
    begin(next: Generator<WalkPhase, void, boolean | undefined>) { frame = next; resume() },
    control() { if (phase === 'control') { preparedEpoch = epoch(); resume() } },
    physics() {
      while (phase === 'vehicle:tick' || phase === 'walk:tick') {
        const request: 'vehicle:tick' | 'walk:tick' = phase
        phase = undefined
        const valid = preparedEpoch === epoch() && ready()
        if (valid) step(request)
        resume(valid && preparedEpoch === epoch() && ready())
      }
    },
    present() { if (phase === 'present') resume() },
  }
}
