// 管理后台 · 世界编辑（IDOK-932）。/admin/?view=world
// 二维底图（世界包 atlas + 可选卫星参考）上微调地标摆放、标注点位、圈问题区域。
// 改动先存本机草稿（world-draft.ts），可在游戏里 `?worldDraft` 预览；导出成 pipeline/fixes/*.json 走 PR 审核，
// 不直接改线上。使用方法和文件格式见 docs/world-editor.md。
import type {AtlasData} from '../map/atlas'
import type {Landmark} from '../landmarks'
import {BUG} from '../../../lib/feedback-contract'
import {ll2xz, xz2ll} from '../../../lib/projection'
import {MARK_KINDS, MARK_LABEL, readDraft, writeDraft, type LandmarkMove, type MapMark, type MarkKind, type WorldDraft} from '../world-draft'
import {fileText, marksFile, marksFromFile, MAX_SHIFT, movesFile, movesFromFile, nextMarkId, previewUrl, problems, tileKey, type FixFile} from './world-edits'
import './world-editor.css'

type Child = Node | string | number | null | undefined | false | Child[]
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> | null = null, ...children: Child[]) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
    else if (key === 'class') node.className = String(value)
    else if (value === true) node.setAttribute(key, '')
    else node.setAttribute(key, String(value))
  }
  for (const child of (children as unknown[]).flat(Infinity) as Child[]) if (child != null && child !== false) node.append(child instanceof Node ? child : String(child))
  return node
}

// 仓库里已合并的编辑器数据文件，打包时读入；还没有文件时为空。
const repoFiles = import.meta.glob<FixFile>('../../../pipeline/fixes/{landmark-moves,map-marks}.json', {eager: true, import: 'default'})
const repoFile = (name: string) => Object.entries(repoFiles).find(([path]) => path.endsWith(`/${name}.json`))?.[1]

interface Manifest {chunks: {x: number; z: number; file: string}[]; atlas: {file: string}; landmarks?: Landmark[]; bakedFixes?: string[]}
type Selection = {type: 'landmark'; id: string} | {type: 'mark'; id: string} | {type: 'issue'} | null
type Tool = 'select' | 'mark' | 'issue'

const C = {paper: '#efe8d8', green: '#d3dcc0', water: '#a6c9c1', waterEdge: '#86ada5', building: '#e0d6c3', road: '#fcfaf3', casing: '#cbbea4',
  major: '#f8ebcb', majorCasing: '#c4a676', ink: '#2a302c', jade: '#2f4a45', seal: '#a9503c', halo: 'rgba(239,232,216,.92)'}
const MARK_COLOR: Record<MarkKind, string> = {mission: '#a9503c', photo: '#d9822b', parking: '#1f5aa6', dock: '#2f7d70'}
const ROAD_PX = [[9, 6.5], [7, 4.8], [4.6, 3.2], [2.4, 1.6]]
const SATELLITE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile'

interface Item {path: Path2D; box: [number, number, number, number]}
function item(rings: number[][], closed: boolean): Item {
  const path = new Path2D()
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const x = ring[i], z = ring[i + 1]
      i ? path.lineTo(x, z) : path.moveTo(x, z)
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z)
    }
    if (closed) path.closePath()
  }
  return {path, box: [x0, z0, x1, z1]}
}

export async function mountWorldEditor(root: HTMLElement, ui: {toast(text: string, kind?: 'ok' | 'error'): void}) {
  root.className = 'wed'
  root.append(h('p', {class: 'wed-loading'}, '正在读取世界包…'))
  let manifest: Manifest, atlas: AtlasData
  try {
    manifest = await (await fetch('/world/manifest.json', {cache: 'no-cache'})).json()
    const response = await fetch('/world/' + manifest.atlas.file)
    if (!response.ok || !response.body) throw Error(`atlas HTTP ${response.status}`)
    atlas = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
  } catch (error) {
    root.replaceChildren(h('p', {class: 'adm-error', role: 'alert'}, `读取世界包失败：${(error as Error).message}`))
    return
  }

  /* ── 状态 ── */
  const landmarks = (manifest.landmarks ?? []).filter((entry) => entry.id && entry.position)
  // 地标在这个世界包里的位置（已含仓库里已烘焙的改动），用来画原位和算位移。
  const origin = new Map(landmarks.map((entry) => [entry.id, {x: entry.position[0], z: entry.position[2], y: entry.position[1], rotation: entry.rotation ?? 0}]))
  const fresh = (): WorldDraft => ({v: 1, issue: '', moves: movesFromFile(repoFile('landmark-moves')), marks: marksFromFile(repoFile('map-marks')), savedAt: 0})
  let draft = readDraft() ?? fresh()
  for (const move of draft.moves) move.name ??= landmarks.find((entry) => entry.id === move.landmark)?.name
  const repoText = () => [repoFile('landmark-moves'), repoFile('map-marks')].map((file) => (file ? fileText(file) : '')).join()
  const baseline = repoText()
  let selection: Selection = null, tool: Tool = 'select'
  const issueArea: {points: [number, number][]; title: string; body: string} = {points: [], title: '', body: ''}
  let satellite = false, satelliteOpacity = .7
  const save = () => { writeDraft(draft); paintList() }

  const moveOf = (id: string) => draft.moves.find((move) => move.landmark === id)
  const placed = (entry: Landmark) => {
    const move = moveOf(entry.id)
    return move ? {x: move.x, z: move.z, rotation: move.rotation} : {x: entry.position[0], z: entry.position[2], rotation: entry.rotation ?? 0}
  }
  function ensureMove(entry: Landmark) {
    let move = moveOf(entry.id)
    if (!move) {
      const at = placed(entry)
      move = {landmark: entry.id, name: entry.name, x: at.x, z: at.z, rotation: at.rotation, dy: 0, issue: draft.issue, note: ''}
      draft.moves.push(move)
    }
    return move
  }

  /* ── 视图 ── */
  const canvas = h('canvas', {class: 'wed-canvas', 'aria-label': '世界地图，可拖动和缩放'}) as HTMLCanvasElement
  const g = canvas.getContext('2d')!
  const first = landmarks[0]
  let cx = first ? first.position[0] : 0, cz = first ? first.position[2] : 0, scale = .6
  let w = 0, ht = 0, dpr = 1
  const water = atlas.water.map((rings) => item(rings, true)), green = atlas.green.map((rings) => item(rings, true))
  const buildings = atlas.buildings.map((ring) => item([ring], true))
  const roads = atlas.roads.map((road) => ({...item([road.p], false), c: road.c}))
  const visible = (box: Item['box'], x0: number, z0: number, x1: number, z1: number) => box[2] >= x0 && box[0] <= x1 && box[3] >= z0 && box[1] <= z1
  const toScreen = (x: number, z: number) => [w / 2 + (x - cx) * scale, ht / 2 + (z - cz) * scale]
  const toWorld = (sx: number, sy: number) => [cx + (sx - w / 2) / scale, cz + (sy - ht / 2) / scale]
  const tiles = new Map<string, HTMLImageElement>()

  function paintSatellite(x0: number, z0: number, x1: number, z1: number) {
    const nw = xz2ll(x0, z0), se = xz2ll(x1, z1)
    const zoom = Math.max(10, Math.min(19, Math.round(Math.log2(156543.03 * Math.cos(nw.lat * Math.PI / 180) * scale))))
    const n = 2 ** zoom
    const tx = (lon: number) => Math.floor((lon + 180) / 360 * n)
    const ty = (lat: number) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n) }
    const lonOf = (x: number) => x / n * 360 - 180
    const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI
    const [ax, bx, ay, by] = [tx(nw.lon), tx(se.lon), ty(nw.lat), ty(se.lat)]
    if ((bx - ax + 1) * (by - ay + 1) > 64) return
    g.globalAlpha = satelliteOpacity
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) {
      const key = `${zoom}/${y}/${x}`
      let image = tiles.get(key)
      if (!image) {
        image = new Image()
        image.onload = () => paint()
        image.src = `${SATELLITE}/${key}`
        tiles.set(key, image)
      }
      if (!image.complete || !image.naturalWidth) continue
      const a = ll2xz(latOf(y), lonOf(x)), b = ll2xz(latOf(y + 1), lonOf(x + 1))
      g.drawImage(image, a.x, a.z, b.x - a.x, b.z - a.z)
    }
    g.globalAlpha = 1
  }

  function paint() {
    if (!w) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = C.paper
    g.fillRect(0, 0, w, ht)
    const [x0, z0] = toWorld(0, 0), [x1, z1] = toWorld(w, ht)
    g.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (w / 2 - cx * scale), dpr * (ht / 2 - cz * scale))
    const px = (value: number) => value / scale
    g.fillStyle = C.green
    for (const it of green) if (visible(it.box, x0, z0, x1, z1)) g.fill(it.path, 'evenodd')
    g.fillStyle = C.water; g.strokeStyle = C.waterEdge; g.lineWidth = px(1)
    for (const it of water) if (visible(it.box, x0, z0, x1, z1)) { g.fill(it.path, 'evenodd'); g.stroke(it.path) }
    if (scale > .18) {
      g.fillStyle = C.building
      for (const it of buildings) if (visible(it.box, x0, z0, x1, z1)) g.fill(it.path)
    }
    g.lineCap = g.lineJoin = 'round'
    const zoom = Math.min(1.7, Math.max(.55, scale / .7))
    for (const pass of [0, 1]) for (const c of [3, 2, 1, 0]) {
      if ((c === 3 && (scale < .35 || !pass)) || (c === 2 && scale < .12)) continue
      g.strokeStyle = c <= 1 ? (pass ? C.major : C.majorCasing) : pass ? C.road : C.casing
      g.lineWidth = px(ROAD_PX[c][pass] * zoom)
      for (const it of roads) if (it.c === c && visible(it.box, x0, z0, x1, z1)) g.stroke(it.path)
    }
    if (satellite) paintSatellite(x0, z0, x1, z1)
    // 问题区域：折线 / 多边形
    if (issueArea.points.length) {
      g.beginPath()
      issueArea.points.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)))
      if (issueArea.points.length > 2) g.closePath()
      g.fillStyle = 'rgba(169,80,60,.18)'; g.strokeStyle = C.seal; g.lineWidth = px(2); g.setLineDash([px(6), px(4)])
      g.fill(); g.stroke(); g.setLineDash([])
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.textAlign = 'center'; g.textBaseline = 'middle'
    const label = (text: string, x: number, y: number, color = C.ink, size = 12) => {
      g.font = `600 ${size}px "Noto Serif SC","Songti SC",serif`
      g.lineWidth = 3; g.strokeStyle = C.halo; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y)
    }
    for (const entry of landmarks) {
      const at = placed(entry), [sx, sy] = toScreen(at.x, at.z)
      if (sx < -40 || sy < -40 || sx > w + 40 || sy > ht + 40) continue
      const chosen = selection?.type === 'landmark' && selection.id === entry.id, moved = !!moveOf(entry.id)
      if (moved) {
        const from = origin.get(entry.id)!, [ox, oy] = toScreen(from.x, from.z)
        g.strokeStyle = 'rgba(42,48,44,.45)'; g.setLineDash([4, 3]); g.lineWidth = 1.2
        g.beginPath(); g.arc(ox, oy, 5, 0, Math.PI * 2); g.moveTo(ox, oy); g.lineTo(sx, sy); g.stroke(); g.setLineDash([])
      }
      const r = chosen ? 9 : 6, yaw = at.rotation * Math.PI / 180
      // 朝向：模型本地 -z（北）转 rotation 度后的方向
      g.strokeStyle = moved ? C.seal : C.jade; g.lineWidth = 2
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx - Math.sin(yaw) * (r + 9), sy - Math.cos(yaw) * (r + 9)); g.stroke()
      g.fillStyle = moved ? C.seal : C.jade
      g.beginPath(); g.arc(sx, sy, r, 0, Math.PI * 2); g.fill()
      if (chosen) { g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.stroke() }
      if (chosen || scale > .45) label(entry.name ?? entry.id, sx, sy + r + 10, moved ? C.seal : C.jade)
    }
    for (const mark of draft.marks) {
      const [sx, sy] = toScreen(mark.x, mark.z)
      if (sx < -30 || sy < -30 || sx > w + 30 || sy > ht + 30) continue
      const chosen = selection?.type === 'mark' && selection.id === mark.id
      g.fillStyle = MARK_COLOR[mark.kind] ?? C.seal
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx - 7, sy - 12); g.arc(sx, sy - 14, 7, Math.PI * .8, Math.PI * .2); g.closePath(); g.fill()
      g.strokeStyle = chosen ? '#fff' : 'rgba(0,0,0,.25)'; g.lineWidth = chosen ? 2.5 : 1; g.stroke()
      if (chosen || scale > .3) label(mark.name || MARK_LABEL[mark.kind], sx, sy + 9, MARK_COLOR[mark.kind])
    }
    for (const [x, z] of issueArea.points) {
      const [sx, sy] = toScreen(x, z)
      g.fillStyle = '#fff'; g.strokeStyle = C.seal; g.lineWidth = 2
      g.beginPath(); g.arc(sx, sy, 4.5, 0, Math.PI * 2); g.fill(); g.stroke()
    }
    scaleBar.textContent = `${Math.round(80 / scale)} m`
  }

  /* ── 指针：拖地图、拖选中的地标或点位、点选、双指缩放 ── */
  const pointers = new Map<number, {x: number; y: number}>()
  let drag: {kind: 'pan' | 'object'; startX: number; startY: number; moved: boolean; cx: number; cz: number} | null = null
  let pinch: {d: number; scale: number} | null = null
  const local = (event: PointerEvent | WheelEvent) => { const rect = canvas.getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top] }
  function hit(sx: number, sy: number): Selection {
    const radius = matchMedia('(pointer:coarse)').matches ? 22 : 14
    let best: Selection = null, bestD = radius
    for (const mark of draft.marks) {
      const [mx, my] = toScreen(mark.x, mark.z), d = Math.hypot(mx - sx, my - 10 - sy)
      if (d < bestD) { bestD = d; best = {type: 'mark', id: mark.id} }
    }
    for (const entry of landmarks) {
      const at = placed(entry), [lx, ly] = toScreen(at.x, at.z), d = Math.hypot(lx - sx, ly - sy)
      if (d < bestD) { bestD = d; best = {type: 'landmark', id: entry.id} }
    }
    return best
  }
  const same = (a: Selection, b: Selection) => !!a && !!b && a.type === b.type && (a.type === 'issue' || (a as {id: string}).id === (b as {id: string}).id)
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId)
    const [sx, sy] = local(event)
    pointers.set(event.pointerId, {x: sx, y: sy})
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      pinch = {d: Math.hypot(a.x - b.x, a.y - b.y), scale}
      drag = null
      return
    }
    const target = tool === 'select' ? hit(sx, sy) : null
    drag = {kind: target && same(target, selection) ? 'object' : 'pan', startX: sx, startY: sy, moved: false, cx, cz}
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return
    const [sx, sy] = local(event)
    pointers.set(event.pointerId, {x: sx, y: sy})
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      scale = clampScale(pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d))
      paint()
      return
    }
    if (!drag) return
    if (!drag.moved && Math.hypot(sx - drag.startX, sy - drag.startY) < 5) return
    drag.moved = true
    if (drag.kind === 'pan') {
      cx = drag.cx - (sx - drag.startX) / scale
      cz = drag.cz - (sy - drag.startY) / scale
    } else {
      const [x, z] = toWorld(sx, sy)
      if (selection?.type === 'landmark') {
        const entry = landmarks.find((item) => item.id === (selection as {id: string}).id)!
        const move = ensureMove(entry)
        move.x = x; move.z = z
      } else if (selection?.type === 'mark') {
        const mark = draft.marks.find((item) => item.id === (selection as {id: string}).id)
        if (mark) { mark.x = x; mark.z = z }
      }
      paintForm()
    }
    paint()
  })
  const release = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return
    if (pinch) { if (pointers.size < 2) pinch = null; return }
    const done = drag
    drag = null
    if (!done) return
    if (done.kind === 'object' && done.moved) { save(); return }
    if (done.moved) return
    const [x, z] = toWorld(done.startX, done.startY)
    if (tool === 'mark') {
      const kind = (panel.querySelector<HTMLSelectElement>('[name=new-kind]')?.value ?? 'mission') as MarkKind
      const mark: MapMark = {id: nextMarkId(draft.marks, kind), kind, name: '', x, z, issue: draft.issue, note: ''}
      draft.marks.push(mark)
      select({type: 'mark', id: mark.id})
      setTool('select')
      save()
    } else if (tool === 'issue') {
      issueArea.points.push([x, z])
      select({type: 'issue'})
    } else {
      select(hit(done.startX, done.startY))
    }
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', release)
  const clampScale = (value: number) => Math.min(8, Math.max(.03, value))
  function zoomAt(factor: number, sx = w / 2, sy = ht / 2) {
    const [x, z] = toWorld(sx, sy)
    scale = clampScale(scale * factor)
    cx = x - (sx - w / 2) / scale
    cz = z - (sy - ht / 2) / scale
    paint()
  }
  canvas.addEventListener('wheel', (event) => { event.preventDefault(); const [sx, sy] = local(event); zoomAt(Math.exp(-event.deltaY * .0015), sx, sy) }, {passive: false})
  new ResizeObserver(() => {
    const rect = canvas.getBoundingClientRect()
    dpr = Math.min(2, devicePixelRatio || 1); w = rect.width; ht = rect.height
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(ht * dpr)
    paint()
  }).observe(canvas)

  /* ── 工具条、搜索 ── */
  const scaleBar = h('span', {class: 'wed-scale'})
  const toolButtons = new Map<Tool, HTMLButtonElement>()
  const toolBar = h('div', {class: 'wed-tools', role: 'toolbar', 'aria-label': '编辑工具'},
    ([['select', '选择 / 拖动'], ['mark', '加点位'], ['issue', '圈问题']] as [Tool, string][]).map(([key, text]) => {
      const button = h('button', {type: 'button', class: 'wed-tool', onclick: () => setTool(tool === key ? 'select' : key)}, text) as HTMLButtonElement
      toolButtons.set(key, button)
      return button
    }))
  function setTool(next: Tool) {
    tool = next
    for (const [key, button] of toolButtons) button.setAttribute('aria-pressed', String(key === tool))
    canvas.dataset.tool = tool
    hint.textContent = tool === 'mark' ? '在地图上点一下放点位' : tool === 'issue' ? '依次点出问题区域的角，点「生成反馈单」结束' : ''
    if (tool === 'issue') select({type: 'issue'})
  }
  const hint = h('span', {class: 'wed-hint', role: 'status'})
  const satToggle = h('label', {class: 'wed-sat'},
    h('input', {type: 'checkbox', onchange: (event: Event) => { satellite = (event.target as HTMLInputElement).checked; paint() }}), '卫星参考',
    h('input', {type: 'range', min: '0.2', max: '1', step: '0.1', value: String(satelliteOpacity), 'aria-label': '卫星图不透明度',
      oninput: (event: Event) => { satelliteOpacity = Number((event.target as HTMLInputElement).value); paint() }}))
  const search = h('input', {type: 'search', class: 'wed-search', placeholder: '搜地标、地名', 'aria-label': '搜索地标和地名'}) as HTMLInputElement
  const results = h('div', {class: 'wed-results'})
  search.addEventListener('input', () => {
    const needle = search.value.trim().toLowerCase()
    results.replaceChildren()
    if (!needle) return
    const hits: {name: string; x: number; z: number; pick?: Selection}[] = []
    for (const entry of landmarks) if ((entry.name ?? '').toLowerCase().includes(needle) || entry.id.includes(needle)) {
      const at = placed(entry); hits.push({name: `地标 · ${entry.name ?? entry.id}`, x: at.x, z: at.z, pick: {type: 'landmark', id: entry.id}})
    }
    for (const place of atlas.places) if (place.n.toLowerCase().includes(needle)) hits.push({name: place.n, x: place.x, z: place.z})
    for (const found of hits.slice(0, 8)) results.append(h('button', {type: 'button', onclick: () => {
      cx = found.x; cz = found.z; scale = Math.max(scale, .9); results.replaceChildren(); search.value = ''
      found.pick ? select(found.pick) : paint()
    }}, found.name))
  })

  /* ── 右侧（手机为下方）面板 ── */
  const panel = h('div', {class: 'wed-panel'})
  const formSlot = h('section', {class: 'wed-form', 'aria-live': 'polite'})
  const listSlot = h('section', {class: 'wed-list'})
  const issueInput = h('input', {class: 'wed-input', name: 'issue', value: draft.issue, placeholder: 'IDOK-123', autocomplete: 'off',
    oninput: (event: Event) => {
      const previous = draft.issue, next = (event.target as HTMLInputElement).value.trim().toUpperCase()
      // 条目沿用批次 issue：还空着或跟着旧批次号的一起改
      for (const entry of [...draft.moves, ...draft.marks]) if (!entry.issue || entry.issue === previous) entry.issue = next
      draft.issue = next
      save()
      if (selection?.type === 'mark') paintForm()
    }}) as HTMLInputElement
  panel.append(
    h('section', {class: 'wed-head'},
      h('label', {class: 'wed-field'}, h('span', null, '这批改动对应的 issue'), issueInput),
      h('label', {class: 'wed-field'}, h('span', null, '新点位类型'),
        h('select', {class: 'wed-input', name: 'new-kind'}, MARK_KINDS.map((kind) => h('option', {value: kind}, MARK_LABEL[kind]))))),
    formSlot, listSlot)

  const field = (label: string, control: HTMLElement, note?: string) => h('label', {class: 'wed-field'}, h('span', null, label), control, note ? h('small', null, note) : null)
  const input = (value: string | number, onInput: (value: string) => void, attrs: Record<string, unknown> = {}) =>
    h('input', {class: 'wed-input', value: String(value), ...attrs, oninput: (event: Event) => { onInput((event.target as HTMLInputElement).value); save(); paint() }})
  const textarea = (value: string, onInput: (value: string) => void, placeholder: string) => {
    const node = h('textarea', {class: 'wed-input', rows: '2', placeholder, oninput: (event: Event) => { onInput((event.target as HTMLTextAreaElement).value); save() }}) as HTMLTextAreaElement
    node.value = value
    return node
  }
  const previewLink = (target: {x: number; z: number; y?: number}) =>
    h('a', {class: 'adm-btn adm-btn--jade', href: previewUrl(target), target: '_blank', rel: 'noopener'}, '在游戏里预览')

  function select(next: Selection) {
    selection = next
    paintForm()
    paint()
  }
  function paintForm() {
    formSlot.replaceChildren()
    if (!selection) {
      formSlot.append(h('p', {class: 'wed-empty'}, '点地图上的绿色圆点选中地标，再拖动它；或用「加点位」「圈问题」。'))
      return
    }
    if (selection.type === 'landmark') {
      const entry = landmarks.find((item) => item.id === (selection as {id: string}).id)
      if (!entry) return
      const from = origin.get(entry.id)!, move = moveOf(entry.id), at = placed(entry)
      const shift = Math.hypot(at.x - from.x, at.z - from.z)
      formSlot.append(
        h('h3', null, entry.name ?? entry.id), h('p', {class: 'wed-sub'}, h('code', null, entry.id), ` · 分块 ${tileKey(manifest.chunks, at.x, at.z) ?? '—'}`),
        h('p', {class: shift > MAX_SHIFT ? 'wed-warn' : 'wed-sub'}, `离原位 ${shift.toFixed(1)} m`, shift > MAX_SHIFT ? `，超过 ${MAX_SHIFT} m 上限` : ''),
        field('朝向（度，顺时针为负）', input(at.rotation, (value) => { ensureMove(entry).rotation = Number(value) || 0 }, {type: 'number', step: '1', min: '-180', max: '360'})),
        field('高度调整（米）', input(move?.dy ?? 0, (value) => { ensureMove(entry).dy = Number(value) || 0 }, {type: 'number', step: '0.1'}), '正数抬高；只改摆放高度，地面不跟着变'),
        field('说明（必填）', textarea(move?.note ?? '', (value) => { ensureMove(entry).note = value }, '例：桂林站整体偏东约 8 m，对照卫星图挪回站前广场')),
        h('div', {class: 'wed-actions'}, previewLink({x: at.x, z: at.z, y: from.y}),
          move ? h('button', {type: 'button', class: 'adm-btn adm-btn--ghost', onclick: () => {
            draft.moves = draft.moves.filter((item) => item !== move); save(); select(selection)
          }}, '撤销改动') : null),
        h('small', {class: 'wed-sub'}, '缩放需要重做模型，这里不改；拖动地标前先点一下选中。'))
      return
    }
    if (selection.type === 'mark') {
      const mark = draft.marks.find((item) => item.id === (selection as {id: string}).id)
      if (!mark) return
      formSlot.append(
        h('h3', null, mark.name || MARK_LABEL[mark.kind]), h('p', {class: 'wed-sub'}, h('code', null, mark.id), ` · 分块 ${tileKey(manifest.chunks, mark.x, mark.z) ?? '—'}`),
        field('类型', (() => {
          const node = h('select', {class: 'wed-input', onchange: (event: Event) => { mark.kind = (event.target as HTMLSelectElement).value as MarkKind; save(); paint() }},
            MARK_KINDS.map((kind) => h('option', {value: kind}, MARK_LABEL[kind]))) as HTMLSelectElement
          node.value = mark.kind
          return node
        })()),
        field('名称（玩家看得到）', input(mark.name, (value) => { mark.name = value }, {maxlength: '24', placeholder: '例：象鼻山拍照点'})),
        field('朝向（度，0 = 朝北）', input(mark.yaw ?? '', (value) => { mark.yaw = value === '' ? undefined : Number(value) }, {type: 'number', step: '5', min: '0', max: '359'})),
        field('触发半径（米）', input(mark.radius ?? 6, (value) => { mark.radius = Number(value) || 6 }, {type: 'number', step: '1', min: '2', max: '50'})),
        field('issue', input(mark.issue, (value) => { mark.issue = value.trim().toUpperCase() }, {placeholder: 'IDOK-123'})),
        field('说明（必填）', textarea(mark.note, (value) => { mark.note = value }, '例：外卖任务的取餐点，店门口人行道上')),
        h('div', {class: 'wed-actions'}, previewLink(mark),
          h('button', {type: 'button', class: 'adm-btn adm-btn--danger', onclick: () => {
            draft.marks = draft.marks.filter((item) => item !== mark); save(); select(null)
          }}, '删除点位')),
        h('small', {class: 'wed-sub'}, '学校范围是安静区，不放任务点。'))
      return
    }
    const points = issueArea.points
    const tileSet = [...new Set(points.map(([x, z]) => tileKey(manifest.chunks, x, z)).filter(Boolean))]
    const submit = h('button', {type: 'button', class: 'adm-btn adm-btn--seal', onclick: submitIssue}, '生成反馈单') as HTMLButtonElement
    const ready = () => { submit.disabled = !points.length || !issueArea.title.trim() }
    ready()
    formSlot.append(
      h('h3', null, '问题区域'),
      h('p', {class: 'wed-sub'}, points.length ? `${points.length} 个点 · 分块 ${tileSet.join('、') || '—'}` : '用「圈问题」在地图上点出范围（一个点也行）'),
      field('标题', input(issueArea.title, (value) => { issueArea.title = value; ready() }, {maxlength: '40', placeholder: '例：解放桥东头地面破洞'})),
      field('描述', textarea(issueArea.body, (value) => { issueArea.body = value }, '看到了什么、应该是什么样')),
      h('div', {class: 'wed-actions'},
        submit,
        points.length ? h('button', {type: 'button', class: 'adm-btn adm-btn--ghost', onclick: () => { points.pop(); select({type: 'issue'}) }}, '撤销一个点') : null,
        points.length ? h('button', {type: 'button', class: 'adm-btn adm-btn--ghost', onclick: () => { points.length = 0; select({type: 'issue'}) }}, '清空') : null))
  }

  async function submitIssue() {
    const points = issueArea.points
    if (!points.length) return
    const x = points.reduce((sum, [px]) => sum + px, 0) / points.length, z = points.reduce((sum, [, pz]) => sum + pz, 0) / points.length
    const {lat, lon} = xz2ll(x, z)
    const ring = points.map(([px, pz]) => { const ll = xz2ll(px, pz); return `[${ll.lon.toFixed(7)},${ll.lat.toFixed(7)}]` })
    const tileSet = [...new Set(points.map(([px, pz]) => tileKey(manifest.chunks, px, pz)).filter(Boolean))]
    const body = [issueArea.body.trim(), '', '— 世界编辑器标注 —', `分块：${tileSet.join('、')}`, `中心：${lon.toFixed(6)}, ${lat.toFixed(6)}（世界 x ${x.toFixed(1)} m, z ${z.toFixed(1)} m）`,
      `范围（经纬度）：[${ring.join(',')}]`, `预览：${previewUrl({x, z})}`].join('\n')
    try {
      const post = async (path: string, data: object) => {
        const response = await fetch('/api/' + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)})
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw Error(result.error?.message ?? `请求失败（${response.status}）`)
        return result
      }
      const {id} = await post('feedback', {lat, lon, view: null, heading: null, landmark_id: null, kind: BUG, title: issueArea.title.trim(), body})
      await post(`feedback/${id}/submit`, {body})
      ui.toast('已生成反馈单')
      points.length = 0; issueArea.title = ''; issueArea.body = ''
      setTool('select')
      select(null)
      formSlot.prepend(h('p', {class: 'wed-ok'}, '反馈单已提交：', h('a', {href: `?view=feedback&id=${encodeURIComponent(id)}`}, '打开查看')))
    } catch (error) {
      ui.toast(`生成失败：${(error as Error).message}`, 'error')
    }
  }

  function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], {type: 'application/json'}))
    const link = h('a', {href: url, download: `${name}.json`}) as HTMLAnchorElement
    document.body.append(link); link.click(); link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function paintList() {
    const issues = problems(draft, origin)
    const files = [
      {name: 'landmark-moves', count: draft.moves.length, text: draft.moves.length ? fileText(movesFile(draft.moves, manifest.chunks)) : ''},
      {name: 'map-marks', count: draft.marks.length, text: draft.marks.length ? fileText(marksFile(draft.marks, manifest.chunks)) : ''},
    ]
    const dirty = files.map((file) => file.text).join() !== baseline
    listSlot.replaceChildren(
      h('h3', null, '改动与提交'),
      draft.moves.length || draft.marks.length
        ? h('ul', {class: 'wed-items'},
          draft.moves.map((move) => h('li', null, h('button', {type: 'button', onclick: () => focus(move.x, move.z, {type: 'landmark', id: move.landmark})},
            h('i', {class: 'wed-dot', style: `background:${C.seal}`}), `地标 · ${move.name ?? move.landmark}`))),
          draft.marks.map((mark) => h('li', null, h('button', {type: 'button', onclick: () => focus(mark.x, mark.z, {type: 'mark', id: mark.id})},
            h('i', {class: 'wed-dot', style: `background:${MARK_COLOR[mark.kind]}`}), `${MARK_LABEL[mark.kind]} · ${mark.name || mark.id}`))))
        : h('p', {class: 'wed-empty'}, '还没有改动。'),
      ...(issues.length ? [h('ul', {class: 'wed-problems', role: 'alert'}, issues.map((text) => h('li', null, text)))] : []),
      h('div', {class: 'wed-actions'},
        files.map((file) => h('button', {type: 'button', class: 'adm-btn', disabled: !dirty || !file.count || issues.length > 0,
          onclick: () => download(file.name, file.text)}, `下载 ${file.name}.json`)),
        h('a', {class: 'adm-btn adm-btn--ghost', href: previewUrl({x: cx, z: cz}), target: '_blank', rel: 'noopener',
          onclick: (event: Event) => { (event.currentTarget as HTMLAnchorElement).href = previewUrl({x: cx, z: cz}) }}, '预览地图中心')),
      h('ol', {class: 'wed-steps'},
        h('li', null, '下载上面的文件（没有改动的那个不用下）。'),
        h('li', null, '打开 ', h('a', {href: 'https://github.com/idoknow/guilinol/upload/main/pipeline/fixes', target: '_blank', rel: 'noopener'}, 'GitHub 上传页'),
          '，把文件拖进去，选「新建分支并发起 PR」，标题写 issue 编号。'),
        h('li', null, '审核合并后，下一次世界包构建自动烘焙，随定时发版上线。')),
      h('button', {type: 'button', class: 'adm-btn adm-btn--danger wed-reset', onclick: () => {
        if (!confirm('丢弃本机草稿，回到仓库里的版本？')) return
        draft = fresh(); issueInput.value = ''; save(); select(null)
      }}, '丢弃草稿'),
      h('small', {class: 'wed-sub'}, draft.savedAt ? `草稿自动保存在本机 · ${new Date(draft.savedAt).toLocaleString('zh-CN')}` : '草稿自动保存在本机浏览器'))
  }
  function focus(x: number, z: number, pick: Selection) {
    cx = x; cz = z; scale = Math.max(scale, .9)
    select(pick)
    canvas.parentElement!.scrollIntoView({block: 'nearest', behavior: 'smooth'})
  }

  root.replaceChildren(
    h('div', {class: 'wed-map'}, canvas, h('div', {class: 'wed-overlay'}, toolBar, hint),
      h('div', {class: 'wed-find'}, search, results),
      h('div', {class: 'wed-corner'}, satToggle, scaleBar,
        h('button', {type: 'button', class: 'wed-zoom', 'aria-label': '放大', onclick: () => zoomAt(1.5)}, '+'),
        h('button', {type: 'button', class: 'wed-zoom', 'aria-label': '缩小', onclick: () => zoomAt(1 / 1.5)}, '−'))),
    panel)
  setTool('select')
  paintForm()
  paintList()
}
