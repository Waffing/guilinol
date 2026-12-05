import test from 'node:test'
import assert from 'node:assert/strict'
import {Color, Group, Scene} from 'three'
import {registerFarProp, tickFarProps} from '../web/src/far-props.ts'
globalThis.addEventListener ??= () => {}
globalThis.matchMedia ??= () => ({matches:false})
const {mountShizijieSignalsOverlay, SHIZIJIE_GANTRIES, SHIZIJIE_ORIGIN} = await import('../web/src/traffic-duty/traffic-signals-overlay.ts')
import {SIGNAL_LENS_HEX} from '../web/src/traffic/signals.ts'

test('hysteresis, throttling, keepIf and unregister', () => {
  const root = new Group()
  let keep = false
  const remove = registerFarProp(root,{hideBeyond:200,showWithin:160,keepIf:()=>keep})
  function step(x,now,visible) { tickFarProps({x,z:0},now);assert.equal(root.visible,visible) }
  step(201,0,false);step(100,100,false);step(180,250,false);step(159,500,true);step(180,750,true)
  keep=true;step(300,1000,true);keep=false;step(300,1250,false);remove();step(10,1500,false)
})

test('both faces and heads retain the lit and unlit colors of their axis', () => {
  let phase=0, color='green'
  const overlay=mountShizijieSignalsOverlay(new Scene(),{getTraffic:()=>({hasSignal:()=>true,getSignalState:()=>({phase,color})})})
  try {
    const [masks,lenses] = overlay.group.children.filter(child=>child.isMesh)
    assert.equal(masks.count,16);assert.equal(lenses.count,48)
    for(phase of [0,1]) for(color of ['green','yellow','red']) {
      overlay.update(SHIZIJIE_ORIGIN,0)
      for(const [index,gantry] of SHIZIJIE_GANTRIES.entries()) {
        const active = (gantry.axis==='ew'?0:1)===phase ? color : 'red'
        for(let face=0;face<4;face++) for(const [channel,name] of ['red','yellow','green'].entries()) {
          const tint=new Color();lenses.getColorAt(index*12+face*3+channel,tint)
          assert.equal(tint.getHex(),SIGNAL_LENS_HEX[name][name===active?'lit':'off'])
        }
      }
    }
  } finally {overlay.dispose()}
})
