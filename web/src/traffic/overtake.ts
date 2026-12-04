/**
 * IDOK-649: steering around a vehicle that stands still in the lane (the player's car, or one left behind).
 * Pure geometry in the frame of the NPC's lane: `along` grows in its travel direction, `side` to the right of the lane.
 */
export type Blocker={x:number,y:number,z:number,yaw?:number,halfWidth?:number,halfLength?:number}
export type Overtake={blocker:Blocker,side:1|-1}
export type Frame={x:number,z:number,dx:number,dz:number,reverse:boolean}
export type Span={along:number,side:number,halfAlong:number,halfSide:number}
/** How far ahead a standing vehicle is noticed; enough for a smooth swerve from the 12 m/s a car may do. */
export const NOTICE=24
/** A vehicle this slow for this long is standing, not driving. Red lights and queues are told apart by the caller. */
export const STANDING_SPEED=.5,STANDING_FOR=1.2
/** IDOK-900: a bus crawling slower than this (pulling out of a stop, in a jam) is passed like a standing one; once it is faster than the second value the pass is dropped. */
export const SLOW_BUS_SPEED=4.5,SLOW_BUS_RESUME=6.5
/** Side room kept to the vehicle while passing. */
export const SIDE_ROOM=.4
/** Centre distance kept while waiting for a chance to pass: leaves the length a swerve needs. */
export const WAIT_GAP=7.5

/** Where `item` lies from `(x,z)`, and how much of the lane's length and width it takes up. */
export function spanOf(item:Blocker,x:number,z:number,frame:Frame):Span{
  const dx=item.x-x,dz=item.z-z,way=frame.reverse?-1:1
  const width=item.halfWidth??.77,length=item.halfLength??1.8
  const yaw=item.yaw??Math.atan2(frame.dx,frame.dz)
  const cosine=Math.abs(Math.sin(yaw)*frame.dx+Math.cos(yaw)*frame.dz),sine=Math.sqrt(Math.max(0,1-cosine*cosine))
  return {along:way*(dx*frame.dx+dz*frame.dz),side:dz*frame.dx-dx*frame.dz,halfAlong:length*cosine+width*sine,halfSide:width*cosine+length*sine}
}

/** The two ways past `span`, as sideways moves from here, the shorter one first. */
export function waysPast(span:Span,halfWidth:number):{side:1|-1,shift:number}[]{
  const room=span.halfSide+halfWidth+SIDE_ROOM
  const right={side:1 as const,shift:span.side+room},left={side:-1 as const,shift:span.side-room}
  return Math.abs(left.shift)<=Math.abs(right.shift)?[left,right]:[right,left]
}

/**
 * Is the way past `span` free? `open(along,side)` says whether the ground there may be driven on,
 * `traffic(visit)` lists everyone else as offsets from here with their speed along the travel direction.
 */
export function wayFree(span:Span,shift:number,halfWidth:number,halfLength:number,open:(along:number,side:number)=>boolean,
  traffic:(visit:(along:number,side:number,halfAlong:number,halfSide:number,speed:number)=>void)=>void){
  const past=span.along+span.halfAlong+halfLength+1
  const sign=Math.sign(shift)||1,edge=shift+sign*halfWidth
  // The ground swept: the swerve itself, then the strip beside the vehicle.
  const nearEdge=Math.max(0,span.along-span.halfAlong-halfLength)
  for(let along=0;;along=Math.min(past,along+1.5)){
    const part=nearEdge>0?Math.min(1,along/nearEdge):1
    if(!open(along,edge*part))return false
    if(along>=nearEdge&&!open(along,shift))return false
    if(along>=past)break
  }
  let free=true
  traffic((along,side,halfAlong,halfSide,speed)=>{
    if(!free)return
    const lo=Math.min(0,shift)-halfWidth-.35,hi=Math.max(0,shift)+halfWidth+.35
    if(side+halfSide<=lo||side-halfSide>=hi)return
    // Those straight behind in our own lane queue behind us, they are not in the way.
    if(along<0&&Math.abs(side)<halfSide+halfWidth*.5)return
    // Passing takes roughly `past` metres at 3.5 m/s: whoever can reach the strip by then is in the way.
    const seconds=past/3.5
    // Someone coming the other way may still speed up.
    if(speed<-.5)speed=Math.min(speed,-10)
    const from=Math.min(along,along+speed*seconds)-halfAlong,to=Math.max(along,along+speed*seconds)+halfAlong
    if(to>-halfLength-1&&from<past+halfLength&&(speed<=3||along<0))free=false
  })
  return free
}
