# GL04 分块格式

> 状态：现行
> 负责范围：世界发布包的二进制/JSON 格式：manifest、GL04 分块、树木、PK02 山体、开场包、区域地图与远景建筑。
> 代码入口：`pipeline/world.py`、`pipeline/world_format.py`、`lib/world-format.json`、`web/src/world.ts`、`web/src/world-format.ts`、`web/src/peaks.ts`、`web/src/forest.ts`
> 最后核对：2026-12-06

静态入口 `world/manifest.json`，version = 4，`formatVersion` 见下节。`bbox` 为请求的南、西、北、东 WGS84 度数；`origin` 为纬经度。沿用 `pipeline/common.py`：原点 (25.280, 110.300)，x 东、z 南，y 为绝对高程，米。`extent` 是向外对齐到 256 m 的 `[minX,minZ,width,depth]`；块列表按 z、x 递增，条目含左上角世界坐标 `x,z`、相对 manifest 的 `file`、落盘 `bytes`。

可选 `bakedFixes` 为字符串数组，列出已烘焙进本包的世界数据修补名（`pipeline/fixes/<名字>.json`，见[地标和街道生成约定](landmark-pipeline.md)「世界数据修补」），由 `pipeline/fixes.py apply` 追加。客户端里正在退役的运行时补丁看到自己的名字就跳过。

块条目可选 `hiddenParts` 为升序整数数组：该块建筑段（段 1 的第 0 项）里不绘制、不建碰撞的部件序号，由 `legacy-hidden` 修补（`pipeline/legacy_hidden_parts.py`）写入，用于冻结旧城区块里落在晚建地标内的普通建筑。部件本身保留，序号不变（城建升级覆盖、`buildingColliderRings`、悬空基础都按序号对应）。清单含 `bakedFixes` 的 `legacy-hidden` 时客户端只读这个字段，否则仍用 `web/src/legacy-hidden.json`；旧客户端忽略该字段，结果相同。

可选 `marks` 为数组，世界编辑器标注的地图点位（`pipeline/fixes/map-marks.json` 经 `map_marks.py` 写入，见[世界编辑器](world-editor.md)）。每项 `{id, kind, name, x, z, radius, yaw?, props?}`：`kind` 为 `mission` / `photo` / `parking` / `dock`，`x`、`z` 为世界米制，`radius` 米，`yaw` 度（0 = 北，顺时针）；地面高度由运行时取。`landmark-moves` 修补直接改 `landmarks[]` 的 `position` / `rotation`，不新增字段。

扩区发布包另有 `world/opening.bin`，供浏览器在完整清单到达前显示所选机位。56 字节文件头依次为 ASCII `GLF1`、4 个 float64 的 bbox、4 个 int32 的 extent，以及 1 个 uint32 的采样间距（米），数值均为小端。随后是按 z、x 顺序排列的 int16 分米高程，两端都包含边界样点，余下为烘焙地表 PNG。当前采样间距 64 m。已有扩区 world 可运行 `uv run --locked python pipeline/peak_sectors.py public/world` 补建此文件，再构建前端以生成对应的预加载链接。

`overview.heights` 是小端 int16 分米显示高程（湿点为水面），网格间隔 `overview.step` = 32 m；从西北到东南逐行，每行 `width/32+1` 个值，共 `depth/32+1` 行。`overview.texture` 为整图 PNG，北朝上。两者不在块内。

每块一个 `.glc`，磁盘内容是一个 gzip 流（静态服务不要额外标记 `Content-Encoding: gzip` 来解开内部流）。解压后各段紧邻、没有对齐填充，所有多字节数值小端：

|顺序|类型 / 长度|含义|
|---|---|---|
|1|4 字节 ASCII `GL04`|格式标识|
|2|5 × uint32|依次是建筑顶点数 V、索引数 I、碰撞 JSON 字节数 C、PNG 字节数 P、桥面三角形数 B|
|3|65×65 int16|4 m 间距裸地，绝对高程分米；水下至少比水面低 2 m|
|4|65×65 int16|水面绝对高程分米，`-32768` 表示干地；同一连通多边形取 DEM 中位数（重叠处后绘制者优先）|
|5|V × 3 int16|建筑 x,y,z；x/z 为相对块左上角的厘米，y 是绝对高程分米|
|6|V × 3 int8|建筑法线 x,y,z，分量除以 127|
|7|I × uint32|三角面索引；可能未对齐，JS 用拷贝或 DataView 读取|
|8|C 字节 UTF-8|JSON `[建筑数组,[道路面数组,灯位数组,岸段数组]]`，详见下文；可选第 8、9 项见「场景细节」桥面修补、阳桥桥面|
|9|P 字节|256×256 RGB PNG，北朝上，1 m/像素，地面、绿地、水面、道路已烘焙|
|10|B × 9 int16|独立三角形三个顶点，x/z 量化同段 5（块局部厘米），y 为绝对高程**厘米**（与段 5 的分米不同），渲染与 Rapier 共用|
|11|0 或 8450 字节|改高块附 65×65 int16 拔高前地形，仅用于绘制，其他块沿用段 3|

网格两维均包含端点，共享边上的两块取自同一全图网格。建筑按块裁切，同一栋楼跨块共用基底和层数；每块合为一个 mesh。基底按代表点 DEM 采样，墙向下延伸 3 m 防小坡露缝，碰撞数据不含该延伸。浏览器按实际渲染地面检查墙脚：落差超过 3 m 的楼把墙、窗层和碰撞一起接到墙脚最低的地面（`hangingFoundations`）。

查看器用 8 m 间距抽样近景，湿点使用水面而非河床；边缘高度插值到 32 m 总览边，防止不同 LOD 裂开。细块加载完成才将相应总览三角形退化，卸载时恢复，同步切换，不依赖深度偏移。

### 场景细节

- 建筑项：`[baseDm,roofDm,rings,kind,floors,seed,anchor,rect,hip]`；轮廓 `[外环,洞环…]` 用块局部 x/z 厘米，不重复闭合点。kind 0 平顶、1 灰瓦、2 琉璃、3 预留地标。代表点所在块独占上盖：anchor 局部厘米，rect 为相对 anchor 的四角厘米。其他块两字段为空数组。`web/src/buildings.ts` 生成一个块网格，`aRoof` 与 `aKind` 是非归一化 uint8，`aFloor` 是相对楼层，`aFacade` 是环上水平累计米数。
- 道路项 `[kind,外环,洞环…]`，环格式同建筑。kind 0 路面、1 人行道、2 车道线（几何细条）。按类别并集后裁块；端上细分，采样 8 m 地面三角形，抬高 3.5 cm，人行道再高 15 cm。灯位 `[x,z]`、岸段 `[ax,az,bx,bz,top,bottom]` 均用分米，平面为块局部，高程为绝对值。
- 街道列表（JSON 第二个元素）按位置取段：0 道路项、1 灯位、2 岸段，其后依次为信号灯、公交站、道路控制面、石栏、树池、店面、装饰、路沿切口、下沉区段、站台区段、（保留）、车站道路、车站铺装切口、路肩平面、分层道路、道口面板、集散道护栏、补洞路径（20）。烘焙了 `worker-1-ground-repair` 的块另有：21 修补新增的路径（画在所有原路径之后，不算下沉或站台）、22 平铺路径（路口坡道处不画路沿墙）、23 不画路沿墙的边 `[x1,z1,x2,z2]`（块局部厘米）；此时段 0 已是修补后的道路项，条数和顺序不变。烘焙了 `worker-2-corner-pits` 的块另有 24 路口转角补铺 `[沥青路径,人行道路径]`，接缝并入段 23。烘焙了 `worker-3-side-road-mouths` 的块另有 25 支路口新增的路径（切开的路带碎块和路口铺装），段 0、1、7、9 已是打通后的结果。烘焙了 `worker-4-verge-pinches` 的块另有 26 绿化带让给车道后切下的一段，段 0、21、7、9 已是让开后的结果。烘焙了 `worker-6-lize-median` 的块（98_38）段 9 已含丽泽桥中央护栏，另有 27 护栏底高的支撑线 `[东 m,南 m,桥面高 m]`。烘焙了 `worker-8-minzu-underpass` 的块（95_42）另有 28 民主路铁路箱涵 `[面,方块,碰撞体]`：面每项 `[ax,ay,az,bx,by,bz,cx,cy,cz,颜色]`，方块每项 `[x,y,z,宽,高,深,yaw,pitch,颜色?]`（没有颜色的用街道灯头色），碰撞体为道路护栏格式的扁平数组（每 7 个一组）；坐标为块局部米，颜色为 sRGB 十六进制整数。worker 照着画，不再生成。补齐段时，缺的段用空值：5、11、12、14、15 为 `null`，其余为 `[]`（worker 对 14、15 判真假）。
- 桥面修补（碰撞 JSON 第 8 项，可选）：`[added, thin]`。`added` 是追加在段 10 桥面之后的独立三角形，每个 9 个整数，块局部厘米（y 也是厘米），`thin` 是其中薄桥面三角形在 `added` 里的序号。由 `worker-7-bridge-decks` 修补（`pipeline/bridge_decks.py`，运行客户端 `repairBridgeDeck`）写入：缝合水面上平行的两幅桥面、把悬空桥台延到岸上或路面。段 10 本身不变（街道 worker 和其他桥面补丁读的是原桥面）；第 2–7 项缺省时补 `[]`。清单 `bakedFixes` 含 `worker-7-bridge-decks` 时客户端直接拼接，不再运行修补。
- 阳桥桥面（碰撞 JSON 第 9 项，可选，只在 100_40、101_40）：`[deck, thin, asphalt, pavedTops, flushEnds]`。`deck` 是重建后整块的桥面三角形（段 10 加第 8 项按阳桥轮廓切开，再加 `pipeline/data/landmarks/yangqiao-grade.json` 的坡度桥面），每个 9 个数，块局部米，写成能还原同一 float32 的最短小数（逐位一致）；其余四项是 `deck` 里的三角形序号（`flushEnds` 为顶点偏移 序号×9）。由 `worker-9-yangqiao-deck` 修补（`pipeline/yangqiao_deck.py`，运行客户端 `web/src/yangqiao-grade.ts`）写入，同时从段 9 去掉桥头车道上的装饰；段 10 和第 8 项不变，第 8 项缺省时补 `[[],[]]`。清单 `bakedFixes` 含该名字时客户端直接用第 9 项；河道切口和街道裁切仍由客户端做。
- `i_j.trees` 与 `i_j.glc` 同目录、独立 gzip。无头，解压后每棵 12 字节：`<HHhBBBBbb`（小端）；x/z 局部厘米、y 绝对分米、树种、百分比缩放、绕法线方位（整圈 256）、色相种子、法线 x/z ×127。法线 y 取正根。按 `pipeline/vegetation.json` 的 species 顺序；`web/src/look/trees.ts` 导出 `treeGeometry(id) → {near,mid,far,material}`。近、中、远三级（默认近景约 240 m、远景至 1500 m，随渲染范围档位缩放，见 `web/src/render-range.ts`），在首屏之后独立流入；步行近身 40 m 挂树干，48 m 卸载。

## 山体与高度查询

`peaks.bin` 为 gzip 流。解压后前四字节为 `PK02`；`manifest.peaks.entries` 按山提供 `name`、世界坐标 `center` 及近、远两条 `lods`。`offset` 和 `indexOffset` 均为从解压文件头起的字节偏移，无对齐保证。`offset` 处有三个紧邻数组（V = `vertices`）：

|段|长度|解码|
|---|---:|---|
|position.xyz|6V 字节|小端 int16 × 3，除 100 得相对 `center` 的米数；场景父节点放在 `center`|
|normal.xyz|3V 字节|有符号 int8 × 3，除以 127|
|aRock、aHeight|2V 字节|每顶点交错 uint8 × 2，除以 255。裸岩比例 0 植被 / 1 裸岩；高度从该山最低顶点到峰顶归一化|

`indexOffset` 处另有 `indices` 个小端 uint16（三个一组）；同拓扑的山共享该索引段。整框启动加载；按离峰顶约 800 m 切换，不依赖细块。PK01 客户端不能直接读 PK02，需同时发布客户端和 world。

陆地在 1.15R 内将高于山脚的 DEM 压到低地高程，在 1.15–1.8R 间用三次 smoothstep 恢复原地形；R 取当地轮廓射线半径与全圈平均半径中的较大者。低于山脚的地面不抬高，湿点不参与削平或山体高度回写，保留原水面与河床。第 3 段取陆地底面与所有近景三角面在 4 m 格点的最高交点，分米取整；`overview.heights` 从该面（湿点取水面）每 32 m 采样。绘制时使用同格式的 `overview.underlay` 和块尾底面，上方叠独立带山脚的网格。步行在山峰 600 m 内使用近景网格做侧向碰撞。

步行仅在附近 384 m 内挂地形碰撞；未加载块取 overview，不能用作安全落脚点。每次水平运动查目标位置最近 4 m 格点，段 4 减段 3 超过 5 分米则拒绝入水，除非该点有段 10 桥面且脚底不在桥面以下。桥面沿 OSM 桥梁道路生成，端点高程从岸上取样，沿线线性插值，湿区桥面至少水面加 2 m，然后逐块裁切。冻结旧城区块里桥头悬空的步行桥，登记在 `pipeline/fixes/bridge-landings.json`，用 `uv run --locked python pipeline/fixes.py apply WORLD_DIR --only bridge-landings` 叠加到已发布世界：两端与端点的步行面齐平（有路面或人行道覆盖时取其顶面，否则取地面），跨中不低于水面加 2 m、干地加 12 cm，坡度不超过 10%，只改对应块的段 10 和清单字节数。

4 m 步行高度场在干点取段 3、湿点取段 4，再以同位置 8 m 渲染三角面的插值高程为下限（含块边拼接）。细分沿相同的三角形对角线，因此岸边干湿交界不会在可见地面下方形成落脚面。河床原始值仍用于水深判定。验收用独立向下射线仅与已加载细块地面 mesh 求交，记录脚底减渲染面高程；缺失射线交点或低于渲染面超过 0.15 m 都失败。

清单用 OSM 点定位。128 条 DEM 射线只确定方位与长短轴；平均基底半径上限是 `aspect × (target − baseHeight)`。`baseHeight` 取外围 160–320 m 地面的第 18 百分位；`aspect` 默认 0.8，连峰和象鼻山的例外在清单中显式给出。连峰向邻峰伸出山鞍后仍受平均半径约束。与任一 LOD 底面相交的整栋建筑从渲染和碰撞数据中同时剔除，其余建筑采样绘制底面而非峰面。

近景每环 128 点、12 环。低裙边以上保留 21 条竖棱；清单的 `shoulder`（0.50–0.65）和 `taper`（10–25%）分别是逐峰种子确定的肩高比例和截至肩部的平均半径收缩比例。圆顶从肩部连续收至约 0.15R 的末环后封尖，圆顶高度为 `(1 − shoulder) × 相对高`。远景 32 点、6 环，两级共用偏斜的峰顶和 PK02 属性约定。按清单名称设置 `model`（相对 `world/` 的 GLB 路径）并在发布时提供世界坐标模型，可跳过该山两级程序网格；手工峰的专用碰撞需另供。

在已命名峰削平后，管线在 32 m 陆地格网上检测剩余隆起。局部地面取距中心 320–480 m 环带的第 15 百分位，再经 2 格高斯平滑；水域不作为候选，其高程不参与低地估计（用最近干点延拓）。对高差 ≥25 m 的八邻连通区，按局部极大值的高程降序、同行列稳定排序选峰，距已选峰及已命名峰均须 ≥60 m。目标为该格点的 DEM 高程，清单单独写入 `manifest.peaks.autoCatalog` 所指 JSON，不回写 OSM 清单。自动峰和具名峰同材质、同高度回写和建筑剔除规则。检测后将区域低地基准插值至 4 m，仅平滑压低干地的剩余隆起（3 m 以下不改，3–15 m 渐变，15 m 以上降至基准）；岩体仍由独立网格绘制。
## 桂林区域地图（OV1，非地形）

`overview.bin` 是 gzip 封装的 UTF-8 JSON，不依赖 HTTP Content-Encoding。`version=1`；`paths` 每项为 `[layer,[ring,...]]`，ring 为交错的整数 `[x,z,...]`（米，与 `ll2xz` 同原点）。道路是折线（`ring` 为 S2201 路线关系或含该 ref 的共线段；其余为 `motorway/trunk/primary/secondary`，含连接线）；`lake/pond` 为多边形，外环在前，后跟洞。`labels` 为 `[district|place|peak,公开名称,x,z]`。范围 25.09–25.39°N、110.09–110.41°E，与 GL04 分块范围独立。

底图来自 © OpenStreetMap contributors（ODbL），本次 Geofabrik 中国 PBF 的 SHA-256 为 `bd25a37406ad4edd6e9ded6cc15069c931c01ebcf64f034cebae4a4ccbdc08c9`。原始数据不入库。维护者刷新处理后的快照：`uv run --with osmium python pipeline/overview_pbf.py raw/china.osm.pbf`。`npm run world` 离线从 `pipeline/overview-map.gz` 生成完整地图和按当前 bbox 筛选的 `overview-edge.bin`。小地图只在逼近边界时请求边缘包；完整包首次打开大地图时请求，然后两者共享。

开放区域优先取 `manifest.builtArea`（GeoJSON Polygon，WGS84 `[lon,lat]`；可有洞），否则取 `manifest.bbox=[south,west,north,east]`。不要用对齐到分块的 `extent` 代替。地图变焦、遮罩、搜索和传送均不改变世界分块范围。

扩区 manifest 可带 `peaks.sectorSize`。首帧地形显示后，浏览器读 `peaks-far.bin` 的全域远景，接近后读 `peaks-{x}_{z}.bin`，x/z 是山体中心世界坐标除以 sectorSize 向下取整的索引。每个文件的头部按清单中的程序峰顺序列出两级 LOD，每级两个小端 uint32（索引偏移、顶点偏移），接着是 gzip PK02，偏移相对于解压数据。远景包两级都引用远景顶点。构建与审计可继续读完整的 `peaks.bin`。可选 `overview.packedUnderlay` 为原 underlay 的 gzip 副本，解析后网格相同。

`distantBuildings` 为可选 gzip 数据，每条记录 7 个小端 int16（中心 x/z 米、底/顶分米、宽/深米、建筑分类）。每个 256 m 块的 48 m 网格各取体积最大的可见建筑片段；浏览器以同一实例批次绘制近景已加载块之外的体块。

## 格式版本（formatVersion）

`version = 4` 是 manifest 的大结构，保持不变；**`formatVersion`** 是整个世界包（manifest 字段、GL04 分块、树木、PK02 等所有客户端要解码的东西）的兼容版本号，整数，紧跟在 `version` 后面。

- 唯一来源 `lib/world-format.json`：`current` 是管线写进 manifest 的值；`clientMin`..`clientMax` 是这份客户端能读的范围。
- 管线：`pipeline/world.py` 全量构建时写入；已发布的包由世界步骤 `pipeline/world-steps/0001-format-version.json`（`pipeline/world_format.py`）补写，见 [世界包](world-pack.md)。
- 客户端：`web/src/world-format.ts` 的 `assertWorldFormat` 在读到 manifest 后立即检查。没有该字段的旧包按 1。超出范围抛 `WorldFormatError`，进场页显示「世界数据已经更新，当前页面版本太旧读不了。请刷新页面…」（包比客户端新）或「世界数据版本比游戏旧…」（包比客户端旧），不会继续解码到一半白屏；同时上报遥测 `failure{category:'world-format'}` 和 Sentry。
- 构建前检查：`npm run check:world-format [public/world]`，不兼容退出 1。

### 什么时候加版本

改了下面任一项就在**同一个 PR** 里把 `current` 加 1，并决定客户端范围：

1. 新客户端能读新旧两种包（只加可选字段/段）：`clientMax` 跟着加 1，`clientMin` 不动。
2. 新客户端只能读新包（改了已有字段含义或二进制布局）：`clientMin = clientMax = current`。这种变更要等新世界包和新客户端同一次发版上线。

在下表追加一行，写清改了什么、旧客户端遇到新包会怎样。

| formatVersion | 日期 | 变更 | 客户端范围 |
|---:|---|---|---|
| 1 | 2026-12-06 | 起点：本页描述的 GL04 / PK02 / 树木 / OV1 格式（IDOK-933 之前发布的包都按 1） | 1..1 |
| 2 | 2026-12-06 | manifest 新增可选 `marks`（世界编辑器点位，IDOK-932）；`landmarks[]` 的位置可被 `landmark-moves` 修补改写，字段不变 | 1..2（旧客户端忽略 `marks`） |
| 3 | 2026-12-06 | GL04 街道列表新增可选段 21–26（街道 worker 补丁的烘焙结果，见「场景细节」，IDOK-1052） | 1..3（旧客户端忽略这些段，照旧在 worker 里重算修补） |
| 4 | 2026-12-06 | GL04 街道列表新增可选段 27（丽泽桥中央护栏支撑线），段 9 可能已含护栏（`worker-6-lize-median`，IDOK-1052） | 1..4（读不了 4 的旧客户端会提示刷新，避免把护栏再画一遍） |
| 5 | 2026-12-06 | 碰撞 JSON 新增可选第 8 项（桥面修补追加的三角形，`worker-7-bridge-decks`）；`ground-shoulders` 把人民路、王城路肩坡度直接写进段 3、段 11、道路控制面和 `.trees` 的 y（IDOK-1056） | 1..5（版本 4 及以下的客户端会拒绝新包、提示刷新：它们会把王城路肩再抬一次） |
| 6 | 2026-12-06 | GL04 街道列表新增可选段 28（民主路铁路箱涵的几何，`worker-8-minzu-underpass`，IDOK-1054） | 1..6（旧客户端忽略段 28，自己照旧生成箱涵，画面相同；按规则 1 提示刷新） |
| 7 | 2026-12-06 | 碰撞 JSON 新增可选第 9 项（阳桥整块桥面，`worker-9-yangqiao-deck`），100_40 段 9 已去掉桥头装饰（IDOK-1077） | 1..7（旧客户端忽略第 9 项，照旧现算阳桥桥面，段 9 再过滤一次结果不变；按规则 1 提示刷新） |
| 7 | 2026-12-06 | 格式不变，客户端删除运行时补丁的回退代码（IDOK-1111）：23 项修补只从包里读，不再在浏览器里现算 | 7..7（`clientMin` 提到 7：读到 6 及以下的包会提示「世界数据版本比游戏旧」，不会漏修） |
