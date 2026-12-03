import {audioCtor,existingCityAudio,resumeCityAudio} from '../city-audio.ts'
import {masterVolume,rideSoundMuted} from '../walk/ride-sound-pref.ts'

/** 龟龟打车的几声短音：到了按两下喇叭、开关门、付款。合成音，跟随总音量和骑行静音。 */
export function createTaxiSound() {
  let ctx:AudioContext|null = null
  function tone(type:OscillatorType,from:number,to:number,at:number,length:number,level:number) {
    if(rideSoundMuted()) return
    const volume = masterVolume(); if(!volume) return
    try {
      if(!ctx){const Ctor = audioCtor(); ctx = existingCityAudio()??(Ctor?new Ctor():null)}
      if(!ctx) return
      if(ctx.state==='suspended') void resumeCityAudio(ctx)
      const t = ctx.currentTime+at, osc = ctx.createOscillator(), gain = ctx.createGain()
      osc.type = type; osc.frequency.setValueAtTime(from,t); osc.frequency.exponentialRampToValueAtTime(to,t+length)
      gain.gain.setValueAtTime(0,t); gain.gain.linearRampToValueAtTime(level*volume,t+.012); gain.gain.exponentialRampToValueAtTime(.0001,t+length)
      osc.connect(gain).connect(ctx.destination); osc.start(t); osc.stop(t+length+.02)
      osc.onended = ()=>{osc.disconnect(); gain.disconnect()}
    } catch {/* 没有音频也能打车 */}
  }
  return {
    honk(){for(const at of [0,.2]){tone('triangle',440,436,at,.13,.12); tone('triangle',554,548,at,.13,.09)}},
    door(open:boolean){tone('sine',open?210:150,open?120:62,0,open?.12:.16,open?.14:.26)},
    paid(){tone('sine',880,880,0,.16,.08); tone('sine',1318,1318,.1,.24,.08)},
  }
}
