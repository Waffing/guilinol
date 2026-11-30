/**
 * IDOK-712 自定义捏脸. `Avatar.sculpt` is one character per control (0-9a-w = 0..32, sliders rest at 16 = 'g'), in
 * SCULPT order. Append new controls at the end only: shorter strings are padded with defaults. The realtime server
 * only checks the alphabet and length, so it needs no change for new controls.
 */
export type SculptPart = 'contour' | 'brow' | 'eye' | 'nose' | 'mouth' | 'detail'
interface Slider {
  key: string
  part: SculptPart
  name: string
  /** Show the character from the side while this one moves. */
  side?: true
}
interface Pick {
  key: string
  part: SculptPart
  name: string
  options: readonly string[]
  colors?: readonly string[]
}

export const SCULPT_PARTS: readonly {id: SculptPart; name: string}[] = [
  {id: 'contour', name: '轮廓'},
  {id: 'brow', name: '眉毛'},
  {id: 'eye', name: '眼睛'},
  {id: 'nose', name: '鼻子'},
  {id: 'mouth', name: '嘴巴'},
  {id: 'detail', name: '细节'},
]
export const IRIS_COLORS = ['#302622', '#5b3a24', '#8a5a24', '#4d6475', '#48604a', '#5d5067']
export const LIP_COLORS = ['#994e48', '#a8625c', '#cf6a58', '#b02f35', '#7a2f45', '#d48f86']

export const SCULPT = [
  {key: 'faceWidth', part: 'contour', name: '脸宽'},
  {key: 'cheekbone', part: 'contour', name: '颧骨'},
  {key: 'cheek', part: 'contour', name: '脸颊'},
  {key: 'jaw', part: 'contour', name: '下颌'},
  {key: 'chinWidth', part: 'contour', name: '下巴宽'},
  {key: 'chinLength', part: 'contour', name: '下巴长'},
  {key: 'chinForward', part: 'contour', name: '下巴前后', side: true},
  {key: 'forehead', part: 'contour', name: '额头', side: true},
  {key: 'browY', part: 'brow', name: '眉高'},
  {key: 'browGap', part: 'brow', name: '眉距'},
  {key: 'browTilt', part: 'brow', name: '眉尾'},
  {key: 'browArch', part: 'brow', name: '眉弓'},
  {key: 'browThick', part: 'brow', name: '浓淡'},
  {key: 'browLength', part: 'brow', name: '眉长'},
  {key: 'eyeSize', part: 'eye', name: '大小'},
  {key: 'eyeLength', part: 'eye', name: '长短'},
  {key: 'eyeOpen', part: 'eye', name: '开合'},
  {key: 'eyeGap', part: 'eye', name: '眼距'},
  {key: 'eyeY', part: 'eye', name: '眼高'},
  {key: 'eyeTilt', part: 'eye', name: '眼尾'},
  {key: 'noseBridge', part: 'nose', name: '鼻梁', side: true},
  {key: 'noseTip', part: 'nose', name: '鼻尖', side: true},
  {key: 'noseWidth', part: 'nose', name: '鼻翼'},
  {key: 'noseY', part: 'nose', name: '鼻高低'},
  {key: 'mouthWidth', part: 'mouth', name: '嘴宽'},
  {key: 'lipFull', part: 'mouth', name: '唇厚'},
  {key: 'mouthY', part: 'mouth', name: '嘴高低'},
  {key: 'mouthCorner', part: 'mouth', name: '嘴角'},
  {key: 'iris', part: 'eye', name: '瞳色', options: ['墨黑', '深棕', '琥珀', '灰蓝', '墨绿', '藤紫'], colors: IRIS_COLORS},
  {key: 'lip', part: 'mouth', name: '唇色', options: ['本色', '豆沙', '珊瑚', '正红', '梅子', '裸粉'], colors: LIP_COLORS},
  {key: 'mole', part: 'detail', name: '痣', options: ['无', '左眼下', '右眼下', '鼻侧', '唇上', '唇下', '脸颊']},
  {key: 'freckles', part: 'detail', name: '雀斑', options: ['无', '淡', '密']},
] as const satisfies readonly (Slider | Pick)[]

export type SculptKey = (typeof SCULPT)[number]['key']
export type SculptControl = Slider | Pick
export const SCULPT_CONTROLS: readonly SculptControl[] = SCULPT
export const SCULPT_STEPS = 16
export const isPick = (c: SculptControl): c is Pick => 'options' in c

const ALPHABET = '0123456789abcdefghijklmnopqrstuvw'
export const SCULPT_RE = /^[0-9a-w]{1,48}$/
const indexOf = new Map<string, number>(SCULPT.map((c, i) => [c.key, i]))

/** Control values: sliders -16..16, picks an option index. */
function decode(sculpt: string | undefined): number[] {
  const text = typeof sculpt === 'string' && SCULPT_RE.test(sculpt) ? sculpt : ''
  return SCULPT_CONTROLS.map((c, i) => {
    const at = i < text.length ? ALPHABET.indexOf(text[i]) : -1
    if (isPick(c)) return at >= 0 && at < c.options.length ? at : 0
    return at < 0 ? 0 : at - SCULPT_STEPS
  })
}
/** Undefined when nothing differs from the template, so untouched avatars keep their exact old shape. */
function encode(values: readonly number[]): string | undefined {
  if (values.every((v) => v === 0)) return undefined
  return SCULPT_CONTROLS.map((c, i) => ALPHABET[isPick(c) ? values[i] : values[i] + SCULPT_STEPS]).join('')
}

export function sanitizeSculpt(raw: unknown): string | undefined {
  return typeof raw === 'string' && SCULPT_RE.test(raw) ? encode(decode(raw)) : undefined
}
export const sculptValue = (sculpt: string | undefined, key: string) => decode(sculpt)[indexOf.get(key)!]
export function withSculptValue(sculpt: string | undefined, key: string, value: number): string | undefined {
  const values = decode(sculpt), i = indexOf.get(key)!, c = SCULPT_CONTROLS[i]
  const [lo, hi] = isPick(c) ? [0, c.options.length - 1] : [-SCULPT_STEPS, SCULPT_STEPS]
  values[i] = Math.max(lo, Math.min(hi, Math.round(value) || 0))
  return encode(values)
}
export function resetSculptPart(sculpt: string | undefined, part: SculptPart): string | undefined {
  const values = decode(sculpt)
  return encode(values.map((v, i) => (SCULPT_CONTROLS[i].part === part ? 0 : v)))
}
/** Two dice per slider keep most features near the middle: every face differs, few look odd. */
export function randomSculpt(random: () => number = Math.random): string | undefined {
  return encode(
    SCULPT_CONTROLS.map((c) => {
      if (!isPick(c)) return Math.round((random() + random() - 1) * 13)
      const rare = c.part === 'detail'
      return random() < (rare ? 0.75 : 0.4) ? 0 : Math.floor(random() * c.options.length)
    }),
  )
}
/** Sliders as -1..1, picks as their index. */
export function sculptWeights(sculpt: string | undefined): Record<SculptKey, number> {
  const values = decode(sculpt)
  return Object.fromEntries(
    SCULPT_CONTROLS.map((c, i) => [c.key, isPick(c) ? values[i] : values[i] / SCULPT_STEPS]),
  ) as Record<SculptKey, number>
}
