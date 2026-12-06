import json
import math
import unittest
import numpy as np
from shapely import STRtree
from shapely.geometry import LineString

from road_profile import profile
from scatter import CONFIG, _bank_profile, _road_weights
from trees import CROWN_BRANCH_POINT, OUT_JSON, build_lod_arrays, build_species_specs, crown_start, runtime_species_specs


class TreeGeneratorTests(unittest.TestCase):
    def test_species_alignment_and_variants(self):
        specs = build_species_specs()
        self.assertEqual([s['name'] for s in specs], CONFIG['species'])
        self.assertEqual(len(specs), 12)
        for spec in specs:
            self.assertGreaterEqual(len(spec['variants']), 3)
            if spec['name'] in ('banyan', 'conifer', 'osmanthus', 'pagoda'):
                self.assertGreaterEqual(len(spec['variants']), 4, f"{spec['name']} needs >=4 distinct variants")
            for name, weights in CONFIG['weights'].items():
                self.assertEqual(len(weights), len(specs), name)
            for name, weights in CONFIG['classWeights'].items():
                self.assertEqual(len(weights), len(specs), name)
            for name, weights in CONFIG['roadSpecies'].items():
                self.assertEqual(len(weights), len(specs), name)

    def test_three_lods_and_botanical_proportions(self):
        specs = {s['name']: s for s in build_species_specs()}
        for name, spec in specs.items():
            n0, _, c0 = build_lod_arrays(spec, 'near', variant_idx=0)
            n1, _, _ = build_lod_arrays(spec, 'mid', variant_idx=1)
            n2, _, _ = build_lod_arrays(spec, 'far', variant_idx=2)
            t0, t1, t2 = len(n0) // 3, len(n1) // 3, len(n2) // 3
            self.assertGreater(t0, t1, name)
            self.assertGreater(t1, t2, name)
            self.assertLessEqual(t2, 72, name)
            self.assertTrue(((c0 >= 0.0) & (c0 <= 1.0)).all(), name)
            if name != 'shrub':
                self.assertLessEqual(float(n0[:, 1].min()), -1.4, f'{name} trunk must extend underground for slopes')
                h = float(n0[:, 1].max())
                t0_pts = spec['near'][0]['pts']
                core_d = 2.0 * next(pt[3] for pt in t0_pts if abs(pt[1]) < 0.05)
                self.assertGreaterEqual(core_d, h * 0.05, f'{name} trunk baseD={core_d:.2f} < 0.05*H')

        # Quantitative species shape invariants finalized in IDOK-71 review
        def crown_metrics(sp):
            fol = [p for p in sp['near'] if p['op'] in ('blob', 'whorl', 'fronds', 'strands', 'spray', 'blossom', 'canopy', 'firtiers', 'panicles')]
            fp, _, _ = build_lod_arrays(dict(sp, near=fol), 'near', variant_idx=0)
            p_all, _, _ = build_lod_arrays(sp, 'near', variant_idx=0)
            cy0, cy1 = float(fp[:, 1].min()), float(fp[:, 1].max())
            cw = float(max(np.ptp(fp[:, 0]), np.ptp(fp[:, 2])))
            base = p_all[(p_all[:, 1] >= -0.05) & (p_all[:, 1] <= 0.25) & (np.abs(p_all[:, 0]) < 1.2) & (np.abs(p_all[:, 2]) < 1.2)]
            bd = float(max(np.ptp(base[:, 0]), np.ptp(base[:, 2])))
            return float(p_all[:, 1].max()), cy0, cy1 - cy0, cw, bd

        h, cy0, ch, cw, _ = crown_metrics(specs['camphor'])
        self.assertGreaterEqual(cw, ch, 'camphor crown width must be >= crown height')
        self.assertTrue(2.4 <= cy0 <= 3.1, f'camphor crown start={cy0:.2f}')

        h, _, ch, cw, bd = crown_metrics(specs['banyan'])
        self.assertTrue(1.2 <= bd <= 2.0, f'banyan multi-stem baseD={bd:.2f}')
        self.assertTrue(1.3 <= cw / ch <= 1.65, f'banyan cW/cH={cw / ch:.2f}')

        h, cy0, ch, cw, _ = crown_metrics(specs['osmanthus'])
        self.assertLessEqual(cy0, 1.65, f'osmanthus low crown start={cy0:.2f}')
        self.assertGreaterEqual(ch / h, 0.70, f'osmanthus crown height ratio={ch / h:.2f}')

        h, _, _, cw, _ = crown_metrics(specs['conifer'])
        self.assertTrue(0.24 <= cw / h <= 0.34, f'conifer W:H={cw / h:.2f}')

        h, _, _, cw, _ = crown_metrics(specs['elaeocarpus'])
        self.assertTrue(1.8 <= h / cw <= 2.25, f'elaeocarpus H:W={h / cw:.2f}')

        _, cy0, _, _, _ = crown_metrics(specs['willow'])
        self.assertTrue(1.0 <= cy0 <= 2.0, f'willow strand drop={cy0:.2f}')

        # IDOK-1038 Round-2 botanical invariants for rebuilt 4 species (banyan / conifer / osmanthus / pagoda)
        h, cy0, ch, cw, bd = crown_metrics(specs['pagoda'])
        self.assertTrue(3.2 <= cy0 <= 6.2, f'pagoda clear trunk start={cy0:.2f}')
        self.assertTrue(0.75 <= cw / h <= 1.05, f'pagoda broad umbrella W:H={cw / h:.2f}')
        self.assertTrue(any(p['op'] == 'canopy' and p.get('tile') == [3, 1] for p in specs['pagoda']['near']), 'pagoda must include airy pinnate leaf-cluster canopy')
        self.assertTrue(any(p['op'] == 'panicles' for p in specs['pagoda']['near']), 'pagoda must include terminal flower panicles')
        self.assertTrue(any(p['op'] == 'canopy' and p.get('tile') == [0, 2] for p in specs['osmanthus']['near']), 'osmanthus must include opposite-leaf blossom canopy')
        fir_tiers = sum(len(p['tiers']) for p in specs['conifer']['near'] if p['op'] == 'firtiers')
        self.assertGreaterEqual(fir_tiers, 12, 'conifer must have >=12 tiered needle-spray whorls')
        mid_fir_tiers = [t for p in specs['conifer']['mid'] if p['op'] == 'firtiers' for t in p['tiers']]
        self.assertGreaterEqual(len(mid_fir_tiers), 12, 'conifer mid-LOD must have >=12 dense overlapping tiers (no fishbone gaps)')
        max_mid_gap = max(b[0] - a[0] for a, b in zip(mid_fir_tiers, mid_fir_tiers[1:]))
        self.assertLessEqual(max_mid_gap, 1.15, f'conifer mid-LOD vertical tier gap {max_mid_gap:.2f}m > 1.15m')
        self.assertTrue(any(p['op'] == 'blob' for p in specs['conifer']['mid']), 'conifer mid-LOD must include recessed conical core')
        self.assertGreaterEqual(sum(1 for p in specs['banyan']['near'] if p.get('fin')), 5, 'banyan must include sculpted buttress root fins')
        self.assertTrue(any(p['op'] == 'curtain' for p in specs['banyan']['near']), 'banyan must include hanging aerial-root curtains')

    def test_runtime_street_crowns_raised_at_least_twice(self):
        # IDOK-227: runtime street trees must clear walking eye height.
        base = {s['name']: s for s in build_species_specs()}
        runtime = {s['name']: s for s in runtime_species_specs()}
        for name, spec in runtime.items():
            for lod in ('near', 'mid', 'far'):
                b0, _, _ = build_lod_arrays(base[name], lod, variant_idx=0)
                r0, _, _ = build_lod_arrays(spec, lod, variant_idx=0)
                self.assertAlmostEqual(float(r0[:, 1].min()), float(b0[:, 1].min()), delta=0.05, msg=f'{name} {lod} root depth')
                if name not in CROWN_BRANCH_POINT:
                    self.assertEqual(spec[lod], base[name][lod], f'{name} {lod} must stay unchanged')
                else:
                    self.assertEqual(len(r0), len(b0), f'{name} {lod} triangle count')
            if name in CROWN_BRANCH_POINT:
                before, after = crown_start(base[name]['near']), crown_start(spec['near'])
                self.assertGreaterEqual(after, 2.0 * before - 1e-3, f'{name} crown start {before:.2f} -> {after:.2f}')
                self.assertGreaterEqual(after, 2.4, name)

    def test_road_and_bank_species_mapping(self):
        line = LineString([(0, 0), (100, 0)])
        yiwu = profile(line, {'highway': 'secondary', 'name': '翊武路'}, STRtree([]), 221349755)
        xinyi = profile(line, {'highway': 'tertiary', 'name': '信义路'}, STRtree([]), 259011686)
        binjiang = profile(line, {'highway': 'secondary', 'name': '滨江路'}, STRtree([]))
        ronghu_n = profile(line, {'highway': 'pedestrian', 'name': '榕湖北路'}, STRtree([]))
        inferred_sec = profile(line, {'highway': 'secondary', 'name': '文明路'}, STRtree([]))
        self.assertEqual(_road_weights(yiwu)[7], 60)      # bischofia/koelreuteria dominant on Yiwu Rd
        self.assertEqual(_road_weights(xinyi)[2], 70)     # osmanthus dominant on Xinyi Rd
        self.assertEqual(_road_weights(binjiang)[0], 72)  # camphor tunnel on Binjiang Rd
        self.assertEqual(_road_weights(ronghu_n)[0], 64)  # camphor dominant along Ronghu North promenade
        self.assertEqual(_road_weights(inferred_sec), CONFIG['classWeights']['collector'])
        self.assertEqual(CONFIG['weights']['mixed'][9], 0)  # no stray yellow ginkgos in generic urban patches
        self.assertEqual(_bank_profile('杉湖', 'lake'), 'shan')
        self.assertEqual(_bank_profile('榕湖', 'lake'), 'ronghu')
        self.assertEqual(_bank_profile('桂湖', 'lake'), 'guihu')
        self.assertEqual(_bank_profile('漓江', 'river'), 'river')
        # IDOK-1038 Guilin ecological habitat distribution checks
        self.assertGreaterEqual(CONFIG['weights']['peak'][4], 25, 'mountain slopes must plant fir/conifer')
        self.assertGreaterEqual(CONFIG['weights']['wood'][4], 40, 'wooded hills must feature fir/conifer')
        self.assertGreaterEqual(CONFIG['weights']['river'][1], 30, 'Li River banks must feature banyan')
        self.assertGreaterEqual(CONFIG['weights']['ronghu'][1], 48, 'Ronghu banks must be banyan-dominant')
        self.assertGreaterEqual(CONFIG['weights']['park'][2], 40, 'Guilin parks must be osmanthus-dominant')
        self.assertGreaterEqual(CONFIG['weights']['courtyard'][11], 40, 'courtyards must feature pagoda trees')
        self.assertGreaterEqual(CONFIG['classWeights']['local'][11], 20, 'local/old streets must feature pagoda trees')

    def test_street_tree_trunk_footprint_and_aerial_clearance(self):
        # IDOK-608: no street tree species may emit grounded prop roots or wide trunks
        # that spill out of 2.2m arterial verges (half-width 1.10m) onto bike/motor lanes
        # or guardrails (offset 0.86m), and hanging aerial root curtains must stay >=3.0m clear.
        specs = runtime_species_specs()
        for spec in specs:
            name = spec['name']
            max_var_xz = max(max(v['scale'][0], v['scale'][2]) for v in spec['variants'])
            min_var_y = min(v['scale'][1] for v in spec['variants'])
            for lod in ('near', 'mid', 'far'):
                for part in spec[lod]:
                    if part['op'] == 'tube':
                        pts = part['pts']
                        fin_mult = max(1.0, float(part['fin'][0])) if part.get('fin') else 1.0
                        flute_mult = 1.0 + (float(part['flute'][1]) if part.get('flute') else 0.0)
                        for (x0, y0, z0, r0), (x1, y1, z1, r1) in zip(pts, pts[1:]):
                            for step in range(41):
                                t = step / 40.0
                                y = y0 + (y1 - y0) * t
                                if -0.05 <= y <= 3.0:
                                    x = x0 + (x1 - x0) * t
                                    z = z0 + (z1 - z0) * t
                                    r = (r0 + (r1 - r0) * t) * fin_mult * flute_mult
                                    outer_r = math.hypot(x, z) + r
                                    self.assertLessEqual(
                                        outer_r,
                                        0.70,
                                        f'{name} {lod} wood outer radius {outer_r:.2f}m at y={y:.2f}m exceeds 0.70m verge budget',
                                    )
                                    # Even at max arterial street scale (1.24x) * variant XZ scale, must stay inside 1.10m verge half-width
                                    self.assertLess(
                                        outer_r * 1.24 * max_var_xz,
                                        0.96,
                                        f'{name} {lod} scaled wood radius {outer_r * 1.24 * max_var_xz:.2f}m at y={y:.2f}m risks crossing verge/guardrail',
                                    )
                    elif part['op'] == 'curtain':
                        for x, top_y, z, w, drop in part['items']:
                            tip_y = top_y - drop
                            self.assertGreaterEqual(
                                tip_y,
                                4.0,
                                f'{name} {lod} aerial curtain tip y={tip_y:.2f}m must stay >=4.0m at 1.0x scale',
                            )
                            self.assertGreaterEqual(
                                tip_y * 0.82 * min_var_y,
                                3.0,
                                f'{name} {lod} min-scale aerial curtain clearance {tip_y * 0.82 * min_var_y:.2f}m < 3.0m',
                            )
                    elif part['op'] == 'bundles':
                        for cl in part['clusters']:
                            tip_y = cl['p'][1] - max(cl['lengths'])
                            self.assertGreaterEqual(
                                tip_y,
                                4.0,
                                f'{name} {lod} aerial root tip y={tip_y:.2f}m must stay >=4.0m at 1.0x scale',
                            )
                            # At minimum street/scatter scale (0.82x) * min variant Y scale, keep >=3.0m vertical clearance
                            self.assertGreaterEqual(
                                tip_y * 0.82 * min_var_y,
                                3.0,
                                f'{name} {lod} min-scale aerial root clearance {tip_y * 0.82 * min_var_y:.2f}m < 3.0m',
                            )

        # Ensure checked-in pipeline/tree-specs.json stays strictly synced with trees.py
        disk_payload = json.loads(OUT_JSON.read_text(encoding='utf-8'))
        self.assertEqual(disk_payload['species'], specs, 'pipeline/tree-specs.json is out of sync; re-run pipeline/trees.py')


if __name__ == '__main__':
    unittest.main()
