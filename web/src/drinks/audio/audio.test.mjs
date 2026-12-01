import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DRINK_BGM_BAR_SEC,
  DRINK_BGM_LOOP_BARS,
  DRINK_BGM_MELODY_BARS,
  DRINK_BGM_TEMPO_BPM,
  DRINK_BGM_THEME_ID,
  DRINK_SOUND_CATALOG,
  DRINK_SOUND_IDS,
  EQUIPMENT_ACTION_SOUND_MAP,
  computeBgmDistanceAttenuation,
  createDrinksAudio,
  createDrinksBgmController,
  encodeWavMono16,
  scheduleDrinksBgmLoopBar,
} from './index.ts'

test('DRINK_SOUND_CATALOG 覆盖全链路 18 种冷饮/设备/打工音效且元数据合法', () => {
  const expected = [
    'order_chime',
    'cup_drop',
    'ice_scoop',
    'fruit_pour',
    'tea_pour',
    'shaker_shake',
    'ice_cream_dispense',
    'cup_seal',
    'label_apply',
    'call_number',
    'straw_poke',
    'drink_sip',
    'action_reject',
    'staff_clock_in',
    'staff_step_done',
    'lemon_muddle',
    'pour_perfect',
    'shift_settle',
  ]
  assert.deepEqual([...DRINK_SOUND_IDS], expected)
  for (const id of expected) {
    const spec = DRINK_SOUND_CATALOG[id]
    assert.ok(spec.durationSec > 0 && spec.durationSec <= 2)
    assert.ok(spec.defaultVolume > 0 && spec.defaultVolume <= 1)
    assert.ok(spec.trigger.length > 4)
  }
  const equipActions = ['ice_cream_dispense', 'tea_shake', 'cup_seal', 'fruit_pour', 'ice_scoop', 'label_apply']
  for (const act of equipActions) {
    assert.ok(EQUIPMENT_ACTION_SOUND_MAP[act] in DRINK_SOUND_CATALOG, `缺少设备动作映射 ${act}`)
  }
})

test('createDrinksAudio 在无 window 环境下安全降级并支持设备 0..1 进度沿触发', () => {
  const audio = createDrinksAudio({ syncRidePref: false })
  assert.equal(audio.isMuted(), false)
  assert.equal(audio.getStats().supported, false)
  audio.play('shaker_shake')
  audio.playOrderConfirm()
  audio.playEquipmentAction('label_apply')
  audio.syncEquipmentProgress('ice_cream_dispense', 0.12, 0.0)
  audio.syncEquipmentProgress('ice_cream_dispense', 0.55, 0.12) // 中途不重复触发
  assert.equal(audio.getStats().playedCounts.shaker_shake, 1)
  assert.equal(audio.getStats().playedCounts.order_chime, 1)
  assert.equal(audio.getStats().playedCounts.label_apply, 1)
  assert.equal(audio.getStats().playedCounts.ice_cream_dispense, 1)
  audio.setMuted(true)
  assert.equal(audio.isMuted(), true)
  audio.dispose()
})

test('createDrinksAudio 跟随 glol:ride-sound 全局静音事件切换状态', t => {
  const prevWin = globalThis.window
  const prevStorage = globalThis.localStorage
  const target = new EventTarget()
  const store = new Map([['glol.rideSoundMuted', '0']])
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  }
  globalThis.window = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  }
  t.after(() => {
    globalThis.window = prevWin
    globalThis.localStorage = prevStorage
  })

  const audio = createDrinksAudio()
  t.after(() => audio.dispose())
  assert.equal(audio.isMuted(), false)

  target.dispatchEvent(new CustomEvent('glol:ride-sound', { detail: { muted: true } }))
  assert.equal(audio.isMuted(), true)

  target.dispatchEvent(new CustomEvent('glol:ride-sound', { detail: { muted: false } }))
  assert.equal(audio.isMuted(), false)
})

test('encodeWavMono16 正确写出 16-bit WAV 文件头', () => {
  const wav = encodeWavMono16(new Float32Array([0, 0.25, -0.5, 1.2]), 44100)
  assert.equal(wav.length, 44 + 8)
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE')
})

test('蜜雪主题曲 BGM 采用 8 小节《Oh! Susanna》经典主副歌旋律并保持 116 BPM 编曲完整', () => {
  assert.equal(DRINK_BGM_THEME_ID, 'oh_susanna_mixue')
  assert.equal(DRINK_BGM_TEMPO_BPM, 116)
  assert.equal(DRINK_BGM_LOOP_BARS, 8)
  assert.equal(DRINK_BGM_MELODY_BARS.length, 8)

  // 主歌标志性起句「你爱我，我爱你，蜜雪」：E5-G5-G5-A5-G5-E5-C5-D5
  const bar0Freqs = DRINK_BGM_MELODY_BARS[0].map(n => n.freq)
  assert.deepEqual(bar0Freqs, [659.25, 783.99, 783.99, 880.0, 783.99, 659.25, 523.25, 587.33])
  // 半终止（D5）与完满终止（C5）呼应
  assert.equal(DRINK_BGM_MELODY_BARS[1][4].freq, 587.33)
  assert.equal(DRINK_BGM_MELODY_BARS[3][4].freq, 523.25)
  // 副歌 F 大调明亮抬升（F5-F5-A5-A5-A5）
  assert.deepEqual(
    DRINK_BGM_MELODY_BARS[4].map(n => n.freq),
    [698.46, 698.46, 880.0, 880.0, 880.0],
  )
  // 验证任意小节可安全调度到轻量 Mock AudioContext（零异常、含主旋律与伴奏节点）
  let oscCount = 0
  let noiseCount = 0
  const noopParam = {
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
  }
  const mockCtx = {
    createOscillator: () => {
      oscCount++
      return { type: 'sine', frequency: noopParam, connect() {}, start() {}, stop() {} }
    },
    createGain: () => ({ gain: noopParam, connect() {} }),
    createBufferSource: () => {
      noiseCount++
      return { buffer: null, loop: false, connect() {}, start() {}, stop() {} }
    },
    createBiquadFilter: () => ({ type: 'highpass', frequency: noopParam, connect() {} }),
  }
  for (let bar = 0; bar < DRINK_BGM_LOOP_BARS; bar++) {
    const dur = scheduleDrinksBgmLoopBar(mockCtx, {}, {}, bar, bar * DRINK_BGM_BAR_SEC, 1)
    assert.equal(dur, DRINK_BGM_BAR_SEC)
  }
  assert.ok(oscCount >= 180, `expected rich melody + chord + bass oscillators across 8 bars, got ${oscCount}`)
  assert.equal(noiseCount, 32, 'expected 4 shaker hits per bar across 8 bars')
})

test('createDrinksBgmController 支持 116 BPM 节拍相位、进店淡入淡出、门前距离衰减与全局静音联动', t => {
  assert.equal(DRINK_BGM_TEMPO_BPM, 116)
  assert.equal(computeBgmDistanceAttenuation(0), 1)
  assert.equal(computeBgmDistanceAttenuation(8), 1)
  assert.ok(computeBgmDistanceAttenuation(17) > 0 && computeBgmDistanceAttenuation(17) < 1)
  assert.equal(computeBgmDistanceAttenuation(26), 0)

  const prevWin = globalThis.window
  const prevStorage = globalThis.localStorage
  const target = new EventTarget()
  const store = new Map([['glol.rideSoundMuted', '0']])
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  }
  globalThis.window = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  }
  t.after(() => {
    globalThis.window = prevWin
    globalThis.localStorage = prevStorage
  })

  const bgm = createDrinksBgmController()
  t.after(() => bgm.dispose())
  bgm.setShopPresence(true, 0.75)
  bgm.start()
  bgm.step(0.4)
  const mid = bgm.getStats()
  assert.equal(mid.playing, true)
  assert.ok(mid.fadeLevel > 0.4 && mid.fadeLevel < 1)
  assert.ok(mid.beatPhase >= 0 && mid.beatPhase < 1)

  bgm.step(0.5)
  assert.equal(bgm.getStats().fadeLevel, 1)

  // 门前出街距离衰减（17m 介于 0..1 之间，26m 归零）
  bgm.setDistance(17)
  const streetMid = bgm.getStats()
  assert.ok(streetMid.attenuation > 0 && streetMid.attenuation < 1)
  assert.ok(streetMid.effectiveLevel > 0 && streetMid.effectiveLevel < 1)
  bgm.setDistance(26)
  assert.equal(bgm.getStats().effectiveLevel, 0)
  bgm.setDistance(2)

  // 全局静音事件联动
  target.dispatchEvent(new CustomEvent('glol:ride-sound', { detail: { muted: true } }))
  assert.equal(bgm.isMuted(), true)
  assert.equal(bgm.getStats().effectiveLevel, 0)
  target.dispatchEvent(new CustomEvent('glol:ride-sound', { detail: { muted: false } }))
  assert.equal(bgm.isMuted(), false)
  assert.equal(bgm.getStats().effectiveLevel, 1)

  // 离店淡出归零
  bgm.setShopPresence(false, 0.5)
  bgm.step(0.5)
  assert.equal(bgm.getStats().fadeLevel, 0)
})
