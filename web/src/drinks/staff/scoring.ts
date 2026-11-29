export type StepVerdict = 'perfect' | 'good' | 'miss'

export interface StepScores {
  readonly prep: number
  readonly pour: number
  readonly finish: number
  readonly seal: number
  readonly hasFinishStep: boolean
}

export interface CupQualityReport {
  readonly quality: number
  readonly stars: 1 | 2 | 3
  readonly verdict: StepVerdict
  readonly prepVerdict: StepVerdict
  readonly pourVerdict: StepVerdict
  readonly finishVerdict: StepVerdict
  readonly sealVerdict: StepVerdict
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

export function scoreVerdict(score: number): StepVerdict {
  if (score >= 0.85) return 'perfect'
  if (score >= 0.58) return 'good'
  return 'miss'
}

/**
 * 备料计数准确度评分（0..1）：
 * 全部料格精准命中目标数为 1.0；每差 1 勺/泵按总需求占比温和扣分。
 */
export function evaluatePrepScore(targets: readonly number[], actuals: readonly number[]): number {
  if (!targets.length) return 1
  let totalWeight = 0
  let totalPenalty = 0
  for (let i = 0; i < targets.length; i++) {
    const tgt = Math.max(0, targets[i] ?? 0)
    const act = Math.max(0, actuals[i] ?? 0)
    const weight = Math.max(1, tgt)
    totalWeight += weight
    const diff = Math.abs(act - tgt)
    if (diff > 0) {
      totalPenalty += Math.min(weight, diff * 0.72)
    }
  }
  return clamp01(1 - totalPenalty / Math.max(1, totalWeight))
}

/**
 * 连续区间命中评分（用于 ② 注液 / ③ 萃取·点缀 / ④ 封口游标）：
 * 落在 `[zoneMin, zoneMax]` 宣纸准区得 1.0（Perfect）；偏离 ≤ 0.10 得 0.68（Good）；超出按距离衰减至 0.25（Miss）。
 */
export function evaluateZoneScore(value: number, zoneMin: number, zoneMax: number): { score: number; verdict: StepVerdict } {
  const v = clamp01(value)
  if (v >= zoneMin && v <= zoneMax) {
    return { score: 1, verdict: 'perfect' }
  }
  const dist = v < zoneMin ? zoneMin - v : v - zoneMax
  if (dist <= 0.1) {
    return { score: 0.68, verdict: 'good' }
  }
  const score = Math.max(0.25, 0.55 - (dist - 0.1) * 1.4)
  return { score: Math.round(score * 1000) / 1000, verdict: 'miss' }
}

/**
 * 116 BPM 摇杯节拍评分（0..1）：
 * `beatPhase` 0 或 1 为正拍，偏差 `<= 0.24` 拍为 Perfect (1.0)，`<= 0.38` 为 Good (0.76)，否则 0.52。
 */
export function evaluateShakeBeatScore(beatPhase: number): { score: number; verdict: StepVerdict } {
  const p = ((beatPhase % 1) + 1) % 1
  const distToBeat = Math.min(p, 1 - p)
  if (distToBeat <= 0.24) return { score: 1, verdict: 'perfect' }
  if (distToBeat <= 0.38) return { score: 0.76, verdict: 'good' }
  return { score: 0.52, verdict: 'miss' }
}

/**
 * 单杯综合质量（Opus 5.5 拍板公式）：
 * `q = 0.30 * prep + 0.30 * pour + 0.20 * finish + 0.20 * seal`
 * 无 ③ 调步骤（如黑糖波波牛乳保留虎纹）时按比例归一为 `0.375 / 0.375 / 0.25`。
 * `q >= 0.85` -> 3★，`>= 0.60` -> 2★，其余 -> 1★。
 */
export function evaluateCupQuality(scores: StepScores): CupQualityReport {
  const p = clamp01(scores.prep)
  const l = clamp01(scores.pour)
  const f = clamp01(scores.finish)
  const s = clamp01(scores.seal)

  const qualityRaw = scores.hasFinishStep
    ? 0.3 * p + 0.3 * l + 0.2 * f + 0.2 * s
    : 0.375 * p + 0.375 * l + 0.25 * s

  const quality = Math.round(clamp01(qualityRaw) * 1000) / 1000
  const stars: 1 | 2 | 3 = quality >= 0.85 ? 3 : quality >= 0.6 ? 2 : 1
  const verdict: StepVerdict = stars === 3 ? 'perfect' : stars === 2 ? 'good' : 'miss'

  return {
    quality,
    stars,
    verdict,
    prepVerdict: scoreVerdict(p),
    pourVerdict: scoreVerdict(l),
    finishVerdict: scores.hasFinishStep ? scoreVerdict(f) : 'perfect',
    sealVerdict: scoreVerdict(s),
  }
}
