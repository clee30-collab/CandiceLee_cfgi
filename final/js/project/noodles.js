// ------------------------------------------------------------------
// PROJECT ONLY: spaghetti, simulated on the GPU.
//
// How a noodle works (a "rope" simulation, verlet + constraints):
//   - each noodle is a chain of POINTS (beads on a string)
//   - pass 1 (one GPU thread per point): gravity, sliding downhill, the
//     utensil pushing/dragging, landing on the plate or table with
//     friction, bumping into other noodles, picking up sauce
//   - pass 2 (one GPU thread per noodle): walk along the chain a few
//     times pulling neighbours back to the right spacing (so it doesn't
//     stretch) and stopping any joint from bending past the BEND LIMIT
//     (so it stays a smooth noodle, not a kinked chain)
//   - drawing: ONE tube mesh drawn once per noodle; its rings are moved
//     onto the points in the vertex shader. The CPU never touches the
//     noodle data, so the page stays fast.
//
// Every number is a slider in the panel (kitchen tab -> "noodles").
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    Fn, If, Loop, instancedArray, instanceIndex, uniform, uniformArray, vec2, vec3, vec4, float, int,
    hash, length, max, min, mix, clamp, select, dot, cross, normalize, cos, sin, abs,
    positionLocal, attribute, varying, cameraViewMatrix,
} from 'three/tsl';
import { HEIGHT_SAMPLES, HEIGHT_RANGE } from '../plates.js';
import { MAP_N, MAP_HALF } from '../peas.js';

export const NOODLES = {
    length: 1.257,
    thickness: 0.018,
    bendLimit: 60,
    stiffness: 0.04,
    gravity: 20,
    friction: 0.424,
    airDrag: 0,
    iterations: 6,
    substeps: 2,
    collide: true,
    dropRate: 4,
    color: "#ecd08a",
    roughness: 1,
};

const MAX = 64;  // noodles at most (the oldest gets reused)
const PTS = 32;  // points per noodle
const SIDES = 8; // tube roundness
const TABLE_EDGE = 3.2;

export class Noodles {
    constructor(peas) {
        const N = MAX * PTS;
        this.pos = instancedArray(N, 'vec4');  // xyz, w = alive
        this.prev = instancedArray(N, 'vec4'); // last step's xyz (verlet velocity)
        this.coat = instancedArray(N, 'vec4'); // sauce: rgb + amount
        this.next = 0;
        this.active = false;

        const P0 = NOODLES;
        const u = this.u = {
            dt: uniform(1 / 120),
            seg: uniform(P0.length / (PTS - 1)),
            radius: uniform(P0.thickness),
            minBend: uniform(0),
            stiffness: uniform(P0.stiffness),
            gravity: uniform(P0.gravity),
            friction: uniform(P0.friction),
            airDrag: uniform(P0.airDrag),
            iterations: uniform(P0.iterations, 'int'),
            collide: uniform(1),
            calm: uniform(0), // 0 = moving freely, 1 = settling to a stop (set by the rest system)
            spawnStart: uniform(0, 'int'), spawnEnd: uniform(0, 'int'),
            spawnPos: uniform(new THREE.Vector3()), seed: uniform(0),
            color: uniform(new THREE.Color(P0.color)),
        };
        this.apply(P0);

        // ---- the ground: same surface the peas use (plate, tilt, table) ----
        this.heights = new Array(HEIGHT_SAMPLES).fill(0);
        const H = uniformArray(this.heights, 'float');
        const pu = peas.u;
        const C = pu.plateCenter;
        const STEP = HEIGHT_RANGE / (HEIGHT_SAMPLES - 1);
        const roundH = Fn(([r]) => {
            const t = clamp(r.div(HEIGHT_RANGE), 0, 1).mul(HEIGHT_SAMPLES - 1);
            const i0 = int(t.floor());
            const i1 = min(i0.add(1), int(HEIGHT_SAMPLES - 1));
            return mix(H.element(i0), H.element(i1), t.fract());
        });
        const mapH = Fn(([rel]) => {
            const g = clamp(rel.div(MAP_HALF * 2).add(0.5), 0, 1).mul(MAP_N - 1);
            const x0 = int(g.x.floor()), z0 = int(g.y.floor());
            const x1 = min(x0.add(1), int(MAP_N - 1)), z1 = min(z0.add(1), int(MAP_N - 1));
            const at = (ix, iz) => peas.heightMap.element(iz.mul(MAP_N).add(ix));
            const fx = g.x.fract(), fz = g.y.fract();
            return mix(mix(at(x0, z0), at(x1, z0), fx), mix(at(x0, z1), at(x1, z1), fx), fz);
        });
        const surfaceAt = Fn(([xz]) => {
            const rel = xz.sub(C.xz);
            const h = select(pu.useMap.greaterThan(0.5), mapH(rel), roundH(length(rel)));
            return select(h.greaterThan(0.0005), max(h.add(C.y).add(dot(pu.tiltSlope, rel)), 0), float(0));
        });

        // ---- pass 1: every point moves on its own ----
        const pointPass = Fn(() => {
            const idx = int(instanceIndex);
            const n = idx.div(PTS);
            const i = idx.mod(PTS);
            const p = this.pos.element(idx);
            const q = this.prev.element(idx);
            const c = this.coat.element(idx);
            const fi = float(i), fn = float(n);

            // spawn: a loose coil dropped from above the pointer, like
            // spaghetti sliding off a fork
            If(n.greaterThanEqual(u.spawnStart).and(n.lessThan(u.spawnEnd)), () => {
                const R = hash(fn.add(u.seed)).mul(0.12).add(0.12);
                const a0 = hash(fn.add(u.seed).add(3.1)).mul(6.283);
                const a = a0.add(fi.mul(u.seg).div(R));
                const lean = vec2(hash(fn.add(u.seed).add(7.7)), hash(fn.add(u.seed).add(9.3))).sub(0.5).mul(0.3);
                const xz = u.spawnPos.xz.add(vec2(cos(a), sin(a)).mul(R)).add(lean.mul(fi.div(PTS)));
                const y = u.spawnPos.y.add(0.15).add(fi.mul(0.012));
                p.assign(vec4(xz.x, y, xz.y, 1));
                q.assign(vec4(xz.x, y, xz.y, 0));
                c.assign(vec4(0));
            });

            If(p.w.greaterThan(0.5), () => {
                const P = p.xyz.toVar();
                const V = P.sub(q.xyz).mul(float(1).sub(u.airDrag)).mul(float(1).sub(u.calm.mul(0.35))).toVar();
                const r = u.radius;
                const dt2 = u.dt.mul(u.dt);
                const ground = surfaceAt(P.xz).add(r);
                const onGround = P.y.lessThanEqual(ground.add(0.004));

                V.y.subAssign(u.gravity.mul(dt2));
                // sliding downhill (the plate's curve + the tilt)
                If(onGround, () => {
                    const e = 0.02;
                    const grad = vec2(
                        surfaceAt(P.xz.add(vec2(e, 0))).sub(surfaceAt(P.xz.sub(vec2(e, 0)))),
                        surfaceAt(P.xz.add(vec2(0, e))).sub(surfaceAt(P.xz.sub(vec2(0, e)))),
                    ).div(e * 2);
                    V.xz.subAssign(grad.mul(u.gravity).mul(dt2).mul(0.6));
                });

                // the utensil (same push/drag the peas get)
                const d = P.xz.sub(pu.pointer);
                const dist = length(d);
                If(pu.pushOn.greaterThan(0.5).and(dist.lessThan(pu.pushR)), () => {
                    const falloff = float(1).sub(dist.div(pu.pushR));
                    V.xz.addAssign(d.div(max(dist, 0.0001)).mul(pu.push).mul(falloff).mul(dt2));
                    V.xz.assign(mix(V.xz, pu.pointerVel.mul(u.dt), clamp(pu.drag.mul(u.dt).mul(falloff), 0, 1)));
                    If(pu.eraseOn.greaterThan(0.5), () => { p.w.assign(0); });
                });

                // sauce painted over a noodle coats it
                If(pu.paintOn.greaterThan(0.5).and(length(P.xz.sub(pu.paintPos)).lessThan(pu.paintR)), () => {
                    const amount = select(c.w.lessThan(0.01), float(1), float(0.35));
                    c.assign(vec4(mix(c.xyz, vec3(pu.paintColor), amount), min(c.w.add(0.25), 1)));
                });

                // other noodles: push apart (skipping this noodle's close neighbours)
                If(u.collide.greaterThan(0.5), () => {
                    const minD = r.mul(2);
                    Loop({ start: int(0), end: int(MAX * PTS), type: 'int' }, ({ i: j }) => {
                        const o = this.pos.element(j);
                        const sameNear = j.div(PTS).equal(n).and(abs(j.mod(PTS).sub(i)).lessThan(3));
                        If(o.w.greaterThan(0.5).and(sameNear.not()), () => {
                            const dd = P.sub(o.xyz);
                            const dl = length(dd);
                            If(dl.lessThan(minD).and(dl.greaterThan(0.00001)), () => {
                                P.addAssign(dd.div(dl).mul(minD.sub(dl).mul(0.5)));
                            });
                        });
                    });
                });

                const NP = P.add(V).toVar();
                // walls: the plate's edge seen from the table blocks sideways moves
                const g2 = surfaceAt(NP.xz).add(r).toVar();
                If(g2.sub(P.y).greaterThan(max(r.mul(2), length(V.xz).mul(1.6))), () => {
                    NP.xz.assign(P.xz);
                    g2.assign(ground);
                });
                // land on the surface, with friction
                If(NP.y.lessThan(g2), () => {
                    NP.y.assign(g2);
                    NP.xz.assign(P.xz.add(NP.xz.sub(P.xz).mul(float(1).sub(u.friction))));
                });
                // stay on the table
                const rn = length(NP.xz);
                If(rn.greaterThan(TABLE_EDGE), () => { NP.xz.assign(NP.xz.div(rn).mul(TABLE_EDGE)); });

                q.assign(vec4(P, 0));
                p.assign(vec4(NP, p.w));
            });
        });
        this.pointPass = pointPass().compute(N);

        // ---- pass 2: each noodle keeps its length and its bend limit ----
        const chainPass = Fn(() => {
            const base = int(instanceIndex).mul(PTS);
            If(this.pos.element(base).w.greaterThan(0.5), () => {
                // a wiped point (napkin) takes the whole noodle with it
                const dead = float(0).toVar();
                Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                    If(this.pos.element(base.add(i)).w.lessThan(0.5), () => { dead.assign(1); });
                });
                If(dead.greaterThan(0.5), () => {
                    Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                        this.pos.element(base.add(i)).assign(vec4(0));
                    });
                }).Else(() => {
                    Loop({ start: int(0), end: u.iterations, type: 'int' }, () => {
                        // spacing: each pair of neighbours back to `seg` apart
                        Loop({ start: int(0), end: int(PTS - 1), type: 'int' }, ({ i }) => {
                            const A = this.pos.element(base.add(i));
                            const B = this.pos.element(base.add(i).add(1));
                            const d = B.xyz.sub(A.xyz);
                            const L = max(length(d), 0.00001);
                            const corr = d.mul(L.sub(u.seg).div(L).mul(0.5));
                            A.assign(vec4(A.xyz.add(corr), 1));
                            B.assign(vec4(B.xyz.sub(corr), 1));
                        });
                        // bending: points two apart can't get closer than the
                        // bend limit allows, and spring back straight a little
                        Loop({ start: int(0), end: int(PTS - 2), type: 'int' }, ({ i }) => {
                            const A = this.pos.element(base.add(i));
                            const B = this.pos.element(base.add(i).add(2));
                            const d = B.xyz.sub(A.xyz);
                            const L = max(length(d), 0.00001);
                            const straight = u.seg.mul(2);
                            const want = max(L.add(straight.sub(L).mul(u.stiffness)), u.minBend);
                            const corr = d.mul(want.sub(L).div(L).mul(0.5));
                            A.assign(vec4(A.xyz.sub(corr), 1));
                            B.assign(vec4(B.xyz.add(corr), 1));
                        });
                    });
                    // nothing ends up under the plate or table
                    Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                        const A = this.pos.element(base.add(i));
                        const g = surfaceAt(A.xz).add(u.radius);
                        If(A.y.lessThan(g), () => { A.assign(vec4(A.x, g, A.z, 1)); });
                    });
                });
            });
        });
        this.chainPass = chainPass().compute(MAX);

        this.clearPass = Fn(() => {
            this.pos.element(instanceIndex).assign(vec4(0));
            this.prev.element(instanceIndex).assign(vec4(0));
            this.coat.element(instanceIndex).assign(vec4(0));
        })().compute(N);

        // ---- drawing: one tube, drawn MAX times, bent onto the points ----
        // the tube's vertices store (x, y) = around the circle, z = which ring.
        // an extra ring at each end shrinks to a point to cap it.
        const verts = [], caps = [], index = [];
        const rings = PTS + 2;
        for (let k = 0; k < rings; k++) {
            const ring = Math.min(PTS - 1, Math.max(0, k - 1));
            const cap = k === 0 ? -1 : k === rings - 1 ? 1 : 0;
            for (let s = 0; s < SIDES; s++) {
                const a = (s / SIDES) * Math.PI * 2;
                const sc = cap ? 0 : 1;
                verts.push(Math.cos(a) * sc, Math.sin(a) * sc, ring);
                caps.push(cap);
            }
        }
        for (let k = 0; k < rings - 1; k++) {
            for (let s = 0; s < SIDES; s++) {
                const s2 = (s + 1) % SIDES;
                const a = k * SIDES + s, b = k * SIDES + s2, c = (k + 1) * SIDES + s, d = (k + 1) * SIDES + s2;
                index.push(a, c, b, b, c, d);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        geo.setAttribute('cap', new THREE.Float32BufferAttribute(caps, 1));
        geo.setIndex(index);

        const base = int(instanceIndex).mul(PTS);
        const ring = int(positionLocal.z);
        const at = (k) => this.pos.element(base.add(clamp(k, int(0), int(PTS - 1))));
        const here = at(ring);
        const T = normalize(at(ring.add(1)).xyz.sub(at(ring.sub(1)).xyz).add(vec3(0, 0, 0.000001)));
        const up = select(abs(T.y).greaterThan(0.95), vec3(1, 0, 0), vec3(0, 1, 0));
        const Bn = normalize(cross(T, up));
        const Nn = cross(Bn, T);
        const around = Nn.mul(positionLocal.x).add(Bn.mul(positionLocal.y));
        const cap = attribute('cap', 'float');
        const nWorld = varying(select(abs(cap).greaterThan(0.5), T.mul(cap), around), 'vNoodleNormal');
        const coat = varying(this.coat.element(base.add(ring)), 'vNoodleCoat');
        const shade = varying(hash(float(instanceIndex).add(4.2)), 'vNoodleShade');

        const mat = new THREE.MeshStandardNodeMaterial();
        mat.positionNode = here.xyz.add(around.mul(u.radius)).mul(here.w);
        mat.normalNode = normalize(cameraViewMatrix.mul(vec4(nWorld, 0)).xyz);
        const base0 = mix(vec3(u.color), vec3(u.color).mul(0.88), shade); // each noodle slightly different
        mat.colorNode = mix(base0, coat.xyz, coat.w.mul(0.9));
        mat.roughness = P0.roughness;
        this.material = mat;

        this.mesh = new THREE.Mesh(geo, mat);
        this.mesh.count = MAX;
        this.mesh.frustumCulled = false;
        this.mesh.castShadow = true;
        this.mesh.receiveShadow = true;
    }

    // push the slider values into the shader
    apply(p) {
        const u = this.u;
        u.seg.value = p.length / (PTS - 1);
        u.radius.value = p.thickness;
        // two segments meeting at the bend limit: their ends are this far apart
        u.minBend.value = 2 * u.seg.value * Math.cos(((p.bendLimit * Math.PI) / 180) / 2);
        u.stiffness.value = p.stiffness;
        u.gravity.value = p.gravity;
        u.friction.value = p.friction;
        u.airDrag.value = p.airDrag;
        u.iterations.value = Math.round(p.iterations);
        u.collide.value = p.collide ? 1 : 0;
        u.color.value.set(p.color);
        if (this.material) this.material.roughness = p.roughness;
    }

    setPlate(plate) {
        for (let i = 0; i < HEIGHT_SAMPLES; i++) this.heights[i] = plate.heights[i];
    }

    // drop one noodle at a world point (queued: one goes in per step, so
    // several dropped in the same frame all appear)
    spawn(x, y, z) {
        this.queue = this.queue ?? [];
        this.queue.push([x, y, z]);
        this.active = true;
    }

    // noodles still waiting to drop in
    get busy() { return (this.queue?.length ?? 0) > 0; }

    step(renderer, substeps) {
        if (!this.active) return; // no noodles yet: costs nothing
        for (let s = 0; s < substeps; s++) {
            const drop = this.queue?.shift();
            if (drop) {
                if (this.next >= MAX) this.next = 0; // the oldest noodle gets reused
                this.u.spawnStart.value = this.next;
                this.u.spawnEnd.value = this.next + 1;
                this.u.spawnPos.value.set(...drop);
                this.u.seed.value = Math.random() * 1000;
                this.next++;
            }
            renderer.compute(this.pointPass);
            this.u.spawnStart.value = 0;
            this.u.spawnEnd.value = 0;
            renderer.compute(this.chainPass);
        }
    }

    reset(renderer) {
        renderer.compute(this.clearPass);
        this.next = 0;
        this.queue = [];
        this.active = false;
    }
}
