# 地标和街道生成约定

> 状态：现行
> 负责范围：地标 GLB 生成、打包、配置字段、承重底面审计，以及世界数据修补（`pipeline/fixes/`）的格式与迁移规则
> 代码入口：`pipeline/landmarks.json`、`pipeline/landmarks/`、`pipeline/pack_landmarks.py`、`pipeline/audit_grounding.py`、`pipeline/fixes.py`、`pipeline/fixes/`、`pipeline/verge_notches.py`、`pipeline/legacy_hidden_parts.py`、`pipeline/yueya_slope.py`、`pipeline/world-steps/0002-fixes.json`、`web/src/baked-fixes.ts`
> 最后核对：2026-12-06

`pipeline/landmarks.json` 管运行时资源，`pipeline/landmark-refs.json` 只管照片参考。`anchor` 使用 `[经度,纬度]` 或 `node/123`、`way/123`、`relation/123`；模型本地坐标 x 向东、y 向上、z 向南，单位米，原点落在地面。`rotation` 单位度，绕 y 轴。`replace` 接受 Overture UUID / OSM 要素键数组，或 `{"polygon":[[经度,纬度],…]}`。`replacePolygons` 是额外的经纬度环，用来清掉模型实际占住、但对应 OSM 面比模型大的房子。线状的桥写进 `replace` 后不再生成程序化桥面。`flatten` 为 `{"polygon":[…],"elevation":绝对高程米}`。

每个生成脚本 `pipeline/landmarks/<id>.py` 接收一个临时输出目录，把未压缩 `<id>.glb`（内嵌图片）和源 PNG 写进去。安装**原生** meshoptimizer gltfpack v1.0（含 BasisU；不是 npm 的 wasm 版），放入 PATH 或设置 `GLTFPACK` 后运行 `npm run landmarks`。生成的 GLB 和同名 JSON 包围球/LOD 元数据一起提交。命名 `lod0` / `lod1` / `lod2` 的节点分别在近、中、远距离显示；没有相应层级时隐藏。`collision: mesh` 读取 `collision*` 子树，`box` 用世界包围盒，`none` 无碰撞。

招牌文字会生成几何面。构建使用 Noto Sans CJK Bold 2.004；系统没有对应版本时会从字体项目下载到 `.world-cache/fonts/` 并核对 SHA-256。离线构建可预置同版本文件。

`uv run python pipeline/refresh_osm.py` 从原始交接查询扩充街道节点，可传 `--endpoint`。仅在结果完整且为 2026-11 快照时替换 `raw/osm-2026-11.json`；没有新文件时可用交接底图构建。`npm run world` 写出逐路段 `street-report.json`，标明 `width`、`lanes`、`frontage` 和估算来源。GL04 街道段追加可选的第 4 项：信号灯杆位置，单位同灯位。

`web/src/look/tiles.ts` 控制近景贴图开关、距离与各类平铺米数；白色 KTX2 为乘色占位。`npm run verify:walk` 默认快速版，固定步长运行真实角色控制器。长路线、逐帧检查和原有截图改用 `npm run verify:walk:full`。`CHROMIUM=/usr/bin/chromium node scripts/street-views.mjs` 重拍街景。

## 承重底面审计

跨平台复验时，两台机器使用同一提交、同一份 OSM、DEM 和 Overture 数据以及 `uv.lock`。在干净检出中运行 `npm run world`，比较 `public/world/manifest.json` 的 `terrainSha256`。摘要依次覆盖全分辨率地形、水位和下层地面三个小端 int16 网格，单位为分米。随后直接运行 `npm run audit:grounding` 即可检验提交中的 GLB。

先运行 `npm run world` 和 `npm run landmarks`，再用 `npm run audit:grounding` 检查发布用的 LOD0。输出在 `captures/grounding/`，包括每个地标的热力图和列出失败坐标的 `grounding.json`。`npm run audit:landmarks -- --strict` 和全量 QA 同时执行平面配准与承重审计。

采样器在地标旋转和平移后读取 GL04 岸线、湖床与渲染地形三角形，并计入 PK02 山体。审计先按网格连接、接触或相交的三角面识别构件，再检查最低点处于构件底部 0.50 m 范围内的连通块。对块底部 0.025 m 范围内的顶点，逐点计算与支撑面的高差，陆上允许 −0.30 至 +0.15 m。悬空的独立网格仍会列入结果，需要结合实际构造复核。报告中的 local 是 GLB 本地米制坐标。

桥头另测可步行面与对应接头，高差允许 0.30 m。已登记的水中桥墩须从湖床连续穿过水线。榕湖岛岸、六角亭台基、岸栏柱脚另有逐点检查，以免斜坡上的较高柱脚漏检。浮船按其设计吃水检查，报告的 floatingCraft 记录位置、半径、吃水与原因。

薄窗板或招牌与背墙的每个顶点投影均重合时，底部 0.50 m 内的饰面按贴墙距离复核，报告记录背墙编号和实测间隙。背墙继续接受基础检查。东西巷全域使用同一套承重及挂墙判定。

运行时由 `web/src/landmarks.ts` 按与地标包围球的距离决定加载和卸载。在 iOS 触发贴图预算后，普通地标与带 `farRadius` 的地标均使用较小范围，近处碰撞支撑仍可优先加载。阈值和线上复核口径见[性能预算](perf-budget.md)第 5 节。

## 世界数据修补（`pipeline/fixes/`）

世界数据的缺陷（桥头悬空、街块下沉、路沿把车道挤窄、行道树太密等）在管线里修，烘焙进世界包，不在客户端加载后再补。每一类修补是一个数据文件加一个处理步骤：

- 数据文件 `pipeline/fixes/<名字>.json`：要修哪些地方、参数是多少。非程序员和标注工具（IDOK-932）只改这里。
- 处理步骤 `pipeline/<模块>.py`：读数据文件、改世界目录里的分块。模块导出 `apply(world: Path, fix: dict) -> str`，只改它负责的分块文件和清单里这些分块的 `bytes`，其余字节保持不变。
- 执行顺序：按数据文件名排序。各类修补互相独立；确需在另一类之后执行的，起一个排在它后面的名字。没有单独的登记表，并行的修补 PR 不会互相冲突。

```sh
uv run --locked python pipeline/fixes.py check                 # 校验全部数据文件
uv run --locked python pipeline/fixes.py list                  # 列出修补、地点和 issue
uv run --locked python pipeline/fixes.py apply WORLD_DIR       # 按文件名顺序全部执行
uv run --locked python pipeline/fixes.py apply WORLD_DIR --only bridge-landings
npm run test:fixes                                             # check + 格式单元测试
```

`apply` 每执行完一类，就把名字追加到清单的 `bakedFixes`（见[分块格式](chunk-format.md)）。已登记的修补再次执行会跳过，同一个包不会被修两次。

街道 worker 里的补丁按 worker 的执行顺序迁，数据文件名用 `worker-<序号>-<名字>`，保证排在其他修补之后、彼此按序执行。这些修补共用处理步骤 `street_repair.py`：它调 Node（≥ 22.6）通过 `street_repair.mjs` 直接运行客户端原来的 TypeScript（如 `repairStreetPaths`、`findCornerPits`、`openSideRoadMouths`、`openVergePinches`、`isOuterOsmanthus`、`lizeMedian`；不需要 `node_modules`，JSON 和不带扩展名的导入由 `street_repair.mjs` 自己解析），不另写一份 Python，烘焙结果与 worker 原来算的逐字节相同。

线上世界包由世界步骤 `pipeline/world-steps/0002-fixes.json` 自动执行 `fixes.py apply {world}`（构建方式见 IDOK-933 的世界包文档）。锚点包 `af68aa42c802` 已含 `block-lifts`、`bridge-landings`（`fixes.py` 的 `ANCHORED`）：不带 `--only` 时只记入 `bakedFixes`，不重跑；新加的修补都会真正执行。新增一类修补只需加数据文件和处理步骤，不用再登记世界步骤。

客户端用 `web/src/baked-fixes.ts` 的 `bakedFix(名字)` 判断当前包是否已含某个修补（`world.ts` 读清单时调用 `setBakedFixes`）。街道几何 worker（`street-worker.ts`）有自己的一份模块状态：`street-loader.ts` 每次请求都带上 `baked`（`bakedFixList()`），worker 收到后调用 `setBakedFixes`，所以 worker 里的补丁同样用 `bakedFix(名字)` 判断。

### 数据文件格式

```json
{
  "fix": "bridge-landings",
  "class": "B",
  "step": "bridge_landings",
  "summary": "冻结旧城区块里桥头悬空的步行桥：两端落到步行面……",
  "crs": "lonlat",
  "params": {},
  "places": [
    {
      "id": "aiqingdao-west-south",
      "issue": "IDOK-1019",
      "note": "象山公园爱情岛西侧步行桥（南）……",
      "osm": "way/230580625",
      "tiles": ["101_42"],
      "geometry": {"type": "LineString", "coordinates": [[110.2981, 25.2702], [110.2983, 25.2705]]},
      "params": {"width": 3}
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `fix` | 是 | 等于文件名（不含 `.json`），小写单词用 `-` 连接 |
| `class` | 是 | `A`＝规则性修补（全城按同一规则处理，`places` 可为空，只放例外）；`B`＝按地点的手工数据（至少一个地点） |
| `step` | 是 | `pipeline/` 下处理步骤的模块名 |
| `summary` | 是 | 一句中文：修什么问题、修成什么样 |
| `crs` | 否 | 坐标系。`lonlat`（默认）＝ WGS84 `[经度,纬度]`；`world`＝世界米制 `[x,z]`，x 向东、z 向南，原点同 `pipeline/common.py`（25.280°N, 110.300°E）。手工标注用 `lonlat`；从世界包算出来的数据可用 `world` |
| `params` | 否 | 整类共用参数，键名和单位由处理步骤的文档字符串规定 |
| `places[].id` | 是 | 文件内唯一，小写单词用 `-` 连接，改名视同删除再新增 |
| `places[].issue` | 是 | 发现问题的 issue，如 `IDOK-1019` |
| `places[].note` | 是 | 中文说明：这里原来是什么样、为什么要修 |
| `places[].osm` | 二选一 | 目标要素 `node/…`、`way/…`、`relation/…` |
| `places[].geometry` | 二选一 | GeoJSON 几何（`Point`、`LineString`、`Polygon` 及其 `Multi*`），坐标按 `crs`，可带第三维高程（米） |
| `places[].tiles` | 否 | 涉及的分块，`"列_行"`，与分块文件名相同，便于查找和审核 |
| `places[].params` | 否 | 该地点的参数，覆盖整类的 `params` |

`fixes.py check` 拒绝未知字段、重复 `id`、经纬度写反或把米当经纬度的坐标。每个处理步骤在文档字符串里写清 `params` 的键、单位和默认值；步骤模块导出 `check(fix)` 时，`check` 也会调用它校验 `params`（如[世界编辑器](world-editor.md)产出的 `landmark-moves`、`map-marks`，没有改动时这两个文件不存在）。

### 现有修补

以 `pipeline/fixes/` 目录为准，用 `uv run --locked python pipeline/fixes.py list` 查看每类修补的说明、地点和 issue。本文不另列清单，避免并行的修补 PR 改同一张表。

### 运行时补丁的迁移

`web/src/` 根目录还有一批历史上的运行时补丁（客户端加载分块后再修）。下表登记它们迁到 `pipeline/fixes/` 的去向。C 类保留在客户端，原因写在表里。

状态：**已删除客户端调用**＝修补只在管线执行，客户端只读包里的结果（IDOK-1111，`lib/world-format.json` 的 `clientMin` = 7，客户端拒绝没有这些修补的旧包）。补丁函数本身留在 `web/src/`：`pipeline/street_repair.mjs`、`bridge_decks.mjs`、`ground_shoulders.mjs`、`yangqiao_deck.mjs` 在世界包自动构建时用 node 直接运行它们从锚点重放，函数里的 `bakedFix` 判断供管线跳过已烘焙的修补，不要删。

| 客户端文件 | 修什么 | 类 | 状态 / 迁移去向 |
|---|---|---|---|
| `verge-notches.ts` | 中山中路 101_39 绿化带缺口 | B | 已删除客户端调用，烘焙于 `verge-notches` |
| `aligned-crossings.ts` | 丽君路 × 信义路斑马线偏 11 m | B＋C | 已删除客户端调用，烘焙于 `aligned-crossings`（分块部分）。`median` 开口表和 `CROSSING_DIR` 为 C：中央隔离带开口要跟着 `road-markings.ts` 在运行时画出的斑马线走，管线里没有画好的斑马线位置；斑马线生成搬进管线后再迁 |
| `jiefang-stairs.ts` | 解放桥东头台阶被打成平板、人行道伸进临江路；西头匝道口人行道碎片 | B | 已删除客户端调用，烘焙于 `jiefang-stairs` |
| `ximen-bridge.ts`、`xinyi-bridge.ts` | 桥面车行道沥青；桥上的树 | B | 已删除客户端调用，烘焙于 `bridge-asphalt`、`tree-removals`（坡地树仍由客户端过滤） |
| `ground-repair.ts` 的 `repairStreetPaths` | 人行横道 U 形缺口、被斑马线切断的路带、路口裸地、解放东路 103_38 中央隔离带（规则，每块都跑） | A | 已删除客户端调用，烘焙于 `worker-1-ground-repair`（结果写进街道列表段 21–23，worker 直接读） |
| `merge-gaps.ts` | 南环路双幅并单幅处的裸地（99_42） | B | 已删除客户端调用，烘焙于 `worker-1-ground-repair`（由 `repairStreetPaths` 调用） |
| `ground-repair.ts` 的 `gradeRenminShoulder`、`gradeWangchengShoulder` | 人民路（102_40）、王城（102_38、103_38）路肩坡度（改地形） | B | 已删除客户端调用，烘焙于 `ground-shoulders`（段 3、段 11、道路控制面原样写入；`forest.ts` 的树根修正改为写回 `.trees` 的 y，分米，最多差 5 cm）。`pipeline/landmarks/world_surface.py` 在含它的包上不再重复抬王城地面 |
| `ground-repair.ts` 的 `repairBridgeDeck` | 桥面缝和悬空桥台（规则，每个带桥面的块都跑） | A | 已删除客户端调用，烘焙于 `worker-7-bridge-decks`（碰撞 JSON 第 8 项，厘米，最多差 5 mm）。runner 按 `world.ts` 复现地面网格和 `terrainLevel`（边缘插值、阳桥河道切口、铁路切口）；名字排在街道 worker 和 `ground-shoulders` 之后，因为它读修好的街道段 0、道路控制面和修坡后的地面。`worker-9-yangqiao-deck` 读段 10 加第 8 项 |
| `tree-thinning.ts`、`tree-keep.json` | 按树冠间距疏伐行道树，保留 460 棵 OSM 实测树 | A | 已删除客户端调用，烘焙于 `tree-thinning`（`tree-keep.json` 仍是名单的唯一来源） |
| `outer-osmanthus.ts` | 解放东路、中山中路人行道外沿多出的一排桂花 | B | 已删除客户端调用，烘焙于 `worker-5-outer-osmanthus`（树和树池；坡地树仍由客户端过滤） |
| `zhongshan-north.ts`、`guilin-seventeen.ts`（树的部分） | 两所学校校园里的普通行道树 | B | 已删除客户端调用，烘焙于 `tree-removals`；校园范围仍供无人机返航等使用 |
| `side-road-mouths.ts`、`.json` | OSM 支路差几米没接上主路，路沿和绿篱把路口堵死（29 处） | A | 已删除客户端调用，烘焙于 `worker-3-side-road-mouths`（段 25；路口的绿篱、树池、路灯、行道树一起去掉，坡地树仍由客户端过滤）；地点表仍是 `side-road-mouths.json` |
| `corner-pits.ts` | 路口 `clear` 圆咬掉人行道转角 | A | 已删除客户端调用，烘焙于 `worker-2-corner-pits`（段 24） |
| `verge-pinches.ts` | 翠竹路建筑把非机动车道挤到 0.36 m（93_45） | B | 已删除客户端调用，烘焙于 `worker-4-verge-pinches`（段 26；绿篱、树池、行道树一起去掉，坡地树仍由客户端过滤）；切线坐标仍在 `VERGE_PINCHES` |
| `nanzhou-bridge.ts` | 桥口的花池、树池、单车；桥上的树 | B | 已删除客户端调用，烘焙于 `street-clearance`、`tree-removals` |
| `minzu-underpass.ts` | 民主路铁路箱涵：清掉桥下杂物；箱涵墙、顶、洞口；路堤端头 | B＋C | 已删除客户端调用：清理烘焙于 `street-clearance`；箱涵几何烘焙于 `worker-8-minzu-underpass`（管线用客户端原代码生成一次，写进街道段 28，worker 照着画）。`retainEmbankment` 为 C：它裁的是客户端运行时生成的铁路路堤三角形，管线里没有 |
| `shizijie-kerb.ts`、`.json`、`shizijie-zone.ts` | 十字街四角的非机动车道残段、多余的斑马线和信号灯 | B | 已删除客户端调用，四角铺装烘焙于 `shizijie-corners`（路沿护栏、核心范围仍由客户端读 JSON）；`shizijie-zone.ts` 的斑马线、信号灯、装饰抑制留在客户端（C 类，见下行） |
| `legacy-hidden.ts`、`.json` | 冻结后新增地标里残留的普通建筑 | B | 烘焙于 `legacy-hidden`，客户端只读清单块条目的 `hiddenParts`（`legacy-hidden.ts` 里旧表分支未删：`legacy-hidden.json` 同时是 `pipeline/test_fixes.py` 的输入）：不删部件，在清单块条目写 `hiddenParts`（城建升级覆盖、`buildingColliderRings`、悬空基础、打包顶点区间都按部件序号对应，删掉会整体移位）；`pipeline/legacy_hidden.py` 同时生成客户端表和数据文件 |
| `lize-median.ts` | 丽泽桥西桥头中央护栏断开 | B | 已删除客户端调用，烘焙于 `worker-6-lize-median`（护栏进装饰段 9，支撑线进段 27，worker 直接读） |
| `yangqiao-deck.ts`、`yangqiao-grade.ts` | 阳桥桥面坡度和河道切口（数据已在 `pipeline/data/landmarks/`） | B＋C | 已删除客户端调用：桥面烘焙于 `worker-9-yangqiao-deck`（碰撞 JSON 第 9 项，整块桥面 float32 逐位一致；桥头装饰 `approachDecor` 同时从段 9 去掉）。C 类保留两项：河道切口 `openYangqiaoChannel`，街道 worker 采样的是切口之前的地面，写进地形会让 100_40 桥外的人行道和路面最多移动 0.46 m；街道部分（裁掉 worker 输出的人行道、路面和铺装，桥上步行铺装，南端标线 `southInlay`），它们改的是 worker 运行时生成的三角形，标线高度也取自路面三角形，管线里没有 |
| `yueya-slope.ts` | 月牙山下龙隐路路肩和树 | B | 已删除客户端调用，烘焙于 `yueya-slope`：改 `peaks.bin`、`peaks-far.bin`、所在扇区包里月牙山的顶点和法线，坡上树的 `.trees`（越过块边的移到邻块），以及步行读取的干地 `terrain` 网格 |
| `seam-crossings.ts` | 分块边界上的斑马线被切成两半 | C | 斑马线由 `road-markings.ts` 在每块里各自聚类、画线，跨块要靠这张整城表补齐中心和条数。改到包里也只是把表搬进分块，`joinSeamCrossings` 照样在客户端跑；真正的修法是在管线里跨块聚类斑马线，需要把整套斑马线生成（约 3000 行）搬进管线，不值得单独做 |
| `rail-bike-clearance.ts` | 铁路限界里的共享单车 | C | `railway_parking.py` 已在管线里记下每个车位碰到的铁轨高度；剔除要比较的是单车实际落脚的路面高度（街道 worker 的 `baseLevel`，含 `ground-repair` 等运行时改动），管线里没有。`ground-repair` 烘焙、路面高度进包之后可改为在 `railway_parking.py` 直接过滤 |
| `landmark-additions.ts` | 世界包打包后才建模的地标 | B | 已删除客户端调用，烘焙于 `landmark-additions`（写进清单）；`ADDED` 表留作 `pipeline/legacy_hidden.py` 的输入 |
| `shizijie-zone.ts`（街道 worker 里的抑制） | 十字街范围内不画旧斑马线、信号灯和部分装饰 | C | 十字街范围是运行时的区域定义（交通、人群、新手引导、护栏都在用）；斑马线抑制要作用于客户端按路网画的斑马线，装饰在画斑马线之后才判断（`buildRoadMarkings` 要读完整的装饰表），烘焙会改变斑马线的输入。斑马线烘焙后再改 |
| `crossing-openings.ts` | 斑马线穿过的中央隔离带开口 | C | 开口位置取自 `road-markings.ts` 在运行时画出的斑马线（含 `aligned-crossings` 的 `median` 表和 `seam-crossings`），管线里没有；斑马线生成搬进管线后改为 A |
| `wall-occlusion.ts`、`static-freeze.ts`、`river-bridge-paving.ts` | 按相机剔除、矩阵冻结、合并绘制 | C | 依赖相机或属于渲染优化，不是数据修补 |
| `station-*.ts`、`platform-*.ts`、`curb-returns.ts`、`crossing-panels.ts`、`crossing-profile.ts`、`roadbed-clearance.ts` | 按管线输出的车站、站台、路口坡度数据生成几何 | C | 输入已是管线数据，不是补丁 |
| `road-barriers.ts`、`median-rails.ts`、`road-divider-profiles.ts`、`ground-stairwells.ts` | 护栏碰撞、隔离带、楼梯井 | C | 运行时生成和碰撞；其中的单块修补随 `ground-repair` 迁移 |

每迁一项的步骤：

1. 写数据文件和处理步骤，`npm run test:fixes` 通过。
2. 在当前固定版本的世界包上执行 `fixes.py apply WORLD_DIR --only <名字>`，发布新世界包。
3. 对应的客户端补丁先改为：清单 `bakedFixes` 含这个名字时跳过。世界包和客户端谁先上线都不会修两次或漏修。
4. 新世界包上线、开发世界包刷新后，删除客户端调用处（管线重放用的补丁函数保留），清理引用它的文档。验收：同机位截图前后一致，`verify:walk`、`verify:ride` 通过，首次进入的加载耗时不劣于 main。

以后新发现的数据问题默认在这里修。确实需要在客户端处理的（依赖玩家、车流、时间、设备档位等运行时状态），PR 描述里写明为什么不能放管线，并在上表 C 类登记。
