#!/usr/bin/env node
/**
 * 批量生成桂林公交车载语音播报音频（IDOK-639）。
 *
 * 使用微软神经网络中文播音女声 (`edge-tts` `zh-CN-XiaoxiaoNeural`) 配合 `ffmpeg`：
 *  - 合成柔和公交三音/双音电子前奏叮咚
 *  - 叠加真实公交车厢广播声学滤镜（240Hz–4600Hz 频带塑形 + 轻压缩 + -16 LUFS 响度归一）
 *  - 输出超轻量 24kHz 单声道 32kbps MP3 至 `public/audio/bus/`（按需懒加载）
 *
 * 用法：node --import tsx scripts/gen-bus-audio.mjs [--force]（没装 edge-tts 时：EDGE_TTS="uvx edge-tts"）
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { stopClipId } from '../web/src/bus/announcer.ts'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'public/audio/bus')
const VOICE = 'zh-CN-XiaoxiaoNeural'
const [TTS, ...TTS_ARGS] = (process.env.EDGE_TTS ?? 'edge-tts').split(' ')
const FORCE = process.argv.includes('--force')

const dataset = JSON.parse(fs.readFileSync('web/src/bus/routes-data.json', 'utf8'))
const plain = name => name.replace(/[（(].*?[)）]/g, '')
/** 全部站名各一条，加公共短语、公益广播和每条线的迎宾；播报时由 announcer 拼接。 */
const CLIPS = [
  ...dataset.routes.map(r => ({
    id: `welcome-${r.id}`,
    chime: 'welcome',
    rate: '-4%',
    text: `欢迎乘坐桂林公交${r.code}无人售票车，本线往返${r.name.replace(' — ', '和')}。请往车厢里走，车辆起步，请扶好坐稳。`,
  })),
  {
    id: 'psa-guilin',
    chime: 'psa',
    rate: '-6%',
    text: '桂林市文明办提醒您：爱国爱家爱桂林，讲德讲孝讲文明。请为老、弱、病、残、孕及抱小孩的乘客让个座，桂林公交祝您旅途愉快。',
  },
  { id: 'say-next', chime: 'next', rate: '-3%', text: '车辆起步，请扶好坐稳。下一站，' },
  { id: 'say-chime', chime: 'arrive', rate: '-4%', text: '' },
  { id: 'say-arrived', rate: '-4%', text: '到了。请从后门下车，开门请当心，下车请注意安全。' },
  ...[...new Set(dataset.routes.flatMap(r => r.stops.map(s => s.name)))].map(name => ({ id: stopClipId(name), rate: '-4%', text: `${plain(name)}。` })),
]

/** 用纯数学合成三种温润清脆的公交电子报站前奏叮咚（零外部素材依赖）。 */
function chimeExpr(kind) {
  if (kind === 'welcome') {
    // 清亮上行三音 E5(659.25) -> G#5(830.61) -> B5(987.77)
    return {
      dur: 0.72,
      expr:
        '0.20*sin(2*PI*659.25*t)*exp(-6*t)*between(t,0,0.22)' +
        '+0.20*sin(2*PI*830.61*(t-0.18))*exp(-6*(t-0.18))*between(t,0.18,0.42)' +
        '+0.22*sin(2*PI*987.77*(t-0.36))*exp(-4.8*(t-0.36))*between(t,0.36,0.72)',
    }
  }
  if (kind === 'psa') {
    // 温暖大三和弦前奏 C5(523.25) -> E5(659.25) -> G5(783.99)
    return {
      dur: 0.78,
      expr:
        '0.18*sin(2*PI*523.25*t)*exp(-5.5*t)*between(t,0,0.26)' +
        '+0.18*sin(2*PI*659.25*(t-0.20))*exp(-5.5*(t-0.20))*between(t,0.20,0.46)' +
        '+0.20*sin(2*PI*783.99*(t-0.40))*exp(-4.5*(t-0.40))*between(t,0.40,0.78)',
    }
  }
  if (kind === 'arrive') {
    // 醒目双音下站叮咚 G5(783.99) -> E5(659.25)
    return {
      dur: 0.62,
      expr:
        '0.22*sin(2*PI*783.99*t)*exp(-6.5*t)*between(t,0,0.26)' +
        '+0.22*sin(2*PI*659.25*(t-0.22))*exp(-5.0*(t-0.22))*between(t,0.22,0.62)',
    }
  }
  // next: 轻柔单/双音 E5 -> C5
  return {
    dur: 0.56,
    expr:
      '0.18*sin(2*PI*659.25*t)*exp(-7*t)*between(t,0,0.22)' +
      '+0.18*sin(2*PI*523.25*(t-0.19))*exp(-5.5*(t-0.19))*between(t,0.19,0.56)',
  }
}

async function renderClip(clip, tmpDir) {
  const outPath = path.join(OUT_DIR, `${clip.id}.mp3`)
  if (!FORCE && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) {
    return { id: clip.id, bytes: fs.statSync(outPath).size, skipped: true }
  }

  const rawVoice = path.join(tmpDir, `${clip.id}.raw.mp3`)
  const chimeWav = path.join(tmpDir, `${clip.id}.chime.wav`)

  // 1. Generate clean neural Mandarin announcement
  if (clip.text) {
    await execFileAsync(TTS, [...TTS_ARGS, '--voice', VOICE, `--rate=${clip.rate}`, '--text', clip.text, '--write-media', rawVoice])
  }

  // 2. Synthesize transit chime intro (quote expr so ffmpeg does not split on commas inside between())
  const ch = clip.chime ? chimeExpr(clip.chime) : null
  if (ch) await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${ch.expr}':s=24000:d=${ch.dur}`,
    '-ac',
    '1',
    '-ar',
    '24000',
    chimeWav,
  ])

  // 3. Apply realistic cabin PA loudspeaker EQ + concat chime + loudness normalize -> compact 32kbps MP3
  const voice = i =>
    `[${i}:a]aresample=24000,aformat=channel_layouts=mono,` +
    'highpass=f=240,lowpass=f=4800,equalizer=f=1850:t=q:w=1.2:g=2.4,' +
    'acompressor=threshold=-18dB:ratio=2.8:attack=12:release=140,' +
    // 掐掉首尾静音：站名要和前后短语接得上
    'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,' +
    'silenceremove=start_periods=1:start_silence=0.12:start_threshold=-45dB,areverse[v];'
  const chime = '[0:a]aresample=24000,aformat=channel_layouts=mono,apad=pad_dur=0.14[c];'
  const filter = ch && clip.text ? `${chime}${voice(1)}[c][v]concat=n=2:v=0:a=1[m]` : ch ? chime.replace('[c];', '[m]') : voice(0).replace('[v];', '[m]')
  await execFileAsync('ffmpeg', [
    '-y',
    ...(ch ? ['-i', chimeWav] : []),
    ...(clip.text ? ['-i', rawVoice] : []),
    '-filter_complex', `${filter};[m]loudnorm=I=-16:TP=-1.5:LRA=9[out]`,
    '-map', '[out]', '-ac', '1', '-ar', '24000', '-b:a', '32k', '-write_xing', '0', outPath,
  ])

  const bytes = fs.statSync(outPath).size
  return { id: clip.id, bytes, skipped: false }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guilin-bus-audio-'))
  let totalBytes = 0
  try {
    // Run 4 clips in parallel so the set finishes in about a minute
    const queue = [...CLIPS]
    const results = []
    async function worker() {
      while (queue.length) {
        const clip = queue.shift()
        const res = await renderClip(clip, tmpDir)
        results.push(res)
        totalBytes += res.bytes
        console.log(`[bus-audio] ${res.skipped ? 'skip' : 'ok  '} ${res.id}.mp3 (${(res.bytes / 1024).toFixed(1)} KB)`)
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    console.log(`[bus-audio] DONE: ${results.length} files, total ${(totalBytes / 1024).toFixed(1)} KB -> ${OUT_DIR}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error('[bus-audio] FATAL:', err)
  process.exit(1)
})
