// ------------------------------------------------------------------
// PROJECT ONLY: jellos you can cut, scoop, move, and that jiggle.
//
// Each click on the plate puts down a new jello, picked at random:
//   kind      a plain jello CUBE, or a MOULD (like a bundt mould)
//   moulds:   round or square, 6-12 scallops, straight or twisting
//             ridges, 3 heights, 3 side angles
//   cubes:    3 heights
//   colour    one of six
// Every pick is one item from a short list (no in-between values), and
// every jello has the same footprint (same relative size).
//
// HOW A JELLO IS MADE: like the rice, each piece is a little height map
// (64 x 64 heights over its own patch of plate). That one idea does all
// of it:
//   knife  - a stroke zeroes a thin line of heights; if that splits the
//            piece in two, it becomes two pieces that move on their own
//   spoon  - digs a bowl shape (at most `spoon depth` deep) out of the
//            top; what it takes rides in the spoon as a small jello blob
//            and is put down as a new piece
//   fork   - lifts any piece it clicks and moves it
//   tilt   - pieces slide downhill (they stick until the tilt is steep
//            enough), stop at the plate's edge and bump into each other
//   stack  - a jello put on another rides on it
//   jiggle - each piece has a little spring: the top sways and settles.
//            Only certain things start it (the "jiggle when" boxes), and
//            a still jello costs nothing extra.
//
// GPU cost: ALL pieces of one colour are one mesh drawn as instances
// (6 draw calls in total, +1 depth-only one per see-through colour), each
// piece ~8k triangles. Cutting and scooping are CPU work, only when they
// happen, and never rebuild a shader. Sliding and jiggling update a few
// numbers per piece per frame. (A real soft-body jelly simulation would
// be far heavier; the jiggle here is a fake sway of the top.)
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    vec2, vec3, vec4, float, int, floor, min, mix, abs, dot, normalize, clamp, select, pow, max, cos, sin,
    uniform, varying, attribute, instancedArray, instanceIndex, modelViewMatrix, positionViewDirection,
    materialRoughness, hash,
} from 'three/tsl';
import { foodTex, photoTint, photoBump, place } from './foodtex.js';
import { MAP_N, MAP_HALF } from '../peas.js';
import { dabAmount, paintCell, wipeCell, sauceLook, smoothSauce } from './foodsauce.js';

export const JELLO = {
    size: 0.25,                   // footprint radius (same for every jello)
    kinds: ['cube', 'mould'],
    // moulds
    shapes: ['round', 'square'],
    ridges: [6, 8, 10, 12],       // how many scalloped ridges
    twist: [0, 0, 30, 50],        // degrees the ridges turn bottom to top (0 listed twice: straight is more common)
    heights: [6, 8, 10],          // tenths of the footprint radius
    angles: [62, 70, 78],         // side angle, degrees up from the plate
    ridgeDepth: 0.09,             // how deep the scallops are (fraction of the radius)
    // cubes
    cubeHeights: [8, 10, 12],     // tenths of the cube's width
    turns: [0, 10, 20, 30, 40],   // how it's turned on the plate, degrees
    // look
    roughness: 0.12,
    clearMin: 0.45,               // see-through ones: how solid looking straight through (0..1)
    glow: 0.6,                    // creamy ones: how much light glows through
    // moving
    slide: true,
    slideOff: true,               // can slide off the plate onto the table
    gravity: 1.6,                 // how hard a tilt pulls them
    stick: 0.22,                  // tilt needed before a still jello starts sliding
    friction: 0.6,
    maxSpeed: 0.35,               // jello drags: it never slides faster than this
    forkSpin: 1,                  // held by the fork off-centre, it swings round behind as you move (0 = never turns, 1 = trails like a stick pulled by one end)
    rim: 0.35,                    // how much the plate's raised rim holds jello in (0 = flat)
    // cutting / scooping
    spoonDepth: 0.06,             // the deepest the spoon digs into jello in one go
    minPiece: 40,                 // smallest piece a cut can make (in grid cells)
    cutGap: 0.012,                // how far apart the two pieces move after a cut
    forkReach: 0.04,              // a fork click this close to a piece (a cut seam, a thin edge) still gets it
    bounce: 0.06,                 // how high jello hops when it falls off the plate
    clearance: 0.06,              // ...and how far past the plate's edge it lands
    // jiggle
    wobble: 1,                    // how big the jiggle is
    springiness: 140,             // how fast it wobbles
    settle: 5,                    // how fast it stops
    jiggleOnPlace: true,          // put down (or dropped)
    jiggleOnCut: true,
    jiggleOnScoop: true,
    jiggleOnPoke: true,           // fork pokes a big piece
    jiggleOnBump: true,           // sliding into something / the plate edge
    jiggleOnTilt: false,          // every tilt change (off: saves the most)
};

// the six colours. clear = see-through; otherwise creamy (solid, glowing)
export const JELLO_COLORS = [
    { name: 'burnt orange', color: '#c4561c', clear: true },
    { name: 'creamy white', color: '#efe7d6', clear: false },
    { name: 'creamy mint', color: '#bfe2c6', clear: false },
    { name: 'pudding yellow', color: '#f0cd6a', clear: false },
    { name: 'deep red', color: '#9a0c12', clear: true },
    { name: 'lime green', color: '#79c42a', clear: true },
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);   // the plate-wide height grid
const G = 64;                        // each piece's own grid
const SPAN = 0.36;                   // half-width of a piece's grid
const CJ = (2 * SPAN) / (G - 1);     // one piece cell
const MAXP = 32;                     // pieces per colour
const EMPTY = 0.0005;
// the order food is put down in (shared by jello, anchovies, green onions):
// food put down later lies on top of food put down earlier, never under
let placed = 0;
export const nextOrder = () => ++placed;
const SK = 1;                         // sauce on a piece: one sauce cell every SK jello cells
const SG = G / SK;                   // (was every other cell: 32 x 32 made a wavy, stepped edge)

// ---------------- smooth knife cuts ----------------
// A cut divides the piece's grid cells, which alone gives a stair-stepped
// edge. So each piece also keeps the knife's actual path for every cut it
// came out of (in its own grid's frame, which never changes as it moves),
// and its edge is drawn exactly along that path (see writeField).
// CPU only, when a piece's shape changes: no GPU cost.
export const JELLO_CUT = {
    smooth: true,    // smooth cut lines (false = the old stepped edge)
    inset: 0.3,      // how far in from the cut line the top edge sits (grid cells)
};
// signed distance from (x, z) to a path (> 0 on its left), and that left
// direction there: [distance, nx, nz]
function pathSD(pts, x, z) {
    let best = Infinity, sd = 0, nx = 0, nz = 1;
    for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-12;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
        const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
        if (d < best) {
            best = d;
            const L = Math.sqrt(L2);
            sd = (dx * (z - az) - dz * (x - ax)) >= 0 ? d : -d;
            nx = -dz / L; nz = dx / L;
        }
    }
    return [sd, nx, nz];
}
// the knife's path through a piece, made longer at both ends (so it
// reaches past the piece's edge), and its small wiggles dropped
function cutPath(raw) {
    const pts = [raw[0]];
    for (const q of raw.slice(1)) { const l = pts[pts.length - 1]; if (Math.hypot(q[0] - l[0], q[1] - l[1]) > CJ * 1.5) pts.push(q); }
    const end = raw[raw.length - 1], l = pts[pts.length - 1];
    if (pts.length === 1 || Math.hypot(end[0] - l[0], end[1] - l[1]) > 1e-6) pts.push(end);
    if (pts.length < 2) return null;
    const ext = (a, b) => { const dx = a[0] - b[0], dz = a[1] - b[1], L = Math.hypot(dx, dz) || 1; return [a[0] + dx / L * 0.5, a[1] + dz / L * 0.5]; };
    return [ext(pts[0], pts[1]), ...pts, ext(pts[pts.length - 1], pts[pts.length - 2])];
}

// ---------------- shapes ----------------
// mould side profile (no ridges yet): up the side, round the top corner,
// across the slightly domed top
function profile(p) {
    const R0 = p.size, H = p.size * p.height / 10;
    const tanA = Math.tan(p.angle * Math.PI / 180);
    const rc = Math.min(H * 0.35, R0 * 0.3);
    const wallTop = H - rc;
    let rWall = R0 - wallTop / tanA;
    if (rWall < R0 * 0.45) rWall = R0 * 0.45;
    const rows = [];
    const WALL = 14, CORNER = 10, TOP = 8;
    for (let i = 0; i <= WALL; i++) { const t = i / WALL; rows.push({ r: R0 + (rWall - R0) * t, y: wallTop * t, w: 1 }); }
    for (let i = 1; i <= CORNER; i++) {
        const a = (i / CORNER) * Math.PI / 2;
        rows.push({ r: rWall - rc + rc * Math.cos(a), y: wallTop + rc * Math.sin(a), w: 1 });
    }
    const rTop = rWall - rc, dome = R0 * 0.04;
    for (let i = 1; i <= TOP; i++) {
        const r = rTop * (1 - i / TOP), k = r / rTop;
        rows.push({ r, y: H + dome * (1 - k * k), w: k * k }); // ridges fade toward the middle
    }
    return { rows, H };
}

// how far out the mould is at angle `a`, height fraction `t`, ridge weight `w`
function radial(p, a, t, w) {
    let s = 1;
    if (p.shape === 'square') {
        const c = Math.abs(Math.cos(a)), d = Math.abs(Math.sin(a));
        s = 0.9 / Math.pow(c ** 4 + d ** 4, 0.25); // a rounded square, same footprint
    }
    const at = a + (p.twist * Math.PI / 180) * t;
    const lobe = Math.pow(Math.abs(Math.cos(p.ridges * at / 2)), 0.6);
    return s * (1 - w * JELLO.ridgeDepth * (1 - lobe));
}

// the mould as heights: at each spot, how high the mould reaches there
// (twisting ridges show as swirls on the top)
function mouldField(p) {
    const { rows, H } = profile(p);
    const f = new Float32Array(G * G);
    for (let iz = 0; iz < G; iz++) {
        for (let ix = 0; ix < G; ix++) {
            const x = ix * CJ - SPAN, z = iz * CJ - SPAN;
            const d = Math.hypot(x, z), a = Math.atan2(z, x);
            let h = 0;
            for (let k = 0; k < rows.length; k++) {
                const R = rows[k].r * radial(p, a, rows[k].y / H, rows[k].w);
                if (d > R) {
                    if (k > 0) {
                        // between the last row it's inside and this one
                        const r0 = rows[k - 1].r * radial(p, a, rows[k - 1].y / H, rows[k - 1].w);
                        const t = Math.min(1, Math.max(0, (r0 - d) / Math.max(1e-6, r0 - R)));
                        h = rows[k - 1].y + (rows[k].y - rows[k - 1].y) * t;
                    }
                    break;
                }
                h = rows[k].y;
            }
            f[iz * G + ix] = h;
        }
    }
    return f;
}

// a jello cube: a rounded box (soft top edges and corners)
function cubeField(halfW, H) {
    const f = new Float32Array(G * G);
    const corner = 0.035, bevel = Math.min(0.04, H * 0.3);
    for (let iz = 0; iz < G; iz++) {
        for (let ix = 0; ix < G; ix++) {
            const x = ix * CJ - SPAN, z = iz * CJ - SPAN;
            const qx = Math.abs(x) - (halfW - corner), qz = Math.abs(z) - (halfW - corner);
            const out = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - corner;
            const e = -out; // how far inside the edge
            if (e <= 0) continue;
            f[iz * G + ix] = e >= bevel ? H : H - bevel + Math.sqrt(bevel * bevel - (bevel - e) ** 2);
        }
    }
    return f;
}

// a soft dome of jello (what the spoon carries), holding `volume`
function blobField(volume, maxR) {
    let r = maxR, h = (2 * volume) / (Math.PI * r * r);
    const hMax = JELLO.size * 0.7;
    if (h > hMax) { h = hMax; r = Math.min(SPAN * 0.9, Math.sqrt((2 * volume) / (Math.PI * h))); }
    const f = new Float32Array(G * G);
    for (let iz = 0; iz < G; iz++) {
        for (let ix = 0; ix < G; ix++) {
            const d = Math.hypot(ix * CJ - SPAN, iz * CJ - SPAN) / r;
            if (d < 1) f[iz * G + ix] = h * Math.pow(1 - d * d, 0.6);
        }
    }
    return f;
}

// ---------------- one colour = one mesh of instanced pieces ----------------
class Group {
    constructor(entry, u, geometry) {
        this.entry = entry;
        this.pieces = [];
        this.h = instancedArray(MAXP * G * G, 'float');  // every piece's heights, one after another
        // each piece's edge (made on the CPU when its shape changes, see
        // writeField): the grid points just outside the jello are moved IN,
        // onto its smooth outline, so its side ends exactly at the edge.
        // xy = how far that point moves, z = 1 jello, 0.5 on the edge, 0 none,
        // w = which way is out there (angle), for a smooth side: +10 on the
        // edge, +20 on the jello's last point before it, 0 elsewhere
        // (Before: the side dropped to the plate over a whole grid cell and
        // a separate smoothed outline cut through the middle of those
        // sloping triangles; the two never quite matched, leaving thin
        // jagged flaps at the corners)
        this.edge = instancedArray(MAXP * G * G, 'vec4');
        this.maskTmp = new Float32Array(G * G);
        this.blur = new Float32Array(G * G);
        this.xf = instancedArray(MAXP, 'vec4');          // x, y (bottom), z, turn
        this.wob = instancedArray(MAXP, 'vec4');         // sway x, sway z, height, -
        this.sauce = instancedArray(MAXP * SG * SG, 'vec4'); // sauce on each piece (js/project/foodsauce.js)

        const raw = attribute('position', 'vec3');
        const slot = instanceIndex;
        const base = slot.mul(G * G);
        const gx = int(raw.x.div(2 * SPAN).add(0.5).mul(G - 1).round());
        const gz = int(raw.z.div(2 * SPAN).add(0.5).mul(G - 1).round());
        const ed = this.edge.element(base.add(gz.mul(G)).add(gx));
        const hAt = (ix, iz) => this.h.element(base.add(clamp(iz, int(0), int(G - 1)).mul(G).add(clamp(ix, int(0), int(G - 1)))));
        // no jello here: sink the point just under the jello's base, so the
        // sides go straight down to the plate (it's cut out of the picture,
        // and out of the shadow too, by castShadowNode below)
        const yAt = (ix, iz) => { const v = hAt(ix, iz); return select(v.greaterThan(EMPTY), v, float(-0.004)); };
        const y = yAt(gx, gz);
        // (normals from the real heights, empty = 0, so the edges just curve over)
        const dX = hAt(gx.add(1), gz).sub(hAt(gx.sub(1), gz));
        const dZ = hAt(gx, gz.add(1)).sub(hAt(gx, gz.sub(1)));
        const nGrid = normalize(vec3(dX.negate(), CJ * 2, dZ.negate()));
        // (round the side: the facets along the edge each lean a bit
        // differently, which broke the shine into dashes. There the normal
        // points straight out from the smooth outline instead: level at
        // the bottom, half way up at the top of the side)
        const kind = ed.w, isSide = kind.greaterThan(5), isTop = kind.greaterThan(15);
        const ang = kind.sub(select(isTop, float(20), float(10)));
        const nSide = normalize(vec3(cos(ang), select(isTop, float(0.9), float(0.12)), sin(ang)));
        const nL = select(isSide, nSide, nGrid);
        const X = this.xf.element(slot), W = this.wob.element(slot);
        // jiggle: the top sways, the bottom stays put
        const k = clamp(max(y, 0).div(max(W.z, 0.01)), 0, 1);
        const sway = k.mul(k);
        const lx = raw.x.add(ed.x).add(W.x.mul(sway)), lz = raw.z.add(ed.y).add(W.y.mul(sway));
        const c = cos(X.w), s = sin(X.w);
        const position = vec3(lx.mul(c).add(lz.mul(s)).add(X.x), y.add(X.y), lx.mul(s).negate().add(lz.mul(c)).add(X.z));
        const nT = vec3(nL.x.mul(c).add(nL.z.mul(s)), nL.y, nL.x.mul(s).negate().add(nL.z.mul(c)));
        const nView = normalize(modelViewMatrix.mul(vec4(varying(nT, 'vJelloN'), 0)).xyz);
        // only where there's jello: the edge points are ON the outline (0.5),
        // so everything up to them is kept and nothing past them
        const mPos = varying(vec2(raw.x.add(ed.x), raw.z.add(ed.y)).div(2 * SPAN).add(0.5).mul(G - 1), 'vJelloMP');
        const here = select(varying(ed.z, 'vJelloIn').greaterThan(0.499), float(1), float(0));
        // sauce painted on it (rgb, how much)
        // (blended per pixel between its cells, so its edge is a smooth line)
        const sBase = varying(float(slot.mul(SG * SG)), 'vJelloSB');
        const sPos = varying(vec2(raw.x.add(ed.x), raw.z.add(ed.y)).div(2 * SPAN).add(0.5).mul((G - 1) / SK), 'vJelloSP');
        const sv = smoothSauce((ix, iz) => this.sauce.element(int(sBase.round()).add(iz.mul(SG)).add(ix)), sPos.x, sPos.y, SG, SG);
        sv.at = sPos.mul(CJ * SK / 0.01); // (pesto bits: one cell per 0.01)
        // the jello photo (js/project/foodtex.js) lies across the piece's top,
        // turning with it; each piece shows a different part of it
        const jOff = varying(vec2(hash(float(slot).add(1.7)), hash(float(slot).add(5.3))), 'vJelloTO');
        const jUV = place('jello', mPos.div(G - 1), vec2(1), jOff); // (the piece's square, once, on its own part of the photo)

        const mat = new THREE.MeshSSSNodeMaterial();
        const col = entry.u ??= uniform(new THREE.Color(entry.color)); // (shared by the plate + table meshes)
        const tint = photoTint('jello', jUV, vec3(col)); // (the photo's light and dark, in this jello's colour)
        mat.roughness = JELLO.roughness;
        mat.clearcoat = 1;            // the wet, glossy skin
        mat.clearcoatRoughness = 0.06;
        mat.positionNode = position;
        mat.normalNode = photoBump('jello', jUV, nView, 0.004);
        const edge = float(1).sub(abs(dot(nView, positionViewDirection)));
        if (entry.clear) {
            // see-through: lighter in the middle, darker and more solid
            // at the edges (looking through more jelly)
            mat.transparent = true;
            mat.depthWrite = true;
            const sl = sauceLook(mix(tint.mul(1.35), tint.mul(0.5), pow(edge, 1.5)), materialRoughness, sv);
            mat.colorNode = sl.color;
            mat.roughnessNode = sl.roughness;
            mat.opacityNode = max(mix(u.clearMin, float(0.97), pow(edge, 1.2)), sl.amount).mul(here); // (sauce isn't see-through)
            mat.thicknessColorNode = vec3(col).mul(0.8).mul(float(1).sub(sl.amount)); // (no light glows through sauce)
            mat.alphaTest = 0.01;
        } else {
            // creamy: solid, light glows through from behind
            const sl = sauceLook(tint, materialRoughness, sv);
            mat.colorNode = sl.color;
            mat.roughnessNode = sl.roughness;
            mat.opacityNode = here;
            mat.alphaTest = 0.5;
            mat.thicknessColorNode = vec3(col).mul(u.glow).mul(float(1).sub(sl.amount));
        }
        mat.thicknessDistortionNode = float(0.25);
        mat.thicknessAmbientNode = float(0.08);
        mat.thicknessAttenuationNode = float(0.8);
        mat.thicknessPowerNode = float(3);
        mat.thicknessScaleNode = float(4);
        this.mat = mat;

        this.mesh = new THREE.Mesh(geometry, mat);
        this.mesh.count = 0;
        this.mesh.frustumCulled = false;
        this.mesh.castShadow = true;
        // the shadow pass uses its own material: cut the empty patch out of it too.
        // (black: this colour also tints the shadow, and black is a plain shadow.
        // white would mean "light gets through" and punch holes in other shadows)
        mat.castShadowNode = vec4(0, 0, 0, here);
        this.mesh.receiveShadow = true;
        this.mesh.renderOrder = 2; // with the other food, after the sauce layer
        if (entry.clear) {
            // first mark only the nearest surface (depth, no colour), so a
            // see-through jello doesn't show its own ridges behind it as
            // stacked rings. Sauce still shows through; food behind it is hidden.
            const dm = new THREE.MeshBasicNodeMaterial({ colorWrite: false, transparent: true, depthWrite: true });
            dm.positionNode = position;
            dm.opacityNode = here;
            dm.alphaTest = 0.5;
            this.front = new THREE.Mesh(geometry, dm);
            this.front.count = 0;
            this.front.frustumCulled = false;
            this.front.renderOrder = 1.5;
        }
    }

    attach(parent) {
        parent.add(this.mesh);
        if (this.front) parent.add(this.front);
    }

    setCount() {
        this.mesh.count = this.pieces.length;
        if (this.front) this.front.count = this.pieces.length;
    }

    add(piece) {
        if (this.pieces.length >= MAXP) return false;
        piece.slot = this.pieces.length;
        this.pieces.push(piece);
        this.writeField(piece);
        this.setCount();
        return true;
    }

    remove(piece) {
        const i = this.pieces.indexOf(piece);
        if (i < 0) return;
        const last = this.pieces.pop();
        if (last !== piece) { this.pieces[i] = last; last.slot = i; this.writeField(last); }
        this.setCount();
    }

    writeField(piece) {
        this.h.value.array.set(piece.field, piece.slot * G * G);
        this.h.value.needsUpdate = true;
        // its outline: 1/0 jello, softened (1 2 1 across and down) so the
        // half-way line is a smooth curve, not a staircase along the grid
        const f = piece.field, t = this.maskTmp, b = this.blur, e = this.edge.value.array, o = piece.slot * G * G * 4;
        // smooth knife cuts: for every grid point, the cut line that bounds
        // it (s = how far inside it is, px/pz = the way inside)
        const cuts = JELLO_CUT.smooth && piece.cuts?.length ? piece.cuts : null;
        let cov = null, cs = null, cpx = null, cpz = null;
        if (cuts) {
            cov = this.cov ??= new Float32Array(G * G); cs = this.cs ??= new Float32Array(G * G);
            cpx = this.cpx ??= new Float32Array(G * G); cpz = this.cpz ??= new Float32Array(G * G);
            for (let z = 0; z < G; z++) for (let x = 0; x < G; x++) {
                const i = z * G + x;
                cov[i] = 1; cs[i] = Infinity;
                for (const c of cuts) {
                    const [d, nx, nz] = pathSD(c.pts, x * CJ - SPAN, z * CJ - SPAN);
                    const sIn = d * c.side, k = Math.min(1, Math.max(0, 0.5 + sIn / CJ));
                    if (Math.abs(sIn) < Math.abs(cs[i])) { cs[i] = sIn; cpx[i] = nx * c.side; cpz[i] = nz * c.side; }
                    if (k < cov[i]) cov[i] = k;
                }
            }
        }
        // (near a cut, the outline before it was cut is what's softened:
        // the cut line itself is exact)
        const at = cuts
            ? (x, z) => { const i = z * G + x; return f[i] > EMPTY || (piece.full[i] && Math.abs(cs[i]) < CJ * 2.5) ? 1 : 0; }
            : (x, z) => (f[z * G + x] > EMPTY ? 1 : 0);
        for (let z = 0; z < G; z++) for (let x = 0; x < G; x++)
            t[z * G + x] = (at(Math.max(0, x - 1), z) + 2 * at(x, z) + at(Math.min(G - 1, x + 1), z)) / 4;
        for (let z = 0; z < G; z++) for (let x = 0; x < G; x++)
            b[z * G + x] = (t[Math.max(0, z - 1) * G + x] + 2 * t[z * G + x] + t[Math.min(G - 1, z + 1) * G + x]) / 4;
        // is the cut what makes the edge here (near the cut line, and not
        // at the jello's own outline)?
        const cutEdge = cuts ? (this.cutEdge ??= new Uint8Array(G * G)) : null;
        if (cuts) for (let i = 0; i < G * G; i++) {
            cutEdge[i] = Math.abs(cs[i]) < CJ * 1.5 && b[i] > 0.6 ? 1 : 0;
            b[i] = Math.min(b[i], cov[i]);
        }
        const byCut = (i) => cuts && cutEdge[i] === 1;
        const B = (x, z) => { // (between grid points: blended)
            x = Math.min(G - 1, Math.max(0, x)); z = Math.min(G - 1, Math.max(0, z));
            const x0 = Math.min(G - 2, Math.floor(x)), z0 = Math.min(G - 2, Math.floor(z)), u = x - x0, v = z - z0;
            const i = z0 * G + x0;
            return (b[i] * (1 - u) + b[i + 1] * u) * (1 - v) + (b[i + G] * (1 - u) + b[i + G + 1] * u) * v;
        };
        // which way is out at a point (down the softened outline's slope)
        const outAt = (x, z) => Math.atan2(-(B(x, z + 1) - B(x, z - 1)), -(B(x + 1, z) - B(x - 1, z)));
        // each point: jello (stays), next to jello (moves in onto the
        // outline, where the softened outline crosses a half), or neither
        for (let z = 0; z < G; z++) for (let x = 0; x < G; x++) {
            const i = z * G + x, k = o + i * 4;
            e[k] = 0; e[k + 1] = 0; e[k + 3] = 0;
            if (f[i] > EMPTY) {
                e[k + 2] = 1;
                // the jello's last point before the edge: the top of the side
                let rim = false;
                for (let dz = -1; dz <= 1 && !rim; dz++) for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx, zz = z + dz;
                    if (xx >= 0 && zz >= 0 && xx < G && zz < G && !(f[zz * G + xx] > EMPTY)) { rim = true; break; }
                }
                if (rim && byCut(i)) {
                    // along a cut: the top edge sits a steady `inset` in from the cut line
                    const m = Math.max(-1.2 * CJ, Math.min(0.9 * CJ, JELLO_CUT.inset * CJ - cs[i]));
                    e[k] = cpx[i] * m; e[k + 1] = cpz[i] * m;
                    e[k + 3] = Math.atan2(-cpz[i], -cpx[i]) + 20;
                } else if (rim) e[k + 3] = outAt(x, z) + 20;
                continue;
            }
            let near = false, ax = 0, az = 0;
            for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, zz = z + dz;
                if (xx < 0 || zz < 0 || xx >= G || zz >= G || !(f[zz * G + xx] > EMPTY)) continue;
                near = true; ax += dx; az += dz;
            }
            if (!near) { e[k + 2] = 0; continue; }
            if (byCut(i)) {
                // along a cut: exactly onto the cut line
                const m = Math.min(1.45 * CJ, -cs[i]);
                e[k] = cpx[i] * m; e[k + 1] = cpz[i] * m; e[k + 2] = 0.5;
                e[k + 3] = Math.atan2(-cpz[i], -cpx[i]) + 10;
                continue;
            }
            // which way the jello is (the softened outline's slope; or, if
            // that's flat, the average way to the jello points around it)
            let gx = (B(x + 1, z) - B(x - 1, z)) / 2, gz = (B(x, z + 1) - B(x, z - 1)) / 2;
            let gl = Math.hypot(gx, gz);
            if (gl < 1e-4) { gx = ax; gz = az; gl = Math.hypot(gx, gz) || 1; }
            gx /= gl; gz /= gl;
            // how far along it to the half-way line (at most most of a cell,
            // so it never passes the jello points)
            const b0 = b[i], b1 = B(x + gx, z + gz);
            const s = b1 > b0 + 1e-4 ? Math.min(0.9, Math.max(0, (0.5 - b0) / (b1 - b0))) : 0.5;
            e[k] = gx * s * CJ; e[k + 1] = gz * s * CJ; e[k + 2] = 0.5;
            e[k + 3] = Math.atan2(-gz, -gx) + 10; // (out = away from the jello)
        }
        this.edge.value.needsUpdate = true;
        this.writeSauce(piece);
    }
    writeSauce(piece) {
        const a = this.sauce.value.array, o = piece.slot * SG * SG * 4;
        if (piece.sauce) a.set(piece.sauce, o); else a.fill(0, o, o + SG * SG * 4);
        this.sauce.value.needsUpdate = true;
    }

    writeMotion() {
        const xf = this.xf.value.array, wb = this.wob.value.array;
        for (const p of this.pieces) {
            xf.set([p.x, p.y, p.z, p.rot], p.slot * 4);
            wb.set([p.wob[0], p.wob[1], p.hmax, 0], p.slot * 4);
        }
        this.xf.value.needsUpdate = true;
        this.wob.value.needsUpdate = true;
    }
}

// ---------------- all the jellos ----------------
export class Jellos {
    constructor(game, guard, rice) {
        this.game = game;
        this.guard = guard;
        this.rice = rice;     // carries the jellos' heights to the peas/noodles/rice
        rice.topping = this;  // rice dropped on a jello sticks to it (p.rice, in the piece's own grid)
        this.u = { clearMin: uniform(JELLO.clearMin), glow: uniform(JELLO.glow) };
        const geo = new THREE.PlaneGeometry(2 * SPAN, 2 * SPAN, G - 1, G - 1);
        geo.rotateX(-Math.PI / 2);
        this.groups = JELLO_COLORS.map((c) => new Group(c, this.u, geo));
        // jello that slid off the plate: on the table (not tilted with the plate)
        this.tableGroups = JELLO_COLORS.map((c) => new Group(c, this.u, geo));
        for (const g of this.tableGroups) g.attach(game.scene);
        this.dirty = false;      // heights need re-sharing with the other food
        this.lastSlope = new THREE.Vector2();
        this.moving = false;
    }

    get pieces() { return this.groups.flatMap((g) => g.pieces); }          // on the plate
    get tablePieces() { return this.tableGroups.flatMap((g) => g.pieces); } // fallen off
    get list() { return this.pieces; } // (older name)
    // something's happening: keep the food awake
    get busy() { return this.moving || this.pieces.some((p) => p.held || p.wobbling) || this.tablePieces.some((p) => p.wobbling || p.vx || p.vz || p.escape); }

    apply() {
        this.u.clearMin.value = JELLO.clearMin;
        this.u.glow.value = JELLO.glow;
        for (const g of this.groups) { g.entry.u.value.set(g.entry.color); g.mat.roughness = JELLO.roughness; }
    }

    reset(plate = this.game.plate) {
        for (const g of this.groups) {
            g.pieces.length = 0;
            g.setCount();
            g.mesh.removeFromParent();
            g.front?.removeFromParent();
            if (plate) g.attach(plate.tilt);
        }
        for (const g of this.tableGroups) { g.pieces.length = 0; g.setCount(); }
        this.rice.others.fill(0);
        this.rice.jelloBottom = this.bottomGrid?.fill(0) ?? null;
        this.rice.sendBottom();
        this.rice.cover.fill(0);
        this.rice.top.fill(0);
        this.rice.upload();
    }

    // ---- making pieces ----
    newPiece(group, field, x, z, y, rot, cuts = null, full = null) {
        const p = { group, field, x, z, y, rot, vx: 0, vz: 0, wob: [0, 0], wobV: [0, 0], wobbling: false, held: false, on: null, offX: 0, offZ: 0 };
        if (cuts?.length) { p.cuts = cuts; p.full = full; } // (smooth cut edges it came out of)
        this.measure(p);
        if (!group.add(p)) return null;
        return p;
    }

    // size, middle and outline samples of a piece
    measure(p) {
        let cells = 0, sx = 0, sz = 0, vol = 0, hmax = 0;
        const f = p.field;
        for (let iz = 0; iz < G; iz++) for (let ix = 0; ix < G; ix++) {
            const h = f[iz * G + ix];
            if (h <= EMPTY) continue;
            cells++; sx += ix; sz += iz; vol += h; if (h > hmax) hmax = h;
        }
        p.cells = cells;
        p.volume = vol * CJ * CJ;
        p.hmax = hmax;
        p.cx = cells ? (sx / cells) * CJ - SPAN : 0;
        p.cz = cells ? (sz / cells) * CJ - SPAN : 0;
        // outline samples (for bumping and the plate's edge)
        const edge = [];
        let n = 0;
        for (let iz = 0; iz < G; iz++) for (let ix = 0; ix < G; ix++) {
            if (f[iz * G + ix] <= EMPTY) continue;
            const out = ix === 0 || iz === 0 || ix === G - 1 || iz === G - 1 ||
                f[iz * G + ix - 1] <= EMPTY || f[iz * G + ix + 1] <= EMPTY || f[(iz - 1) * G + ix] <= EMPTY || f[(iz + 1) * G + ix] <= EMPTY;
            if (out && (n++ % 2 === 0)) edge.push(ix * CJ - SPAN, iz * CJ - SPAN);
        }
        p.edge = edge;
        // footprint samples: the outline plus a coarse grid inside (what it
        // rests on, when it's put down on top of another piece)
        const foot = [];
        for (let i = 0; i < edge.length; i += 4) foot.push(edge[i], edge[i + 1]);
        for (let iz = 2; iz < G; iz += 5) for (let ix = 2; ix < G; ix += 5) {
            if (f[iz * G + ix] > EMPTY) foot.push(ix * CJ - SPAN, iz * CJ - SPAN);
        }
        p.foot = foot;
    }

    // plate frame <-> a piece's own grid
    toPiece(p, x, z) {
        const dx = x - p.x, dz = z - p.z, c = Math.cos(p.rot), s = Math.sin(p.rot);
        return [dx * c - dz * s, dx * s + dz * c];
    }
    fromPiece(p, lx, lz, x = p.x, z = p.z) {
        const c = Math.cos(p.rot), s = Math.sin(p.rot);
        return [lx * c + lz * s + x, -lx * s + lz * c + z];
    }
    heightIn(p, x, z) {
        const [lx, lz] = this.toPiece(p, x, z);
        const ix = Math.round((lx + SPAN) / CJ), iz = Math.round((lz + SPAN) / CJ);
        if (ix < 0 || iz < 0 || ix >= G || iz >= G) return 0;
        return p.field[iz * G + ix];
    }
    // the rice painted on a piece at a spot
    riceIn(p, x, z) {
        if (!p.rice) return 0;
        const [lx, lz] = this.toPiece(p, x, z);
        const ix = Math.round((lx + SPAN) / CJ), iz = Math.round((lz + SPAN) / CJ);
        if (ix < 0 || iz < 0 || ix >= G || iz >= G) return 0;
        return p.rice[iz * G + ix];
    }

    // ---- rice on top ----
    // is there a jello at this plate-frame spot? (rice dropped here lands on it)
    covers(x, z) { return !!this.pieceAt(x, z); }
    // a scoop of rice (height domeAt(x, z), within `reach` of x0, z0) lands:
    // the bits over a jello are painted onto that jello's top. True if any did
    addRice(x0, z0, reach, domeAt) {
        let any = false;
        for (const p of this.pieces) {
            if (p.held || Math.hypot(p.x - x0, p.z - z0) > reach + SPAN * 1.42) continue;
            for (let iz = 0; iz < G; iz++) for (let ix = 0; ix < G; ix++) {
                const k = iz * G + ix;
                if (p.field[k] <= EMPTY) continue;
                const [x, z] = this.fromPiece(p, ix * CJ - SPAN, iz * CJ - SPAN);
                if (Math.hypot(x - x0, z - z0) > reach || this.pieceAt(x, z) !== p) continue;
                const h = domeAt(x, z);
                if (h <= 0) continue;
                p.rice ??= new Float32Array(G * G);
                p.rice[k] += h;
                any = true;
            }
        }
        if (any) this.dirty = true;
        return any;
    }
    // after a piece divides: each part keeps the sauce that was on it
    passSauce(sauce, made) {
        if (!sauce) return;
        for (const q of made) {
            const sc = new Float32Array(SG * SG * 4);
            let has = false;
            for (let sz = 0; sz < SG; sz++) for (let sx = 0; sx < SG; sx++) {
                const k = sz * SG + sx;
                if (q.field[sz * SK * G + sx * SK] <= EMPTY || sauce[k * 4 + 3] <= 0) continue;
                sc.set(sauce.subarray(k * 4, k * 4 + 4), k * 4); has = true;
            }
            q.sauce = has ? sc : null;
            q.group.writeSauce(q);
        }
    }

    // sauce painted at plate-frame (x, z), radius r, colour c: onto the
    // top-most piece at each spot (wipe: the napkin takes it off)
    sauceAt(x, z, r, c, wipe = false, pesto = 0) {
        for (const p of this.pieces) {
            if (p.held || Math.hypot(p.x - x, p.z - z) > r + SPAN * 1.42) continue;
            if (wipe && !p.sauce) continue;
            let changed = false;
            for (let sz = 0; sz < SG; sz++) for (let sx = 0; sx < SG; sx++) {
                if (p.field[sz * SK * G + sx * SK] <= EMPTY) continue;
                const [px, pz] = this.fromPiece(p, sx * SK * CJ - SPAN, sz * SK * CJ - SPAN);
                const a = dabAmount(Math.hypot(px - x, pz - z), r);
                if (a <= 0 || this.pieceAt(px, pz) !== p) continue;
                if (wipe) wipeCell(p.sauce, sz * SG + sx, a);
                else { p.sauce ??= new Float32Array(SG * SG * 4); paintCell(p.sauce, sz * SG + sx, c, a, pesto); }
                changed = true;
            }
            if (changed) p.group.writeSauce(p);
        }
    }

    // after a piece divides: each part keeps the rice that was on it
    passRice(rice, made) {
        if (!rice) return;
        for (const q of made) {
            const r = new Float32Array(G * G);
            let has = false;
            for (let k = 0; k < G * G; k++) if (q.field[k] > EMPTY && rice[k] > 0) { r[k] = rice[k]; has = true; }
            q.rice = has ? r : null;
        }
    }

    toLocal(world) { return world.clone().applyMatrix4(this.guard.toLocal.value); }
    gridIndex(x, z) {
        const gx = Math.round((x + HALF) / CELL), gz = Math.round((z + HALF) / CELL);
        if (gx < 0 || gz < 0 || gx >= N || gz >= N) return -1;
        return gz * N + gx;
    }
    // plate + rice height (not the jellos) in the plate frame
    // (order: a piece's own; it also lies on rice put on food before it)
    floorAt(x, z, order = 0) {
        const i = this.gridIndex(x, z);
        return i < 0 ? 0 : this.guard.plateGrid[i] + this.rice.hBefore(i, order) + (order ? this.rice.raisedBefore(i, order) : 0);
    }
    // the top of the noodles under a piece (plate frame), or -Infinity.
    // `noodles` (set by js/project/project.js) gives their last read-back
    // points: Float32Array of world xyzw (w = 1 alive), and their radius
    noodleTop(p) {
        const n = this.noodles?.();
        if (!n?.pos) return -Infinity;
        const { pos, radius } = n, m = this.guard.toLocal.value, v = this._nv ??= new THREE.Vector3();
        let top = -Infinity;
        for (let k = 0; k < pos.length; k += 4) {
            if (pos[k + 3] < 0.5) continue;
            v.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(m);
            // under the piece (its footprint, with the noodle's thickness)
            if (v.y + radius <= top) continue;
            let inside = this.heightIn(p, v.x, v.z) > EMPTY;
            for (let a = 0; !inside && a < 8; a++) {
                const ang = a / 8 * Math.PI * 2, r = radius * 2;
                inside = this.heightIn(p, v.x + Math.cos(ang) * r, v.z + Math.sin(ang) * r) > EMPTY;
            }
            if (inside) top = v.y + radius;
        }
        return top;
    }
    onPlate(x, z) {
        const i = this.gridIndex(x, z);
        return i >= 0 && this.guard.plateGrid[i] > 0.001;
    }

    // the top-most piece at a plate-frame spot
    pieceAt(x, z, skip = null) {
        let best = null, top = -Infinity;
        for (const p of this.pieces) {
            if (p.held || p === skip) continue;
            const h = this.heightIn(p, x, z);
            if (h > EMPTY && p.y + h > top) { top = p.y + h; best = p; }
        }
        return best;
    }

    // put a piece down with its middle at plate-frame (x, z): on another
    // piece if there's one there, otherwise on the plate
    settle(p, x, z, below = false) {
        const [ox, oz] = this.fromPiece(p, p.cx, p.cz, 0, 0);
        p.x = x - ox; p.z = z - oz;
        // the highest piece anywhere under its whole footprint (not just
        // where you clicked), so one put down on the edge of another sits on it
        let under = null, top = -Infinity;
        const foot = p.foot ?? [];
        const y0 = p.y;
        const restsOnP = (q) => { for (let r = q, n = 0; r && n < 64; r = r.on, n++) if (r === p) return true; return false; };
        for (const q of this.pieces) {
            if (q.held || q === p) continue;
            if (below && q.y >= y0 - 1e-4) continue; // (falling: only onto what's lower)
            if (restsOnP(q)) continue;               // (never onto something riding on it)
            if (Math.hypot(q.x - p.x, q.z - p.z) > SPAN * 2.9) continue;
            for (let i = 0; i < foot.length; i += 2) {
                const [wx, wz] = this.fromPiece(p, foot[i], foot[i + 1]);
                const h = this.heightIn(q, wx, wz);
                if (h > EMPTY && q.y + h > top) { top = q.y + h; under = q; }
            }
        }
        const ground = Math.max(this.floorAt(x, z, p.order), this.noodleTop(p));
        if (under && top > ground) {
            p.y = top;
            p.on = under; p.offX = p.x - under.x; p.offZ = p.z - under.z;
        } else {
            // on the plate, or on top of noodles that were there first
            p.y = ground;
            p.on = null;
        }
        p.vx = p.vz = 0;
        this.dirty = true;
    }

    // ---- a new jello where you clicked ----
    place(worldPoint, plate) {
        if (!plate) return null;
        const kind = pick(JELLO.kinds);
        const info = { kind };
        let field;
        if (kind === 'cube') {
            const halfW = JELLO.size * 0.62;
            info.height = pick(JELLO.cubeHeights);
            field = cubeField(halfW, halfW * 2 * info.height / 10);
        } else {
            Object.assign(info, {
                size: JELLO.size, shape: pick(JELLO.shapes), ridges: pick(JELLO.ridges),
                twist: pick(JELLO.twist), height: pick(JELLO.heights), angle: pick(JELLO.angles),
            });
            field = mouldField(info);
        }
        info.turn = pick(JELLO.turns);
        const ci = Math.floor(Math.random() * JELLO_COLORS.length);
        const L = this.toLocal(worldPoint);
        const p = this.newPiece(this.groups[ci], field, L.x, L.z, 0, info.turn * Math.PI / 180);
        if (!p) return null;
        p.p = info;
        p.color = JELLO_COLORS[ci].name;
        p.order = nextOrder();
        this.settle(p, L.x, L.z);
        this.kick(p, 'Place', Math.random() * 6.28, 0.25);
        return p;
    }

    // ---- jiggle ----
    kick(p, why, angle, strength) {
        if (!JELLO['jiggleOn' + why]) return;
        p.wobV[0] += Math.cos(angle) * strength * JELLO.wobble;
        p.wobV[1] += Math.sin(angle) * strength * JELLO.wobble;
        p.wobbling = true;
    }

    // ---- cutting ----
    // split a piece into its separate parts (after a cut or a scoop).
    // Parts smaller than `minPiece` cells: refuse (returns false) unless
    // `crumbs` is given, in which case they're removed and their volume
    // added to crumbs.total. Returns the pieces it's now made of.
    split(p, crumbs = null) {
        const f = p.field, label = new Int32Array(G * G).fill(-1);
        const parts = [];
        for (let i = 0; i < G * G; i++) {
            if (f[i] <= EMPTY || label[i] >= 0) continue;
            const cells = [], stack = [i];
            label[i] = parts.length;
            while (stack.length) {
                const k = stack.pop();
                cells.push(k);
                const x = k % G, z = (k / G) | 0;
                for (const [nx, nz] of [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]) {
                    if (nx < 0 || nz < 0 || nx >= G || nz >= G) continue;
                    const n = nz * G + nx;
                    if (f[n] > EMPTY && label[n] < 0) { label[n] = parts.length; stack.push(n); }
                }
            }
            parts.push(cells);
        }
        let keep = parts;
        if (parts.some((c) => c.length < JELLO.minPiece)) {
            if (!crumbs) return false;
            keep = [];
            for (const c of parts) {
                if (c.length >= JELLO.minPiece) { keep.push(c); continue; }
                for (const k of c) { crumbs.total += f[k] * CJ * CJ; f[k] = 0; }
            }
        }
        if (keep.length === 0) { this.removePiece(p); return []; }
        if (p.group.pieces.length + keep.length - 1 > MAXP) return false; // (too many pieces of this colour)
        // the first part stays this piece; the rest become new pieces
        const fields = keep.map((cells) => { const nf = new Float32Array(G * G); for (const k of cells) nf[k] = f[k]; return nf; });
        const rice = p.rice, sauce = p.sauce;
        p.field = fields[0];
        this.measure(p);
        p.group.writeField(p);
        const made = [p];
        for (let i = 1; i < fields.length; i++) {
            const q = this.newPiece(p.group, fields[i], p.x, p.z, p.y, p.rot, p.cuts, p.full);
            if (!q) continue;
            q.p = p.p; q.color = p.color; q.on = p.on; q.offX = p.offX; q.offZ = p.offZ;
            made.push(q);
        }
        this.passRice(rice, made);
        this.passSauce(sauce, made);
        // things sitting on it fall to whatever's below now
        if (made.length > 1) for (const q of this.pieces) if (q.on === p) this.fall(q);
        this.dirty = true;
        return made;
    }

    removePiece(p) {
        p.group.remove(p);
        for (const q of this.pieces) if (q.on === p) this.fall(q);
        this.dirty = true;
    }

    // ---- the knife ----
    // While you drag, the knife only MARKS its path through each piece
    // (nothing is removed). The moment the path goes all the way through,
    // the piece divides along it: every bit of jello goes to one side or
    // the other (nothing lost), and the two pieces move apart. A stroke
    // that doesn't go through leaves no mark. No cut if a side would be
    // smaller than `minPiece`.
    cut(a, b) {
        const A = this.toLocal(a), B = this.toLocal(b);
        for (const p of [...this.pieces]) {
            if (p.held) continue;
            const [ax, az] = this.toPiece(p, A.x, A.z), [bx, bz] = this.toPiece(p, B.x, B.z);
            if (Math.max(ax, bx) < -SPAN || Math.min(ax, bx) > SPAN || Math.max(az, bz) < -SPAN || Math.min(az, bz) > SPAN) continue;
            p.knife ??= new Uint8Array(G * G);
            p.knifeLine ??= [ax, az];          // where the stroke came in (for which way to push apart)
            p.knifePts ??= [[ax, az]];         // the whole stroke (for a smooth cut line)
            p.knifePts.push([bx, bz]);
            const w = CJ * 0.75, len2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1e-9;
            let marked = false;
            const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - w + SPAN) / CJ)), x1 = Math.min(G - 1, Math.ceil((Math.max(ax, bx) + w + SPAN) / CJ));
            const z0 = Math.max(0, Math.floor((Math.min(az, bz) - w + SPAN) / CJ)), z1 = Math.min(G - 1, Math.ceil((Math.max(az, bz) + w + SPAN) / CJ));
            for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
                const k = iz * G + ix;
                if (p.field[k] <= EMPTY || p.knife[k]) continue;
                const x = ix * CJ - SPAN, z = iz * CJ - SPAN;
                const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / len2));
                if (Math.hypot(x - (ax + t * (bx - ax)), z - (az + t * (bz - az))) < w) { p.knife[k] = 1; marked = true; }
            }
            if (marked) { p.knifeEnd = [bx, bz]; this.tryDivide(p); }
        }
    }

    // the knife is lifted (or left the plate): forget the marks
    endCut() {
        for (const p of this.pieces) { p.knife = null; p.knifeLine = null; p.knifePts = null; }
    }

    // has the marked path gone through? then divide the piece
    tryDivide(p) {
        const f = p.field, mark = p.knife, label = new Int32Array(G * G).fill(-1);
        const parts = [];
        for (let i = 0; i < G * G; i++) {
            if (f[i] <= EMPTY || mark[i] || label[i] >= 0) continue;
            let size = 0;
            const stack = [i];
            label[i] = parts.length;
            while (stack.length) {
                const k = stack.pop();
                size++;
                const x = k % G, z = (k / G) | 0;
                if (x > 0) visit(k - 1);
                if (x < G - 1) visit(k + 1);
                if (z > 0) visit(k - G);
                if (z < G - 1) visit(k + G);
            }
            parts.push(size);
            function visit(n) { if (f[n] > EMPTY && !mark[n] && label[n] < 0) { label[n] = parts.length; stack.push(n); } }
        }
        if (parts.length < 2) return;                          // not through yet
        if (parts.some((n) => n < JELLO.minPiece)) return;     // a side would be too small: no cut
        if (p.group.pieces.length + parts.length - 1 > MAXP) return;
        // the knife's path goes to whichever side it touches (grow the sides into it)
        let left = true;
        while (left) {
            left = false;
            for (let k = 0; k < G * G; k++) {
                if (f[k] <= EMPTY || label[k] >= 0) continue;
                const x = k % G, z = (k / G) | 0;
                const n = (x > 0 && label[k - 1] >= 0) ? label[k - 1] : (x < G - 1 && label[k + 1] >= 0) ? label[k + 1]
                    : (z > 0 && label[k - G] >= 0) ? label[k - G] : (z < G - 1 && label[k + G] >= 0) ? label[k + G] : -1;
                if (n >= 0) label[k] = n; else left = true;
            }
        }
        const fields = parts.map(() => new Float32Array(G * G));
        for (let k = 0; k < G * G; k++) if (label[k] >= 0) fields[label[k]][k] = f[k];
        // smooth cut: the cells along the knife's path go to the side of
        // the path they're on (not just whichever side reached them first),
        // and each piece remembers the path as one of its edges
        const path = JELLO_CUT.smooth && p.knifePts ? cutPath(p.knifePts) : null;
        let sides = null;
        if (path && parts.length === 2) {
            const sd = new Float32Array(G * G), vote = [0, 0];
            for (let k = 0; k < G * G; k++) {
                if (f[k] <= EMPTY) continue;
                sd[k] = pathSD(path, (k % G) * CJ - SPAN, ((k / G) | 0) * CJ - SPAN)[0];
                if (Math.abs(sd[k]) < CJ * 3) vote[label[k]] += Math.sign(sd[k]);
            }
            const s0 = Math.sign(vote[0]), s1 = Math.sign(vote[1]);
            if (s0 && s1 && s0 !== s1) {
                sides = [s0, s1];
                for (let k = 0; k < G * G; k++) {
                    if (f[k] <= EMPTY || Math.abs(sd[k]) >= CJ * 3) continue;
                    const j = (sd[k] >= 0 ? 1 : -1) === s0 ? 0 : 1;
                    fields[j][k] = f[k]; fields[1 - j][k] = 0;
                }
                if (fields.some((fl) => fl.reduce((n, h) => n + (h > EMPTY ? 1 : 0), 0) < JELLO.minPiece)) sides = null;
            }
        }
        if (path && parts.length === 2 && !sides) { // (couldn't tell the sides apart: the old way)
            fields.forEach((fl) => fl.fill(0));
            for (let k = 0; k < G * G; k++) if (label[k] >= 0) fields[label[k]][k] = f[k];
        }
        const full = p.full ?? Uint8Array.from(f, (h) => (h > EMPTY ? 1 : 0));
        const cutsFor = (j) => (sides ? [...(p.cuts ?? []), { pts: path, side: sides[j] }] : p.cuts);
        // which way to push them apart: across the knife's path
        const [ax, az] = p.knifeLine, [bx, bz] = p.knifeEnd;
        let nx = -(bz - az), nz = bx - ax;
        const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
        p.knife = null; p.knifeLine = null; p.knifePts = null;
        const rice = p.rice, sauce = p.sauce;
        p.field = fields[0];
        p.cuts = cutsFor(0); if (p.cuts) { p.full = full; p.ownFull = false; }
        this.measure(p);
        p.group.writeField(p);
        const made = [p];
        for (let i = 1; i < fields.length; i++) {
            const q = this.newPiece(p.group, fields[i], p.x, p.z, p.y, p.rot, cutsFor(i), full);
            if (!q) continue;
            q.p = p.p; q.color = p.color; q.on = p.on; q.offX = p.offX; q.offZ = p.offZ;
            made.push(q);
        }
        this.passRice(rice, made);
        this.passSauce(sauce, made);
        for (const q of this.pieces) if (q.on === p) this.fall(q); // what sat on it falls
        for (const q of made) {
            // each side moves away from the cut (in the piece's own frame -> plate frame)
            const side = Math.sign((q.cx - ax) * nx + (q.cz - az) * nz) || 1;
            const [dx, dz] = this.fromPiece(q, nx * side * JELLO.cutGap * 0.5, nz * side * JELLO.cutGap * 0.5, 0, 0);
            q.x += dx; q.z += dz;
            if (q.on) { q.offX += dx; q.offZ += dz; }
            this.kick(q, 'Cut', Math.atan2(dz, dx), 0.15);
        }
        this.dirty = true;
    }

    // ---- fork / spoon ----
    // returns the piece now held, 'poked' (touched, nothing lifted), or null (no jello there)
    grab(worldPoint, tool, spoonR) {
        const L = this.toLocal(worldPoint);
        if (tool === 'fork') {
            // the fork lifts whatever piece it clicks, any size
            const p = this.findPiece(worldPoint);
            if (!p) return null;
            // where the fork went in (the piece's own grid): it stays on the
            // fork there, so the piece can swing round it. (The nearest bit
            // of the piece, if the click was just beside it)
            const [gx, gz] = this.toPiece(p, L.x, L.z);
            let best = Infinity, grip = [p.cx, p.cz];
            const f = p.foot ?? [];
            for (let i = 0; i < f.length; i += 2) {
                const d = Math.hypot(f[i] - gx, f[i + 1] - gz);
                if (d < best) { best = d; grip = [f[i], f[i + 1]]; }
            }
            this.lift(p);
            p.grip = grip;
            return p;
        }
        const p = this.pieceAt(L.x, L.z);
        if (!p) return null;
        // spoon: dig a bowl out of the top, never deeper than spoonDepth
        const [cx, cz] = this.toPiece(p, L.x, L.z);
        const backup = p.field.slice();
        const crumbs = { total: 0 };
        for (let iz = 0; iz < G; iz++) for (let ix = 0; ix < G; ix++) {
            const k = iz * G + ix, h = p.field[k];
            if (h <= EMPTY) continue;
            const d = Math.hypot(ix * CJ - SPAN - cx, iz * CJ - SPAN - cz);
            if (d >= spoonR) continue;
            const bowl = JELLO.spoonDepth * Math.sqrt(1 - (d / spoonR) ** 2);
            const left = h - bowl < 0.004 ? 0 : h - bowl;
            crumbs.total += (h - left) * CJ * CJ;
            p.field[k] = left;
            if (!left && p.full) { if (!p.ownFull) { p.full = p.full.slice(); p.ownFull = true; } p.full[k] = 0; } // (dug through: not part of its outline any more)
            if (p.rice) p.rice[k] = 0; // (the rice on top goes with the spoonful)
            if (p.sauce && iz % SK === 0 && ix % SK === 0) p.sauce[((iz / SK) * SG + ix / SK) * 4 + 3] = 0; // (and its sauce)
        }
        if (crumbs.total < 1e-5) { this.kick(p, 'Poke', Math.random() * 6.28, 0.2); return 'poked'; }
        const made = this.split(p, crumbs);
        if (!made) { p.field = backup; this.measure(p); return 'poked'; }
        for (const q of made) this.kick(q, 'Scoop', Math.random() * 6.28, 0.18);
        // what the spoon took: a little dome of the same jello
        const blob = this.newPiece(p.group, blobField(crumbs.total, spoonR * 0.8), L.x, L.z, p.y, p.rot);
        if (!blob) return 'poked';
        blob.p = p.p; blob.color = p.color;
        this.lift(blob);
        return blob;
    }

    // a piece lying on the table under a world point (fork reach around
    // it): taken off the table and back into the plate's frame, lifted
    grabTable(worldPoint) {
        const r = JELLO.forkReach;
        let got = null;
        for (const k of [0, 0.33, 0.66, 1]) {
            for (let a = 0; a < (k ? 16 : 1) && !got; a++) {
                const x = worldPoint.x + Math.cos(a / 16 * 6.283) * r * k, z = worldPoint.z + Math.sin(a / 16 * 6.283) * r * k;
                got = this.tablePieces.find((q) => !q.escape && this.heightIn(q, x, z) > EMPTY) ?? null;
            }
            if (got) break;
        }
        if (!got) return null;
        const p = got, plate = this.groups[this.tableGroups.indexOf(p.group)];
        const L = this.toLocal(new THREE.Vector3(p.x, p.y, p.z));
        p.group.remove(p);
        if (!plate.add(p)) { p.group.add?.(p); return null; }
        p.group = plate;
        p.onTable = false;
        p.vx = p.vz = 0;
        p.x = L.x; p.z = L.z; p.y = L.y;
        this.lift(p);
        return p;
    }

    // the piece you clicked on. The click lands on the plate, so look back
    // along the line from the plate to the camera: the first jello that
    // line passes through is the one you see there. If it just misses (a
    // cut seam, a thin edge), take the nearest piece within forkReach.
    findPiece(worldPoint) {
        const L = this.toLocal(worldPoint);
        const C = this.toLocal(this.game.camera.getWorldPosition(new THREE.Vector3()));
        const dx = C.x - L.x, dy = C.y - L.y, dz = C.z - L.z, len = Math.hypot(dx, dy, dz) || 1;
        const top = Math.max(0, ...this.pieces.map((q) => q.held ? 0 : q.y + q.hmax)) - L.y;
        if (top > 0) {
            for (let t = (top / Math.max(dy / len, 0.2)) + 0.01; t >= 0; t -= 0.004) {
                const x = L.x + dx / len * t, y = L.y + dy / len * t, z = L.z + dz / len * t;
                for (const p of this.pieces) {
                    if (p.held) continue;
                    const h = this.heightIn(p, x, z);
                    if (h > EMPTY && y <= p.y + h + 0.002) return p;
                }
            }
        }
        const r = JELLO.forkReach;
        for (const k of [0.33, 0.66, 1]) for (let a = 0; a < 16; a++) {
            const q = this.pieceAt(L.x + Math.cos(a / 16 * 6.283) * r * k, L.z + Math.sin(a / 16 * 6.283) * r * k);
            if (q) return q;
        }
        return null;
    }

    lift(p) {
        p.held = true;
        p.on = null;
        for (const q of this.pieces) if (q.on === p) this.fall(q);
        this.dirty = true;
    }

    // held in the fork/spoon: its middle follows the utensil
    // (in the fork: the spot it went in stays on the fork. Moving pulls it
    // by that spot, so the rest swings round behind, like a stick pulled by
    // one end: off-centre = it turns, from the middle = it doesn't)
    hold(p, worldPoint) {
        const L = this.toLocal(worldPoint);
        const [hx, hz] = p.grip ?? [p.cx, p.cz];
        if (p.grip) {
            const [gx, gz] = this.fromPiece(p, hx, hz), [mx, mz] = this.fromPiece(p, p.cx, p.cz);
            const lx = mx - gx, lz = mz - gz; // fork -> middle
            const vx = mx - L.x, vz = mz - L.z; // the middle, seen from where the fork is now
            if (Math.hypot(lx, lz) > 1e-4 && Math.hypot(vx, vz) > 1e-4) {
                const turn = Math.atan2(vz, vx) - Math.atan2(lz, lx);
                // (a piece's rot turns it the other way round: fromPiece)
                p.rot -= Math.atan2(Math.sin(turn), Math.cos(turn)) * JELLO.forkSpin;
            }
        }
        const [ox, oz] = this.fromPiece(p, hx, hz, 0, 0);
        p.x = L.x - ox; p.z = L.z - oz;
        p.y = L.y - p.hmax * 0.3;
        if (p.rice) this.dirty = true; // its rice comes along
    }

    // let go of a held piece (or one whose support went away): over a world point, or where it is
    drop(p, worldPoint = null) {
        p.held = false;
        p.order = nextOrder(); // (put down again: now it's the newest)
        let x, z;
        // (held by the fork off-centre: its middle is where it was hanging,
        // not the fork's spot, so it doesn't jump when it's put down)
        if (worldPoint && !p.grip) { const L = this.toLocal(worldPoint); x = L.x; z = L.z; } else [x, z] = this.fromPiece(p, p.cx, p.cz);
        p.grip = null;
        // put down off the plate: it drops onto the table there
        if (worldPoint && !this.onPlate(x, z)) {
            p.vx = p.vz = 0;
            this.fallOff(p);
            this.moving = true;
            return;
        }
        this.settle(p, x, z);
        this.kick(p, 'Place', Math.random() * 6.28, 0.22);
    }
    // what it sat on was cut, eaten or picked up: it drops straight down onto
    // whatever is below it (never onto pieces above it, which would send a
    // sliced stack leapfrogging up forever)
    fall(p) {
        const [x, z] = this.fromPiece(p, p.cx, p.cz);
        this.settle(p, x, z, true);
        this.kick(p, 'Place', Math.random() * 6.28, 0.22);
    }

    // ---- every frame ----
    step(dt) {
        dt = Math.min(dt, 1 / 30);
        const pieces = this.pieces;
        if (!pieces.length && !this.tablePieces.length) { this.moving = false; return; }
        const slope = this.game.peas.u.tiltSlope.value;
        // a change of tilt wobbles everything (only if switched on)
        const dSlope = Math.hypot(slope.x - this.lastSlope.x, slope.y - this.lastSlope.y);
        if (dSlope > 0.004) for (const p of pieces) this.kick(p, 'Tilt', Math.atan2(slope.y - this.lastSlope.y, slope.x - this.lastSlope.x) + Math.PI, dSlope * 4);
        this.lastSlope.copy(slope);

        let moving = false;
        for (const p of pieces) {
            if (p.held) continue;
            // riding on another piece
            if (p.on) {
                if (p.on.held || !p.on.group.pieces.includes(p.on)) { this.fall(p); continue; }
                const nx = p.on.x + p.offX, nz = p.on.z + p.offZ;
                if (nx !== p.x || nz !== p.z) { p.x = nx; p.z = nz; this.dirty = true; }
                continue;
            }
            if (!JELLO.slide) { p.vx = p.vz = 0; continue; }
            // the slope under it = the tilt + the plate's own shape there
            // (the rim slopes up, so it pushes back toward the middle: to go
            // off, the tilt has to beat the rim)
            const [mx0, mz0] = this.fromPiece(p, p.cx, p.cz);
            const d = 0.04, r = JELLO.rim;
            const o = p.order;
            const gx = slope.x + r * (this.floorAt(mx0 + d, mz0, o) - this.floorAt(mx0 - d, mz0, o)) / (2 * d);
            const gz = slope.y + r * (this.floorAt(mx0, mz0 + d, o) - this.floorAt(mx0, mz0 - d, o)) / (2 * d);
            const speed = Math.hypot(p.vx, p.vz);
            if (speed < 1e-3 && Math.hypot(gx, gz) < JELLO.stick) { p.vx = p.vz = 0; continue; }
            // downhill pull, minus friction, up to a top speed
            p.vx -= gx * JELLO.gravity * dt;
            p.vz -= gz * JELLO.gravity * dt;
            const sp = Math.hypot(p.vx, p.vz), f = JELLO.friction * JELLO.gravity * 0.4 * dt;
            if (sp <= f) { p.vx = p.vz = 0; continue; }
            const keep = Math.min(sp - f, JELLO.maxSpeed) / sp;
            p.vx *= keep; p.vz *= keep;
            const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
            const hit = this.blocked(p, nx, nz);
            if (hit) {
                // stopped by the plate's edge or another piece: bump
                const v = Math.hypot(p.vx, p.vz);
                if (v > 0.05) this.kick(p, 'Bump', Math.atan2(p.vz, p.vx), Math.min(0.3, v));
                if (hit !== 'edge') {
                    hit.vx += p.vx * 0.5; hit.vz += p.vz * 0.5;
                    if (v > 0.05) this.kick(hit, 'Bump', Math.atan2(p.vz, p.vx), Math.min(0.2, v * 0.5));
                }
                p.vx *= -0.2; p.vz *= -0.2;
                continue;
            }
            p.x = nx; p.z = nz;
            const [mx, mz] = this.fromPiece(p, p.cx, p.cz);
            this.dirty = true;
            moving = true;
            // its middle went past the plate's edge: it falls onto the table
            if (!this.onPlate(mx, mz)) { this.fallOff(p); continue; }
            p.y = Math.max(this.floorAt(mx, mz, p.order), this.noodleTop(p)); // (stays up on noodles it's on)
        }
        // the springs
        const K = JELLO.springiness, C = JELLO.settle;
        for (const p of [...this.pieces, ...this.tablePieces]) {
            if (!p.wobbling) continue;
            for (let a = 0; a < 2; a++) {
                p.wobV[a] += (-K * p.wob[a] - C * p.wobV[a]) * dt;
                p.wob[a] = Math.max(-0.06, Math.min(0.06, p.wob[a] + p.wobV[a] * dt));
            }
            if (Math.hypot(p.wob[0], p.wob[1]) < 1e-4 && Math.hypot(p.wobV[0], p.wobV[1]) < 2e-3) {
                p.wob[0] = p.wob[1] = p.wobV[0] = p.wobV[1] = 0;
                p.wobbling = false;
            }
        }
        this.moving = moving;
        this.stepTable(dt);
        for (const g of this.groups) if (g.pieces.length) g.writeMotion();
        for (const g of this.tableGroups) if (g.pieces.length) g.writeMotion();
        // rice on a jello on the table is drawn in the plate's frame: redo it when the plate tilts
        if (this.tableTilt && this.guard.toLocal.value.elements.some((e, i) => Math.abs(e - this.tableTilt[i]) > 1e-5)) this.dirty = true;
        if (this.dirty) this.shareHeights();
    }

    // ---- off the plate ----
    // its middle went past the edge: it drops onto the table (same place
    // in the room), keeps a little of its speed, and wobbles
    fallOff(p) {
        const tilt = this.game.plate?.tilt;
        if (!tilt) return;
        tilt.updateWorldMatrix(true, false);
        const w = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(tilt.matrixWorld);
        const v = new THREE.Vector3(p.vx, 0, p.vz).transformDirection(tilt.matrixWorld).multiplyScalar(Math.hypot(p.vx, p.vz));
        for (const q of this.pieces) if (q.on === p) this.fallOff(q); // what's riding on it goes too
        const table = this.tableGroups[this.groups.indexOf(p.group)];
        p.group.remove(p);
        if (!table.add(p)) return; // (table full of this colour: it's gone)
        p.group = table;
        p.onTable = true;
        p.on = null;
        p.x = w.x; p.z = w.z; p.y = Math.max(0.001, w.y);
        // hop outward, away from the plate's middle, far enough that no part
        // of it is still over the plate (so it never ends up under the rim)
        const c = new THREE.Vector3().setFromMatrixPosition(tilt.matrixWorld);
        const [mx, mz] = this.fromPiece(p, p.cx, p.cz);
        let ox = mx - c.x, oz = mz - c.z;
        const ol = Math.hypot(ox, oz);
        if (ol < 1e-6) { ox = v.x || 1; oz = v.z; } 
        const ul = Math.hypot(ox, oz); ox /= ul; oz /= ul;
        // check against the plate both as it is now (tilted) and lying flat
        // again (flat, it reaches further), and against jello already on
        // the table (or on its way there)
        const inv = tilt.matrixWorld.clone().invert(), t = new THREE.Vector3();
        const flat = new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z); // (the plate lying flat, untilted)
        const others = this.tablePieces.filter((q) => q !== p);
        const at = (q) => q.escape ? [q.escape.x1, q.escape.z1] : [q.x, q.z];
        const inTheWay = (s, margin) => {
            const X = p.x + ox * s, Z = p.z + oz * s;
            for (let i = 0; i < p.edge.length; i += 2) {
                const [ex, ez] = this.fromPiece(p, p.edge[i], p.edge[i + 1], X, Z);
                // keep a gap: test a point that much closer to the plate
                const mx2 = ex - ox * margin, mz2 = ez - oz * margin;
                t.set(mx2, 0.05, mz2).applyMatrix4(inv);
                if (this.onPlate(t.x, t.z)) return true;
                t.set(mx2, 0.05, mz2).applyMatrix4(flat);
                if (this.onPlate(t.x, t.z)) return true;
                for (const q of others) {
                    const [qx, qz] = at(q), sx = q.x, sz = q.z;
                    q.x = qx; q.z = qz;
                    const h = this.heightIn(q, ex, ez);
                    q.x = sx; q.z = sz;
                    if (h > EMPTY) return true;
                }
            }
            return false;
        };
        let s = 0;
        while (s < 3 && inTheWay(s, JELLO.clearance)) s += 0.01;
        p.escape = { x0: p.x, z0: p.z, y0: p.y, x1: p.x + ox * s, z1: p.z + oz * s, t: 0, dur: 0.25 + s * 0.6 };
        p.vx = p.vz = 0;
        this.dirty = true;
    }

    // on the table: slide to a stop (no tilt there), bump into each other
    stepTable(dt) {
        for (const p of this.tablePieces) {
            const e = p.escape;
            if (e) {
                // the hop off the plate: an arc over the rim, then a little slide
                e.t = Math.min(1, e.t + dt / e.dur);
                const k = e.t;
                p.x = e.x0 + (e.x1 - e.x0) * k;
                p.z = e.z0 + (e.z1 - e.z0) * k;
                p.y = e.y0 * (1 - k) + 0.001 * k + JELLO.bounce * 4 * k * (1 - k);
                if (p.rice) this.dirty = true;
                if (k >= 1) {
                    p.escape = null;
                    p.y = 0.001;
                    const dx = e.x1 - e.x0, dz = e.z1 - e.z0, dl = Math.hypot(dx, dz) || 1;
                    p.vx = dx / dl * 0.12; p.vz = dz / dl * 0.12;  // lands and slides a touch further
                    this.kick(p, 'Bump', Math.atan2(dz, dx), 0.35);
                }
                continue;
            }
            const sp = Math.hypot(p.vx, p.vz);
            if (sp === 0) continue;
            const f = JELLO.friction * JELLO.gravity * 0.3 * dt;
            if (sp <= f) { p.vx = p.vz = 0; continue; }
            p.vx *= (sp - f) / sp; p.vz *= (sp - f) / sp;
            const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
            if (this.blocked(p, nx, nz)) { p.vx = p.vz = 0; continue; }
            p.x = nx; p.z = nz;
            if (p.rice) this.dirty = true;
        }
    }

    // would piece p at (x, z) go off the plate or into another piece?
    blocked(p, x, z) {
        const e = p.edge;
        if (!JELLO.slideOff && !p.onTable) {
            for (let i = 0; i < e.length; i += 8) {
                const [wx, wz] = this.fromPiece(p, e[i], e[i + 1], x, z);
                if (!this.onPlate(wx, wz)) return 'edge';
            }
        }
        for (const q of (p.onTable ? this.tablePieces : this.pieces)) {
            if (q === p || q.held || q.on) continue;
            if (q.y > p.y + p.hmax || p.y > q.y + q.hmax) continue; // one is above the other
            if (Math.hypot(q.x - x, q.z - z) > SPAN * 2.9) continue;
            // blocked if the move pushes further into q (so pieces that
            // already touch, like two halves of a cut, can still slide apart)
            let before = 0, after = 0;
            for (let i = 0; i < e.length; i += 4) {
                const [wx, wz] = this.fromPiece(p, e[i], e[i + 1], x, z);
                if (this.heightIn(q, wx, wz) > EMPTY) after++;
                const [ox, oz] = this.fromPiece(p, e[i], e[i + 1]);
                if (this.heightIn(q, ox, oz) > EMPTY) before++;
            }
            if (after > before) return q;
        }
        return null;
    }

    // the top of the jellos (and their rice) at a spot on the plate that
    // were put down before `order`, above the plate and rice there (0: none)
    topBefore(x, z, order) {
        let top = 0;
        for (const p of this.pieces) {
            if (p.held || p.onTable || !(p.order < order)) continue;
            if (Math.abs(x - p.x) > SPAN * 1.42 || Math.abs(z - p.z) > SPAN * 1.42) continue;
            const h = this.heightIn(p, x, z);
            if (h <= EMPTY) continue;
            top = Math.max(top, p.y + h + this.riceIn(p, x, z));
        }
        if (top === 0) return 0;
        const i = this.gridIndex(x, z);
        return i < 0 ? 0 : Math.max(0, top - this.guard.plateGrid[i] - this.rice.h[i]);
    }

    // share the jellos' tops with everything else (peas, noodles, rice)
    shareHeights() {
        this.dirty = false;
        this.heightVer = (this.heightVer ?? 0) + 1; // (anchovies on top redraw)
        const others = this.rice.others, plate = this.guard.plateGrid, riceH = this.rice.h;
        if (!plate) return;
        others.fill(0);
        const filled = this.filled ??= new Uint8Array(N * N);
        filled.fill(0);
        // where the rice is drawn: on the top-most jello, with that jello's rice
        const { cover, coverTop, top } = this.rice;
        cover.fill(0);
        top.fill(0);
        const reach = SPAN * 1.42;
        const cells = (cx, cz, fn) => {
            const g0x = Math.max(0, Math.floor((cx - reach + HALF) / CELL)), g1x = Math.min(N - 1, Math.ceil((cx + reach + HALF) / CELL));
            const g0z = Math.max(0, Math.floor((cz - reach + HALF) / CELL)), g1z = Math.min(N - 1, Math.ceil((cz + reach + HALF) / CELL));
            for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) fn(gz * N + gx, gx * CELL - HALF, gz * CELL - HALF);
        };
        // layers: where a jello rests up on noodles (put down after them),
        // its underside, so the noodles under it stay under it
        // (js/project/plateguard.js). 0 = it sits right on the plate / rice
        const bottom = this.bottomGrid ??= new Float32Array(N * N);
        const grounded = this.groundedGrid ??= new Uint8Array(N * N);
        bottom.fill(0);
        grounded.fill(0);
        for (const p of this.pieces) {
            if (p.held) continue;
            cells(p.x, p.z, (i, x, z) => {
                const h = this.heightIn(p, x, z);
                if (h <= EMPTY) return;
                filled[i] = 1;
                if (p.y - plate[i] - riceH[i] > 0.01) {
                    if (!grounded[i] && (bottom[i] === 0 || p.y < bottom[i])) bottom[i] = p.y;
                } else { grounded[i] = 1; bottom[i] = 0; }
                const r = this.riceIn(p, x, z), jt = p.y + h;
                if (!cover[i] || jt > coverTop[i]) { cover[i] = 1; coverTop[i] = jt; top[i] = r; }
                const add = jt + r - plate[i] - riceH[i]; // (its rice: the noodles rest on that too)
                if (add > others[i]) others[i] = add;
            });
        }
        // a jello in the fork, or one that slid off onto the table: only
        // its rice is drawn here (and only within the rice's grid)
        for (const p of this.pieces) {
            if (!p.held || !p.rice) continue;
            cells(p.x, p.z, (i, x, z) => {
                const r = this.riceIn(p, x, z), h = this.heightIn(p, x, z);
                if (r > EMPTY && h > EMPTY) { cover[i] = 1; coverTop[i] = p.y + h; top[i] = r; }
            });
        }
        const toLocal = this.guard.toLocal.value, toWorld = this.tableM ??= new THREE.Matrix4();
        toWorld.copy(toLocal).invert();
        const v = new THREE.Vector3();
        for (const p of this.tablePieces) {
            if (!p.rice) continue;
            const c = v.set(p.x, p.y, p.z).applyMatrix4(toLocal), cy = c.y;
            cells(c.x, c.z, (i, x, z) => {
                v.set(x, cy, z).applyMatrix4(toWorld);
                const wx = v.x, wz = v.z;
                const r = this.riceIn(p, wx, wz), h = this.heightIn(p, wx, wz);
                if (r <= EMPTY || h <= EMPTY) return;
                cover[i] = 1; coverTop[i] = v.set(wx, p.y + h, wz).applyMatrix4(toLocal).y; top[i] = r;
            });
        }
        this.tableTilt = this.tablePieces.some((p) => p.rice) ? toLocal.elements.slice() : null;
        this.fence?.setSource('jello', filled); // peas keep away from the jello (js/project/peafence.js)
        this.rice.jelloBottom = bottom; // (sent with the rice's own, in rice.upload)
        this.rice.upload();
    }
}
