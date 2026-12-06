# 三条路线的性能门禁

> 状态：现行
> 负责范围：三条性能路线的采集、基线比较、PR 报告和真机校准
> 代码入口：`scripts/perf-gate/`、`web/src/traffic/index.ts`
> 最后核对：2026-12-05

## 基准路线

每条路线在清空站点数据的新页面中运行。种子为 926，游戏时间为 17:00，采样 30 秒。十字街从东南侧步行，解放桥西侧从停放的轿车开始驾驶并开启街面交通，飞行从 overview 预设向前。记录实际起终点，起终点距离不超过 1 米或没有绘制会使测量失败。路线定义见 `scripts/perf-gate/routes.mjs`。

## GitHub Actions 门禁

每个目标为 main 的 PR 触发 `.github/workflows/route-perf.yml`。Ubuntu 托管 runner 在一个 30 分钟 job 内检出 PR head 与 merge-base，工作目录固定在 PR 事件的 base SHA。两个断网容器分别构建 merge-base 和 PR 浏览器应用，后者只叠加候选 web/ 文件。Vite 配置使用基线版本；依赖、开发世界、公开 QA 桩、采样器和报告器均由 base 提供。候选构建容器只写自己的输出目录，宿主校验 dist 文件和版本后负责采样。首次运行通过 `npm run world:dev` 下载并校验 SHA-256，后续按世界摘要恢复缓存。npm 和 Playwright Chromium 按锁文件缓存。

Chromium 使用 SwiftShader、320×180、低档画质、256 米加载半径、关闭平面反射和 DPR 1。驾驶通过同一载具接手接口在停放轿车前方 5 米起步。两侧交替测量三轮，每条路线持续 30 秒。计数取路线起点加载队列清空后的完整绘制帧，draw calls 和三角形包含离屏绘制，geometries 和 textures 取 three.js 资源计数。地面路线用同一组起点坐标初始化出生区和人物落点，避免绕经出生门时随机留下阳桥栏杆等地标的 GPU 资源。步行和驾驶在开始预热前只加载交通路网，随后从固定种子和厘米精度的位置生成可见人车。单机公交在同一时刻表位置等待采样开始，再按真实时间推进，避免页面加载耗时改变公交 LOD。托管地面路线在加载和交通预热期间暂缓主场景绘制，恢复正常绘制后再等待队列稳定，随后读取已分配的资源。这样可避免在预热期间因帧率不同而绘制不同的临时场景。步行、飞行的 JS 堆取路线结束强制 GC 后的 MiB。驾驶在上车前先让车门处的地标流式加载和地面索引预热，随后在交通模板预热完成、交通尚未推进的同一起点连续取三次堆读数，每次等待一帧并强制 GC，以最小值作为本轮的常驻堆。原始读数 `warmHeapSamples` 和 30 秒驾驶结束后的 `endHeap` 均保存在 artifact，便于排查行驶途中出现的内存增长。每个指标比较三轮中位数，报告保留原始值并分别标记基线与 PR 的稳定性。

| 指标 | 相比基线允许增长 | 用途 |
|---|---:|---|
| draw calls、三角形、geometries、textures | 5% | 超出则测量 job 失败 |
| JS 堆 | 10% | 两侧均稳定时，增长超限使检查失败 |
| fps、frameP95、长帧占比、可用的分系统耗时 | — | 报告相对表现 |

两侧分别检验渲染计数。飞行三次须完全相同，否则失败；步行和驾驶的三轮极差除以最小值超过 3%（零与正数混合也算）时标为「波动，仅报告」，不单独拦合并，但三轮中位数增长超过阈值仍然失败。每条路线独立判断堆稳定性：若任一侧三轮极差超过该侧最小值的 5%（增长阈值的一半），将该行标为「不稳定，仅报告」。两侧极差均在界内时，才按三轮中位数判定堆增长。其他指标照常判定。渲染计数增长、三轮稳定性或稳定堆增长超限时，`route-perf / measure` 返回失败。采样、构建或数据校验失败也会使检查失败。仓库维护者在 main 的分支保护中将该检查设为必需后，失败会阻止合并。

基线为零时，硬指标的任何正增长都会超限。每轮两侧的 SHA、浏览器、场景快照与原始采样保存在 `route-perf` artifact，摘要见 Actions job summary。测量工作流仅有读取仓库权限。回帖工作流由默认分支上的 `workflow_run` 触发，从 GitHub 元数据匹配当前 PR，仅解析本次运行 artifact 中的数值。

## 每周校准（可选）

在接电源的 Mac 上保留相同的开发世界和 Chrome，用 Metal 实测每条路线的帧耗时。准备带公开 QA 桩的 dist，执行以下命令并保存原始 JSON。

```sh
node scripts/perf-gate/sample.mjs dist mac-metal.json
```

### 安卓与 iPhone 抽检

每周用同一台安卓和同一台 iPhone、同一个 main dist、横屏、相同刷新率与电源条件。在基准机上准备带采集入口的副本：

```sh
node scripts/perf-gate/device.mjs ../main/dist ../phone-build
python3 -m http.server 4173 --bind 127.0.0.1 --directory ../phone-build
```

安卓可用 USB `adb reverse tcp:4173 tcp:4173`，在真机 Chrome 打开 `http://127.0.0.1:4173/`。iPhone 可把副本传入设备上的本地静态服务器，用 Safari 打开其 localhost 地址。保持页面在前台，三条路线跑完后点“保存三条路线的真机测量结果”。每次开始前清除该本地站点的数据。移动端与 Mac 共用路线、输入、种子和采样函数，保留设备自身 DPR。手机 heap 为浏览器可读的采样末值，Safari 缺失时记 null。校准时分别记录机型、系统、屏幕刷新率、是否低电量模式和异常；将两个原始 JSON 以日期和机型命名，一并提交到 [docs/perf/](perf/)。


## 验收

```sh
node --test scripts/perf-gate/*.test.mjs
npm run docs:check
```

回归夹具在同一场景中增加 200 个独立网格。用相同输入依次测量基线和夹具，比较命令应返回退出码 1，报告应列出 calls 超限的路线。严格比较用 `node scripts/perf-gate/ci-report.mjs reports`；本地只生成报告时可加 `--report-only`。[M3 Pro 三跑与回归夹具实测](perf/2026-12-04-m3-pro.md)
