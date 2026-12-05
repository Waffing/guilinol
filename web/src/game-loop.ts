export const systemOrder = ['input', 'gameplay', 'player', 'physics', 'traffic', 'npc', 'camera', 'stream', 'env', 'render', 'ui'] as const
export type SystemName = typeof systemOrder[number]
export interface GameSystem {
  fixedUpdate?(dt: number): void
  update?(dt: number, alpha: number): void
}
export const fixedStep = 1 / 60
export const maxSteps = 6

export function createGameLoop(systems: Partial<Record<SystemName, GameSystem>>, now = () => performance.now()) {
  const entries = systemOrder.flatMap(name => systems[name] ? [{name, system: systems[name]!, ms: 0}] : [])
  const byName = new Map(entries.map(entry => [entry.name, entry]))
  let remainder = 0
  return {
    reset() { remainder = 0 },
    frame(elapsed: number) {
      const dt = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0
      remainder += Math.min(dt, maxSteps * fixedStep)
      const steps = Math.min(maxSteps, Math.floor(remainder / fixedStep + 1e-9))
      remainder = Math.max(0, remainder - steps * fixedStep)
      const alpha = remainder / fixedStep
      for (const entry of entries) entry.ms = 0
      for (let step = 0; step < steps; step++) {
        for (const entry of entries) {
          if (!entry.system.fixedUpdate) continue
          const start = now()
          entry.system.fixedUpdate(fixedStep)
          entry.ms += now() - start
        }
      }
      for (const entry of entries) {
        if (!entry.system.update) continue
        const start = now()
        entry.system.update(dt, alpha)
        entry.ms += now() - start
      }
    },
    systemMs(name: SystemName) { return byName.get(name)?.ms ?? 0 },
    systems() { return Object.fromEntries(entries.map(({name, ms}) => [name, ms])) as Partial<Record<SystemName, number>> },
  }
}
