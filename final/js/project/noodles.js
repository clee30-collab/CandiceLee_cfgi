// ------------------------------------------------------------------
// PROJECT ONLY: spaghetti, simulated on the GPU.
//
// How a noodle works (a "rope" simulation, verlet + constraints):
//   - each noodle is a chain of POINTS (beads on a string)
//   - pass 1 (one GPU thread per point): gravity, sliding downhill,
//     landing on the plate or table with friction, bumping into other
//     noodles, picking up sauce. A point held by the fork or spoon is
//     pinned to the cursor instead (the rest of the noodle hangs off it)
//   - a noodle can be CUT (knife, or the spoon's edge): the link between
//     two points breaks, and each piece carries on as its own noodle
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
    attribute, varying, cameraViewMatrix, materialRoughness, floor, atan, smoothstep, acos,
} from 'three/tsl';
import { photoColor, photoBump, place } from './foodtex.js';
import { pestoLook } from './foodsauce.js';

export const NOODLES = {
    length: 1.8,
    thickness: 0.03,
    bendLimit: 30,
    stiffness: 0.06,
    gravity: 20,
    friction: 0.7,       // how much a noodle's sliding slows each step it touches something (was 0.424)
    airDrag: 0.02,       // a little drag in the air too, so nothing flies about
    iterations: 6,
    substeps: 2,
    collide: true,
    clearance: 0.004,    // extra gap between noodles and the plate (bigger = never touches)
    dropRate: 4,
    color: "#ecd08a",
    roughness: 1,
    shade: 0.5,          // how much darker a noodle gets under other noodles (0 = off)
    tint: 1,             // how strongly sauce colours a noodle (0 = not at all, 1 = its full colour)
    sauceRough: 0.8,     // roughness where sauce coats a noodle (was 0.25: too shiny; 1 = no shine)
    fill: 0.12,          // soft light that lifts the darkest parts (less harsh contrast)
    selfShadow: false,   // noodles cast sharp shadows onto each other (high contrast)
    wave: 1,             // how wavy a dropped noodle is (0 = straight)
    minPiece: 3,         // the smallest piece a knife or spoon can cut off (points; 3 = about 2 links long)
    still: 0.3,          // a resting noodle slower than this just stops (no jiggling); 0 = off
    maxPop: 0.002,       // the most speed a push from below can give (per step). When rice or
                         // jello appears under a noodle, it's lifted onto it, not launched
};

const MAX = 64;  // noodles at most (the oldest gets reused)
// low poly: few points and few sides. The shading is smooth (normals point
// straight out of a round tube), so it still reads as a round noodle; only
// the outline is a little faceted. Raise SIDES / SUB for rounder, PTS for
// floppier (all cost more).
const PTS = 24;  // points per noodle (physics). Fewer = cheaper and steadier
const SUB = 3;   // drawn rings per physics segment: a smooth curve through the points
const SIDES = 6; // tube roundness (6 = hexagon outline, smooth shading)
const TABLE_EDGE = 3.2;

export class Noodles {
    constructor(peas, guard) {
        const N = MAX * PTS;
        this.pos = instancedArray(N, 'vec4');  // xyz, w = alive
        this.prev = instancedArray(N, 'vec4'); // last step's xyz (verlet velocity)
        this.coat = instancedArray(N, 'vec4'); // sauce: rgb + amount
        this.box = instancedArray(MAX * 2, 'vec4'); // each noodle's bounding box (min, max), so points only check noodles nearby
        this.cover = instancedArray(N, 'float'); // how much noodle lies on top of this point (for shading)
        this.link = instancedArray(N, 'float');  // 1 = joined to the next point, 0 = cut there
        this.hold = instancedArray(N, 'vec4');   // w = 1: held by the fork/spoon, xyz = where, from the cursor
        this.next = 0;
        this.active = false;

        const P0 = NOODLES;
        const u = this.u = {
            dt: uniform(1 / 120),
            dtRatio: uniform(1), // this step's length / the last step's (keeps motion right when the frame rate changes)
            seg: uniform(P0.length / (PTS - 1)),
            radius: uniform(P0.thickness),
            minBend: uniform(0),
            stiffness: uniform(P0.stiffness),
            gravity: uniform(P0.gravity),
            friction: uniform(P0.friction),
            airDrag: uniform(P0.airDrag),
            maxPop: uniform(P0.maxPop ?? 0.002),
            iterations: uniform(P0.iterations, 'int'),
            collide: uniform(1),
            clearance: uniform(0.004), // extra gap kept between a noodle and the plate
            calm: uniform(0), // 0 = moving freely, 1 = settling to a stop (set by the rest system)
            frozen: uniform(0), // 1 = hold still, only take on sauce (painting can't move a noodle)
            wake: uniform(0),   // 1 = nothing sleeps this step (just picked up / put down)
            spawnStart: uniform(0, 'int'), spawnEnd: uniform(0, 'int'),
            spawnPos: uniform(new THREE.Vector3()), seed: uniform(0),
            rimR: uniform(0), // a bowl's inside rim radius: noodles can't cross it (0 = no rim)
            color: uniform(new THREE.Color(P0.color)),
            paintPesto: uniform(0), // 1 = the sauce being painted is pesto (set by js/project/project.js)
            shade: uniform(P0.shade),
            fill: uniform(P0.fill),
            tint: uniform(P0.tint),
            sauceRough: uniform(P0.sauceRough),
            wave: uniform(P0.wave),
            still: uniform(P0.still),
            minPiece: uniform(P0.minPiece, 'int'),
            holdAt: uniform(new THREE.Vector3()), // the cursor's point in the air (fork tip / spoon bowl)
            cutA: uniform(new THREE.Vector2()), cutB: uniform(new THREE.Vector2()), // knife stroke (x, z)
        };
        this.apply(P0);

        // ---- the ground: js/project/plateguard.js keeps noodles out of
        // the plate (the real mesh, tilted exactly, the tube's thickness) ----
        this.guard = guard;
        const pu = peas.u;
        const linked = (k) => this.link.element(k).greaterThan(0.5);
        const held = (k) => this.hold.element(k).w.greaterThan(0.5);
        const keepOut = (P) => guard.keepOut(P, u.radius.add(u.clearance));
        // sleeping (see the point pass): after this many still steps, and
        // nudges up to this size are ignored
        const SLEEP_W = float(2 + 40);       // ~1/6 s at 240 steps a second
        const sleepTiny = u.radius.mul(0.6);
        // the part of a push beyond maxPop (moved without giving it speed)
        const carry = (push) => {
            const l = length(push);
            return push.mul(max(float(0), float(1).sub(u.maxPop.div(max(l, 1e-6)))));
        };

        // ---- pass 1: every point moves on its own ----
        const pointPass = Fn(() => {
            const idx = int(instanceIndex);
            const n = idx.div(PTS);
            const i = idx.mod(PTS);
            const p = this.pos.element(idx);
            const q = this.prev.element(idx);
            const c = this.coat.element(idx);
            const fi = float(i), fn = float(n);

            // spawn: a long, loosely wandering strand dropped from above the
            // pointer. Its heading drifts along two random waves (a slow
            // sweep + a smaller wiggle), so no two look alike and none look
            // like a perfect geometric coil. Each point walks the strand up
            // to itself, then it's centred on the pointer.
            If(n.greaterThanEqual(u.spawnStart).and(n.lessThan(u.spawnEnd)), () => {
                const sd = fn.add(u.seed);
                const a0 = hash(sd.add(3.1)).mul(6.283);
                const f1 = hash(sd.add(1.7)).mul(3).add(2.5), p1 = hash(sd.add(2.3)).mul(6.283);
                const f2 = hash(sd.add(5.9)).mul(5).add(7), p2 = hash(sd.add(6.1)).mul(6.283);
                const amp1 = hash(sd.add(8.2)).mul(0.5).add(0.6).mul(u.wave);
                const amp2 = hash(sd.add(4.4)).mul(0.2).add(0.2).mul(u.wave);
                const heading = (k) => {
                    const s0 = float(k).mul(u.seg);
                    return a0.add(sin(s0.mul(f1).add(p1)).mul(amp1)).add(sin(s0.mul(f2).add(p2)).mul(amp2));
                };
                const walk = vec2(0).toVar();
                Loop({ start: int(0), end: i, type: 'int', name: 'walkStep' }, ({ walkStep: k }) => {
                    const h = heading(k);
                    walk.addAssign(vec2(cos(h), sin(h)).mul(u.seg));
                });
                const mid = vec2(0).toVar();
                Loop({ start: int(0), end: int(PTS / 2), type: 'int', name: 'midStep' }, ({ midStep: k }) => {
                    const h = heading(k);
                    mid.addAssign(vec2(cos(h), sin(h)).mul(u.seg));
                });
                const xz = u.spawnPos.xz.add(walk.sub(mid)).toVar(); // (full length: a squashed strand would stretch out again and squirm)
                const y = u.spawnPos.y.add(0.12).add(sin(fi.mul(0.4).add(p1)).mul(0.03)).toVar();
                // a bowl: any of the strand past the rim's wall starts just
                // inside it, at rest (so the wall never flings it in)
                If(u.rimR.greaterThan(0), () => {
                    const L = guard.toLocal.mul(vec4(xz.x, y, xz.y, 1)).xyz.toVar();
                    const rl = length(L.xz), wall = u.rimR.sub(u.radius).sub(0.01);
                    If(rl.greaterThan(wall), () => {
                        L.xz.assign(L.xz.mul(wall.div(rl)));
                        const W = guard.toWorld.mul(vec4(L, 1)).xyz;
                        xz.assign(W.xz); y.assign(W.y);
                    });
                });
                p.assign(vec4(xz.x, y, xz.y, 1));
                q.assign(vec4(xz.x, y, xz.y, 0));
                c.assign(vec4(0));
                this.cover.element(idx).assign(0);
                this.link.element(idx).assign(select(i.lessThan(PTS - 1), float(1), float(0)));
            });

            // held by the fork or spoon: pinned to the cursor, nothing else
            If(p.w.greaterThan(0.5).and(held(idx)), () => {
                // (kept out of the plate and food like the rest of the noodle:
                // a held point stuck inside a jello while its neighbours are
                // pushed out on top would tug back and forth and jitter)
                const H = keepOut(u.holdAt.add(this.hold.element(idx).xyz)).xyz;
                p.assign(vec4(H, 1));
                q.assign(vec4(H, 0));
            }).ElseIf(p.w.greaterThan(0.5), () => {
                const P = p.xyz.toVar();
                const V = P.sub(q.xyz).mul(u.dtRatio).mul(float(1).sub(u.airDrag)).mul(float(1).sub(u.calm.mul(0.35))).toVar();
                const r = u.radius;
                const dt2 = u.dt.mul(u.dt);
                const touching = q.w.greaterThan(0.5); // it was resting on something last step

                // gravity (sliding downhill happens by itself: the surface
                // pushes back along its slope, gravity keeps the rest)
                V.y.subAssign(u.gravity.mul(dt2));

                // sauce painted over a noodle coats it
                If(pu.paintOn.greaterThan(0.5).and(length(P.xz.sub(pu.paintPos)).lessThan(pu.paintR)), () => {
                    // (how much is pesto rides in blue: blue + 2 x pesto in
                    // 255ths, as on the other food, js/project/foodsauce.js)
                    const kP = floor(c.z.mul(0.5));
                    const was = clamp(vec4(c.x, c.y, c.z.sub(kP.mul(2)), c.w), vec4(0), vec4(1)); // (never let a bad value build up)
                    const amount = select(was.w.lessThan(0.01), float(1), float(0.35));
                    const rgb = mix(was.xyz, clamp(vec3(pu.paintColor), 0, 1), amount);
                    const pesto = mix(clamp(kP.div(255), 0, 1), u.paintPesto, amount);
                    c.assign(vec4(rgb.x, rgb.y, rgb.z.add(floor(pesto.mul(255).add(0.5)).mul(2)), min(was.w.add(0.25), 1)));
                });

                // frozen (only sauce is being painted): nothing moves
                If(u.frozen.lessThan(0.5), () => {
                    // other noodles: push apart (skipping this noodle's close
                    // neighbours), and, in the same loop, measure how much noodle
                    // lies on top of this point (the shading uses it: a noodle
                    // underneath another loses its light and its shine)
                    const covered = float(0).toVar();
                    const before = P.toVar(); // (to see how far other noodles pushed it)
                    If(u.collide.greaterThan(0.5), () => {
                        const minD = r.mul(2);
                        const near = r.mul(3.5);
                        // only noodles whose box is near this point (a pile is
                        // checked properly, the far side of the plate is skipped)
                        Loop({ start: int(0), end: int(MAX), type: 'int', name: 'other' }, ({ other: m }) => {
                            const lo = this.box.element(m.mul(2)).xyz.sub(near);
                            const hi = this.box.element(m.mul(2).add(1)).xyz.add(near);
                            const inside = P.x.greaterThan(lo.x).and(P.x.lessThan(hi.x))
                                .and(P.y.greaterThan(lo.y)).and(P.y.lessThan(hi.y))
                                .and(P.z.greaterThan(lo.z)).and(P.z.lessThan(hi.z));
                            If(inside, () => {
                                Loop({ start: m.mul(PTS), end: m.mul(PTS).add(PTS), type: 'int', name: 'pt' }, ({ pt: j }) => {
                                    const o = this.pos.element(j);
                                    // (its own neighbours along the chain don't count; after a cut
                                    // they're separate pieces, but still close by)
                                    const sameNear = j.div(PTS).equal(n).and(abs(j.mod(PTS).sub(i)).lessThan(3));
                                    If(o.w.greaterThan(0.5).and(sameNear.not()), () => {
                                        const dd = P.sub(o.xyz);
                                        const dl = length(dd);
                                        If(dl.lessThan(minD).and(dl.greaterThan(0.00001)), () => {
                                            P.addAssign(dd.div(dl).mul(minD.sub(dl).mul(0.5)));
                                        });
                                        If(dl.lessThan(near).and(j.div(PTS).notEqual(n)), () => {
                                            const above = clamp(o.y.sub(P.y).div(r.mul(1.5)), 0, 1);
                                            covered.addAssign(float(1).sub(dl.div(near)).mul(above));
                                        });
                                    });
                                });
                            });
                        });
                    });

                    const cv = this.cover.element(idx);
                    cv.assign(mix(cv, min(covered, 3), 0.3)); // smoothed, so shading doesn't flicker

                    // lying on another noodle counts as resting on something too
                    // (it was pushed up by one), so it grips instead of sliding off
                    const bumped = P.y.sub(before.y).greaterThan(0.00001);
                    const resting = touching.or(bumped);
                    // asleep: resting and still for a moment (prev w counts the
                    // steps, see below). It holds still: no gravity, and nudges
                    // smaller than `sleepTiny` from the noodles around it are
                    // ignored. A real shove (bigger) wakes it. This is what keeps
                    // a pile, or a noodle against a jello, from twitching forever
                    const awake = this.box.element(n.mul(2)).w.greaterThan(0.5).or(u.wake.greaterThan(0.5)); // (held: never asleep)
                    const asleep = q.w.greaterThan(SLEEP_W).and(awake.not()).and(length(P.sub(before)).lessThan(sleepTiny));
                    If(asleep, () => { P.assign(before); V.assign(vec3(0)); });
                    // friction: resting on something slows its sliding (sideways
                    // only: gravity and the plate pushing back up don't count)
                    If(resting, () => { V.xz.assign(V.xz.mul(float(1).sub(u.friction))); });
                    // stillness (static friction): a resting point sliding slower
                    // than this stops dead, so noodles don't glide or shiver
                    const stuck = asleep.or(resting.and(length(V.xz).lessThan(u.still.mul(u.dt))));
                    If(stuck, () => { V.xz.assign(vec2(0)); });
                    // a stuck point ignores tiny sideways nudges: each step gravity
                    // pulls it down and the plate (or the noodle under it) pushes
                    // it back out along its slope, which on its own would creep it
                    // downhill and jitter it on bumpy spots. Real shoves (another
                    // noodle landing on it, a utensil) are bigger and still move it
                    const tiny = u.gravity.mul(dt2).mul(3);
                    If(stuck.and(length(P.xz.sub(before.xz)).lessThan(tiny)), () => { P.xz.assign(before.xz); });
                    const NP = P.add(V).toVar();
                    // stay on the table
                    const rn = length(NP.xz);
                    If(rn.greaterThan(TABLE_EDGE), () => { NP.xz.assign(NP.xz.div(rn).mul(TABLE_EDGE)); });
                    // a bowl: an invisible wall straight up from its inside rim.
                    // No noodle crosses it (one put down on the edge is held
                    // in, and none slides or gets pushed out over the rim)
                    // (the wall stops it dead: being put back inside gives it no
                    // speed, so nothing gets flung back across the bowl)
                    const wallShift = vec3(0).toVar();
                    If(u.rimR.greaterThan(0), () => {
                        const L = guard.toLocal.mul(vec4(NP, 1)).xyz.toVar();
                        const rl = length(L.xz);
                        const wall = u.rimR.sub(u.radius);
                        If(rl.greaterThan(wall), () => {
                            L.xz.assign(L.xz.mul(wall.div(rl)));
                            const W = guard.toWorld.mul(vec4(L, 1)).xyz;
                            wallShift.assign(W.sub(NP));
                            NP.assign(W);
                        });
                    });
                    // never inside the plate or the table
                    const safe = keepOut(NP).toVar();
                    // (stuck: a small push out of the plate lifts it straight up instead)
                    const out = safe.xyz.sub(NP);
                    If(stuck.and(length(out).lessThan(tiny)).and(out.y.greaterThan(0)), () => {
                        safe.assign(vec4(NP.x, NP.y.add(length(out).div(max(out.y.div(max(length(out), 1e-6)), 0.3))), NP.z, safe.w));
                    });

                    // the push out becomes speed (that's how it bounces off the
                    // plate), but only up to maxPop: if the ground suddenly rose
                    // under it (rice or jello put on top of it), the rest of the
                    // push just lifts it, so it rides up instead of flying off
                    // (stuck: it ends the step with no speed at all, so the push
                    // back out of the plate never builds up into a bounce or a float)
                    // (w: 0 = in the air, 1 = touching, 2+ = stuck, counting the
                    // steps it has been, up to 200)
                    q.assign(select(stuck, vec4(safe.xyz, min(max(q.w, 1).add(1), 200)),
                        vec4(P.add(wallShift).add(V.mul(min(length(wallShift).mul(1e4), 1))).add(carry(safe.xyz.sub(NP))), max(safe.w, select(bumped, float(1), float(0))))));
                    p.assign(vec4(safe.xyz, p.w));
                });
            });
        });
        this.pointPass = pointPass().compute(N);

        // ---- pass 2: each noodle keeps its length and its bend limit ----
        const chainPass = Fn(() => {
            const base = int(instanceIndex).mul(PTS);
            // a thrown-away or wiped point (trash, napkin) takes its whole
            // PIECE with it: the points joined to it, up to the cuts on either
            // side. Pieces cut off the same noodle are separate food: they
            // stay. (The links of a removed piece are cut too, so nothing
            // pulls its points back to life)
            const any = float(0).toVar();
            Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                If(this.pos.element(base.add(i)).w.greaterThan(0.5), () => { any.assign(1); });
            });
            If(any.greaterThan(0.5), () => {
                const start = int(0).toVar(), dead = float(0).toVar(), left = float(0).toVar();
                Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                    If(this.pos.element(base.add(i)).w.lessThan(0.5), () => { dead.assign(1); });
                    If(i.equal(PTS - 1).or(linked(base.add(i)).not()), () => {
                        If(dead.greaterThan(0.5), () => {
                            Loop({ start: start, end: i.add(1), type: 'int', name: 'j' }, ({ j }) => {
                                this.pos.element(base.add(j)).assign(vec4(0));
                                this.link.element(base.add(j)).assign(0);
                            });
                        }).Else(() => { left.assign(1); });
                        start.assign(i.add(1));
                        dead.assign(0);
                    });
                });
                If(left.lessThan(0.5), () => {
                    this.box.element(int(instanceIndex).mul(2)).assign(vec4(1e5));
                    this.box.element(int(instanceIndex).mul(2).add(1)).assign(vec4(-1e5));
                }).Else(() => {
                    Loop({ start: int(0), end: u.iterations, type: 'int', name: 'iter' }, () => {
                        // spacing: each pair of neighbours back to `seg` apart
                        // (not across a cut; a held point doesn't move, its
                        // neighbour does all the moving)
                        Loop({ start: int(0), end: int(PTS - 1), type: 'int' }, ({ i }) => {
                            const a = base.add(i);
                            const A = this.pos.element(a);
                            const B = this.pos.element(a.add(1));
                            const wa = select(held(a), float(0), float(1));
                            const wb = select(held(a.add(1)), float(0), float(1));
                            If(linked(a).and(wa.add(wb).greaterThan(0)), () => {
                                const d = B.xyz.sub(A.xyz);
                                const L = max(length(d), 0.00001);
                                const corr = d.mul(L.sub(u.seg).div(L)).div(wa.add(wb));
                                A.assign(vec4(A.xyz.add(corr.mul(wa)), 1));
                                B.assign(vec4(B.xyz.sub(corr.mul(wb)), 1));
                            });
                        });
                        // bending: points two apart can't get closer than the
                        // bend limit allows, and spring back straight a little
                        Loop({ start: int(0), end: int(PTS - 2), type: 'int' }, ({ i }) => {
                            const a = base.add(i);
                            const A = this.pos.element(a);
                            const B = this.pos.element(a.add(2));
                            const wa = select(held(a), float(0), float(1));
                            const wb = select(held(a.add(2)), float(0), float(1));
                            If(linked(a).and(linked(a.add(1))).and(wa.add(wb).greaterThan(0)), () => {
                                const d = B.xyz.sub(A.xyz);
                                const L = max(length(d), 0.00001);
                                const straight = u.seg.mul(2);
                                // (only in the air: lying on something, a noodle keeps the
                                // shape it landed in instead of slowly squirming straight)
                                const air = select(this.prev.element(a).w.greaterThan(0.5).or(this.prev.element(a.add(2)).w.greaterThan(0.5)), float(0), float(1));
                                const want = max(L.add(straight.sub(L).mul(u.stiffness).mul(air)), u.minBend);
                                const corr = d.mul(want.sub(L).div(L)).div(wa.add(wb));
                                A.assign(vec4(A.xyz.sub(corr.mul(wa)), 1));
                                B.assign(vec4(B.xyz.add(corr.mul(wb)), 1));
                            });
                        });
                    });
                    // this noodle's bounding box (for the collision culling above)
                    // (and w = 1 if any of it is held: a held noodle never sleeps,
                    // so the rest of it follows the utensil instead of stretching)
                    const lo = vec3(1e5).toVar(), hi = vec3(-1e5).toVar();
                    const anyHeld = float(0).toVar();
                    Loop({ start: int(0), end: int(PTS), type: 'int' }, ({ i }) => {
                        const P = this.pos.element(base.add(i));
                        If(P.w.greaterThan(0.5), () => { // (pieces thrown away don't count)
                            lo.assign(min(lo, P.xyz)); hi.assign(max(hi, P.xyz));
                        });
                        If(held(base.add(i)), () => { anyHeld.assign(1); });
                    });
                    this.box.element(int(instanceIndex).mul(2)).assign(vec4(lo, anyHeld));
                    this.box.element(int(instanceIndex).mul(2).add(1)).assign(vec4(hi, 0));
                });
            });
        });
        this.chainPass = chainPass().compute(MAX);

        // ---- pass 3 (one GPU thread per point, all at once): nothing ends
        // up in the plate or table. The point itself, and the middle of the
        // segments either side of it (so the straight bit of tube between two
        // points can't cut through a rim): whichever needs the biggest push.
        const outPass = Fn(() => {
            const idx = int(instanceIndex);
            const i = idx.mod(PTS);
            const A = this.pos.element(idx);
            If(A.w.greaterThan(0.5).and(held(idx).not()), () => {
                // a stuck point (resting, not sliding: w = 2) that the length
                // and bend step only tugged a tiny bit stays put, so
                // a resting noodle doesn't keep creeping or twitching. Its
                // spot from before that step is in prev (it has no speed)
                const pv = this.prev.element(idx);
                const tiny = u.gravity.mul(u.dt.mul(u.dt)).mul(3);
                const heldNoodle = this.box.element(idx.div(PTS).mul(2)).w.greaterThan(0.5);
                const limit = select(pv.w.greaterThan(SLEEP_W).and(heldNoodle.not()).and(u.wake.lessThan(0.5)), sleepTiny, tiny); // (asleep: bigger tugs ignored too)
                If(pv.w.greaterThan(1.5).and(length(A.xyz.sub(pv.xyz)).lessThan(limit)), () => {
                    A.assign(vec4(pv.xyz, A.w));
                });
                const push = keepOut(A.xyz).xyz.sub(A.xyz).toVar();
                If(i.greaterThan(0).and(linked(idx.sub(1))), () => {
                    const M = A.xyz.add(this.pos.element(idx.sub(1)).xyz).mul(0.5);
                    const pm = keepOut(M).xyz.sub(M);
                    If(length(pm).greaterThan(length(push)), () => { push.assign(pm); });
                });
                If(i.lessThan(PTS - 1).and(linked(idx)), () => {
                    const M = A.xyz.add(this.pos.element(idx.add(1)).xyz).mul(0.5);
                    const pm = keepOut(M).xyz.sub(M);
                    If(length(pm).greaterThan(length(push)), () => { push.assign(pm); });
                });
                // (a stuck point: a small push lifts it straight up, no creeping sideways)
                If(pv.w.greaterThan(1.5).and(length(push).lessThan(tiny)).and(push.y.greaterThan(0)), () => {
                    push.assign(vec3(0, length(push).div(max(push.y.div(max(length(push), 1e-6)), 0.3)), 0));
                });
                A.assign(vec4(A.xyz.add(push), 1));
                // (the same: a big push lifts it, it doesn't launch it)
                pv.assign(vec4(pv.xyz.add(select(pv.w.greaterThan(1.5), push, carry(push))), pv.w));
            });
        });
        this.outPass = outPass().compute(N);

        this.clearPass = Fn(() => {
            this.pos.element(instanceIndex).assign(vec4(0));
            this.prev.element(instanceIndex).assign(vec4(0));
            this.coat.element(instanceIndex).assign(vec4(0));
            this.cover.element(instanceIndex).assign(0);
            this.link.element(instanceIndex).assign(0);
            this.hold.element(instanceIndex).assign(vec4(0));
            If(instanceIndex.lessThan(MAX * 2), () => {
                this.box.element(instanceIndex).assign(vec4(select(instanceIndex.mod(2).equal(0), float(1e5), float(-1e5))));
            });
        })().compute(N);

        // ---- cutting rules (knife and spoon) ----
        // A cut never makes a piece shorter than `minPiece` points: a cut
        // that would is simply refused, and the piece stays as it is (a
        // single point has no length to draw, so it looked like it vanished).
        // canCut(idx): the link idx -> idx+1 may break, i.e. the piece on
        // each side of it is long enough.
        const canCut = (idx) => {
            const i = idx.mod(PTS);
            const ok = float(1).toVar();
            // left piece: points idx, idx-1, ... joined back to idx-k
            Loop({ start: int(1), end: u.minPiece, type: 'int', name: 'back' }, ({ back: k }) => {
                If(i.sub(k).lessThan(0), () => { ok.assign(0); }).Else(() => {
                    If(linked(idx.sub(k)).not(), () => { ok.assign(0); });
                });
            });
            // right piece: points idx+1, idx+2, ... joined on to idx+1+k
            Loop({ start: int(1), end: u.minPiece, type: 'int', name: 'fwd' }, ({ fwd: k }) => {
                If(i.add(1).add(k).greaterThan(PTS - 1), () => { ok.assign(0); }).Else(() => {
                    If(linked(idx.add(k)).not(), () => { ok.assign(0); });
                });
            });
            return ok.greaterThan(0.5);
        };
        // several links that want to break close together (all threads
        // decide at once): only the lowest one in any `minPiece` stretch
        // does, so two cuts can't land side by side and leave a crumb
        const firstInStretch = (idx, wants) => {
            const i = idx.mod(PTS);
            const first = float(1).toVar();
            Loop({ start: int(1), end: u.minPiece, type: 'int', name: 'below' }, ({ below: k }) => {
                If(i.sub(k).greaterThanEqual(0), () => {
                    If(wants(idx.sub(k)), () => { first.assign(0); });
                });
            });
            return first.greaterThan(0.5);
        };

        // ---- the knife: links the stroke cutA -> cutB crosses break
        // (one thread per link; runs only while the knife moves) ----
        const cross2 = (a, b) => a.x.mul(b.y).sub(a.y.mul(b.x));
        const knifeHits = (k) => {
            const A = this.pos.element(k), B = this.pos.element(k.add(1));
            const p = A.xz, r = B.xz.sub(A.xz);
            const q = u.cutA, sv = u.cutB.sub(u.cutA);
            const den = cross2(r, sv);
            const safe = select(abs(den).greaterThan(1e-9), den, float(1e-9));
            const t = cross2(q.sub(p), sv).div(safe);
            const w = cross2(q.sub(p), r).div(safe);
            return k.mod(PTS).lessThan(PTS - 1).and(A.w.greaterThan(0.5)).and(linked(k)).and(held(k).not())
                .and(abs(den).greaterThan(1e-9))
                .and(t.greaterThanEqual(0)).and(t.lessThanEqual(1)).and(w.greaterThanEqual(0)).and(w.lessThanEqual(1));
        };
        this.knifePass = Fn(() => {
            const idx = int(instanceIndex);
            If(knifeHits(idx), () => {
                If(canCut(idx).and(firstInStretch(idx, knifeHits)), () => {
                    const A = this.pos.element(idx), B = this.pos.element(idx.add(1));
                    this.link.element(idx).assign(0);
                    // a tiny nudge apart, so the cut shows
                    const r = B.xz.sub(A.xz);
                    const dir = normalize(vec3(r.x, 0, r.y).add(vec3(0.00001, 0, 0))).mul(0.004);
                    A.assign(vec4(A.xyz.sub(dir), 1));
                    B.assign(vec4(B.xyz.add(dir), 1));
                });
            });
        })().compute(N);

        // ---- the spoon's edge: a noodle half in the scoop breaks where it
        // leaves the scoop (run once, right after a scoop). If that would
        // leave a too-small piece, it doesn't break: that bit just hangs
        // off the spoon with the rest ----
        const edgeWants = (k) => k.mod(PTS).lessThan(PTS - 1).and(linked(k))
            .and(this.hold.element(k).w.notEqual(this.hold.element(k.add(1)).w));
        this.edgePass = Fn(() => {
            const idx = int(instanceIndex);
            If(edgeWants(idx), () => {
                If(canCut(idx).and(firstInStretch(idx, edgeWants)), () => {
                    this.link.element(idx).assign(0);
                });
            });
        })().compute(N);

        // ---- the trash (js/project/utensils.js): what the fork/spoon holds
        // is thrown away. A dead point takes its whole piece with it (the
        // next chain pass clears the rest of that piece, as for the napkin) ----
        this.trashPass = Fn(() => {
            const idx = int(instanceIndex);
            If(this.hold.element(idx).w.greaterThan(0.5), () => {
                this.pos.element(idx).assign(vec4(0));
                this.hold.element(idx).assign(vec4(0));
            });
        })().compute(N);

        // ---- drawing: one tube, drawn MAX times, bent onto the points ----
        // the tube's vertices store (x, y) = around the circle, z = where
        // along the noodle (in points; 0.25 steps = SUB rings per segment).
        // The rings follow a smooth curve THROUGH the points (Catmull-Rom),
        // so bends are round, never a sharp corner. An extra ring at each end
        // shrinks to a point to cap it.
        const verts = [], caps = [], index = [];
        const along = (PTS - 1) * SUB + 1;
        const rings = along + 2;
        for (let k = 0; k < rings; k++) {
            const t = Math.min(along - 1, Math.max(0, k - 1)) / SUB;
            const cap = k === 0 ? -1 : k === rings - 1 ? 1 : 0;
            for (let s = 0; s < SIDES; s++) {
                const a = (s / SIDES) * Math.PI * 2;
                const sc = cap ? 0 : 1;
                verts.push(Math.cos(a) * sc, Math.sin(a) * sc, t);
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
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((verts.length / 3) * 2), 2)); // (unused; stops a three.js warning)
        geo.setIndex(index);

        const base = int(instanceIndex).mul(PTS);
        // read the tube's ORIGINAL vertex (the geometry attribute itself):
        // positionLocal gets replaced by the bent position once positionNode is
        // applied, and anything worked out after that (the sauce colour, the
        // shading under other noodles) would look up the wrong points
        const raw = attribute('position', 'vec3');
        const t = raw.z;
        const k1 = min(int(t.floor()), int(PTS - 2));
        const f = t.sub(float(k1));
        const at = (k) => this.pos.element(base.add(clamp(k, int(0), int(PTS - 1))));
        const Q0 = at(k1.sub(1)).xyz, p1 = at(k1).xyz, p2 = at(k1.add(1)).xyz, Q3 = at(k1.add(2)).xyz;
        // cuts: is this segment joined, and the ones either side?
        const cutL = k1.greaterThan(0).and(linked(base.add(max(k1.sub(1), int(0)))).not());
        const cutHere = linked(base.add(k1)).not();
        const cutR = k1.lessThan(PTS - 2).and(linked(base.add(k1).add(1)).not());
        // across a cut the curve can't look at the other piece: pretend the
        // noodle carries straight on instead
        const p0 = select(cutL, p1.mul(2).sub(p2), Q0);
        const p3 = select(cutR, p2.mul(2).sub(p1), Q3);
        // Catmull-Rom: the smooth curve through p1 -> p2 (p0, p3 steer it)
        const c1 = p2.sub(p0), c2 = p0.mul(2).sub(p1.mul(5)).add(p2.mul(4)).sub(p3);
        const c3 = p1.mul(3).sub(p0).sub(p2.mul(3)).add(p3);
        const here = p1.mul(2).add(c1.mul(f)).add(c2.mul(f.mul(f))).add(c3.mul(f.mul(f).mul(f))).mul(0.5);
        const slope = c1.add(c2.mul(f.mul(2))).add(c3.mul(f.mul(f).mul(3))).mul(0.5);
        const alive = min(at(k1).w, at(k1.add(1)).w);
        // a cut segment draws nothing between its two points: a flat round
        // end on each piece (the rings fold onto the point, like real cut
        // spaghetti), and nothing across the gap
        const leftEnd = f.lessThan(0.5);
        const fullRing = f.lessThan(0.01).or(f.greaterThan(0.99));
        const endDir = select(leftEnd, p1.sub(Q0), Q3.sub(p2)); // points along the piece
        const Tc = normalize(select(cutHere, endDir, slope).add(vec3(0, 0, 0.000001)));
        const T = Tc;
        const up = select(abs(T.y).greaterThan(0.95), vec3(1, 0, 0), vec3(0, 1, 0));
        const Bn = normalize(cross(T, up));
        const Nn = cross(Bn, T);
        const around = Nn.mul(raw.x).add(Bn.mul(raw.y));
        const cap = attribute('cap', 'float');
        const cutFace = cutHere.and(fullRing.not()); // the centre of a cut end
        const cutNormal = select(leftEnd, T, T.negate());
        const nWorld = varying(select(abs(cap).greaterThan(0.5), T.mul(cap), select(cutFace, cutNormal, around)), 'vNoodleNormal');
        // sauce: blended between points without fading to black where one
        // point has none (colour weighted by how coated each point is)
        const cA = this.coat.element(base.add(k1)), cB = this.coat.element(base.add(k1).add(1));
        // (everything clamped to 0..1: a sauce colour can never come out
        // brighter than white or darker than black)
        const wA = clamp(cA.w, 0, 1), wB = clamp(cB.w, 0, 1);
        const coatW = mix(wA, wB, f);
        // (unpack the pesto from blue)
        const kA = floor(cA.z.mul(0.5)), kB = floor(cB.z.mul(0.5));
        const rgbA = clamp(vec3(cA.x, cA.y, cA.z.sub(kA.mul(2))), 0, 1), rgbB = clamp(vec3(cB.x, cB.y, cB.z.sub(kB.mul(2))), 0, 1);
        const coatRGB = clamp(mix(rgbA.mul(wA), rgbB.mul(wB), f).div(max(coatW, 0.001)), 0, 1);
        const coatP = clamp(mix(kA.div(255).mul(wA), kB.div(255).mul(wB), f).div(max(coatW, 0.001)), 0, 1);
        const coat = varying(vec4(coatRGB, coatW), 'vNoodleCoat');
        const coatPesto = varying(coatP, 'vNoodlePesto');
        // where on the noodle (pesto bits: about 0.01 cells; 19 around the tube)
        const pestoAt = varying(vec2(t.mul(P0.length / (PTS - 1) / 0.01), atan(raw.y, raw.x).div(Math.PI * 2).add(0.5).mul(19)), 'vNoodleAt');
        const shade = varying(hash(float(instanceIndex).add(4.2)), 'vNoodleShade');
        const covered = varying(mix(this.cover.element(base.add(k1)), this.cover.element(base.add(k1).add(1)), f), 'vNoodleCover');

        const mat = new THREE.MeshStandardNodeMaterial();
        const drawn = select(cutHere, select(leftEnd, p1, p2), here);
        const ring = select(cutFace, float(0), float(1));
        mat.positionNode = drawn.add(around.mul(u.radius).mul(ring)).mul(alive);
        // the noodle photo (js/project/foodtex.js): along the noodle and
        // around it (around: by the angle from one side, so the picture
        // meets itself mirrored, with no seam line down the noodle)
        // (along: the whole noodle = the picture's width; around: half way
        // round and back, at the same scale, a thin strip of the picture)
        const nArc = Math.PI * P0.thickness / P0.length;
        const nUV = place('noodles', varying(vec2(t.div(PTS - 1), acos(clamp(raw.x, -1, 1)).div(Math.PI).mul(nArc)), 'vNoodleUV'),
            vec2(1, nArc), vec2(shade, hash(shade.add(2.9))));
        mat.normalNode = photoBump('noodles', nUV, normalize(cameraViewMatrix.mul(vec4(nWorld, 0)).xyz), 0.0015);
        const base0 = photoColor('noodles', nUV, vec3(u.color)).mul(mix(float(1), float(0.9), shade)); // each noodle slightly different
        // sauce colours the noodle and makes it wet and glossy where it
        // coats it (no bumps, no extra layer)
        // (one pass of sauce already gives its full colour: a coat that
        // only partly covers left the noodle showing through, so every
        // sauce looked dimmer on noodles than on the plate)
        const coatK = smoothstep(0.02, 0.3, coat.w).mul(u.tint);
        const sauceCol = mix(coat.xyz, pestoLook(base0, pestoAt), coatPesto);
        mat.colorNode = clamp(mix(base0, sauceCol, coatK), 0, 1);
        // (sauce on a noodle is a thin matte coat, not a wet shine: a glossy
        // coat on a pile of round noodles was all highlights)
        mat.roughnessNode = mix(materialRoughness, u.sauceRough, clamp(coatK, 0, 1));
        // shading under other noodles: the environment light and its
        // reflections (the HDRI: most of the light here, and it casts no
        // shadows) fade where noodles lie on top, and the underside facing
        // the plate is in the dark too. The shadow light's own shadows do the
        // rest. So a noodle underneath reads as underneath, not see-through.
        // Kept gentle: a noodle underneath is a little darker, never black,
        // and a soft fill light lifts the deepest shade (no harsh
        // dark-vs-bright contrast where noodles pile up)
        const down = clamp(nWorld.y.negate(), 0, 1);
        const under = clamp(covered.mul(0.3).mul(u.shade), 0, 0.45); // at most 45% darker
        mat.aoNode = float(1).sub(under).mul(float(1).sub(down.mul(0.3).mul(u.shade)));
        mat.emissiveNode = mat.colorNode.mul(u.fill);
        mat.roughness = P0.roughness;
        this.material = mat;

        // drawn AFTER the plate's sauce layer: that layer is nudged toward the
        // camera so it sits on the plate, and seen at an angle the nudge was
        // enough to paint sauce (and its shading) over the bottom of a noodle.
        // Being in the later "transparent" group fixes that; it's still fully
        // solid (opacity 1) and still hides what's behind it.
        mat.transparent = true;
        mat.depthWrite = true;
        this.mesh = new THREE.Mesh(geo, mat);
        this.mesh.renderOrder = 2;
        this.mesh.count = MAX;
        this.mesh.frustumCulled = false;
        this.mesh.castShadow = true;
        this.mesh.receiveShadow = P0.selfShadow; // off: their sharp shadows on each other were the harshest dark bits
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
        u.maxPop.value = p.maxPop;
        u.iterations.value = Math.round(p.iterations);
        u.collide.value = p.collide ? 1 : 0;
        u.clearance.value = p.clearance;
        u.color.value.set(p.color);
        u.shade.value = p.shade;
        u.fill.value = p.fill;
        u.tint.value = p.tint;
        u.sauceRough.value = p.sauceRough;
        if (this.mesh && this.mesh.receiveShadow !== p.selfShadow) {
            this.mesh.receiveShadow = p.selfShadow;
            this.material.needsUpdate = true;
        }
        u.wave.value = p.wave;
        u.still.value = p.still;
        u.minPiece.value = Math.max(2, Math.round(p.minPiece));
        if (this.material) this.material.roughness = p.roughness;
    }

    // drop one noodle at a world point (queued: one goes in per step, so
    // several dropped in the same frame all appear)
    spawn(x, y, z) {
        // start above whatever's already there (the spot under the mouse can
        // be the plate under rice: a noodle starting there would stay under
        // the rice; one put down after it should land on it)
        const g = this.guard;
        if (g?.toLocal && g.grid) {
            const L = new THREE.Vector3(x, y, z).applyMatrix4(g.toLocal.value);
            const top = g.topAt(L.x, L.z, 0.15);
            if (top > L.y) { L.y = top; L.applyMatrix4(g.toWorld.value); x = L.x; y = L.y; z = L.z; }
        }
        this.queue = this.queue ?? [];
        this.queue.push([x, y, z]);
        this.active = true;
    }

    // ---- for the utensils (js/project/utensils.js) ----
    // the noodle points, read back from the GPU (only on a click)
    async read(renderer) {
        return new Float32Array(await renderer.getArrayBufferAsync(this.pos.value));
    }
    // hold points (Float32Array, 4 per point: offset xyz from the cursor, w = 1 held)
    setHold(arr, renderer, breakEdges = false) {
        this.hold.value.array.set(arr);
        this.hold.value.needsUpdate = true;
        if (breakEdges) renderer.compute(this.edgePass);
        this.wakeSteps = 4; // (nothing sleeps for a moment: the held noodle follows at once)
    }
    // throw away what the fork/spoon holds (see trashPass)
    trashHeld(renderer) {
        renderer.compute(this.trashPass);
        this.hold.value.array.fill(0); // (the CPU copy too, so it isn't uploaded back)
        this.wakeSteps = 4;
    }
    // the knife moved from a to b (x, z): cut what it crossed
    cut(renderer, a, b) {
        if (!this.active) return;
        this.u.cutA.value.copy(a);
        this.u.cutB.value.copy(b);
        renderer.compute(this.knifePass);
    }
    static get PTS() { return PTS; }
    static get MAX() { return MAX; }

    // noodles still waiting to drop in
    get busy() { return (this.queue?.length ?? 0) > 0; }

    // compile the shaders now (while the page loads), so the first noodle
    // you drop doesn't wait for them
    warmUp(renderer) {
        renderer.compute(this.pointPass);
        renderer.compute(this.chainPass);
        renderer.compute(this.outPass);
        renderer.compute(this.knifePass);
        renderer.compute(this.edgePass);
    }

    // frameDt: real seconds since the last frame. The noodles move in real
    // time whatever the frame rate (a slow frame takes bigger steps instead
    // of playing in slow motion)
    // frozen: the noodles hold still and only take on sauce painted over them
    step(renderer, substeps, frameDt = 1 / 60, frozen = false) {
        if (frozen && this.active && !this.busy) {
            this.u.frozen.value = 1;
            renderer.compute(this.pointPass);
            this.u.frozen.value = 0;
            return;
        }
        const dt = Math.min(frameDt, 1 / 30) / substeps;
        this.u.dtRatio.value = this.lastDt ? dt / this.lastDt : 1;
        this.u.dt.value = dt;
        this.lastDt = dt;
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
            this.u.wake.value = this.wakeSteps > 0 ? 1 : 0;
            if (this.wakeSteps > 0) this.wakeSteps--;
            renderer.compute(this.pointPass);
            this.u.dtRatio.value = 1; // later substeps this frame are all the same length
            this.u.spawnStart.value = 0;
            this.u.spawnEnd.value = 0;
            renderer.compute(this.chainPass);
            renderer.compute(this.outPass);
        }
    }

    reset(renderer) {
        renderer.compute(this.clearPass);
        this.next = 0;
        this.queue = [];
        this.active = false;
    }
}
