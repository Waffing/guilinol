# 桂林北站：先定平面，再定标高

站房朝东侧广场，西侧接站台。路线图中的 `(-183, -5690)` 对应[车站标签点](https://www.openstreetmap.org/node/2509040864)（110.2981859°E，25.3314600°N），**不是站房中心**。落地应按[站房 relation 6792962](https://www.openstreetmap.org/relation/6792962) 拼合六段外环并保留两个内环，而不是以标签点居中放置矩形。

| 控制要素 | 可定位的范围 | 不可由此推断 |
|---|---|---|
| 主楼与两翼 | 站房外环包围盒 110.2969870–110.2979332°E、25.3307565–25.3329149°N；按 `pipeline/common.py` 约东西 95 m、南北 239 m。包围盒包括凹进部分，不是满铺尺寸。 | 层高、雨棚悬挑深度 |
| 广场及换乘 | 广场在站房与东侧道路之间；[公交场](https://www.openstreetmap.org/way/692420989) 和站点 [A](https://www.openstreetmap.org/node/6499726298)、[B](https://www.openstreetmap.org/node/6499726299) 可作平面控制点。照片 10、11 用于辨认车辆服务类型。 | 出租车排队长度、车道数、平台标高 |
| 下穿与高架 | 站前 [way 1013517918](https://www.openstreetmap.org/way/1013517918)、[way 1013517919](https://www.openstreetmap.org/way/1013517919) 均标 `tunnel=yes, layer=-1`。 | 这两段不是已证实的高架落客匝道；`layer` 也不是米数。 |
| 股道与雨棚 | 照片 08、09 用于俯视对位；15 为旅客廊桥；16–20 分别提供站台层参照。沿用 IDOK-243 的站台位置，不重铺股道。 | 未依据 IDOK-329 城北最终轨面前，不定站台面或雨棚柱高度。 |

## 复核附件底图

复查 11 月 OSM 快照，广场东侧有公交场 `way/692420989`、停车场 `way/692420969` 和候车设施 `relation/14244998`。没有与步行广场、出租车港湾对应的 `highway=pedestrian` 面、`amenity=taxi` 或 `area:highway` 面。公交场直接使用 OSM 面；`north_station_paving.py` 的步行广场和临时落客港湾使用下述 Esri 影像概化，范围分别为世界坐标 x −239 至 −148、z −5766 至 −5687 及 x −144 至 −138、z −5750 至 −5722。港湾不是测绘车位；铺装写进 GL04 原生批次，再扣除下穿洞口。

IDOK-665 附件 `north-layout.jpg` 北向上。底层为 [Esri World Imagery 同范围导出](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=110.294,25.328,110.302,25.335&bboxSR=4326&imageSR=4326&size=960,840&format=jpg&f=image)，上层为 [OSM 同范围节点、道路和建筑](https://api.openstreetmap.org/api/0.6/map?bbox=110.294,25.328,110.302,25.335)。两层同用 WGS84；未使用百度或高德坐标。像素映射为 `u=(lon−110.294)×120000`、`v=(25.335−lat)×120000`，勿直接以像素比量取米数。影像采集年月未确认，不用于判断工程是否已建成。

与[照片目录](../refs/guilin-north-station/README.md)对读：01–04 核对正面、夜景站名与入口；08–09 核对侧翼、背面轮廓及周边路网，不能替代背面近照。尚缺可定位的高架匝道侧视、上下口和落客层相接的连续证据。建模前请确认是复原实拍现状，还是另有指定建设方案；在此之前不要凭任务名称新增高架，也不要将下穿道路抬到地面。
