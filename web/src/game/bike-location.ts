import type {OwnedPersonalEbike} from './state'
import {getShop} from './shops'

export function parkingOf(vehicle: OwnedPersonalEbike) {
  return vehicle.parking ?? getShop('shop_shizijie_ebike')?.deliveryBay
}

export function lastRidden(vehicles: Record<string,OwnedPersonalEbike>) {
  return Object.values(vehicles).sort((first,second) =>
    (second.lastRiddenAt ?? 0) - (first.lastRiddenAt ?? 0) || second.purchasedAt-first.purchasedAt)[0]
}
