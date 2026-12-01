"""Guilin Wangcheng Plaza (桂林王城商厦, OSM way/264901525).

High-detail architectural landmark grounded onto the graded Jiefang East Rd /
Zhengyang Pedestrian St surface (anchor y = 152.08 m):
- 1F street retail arcade + unified projecting canopy + recessed NW corner main
  entrance (with dedicated `nw_infill` group hidden automatically when `?drinks=1`
  mounts the optional corner beverage shop) + seamlessly tiled granite `civic_plaza`
  forecourt blending flush into the Jiefang East sidewalk & NW corner ramp.
- 2F panoramic transparent showcase podium wrapping NW/N/W frontages with
  unobstructed curved corner 「王城·商厦 / KING'S PLAZA」 crown fascia + SW
  2-storey commercial wing along Zhengyang Pedestrian St.
- 3F–9F slate-blue glass curtain-wall tower registered to Esri roof with
  8-bay 90° NW curved glass corner, protruding west-facade vertical glass core
  tower (+2.8 m above main roof), layered amber-louver & golden-rim 9F crown,
  and crisp 3D volumetric red 「王城商厦」 with Guilin archway emblem on the left.
- Dedicated procedural textures in `public/textures/landmarks/wangcheng_mall/`
  (never mutating shared Group-B atlases) with native 3-tier night lighting via
  `web/src/look/night.ts` (`_lit`, `_signs`, `_surfaces`, `_pave`).
"""
import json
import math
import sys
from pathlib import Path

import mapbox_earcut as earcut
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import LineString, Polygon
import trimesh

from c_kit import landmark_surface
from plaza_seam import civic_plaza

ROOT = Path(__file__).resolve().parents[2]
TEX_DIR = ROOT / 'public' / 'textures' / 'landmarks' / 'wangcheng_mall'
sys.path.insert(0, str(ROOT / 'pipeline'))
from common import ll2xz, load_osm  # noqa: E402

# Optional `?drinks=1` corner shop world XZ envelope (back_e, back_w, front_w, front_e)
# 100% flush inside Wangcheng Mall 1F NW corner (IDOK-313: zero north/west protrusion past 2F podium).
_DRINKS_CORNERS_WORLD = np.array([
    (-586.03, -60.85),
    (-597.11, -63.50),
    (-595.39, -70.70),
    (-584.31, -68.05),
])

SWATCH_ORDER = (
    'granite_light', 'granite_dark', 'alum_dark', 'alum_silver',
    'stone_warm', 'soffit_cream', 'roof_membrane', 'red_accent',
    'gold_trim', 'louver_frieze', 'shop_interior', 'shop_interior_2',
    'shop_interior_dim', 'dark_shadow', 'white_sign', 'curb_accent',
)

SIGN_W, SIGN_H = 1024, 512
SIGN_RECTS = {
    'plaza_corner': (0, 0, 1024, 144),
    'shop_0': (0, 144, 256, 88),
    'shop_1': (256, 144, 256, 88),
    'shop_2': (512, 144, 256, 88),
    'shop_3': (768, 144, 256, 88),
    'shop_4': (0, 232, 256, 88),
    'shop_5': (256, 232, 256, 88),
    'shop_6': (512, 232, 256, 88),
    'shop_7': (768, 232, 256, 88),
    'vert_west_1': (0, 320, 160, 192),
    'vert_west_2': (160, 320, 160, 192),
    'vert_west_3': (320, 320, 160, 192),
    'entrance_hdr': (480, 320, 544, 96),
    'plaza_north': (480, 416, 544, 96),
}


def _cjk_font(size, bold=True, sans=True):
    noto = '/usr/share/fonts/opentype/noto'
    cache = ROOT / '.world-cache' / 'fonts' / 'NotoSansCJK-Bold.ttc'
    candidates = []
    if sans:
        candidates.extend([
            (str(cache), 0),
            (f'{noto}/NotoSansCJK-Bold.ttc', 2),
            ('/System/Library/Fonts/STHeiti Medium.ttc', 0),
            ('/System/Library/Fonts/Hiragino Sans GB.ttc', 0),
        ])
    if bold:
        candidates.append(('/System/Library/Fonts/Supplemental/Songti.ttc', 0))
    candidates.extend([
        (f'{noto}/NotoSerifCJK-Bold.ttc', 2),
        ('/System/Library/Fonts/STHeiti Medium.ttc', 0),
        ('/System/Library/Fonts/Hiragino Sans GB.ttc', 0),
    ])
    for path, idx in candidates:
        if not Path(path).exists():
            continue
        try:
            return ImageFont.truetype(path, size, index=idx)
        except OSError:
            try:
                return ImageFont.truetype(path, size, index=0)
            except OSError:
                continue
    raise SystemExit('wangcheng_mall: no CJK font available for signage')


def _draw_centered(draw, box, text, font, fill, stroke_w=0, stroke_fill=None):
    bx, by, bw, bh = box
    tb = draw.textbbox((0, 0), text, font=font, stroke_width=stroke_w)
    tw, th = tb[2] - tb[0], tb[3] - tb[1]
    tx = bx + (bw - tw) / 2.0 - tb[0]
    ty = by + (bh - th) / 2.0 - tb[1]
    draw.text((tx, ty), text, font=font, fill=fill, stroke_width=stroke_w, stroke_fill=stroke_fill or fill)


def _paint_surfaces():
    """512x512 4x4 procedural architectural material swatch sheet (north-shade calibrated)."""
    rng = np.random.default_rng(20260609)
    arr = np.zeros((512, 512, 3), dtype=np.float32)

    def cell_xy(name):
        idx = SWATCH_ORDER.index(name)
        return (idx % 4) * 128, (idx // 4) * 128

    def fill_grain(name, rgb, noise=4.0, seams=None, seam_rgb=None, v_lines=None):
        x, y = cell_xy(name)
        patch = np.full((128, 128, 3), rgb, dtype=np.float32)
        if noise > 0:
            patch += rng.normal(0.0, noise, (128, 128, 1))
            patch += rng.normal(0.0, noise * 0.35, (128, 128, 3))
        if seams:
            sx, sy = seams
            sc = np.array(seam_rgb or (np.array(rgb) * 0.84), dtype=np.float32)
            for row in range(0, 128, sy):
                patch[row:min(128, row + 2), :] = sc
            for r_idx, row in enumerate(range(0, 128, sy)):
                off = (sx // 2) if (r_idx % 2) else 0
                for col in range(off, 128, sx):
                    patch[row:min(128, row + sy), col:min(128, col + 2)] = sc
        if v_lines:
            step, w, lc = v_lines
            for col in range(0, 128, step):
                patch[:, col:min(128, col + w)] = lc
        arr[y:y + 128, x:x + 128] = patch

    # Calibrated so north-facing shadow walls stay crisp graphite/granite rather than crushing to black
    fill_grain('granite_light', (224, 218, 206), noise=4.5, seams=(64, 32), seam_rgb=(194, 188, 178))
    fill_grain('granite_dark', (92, 96, 102), noise=3.8, seams=(64, 42), seam_rgb=(70, 74, 80))
    fill_grain('alum_dark', (78, 86, 96), noise=2.0, seams=(128, 64), seam_rgb=(58, 64, 72))
    fill_grain('alum_silver', (202, 208, 214), noise=2.4, seams=(64, 64), seam_rgb=(168, 176, 184))
    fill_grain('stone_warm', (214, 204, 188), noise=4.5, seams=(64, 32), seam_rgb=(184, 174, 158))
    fill_grain('soffit_cream', (242, 234, 218), noise=2.0, seams=(64, 64), seam_rgb=(218, 210, 196))
    fill_grain('roof_membrane', (98, 104, 112), noise=5.0, seams=(64, 64), seam_rgb=(82, 88, 94))
    fill_grain('red_accent', (214, 44, 38), noise=1.8)
    fill_grain('gold_trim', (226, 190, 112), noise=2.0)
    # 9F parapet louver frieze: crisp dark bronze slats over warm backlit vertical reveals
    fill_grain('louver_frieze', (54, 42, 36), noise=1.5, v_lines=(8, 3, (176, 104, 48)))
    fill_grain('dark_shadow', (34, 44, 54), noise=2.0)
    fill_grain('white_sign', (246, 244, 238), noise=1.4)
    fill_grain('curb_accent', (96, 102, 108), noise=3.2, seams=(64, 64), seam_rgb=(74, 78, 84))

    # Deeper, moodier boutique retail interior backdrops (so 1F/2F glazing reads transparent with depth)
    for name, base, shelf, glow, dark_band in (
        ('shop_interior', (148, 126, 98), (94, 74, 54), (242, 210, 146), (82, 66, 52)),
        ('shop_interior_2', (132, 112, 88), (82, 64, 48), (236, 198, 132), (72, 58, 46)),
        ('shop_interior_dim', (74, 82, 92), (52, 58, 66), (118, 124, 130), (46, 52, 60)),
    ):
        x, y = cell_xy(name)
        yy = np.linspace(0.0, 1.0, 128)[:, None, None]
        xx = np.linspace(0.0, 1.0, 128)[None, :, None]
        patch = np.full((128, 128, 3), base, dtype=np.float32)
        # Warm upper gallery cove + subtle spotlight cones + darker lower floor/depth shadow
        cove = np.exp(-((yy - 0.14) / 0.16) ** 2)
        spots = (0.5 + 0.5 * np.cos(xx * 6.0 * math.pi)) * np.exp(-((yy - 0.36) / 0.28) ** 2)
        patch = patch * (0.55 + 0.45 * (1.0 - yy)) + np.array(glow, dtype=np.float32) * (0.36 * cove + 0.18 * spots)
        patch[98:, :] = patch[98:, :] * 0.55 + np.array(dark_band, dtype=np.float32) * 0.45
        for col in (0, 42, 84, 124):
            patch[:, col:min(128, col + 3)] = shelf
        for row in (34, 68, 98):
            patch[row:row + 3, :] = shelf
        patch += rng.normal(0.0, 2.2, (128, 128, 3))
        arr[y:y + 128, x:x + 128] = patch

    return Image.fromarray(np.uint8(np.clip(arr, 0, 255)), 'RGB')


def _paint_plaza_pave():
    """256x256 seamlessly tileable Guilin large-format grey-beige civic granite paving."""
    rng = np.random.default_rng(20260611)
    h, w = 256, 256
    arr = np.full((h, w, 3), (174, 172, 166), dtype=np.float32)
    rows, cols = 8, 4
    rh, cw = h // rows, w // cols
    for r in range(rows):
        off = (cw // 2) if (r % 2) else 0
        for c in range(cols):
            shade = rng.uniform(-7.0, 7.0)
            warmth = rng.uniform(-2.0, 2.5)
            tone = np.array([174 + shade + warmth, 172 + shade, 166 + shade - warmth], dtype=np.float32)
            x0 = (c * cw + off) % w
            y0 = r * rh
            for dx in range(cw):
                arr[y0:y0 + rh, (x0 + dx) % w] = tone
            # Clean staggered mortar joints (tileable across edges)
            arr[y0:y0 + 2, :] = (134, 132, 128)
            arr[y0:y0 + rh, x0:min(w, x0 + 2)] = (134, 132, 128)
    arr += rng.normal(0.0, 4.2, (h, w, 1))
    arr += rng.normal(0.0, 1.4, (h, w, 3))
    return Image.fromarray(np.uint8(np.clip(arr, 0, 255)), 'RGB')


def _paint_curtain_textures():
    """512x512 slate-blue curtain glass + matching night emissive (starlight LEDs + lit rooms).

    Tile maps 4 vertical panes wide (4.8 m) x 2 storeys tall (7.6 m).
    """
    rng = np.random.default_rng(20260610)
    h, w = 512, 512
    base = np.zeros((h, w, 3), dtype=np.float32)
    emit = np.zeros((h, w, 3), dtype=np.float32)

    cols, rows = 4, 2
    cw, rh = w // cols, h // rows

    for r in range(rows):
        y0 = r * rh
        y1 = y0 + rh
        spandrel_h = int(rh * 0.28)
        vision_y0 = y0 + 10
        vision_y1 = y1 - spandrel_h

        for c in range(cols):
            x0 = c * cw
            x1 = x0 + cw
            tint = rng.uniform(-7.0, 8.0)
            yy = np.linspace(0.0, 1.0, vision_y1 - vision_y0)[:, None]
            xx = np.linspace(0.0, 1.0, cw - 12)[None, :]
            sky = 1.0 - yy
            diag_sheen = np.exp(-(((xx * 0.65 + sky * 0.45) - (0.48 + 0.08 * ((r + c) % 2))) / 0.26) ** 2)

            pane = np.zeros((vision_y1 - vision_y0, cw - 12, 3), dtype=np.float32)
            pane[..., 0] = 52.0 + 18.0 * sky + 16.0 * diag_sheen + tint * 0.6
            pane[..., 1] = 84.0 + 26.0 * sky + 22.0 * diag_sheen + tint * 0.8
            pane[..., 2] = 106.0 + 30.0 * sky + 24.0 * diag_sheen + tint
            for band in range(18, vision_y1 - vision_y0, 26):
                pane[band:band + 3, :] *= 0.90
            base[vision_y0:vision_y1, x0 + 6:x1 - 6] = pane

            sp = np.zeros((spandrel_h - 6, cw - 12, 3), dtype=np.float32)
            sp[..., 0] = 38.0 + tint * 0.3
            sp[..., 1] = 54.0 + tint * 0.4
            sp[..., 2] = 70.0 + tint * 0.5
            base[vision_y1 + 2:y1 - 4, x0 + 6:x1 - 6] = sp

            lit_roll = (r * 7 + c * 3) % 8
            if lit_roll in (0, 2, 3, 5, 7):
                warm = lit_roll != 5
                e_col = np.array([228.0, 174.0, 100.0] if warm else [152.0, 184.0, 212.0], dtype=np.float32)
                intensity = 0.42 if lit_roll in (0, 3) else 0.26
                ey = np.linspace(0.0, 1.0, vision_y1 - vision_y0)[:, None]
                ex = np.linspace(0.0, 1.0, cw - 20)[None, :]
                falloff = (0.65 + 0.35 * np.exp(-((ey - 0.22) / 0.32) ** 2)) * (0.86 + 0.14 * np.sin(math.pi * ex))
                e_pane = e_col[None, None, :] * intensity * falloff[..., None]
                for band in range(12, vision_y1 - vision_y0, 18):
                    e_pane[band:band + 4, :] *= 0.72
                emit[vision_y0 + 6:vision_y1 - 4, x0 + 10:x1 - 10] = e_pane[6:-4, :, :]

        base[y0:y0 + 10, :] = (46, 52, 62)
        base[vision_y1 - 2:vision_y1 + 4, :] = (40, 48, 58)
        base[y1 - 4:y1, :] = (46, 52, 62)

    for c in range(cols):
        x0 = c * cw
        base[:, x0:x0 + 6] = (44, 50, 60)
        base[:, x0 + cw - 6:x0 + cw] = (44, 50, 60)

    base += rng.normal(0.0, 1.8, (h, w, 1))

    yy_g, xx_g = np.mgrid[0:h, 0:w]
    for r in range(rows):
        for dy in (4, rh // 2):
            ly = (r * rh + dy) % h
            for c in range(cols):
                lx = (c * cw) % w
                dist2 = np.minimum(np.abs(xx_g - lx), w - np.abs(xx_g - lx)) ** 2 + \
                        np.minimum(np.abs(yy_g - ly), h - np.abs(yy_g - ly)) ** 2
                halo = np.exp(-dist2 / 14.0)
                core = np.exp(-dist2 / 3.2)
                emit[..., 0] += 240.0 * core + 135.0 * halo
                emit[..., 1] += 196.0 * core + 96.0 * halo
                emit[..., 2] += 116.0 * core + 42.0 * halo

    return (
        Image.fromarray(np.uint8(np.clip(base, 0, 255)), 'RGB'),
        Image.fromarray(np.uint8(np.clip(emit, 0, 255)), 'RGB'),
    )


def _paint_signs():
    """1024x512 crisp CJK/Latin signage atlas (north-shadow legible, harmonized flagship palette)."""
    img = Image.new('RGB', (SIGN_W, SIGN_H), (44, 54, 66))
    draw = ImageDraw.Draw(img)

    # 1. Curved NW parapet crown fascia: 王 城 · 商 厦 / KING'S PLAZA (warm ivory-gold balanced day & night)
    x, y, w, h = SIGN_RECTS['plaza_corner']
    draw.rectangle((x, y, x + w - 1, y + h - 1), fill=(46, 62, 78))
    draw.rectangle((x, y, x + w - 1, y + 6), fill=(238, 202, 124))
    draw.rectangle((x, y + h - 7, x + w - 1, y + h - 1), fill=(238, 202, 124))
    _draw_centered(
        draw, (x + 24, y + 10, w - 48, 82), '王  城  ·  商  厦',
        _cjk_font(74, bold=True, sans=True), (255, 248, 232), stroke_w=2, stroke_fill=(255, 248, 232),
    )
    _draw_centered(
        draw, (x + 24, y + 96, w - 48, 36), "KING'S  PLAZA   ·   GUILIN",
        _cjk_font(28, bold=True, sans=True), (246, 222, 158), stroke_w=1,
    )

    # 2. Eight original Guilin flagship retail storefront fascias (legible in north shade)
    shops = [
        ('shop_0', (56, 66, 78), (252, 224, 148), (218, 182, 108), '王城百货 · 精选馆', 'DEPARTMENT STORE'),
        ('shop_1', (168, 44, 42), (255, 248, 232), (236, 198, 118), '桂林臻选 · 伴手礼', 'GUILIN GIFTS'),
        ('shop_2', (38, 78, 128), (250, 252, 255), (156, 198, 244), '数码生活体验馆', 'DIGITAL LIVING'),
        ('shop_3', (236, 228, 212), (56, 40, 26), (176, 142, 82), '漓江美学 · 珠宝', 'LIJIANG JEWELRY'),
        ('shop_4', (40, 106, 78), (252, 252, 246), (186, 226, 174), '王城超市 · 精品生鲜', 'FRESH MARKET'),
        ('shop_5', (98, 68, 50), (252, 238, 208), (214, 178, 114), '桂韵茗茶 · 雅集', 'OSMANTHUS TEA'),
        ('shop_6', (52, 58, 68), (250, 250, 252), (192, 200, 210), '风尚服饰 · 旗舰店', 'FASHION GALLERY'),
        ('shop_7', (184, 86, 46), (255, 248, 234), (244, 204, 128), '王城美食荟 · 4F', 'DINING & CAFE'),
    ]
    for key, bg, fg, border, zh, en in shops:
        rx, ry, rw, rh = SIGN_RECTS[key]
        draw.rectangle((rx, ry, rx + rw - 1, ry + rh - 1), fill=bg)
        draw.rectangle((rx + 4, ry + 4, rx + rw - 5, ry + rh - 5), outline=border, width=2)
        _draw_centered(draw, (rx + 8, ry + 8, rw - 16, 46), zh, _cjk_font(28, bold=True, sans=True), fg, stroke_w=1)
        _draw_centered(draw, (rx + 8, ry + 56, rw - 16, 22), en, _cjk_font(15, bold=True, sans=True), border)

    # 3. Harmonized vertical commercial lightboxes for west protruding core (champagne/slate/burgundy)
    verts = [
        ('vert_west_1', (98, 38, 44), (252, 236, 192), (216, 182, 112), '王城百货'),
        ('vert_west_2', (40, 62, 88), (248, 250, 252), (198, 176, 126), '王城广场'),
        ('vert_west_3', (82, 62, 46), (250, 238, 206), (214, 180, 112), '精品生活'),
    ]
    for key, bg, fg, border, chars in verts:
        rx, ry, rw, rh = SIGN_RECTS[key]
        draw.rectangle((rx, ry, rx + rw - 1, ry + rh - 1), fill=bg)
        draw.rectangle((rx + 6, ry + 6, rx + rw - 7, ry + rh - 7), outline=border, width=3)
        f = _cjk_font(38, bold=True, sans=True)
        for i, ch in enumerate(chars):
            _draw_centered(draw, (rx + 12, ry + 12 + i * 42, rw - 24, 40), ch, f, fg, stroke_w=1)

    # 4. NW main entrance canopy fascia (bright slate-steel + crisp ivory-gold for north shade legibility)
    rx, ry, rw, rh = SIGN_RECTS['entrance_hdr']
    draw.rectangle((rx, ry, rx + rw - 1, ry + rh - 1), fill=(70, 88, 108))
    draw.rectangle((rx, ry, rx + rw - 1, ry + 6), fill=(244, 212, 134))
    draw.rectangle((rx, ry + rh - 7, rx + rw - 1, ry + rh - 1), fill=(244, 212, 134))
    _draw_centered(draw, (rx + 16, ry + 8, rw - 32, 48), '王 城 商 厦  ·  主 入 口', _cjk_font(38, bold=True, sans=True), (255, 252, 240), stroke_w=2, stroke_fill=(255, 252, 240))
    _draw_centered(draw, (rx + 16, ry + 58, rw - 32, 26), "WANGCHENG PLAZA  ·  MAIN ENTRANCE", _cjk_font(19, bold=True, sans=True), (246, 222, 152))

    # 5. North 解放东路 upper tower sign band (mounted above street trees)
    rx, ry, rw, rh = SIGN_RECTS['plaza_north']
    draw.rectangle((rx, ry, rx + rw - 1, ry + rh - 1), fill=(44, 68, 92))
    draw.rectangle((rx, ry, rx + rw - 1, ry + 5), fill=(232, 198, 122))
    draw.rectangle((rx, ry + rh - 6, rx + rw - 1, ry + rh - 1), fill=(232, 198, 122))
    _draw_centered(draw, (rx + 14, ry + 8, rw - 28, 48), '王 城 · 商 厦', _cjk_font(42, bold=True, sans=True), (255, 255, 252), stroke_w=1)
    _draw_centered(draw, (rx + 14, ry + 58, rw - 28, 26), "KING'S  PLAZA", _cjk_font(20, bold=True, sans=True), (242, 218, 156))

    return img


def ensure_textures():
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    surfaces = _paint_surfaces()
    pave = _paint_plaza_pave()
    curtain_base, curtain_emit = _paint_curtain_textures()
    signs = _paint_signs()
    surfaces.save(TEX_DIR / 'surfaces.png')
    pave.save(TEX_DIR / 'plaza_pave.png')
    curtain_base.save(TEX_DIR / 'curtain_glass.png')
    curtain_emit.save(TEX_DIR / 'curtain_emit.png')
    signs.save(TEX_DIR / 'signs.png')
    return {
        'surfaces': surfaces,
        'pave': pave,
        'curtain_base': curtain_base,
        'curtain_emit': curtain_emit,
        'signs': signs,
    }


def _swatch_uv(swatch, norm_uv):
    cell = SWATCH_ORDER.index(swatch)
    col = cell % 4
    row_from_bottom = 3 - (cell // 4)
    return (norm_uv * 0.88 + 0.06 + np.array([col, row_from_bottom], dtype=float)) / 4.0


def _subdivide_ring(pts, max_step=3.5):
    pts = np.asarray(pts, dtype=float)
    if np.allclose(pts[0], pts[-1]):
        pts = pts[:-1]
    out = []
    n = len(pts)
    for i in range(n):
        a = pts[i]
        b = pts[(i + 1) % n]
        ln = float(np.linalg.norm(b - a))
        steps = max(1, math.ceil(ln / max_step))
        for s in range(steps):
            out.append(a + (b - a) * (s / steps))
    return np.asarray(out, dtype=float)


def _polygon_xz(coords):
    poly = Polygon(coords)
    if not poly.is_valid:
        poly = poly.buffer(0)
    return poly


class WangchengBuilder:
    """Self-contained multi-bucket architectural mesh builder with `?drinks=1` infill support."""

    def __init__(self, detail=True):
        self.detail = detail
        self.surface = landmark_surface('wangcheng_mall')
        self._frame = None
        self.infill_mode = False

        self.buckets = {
            'surfaces': [],
            'curtain_lit': [],
            'shop_glass': [],
            'shop_lit': [],
            'frieze_lit': [],
            'crown_lit': [],
            'red_lit': [],
            'signs': [],
            'pave': [],
        }
        self.infill_buckets = {k: [] for k in ('surfaces', 'shop_glass', 'shop_lit', 'signs')}
        self.solid = []
        self.infill_solid = []

    def set_frame(self, ox, oy, oz, nx, nz):
        ln = math.hypot(nx, nz)
        nx, nz = nx / ln, nz / ln
        self._frame = (float(ox), float(oy), float(oz), float(nx), float(nz))

    def clear_frame(self):
        self._frame = None

    def to_local(self, verts):
        arr = np.asarray(verts, dtype=float)
        if self._frame is None:
            return arr.copy()
        ox, oy, oz, nx, nz = self._frame
        tx, tz = nz, -nx
        lx, ly, lz = arr[..., 0], arr[..., 1], arr[..., 2]
        out = np.empty_like(arr)
        out[..., 0] = ox + lx * tx + lz * nx
        out[..., 1] = oy + ly
        out[..., 2] = oz + lx * tz + lz * nz
        return out

    def ground(self, x, z):
        return float(self.surface.ground(x, z))

    def _push(self, bucket_name, tris, uvs, collide=False):
        if collide:
            (self.infill_solid if self.infill_mode else self.solid).append(tris)
        if self.infill_mode:
            target = bucket_name if bucket_name in self.infill_buckets else 'surfaces'
            self.infill_buckets[target].append((tris, uvs))
        else:
            self.buckets[bucket_name].append((tris, uvs))

    def mesh(self, vertices, faces, mat, collide=False, uv=None):
        """Compatible with plaza_seam.civic_plaza (`mat='pave'`)."""
        verts = np.asarray(vertices, dtype=float)
        idx = np.asarray(faces, dtype=np.int64)
        if len(idx) == 0:
            return
        local_tris = verts[idx]
        tris = self.to_local(local_tris)

        if mat == 'pave':
            # Lift interior plaza vertices to at least ground + 0.085 m (still <= +0.15 grounding limit)
            # so 8 m dry terrain diagonals never poke dark slivers through the 4 m Delaunay granite paving.
            tris = tris.copy()
            flat_v = tris.reshape(-1, 3)
            for k in range(len(flat_v)):
                g_k = self.ground(flat_v[k, 0], flat_v[k, 2])
                if flat_v[k, 1] < g_k + 0.085:
                    flat_v[k, 1] = g_k + 0.085
            # Dedicated seamlessly tileable plaza_pave.png with continuous world-metric UVs (zero wrap seams!)
            uvs = tris[:, :, [0, 2]] / 3.2 if uv is None else np.asarray(uv, dtype=float)
            self._push('pave', tris, uvs, collide=collide)
            return

        if uv is not None:
            self._push(mat, tris, np.asarray(uv, dtype=float), collide=collide)
            return

        cross = np.cross(local_tris[:, 1] - local_tris[:, 0], local_tris[:, 2] - local_tris[:, 0])
        n_axis = np.abs(cross).argmax(axis=1)
        axes = np.array([[2, 1], [0, 2], [0, 1]])[n_axis]
        coords = np.take_along_axis(local_tris, axes[:, None, :], axis=2)
        cmin = coords.min(axis=1, keepdims=True)
        span = np.maximum(coords.max(axis=1, keepdims=True) - cmin, 1e-6)
        norm_uv = (coords - cmin) / span

        if mat == 'shop_glass':
            self._push('shop_glass', tris, norm_uv, collide=collide)
            return

        bucket = 'surfaces'
        swatch = mat
        for suffix, target in (
            (':shop_lit', 'shop_lit'),
            (':frieze_lit', 'frieze_lit'),
            (':crown_lit', 'crown_lit'),
            (':red_lit', 'red_lit'),
        ):
            if mat.endswith(suffix):
                bucket = target
                swatch = mat[:-len(suffix)]
                break
        self._push(bucket, tris, _swatch_uv(swatch, norm_uv), collide=collide)

    def quad(self, p0, p1, p2, p3, mat, collide=False, uvs=None):
        pts = np.asarray([p0, p1, p2, p3], dtype=float)
        idx = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)
        if uvs is not None:
            self.mesh(pts, idx, mat, collide=collide, uv=np.asarray(uvs, dtype=float)[idx])
        else:
            self.mesh(pts, idx, mat, collide=collide)

    def sign_quad(self, x, y0, z, w, h, sign_key, collide=False, double_sided=False):
        rx, ry, rw, rh = SIGN_RECTS[sign_key]
        u0 = (rx + 1.5) / SIGN_W
        u1 = (rx + rw - 1.5) / SIGN_W
        v_top = 1.0 - (ry + 1.5) / SIGN_H
        v_bot = 1.0 - (ry + rh - 1.5) / SIGN_H
        hw = w / 2.0
        self.quad(
            (x - hw, y0, z), (x + hw, y0, z), (x + hw, y0 + h, z), (x - hw, y0 + h, z),
            'signs', collide=collide, uvs=[(u0, v_bot), (u1, v_bot), (u1, v_top), (u0, v_top)],
        )
        if double_sided:
            self.quad(
                (x + hw, y0, z - 0.04), (x - hw, y0, z - 0.04), (x - hw, y0 + h, z - 0.04), (x + hw, y0 + h, z - 0.04),
                'signs', collide=collide, uvs=[(u0, v_bot), (u1, v_bot), (u1, v_top), (u0, v_top)],
            )

    def box(self, x, y0, z, w, h, d, mat, collide=False, footing=False):
        cube = trimesh.creation.box([w, h, d])
        verts = cube.vertices + np.array([x, y0 + h / 2.0, z], dtype=float)
        if footing:
            world_v = self.to_local(verts)
            low = verts[:, 1] < y0 + h / 2.0
            oy = self._frame[1] if self._frame is not None else 0.0
            for idx in np.flatnonzero(low):
                g = self.ground(world_v[idx, 0], world_v[idx, 2]) - 0.05
                verts[idx, 1] = min(y0 + h - 0.05, g - oy)
        self.mesh(verts, cube.faces, mat, collide=collide)

    def cylinder_y(self, x, y0, y1, z, r, mat, sections=16, collide=False, footing=False):
        if footing:
            wpos = self.to_local(np.array([[x, y0, z]]))[0]
            oy = self._frame[1] if self._frame is not None else 0.0
            y0 = self.ground(wpos[0], wpos[2]) - 0.05 - oy
        h = max(0.05, y1 - y0)
        cyl = trimesh.creation.cylinder(radius=r, height=h, sections=sections)
        verts = cyl.vertices[:, [0, 2, 1]].copy()
        verts[:, 2] *= -1.0
        verts += np.array([x, y0 + h / 2.0, z], dtype=float)
        self.mesh(verts, cyl.faces, mat, collide=collide)

    def prism(self, poly_xz, y0, y1, mat, collide=False, cap_mat=None, footing=False,
              subdivide=3.5, curtain=False, include_cap=True):
        pts = _subdivide_ring(poly_xz, max_step=subdivide) if footing else np.asarray(poly_xz, dtype=float)
        if np.allclose(pts[0], pts[-1]):
            pts = pts[:-1]
        n = len(pts)
        if n < 3:
            return
        signed_area = 0.5 * np.sum(pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1])
        if signed_area < 0:
            pts = pts[::-1]

        bottom = np.array([self.ground(p[0], p[1]) - 0.05 for p in pts], dtype=float) if footing else np.full(n, float(y0))
        top_verts = np.column_stack([pts[:, 0], np.full(n, float(y1)), pts[:, 1]])

        if include_cap:
            tris_2d = earcut.triangulate_float64(pts, np.array([n], dtype=np.uint32)).reshape(-1, 3)
            faces_up = []
            for a, b, c in tris_2d:
                pa, pb, pc = pts[a], pts[b], pts[c]
                cross_y = (pb[1] - pa[1]) * (pc[0] - pa[0]) - (pb[0] - pa[0]) * (pc[1] - pa[1])
                faces_up.append([int(a), int(b), int(c)] if cross_y > 0 else [int(a), int(c), int(b)])
            self.mesh(top_verts, faces_up, cap_mat or mat, collide=collide)

        arclen = 0.0
        for i in range(n):
            j = (i + 1) % n
            x0, z0 = pts[i]
            x1, z1 = pts[j]
            seg_len = math.hypot(x1 - x0, z1 - z0)
            if seg_len < 1e-4:
                continue
            b0, b1 = bottom[i], bottom[j]
            v0, v1, v2, v3 = (x1, b1, z1), (x0, b0, z0), (x0, float(y1), z0), (x1, float(y1), z1)
            if curtain:
                u_a = arclen / 4.8
                u_b = (arclen + seg_len) / 4.8
                v_lo0 = (b1 - y0) / 7.6
                v_lo1 = (b0 - y0) / 7.6
                v_hi = (y1 - y0) / 7.6
                self.quad(v0, v1, v2, v3, 'curtain_lit', collide=collide,
                          uvs=[(u_b, v_lo0), (u_a, v_lo1), (u_a, v_hi), (u_b, v_hi)])
            else:
                self.quad(v0, v1, v2, v3, mat, collide=collide)
            arclen += seg_len

    def soffit(self, poly, y, mat='soffit_cream'):
        for geom in getattr(poly, 'geoms', [poly]):
            if geom.is_empty or geom.area < 0.05:
                continue
            outer = np.asarray(geom.exterior.coords[:-1], dtype=np.float64)
            holes = [np.asarray(r.coords[:-1], dtype=np.float64) for r in geom.interiors]
            rings = [outer, *holes]
            pts = np.vstack(rings)
            ends = np.cumsum([len(r) for r in rings], dtype=np.uint32)
            tris = earcut.triangulate_float64(pts, ends).reshape(-1, 3)
            verts = [[float(x), float(y), float(z)] for x, z in pts]
            faces = []
            for a, b, c in tris:
                pa, pb, pc = pts[a], pts[b], pts[c]
                cross_y = (pb[1] - pa[1]) * (pc[0] - pa[0]) - (pb[0] - pa[0]) * (pc[1] - pa[1])
                faces.append([int(a), int(b), int(c)] if cross_y < 0 else [int(a), int(c), int(b)])
            if faces:
                self.mesh(verts, faces, mat, collide=False)

    def volumetric_letters(self, text, x_center, y_base, z_front, width, height, depth, mat):
        """High-DPI (56px) run-length merged 3D volumetric CJK characters facing +Z_local."""
        font = _cjk_font(56, bold=True, sans=True)
        left, top, right, bottom = font.getbbox(text)
        mask = Image.new('L', (right - left, bottom - top))
        ImageDraw.Draw(mask).text((-left, -top), text, font=font, fill=255)
        pixels = np.asarray(mask) > 110
        h_px, w_px = pixels.shape
        z0 = z_front - depth
        z1 = z_front
        verts = []
        faces = []

        # Collect horizontal spans per row and merge vertically identical spans for crisp, low-poly strokes
        active = {}  # (s, e) -> start_row
        boxes = []
        for row_idx in range(h_px + 1):
            row_spans = set()
            if row_idx < h_px:
                edges = np.where(np.diff(np.r_[False, pixels[row_idx], False]))[0]
                for s, e in zip(edges[::2], edges[1::2]):
                    row_spans.add((int(s), int(e)))
            for span in list(active):
                if span not in row_spans:
                    boxes.append((span[0], span[1], active.pop(span), row_idx))
            for span in row_spans:
                if span not in active:
                    active[span] = row_idx

        for s, e, r0, r1 in boxes:
            xa = x_center + width * (s / w_px - 0.5)
            xb = x_center + width * (e / w_px - 0.5)
            ya = y_base + height * (1.0 - r1 / h_px)
            yb = y_base + height * (1.0 - r0 / h_px)
            b = len(verts)
            verts.extend([
                (xa, ya, z1), (xb, ya, z1), (xb, yb, z1), (xa, yb, z1),
                (xa, ya, z0), (xb, ya, z0), (xb, yb, z0), (xa, yb, z0),
            ])
            faces.extend([
                (b + 0, b + 1, b + 2), (b + 0, b + 2, b + 3),
                (b + 5, b + 4, b + 7), (b + 5, b + 7, b + 6),
                (b + 3, b + 2, b + 6), (b + 3, b + 6, b + 7),
                (b + 4, b + 5, b + 1), (b + 4, b + 1, b + 0),
                (b + 1, b + 5, b + 6), (b + 1, b + 6, b + 2),
                (b + 4, b + 0, b + 3), (b + 4, b + 3, b + 7),
            ])
        if faces:
            self.mesh(verts, faces, mat, collide=False)


def _facade_frame(a, b):
    dx, dz = float(b[0] - a[0]), float(b[1] - a[1])
    length = math.hypot(dx, dz)
    nx, nz = dz / length, -dx / length
    return float((a[0] + b[0]) / 2.0), float((a[1] + b[1]) / 2.0), length, nx, nz


def _build_street_shopfronts(m: WangchengBuilder, a, b, y1f, y2f, recess_clear,
                             brand_offset=0, primary=True, skip_corner_2f=0.0, corner_clear=None):
    """Build 1F transparent retail showcases + unified continuous canopy + 2F transparent gallery."""
    mx, mz, full_len, nx, nz = _facade_frame(a, b)
    tx, tz = nz, -nx
    line = LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))])
    outer = line.difference(recess_clear)

    # Unified continuous 1F projecting canopy across the ENTIRE edge (zero gaps with NW entrance!)
    m.set_frame(mx, 0.0, mz, nx, nz)
    canopy_d = 1.10 if primary else 0.80
    m.box(0.0, y1f - 0.50, canopy_d * 0.48, full_len + 0.50, 0.46, canopy_d, 'alum_dark')
    m.box(0.0, y1f - 0.08, canopy_d * 0.50, full_len + 0.54, 0.11, canopy_d + 0.08, 'alum_silver')
    if m.detail:
        m.box(0.0, y1f - 0.53, canopy_d * 0.52, full_len - 0.2, 0.05, 0.22, 'soffit_cream:shop_lit')

    def _emit_1f_segments(geom, start_idx):
        segs = list(geom.geoms) if hasattr(geom, 'geoms') else [geom]
        idx = start_idx
        for seg in segs:
            if seg.is_empty or seg.length < 1.2:
                continue
            p0 = np.asarray(seg.coords[0], dtype=float)
            p1 = np.asarray(seg.coords[-1], dtype=float)
            if float(np.dot(p1 - p0, [tx, tz])) < 0:
                p0, p1 = p1, p0
            sl = float(np.linalg.norm(p1 - p0))
            smx, smz = float((p0[0] + p1[0]) / 2.0), float((p0[1] + p1[1]) / 2.0)
            m.set_frame(smx, 0.0, smz, nx, nz)

            bays = max(1, round(sl / (4.9 if primary else 5.4)))
            bay_w = sl / bays
            for i in range(bays + 1):
                px = -sl / 2.0 + i * bay_w
                w_p = 0.64 if primary else 0.54
                m.box(px, 0.0, 0.14, w_p, y1f, 0.36, 'granite_light', collide=False, footing=True)
                if m.detail:
                    wx, wz = smx + px * tx + 0.16 * nx, smz + px * tz + 0.16 * nz
                    gp = m.ground(wx, wz)
                    m.box(px, gp - 0.05, 0.18, w_p + 0.08, 0.62, 0.42, 'granite_dark', footing=True)
            # 1F fascia header backing
            m.box(0.0, y1f - 1.54, 0.16, sl + 0.12, 1.06, 0.42, 'granite_dark')

            for i in range(bays):
                cx = -sl / 2.0 + (i + 0.5) * bay_w
                wx, wz = smx + cx * tx, smz + cx * tz
                gb = m.ground(wx, wz)
                win_y0 = gb + 0.46
                win_y1 = y1f - 1.52
                inner_w = bay_w - (0.70 if primary else 0.60)
                if win_y1 > win_y0 + 0.8 and inner_w > 1.0:
                    inter_mat = 'shop_interior:shop_lit' if (idx % 2 == 0) else 'shop_interior_2:shop_lit'
                    m.box(cx, win_y0, 0.02, inner_w, win_y1 - win_y0, 0.08, inter_mat)
                    m.box(cx, win_y0, 0.16, inner_w, win_y1 - win_y0, 0.04, 'shop_glass')
                    m.box(cx, gb - 0.05, 0.14, inner_w + 0.06, 0.54, 0.24, 'granite_dark', footing=True)
                    if m.detail:
                        sub = max(2, round(inner_w / 1.45))
                        for k in range(1, sub):
                            mx_sub = cx - inner_w / 2.0 + k * (inner_w / sub)
                            m.box(mx_sub, win_y0, 0.18, 0.07, win_y1 - win_y0, 0.09, 'alum_dark')
                        transom_y = min(win_y1 - 0.55, gb + 2.75)
                        if transom_y > win_y0 + 0.6:
                            m.box(cx, transom_y, 0.18, inner_w, 0.08, 0.09, 'alum_dark')
                        if primary and (i % 2 == 1) and win_y1 - gb > 2.4:
                            for side in (-0.12, 0.12):
                                m.box(cx + side, gb + 1.05, 0.19, 0.04, 0.82, 0.10, 'gold_trim')
                if primary and inner_w >= 2.2:
                    m.sign_quad(cx, y1f - 1.44, 0.39, min(inner_w - 0.18, 4.1), 0.90, f'shop_{idx % 8}')
                idx += 1
        return idx

    # 1F segments outside the optional ?drinks=1 NW corner recess (always visible)
    next_idx = _emit_1f_segments(outer, brand_offset)

    # 1F retail bays that occupy the ?drinks=1 recess when ?drinks=0 (default):
    # placed in `nw_infill` so `?drinks=0` keeps a 100% seamless storefront while `?drinks=1` clears the full 11.4x7.4m pocket.
    infill_span = line.intersection(recess_clear)
    if corner_clear is not None and not infill_span.is_empty:
        infill_span = infill_span.difference(corner_clear)
    if not infill_span.is_empty:
        prev_infill = m.infill_mode
        m.infill_mode = True
        try:
            _emit_1f_segments(infill_span, next_idx)
        finally:
            m.infill_mode = prev_infill

    # Full-length 2F panoramic commercial showcase band (deep reflective glass + alternating warm/dim bays!)
    m.set_frame(mx, 0.0, mz, nx, nz)
    m.box(0.0, y2f - 0.42, 0.22, full_len + 0.28, 0.44, 0.56, 'alum_dark')
    m.box(0.0, y2f - 0.08, 0.26, full_len + 0.34, 0.12, 0.62, 'alum_silver')
    m.box(0.0, y1f, 0.12, full_len, 0.44, 0.28, 'granite_dark')
    bays2 = max(2, round(full_len / 4.2))
    bw2 = full_len / bays2
    win2_y0 = y1f + 0.42
    win2_y1 = y2f - 0.40
    for i in range(bays2 + 1):
        px = -full_len / 2.0 + i * bw2
        m.box(px, y1f, 0.14, 0.34, y2f - y1f, 0.34, 'alum_dark')
    for i in range(bays2):
        cx = -full_len / 2.0 + (i + 0.5) * bw2
        iw = bw2 - 0.36
        # Alternate warm lit retail bays (~55%) and moody unlit/charcoal display bays (~45%)
        # so 2F never collapses into a flat pale strip at night or beige tiles by day!
        lit_mode = (i + brand_offset) % 5
        if lit_mode in (0, 2, 4):
            imat = 'shop_interior:shop_lit' if (lit_mode != 2) else 'shop_interior_2:shop_lit'
        else:
            imat = 'shop_interior_dim'
        m.box(cx, win2_y0, 0.02, iw, win2_y1 - win2_y0, 0.08, imat)
        m.box(cx, win2_y0, 0.20, iw, win2_y1 - win2_y0, 0.04, 'shop_glass')
        if m.detail:
            m.box(cx, win2_y0, 0.22, 0.07, win2_y1 - win2_y0, 0.08, 'alum_dark')
            m.box(cx, (win2_y0 + win2_y1) * 0.5, 0.22, iw, 0.06, 0.08, 'alum_dark')
    m.clear_frame()


def _build_nw_recessed_entrance(m: WangchengBuilder, nw_poly, fp, y1f):
    """Build recessed NW corner main entrance inside `nw_infill` (hidden automatically when `?drinks=1`)."""
    m.infill_mode = True
    try:
        v0 = fp[0]
        dir_e = (fp[1] - v0) / np.linalg.norm(fp[1] - v0)
        dir_s = (fp[9] - v0) / np.linalg.norm(fp[9] - v0)
        bis = -(dir_e + dir_s)
        bis /= np.linalg.norm(bis)

        c_e = v0 + dir_e * 3.8
        c_s = v0 + dir_s * 3.8
        outer_notch = Polygon([
            v0 - bis * 0.2 + (dir_e - dir_s) * 4.5,
            c_e + bis * 0.15,
            c_e - bis * 1.9,
            c_s - bis * 1.9,
            c_s + bis * 0.15,
            v0 + bis * 2.5,
        ])
        recessed_core = nw_poly.difference(outer_notch)
        if recessed_core.geom_type == 'MultiPolygon':
            recessed_core = max(recessed_core.geoms, key=lambda g: g.area)
        if not recessed_core.is_empty and recessed_core.area > 1.0:
            core_pts = np.asarray(recessed_core.exterior.coords[:-1], dtype=float)
            m.prism(core_pts, 0.0, y1f, 'granite_light', collide=True, footing=True, subdivide=2.8, include_cap=False)

        # Recessed double automatic glass entrance doors & lobby showcase facing NW
        p_left = c_e - bis * 1.75
        p_right = c_s - bis * 1.75
        ent_cx = float((p_left[0] + p_right[0]) / 2.0)
        ent_cz = float((p_left[1] + p_right[1]) / 2.0)
        ent_w = float(np.linalg.norm(p_right - p_left))
        g_ent = m.ground(ent_cx, ent_cz)
        m.set_frame(ent_cx, 0.0, ent_cz, bis[0], bis[1])
        m.box(0.0, g_ent - 0.05, -0.18, ent_w - 0.2, y1f - g_ent, 0.14, 'shop_interior:shop_lit', footing=True)
        m.box(0.0, g_ent - 0.05, 0.04, ent_w - 0.1, y1f - g_ent - 0.4, 0.05, 'shop_glass', collide=True, footing=True)
        m.box(0.0, y1f - 0.95, 0.08, ent_w + 0.1, 0.95, 0.24, 'alum_dark')
        if m.detail:
            for jx in (-ent_w * 0.44, -1.65, 0.0, 1.65, ent_w * 0.44):
                m.box(jx, g_ent - 0.05, 0.08, 0.12, y1f - g_ent - 0.1, 0.14, 'alum_dark', footing=True)
            m.box(0.0, g_ent + 2.65, 0.08, ent_w - 0.1, 0.12, 0.14, 'alum_dark')
            for hx in (-0.18, 0.18, -1.48, 1.48):
                m.box(hx, g_ent + 1.0, 0.09, 0.045, 0.92, 0.12, 'gold_trim')
        # Crisp bevelled granite entrance threshold step seated 4.5 cm proud of plaza paving (no coplanar seam)
        m.box(0.0, g_ent - 0.05, 1.05, ent_w + 1.2, 0.18, 2.10, 'granite_light', collide=True, footing=True)
        m.clear_frame()

        # Two stately round honed-granite entrance columns
        for cx, cz in (v0 + dir_e * 2.5 + dir_s * 0.55, v0 + dir_s * 2.5 + dir_e * 0.55):
            gc = m.ground(cx, cz)
            m.cylinder_y(cx, gc - 0.05, y1f + 0.02, cz, 0.42, 'granite_light', sections=14 if m.detail else 8, collide=True, footing=True)
            m.cylinder_y(cx, gc - 0.05, gc + 0.58, cz, 0.48, 'granite_dark', sections=14 if m.detail else 8, footing=True)
            if m.detail:
                m.cylinder_y(cx, y1f - 0.34, y1f - 0.12, cz, 0.47, 'gold_trim', sections=14)

        # Seamless corner entrance fascia seated cleanly BELOW the unified y1f-0.50 canopy
        # (aligned horizontally with adjacent 1F shop fascias at y1f-1.44..y1f-0.56 -> 100% unobstructed!)
        can_c = v0 + (dir_e + dir_s) * 1.45 + bis * 0.32
        m.set_frame(can_c[0], 0.0, can_c[1], bis[0], bis[1])
        m.box(0.0, y1f - 1.50, 0.45, 7.2, 1.02, 1.25, 'alum_dark')
        m.box(0.0, y1f - 0.50, 0.48, 7.4, 0.48, 1.32, 'alum_dark')
        m.box(0.0, y1f - 0.08, 0.50, 7.5, 0.11, 1.38, 'alum_silver')
        m.sign_quad(0.0, y1f - 1.44, 1.09, 6.4, 0.88, 'entrance_hdr')
        if m.detail:
            for lx in (-2.2, -0.75, 0.75, 2.2):
                m.cylinder_y(lx, y1f - 1.54, y1f - 1.49, 0.30, 0.18, 'soffit_cream:shop_lit', sections=8)
                m.cylinder_y(lx, y1f - 0.05, y1f, -0.65, 0.20, 'soffit_cream:shop_lit', sections=8)
        m.clear_frame()
    finally:
        m.infill_mode = False


def _build_side_back_podium(m: WangchengBuilder, a, b, y1f, y2f):
    mx, mz, length, nx, nz = _facade_frame(a, b)
    if length < 3.0:
        return
    m.set_frame(mx, 0.0, mz, nx, nz)
    m.box(0.0, y1f - 0.24, 0.10, length + 0.1, 0.32, 0.26, 'alum_dark')
    m.box(0.0, y2f - 0.35, 0.12, length + 0.12, 0.38, 0.30, 'alum_dark')
    if m.detail:
        bays = max(1, round(length / 5.5))
        bw = length / bays
        for i in range(bays + 1):
            px = -length / 2.0 + i * bw
            m.box(px, 0.0, 0.08, 0.36, y2f, 0.20, 'stone_warm', footing=True)
        for i in range(bays):
            cx = -length / 2.0 + (i + 0.5) * bw
            iw = bw - 0.65
            if iw > 1.2:
                m.box(cx, y1f + 0.65, 0.06, iw, y2f - y1f - 1.25, 0.08, 'dark_shadow')
                m.box(cx, y1f + 0.65, 0.11, iw, y2f - y1f - 1.25, 0.03, 'shop_glass')
    m.clear_frame()


def _build_guilin_arch_emblem(m: WangchengBuilder, cx, y0, z0, mat):
    """Sculpted curved double-eave Guilin City-Gate Archway emblem (positioned LEFT of 王城商厦)."""
    # Twin slender arch piers + curved semicircular portal arch
    for sx in (-0.98, 0.98):
        m.box(cx + sx, y0, z0, 0.26, 1.55, 0.28, mat)
    # Curved inner arch ring (7 segments forming a smooth Roman/city-gate arch)
    arch_r = 0.78
    arch_cy = y0 + 0.92
    for i in range(7):
        a0 = math.pi * (i / 7.0)
        a1 = math.pi * ((i + 1) / 7.0)
        am = 0.5 * (a0 + a1)
        ax = cx + math.cos(am) * arch_r
        ay = arch_cy + math.sin(am) * arch_r
        m.box(ax, ay - 0.14, z0, 0.36, 0.28, 0.28, mat)
    # Lower flaring traditional city-gate eave with upturned wingtips
    m.box(cx, y0 + 1.66, z0, 2.55, 0.26, 0.28, mat)
    for sx in (-1.34, 1.34):
        m.box(cx + sx, y0 + 1.76, z0, 0.38, 0.24, 0.28, mat)
    # Upper crown eave + delicate finial peak (unmistakably a Guilin archway crest, never '日'!)
    m.box(cx, y0 + 2.12, z0, 1.80, 0.26, 0.28, mat)
    for sx in (-0.96, 0.96):
        m.box(cx + sx, y0 + 2.20, z0, 0.32, 0.22, 0.28, mat)
    m.box(cx, y0 + 2.38, z0, 0.82, 0.24, 0.28, mat)
    m.box(cx, y0 + 2.60, z0, 0.24, 0.22, 0.26, mat)


def build_wangcheng_mall(m: WangchengBuilder):
    way = next((item for item in load_osm('wangcheng_mall') if item['type'] == 'way' and item['id'] == 264901525), None)
    if way is not None:
        fp_world = np.array([ll2xz(v['lat'], v['lon']) for v in way['geometry'][:-1]])
    else:
        gj_path = ROOT / 'pipeline/data/layout/zhengyang.geojson'
        if not gj_path.exists():
            gj_path = ROOT / 'docs/layout/zhengyang.geojson'
        gj = json.loads(gj_path.read_text())
        ring = next(f['geometry']['coordinates'][0] for f in gj['features'] if f.get('id') == 'way/264901525')
        fp_world = np.array([ll2xz(lat, lon) for lon, lat in ring[:-1]])

    origin = np.array(Polygon(fp_world).centroid.coords[0])
    fp = fp_world - origin
    mall_poly = _polygon_xz(fp)

    y1f = 9.4       # 1F ceiling / canopy belt (~4.5 m clear above north street; clears ?drinks=1)
    y2f = 13.2      # 2F podium cornice / SW wing roof deck
    tower_h = 37.1  # Main 9F tower parapet top (world Y = 189.18 m)
    core_h = 39.9   # West-facade protruding glass core tower top (+2.8 m above main roof)

    # 1. Civic Plaza Granite Forecourt Apron along north (解放东路) & NW entrance pocket.
    #    West edge extends 0.45 m past zhengyang.glb's east border, capped by a flush beveled
    #    granite architectural transition border strip (top = ground + 0.115 m, 4.5 cm above zhengyang)
    #    so the joint has ZERO exposed dark terrain seam at night and ZERO Z-fighting by day!
    v0, v1, v9 = fp[0], fp[1], fp[9]
    n_north = np.array([0.23, -0.97])
    zy_south_w = np.array([-608.15, -53.60]) - origin
    zy_mid_w = np.array([-606.15, -66.00]) - origin
    zy_nw_w = np.array([-604.90, -74.00]) - origin
    zy_north_w = np.array([-603.10, -88.20]) - origin
    nw_mid_n_w = np.array([-588.00, -87.20]) - origin
    apron_ring = [
        tuple(v1 + n_north * 8.2),
        tuple(v1),
        tuple(v0),
        tuple(v9),
        tuple(zy_south_w),
        tuple(zy_mid_w),
        tuple(zy_nw_w),
        tuple(zy_north_w),
        tuple(nw_mid_n_w),
    ]
    civic_plaza(m, apron_ring, refine_outer=True)

    # Continuous smoothly-sloped civic granite border ribbon straddling the Zhengyang -> Wangcheng seam
    # (vertex-continuous top at ground + 0.115 m follows ramp slope cleanly with zero stair-step sawtooth!)
    seam_pts = [
        np.array([-607.72, -53.80]) - origin,
        np.array([-605.70, -66.00]) - origin,
        np.array([-604.44, -74.00]) - origin,
        np.array([-603.22, -82.00]) - origin,
        np.array([-602.55, -86.50]) - origin,
    ]
    ribbon_pts = []
    for seg_i, (sa, sb) in enumerate(zip(seam_pts[:-1], seam_pts[1:])):
        steps = max(2, math.ceil(float(np.linalg.norm(sb - sa)) / 2.0))
        for k in range(steps + (1 if seg_i == len(seam_pts) - 2 else 0)):
            ribbon_pts.append(sa + (sb - sa) * (k / steps))
    half_w = 0.48
    left_top, right_top, left_bot, right_bot = [], [], [], []
    for idx, pt in enumerate(ribbon_pts):
        p_prev = ribbon_pts[max(0, idx - 1)]
        p_next = ribbon_pts[min(len(ribbon_pts) - 1, idx + 1)]
        tang = p_next - p_prev
        tang /= max(float(np.linalg.norm(tang)), 1e-6)
        perp = np.array([-tang[1], tang[0]]) * half_w
        pl, pr = pt - perp, pt + perp
        gl, gr = m.ground(pl[0], pl[1]), m.ground(pr[0], pr[1])
        # Match top elevation cleanly across the 0.96 m ribbon width (strictly above zhengyang +0.07 & pave +0.085)
        y_top = max(gl, gr) + 0.115
        left_top.append((float(pl[0]), y_top, float(pl[1])))
        right_top.append((float(pr[0]), y_top, float(pr[1])))
        left_bot.append((float(pl[0]), gl - 0.05, float(pl[1])))
        right_bot.append((float(pr[0]), gr - 0.05, float(pr[1])))
    for i in range(len(ribbon_pts) - 1):
        # Strictly upward top quad (+Y normal for Rapier walkability) + outer skirt quads down to ground - 0.05
        m.quad(right_top[i], right_top[i + 1], left_top[i + 1], left_top[i], 'granite_light', collide=True)
        m.quad(left_bot[i + 1], left_bot[i], left_top[i], left_top[i + 1], 'granite_dark', collide=False)
        m.quad(right_bot[i], right_bot[i + 1], right_top[i + 1], right_top[i], 'granite_dark', collide=False)
    m.quad(left_bot[0], right_bot[0], right_top[0], left_top[0], 'granite_dark', collide=False)
    m.quad(right_bot[-1], left_bot[-1], left_top[-1], right_top[-1], 'granite_dark', collide=False)

    # 2. 1F Main Podium Body + 2F Full-Perimeter Podium + Recessed NW Corner Main Entrance (`nw_infill`)
    recess_clear = Polygon(_DRINKS_CORNERS_WORLD - origin).buffer(0.16, join_style=2)
    lower_poly = mall_poly.difference(recess_clear)
    if lower_poly.geom_type == 'MultiPolygon':
        lower_poly = max(lower_poly.geoms, key=lambda g: g.area)
    lower_pts = np.asarray(lower_poly.exterior.coords[:-1], dtype=float)
    m.prism(lower_pts, 0.0, y1f, 'stone_warm', collide=True, footing=True, subdivide=3.5, include_cap=False)

    m.prism(fp, y1f, y2f, 'granite_light', collide=True, cap_mat='roof_membrane', footing=False)
    nw_poly = mall_poly.intersection(recess_clear)
    m.soffit(nw_poly, y1f, 'soffit_cream')
    _build_nw_recessed_entrance(m, nw_poly, fp, y1f)

    # Clear radius around the recessed diagonal NW entrance notch (for `?drinks=0` infill shopfront segments)
    dir_e_nw = (fp[1] - fp[0]) / np.linalg.norm(fp[1] - fp[0])
    dir_s_nw = (fp[9] - fp[0]) / np.linalg.norm(fp[9] - fp[0])
    nw_corner_clear = Polygon([
        fp[0] - (dir_e_nw + dir_s_nw) * 1.5,
        fp[0] + dir_e_nw * 4.4 - dir_s_nw * 1.5,
        fp[0] + dir_e_nw * 4.4 + dir_s_nw * 4.4,
        fp[0] - dir_e_nw * 1.5 + dir_s_nw * 4.4,
    ])

    # 3. 1F/2F Architectural Facade Articulation (distinct brand_offset per frontage -> zero adjacent repeats!)
    edge_offsets = {0: 0, 9: 2, 8: 1, 7: 4}
    for i in range(len(fp)):
        a, b = fp[i], fp[(i + 1) % len(fp)]
        if i in edge_offsets:
            _build_street_shopfronts(
                m, a, b, y1f, y2f, recess_clear,
                brand_offset=edge_offsets[i],
                primary=True,
                corner_clear=nw_corner_clear if i in (0, 9) else None,
            )
        else:
            _build_side_back_podium(m, a, b, y1f, y2f)

    # Unobstructed Curved NW Parapet Crown Sign ('王 城 · 商 厦  KING'S PLAZA · GUILIN')
    # Seated directly atop the 2F corner roof parapet (y=13.22..15.07 m, completely above 2F glass & in front of 3F setback!)
    dir_e0 = (fp[1] - fp[0]) / np.linalg.norm(fp[1] - fp[0])
    dir_s9 = (fp[9] - fp[0]) / np.linalg.norm(fp[9] - fp[0])
    c_p2_start = fp[0] + dir_s9 * 6.8
    c_p2_end = fp[0] + dir_e0 * 7.8
    c2_segs = 8 if m.detail else 4
    c2_pts = [
        (1.0 - t) ** 2 * c_p2_start + 2.0 * t * (1.0 - t) * fp[0] + t ** 2 * c_p2_end
        for t in np.linspace(0.0, 1.0, c2_segs + 1)
    ]
    rx, ry, rw, rh = SIGN_RECTS['plaza_corner']
    u_l, u_r = (rx + 2.0) / SIGN_W, (rx + rw - 2.0) / SIGN_W
    v_top, v_bot = 1.0 - (ry + 2.0) / SIGN_H, 1.0 - (ry + rh - 2.0) / SIGN_H
    c2_cum = [0.0]
    for i in range(len(c2_pts) - 1):
        c2_cum.append(c2_cum[-1] + float(np.linalg.norm(c2_pts[i + 1] - c2_pts[i])))
    c2_tot = c2_cum[-1]
    # Elevated cleanly to y2f + 1.15 (14.35..16.23 m) so street-level sightlines clear the 2F cornice lip completely!
    s2_y0, s2_h = y2f + 1.15, 1.88
    for i in range(len(c2_pts) - 1):
        a, b = c2_pts[i], c2_pts[i + 1]
        mx, mz, sl, nx, nz = _facade_frame(a, b)
        m.set_frame(mx, 0.0, mz, nx, nz)
        # Solid structural parapet pedestal anchored 14 cm down into 2F roof slab (0 floating vertices!)
        m.box(0.0, y2f - 0.14, -0.02, sl + 0.16, s2_h + 1.34, 0.54, 'alum_dark')
        m.box(0.0, y2f + 0.56, 0.25, sl + 0.18, 0.10, 0.08, 'alum_silver')
        m.box(0.0, s2_y0 + s2_h, 0.02, sl + 0.20, 0.12, 0.62, 'alum_silver')
        u_at_left = u_l + (u_r - u_l) * (1.0 - c2_cum[i + 1] / c2_tot)
        u_at_right = u_l + (u_r - u_l) * (1.0 - c2_cum[i] / c2_tot)
        hw = sl / 2.0
        m.quad(
            (-hw, s2_y0, 0.28), (hw, s2_y0, 0.28), (hw, s2_y0 + s2_h, 0.28), (-hw, s2_y0 + s2_h, 0.28),
            'signs', uvs=[(u_at_left, v_bot), (u_at_right, v_bot), (u_at_right, v_top), (u_at_left, v_top)],
        )
        m.clear_frame()

    # SW 2F Commercial Wing Roof Parapet & Rooftop Terrace Mechanical Detail
    sw_parapet = [fp[6], fp[7], fp[8], fp[9]]
    for i in range(len(sw_parapet) - 1):
        mx, mz, ln, nx, nz = _facade_frame(sw_parapet[i], sw_parapet[i + 1])
        m.set_frame(mx, 0.0, mz, nx, nz)
        m.box(0.0, y2f, -0.20, ln + 0.2, 0.85, 0.42, 'granite_light')
        m.box(0.0, y2f + 0.82, -0.20, ln + 0.3, 0.14, 0.50, 'alum_dark')
        m.clear_frame()
    if m.detail:
        for hx, hz, hw, hd in ((-28.0, 12.0, 5.4, 3.6), (-22.0, 21.0, 6.2, 3.8)):
            m.box(hx, y2f, hz, hw, 1.45, hd, 'alum_silver')
            m.box(hx, y2f + 1.42, hz, hw + 0.16, 0.12, hd + 0.16, 'alum_dark')

    # 4. Upper 3F–9F Main Slate-Blue Curtain Wall Tower (registered to Esri roof + NE OSM corner)
    roof_ll = [
        (110.2941945, 25.2806334),
        (110.2946870, 25.2805347),
        (110.2945793, 25.2801160),
        (110.2940854, 25.2802227),
    ]
    roof = np.array([ll2xz(lat, lon) for lon, lat in roof_ll]) - origin
    roof += fp[1] - roof[1]

    c_nw = roof[0]
    u_to_sw = (roof[3] - c_nw) / np.linalg.norm(roof[3] - c_nw)
    u_to_ne = (roof[1] - c_nw) / np.linalg.norm(roof[1] - c_nw)
    curve_r = 5.2
    arc_start = c_nw + u_to_sw * curve_r
    arc_end = c_nw + u_to_ne * curve_r
    arc_segs = 8 if m.detail else 4
    curve_pts = [
        (1.0 - t) ** 2 * arc_start + 2.0 * t * (1.0 - t) * c_nw + t ** 2 * arc_end
        for t in np.linspace(0.0, 1.0, arc_segs + 1)
    ]
    tower_pts = np.array([*curve_pts, roof[1], roof[2], roof[3]], dtype=float)

    frieze_y0 = 36.0
    m.prism(tower_pts, y2f, frieze_y0, 'curtain_lit', collide=True, cap_mat='roof_membrane', curtain=True, include_cap=False)
    # 9F recessed warm-amber backlit vertical louver frieze (distinct from top golden skyline hairline!)
    m.prism(tower_pts, frieze_y0, tower_h, 'louver_frieze:frieze_lit', collide=True, cap_mat='roof_membrane')

    n_tw = len(tower_pts)
    for i in range(n_tw):
        a = tower_pts[i]
        b = tower_pts[(i + 1) % n_tw]
        mx, mz, seg_len, nx, nz = _facade_frame(a, b)
        m.set_frame(mx, 0.0, mz, nx, nz)
        m.box(0.0, tower_h - 0.10, 0.14, seg_len + 0.18, 0.42, 0.62, 'alum_dark')
        m.box(0.0, tower_h + 0.30, 0.16, seg_len + 0.22, 0.14, 0.68, 'alum_silver')
        # Razor-sharp warm-gold top crown hairline embedded cleanly into cornice front
        m.box(0.0, tower_h + 0.04, 0.42, seg_len + 0.14, 0.10, 0.14, 'gold_trim:crown_lit')
        m.box(0.0, frieze_y0 - 0.12, 0.12, seg_len + 0.14, 0.24, 0.42, 'alum_dark')

        if m.detail:
            for fy in np.arange(y2f + 3.8, frieze_y0 - 0.2, 3.8):
                m.box(0.0, fy - 0.09, 0.09, seg_len + 0.06, 0.18, 0.22, 'alum_dark')
            if i < arc_segs:
                m.box(-seg_len / 2.0, y2f, 0.10, 0.14, frieze_y0 - y2f, 0.22, 'alum_dark')
                if i == arc_segs - 1:
                    m.box(seg_len / 2.0, y2f, 0.10, 0.14, frieze_y0 - y2f, 0.22, 'alum_dark')
            else:
                bays = max(1, round(seg_len / 2.4))
                for k in range(bays):
                    bx = ((k + 0.5) / bays - 0.5) * seg_len
                    m.box(bx, y2f, 0.09, 0.12, frieze_y0 - y2f, 0.20, 'alum_dark')
        m.clear_frame()

    # North 解放东路 upper tower sign mounted cleanly above street tree canopy (y=17.0..18.9 m)
    na, nb = arc_end, roof[1]
    nmx, nmz, _, nnx, nnz = _facade_frame(na, nb)
    m.set_frame(nmx, 0.0, nmz, nnx, nnz)
    m.box(0.0, 17.0, 0.14, 15.0, 1.92, 0.24, 'alum_dark')
    m.sign_quad(0.0, 17.04, 0.28, 14.6, 1.84, 'plaza_north')
    m.clear_frame()

    # 5. Iconic Protruding West-Facade Vertical Glass Core Tower (+2.8 m above main roof -> 39.9 m)
    w_a, w_b = roof[3], roof[0]
    w_dir = (w_b - w_a) / np.linalg.norm(w_b - w_a)
    w_len = float(np.linalg.norm(w_b - w_a))
    _, _, _, wnx, wnz = _facade_frame(w_a, w_b)
    core_c = w_a + w_dir * (w_len * 0.56)
    core_w = 11.4
    core_proj = 1.85
    c_p0 = core_c - w_dir * (core_w / 2.0) - np.array([wnx, wnz]) * 0.4
    c_p1 = core_c + w_dir * (core_w / 2.0) - np.array([wnx, wnz]) * 0.4
    c_p2 = core_c + w_dir * (core_w / 2.0) + np.array([wnx, wnz]) * core_proj
    c_p3 = core_c - w_dir * (core_w / 2.0) + np.array([wnx, wnz]) * core_proj
    m.prism([c_p0, c_p1, c_p2, c_p3], y2f, core_h - 0.9, 'curtain_lit', collide=True, cap_mat='roof_membrane', curtain=True, include_cap=False)
    m.prism([c_p0, c_p1, c_p2, c_p3], core_h - 0.9, core_h, 'louver_frieze:frieze_lit', collide=True, cap_mat='roof_membrane')
    core_front_c = core_c + np.array([wnx, wnz]) * core_proj
    m.set_frame(core_front_c[0], 0.0, core_front_c[1], wnx, wnz)
    m.box(0.0, core_h - 0.12, -core_proj * 0.4, core_w + 0.45, 0.46, core_proj + 0.95, 'alum_dark')
    m.box(0.0, core_h + 0.30, -core_proj * 0.4, core_w + 0.52, 0.16, core_proj + 1.02, 'alum_silver')
    m.box(0.0, core_h + 0.04, 0.62, core_w + 0.36, 0.12, 0.18, 'gold_trim:crown_lit')
    if m.detail:
        for mx_f in np.linspace(-core_w / 2.0, core_w / 2.0, 5):
            m.box(mx_f, y2f, 0.09, 0.16, core_h - y2f, 0.22, 'alum_dark')
        for fy in np.arange(y2f + 3.8, core_h - 1.0, 3.8):
            m.box(0.0, fy - 0.08, 0.08, core_w + 0.08, 0.16, 0.20, 'alum_dark')
    for lx, key in ((-3.5, 'vert_west_1'), (0.0, 'vert_west_2'), (3.5, 'vert_west_3')):
        m.box(lx, 18.2, 0.16, 2.25, 6.0, 0.26, 'alum_dark')
        m.sign_quad(lx, 18.32, 0.31, 2.05, 5.76, key)
    m.clear_frame()

    # 6. Rooftop Mechanical Penthouse & Iconic NW Curved Parapet [Emblem + 「王城商厦」]
    roof_ctr = roof.mean(axis=0)
    _, _, _, rnx, rnz = _facade_frame(roof[0], roof[1])
    m.set_frame(roof_ctr[0], 0.0, roof_ctr[1], rnx, rnz)
    m.box(2.0, tower_h - 0.1, -2.0, 20.0, 3.3, 13.5, 'alum_silver', collide=False)
    m.box(2.0, tower_h + 3.15, -2.0, 20.6, 0.25, 14.1, 'alum_dark')
    if m.detail:
        m.box(-2.0, tower_h + 0.6, 4.78, 12.0, 2.0, 0.16, 'louver_frieze')
        for ux in (-5.5, 0.5, 6.5):
            m.box(ux, tower_h + 3.35, -3.5, 3.2, 1.1, 2.4, 'roof_membrane')
    m.clear_frame()

    # Signature Rooftop Crown Sign centered on NW curved parapet:
    # Sculpted Guilin Archway Emblem on the LEFT (-X_local), crisp high-DPI 3D 「王城商厦」 on the RIGHT (+X_local)!
    nw_mid = curve_pts[len(curve_pts) // 2]
    nw_bis = -(u_to_sw + u_to_ne)
    nw_bis /= np.linalg.norm(nw_bis)
    sign_origin = nw_mid - nw_bis * 0.40
    m.set_frame(sign_origin[0], 0.0, sign_origin[1], nw_bis[0], nw_bis[1])

    sign_w = 15.0
    # Clean minimalist horizontal steel rails + 4 neat roof posts anchored down into roof deck
    m.box(0.0, tower_h + 0.42, -0.18, sign_w, 0.20, 0.26, 'alum_dark')
    m.box(0.0, tower_h + 2.55, -0.22, sign_w - 0.4, 0.14, 0.20, 'alum_dark')
    for px in (-6.6, -2.2, 2.2, 6.6):
        m.box(px, tower_h - 0.25, -0.22, 0.16, 3.05, 0.20, 'alum_dark')

    # Sculpted double-eave Guilin City-Gate Archway Emblem on LEFT (x = -5.85)
    _build_guilin_arch_emblem(m, -5.85, tower_h + 0.58, 0.02, 'red_accent:red_lit')

    # Crisp high-DPI 3D volumetric red 「王城商厦」 characters to the RIGHT of emblem (x = +1.45)
    if m.detail:
        m.volumetric_letters('王城商厦', 1.45, tower_h + 0.58, 0.16, 11.2, 2.68, 0.30, 'red_accent:red_lit')
    else:
        m.box(1.45, tower_h + 0.58, 0.02, 11.2, 2.68, 0.28, 'red_accent:red_lit')

    # Slender brushed-aluminum lightning mast behind sign center
    m.box(0.0, tower_h - 0.1, -1.15, 0.20, 6.6, 0.20, 'alum_silver')
    m.box(0.0, tower_h + 6.4, -1.15, 0.10, 0.42, 0.10, 'red_accent:red_lit')
    m.clear_frame()


def export_wangcheng_mall(out_dir):
    textures = ensure_textures()
    scene = trimesh.Scene()

    mats = {
        'surfaces': trimesh.visual.material.PBRMaterial(
            name='wangcheng_surfaces',
            baseColorTexture=textures['surfaces'],
            roughnessFactor=0.76,
            metallicFactor=0.06,
            doubleSided=True,
        ),
        'curtain_lit': trimesh.visual.material.PBRMaterial(
            name='wangcheng_curtain_lit',
            baseColorTexture=textures['curtain_base'],
            emissiveTexture=textures['curtain_emit'],
            emissiveFactor=[1.0, 0.96, 0.90],
            roughnessFactor=0.22,
            metallicFactor=0.38,
            doubleSided=True,
        ),
        'shop_glass': trimesh.visual.material.PBRMaterial(
            name='wangcheng_shop_glass',
            baseColorFactor=[110, 152, 178, 108],
            emissiveFactor=[0.01, 0.02, 0.03],
            alphaMode='BLEND',
            roughnessFactor=0.06,
            metallicFactor=0.26,
            doubleSided=True,
        ),
        'shop_lit': trimesh.visual.material.PBRMaterial(
            name='wangcheng_shop_lit',
            baseColorTexture=textures['surfaces'],
            emissiveFactor=[0.66, 0.42, 0.16],
            roughnessFactor=0.56,
            metallicFactor=0.02,
            doubleSided=True,
        ),
        'frieze_lit': trimesh.visual.material.PBRMaterial(
            name='wangcheng_frieze_lit',
            baseColorTexture=textures['surfaces'],
            emissiveFactor=[0.54, 0.24, 0.08],
            roughnessFactor=0.46,
            metallicFactor=0.12,
            doubleSided=True,
        ),
        'crown_lit': trimesh.visual.material.PBRMaterial(
            name='wangcheng_crown_lit',
            baseColorTexture=textures['surfaces'],
            emissiveFactor=[1.05, 0.72, 0.28],
            roughnessFactor=0.36,
            metallicFactor=0.14,
            doubleSided=True,
        ),
        'red_lit': trimesh.visual.material.PBRMaterial(
            name='wangcheng_red_lit',
            baseColorTexture=textures['surfaces'],
            emissiveFactor=[1.18, 0.16, 0.12],
            roughnessFactor=0.32,
            metallicFactor=0.08,
            doubleSided=True,
        ),
        'signs': trimesh.visual.material.PBRMaterial(
            name='wangcheng_signs',
            baseColorTexture=textures['signs'],
            roughnessFactor=0.24,
            metallicFactor=0.14,
            doubleSided=True,
        ),
        'pave': trimesh.visual.material.PBRMaterial(
            name='wangcheng_pave',
            baseColorTexture=textures['pave'],
            roughnessFactor=0.94,
            metallicFactor=0.0,
            doubleSided=True,
        ),
    }

    def pack_bucket(parts, material):
        verts = np.concatenate([t for t, _ in parts], axis=0).reshape(-1, 3)
        uvs = np.concatenate([u for _, u in parts], axis=0).reshape(-1, 2)
        faces = np.arange(len(verts), dtype=np.int64).reshape(-1, 3)
        mesh = trimesh.Trimesh(vertices=verts, faces=faces, process=False)
        mesh.visual = trimesh.visual.TextureVisuals(uv=uvs, material=material)
        return mesh

    def pack_solid(tri_list):
        verts = np.concatenate(tri_list, axis=0).reshape(-1, 3)
        faces = np.arange(len(verts), dtype=np.int64).reshape(-1, 3)
        return trimesh.Trimesh(vertices=verts, faces=faces, process=False)

    for lod in (0, 1):
        builder = WangchengBuilder(detail=(lod == 0))
        build_wangcheng_mall(builder)
        layer = f'lod{lod}'
        scene.graph.update(frame_to=layer)

        for key, parts in builder.buckets.items():
            if not parts:
                continue
            scene.add_geometry(pack_bucket(parts, mats[key]), node_name=f'{layer}_{key}', parent_node_name=layer)

        infill_parent = f'{layer}_nw_infill'
        if any(builder.infill_buckets.values()):
            scene.graph.update(frame_from=layer, frame_to=infill_parent)
            for key, parts in builder.infill_buckets.items():
                if not parts:
                    continue
                scene.add_geometry(
                    pack_bucket(parts, mats[key]),
                    node_name=f'{layer}_nw_infill_{key}',
                    parent_node_name=infill_parent,
                )

        if lod == 0:
            if builder.solid:
                scene.add_geometry(pack_solid(builder.solid), node_name='collision_surface')
            if builder.infill_solid:
                scene.add_geometry(pack_solid(builder.infill_solid), node_name='collision_nw_infill')

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    scene.export(out_path / 'wangcheng_mall.glb')


if __name__ == '__main__':
    export_wangcheng_mall(sys.argv[1])
