import assert from 'node:assert/strict'
import {test} from 'node:test'

test('the next page can read the phase the killed page had reached (IDOK-781)',async()=>{
  const data=new Map([['glol.entryLast',JSON.stringify({mode:'solo',phase:'landWarm',ms:4200})]])
  globalThis.sessionStorage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)}
  const {traceEntry,traceMark,previousEntry}=await import('../web/src/entry-trace.ts')
  traceEntry('solo');traceMark('engine')
  assert.deepEqual(previousEntry(),{mode:'solo',phase:'landWarm',ms:4200})
  assert.equal(JSON.parse(data.get('glol.entryLast')).phase,'engine')
  traceEntry('tour')
  assert.equal(previousEntry().phase,'landWarm','a mode switch is not a new page')
  process.exitCode=0
})
