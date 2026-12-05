import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {assertWorldFormat,WorldFormatError,WORLD_FORMAT_MAX,WORLD_FORMAT_MIN,WORLD_FORMAT_NEWER_MESSAGE} from '../web/src/world-format.ts'
import {landingFailureMessage} from '../web/src/lib/entry-failure.ts'

const format=JSON.parse(readFileSync(new URL('../lib/world-format.json',import.meta.url),'utf8'))

test('the pipeline writes a version this client reads',()=>{
  assert.ok(WORLD_FORMAT_MIN<=format.current&&format.current<=WORLD_FORMAT_MAX)
  assert.equal(assertWorldFormat({formatVersion:format.current}),format.current)
})
test('packs from before formatVersion count as 1',()=>{
  assert.equal(assertWorldFormat({version:4}),1)
})
test('a newer pack fails with a message the player can act on, not a white screen',()=>{
  let caught
  try{assertWorldFormat({formatVersion:WORLD_FORMAT_MAX+1})}catch(error){caught=error}
  assert.ok(caught instanceof WorldFormatError)
  assert.equal(landingFailureMessage(caught),WORLD_FORMAT_NEWER_MESSAGE)
  assert.throws(()=>assertWorldFormat({formatVersion:'x'}),WorldFormatError)
  assert.throws(()=>assertWorldFormat({formatVersion:WORLD_FORMAT_MIN-1}),WorldFormatError)
})
test('world_format.py stamps the manifest once and check-world-format accepts it',t=>{
  const dir=mkdtempSync(join(tmpdir(),'world-format-'));t.after(()=>rmSync(dir,{recursive:true}))
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({version:4,bbox:[1,2,3,4],name:'桂林'})+'\n')
  const py=process.env.PYTHON??'python3'
  execFileSync(py,['pipeline/world_format.py',dir])
  const once=readFileSync(join(dir,'manifest.json'),'utf8')
  assert.equal(once,JSON.stringify({version:4,formatVersion:format.current,bbox:[1,2,3,4],name:'桂林'})+'\n')
  execFileSync(py,['pipeline/world_format.py',dir])
  assert.equal(readFileSync(join(dir,'manifest.json'),'utf8'),once,'second run is a no-op')
  execFileSync('node',['scripts/check-world-format.mjs',dir])
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({version:4,formatVersion:WORLD_FORMAT_MAX+1}))
  assert.throws(()=>execFileSync('node',['scripts/check-world-format.mjs',dir],{stdio:'pipe'}))
})
test('every registered world step names a pipeline script that exists',async()=>{
  const {readdirSync,existsSync}=await import('node:fs')
  const names=readdirSync('pipeline/world-steps').sort()
  assert.ok(names.length>0)
  for(const name of names){
    assert.match(name,/^\d{4}-[a-z0-9-]+\.json$/,name)
    const step=JSON.parse(readFileSync(join('pipeline/world-steps',name),'utf8'))
    assert.match(step.script,/^pipeline\/[a-z0-9_]+\.py$/,name);assert.ok(existsSync(step.script),step.script)
    assert.ok(Array.isArray(step.args)&&step.args.includes('{world}'),name)
    assert.match(step.issue??'',/^IDOK-\d+$/,name)
  }
})
