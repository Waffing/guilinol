// 龟龟打车的画面件（IDOK-840）：车牌签（派车 / 到了）、上车朱印、转场画。样式在 taxi-ride.css，只用 theme.css 令牌。
import './taxi-ride.css'
import {registerPageUI} from '../capture-page'

/** 品牌小像：俯视的小龟，24 网格刻线，颜色跟 currentColor。地图和转场也用它。 */
export const TURTLE_SVG = `<svg class="tx-turtle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.6c3.4 0 5.4 2.6 5.4 6s-2 6.2-5.4 6.2-5.4-2.8-5.4-6.2 2-6 5.4-6z"/><path d="m12 9.6 2.3 1.5v2.8L12 15.4l-2.3-1.5v-2.8z"/><path d="M12 6.6v3M14.3 11.1l2.6-1.2M14.3 13.9l2.3 1.6M12 15.4v3.4M9.7 13.9l-2.3 1.6M9.7 11.1 7.1 9.9"/><path d="M10.3 6.8c-.5-2.4.3-4.1 1.7-4.1s2.2 1.7 1.7 4.1"/><path d="m16.3 8.4 2.9-1.7M7.7 8.4 4.8 6.7M16.4 17.2l2.1 2.1M7.6 17.2l-2.1 2.1M12 18.8v2"/></svg>`

export interface TaxiUi {
  coming(plate:string,metres:number):void
  ready(plate:string,metres:number,canBoard:boolean):void
  hide():void
  dispose():void
}

export function createTaxiUi(on:{board():void;cancel():void}):TaxiUi {
  const tag = document.createElement('section'); tag.className = 'tx-tag'; tag.dataset.taxiUi = ''; tag.hidden = true
  tag.setAttribute('aria-label','龟龟打车')
  tag.innerHTML = `<i class="tx-mark">${TURTLE_SVG}</i><b>龟龟打车</b><span class="tx-plate ui-num"></span><span class="tx-state ui-num"></span><button type="button" data-taxi="cancel">取消</button><span class="tx-sr" aria-live="polite"></span>`
  const board = document.createElement('div'); board.className = 'tx-board'; board.dataset.taxiUi = ''; board.hidden = true
  board.innerHTML = '<button type="button" class="ui-seal-btn" data-taxi="board"><kbd class="ui-key">F</kbd>上车</button>'
  document.body.append(tag,board)
  registerPageUI(tag,true); registerPageUI(board,true)
  const plateText = tag.querySelector('.tx-plate')!, state = tag.querySelector('.tx-state')!, live = tag.querySelector('.tx-sr')!
  tag.querySelector('button')!.onclick = ()=>on.cancel()
  board.querySelector('button')!.onclick = ()=>on.board()
  let last = ''
  function show(plate:string,text:string,spoken:string,canBoard:boolean) {
    const key = plate+text+canBoard; if(key===last) return
    last = key
    plateText.textContent = plate; state.textContent = text
    if(live.textContent!==spoken) live.textContent = spoken
    tag.hidden = false; board.hidden = !canBoard
  }
  return {
    coming:(plate,metres)=>show(plate,`${Math.max(5,Math.round(metres/5)*5)} 米`,'车在路上',false),
    ready:(plate,metres,canBoard)=>show(plate,metres>12?`已到 · ${Math.round(metres/5)*5} 米`:'已到','车到了',canBoard),
    hide(){last = ''; tag.hidden = true; board.hidden = true},
    dispose(){tag.remove(); board.remove()},
  }
}

/** 桂林的山是一根根立着的：平地上陡起陡落、圆顶，所以用四次方的钟形，而不是正弦波。[位置, 半宽, 高] 循环铺满 1600 宽。 */
function ridge(peaks:readonly (readonly [number,number,number])[],foot:number) {
  let d = 'M0 220'
  for(let x = 0;x<=1600;x += 5) {
    let y = foot
    for(const [at,wide,high] of peaks) for(const copy of [at-800,at,at+800,at+1600]) {const t = (x-copy)/wide; y = Math.max(y,foot+high*Math.exp(-(t**4)-.35*t*t))}
    d += `L${x} ${(220-y).toFixed(1)}`
  }
  return d+'V220z'
}
// 三层峰林：远淡近浓，越近走得越快
const HILLS = [
  ridge([[70,34,96],[128,30,142],[205,44,84],[330,30,168],[384,38,112],[520,52,74],[610,28,134],[662,34,176],[742,40,92]],34),
  ridge([[40,46,70],[190,36,128],[252,50,86],[430,34,150],[500,46,60],[690,44,118]],26),
  ridge([[120,70,38],[360,54,64],[600,90,30]],18),
]

export interface TaxiTransit {
  progress(fraction:number,detail?:string):void
  done():Promise<void>
  /** 画面完全盖住（之后镜头可以切） */
  covered:Promise<void>
  /** 至少播完一段再收场 */
  leave():Promise<void>
  remove():void
}

/** 传送时的过场：龟龟车沿漓江边的路开过峰林，进度就是它在路上的位置。 */
export function taxiTransit(opts:{name:string;meta:string;onCancel():void}):TaxiTransit {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const root = document.createElement('section'); root.className = 'tx-transit'; root.setAttribute('role','status'); root.setAttribute('aria-label',`龟龟打车，正在前往${opts.name}`)
  root.innerHTML = `<div class="tx-sky"><i class="tx-sun"></i></div>
    ${HILLS.map((d,i)=>`<svg class="tx-hill" data-layer="${i}" viewBox="0 0 1600 220" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`).join('')}
    <div class="tx-river"></div>
    <div class="tx-road"><i></i><svg class="tx-car" viewBox="0 0 168 86" aria-hidden="true">
      <g class="tx-car-turtle"><path d="M56 20c2-13 14-17 25-17s23 5 25 17z"/><path class="tx-line" d="m66 19 5-9 10-4 10 4 5 9M71 10l10 9 10-9"/><path class="tx-skin" d="M105 18c2-8 13-11 17-5 3 4-1 8-6 8h-11zM54 20l-8 2 8 2zM62 21h9v4h-9zM92 21h9v4h-9z"/><circle cx="118" cy="14" r="1.3"/></g>
      <path class="tx-cream" d="M36 48c8-14 16-23 26-23h39c11 0 20 9 30 23z"/><path class="tx-glass" d="M46 46c6-9 12-16 19-16h15v16zM85 30h15c8 0 15 7 22 16H85z"/>
      <path class="tx-jade" d="M8 54c0-5 4-8 10-8h116c15 0 26 5 27 15v9c0 3-2 5-5 5H14c-4 0-6-2-6-5z"/><path class="tx-lamp" d="M153 56c4 1 7 3 8 7h-8z"/><text x="82" y="67">龟龟打车</text>
      <g class="tx-wheel" style="transform-origin:40px 74px"><circle cx="40" cy="74" r="11"/><path d="M40 66v16M32 74h16"/></g><g class="tx-wheel" style="transform-origin:128px 74px"><circle cx="128" cy="74" r="11"/><path d="M128 66v16M120 74h16"/></g></svg></div>
    <div class="tx-title"><small></small><b></b><span class="ui-num"></span></div><p class="tx-note" hidden></p><button type="button" class="ui-btn--line ui-btn" hidden>取消行程</button>`
  root.querySelector('.tx-title small')!.textContent = '龟龟打车'
  root.querySelector('.tx-title b')!.textContent = opts.name
  root.querySelector('.tx-title span')!.textContent = opts.meta
  const note = root.querySelector<HTMLElement>('.tx-note')!, button = root.querySelector('button')!
  document.body.append(root)
  const started = performance.now(), wait = (ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
  // 展开前先让浏览器算一次初始样式，过渡才会从头播
  root.getBoundingClientRect(); root.classList.add('in')
  // 地面动作一律拦下：过场里只有「取消行程」可以点
  const guard = (event:Event)=>{
    if(event.target instanceof Node&&button.contains(event.target)) return
    if(event.target instanceof Element&&event.target.closest('.gl-lost,.update-pill[role="alert"]')) return
    event.stopImmediatePropagation()
  }
  const events = ['keydown','pointerdown','wheel','touchstart','click']
  for(const type of events) window.addEventListener(type,guard,true)
  const slow = window.setTimeout(()=>{note.textContent = '网络较慢，正在加载…'; note.hidden = false},12000)
  const late = window.setTimeout(()=>{button.hidden = false},15000)
  button.onclick = ()=>{button.disabled = true; opts.onCancel()}
  let shown = 0, removed = false
  const draw = ()=>root.style.setProperty('--p',shown.toFixed(3))
  function remove() {
    if(removed) return
    removed = true; clearTimeout(slow); clearTimeout(late)
    for(const type of events) window.removeEventListener(type,guard,true)
    root.remove()
  }
  return {
    covered:wait(calm?60:720),
    progress(fraction){shown = Math.max(shown,Math.min(1,fraction||0)); draw()},
    // land() 结束时会调 done()；收场由打车流程自己在车就位之后做
    async done(){},
    async leave(){
      shown = 1; draw()
      await wait(Math.max(calm?0:650,(calm?600:3200)-(performance.now()-started)))
      root.classList.add('out'); await wait(calm?60:520); remove()
    },
    remove,
  }
}
