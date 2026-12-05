# UI 体系「山水印」

> 状态：现行
> 负责范围：「山水印」UI 体系：`--ui-*` 设计令牌、组件样式与界面套用规则
> 代码入口：`web/src/ui/theme.css`、`web/src/ui/`
> 最后核对：2026-12-05

网上桂林所有界面（主界面、游戏内 HUD、对话框、卡片、地图、反馈）共用一套设计语言：桂林山水 + 木刻书页 / 印章。唯一的来源是 `web/src/ui/theme.css`：颜色、圆角、阴影、间距、动效、字体都在那里定义成 `--ui-*` 变量，组件文件只引用变量，不再写新的色值、圆角和字号。

S1（2026-11）重做了「游戏外」界面（主界面、账号、加载、关于、指南、设置、竖屏提示、更新卡/更新条、封禁提示），并把令牌改成下面这一版；S2（游戏内 HUD / 快捷栏 / 地图 / 抽屉 / 提示）和 S3（各玩法面板）照这里套。

## 定位

这是一款**游戏**，面向所有人，而不是技术演示。文案用口语、不出现技术词（FPS、调用数、坐标等只在 `?debug` / `?verify` 下显示）。

## 三种材质

| 材质 | 用在哪 | 主要变量 |
|---|---|---|
| 墨青纸（深色） | 对话框、浮层、HUD 控件。实色，**常驻元素不用 `backdrop-filter`** | `--ui-surface` `--ui-surface-2` `--ui-surface-float` `--ui-text` `--ui-text-2` `--ui-text-3` `--ui-line` `--ui-line-strong` `--ui-fill` |
| 宣纸（浅色） | 需要阅读的东西：景点卡、景册、地图、加载页、选中态、钥匙帽、输入框 | `--ui-paper` `--ui-paper-2` `--ui-paper-hi` `--ui-ink` `--ui-ink-soft` `--ui-ink-3` `--ui-paper-line` `--ui-paper-fill` |
| 朱砂 | 当前画面上**唯一**最重要的动作（联机、提交、下一张、申诉），紧急 / 失败状态，以及印章本身 | `--ui-seal` `--ui-seal-hi` |

规则：

- 灰阶 + 一个强调色。朱砂不做装饰，同一屏只有一个朱砂主按钮；选中态用宣纸（`--ui-paper` 底 + `--ui-ink` 字），不用朱砂。
- 不用黄色徽标、薄荷渐变、装饰性渐变（主界面背景压暗的 `.home-shade` 除外）。
- 一个面只有一道线：要么 `border`，要么内衬印框，要么分隔细线，不叠加。
- 状态色 `--ui-ok` / `--ui-warn` / `--ui-error` 只用在小点、短句上，不铺底。

## 形状

| 用途 | 变量 | 值 |
|---|---|---|
| 标签、印章、小点子 | `--ui-r-xs` | 2px |
| 控件（按钮、输入框、分段、条） | `--ui-r-ctl` = `--ui-r-sm` | 4px |
| 小卡片 | `--ui-r-md` | 6px |
| 对话框 / 面板 | `--ui-r-lg` | 8px |
| 宣纸卡 | `--ui-r-paper` | 6px |
| 圆点、头像点 | `--ui-r-pill` | 999px（**只给圆点**，控件不再用） |

- 控件是矩形，高度 `--ui-h`（38px，触屏 42px）/ 大按钮 `--ui-h-lg`（48px）。触屏可点区域不小于 42px。
- **内衬印框**：对话框不画外边框、不加阴影，而是往里缩 `--ui-frame`（5px）画一道 1px 实色线 `--ui-frame-line`。
  做法是**一条** outline，闭合、不拼接，圆角随 `border-radius` 同心内收：
  `border:var(--ui-frame-pad) solid transparent;outline:1px solid var(--ui-frame-line);outline-offset:calc(-1px - var(--ui-frame))`。
  `--ui-frame-pad`（14px = 印框 5 + 线 1 + 一档间距 8）是面板四周的透明边框，底色铺满它；滚动内容只在边框以内裁切，
  所以**内容和滚动条永远在印框线以内**，滚到底也不压线，印框也不跟着滚。`.ui-panel` / `.about-panel` 已自带，组件里的内边距只写「印框以内还要多少」。
  游戏外的对话框（关于 / 设置 / 玩法指南 / 二维码）页眉固定、只有正文滚（theme.css 末尾那组 `:is(...)`）；新对话框想要同样效果，把正文类名加进去即可。
  不要再用 `header::before` 之类分段补线。
- 右上角关闭是方形 ×（`.about-close`，文字保留给读屏和测试）。

## 字

- 全站一种衬线字 `--ui-serif`；数字 / ¥ 用 `--ui-num`（衬线 + 系统无衬线兜底，`font-variant-numeric:tabular-nums`，类 `.ui-num`）。不加载网络字体。
- 字号阶梯只用 7 级：

| 变量 | 值 | 用途 |
|---|---|---|
| `--ui-fs-xs` | 12px | 注脚、标签、计数 |
| `--ui-fs-sm` | 14px | 正文、按钮 |
| `--ui-fs-md` | 16px | 强调正文、大按钮 |
| `--ui-fs-lg` | 20px | 对话框标题、模式名 |
| `--ui-fs-xl` | 28px | 页标题 |
| `--ui-fs-2xl` | 44px | 手机上的封面书名、少数大数字 |
| `--ui-fs-3xl` | 60px | 大标题上限。封面书名是例外的字标（IDOK-468）：「网上」竖排一列 +「桂林」两枚大字，字号走 `.home-title` 的 `--h1`（电脑 88–112px、竖屏手机 72–88px、横屏 54–68px）；Logo 去白底垫在「桂」下方当底座（位置按 brand-wordmark.py 打印的「桂」墨迹框）；竖屏手机书名压在目录正上方，上半屏留给封面场景；横屏手机目录在左（同电脑），书名在右下、落在人物脚边，夕阳和象鼻山露在中间。「桂林」用马善政体（Ma Shan Zheng，OFL）轮廓做 CSS 遮罩字标（`web/src/ui/home-wordmark.svg`，`scripts/brand-wordmark.py` 生成），「桂」高「林」低错落；h1 文字仍是「网上桂林」；页面不加载书法字体 |

- 字距：正文 `--ui-track-body`（.04em）、按钮 `--ui-track`（.1em）、标题 `--ui-track-title`（.2em）、大标题 `--ui-track-display`（.32em）。行高 `--ui-lh-tight`（1.25）/ `--ui-lh`（1.65）。

## 间距

`--ui-s-1` … `--ui-s-7` = 4 / 8 / 12 / 16 / 24 / 32 / 48px。对话框外沿先让出 `--ui-frame-pad`（14px），组件内再留 8px 左右（文字离面板外沿约 22px）、标题区 `4px 2px 8px 8px`；行与行之间用细线，不用卡片框。

## 阴影

`--ui-shadow-1`（贴面一点点）、`--ui-shadow-2`（浮起的卡，如引导卡）。对话框靠印框和遮罩区分层次，默认不加阴影。

## 动效

- 只做一次性的入场：上浮 ≤ `--ui-rise`（8px）、≤320ms（`--ui-slow`）、`--ui-ease`，多项依次错开 40ms 左右（`.ui-rise` + `--ui-delay`，或 `animation:ui-rise …`）。
- 按下缩放 `scale(var(--ui-press))`（.97）。
- 除加载转圈（`.ui-spin`）外不做循环动画（呼吸、漂浮、脉冲都去掉）。
- `prefers-reduced-motion`：全局把动画缩到一次、几乎无时长；转圈保留慢速 2.4s。

## 组件

`theme.css` 提供：

- 按钮：`.ui-btn`（墨青）、`.ui-btn--seal`（朱砂主动作）、`.ui-btn--paper`（宣纸）、`.ui-btn--line`（线框次要，**新**）、`.ui-btn--ghost`（无框文字）、`.ui-btn--lg`、`.ui-btn--block`；`.ui-icon-btn`（方形图标钮）；`.ui-link`（文字链接，**新**）。
- 面板：`.ui-panel` / `.about-panel`（墨青对话框，自带印框）；`.ui-sheet`（宣纸卡面，**新**，景点卡等用）。
- 表单：`.ui-field` + `.ui-input`（`:focus-visible` 和 `aria-invalid="true"` 有样式）。
- 标签与印：`.ui-tag`；`.ui-seal`（白文：朱底白字）、`.ui-seal--line`（朱文：朱字朱框，**新**）、`.ui-seal--ink`（墨线，次要，**新**）。
- 数字：`.ui-num`（**新**）。动效：`.ui-rise`、`.ui-spin`（**新**），关键帧 `ui-rise` / `ui-spin`。

## 令牌改了什么（S1）

- 圆角整体变小：`--ui-r-sm` 8→4、`--ui-r-md` 12→6、`--ui-r-lg` 18→8；新增 `--ui-r-xs` `--ui-r-ctl` `--ui-frame` `--ui-frame-line`。**全站**引用这些变量的地方（HUD、后台、钓鱼、直升机、各玩法面板）一起变方，这是有意的。
- `--ui-glass-solid` 改为实色 `--ui-surface`；`--ui-glass-line` / `--ui-glass-line-soft` 改为 `--ui-line-strong` / `--ui-line` 的别名。旧的 `--ui-glass*` 名字都保留，新代码请直接用 `--ui-surface*` / `--ui-line*`。
- 新增：`--ui-surface` `--ui-surface-2` `--ui-surface-float` `--ui-ink-950` `--ui-text*` `--ui-line*` `--ui-fill*` `--ui-scrim`、`--ui-paper-hi`（从后台块挪到全局）`--ui-ink-3` `--ui-paper-line*` `--ui-paper-fill`、字号 / 字距 / 行高 / 间距 / 阴影 / `--ui-rise` `--ui-press`、`--ui-sans` `--ui-num`。
- `--ui-h` / `--ui-h-lg`、颜色 `--ui-seal*` `--ui-paper*` `--ui-ink*`、区域与后台 `:root` 块不变。

## 令牌改了什么（S2 · IDOK-542 按键）

只加不改，旧令牌全保留：

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--ui-plaque` `--ui-plaque-frame` `--ui-plaque-inset` `--ui-plaque-r` | `--ui-surface-float` / `--ui-line-strong` / 3px / `--ui-r-sm` | 匾：常驻一组键的墨青纸面、内衬印框色、印框离边、圆角 |
| `--ui-wash-hover` `--ui-wash-press` | `--ui-fill-2` / 朱砂 72% | 匾内键悬停铺底 / 按下印压 |
| `--ui-press-t` `--ui-ease-press` | 90ms / `cubic-bezier(.3,0,.5,1)` | 按下快压；松手仍按 `--ui-fast` 回弹 |
| `--ui-press-seal` | .94 | 朱印按下缩放（比 `--ui-press` 压得深） |
| `--ui-focus-w` `--ui-focus-in` | 2px / -4px | 焦点环粗细；遮罩键、匾内键的焦点环向内收 |
| `--ui-ico-sm` `--ui-ico` `--ui-ico-lg` | 16 / 18 / 22px | 刻线小像尺寸：时辰栏 / 匾内键 / 物品栏 |
| `--ui-key` `--ui-fs-key` | 18px / 10px | 宣纸键帽边长与字号（10px 是七级字号阶梯外唯一例外，只给单键字） |
| `--ui-hit` | 42px | 触屏最小可点区 |
| `--ui-mask-bar` `--ui-mask-seal` `--ui-mask-round` | `seal-bar.svg` / `home-seal.svg` / `seal-round.svg` | 横条残边印 / 方印 / 圆印遮罩 |

`.ui-btn` / `.ui-icon-btn` 补齐手感：按下 `--ui-press-t` + `--ui-ease-press` 快压；`--seal` 按下压到 `--ui-press-seal`、`--paper` 压到 `--ui-paper-2`、`--line` / `--ghost` 压到 `--ui-fill-2`（裸 `.ui-btn` 不改按下底色，组件自定的底色不受影响）；焦点环用 `--ui-focus-w`。

新原语（theme.css）：`.ui-plaque`（匾，宿主须自带定位）、`.ui-seal-btn`（残边朱印键，`--square` / `--round` 换方印 / 圆印，焦点环收进印内）、`.ui-slip`（宣纸签）、`.ui-key`（宣纸键帽）、`.ui-ico`（`--ico` 指向一枚 `ico-*.svg`，`--sm` / `--lg`）、`.ui-hit`（透明 `::before` 撑到 `--ui-hit` 见方，画面不变）。

## 页面结构

- **主界面** `web/src/ui/home.ts`：直接打开网站时先到这里。背景是游戏内实景截图轮播（`public/home/*.webp`，用 `node scripts/home-shots.mjs` 从构建产物重新生成）。左栏：宣纸小卡 Logo + 大标题是主角；下面是「目录式」模式行——肖形印 + 名称 + 一句不超过 14 字的说明 + 右侧动作。目录上沿是一笔桂林山水线（`web/src/ui/home-skyline.svg`：象鼻山、普贤塔、水月洞、漓江、峰林），它的底边就是第一行的上发丝线；三枚模式印是桂林肖形印，不刻字（模式名就在旁边）：联机 = 日月双塔（`home-seal-mp.svg`）、游览 = 象鼻山水月洞（`home-seal-tour.svg`）、单人 = 漓江竹筏渔翁（`home-seal-solo.svg`），画面用 `::before` + `currentColor` 上色，所以朱印 / 墨印 / 悬停 / 续游当前行的配色规则不用动；外框用 `home-seal.svg` 做石刻残边，各歪一点。这些 SVG 只当遮罩（注释里不能出现 `--`，否则整张失效），生成脚本不入库，改形状直接改 SVG，颜色仍走 `--ui-*` 令牌，改形状只改 SVG。「联机」是唯一朱砂按钮，旁边小字显示在线人数；「游览」「单机」是线框按钮；「回到上次」是游览行下面的一行文字链接（继续游戏时主动作挪到当前模式那一行）。底部链接一行安静文字；抖音二维码桌面在右下角、手机收成左上小按钮。右上是账号。手机（竖屏 ≤760px、横屏高 ≤520px）默认收起：只留印章 + 模式名 + 动作，联机行保留说明；游览 / 单人说明、底部链接、署名收进目录下方的「更多」，钱包、印章进度、在线人数、续游始终显示。唯一状态是 `.home-more` 的 `aria-expanded`，CSS 用 `:has()` 读它，不另加 class。改结构后跑 `node scripts/verify-home-mp.mjs`。
- **游戏内**：左上“菜单 + 账号”（属于“你”），右上 dock（地图、模式、景册、拍照、反馈，属于“游戏”）。菜单或 Esc 回主界面，3D 场景暂停。
- **带参数的链接直接进游戏**：`?verify` `?spawn` `?view` `?mode` `?cam` `?feedback` `?play`（分享、反馈视角、测试脚本都靠它）。

## S2 / S3 怎么套

1. 先换令牌，不改结构：控件上的 `--ui-r-pill` 换成 `--ui-r-ctl`；写死的 `rgba(169,80,60,…)` 换成 `--ui-seal` / `color-mix(in srgb,var(--ui-seal) N%,transparent)`，`rgba(244,239,226,…)` 换成 `--ui-text*` / `--ui-line*` / `--ui-fill*`；字号收进 6 级阶梯。
2. 浮在 3D 画面上的常驻控件用 `--ui-surface-float` 实色，不用 `backdrop-filter`（只给临时遮罩 `.about-mask` / `::backdrop` 用）。
3. 每屏数一下朱砂：只留一个主动作；选中态、开关、当前项一律宣纸。
4. 对话框 / 抽屉直接用 `.about-panel` 或 `.ui-panel` 拿印框；景点卡、景册页、地图图例用 `.ui-sheet`（宣纸）。
5. 循环动画（呼吸、脉冲、闪烁）改成一次性入场或静态状态；保留加载转圈。
6. 改样式不改钩子：`class` / `id` / `data-*` / `aria-*` 是 TS 和 `scripts/*.mjs` 在用的，删之前 `rg` 一遍。
7. 桌面 1440×900、1280×720，手机横屏 844×390、873×403，竖屏 390×844 都看一遍，触屏可点区域 ≥ 42px。
8. 字不当图形：和封面三枚肖形印同理，按钮上单独一两个字撑起来的「图标」换成刻线小像，取桂林山水里的物件，不画通用火柴人 / 笑脸。手机拇指键（`web/src/ui/thumb-glyphs.css`）：跳 = 跃鲤、蹲 = 压低的斗笠蓑衣、远近 = 近实远虚两座峰、叫车 = 共享电驴、翘头 = 抬前轮电驴（开车时 `body[data-ride=car]` 换成 (P) 手刹，摔车 `data-ride-crash="1"` 换成蓑笠翁起身，`data-locked="1"` 变淡）、±挡 = 双箭头、压弯 = 燕掠弯道、拳 = 正面拳、表情 = 折扇；「扶」只在救人时出现，保留字。图是 `thumb-*.svg`（24 网格、黑 = 亮部）遮罩 + `currentColor`，字仍留在按钮里（`font-size:0`），读屏和脚本不受影响；指南手机表用同一枚 `.thumb-ico`。小地图「北」是 `home-seal.svg` 残边小朱印。街头皮肤 `body[data-hud=street]` 按 docs/style.md 第二期，不套这一条。
9. 按钮一律特制（IDOK-468 老板定，长期有效）：新做或改动的按钮不许直接套通用胶囊 / 圆钮 / 系统图标，要落在下面这套「匾 · 印 · 签」语言里，或在此基础上再特制：
   - 匾：HUD 上常驻的一组键是一块墨青纸面（`--ui-surface-float`，无外描边），内衬一道 3px 印框（`::after` + `--ui-line-strong`），悬停只在印框内铺底，按下印压。左上 `.hud-me`（菜单三笔 `hud-menu.svg`、名章 / 蓑笠翁 `hud-guest.svg`、线装书指南 `hud-guide.svg`、圆相复位 `hud-unstuck.svg`）、工具键（笔筒 `hud-tools.svg`）、任务条、交通劝导条都是这块匾。
   - 印：唯一主动作是朱砂印。横条主键用 `seal-bar.svg` 残边遮罩（交通劝导「开始执勤 / 吹哨」）；列表里每行的动作是四字方印（接单大厅 `.mb-btn`，`home-seal.svg` 遮罩，平时淡墨框，悬停 / 聚焦 / 按下才盖成朱砂，满屏只有手下一枚红）；挂在牌子边上的是骑缝竖印（钱包「接活」）。被遮罩的键焦点环必须收进印内（`outline-offset` 取负）。
   - 签：读的信息、选中 / 开着的状态用宣纸签（`--ui-paper` 底 + `--ui-ink` 字）：任务线路名、景册赏金、页签选中、工具展开。
   - 小像按第 8 条刻，不用 emoji、系统图标或一两个字撑图形；数字用 `--ui-num`，钱用 `--ui-ochre`；循环动画不用。
10. S2 按键规范「山水印」（IDOK-542，批 1 落在常驻底边）：
   - 只换材质，不动 fixed 元素的位置和尺寸盒子：去外描边时留 `1px solid transparent`，分组竖线改 `border-left-color:transparent`，键宽高不改。和街头皮肤共用的控件，新材质一律写在 `body:not([data-hud=street])` 下。
   - 匾（`--ui-plaque*`，`::after` 内衬印框）：`.hud-me`、时辰天气栏 `.sky-ui`、物品栏 `.hotbar`、读数条 `.hud-stats`、按键卡 `.keys-card`（折叠态也是方角匾，不再是药丸）。匾内键悬停 `--ui-wash-hover`，按下 `--ui-wash-press` + `--ui-press`（`--ui-press-t` 快压）。
   - 签：选中 / 开着的状态一律宣纸签——时辰天气的当前时辰与天气、物品栏手上拿着的那格（只有这一格露名字，香烟格「丢弃」态照常露字；未选中格只露小像）、香烟包数角标（`--ui-num`）、拇指键的蹲 / 远近 / 翘头 / 压弯。
   - 印：`[F]` 交互键 `.vehicle-action`（上车 / 上船 / 进店 / 共享电驴不再各配描边或霓虹底）和抽烟下一步 `.btn-smoke` 是 `--ui-mask-bar` 残边朱印，按下 `--ui-press-seal`，焦点环 `outline-offset:-5px` 收进印内；桌面 `[F]` 键帽是 `::before` 读 `aria-keyshortcuts` 的宣纸小方块（`--ui-key` / `--ui-fs-key`），不加子节点、不改 `textContent`。
   - 主动作避让（IDOK-981）：手机上 `.vehicle-action` 的基准位置仍由 CSS 给（竖屏摇杆列上方居中、横屏底边中段）；`web/src/ui/primary-action-place.ts` 在键位偏好、自定义键位、旋转、按钮文案变化时量一次真实盒子，求最小平移写到按钮的 `--va-dx` / `--va-dy`（`hud.css` 用独立的 `translate` 属性叠加，不改 `transform`、不靠 z-index）。规则：与拇指键、道具栏、顶边 HUD 留 6px，留在屏内，不进屏幕中央保留区（宽 30%–70%、高 22%–60%）；横挪优先于上下挪。纯函数 `placePrimaryAction` 的单测在 `web/src/ui/mobile-layout-editor.test.mjs`，按 `walk.css` 的槽位表覆盖 3 种布局 × 左右手 × 缩放 0.8–1.2 × 320/390 宽 × 横竖屏。
   - 拇指键：底色仍是 `var(--ui-glass)`、字体仍是 Noto Serif SC（`scripts/walk-quick.mjs` 逐键量），`::after` 叠一道离边 3px 的细圆印框，外沿套 `--ui-mask-round` 咬出崩口；选中态框线随纸底换墨线。
   - 摇杆是青玉罗盘：平的半透墨青盘面（不做径向渐变）+ 青玉细圈 + 四向刻度，摇杆头是宣纸圆片内衬青玉圈。远近滑轨是实色墨青刻度尺（不开 `backdrop-filter`），当前视距是一枚朱砂小圆印。
   - 刻线小像：`web/src/ui/ico-*.svg`，24 网格、黑 = 亮部，阴刻细线用 SVG `<mask>` 挖空，单枚 ≤ 2.5KB，**文件里不能出现 `--`（注释也不行）**，否则 CSS `mask` 整张失效。时辰 `ico-sky-dawn/noon/dusk/night`（晨 = 半日出地平线、午 = 高日照峰林、昏 = 日落峰后、夜 = 新月孤星），天气 `ico-sky-clear/mist/rain`，流转 `ico-flow-play`（暂停时显示）/ `ico-flow-pause`（两根竹节，流转时显示），物品栏 `ico-hand/camera/smoke/shop/rod/remote`。时辰栏按 `sky.ts` 写的 `data-sky` 选图，物品栏按 `data-slot` / `data-shop` / `data-act` 选图；字留在键里（`font-size:0` 或 `aria-label`）。圆印遮罩 `seal-round.svg` 外沿贴满 24 网格、三处崩口。
   - 循环动画：联机「连接中」的呼吸闪（`hud-mp-breath`）去掉，改静止赭黄点。

## 登录注册流程

登录是可选的，只用于提交反馈和接收回复提醒；每个账号页面底部都有“不登录也能玩 · 继续游玩”。

1. 登录 / 注册 两个标签页切换。
2. 注册：填写（邮箱、密码、昵称）→ 邮箱六位验证码 → 完成（自动登录）。进度条显示三步。
3. 忘记密码：输入邮箱 → 收验证码 → 设新密码 → 回到登录。
4. 重新发送验证码有 60 秒冷却。
5. 我的账号：头像字、昵称、邮箱、反馈邮件提醒开关、退出登录。

## Logo 与「关于」页（IDOK-148）

- Logo 是成员设计的像素画，原图 `docs/brand/logo-source.jpg`。`python3 scripts/brand-logo.py` 生成全部派生图：`public/brand/logo.webp`（关于页、进城加载卡）、`emblem.webp`（关于页 Logo 设计者卡）、`emblem-clear.webp`（外圈白底抠成透明，主界面书名落款）、`favicon-32.png` / `brand/favicon-64.png`、`apple-touch-icon.png`、`brand/icon-*.png`（manifest）。
- `logo.webp` / `emblem.webp` 底是白的：放在浅色/宣纸底上时给 `<img>` 加 `mix-blend-mode:multiply`，白底就透出底色；深色面上用 `emblem-clear.webp`，不要贴白底卡片。
- 「关于」页的贡献者名单在 `web/src/ui/contributors.ts`，按人列，每项贡献只写几个字（写代码 / 设计 / 实拍 / 反馈），不贴仓库 contributors。头像是该账号在游戏里的角色外形（`avatar` 字段，取自线上存档 `glol.avatar.v1`；没建角色的用默认外形），改完跑 `CHROMIUM=/usr/bin/chromium node scripts/contributor-portraits.mjs` 重新渲染 `public/contributors/*.webp`。玩家反馈处理完后，把反馈者的游戏昵称和反馈内容加进去（页面上写了「被采纳的反馈会署上你的昵称」）。只写昵称与公开主页。
