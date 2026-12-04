# 桃花江·鲁家村：现场配准底稿

按项目 `raw/osm-2026-11.json` 核对清单点 `(-3101, -2071)`。下列要素不可互换：

- [村内过河道路](https://www.openstreetmap.org/way/989395454)：`highway=service`、`bridge=yes`、4 个节点，按 `pipeline/common.py` 沿折线约 52.0 m。节点平均位置约 (110.269092, 25.298258)。没有名字，也没有屋盖标签；“风雨桥”不能由此推出。
- [桃花江路桥](https://www.openstreetmap.org/way/976720982) 在更北侧，是 `secondary`；[飞鸾桥](https://www.openstreetmap.org/way/49322141) 是另一座有名道路桥。两者照片不能直接用作村内桥参考。
- [鲁家](https://www.openstreetmap.org/way/989395436) 是 `landuse=farmyard` 的范围，不是可拉伸成民居的建筑轮廓。[鲁家村点位](https://www.openstreetmap.org/node/3668262430) 是公共自行车站，也不是临水门面的位置。

[附近地理标记照片](https://commons.wikimedia.org/wiki/File:桂林市区景色_-_panoramio_(4).jpg) 是机位线索，不足以单凭拍摄点把建筑配准到某一岸。下一步需要桥头朝村内、对岸朝村面的实拍，至少能同时辨认桥头或岸线转折与房屋。核对真实临水建筑的栋界后再做模块拼装，不按整个用地范围覆盖原建筑。

## 按 30 m 岸线和步行桥条件筛选

[Top China Travel](https://topchinatravel.com/china-attractions/lujia-village-in-guilin.htm) 的文字描述支持民居白墙坡瓦、进村有风雨桥，但未指认具体桥轴或栋界，也未证实马头墙。项目 OSM 快照中，以 `way/989395436` 为用地范围，取与它相交的 `building` 面，再以 `common.ll2xz` 投影计算建筑边缘至桃花江水面 `way/127872971` 边界的最短距离。15 栋中最近的是 `way/1381924695`，仍有 75.1 m；30 m 内为 **0 栋**。不以整村面积或一般住宅代替临水门面。

复查村界及周边桥梁，并在 OSM API bbox `[110.265,25.294,110.272,25.301]` 交叉核对：仅 `989395454`（service）和 `976720982`（secondary），没有带 bridge 标签的 footway/path。未证明 52 m 机动车桥为窄人行桥，不加顶棚。本期不新增鲁家村模型，保留原建筑、桥面与碰撞。
进村风雨桥有文字资料但没有可定位的步桥，以后有实拍再补。
