import {brandOf,rules} from '../smoke/data'
/**
 * Universal Shop / Wardrobe / Service UI Skeleton (`web/src/ui/shop-overlay.ts`).
 *
 * Strictly aligned with:
 *  - docs/style.md Phase 2 桂林街头 (asphalt black, osmanthus gold, Lijiang jade, alert red, tabular-nums)
 *  - docs/commerce-shops-spec.md §2.3 & §2.4 (atomic purchase, in-flight button disable, already-owned -> equip/select,
 *    preview rollback on close, 360° drag orbit + zoom forwarding, 1280x720 / 390x844 / 844x390 zero-overlap).
 *  - IDOK-674 R2 自由穿搭试衣台: clothing shop and pocket wardrobe keep one cross-slot try-on draft (`previewDraft`), so a
 *    top picked under 上衣 stays on while trousers are tried under 下装. The stage-foot bar shows the draft and offers
 *    随机混搭 / 还原 / 穿上这套; the drawer gets a one-row style filter; outfit cards show a fabric + two-tone craft swatch
 *    read from TOP_CRAFT / BOTTOM_CRAFT with short style / cut tags instead of the long description.
 */

import './shop-overlay.css'
import {
  BOTTOM_CRAFT,
  DEFAULT_EQUIPPED_OUTFIT,
  EBIKE_SERVICE_CATALOG,
  EBIKE_UPGRADE_CATALOG,
  EBIKE_VISUAL_CATALOG,
  isEbikeVisualApplied,
  OUTFIT_ITEMS,
  OUTFIT_ITEMS_BY_ID,
  OUTFIT_PRESETS,
  PERSONAL_EBIKE_LIST,
  PERSONAL_EBIKE_MODELS,
  TOP_CRAFT,
  calcFullServiceCost,
  type BottomCraft,
  type EquippedOutfit,
  type GarmentFabric,
  type OutfitItemDef,
  type OutfitSlot,
  type PersistedEbikeVisual,
  type PersonalEbikeModelId,
  type TopCraft,
} from '../game/catalog'
import {
  equipOutfit,
  equipOutfitItem,
  equipOutfitPreset,
  executePurchase,
  quotePurchasePrice,
  selectActivePersonalVehicle,
  setAutoHelmetOnRide,
  type CatalogItemType,
} from '../game/commerce'
import {getShop, type ShopTriggerDef} from '../game/shops'
import {emit, getState, onState, setActiveShop, type GameState} from '../game/state'

export type ShopOverlayMode = 'smoke' | 'shop' | 'service' | 'wardrobe' | 'garage'
export type ShopCloseReason = 'user' | 'esc' | 'fly' | 'teleport' | 'testride'

export interface ShopOverlayHooks {
  onBeforeOpen?: (shop: ShopTriggerDef | null, mode: ShopOverlayMode) => void
  onAfterClose?: (shopId: string, reason: ShopCloseReason) => void
  onOrbitDrag?: (dx: number, dy: number) => void
  onOrbitZoom?: (delta: number) => void
  onPreviewOutfit?: (equipped: EquippedOutfit) => void
  onPreviewRollback?: (equipped: EquippedOutfit) => void
  onPreviewEbike?: (preview: {modelId: PersonalEbikeModelId; visual: PersistedEbikeVisual}) => void
  onStartTestRide?: (shopId: string, modelId: PersonalEbikeModelId) => void
  onSummonVehicle?: (vehicleId?: string) => void
}

interface RenderCard {
  key: string
  itemType: CatalogItemType
  itemId: string
  name: string
  desc: string
  price: number
  owned: boolean
  active: boolean
  swatchHex?: string
  specs?: {label: string; valueText: string; ratio: number}[]
  testRideModelId?: PersonalEbikeModelId
  targetVehicleId?: string
  disabledReason?: string
  /** Outfit cards only: style bucket (`null` = 百搭 such as 不戴头饰, shown under every filter). */
  styleId?: OutfitStyleId | null
  /** Outfit cards only: short style / fabric / cut tags rendered instead of `desc`. */
  tags?: string[]
  /** Outfit cards only: craft swatch markup. */
  craftHtml?: string
  /** Outfit cards only: part of the try-on draft but not what is worn right now. */
  inDraft?: boolean
}

export interface ShopOverlayHandle {
  root: HTMLElement
  openShop: (shopId: string, initialTab?: string) => boolean
  openServiceBay: (shopId: string) => boolean
  openSmoke: (message?:string) => boolean
  openWardrobe: () => boolean
  openGarage: () => boolean
  close: (reason?: ShopCloseReason) => void
  isOpen: () => boolean
  dispose: () => void
}

const SLOT_LABELS: Record<OutfitSlot, string> = {
  top: '上衣',
  bottom: '下装',
  shoes: '鞋履',
  hat: '头饰',
  bag: '背饰',
}

function fmtMoney(n: number): string {
  return `¥${Math.max(0, Math.trunc(n)).toLocaleString('zh-CN')}`
}

const OUTFIT_SLOTS: readonly OutfitSlot[] = ['top', 'bottom', 'shoes', 'hat', 'bag']

const sameOutfit = (a: Readonly<EquippedOutfit>, b: Readonly<EquippedOutfit>): boolean =>
  OUTFIT_SLOTS.every(slot => a[slot] === b[slot])

// ---------- 风格筛选：按单品 id 家族 / 初始造型归类，新单品照命名约定自动入桶，兜底读面料 ----------

export type OutfitStyleId = 'street' | 'casual' | 'retro' | 'tech' | 'guochao' | 'commute' | 'sport'
type StyleFilter = 'all' | OutfitStyleId

const OUTFIT_STYLES: readonly {id: OutfitStyleId; label: string}[] = [
  {id: 'street', label: '街头'},
  {id: 'casual', label: '休闲'},
  {id: 'retro', label: '复古'},
  {id: 'tech', label: '机能'},
  {id: 'guochao', label: '国潮'},
  {id: 'commute', label: '通勤'},
  {id: 'sport', label: '运动'},
]
const STYLE_LABEL = Object.fromEntries(OUTFIT_STYLES.map(st => [st.id, st.label])) as Record<OutfitStyleId, string>

/** `<slot>_<family>_<name>` families. */
const STYLE_BY_FAMILY: Readonly<Record<string, OutfitStyleId>> = {
  default: 'casual', guilin: 'street', linen: 'casual', rider: 'tech', lijiang: 'tech', night: 'tech',
  guochao: 'guochao', traffic: 'commute',
}
/** `<slot>_starter_<look>` pieces from lib/avatar looks. */
const STYLE_BY_LOOK: Readonly<Record<string, OutfitStyleId>> = {
  sport: 'street', outdoor: 'casual', chinese: 'tech', office: 'commute', campus: 'sport', hoodie: 'street',
  shell: 'tech', denim: 'retro', plaid: 'retro', knit: 'retro', track: 'sport',
}

function craftOf(id: string): TopCraft | BottomCraft | undefined {
  return TOP_CRAFT[id] ?? BOTTOM_CRAFT[id]
}

/**
 * Shop label + CSS pattern slug per R1 fabric id. Only the key mirrors the catalog enum; the DOM, the CSS and the copy
 * use the neutral slug / Chinese name (the heavy nylon weave shows as 高强尼龙 / `nylon`).
 */
const FABRIC_INFO: Readonly<Record<GarmentFabric, {label: string; pattern: string}>> = {
  jersey: {label: '棉针织', pattern: 'jersey'},
  fleece: {label: '抓绒', pattern: 'fleece'},
  linen: {label: '亚麻', pattern: 'linen'},
  twill: {label: '斜纹', pattern: 'twill'},
  denim: {label: '牛仔', pattern: 'denim'},
  rib: {label: '罗纹', pattern: 'rib'},
  corduroy: {label: '灯芯绒', pattern: 'corduroy'},
  ripstop: {label: '防撕格', pattern: 'ripstop'},
  ballistic: {label: '高强尼龙', pattern: 'nylon'},
  suiting: {label: '精纺呢', pattern: 'suiting'},
  crepe: {label: '垂感绉', pattern: 'crepe'},
  softshell: {label: '软壳', pattern: 'softshell'},
  // R4-Final: the R3 fabrics get their own swatch weaves (no borrowed linen / ripstop / crepe patterns)
  canvas: {label: '帆布', pattern: 'canvas'},
  check: {label: '格纹呢', pattern: 'check'},
  pique: {label: '珠地', pattern: 'pique'},
}
const fabricPattern = (craft: TopCraft | BottomCraft | undefined): string => (craft ? FABRIC_INFO[craft.fabric].pattern : 'plain')

function styleFromCraft(craft: TopCraft | BottomCraft | undefined): OutfitStyleId {
  if (!craft) return 'casual'
  if ('motif' in craft && (craft.motif === 'cloud' || craft.placket === 'pankou')) return 'guochao'
  const pattern = fabricPattern(craft)
  if (pattern === 'nylon' || pattern === 'ripstop' || pattern === 'softshell') return 'tech'
  if (pattern === 'denim' || pattern === 'corduroy') return 'retro'
  if (pattern === 'suiting') return 'commute'
  if (pattern === 'fleece') return 'street'
  return 'casual'
}

/** Style bucket of a shop item; `null` for the bare 不戴头饰 / 不背包 options that go with everything. */
export function outfitStyleOf(item: OutfitItemDef): OutfitStyleId | null {
  if (item.style && item.style in STYLE_LABEL) return item.style as OutfitStyleId
  if (item.id.endsWith('_none')) return null
  const [, family = '', look = ''] = item.id.split('_')
  if (family === 'starter' && STYLE_BY_LOOK[look]) return STYLE_BY_LOOK[look]
  if (STYLE_BY_FAMILY[family]) return STYLE_BY_FAMILY[family]
  return styleFromCraft(craftOf(item.id))
}

// ---------- 工艺色卡：主色 + 撞色角 + 明线，面料纹样走 CSS data-fabric ----------

/** Resolves a craft tone spec ('#rrggbb' or '~k' = base x k) against the piece's base colour. */
function toneHex(spec: string | undefined, base: string): string {
  if (!spec) return base
  if (spec.startsWith('#')) return spec
  const k = Number(spec.slice(1))
  if (!spec.startsWith('~') || !Number.isFinite(k)) return base
  const n = parseInt(base.slice(1), 16)
  const ch = (shift: number) => Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * k)))
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`
}

function lumaOf(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
}

function topCraftTags(c: TopCraft): string[] {
  const cut =
    c.layer === 'vest' ? '叠穿马甲'
    : c.layer === 'shirt' ? '叠穿'
    : c.shoulder === 'armor' ? '护肩'
    : c.neck === 'varsity' ? '棒球领'
    : c.placket === 'cross' ? '斜襟'
    : c.placket === 'halfzip' ? '半拉链'
    : c.neck === 'polo' ? 'Polo领'
    : c.neck === 'boat' ? '船领'
    : c.shoulder === 'sleevePanel' ? '拼色袖'
    : c.placket === 'snaps' ? '按扣'
    : c.neck === 'mandarin' ? '立领'
    : c.neck === 'funnel' ? '高领'
    : c.neck === 'camp' ? '开领'
    : c.shoulder === 'drop' ? '落肩'
    : c.shoulder === 'raglan' ? '插肩'
    : c.shoulder === 'yokePanel' ? '拼色肩'
    : c.placket === 'openButtons' ? '开衫'
    : c.placket === 'zip' ? '拉链衫'
    : c.placket === 'buttons' ? '门襟扣'
    : c.neck === 'rib' ? '圆领' : ''
  const detail =
    c.placket === 'pankou' || c.placket === 'cross' ? '盘扣'
    : c.motif === 'patch' ? '毛绒贴布'
    : c.motif === 'graphic' ? '印花'
    : c.stripes === 'breton' ? '海魂条'
    : c.stripes === 'tipping' ? '罗纹条'
    : c.pocket === 'utility' ? '多袋'
    : c.pocket === 'welt' ? '嵌线袋'
    : c.motif === 'cloud' ? '云纹'
    : c.motif === 'emblem' ? '绣标'
    : c.motif === 'karst' ? '山水印'
    : c.motif === 'cable' ? '绞花'
    : c.motif === 'badge' ? '徽章'
    : c.stripes === 'vestband' || c.stripes === 'geo' ? '反光条'
    : c.stripes === 'sleeve2' || c.stripes === 'side' ? '撞色条'
    : c.pocket === 'kangaroo' ? '袋鼠兜'
    : c.pocket === 'cargo' ? '工装袋'
    : c.pocket === 'zipchest' ? '拉链胸袋'
    : c.pocket === 'flaps' ? '盖袋'
    : c.pocket === 'chest' ? '胸袋' : ''
  return [FABRIC_INFO[c.fabric].label, cut, detail].filter(Boolean)
}

function bottomCraftTags(c: BottomCraft): string[] {
  const fit =
    c.length === 'short' ? '短裤'
    : c.length === 'knee' ? '五分'
    : c.length === 'crop' ? '九分'
    : (c.cut?.flare ?? 0) >= 0.15 ? '阔腿'
    : c.hem === 'rib' || c.hem === 'elastic' ? '束脚'
    : c.front === 'pleats' ? '双褶'
    : c.front === 'crease' ? '烫线'
    : (c.cut?.taper ?? 0) >= 0.03 ? '锥形' : '直筒'
  const detail =
    c.knee === 'armor' ? '护膝'
    : c.knee === 'accordion' ? '风琴褶'
    : c.hem === 'selvedge' ? '赤耳'
    : c.hem === 'fray' ? '毛边'
    : c.hem === 'split' ? '开衩'
    : c.front === 'sash' ? '系带'
    : c.pocket === 'slantzip' ? '拉链袋'
    : c.pocket === 'welt' ? '嵌线袋'
    : c.side === 'reflect' || c.side === 'pipingReflect' ? '反光条'
    : c.pocket === 'cargo' || c.pocket === 'cargoFront' ? '工装袋'
    : c.pocket === 'zip' ? '拉链袋'
    : c.pocket === 'jeans' ? '五袋'
    : c.side === 'piping' ? '侧嵌条'
    : c.side === 'stripe2' ? '双侧条'
    : c.block !== 'none' ? '拼色'
    : c.knee === 'darts' ? '膝省'
    : c.knee === 'panel' ? '拼膝'
    : c.knee === 'fade' ? '磨白'
    : c.hem === 'turnup' ? '卷边'
    : c.drape >= 0.5 ? '垂坠' : ''
  return [FABRIC_INFO[c.fabric].label, fit, detail].filter(Boolean)
}

/** Style tag first, then fabric / cut / one standout detail. */
function outfitItemTags(item: OutfitItemDef, styleId: OutfitStyleId | null): string[] {
  const head = styleId ? STYLE_LABEL[styleId] : '百搭'
  const top = TOP_CRAFT[item.id]
  if (top) return [head, ...topCraftTags(top)]
  const bottom = BOTTOM_CRAFT[item.id]
  if (bottom) return [head, ...bottomCraftTags(bottom)]
  return [head]
}

/** R4-Final: one-character part name drawn faintly inside an empty slot swatch (帽 / 包 read without the chip name). */
const SLOT_GLYPHS: Readonly<Record<OutfitSlot, string>> = {top: '衣', bottom: '裤', shoes: '鞋', hat: '帽', bag: '包'}

function craftSwatchHtml(item: OutfitItemDef | undefined, extraClass = '', slot?: OutfitSlot): string {
  if (!item || item.id.endsWith('_none')) {
    const glyph = SLOT_GLYPHS[(slot ?? item?.slot) as OutfitSlot] ?? ''
    return `<span class="shop-craft${extraClass}" data-fabric="none"${glyph ? ` data-glyph="${glyph}"` : ''} aria-hidden="true"></span>`
  }
  const craft = craftOf(item.id)
  const base = item.colorHex
  const accent = item.accentHex ?? toneHex(craft?.detail ?? '~.72', base)
  const stitch = toneHex(craft?.stitch ?? '~1.25', base)
  return `<span class="shop-craft${extraClass}" data-fabric="${fabricPattern(craft)}" style="--craft-base:${base};--craft-accent:${accent};--craft-stitch:${stitch}" aria-hidden="true"></span>`
}

/** Set swatch: top / bottom / shoes bands with the top piece's fabric and accent. */
function presetSwatchHtml(items: Readonly<EquippedOutfit>): string {
  const top = OUTFIT_ITEMS_BY_ID[items.top]
  const bottom = OUTFIT_ITEMS_BY_ID[items.bottom]
  const shoes = OUTFIT_ITEMS_BY_ID[items.shoes]
  const base = top?.colorHex ?? '#888888'
  const accent = top?.accentHex ?? toneHex(craftOf(items.top)?.detail ?? '~.72', base)
  return `<span class="shop-craft shop-craft--set" data-fabric="${fabricPattern(craftOf(items.top))}" style="--craft-base:${base};--craft-accent:${accent};--craft-stitch:${toneHex(craftOf(items.top)?.stitch ?? '~1.25', base)};--set-bottom:${bottom?.colorHex ?? base};--set-shoes:${shoes?.colorHex ?? base}" aria-hidden="true"></span>`
}

function pickRandom<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)]
}

export function mountShopOverlay(hooks: ShopOverlayHooks = {}): ShopOverlayHandle {
  const root = document.createElement('section')
  root.className = 'shop-overlay'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', '商圈店铺')
  root.innerHTML = `
    <div class="shop-stage" aria-label="360度展示台">
      <div class="shop-stage-top">
        <span class="shop-orbit-pill">↔ 拖动 360° 预览 · 滚轮/双指缩放</span>
      </div>
      <div class="shop-stage-foot">
        <div class="shop-preview-banner" hidden></div>
        <div class="shop-outfit-bar" role="group" aria-label="当前试搭" hidden>
          <div class="shop-outfit-chips"></div>
          <div class="shop-outfit-acts">
            <button type="button" class="shop-outfit-btn shop-outfit-random">随机混搭</button>
            <button type="button" class="shop-outfit-btn shop-outfit-revert">还原</button>
            <button type="button" class="shop-outfit-btn shop-outfit-wear">穿上这套</button>
          </div>
        </div>
      </div>
    </div>
    <aside class="shop-drawer">
      <div class="shop-head">
        <div class="shop-title-wrap">
          <span class="shop-badge"></span>
          <h2 class="shop-title"></h2>
        </div>
        <div class="shop-wallet">
          <small>桂林币余额</small>
          <span class="shop-wallet-val">¥0</span>
        </div>
      </div>
      <div class="shop-tabs" role="tablist"></div>
      <div class="shop-style-filter" role="toolbar" aria-label="风格筛选" hidden></div>
      <div class="shop-wardrobe-opts" hidden>
        <button type="button" class="shop-edit-character">修改外形</button><span class="shop-wardrobe-summary"></span>
        <button type="button" class="shop-helmet-toggle" aria-pressed="true">骑行自动头盔：开</button>
      </div>
      <div class="shop-status-msg" hidden></div>
      <div class="shop-list" role="listbox"></div>
      <div class="shop-footer">
        <button type="button" class="shop-btn shop-btn--secondary shop-act-secondary" hidden></button>
        <button type="button" class="shop-btn shop-btn--primary shop-act-primary"></button>
        <button type="button" class="shop-btn shop-btn--close shop-act-close">离开</button>
      </div>
    </aside>
  `
  document.body.append(root)

  const stageEl = root.querySelector<HTMLElement>('.shop-stage')!
  const previewBannerEl = root.querySelector<HTMLElement>('.shop-preview-banner')!
  const badgeEl = root.querySelector<HTMLElement>('.shop-badge')!
  const titleEl = root.querySelector<HTMLElement>('.shop-title')!
  const walletValEl = root.querySelector<HTMLElement>('.shop-wallet-val')!
  const tabsEl = root.querySelector<HTMLElement>('.shop-tabs')!
  root.querySelector<HTMLButtonElement>('.shop-edit-character')!.onclick=async()=>{close();await (await import('./account')).editCharacter()}
  const wardrobeOptsEl = root.querySelector<HTMLElement>('.shop-wardrobe-opts')!
  const wardrobeSummaryEl = root.querySelector<HTMLElement>('.shop-wardrobe-summary')!
  const helmetToggleBtn = root.querySelector<HTMLButtonElement>('.shop-helmet-toggle')!
  const statusMsgEl = root.querySelector<HTMLElement>('.shop-status-msg')!
  const styleFilterEl = root.querySelector<HTMLElement>('.shop-style-filter')!
  const outfitBarEl = root.querySelector<HTMLElement>('.shop-outfit-bar')!
  const outfitChipsEl = root.querySelector<HTMLElement>('.shop-outfit-chips')!
  const randomBtn = root.querySelector<HTMLButtonElement>('.shop-outfit-random')!
  const revertBtn = root.querySelector<HTMLButtonElement>('.shop-outfit-revert')!
  const wearBtn = root.querySelector<HTMLButtonElement>('.shop-outfit-wear')!
  const listEl = root.querySelector<HTMLElement>('.shop-list')!
  const secondaryBtn = root.querySelector<HTMLButtonElement>('.shop-act-secondary')!
  const primaryBtn = root.querySelector<HTMLButtonElement>('.shop-act-primary')!
  const closeBtn = root.querySelector<HTMLButtonElement>('.shop-act-close')!

  let open = false
  let mode: ShopOverlayMode = 'shop'
  let currentShop: ShopTriggerDef | null = null
  let activeTab = 'presets'
  let selectedKey: string | null = null
  let previewSnapshot: EquippedOutfit | null = null
  let previewingLabel = ''
  const packStage = document.createElement('div')
  packStage.className = 'pack-stage'
  const packPreview = document.createElement('div')
  packPreview.className = 'pack-preview'
  for (let i=0;i<6;i++) packPreview.append(document.createElement('span'))
  packStage.append(packPreview)
  stageEl.append(packStage)
  let packYaw = -18, packPitch = -10
  const orientPack = () => {packPreview.style.transform = `rotateX(${packPitch}deg) rotateY(${packYaw}deg)`}
  orientPack()
  let clickSessionNonce = Date.now()
  let busyPurchasing = false
  let statusMessage = ''
  let statusTone: 'ok' | 'warn' = 'ok'

  /** Cross-slot try-on draft: survives tab / filter switches and purchases, discarded on close. */
  let previewDraft: EquippedOutfit = {...DEFAULT_EQUIPPED_OUTFIT}
  let styleFilter: StyleFilter = 'all'
  /** Set by tab / filter / draft jumps: the next render scrolls the selected card into view instead of keeping the offset. */
  let revealSelected = false

  function setStatus(msg: string, tone: 'ok' | 'warn' = 'ok'): void {
    statusMessage = msg
    statusTone = tone
    statusMsgEl.textContent = msg
    // R4-Final: phone landscape clips the status line to one ellipsised row; the full text stays on hover / long-press
    statusMsgEl.title = msg
    statusMsgEl.dataset.tone = tone
    statusMsgEl.hidden = !msg
  }

  const isOutfitMode = () => mode === 'wardrobe' || (mode !== 'smoke' && currentShop?.kind === 'clothing')

  /** Card key of the draft's piece for the active tab (the matching set on 整套 / 已购套装). */
  function draftKeyForTab(): string | null {
    if (!isOutfitMode()) return null
    if (activeTab === 'presets') {
      const preset = OUTFIT_PRESETS.find(p => sameOutfit(p.items, previewDraft))
      return preset ? `outfit_preset:${preset.id}` : null
    }
    const id = previewDraft[activeTab as OutfitSlot]
    return id ? `outfit_item:${id}` : null
  }

  /** Puts the draft on the figure: a preview while it differs from what is worn, else the worn outfit itself. */
  function pushDraftPreview(): void {
    const equipped = {...getState().wardrobe.equipped}
    if (sameOutfit(previewDraft, equipped)) hooks.onPreviewRollback?.(equipped)
    else hooks.onPreviewOutfit?.({...previewDraft})
  }

  function draftChanges(s: Readonly<GameState>): {slot: OutfitSlot; item: OutfitItemDef; owned: boolean}[] {
    const owned = new Set(s.wardrobe.ownedItemIds)
    const changes: {slot: OutfitSlot; item: OutfitItemDef; owned: boolean}[] = []
    for (const slot of OUTFIT_SLOTS) {
      const id = previewDraft[slot]
      if (id === s.wardrobe.equipped[slot]) continue
      const item = OUTFIT_ITEMS_BY_ID[id]
      if (item) changes.push({slot, item, owned: owned.has(id)})
    }
    return changes
  }

  function randomPool(slot: OutfitSlot, s: Readonly<GameState>): OutfitItemDef[] {
    const owned = new Set(s.wardrobe.ownedItemIds)
    const base = OUTFIT_ITEMS.filter(
      item =>
        item.slot === slot &&
        !item.id.endsWith('_none') &&
        (mode !== 'wardrobe' || owned.has(item.id)) &&
        // 劝导反光背心这类志愿装只在「通勤」筛选下参与随机
        (styleFilter === 'commute' || !item.id.includes('_traffic_')),
    )
    const styled = styleFilter === 'all' ? base : base.filter(item => outfitStyleOf(item) === styleFilter)
    return styled.length ? styled : base
  }

  /** 随机混搭：换上衣 / 下装 / 鞋，头饰和背饰保持；跟随当前风格筛选，上下装明度尽量拉开。 */
  function randomizeDraft(): void {
    if (!open || !isOutfitMode()) return
    const s = getState()
    const pools = {top: randomPool('top', s), bottom: randomPool('bottom', s), shoes: randomPool('shoes', s)}
    let next: EquippedOutfit | null = null
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate: EquippedOutfit = {...previewDraft}
      for (const slot of ['top', 'bottom', 'shoes'] as const) {
        if (pools[slot].length) candidate[slot] = pickRandom(pools[slot]).id
      }
      if (sameOutfit(candidate, previewDraft)) continue
      next = candidate
      const top = OUTFIT_ITEMS_BY_ID[candidate.top]
      const bottom = OUTFIT_ITEMS_BY_ID[candidate.bottom]
      if (top && bottom && Math.abs(lumaOf(top.colorHex) - lumaOf(bottom.colorHex)) >= 0.12) break
    }
    if (!next) {
      setStatus('可混搭的单品还太少，去商圈服装店逛逛吧', 'warn')
      return
    }
    previewDraft = next
    selectedKey = draftKeyForTab()
    revealSelected = true
    pushDraftPreview()
    emit({type: 'shop:preview', shopId: currentShop?.shopId ?? mode, itemType: 'outfit', itemId: next.top})
    setStatus(`随机混搭：${OUTFIT_ITEMS_BY_ID[next.top]?.name ?? ''} × ${OUTFIT_ITEMS_BY_ID[next.bottom]?.name ?? ''}`, 'ok')
    render()
  }

  function revertDraft(): void {
    if (!open || !isOutfitMode()) return
    const equipped = {...getState().wardrobe.equipped}
    previewDraft = {...equipped}
    selectedKey = draftKeyForTab()
    revealSelected = true
    hooks.onPreviewRollback?.(equipped)
    setStatus('已还原为当前穿着', 'ok')
    render()
  }

  /** 穿上这套：改动的槽位全部已拥有才真正穿上；有未购单品就跳到第一件未购单品等用户购买。 */
  function wearDraft(): void {
    if (!open || !isOutfitMode() || busyPurchasing) return
    const changes = draftChanges(getState())
    if (!changes.length) return
    const unowned = changes.filter(c => !c.owned)
    if (unowned.length) {
      const first = unowned[0]
      const firstStyle = outfitStyleOf(first.item)
      activeTab = first.slot
      if (styleFilter !== 'all' && firstStyle !== null && firstStyle !== styleFilter) styleFilter = 'all'
      selectedKey = `outfit_item:${first.item.id}`
      revealSelected = true
      setStatus(`还有 ${unowned.length} 件未购（${unowned.map(c => c.item.name).join('、')}），买下后即可一键穿上`, 'warn')
      render()
      return
    }
    const preset = OUTFIT_PRESETS.find(p => sameOutfit(p.items, previewDraft))
    const ok = (preset ? equipOutfitPreset(preset.id) : false) || equipOutfit(previewDraft)
    const committed = {...getState().wardrobe.equipped}
    previewSnapshot = committed
    pushDraftPreview()
    setStatus(ok ? '已穿上这套试搭' : '有单品没能穿上，请再试一次', ok ? 'ok' : 'warn')
    render()
  }

  function withDraftPiece(itemId: string): EquippedOutfit {
    const item = OUTFIT_ITEMS_BY_ID[itemId]
    return item ? {...previewDraft, [item.slot]: item.id} : {...previewDraft}
  }

  function resetToDefaultOutfit(): void {
    if (!equipOutfitPreset('outfit_default')) return
    const committed = {...getState().wardrobe.equipped}
    previewSnapshot = committed
    previewDraft = {...committed}
    selectedKey = draftKeyForTab()
    hooks.onPreviewRollback?.(committed)
    setStatus('已恢复桂林默认初始穿搭', 'ok')
    render()
  }

  function renderStyleFilter(allCards: readonly RenderCard[]): void {
    const show = isOutfitMode()
    styleFilterEl.hidden = !show
    if (!show) {
      styleFilterEl.innerHTML = ''
      return
    }
    const counts = new Map<OutfitStyleId, number>()
    for (const card of allCards) if (card.styleId) counts.set(card.styleId, (counts.get(card.styleId) ?? 0) + 1)
    const chips: {id: StyleFilter; label: string; n: number}[] = [
      {id: 'all', label: '全部', n: allCards.length},
      ...OUTFIT_STYLES.filter(st => counts.has(st.id) || st.id === styleFilter).map(st => ({
        id: st.id,
        label: st.label,
        n: counts.get(st.id) ?? 0,
      })),
    ]
    const scrollLeft = styleFilterEl.scrollLeft
    styleFilterEl.innerHTML = ''
    for (const chip of chips) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `shop-style-chip${chip.id === styleFilter ? ' on' : ''}`
      btn.dataset.style = chip.id
      btn.setAttribute('aria-pressed', String(chip.id === styleFilter))
      btn.innerHTML = `${chip.label}<b>${chip.n}</b>`
      btn.onclick = () => {
        if (styleFilter === chip.id) return
        styleFilter = chip.id
        selectedKey = draftKeyForTab()
        revealSelected = true
        setStatus('')
        render()
      }
      styleFilterEl.append(btn)
    }
    styleFilterEl.scrollLeft = scrollLeft
  }

  /** Stage-foot draft bar + the 试穿 banner above it. */
  function renderOutfitBar(s: Readonly<GameState>): void {
    const show = isOutfitMode()
    outfitBarEl.hidden = !show
    if (!show) return
    const changes = draftChanges(s)
    const unowned = changes.filter(c => !c.owned)
    const stateOf = (slot: OutfitSlot) =>
      unowned.some(c => c.slot === slot) ? 'unowned' : changes.some(c => c.slot === slot) ? 'draft' : 'worn'
    outfitChipsEl.innerHTML = OUTFIT_SLOTS.map(slot => {
      const item = OUTFIT_ITEMS_BY_ID[previewDraft[slot]]
      const state = stateOf(slot)
      const name = item?.name ?? SLOT_LABELS[slot]
      const note = state === 'unowned' ? ` · 未购 ${fmtMoney(item?.price ?? 0)}` : state === 'draft' ? ' · 试搭中' : ' · 穿着中'
      return `<span class="shop-outfit-chip" data-slot="${slot}" data-state="${state}" data-item-id="${item?.id ?? ''}" title="${SLOT_LABELS[slot]} · ${name}${note}">${craftSwatchHtml(item, ' shop-craft--mini', slot)}<span class="shop-outfit-chip-name">${name}</span></span>`
    }).join('')
    const total = unowned.reduce((sum, c) => sum + c.item.price, 0)
    randomBtn.disabled = busyPurchasing
    revertBtn.disabled = busyPurchasing || !changes.length
    wearBtn.disabled = busyPurchasing || !changes.length
    if (!changes.length) {
      wearBtn.textContent = '已穿上'
      wearBtn.dataset.tone = 'idle'
      wearBtn.title = '试搭和身上穿的一致'
    } else if (unowned.length) {
      wearBtn.textContent = `需购 ${unowned.length} 件`
      wearBtn.dataset.tone = 'warn'
      wearBtn.title = `未购合计 ${fmtMoney(total)}，点一下跳到未购单品`
    } else {
      wearBtn.textContent = '穿上这套'
      wearBtn.dataset.tone = 'go'
      wearBtn.title = '把试搭整套穿上并保存'
    }
    previewingLabel =
      unowned.length === 1
        ? `试穿预览：${unowned[0].item.name}（离开自动还原）`
        : unowned.length > 1
          ? `试穿预览：${unowned.length} 件未购 · 合计 ${fmtMoney(total)}（离开自动还原）`
          : ''
    previewBannerEl.textContent = previewingLabel
    previewBannerEl.hidden = !previewingLabel
  }

  function tabsForMode(): {id: string; label: string}[] {
    if (mode === 'smoke') return [{id:'packs',label:'香烟'}]
    if (mode === 'wardrobe') {
      return [
        {id: 'presets', label: '已购套装'},
        {id: 'top', label: '上衣'},
        {id: 'bottom', label: '下装'},
        {id: 'shoes', label: '鞋履'},
        {id: 'hat', label: '头饰'},
        {id: 'bag', label: '背饰'},
      ]
    }
    if (mode === 'garage') {
      return [
        {id: 'models', label: '我的车库'},
        {id: 'service', label: '车况状态'},
      ]
    }
    if (mode === 'service') {
      return [{id: 'service', label: '充电 / 保养'}]
    }
    if (currentShop?.kind === 'clothing') {
      return [
        {id: 'presets', label: '整套穿搭'},
        {id: 'top', label: '上衣'},
        {id: 'bottom', label: '下装'},
        {id: 'shoes', label: '鞋履'},
        {id: 'hat', label: '头饰'},
        {id: 'bag', label: '背饰'},
      ]
    }
    return [
      {id: 'models', label: '整车选购'},
      {id: 'upgrades', label: '动力改装'},
      {id: 'visuals', label: '外观涂装'},
      {id: 'service', label: '充修保养'},
    ]
  }

  function buildCards(s: Readonly<GameState>): RenderCard[] {
    if (mode === 'smoke') return rules.brands.map(({id,price}) => {
      const b = brandOf(id)
      return {key:id,itemId:id,itemType:'cigarette_pack',name:b.name,desc:b.series+' · 每包 20 支',price,owned:false,active:false,swatchHex:b.pack}
    })
    const ownedItems = new Set(s.wardrobe.ownedItemIds)
    const ownedPresets = new Set(s.wardrobe.ownedPresetIds)
    const ownedVehicles = Object.values(s.garage.vehicles)
    const activeVeh = s.garage.activeVehicleId ? s.garage.vehicles[s.garage.activeVehicleId] : ownedVehicles[0]

    if (mode === 'wardrobe' || currentShop?.kind === 'clothing') {
      if (activeTab === 'presets') {
        const source =
          mode === 'wardrobe'
            ? OUTFIT_PRESETS.filter(
                p => ownedPresets.has(p.id) || Object.values(p.items).every(id => ownedItems.has(id)),
              )
            : OUTFIT_PRESETS
        return source.map((preset): RenderCard => {
          const allOwned = ownedPresets.has(preset.id) || Object.values(preset.items).every(id => ownedItems.has(id))
          const isActive = (Object.entries(preset.items) as [OutfitSlot, string][]).every(
            ([slot, id]) => s.wardrobe.equipped[slot] === id,
          )
          const topItem = OUTFIT_ITEMS_BY_ID[preset.items.top]
          const styleId = topItem ? outfitStyleOf(topItem) : null
          const head = styleId ? STYLE_LABEL[styleId] : '百搭'
          const pieces = OUTFIT_SLOTS.filter(slot => !preset.items[slot].endsWith('_none')).length
          return {
            key: `outfit_preset:${preset.id}`,
            itemType: 'outfit_preset',
            itemId: preset.id,
            name: preset.name,
            desc: `${preset.tag} · ${preset.summary}`,
            price: preset.price,
            owned: allOwned,
            active: isActive,
            swatchHex: topItem?.colorHex,
            styleId,
            tags: [head, ...preset.tag.split(' · ').filter(word => word && word !== head), `${pieces} 件`],
            craftHtml: presetSwatchHtml(preset.items),
            inDraft: !isActive && sameOutfit(preset.items, previewDraft),
          }
        })
      }
      const slot = activeTab as OutfitSlot
      const items = OUTFIT_ITEMS.filter(item => item.slot === slot && (mode !== 'wardrobe' || ownedItems.has(item.id)))
      return items.map((item): RenderCard => {
        const styleId = outfitStyleOf(item)
        const active = s.wardrobe.equipped[item.slot] === item.id
        return {
          key: `outfit_item:${item.id}`,
          itemType: 'outfit_item',
          itemId: item.id,
          name: item.name,
          desc: `${SLOT_LABELS[item.slot]} · ${item.description}`,
          price: item.price,
          owned: ownedItems.has(item.id),
          active,
          swatchHex: item.colorHex,
          styleId,
          tags: outfitItemTags(item, styleId),
          craftHtml: craftSwatchHtml(item),
          inDraft: !active && previewDraft[item.slot] === item.id,
        }
      })
    }

    if (activeTab === 'models') {
      const models = mode === 'garage'
        ? PERSONAL_EBIKE_LIST.filter(m => ownedVehicles.some(v => v.modelId === m.modelId))
        : PERSONAL_EBIKE_LIST
      return models.map(m => {
        const ownedInstance = ownedVehicles.find(v => v.modelId === m.modelId)
        const isPrimary = !!ownedInstance && s.garage.activeVehicleId === ownedInstance.id
        const hex = `#${(m.defaultVisual.paintColor ?? 0x3b6f78).toString(16).padStart(6, '0')}`
        return {
          key: `ebike_model:${m.modelId}`,
          itemType: 'ebike_model',
          itemId: m.modelId,
          name: m.name,
          desc: `${m.tierLabel} · ${m.summary}`,
          price: m.price,
          owned: !!ownedInstance,
          active: isPrimary,
          swatchHex: hex,
          testRideModelId: mode === 'shop' ? m.modelId : undefined,
          targetVehicleId: ownedInstance?.id,
          specs: [
            {label: '极速 (S/满改)', valueText: `${m.stockGearKmh[3]}/${m.hardCapKmh} km/h`, ratio: m.hardCapKmh / 70},
            {label: '起步扭矩', valueText: `${Math.round(m.accelScale * 100)}%`, ratio: Math.min(1, m.accelScale / 1.3)},
            {
              label: '压弯极限',
              valueText: m.modelId === 'xiangshan_gt' ? '高阶运动倾角' : m.modelId === 'city_range' ? '稳态巡航倾角' : '轻巧通勤倾角',
              ratio: m.modelId === 'xiangshan_gt' ? 0.96 : m.modelId === 'city_range' ? 0.78 : 0.64,
            },
            {label: '电池续航', valueText: `${m.capacityScale.toFixed(2)}× · 耗电${Math.round(m.drainMul * 100)}%`, ratio: Math.min(1, m.capacityScale / 1.75)},
            {
              label: '夜灯光束',
              valueText: (m.defaultVisual.headlightTier ?? 0) >= 1 ? '双透镜远近光' : '省电暖白灯',
              ratio: m.modelId === 'xiangshan_gt' ? 1 : (m.defaultVisual.headlightTier ?? 0) >= 1 ? 0.76 : 0.45,
            },
            {
              label: '可改槽位',
              valueText: `${m.allowedVisuals.length}外观 · Lv${m.maxUpgrades.motorLevel}/${m.maxUpgrades.controllerLevel}/${m.maxUpgrades.batteryLevel}`,
              ratio: Math.min(1, m.allowedVisuals.length / 10),
            },
          ],
        }
      })
    }

    if (activeTab === 'upgrades') {
      return EBIKE_UPGRADE_CATALOG.map(upg => {
        const modelDef = activeVeh ? PERSONAL_EBIKE_MODELS[activeVeh.modelId] : null
        const field = upg.kind === 'motor' ? 'motorLevel' : upg.kind === 'controller' ? 'controllerLevel' : 'batteryLevel'
        const curLv = activeVeh ? activeVeh.upgrades[field] : 0
        const maxLv = modelDef ? modelDef.maxUpgrades[field] : 0
        const disabledReason = !activeVeh
          ? '请先购入个人电摩'
          : upg.level > maxLv
            ? `当前车型上限 Lv${maxLv}`
            : undefined
        return {
          key: `ebike_upgrade:${upg.id}`,
          itemType: 'ebike_upgrade',
          itemId: upg.id,
          name: upg.name,
          desc: disabledReason ? `${disabledReason} · ${upg.summary}` : upg.summary,
          price: upg.price,
          owned: !!activeVeh && curLv >= upg.level,
          active: !!activeVeh && curLv === upg.level,
          targetVehicleId: activeVeh?.id,
          disabledReason,
        }
      })
    }

    if (activeTab === 'visuals') {
      return EBIKE_VISUAL_CATALOG.map(vis => {
        const modelDef = activeVeh ? PERSONAL_EBIKE_MODELS[activeVeh.modelId] : null
        const allowed = !!modelDef && modelDef.allowedVisuals.includes(vis.slotKey)
        const applied = !!activeVeh && isEbikeVisualApplied(activeVeh.visual, vis.id)
        // IDOK-1115：已拥有按这辆车的购买记录，不按当前外观（否则换装后会被重复收费）。
        const owned = !!activeVeh && activeVeh.ownedVisualIds.includes(vis.id)
        const disabledReason = !activeVeh ? '请先购入个人电摩' : !allowed ? '当前车型不支持该外观槽位' : undefined
        const colorNum = vis.patch.paintColor ?? vis.patch.underglowColor ?? vis.patch.angelEyeColor
        const swatchHex = colorNum !== undefined ? `#${colorNum.toString(16).padStart(6, '0')}` : undefined
        return {
          key: `ebike_visual:${vis.id}`,
          itemType: 'ebike_visual',
          itemId: vis.id,
          name: vis.name,
          desc: disabledReason ? `${disabledReason} · ${vis.summary}` : vis.summary,
          price: vis.price,
          owned,
          active: owned && applied,
          swatchHex,
          targetVehicleId: activeVeh?.id,
          disabledReason,
        }
      })
    }

    // service tab
    return Object.values(EBIKE_SERVICE_CATALOG).map(svc => {
      const price = activeVeh
        ? (svc.fixedPrice ?? calcFullServiceCost(activeVeh.batteryPct, activeVeh.durabilityPct))
        : (svc.fixedPrice ?? 0)
      const isFull =
        !activeVeh
          ? false
          : svc.id === 'slow_charge'
            ? activeVeh.batteryPct >= 80
            : svc.id === 'fast_charge'
              ? activeVeh.batteryPct >= 100
              : svc.id === 'full_repair'
                ? activeVeh.durabilityPct >= 100
                : activeVeh.batteryPct >= 100 && activeVeh.durabilityPct >= 100
      return {
        key: `ebike_service:${svc.id}`,
        itemType: 'ebike_service',
        itemId: svc.id,
        name: svc.name,
        desc: activeVeh
          ? `当前电量 ${Math.round(activeVeh.batteryPct)}% · 耐久 ${Math.round(activeVeh.durabilityPct)}% · ${svc.summary}`
          : `需先购入个人电摩 · ${svc.summary}`,
        price,
        owned: isFull,
        active: isFull,
        targetVehicleId: activeVeh?.id,
        disabledReason: !activeVeh ? '尚无个人电摩可充修' : isFull ? '当前状态已满无需处理' : undefined,
      }
    })
  }

  function applyPreview(card: RenderCard): void {
    const s = getState()
    const shopId = currentShop?.shopId ?? mode
    // Outfit pieces write into the cross-slot draft (a set replaces it); the banner is drawn by renderOutfitBar.
    if (card.itemType === 'outfit_preset') {
      const preset = OUTFIT_PRESETS.find(p => p.id === card.itemId)
      if (!preset) return
      previewDraft = {...preset.items}
      pushDraftPreview()
      emit({type: 'shop:preview', shopId, itemType: 'outfit_preset', itemId: card.itemId})
      return
    } else if (card.itemType === 'outfit_item') {
      const item = OUTFIT_ITEMS_BY_ID[card.itemId]
      if (!item) return
      previewDraft = {...previewDraft, [item.slot]: item.id}
      pushDraftPreview()
      emit({type: 'shop:preview', shopId, itemType: 'outfit', itemId: card.itemId})
      return
    } else if (card.itemType === 'ebike_model') {
      const modelId = card.itemId as PersonalEbikeModelId
      const owned = card.targetVehicleId ? s.garage.vehicles[card.targetVehicleId] : undefined
      const visual: PersistedEbikeVisual = owned ? {...owned.visual} : {...PERSONAL_EBIKE_MODELS[modelId].defaultVisual}
      hooks.onPreviewEbike?.({modelId, visual})
      previewingLabel = card.owned ? '' : `展台预览：${card.name}`
      emit({type: 'shop:preview', shopId, itemType: 'ebike', itemId: card.itemId})
    } else if (card.itemType === 'ebike_visual' || card.itemType === 'ebike_upgrade') {
      const ownedVehicles = Object.values(s.garage.vehicles)
      const activeVeh = (card.targetVehicleId ? s.garage.vehicles[card.targetVehicleId] : undefined)
        ?? (s.garage.activeVehicleId ? s.garage.vehicles[s.garage.activeVehicleId] : ownedVehicles[0])
      const baseModelId: PersonalEbikeModelId = activeVeh?.modelId ?? 'xiangshan_gt'
      const baseVisual: PersistedEbikeVisual = activeVeh
        ? {...activeVeh.visual}
        : {...PERSONAL_EBIKE_MODELS[baseModelId].defaultVisual}
      if (card.itemType === 'ebike_visual') {
        const visDef = EBIKE_VISUAL_CATALOG.find(v => v.id === card.itemId)
        if (visDef) Object.assign(baseVisual, visDef.patch)
      }
      hooks.onPreviewEbike?.({modelId: baseModelId, visual: baseVisual})
      previewingLabel = `方案预览：${card.name}`
      emit({type: 'shop:preview', shopId, itemType: 'ebike_mod', itemId: card.itemId})
    } else if (card.itemType === 'ebike_service') {
      const ownedVehicles = Object.values(s.garage.vehicles)
      const activeVeh = (card.targetVehicleId ? s.garage.vehicles[card.targetVehicleId] : undefined)
        ?? (s.garage.activeVehicleId ? s.garage.vehicles[s.garage.activeVehicleId] : ownedVehicles[0])
      if (activeVeh) hooks.onPreviewEbike?.({modelId: activeVeh.modelId, visual: {...activeVeh.visual}})
      previewingLabel = ''
    } else {
      previewingLabel = ''
    }
    previewBannerEl.textContent = previewingLabel
    previewBannerEl.hidden = !previewingLabel
  }

  function render(): void {
    if (!open) return
    const s = getState()
    badgeEl.textContent =
      mode === 'wardrobe'
        ? '随身衣橱'
        : mode === 'garage'
          ? '个人车库'
          : mode === 'service'
            ? '充修工位'
            : currentShop?.mapMarker.badge ?? '商圈'
    titleEl.textContent =
      mode === 'wardrobe'
        ? '随身衣橱'
        : mode === 'garage'
          ? '个人电动车库'
          : currentShop?.displayName ?? '桂林商圈'
    if (mode === 'smoke') {badgeEl.textContent = '桂林商圈'; titleEl.textContent = '香烟铺'}
    walletValEl.textContent = fmtMoney(s.money)

    const tabs = tabsForMode()
    if (!tabs.some(t => t.id === activeTab)) activeTab = tabs[0].id
    const isWardrobe = mode === 'wardrobe'
    wardrobeOptsEl.hidden = !isWardrobe
    if (isWardrobe) {
      const ownedCount = s.wardrobe.ownedItemIds.length
      wardrobeSummaryEl.textContent = `已解锁 ${ownedCount} 件`
      const helmetOn = s.wardrobe.autoHelmetOnRide
      helmetToggleBtn.textContent = `骑行自动头盔：${helmetOn ? '开' : '关'}`
      helmetToggleBtn.setAttribute('aria-pressed', String(helmetOn))
      helmetToggleBtn.classList.toggle('on', helmetOn)
      helmetToggleBtn.onclick = () => {
        const next = !getState().wardrobe.autoHelmetOnRide
        setAutoHelmetOnRide(next)
        setStatus(
          next ? '已开启骑电驴自动佩戴安全头盔（下车恢复原造型）' : '已关闭骑电驴自动头盔联动',
          'ok',
        )
        render()
      }
    } else {
      helmetToggleBtn.onclick = null
    }
    tabsEl.innerHTML = ''
    for (const tab of tabs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `shop-tab${tab.id === activeTab ? ' on' : ''}`
      btn.dataset.tab = tab.id
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(tab.id === activeTab))
      btn.textContent = tab.label
      btn.onclick = () => {
        activeTab = tab.id
        // Outfit tabs land on the draft's piece for that slot, so switching 上衣 → 下装 never drops the try-on.
        selectedKey = draftKeyForTab()
        revealSelected = true
        setStatus('')
        render()
      }
      tabsEl.append(btn)
    }

    const allCards = buildCards(s)
    renderStyleFilter(allCards)
    renderOutfitBar(s)
    const cards =
      isOutfitMode() && styleFilter !== 'all'
        ? allCards.filter(c => c.styleId === styleFilter || c.styleId === null)
        : allCards
    if (!selectedKey || !cards.some(c => c.key === selectedKey)) {
      selectedKey = cards[0]?.key ?? null
    }

    const keepScroll = listEl.scrollTop
    listEl.innerHTML = ''
    if (!cards.length) {
      const empty = document.createElement('p')
      empty.className = 'shop-card-desc'
      empty.textContent =
        mode === 'garage'
          ? '车库暂空，前往十字街「漓行电驴行」选购个人电摩。'
          : allCards.length
            ? '这个风格暂时没有这类单品，换个风格看看。'
            : '当前分类暂无可选项。'
      listEl.append(empty)
    }
    for (const card of cards) {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = `shop-card${card.tags ? ' shop-card--outfit' : ''}${card.key === selectedKey ? ' selected' : ''}${card.inDraft ? ' in-draft' : ''}`
      el.dataset.itemKey = card.key
      el.setAttribute('role', 'option')
      el.setAttribute('aria-selected', String(card.key === selectedKey))
      const priceClass = card.owned ? ' owned' : s.money < card.price ? ' insufficient' : ''
      const priceText = card.owned ? (card.active ? '已启用' : '已拥有') : card.price === 0 ? '免费' : fmtMoney(card.price)
      if (card.tags) {
        // 服装卡：工艺色卡 + 名称 / 价 + 风格·面料·剪裁签；长说明收进悬停提示
        el.dataset.style = card.styleId ?? 'any'
        el.title = card.desc
        el.innerHTML = `${card.craftHtml ?? ''}<span class="shop-card-body"><span class="shop-card-top"><span class="shop-card-name-row"><span class="shop-card-name">${card.name}</span>${card.inDraft ? '<i class="shop-card-mark">试搭</i>' : ''}</span><span class="shop-card-price${priceClass}">${priceText}</span></span><span class="shop-card-tags">${card.tags
          .map((tag, i) => `<i class="shop-tag${i === 0 ? ' shop-tag--style' : ''}">${tag}</i>`)
          .join('')}</span></span>`
        el.onclick = () => {
          selectedKey = card.key
          setStatus('')
          applyPreview(card)
          render()
        }
        listEl.append(el)
        continue
      }
      const swatchHtml = card.swatchHex ? `<span class="shop-swatch" style="background:${card.swatchHex}"></span>` : ''
      const specsHtml = card.specs
        ? `<div class="shop-specs">${card.specs
            .map(
              sp =>
                `<div class="shop-spec"><span>${sp.label} · ${sp.valueText}</span><span class="shop-spec-bar"><i style="width:${Math.round(Math.max(0.05, Math.min(1, sp.ratio)) * 100)}%"></i></span></div>`,
            )
            .join('')}</div>`
        : ''
      el.innerHTML = `
        <div class="shop-card-top">
          <div class="shop-card-name-row">${swatchHtml}<span class="shop-card-name">${card.name}</span></div>
          <span class="shop-card-price${priceClass}">${priceText}</span>
        </div>
        <p class="shop-card-desc">${card.desc}</p>
        ${specsHtml}
      `
      if(card.itemType==='cigarette_pack'){
        const thumb=el.querySelector<HTMLElement>('.shop-swatch')!
        const b=brandOf(card.itemId)
        thumb.classList.add('pack-thumb')
        thumb.style.background='linear-gradient('+b.lid+' 22%, '+b.pack+' 22%)'
        thumb.textContent=b.faceTexture?'':b.name
        if(b.faceTexture){thumb.style.backgroundImage=`url("${b.faceTexture}")`;thumb.style.backgroundSize='100% 100%'}
      }
      el.onclick = () => {
        selectedKey = card.key
        setStatus('')
        applyPreview(card)
        render()
      }
      listEl.append(el)
    }
    // Rebuilding the list must not throw a long (26+) list back to the top on every pick.
    // Open / tab / style-filter switches start from the top (scrollTop 0); only when the selected card is cut off do
    // we scroll, and then only to a row boundary (one grid gap above a row, never past the max scroll) — centring
    // left a few-px sliver of the previous row under the filter bar (shanshui landscape 844×390).
    if (revealSelected) {
      revealSelected = false
      listEl.scrollTop = 0
      const sel = listEl.querySelector<HTMLElement>('.shop-card.selected')
      const view = listEl.clientHeight
      if (sel && view > 0) {
        const base = listEl.getBoundingClientRect().top + listEl.clientTop
        const selBottom = sel.getBoundingClientRect().bottom - base
        if (selBottom > view) {
          const gap = parseFloat(getComputedStyle(listEl).rowGap) || 0
          const maxScroll = listEl.scrollHeight - view
          let target = 0
          for (const c of Array.from(listEl.querySelectorAll<HTMLElement>('.shop-card'))) {
            // ceil: a sub-pixel stop must hide the previous row entirely rather than leave a 1 px line of it
            const stop = Math.ceil(c.getBoundingClientRect().top - base - gap)
            if (stop > maxScroll) break
            if (stop > target) target = stop
            if (selBottom + gap - stop <= view || c === sel) break
          }
          listEl.scrollTop = target
        }
      }
    } else {
      listEl.scrollTop = keepScroll
    }

    const activeCard = cards.find(c => c.key === selectedKey) ?? null
    if (mode === 'smoke' && activeCard) {
      const b = brandOf(activeCard.itemId)
      packPreview.style.setProperty('--pack', b.pack)
      packPreview.style.setProperty('--lid', b.lid)
      // 正反两面印同一张包装（真烟盒也是两面同图），侧面和顶底用包装主色。
      for(const face of Array.from(packPreview.children).slice(0,2) as HTMLElement[]){
        face.textContent=b.faceTexture?'':b.name
        face.style.backgroundImage=b.faceTexture?`url("${b.faceTexture}")`:''
        face.style.backgroundSize='100% 100%'
      }
    }
    const isDefaultOutfit = (Object.keys(DEFAULT_EQUIPPED_OUTFIT) as OutfitSlot[]).every(
      slot => s.wardrobe.equipped[slot] === DEFAULT_EQUIPPED_OUTFIT[slot],
    )
    if (!activeCard) {
      if (mode === 'wardrobe') {
        secondaryBtn.hidden = false
        secondaryBtn.textContent = '恢复默认'
        secondaryBtn.disabled = busyPurchasing || isDefaultOutfit
        secondaryBtn.onclick = resetToDefaultOutfit
      } else {
        secondaryBtn.hidden = true
        secondaryBtn.onclick = null
      }
      primaryBtn.disabled = true
      primaryBtn.className = 'shop-btn shop-btn--primary shop-act-primary'
      primaryBtn.textContent = '暂无可操作项'
      return
    }

    // Secondary action: reset to default in wardrobe, summon owned personal e-bike, or free test ride in e-bike shop
    if (mode === 'wardrobe') {
      secondaryBtn.hidden = false
      secondaryBtn.textContent = '恢复默认'
      secondaryBtn.disabled = busyPurchasing || isDefaultOutfit
      secondaryBtn.onclick = resetToDefaultOutfit
    } else if (activeCard.itemType === 'ebike_model' && activeCard.owned && activeCard.targetVehicleId && hooks.onSummonVehicle) {
      secondaryBtn.hidden = false
      secondaryBtn.textContent = '召唤提车'
      secondaryBtn.disabled = busyPurchasing
      secondaryBtn.onclick = () => {
        const targetId = activeCard.targetVehicleId!
        selectActivePersonalVehicle(targetId)
        close('user')
        hooks.onSummonVehicle?.(targetId)
      }
    } else if (activeCard.testRideModelId && currentShop && hooks.onStartTestRide) {
      secondaryBtn.hidden = false
      secondaryBtn.textContent = '免费试驾'
      secondaryBtn.disabled = busyPurchasing
      secondaryBtn.onclick = () => {
        const shopId = currentShop!.shopId
        const modelId = activeCard.testRideModelId!
        close('testride')
        hooks.onStartTestRide?.(shopId, modelId)
      }
    } else {
      secondaryBtn.hidden = true
      secondaryBtn.onclick = null
    }

    // Primary action: already owned -> equip/select; insufficient -> warning; affordable -> atomic buy
    primaryBtn.disabled = busyPurchasing || !!activeCard.disabledReason
    if (activeCard.disabledReason) {
      primaryBtn.className = 'shop-btn shop-btn--warn shop-act-primary'
      primaryBtn.textContent = activeCard.disabledReason
      primaryBtn.onclick = null
    } else if (activeCard.owned) {
      primaryBtn.className = 'shop-btn shop-btn--equip shop-act-primary'
      if (activeCard.itemType === 'outfit_preset' || activeCard.itemType === 'outfit_item') {
        primaryBtn.textContent = activeCard.active ? '正在穿戴' : '立即穿戴'
        primaryBtn.disabled = activeCard.active
        primaryBtn.onclick = () => {
          const ok =
            activeCard.itemType === 'outfit_preset'
              ? equipOutfitPreset(activeCard.itemId)
              : equipOutfitItem(activeCard.itemId)
          if (ok) {
            const committed = {...getState().wardrobe.equipped}
            previewSnapshot = committed
            // A set replaces the draft; a single piece lands in its slot and the other tried-on slots stay.
            previewDraft = activeCard.itemType === 'outfit_preset' ? {...committed} : withDraftPiece(activeCard.itemId)
            pushDraftPreview()
            setStatus(`已切换穿搭：${activeCard.name}`, 'ok')
            render()
          }
        }
      } else if (activeCard.itemType === 'ebike_model' && activeCard.targetVehicleId) {
        primaryBtn.textContent = activeCard.active ? '当前主力车' : '设为常用车'
        primaryBtn.disabled = activeCard.active
        primaryBtn.onclick = () => {
          if (selectActivePersonalVehicle(activeCard.targetVehicleId!)) {
            setStatus(`已设为主力座驾：${activeCard.name}`, 'ok')
            render()
          }
        }
      } else if (activeCard.itemType === 'ebike_visual' && activeCard.targetVehicleId) {
        // 占位文案，视觉之后统一调。
        primaryBtn.textContent = activeCard.active ? '使用中' : '已拥有 · 装上'
        primaryBtn.disabled = busyPurchasing || activeCard.active
        primaryBtn.onclick = () => {
          if (busyPurchasing) return
          busyPurchasing = true
          primaryBtn.disabled = true
          try {
            const shopId = currentShop?.shopId ?? mode
            const res = executePurchase({
              shopId,
              itemType: 'ebike_visual',
              itemId: activeCard.itemId,
              targetVehicleId: activeCard.targetVehicleId,
              expectedPrice: activeCard.price,
              idempotencyKey: `${shopId}:ebike_visual:${activeCard.itemId}:${++clickSessionNonce}`,
            })
            if (res.code === 'ALREADY_OWNED') {
              previewingLabel = ''
              previewBannerEl.hidden = true
              setStatus(`已装上：${activeCard.name}（已拥有，不再收费）`, 'ok')
            } else {
              setStatus(`操作未完成（${res.code}）`, 'warn')
            }
          } finally {
            busyPurchasing = false
            render()
          }
        }
      } else {
        primaryBtn.textContent = '已装备'
        primaryBtn.disabled = true
        primaryBtn.onclick = null
      }
    } else if (s.money < activeCard.price) {
      const deficit = activeCard.price - s.money
      primaryBtn.className = 'shop-btn shop-btn--warn shop-act-primary'
      primaryBtn.disabled = false
      primaryBtn.textContent = `余额不足 · 差 ${fmtMoney(deficit)}`
      primaryBtn.onclick = () => {
        setStatus(`还差 ${fmtMoney(deficit)}，去接桂林米粉外卖或打卡观景点赚桂林币吧！`, 'warn')
      }
    } else {
      primaryBtn.className = 'shop-btn shop-btn--primary shop-act-primary'
      primaryBtn.textContent =
        activeCard.price === 0 ? `免费确认 · ${activeCard.name}` : `购买 · ${fmtMoney(activeCard.price)}`
      primaryBtn.onclick = () => {
        if (busyPurchasing) return
        busyPurchasing = true
        primaryBtn.disabled = true
        try {
          const shopId = currentShop?.shopId ?? mode
          const quoted = quotePurchasePrice(activeCard.itemType, activeCard.itemId, activeCard.targetVehicleId)
          const res = executePurchase({
            shopId,
            itemType: activeCard.itemType,
            itemId: activeCard.itemId,
            targetVehicleId: activeCard.targetVehicleId,
            expectedPrice: quoted ?? activeCard.price,
            idempotencyKey: `${shopId}:${activeCard.itemType}:${activeCard.itemId}:${++clickSessionNonce}`,
          })
          if (res.ok && res.code === 'OK') {
            const committed = {...getState().wardrobe.equipped}
            previewSnapshot = committed
            if (activeCard.itemType === 'outfit_preset' || activeCard.itemType === 'outfit_item') {
              // Bought pieces are worn now; anything else still being tried on stays on the figure.
              previewDraft = activeCard.itemType === 'outfit_preset' ? {...committed} : withDraftPiece(activeCard.itemId)
              pushDraftPreview()
            } else {
              previewingLabel = ''
              previewBannerEl.hidden = true
              hooks.onPreviewRollback?.(committed)
            }
            setStatus(`成交！已扣除 ${fmtMoney(res.charged)}，当前余额 ${fmtMoney(res.balanceAfter)}`, 'ok')
          } else if (res.code === 'ALREADY_OWNED') {
            setStatus('您已拥有该项，已为您切换为可用状态。', 'ok')
          } else if (res.code === 'INSUFFICIENT_FUNDS') {
            setStatus(`余额不足，还差 ${fmtMoney(res.deficit ?? 0)}。`, 'warn')
          } else if (res.code === 'ALREADY_FULL') {
            setStatus(mode==='smoke'?'已持有 3 包香烟。':'电量与耐久已满，无需重复养护。', 'ok')
          } else {
            setStatus(`操作未完成（${res.code}）`, 'warn')
          }
        } finally {
          busyPurchasing = false
          render()
        }
      }
    }
  }

  function openInternal(nextMode: ShopOverlayMode, shop: ShopTriggerDef | null, initialTab?: string): boolean {
    if (open) close('user')
    mode = nextMode
    packStage.hidden = mode !== 'smoke'
    currentShop = shop
    activeTab = initialTab ?? (nextMode === 'service' ? 'service' : shop?.kind === 'ebike' || nextMode === 'garage' ? 'models' : 'presets')
    previewSnapshot = {...getState().wardrobe.equipped}
    previewDraft = {...previewSnapshot}
    styleFilter = 'all'
    revealSelected = true
    selectedKey = draftKeyForTab()
    previewingLabel = ''
    previewBannerEl.hidden = true
    setStatus('')
    open = true

    root.classList.toggle('wardrobe-overlay', nextMode === 'wardrobe')
    root.classList.toggle('garage-overlay', nextMode === 'garage')
    root.classList.add('show')
    document.body.dataset.shopOpen = '1'
    hooks.onBeforeOpen?.(shop, nextMode)

    if (shop) {
      setActiveShop({shopId: shop.shopId, kind: shop.kind, openedAt: Date.now()})
      emit({type: 'shop:open', shopId: shop.shopId, kind: shop.kind})
    }
    render()
    if (shop?.kind === 'ebike' || nextMode === 'garage' || nextMode === 'service') {
      const s = getState()
      const owned = s.garage.activeVehicleId ? s.garage.vehicles[s.garage.activeVehicleId] : Object.values(s.garage.vehicles)[0]
      const initModelId: PersonalEbikeModelId = owned?.modelId ?? 'lijiang_light'
      const initVisual: PersistedEbikeVisual = owned ? {...owned.visual} : {...PERSONAL_EBIKE_MODELS[initModelId].defaultVisual}
      hooks.onPreviewEbike?.({modelId: initModelId, visual: initVisual})
    }
    return true
  }

  function close(reason: ShopCloseReason = 'user'): void {
    if (!open) return
    const closedShopId = currentShop?.shopId ?? mode
    open = false
    root.classList.remove('show', 'wardrobe-overlay', 'garage-overlay')
    delete document.body.dataset.shopOpen

    // Strict rollback of any unpurchased preview back to real persisted equipped state
    const realEquipped = {...getState().wardrobe.equipped}
    if (previewSnapshot) {
      hooks.onPreviewRollback?.(realEquipped)
      previewSnapshot = null
    }
    previewingLabel = ''
    previewBannerEl.hidden = true
    setStatus('')

    if (currentShop) {
      setActiveShop(null)
      emit({type: 'shop:close', shopId: closedShopId, reason})
    }
    currentShop = null
    hooks.onAfterClose?.(closedShopId, reason)
  }

  closeBtn.onclick = () => close('user')
  randomBtn.onclick = randomizeDraft
  revertBtn.onclick = revertDraft
  wearBtn.onclick = wearDraft

  // 360° orbit drag & wheel/pinch zoom on the 3D preview stage
  const stagePointers = new Map<number, {x: number; y: number}>()
  let stagePinch = 0
  const pinchDist = () => {
    const [a, b] = [...stagePointers.values()]
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  }
  stageEl.addEventListener('pointerdown', event => {
    if (!open) return
    event.stopPropagation()
    // The draft bar lives on the stage: capturing its pointer would retarget pointerup and swallow the button click.
    if (event.target instanceof Element && event.target.closest('.shop-outfit-bar')) return
    try { stageEl.setPointerCapture(event.pointerId) } catch {}
    stagePointers.set(event.pointerId, {x: event.clientX, y: event.clientY})
    if (stagePointers.size === 2) stagePinch = pinchDist()
  })
  stageEl.addEventListener('pointermove', event => {
    if (!open) return
    const prev = stagePointers.get(event.pointerId)
    if (!prev) return
    const dx = event.clientX - prev.x
    const dy = event.clientY - prev.y
    prev.x = event.clientX
    prev.y = event.clientY
    if (stagePointers.size === 1) {
      if (mode === 'smoke') {packYaw += dx*.8; packPitch=Math.max(-80,Math.min(80,packPitch-dy*.5));orientPack()}
      else hooks.onOrbitDrag?.(dx, dy)
    } else if (stagePointers.size === 2) {
      const next = pinchDist()
      if (stagePinch > 0 && next > 0) hooks.onOrbitZoom?.((stagePinch - next) * 1.4)
      stagePinch = next
    }
  })
  const releaseStage = (event: PointerEvent) => {
    stagePointers.delete(event.pointerId)
    stagePinch = stagePointers.size === 2 ? pinchDist() : 0
  }
  stageEl.addEventListener('pointerup', releaseStage)
  stageEl.addEventListener('pointercancel', releaseStage)
  stageEl.addEventListener('lostpointercapture', releaseStage)
  stageEl.addEventListener(
    'wheel',
    event => {
      if (!open) return
      event.preventDefault()
      event.stopPropagation()
      hooks.onOrbitZoom?.(event.deltaY)
    },
    {passive: false},
  )

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return
    if (event.code === 'Escape' && !event.repeat) {
      event.preventDefault()
      event.stopPropagation()
      close('esc')
    }
  }
  window.addEventListener('keydown', onKeyDown, {capture: true})

  const offState = onState((_, changed) => {
    if (!open) return
    if (changed.has('money') || changed.has('wardrobe') || changed.has('garage') || changed.has('walletSeq')) {
      render()
    }
  })

  return {
    root,
    openShop(shopId: string, initialTab?: string) {
      const shop = getShop(shopId)
      if (!shop) return false
      return openInternal('shop', shop, initialTab)
    },
    openServiceBay(shopId: string) {
      const shop = getShop(shopId)
      if (!shop) return false
      return openInternal('service', shop, 'service')
    },
    openSmoke(message) {
      const opened=openInternal('smoke',null,'packs')
      if(message)setStatus(message,'warn')
      return opened
    },
    openWardrobe() {
      return openInternal('wardrobe', null, 'presets')
    },
    openGarage() {
      return openInternal('garage', null, 'models')
    },
    close,
    isOpen: () => open,
    dispose() {
      close('user')
      offState()
      window.removeEventListener('keydown', onKeyDown, {capture: true})
      root.remove()
    },
  }
}
