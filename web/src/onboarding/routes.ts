import {HALL_DOORS,type HallXZ} from '../airport-hall/frame.ts'
import {HALL_SPAWN,SERVICE_COUNTER} from '../airport-hall/layout.ts'

/** 新手引导的地面导航线（到达厅坐标，IDOK-903）。onboarding.test.mjs 检查每段都不穿过柜台、座椅、隔墙。 */
export const TAXI_DOOR = HALL_DOORS.find(d=>d.id===3)!
/** 2 号转盘旁出生点 → 到达出口 → 「旅客服务」柜台前 */
export const ROUTE_TO_COUNTER:readonly HallXZ[] = [
  {x:HALL_SPAWN.x,z:HALL_SPAWN.z},{x:-31,z:-1.6},{x:-21,z:0},{x:-14,z:-6},SERVICE_COUNTER.stand,
]
/** 柜台 → 3 号门（门外就是出租车上客区，HALL_TAXI_DOORS） */
export const ROUTE_TO_DOOR:readonly HallXZ[] = [
  SERVICE_COUNTER.stand,{x:-12.6,z:TAXI_DOOR.indoor.z},{x:.6,z:TAXI_DOOR.indoor.z},
]
/** 引导终点：十字街路口（shizijie-zone.ts SHIZIJIE_ORIGIN），龟龟打车吸附到最近的路边。 */
export const CITY_PRESET = {x:-879.75,z:-169.63,name:'十字街'} as const
