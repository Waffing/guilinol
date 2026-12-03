// IDOK-782: pressing 联机 in the menu during a helicopter flight must be refused, not throw and strand the player.
// Needs a built dist (npm run build). usage: node scripts/verify-heli-mode-switch.mjs
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {preview} from 'vite'
import {chromium} from 'playwright'

const version=/routeVersion *= *'([^']+)'/.exec(readFileSync('lib/helicopter-clock.ts','utf8'))[1]
const server=await preview({root:'web',configFile:'web/vite.config.ts',logLevel:'error',preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']})
try{
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:844,height:390}})
  const page=await context.newPage(),errors=[],alerts=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('dialog',dialog=>{alerts.push(dialog.message());void dialog.dismiss()})
  let t0=0
  await page.route('**/api/helicopter',route=>{const now=Date.now()
    return route.fulfill({json:{code:'OK',now,state:t0?'flying':'idle',mine:t0?{ticket:'qa',offered:true,mode:'low'}:null,ahead:0,eta:0,flight:t0?{t0,mode:'low',version,passengerUid:1,seat:1}:null}})})
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&play=solo`,{waitUntil:'commit'})
  await page.waitForFunction(()=>window.viewer?.walk?.active&&document.querySelector('#boot')?.hidden!==false,null,{timeout:200000,polling:200})
  // The cabin model (and so boarding) only loads within 60 m of the helipad.
  assert(await page.evaluate(async()=>{for(let i=0;i<4;i++)if(await window.viewer.walk.enter(-940,208,0,'map'))return true;return false}),'could not reach the helipad')
  t0=Date.now()
  await page.waitForFunction(()=>window.viewer.heli.active,null,{timeout:120000,polling:200})
  await page.evaluate(()=>document.querySelector('.btn-menu').click())
  await page.waitForTimeout(1500)
  await page.evaluate(()=>document.querySelector('.home-mode--mp').click())
  await page.waitForTimeout(40000)
  const state=await page.evaluate(()=>({walking:window.viewer.walk.active,phase:window.viewer.heli.phase,menu:!!document.querySelector('.home.show')}))
  console.log(JSON.stringify({state,alerts,errors}))
  assert.deepEqual(errors,[]);assert(state.walking,'player was removed from the world');assert(state.menu,'menu is not open')
  assert.match(alerts.join(),/直升机飞行中无法切换模式/)
  console.log('ok')
}finally{await browser.close();await server.close()}
