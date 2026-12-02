type Spot = {x:number; z:number; yaw:number}

export async function trySoloLandings(primary:Spot, spawn:Spot, safe:Spot,
  land:(spot:Spot, reason:string)=>Promise<boolean>):Promise<boolean> {
  if (await land(primary,'solo')) return true
  if (Math.hypot(spawn.x-primary.x,spawn.z-primary.z)>=1 && await land(spawn,'solo-fallback')) return true
  return land(safe,'solo-safe')
}
