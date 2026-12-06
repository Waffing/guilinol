# 入场影片

> 状态：现行
> 负责范围：新角色进城时播放的入场影片：导演镜头框架、镜头表、世界内客机与两江机场跑道降落、交还操作
> 代码入口：`web/src/intro/`、`web/src/airliner.ts`、`web/src/look/airport.ts`
> 最后核对：2026-12-06

新角色捏完人、引擎加载完成后，用游戏自己的相机在真实城市里拍一段约 60 秒的片子（流式加载的城市、真实光照/雾/时辰、真实行人和车流、米粉店和奶茶店），然后客机在两江机场真实跑道上降落，最后在 T2 到达厅交还操作。目前只有 `?intro=1` 会播放（`web/src/intro/arrival.ts` 的 `arrivalFlowOn`），验收通过后再对玩家打开。

## 怎么用

- 测试页：`?verify&play=solo&intro=1`，进城后自动开播；`玩法指南` 里的「重看入场影片」也能重播（不触发到达厅）。
- 跳过：Esc、右下「跳过」按钮（手机同位置）。跳过后先黑场，等玩家脚下的地面加载好（最多 10 秒）再交还。
- 播放期间玩家冻结在 T2 上客区并隐藏，HUD、小地图、聊天、提示、联机名牌全部隐藏，所有键盘和触屏输入归影片。
- `?verify` / `?debug` 下有 `window.glolIntro`：
  - `seek('crossing')` 或 `seek(43.6)`：跳到某个镜头或片内秒数（先在黑场等这里加载好，再从该进度开始）；
  - `pause(true|false)`：冻结 / 继续片内时间（冻结时镜头保持不动，方便截图）；
  - `shot()`：`{id, index, t, phase}`，`phase` 为 `opening | hold | play | out | arriving | over`；
  - `stats()`：当前镜头、黑场次数和累计秒数、内圈是否就绪、已加载/加载中分块数、交通格状态、draw call、时辰、拟合出的跑道；
  - `skip()`、`duration`。

## 设计与接口

- **导演**（`director.ts`）：通过 `main.setCinemaRig(rig)` 接管。主循环的 `camera` 槽每帧调用 `rig.frame(dt)` 摆相机；`stream` 以 `rig.focus` 为中心加载（`rig.aerial` 用直升机的高空预算，`rig.ahead` 预取下一个近处镜头）；交通/行人、十字街信号灯、米粉店和奶茶店的距离门控都改看 `rig.npc`。不新建渲染器，不另起动画循环。
- **镜头**（`shots.ts`）：一个镜头一个对象 `Shot {id, seconds, anchor, hour?, camera(t, ctx), setup?, caption?, npc?, people?, cut?, near?}`，`camera` 是进度 t∈[0,1] 的纯函数，返回 `{pos, look, fov?, roll?}`。`anchor` 是切到这一镜前必须加载好的地方（`ground` 可给出无分块时的地面高度）。
- **切镜与加载**：切镜时焦点移到下一镜的 `anchor`，黑场等 `stream.isInnerReady`（内圈分块 + 碰撞地标）就绪；`people: true` 的镜头还要等该处交通格模拟就绪。近处（< 3 km）的下一镜在当前镜播放时用 `ahead` 预取，黑场上限 4 秒；市区 ↔ 机场（约 25 km）不同时保留两地分块，黑场上限 12 秒。超时照常切并计入 `stats().holds`。
- **`ShotContext`**：`runway`、`jet`、`cabin`、`ground(x, z)`、`base`（镜头开始时锚点地面高）、`landing(s)`、`poseJet(state)`、`smoke(state)`、`player()`（座位上的玩家角色）、`crowd(at)`（把行人/交通/店铺焦点放到某处）、`elapsed`。
- **跑道**（`runway.ts`）：从世界包的 `airport-props.json` 用跑道边灯做主轴拟合（中心、方向、长 3180 m、宽 46 m、标高 164.7 m），降落方向取滑跑终点靠近 T2 的一端。世界包没有机场时用 `shots.ts` 里记录的同一组拟合值。
- **`landing(rw, s)`**：s 为距主轮接地的秒数。进近 70 m/s、3° 下滑，接地前 300 m 起 Hermite 拉平（接地下沉率约 0.84 m/s）；接地点在入口后 330 m；接地后 2.6 秒前轮落地；3–17 秒反推（减速 3.4 m/s²）到 12 m/s，然后滑行到 9 m/s。返回主轮接地点坐标、偏航、俯仰、滚转、起落架、反推、地速、是否主轮/前轮着地。起落架在 s = −75…−65 秒放下。
- **客机**（`airliner.ts`）：涂装与停机坪上的 `airliner` 道具一致（白机身、青色腰线和垂尾、银色机翼），几何更细（车削机身、发动机、可收放的起落架、反推板、航行灯/信标/着陆灯）。材质 `airlinerLook`（`look/airport.ts`）：非金属漆面 + 天空补光，背光时白机身也不发黑，夜里补光减弱。窗边一排舷窗是真的开口，小机舱（`createCabin`，座椅、舷窗框、行李架，颜色里烘焙了室内光，不往城市场景加灯）挂在客机上，窗外就是真实世界。
- **交还**：最后一镜结束（或跳过）→ 黑场 → 焦点回到玩家、等脚下地面 → 恢复相机 FOV/近裁面、时辰（跟回全服或原来的本地时间）、天气、名牌、角色显示 → 调 `arrive`（新角色：`main.finishArrival()` 进到达厅并开始新手引导）→ 淡出黑场。新角色入场时 `main.deferArrival(true)` 让 `spawnCreatedCharacter` 只把人放到上客区，到达厅和新手引导等影片交还后再开始。

## 约束

- 播放期间分块常驻量与平时进城同级：同一时刻只保留一处的内圈（加上近处预取），远跳会释放上一处。
- 客机三个绘制调用（机身、起落架、反推板）+ 7 个灯球；小机舱一个；轮胎烟一个实例化网格。
- 不改 `arrivalFlowOn`；构图、配色、字幕可直接改 `shots.ts` 和 `look/airport.ts`。

## 验收

```sh
# QA 树（ops 私有叠加层 + 含机场的真实世界包），在树根目录：
node film.mjs            # 逐镜 seek + 暂停，记录 stats 并截图；PHONE=1 为 844×390
FULL=1 node film.mjs     # 不暂停完整播放，记录时间线、黑场次数和内存
```

通过标准：每镜 `stats().ready === true`（内圈无空白分块），`crossing` 镜头交通格 `ready` 且行人数 > 0；完整播放后 `document.body.dataset.intro` 被清除、相机交还玩家；手机播放期间内存不高于平时新号进城。
