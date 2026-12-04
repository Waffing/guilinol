import {getQuietZoneAt} from '../game/quiet-zones.ts'
import {inZhongshanNorth} from '../zhongshan-north.ts'
import {inGuilinSeventeen} from '../guilin-seventeen.ts'

// IDOK-618: the school gates stay shut (docs/schools.md), so a wreck inside one of these campuses can
// never be reached on foot. It is handed back on the public street outside instead — the same point
// the map search uses for that school (pipeline/atlas.py snaps it to a public road).
// Campuses with an open way in (王城、桂医东城) are left out on purpose.
export const CAMPUS_RETURN:Readonly<Record<string,readonly [x:number,z:number]>> = {
  chuanshan_tourism:[571,2215],
  guilin_technical:[1062,3134],
  guilin_thirteen:[-951,-738],
  lequn_primary:[-1044,-507],
  baoxian_school:[-778,-1067],
  zhonghua_primary:[-350,-407],
  guilin_fifth:[-1071,-2437],
  lequn_medical:[-1024,-569],
  kuiguang_school:[-1410,-119],
  guilin_middle:[-1244,-242],
  libin_middle:[-403,86],
  ronghu_primary:[-1236,215],
  minzhu_primary:[-1205,1194],
  ningyuan_primary:[-1045,1643],
  peizhi_special:[-1488,1647],
  yixian_high:[-1562,1876],
  minzu_middle:[-1269,1375],
  nanxishan_primary:[-2076,2327],
  glut_primary:[933,-399],
  tianjiabing:[1032,-965],
  chenshan_primary:[1110,-2413],
  lijiang_primary:[1111,102],
  longyin_primary:[835,1106],
}

/** Street point for a wreck that came down inside a closed campus, or null when it can be walked to. */
export function campusReturn(x:number, z:number):{name:string; x:number; z:number}|null {
  // Not a quiet zone: adding one renumbers the packed traffic lanes (pipeline/traffic.py), so it waits for the next world.
  if (inZhongshanNorth(x,z)) return {name:'桂林市中山中学（城北校区）',x:1412,z:-6302.5}
  if (inGuilinSeventeen(x,z)) return {name:'桂林市第十七中学',x:-2654,z:1531.5}
  const zone = getQuietZoneAt(x,z,0)
  const spot = zone && CAMPUS_RETURN[zone.id]
  return zone && spot ? {name:zone.name,x:spot[0],z:spot[1]} : null
}
