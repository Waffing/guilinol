中心广场地标内，半径 7.5 m 的停机坪位于广场西端、靠榕城路一侧的硬铺装，坪心 (-944.5, 222.5)，不改广场地标本体（IDOK-837 从音乐喷泉东南侧迁来，让出体育馆大屏前的空间）。铺装面高 153.86 m。坪边离南侧 OSM 建筑（way 679990108）外墙、西侧草坪和东侧地下商业城楼梯口的距离见下图。出生点与坪心直线距离约 101.5 m。紫虚线是地下商业城范围，不是地上屋顶。

![OSM 建筑、道路与停机坪位置](helicopter-site.svg)

复核方法：下载 OpenStreetMap API 0.6 `map` 原始要素，bbox 为 `110.2885,25.2758,110.2971,25.282`。该框匹配到“小香港商业城”（way 1521982963），未匹配“小香港美食城”。用 `python3 scripts/heli-site.py PATH_TO_MAP.osm` 更新叠图。淡绿圆及喷泉来自 `pipeline/landmarks/central_square.py`；棕线是 OSM 道路和步道，不是实测 NPC 轨迹。

航线核查：安装 `npm run world:dev` 对应的校验和固定世界，再运行 `node --import tsx scripts/helicopter-clearance.mjs`。改动坪位后，`lib/helicopter-clock.ts` 的起降高度要等于 `clearance.json` 首尾值加 55（高空 260），并再跑一次脚本直到不再变化。脚本读取 GL04 地形、屋顶与 CMAB 高度、地标 GLB 包围盒和 PK02 山体三角形，计算含 7 m 水平缓冲的保守高度上界，按 20 Hz 扫描实际飞行曲线，输出高度、滚转角和最小净空。起降在停机坪上方单独处理，不计入巡航净空。
