import {cloneSave,getActiveSaveSnapshot,persistSaveSync} from '../game/save.ts'
import {commitWalletBalance} from '../game/commerce.ts'
import {emit,getState} from '../game/state.ts'

const RING = 64

/** 到站后扣费：先写盘再提交内存，钱不够或写盘失败都不动余额。kind 沿用 'service'，不改存档结构。 */
export function chargeTaxi(yuan:number,ride:string,now = Date.now()):boolean {
  const save = getActiveSaveSnapshot(), key = `taxi-ride-${ride}`
  if(save.economy.txHistoryRing.some(tx=>tx.idempotencyKey===key)) return true
  if(!Number.isSafeInteger(yuan)||yuan<=0||save.money<yuan) return false
  const next = cloneSave(save), balanceAfter = save.money-yuan, txId = `taxi_tx_${ride}`
  next.money = balanceAfter; next.updatedAt = now
  next.economy.txHistoryRing = [...next.economy.txHistoryRing,
    {txId,idempotencyKey:key,kind:'service' as const,delta:-yuan,balanceAfter,refId:'taxi:ride',at:now}].slice(-RING)
  if(!persistSaveSync(next)) return false
  commitWalletBalance(balanceAfter)
  emit({type:'money:change',delta:-yuan,balance:balanceAfter,reason:'taxi_ride',txId})
  return true
}
export const taxiBalance = ()=>getState().money
