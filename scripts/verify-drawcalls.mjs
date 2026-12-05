import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const [desktopPath,mobilePath] = process.argv.slice(2)
assert.ok(desktopPath && mobilePath,'usage: node scripts/verify-drawcalls.mjs desktop.json mobile.json (IDOK-832 probe)')
const failures = []
for (const [platform,path] of [['desktop',desktopPath],['mobile',mobilePath]]) {
  const samples = JSON.parse(readFileSync(path,'utf8'))
  for (const spot of ['shizijie','nikoniko','book_market','grid-2,0c','ronghu']) {
    const rows = samples.filter(row => row.id === spot && row.walk && Math.hypot(row.cam[0]-row.x,row.cam[2]-row.z)<35)
    const complete = [0,Math.PI/2,Math.PI,-Math.PI/2].every(yaw => rows.filter(row => row.yaw===yaw).length === 1)
    if (!complete) { failures.push(`${platform} ${spot}: incomplete walking samples`); continue }
    const mean = rows.reduce((sum,row) => sum+row.total,0)/4
    const peak = Math.max(...rows.map(row => row.total))
    const tiny = Math.max(...rows.map(row => row.rows.reduce((sum,batch) => sum+batch.tiny,0)))
    const triangles = rows.reduce((sum,row) => sum+row.rows.reduce((total,batch) => total+batch.tris,0),0)/4
    console.log(platform,spot,{mean,peak,tiny,triangles})
    const limits = platform==='desktop' ? {shizijie:[150,Infinity],nikoniko:[Infinity,190],'grid-2,0c':[165,240]} : {shizijie:[85,Infinity],book_market:[65,Infinity]}
    const [maxMean,maxPeak] = limits[spot] ?? [Infinity,Infinity]
    if (!(mean<=maxMean && peak<=maxPeak && (platform!=='desktop'||tiny<=25))) failures.push(`${platform} ${spot}: threshold exceeded`)
  }
}
assert.deepEqual(failures,[])
