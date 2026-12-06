"""Authoritative procedural low-poly generator for Guilin street & waterfront trees (M2.6-26 / IDOK-71).

Generates `pipeline/tree-specs.json` consumed by `web/src/look/trees.ts` and provides
`emit_landmark_tree()` so street landmarks (`yiwu_street`, `xinyi_arcade`, `ronghu`) share
the exact same botanical crowns, trunks, roots, and seasonal palettes.

Slot order (preserving 0..5 compatibility with `.trees` 12-byte records and `physics.ts` kind!==5):
  0: camphor      — 香樟 (Cinnamomum camphora)
  1: banyan       — 小叶榕/高山榕 (Ficus microcarpa)
  2: osmanthus    — 桂花 (Osmanthus fragrans, 市树)
  3: palm         — 蒲葵/大王椰 (Livistona chinensis / Roystonea regia)
  4: conifer      — 水杉 (Metasequoia glyptostroboides)
  5: shrub        — 山石灌丛 (Karst scrub, trunkless collider-exempt slot 5)
  6: virens       — 黄葛榕/大叶榕 (Ficus virens)
  7: bischofia    — 秋枫/复羽叶栾树 (Bischofia javanica / Koelreuteria bipinnata)
  8: elaeocarpus  — 杜英 (Elaeocarpus decipiens)
  9: ginkgo       — 银杏 (Ginkgo biloba)
 10: willow       — 垂柳 (Salix babylonica)
 11: pagoda       — 槐树/国槐 (Styphnolobium japonicum, 院落与老城街道)
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import numpy as np

OUT_JSON = Path(__file__).with_name('tree-specs.json')

# Palette anchored to docs/reference.md deep lush subtropical greens + species botanical accents
PALETTE = {
    'camphor':          {'c': 0x35642F, 'lit': 0x729B42, 'dark': 0x19331D},
    'camphorTrunk':     0x4A3F34,
    'banyan':           {'c': 0x325C26, 'lit': 0x5B8638, 'dark': 0x1D391A},
    'banyanTrunk':      0x968E84,
    'banyanRoot':       0x82786B,
    'osmanthus':        {'c': 0x284A24, 'lit': 0x4E7234, 'dark': 0x183019},
    'osmanthusTrunk':   0x7D756B,
    'osmanthusTwig':    0xA6A094,
    'osmanthusBloom':   {'c': 0xE2B426, 'lit': 0xF2CF54, 'dark': 0xB88618},
    'palm':             {'c': 0x4E7B34, 'lit': 0x7BA04B, 'dark': 0x294823},
    'palmTrunk':        0x9E988C,
    'palmCrownshaft':   {'c': 0x4B8736, 'lit': 0x6CA848, 'dark': 0x2C5922},
    'conifer':          {'c': 0x2D4B26, 'lit': 0x547036, 'dark': 0x1B311C},
    'coniferTrunk':     0x7A4E36,
    'shrub':            {'c': 0x355E2E, 'lit': 0x5A843D, 'dark': 0x19321E},
    'virens':           {'c': 0x48803B, 'lit': 0x80B44B, 'dark': 0x234725},
    'virensTrunk':      0x685F54,
    'bischofia':        {'c': 0x37642F, 'lit': 0x689040, 'dark': 0x1B351F},
    'bischofiaPod':     {'c': 0xBE7D63, 'lit': 0xDC9E7E, 'dark': 0x7D4B3B},
    'bischofiaTrunk':   0x463C33,
    'elaeocarpus':      {'c': 0x2D5B2C, 'lit': 0x55803B, 'dark': 0x17311C},
    'elaeocarpusRed':   {'c': 0xAE3A2A, 'lit': 0xD4573B, 'dark': 0x6D2018},
    'elaeocarpusTrunk': 0x52483E,
    'ginkgo':           {'c': 0xA4AF38, 'lit': 0xDEC547, 'dark': 0x637226},
    'ginkgoTrunk':      0x665D52,
    'willow':           {'c': 0x638E3C, 'lit': 0x94BA54, 'dark': 0x355626},
    'willowTrunk':      0x4E4438,
    'pagoda':           {'c': 0x547A36, 'lit': 0x8EA854, 'dark': 0x2E4822},
    'pagodaTrunk':      0x6C665E,
    'pagodaShoot':      0x5A7F38,
    'pagodaPanicle':    {'c': 0xE8E0B2, 'lit': 0xF3ECCA, 'dark': 0xB4BC7E},
}


def hex_rgb(h: int) -> tuple[float, float, float]:
    return (((h >> 16) & 255) / 255.0, ((h >> 8) & 255) / 255.0, (h & 255) / 255.0)


def _scale_hex(h: int, f: float) -> int:
    r = min(255, max(0, round(((h >> 16) & 255) * f)))
    g = min(255, max(0, round(((h >> 8) & 255) * f)))
    b = min(255, max(0, round((h & 255) * f)))
    return (r << 16) | (g << 8) | b


def wood(key: str) -> dict:
    base = PALETTE[key]
    return {'c': base, 'lit': _scale_hex(base, 1.24), 'dark': _scale_hex(base, 0.66)}


def leaf(key: str) -> dict:
    return dict(PALETTE[key])


def build_species_specs() -> list[dict]:
    # -------------------------------------------------------------------------
    # 0. camphor — 香樟 (Cinnamomum camphora)
    # Wide rounded dome (W=11.6m >= crown H=9.6m), crown starts 2.6-3.0m;
    # trunk D=0.72m at base (>=0.05*12.2m), leans ~5.5 deg; 4 thick limbs at 38-48 deg
    # terminating strictly inside 8 overlapping irregular icosphere blobs.
    # -------------------------------------------------------------------------
    cam_leaf = leaf('camphor')
    cam_wood = wood('camphorTrunk')
    camphor = {
        'id': 0, 'name': 'camphor', 'zh': '香樟', 'latin': 'Cinnamomum camphora',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.05, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [1.08, 0.95, 1.06], 'lean': -0.06, 'tint': [0.96, 1.02, 0.95]},
            {'scale': [0.95, 1.06, 0.96], 'lean': 0.07, 'tint': [1.04, 1.02, 0.92]},
        ],
        'near': [
            # Flared base D=0.74m (r=0.37), strong taper, slight 5.5 deg curve (+0.28m at y=3.0m)
            {'op': 'tube', **cam_wood, 'tile': [2, 0], 'sides': 7, 'pts': [
                [0.0, -1.5, 0.0, 0.42], [0.0, 0.0, 0.0, 0.37], [0.08, 1.3, 0.02, 0.30],
                [0.20, 2.6, 0.05, 0.25], [0.34, 5.2, 0.08, 0.14],
            ]},
            # 4 stout primary limbs (38-48 deg from vertical), tips deep inside outer canopy
            {'op': 'tube', **cam_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.18, 2.5, 0.04, 0.20], [1.45, 4.0, 0.55, 0.14], [2.75, 5.4, 1.05, 0.09]]},
            {'op': 'tube', **cam_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.16, 2.4, 0.04, 0.19], [-1.35, 3.9, 0.70, 0.14], [-2.55, 5.3, 1.35, 0.09]]},
            {'op': 'tube', **cam_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.19, 2.6, 0.02, 0.18], [0.55, 4.2, -1.45, 0.13], [1.10, 5.6, -2.65, 0.08]]},
            {'op': 'tube', **cam_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.24, 3.1, 0.05, 0.16], [-1.05, 4.8, -1.15, 0.12], [-2.05, 6.3, -2.15, 0.08]]},
            # Soft layered alpha-cutout broadleaf foliage canopy (unified with rebuilt Guilin hero trees!)
            {'op': 'canopy', **cam_leaf, 'tile': [2, 3], 'cardsPerLobe': 10, 'cardSize': 2.55, 'coreScale': 0.0, 'seed': 11, 'lobes': [
                [2.65, 5.5, 1.0, 3.15, 2.15, 2.95],
                [-2.45, 5.4, 1.25, 3.05, 2.10, 2.90],
                [1.05, 5.7, -2.55, 2.95, 2.10, 3.05],
                [-1.95, 6.4, -2.0, 2.80, 2.00, 2.80],
                [0.2, 5.1, 2.35, 2.90, 2.00, 2.75],
                [0.25, 7.5, 0.1, 3.65, 2.50, 3.50],
                [1.4, 8.6, -0.6, 3.20, 2.25, 3.10],
                [-0.6, 9.6, 0.2, 3.00, 2.15, 2.90],
            ]},
        ],
        'mid': [
            {'op': 'tube', **cam_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.37], [0.22, 5.6, 0.04, 0.16]]},
            {'op': 'canopy', **cam_leaf, 'tile': [2, 3], 'cardsPerLobe': 6, 'cardSize': 3.35, 'coreScale': 0.0, 'seed': 11, 'lobes': [
                [2.2, 5.6, 0.7, 3.2, 2.2, 3.1],
                [-2.1, 5.7, -0.6, 3.2, 2.2, 3.1],
                [0.2, 5.9, 2.1, 3.1, 2.1, 3.1],
                [0.2, 6.2, -2.0, 3.1, 2.1, 3.1],
                [0.1, 8.6, 0.1, 3.6, 2.4, 3.5],
            ]},
        ],
        'far': [
            {'op': 'tube', **cam_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.36], [0.2, 5.8, 0.0, 0.16]]},
            {'op': 'blob', **cam_leaf, 'r': [5.2, 3.3, 5.0], 'p': [0.2, 6.4, 0.0], 'yaw': 0.5, 'seed': 11, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'blob', **cam_leaf, 'r': [4.1, 2.8, 4.0], 'p': [-0.3, 8.8, 0.2], 'yaw': 1.9, 'seed': 79, 'subdiv': 0, 'jitter': 0.13},
        ],
    }

    # -------------------------------------------------------------------------
    # 1. banyan — 小叶榕/古榕 (Ficus microcarpa; IDOK-1038 Round-4 Botanical Rebuild)
    # ZERO exposed proxy spheres (coreScale=0.0)! Low muscular braided trunk (~22% height, CROWN_BRANCH_POINT=1.32)
    # with 6 dramatic 2.0x flaring concave buttress fins + 6 twisted grounded prop-root cords descending from
    # lower bough crotch straight into ground (strictly inside outer_r <= 0.69m street-verge budget!), 7 silky
    # S-curved horizontal boughs (`smooth: True`), 14 outer clustered aerial curtains + 6 thick 3D root bundles,
    # and 16 tightly overlapped low-slung wide umbrella lobes (W ~15.2m) + underside crotch foliage!
    # -------------------------------------------------------------------------
    ban_leaf = leaf('banyan')
    ban_wood = wood('banyanTrunk')
    ban_root = wood('banyanRoot')
    banyan = {
        'id': 1, 'name': 'banyan', 'zh': '小叶榕', 'latin': 'Ficus microcarpa',
        'variants': [
            # v0: Classic Majestic Wide-Umbrella Ancient Banyan
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.015, 'bend': 0.03, 'spread': 1.00, 'bloom': 1.0, 'tint': [1.00, 1.00, 1.00]},
            # v1: Patriarch Ultra-Wide Broad Riverside Banyan
            {'scale': [1.07, 0.94, 1.06], 'lean': -0.025, 'bend': 0.06, 'spread': 1.08, 'bloom': 1.0, 'tint': [0.96, 1.01, 0.96]},
            # v2: Picturesque Leaning Waterfront Ancient Banyan
            {'scale': [1.05, 0.97, 0.98], 'lean': 0.058, 'bend': 0.09, 'spread': 1.04, 'bloom': 0.95, 'tint': [0.98, 1.02, 0.97]},
            # v3: Vigorous Full Lush Mid-Age Banyan
            {'scale': [0.96, 1.03, 0.97], 'lean': -0.018, 'bend': -0.04, 'spread': 0.96, 'bloom': 0.80, 'tint': [1.04, 1.03, 0.96]},
        ],
        'near': [
            # Muscular sinuous fluted trunk tapering seamlessly UP into central upper canopy (ZERO exposed flat crotch stump!)
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 10, 'smooth': True, 'flute': [7, 0.16, 0.72], 'pts': [
                [0.0, -1.5, 0.0, 0.44], [0.0, 0.0, 0.0, 0.39], [0.06, 0.65, 0.03, 0.34],
                [0.09, 1.35, 0.04, 0.33], [0.02, 2.25, -0.02, 0.27], [-0.10, 4.15, 0.08, 0.15], [0.12, 6.25, -0.05, 0.05],
            ]},
            # 6 dramatic 2.0x sculptural concave buttress root fins gripping the earth (outer_r = 0.68m <= 0.70m!)
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.46, 0.46], 'pts': [
                [0.51, -1.2, 0.09, 0.115], [0.50, 0.0, 0.09, 0.115], [0.32, 0.55, 0.06, 0.10], [0.16, 1.30, 0.03, 0.085], [0.08, 2.05, 0.02, 0.068],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.46, 0.46], 'pts': [
                [-0.49, -1.2, 0.16, 0.115], [-0.48, 0.0, 0.15, 0.115], [-0.31, 0.55, 0.10, 0.10], [-0.15, 1.30, 0.05, 0.085], [-0.07, 2.05, 0.03, 0.068],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.46, 0.46], 'pts': [
                [0.10, -1.2, -0.50, 0.115], [0.09, 0.0, -0.49, 0.115], [0.06, 0.55, -0.31, 0.10], [0.03, 1.30, -0.15, 0.085], [0.02, 2.05, -0.08, 0.068],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.44, 0.46], 'pts': [
                [-0.32, -1.2, -0.41, 0.112], [-0.31, 0.0, -0.40, 0.112], [-0.20, 0.55, -0.25, 0.098], [-0.10, 1.25, -0.13, 0.082], [-0.05, 1.98, -0.07, 0.065],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.44, 0.46], 'pts': [
                [0.28, -1.2, 0.44, 0.112], [0.27, 0.0, 0.43, 0.112], [0.18, 0.55, 0.27, 0.098], [0.09, 1.25, 0.14, 0.082], [0.04, 1.98, 0.07, 0.065],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'fin': [1.42, 0.46], 'pts': [
                [-0.14, -1.2, 0.49, 0.112], [-0.13, 0.0, 0.48, 0.112], [-0.09, 0.52, 0.30, 0.098], [-0.05, 1.22, 0.15, 0.082], [-0.02, 1.95, 0.07, 0.065],
            ]},
            # 6 twisted descending GROUNDED prop-root cords wrapping waist from bough crotch straight into ground (r<=0.67m!)
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.54, -1.0, 0.24, 0.072], [0.52, 0.1, 0.22, 0.068], [0.44, 1.05, 0.34, 0.060], [0.56, 2.05, 0.20, 0.056], [0.92, 2.75, 0.34, 0.052],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [-0.52, -1.0, -0.28, 0.072], [-0.50, 0.1, -0.26, 0.068], [-0.42, 1.05, -0.36, 0.060], [-0.55, 2.05, -0.22, 0.056], [-0.90, 2.70, -0.26, 0.052],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [-0.28, -1.0, 0.52, 0.068], [-0.26, 0.1, 0.50, 0.064], [-0.36, 1.05, 0.42, 0.056], [-0.30, 2.05, 0.56, 0.052], [-0.55, 2.85, 0.96, 0.048],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.32, -1.0, -0.50, 0.068], [0.30, 0.1, -0.48, 0.064], [0.40, 1.05, -0.38, 0.056], [0.36, 2.05, -0.54, 0.052], [0.65, 2.85, -0.94, 0.048],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.44, -1.0, -0.34, 0.062], [0.42, 0.1, -0.32, 0.058], [0.50, 1.15, -0.18, 0.050], [0.62, 2.20, -0.42, 0.048], [1.05, 3.00, -0.68, 0.044],
            ]},
            {'op': 'tube', **ban_root, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [-0.44, -1.0, 0.36, 0.062], [-0.42, 0.1, 0.34, 0.058], [-0.50, 1.15, 0.20, 0.050], [-0.62, 2.20, 0.44, 0.048], [-1.02, 3.00, 0.72, 0.044],
            ]},
            # 6 silky S-curved low-slung gnarled horizontal boughs arching from trunk centerline (ZERO straight V-cones!)
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'pts': [
                [0.05, 1.70, 0.02, 0.26], [0.95, 2.35, 0.42, 0.22], [2.35, 2.80, 0.62, 0.17], [3.85, 3.35, 1.18, 0.11], [4.95, 4.05, 1.35, 0.045],
            ]},
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 6, 'smooth': True, 'pts': [
                [0.02, 1.68, -0.01, 0.26], [-0.95, 2.30, -0.25, 0.22], [-2.30, 2.75, -0.88, 0.17], [-3.75, 3.25, -1.12, 0.11], [-4.85, 3.95, -1.50, 0.045],
            ]},
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.04, 1.78, 0.02, 0.24], [-0.45, 2.55, 1.15, 0.19], [-0.88, 3.05, 2.65, 0.135], [-1.45, 3.80, 4.05, 0.048],
            ]},
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.04, 1.78, -0.02, 0.24], [0.62, 2.55, -1.10, 0.19], [1.15, 3.10, -2.60, 0.135], [1.75, 3.90, -3.95, 0.048],
            ]},
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.04, 1.98, 0.01, 0.22], [1.25, 2.85, -0.85, 0.16], [2.65, 3.60, -2.05, 0.105], [3.75, 4.35, -2.55, 0.045],
            ]},
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.02, 2.02, 0.00, 0.22], [-1.18, 2.90, 0.95, 0.16], [-2.55, 3.65, 2.15, 0.105], [-3.65, 4.40, 2.65, 0.045],
            ]},
            # Tier-A Aerial Roots: 6 thick 3D descending root cords (tips >=4.08m after +1.32m lift!)
            {'op': 'bundles', **ban_root, 'tile': [0, 0], 'clusters': [
                {'p': [2.65, 4.95, 0.72],  'spread': 0.34, 'lengths': [1.65, 2.15, 1.85, 2.18], 'r': 0.072},
                {'p': [-2.55, 4.90, -0.88], 'spread': 0.34, 'lengths': [2.12, 1.60, 2.08, 1.80], 'r': 0.072},
                {'p': [-0.95, 5.00, 2.65], 'spread': 0.32, 'lengths': [1.75, 2.20, 1.55, 1.98], 'r': 0.066},
                {'p': [1.20, 5.05, -2.60], 'spread': 0.32, 'lengths': [2.15, 1.70, 2.24, 1.65], 'r': 0.066},
                {'p': [3.95, 5.15, 1.25],  'spread': 0.30, 'lengths': [2.05, 2.32, 1.75], 'r': 0.060},
                {'p': [-3.85, 5.10, -1.20], 'spread': 0.30, 'lengths': [2.28, 1.95, 1.70], 'r': 0.060},
            ]},
            # Tier-B Aerial Roots: 14 outer clustered hanging fibrous aerial-root curtains (bot >= 4.06m after +1.32m lift!)
            {'op': 'curtain', **ban_root, 'tile': [0, 3], 'items': [
                [1.95, 5.05, 0.58, 1.60, 2.30], [3.25, 5.20, 0.92, 1.70, 2.45], [4.45, 5.30, 1.35, 1.55, 2.52],
                [-1.90, 5.00, -0.72, 1.60, 2.26], [-3.20, 5.15, -1.08, 1.70, 2.40], [-4.35, 5.25, -1.45, 1.55, 2.48],
                [-0.80, 5.10, 2.25, 1.55, 2.34], [-1.45, 5.25, 3.45, 1.50, 2.46],
                [1.00, 5.15, -2.20, 1.55, 2.38], [1.70, 5.30, -3.35, 1.50, 2.50],
                [2.45, 5.25, -1.85, 1.52, 2.46], [-2.40, 5.20, 1.90, 1.52, 2.42],
                [1.15, 5.05, 1.95, 1.48, 2.30], [-1.25, 5.05, -2.00, 1.48, 2.30],
            ]},
            # ZERO bald spheres, ZERO floating sky cards (`shell <= 0.76`)! Broad flat-topped ancient umbrella dome!
            {'op': 'canopy', **ban_leaf, 'tile': [0, 1], 'cardsPerLobe': 15, 'cardSize': 2.25, 'coreScale': 0.0, 'seed': 17, 'lobes': [
                [4.65, 4.55, 1.35, 3.05, 2.15, 2.95],
                [-4.55, 4.45, -1.45, 3.05, 2.15, 2.95],
                [-1.45, 4.60, 4.35, 2.95, 2.15, 3.05],
                [1.65, 4.65, -4.25, 2.95, 2.15, 3.05],
                [3.45, 4.80, -2.85, 2.90, 2.15, 2.85],
                [-3.35, 4.75, 2.90, 2.90, 2.15, 2.85],
                [2.35, 4.90, 3.55, 2.80, 2.10, 2.80],
                [-2.45, 4.85, -3.50, 2.80, 2.10, 2.80],
                [1.20, 4.85, 0.35, 2.55, 1.75, 2.45],
                [-1.15, 4.80, -0.45, 2.55, 1.75, 2.45],
                # Broad wide flat-topped upper umbrella shoulders (ZERO peaked tent apex!)
                [3.15, 7.05, 0.90, 3.40, 2.35, 3.25],
                [-3.10, 7.00, -0.95, 3.40, 2.35, 3.25],
                [-0.85, 7.15, 2.95, 3.30, 2.30, 3.30],
                [0.95, 7.20, -2.90, 3.30, 2.30, 3.30],
                [-2.05, 8.95, -0.55, 3.70, 2.45, 3.50],
                [2.10, 9.05, 0.60, 3.65, 2.45, 3.45],
            ]},
        ],
        'mid': [
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 6, 'pts': [[0.0, -1.5, 0.0, 0.52], [0.04, 1.5, 0.0, 0.40], [0.05, 5.0, 0.0, 0.24]]},
            {'op': 'curtain', **ban_root, 'tile': [0, 3], 'items': [
                [2.6, 5.15, 0.75, 1.8, 2.35], [-2.6, 5.10, -0.85, 1.8, 2.35], [-0.4, 5.20, 2.5, 1.6, 2.35],
            ]},
            {'op': 'canopy', **ban_leaf, 'tile': [0, 1], 'cardsPerLobe': 9, 'cardSize': 3.45, 'coreScale': 0.0, 'seed': 17, 'lobes': [
                [3.6, 4.9, 0.9, 3.8, 2.2, 3.7],
                [-3.5, 4.8, -1.0, 3.8, 2.2, 3.7],
                [0.1, 5.1, 3.0, 3.7, 2.2, 3.7],
                [0.2, 5.2, -3.0, 3.7, 2.2, 3.7],
                [0.1, 7.6, 0.0, 4.6, 2.6, 4.4],
            ]},
        ],
        'far': [
            {'op': 'tube', **ban_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.0, -1.2, 0.0, 0.52], [0.05, 5.0, 0.0, 0.26]]},
            {'op': 'blob', **ban_leaf, 'r': [7.4, 3.0, 7.0], 'p': [0.0, 5.6, 0.0], 'yaw': 0.4, 'seed': 17, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **ban_leaf, 'r': [5.3, 2.6, 5.1], 'p': [0.2, 8.0, 0.0], 'yaw': 1.8, 'seed': 97, 'subdiv': 0, 'jitter': 0.14},
        ],
    }

    # -------------------------------------------------------------------------
    # 2. osmanthus — 桂花 (Osmanthus fragrans, 市树; IDOK-1038 Round-4 Botanical Rebuild)
    # ZERO exposed bowling-ball cores (`coreScale: 0.0`)! Sturdy flared gnarled low-forking twin/vase
    # trunk (baseD=0.58m, `smooth: True` curved stems + crusty lichen bark + 10 silvery inner twigs),
    # crowned by a plump wide broad-globular dome (W ~7.1m, 12 dense tightly-packed rounded lobes)!
    # -------------------------------------------------------------------------
    osm_leaf = leaf('osmanthus')
    osm_wood = wood('osmanthusTrunk')
    osm_twig = wood('osmanthusTwig')
    osmanthus = {
        'id': 2, 'name': 'osmanthus', 'zh': '桂花', 'latin': 'Osmanthus fragrans',
        'variants': [
            # v0: JinGui 金桂 (plump broad globular dome, warm honey-gold pinpoint blossoms)
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.012, 'bend': 0.02, 'spread': 1.00, 'bloom': 1.0, 'tint': [1.00, 1.00, 1.00]},
            # v1: DanGui 丹桂 (broad lush umbrella crown, understated warm terracotta-amber specks)
            {'scale': [1.08, 0.94, 1.07], 'lean': -0.02, 'bend': 0.04, 'spread': 1.06, 'bloom': 1.0, 'tint': [1.01, 1.00, 0.97]},
            # v2: YinGui 银桂 (full rounded broad-ovoid park osmanthus, crisp pinpoint ivory specks)
            {'scale': [1.03, 1.02, 0.98], 'lean': 0.030, 'bend': -0.04, 'spread': 1.02, 'bloom': 0.95, 'tint': [0.99, 1.01, 1.00]},
            # v3: Evergreen Lush Osmanthus (deep waxy dark-holly opposite foliage)
            {'scale': [0.97, 0.98, 1.04], 'lean': -0.025, 'bend': 0.04, 'spread': 0.98, 'bloom': 0.0, 'tint': [0.98, 1.03, 0.98]},
        ],
        'near': [
            # Gnarled gently-curved flared trunk tapering seamlessly UP into central leader (ZERO flat step/cutoff!)
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 9, 'smooth': True, 'flute': [5, 0.09, 0.45], 'pts': [
                [0.0, -1.5, 0.0, 0.35], [0.0, 0.0, 0.0, 0.30], [0.12, 0.55, 0.05, 0.245],
                [0.02, 1.18, -0.02, 0.18], [0.22, 2.25, -0.10, 0.105], [-0.06, 3.65, 0.06, 0.032],
            ]},
            # 4 low gnarled root collar flares hugging ground (sturdy ancient Osmanthus base!)
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 5, 'smooth': True, 'fin': [1.32, 0.56], 'pts': [[0.30, -0.9, 0.08, 0.09], [0.28, 0.0, 0.08, 0.09], [0.14, 0.62, 0.04, 0.058]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 5, 'smooth': True, 'fin': [1.32, 0.56], 'pts': [[-0.27, -0.9, 0.15, 0.09], [-0.25, 0.0, 0.14, 0.09], [-0.11, 0.62, 0.06, 0.058]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 5, 'smooth': True, 'fin': [1.32, 0.56], 'pts': [[-0.02, -0.9, -0.30, 0.09], [-0.02, 0.0, -0.28, 0.09], [-0.01, 0.62, -0.12, 0.058]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 5, 'smooth': True, 'fin': [1.30, 0.56], 'pts': [[0.14, -0.9, 0.26, 0.085], [0.13, 0.0, 0.24, 0.085], [0.07, 0.58, 0.11, 0.054]]},
            # 4 silky curved low-forking stems arching smoothly from trunk centerline, tapering to 0.022m inside foliage!
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 6, 'smooth': True, 'pts': [[0.03, 1.02, -0.01, 0.145], [0.52, 1.65, 0.34, 0.105], [1.18, 2.42, 0.62, 0.064], [1.72, 3.25, 0.88, 0.022]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 6, 'smooth': True, 'pts': [[0.01, 1.00, 0.00, 0.145], [-0.52, 1.60, 0.30, 0.105], [-1.14, 2.38, 0.72, 0.064], [-1.68, 3.20, 0.92, 0.022]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 6, 'smooth': True, 'pts': [[0.02, 1.06, -0.02, 0.138], [0.30, 1.72, -0.56, 0.098], [0.52, 2.52, -1.16, 0.060], [0.72, 3.35, -1.52, 0.022]]},
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 6, 'smooth': True, 'pts': [[0.01, 1.10, -0.01, 0.135], [-0.46, 1.78, -0.46, 0.094], [-1.02, 2.56, -0.96, 0.058], [-1.42, 3.38, -1.28, 0.020]]},
            # 8 tapered fine inner twigs buried strictly INSIDE canopy foliage (ZERO mid-air blunt stubs!)
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[0.75, 1.98, 0.45, 0.042], [1.28, 2.55, 0.05, 0.024], [1.62, 2.95, -0.22, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[-0.72, 1.94, 0.48, 0.042], [-1.25, 2.52, 0.02, 0.024], [-1.58, 2.92, -0.24, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[0.38, 2.10, -0.84, 0.040], [0.85, 2.68, -1.08, 0.022], [1.22, 3.12, -1.24, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[-0.70, 2.15, -0.68, 0.040], [-0.48, 2.68, 0.45, 0.022], [-0.25, 3.15, 1.18, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[0.18, 2.40, -0.08, 0.038], [0.75, 3.05, 0.45, 0.020], [1.18, 3.55, 0.82, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[0.12, 2.52, -0.05, 0.038], [-0.68, 3.12, 0.35, 0.020], [-1.15, 3.60, 0.62, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[0.92, 2.32, 0.52, 0.036], [1.35, 2.82, 0.48, 0.018], [1.72, 3.25, 0.42, 0.010]]},
            {'op': 'tube', **osm_twig, 'tile': [2, 0], 'sides': 4, 'smooth': True, 'pts': [[-0.88, 2.28, 0.56, 0.036], [-1.32, 2.80, 0.48, 0.018], [-1.68, 3.22, 0.40, 0.010]]},
            # ZERO floating cards, ZERO bald spheres! Cohesive plump broad globular dome (W ~7.1m, 20 tight cards/lobe!)
            {'op': 'canopy', **osm_leaf, 'tile': [0, 2], 'cardsPerLobe': 20, 'cardSize': 1.38, 'coreScale': 0.0, 'seed': 29, 'lobes': [
                [1.68, 2.88, 0.84, 1.62, 1.28, 1.58],
                [-1.66, 2.86, 0.86, 1.62, 1.28, 1.58],
                [0.46, 2.90, -1.68, 1.62, 1.28, 1.62],
                [-1.34, 2.94, -1.34, 1.58, 1.26, 1.58],
                [1.32, 2.96, -1.30, 1.58, 1.26, 1.58],
                [0.08, 2.92, 1.70, 1.60, 1.28, 1.60],
                [1.24, 4.22, 0.60, 1.85, 1.44, 1.80],
                [-1.20, 4.20, -0.56, 1.85, 1.44, 1.80],
                [-0.54, 4.25, 1.22, 1.82, 1.42, 1.82],
                [0.56, 4.28, -1.20, 1.82, 1.42, 1.82],
                [-0.58, 5.20, 0.22, 1.85, 1.22, 1.78],
                [0.60, 5.26, -0.20, 1.82, 1.22, 1.76],
            ]},
        ],
        'mid': [
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.28], [0.02, 3.2, 0.0, 0.09]]},
            {'op': 'canopy', **osm_leaf, 'tile': [0, 2], 'cardsPerLobe': 10, 'cardSize': 2.25, 'coreScale': 0.0, 'seed': 29, 'lobes': [
                [1.15, 2.95, 0.58, 2.05, 1.48, 2.00],
                [-1.15, 2.95, -0.58, 2.05, 1.48, 2.00],
                [0.0, 4.35, 0.0, 2.55, 1.65, 2.50],
                [0.0, 5.30, 0.0, 1.85, 1.20, 1.80],
            ]},
        ],
        'far': [
            {'op': 'tube', **osm_wood, 'tile': [2, 0], 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.27], [0.0, 3.2, 0.0, 0.09]]},
            {'op': 'blob', **osm_leaf, 'r': [3.35, 2.05, 3.25], 'p': [0.0, 3.4, 0.0], 'yaw': 0.6, 'seed': 13, 'subdiv': 0, 'jitter': 0.12},
            {'op': 'blob', **osm_leaf, 'r': [2.55, 1.55, 2.45], 'p': [0.0, 5.0, 0.0], 'yaw': 1.9, 'seed': 71, 'subdiv': 0, 'jitter': 0.12},
        ],
    }

    # -------------------------------------------------------------------------
    # 3. palm — 蒲葵/大王椰 (Livistona chinensis / Roystonea regia)
    # Smooth pale-grey columnar stem (D=0.64m at base, slight mid swell) clearly separated
    # from vivid green 1.7m crownshaft; rounded spherical-fan head with drooping leaflet tips.
    # -------------------------------------------------------------------------
    palm_leaf = leaf('palm')
    palm_wood = wood('palmTrunk')
    palm_shaft = PALETTE['palmCrownshaft']
    palm = {
        'id': 3, 'name': 'palm', 'zh': '蒲葵/大王椰', 'latin': 'Livistona chinensis / Roystonea regia',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.03, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [0.95, 1.10, 0.95], 'lean': -0.04, 'tint': [0.97, 1.03, 0.95]},
            {'scale': [1.05, 0.91, 1.05], 'lean': 0.04, 'tint': [1.03, 0.99, 0.93]},
        ],
        'near': [
            # Pale grey-white smooth trunk with subtle royal-palm swell + distinct vivid green crownshaft
            {'op': 'tube', **palm_wood, 'sides': 8, 'pts': [
                [0.0, -1.5, 0.0, 0.35], [0.0, 0.0, 0.0, 0.32], [0.03, 2.8, 0.01, 0.27],
                [0.06, 5.4, 0.02, 0.29], [0.09, 8.5, 0.03, 0.22],
            ]},
            {'op': 'tube', **palm_shaft, 'sides': 7, 'pts': [
                [0.09, 8.45, 0.03, 0.235], [0.10, 9.5, 0.03, 0.21], [0.11, 10.25, 0.03, 0.15],
            ]},
            # Upper ascending fan crown + lower wide arching crown with pronounced drooping tips
            {'op': 'fronds', **palm_leaf, 'origin': [0.11, 10.2, 0.03], 'count': 7, 'length': 2.85, 'width': 0.96, 'rise': 1.55, 'droop': 1.45, 'segs': 5, 'phase': 0.22},
            {'op': 'fronds', **palm_leaf, 'origin': [0.11, 10.0, 0.03], 'count': 9, 'length': 3.30, 'width': 1.05, 'rise': 0.78, 'droop': 2.55, 'segs': 5, 'phase': 0.0},
        ],
        'mid': [
            {'op': 'tube', **palm_wood, 'sides': 6, 'pts': [[0.0, -1.5, 0.0, 0.32], [0.09, 8.5, 0.03, 0.22]]},
            {'op': 'tube', **palm_shaft, 'sides': 5, 'pts': [[0.09, 8.45, 0.03, 0.23], [0.11, 10.2, 0.03, 0.15]]},
            {'op': 'fronds', **palm_leaf, 'origin': [0.11, 10.1, 0.03], 'count': 8, 'length': 3.20, 'width': 1.05, 'rise': 1.10, 'droop': 2.25, 'segs': 3, 'phase': 0.0},
        ],
        'far': [
            {'op': 'tube', **palm_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.31], [0.09, 8.6, 0.03, 0.22]]},
            {'op': 'tube', **palm_shaft, 'sides': 4, 'pts': [[0.09, 8.5, 0.03, 0.23], [0.11, 10.2, 0.03, 0.16]]},
            {'op': 'fronds', **palm_leaf, 'origin': [0.11, 10.1, 0.03], 'count': 6, 'length': 3.15, 'width': 1.15, 'rise': 1.05, 'droop': 2.20, 'segs': 2, 'phase': 0.1},
        ],
    }

    # -------------------------------------------------------------------------
    # 4. conifer — 杉树 (杉木 Cunninghamia lanceolata / 杉湖水杉 Metasequoia; Round-3 Rebuild)
    # 22 staggered irregular tiers of TRUE 3D X-crossed J-curved drooping-to-upturned needle boughs!
    # >60% vertical overlap -> lush dense mountain Chinese Fir spire (ZERO paper knives, ZERO sky gaps,
    # ZERO asparagus tip, authentic burnt-copper autumn v2 Metasequoia, flared fibrous root collar)!
    # -------------------------------------------------------------------------
    con_leaf = leaf('conifer')
    con_wood = wood('coniferTrunk')
    conifer = {
        'id': 4, 'name': 'conifer', 'zh': '杉树', 'latin': 'Cunninghamia lanceolata / Metasequoia',
        'variants': [
            # v0: Classic Lush Evergreen Hillside Chinese Fir
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.006, 'bend': 0.01, 'spread': 1.00, 'bloom': 0.0, 'tint': [1.00, 1.00, 1.00]},
            # v1: Tall Majestic Timber Fir (stately mountain silhouette)
            {'scale': [0.95, 1.08, 0.95], 'lean': -0.010, 'bend': -0.01, 'spread': 0.94, 'bloom': 0.0, 'tint': [0.96, 1.02, 0.98]},
            # v2: Autumn Shanhu Copper-Bronze Metasequoia (foliage shifts low-sat burnt sienna/copper in shader!)
            {'scale': [1.04, 1.01, 1.04], 'lean': 0.010, 'bend': 0.015, 'spread': 1.04, 'bloom': 1.0, 'tint': [1.06, 0.96, 0.88]},
            # v3: Full Young Bushy Conical Fir (wider lush base, subtle organic lean)
            {'scale': [1.08, 0.93, 1.07], 'lean': -0.014, 'bend': 0.015, 'spread': 1.08, 'bloom': 0.0, 'tint': [1.03, 1.04, 0.95]},
        ],
        'near': [
            # Laser-straight fibrous monopodial trunk with 1.35x flared root collar (tile [1,0] cinnamon bark)
            {'op': 'tube', **con_wood, 'tile': [1, 0], 'sides': 9, 'flute': [6, 0.10, 0.16], 'pts': [
                [0.0, -1.5, 0.0, 0.56], [0.0, 0.0, 0.0, 0.46], [0.0, 0.9, 0.0, 0.36],
                [0.0, 2.8, 0.0, 0.28], [0.0, 6.8, 0.0, 0.20], [0.0, 10.8, 0.0, 0.11], [0.0, 14.3, 0.0, 0.032],
            ]},
            # 24 shaggy organic overlapping 3D X-crossed J-curved needle-frond tiers (H=14.8m, W=4.95m -> W/H = 0.335!)
            # Varied irregular tier-to-tier bough lengths & azimuths kill the rigid mechanical Christmas-tree sawtooth!
            {'op': 'firtiers', **con_leaf, 'tile': [1, 1], 'seed': 41, 'topY': 14.85, 'tiers': [
                [2.55, 2.38, 7, 0.56, 0.96],
                [3.08, 2.46, 7, 0.52, 0.96],
                [3.62, 2.26, 7, 0.48, 0.94],
                [4.18, 2.42, 7, 0.46, 0.92],
                [4.70, 2.18, 7, 0.42, 0.90],
                [5.28, 2.28, 7, 0.39, 0.88],
                [5.80, 2.05, 7, 0.36, 0.86],
                [6.36, 2.14, 7, 0.34, 0.84],
                [6.90, 1.92, 6, 0.31, 0.82],
                [7.46, 1.98, 6, 0.28, 0.79],
                [8.02, 1.76, 6, 0.25, 0.76],
                [8.56, 1.80, 6, 0.22, 0.74],
                [9.12, 1.58, 6, 0.19, 0.70],
                [9.66, 1.60, 6, 0.16, 0.67],
                [10.22, 1.38, 5, 0.13, 0.64],
                [10.74, 1.36, 5, 0.10, 0.60],
                [11.28, 1.14, 5, 0.08, 0.56],
                [11.78, 1.06, 5, 0.05, 0.52],
                [12.26, 0.86, 5, 0.02, 0.47],
                [12.74, 0.76, 4, 0.00, 0.42],
                [13.20, 0.58, 4, -0.02, 0.38],
                [13.62, 0.44, 4, -0.04, 0.33],
                [14.02, 0.30, 4, -0.06, 0.28],
                [14.38, 0.18, 4, -0.07, 0.22],
            ]},
        ],
        'mid': [
            {'op': 'tube', **con_wood, 'tile': [1, 0], 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.44], [0.0, 13.8, 0.0, 0.05]]},
            # Recessed dark-fir narrow conical inner foliage core prevents any bare-pole sky gaps at 64-340m!
            {'op': 'blob', **con_leaf, 'r': [1.45, 2.20, 1.45], 'p': [0.0, 5.10, 0.0], 'yaw': 0.25, 'seed': 11, 'subdiv': 0, 'jitter': 0.12},
            {'op': 'blob', **con_leaf, 'r': [1.05, 2.35, 1.05], 'p': [0.0, 8.60, 0.0], 'yaw': 1.45, 'seed': 65, 'subdiv': 0, 'jitter': 0.12},
            {'op': 'blob', **con_leaf, 'r': [0.56, 2.25, 0.56], 'p': [0.0, 12.00, 0.0], 'yaw': 2.55, 'seed': 121, 'subdiv': 0, 'jitter': 0.11},
            # 14 tightly overlapping needle-spray tiers (step ~0.88m <= 1.0m) -> continuous feathered conical spire!
            {'op': 'firtiers', **con_leaf, 'tile': [1, 1], 'seed': 41, 'topY': 14.95, 'tiers': [
                [2.65, 2.40, 4, 0.52, 1.10],
                [3.55, 2.42, 4, 0.48, 1.08],
                [4.45, 2.24, 4, 0.44, 1.05],
                [5.35, 2.18, 4, 0.40, 1.02],
                [6.25, 2.02, 4, 0.36, 0.98],
                [7.15, 1.88, 4, 0.32, 0.94],
                [8.05, 1.72, 4, 0.28, 0.90],
                [8.95, 1.54, 4, 0.24, 0.85],
                [9.85, 1.36, 3, 0.19, 0.79],
                [10.75, 1.16, 3, 0.14, 0.72],
                [11.65, 0.94, 3, 0.09, 0.64],
                [12.50, 0.72, 3, 0.04, 0.56],
                [13.35, 0.48, 3, 0.00, 0.46],
                [14.10, 0.26, 3, -0.04, 0.36],
            ]},
        ],
        'far': [
            {'op': 'tube', **con_wood, 'tile': [1, 0], 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.42], [0.0, 13.4, 0.0, 0.07]]},
            {'op': 'blob', **con_leaf, 'r': [2.25, 2.55, 2.25], 'p': [0.0, 4.9, 0.0], 'yaw': 0.2, 'seed': 11, 'subdiv': 0, 'jitter': 0.11},
            {'op': 'blob', **con_leaf, 'r': [1.55, 2.65, 1.55], 'p': [0.0, 8.7, 0.0], 'yaw': 1.4, 'seed': 65, 'subdiv': 0, 'jitter': 0.11},
            {'op': 'blob', **con_leaf, 'r': [0.78, 2.35, 0.78], 'p': [0.0, 12.6, 0.0], 'yaw': 2.5, 'seed': 121, 'subdiv': 0, 'jitter': 0.10},
        ],
    }

    # -------------------------------------------------------------------------
    # 5. shrub — 山石灌丛 (Karst scrub, slot 5 preserved)
    # -------------------------------------------------------------------------
    sh_leaf = leaf('shrub')
    shrub = {
        'id': 5, 'name': 'shrub', 'zh': '山石灌丛', 'latin': 'Karst broadleaf scrub',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.0, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [1.10, 0.90, 1.06], 'lean': 0.0, 'tint': [0.96, 1.02, 0.95]},
            {'scale': [0.92, 1.08, 0.94], 'lean': 0.0, 'tint': [1.04, 1.00, 0.94]},
        ],
        'near': [
            {'op': 'blob', **sh_leaf, 'r': [1.45, 0.95, 1.35], 'p': [-0.2, 0.65, 0.0], 'yaw': 0.3, 'seed': 19, 'subdiv': 0, 'jitter': 0.16},
            {'op': 'blob', **sh_leaf, 'r': [1.10, 0.80, 1.05], 'p': [0.95, 0.52, 0.40], 'yaw': 1.4, 'seed': 41, 'subdiv': 0, 'jitter': 0.16},
            {'op': 'blob', **sh_leaf, 'r': [0.95, 0.72, 0.95], 'p': [-0.80, 0.48, -0.55], 'yaw': 2.3, 'seed': 67, 'subdiv': 0, 'jitter': 0.16},
        ],
        'mid': [
            {'op': 'blob', **sh_leaf, 'r': [1.50, 0.96, 1.40], 'p': [-0.15, 0.62, 0.0], 'yaw': 0.4, 'seed': 19, 'subdiv': 0, 'jitter': 0.15},
            {'op': 'blob', **sh_leaf, 'r': [1.05, 0.78, 1.00], 'p': [0.85, 0.50, 0.35], 'yaw': 1.5, 'seed': 41, 'subdiv': 0, 'jitter': 0.15},
        ],
        'far': [
            {'op': 'blob', **sh_leaf, 'r': [1.65, 0.98, 1.55], 'p': [0.1, 0.60, 0.0], 'yaw': 0.5, 'seed': 19, 'subdiv': 0, 'jitter': 0.14},
        ],
    }

    # -------------------------------------------------------------------------
    # 6. virens — 黄葛榕/大叶榕 (Ficus virens)
    # Distinct from camphor: high 4.6-5.2m fork on buttressed pale trunk (D=0.96m),
    # thick steep V-shaped ascending primary limbs lifting a wide high crown top;
    # markedly brighter, fresher emerald foliage than camphor!
    # -------------------------------------------------------------------------
    vir_leaf = leaf('virens')
    vir_wood = wood('virensTrunk')
    virens = {
        'id': 6, 'name': 'virens', 'zh': '黄葛榕（大叶榕）', 'latin': 'Ficus virens',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.02, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [1.08, 0.96, 1.06], 'lean': -0.02, 'tint': [1.05, 1.03, 0.92]},
            {'scale': [0.95, 1.06, 0.95], 'lean': 0.03, 'tint': [0.96, 1.01, 0.96]},
        ],
        'near': [
            # Tall buttressed pale-grey trunk (D=0.96m at base), unbranched up to y=4.6m!
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 8, 'pts': [
                [0.0, -1.5, 0.0, 0.56], [0.0, 0.0, 0.0, 0.48], [0.02, 1.8, 0.0, 0.36],
                [0.04, 3.4, 0.01, 0.31], [0.05, 4.8, 0.02, 0.27],
            ]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 4, 'pts': [[0.52, -1.2, 0.06, 0.22], [0.28, 0.9, 0.04, 0.13], [0.14, 2.2, 0.02, 0.07]]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 4, 'pts': [[-0.46, -1.2, 0.28, 0.21], [-0.25, 0.85, 0.16, 0.12], [-0.12, 2.1, 0.08, 0.07]]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 4, 'pts': [[-0.14, -1.2, -0.50, 0.21], [-0.08, 0.85, -0.28, 0.12], [-0.04, 2.1, -0.14, 0.07]]},
            # 4 thick steep V-shaped ascending limbs forking at y=4.5m up to y=8.5m inside upper crown
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.05, 4.5, 0.02, 0.22], [1.65, 6.6, 0.75, 0.15], [3.35, 8.4, 1.50, 0.09]]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.04, 4.5, 0.02, 0.22], [-1.60, 6.5, 0.85, 0.15], [-3.25, 8.3, 1.65, 0.09]]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.06, 4.6, 0.0, 0.21], [0.75, 6.7, -1.65, 0.15], [1.55, 8.5, -3.25, 0.09]]},
            {'op': 'tube', **vir_wood, 'tile': [0, 0], 'sides': 5, 'pts': [[0.04, 4.6, 0.0, 0.20], [-1.25, 6.8, -1.35, 0.14], [-2.55, 8.6, -2.65, 0.09]]},
            # High, wide-topped lush umbrella canopy using alpha-cutout broadleaf cards
            {'op': 'canopy', **vir_leaf, 'tile': [2, 3], 'cardsPerLobe': 10, 'cardSize': 2.75, 'coreScale': 0.0, 'seed': 15, 'lobes': [
                [3.3, 8.8, 1.45, 3.55, 2.15, 3.25],
                [-3.2, 8.7, 1.60, 3.45, 2.15, 3.25],
                [1.5, 8.9, -3.15, 3.35, 2.10, 3.45],
                [-2.4, 9.0, -2.55, 3.35, 2.10, 3.25],
                [0.2, 8.6, 2.85, 3.15, 2.00, 3.05],
                [0.0, 10.3, 0.0, 4.25, 2.45, 4.05],
                [1.5, 11.2, -0.7, 3.65, 2.15, 3.45],
                [-1.1, 11.6, 0.6, 3.45, 2.05, 3.35],
            ]},
        ],
        'mid': [
            {'op': 'tube', **vir_wood, 'sides': 6, 'pts': [[0.0, -1.5, 0.0, 0.48], [0.05, 4.8, 0.0, 0.27]]},
            {'op': 'tube', **vir_wood, 'sides': 4, 'pts': [[0.05, 4.5, 0.0, 0.20], [2.6, 8.2, 0.9, 0.10]]},
            {'op': 'tube', **vir_wood, 'sides': 4, 'pts': [[0.04, 4.5, 0.0, 0.20], [-2.5, 8.1, -0.9, 0.10]]},
            {'op': 'blob', **vir_leaf, 'r': [4.3, 2.5, 4.1], 'p': [2.3, 9.0, 0.8], 'yaw': 0.5, 'seed': 15, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **vir_leaf, 'r': [4.2, 2.5, 4.0], 'p': [-2.2, 8.9, -0.8], 'yaw': 1.8, 'seed': 45, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **vir_leaf, 'r': [4.6, 2.7, 4.4], 'p': [0.0, 10.9, 0.1], 'yaw': 1.1, 'seed': 87, 'subdiv': 0, 'jitter': 0.14},
        ],
        'far': [
            {'op': 'tube', **vir_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.46], [0.05, 7.6, 0.0, 0.20]]},
            {'op': 'blob', **vir_leaf, 'r': [6.2, 3.0, 5.9], 'p': [0.0, 9.4, 0.0], 'yaw': 0.5, 'seed': 15, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'blob', **vir_leaf, 'r': [4.6, 2.6, 4.4], 'p': [0.2, 11.4, 0.0], 'yaw': 1.9, 'seed': 87, 'subdiv': 0, 'jitter': 0.13},
        ],
    }

    # -------------------------------------------------------------------------
    # 7. bischofia — 秋枫/复羽叶栾树 (Bischofia javanica / Koelreuteria bipinnata)
    # NO brown cap on top! Leaning dark trunk (D=0.72m at base, +X lean toward street),
    # sweeping arched limbs reaching across lane; 7 irregular green blobs + 2 scattered
    # pinkish-brown Koelreuteria seed-pod clusters nestled along outer-upper crown surface (~18%).
    # -------------------------------------------------------------------------
    bis_leaf = leaf('bischofia')
    bis_pod = leaf('bischofiaPod')
    bis_wood = wood('bischofiaTrunk')
    bischofia = {
        'id': 7, 'name': 'bischofia', 'zh': '秋枫/栾树', 'latin': 'Bischofia javanica / Koelreuteria bipinnata',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.09, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [1.07, 0.96, 1.05], 'lean': 0.12, 'tint': [1.05, 1.00, 0.93]},
            {'scale': [0.95, 1.06, 0.96], 'lean': 0.07, 'tint': [1.09, 0.98, 0.90]},
        ],
        'near': [
            {'op': 'tube', **bis_wood, 'tile': [3, 0], 'sides': 7, 'pts': [
                [0.0, -1.5, 0.0, 0.41], [0.0, 0.0, 0.0, 0.36], [0.22, 1.5, 0.04, 0.29],
                [0.52, 3.0, 0.08, 0.23], [1.05, 7.5, 0.10, 0.12],
            ]},
            {'op': 'tube', **bis_wood, 'tile': [3, 0], 'sides': 5, 'pts': [[0.48, 2.8, 0.07, 0.19], [2.25, 4.4, 0.55, 0.13], [4.05, 5.8, 0.95, 0.08]]},
            {'op': 'tube', **bis_wood, 'tile': [3, 0], 'sides': 5, 'pts': [[0.46, 2.8, 0.06, 0.18], [-0.85, 4.5, 1.15, 0.13], [-2.05, 6.0, 2.15, 0.08]]},
            {'op': 'tube', **bis_wood, 'tile': [3, 0], 'sides': 5, 'pts': [[0.50, 2.9, 0.06, 0.18], [1.15, 4.6, -1.45, 0.13], [2.05, 6.1, -2.65, 0.08]]},
            {'op': 'tube', **bis_wood, 'tile': [3, 0], 'sides': 5, 'pts': [[0.72, 4.2, 0.08, 0.15], [2.15, 6.4, -0.45, 0.10], [3.10, 7.9, -0.80, 0.07]]},
            # Soft layered alpha-cutout broadleaf canopy (no faceted polygon balls!)
            {'op': 'canopy', **bis_leaf, 'tile': [2, 3], 'cardsPerLobe': 10, 'cardSize': 2.65, 'coreScale': 0.0, 'seed': 21, 'lobes': [
                [3.95, 6.0, 0.95, 3.20, 2.05, 2.80],
                [-1.95, 6.2, 2.05, 2.90, 2.00, 2.80],
                [1.95, 6.3, -2.55, 2.90, 2.00, 2.90],
                [-1.45, 6.8, -1.65, 2.80, 1.95, 2.70],
                [1.15, 8.1, 0.10, 3.45, 2.35, 3.25],
                [2.85, 8.4, -0.75, 3.10, 2.10, 2.90],
                [0.55, 10.1, -0.15, 2.90, 2.10, 2.80],
            ]},
        ],
        'mid': [
            {'op': 'tube', **bis_wood, 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.36], [0.85, 5.8, 0.08, 0.15]]},
            {'op': 'blob', **bis_leaf, 'r': [3.8, 2.4, 3.5], 'p': [2.6, 6.4, 0.4], 'yaw': 0.4, 'seed': 21, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **bis_leaf, 'r': [3.5, 2.3, 3.4], 'p': [-1.1, 6.6, 0.2], 'yaw': 1.7, 'seed': 35, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **bis_leaf, 'r': [3.6, 2.5, 3.4], 'p': [1.0, 9.1, -0.2], 'yaw': 1.1, 'seed': 79, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **bis_pod,  'r': [1.6, 1.05, 1.5], 'p': [3.1, 7.6, 1.2], 'yaw': 0.8, 'seed': 119, 'subdiv': 0, 'jitter': 0.15},
        ],
        'far': [
            {'op': 'tube', **bis_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.35], [0.8, 5.8, 0.0, 0.15]]},
            {'op': 'blob', **bis_leaf, 'r': [5.2, 3.1, 4.9], 'p': [1.1, 6.8, 0.0], 'yaw': 0.5, 'seed': 21, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'blob', **bis_leaf, 'r': [3.8, 2.6, 3.6], 'p': [0.8, 9.4, 0.0], 'yaw': 1.8, 'seed': 79, 'subdiv': 0, 'jitter': 0.13},
        ],
    }

    # -------------------------------------------------------------------------
    # 8. elaeocarpus — 杜英 (Elaeocarpus decipiens)
    # Broadleaf evergreen tree (NOT a Christmas conifer!): upright oblong-ovoid / columnar
    # clustered broadleaf crown with ~2:1 height-to-width ratio (H=11.6m, W=5.8m);
    # straight trunk D=0.62m; sparse crimson senescent leaf tufts <= 6% (< 8% limit).
    # -------------------------------------------------------------------------
    ela_leaf = leaf('elaeocarpus')
    ela_red = leaf('elaeocarpusRed')
    ela_wood = wood('elaeocarpusTrunk')
    elaeocarpus = {
        'id': 8, 'name': 'elaeocarpus', 'zh': '杜英', 'latin': 'Elaeocarpus decipiens',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.01, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [0.95, 1.07, 0.95], 'lean': -0.02, 'tint': [1.04, 0.99, 0.95]},
            {'scale': [1.05, 0.95, 1.05], 'lean': 0.02, 'tint': [0.97, 1.02, 0.96]},
        ],
        'near': [
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 7, 'pts': [
                [0.0, -1.5, 0.0, 0.35], [0.0, 0.0, 0.0, 0.31], [0.0, 2.2, 0.0, 0.23],
                [0.0, 5.8, 0.0, 0.15], [0.0, 9.2, 0.0, 0.08],
            ]},
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 4, 'pts': [[0.0, 2.2, 0.0, 0.15], [0.95, 3.5, 0.45, 0.08]]},
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 4, 'pts': [[0.0, 2.3, 0.0, 0.15], [-0.95, 3.6, 0.50, 0.08]]},
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 4, 'pts': [[0.0, 2.4, 0.0, 0.14], [0.15, 3.7, -1.05, 0.08]]},
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 4, 'pts': [[0.0, 4.8, 0.0, 0.12], [-0.75, 6.4, -0.75, 0.06]]},
            # Upright 2:1 ovoid-columnar alpha-cutout broadleaf crown (W~5.8m, H~11.6m)
            {'op': 'canopy', **ela_leaf, 'tile': [2, 3], 'cardsPerLobe': 9, 'cardSize': 1.95, 'coreScale': 0.0, 'seed': 17, 'lobes': [
                [0.85, 3.9, 0.40, 1.85, 1.45, 1.75],
                [-0.85, 4.0, 0.45, 1.80, 1.45, 1.75],
                [0.10, 4.1, -0.90, 1.80, 1.45, 1.80],
                [0.55, 5.9, -0.35, 2.10, 1.75, 2.00],
                [-0.55, 6.1, 0.35, 2.05, 1.75, 2.00],
                [0.15, 7.9, 0.25, 1.95, 1.65, 1.90],
                [-0.25, 8.6, -0.30, 1.75, 1.55, 1.70],
                [0.0, 10.1, 0.0, 1.35, 1.45, 1.30],
            ]},
        ],
        'mid': [
            {'op': 'tube', **ela_wood, 'tile': [2, 0], 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.31], [0.0, 7.5, 0.0, 0.11]]},
            {'op': 'canopy', **ela_leaf, 'tile': [2, 3], 'cardsPerLobe': 6, 'cardSize': 2.65, 'coreScale': 0.0, 'seed': 17, 'lobes': [
                [0.8, 4.4, 0.4, 2.3, 1.9, 2.2],
                [-0.8, 4.6, -0.4, 2.3, 1.9, 2.2],
                [0.1, 7.1, 0.0, 2.4, 2.1, 2.3],
                [0.0, 9.5, 0.0, 1.8, 1.8, 1.8],
            ]},
        ],
        'far': [
            {'op': 'tube', **ela_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.30], [0.0, 7.2, 0.0, 0.12]]},
            {'op': 'blob', **ela_leaf, 'r': [2.75, 2.9, 2.65], 'p': [0.0, 5.1, 0.0], 'yaw': 0.4, 'seed': 17, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'blob', **ela_leaf, 'r': [2.10, 2.7, 2.00], 'p': [0.0, 8.8, 0.0], 'yaw': 1.7, 'seed': 61, 'subdiv': 0, 'jitter': 0.13},
        ],
    }

    # -------------------------------------------------------------------------
    # 9. ginkgo — 银杏 (Ginkgo biloba)
    # Upright tapered trunk (D=0.66m at base), acute ascending branches tucked inside
    # 8 irregular organic blobs forming a natural ovoid-conical golden-yellow autumn crown.
    # -------------------------------------------------------------------------
    gin_leaf = leaf('ginkgo')
    gin_wood = wood('ginkgoTrunk')
    ginkgo = {
        'id': 9, 'name': 'ginkgo', 'zh': '银杏', 'latin': 'Ginkgo biloba',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.01, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [0.94, 1.08, 0.94], 'lean': -0.02, 'tint': [1.08, 1.01, 0.86]},
            {'scale': [1.06, 0.95, 1.05], 'lean': 0.02, 'tint': [0.89, 1.03, 0.94]},
        ],
        'near': [
            {'op': 'tube', **gin_wood, 'sides': 7, 'pts': [
                [0.0, -1.5, 0.0, 0.37], [0.0, 0.0, 0.0, 0.33], [0.02, 2.5, 0.0, 0.24],
                [0.03, 6.5, 0.0, 0.14], [0.02, 10.0, 0.0, 0.06],
            ]},
            {'op': 'tube', **gin_wood, 'sides': 4, 'pts': [[0.02, 2.6, 0.0, 0.16], [1.05, 4.4, 0.48, 0.10], [1.75, 5.8, 0.80, 0.06]]},
            {'op': 'tube', **gin_wood, 'sides': 4, 'pts': [[0.02, 2.7, 0.0, 0.16], [-1.00, 4.5, 0.55, 0.10], [-1.65, 5.9, 0.90, 0.06]]},
            {'op': 'tube', **gin_wood, 'sides': 4, 'pts': [[0.02, 2.8, 0.0, 0.15], [0.22, 4.7, -1.10, 0.10], [0.38, 6.1, -1.75, 0.06]]},
            {'op': 'tube', **gin_wood, 'sides': 4, 'pts': [[0.03, 4.8, 0.0, 0.12], [-0.78, 6.7, -0.78, 0.08], [-1.25, 8.1, -1.20, 0.05]]},
            {'op': 'blob', **gin_leaf, 'r': [2.05, 1.60, 1.95], 'p': [1.55, 5.5, 0.70], 'yaw': 0.4, 'seed': 14, 'subdiv': 1, 'jitter': 0.15},
            {'op': 'blob', **gin_leaf, 'r': [2.00, 1.60, 1.95], 'p': [-1.45, 5.6, 0.80], 'yaw': 1.5, 'seed': 28, 'subdiv': 1, 'jitter': 0.15},
            {'op': 'blob', **gin_leaf, 'r': [1.95, 1.55, 2.00], 'p': [0.35, 5.7, -1.55], 'yaw': 2.4, 'seed': 42, 'subdiv': 1, 'jitter': 0.15},
            {'op': 'blob', **gin_leaf, 'r': [1.85, 1.50, 1.80], 'p': [-0.95, 5.9, -1.05], 'yaw': 0.9, 'seed': 56, 'subdiv': 1, 'jitter': 0.15},
            {'op': 'blob', **gin_leaf, 'r': [2.35, 1.95, 2.25], 'p': [0.15, 7.4, 0.15], 'yaw': 1.2, 'seed': 70, 'subdiv': 1, 'jitter': 0.15},
            {'op': 'blob', **gin_leaf, 'r': [1.95, 1.70, 1.90], 'p': [-0.85, 8.2, -0.75], 'yaw': 2.1, 'seed': 84, 'subdiv': 1, 'jitter': 0.14},
            {'op': 'blob', **gin_leaf, 'r': [1.85, 1.65, 1.80], 'p': [0.65, 8.9, -0.25], 'yaw': 0.3, 'seed': 98, 'subdiv': 1, 'jitter': 0.14},
            {'op': 'blob', **gin_leaf, 'r': [1.45, 1.75, 1.40], 'p': [0.02, 10.5, 0.0], 'yaw': 1.7, 'seed': 112, 'subdiv': 1, 'jitter': 0.14},
        ],
        'mid': [
            {'op': 'tube', **gin_wood, 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.33], [0.02, 8.0, 0.0, 0.11]]},
            {'op': 'blob', **gin_leaf, 'r': [3.0, 2.2, 2.9], 'p': [0.05, 5.8, 0.0], 'yaw': 0.5, 'seed': 14, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **gin_leaf, 'r': [2.4, 2.1, 2.3], 'p': [-0.1, 8.2, 0.0], 'yaw': 1.8, 'seed': 70, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'blob', **gin_leaf, 'r': [1.5, 1.8, 1.45], 'p': [0.0, 10.4, 0.0], 'yaw': 0.8, 'seed': 112, 'subdiv': 0, 'jitter': 0.13},
        ],
        'far': [
            {'op': 'tube', **gin_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.32], [0.02, 7.6, 0.0, 0.12]]},
            {'op': 'blob', **gin_leaf, 'r': [3.1, 2.5, 3.0], 'p': [0.0, 6.0, 0.0], 'yaw': 0.5, 'seed': 14, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'blob', **gin_leaf, 'r': [2.1, 2.5, 2.0], 'p': [0.0, 9.4, 0.0], 'yaw': 1.8, 'seed': 70, 'subdiv': 0, 'jitter': 0.13},
        ],
    }

    # -------------------------------------------------------------------------
    # 10. willow — 垂柳 (Salix babylonica)
    # NO flat umbrella disc, NO wide jellyfish blades!
    # Leaning dark trunk (D=0.58m), arched fountain limbs, small rounded upper crown domes,
    # and 28 slender pendulous willow strands cascading in a fountain arc down to y=1.2-1.9m
    # above ground/water; fresh yellow-green foliage.
    # -------------------------------------------------------------------------
    wil_leaf = leaf('willow')
    wil_wood = wood('willowTrunk')
    willow = {
        'id': 10, 'name': 'willow', 'zh': '垂柳', 'latin': 'Salix babylonica',
        'variants': [
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.09, 'tint': [1.00, 1.00, 1.00]},
            {'scale': [1.07, 0.95, 1.06], 'lean': 0.12, 'tint': [1.04, 1.02, 0.93]},
            {'scale': [0.95, 1.06, 0.95], 'lean': 0.06, 'tint': [0.96, 1.01, 0.96]},
        ],
        'near': [
            {'op': 'tube', **wil_wood, 'sides': 7, 'pts': [
                [0.0, -1.5, 0.0, 0.34], [0.0, 0.0, 0.0, 0.29], [0.18, 1.5, 0.05, 0.23], [0.34, 2.8, 0.08, 0.18],
            ]},
            # 5 arched fountain limbs rising to y=5.8-6.6m inside the small rounded upper crown
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.30, 2.5, 0.07, 0.14], [1.15, 4.7, 0.38, 0.09], [1.85, 6.0, 0.62, 0.05]]},
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.30, 2.5, 0.07, 0.14], [-0.80, 4.8, 0.72, 0.09], [-1.45, 6.1, 1.25, 0.05]]},
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.32, 2.6, 0.08, 0.13], [0.48, 4.9, -1.05, 0.085], [0.82, 6.2, -1.75, 0.05]]},
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.32, 2.6, 0.08, 0.13], [-0.72, 4.9, -0.82, 0.085], [-1.30, 6.2, -1.40, 0.05]]},
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.34, 2.7, 0.08, 0.12], [0.35, 5.4, 0.10, 0.08], [0.30, 7.1, 0.08, 0.045]]},
            # Soft rounded upper crown using alpha-cutout foliage cards (no faceted dome!)
            {'op': 'canopy', **wil_leaf, 'tile': [2, 3], 'cardsPerLobe': 7, 'cardSize': 1.75, 'coreScale': 0.0, 'seed': 25, 'lobes': [
                [0.30, 7.3, 0.08, 1.85, 1.45, 1.75],
                [1.55, 6.4, 0.50, 1.55, 1.25, 1.50],
                [-1.20, 6.5, 1.00, 1.55, 1.25, 1.50],
                [0.65, 6.5, -1.45, 1.50, 1.25, 1.55],
                [-1.05, 6.5, -1.15, 1.45, 1.20, 1.45],
            ]},
            # 28 slender fountain-arched willow strands cascading to 1.25-1.95m above ground/water!
            {'op': 'strands', **wil_leaf, 'origin': [0.30, 6.8, 0.08], 'count': 16, 'innerR': 1.25, 'outerR': 3.85, 'topY': 6.9, 'arch': 0.85, 'botY': 1.42, 'width': 0.21, 'segs': 5, 'phase': 0.0},
            {'op': 'strands', **wil_leaf, 'origin': [0.30, 7.4, 0.08], 'count': 12, 'innerR': 0.65, 'outerR': 2.85, 'topY': 7.5, 'arch': 0.75, 'botY': 1.78, 'width': 0.19, 'segs': 4, 'phase': 0.26},
        ],
        'mid': [
            {'op': 'tube', **wil_wood, 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.29], [0.32, 6.2, 0.08, 0.11]]},
            {'op': 'blob', **wil_leaf, 'r': [2.45, 1.85, 2.35], 'p': [0.30, 6.9, 0.08], 'yaw': 0.5, 'seed': 25, 'subdiv': 0, 'jitter': 0.14},
            {'op': 'strands', **wil_leaf, 'origin': [0.30, 6.8, 0.08], 'count': 14, 'innerR': 1.15, 'outerR': 3.75, 'topY': 6.9, 'arch': 0.80, 'botY': 1.48, 'width': 0.26, 'segs': 3, 'phase': 0.0},
        ],
        'far': [
            {'op': 'tube', **wil_wood, 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.28], [0.30, 6.0, 0.08, 0.12]]},
            {'op': 'blob', **wil_leaf, 'r': [2.6, 2.0, 2.5], 'p': [0.30, 6.8, 0.08], 'yaw': 0.5, 'seed': 25, 'subdiv': 0, 'jitter': 0.13},
            {'op': 'strands', **wil_leaf, 'origin': [0.30, 6.7, 0.08], 'count': 10, 'innerR': 1.15, 'outerR': 3.70, 'topY': 6.8, 'arch': 0.75, 'botY': 1.55, 'width': 0.32, 'segs': 2, 'phase': 0.0},
        ],
    }

    # -------------------------------------------------------------------------
    # 11. pagoda — 槐树/国槐 (Styphnolobium japonicum; IDOK-1038 Round-3 Botanical Rebuild)
    # Sinuous gnarled dark-grey deeply-fissured trunk + 4 clawed root flares + 6 crooked S-curved
    # gnarled primary boughs (ZERO straight umbrella spokes!) transitioning visibly into 14 smooth
    # olive-emerald young shoots (tile [1,3]), crowned by 14 billowy airy odd-pinnate lobes with
    # lower draping side skirts (breaking flat UFO bottom!) + 26 outward-nodding warm cream panicles!
    # -------------------------------------------------------------------------
    pag_leaf = leaf('pagoda')
    pag_wood = wood('pagodaTrunk')
    pag_shoot = wood('pagodaShoot')
    pag_pan = leaf('pagodaPanicle')
    pagoda = {
        'id': 11, 'name': 'pagoda', 'zh': '槐树', 'latin': 'Styphnolobium japonicum',
        'variants': [
            # v0: Summer Full-Panicle Courtyard Pagoda
            {'scale': [1.00, 1.00, 1.00], 'lean': 0.025, 'bend': 0.05, 'spread': 1.00, 'bloom': 1.00, 'tint': [1.00, 1.00, 1.00]},
            # v1: Ancient Spreading Gnarled Courtyard Scholar Tree
            {'scale': [1.09, 0.94, 1.07], 'lean': -0.045, 'bend': 0.08, 'spread': 1.08, 'bloom': 0.72, 'tint': [0.97, 1.01, 0.97]},
            # v2: Picturesque Broad-Shouldered Courtyard Pagoda (asymmetric broad crown — ZERO snowman!)
            {'scale': [1.04, 1.03, 0.97], 'lean': 0.042, 'bend': -0.05, 'spread': 1.03, 'bloom': 0.42, 'tint': [1.02, 1.02, 0.96]},
            # v3: Fresh Early-Summer Airy Pinnate Pagoda (zero panicles, pure luminous olive-green foliage)
            {'scale': [0.96, 1.01, 1.04], 'lean': -0.030, 'bend': 0.06, 'spread': 0.98, 'bloom': 0.00, 'tint': [1.03, 1.04, 0.96]},
        ],
        'near': [
            # Sinuous gnarled deeply-fissured trunk (D=0.80m at base, tile [3,0])
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 9, 'flute': [6, 0.10, 0.28], 'pts': [
                [0.0, -1.5, 0.0, 0.45], [0.0, 0.0, 0.0, 0.40], [0.08, 1.15, 0.04, 0.34],
                [0.18, 2.35, 0.08, 0.29], [0.06, 3.65, 0.01, 0.25], [0.22, 4.95, -0.08, 0.18], [-0.04, 6.25, 0.06, 0.12],
            ]},
            # 4 ground-hugging gnarled root claws (outer_r <= 0.56m)
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'fin': [1.30, 0.60], 'pts': [[0.42, -1.0, 0.08, 0.115], [0.39, 0.0, 0.08, 0.115], [0.20, 1.10, 0.04, 0.08]]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'fin': [1.30, 0.60], 'pts': [[-0.40, -1.0, 0.14, 0.115], [-0.37, 0.0, 0.13, 0.115], [-0.18, 1.05, 0.06, 0.08]]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'fin': [1.30, 0.60], 'pts': [[0.06, -1.0, -0.42, 0.115], [0.05, 0.0, -0.39, 0.115], [0.03, 1.10, -0.19, 0.08]]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'fin': [1.30, 0.60], 'pts': [[-0.14, -1.0, -0.36, 0.105], [-0.12, 0.0, -0.33, 0.105], [-0.06, 1.00, -0.15, 0.075]]},
            # 6 silky S-curved gnarled spreading dark-grey primary boughs (`smooth: True`, ZERO elbow kinks!)
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 6, 'smooth': True, 'pts': [
                [0.08, 3.55, 0.02, 0.21], [1.05, 4.55, 0.65, 0.165], [2.15, 5.15, 0.48, 0.125], [3.45, 5.95, 1.35, 0.082], [4.35, 6.45, 1.55, 0.05],
            ]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 6, 'smooth': True, 'pts': [
                [0.06, 3.45, 0.01, 0.20], [-1.05, 4.40, 0.38, 0.16], [-2.15, 5.05, 1.25, 0.12], [-3.40, 5.80, 1.52, 0.080], [-4.25, 6.35, 1.95, 0.048],
            ]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.10, 3.70, 0.00, 0.19], [0.70, 4.70, -1.15, 0.15], [1.02, 5.55, -2.35, 0.105], [1.80, 6.45, -3.45, 0.065],
            ]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.12, 3.95, 0.02, 0.18], [-0.95, 4.95, -0.70, 0.14], [-2.15, 5.85, -2.00, 0.095], [-3.10, 6.75, -2.85, 0.058],
            ]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.10, 4.15, 0.04, 0.17], [0.46, 5.25, 1.35, 0.13], [-0.15, 6.15, 2.55, 0.09], [0.28, 6.95, 3.55, 0.055],
            ]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'smooth': True, 'pts': [
                [0.14, 4.40, -0.04, 0.17], [-0.28, 5.85, 0.48, 0.125], [0.48, 7.35, 0.90, 0.085], [0.12, 8.75, 0.38, 0.05],
            ]},
            # 14 smooth matte olive-sage young shoots (gradient-blended seamlessly from bark at base in shader!)
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[2.15, 5.15, 0.48, 0.072], [3.20, 6.45, -0.15, 0.044], [4.35, 7.25, -0.58, 0.024]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[2.80, 5.55, 0.92, 0.068], [3.75, 6.85, 2.08, 0.042], [4.55, 7.65, 2.60, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[1.48, 4.80, 0.58, 0.066], [2.45, 5.85, 1.65, 0.040], [3.25, 5.45, 2.45, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[-2.15, 5.05, 1.25, 0.072], [-3.40, 6.35, 0.38, 0.044], [-4.35, 7.15, -0.25, 0.024]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[-2.78, 5.45, 1.40, 0.066], [-2.35, 6.75, 2.70, 0.040], [-1.92, 7.65, 3.45, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[-1.48, 4.70, 0.68, 0.064], [-2.78, 5.35, 0.28, 0.038], [-3.72, 5.15, -0.48, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[1.02, 5.55, -2.35, 0.066], [2.35, 6.95, -2.65, 0.040], [3.18, 7.85, -2.85, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[0.85, 5.20, -1.90, 0.062], [-0.15, 6.65, -3.05, 0.036], [-0.58, 7.65, -3.70, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[-2.15, 5.85, -2.00, 0.064], [-3.18, 7.25, -1.45, 0.038], [-3.92, 8.15, -1.25, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[0.46, 5.25, 1.35, 0.062], [1.35, 6.55, 2.40, 0.038], [1.90, 7.45, 3.15, 0.022]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[-0.15, 6.15, 2.55, 0.058], [-1.15, 7.45, 3.15, 0.034], [-1.78, 8.25, 3.45, 0.020]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[0.48, 7.35, 0.90, 0.058], [1.68, 8.65, 1.55, 0.034], [2.42, 9.55, 1.88, 0.020]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[0.22, 7.05, 0.78, 0.056], [-1.35, 8.65, 1.35, 0.034], [-2.20, 9.55, 1.45, 0.020]]},
            {'op': 'tube', **pag_shoot, 'tile': [1, 3], 'sides': 5, 'smooth': True, 'pts': [[0.12, 8.25, 0.38, 0.054], [-0.48, 9.65, -0.70, 0.032], [0.22, 10.55, -0.22, 0.020]]},
            # 16 billowy wider airy odd-pinnate lobes (`coreScale: 0.0`) + 2 mid-crotch lacy infill lobes!
            {'op': 'canopy', **pag_leaf, 'tile': [3, 1], 'cardsPerLobe': 14, 'cardSize': 1.98, 'coreScale': 0.0, 'seed': 59, 'lobes': [
                [4.05, 6.05, 1.48, 2.15, 1.42, 2.05],
                [-3.85, 5.85, 1.68, 2.15, 1.44, 2.05],
                [1.48, 6.35, -3.45, 2.10, 1.42, 2.10],
                [-3.15, 6.20, -2.55, 2.10, 1.42, 2.05],
                [0.65, 6.65, -0.85, 2.15, 1.45, 2.05],
                [-0.75, 6.75, 0.75, 2.15, 1.45, 2.05],
                [3.35, 7.65, -0.92, 2.38, 1.52, 2.28],
                [-3.25, 7.55, -0.60, 2.35, 1.52, 2.28],
                [0.48, 7.15, 3.35, 2.38, 1.52, 2.28],
                [2.25, 7.55, 2.55, 2.22, 1.46, 2.15],
                [-2.15, 7.45, 2.75, 2.22, 1.46, 2.15],
                [1.92, 9.10, 0.72, 2.48, 1.58, 2.38],
                [-1.88, 9.00, -0.50, 2.48, 1.58, 2.38],
                [0.18, 9.20, -1.92, 2.38, 1.52, 2.38],
                [-0.92, 10.65, 0.60, 2.38, 1.62, 2.28],
                [1.02, 10.85, -0.38, 2.32, 1.62, 2.22],
            ]},
            # 26 soft lacy greenish-cream flowering panicle veils recessed 16% into outer shoot tips (NO pointy spires!)
            {'op': 'panicles', **pag_pan, 'tile': [3, 2], 'pts': [
                [4.25, 6.95, 1.60, 0.94], [3.95, 7.95, -0.30, 0.92], [3.25, 8.05, 2.35, 0.90],
                [-4.15, 6.85, 1.75, 0.94], [-3.95, 7.85, 0.15, 0.92], [-2.95, 7.95, 2.55, 0.90],
                [1.75, 7.55, -3.75, 0.92], [2.85, 8.25, -2.65, 0.90], [0.22, 7.85, -3.55, 0.88],
                [-3.35, 7.75, -2.95, 0.92], [-1.95, 8.55, -3.25, 0.88], [-3.65, 8.45, -1.30, 0.88],
                [0.50, 7.55, 3.65, 0.92], [-1.20, 8.15, 3.40, 0.90], [1.95, 8.15, 3.15, 0.88],
                [2.85, 9.40, 1.05, 0.86], [2.30, 9.90, -0.75, 0.84], [1.30, 10.00, 1.85, 0.84],
                [-2.75, 9.50, 1.15, 0.86], [-2.30, 9.95, -0.95, 0.84], [-1.40, 10.05, 1.75, 0.84],
                [1.20, 10.30, -1.85, 0.82], [-1.30, 10.35, -1.75, 0.82],
                [1.05, 10.95, 0.50, 0.82], [-1.00, 11.00, -0.40, 0.82], [0.15, 11.20, 0.22, 0.80],
            ]},
        ],
        'mid': [
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 5, 'pts': [[0.0, -1.5, 0.0, 0.40], [0.12, 4.4, 0.03, 0.21]]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 4, 'pts': [[0.12, 4.0, 0.02, 0.16], [2.6, 6.6, 1.0, 0.08]]},
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 4, 'pts': [[0.10, 4.0, 0.02, 0.16], [-2.5, 6.5, 1.1, 0.08]]},
            {'op': 'canopy', **pag_leaf, 'tile': [3, 1], 'cardsPerLobe': 10, 'cardSize': 3.10, 'coreScale': 0.0, 'seed': 59, 'lobes': [
                [2.8, 7.2, 0.9, 2.6, 1.7, 2.5],
                [-2.7, 7.1, 1.0, 2.6, 1.7, 2.5],
                [0.2, 7.6, -2.5, 2.6, 1.7, 2.5],
                [0.1, 9.7, 0.2, 3.0, 1.8, 2.9],
            ]},
            {'op': 'panicles', **pag_pan, 'tile': [3, 2], 'pts': [
                [3.9, 8.1, 1.1, 1.05], [-3.8, 8.0, 1.2, 1.05], [0.3, 8.4, -3.5, 1.00], [0.1, 11.4, 0.2, 0.95],
            ]},
        ],
        'far': [
            {'op': 'tube', **pag_wood, 'tile': [3, 0], 'sides': 4, 'pts': [[0.0, -1.2, 0.0, 0.38], [0.10, 6.8, 0.0, 0.15]]},
            {'op': 'blob', **pag_leaf, 'r': [5.0, 2.6, 4.8], 'p': [0.1, 7.9, 0.0], 'yaw': 0.5, 'seed': 19, 'subdiv': 0, 'jitter': 0.15},
            {'op': 'blob', **pag_leaf, 'r': [3.9, 2.1, 3.8], 'p': [-0.1, 10.1, 0.1], 'yaw': 1.9, 'seed': 89, 'subdiv': 0, 'jitter': 0.15},
        ],
    }

    return [camphor, banyan, osmanthus, palm, conifer, shrub, virens, bischofia, elaeocarpus, ginkgo, willow, pagoda]


# =============================================================================
# Deterministic Geometry Evaluators (mirrored 1:1 in web/src/look/trees.ts)
# =============================================================================

_PHI = (1.0 + math.sqrt(5.0)) / 2.0
_ICO_RAW = [
    (-1, _PHI, 0), (1, _PHI, 0), (-1, -_PHI, 0), (1, -_PHI, 0),
    (0, -1, _PHI), (0, 1, _PHI), (0, -1, -_PHI), (0, 1, -_PHI),
    (_PHI, 0, -1), (_PHI, 0, 1), (-_PHI, 0, -1), (-_PHI, 0, 1),
]
_ICO_VERTS = [tuple(c / math.hypot(*v) for c in v) for v in _ICO_RAW]
_ICO_FACES = [
    (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
    (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
    (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
    (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
]


def _subdivide_ico(verts: list[tuple[float, float, float]], faces: list[tuple[int, int, int]]) -> tuple[list, list]:
    v_out = list(verts)
    mid_cache: dict[tuple[int, int], int] = {}

    def mid(i: int, j: int) -> int:
        key = (i, j) if i < j else (j, i)
        if key in mid_cache:
            return mid_cache[key]
        ax, ay, az = v_out[i]
        bx, by, bz = v_out[j]
        mx, my, mz = (ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5
        ln = math.hypot(mx, my, mz)
        idx = len(v_out)
        v_out.append((mx / ln, my / ln, mz / ln))
        mid_cache[key] = idx
        return idx

    f_out = []
    for a, b, c in faces:
        ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
        f_out.extend([(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)])
    return v_out, f_out


_ICO_1_VERTS, _ICO_1_FACES = _subdivide_ico(_ICO_VERTS, _ICO_FACES)


def _eval_blob(rx: float, ry: float, rz: float, px: float, py: float, pz: float,
               yaw: float, seed: int, subdiv: int, jitter: float) -> list[tuple]:
    verts = _ICO_1_VERTS if subdiv >= 1 else _ICO_VERTS
    faces = _ICO_1_FACES if subdiv >= 1 else _ICO_FACES
    cy, sy = math.cos(yaw), math.sin(yaw)
    pts = []
    for ux, uy, uz in verts:
        d1 = math.sin(seed * 1.73 + ux * 3.17 + uy * 2.63 + uz * 3.53)
        d2 = math.cos(seed * 2.91 - ux * 4.31 + uy * 3.79 - uz * 2.87)
        disp = 1.0 + jitter * (0.62 * d1 + 0.38 * d2)
        lx, ly, lz = ux * rx * disp, uy * ry * disp, uz * rz * disp
        wx = lx * cy + lz * sy + px
        wz = -lx * sy + lz * cy + pz
        pts.append((wx, ly + py, wz))
    return [(pts[a], pts[b], pts[c]) for a, b, c in faces]


def _chaikin_pts(pts: list[list[float]]) -> list[list[float]]:
    if len(pts) < 3:
        return pts
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        out.append([a[j] * 0.75 + b[j] * 0.25 for j in range(4)])
        out.append([a[j] * 0.25 + b[j] * 0.75 for j in range(4)])
    out.append(pts[-1])
    return out


def _eval_tube(
    pts: list[list[float]],
    sides: int,
    flute: list[float] | None = None,
    fin: list[float] | None = None,
    smooth: bool = False,
) -> list[tuple]:
    if smooth:
        pts = _chaikin_pts(pts)
    rings = []
    n = len(pts)
    # Optional radial blade-fin alignment (for sculpted buttress roots flaring outward from trunk axis)
    fin_rad_scale = float(fin[0]) if fin else 1.0
    fin_tan_scale = float(fin[1]) if fin else 1.0
    flute_freq = float(flute[0]) if flute else 0.0
    flute_amp = float(flute[1]) if flute else 0.0
    flute_twist = float(flute[2]) if flute and len(flute) > 2 else 0.0

    for i, (cx, cy, cz, r) in enumerate(pts):
        p0 = pts[max(0, i - 1)]
        p1 = pts[min(n - 1, i + 1)]
        tx, ty, tz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        tl = math.hypot(tx, ty, tz) or 1.0
        tx, ty, tz = tx / tl, ty / tl, tz / tl
        if fin and math.hypot(cx, cz) > 1e-3:
            # Align local U along outward horizontal radial vector from trunk center -> blade fin!
            hl = math.hypot(cx, cz)
            rx_h, rz_h = cx / hl, cz / hl
            # Project onto plane orthogonal to tangent
            dot_t = rx_h * tx + rz_h * tz
            ux, uy, uz = rx_h - dot_t * tx, -dot_t * ty, rz_h - dot_t * tz
            ul = math.hypot(ux, uy, uz) or 1.0
            ux, uy, uz = ux / ul, uy / ul, uz / ul
        else:
            up = (1.0, 0.0, 0.0) if abs(ty) > 0.92 else (0.0, 1.0, 0.0)
            ux = ty * up[2] - tz * up[1]
            uy = tz * up[0] - tx * up[2]
            uz = tx * up[1] - ty * up[0]
            ul = math.hypot(ux, uy, uz) or 1.0
            ux, uy, uz = ux / ul, uy / ul, uz / ul
        vx = ty * uz - tz * uy
        vy = tz * ux - tx * uz
        vz = tx * uy - ty * ux
        ring = []
        for s in range(sides):
            ang = s / sides * math.tau
            ca, sa = math.cos(ang), math.sin(ang)
            rm = 1.0 + flute_amp * math.sin(flute_freq * ang + cy * flute_twist) if flute_freq > 0.0 else 1.0
            ru = r * rm * fin_rad_scale
            rv = r * rm * fin_tan_scale
            ring.append((cx + ca * ru * ux + sa * rv * vx, cy + ca * ru * uy + sa * rv * vy, cz + ca * ru * uz + sa * rv * vz))
        rings.append(ring)
    tris = []
    for i in range(n - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(sides):
            sn = (s + 1) % sides
            # Outward-facing winding (r0[s] -> r0[sn] -> r1[sn])
            tris.append((r0[s], r0[sn], r1[sn]))
            tris.append((r0[s], r1[sn], r1[s]))
    return tris


def _eval_bundles(clusters: list[dict]) -> list[tuple]:
    tris = []
    for ci, cl in enumerate(clusters):
        ox, oy, oz = cl['p']
        sp = float(cl['spread'])
        r = float(cl['r'])
        lengths = cl['lengths']
        m = len(lengths)
        for k, ln in enumerate(lengths):
            ang = k / m * math.tau + ci * 0.7
            dx, dz = math.cos(ang) * sp, math.sin(ang) * sp
            sway_x = math.sin(ci * 1.9 + k * 2.3) * 0.10
            sway_z = math.cos(ci * 1.5 + k * 2.7) * 0.10
            pts = [
                [ox + dx * 0.45, oy + 0.15, oz + dz * 0.45, r],
                [ox + dx + sway_x * 0.5, oy - ln * 0.52, oz + dz + sway_z * 0.5, r * 0.68],
                [ox + dx * 1.15 + sway_x, oy - ln, oz + dz * 1.15 + sway_z, r * 0.28],
            ]
            tris.extend(_eval_tube(pts, 3))
    return tris


def _eval_whorl(y: float, r: float, thick: float, lift: float, lobes: int, yaw: float, seed: int) -> list[tuple]:
    tris = []
    for i in range(lobes):
        ang = yaw + i / lobes * math.tau + math.sin(seed + i * 1.7) * 0.08
        cs, sn = math.cos(ang), math.sin(ang)
        rl = r * (0.90 + 0.16 * math.sin(seed * 1.3 + i * 2.5))
        w = rl * 0.44
        # Feathery horizontal-upturned bough pad: inner base at trunk -> wide mid-fan -> upturned feathery tip
        p_base_top = (cs * 0.12, y + thick * 0.52, sn * 0.12)
        p_base_bot = (cs * 0.12, y - thick * 0.28, sn * 0.12)
        p_mid_l = (cs * rl * 0.56 - sn * w, y + lift * 0.35, sn * rl * 0.56 + cs * w)
        p_mid_r = (cs * rl * 0.56 + sn * w, y + lift * 0.35, sn * rl * 0.56 - cs * w)
        p_mid_top = (cs * rl * 0.52, y + thick * 0.42 + lift * 0.35, sn * rl * 0.52)
        p_tip = (cs * rl, y + lift, sn * rl)
        # Upper sunlit facets (outward +Y normals)
        tris.append((p_base_top, p_mid_r, p_mid_top))
        tris.append((p_base_top, p_mid_top, p_mid_l))
        tris.append((p_mid_top, p_mid_r, p_tip))
        tris.append((p_mid_top, p_tip, p_mid_l))
        # Lower shaded facets (outward -Y normals)
        tris.append((p_base_bot, p_mid_l, p_tip))
        tris.append((p_base_bot, p_tip, p_mid_r))
    return tris


def _eval_fronds(origin: list[float], count: int, length: float, width: float,
                 rise: float, droop: float, segs: int, phase: float = 0.0) -> list[tuple]:
    ox, oy, oz = origin
    tris = []
    for i in range(count):
        yaw = phase + i / count * math.tau + (i % 2) * 0.10
        cs, sn = math.cos(yaw), math.sin(yaw)
        v_scale = 0.94 + (i % 3) * 0.05
        L = length * v_scale
        stations = []
        for s in range(segs + 1):
            u = s / segs
            # Smooth rounded palm arch with pronounced downward-hanging leaflet tip (u > 0.65)
            rr = L * (0.88 * math.sin(u * math.pi * 0.58) + 0.12 * u)
            yy = oy + math.sin(u * math.pi * 0.52) * rise - (u ** 2.15) * droop
            # Rounded broad fan silhouette (full across u=0.2..0.8, tapering softly at tip)
            ww = width * math.sin(min(1.0, u * 1.15) * math.pi * 0.88) * (1.0 - 0.25 * u * u) + 0.04
            fold = 0.14 * ww
            stations.append((rr, yy, ww, fold))

        def wp(rr: float, yy: float, lat: float) -> tuple[float, float, float]:
            return (ox + rr * cs - lat * sn, yy, oz + rr * sn + lat * cs)

        for s in range(segs):
            r0, y0, w0, f0 = stations[s]
            r1, y1, w1, f1 = stations[s + 1]
            l0, m0, rt0 = wp(r0, y0 - f0, -w0), wp(r0, y0 + f0 * 0.5, 0.0), wp(r0, y0 - f0, w0)
            l1, m1, rt1 = wp(r1, y1 - f1, -w1), wp(r1, y1 + f1 * 0.5, 0.0), wp(r1, y1 - f1, w1)
            tris.append((l0, m0, m1))
            tris.append((l0, m1, l1))
            tris.append((m0, rt0, rt1))
            tris.append((m0, rt1, m1))
    return tris


def _eval_strands(origin: list[float], count: int, inner_r: float, outer_r: float,
                  top_y: float, arch: float, bot_y: float, width: float, segs: int, phase: float = 0.0) -> list[tuple]:
    ox, _, oz = origin
    tris = []
    for i in range(count):
        yaw = phase + i / count * math.tau + math.sin(i * 2.1) * 0.08
        cs, sn = math.cos(yaw), math.sin(yaw)
        # Varied natural drop height (1.2m - 2.0m above ground/water)
        drop = bot_y + (i % 4) * 0.22
        r_end = outer_r * (0.88 + (i % 3) * 0.08)
        twist = 0.55 if (i % 2 == 0) else -0.55
        ct, st_ang = math.cos(twist), math.sin(twist)
        pts = []
        for s in range(segs + 1):
            u = s / segs
            # Fountain trajectory: rises out in a graceful arch, then hangs vertically to `drop` (1.2-2.0m)
            rr = inner_r + (r_end - inner_r) * (1.0 - (1.0 - u) ** 1.7)
            yy = top_y * (1.0 - u ** 1.45) + drop * (u ** 1.45) + math.sin(u * math.pi) * arch * (1.0 - u * 0.65)
            ww = width * (0.45 + 0.65 * math.sin(u * math.pi * 0.75)) * (1.0 - 0.72 * u) + 0.015
            pts.append((rr, yy, ww))

        def wp(rr: float, yy: float, off: float) -> tuple[float, float, float]:
            # Slight twist off-tangent so slender strands stay visible from side & top views
            rx_d = off * st_ang * 0.35
            tz_d = off * ct
            return (ox + (rr + rx_d) * cs - tz_d * sn, yy, oz + (rr + rx_d) * sn + tz_d * cs)

        for s in range(segs):
            r0, y0, w0 = pts[s]
            r1, y1, w1 = pts[s + 1]
            a0, b0 = wp(r0, y0, -w0), wp(r0, y0, w0)
            a1, b1 = wp(r1, y1, -w1), wp(r1, y1, w1)
            tris.append((a0, b0, b1))
            tris.append((a0, b1, a1))
    return tris


def _eval_spray(
    origin: list[float],
    direction: list[float],
    length: float,
    width: float,
    arch: float,
    droop: float,
    pairs: int,
    seed: int = 1,
) -> list[tuple]:
    """Arching layered botanical foliage spray (odd-pinnate compound leaf plume / feathery bough)."""
    ox, oy, oz = origin
    dx, dy, dz = direction
    dl = math.hypot(dx, dy, dz) or 1.0
    dx, dy, dz = dx / dl, dy / dl, dz / dl
    # Horizontal right vector perpendicular to spray axis
    hl = math.hypot(dx, dz)
    if hl > 1e-4:
        rx, rz = -dz / hl, dx / hl
    else:
        rx, rz = 1.0, 0.0
    # Local up orthogonal to forward & right
    ux = -dy * (dx / hl) if hl > 1e-4 else 0.0
    uy = hl if hl > 1e-4 else 1.0
    uz = -dy * (dz / hl) if hl > 1e-4 else 0.0

    def pt(s: float, lat: float, up_off: float) -> tuple[float, float, float]:
        dist = s * length
        lift = math.sin(s * math.pi) * arch - (s ** 2.0) * droop
        px = ox + dx * dist + rx * lat + ux * up_off
        py = oy + dy * dist + lift + uy * up_off
        pz = oz + dz * dist + rz * lat + uz * up_off
        return (px, py, pz)

    tris: list[tuple] = []
    # Main arched compound-leaf rachis with dihedral V-fold (3D volume from side, below, and above)
    segs = max(2, pairs)
    stations = []
    for k in range(segs + 1):
        s = k / segs
        w = width * (0.28 + 0.85 * math.sin(min(1.0, s * 1.12) * math.pi * 0.90)) * (1.0 - 0.18 * s * s)
        fold = 0.20 * w
        stations.append((s, w, fold))
    for k in range(segs):
        s0, w0, f0 = stations[k]
        s1, w1, f1 = stations[k + 1]
        l0, m0, r0 = pt(s0, -w0, -f0), pt(s0, 0.0, f0 * 0.55), pt(s0, w0, -f0)
        l1, m1, r1 = pt(s1, -w1, -f1), pt(s1, 0.0, f1 * 0.55), pt(s1, w1, -f1)
        tris.append((l0, m0, m1))
        tris.append((l0, m1, l1))
        tris.append((m0, r0, r1))
        tris.append((m0, r1, m1))
    # Crossed angled secondary pinnate leaflet sub-fans along the plume for volumetric 3D fullness!
    for k in range(pairs):
        s_mid = (k + 0.45) / pairs
        env = math.sin(min(1.0, s_mid * 1.08) * math.pi * 0.92)
        pw = width * (0.68 + 0.18 * math.sin(seed * 1.7 + k * 2.3)) * env
        ph = width * 0.36 * env
        tilt = (0.22 if k % 2 == 0 else -0.22) * pw
        p_a = pt(max(0.0, s_mid - 0.14), -pw * 0.92, -ph * 0.45 + tilt * 0.35)
        p_b = pt(min(1.0, s_mid + 0.18), 0.0, ph * 0.72)
        p_c = pt(max(0.0, s_mid - 0.14), pw * 0.92, -ph * 0.45 - tilt * 0.35)
        p_d = pt(min(1.0, s_mid + 0.24), 0.0, -ph * 0.22)
        tris.append((p_a, p_b, p_d))
        tris.append((p_b, p_c, p_d))
    return tris


def _eval_blossom(pts: list[list[float]], style: str) -> list[tuple]:
    """Botanical flower clusters: 'axil' (Osmanthus nestled star specks) or 'panicle' (Pagoda upright cream plumes)."""
    tris: list[tuple] = []
    for idx, (x, y, z, r) in enumerate(pts):
        ang = idx * 1.6180339 * math.tau
        ca, sa = math.cos(ang), math.sin(ang)
        if style == 'panicle':
            # Upright-arching conical terminal flower panicle (crossed serrated 3D pyramid + crown tip)
            h = r * 1.65
            w = r * 0.56
            lean_x = ca * r * 0.22
            lean_z = sa * r * 0.22
            top = (x + lean_x, y + h, z + lean_z)
            bot = (x, y - r * 0.12, z)
            mid_y = y + h * 0.42
            for k in range(3):
                a0 = ang + k * (math.tau / 3.0)
                a1 = ang + (k + 1) * (math.tau / 3.0)
                p0 = (x + math.cos(a0) * w, mid_y, z + math.sin(a0) * w)
                p1 = (x + math.cos(a1) * w, mid_y, z + math.sin(a1) * w)
                tris.append((p0, p1, top))
                tris.append((bot, p1, p0))
        else:
            # Osmanthus axillary floret cluster: compact 8-tri organic faceted blossom puff tucked in foliage
            h = r * 0.72
            top = (x, y + h, z)
            bot = (x, y - h * 0.65, z)
            ring = [
                (x + math.cos(ang + k * (math.tau / 4.0)) * r, y + (0.08 * r if k % 2 == 0 else -0.06 * r), z + math.sin(ang + k * (math.tau / 4.0)) * r)
                for k in range(4)
            ]
            for k in range(4):
                kn = (k + 1) % 4
                tris.append((ring[k], ring[kn], top))
                tris.append((bot, ring[kn], ring[k]))
    return tris


def _eval_canopy(
    lobes: list[list[float]],
    cards_per_lobe: int,
    card_size: float,
    core_scale: float,
    seed: int = 1,
) -> list[tuple]:
    """Volumetric 3D V-folded alpha-cutout botanical leaf-cluster shell around organic crown lobes."""
    tris: list[tuple] = []
    golden = 2.39996323
    for li, (px, py, pz, rx, ry, rz) in enumerate(lobes):
        if core_scale > 0.05:
            tris.extend(_eval_blob(rx * core_scale, ry * core_scale, rz * core_scale, px, py, pz, li * 0.7, seed + li * 13, 0, 0.12))
        for k in range(cards_per_lobe):
            u = (k + 0.5) / cards_per_lobe
            vy = 1.0 - 2.0 * u
            rad_xz = math.sqrt(max(0.0, 1.0 - vy * vy))
            ang = k * golden + li * 1.9 + seed * 0.37
            ux, uz = math.cos(ang) * rad_xz, math.sin(ang) * rad_xz
            # Clamp card centers strictly inside 18%..76% lobe radius -> ZERO floating detached sky cards!
            shell = 0.18 + 0.58 * (((k * 7 + li * 3 + seed) % 11) / 10.0)
            cx = px + ux * rx * shell
            cy = py + vy * ry * shell
            cz = pz + uz * rz * shell
            nl = math.hypot(ux, vy, uz) or 1.0
            nx, ny, nz = ux / nl, vy / nl, uz / nl
            tx, ty, tz = -nz, 0.0, nx
            tl = math.hypot(tx, tz)
            if tl < 1e-3:
                tx, ty, tz = 1.0, 0.0, 0.0
            else:
                tx, tz = tx / tl, tz / tl
            bx = ny * tz - nz * ty
            by = nz * tx - nx * tz
            bz = nx * ty - ny * tx
            spin = (k * 1.13 + li * 0.77 + seed) % math.tau
            cs, sn = math.cos(spin), math.sin(spin)
            ax, ay, az = tx * cs + bx * sn, ty * cs + by * sn, tz * cs + bz * sn
            cx2, cy2, cz2 = -tx * sn + bx * cs, -ty * sn + by * cs, -tz * sn + bz * cs
            # Tilt alternate cards 28-deg across tangent so outer edges read as bushy 3D tufts (zero crescent slits!)
            tilt = ((k % 3) - 1) * 0.48
            ct, st = math.cos(tilt), math.sin(tilt)
            cx2, cy2, cz2 = cx2 * ct + nx * st, cy2 * ct + ny * st, cz2 * ct + nz * st
            sz = card_size * (0.80 + 0.36 * math.sin(seed * 1.3 + li * 2.1 + k * 1.7) * 0.5 + 0.18)
            hw = sz * 0.50
            hh = sz * 0.48
            fold = sz * 0.20
            tl_p = (cx - ax * hw + cx2 * hh - nx * fold, cy - ay * hw + cy2 * hh - ny * fold, cz - az * hw + cz2 * hh - nz * fold)
            tm_p = (cx + cx2 * hh + nx * fold * 0.5, cy + cy2 * hh + ny * fold * 0.5, cz + cz2 * hh + nz * fold * 0.5)
            tr_p = (cx + ax * hw + cx2 * hh - nx * fold, cy + ay * hw + cy2 * hh - ny * fold, cz + az * hw + cz2 * hh - nz * fold)
            bl_p = (cx - ax * hw - cx2 * hh - nx * fold, cy - ay * hw - cy2 * hh - ny * fold, cz - az * hw - cz2 * hh - nz * fold)
            bm_p = (cx - cx2 * hh + nx * fold * 0.5, cy - cy2 * hh + ny * fold * 0.5, cz - cz2 * hh + nz * fold * 0.5)
            br_p = (cx + ax * hw - cx2 * hh - nx * fold, cy + ay * hw - cy2 * hh - ny * fold, cz + az * hw - cz2 * hh - nz * fold)
            tris.append((bl_p, bm_p, tm_p))
            tris.append((bl_p, tm_p, tl_p))
            tris.append((bm_p, br_p, tr_p))
            tris.append((bm_p, tr_p, tm_p))
    return tris


def _eval_firtiers(tiers: list[list[float]], top_y: float, seed: int = 1) -> list[tuple]:
    """TRUE 3D X-crossed J-curved drooping-to-upturned needle-spray whorls for authentic lush Chinese Fir."""
    tris: list[tuple] = []
    c_roll, s_roll = math.cos(0.733), math.sin(0.733)  # +/-42 deg X-cross around bough spine
    for ti, (y, r, count, droop, bough_w) in enumerate(tiers):
        n_boughs = int(count)
        yaw0 = ti * 0.89 + seed * 0.13 + math.sin(ti * 2.1) * 0.18
        for k in range(n_boughs):
            ang = yaw0 + (k / n_boughs) * math.tau + math.sin(seed + ti * 3.1 + k * 1.9) * 0.14
            cs, sn = math.cos(ang), math.sin(ang)
            rl = r * (0.74 + 0.30 * (0.5 + 0.5 * math.sin(seed * 1.7 + ti * 2.9 + k * 3.3)))
            hw = bough_w * (0.86 + 0.24 * math.cos(ti * 1.7 + k * 2.3))
            y_jit = math.sin(ti * 4.3 + k * 2.7) * 0.10
            r0, r1, r2 = 0.06, rl * 0.56, rl * 1.03
            y0 = y + y_jit + 0.08
            y1 = y + y_jit - droop * 0.82
            y2 = y + y_jit - droop * 0.34 + 0.24
            for sgn in (1.0, -1.0):
                lx, ly, lz = -sn * c_roll, sgn * s_roll, cs * c_roll
                w0, w1, w2 = hw * 0.52, hw * 0.98, hw * 0.42
                b_l = (cs * r0 - lx * w0, y0 - ly * w0, sn * r0 - lz * w0)
                b_r = (cs * r0 + lx * w0, y0 + ly * w0, sn * r0 + lz * w0)
                m_l = (cs * r1 - lx * w1, y1 - ly * w1, sn * r1 - lz * w1)
                m_r = (cs * r1 + lx * w1, y1 + ly * w1, sn * r1 + lz * w1)
                t_l = (cs * r2 - lx * w2, y2 - ly * w2, sn * r2 - lz * w2)
                t_r = (cs * r2 + lx * w2, y2 + ly * w2, sn * r2 + lz * w2)
                tris.extend([
                    (b_l, b_r, m_r), (b_l, m_r, m_l),
                    (m_l, m_r, t_r), (m_l, t_r, t_l),
                ])
    apex_bot = max(tiers[-1][0] - 0.30, top_y - 1.10) if tiers else top_y - 1.0
    apex_w = 0.26
    for k in range(2):
        a = k * (math.pi * 0.5) + 0.35
        cs, sn = math.cos(a), math.sin(a)
        bl = (-cs * apex_w, apex_bot, -sn * apex_w)
        br = (cs * apex_w, apex_bot, sn * apex_w)
        tr = (cs * 0.03, top_y, sn * 0.03)
        tl = (-cs * 0.03, top_y, -sn * 0.03)
        tris.append((bl, br, tr))
        tris.append((bl, tr, tl))
    return tris


def _eval_curtain(items: list[list[float]]) -> list[tuple]:
    """Crossed alpha-cutout hanging aerial-root curtains (2 crossed quads = 4 tris per curtain)."""
    tris: list[tuple] = []
    for idx, (x, top_y, z, width, drop) in enumerate(items):
        hw = width * 0.5
        bot_y = top_y - drop
        ang0 = idx * 0.95
        for p in range(2):
            ang = ang0 + p * (math.pi * 0.5)
            cs, sn = math.cos(ang), math.sin(ang)
            tl = (x - cs * hw, top_y, z - sn * hw)
            tr = (x + cs * hw, top_y, z + sn * hw)
            bl = (x - cs * hw * 1.06, bot_y, z - sn * hw * 1.06)
            br = (x + cs * hw * 1.06, bot_y, z + sn * hw * 1.06)
            tris.append((bl, br, tr))
            tris.append((bl, tr, tl))
    return tris


def _eval_panicles(pts: list[list[float]]) -> list[tuple]:
    """Outward-tilted nodding feathery alpha-cutout conical flower panicle cards (花穗, 4 tris per panicle)."""
    tris: list[tuple] = []
    for idx, (x, y, z, size) in enumerate(pts):
        hw = size * 0.54
        h = size * 1.12
        rl = math.hypot(x, z) or 1.0
        ox, oz = x / rl, z / rl
        tilt = 0.42 + 0.14 * math.sin(idx * 2.1)
        ax, ay, az = ox * tilt, math.sqrt(max(0.2, 1.0 - tilt * tilt)), oz * tilt
        ang0 = idx * 1.25
        for p in range(2):
            ang = ang0 + p * (math.pi * 0.5)
            cs, sn = math.cos(ang), math.sin(ang)
            bx, by, bz = cs, -ox * cs * tilt * 0.5 - oz * sn * tilt * 0.5, sn
            bl = (x - bx * hw, y - by * hw - size * 0.12, z - bz * hw)
            br = (x + bx * hw, y + by * hw - size * 0.12, z + bz * hw)
            tr = (x + ax * h + bx * hw * 0.88, y + ay * h + by * hw * 0.88, z + az * h + bz * hw * 0.88)
            tl = (x + ax * h - bx * hw * 0.88, y + ay * h - by * hw * 0.88, z + az * h - bz * hw * 0.88)
            tris.append((bl, br, tr))
            tris.append((bl, tr, tl))
    return tris


def _eval_part_tris(part: dict) -> tuple[list[tuple], bool]:
    op = part['op']
    if op == 'tube':
        return _eval_tube(part['pts'], part['sides'], part.get('flute'), part.get('fin'), bool(part.get('smooth'))), True
    if op == 'bundles':
        return _eval_bundles(part['clusters']), True
    if op == 'curtain':
        return _eval_curtain(part['items']), True
    if op == 'blob':
        rx, ry, rz = part['r']
        px, py, pz = part['p']
        return _eval_blob(rx, ry, rz, px, py, pz, part['yaw'], part['seed'], part['subdiv'], part.get('jitter', 0.15)), False
    if op == 'canopy':
        return _eval_canopy(part['lobes'], part['cardsPerLobe'], part['cardSize'], part.get('coreScale', 0.0), part.get('seed', 1)), False
    if op == 'firtiers':
        return _eval_firtiers(part['tiers'], part['topY'], part.get('seed', 1)), False
    if op == 'panicles':
        return _eval_panicles(part['pts']), False
    if op == 'whorl':
        return _eval_whorl(part['y'], part['r'], part['thick'], part['lift'], part['lobes'], part['yaw'], part['seed']), False
    if op == 'fronds':
        return _eval_fronds(part['origin'], part['count'], part['length'], part['width'], part['rise'], part['droop'], part['segs'], part.get('phase', 0.0)), False
    if op == 'strands':
        return _eval_strands(part['origin'], part['count'], part['innerR'], part['outerR'], part['topY'], part['arch'], part['botY'], part['width'], part['segs'], part.get('phase', 0.0)), False
    if op == 'spray':
        return _eval_spray(part['origin'], part['dir'], part['length'], part['width'], part['arch'], part['droop'], part['pairs'], part.get('seed', 1)), False
    if op == 'blossom':
        return _eval_blossom(part['pts'], part.get('style', 'axil')), False
    raise ValueError(f'Unknown op: {op}')


def _lerp_color(c0: tuple[float, float, float], c1: tuple[float, float, float], t: float) -> tuple[float, float, float]:
    u = max(0.0, min(1.0, t))
    return (c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u)


def _tri_normal(a: tuple, b: tuple, c: tuple) -> tuple[float, float, float]:
    abx, aby, abz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    acx, acy, acz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx = aby * acz - abz * acy
    ny = abz * acx - abx * acz
    nz = abx * acy - aby * acx
    ln = math.hypot(nx, ny, nz) or 1.0
    return (nx / ln, ny / ln, nz / ln)


def build_lod_arrays(spec: dict, lod: str = 'near', variant_idx: int | None = None) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    evaluated = []
    crown_ys = []
    for part in spec[lod]:
        tris, is_wood = _eval_part_tris(part)
        evaluated.append((part, tris, is_wood))
        if not is_wood:
            for a, b, c in tris:
                crown_ys.extend((a[1], b[1], c[1]))
    c_ymin = min(crown_ys) if crown_ys else 0.0
    c_yspan = max(0.5, (max(crown_ys) - c_ymin)) if crown_ys else 1.0

    all_pos, all_col = [], []
    for part, tris, is_wood in evaluated:
        if not tris:
            continue
        lo, mid, hi = hex_rgb(part['dark']), hex_rgb(part['c']), hex_rgb(part['lit'])
        if is_wood:
            ys = [(a[1] + b[1] + c[1]) / 3.0 for a, b, c in tris]
            w_min, w_span = min(ys), max(0.2, max(ys) - min(ys))
            for (a, b, c), ym in zip(tris, ys):
                nx, ny, nz = _tri_normal(a, b, c)
                sun = max(0.0, min(1.0, (-0.45 * nx + 0.35 * ny + 0.55 * nz) * 0.5 + 0.5))
                t = 0.45 * ((ym - w_min) / w_span) + 0.55 * sun
                rgb = _lerp_color(lo, mid, t * 2.0) if t < 0.5 else _lerp_color(mid, hi, (t - 0.5) * 2.0)
                all_pos.extend((a, b, c))
                all_col.extend((rgb, rgb, rgb))
        else:
            # Global crown height + outward normal Y shading: crown underside is 1 stop darker than top,
            # and overlapping blobs blend seamlessly into one continuous organic volume!
            for a, b, c in tris:
                ym = (a[1] + b[1] + c[1]) / 3.0
                _, ny, _ = _tri_normal(a, b, c)
                h_t = max(0.0, min(1.0, (ym - c_ymin) / c_yspan))
                n_t = ny * 0.5 + 0.5
                t = max(0.0, min(1.0, 0.58 * h_t + 0.42 * n_t))
                rgb = _lerp_color(lo, mid, t * 2.0) if t < 0.5 else _lerp_color(mid, hi, (t - 0.5) * 2.0)
                all_pos.extend((a, b, c))
                all_col.extend((rgb, rgb, rgb))

    pos = np.asarray(all_pos, dtype=np.float32)
    col = np.asarray(all_col, dtype=np.float32)
    if variant_idx is not None:
        var = spec['variants'][variant_idx % len(spec['variants'])]
        sx, sy, sz = var['scale']
        pos[:, 0] *= sx
        pos[:, 1] *= sy
        pos[:, 2] *= sz
        lean = float(var['lean'])
        if abs(lean) > 1e-4:
            cl, sl = math.cos(lean), math.sin(lean)
            above = pos[:, 1] > 0.0
            x_new = pos[above, 0] * cl + pos[above, 1] * sl
            y_new = -pos[above, 0] * sl + pos[above, 1] * cl
            pos[above, 0], pos[above, 1] = x_new, y_new
        col = np.clip(col * np.asarray(var['tint'], dtype=np.float32), 0.0, 1.0)

    v0, v1, v2 = pos[0::3], pos[1::3], pos[2::3]
    fn = np.cross(v1 - v0, v2 - v0)
    fl = np.linalg.norm(fn, axis=1, keepdims=True)
    fn = fn / np.maximum(fl, 1e-9)
    nrm = np.repeat(fn, 3, axis=0).astype(np.float32)
    return pos, nrm, col


_SPEC_BY_NAME: dict[str, dict] | None = None


def emit_landmark_tree(
    model,
    species_name: str,
    x: float,
    y: float,
    z: float,
    scale: float = 1.0,
    y_scale: float | None = None,
    yaw: float = 0.0,
    variant_idx: int = 0,
    wood_mat: str = 'wood',
    leaf_mat: str = 'leaf',
    pod_mat: str | None = None,
    collide_trunk: bool = True,
    lean_override: float | None = None,
    clip_local_z: tuple[float, float] | None = None,
) -> None:
    """Emit a reusable multi-LOD procedural tree from `trees.py` into a LandmarkModel."""
    global _SPEC_BY_NAME
    if _SPEC_BY_NAME is None:
        _SPEC_BY_NAME = {s['name']: s for s in build_species_specs()}
    spec = _SPEC_BY_NAME[species_name]
    var = spec['variants'][variant_idx % len(spec['variants'])]
    lod_key = 'near' if getattr(model, 'detail', True) else 'mid'
    sx = scale * var['scale'][0]
    sy = (y_scale if y_scale is not None else scale) * var['scale'][1]
    sz = scale * var['scale'][2]
    # Positive lean tilts +X crown across the road in local +X direction before yaw rotation
    lean = float(lean_override) if lean_override is not None else float(var['lean'])
    cl, sl = math.cos(lean), math.sin(lean)
    cy_v, sy_v = math.cos(yaw), math.sin(yaw)

    buckets: dict[str, tuple[list, list]] = {}

    def add_tri(mat_name: str, wtri: list[tuple[float, float, float]], is_wood_tri: bool = False) -> None:
        if clip_local_z is not None:
            z_lo, z_hi = clip_local_z
            # Pull clipped back-side limbs well inside the foliage boundary so zero wood tips protrude
            if is_wood_tri:
                z_lo_w, z_hi_w = z_lo + 1.15, z_hi - 1.15
                if any(pt[2] < z_lo_w or pt[2] > z_hi_w for pt in wtri):
                    wtri = [(pt[0], pt[1], min(z_hi_w, max(z_lo_w, pt[2]))) for pt in wtri]
            elif any(pt[2] < z_lo or pt[2] > z_hi for pt in wtri):
                wtri = [(pt[0], pt[1], min(z_hi, max(z_lo, pt[2]))) for pt in wtri]
        v_list, f_list = buckets.setdefault(mat_name, ([], []))
        base_idx = len(v_list)
        v_list.extend(wtri)
        f_list.append([base_idx, base_idx + 1, base_idx + 2])

    for part in spec[lod_key]:
        # On wall-adjacent street trees (`clip_local_z`), prune back-facing wall-side limbs (`vx < -0.5`) cleanly
        if clip_local_z is not None and part['op'] == 'tube' and part['pts'][0][1] > 1.0 and part['pts'][-1][0] < -0.5:
            continue
        tris, is_wood = _eval_part_tris(part)
        is_pod = (not is_wood) and (
            part['op'] in ('blossom', 'panicles')
            or part.get('c') in (PALETTE['bischofiaPod']['c'], PALETTE['elaeocarpusRed']['c'])
        )
        mat_name = wood_mat if is_wood else (pod_mat if (is_pod and pod_mat) else leaf_mat)
        for tri in tris:
            wtri = []
            for vx, vy, vz in tri:
                # Keep foot of trunk anchored within [-0.18m, 0m] below local datum so grounding audit passes 0 sink/float
                vy_c = max(-0.18, vy * sy)
                vx_c, vz_c = vx * sx, vz * sz
                if vy <= 0.02:
                    lx, ly = vx_c, vy_c
                else:
                    # Lean pivots smoothly from ground base y=0 so root base never lifts off the ground!
                    lx = vx_c * cl + vy_c * sl
                    ly = -vx_c * sl + vy_c * cl
                wx = lx * cy_v + vz_c * sy_v + x
                wz = -lx * sy_v + vz_c * cy_v + z
                wtri.append((wx, ly + y, wz))
            add_tri(mat_name, wtri, is_wood)

    for mat_name, (v_list, f_list) in buckets.items():
        if f_list:
            model.mesh(v_list, f_list, mat_name, collide=False)
    if collide_trunk:
        # Compact foot collider tucked inside the 0.7m trunk base (never protruding visually beside leaning trunks!)
        model.box(x, y - 0.14, z, 0.30 * scale, 0.55 * scale, 0.30 * scale, wood_mat, True)


# IDOK-227: runtime street trees read as "too low, blocking the view" at walking eye height.
# At least double both the clear trunk (ground → first scaffold branch) and the lowest foliage
# of the low-branching broadleaf street species: the crown is lifted rigidly by
# max(branch, crownStart) * (factor - 1) and the trunk below the branch point is stretched to
# meet it. 黄葛榕 (virens) already clears 6 m and stays as is. Landmark trees keep the
# photo-matched base specs (`emit_landmark_tree`); only the scattered runtime trees are raised.
CROWN_RAISE_FACTOR = 2.0
CROWN_BRANCH_POINT = {
    'camphor': 2.5, 'banyan': 1.32, 'osmanthus': 1.22,
    'bischofia': 2.8, 'elaeocarpus': 2.2, 'ginkgo': 2.6,
}
FOLIAGE_OPS = ('blob', 'whorl', 'fronds', 'strands', 'spray', 'blossom', 'canopy', 'firtiers', 'panicles')


def crown_start(parts: list[dict]) -> float:
    fol = [p for p in parts if p['op'] in FOLIAGE_OPS]
    pos, _, _ = build_lod_arrays({'near': fol, 'variants': [{'scale': [1, 1, 1], 'lean': 0, 'tint': [1, 1, 1]}]}, 'near', variant_idx=0)
    return float(pos[:, 1].min())


def _raise_y(y: float, branch: float, lift: float) -> float:
    if y <= 0.0:
        return y
    if y < branch:
        return y * (branch + lift) / branch
    return y + lift


def _raise_part(part: dict, branch: float, lift: float) -> dict:
    out = json.loads(json.dumps(part))
    ry = lambda y: round(_raise_y(y, branch, lift), 4)
    op = out['op']
    if op == 'tube':
        out['pts'] = [[x, ry(y), z, r] for x, y, z, r in out['pts']]
    elif op == 'blob':
        out['p'][1] = ry(out['p'][1])
    elif op == 'bundles':
        for cl in out['clusters']:
            cl['p'][1] = ry(cl['p'][1])
    elif op == 'curtain':
        out['items'] = [[x, ry(y), z, w, d] for x, y, z, w, d in out['items']]
    elif op == 'canopy':
        out['lobes'] = [[px, ry(py), pz, rx, ry_, rz] for px, py, pz, rx, ry_, rz in out['lobes']]
    elif op == 'firtiers':
        out['tiers'] = [[ry(y), r, c, dr, bw] for y, r, c, dr, bw in out['tiers']]
        out['topY'] = ry(out['topY'])
    elif op == 'panicles':
        out['pts'] = [[x, ry(y), z, s] for x, y, z, s in out['pts']]
    elif op == 'whorl':
        out['y'] = ry(out['y'])
    elif op == 'spray':
        out['origin'][1] = ry(out['origin'][1])
    elif op == 'blossom':
        out['pts'] = [[x, ry(y), z, r] for x, y, z, r in out['pts']]
    elif op in ('fronds', 'strands'):
        lift = ry(out['origin'][1]) - out['origin'][1]
        out['origin'][1] += lift
        for key in ('topY', 'botY'):
            if key in out:
                out[key] += lift
    return out


def raise_street_crowns(specs: list[dict], factor: float = CROWN_RAISE_FACTOR) -> list[dict]:
    out = []
    for spec in specs:
        branch = CROWN_BRANCH_POINT.get(spec['name'])
        if branch is None:
            out.append(spec)
            continue
        lift = max(branch, crown_start(spec['near'])) * (factor - 1.0)
        out.append({**spec, **{lod: [_raise_part(p, branch, lift) for p in spec[lod]] for lod in ('near', 'mid', 'far')}})
    return out


def runtime_species_specs() -> list[dict]:
    return raise_street_crowns(build_species_specs())


def write_specs_json(out_path: Path = OUT_JSON) -> list[dict]:
    specs = runtime_species_specs()
    payload = {'version': 2, 'species': specs}
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    return specs


def main() -> None:
    specs = write_specs_json()
    print(f'Wrote {OUT_JSON} ({OUT_JSON.stat().st_size:,} bytes, {len(specs)} species)')
    for s in specs:
        p0, _, _ = build_lod_arrays(s, 'near')
        p1, _, _ = build_lod_arrays(s, 'mid')
        p2, _, _ = build_lod_arrays(s, 'far')
        w = float(max(p0[:, 0].max() - p0[:, 0].min(), p0[:, 2].max() - p0[:, 2].min()))
        h = float(p0[:, 1].max())
        base_mask = np.abs(p0[:, 1]) < 0.35
        bd = float(max(np.ptp(p0[base_mask, 0]), np.ptp(p0[base_mask, 2]))) if np.any(base_mask) else 0.0
        print(f"  [{s['id']:2d}] {s['name']:12s} ({s['zh']:10s})  H={h:5.1f}m  W={w:5.1f}m  baseD={bd:4.2f}m  tris near={len(p0)//3:3d} mid={len(p1)//3:3d} far={len(p2)//3:2d}")


if __name__ == '__main__':
    main()
