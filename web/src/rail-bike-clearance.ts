/**
 * Sidewalk e-bikes inside the railway clearance (IDOK-843).
 *
 * pipeline/railway_parking.py records, per e-bike slot, the height of every
 * non-tunnel rail whose clearance the bike reaches (row index 6, in cm). The
 * slot is dropped only when the bike, standing on the rendered street level,
 * is within RAIL_HEIGHT_BAND_M of one of those rails: bikes on a bridge deck
 * over the track, or on the road under a viaduct, stay.
 */
export const RAIL_HEIGHT_BAND_M=4
export type RailLevels=readonly (readonly [number,number])[]

export function bikeSlotOpen(slot:number,mask:number,rails:RailLevels|undefined,level:number){
  if(!(mask&(1<<slot)))return false
  for(const [at,cm] of rails??[])if(at===slot&&Math.abs(level-cm/100)<=RAIL_HEIGHT_BAND_M)return false
  return true
}
