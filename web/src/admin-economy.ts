/**
 * 管理后台「金额流水」页（IDOK-934）：按玩家 UID / 账号 id 查服务端钱包、完整流水、被拒绝的提交；冲正、调整余额。
 * 接口：GET admin/economy/ledger?q=&before=、POST admin/economy/reverse {txId,note}、POST admin/economy/adjust {userId,delta,note}。
 * 后台的 h/card/api 等工具函数由 admin.ts 注入，避免继续加长 admin.ts。
 */
type Child = Node | string | number | null | undefined | false | Child[]
type Attrs = Record<string, string | number | boolean | EventListener | undefined | null>

export interface EconomyPageDeps {
  main: HTMLElement
  h: <K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]) => HTMLElementTagNameMap[K]
  card: (title: Child, body: Child | Child[], opts?: {actions?: Child | Child[]; className?: string; sub?: string}) => HTMLElement
  api: <T = any>(path: string, data?: unknown, method?: string) => Promise<T>
  toast: (text: string, kind?: 'ok' | 'error') => void
  emptyState: (text: string, hint?: string) => HTMLElement
  errorState: (error: unknown, retry?: () => void) => HTMLElement
  skeleton: (rows?: number) => HTMLElement
  /** 当前地址参数里的 `q`。 */
  query: string | null
  /** 把查询词写回地址栏（便于分享、返回）。 */
  setQuery: (q: string) => void
  userLink: (id: string, text: string) => Child
}

type Tx = {seq: number; txId: string; key: string; kind: string; source: string; delta: number; balanceAfter: number; refId: string
  clientAt: number | null; serverAt: number; actor: string | null; reversalOf: string | null; reversed: boolean; note: string}
type Reject = {key: string; kind: string; delta: number; refId: string; code: string; clientAt: number | null; serverAt: number}
type Ledger = {user: {id: string; uid: number; nickname: string}; wallet: {balance: number; guestMerged: boolean; updatedAt: number} | null; txs: Tx[]; rejects: Reject[]}

const KIND: Record<string, string> = {
  purchase: '购买', service: '服务', fine: '罚款', refund: '退款', reward: '奖励',
  opening: '期初', guest_merge: '游客合并', adjust: '后台调整', reversal: '冲正',
}
const SOURCE: Record<string, string> = {
  mission_delivery: '米粉外卖', mission_first_clear: '任务首通', mission_taxi: '出租', mission_race: '夜赛', mission_errand: '跑腿',
  spot_bounty: '观景点赏金', achievement: '成就', fishing: '钓鱼', cards: '打牌', shared_ebike_compensation: '共享电单车赔偿',
  helicopter_tour: '直升机', bus: '公交', drink: '奶茶', taxi: '打车', outfit_item: '服装', outfit_preset: '套装', ebike_model: '电动车',
  ebike_upgrade: '电动车改装', ebike_visual: '电动车外观', ebike_service: '电动车维修', cigarette_pack: '香烟', title: '称号',
  opening: '期初', guest_merge: '游客合并', adjust: '后台', reversal: '冲正',
}
const REJECT: Record<string, string> = {
  UNKNOWN_SOURCE: '未登记的来源', KIND_MISMATCH: '种类与金额方向不符', OVER_TX_CAP: '超过单笔上限', OVER_DAY_CAP: '超过每天上限',
  TOO_SOON: '间隔太短', ALREADY_CLAIMED: '已经领过', TOO_FAST: '用时不可能这么短', BAD_TIME: '时间不合理或缺证据',
  NO_PURCHASE: '没有对应的扣款', INSUFFICIENT_FUNDS: '余额不足',
}
const yuan = (v: number) => `¥${v.toLocaleString('zh-CN')}`
const when = (ms: number | null) => ms == null ? '—' : new Date(ms).toLocaleString('zh-CN', {hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'})

export function economyPage(d: EconomyPageDeps): void {
  const {h, card, api, toast} = d
  const input = h('input', {type: 'search', class: 'adm-input', placeholder: '玩家 UID 或账号 id', 'aria-label': '玩家 UID 或账号 id', value: d.query ?? '', maxlength: 64})
  const form = h('form', {class: 'adm-search', role: 'search'}, input, h('button', {class: 'adm-btn', type: 'submit'}, '查看'))
  const slot = h('div', {class: 'adm-stack'})
  form.addEventListener('submit', event => {
    event.preventDefault()
    const q = input.value.trim()
    if (!q) return
    d.setQuery(q)
    void load(q)
  })
  d.main.append(card('查找玩家', [form, h('p', {class: 'adm-sub'}, '服务端钱包是余额的唯一来源；每一笔入账、扣款、冲正都在这里。')]), slot)
  if (d.query) void load(d.query)
  else slot.append(d.emptyState('输入玩家 UID 查看流水', '也可以从「用户与权限」的用户详情跳过来'))

  let rows: Tx[] = []
  async function load(q: string, before?: number) {
    if (!before) slot.replaceChildren(d.skeleton(4))
    let data: Ledger
    try {
      data = await api<Ledger>(`admin/economy/ledger?q=${encodeURIComponent(q)}${before ? `&before=${before}` : ''}`)
    } catch (error) {
      slot.replaceChildren(d.errorState(error, () => void load(q)))
      return
    }
    rows = before ? [...rows, ...data.txs] : data.txs
    paint(q, data)
  }

  function paint(q: string, data: Ledger) {
    const {user, wallet} = data
    const summary = card(
      [d.userLink(user.id, user.nickname || '（未设置昵称）'), h('span', {class: 'adm-sub'}, ` · UID ${user.uid}`)],
      [
        h('div', {class: 'adm-now-big'}, h('b', null, wallet ? yuan(wallet.balance) : '—'), h('span', null, wallet ? '当前余额' : '还没有钱包（第一次结算时按云存档建立）')),
        wallet && h('p', {class: 'adm-sub'}, `更新于 ${when(wallet.updatedAt)}${wallet.guestMerged ? ' · 已做过游客合并' : ''}`),
        adjustForm(q, user.id),
      ],
      {className: 'adm-eco-summary'},
    )
    const table = rows.length
      ? h('div', {class: 'adm-table-wrap'}, h('table', {class: 'adm-table adm-eco-table'},
        h('thead', null, h('tr', null, ...['时间', '种类', '来源 / 引用', '金额', '余额', '备注', ''].map(t => h('th', null, t)))),
        h('tbody', null, ...rows.map(tx => h('tr', {class: tx.reversed ? 'is-reversed' : ''},
          h('td', {class: 'adm-eco-time'}, when(tx.serverAt)),
          h('td', null, KIND[tx.kind] ?? tx.kind),
          h('td', null, h('span', null, SOURCE[tx.source] ?? tx.source), h('code', {class: 'adm-eco-ref'}, tx.refId)),
          h('td', {class: `adm-eco-amt ${tx.delta > 0 ? 'is-in' : tx.delta < 0 ? 'is-out' : ''}`}, (tx.delta > 0 ? '+' : '') + tx.delta.toLocaleString('zh-CN')),
          h('td', {class: 'adm-eco-amt'}, tx.balanceAfter.toLocaleString('zh-CN')),
          h('td', {class: 'adm-eco-note'}, [tx.note, tx.actor && `操作人 ${tx.actor}`, tx.reversed && '已冲正'].filter(Boolean).join(' · ') || '—'),
          h('td', null, tx.kind !== 'reversal' && !tx.reversed && tx.delta !== 0
            ? h('button', {class: 'adm-btn adm-btn--ghost adm-btn--sm', type: 'button', onclick: (() => void reverse(q, tx)) as EventListener}, '冲正')
            : null),
        )))))
      : d.emptyState('还没有流水')
    const more = data.txs.length >= 200
      ? h('button', {class: 'adm-btn adm-btn--ghost', type: 'button', onclick: (() => void load(q, rows.at(-1)!.seq)) as EventListener}, '加载更早的流水')
      : null
    const rejects = data.rejects.length
      ? h('div', {class: 'adm-table-wrap'}, h('table', {class: 'adm-table adm-eco-table'},
        h('thead', null, h('tr', null, ...['时间', '种类', '引用', '提交金额', '原因'].map(t => h('th', null, t)))),
        h('tbody', null, ...data.rejects.map(r => h('tr', null,
          h('td', {class: 'adm-eco-time'}, when(r.serverAt)),
          h('td', null, KIND[r.kind] ?? r.kind),
          h('td', null, h('code', {class: 'adm-eco-ref'}, r.refId)),
          h('td', {class: 'adm-eco-amt'}, r.delta.toLocaleString('zh-CN')),
          h('td', null, REJECT[r.code] ?? r.code))))))
      : d.emptyState('没有被拒绝的提交')
    slot.replaceChildren(
      summary,
      card('流水', [table, more], {sub: `新到旧，共显示 ${rows.length} 笔`}),
      card('被拒绝的提交', rejects, {sub: '客户端提交但服务端没有入账的交易（最近 100 笔），可用来发现伪造请求'}),
    )
  }

  function adjustForm(q: string, userId: string) {
    const amount = h('input', {type: 'number', class: 'adm-input adm-eco-delta', step: 1, placeholder: '金额，扣款填负数', 'aria-label': '调整金额'})
    const note = h('input', {type: 'text', class: 'adm-input', maxlength: 200, placeholder: '原因（必填，写进流水）', 'aria-label': '调整原因'})
    const form = h('form', {class: 'adm-search adm-eco-adjust'}, amount, note, h('button', {class: 'adm-btn', type: 'submit'}, '调整余额'))
    form.addEventListener('submit', async event => {
      event.preventDefault()
      const delta = Number(amount.value)
      if (!Number.isSafeInteger(delta) || delta === 0) return toast('金额要是非 0 的整数', 'error')
      if (!note.value.trim()) return toast('请写调整原因', 'error')
      if (!confirm(`给这个玩家${delta > 0 ? '加' : '扣'} ${yuan(Math.abs(delta))}？`)) return
      try {
        const res = await api<{balance: number}>('admin/economy/adjust', {userId, delta, note: note.value.trim()})
        toast(`已调整，余额 ${yuan(res.balance)}`)
        void load(q)
      } catch (error) { toast(error instanceof Error ? error.message : '调整失败', 'error') }
    })
    return form
  }

  async function reverse(q: string, tx: Tx) {
    const note = prompt(`冲正这笔 ${KIND[tx.kind] ?? tx.kind} ${tx.delta > 0 ? '+' : ''}${tx.delta}？请写原因：`)
    if (note === null) return
    if (!note.trim()) return toast('请写冲正原因', 'error')
    try {
      const res = await api<{balance: number; delta: number}>('admin/economy/reverse', {txId: tx.txId, note: note.trim()})
      toast(`已冲正 ${res.delta > 0 ? '+' : ''}${res.delta}，余额 ${yuan(res.balance)}`)
      void load(q)
    } catch (error) { toast(error instanceof Error ? error.message : '冲正失败', 'error') }
  }
}
