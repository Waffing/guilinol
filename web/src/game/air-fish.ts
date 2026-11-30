// 无人机把「我自己」吊到河边时，钓鱼会话需要借用飞机的水平位置与朝向当「钓者姿态」。
// 钓鱼模块和无人机模块互不 import（一边在 walk 里懒加载、一边在 RC 里），用这个无副作用的
// 小模块在 window 上交换一份快照，两边都只依赖这里。

/** 空中钓位快照：x/z 是飞机水平位置，y 是机身高度，heading 是抛竿朝向（0 = +z）。 */
export interface AirFishPose {
  x:number
  y:number
  z:number
  heading:number
  /** 玩家已经按下「空中垂钓」；为 false 时钓鱼会话不进入空中模式。 */
  active:boolean
}

const KEY = '__glolAirFish'
type AirWindow = Window & {__glolAirFish?:AirFishPose|null}

export function airFishPose():AirFishPose|null {
  return (window as AirWindow)[KEY] ?? null
}

export function setAirFishPose(pose:AirFishPose|null) {
  (window as AirWindow)[KEY] = pose
}
