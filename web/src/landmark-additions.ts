import type {Landmark} from './landmarks'

// Landmarks modelled after the pinned world was packed. A world that already lists an id keeps its own entry.
const ADDED:Landmark[]=[
  {id:'ximen_bridge',name:'西门桥',file:'landmarks/ximen_bridge.glb',position:[-1938.583,146.1,694.996],rotation:21.93,
    collision:'mesh',lods:['lod0','lod1'],sphere:[-.75,6.156,0,48.265],bytes:62224},
]

export function addLandmarks(manifest:{landmarks?:Landmark[]}){
  const listed=manifest.landmarks??=[]
  for(const entry of ADDED)if(!listed.some(({id})=>id===entry.id))listed.push(entry)
}
