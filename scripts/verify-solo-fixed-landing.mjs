import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const server=await createServer({root:'web',configFile:'web/vite.config.ts',server:{host:'127.0.0.1',port:0},plugins:[{
  name:'reject-all-landing-candidates',enforce:'pre',transform(code,id){
    if(!id.endsWith('/walk/physics.ts'))return
    const names='withinBounds,findWalkableSpawn,findFlatGround,'
    assert.ok(code.includes(names))
    return code.replace(names,'withinBounds,findWalkableSpawn:()=>null,findFlatGround:()=>null,')
  },
}]})
let browser
try{
  await server.listen()
  browser=await chromium.launch(browserOptions())
  const page=await browser.newPage({viewport:{width:800,height:600}})
  page.on('pageerror',err=>console.error(err.message))
  page.on('console',msg=>{if(msg.type()==='error'||msg.text().includes('enter-failed'))console.error(msg.text())})
  await page.goto(`${server.resolvedUrls.local[0]}?verify&solo=1&mode=walk&flow=0`,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.viewer?.walk?.active&&document.body.dataset.mode==='walk',null,{timeout:180000}).catch(async err=>{console.error(await page.locator('body').innerText());throw err})
  const result=await page.evaluate(()=>({spawns:window.viewer.walk.spawns,mode:document.body.dataset.mode}))
  assert.ok(result.spawns.some(attempt=>attempt.rule==='none'))
  assert.equal(result.spawns.at(-1).rule,'solo-fixed-gate')
  console.log(JSON.stringify(result))
}finally{await browser?.close();await server.close()}
