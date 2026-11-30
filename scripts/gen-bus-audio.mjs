#!/usr/bin/env node
/**
 * 批量生成桂林公交车载语音播报音频（IDOK-639）。
 *
 * 使用微软神经网络中文播音女声 (`edge-tts` `zh-CN-XiaoxiaoNeural`) 配合 `ffmpeg`：
 *  - 合成柔和公交三音/双音电子前奏叮咚
 *  - 叠加真实公交车厢广播声学滤镜（240Hz–4600Hz 频带塑形 + 轻压缩 + -16 LUFS 响度归一）
 *  - 输出超轻量 24kHz 单声道 32kbps MP3 至 `public/audio/bus/`（25 条共 ~960KB，按需懒加载）
 *
 * 用法：node scripts/gen-bus-audio.mjs [--force]
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'public/audio/bus')
const VOICE = 'zh-CN-XiaoxiaoNeural'
const FORCE = process.argv.includes('--force')

/** 25 条桂林公交车载播报脚本（对应 2 路山水环线 + 11 路中山路桂林站干线全部 20 站）。 */
const CLIPS = [
  {
    id: 'welcome-2',
    chime: 'welcome',
    rate: '-4%',
    text: '欢迎乘坐桂林公交二路无人售票车，本车开往阳桥、象山公园、解放桥、七星公园方向。请往车厢里走，车辆起步，请扶好坐稳。',
  },
  {
    id: 'welcome-11',
    chime: 'welcome',
    rate: '-4%',
    text: '欢迎乘坐桂林公交十一路无人售票车，本车开往阳桥、南门桥、桂林站方向。请往车厢里走，车辆起步，请扶好坐稳。',
  },
  {
    id: 'psa-guilin',
    chime: 'psa',
    rate: '-6%',
    text: '桂林市文明办提醒您：爱国爱家爱桂林，讲德讲孝讲文明。请为老、弱、病、残、孕及抱小孩的乘客让个座，桂林公交祝您旅途愉快。',
  },
  // 11 个去重真实桂林站点（起步预报 + 到站下车提醒）
  ...[
    { slug: 'shizijie', name: '十字街中心广场', tip: '前往东西巷、正阳步行街的乘客请提前做好准备。' },
    { slug: 'yangqiao', name: '阳桥', tip: '前往日月双塔、两江四湖的乘客请提前做好准备。' },
    { slug: 'wenminglu', name: '文明路', tip: '下车的乘客请提前做好准备。' },
    { slug: 'xiangshan', name: '象山公园', tip: '前往象鼻山景区的乘客请提前做好准备。' },
    { slug: 'binjianglu', name: '滨江路解放桥西', tip: '前往漓江滨江路、小香港的乘客请提前做好准备。' },
    { slug: 'qixing', name: '七星公园', tip: '前往花桥、七星景区的乘客请提前做好准备。' },
    { slug: 'fengbei', name: '凤北路口', tip: '前往伏波山、叠彩山的乘客请提前做好准备。' },
    { slug: 'lequn', name: '乐群路口', tip: '前往靖江王城、独秀峰的乘客请提前做好准备。' },
    { slug: 'xicheng', name: '西城路口', tip: '前往榕湖、西城路步行街的乘客请提前做好准备。' },
    { slug: 'nanmenqiao', name: '南门桥南', tip: '下车的乘客请提前做好准备。' },
    { slug: 'guilinzhan', name: '桂林站', tip: '前往桂林火车站的乘客请提前做好准备。' },
  ].flatMap(st => [
    {
      id: `next-${st.slug}`,
      chime: 'next',
      rate: '-3%',
      text: `车辆起步，请扶好坐稳。下一站，${st.name}。${st.tip}`,
    },
    {
      id: `arrive-${st.slug}`,
      chime: 'arrive',
      rate: '-4%',
      text: `${st.name}，到了。请从后门下车，开门请当心，下车请注意安全。`,
    },
  ]),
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
  if (!FORCE && fs.existsSync(outPath) && fs.statSync(outPath).size > 2000) {
    return { id: clip.id, bytes: fs.statSync(outPath).size, skipped: true }
  }

  const rawVoice = path.join(tmpDir, `${clip.id}.raw.mp3`)
  const chimeWav = path.join(tmpDir, `${clip.id}.chime.wav`)

  // 1. Generate clean neural Mandarin announcement
  await execFileAsync('edge-tts', [
    '--voice',
    VOICE,
    `--rate=${clip.rate}`,
    '--text',
    clip.text,
    '--write-media',
    rawVoice,
  ])

  // 2. Synthesize transit chime intro (quote expr so ffmpeg does not split on commas inside between())
  const ch = chimeExpr(clip.chime)
  await execFileAsync('ffmpeg', [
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
  const paFilter =
    '[1:a]aresample=24000,aformat=channel_layouts=mono,' +
    'highpass=f=240,lowpass=f=4800,equalizer=f=1850:t=q:w=1.2:g=2.4,' +
    'acompressor=threshold=-18dB:ratio=2.8:attack=12:release=140,' +
    'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB[v];' +
    '[0:a]aresample=24000,aformat=channel_layouts=mono,apad=pad_dur=0.14[c];' +
    '[c][v]concat=n=2:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=9[out]'

  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    chimeWav,
    '-i',
    rawVoice,
    '-filter_complex',
    paFilter,
    '-map',
    '[out]',
    '-ac',
    '1',
    '-ar',
    '24000',
    '-b:a',
    '32k',
    '-write_xing',
    '0',
    outPath,
  ])

  const bytes = fs.statSync(outPath).size
  return { id: clip.id, bytes, skipped: false }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guilin-bus-audio-'))
  let totalBytes = 0
  try {
    // Run 4 clips in parallel so all 25 finish in ~12 seconds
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
