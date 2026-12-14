// ------------------------------------------------------------------
// PROJECT ONLY: keeps food out of the plate. No clipping, three ways:
//  1. the plate's surface is measured from its real 3D mesh (wobbles,
//     pleats, rims and all) into a height map, in the plate's OWN frame
//     (as if it weren't tilted). See js/project/heightmap.js.
//  2. a point is moved into that frame, kept out of the plate there and
//     moved back, so a tilted plate (even a deep bowl) is exact. Call
//     setFrame() after the plate's tilt is applied each frame.
//  3. food has thickness: keepOut(point, reach) keeps everything within
//     `reach` of the point (its radius + a gap) clear of the surface.
//
// Used by the noodles (js/project/noodles.js) and the peas'
// display positions (js/project/peaguard.js).
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    Fn, If, instancedArray, uniform, vec2, vec3, vec4, float, int, min, max, mix, clamp, normalize, select, length,
} from 'three/tsl';
import { plateHeightGrid } from './heightmap.js';
import { MAP_N, MAP_HALF } from '../peas.js';

export class PlateGuard {
    constructor() {
        // three height maps in one buffer (one buffer: the noodle passes are
        // at the GPU's limit of buffers): 0 = the top surface (plate +
        // everything on it), 1 = `low` (plate + rice only), 2 = `bottom`.
        // Layers: food put down on top of noodles (a jello) floats above
        // them; `bottom` is the underside of such food (0 = none here). A
        // point below that underside rests on `low` instead of being pushed
        // up through the food
        this.grid = instancedArray(MAP_N * MAP_N * 3, 'float');
        this.toLocal = uniform(new THREE.Matrix4()); // world -> the (tilted) plate's own frame
        this.toWorld = uniform(new THREE.Matrix4());

        // the plate's height at a spot (plate frame), from the measured grid
        // (layer: 0 = the top surface, 1 = low)
        // (these two are real GPU functions, not pasted in at every use:
        // the guard is used many times per noodle point and would otherwise
        // make a shader too big for the GPU)
        const plateH = Fn(([xz, layer]) => {
            const g = clamp(xz.div(MAP_HALF * 2).add(0.5), 0, 1).mul(MAP_N - 1);
            const x0 = int(g.x.floor()), z0 = int(g.y.floor());
            const x1 = min(x0.add(1), int(MAP_N - 1)), z1 = min(z0.add(1), int(MAP_N - 1));
            const off = layer.mul(MAP_N * MAP_N);
            const at = (ix, iz) => this.grid.element(iz.mul(MAP_N).add(ix).add(off));
            const fx = g.x.fract(), fz = g.y.fract();
            return mix(mix(at(x0, z0), at(x1, z0), fx), mix(at(x0, z1), at(x1, z1), fx), fz);
        }).setLayout({ name: 'guardHeight', type: 'float', inputs: [{ name: 'xz', type: 'vec2' }, { name: 'layer', type: 'int' }] });
        // the highest surface anywhere within `reach` (food is round, not a
        // dot: its sides can't sink into a wall or under a rim)
        const fatOf = Fn(([xz, reach, layer]) => {
            const h = plateH(xz, layer).toVar();
            for (let k = 0; k < 8; k++) {
                const a = (k / 8) * Math.PI * 2;
                h.assign(max(h, plateH(xz.add(vec2(Math.cos(a), Math.sin(a)).mul(reach)), layer)));
            }
            return h;
        }).setLayout({ name: 'guardFatHeight', type: 'float', inputs: [{ name: 'xz', type: 'vec2' }, { name: 'reach', type: 'float' }, { name: 'layer', type: 'int' }] });

        // push a world-space point out of the plate and off the table.
        // returns xyz = the safe point, w = 1 if it was touching something
        // lowOnly: only the plate + rice count (the peas: the jello keeps
        // them away by itself, js/project/peafence.js)
        const make = (lowOnly) => Fn(([Pw, reach]) => {
            const L = this.toLocal.mul(vec4(Pw, 1)).xyz.toVar();
            // (touch starts at 0. Read through the grid here once: a buffer
            // only used inside the GPU functions above isn't hooked up to the
            // pass by three.js, and the pea pass then failed: no peas shown)
            const touch = this.grid.element(0).mul(0).toVar();
            // under food that was put down on top of it: the surface below
            // that food counts, not the food's top. "Under" = lower than
            // halfway up that food (not just below its underside: a point
            // a hair above it would flip between the two every step and
            // jitter); a point higher up is pushed out over its top
            // (halfway up = between the underside and the food's top anywhere
            // within reach, not just right here: just beside the food the
            // surface right here is the plate, so a noodle lying under the
            // food's edge counted as "above" it and was lifted on top)
            let layer;
            if (lowOnly) layer = int(1);
            else {
                layer = int(0).toVar();
                const b = plateH(L.xz, int(2));
                If(b.greaterThan(0.0005), () => {
                    const mid = b.add(fatOf(L.xz, reach, int(0))).mul(0.5);
                    If(L.y.lessThan(mid), () => { layer.assign(1); });
                });
            }
            const fatH = (xz, r) => fatOf(xz, r, layer);
            // quick test first: most food is clearly above the plate and
            // needs nothing more (that keeps this cheap)
            const h = fatH(L.xz, reach);
            // only food AT the plate: something well below the plate's
            // underside (food on the table, under a plate tipped up off it)
            // isn't in the plate at all; pushing it "out" would lift it
            // through the air onto the plate. (The plate's bottom is at 0 in
            // its own frame; real clipping is never more than a little below.)
            const atPlate = L.y.greaterThan(-0.03);
            If(atPlate.and(h.greaterThan(0.0005)).and(L.y.lessThan(h.add(reach))), () => {
                // push out along the surface's normal (slides off walls
                // sideways instead of popping up over them)...
                const e = 0.01;
                const g = vec2(
                    fatH(L.xz.add(vec2(e, 0)), reach).sub(fatH(L.xz.sub(vec2(e, 0)), reach)),
                    fatH(L.xz.add(vec2(0, e)), reach).sub(fatH(L.xz.sub(vec2(0, e)), reach)),
                ).div(e * 2);
                const nrm = normalize(vec3(g.x.negate(), 1, g.y.negate()));
                // against a tall wall (the side of a jello, a stack of them):
                // pushed out sideways by just as much as it takes (found by
                // halving the step 4 times). Lifting it onto the top, or
                // pushing it a fixed step, would make it pop out and get
                // pulled back every step (jitter)
                const need = h.add(reach).sub(L.y);
                const side = vec2(g.x.negate(), g.y.negate());
                const sl = length(side);
                const clear = float(0).toVar();
                // (not for the peas, lowOnly: against the plate's rim the
                // search flipped between two answers and the drawn pea
                // shook; the plain push below is smooth)
                if (!lowOnly) If(need.greaterThan(reach.mul(3)).and(sl.greaterThan(0.5)), () => {
                    const dir = side.div(sl);
                    const isClear = (d) => fatH(L.xz.add(dir.mul(d)), reach).add(reach).lessThanEqual(L.y.add(0.0005));
                    const hi = reach.mul(1.5).toVar();
                    If(isClear(hi), () => {
                        const lo = float(0).toVar();
                        for (let k = 0; k < 4; k++) {
                            const mid = lo.add(hi).mul(0.5).toVar();
                            If(isClear(mid), () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
                        }
                        L.x.addAssign(dir.x.mul(hi)); L.z.addAssign(dir.y.mul(hi));
                        clear.assign(1);
                    });
                });
                If(clear.lessThan(0.5), () => {
                    L.addAssign(nrm.mul(h.add(reach).sub(L.y).mul(nrm.y)));
                });
                // ...then a guarantee: never below the surface, whatever happened
                const hEnd = fatH(L.xz, reach);
                If(hEnd.greaterThan(0.0005).and(L.y.lessThan(hEnd.add(reach))), () => {
                    L.y.assign(hEnd.add(reach));
                });
                touch.assign(1);
            });
            const W = this.toWorld.mul(vec4(L, 1)).xyz.toVar();
            If(W.y.lessThan(reach), () => { W.y.assign(reach); touch.assign(1); }); // the table
            return vec4(W, touch);
        });
        this.keepOut = make(false);
        this.keepOutLow = make(true);
    }

    // a new plate: measure it
    setPlate(plate) {
        this.plateGrid = plate ? plateHeightGrid(plate) : new Float32Array(MAP_N * MAP_N);
        this.grid.value.array.set(this.plateGrid);
        this.grid.value.array.set(this.plateGrid, MAP_N * MAP_N);
        this.grid.value.array.fill(0, MAP_N * MAP_N * 2);
        this.grid.value.needsUpdate = true;
    }

    // the underside of food resting on top of noodles (plate frame height,
    // 0 = none), per grid cell. Set by js/project/jello.js
    // It's widened a little (food is round: a noodle lying right beside the
    // jello, not under it, mustn't be pushed up onto it by its side)
    setBottom(bottom) {
        const n = MAP_N, g = this.grid.value.array, off = n * n * 2;
        const k = Math.ceil(0.06 / ((MAP_HALF * 2) / (n - 1)));
        const row = this._rowMax ??= new Float32Array(n * n);
        for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
            let m = 0;
            for (let d = Math.max(0, x - k); d <= Math.min(n - 1, x + k); d++) m = Math.max(m, bottom[z * n + d]);
            row[z * n + x] = m;
        }
        for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
            let m = 0;
            for (let d = Math.max(0, z - k); d <= Math.min(n - 1, z + k); d++) m = Math.max(m, row[d * n + x]);
            g[off + z * n + x] = m;
        }
        this.grid.value.needsUpdate = true;
    }

    // food that forms a surface of its own (the rice): its height is added
    // on top of the plate, so everything else rests on it
    // base (optional): the part of extra that lies right on the plate
    // (the rice), the surface under any food that floats on noodles
    setExtra(extra, base = null) {
        const g = this.grid.value.array, p = this.plateGrid, n = MAP_N * MAP_N;
        if (!p) return;
        for (let i = 0; i < n; i++) g[i] = p[i] + extra[i];
        if (base) for (let i = 0; i < n; i++) g[n + i] = p[i] + base[i];
        this.grid.value.needsUpdate = true;
    }

    // the highest food / plate surface (plate frame) within `reach` of a
    // plate-frame spot, on the CPU (for held food to float over it)
    topAt(x, z, reach = 0) {
        const n = MAP_N, cell = (MAP_HALF * 2) / (n - 1), g = this.grid.value.array;
        const k = Math.ceil(reach / cell);
        const cx = Math.round((x + MAP_HALF) / cell), cz = Math.round((z + MAP_HALF) / cell);
        let top = 0;
        for (let gz = Math.max(0, cz - k); gz <= Math.min(n - 1, cz + k); gz++) {
            for (let gx = Math.max(0, cx - k); gx <= Math.min(n - 1, cx + k); gx++) top = Math.max(top, g[gz * n + gx]);
        }
        return top;
    }

    // the plate's tilt this frame (call after the tilt has been applied)
    setFrame(plate) {
        if (!plate) { this.toWorld.value.identity(); this.toLocal.value.identity(); return; }
        plate.tilt.updateWorldMatrix(true, false);
        this.toWorld.value.copy(plate.tilt.matrixWorld);
        this.toLocal.value.copy(plate.tilt.matrixWorld).invert();
    }
}
