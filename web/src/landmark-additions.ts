import type {Landmark} from './landmarks'

// Landmarks modelled after the pinned world was packed. A world that already lists an id keeps its own entry.
// Baked into the manifest by pipeline/fixes/landmark-additions.json (IDOK-931); the client no longer calls this
// (clientMin 7, IDOK-1111). The list stays as the input of pipeline/legacy_hidden.py.
const ADDED:Landmark[]=[
  {id:'xinyi_bridge',name:'信义桥',file:'landmarks/xinyi_bridge.glb',position:[-1879.63,146.1,276.89],rotation:82.746,
    collision:'mesh',lods:['lod0','lod1'],sphere:[1.282,7.053,0,27.312],bytes:39908},
  {id:'ximen_bridge',name:'西门桥',file:'landmarks/ximen_bridge.glb',position:[-1938.583,146.1,694.996],rotation:21.93,
    collision:'mesh',lods:['lod0','lod1'],sphere:[-.75,6.156,0,48.265],bytes:62224},
  {id:'nanzhou_bridge',name:'南洲大桥',file:'landmarks/nanzhou_bridge.glb',position:[1891.4,146.1,-4376.5],rotation:-19.606,
    collision:'mesh',lods:['lod0','lod1'],sphere:[8.75,28.7,0,146.48],bytes:160408},
  {id:'keshijie',name:'客世界',file:'landmarks/keshijie.glb',position:[704.613,154,2034.562],rotation:0,
    collision:'mesh',lods:['lod0','lod1'],sphere:[2,15.435,6.95,130.438],bytes:74960},
  {id:'zhongshan_north',name:'桂林市中山中学（城北校区）',file:'landmarks/zhongshan_north.glb',position:[1284.41,161.51,-6315.987],rotation:0,
    collision:'mesh',lods:['lod0','lod1','lod2'],sphere:[0.053,6.737,-1.448,166.503],bytes:1615960},
  {id:'wulidian_market',name:'五里店果蔬批发市场',file:'landmarks/wulidian_market.glb',position:[2647.334,150,3483.081],rotation:0,
    collision:'mesh',lods:['lod0','lod1'],sphere:[-14.4,7.275,9.05,372.099],bytes:137176},
  {id:'guilin_seventeen',name:'桂林市第十七中学',file:'landmarks/guilin_seventeen.glb',position:[-2653.776,150.726,1412.351],rotation:0,
    collision:'mesh',lods:['lod0','lod1','lod2'],sphere:[-5.138,8.346,-1.181,133.614],bytes:1141364},
]

export function addLandmarks(manifest:{landmarks?:Landmark[]}){
  const listed=manifest.landmarks??=[]
  for(const entry of ADDED)if(!listed.some(({id})=>id===entry.id))listed.push(entry)
}
