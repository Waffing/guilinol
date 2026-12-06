# 主循环：注册系统与推进一帧

> 状态：现行
> 负责范围：固定步长调度器的接口、执行顺序、系统读写边界和状态所有权
> 代码入口：`web/src/game-loop.ts`、`web/src/main.ts`、`web/src/state-owner.ts`、`web/src/walk/commands.ts`、`web/src/traffic/contact.ts`
> 最后核对：2026-12-05

`createGameLoop` 不请求浏览器帧。正常帧由 `main.ts` 调用 `beginFrame(elapsedSeconds)` 分配固定步数；`updateThrough('player')` 先执行角色与载具，主循环读出本帧物理耗时，再处理首帧和第二帧的一次性加载、按需请求交通模块，然后 `updateThrough('ui')` 依次执行其余全部系统并提交画面。`animate()` 里不再有逐帧推进的玩法或展示调用；剩下的只是帧胶水：定位权限轮询 `geoTick`（要在暂停早退前运行）、早退判断、视口同步、离开室内检测 `leaveIndoorIfMoved`（决定本帧是否室内，必须先于派发）、首帧加载、帧等待者、采样与遥测、自适应分辨率。分段派发不会重复执行系统；帧等待者在提交后唤醒。开场、恢复补画及手动重绘不是模拟帧。

`player.beginFrame(dt, alpha, steps)` 每帧准备一次输入。每个 1/60 秒子步先由 `player.fixedUpdate` 写运动目标，再由 `physics.fixedUpdate` 执行 Rapier 步进。车辆空间细分时须先提交中间姿态，再继续碰撞查询；本步完成才轮到交通系统。`player.update` 只在整批结束后展示一次，包括零步帧。静止子步可合并。单帧最多追赶 0.1 秒。手动 `walk.tick(dt)` 使用独立的同规格时钟并同步执行相同的步进请求；出生、上下车等一次性位置同步仍立即生效。

`player.update` 先展示步行角色（含相机跟随），再执行提前相机入口，然后在室外且未切换时推进直升机、公交、出租车和拼车，最后更新直升机舱内巡航标记。这些载具会接管相机，所以必须排在相机展示之后。

`gameplay.update` 排在交通之后、NPC 之前，读本帧已完成的模拟状态；它写给控制器的命令在下一帧的固定步生效。依次执行：新手引导、成就；室外时再执行游玩 HUD（任务标记、导航、地图、遥控无人机）、单机、米粉、饮品、执勤任务；未切换且没有地面换乘时推进三个室内场景；最后是存档节流。无人机和执勤剧情会覆盖相机，所以它们排在角色相机之后、渲染之前。`ui.update` 在渲染之后约每 400 ms 刷新一次调试状态行和性能面板。

`env.beginFrame` 处理画质采样、城市时钟和天气混合，使本帧固定步、成就和执勤能读取本帧天气。`env.update` 在分块和室内更新后、渲染前执行，按当前角色和相机位置更新旗帜、屏幕、草、大气光照、环境声及远景物件（远景可见性仍每 250 ms 检查一次）。草和着色器使用浏览器帧时间戳；环境声的单帧增量仍最多 0.1 秒。开场预览独立推进时钟和大气，不启动整个游戏循环；暂停早退不推进环境。

`camera.update` 负责日常自由飞行控制与边界、角色跟随（含载具、船、楼梯过渡）、商店展台镜头。迁移期间这是展示顺序的一个例外：角色展示、钓鱼和分块等旧代码同帧读相机，故 `presentCameraBeforeReaders()` 可在首个读者之前同步执行此注册回调。它不推进其他系统或固定步，也不会在经过 `camera` 槽时再次执行。角色内调用时，镜头 CPU 时间只归 `camera`，不归 `player`。等早期读者迁入顺序正确的系统后，应删除这个提前执行入口。

手动 `walk.tick`、出生/落点、缩放与开场依旧即时更新，不消耗本帧的注册槽。执勤剧情镜头仍可锁住跟随，拼车、直升机等玩法保留镜头接管顺序；它们混合推进玩法与展示的旧回调不整体计作 `camera`。

`stream.update` 在 NPC 和相机展示后、环境和渲染前运行一次。首帧、切换中和室内不调度街区。加载中心优先取直升机前视点、公交前视点、行走目的地、活动角色位置，最后才是自由相机；仅自由相机计算飞行前视。分块、升级道具、地标和步行模块预取按此顺序调度。`stream` 计同步 CPU 耗时，不含异步下载；旧性能面板的 `streamMs` 直接读取同一计时。开场和传送就绪检查仍可直接驱动加载，不额外推进注册表。

## 怎么用

由主循环在初始化时把系统按名称传入，只注册需要的入口。不要在子系统里另建循环。下面的示例演示如何用已有的两个相邻位置快照更新模型：

```ts
const loop = createGameLoop({
  physics: { fixedUpdate(dt) { previous.copy(current); advancePhysics(dt, current) } },
  render: { update(_dt, alpha) { mesh.position.lerpVectors(previous, current, alpha) } },
})
```

在已有帧回调中调用 `loop.frame(elapsedSeconds)`，传两帧的时间差（秒），不是浏览器时间戳（毫秒）。暂停恢复时调用 `loop.reset()` 清除不足一步的余量，同时重置调用方的帧时间戳；`reset()` 不会重置游戏状态。

## 系统顺序与读写边界

Walker 落点或控制权重置时，会丢弃本帧未执行的子步，同时废弃旧位置快照。每次提交常规物理步（含车辆空间细分）前，复核角色已激活、世界未锁、非拼车接管且控制阶段的重置代号仍有效；否则取消待提交请求。下一次展示或子步以实时身体位置建立快照，不跨落点插值。空闲合并仍保留正常的分数步余量。

每个固定步按下表从上到下执行已注册的 `fixedUpdate(dt)`。所有固定步结束后，再按同一顺序各调用一次 `update(dt, alpha)`，即使这帧没有固定步也会调用。顺序与注册对象的键顺序无关。

| 注册键 | 读取 | 产出或写入 |
|---|---|---|
| `input` | 输入事件 | 当前步的按键状态、一次性指令 |
| `player` | 玩家命令、角色或载具状态 | 控制目标；通过物理接口施力；直升机、公交、出租车、拼车 |
| `physics` | 控制目标、碰撞世界 | 物理状态、前后两步的位置快照 |
| `traffic` | 道路、物理快照 | 交通车辆、信号状态 |
| `gameplay` | 本帧已完成的模拟状态 | 玩法计时、任务状态、HUD 标记、发给控制器的命令（下一帧生效）；先推进已进入的副玩法模块 `playModules.system`（[副玩法模块](play-modules.md)） |
| `npc` | 道路、车辆与角色快照 | 行人、骑手与执勤警员状态 |
| `camera` | 跟随目标快照、视角输入 | 展示相机 |
| `stream` | 相机、目标位置 | 分块请求与加载队列 |
| `env` | 天气、时钟、观察位置 | 光照、植被与环境声 |
| `render` | 场景、相机、模拟快照 | 插值后的展示变换、画面 |
| `ui` | 已完成的状态与指标 | HUD、界面；操作以命令送回输入端 |

## 状态所有权

每块核心状态只有一个拥有者，每帧会被多个系统读到的状态都登记在下表，新增跨系统状态时补一行。拥有者在自己的步骤里写；其他系统只读，或者调用拥有者的命令。命令有两种：

- **排队命令**：调用方只排一条请求，拥有者在自己的下一次更新开头统一处理。处理晚于调用，最多晚一帧（≤ 1/60 s）。别的系统要在模拟中途改状态时用这种。
- **同步命令**：拥有者导出的函数，内部以拥有者身份立即写。用于一次性操作（上车、结算、传送）和验收脚本。

| 状态 | 拥有者（代码） | 谁读、怎么读 | 其他系统怎么改 |
|---|---|---|---|
| 角色位置、速度、朝向、角色体（Rapier） | `player`（`web/src/walk/index.ts`） | `walker.position`、`footPosition`、`yaw`、`vehicle` 只读 | 同步：`walkTo` / `walker.enter`、`clampPosition`、`resumeAt`、`face`、`hold`、`carry`；乘车时只能走下方的乘客座位接口 |
| 摔倒状态（`knockdown` 单例） | `player`（`walk/knockdown.ts`，由 walker 推进） | `isDown()`、`walker.knockdown.getSnapshot()` | 排队：`playerCommands.knockdown(source, kind, dir, severity, opts)`（`walk/commands.ts`）；同步：`walker.knockdown.trigger(...)` 仅限验收和调试 |
| 乘客座位（谁在带着角色坐车；直升机、公交、出租、拼车各自的阶段由各模块 `tick` 拥有） | `player`（`walker.passenger`） | `walker.passenger.holder` | 同步：`board(source)` 占座 → `pose(source, …)` 每帧摆姿态 → `alight(source, point)` 下车；中止时 `release(source)`。`source` 取 `bus` / `taxi` / `helicopter` / `carpool`。拼车的 `walker.carpool.sit/exit/adopt` 同样按 `carpool` 占座检查 |
| 当前载具（自己驾驶的车、电动车、船） | `player`（`walk/ride.ts`、`walk/vehicles.ts`） | `walker.vehicle`、游戏状态 `mode` / `vehicle` | 同步：`walker.shop.triggerInteract()`（上下车键）、拼车 `walker.carpool.adopt` |
| 交通实体（街道车辆、骑手、公交碰撞体的 `holdUntil`、`knock`） | `traffic`（`web/src/traffic/sim.ts`、`traffic/index.ts`，命令在 `traffic/contact.ts`） | blocker、`useTrafficSolids`、`visitTrafficSolids`、`resolveContact` 的碰撞结果 | 排队：`trafficCommands.hold(solid, untilMs)`、`trafficCommands.knock(solid, impulse)`，`traffic` 槽每个固定步开头 `applyTrafficCommands()`。`traffic` 自己调用时立即写 |
| 执勤拦停（`haltedByDuty`） | 执勤玩法（`traffic-duty/`、`traffic/duty-traffic.ts`） | 交通模拟只读 | 迁移中：执勤直接写交通实体字段，暂未改为命令 |
| 钱、交易流水、衣柜、车库、已找到的景点 | `wallet`（`web/src/game/commerce.ts`、`game/save.ts`） | `getState()`、`onState()`、事件 `money:change` | 同步：`creditReward`、`settleMissionReward`、`executePurchase`、`chargeFine`、`fishingTransaction`、`cardsTransaction`；自带扣费流程的模块（公交、奶茶、出租）写盘后调 `commitWalletBalance(money)`，换装同步调 `commitWardrobeSlice`。本地余额只是预记账，权威余额在服务端钱包，登录后由 `cloud-session` 经 `economy-sync` 结算（[服务端权威经济](economy.md)） |
| 任务进度（当前任务、步骤、计时） | `missions`（`web/src/game/missions.ts`） | `getState().mission`、`game.missions.status()` | 同步：`game.missions.start/abandon`；完成时任务模块调钱包的 `settleMissionReward` 发赏金，自己不改余额 |
| 联机身份与他人状态 | `net`（`web/src/net.ts`） | `walker.net.me()`、`list()`、`vehicles()` | 通过 `net.send` 发消息，由服务器广播回来 |
| Rapier 世界与固定步快照 | `physics`（walker 的物理阶段） | 物理快照只读 | 不直接调 `world.step()`；需要额外步进时走 walker 的步进请求 |
| 信号灯时钟 | `traffic`（`citySignalClock`） | 交通、公交、执勤只读 | 执勤交通经 `dutyTraffic.step` 的参数影响 |
| 人群、骑手、执勤警员展示 | `npc` | 展示只读 | 警员状态由执勤任务回调 `setJiefangState` 设置 |
| 商店、通缉、试驾、交互提示 | `gameplay`（`game/state.ts`） | `getState()`、`onState()` | `setActiveShop`、`setWanted`、`setActiveTestRide`、`setPrompt` 等 setter，再由 `onState` 广播 |
| 成就进度 | `gameplay`（`achievements.tick`） | 成就面板只读 | 只喂每帧观测值，结算走服务端 |
| 展示相机 | `camera`；拼车、直升机、无人机、执勤剧情可在本帧覆盖；入场影片的 `CinemaRig`（`main.setCinemaRig`）设置后由 `camera` 槽调用它摆相机 | 分块、渲染只读 | 镜头锁和接管经各玩法自身入口；不要在 `camera` 之外另建跟随 |
| 分块加载队列、渲染距离 | `stream` | 只读 | `stream.setRenderRange`；传送和开场就绪检查直接驱动加载 |
| 城市时钟、天气、画质档位 | `env`（`clock`、`gfx`） | 只读 | 调试面板改画质走 `gfx` 的设置入口 |
| 调试状态行、FPS 角标 | `ui` 与帧胶水 | 只读其他系统的指标 | — |

### 越权报警

`?debug` 下打开开发期断言（`web/src/state-owner.ts`）。写入者是最内层 `withOwner(owner, fn)` 声明的身份；没有声明时取主循环正在执行的系统（`physics` 槽算 `player`），都没有时是 `outside-loop`。以下写入口会检查：

| 写入口 | 要求的写入者 |
|---|---|
| `knockdown.triggerKnockdown`（摔倒单例） | `player` |
| `_commitPersistedSlice`（游戏状态里的钱包、衣柜、车库、景点、已完成任务） | `wallet` |
| `applyTrafficCommands`（有排队命令时） | `traffic` |
| `walker.passenger.pose/alight`、`walker.carpool.sit` | 当前占座的 `source` |

不符合时控制台打印 `[ownership] <writer> wrote <state> (owner: …)`，每个「状态 + 写入者」只打印一次，`window.__glolOwnership.violations()` 返回全部记录（含次数和首次调用栈），`reset()` 清空。不带 `?debug` 时 `guardOwned` 不包装方法，`checkWrite` 只做一次布尔判断。

新增核心状态时：在上表登记拥有者和命令；拥有者的写入口调用 `checkWrite(state, owner)` 或用 `guardOwned` 包装；拥有者在主循环之外的入口（事件回调、手动单步）用 `withOwner` 声明身份。不要为了消除报警在调用方套 `withOwner`，应改成调用拥有者的命令。

## 动画循环白名单

`npm run check:raf` 统计 `web/src` 中直接调用 `requestAnimationFrame` 或 `setAnimationLoop` 的文件和次数，与 `scripts/check-raf.mjs` 的白名单比对。新文件出现调用、或已登记文件的次数增加时失败；次数减少时提醒收紧上限。白名单分四类：

- `main`：`shader-warmup.ts` 的 `glGuard` 持有主循环的 `setAnimationLoop`；`main.ts` 在主画布丢上下文、主循环停摆时起一条兜底帧，只调用 `playModules.pausedFrame`，恢复即停。
- `screen`：封面、开场影片、捏人台。它们用独立画布或渲染器，在进城前或主循环不画城市时运行，关闭即停。牌桌、看鱼弹窗、罚单终端、摇杯节拍圈、牌局数字滚动已改为副玩法模块，由主循环经 `playModules` 给帧，不再登记（[副玩法模块](play-modules.md)）。
- `bounded`：有时长或队列上限的短循环，例如金额滚动、地标解码队列、分块时间切片。`play/index.ts` 的 `flyCamera` 镜头过渡会写主相机，待迁入 `camera`。
- `once`：只等一两帧，用于加 class、聚焦、量布局或合并重绘。

FPS 角标不再自开循环：主循环每次回调先调用 `countStatsFrame()`（暂停帧也计数），再进入早退判断。

## 步长与计时

- 每步 `fixedStep = 1/60` 秒，每帧最多 `maxSteps = 6` 步。单帧超过 0.1 秒的增量不计入模拟，不在后续帧追赶。不要在迁移后的系统里用第二个累加器再推一次物理。
- `update` 收到的是实际帧间隔（秒），不是固定步长。`alpha` 是剩余时间除以步长；用它从上一步快照插值到当前快照，不要用插值结果覆盖模拟位置。
- 在 `frame()` 返回后读 `loop.systems()`：键为已注册的系统名，值为该帧全部固定步和展示回调的 CPU 耗时之和（毫秒），不是 GPU 耗时。每帧重新计数，未注册的键不存在。热路径可用 `loop.systemMs(name)` 免分配读取单个键（未注册返回 0）。
- `window.__glolPerf.systems()` 返回最近一个可见、帧间隔大于零的正常帧的 `{player, physics, traffic, npc, camera, stream, env, gameplay, ui, render, main}`，单位毫秒。`physics` 只计本次 walker 回调内的 Rapier `world.step()`；`player` 扣除这段时间，包含直升机、公交、出租车和拼车，室内或载具接管时也照常上报。`traffic` 和 `npc` 分别计时，不相互扣减。`env` 合计帧首和展示两个阶段的 CPU 时间，不含异步资源加载；`render` 是渲染提交；`main` 是整帧耗时。暂停早退与恢复补画不覆盖样本。该接口不是遥测窗口 p95；同一组逐帧数值另外送进 10 秒遥测窗口（`kind=systems`，各系统 p95）和 `?debug` 左缘面板，见 `docs/perf-budget.md` §4.2–4.3。

## 验收

```sh
node --import tsx --test web/src/game-loop.test.mjs web/src/state-owner.test.mjs
node --import tsx scripts/verify-drive-timestep.mjs
CHROMIUM=/usr/bin/chromium node scripts/verify-ownership.mjs   # 需先构建；?debug 下步行、开车、摔倒、送外卖无越权
OWNERSHIP=1 BASE=http://127.0.0.1:4840 node scripts/verify-taxi.mjs   # 打车上下车无越权，先 vite preview
npm run docs:check
npm run check:raf
```

`state-owner.test.mjs` 验证写入者判定、越权只报一次、角色命令按序处理、交通命令在 `traffic` 步写入。

调度器测试验证 30 Hz 与 120 Hz 在 10 秒内均推进 600 步、长帧最多补 6 步，以及执行顺序、插值系数和计时求和。步数一致不能替代整车输入回放的终点误差验收。

无渲染车辆夹具从 `(x,z)=(0,0)` 开始，在 Rapier 平地上用生产车辆控制器和变速箱回放 8 秒的加速、左右转和制动。`legacy` 复现旧 walker 的累加器，`variable` 直接用帧间隔步进作对照，`registry` 用注册表驱动。30/120 Hz 的 `registry` 终点差须小于 0.5 米，各自与 `legacy` 的偏差须小于 1 毫米。此夹具不加载城市场景，不覆盖真实路面、上下车、相机或联机。

街道交通在 `traffic.fixedUpdate` 中每三个 1/60 秒步推进一次（20 Hz）。`traffic.update` 在分块加载之前展示，使用未满三个步的余量与渲染 `alpha` 外推，而不另设墙钟累加器。场内至少 8 个交通实体时，75 m 外的普通机动车在 20 Hz 模拟步完成后更新显示；近处车辆在渲染帧间继续外推。`traffic.update` 在室外时随后推进执勤交通和十字街信号灯；执勤交通读上一帧的执勤任务状态，执勤任务本身在 `gameplay` 推进，二者先后与迁移前一致。

`npc.update` 消费本帧街道交通留下的展示余量，依次更新行人、摔倒姿态、骑手及其车辆；零模拟步的帧也可展示。交通关闭、静态验收或路网尚未就绪时，不复用上一帧余量。手动街道单步同样在车辆后更新人物，但不推进主循环或执勤警员。室外警员在本帧执勤逻辑之后更新，不依赖街道交通是否开启。至少有 8 个骨骼行人时，45 m 外的稳定步态最多每 100 ms 更新一次，步态过渡仍逐帧更新。
