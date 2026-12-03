// IDOK-520: the CDN keeps world files for up to 30 days, ignores query strings and leaves old copies on some nodes after a
// purge, so players could get tiles from two world releases at once. scripts/hash-world.mjs gives every file a second name
// with its content hash. The page itself is never cached and names the manifest; the manifest names everything else.
interface HashedManifest {chunks:{file:string}[]; hashes?:Record<string,string>; tileHashes?:string}

const hashes=new Map<string,string>()
if(typeof document!=='undefined'){
  try{
    const entry=document.querySelector<HTMLMetaElement>('meta[name="world-hashes"]')?.content
    if(entry)for(const [file,hash] of Object.entries(JSON.parse(entry) as Record<string,string>))hashes.set(file,hash)
  }catch{/* a page without hashes uses the plain names */}
}

export function registerWorldHashes(manifest:HashedManifest){
  for(const [file,hash] of Object.entries(manifest.hashes??{}))hashes.set(file,hash)
  const packed=atob(manifest.tileHashes??'')
  if(packed.length!==manifest.chunks.length*4)return
  manifest.chunks.forEach(({file},index)=>{
    let hash=''
    for(let i=index*4;i<index*4+4;i++)hash+=packed.charCodeAt(i).toString(16).padStart(2,'0')
    hashes.set(file,hash)
    hashes.set(file.replace('.glc','.trees'),hash)
  })
}

/** roads/-1_0.json.gz -> roads/-1_0.<hash>.json.gz */
export function hashedName(file:string,hash:string|undefined){
  return hash?file.replace(/^((?:.*\/)?[^/.]+)\./,`$1.${hash}.`):file
}

/** Path of a world file relative to the page, e.g. worldUrl('atlas.bin'). */
export function worldUrl(file:string){
  // Road and parking cells share one hash per folder, listed as 'roads/' and 'roads/parking/'.
  return './world/'+hashedName(file,hashes.get(file)??hashes.get(file.slice(0,file.lastIndexOf('/')+1)||'/'))
}

/** A page older than the current release, or a request that reaches a server still on the previous one, finds no file
 *  under the hashed name. Those fall back to the plain name, which is always the server's current version. */
export async function fetchWorld(file:string,init?:RequestInit){
  const url=worldUrl(file),plain='./world/'+file
  const response=await fetch(url,init)
  return response.status===404&&url!==plain?fetch(plain,init):response
}
