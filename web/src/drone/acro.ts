// 特技翻滚摇杆：遥控画面中间那根独立摇杆，左右 = 桶滚(roll)，上下 = 筋斗(pitch)。
// 与飞行摇杆分开——它只转姿态，不改位移；松手后自动补到最近的整圈，把动作做完整。
// 纯函数，不依赖 three，方便单测。

export interface Acro { roll:number; pitch:number }
export const ACRO_CENTER:Acro = {roll:0,pitch:0}

/** Flight 上需要具备的字段（结构类型，Flight 直接满足）。 */
export interface AcroState {
  acroRoll:number
  acroPitch:number
  /** 松手后要补到的整圈角度；跟手时始终等于当前角度。 */
  acroRollTarget:number
  acroPitchTarget:number
  phase?:string
}

const TURN = Math.PI * 2
const RATE = 4.6        // rad/s，约 0.73 圈/秒，按住一圈半秒左右
const SETTLE = 7        // 补圈/回正的追赶速度

const clamp1 = (value:number) => Number.isFinite(value) ? Math.max(-1,Math.min(1,value)) : 0

/** 松手后补到最近的整圈：转过一点就补完这圈，而不是半途弹回去。 */
function settleTarget(angle:number):number {
  if (Math.abs(angle) < .04) return 0
  const turns = angle / TURN
  const nearest = Math.round(turns)
  if (Math.abs(turns - nearest) < 1e-4) return angle
  return Math.sign(angle) * (Math.floor(Math.abs(turns)) + 1) * TURN
}

function stepAxis(angle:number, target:number, input:number, dt:number):{angle:number,target:number} {
  const value = clamp1(input)
  if (Math.abs(value) > .02) {
    // 跟手转：角速度正比于杆量，目标跟着当前角度走。
    const next = angle + value * RATE * dt
    return {angle:next, target:next}
  }
  // 刚松手那一帧：目标还等于当前角度，锁一个整圈；之后只追这个目标，不再重锁。
  let goal = target
  if (Math.abs(target - angle) < 1e-6) goal = settleTarget(angle)
  let next = angle + (goal - angle) * Math.min(1,SETTLE * dt)
  if (Math.abs(goal - next) < .001) next = goal
  return {angle:next, target:goal}
}

/**
 * 推进特技姿态。`input` 来自中间翻滚摇杆（roll/pitch ∈ [-1,1]）。
 * 起飞/落地/地面阶段直接回正，免得下次起飞是倒着的。
 */
export function stepAcro(state:AcroState, dt:number, input:Acro):void {
  const step = Math.min(Math.max(dt,0),.1)
  if (step === 0) return
  if (state.phase === 'landed' || state.phase === 'takeoff') {
    state.acroRoll = state.acroPitch = 0
    state.acroRollTarget = state.acroPitchTarget = 0
    return
  }
  const roll = stepAxis(state.acroRoll,state.acroRollTarget,input.roll,step)
  state.acroRoll = roll.angle
  state.acroRollTarget = roll.target
  const pitch = stepAxis(state.acroPitch,state.acroPitchTarget,input.pitch,step)
  state.acroPitch = pitch.angle
  state.acroPitchTarget = pitch.target
}

/** 归一化到 (-180,180] 供水平仪/读数显示。 */
export function acroDegrees(radians:number):number {
  const deg = radians * 180 / Math.PI
  return ((deg % 360) + 540) % 360 - 180
}
