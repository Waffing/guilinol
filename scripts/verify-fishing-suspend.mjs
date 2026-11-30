// IDOK-533 回归：商店/全屏层打开时钓鱼挂起（HUD 与 view 隐藏、空格不抛竿、松键不遗留蓄力）
import assert from 'node:assert/strict'
import {preview} from 'vite'
import {chromium} from 'playwright'

const server=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
const origin=`http://127.0.0.1:${server.httpServer.address().port}`
const browser=await chromium.launch({...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{}),args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']})
const errors=[]
try{
  const page=await browser.newPage({viewport:{width:640,height:360}})
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(`${origin}/?verify&mode=walk&flow=0`)
  await page.waitForFunction(()=>window.viewer?.walk?.active&&![1,2].includes(window.__loading?.level)&&document.querySelector('.hotbar:not([hidden])'),null,{timeout:120000})

  // 进入钓鱼
  await page.keyboard.press('4')
  await page.waitForFunction(()=>document.body.dataset.fishing==='on',null,{timeout:20000})
  const bait=()=>page.evaluate(()=>{const save=JSON.parse(localStorage.getItem('glol.save.v1')||'{}');return {...(save.bait||{})}})
  const baitBefore=await bait()
  await page.evaluate(()=>{window.fishEvents=[];for(const name of ['charge','cast','cast-blocked','approach','nibble','hit'])window.addEventListener('fishing:'+name,e=>window.fishEvents.push(name))})
  const hud=()=>page.evaluate(()=>{const ui=document.querySelector('.fishing-ui');return {hidden:ui?.hidden??null,btn:document.querySelector('[data-action]')?.textContent??null,charge:(()=>{const box=document.querySelector('.fx-charge');return box?box.hidden:null})(),fishing:document.body.dataset.fishing??null}})
  console.log('钓鱼中就绪',await hud())

  // 1) 商铺/衣橱打开 → HUD 隐藏，dataset 保留，空格不抛竿
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('game:open-wardrobe')))
  await page.waitForSelector('.wardrobe-overlay.show,.shop-overlay.show',{timeout:20000})
  const opened=await hud()
  assert.equal(opened.hidden,true,'打开衣橱后钓鱼 HUD 应隐藏')
  assert.equal(opened.fishing,'on','挂起期间不应删掉 data-fishing')
  await page.keyboard.press('Space')
  assert.equal(await page.evaluate(()=>window.fishEvents.filter(n=>n==='cast'||n==='charge').length),0,'衣橱里按空格不应抛竿/蓄力')
  assert.deepEqual(await bait(),baitBefore,'衣橱里按空格不应扣饵')
  console.log('挂起态',opened)

  // 2) 关闭 → HUD 恢复，状态保留
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>!document.querySelector('.wardrobe-overlay.show,.shop-overlay.show'),null,{timeout:20000})
  await page.waitForFunction(()=>document.querySelector('.fishing-ui')&&!document.querySelector('.fishing-ui').hidden,null,{timeout:10000})
  const resumed=await hud()
  assert.equal(resumed.fishing,'on','关店后仍应处于钓鱼状态')
  assert.deepEqual(await bait(),baitBefore,'关店后饵数不变')
  console.log('恢复态',resumed)

  // 3) 蓄力中开店、店内松键 → 不应遗留蓄力，也不应抛竿
  await page.evaluate(()=>{window.fishEvents=[]})
  await page.keyboard.down('Space')
  await page.waitForFunction(()=>{const box=document.querySelector('.fx-charge');return box&&!box.hidden},null,{timeout:10000})
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('game:open-wardrobe')))
  await page.waitForSelector('.wardrobe-overlay.show,.shop-overlay.show',{timeout:20000})
  await page.keyboard.up('Space')
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>!document.querySelector('.wardrobe-overlay.show,.shop-overlay.show'),null,{timeout:20000})
  await page.waitForTimeout(300)
  const afterCharge=await hud()
  assert.equal(afterCharge.charge,true,'关店后蓄力条不应残留')
  assert.equal(await page.evaluate(()=>window.fishEvents.includes('cast')),false,'店内松开不应抛竿')
  assert.deepEqual(await bait(),baitBefore,'店内松开不应扣饵')
  console.log('蓄力中断',afterCharge)

  assert.deepEqual(errors,[],'页面不应有未捕获错误')
  console.log('IDOK-533 回归通过')
}finally{await browser.close();await new Promise(r=>server.httpServer.close(r))}
