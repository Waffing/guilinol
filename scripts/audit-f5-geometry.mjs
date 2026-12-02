import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {build, preview} from 'vite'
import {chromium} from 'playwright'

const dir=process.argv[2]
if(!dir) throw Error('Pass the directory containing the pinned world/ and landmarks/ assets')
const pins={
  'world/roads/-2_-1.json.gz':'f4f724b1aaf8b5ffb48804bf3f7c467cb31f74443302e7cb4e3642346ad1af3a',
  'street-furniture/bus-stops.json':'f45af2ed0a238380f0b50190778bc184d0922aeb89f83d47c2ddf288293a8b56',
  'world/manifest.json':'168b164aa6c3b81c772f27714bcf21c0a43f2aa5ecdf4e9f7dc88eba27a376bd',
  'world/102_38.glc':'b9058f15b4726a4f49557d2d1286c5daaaa82dd3a18672222b8064edf8b9b669',
  'world/parts/102_38.191fe8de5378.json.gz':'b92daa2a7bc614c04453fbc2eb486914a0d2c2c809f1e878437f765cf3edd153',
  'landmarks/nikoniko.glb':'b3eb1beb6ae641edce28520ba8f169bba16ca11c9f1242299a3f46f9708dcb3c',
}
const fallback=process.argv.includes('--test-fallback'),walk=fallback||process.argv.includes('--spawn-walk')
if(walk)Object.assign(pins,{
  'world/overview.i16':'665aacdc8092ef862a99373d904cf28ba954218ced2334fd7dcaa7ab83915318',
  'world/101_38.glc':'7e9f8d50f154599558b0cbf1f989e8ca2a66aaeeb06cbd742a9fb6d8a0f86f20',
  'world/parts/101_38.150f7b4deab0.json.gz':'c5977a91b45a91700d4090ecab07ce84a88874a5459dc8eef24a43bf3656eaa7',
})
const assets=new Map()
for(const [path,hash] of Object.entries(pins)){
  const bytes=await readFile(join(dir,path))
  if(createHash('sha256').update(bytes).digest('hex')!==hash)throw Error(`Hash mismatch: ${path}`)
  assets.set('/'+path,bytes)
}
const outDir=await mkdtemp(join(tmpdir(),'f5-geometry-'))
let server,browser
try{
  const external=/\/(capture-page|session-mark(?:-dom|-pass)?|fingerprint|cheat-capture|rt\/(?:combat-config|travel-sites)\.json)$/
  const config={configFile:false,publicDir:false,logLevel:'error',build:{outDir,minify:false,rollupOptions:{external,input:'scripts/f5-geometry-client.js',preserveEntrySignatures:'strict',output:{entryFileNames:'audit.js'}}}}
  await build(config)
  server=await preview({...config,preview:{host:'127.0.0.1',port:0}})
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:walk?['--js-flags=--wasm-max-mem-pages=800']:[]})
  const page=await browser.newPage(walk?{userAgent:'Mozilla/5.0 (Windows NT 10.0; WOW64)'}:{}),origin=`http://127.0.0.1:${server.httpServer.address().port}`
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin)return route.abort()
    if(assets.has(url.pathname))return route.fulfill({body:assets.get(url.pathname)})
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    return route.continue()
  })
  await page.goto(origin+'/?cityUpgrade=0')
  if(process.argv.includes('--sample-memory')){
    const results=[]
    for(const kind of ['road','sidewalk'])for(const fix of [false,true]){
      await page.reload()
      results.push(await page.evaluate(async sample=>(await import('/audit.js')).audit(sample),{kind,fix}))
    }
    console.log(JSON.stringify(results,null,2))
  }else console.log(JSON.stringify(await page.evaluate(async mode=> (await import('/audit.js')).audit(mode),fallback?'fallback':walk?'walk':undefined),null,2))
}finally{await browser?.close();await server?.close();await rm(outDir,{recursive:true,force:true})}
