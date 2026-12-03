// IDOK-520: second, content-hashed name for every world file of the build output; see web/src/world-url.ts.
// Runs last, after bake-dams.mjs and split-manifest.mjs have finished changing the files. Plain names stay for pages
// opened before the release. These are real directory entries rather than a rewrite rule: a server that does not have
// the exact content must answer 404, or the CDN would keep the wrong file under the new name.
import {createHash} from 'node:crypto'
import {copyFileSync,existsSync,readFileSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs'
import {basename,join,relative,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

export const hashedName=(file,hash)=>file.replace(/^((?:.*\/)?[^/.]+)\./,`$1.${hash}.`)
const digest=(...parts)=>{const h=createHash('sha256');for(const part of parts)h.update(part);return h.digest('hex').slice(0,8)}

export function hashWorld(dist){
  const world=join(dist,'world'),manifestFile=join(world,'manifest.json')
  if(!existsSync(manifestFile))return null
  const manifest=JSON.parse(readFileSync(manifestFile))
  if(manifest.hashes)return null
  const read=file=>readFileSync(join(world,file)),names=new Map(),tiles=[]
  for(const tile of manifest.chunks){
    // One hash for the tile and its trees: they are always released together.
    const trees=tile.file.replace('.glc','.trees')
    const hash=digest(read(tile.file),existsSync(join(world,trees))?read(trees):'')
    tiles.push(hash)
    names.set(tile.file,hash)
    if(existsSync(join(world,trees)))names.set(trees,hash)
  }
  // Four bytes per chunk, in chunk order: as separate fields they added 50 KB to the compressed manifest.
  manifest.tileHashes=Buffer.from(tiles.join(''),'hex').toString('base64')
  manifest.hashes={}
  const folders=new Map()
  const files=readdirSync(world,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile())
    .map(entry=>relative(world,join(entry.parentPath,entry.name)).replaceAll('\\','/')).sort()
  for(const file of files){
    // parts/ carry their own hash already; tiles outside the manifest are never requested.
    if(file==='manifest.json'||file.startsWith('parts/')||/\.(?:glc|trees)$/.test(file))continue
    const folder=file.slice(0,file.lastIndexOf('/')+1)
    if(folder){folders.set(folder,[...folders.get(folder)??[],file]);continue}
    names.set(file,manifest.hashes[file]=digest(read(file)))
  }
  // Nearly 3000 small road and parking cells: one hash per folder keeps the manifest, which every visitor waits for, small.
  for(const [folder,members] of folders){
    const hash=manifest.hashes[folder]=digest(...members.flatMap(file=>[file+'\0',read(file)]))
    for(const file of members)names.set(file,hash)
  }
  const text=JSON.stringify(manifest)
  writeFileSync(manifestFile,text)
  names.set('manifest.json',digest(text))
  for(const [file,hash] of names){
    const target=join(world,file),link=join(world,hashedName(file,hash))
    // JSON is copied: the image build only writes .br files next to regular files.
    if(file.endsWith('.json'))copyFileSync(target,link)
    else try{symlinkSync(basename(target),link)}catch(error){
      if(error.code==='EEXIST')continue
      copyFileSync(target,link)
    }
  }
  return {names,text}
}

/** The entry page and the service worker name the files they load before, or without, the manifest. */
export function rewriteEntries(dist,names){
  const page=join(dist,'index.html'),entry={}
  for(const file of ['manifest.json','opening.bin'])if(names.has(file))entry[file]=names.get(file)
  const preload=/(href="\.\/world\/)([^"]+)(")/g
  let html=readFileSync(page,'utf8')
  html=html.replace(preload,(all,head,file,tail)=>names.has(file)?head+hashedName(file,names.get(file))+tail:all)
  const tagged=html.replace('</title>',`</title><meta name="world-hashes" content='${JSON.stringify(entry)}'>`)
  if(tagged===html)throw Error('index.html has no <title> to place the world hashes after')
  writeFileSync(page,tagged)
  const hashed=text=>text.replace(/"\/world\/([^"]+)"/g,(all,file)=>
    file!=='manifest.json'&&names.has(file)?`"/world/${hashedName(file,names.get(file))}"`:all)
  const list=join(dist,'precache-manifest.json')
  if(existsSync(list))writeFileSync(list,hashed(readFileSync(list,'utf8')))
  const workers=join(dist,'sw')
  if(!existsSync(workers))return
  for(const name of readdirSync(workers)){
    const file=join(workers,name),source=readFileSync(file,'utf8'),slot="/*__WORLD_MANIFEST__*/''"
    if(!source.includes(slot))throw Error(`sw/${name} has no world manifest slot`)
    writeFileSync(file,hashed(source.replace(slot,JSON.stringify(names.get('manifest.json')))))
  }
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const dist=resolve(process.argv[2]??'dist'),result=hashWorld(dist)
  if(!result)console.log('No world to hash, or already hashed; skipping')
  else{
    rewriteEntries(dist,result.names)
    console.log(`World: ${result.names.size} hashed names, manifest ${result.text.length} B`)
  }
}
