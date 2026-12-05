# 地标和街道生成约定

> 状态：现行
> 负责范围：地标 GLB 生成、打包、配置字段与承重底面审计的约定
> 代码入口：`pipeline/landmarks.json`、`pipeline/landmarks/`、`pipeline/pack_landmarks.py`、`pipeline/audit_grounding.py`
> 最后核对：2026-12-04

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
