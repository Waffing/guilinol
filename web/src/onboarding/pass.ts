/**
 * Guilin Pass 与新手首单免费（IDOK-903）：对当前存档的几个小操作。主包里只有这几行，界面和引导在 ./guide 懒加载。
 * 写盘走 persistSaveSync，写盘后 cloud-session 会照常同步云档。
 */
import {cloneSave,getActiveSaveSnapshot,persistSaveSync} from '../game/save.ts'
import {freeRidePending,newcomerBlock,passHeld,type OnboardingSave} from './save-block.ts'

export const PASS_NAME = 'Guilin Pass'

const block = ()=>getActiveSaveSnapshot().onboarding

function write(change:(next:OnboardingSave)=>void, now = Date.now()):boolean {
  const save = getActiveSaveSnapshot(), current = save.onboarding
  if(!current) return false
  const next = cloneSave(save), updated = {...current}
  change(updated)
  next.onboarding = updated; next.updatedAt = Math.max(now,save.updatedAt+1)
  return persistSaveSync(next)
}

/**
 * 新角色第一次进城：写入新手块。存档已经有这个块，或看起来不是新存档（有过账目、景点、任务），就不写——
 * 老账号重新捏人也不会变回“未激活”，也拿不到免费单。返回是否开启了新手引导。
 */
export function beginNewcomer(now = Date.now()):boolean {
  const save = getActiveSaveSnapshot()
  if(save.onboarding) return save.onboarding.pass==='pending'
  if(save.economy.txHistoryRing.length||save.spotsFound.length||save.missionsDone.length) return false
  const next = cloneSave(save)
  next.onboarding = newcomerBlock(now); next.updatedAt = Math.max(now,save.updatedAt+1)
  return persistSaveSync(next)
}

export const hasPass = ()=>passHeld(block())
export const freeRideAvailable = ()=>freeRidePending(block())

/** 柜台领卡。已经有卡返回 false（老玩家 / 领过了）。 */
export function claimPass(now = Date.now()):boolean {
  if(hasPass()) return false
  return write(next=>{next.pass = 'held'},now)
}

/** 免费单到站后记为已用。 */
export function spendFreeRide(now = Date.now()):boolean {
  if(!freeRideAvailable()) return false
  return write(next=>{next.ride = 'used'},now)
}
