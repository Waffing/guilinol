// IDOK-783: loses the real WebGL context (WEBGL_lose_context) and checks what the player ends up with.
//   node scripts/verify-webgl-recovery.mjs [restore] [paused] [entry] [reload] [failed] [veil] [blocked]   (default: all; needs a built dist)
// GFX=low|mid|high picks the tier for `restore`; SHOTS=<dir> keeps screenshots.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const picked=process.argv.slice(2), cases=picked.length?picked:['restore','paused','entry','reload','failed','veil','blocked']
const gfx=process.env.GFX??'mid', shots=process.env.SHOTS
const slow={timeout:540_000,polling:250}
if(shots)await mkdir(shots,{recursive:true})
const site=await preview({configFile:false,logLevel:'error',build:{outDir:'dist'},preview:{host:'127.0.0.1',port:0}})
const origin='http://127.0.0.1:'+site.httpServer.address().port
const browser=await chromium.launch(browserOptions())

async function open(query,init){
  const context=await browser.newContext({viewport:{width:640,height:360},deviceScaleFactor:1})
  if(init)await context.addInitScript(init)
  const page=await context.newPage()
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if(message.type()==='error'&&/webgl|three|shader|GL_/i.test(message.text()))errors.push(message.text().slice(0,200))})
  await page.goto(origin+'/?verify&cam=elephant&dpr=1&time=12&weather=clear&'+query,{waitUntil:'commit'})
  return {context,page,errors}
}
const playable=page=>page.waitForFunction(()=>window.viewer?.stats.frame>10&&window.viewer.webglHealth().hasPost,null,slow)
const shot=async(page,name)=>{if(shots)await page.screenshot({path:`${shots}/${name}.png`,timeout:180_000})}
// verify mode keeps the drawing buffer, so the canvas can be sampled straight from the page.
const sample=page=>page.evaluate(()=>{
  const small=Object.assign(document.createElement('canvas'),{width:64,height:36}), context=small.getContext('2d')
  context.drawImage(document.querySelector('body > canvas'),0,0,64,36)
  return [...context.getImageData(0,0,64,36).data].filter((_,i)=>i%4!==3)
})
const difference=(a,b)=>a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]),0)/a.length
const frames=async(page,count)=>{
  const from=await page.evaluate(()=>window.viewer.webglHealth().frame)
  await page.waitForFunction(target=>window.viewer.webglHealth().frame>=target,from+count,slow)
}
/** The failure notice has to be what a click in the middle of its button really reaches. */
const notice=page=>page.evaluate(()=>{
  const button=document.querySelector('.gl-lost button,.update-pill b')
  if(!button)return null
  const box=button.getBoundingClientRect(), hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)
  return {text:button.closest('.gl-lost,.update-pill').innerText.replace(/\s+/g,' '),reachable:box.width>0&&button.contains(hit)}
})

const run={
  async entry(){
    const context=await browser.newContext({viewport:{width:640,height:360},serviceWorkers:'block'})
    try{
      const page=await context.newPage()
      await page.addInitScript(()=>{
        let mainGL,lastDraw=0,seen=0,idleTicks=0
        const proto=WebGL2RenderingContext.prototype
        for(const method of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']){
          const draw=proto[method]
          proto[method]=function(...args){
            if(this.canvas.parentNode===document.body){mainGL=this;lastDraw=performance.now()}
            return draw.apply(this,args)
          }
        }
        const timer=setInterval(()=>{
          if(!mainGL||window.viewer)return
          if(lastDraw!==seen){seen=lastDraw;idleTicks=0;return}
          if(++idleTicks<15)return
          clearInterval(timer)
          const ext=mainGL.getExtension('WEBGL_lose_context')
          mainGL.canvas.addEventListener('webglcontextrestored',()=>{window.entryRestored=true},{once:true})
          ext.loseContext();setTimeout(()=>ext.restoreContext(),800)
        },100)
      })
      let slowed=0,navigations=0
      const start=Date.now()
      await page.route(/\/(world|landmarks|assets|city-upgrade)\//,async route=>{
        if(Date.now()-start>8000&&slowed<500){slowed++;await delay(15000)}
        await route.continue().catch(()=>{})
      })
      await page.goto(origin+'/?verify&play=solo&gfx=low&dpr=1&time=12',{waitUntil:'commit'})
      page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++})
      await page.waitForFunction(()=>window.entryRestored,null,{timeout:200000,polling:100})
      await delay(40000)
      assert.ok(slowed>0); assert.equal(navigations,0,'slow solo landing must not reload after restoration')
      assert.equal(await page.locator('.update-pill[role=alert],.gl-lost').isVisible(),false)
      console.log('entry',JSON.stringify({slowed,navigations,observedSeconds:40}))
    }finally{await context.close()}
  },
  async paused(){
    const {context,page}=await open('gfx=low')
    await playable(page)
    let navigations=0
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++})
    const how=await page.evaluate(()=>{
      document.body.dataset.cardsOpen='1'
      return window.viewer.injectWebGLContextLoss(800)
    })
    assert.equal(how,'ext')
    await page.waitForFunction(()=>window.viewer?.webglHealth().restoredCount===1,null,slow)
    await delay(15000)
    assert.equal(navigations,0,'restoring behind the card table must not reload the page')
    const health=await page.evaluate(()=>({...window.viewer.webglHealth(),report:window.viewer.lastWebGLRecoveryReport(),cardsOpen:document.body.dataset.cardsOpen}))
    assert.equal(health.cardsOpen,'1'); assert.equal(health.waitingRestore,false); assert.equal(health.report?.action,'restored')
    console.log('paused',JSON.stringify({navigations,health}))
    await context.close()
  },
  async restore(){
    const {context,page,errors}=await open(`gfx=${gfx}`)
    await playable(page)
    await page.waitForFunction(()=>performance.now()>90_000,null,slow)
    const first=await sample(page); await frames(page,12); const before=await sample(page)
    await shot(page,`restore-${gfx}-before`)
    const baseline=difference(first,before)
    errors.length=0
    const how=await page.evaluate(()=>window.viewer.injectWebGLContextLoss(800))
    await page.waitForFunction(()=>window.viewer.webglHealth().restoredCount===1,null,slow)
    await frames(page,30)
    const after=await sample(page)
    await shot(page,`restore-${gfx}-after`)
    const health=await page.evaluate(()=>({...window.viewer.webglHealth(),report:window.viewer.lastWebGLRecoveryReport()}))
    console.log('restore',JSON.stringify({gfx,how,baseline:+baseline.toFixed(2),changed:+difference(before,after).toFixed(2),mean:+(after.reduce((a,b)=>a+b)/after.length).toFixed(1),health,errors}))
    assert.equal(how,'ext'); assert.equal(health.lost,false); assert.equal(health.report.recovered,true)
    assert.deepEqual(errors,[])
    assert.ok(difference(before,after)<Math.max(6,baseline*3),'the scene must look the same after the context came back')
    await context.close()
  },
  async reload(){
    const {context,page}=await open('gfx=low&restoreTimeoutMs=1500')
    await playable(page)
    const navigated=page.waitForEvent('framenavigated',{timeout:120_000})
    await page.evaluate(()=>{window.viewer.injectWebGLContextLoss(0)})
    await navigated
    console.log('reload automatic reload happened')
    await context.close()
  },
  async failed(){
    const {context,page}=await open('gfx=low&restoreTimeoutMs=1500',()=>sessionStorage.setItem('glol.recoveryReload',JSON.stringify({at:Date.now()})))
    await playable(page)
    await page.evaluate(()=>{document.body.dataset.photo='on';window.viewer.injectWebGLContextLoss(0)})
    await page.waitForFunction(()=>window.viewer.lastWebGLRecoveryReport()?.action==='manual-banner',null,slow)
    await delay(1000)
    const shown=await notice(page)
    await shot(page,'failed')
    console.log('failed',JSON.stringify(shown))
    assert.ok(shown?.reachable,'the reload button must be visible and clickable, photo mode included')
    const navigated=page.waitForEvent('framenavigated',{timeout:120_000})
    await page.locator('.gl-lost button,.update-pill b').first().click({timeout:120_000})
    await navigated
    console.log('failed one click reloaded the page')
    await context.close()
  },
  async veil(){
    const {context,page}=await open('gfx=low&restoreTimeoutMs=1500',()=>sessionStorage.setItem('glol.recoveryReload',JSON.stringify({at:Date.now()})))
    try{
      await playable(page)
      await page.evaluate(()=>window.viewer.showRecoveryTestVeil())
      const veil=page.locator('.ld-veil').filter({has:page.getByText('正在落地',{exact:true})}).last()
      await veil.waitFor({state:'visible'})
      const backgroundClicked=await page.evaluate(()=>{
        let clicked=false
        const probe=document.createElement('button');probe.onclick=()=>{clicked=true}
        document.body.append(probe);probe.click();probe.remove()
        return clicked
      })
      assert.equal(backgroundClicked,false)
      assert.equal(await page.evaluate(()=>window.viewer.injectWebGLContextLoss(0)),'ext')
      const reload=page.locator('dialog.gl-lost[open] button')
      await reload.waitFor({state:'visible'})
      assert.equal(await veil.isVisible(),true)
      await Promise.all([page.waitForNavigation({waitUntil:'commit'}),reload.click()])
      console.log('veil blocked background click; recovery button navigated')
    }finally{await context.close()}
  },
  /** After a GPU crash the browser may refuse WebGL to the reloaded page as well. */
  async blocked(){
    const {context,page}=await open('gfx=low',()=>{
      const real=HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext=function(kind,...rest){return /webgl/.test(kind)?null:real.call(this,kind,...rest)}
    })
    page.on('framenavigated',frame=>console.log('blocked navigated',frame.url()))
    await page.waitForFunction(()=>/没能进入/.test(document.querySelector('#boot')?.innerText??''),null,slow)
    const text=await page.evaluate(()=>document.querySelector('#boot').innerText.replace(/\s+/g,' '))
    await shot(page,'blocked')
    console.log('blocked',text)
    assert.match(text,/显卡|WebGL/,'the loader must name the graphics problem, not the network')
    await context.close()
  },
}
let bad=0
try{for(const name of cases)try{await run[name]()}catch(error){bad++;console.log('FAIL',name,error.message.split('\n')[0])}}
finally{await browser.close();await site.close()}
process.exit(bad?1:0)
