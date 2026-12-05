import type {createPhysics} from './physics'
import {walkConfig as cfg} from './config'

/** IDOK-883: how far above or below a traffic lane's height a road is still taken before the ground under the lane (m). */
export const TRAFFIC_ROAD_REACH=2.5

/** IDOK-984: how far above a bus's baked route height a bridge deck is still the surface it drives on (m). */
export const BUS_DECK_REACH=2.6

export function playerSupport(sim:Awaited<ReturnType<typeof createPhysics>>){
  function supportAt(x:number,z:number,refY:number){
    const deck=sim.surface(x,z,'deck',refY+.35,1.4)
    const validDeck=deck&&deck.y<=refY+.35?deck:null
    const bridge=sim.surface(x,z,'bridgeSurface',refY+.55,1.8)
    const validBridge=bridge&&bridge.slope<=cfg.slope?bridge:null
    const lm=sim.surface(x,z,'landmark',refY+.35,1.4)
    const validLm=lm&&lm.y<=refY+.35&&lm.slope<=cfg.slope?lm:null
    const sw=sim.surface(x,z,'sidewalk',refY+.35,1.4)
    const validSw=sw&&sw.y<=refY+.35&&sw.slope<=cfg.slope?sw:null
    let elevated=validDeck
    if(validBridge&&(!elevated||validBridge.y>elevated.y))elevated=validBridge
    if(validLm&&(!elevated||validLm.y>elevated.y))elevated=validLm
    if(validSw&&(!elevated||validSw.y>elevated.y))elevated=validSw
    return elevated??sim.surface(x,z,'sidewalk')??sim.surface(x,z,'road')??sim.surface(x,z,'ground')
  }
  function carSupportAt(x:number,z:number,refY:number){
    const deck=sim.surface(x,z,'deck',refY+.55,1.8)
    const validDeck=deck&&deck.y<=refY+.55?deck:null
    const lm=sim.surface(x,z,'landmark',refY+.55,1.8)
    const validLm=lm&&lm.y<=refY+.55&&lm.slope<=cfg.slope?lm:null
    const bridgeHit=validDeck&&validLm?(validLm.y>validDeck.y?validLm:validDeck):(validDeck??validLm)
    return bridgeHit??sim.surface(x,z,'road',refY+.55,1.8)??sim.surface(x,z,'road')??sim.surface(x,z,'ground')??sim.surface(x,z,'sidewalk')
  }
  /**
   * IDOK-883: support under a moving traffic car (its centre and wheels). As `carSupportAt` (deck or landmark, then a
   * road within the ray), except where no road lies within the ray:
   * - a road within `TRAFFIC_ROAD_REACH` above or below is taken first (a lane baked under its own road); with roads
   *   both above and below in that band the layer cannot be told, and the highest is taken, as `carSupportAt` did;
   * - then terrain within the ray, and only then the highest road anywhere (which can be a tunnel floor far below).
   * Where nothing is loaded (a phone's far cars, beyond the physics) it casts 5 rays, one fewer than `carSupportAt`:
   * the unbounded road and ground casts come first and the bounded ones only run when they can differ.
   * Traffic cars only: the player's car keeps `carSupportAt`/`carTreadAt`, street furniture the shared sampler.
   */
  function trafficSupportAt(x:number,z:number,refY:number){
    const deck=sim.surface(x,z,'deck',refY+.55,1.8)
    const validDeck=deck&&deck.y<=refY+.55?deck:null
    const lm=sim.surface(x,z,'landmark',refY+.55,1.8)
    const validLm=lm&&lm.y<=refY+.55&&lm.slope<=cfg.slope?lm:null
    const bridgeHit=validDeck&&validLm?(validLm.y>validDeck.y?validLm:validDeck):(validDeck??validLm)
    if(bridgeHit)return bridgeHit
    const top=refY+.55,bottom=refY-1.25,road=sim.surface(x,z,'road')
    if(road){
      if(road.y<=top&&road.y>=bottom)return road
      if(road.y>top){
        const inRay=sim.surface(x,z,'road',top,1.8)
        if(inRay)return inRay
        const close=road.y<=refY+TRAFFIC_ROAD_REACH?road:sim.surface(x,z,'road',refY+TRAFFIC_ROAD_REACH,2*TRAFFIC_ROAD_REACH)
        if(close)return close
      }else if(road.y>=refY-TRAFFIC_ROAD_REACH)return road
    }
    const ground=sim.surface(x,z,'ground')
    if(ground){
      if(ground.y<=top&&ground.y>=bottom)return ground
      if(ground.y>top){const inRay=sim.surface(x,z,'ground',top,1.8);if(inRay)return inRay}
    }
    return road??ground??sim.surface(x,z,'sidewalk')
  }
  /**
   * IDOK-984: support under a city bus's wheels. Route heights are baked from the lane beneath a bridge approach, up to
   * ~2.3 m below the walkable deck the bus is drawn driving on, so a deck within `BUS_DECK_REACH` above the baked height
   * wins (a bus is 3 m tall, so no passable road runs under a deck that close); everything else is `carSupportAt`.
   */
  function busSupportAt(x:number,z:number,refY:number){
    const deck=sim.surface(x,z,'deck',refY+BUS_DECK_REACH,2*BUS_DECK_REACH)
    return deck&&deck.y<=refY+BUS_DECK_REACH?deck:carSupportAt(x,z,refY)
  }
  // The player's car also drives on pavements, squares and slabs, so the highest one within a kerb's
  // reach wins over the carriageway or terrain under it. Traffic keeps carSupportAt.
  function carTreadAt(x:number,z:number,refY:number){
    const base=carSupportAt(x,z,refY),walk=sim.surface(x,z,'sidewalk',refY+.55,1.8)
    return walk&&walk.slope<=cfg.slope&&(!base||walk.y>base.y)?walk:base
  }
  return {supportAt,carSupportAt,carTreadAt,trafficSupportAt,busSupportAt}
}
