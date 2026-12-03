"""把公交线路需要、但 OSM 里没有的站牌追加到 bus-stops.json（IDOK-811）。

scripts/resolve-bus-routes.mjs 按真实站序算出近似位置（车道中心点 + 行车方向），这里复用 bus_stops.py 的
路缘、朝向与候车亭判定，把站牌立到行车方向右侧的路缘后 0.6 m。原有行的顺序和下标不变；重复运行先截掉旧的补立行。

    uv run --locked python pipeline/bus_extra_stops.py --world <完整世界> --osm <快照> --stops public/street-furniture/bus-stops.json

世界重烘焙后先跑 bus_stops.py，再跑 resolve → 本脚本 → bake（docs/bus-routes.md）。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from shapely import Point, Polygon

import bus_stops as base

SITES = Path(__file__).parent / "bus-routes" / "extra-sites.json"


def sign_name(name: str) -> str:
    return name if name.startswith("十字街") else name.split("(")[0]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--world", type=Path, required=True)
    parser.add_argument("--osm", type=Path, required=True)
    parser.add_argument("--stops", type=Path, required=True)
    args = parser.parse_args()

    data = json.loads(args.stops.read_text(encoding="utf-8"))
    rows = data["stops"][: data.get("osmRows", len(data["stops"]))]
    world = base.read_world(args.world)
    osm = base.read_osm(args.osm)
    placed: list[Polygon] = []
    for x, z, yaw, shelter, side, *_ in rows:
        if shelter:
            nx, nz = base.math.sin(yaw), base.math.cos(yaw)
            kx, kz = x + nx * base.POLE_SETBACK_M, z + nz * base.POLE_SETBACK_M
            pose = base.Orientation(False, x, z, kx, kz, nx, nz, nz, -nx, yaw, "kerb", "", Polygon())
            placed.append(base._shelter_rect(pose, -1 if side == -1 else 1))

    keys: list[str] = []
    out = []
    lost = []
    for site in json.loads(SITES.read_text(encoding="utf-8")):
        ux, uz = site["ux"], site["uz"]
        rx, rz = -uz, ux
        best = None
        # 沿路前后挪一挪，避开路口、建筑和没有路缘的地方；从车道中心向右找到车行道边界。
        for along in (0, 8, -8, 16, -16, 26, -26, 38, -38):
            cx, cz = site["x"] + ux * along, site["z"] + uz * along
            union = base._local_union(
                Point(cx, cz), world.carriageways, world.carriageway_tree, base.LOCAL_UNION_RADIUS_M
            )
            if union.is_empty or union.distance(Point(cx, cz)) > 1.5:
                continue
            step = 0.5
            # 瓦片拼缝会留细缝：连续 1 m 都不在车行道上才算到了路缘。
            while step < 16 and any(union.covers(Point(cx + rx * (step + k), cz + rz * (step + k))) for k in (0, 0.5, 1)):
                step += 0.25
            if step >= 16:
                continue
            probe = Point(cx + rx * (step + 0.4), cz + rz * (step + 0.4))
            pose = base.orient(probe, world, osm)
            if pose.far or pose.nx * -rx + pose.nz * -rz < 0.8:
                continue
            decision = base.shelter_for(probe, pose, None, world, placed)
            if decision.in_building:
                continue
            near = min((base.math.hypot(r[0] - pose.pole_x, r[1] - pose.pole_z) for r in rows + out), default=99)
            score = abs(along) + (0 if decision.shelter else 12) + (60 if near < 3 else 0) + max(0, step - 7) * 6
            if best is None or score < best[0]:
                best = (score, pose, decision)
        if best is None:
            lost.append(site)
            continue
        _, pose, decision = best
        if decision.shelter and decision.rect is not None:
            placed.append(decision.rect)
        keys.append(site["key"])
        out.append([
            base._clean_float(pose.pole_x, 2), base._clean_float(pose.pole_z, 2), base._clean_float(pose.yaw, 3),
            decision.shelter, decision.side, sign_name(site["name"]), "",
        ])
    # OSM 里没写名字、但线路停靠的站牌：补上站名。
    for route in json.loads((SITES.parent / "resolved.json").read_text(encoding="utf-8")):
        for stop in route["stops"]:
            if isinstance(stop["ref"], int) and not rows[stop["ref"]][5]:
                rows[stop["ref"]][5] = sign_name(stop["name"])
    data["osmRows"] = len(rows)
    data["extraKeys"] = keys
    data["stops"] = rows + out
    args.stops.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"OSM {len(rows)} + 补立 {len(out)}（候车亭 {sum(r[3] for r in out)}），放不下 {len(lost)}")
    for site in lost:
        print("  ×", site["key"], site["name"], site["x"], site["z"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
