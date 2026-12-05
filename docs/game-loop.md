# 主循环：注册系统与推进一帧

> 状态：现行
> 负责范围：固定步长调度器的接口、执行顺序和系统读写边界
> 代码入口：`web/src/game-loop.ts`、`web/src/main.ts`
> 最后核对：2026-12-04

`createGameLoop` 是被动调度器，不请求浏览器帧。`main.ts` 的 `animate` 在正常帧派发 `gameLoop.frame(elapsedSeconds)`，`render.update` 提交一次画面，再唤醒等待这一帧的调用方。开场、上下文恢复补画和验收工具的手动重绘不是模拟帧。其余系统暂沿用原调用顺序和步长。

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

每个固定步按下表从上到下执行已注册的 `fixedUpdate(dt)`。所有固定步结束后，再按同一顺序各调用一次 `update(dt, alpha)`，即使这帧没有固定步也会调用。顺序与注册对象的键顺序无关。

| 注册键 | 读取 | 产出或写入 |
|---|---|---|
| `input` | 输入事件 | 当前步的按键状态、一次性指令 |
| `gameplay` | 输入、上一份已完成的模拟状态 | 玩法计时、任务状态、发给控制器的命令 |
| `player` | 玩家命令、角色或载具状态 | 控制目标；通过物理接口施力 |
| `physics` | 控制目标、碰撞世界 | 物理状态、前后两步的位置快照 |
| `traffic` | 道路、物理快照 | 交通车辆、信号状态 |
| `npc` | 道路、车辆与角色快照 | 行人、骑手与执勤警员状态 |
| `camera` | 跟随目标快照、视角输入 | 展示相机 |
| `stream` | 相机、目标位置 | 分块请求与加载队列 |
| `env` | 天气、时钟、观察位置 | 光照、植被与环境声 |
| `render` | 场景、相机、模拟快照 | 插值后的展示变换、画面 |
| `ui` | 已完成的状态与指标 | HUD、界面；操作以命令送回输入端 |

## 步长与计时

- 每步 `fixedStep = 1/60` 秒，每帧最多 `maxSteps = 6` 步。单帧超过 0.1 秒的增量不计入模拟，不在后续帧追赶。不要在迁移后的系统里用第二个累加器再推一次物理。
- `update` 收到的是实际帧间隔（秒），不是固定步长。`alpha` 是剩余时间除以步长；用它从上一步快照插值到当前快照，不要用插值结果覆盖模拟位置。
- 在 `frame()` 返回后读 `loop.systems()`：键为已注册的系统名，值为该帧全部固定步和展示回调的 CPU 耗时之和（毫秒），不是 GPU 耗时。每帧重新计数，未注册的键不存在。热路径可用 `loop.systemMs(name)` 免分配读取单个键（未注册返回 0）。
- `window.__glolPerf.systems()` 返回最近一个可见、帧间隔大于零的正常帧的 `{render, main}`，单位毫秒；首个样本前为零。`render` 是渲染提交；`main` 从进入帧回调计到 UI 和统计完成，不是系统求和。暂停早退与恢复补画不覆盖样本。未迁移系统不以零占位；该接口不等同于遥测窗口 p95。

## 验收

```sh
node --import tsx --test web/src/game-loop.test.mjs
node --import tsx scripts/verify-drive-timestep.mjs
npm run docs:check
```

调度器测试验证 30 Hz 与 120 Hz 在 10 秒内均推进 600 步、长帧最多补 6 步，以及执行顺序、插值系数和计时求和。步数一致不能替代整车输入回放的终点误差验收。

无渲染车辆夹具从 `(x,z)=(0,0)` 开始，在 Rapier 平地上用生产车辆控制器和变速箱回放 8 秒的加速、左右转和制动。`legacy` 复现旧 walker 的累加器，`variable` 直接用帧间隔步进作对照，`registry` 用注册表驱动。30/120 Hz 的 `registry` 终点差须小于 0.5 米，各自与 `legacy` 的偏差须小于 1 毫米。此夹具不加载城市场景，不覆盖真实路面、上下车、相机或联机。
