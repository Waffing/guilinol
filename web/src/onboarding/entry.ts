import {beginNewcomer,freeRideAvailable,hasPass,spendFreeRide} from './pass'
import type {TaxiNewcomer} from '../taxi-ride'
import type {NewcomerHost} from './guide'

/**
 * 新手引导的主包入口（IDOK-903）：main.ts 只调这里。界面和引导逻辑（./guide）在需要时才加载：
 * 新角色第一次进城，或卡还没领的玩家进了机场到达厅。
 */
export function mountNewcomer(host:NewcomerHost) {
  let guide:ReturnType<typeof import('./guide').createNewcomerGuide>|undefined
  let loading = false, generation = 0
  function load(mode:'guide'|'counter') {
    if(guide?.active||loading) return
    loading = true
    const ticket = generation
    void import('./guide').then(m=>{if(ticket===generation) guide = m.createNewcomerGuide(host,mode)})
      .catch(error=>console.warn('[newcomer] guide unavailable',error)).finally(()=>{loading = false})
  }
  const taxi:TaxiNewcomer = {
    freeRide:()=>freeRideAvailable(),
    preset:()=>guide?.active?guide.preset():undefined,
    arrived(waived) {
      if(waived) spendFreeRide()
      guide?.arrived()
    },
  }
  return {
    taxi,
    /** 新角色出生（入场动画之后）：写入新手块并开始引导；老存档不会开始。 */
    start(){if(beginNewcomer()) load('guide')},
    /** 回落路径（IDOK-1075）：停 BGM、结束引导；还在加载的引导也作废。返回是否真的结束了一个引导。 */
    abort(){
      generation++
      const was = !!guide?.active||loading
      guide?.abort(); guide = undefined; loading = false
      return was
    },
    tick(dt:number) {
      if(guide?.active){guide.tick(dt); return}
      // 以后再来机场：卡还没领，进了到达厅就挂上柜台提示
      if(!loading&&host.hall.isIndoor()&&!hasPass()) load('counter')
    },
    get probe(){return {step:guide?.active?guide.step:null,pass:hasPass(),freeRide:freeRideAvailable()}},
  }
}
