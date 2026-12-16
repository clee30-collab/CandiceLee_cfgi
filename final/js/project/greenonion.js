// ------------------------------------------------------------------
// GREEN ONION (project mode): hollow green tubes, ivory at one end.
//
// Each piece is a piece of hollow tube. It remembers:
//   - which part of the whole onion it is (t0..t1 along it), so a slice
//     keeps the colour it had there (the ombre: ivory -> green),
//   - how much of the circle is left (a0..a1 around it: a whole ring,
//     a half, a quarter...),
//   - whether it's lying on its side or standing on one end.
//
// The knife cuts depending on which way the piece faces:
//   - lying, cut ACROSS: two shorter tubes. A piece shorter than it is
//     wide falls over onto its end: a ring (a circle outline from above).
//   - lying, cut ALONG (drag the knife down its length): two half-tubes,
//     each rolls onto its back like a little canoe.
//   - standing (a ring or part of one), any cut through it: it splits
//     where the knife crosses it (a ring -> two half circles; a half
//     circle -> two quarters).
// Nothing smaller than minLen / minArc is ever cut off.
//
// Colour: each new onion takes the next green from GREEN_ONION.greens
// (it counts how many you've put down), fading to ivory at the root end.
//
// GPU: one mesh for all of them (about 200 triangles a piece), plain
// standard shading. Cheap. Sliding / cutting is a little CPU work.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    vec2, vec3, float, int, clamp, mix, select, sin, cos, normalize, smoothstep, uniform, varying, attribute,
    instancedArray, instanceIndex, modelViewMatrix, vec4, pow, abs, hash,
} from 'three/tsl';
import { MAP_N, MAP_HALF } from '../peas.js';
import { dabAmount, paintCell, wipeCell, sauceLook, smoothSauce } from './foodsauce.js';
import { startFall, stepFall, tableToPlate, tiltChanged } from './tablefall.js';
import { nextOrder } from './jello.js';
import { foodTex, photoColor, photoTint, photoBump, place } from './foodtex.js';

export const GREEN_ONION = {
    length: [0.26,0.32],
    radius: [0.024,0.04043478260869565],
    wall: 0.447,
    greens: ["#3f8f2c","#4c9c33","#357f26","#5aa83c","#448f30"],
    ivory: "#efeccd",
    ivoryPart: 0.3,
    minLen: 0.014,
    minArc: 50,
    standBelow: 1,
    slide: true,
    slideOff: true,   // tilted far enough, they slide off the plate onto the table
    gravity: 1.6,
    stick: 0.22,
    friction: 0.391,
    maxSpeed: 0.3,
    rim: 0.35,
    reach: 0.025,
    forkSpin: 1,    // held by the fork off-centre, it swings round behind as you move (0 = never turns, 1 = trails like a stick pulled by one end)
};

const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);
const MAXP = 256;     // pieces (all onions together)
const AROUND = 24;    // the tube's roundness
const TAU = Math.PI * 2;
const OT = 24, OA = 16;  // sauce on an onion: along x around (js/project/foodsauce.js)

// one piece of tube: position = (u along 0..1, v around 0..1, kind),
// uv.x = w (inside 0 .. outside 1, for the flat faces)
//   kind 0 outside wall, 1 inside wall, 2 / 3 the two cut ends (rings),
//   4 / 5 the two long cut edges (only seen on a part of a ring)
function tubeGeometry() {
    const pos = [], uv = [], idx = [];
    const vert = (u, v, kind, w) => { pos.push(u, v, kind); uv.push(w, 0); return pos.length / 3 - 1; };
    const strip = (a, b) => { // two rows of AROUND+1 points -> quads
        for (let i = 0; i < AROUND; i++) idx.push(a[i], b[i], a[i + 1], a[i + 1], b[i], b[i + 1]);
    };
    for (const kind of [0, 1]) {
        const r0 = [], r1 = [];
        for (let a = 0; a <= AROUND; a++) { r0.push(vert(0, a / AROUND, kind, 0)); r1.push(vert(1, a / AROUND, kind, 0)); }
        strip(r0, r1);
    }
    for (const [kind, u] of [[2, 0], [3, 1]]) {
        const inner = [], outer = [];
        for (let a = 0; a <= AROUND; a++) { inner.push(vert(u, a / AROUND, kind, 0)); outer.push(vert(u, a / AROUND, kind, 1)); }
        strip(inner, outer);
    }
    for (const [kind, v] of [[4, 0], [5, 1]]) {
        const q = [vert(0, v, kind, 0), vert(1, v, kind, 0), vert(0, v, kind, 1), vert(1, v, kind, 1)];
        idx.push(q[0], q[1], q[2], q[2], q[1], q[3]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);
    return geo;
}

const rand = ([a, b]) => a + Math.random() * (b - a);
// angle into [from, from + 2pi)
const wrap = (a, from) => { let x = (a - from) % TAU; if (x < 0) x += TAU; return from + x; };

export class GreenOnions {
    constructor(game, guard, rice) {
        this.game = game;
        this.guard = guard;
        this.rice = rice;
        this.pieces = [];
        this.placed = 0;   // how many onions you've put down (picks the colour)
        this.dirty = false;
        this.moving = false;
        this.fence = null;

        this.A = instancedArray(MAXP, 'vec4'); // x, y, z, heading
        this.B = instancedArray(MAXP, 'vec4'); // length, radius, wall, standing
        this.C = instancedArray(MAXP, 'vec4'); // a0, a1 (around), t0, t1 (along the whole onion)
        this.D = instancedArray(MAXP, 'vec4'); // its green, and how far it's rolled (for its sauce)
        this.sauce = instancedArray(MAXP * OT * OA, 'vec4'); // sauce on each piece's onion
        this.u = {
            ivory: uniform(new THREE.Color(GREEN_ONION.ivory)),
            ivoryPart: uniform(GREEN_ONION.ivoryPart),
        };

        const raw = attribute('position', 'vec3');
        const u = raw.x, v = raw.y, kind = raw.z;
        const w = attribute('uv', 'vec2').x;
        const A = this.A.element(instanceIndex), B = this.B.element(instanceIndex);
        const C = this.C.element(instanceIndex), D = this.D.element(instanceIndex);
        const L = B.x, R = B.y, rIn = B.y.mul(float(1).sub(B.z));
        const stand = B.w.greaterThan(0.5);
        const cy = cos(A.w), sy = sin(A.w);
        const d = vec3(cy, 0, sy), s = vec3(sy.negate(), 0, cy), up = vec3(0, 1, 0);
        // lying: the tube runs along its heading; standing: it runs up
        const e1 = select(stand, d, s), e2 = select(stand, s, up), ax = select(stand, up, d);
        const phi = mix(C.x, C.y, v);
        const cp = cos(phi), sp = sin(phi);
        const radial = e1.mul(cp).add(e2.mul(sp));
        const tang = e1.mul(sp.negate()).add(e2.mul(cp));
        const outer = kind.lessThan(0.5), inner = kind.greaterThan(0.5).and(kind.lessThan(1.5));
        const isEnd = kind.greaterThan(1.5).and(kind.lessThan(3.5)), isEdge = kind.greaterThan(3.5);
        const rad = select(outer, R, select(inner, rIn, mix(rIn, R, w)));
        const along = select(stand, u.mul(L), u.sub(0.5).mul(L));
        const position = A.xyz.add(radial.mul(rad)).add(ax.mul(along));
        const n = select(outer, radial, select(inner, radial.negate(),
            select(isEnd, select(u.lessThan(0.5), ax.negate(), ax), select(v.lessThan(0.5), tang.negate(), tang))));
        const nView = normalize(modelViewMatrix.mul(vec4(varying(n, 'vOnionN'), 0)).xyz);

        // colour: ivory at the root end of the whole onion, green the rest
        const t = varying(mix(C.z, C.w, u), 'vOnionT');
        const face = varying(kind, 'vOnionKind');
        const around = varying(phi, 'vOnionPhi');
        // the green onion photo (js/project/foodtex.js): its streaks run
        // along the onion, wrapped once around it; the ivory root end keeps
        // the photo's light and dark in ivory
        const ot = foodTex('greenOnion');
        // (along: the whole onion = the picture's width; around: folded back
        // at the far side, at the same scale, so it's never stretched or repeated)
        const psiF = varying(phi.sub(D.w).div(TAU), 'vOnionPsiT');
        const fold = abs(psiF.sub(psiF.floor()).mul(2).sub(1));
        const arcK = varying(R.mul(Math.PI).div(0.29), 'vOnionArc'); // (half the way round / the onion's length)
        const oRnd = varying(vec2(hash(D.w.add(1.3)), hash(D.w.add(4.1))), 'vOnionTR');
        const oUV = place('greenOnion', vec2(clamp(t, 0, 1), fold.mul(arcK)), vec2(1, arcK), oRnd);
        const green = photoColor('greenOnion', oUV, D.xyz).mul(mix(float(1), float(0.82), smoothstep(0.65, 1, t))); // a touch darker at the tip
        const skin = mix(photoTint('greenOnion', oUV, vec3(this.u.ivory)), green, smoothstep(0, this.u.ivoryPart, t));
        // faint lines along the outside (the photo has its own)
        const lines = mix(float(1).sub(pow(sin(around.mul(14)), 2).mul(0.08)), float(1), ot.u.amount);
        const isOut = face.lessThan(0.5), isIn = face.greaterThan(0.5).and(face.lessThan(1.5));
        const col0 = select(isOut, skin.mul(lines),
            select(isIn, mix(skin, vec3(this.u.ivory), 0.25), mix(skin, vec3(this.u.ivory), 0.12).mul(0.9)));
        // sauce painted on it (rgb, how much), kept on the whole onion: along x around
        // (looked up per pixel: the tube has corners only at its two ends)
        const psiV = varying(phi.sub(D.w).div(TAU), 'vOnionPsi');
        const baseV = varying(float(instanceIndex.mul(OT * OA)), 'vOnionBase');
        // (blended between its cells, so its edge is a smooth line)
        const sv = smoothSauce((i, j) => this.sauce.element(int(baseV.round()).add(i.mul(OA)).add(j)),
            clamp(t, 0, 1).mul(OT - 1), psiV.sub(psiV.floor()).mul(OA), OT, OA, true);
        sv.at = vec2(clamp(t, 0, 1).mul(29), psiV.sub(psiV.floor()).mul(20)); // (pesto bits: ~0.01 cells, 20 around)
        const sl = sauceLook(col0, select(isOut, float(0.38), select(isIn, float(0.28), float(0.5))), sv);
        const col = sl.color;

        const mat = new THREE.MeshStandardNodeMaterial();
        mat.positionNode = position;
        mat.normalNode = photoBump('greenOnion', oUV, nView, 0.0012);
        mat.colorNode = col;
        mat.roughnessNode = sl.roughness;
        mat.metalness = 0;
        mat.side = THREE.DoubleSide;
        void isEdge;
        this.mat = mat;

        this.mesh = new THREE.Mesh(tubeGeometry(), mat);
        this.mesh.count = 0;
        this.mesh.frustumCulled = false;
        this.mesh.castShadow = true;
        this.mesh.receiveShadow = true;
        this.mesh.renderOrder = 2;
    }

    get busy() { return this.moving || this.pieces.some((p) => p.held || p.escape); }

    apply() {
        this.u.ivory.value.set(GREEN_ONION.ivory);
        this.u.ivoryPart.value = GREEN_ONION.ivoryPart;
    }

    reset(plate = this.game.plate) {
        this.pieces.length = 0;
        this.noodleFloor?.clear();
        this.mesh.count = 0;
        this.mesh.removeFromParent();
        if (plate?.tilt) plate.tilt.add(this.mesh);
        this.fence?.setSource('onion', null);
    }

    // ---- frames ----
    toLocal(world) { return world.clone().applyMatrix4(this.guard.toLocal.value); }
    gridIndex(x, z) {
        const gx = Math.round((x + HALF) / CELL), gz = Math.round((z + HALF) / CELL);
        if (gx < 0 || gz < 0 || gx >= N || gz >= N) return -1;
        return gz * N + gx;
    }
    // (order: a piece's own; it also lies on jellos put down before it)
    floorAt(x, z, order = 0) {
        const i = this.gridIndex(x, z);
        if (i < 0) return 0;
        const jello = order && this.jellos ? this.jellos.topBefore(x, z, order) : 0;
        const rice = order ? this.rice.raisedBefore(i, order) : 0; // (rice put on food before it)
        // (only the rice put down before it: rice put down later covers it)
        const ground = this.guard.plateGrid[i] + this.rice.hBefore(i, order) + Math.max(jello, rice);
        // on top of the noodles that were there when it was put down (js/project/noodlefloor.js)
        return Math.max(ground, this.noodleFloor?.at(order, x, z, 0.01) ?? -Infinity);
    }
    onPlate(x, z) {
        const i = this.gridIndex(x, z);
        return i >= 0 && this.guard.plateGrid[i] > 0.001;
    }

    // ---- pieces ----
    len(p) { return (p.t1 - p.t0) * p.onion.L; }
    full(p) { return p.a1 - p.a0 > TAU - 1e-3; }
    dir(p) { return [Math.cos(p.yaw), Math.sin(p.yaw)]; }
    newPiece(props) {
        if (this.pieces.length >= MAXP) return null;
        const p = { vx: 0, vz: 0, held: false, stand: false, aoff: 0, ...props };
        p.slot = this.pieces.length;
        this.pieces.push(p);
        this.mesh.count = this.pieces.length;
        this.dirty = true;
        return p;
    }
    removePiece(p) {
        const i = this.pieces.indexOf(p);
        if (i < 0) return;
        const last = this.pieces.pop();
        if (last !== p) { this.pieces[i] = last; last.slot = i; }
        this.mesh.count = this.pieces.length;
        this.dirty = true;
    }

    // a click on the plate with green onion in hand: a new onion there
    place(worldPoint) {
        const L = this.toLocal(worldPoint);
        const g = GREEN_ONION.greens;
        const onion = {
            L: rand(GREEN_ONION.length), R: rand(GREEN_ONION.radius), wall: GREEN_ONION.wall,
            green: new THREE.Color(g[this.placed % g.length]),
        };
        this.placed++;
        const p = this.newPiece({ onion, t0: 0, t1: 1, a0: 0, a1: TAU, x: L.x, z: L.z, yaw: Math.random() * TAU });
        if (p) { p.order = nextOrder(); this.fitOnPlate(p); this.upload(); }
        return p;
    }

    // circles covering what a piece lies on (for the plate's edge and bumping)
    footprint(p, x = p.x, z = p.z) {
        const R = p.onion.R;
        if (p.stand) return [[x, z, R]];
        const [dx, dz] = this.dir(p), L = this.len(p), out = [];
        const n = Math.max(1, Math.ceil(L / R));
        for (let i = 0; i <= n; i++) { const k = (i / n - 0.5) * L; out.push([x + dx * k, z + dz * k, R]); }
        return out;
    }
    fits(p, x = p.x, z = p.z) {
        for (const [px, pz, r] of this.footprint(p, x, z)) {
            if (!this.onPlate(px, pz) || !this.onPlate(px + r, pz) || !this.onPlate(px - r, pz) || !this.onPlate(px, pz + r) || !this.onPlate(px, pz - r)) return false;
        }
        return true;
    }
    fitOnPlate(p) {
        for (let k = 0; k < 200 && !this.fits(p); k++) {
            const d = Math.hypot(p.x, p.z) || 1;
            p.x -= p.x / d * 0.01; p.z -= p.z / d * 0.01;
        }
    }

    // ---- the knife ----
    cut(a, b) {
        const A = this.toLocal(a), B = this.toLocal(b);
        const sx = B.x - A.x, sz = B.z - A.z, sl = Math.hypot(sx, sz);
        if (sl < 1e-6) return;
        let any = false;
        for (const p of [...this.pieces]) {
            if (p.held || p.onTable || !this.pieces.includes(p)) continue;
            if (Math.hypot(p.x - (A.x + B.x) / 2, p.z - (A.z + B.z) / 2) > sl / 2 + this.len(p) + 0.1) continue;
            any = (p.stand ? this.cutStanding(p, A, B) : this.cutLying(p, A, B, sx / sl, sz / sl)) || any;
        }
        if (any) this.upload();
    }
    // the knife is lifted: half-done strokes are forgotten
    endCut() {
        for (const p of this.pieces) { p.along = null; p.hits = null; }
    }

    cutLying(p, A, B, ux, uz) {
        const [dx, dz] = this.dir(p), L = this.len(p), R = p.onion.R;
        const across = Math.abs(ux * dz - uz * dx); // 0 = along the tube, 1 = straight across
        if (across > 0.57) {
            // across: where does the stroke cross the tube's middle line?
            const k = segHit(A.x, A.z, B.x, B.z, p.x - dx * L / 2, p.z - dz * L / 2, p.x + dx * L / 2, p.z + dz * L / 2);
            if (k === null) return false;
            return this.splitLength(p, k);
        }
        // along: remember how much of the length the knife has run down
        const mx = (A.x + B.x) / 2 - p.x, mz = (A.z + B.z) / 2 - p.z;
        const side = mx * -dz + mz * dx; // sideways from the middle line
        if (Math.abs(side) > R * 0.85) return false;
        const ka = (A.x - p.x) * dx + (A.z - p.z) * dz, kb = (B.x - p.x) * dx + (B.z - p.z) * dz;
        const lo = Math.max(-L / 2, Math.min(ka, kb)), hi = Math.min(L / 2, Math.max(ka, kb));
        if (hi <= lo) return false;
        const g = p.along ??= { lo, hi, side: 0, n: 0 };
        g.lo = Math.min(g.lo, lo); g.hi = Math.max(g.hi, hi);
        g.side += side; g.n++;
        if (g.hi - g.lo < L * 0.75) return false;
        p.along = null;
        // the knife comes straight down at that sideways spot: it goes
        // through the tube's wall at two places around the circle
        const c = Math.max(-0.95, Math.min(0.95, (g.side / g.n) / R));
        const ac = Math.acos(c);
        return this.splitArc(p, [ac, -ac], true);
    }

    cutStanding(p, A, B) {
        // where does the stroke cross the ring (halfway through its wall)?
        const R = p.onion.R, rm = R * (1 - p.onion.wall / 2);
        const fx = A.x - p.x, fz = A.z - p.z, gx = B.x - A.x, gz = B.z - A.z;
        const qa = gx * gx + gz * gz, qb = 2 * (fx * gx + fz * gz), qc = fx * fx + fz * fz - rm * rm;
        const disc = qb * qb - 4 * qa * qc;
        if (disc < 0) return false;
        const e1x = Math.cos(p.yaw), e1z = Math.sin(p.yaw);
        const angles = [];
        for (const sg of [-1, 1]) {
            const k = (-qb + sg * Math.sqrt(disc)) / (2 * qa);
            if (k < 0 || k > 1) continue;
            const ox = fx + gx * k, oz = fz + gz * k;
            const a = Math.atan2(ox * -e1z + oz * e1x, ox * e1x + oz * e1z);
            if (this.full(p) || wrap(a, p.a0) < p.a1) angles.push(a);
        }
        if (!angles.length) return false;
        if (!this.full(p)) return this.splitArc(p, angles, false);
        // a whole ring opens only when the knife has gone through both sides
        const h = p.hits ??= [];
        for (const a of angles) if (!h.some((b) => Math.abs(wrap(a - b + Math.PI, 0) - Math.PI) < 0.2)) h.push(a);
        if (h.length < 2) return false;
        p.hits = null;
        return this.splitArc(p, h.slice(0, 2), false);
    }

    // cut across: at k (0..1 along the piece)
    splitLength(p, k) {
        const L = this.len(p), m = GREEN_ONION.minLen;
        if (k * L < m || (1 - k) * L < m) return false;
        if (this.pieces.length >= MAXP) return false;
        const [dx, dz] = this.dir(p), gap = 0.008;
        const tk = p.t0 + (p.t1 - p.t0) * k;
        const parts = [[p.t0, tk, -1], [tk, p.t1, 1]];
        const base = { ...p };
        this.removePiece(p);
        for (const [t0, t1, sgn] of parts) {
            const mid = ((t0 + t1) / 2 - (base.t0 + base.t1) / 2) * base.onion.L;
            const q = this.newPiece({ onion: base.onion, t0, t1, a0: base.a0, a1: base.a1, yaw: base.yaw, aoff: base.aoff, order: base.order,
                x: base.x + dx * (mid + sgn * gap / 2), z: base.z + dz * (mid + sgn * gap / 2) });
            if (q) this.maybeTip(q);
        }
        return true;
    }

    // shorter than it is wide: it falls over onto its end (a ring, seen from above)
    maybeTip(q) {
        if (q.stand || this.len(q) >= 2 * q.onion.R * GREEN_ONION.standBelow) return;
        q.stand = true;
        q.yaw = Math.random() * TAU;
        if (!this.full(q)) { const span = q.a1 - q.a0, a0 = Math.random() * TAU; q.aoff += a0 - q.a0; q.a0 = a0; q.a1 = a0 + span; }
    }

    // cut around: at these angles. Lying halves roll onto their backs.
    splitArc(p, angles, roll) {
        const minArc = GREEN_ONION.minArc * Math.PI / 180;
        let a0 = p.a0, a1 = p.a1;
        let cuts = angles.map((a) => wrap(a, a0)).filter((a) => a > a0 + 1e-4 && a < a1 - 1e-4);
        if (!cuts.length) return false;
        if (this.full(p)) { // a whole ring: start it at the first cut
            if (cuts.length < 2) return false;
            cuts.sort((x, y) => x - y);
            a0 = cuts[0]; a1 = a0 + TAU;
            cuts = cuts.slice(1).map((a) => wrap(a, a0)).filter((a) => a > a0 + 1e-4 && a < a1 - 1e-4);
        }
        const edges = [a0, ...cuts.sort((x, y) => x - y), a1];
        const arcs = [];
        for (let i = 0; i < edges.length - 1; i++) arcs.push([edges[i], edges[i + 1]]);
        if (arcs.length < 2 || arcs.some(([x, y]) => y - x < minArc)) return false;
        if (this.pieces.length + arcs.length - 1 > MAXP) return false;
        const base = { ...p };
        this.removePiece(p);
        const R = base.onion.R;
        for (const [x, y] of arcs) {
            const mid = (x + y) / 2;
            let nx, nz;
            if (base.stand) { // apart: outward, toward its own middle
                const e1x = Math.cos(base.yaw), e1z = Math.sin(base.yaw);
                const ox = Math.cos(mid), oz = Math.sin(mid);
                nx = e1x * ox - e1z * oz; nz = e1z * ox + e1x * oz;
            } else {           // apart: sideways
                const sgn = Math.cos(mid) >= 0 ? 1 : -1;
                nx = -Math.sin(base.yaw) * sgn; nz = Math.cos(base.yaw) * sgn;
            }
            const push = base.stand ? 0.006 : R * 1.1; // (lying halves: side by side, not overlapping)
            let q0 = x, q1 = y, aoff = base.aoff;
            if (roll && !base.stand) { const shift = -Math.PI / 2 - mid; q0 += shift; q1 += shift; aoff += shift; } // rolls onto its back
            this.newPiece({ onion: base.onion, t0: base.t0, t1: base.t1, a0: q0, a1: q1, yaw: base.yaw, stand: base.stand, aoff, order: base.order,
                x: base.x + nx * push, z: base.z + nz * push });
        }
        return true;
    }

    // ---- sauce ----
    // sauce painted at plate-frame (x, z), radius r, colour c: onto the
    // side of every piece facing up (a ring: its top edge; a half: its
    // inside too). wipe: the napkin takes it off
    sauceAt(x, z, r, c, wipe = false, pesto = 0) {
        for (const p of this.pieces) {
            if (p.held || p.onTable) continue;
            const o = p.onion, R = o.R, Rm = R * (1 - o.wall / 2);
            if (wipe && !o.sauce) continue;
            if (Math.hypot(p.x - x, p.z - z) > r + this.len(p) + R) continue;
            let changed = false;
            const i0 = Math.max(0, Math.ceil(p.t0 * (OT - 1) - 0.5)), i1 = Math.min(OT - 1, Math.floor(p.t1 * (OT - 1) + 0.5));
            const [dx, dz] = this.dir(p), sxx = -dz, szz = dx;
            for (let i = i0; i <= i1; i++) {
                // a ring: only its top edge (the other end is on the plate)
                if (p.stand && i !== Math.min(OT - 1, Math.round(p.t1 * (OT - 1)))) continue;
                const along = (Math.max(p.t0, Math.min(p.t1, i / (OT - 1))) - (p.t0 + p.t1) / 2) * o.L;
                for (let j = 0; j < OA; j++) {
                    const phi = j / OA * TAU + p.aoff;
                    if (!this.full(p) && wrap(phi, p.a0) > p.a1) continue; // (that part was cut off)
                    let px, pz;
                    if (p.stand) { px = p.x + (dx * Math.cos(phi) + sxx * Math.sin(phi)) * Rm; pz = p.z + (dz * Math.cos(phi) + szz * Math.sin(phi)) * Rm; }
                    else {
                        if (Math.sin(phi) < -0.2 && this.full(p)) continue; // (a whole tube: only the top)
                        px = p.x + dx * along + sxx * R * Math.cos(phi); pz = p.z + dz * along + szz * R * Math.cos(phi);
                    }
                    const amt = dabAmount(Math.hypot(px - x, pz - z), r);
                    if (amt <= 0) continue;
                    if (wipe) wipeCell(o.sauce, i * OA + j, amt);
                    else { o.sauce ??= new Float32Array(OT * OA * 4); paintCell(o.sauce, i * OA + j, c, amt, pesto); }
                    changed = true;
                }
            }
            if (changed) { o.sauceVer = (o.sauceVer ?? 0) + 1; this.dirty = true; }
        }
    }

    // ---- fork / spoon ----
    // pieces on the table: where they are now, in the plate's frame (so
    // the fork/spoon can find them and pick them back up)
    syncTable() {
        for (const p of this.pieces) {
            if (!p.onTable || p.escape) continue;
            const L = tableToPlate(this.guard, p.tx, 0, p.tz);
            p.x = L.x; p.z = L.z;
        }
    }
    findPiece(worldPoint) {
        const L = this.toLocal(worldPoint);
        this.syncTable();
        let best = null, bestD = Infinity;
        for (const p of this.pieces) {
            if (p.held || p.escape) continue;
            for (const [x, z, r] of this.footprint(p)) {
                const d = Math.hypot(x - L.x, z - L.z) - r - GREEN_ONION.reach;
                if (d < 0 && d < bestD) { bestD = d; best = p; }
            }
        }
        return best;
    }
    grab(worldPoint) {
        const p = this.findPiece(worldPoint);
        if (!p) return null;
        if (p.onTable) { p.onTable = false; p.lift = 0; } // (picked up off the table)
        p.held = true;
        p.vx = p.vz = 0;
        // where the fork went in, from the piece's middle (on the piece)
        const L = this.toLocal(worldPoint);
        let ox = L.x - p.x, oz = L.z - p.z;
        const reachOut = p.stand ? p.onion.R : this.len(p) / 2 + p.onion.R, r = Math.hypot(ox, oz);
        if (r > reachOut) { ox *= reachOut / r; oz *= reachOut / r; }
        p.grip = [p.x + ox, p.z + oz];
        return p;
    }
    // the spoon: every piece that's (even partly) inside its bowl
    grabArea(worldPoint, radius) {
        const L = this.toLocal(worldPoint);
        this.syncTable();
        const got = [];
        for (const p of this.pieces) {
            if (p.held || p.escape) continue;
            if (!this.footprint(p).some(([x, z, r]) => Math.hypot(x - L.x, z - L.z) < radius + r * 0.5)) continue;
            if (p.onTable) { p.onTable = false; p.lift = 0; } // (scooped off the table)
            p.held = true;
            p.vx = p.vz = 0;
            // where it sits in the spoon (a little closer together, like a heap)
            p.offX = (p.x - L.x) * 0.6; p.offZ = (p.z - L.z) * 0.6;
            p.offY = got.length * 0.004; // stacked a touch, so they don't all sit in one layer
            got.push(p);
        }
        return got.length ? got : null;
    }
    holdArea(list, worldPoint) {
        const L = this.toLocal(worldPoint);
        for (const p of list) {
            p.x = L.x + p.offX; p.z = L.z + p.offZ;
            p.heldY = L.y - p.onion.R + p.offY;
        }
        this.dirty = true;
    }
    // let go of a spoonful: each lands where it is in the spoon
    dropArea(list, worldPoint = null) {
        const L = worldPoint ? this.toLocal(worldPoint) : null;
        const order = nextOrder(); // (put down again: on top of whatever's there now)
        for (const p of list) {
            p.held = false;
            p.order = order;
            if (L && this.onPlate(L.x + p.offX, L.z + p.offZ)) { p.x = L.x + p.offX; p.z = L.z + p.offZ; }
            else if (L) { p.x = L.x + p.offX; p.z = L.z + p.offZ; this.toTable(p); continue; } // (off the plate: onto the table)
            this.fitOnPlate(p);
        }
        this.dirty = true;
    }
    // in the fork: the spot it was picked up by stays on the fork. Moving
    // pulls it by that spot, so the rest swings round behind (like a stick
    // pulled by one end): off-centre = it spins, from the middle = it doesn't
    hold(p, worldPoint) {
        const L = this.toLocal(worldPoint);
        p.grip ??= [p.x, p.z];
        const [gx, gz] = p.grip;
        const lx = p.x - gx, lz = p.z - gz, lever = Math.hypot(lx, lz); // fork -> middle
        if (lever > 1e-5) {
            const vx = p.x - L.x, vz = p.z - L.z; // the middle, seen from where the fork is now
            if (Math.hypot(vx, vz) > 1e-5) {
                let turn = Math.atan2(vz, vx) - Math.atan2(lz, lx);
                turn = Math.atan2(Math.sin(turn), Math.cos(turn)) * GREEN_ONION.forkSpin;
                p.yaw += turn; // (rings: what's left of the ring turns with it)
                const c = Math.cos(turn), s = Math.sin(turn);
                p.x = L.x + lx * c - lz * s; p.z = L.z + lx * s + lz * c;
            }
        } else { p.x = L.x; p.z = L.z; }
        p.grip = [L.x, L.z];
        p.heldY = L.y - p.onion.R;
        this.dirty = true;
    }
    // put down off the plate (from the fork/spoon): drops onto the table
    // there, nudged just clear of the rim if it would hang over it
    toTable(p) {
        const ext = p.stand ? p.onion.R : this.len(p) / 2 + p.onion.R;
        startFall(this.game, p, { x: p.x, y: (p.heldY ?? 0.1) + p.onion.R, z: p.z }, ext, (x, z) => this.onPlate(x, z), this.pieces.filter((q) => q.onTable));
        this.moving = true;
        this.dirty = true;
    }
    drop(p, worldPoint = null) {
        p.held = false;
        p.grip = null;
        p.order = nextOrder(); // (put down again: on top of whatever's there now)
        if (worldPoint) {
            const L = this.toLocal(worldPoint);
            if (this.onPlate(L.x, L.z)) { p.x = L.x; p.z = L.z; }
            else { this.toTable(p); return; }
        }
        this.fitOnPlate(p);
        this.dirty = true;
    }

    // ---- every frame: sliding (like the anchovies) ----
    step(dt) {
        dt = Math.min(dt, 1 / 30);
        if (!this.pieces.length) { this.moving = false; return; }
        const O = GREEN_ONION, slope = this.game.peas.u.tiltSlope.value;
        let moving = false;
        // on the table: finish the hop off the plate; redraw if the plate tilts
        const onTable = this.pieces.filter((p) => p.onTable);
        for (const p of onTable) if (stepFall(p, dt)) { moving = true; this.dirty = true; }
        if (onTable.length && tiltChanged(this, this.guard)) this.dirty = true;
        // the jellos under it moved or jiggled: redraw at their new height
        const jv = this.jellos?.heightVer;
        if (jv !== this.jelloVer) { this.jelloVer = jv; this.dirty = true; }
        for (const p of this.pieces) {
            if (p.held || p.onTable) continue;
            if (!O.slide) { p.vx = p.vz = 0; continue; }
            const d = 0.04, r = O.rim;
            const o = p.order;
            const gx = slope.x + r * (this.floorAt(p.x + d, p.z, o) - this.floorAt(p.x - d, p.z, o)) / (2 * d);
            const gz = slope.y + r * (this.floorAt(p.x, p.z + d, o) - this.floorAt(p.x, p.z - d, o)) / (2 * d);
            if (Math.hypot(p.vx, p.vz) < 1e-3 && Math.hypot(gx, gz) < O.stick) { p.vx = p.vz = 0; continue; }
            p.vx -= gx * O.gravity * dt;
            p.vz -= gz * O.gravity * dt;
            const sp = Math.hypot(p.vx, p.vz), f = O.friction * O.gravity * 0.4 * dt;
            if (sp <= f) { p.vx = p.vz = 0; continue; }
            const keep = Math.min(sp - f, O.maxSpeed) / sp;
            p.vx *= keep; p.vz *= keep;
            const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
            if (this.blocked(p, nx, nz)) { p.vx *= -0.15; p.vz *= -0.15; continue; }
            p.x = nx; p.z = nz;
            moving = true;
            this.dirty = true;
            // its middle went over the rim: off it goes
            if (O.slideOff && !this.onPlate(p.x, p.z)) {
                const ext = p.stand ? p.onion.R : this.len(p) / 2 + p.onion.R;
                startFall(this.game, p, { x: p.x, y: this.floorAt(p.x, p.z) + p.onion.R, z: p.z }, ext, (x, z) => this.onPlate(x, z), onTable);
                onTable.push(p);
            }
        }
        this.moving = moving;
        if (this.dirty) this.upload();
    }

    blocked(p, x, z) {
        // (it may go over the rim when it can slide off; otherwise it stays on)
        if (!GREEN_ONION.slideOff && !this.fits(p, x, z)) return true;
        const now = this.footprint(p), next = this.footprint(p, x, z);
        const overlap = (P, Q) => {
            let o = 0;
            for (const a of P) for (const b of Q) { const d = (a[2] + b[2]) * 0.85 - Math.hypot(a[0] - b[0], a[1] - b[1]); if (d > 0) o += d; }
            return o;
        };
        for (const q of this.pieces) {
            if (q === p || q.held || q.onTable || Math.hypot(q.x - x, q.z - z) > 0.4) continue;
            const Q = this.footprint(q);
            if (overlap(next, Q) > overlap(now, Q) + 1e-5) return true;
        }
        return false;
    }

    // ---- to the GPU (and to the peas' cushion) ----
    upload() {
        this.dirty = false;
        const A = this.A.value.array, B = this.B.value.array, C = this.C.value.array, D = this.D.value.array;
        const filled = this.fence ? (this.filled ??= new Uint8Array(N * N)) : null;
        filled?.fill(0);
        // how high it reaches at each grid point (rice put on it lies on top)
        const tops = this.tops ??= new Float32Array(N * N);
        tops.fill(0);
        for (const p of this.pieces) {
            const o = p.onion, R = o.R, rIn = R * (1 - o.wall);
            const foot = this.footprint(p);
            let y;
            let px = p.x, pz = p.z;
            if (p.held) y = p.heldY + (p.stand ? 0 : R);
            else if (p.onTable) {
                // on the table (world units), drawn from the plate's point of view
                let rest = 0.001;
                if (!p.stand) {
                    let low = Math.min(R * Math.sin(p.a0), rIn * Math.sin(p.a0), R * Math.sin(p.a1), rIn * Math.sin(p.a1));
                    if (wrap(-Math.PI / 2, p.a0) <= p.a1) low = -R;
                    rest = -low + 0.001;
                }
                const L = tableToPlate(this.guard, p.tx, rest + (p.lift ?? 0), p.tz);
                px = L.x; y = L.y; pz = L.z;
            } else {
                let floor = -Infinity;
                for (const [x, z] of foot) floor = Math.max(floor, this.floorAt(x, z, p.order));
                if (p.stand) y = floor + 0.001;
                else {
                    // lying: lift it so the lowest bit of what's left of the circle touches
                    let low = Math.min(R * Math.sin(p.a0), rIn * Math.sin(p.a0), R * Math.sin(p.a1), rIn * Math.sin(p.a1));
                    if (wrap(-Math.PI / 2, p.a0) <= p.a1) low = -R;
                    y = floor - low + 0.001;
                }
            }
            A.set([px, y, pz, p.yaw], p.slot * 4);
            B.set([this.len(p), R, o.wall, p.stand ? 1 : 0], p.slot * 4);
            C.set([p.a0, p.a1, p.t0, p.t1], p.slot * 4);
            D.set([o.green.r, o.green.g, o.green.b, p.aoff], p.slot * 4);
            // its onion's sauce (only when that changed, or the piece moved slot)
            if (p.sauceVer !== (o.sauceVer ?? 0) || p.sauceSlot !== p.slot) {
                const sa = this.sauce.value.array, so = p.slot * OT * OA * 4;
                if (o.sauce) sa.set(o.sauce, so); else sa.fill(0, so, so + OT * OA * 4);
                p.sauceVer = o.sauceVer ?? 0; p.sauceSlot = p.slot;
                this.sauce.value.needsUpdate = true;
            }
            if (!p.held && !p.onTable) {
                const top = y + (p.stand ? this.len(p) : R);
                for (const [x, z, r] of foot) {
                    const g0x = Math.floor((x - r + HALF) / CELL), g1x = Math.ceil((x + r + HALF) / CELL);
                    const g0z = Math.floor((z - r + HALF) / CELL), g1z = Math.ceil((z + r + HALF) / CELL);
                    for (let gz = Math.max(0, g0z); gz <= Math.min(N - 1, g1z); gz++) for (let gx = Math.max(0, g0x); gx <= Math.min(N - 1, g1x); gx++) {
                        if (Math.hypot(gx * CELL - HALF - x, gz * CELL - HALF - z) > r) continue;
                        const k = gz * N + gx;
                        if (filled) filled[k] = 1;
                        if (top > tops[k]) tops[k] = top;
                    }
                }
            }
        }
        for (const b of [this.A, this.B, this.C, this.D]) b.value.needsUpdate = true;
        this.fence?.setSource('onion', filled);
    }
}

// where segment a-b crosses segment c-d: the fraction along c-d, or null
function segHit(ax, az, bx, bz, cx, cz, dx, dz) {
    const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz;
    const den = rx * sz - rz * sx;
    if (Math.abs(den) < 1e-12) return null;
    const qx = cx - ax, qz = cz - az;
    const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
    return (t >= 0 && t <= 1 && u >= 0 && u <= 1) ? u : null;
}
