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
    Fn, If, instancedArray, uniform, vec2, vec3, vec4, float, int, min, max, mix, clamp, normalize,
} from 'three/tsl';
import { plateHeightGrid } from './heightmap.js';
import { MAP_N, MAP_HALF } from '../peas.js';

export class PlateGuard {
    constructor() {
        this.grid = instancedArray(MAP_N * MAP_N, 'float');
        this.toLocal = uniform(new THREE.Matrix4()); // world -> the (tilted) plate's own frame
        this.toWorld = uniform(new THREE.Matrix4());

        // the plate's height at a spot (plate frame), from the measured grid
        const plateH = Fn(([xz]) => {
            const g = clamp(xz.div(MAP_HALF * 2).add(0.5), 0, 1).mul(MAP_N - 1);
            const x0 = int(g.x.floor()), z0 = int(g.y.floor());
            const x1 = min(x0.add(1), int(MAP_N - 1)), z1 = min(z0.add(1), int(MAP_N - 1));
            const at = (ix, iz) => this.grid.element(iz.mul(MAP_N).add(ix));
            const fx = g.x.fract(), fz = g.y.fract();
            return mix(mix(at(x0, z0), at(x1, z0), fx), mix(at(x0, z1), at(x1, z1), fx), fz);
        });
        // the highest surface anywhere within `reach` (food is round, not a
        // dot: its sides can't sink into a wall or under a rim)
        const fatH = Fn(([xz, reach]) => {
            const h = plateH(xz).toVar();
            for (let k = 0; k < 8; k++) {
                const a = (k / 8) * Math.PI * 2;
                h.assign(max(h, plateH(xz.add(vec2(Math.cos(a), Math.sin(a)).mul(reach)))));
            }
            return h;
        });

        // push a world-space point out of the plate and off the table.
        // returns xyz = the safe point, w = 1 if it was touching something
        this.keepOut = Fn(([Pw, reach]) => {
            const L = this.toLocal.mul(vec4(Pw, 1)).xyz.toVar();
            const touch = float(0).toVar();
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
                L.addAssign(nrm.mul(h.add(reach).sub(L.y).mul(nrm.y)));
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
    }

    // a new plate: measure it
    setPlate(plate) {
        this.plateGrid = plate ? plateHeightGrid(plate) : new Float32Array(MAP_N * MAP_N);
        this.grid.value.array.set(this.plateGrid);
        this.grid.value.needsUpdate = true;
    }

    // food that forms a surface of its own (the rice): its height is added
    // on top of the plate, so everything else rests on it
    setExtra(extra) {
        const g = this.grid.value.array, p = this.plateGrid;
        if (!p) return;
        for (let i = 0; i < g.length; i++) g[i] = p[i] + extra[i];
        this.grid.value.needsUpdate = true;
    }

    // the plate's tilt this frame (call after the tilt has been applied)
    setFrame(plate) {
        if (!plate) { this.toWorld.value.identity(); this.toLocal.value.identity(); return; }
        plate.tilt.updateWorldMatrix(true, false);
        this.toWorld.value.copy(plate.tilt.matrixWorld);
        this.toLocal.value.copy(plate.tilt.matrixWorld).invert();
    }
}
