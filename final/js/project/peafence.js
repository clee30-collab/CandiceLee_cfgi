// ------------------------------------------------------------------
// PROJECT ONLY: peas never touch the jello.
//
// Not real physics, on purpose. If the jello tops were part of the
// ground the peas roll on (they used to be), a jello's side is a wall
// about 0.1 tall over a single grid cell: peas next to it see a huge
// slope and jitter, and when a jello moves the ground under a pea jumps
// up, which launches the pea on top of it.
//
// So instead the jello is left out of the peas' ground altogether, and
// each jello gets an invisible soft cushion around it (about a pea wide).
// A pea inside the cushion is eased out sideways (a bit each frame, so
// it slides out rather than teleports) and loses its speed toward the
// jello. Nothing bounces, so nothing jitters, and a pea can never get on
// top of a jello.
//
// How: whenever the jello changes, the CPU works out, for every spot on
// the plate's height grid, how far it is from the nearest jello (a
// "distance field", negative inside jello). One small GPU pass per frame
// reads it at each pea. With no jello on the plate the pass is skipped.
//
// js/peas.js (shared with the mini game) is not changed: this pass runs
// on the pea buffers right after the peas' own step.
// ------------------------------------------------------------------
import {
    Fn, If, instancedArray, instanceIndex, uniform, vec2, vec4, float, int,
    clamp, floor, min, max, length, dot, normalize, mix,
} from 'three/tsl';
import { MAP_N, MAP_HALF } from '../peas.js';

export const PEA_FENCE = {
    on: true,
    gap: 0.012,    // space between a pea and the jello (on top of the pea's own size)
    ease: 0.35,    // how much of the way out a pea moves each frame (1 = at once)
    stick: 0.5,    // how much speed a pea keeps while it touches the cushion
};

const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);
const FAR = 1e3;

export class PeaFence {
    constructor(peas) {
        this.peas = peas;
        this.any = false;
        this.dist = new Float32Array(N * N);
        this.field = instancedArray(N * N, 'float');
        const u = this.u = {
            reach: uniform(0.05),   // pea size + gap: the cushion's width
            ease: uniform(PEA_FENCE.ease),
            stick: uniform(PEA_FENCE.stick),
        };
        const C = peas.u.plateCenter;

        // the distance field at a spot (in the plate's frame), smoothly between grid points
        const at = (ix, iz) => this.field.element(clamp(iz, 0, N - 1).mul(N).add(clamp(ix, 0, N - 1)));
        const sample = (rel) => {
            const g = rel.div(HALF * 2).add(0.5).mul(N - 1);
            const x0 = int(floor(g.x)), z0 = int(floor(g.y));
            const fx = g.x.sub(floor(g.x)), fz = g.y.sub(floor(g.y));
            return mix(
                mix(at(x0, z0), at(x0.add(1), z0), fx),
                mix(at(x0, z0.add(1)), at(x0.add(1), z0.add(1)), fx), fz);
        };

        this.pass = Fn(() => {
            const p = peas.pos.element(instanceIndex);
            const v = peas.vel.element(instanceIndex);
            If(p.w.greaterThan(0.5), () => {
                const rel = vec2(p.x, p.z).sub(C.xz);
                const d = sample(rel);
                If(d.lessThan(u.reach), () => {
                    // which way is "out": where the distance grows fastest
                    const e = float(CELL);
                    const grad = vec2(
                        sample(rel.add(vec2(e, 0))).sub(sample(rel.sub(vec2(e, 0)))),
                        sample(rel.add(vec2(0, e))).sub(sample(rel.sub(vec2(0, e)))),
                    );
                    const n = normalize(grad.add(vec2(1e-6, 0)));
                    // ease out (never more than a pea's width a frame)
                    const out = min(u.reach.sub(d).mul(u.ease), u.reach);
                    const xz = vec2(p.x, p.z).add(n.mul(out));
                    p.assign(vec4(xz.x, p.y, xz.y, p.w));
                    // no speed into the jello, and a little sticky
                    const V = vec2(v.x, v.z);
                    const inward = min(dot(V, n), 0);
                    const V2 = V.sub(n.mul(inward)).mul(u.stick);
                    v.assign(vec4(V2.x, v.y, V2.y, v.w));
                });
            });
        })().compute(peas.count);
    }

    // a food changed: `filled[i]` is 1 where it sits on the grid (null =
    // none of it). Each food (jello, anchovy, ...) sends its own.
    setSource(name, filled) {
        (this.sources ??= new Map()).set(name, filled ? filled.slice() : null);
        const all = this.all ??= new Uint8Array(N * N);
        all.fill(0);
        for (const f of this.sources.values()) if (f) for (let i = 0; i < N * N; i++) all[i] |= f[i];
        this.update(all);
    }

    update(filled) {
        const d = this.dist;
        let any = false;
        for (let i = 0; i < N * N; i++) if (filled[i]) { any = true; break; }
        this.any = any;
        if (!any) return;
        // distance (in cells) to the nearest jello cell, and inside a jello
        // to the nearest empty one (two quick sweeps each way)
        const outside = this.sweep(filled, 1), inside = this.sweep(filled, 0);
        for (let i = 0; i < N * N; i++) {
            d[i] = filled[i] ? -(inside[i] - 0.5) * CELL : (outside[i] - 0.5) * CELL;
        }
        this.field.value.array.set(d);
        this.field.value.needsUpdate = true;
    }

    // chamfer distance: for each cell, how many cells to the nearest one where filled == want
    sweep(filled, want) {
        const o = new Float32Array(N * N);
        for (let i = 0; i < N * N; i++) o[i] = (filled[i] ? 1 : 0) === want ? 0 : FAR;
        const A = 1, B = Math.SQRT2;
        for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
            const i = z * N + x;
            let m = o[i];
            if (x > 0) m = Math.min(m, o[i - 1] + A);
            if (z > 0) {
                m = Math.min(m, o[i - N] + A);
                if (x > 0) m = Math.min(m, o[i - N - 1] + B);
                if (x < N - 1) m = Math.min(m, o[i - N + 1] + B);
            }
            o[i] = m;
        }
        for (let z = N - 1; z >= 0; z--) for (let x = N - 1; x >= 0; x--) {
            const i = z * N + x;
            let m = o[i];
            if (x < N - 1) m = Math.min(m, o[i + 1] + A);
            if (z < N - 1) {
                m = Math.min(m, o[i + N] + A);
                if (x < N - 1) m = Math.min(m, o[i + N + 1] + B);
                if (x > 0) m = Math.min(m, o[i + N - 1] + B);
            }
            o[i] = m;
        }
        return o;
    }

    step(renderer) {
        if (!PEA_FENCE.on || !this.any) return;
        // a pea's biggest drawn size is 1.15x its radius
        this.u.reach.value = this.peas.u.radius.value * 1.15 + PEA_FENCE.gap;
        this.u.ease.value = PEA_FENCE.ease;
        this.u.stick.value = PEA_FENCE.stick;
        renderer.compute(this.pass);
    }
}
