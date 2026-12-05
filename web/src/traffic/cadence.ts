import {fixedStep} from '../game-loop'

export const trafficStep = 3 * fixedStep

export function trafficCadence() {
  let ticks = 0
  return {
    reset() { ticks = 0 },
    advance() { ticks = (ticks + 1) % 3; return ticks === 0 },
    lag(alpha: number) { return (ticks + alpha) * fixedStep },
  }
}
