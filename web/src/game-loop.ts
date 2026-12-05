export const systemOrder = ['input', 'gameplay', 'player', 'physics', 'traffic', 'npc', 'camera', 'stream', 'env', 'render', 'ui'] as const
export type SystemName = typeof systemOrder[number]
export interface GameSystem {
  beginFrame?(dt: number, alpha: number, steps: number): void
  fixedUpdate?(dt: number): void
  update?(dt: number, alpha: number, steps: number): void
}
export const fixedStep = 1 / 60
export const maxSteps = 6

export function createStepClock() {
  let remainder = 0
  return {
    steps: 0, alpha: 0,
    reset(alpha = 0) { this.steps = 0; this.alpha = alpha; remainder = alpha * fixedStep },
    advance(dt: number) {
      remainder += Number.isFinite(dt) ? Math.max(0, Math.min(dt, maxSteps * fixedStep)) : 0
      this.steps = Math.min(maxSteps, Math.floor(remainder / fixedStep + 1e-9))
      remainder = Math.max(0, remainder - this.steps * fixedStep)
      this.alpha = remainder / fixedStep
    },
  }
}

export function createGameLoop(systems: Partial<Record<SystemName, GameSystem>>, now = () => performance.now()) {
  const entries = systemOrder.flatMap((name, order) => systems[name] ? [{name, order, system: systems[name]!, ms: 0}] : [])
  const byName = new Map(entries.map(entry => [entry.name, entry]))
  const clock = createStepClock()
  let dt = 0, cursor = 0
  function beginFrame(elapsed: number) {
    dt = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0
    cursor = 0
    clock.advance(dt)
    for (const entry of entries) entry.ms = 0
    for (const entry of entries) {
      if (!entry.system.beginFrame) continue
      const start = now()
      entry.system.beginFrame(dt, clock.alpha, clock.steps)
      entry.ms += now() - start
    }
    for (let step = 0; step < clock.steps; step++) {
      for (const entry of entries) {
        if (!entry.system.fixedUpdate) continue
        const start = now()
        entry.system.fixedUpdate(fixedStep)
        entry.ms += now() - start
      }
    }
  }
  function updateThrough(name: SystemName) {
    const limit = systemOrder.indexOf(name)
    while (cursor < entries.length && entries[cursor].order <= limit) {
      const entry = entries[cursor++]
      if (!entry.system.update) continue
      const start = now()
      entry.system.update(dt, clock.alpha, clock.steps)
      entry.ms += now() - start
    }
  }
  return {
    beginFrame, updateThrough,
    reset() { clock.reset() },
    frame(elapsed: number) { beginFrame(elapsed); updateThrough('ui') },
    systemMs(name: SystemName) { return byName.get(name)?.ms ?? 0 },
    systems() { return Object.fromEntries(entries.map(({name, ms}) => [name, ms])) as Partial<Record<SystemName, number>> },
  }
}
