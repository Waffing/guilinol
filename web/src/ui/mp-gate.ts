import './loading.css'
import type {MpStatus} from './mp-pref'

// 联机进场的「正在连接」（IDOK-652）：每次连上时服务端会把人放回上次退出的位置，连上之前走动都会作废，
// 所以先停住操作。进入流程不等它（弱网握手要几十秒，IDOK-575）：场景照常载入，这一层自己等、自己收，
// 等得久了先给「返回主菜单」，不会把人锁死在里面；多数慢连接再等等就能连上，「重新连接」会从头握手，所以更晚才给（IDOK-800）。
// 两个时间都从这一层露出来算起，场景载入时被进城卡盖住的那段不算。
const SLOW_MS = 8000, RETRY_MS = 20000
const BLOCKED = ['keydown','pointerdown','mousedown','wheel','touchstart','click','dblclick']

export function mountMpGate(onMenu:()=>void) {
  const root = document.createElement('div')
  root.className = 'ld-veil mp-gate'; root.hidden = true
  root.setAttribute('role','status'); root.setAttribute('aria-live','polite')
  root.innerHTML = `<section><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/><circle class="arc" cx="22" cy="22" r="19" pathLength="1" stroke-dasharray=".28 1"/></svg>
    <p></p><small></small><div class="mp-gate-actions" hidden><button class="ld-btn" type="button" data-act="retry">重新连接</button><button class="ld-btn ghost" type="button" data-act="menu">返回主菜单</button></div></section>`
  document.body.append(root)
  const title = root.querySelector('p')!, note = root.querySelector('small')!, actions = root.querySelector<HTMLElement>('.mp-gate-actions')!
  const retry = root.querySelector<HTMLButtonElement>('[data-act="retry"]')!
  let status:MpStatus|null = null, since = 0, timer = 0, shown = false
  retry.onclick = ()=>{since = performance.now(); window.dispatchEvent(new Event('glol:mp-reconnect')); sync()}
  root.querySelector<HTMLButtonElement>('[data-act="menu"]')!.onclick = ()=>{onMenu(); sync()}

  // 进城卡、传送雾幕、主菜单、弹窗（登录、联机受限）都在自己管输入，别叠上去
  const covered = ()=>'home' in document.body.dataset||[1,2].includes(window.__loading?.level ?? 0)||!!document.querySelector('dialog[open]')
  const buttons = ()=>actions.hidden?[]:Array.from(actions.querySelectorAll('button')).filter(button=>!button.hidden)
  const block = (event:Event)=>{
    if(!shown) return
    const own = event.target instanceof Element?event.target.closest('.mp-gate button'):null
    if(event instanceof KeyboardEvent) {
      // 聚焦在按钮上时也只放行回车 / 空格，快捷键（M、J…）照样停住；Tab 只在这两个按钮之间走
      if(own&&(event.code==='Enter'||event.code==='Space')) return
      if(event.code==='Tab') {
        event.preventDefault()
        const list = buttons(), at = list.indexOf(own as HTMLButtonElement)
        if(list.length) list[at<0?0:(at+(event.shiftKey?-1:1)+list.length)%list.length].focus()
      }
    } else if(own) return
    event.stopImmediatePropagation()
  }
  function show(on:boolean) {
    if(on===shown) return
    shown = on; root.hidden = !on
    document.body.toggleAttribute('data-mp-joining',on)
    if(on){
      since = performance.now()
      if(document.pointerLockElement) document.exitPointerLock?.()
      ;(document.activeElement as HTMLElement|null)?.blur?.()
      requestAnimationFrame(()=>root.classList.toggle('in',shown))
    } else root.classList.remove('in')
  }
  function sync() {
    const joining = !!status?.joining
    if(joining&&!timer) timer = window.setInterval(sync,150)
    if(!joining&&timer){clearInterval(timer); timer = 0}
    show(joining&&!covered())
    if(joining) {
      const halted = !!status?.halted, replaced = status?.state==='replaced', waited = shown?performance.now()-since:0, slow = waited>SLOW_MS
      root.classList.toggle('halted',halted)
      const heading = replaced?'已在其他设备联机':halted?'没有连上':'正在连接'
      const text = replaced?'同一账号只能在一台设备联机':halted?'请重新连接，或先返回主菜单':slow?'网络较慢，仍在尝试…':'连上后会回到你上次的位置'
      if(title.textContent!==heading) title.textContent = heading
      if(note.textContent!==text) note.textContent = text
      actions.hidden = !halted&&!slow
      retry.hidden = !halted&&waited<=RETRY_MS
    }
  }
  BLOCKED.forEach(type=>window.addEventListener(type,block,{capture:true,passive:type==='wheel'||type==='touchstart'}))
  window.addEventListener('glol:mp-status',event=>{status = (event as CustomEvent<MpStatus>).detail; sync()})
}
