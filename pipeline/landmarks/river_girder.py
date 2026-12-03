"""Side decks and river piers for bridges whose carriageways are already in GL04."""

from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

from world_surface import Surface

COLORS = dict(
    sidewalk=(183, 174, 161),
    shoulder=(100, 100, 98),
    concrete=(183, 181, 173),
    rail=(192, 190, 181),
    rail_lit=(243, 218, 172),
)


def build(target, spec):
    origin = np.array(spec["center"])
    surface = Surface()
    base = surface.sample(*origin)[0]
    scene = trimesh.Scene()
    for level in range(3):
        parts, collision = {}, []

        def solid(part, lower, upper, collide=False):
            vertices = np.array([*lower, *upper])
            for ring in ((0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)):
                for ids in ((ring[0], ring[1], ring[2]), (ring[0], ring[2], ring[3])):
                    face = vertices[list(ids)]
                    if part:
                        parts.setdefault(part, []).append(face)
                    if level == 0 and (collide is True or (collide == "top" and ring == (7, 6, 5, 4))):
                        collision.append(face)

        for side, line in zip((-1, 1), spec["ways"]):
            points = np.array(line)
            lengths = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
            length = lengths[-1]
            landing_heights = {}

            def point(s, offset, height):
                i = np.searchsorted(lengths[1:-1], s)
                axis = (points[i + 1] - points[i]) / (lengths[i + 1] - lengths[i])
                center = points[i] + axis * (s - lengths[i])
                pos = center + side * offset * np.array([-axis[1], axis[0]])
                y = np.interp(s, spec["grade"][0], spec["grade"][1]) + height
                # At packed road crossings the outside path lands on the street.
                # Interpolate to that bank edge instead of building a wall through it.
                for station, direction in spec.get("landings", ()):
                    distance = direction * (s - station)
                    if 0 <= distance < 8:
                        end_center = points[i] + axis * (station - lengths[i])
                        end_pos = end_center + side * offset * np.array([-axis[1], axis[0]])
                        key = (station, round(offset, 3))
                        if key not in landing_heights:
                            landing_heights[key] = surface.sample(*end_pos)[0]
                        end_grade = np.interp(station, *spec["grade"])
                        # Taper the buried girder to a paving lip at the joint.
                        rise = max(0.0, -0.16 - height)
                        y += (1 - distance / 8) * (landing_heights[key] - end_grade + 0.02 + rise)
                return [pos[0] - origin[0], y - base, pos[1] - origin[1]]

            def strip(part, a, b, inner, outer, bottom, top, collide=False):
                corners = [(a, inner), (b, inner), (b, outer), (a, outer)]
                if side < 0:
                    corners.reverse()
                solid(
                    part,
                    [point(s, z, bottom) for s, z in corners],
                    [point(s, z, top) for s, z in corners],
                    collide,
                )

            inside, path, edge = spec["widths"]
            start, end = spec["trim"][0], length - spec["trim"][1]
            stations = np.unique(
                np.r_[
                    np.linspace(start, end, max(2, round((end - start) / 4))),
                    lengths[(lengths > start) & (lengths < end)],
                ]
            )
            crossings = spec.get("crossings", ())
            rail_gaps = spec.get("rail_gaps", ())
            breaks = [v for bounds in (*crossings, *rail_gaps) for v in bounds if start <= v <= end]
            stations = np.unique(np.r_[stations, breaks])
            for a, b in zip(stations[:-1], stations[1:]):
                if any(lo <= a and b <= hi for lo, hi in crossings):
                    continue
                # Across the last few metres above an existing bank path only
                # the sloping tread is walkable; a vertical end cap blocks it.
                rail_gap = any(lo <= a and b <= hi for lo, hi in rail_gaps)
                floor_collision = "top" if rail_gap else True
                strip("shoulder", a, b, inside, path, -0.32, 0.025, floor_collision)
                strip("sidewalk", a, b, path, edge, -0.45, 0.12, floor_collision)
                strip("concrete", a, b, -inside * 0.8, edge - 0.2, -1.25, -0.30)
                if rail_gap:
                    continue
                strip("rail", a, b, edge - 0.20, edge, -0.14, 0.34)
                strip("rail_lit", a, b, edge - 0.16, edge - 0.04, 1.14, 1.24)
                strip(None, a, b, edge - 0.20, edge, 0.12, 1.24, True)
                if level < 2:
                    strip("rail", a, min(b, a + 0.15), edge - 0.18, edge - 0.02, 0.08, 1.18)
                    strip("rail", a, b, edge - 0.13, edge - 0.07, 0.57, 0.65)
                if level == 0:
                    for s in np.arange(a + 0.55, b - 0.06, 0.55):
                        strip("rail", s, s + 0.05, edge - 0.12, edge - 0.07, 0.33, 1.17)
            # Longmen's two V legs carry a shallow spandrel arch. Keep its crown
            # near the soffit and taper into each leg without a transverse wall.
            if spec.get("spandrel"):
                left, right = spec["piers"]
                half = (right - left) / 2
                center = (right + left) / 2
                for a, b in zip(np.linspace(left, right, 17)[:-1], np.linspace(left, right, 17)[1:]):
                    corners = [(a, 0), (b, 0), (b, 3), (a, 3)]
                    if side < 0:
                        corners.reverse()

                    def arch(s):
                        return -1.28 - 2.5 * ((s - center) / half) ** 2

                    solid(
                        "concrete",
                        [point(s, z, arch(s) - 0.48) for s, z in corners],
                        [point(s, z, arch(s)) for s, z in corners],
                        True,
                    )
            for station in spec["piers"]:
                foot = point(station, 0, 0)
                bed = surface.sample(foot[0] + origin[0], foot[2] + origin[1])[0] - base - 0.18
                if bed >= foot[1] - 1.25:
                    continue
                for reach in (-1, 1):
                    low = [point(station + s, z, 0) for s, z in ((-1, -3), (1, -3), (1, 3), (-1, 3))]
                    for p in low:
                        p[1] = bed
                    top = [
                        point(station + reach * 8 + s, z, -1.25)
                        for s, z in ((-1, -3), (1, -3), (1, 3), (-1, 3))
                    ]
                    if side < 0:
                        low.reverse()
                        top.reverse()
                    solid("concrete", low, top, True)
        add_level(scene, level, parts, collision)
    scene.export(Path(target) / (spec["id"] + ".glb"))


def add_level(scene, level, parts, collision):
    group = f"lod{level}"
    scene.graph.update(frame_to=group)
    # Pack the concrete, rail and lamp swatches together. Only the lamp
    # swatch has emission; the runtime's nightLit scales it by time of day.
    swatches = ("concrete", "rail", "rail_lit")
    palette = np.zeros((16, 48, 3), dtype=np.uint8)
    emission = np.zeros_like(palette)
    shell, uv = [], []
    for index, key in enumerate(swatches):
        palette[:, 16 * index : 16 * (index + 1)] = COLORS[key]
        vertices = np.asarray(parts.pop(key)).reshape(-1, 3)
        shell.extend(vertices)
        uv.extend([((index + 0.5) / 3, 0.5)] * len(vertices))
    emission[:, 32:] = [243, 204, 146]
    shell_mat = trimesh.visual.material.PBRMaterial(
        name="bridge_shell_lit",
        baseColorTexture=Image.fromarray(palette),
        emissiveTexture=Image.fromarray(emission),
        emissiveFactor=[0.7, 0.48, 0.2],
        roughnessFactor=0.83,
        metallicFactor=0,
        doubleSided=True,
    )

    def add_mesh(name, vertices, texcoords, material):
        faces = np.arange(len(vertices)).reshape(-1, 3)
        mesh = trimesh.Trimesh(vertices, faces, process=False)
        mesh.visual = trimesh.visual.TextureVisuals(uv=texcoords, material=material)
        scene.add_geometry(mesh, node_name=f"{group}_{name}", parent_node_name=group)

    add_mesh("shell", shell, uv, shell_mat)
    for name, faces in parts.items():
        vertices = np.array(faces).reshape(-1, 3)
        mat = trimesh.visual.material.PBRMaterial(
            name=name,
            baseColorFactor=[*COLORS[name], 255],
            roughnessFactor=0.85,
            metallicFactor=0,
            doubleSided=True,
        )
        add_mesh(name, vertices, vertices[:, ::2] / 4, mat)
    if collision:
        mesh = trimesh.Trimesh(
            np.array(collision).reshape(-1, 3),
            np.arange(len(collision) * 3).reshape(-1, 3),
            process=False,
        )
        scene.add_geometry(mesh, node_name="collision_surface")
