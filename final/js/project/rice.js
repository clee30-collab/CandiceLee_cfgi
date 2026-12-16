// ------------------------------------------------------------------
// PROJECT ONLY: rice, like clay.
//
// The rice is ONE surface lying on the plate: a height map (how tall the
// rice is at each spot of a 128 x 128 grid over the plate, in the plate's
// own frame, so it tilts with the plate).
//   - a scoop of rice = a lumpy dome ADDED to the heights. Scoops that
//     touch or stack simply merge into one shape (no seams: it's all one
//     surface), and keep growing as you pile more on.
//   - the spoon digs: it takes away a bowl-shaped layer at most
//     RICE.spoonDepth thick from the TOP of the rice (a pile twice that tall
//     takes two scoops to dig through). What it takes, it carries, and
//     puts back down as a mound of the same amount (volume) of rice.
//   - the knife presses a groove along its line.
//   - peas and noodles rest ON the rice (its height is added to the
//     surface they're kept above).
//
// GPU cost: one 128 x 128 grid mesh (16k points), drawn only while there's
// rice. The grains are drawn by the shader (no texture image): a few
// small sums per rice pixel. Scooping / digging is CPU work, only at the
// moment you click.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    Fn, If, Loop, instancedArray, uniform, vec2, vec3, vec4, float, int, min, max, mix, clamp, normalize,
    floor, fract, dot, cross, abs, sign, length, smoothstep, sin, cos, hash, atan,
    positionLocal, positionView, normalView, dFdx, dFdy, varying, modelViewMatrix, select, attribute, texture, pow, positionWorld,
} from 'three/tsl';
import { MAP_N, MAP_HALF } from '../peas.js';
import { HEIGHT_RANGE } from '../plates.js';
import { nextOrder } from './jello.js';
import { dabAmount, paintCell, wipeCell, smoothSauce, pestoLook } from './foodsauce.js';
import { foodTex, patchSample } from './foodtex.js';

// the smaller of a and b, but blended over k where they're close (no crease)
const smin = (a, b, k) => { const t = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - t * t * k * 0.25; };

export const RICE = {
    scoopSize: 0.17,     // radius of one scoop dropped on the plate
    scoopHeight: 0.09,   // how tall one scoop is
    lumpy: 0.35,         // how irregular a scoop's outline and top are (0 = perfect dome)
    spread: 1.5,         // a scoop dropped on a pile lands wider and flatter (same amount of
                         // rice), more so the taller the pile: piles grow round and wide, not tall
    heapSlope: 1,        // near a plate's rim, how high rice may pile for each step in from it
                         // (rice at the rim is never above it; further in it can heap up)
    dropRate: 3,         // scoops per second while you hold the mouse down
    spoonDepth: 0.045,   // the deepest the spoon digs in one go (half a scoop: a pile
                         // two scoops tall takes about four spoonfuls to clear)
    knifeDepth: 0.5,     // knife groove: fraction of the rice it presses down (0..1)
    color: '#ffffff',    // tint over the rice picture (white = as drawn)
    texScale: 0.8,       // how wide the rice photo is laid, in plate units (smaller = smaller grains)
    bump: 0.6,           // how raised the grains look
    roughness: 0.75,
    sideShade: 0.45,     // how much darker the steep sides are (makes piles read as mounds from above)
    sauce: 1,            // how strongly sauce colours the rice (1 = its full colour, like on the plate)
};

const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);
const CELL_AREA = CELL * CELL;

// ---- the rice texture: the rice photo (assets/project/textures/rice.jpg),
// laid under the rice in patches (see riceSample). (The old drawn one is
// still at assets/project/rice.png.) ----
function riceTexture() {
    return foodTex('rice').tex;
}

// The rice picture works like a clipping mask: it lies flat under the whole
// table, fixed in place, seen straight from above (the camera looks straight
// down), and the rice only shows the part of it that it covers. It's never
// fitted to a pile, so it can't stretch, zoom or shift when rice is put down,
// scooped or pushed about.
// One photo (about 25 grains across) can't cover a whole plate at real grain
// size, so the picture under the table is made of small patches of the photo
// (hex cells, each a random spot of it, turned a random way) melting into
// each other: no tiled copy of the photo, no visible repeat, and the grains
// are always the same size.
// GPU cost: 3 photo reads instead of 1 per rice pixel (+ a few hashes). Small.
const riceSample = (tex, uv) => patchSample(tex, uv, 1, 0.4); // (js/project/foodtex.js)
// coord: where on the rice this pixel is (plate units, from above);
// baseNormal: the surface's smooth normal (view space) for the grain bumps
function riceMaterial(u, coord, baseNormal) {
    const mat = new THREE.MeshStandardNodeMaterial();
    const t = riceSample(riceTexture(), coord.div(u.texScale));
    // how "grain" (1) or "gap" (0) this pixel is, from the picture's brightness
    const g = smoothstep(0.86, 0.97, dot(t.rgb, vec3(0.299, 0.587, 0.114)));
    mat.colorNode = t.rgb.mul(u.color);
    mat.roughnessNode = mix(float(1), u.roughness, g);
    // the grains' bumps: the slope of the picture's brightness across the
    // screen tilts the normal (the classic "bump" trick, no normal map)
    const H = g.mul(u.bump).mul(0.002);
    const sx = dFdx(positionView), sy = dFdy(positionView);
    const r1 = cross(sy, baseNormal), r2 = cross(baseNormal, sx);
    const det = dot(sx, r1);
    const grad = sign(det).mul(dFdx(H).mul(r1).add(dFdy(H).mul(r2)));
    mat.normalNode = normalize(abs(det).mul(baseNormal).sub(grad));
    // a touch of shade down in the gaps
    mat.aoNode = mix(float(0.8), float(1), g);
    return mat;
}

// where the rice stops on a plate: { a, b: the oval's half-length and
// half-width (a circle: a = b), y: how high it can pile }. A plate can say
// (plate.riceRim: the bowl, the platter); a round plate without one gets it
// from its own shape: just inside the top of its rim
function riceRimOf(plate) {
    if (!plate) return null;
    const rr = plate.riceRim;
    if (rr) return rr.r != null ? { a: rr.r, b: rr.r, y: rr.y } : rr;
    const H = plate.heights;
    if (!H) return null;
    let top = 0;
    for (let i = 0; i < H.length; i++) {
        if ((i / (H.length - 1)) * HEIGHT_RANGE > (plate.radius ?? 1)) break;
        if (H[i] > H[top]) top = i;
    }
    if (top === 0) return null;
    const r = (top / (H.length - 1)) * HEIGHT_RANGE - 0.008;
    return { a: r, b: r, y: H[top] - 0.005 };
}

export class Rice {
    constructor(game, guard) {
        this.game = game;
        this.guard = guard;
        this.h = new Float32Array(N * N);      // rice height at each grid point
        // which scoop each grid point's rice came from, oldest first:
        // [order, height, order, height, ...] (see hBefore). Spooning or
        // cutting rice takes it off the top, so the newest goes first
        this.scoops = new Map();
        // 1 where the rice was put down AFTER the sauce there (so the sauce
        // under it doesn't show); painting sauce on top sets it back to 0
        this.clean = new Float32Array(N * N); // (no longer used: see `sauce`)
        // the sauce on the rice itself (rgb, how much, + pesto: as on the
        // jellos, js/project/foodsauce.js). Its own, not read off the plate's
        // sauce layer, so sauce painted under the rice never shows on top
        // of it, and new rice put down is clean
        this.sauce = new Float32Array(N * N * 4);
        this.sauceBuf = instancedArray(N * N, 'vec4');
        // other solid food that things rest on (the jellos), added to the
        // rice's height for the peas/noodles (not drawn as rice)
        this.others = new Float32Array(N * N);
        this.sum = new Float32Array(N * N);
        // rice painted on top of a jello rides with that jello (js/project/jello.js
        // keeps it in each piece and fills these in): where a jello covers a
        // grid point, `cover` = 1, `coverTop` = the jello's top there, and
        // `top` = the rice on it. The rice on the plate under a jello is
        // hidden (the jello sits over it)
        this.cover = new Uint8Array(N * N);
        this.coverTop = new Float32Array(N * N);
        this.top = new Float32Array(N * N);
        this.topping = null; // the jellos: rice dropped on one sticks to it
        // rice put down ON TOP of other food (anchovies, green onions,
        // noodles): a second layer. `lift` = how high the food under it
        // reaches (above the plate rice), `up` = the rice on top of that,
        // `upOrder` = when it was put down (food put down later lies on it,
        // food put down earlier stays under it). Drawn as one surface:
        // plate rice + lift + up
        this.lift = new Float32Array(N * N);
        this.up = new Float32Array(N * N);
        this.upOrder = new Float64Array(N * N);
        // rice put down over noodles: the rice under those noodles, and the
        // rice's underside over them (above the plate; 0 = no noodles under
        // rice here). The noodles there stay between the two (plateguard.js)
        this.nUnder = new Float32Array(N * N);
        this.nBottom = new Float32Array(N * N);
        this.lowTmp = new Float32Array(N * N);
        this.jelloBottom = null;  // the jellos' undersides (js/project/jello.js)
        this.foodTops = null;     // () => the anchovies' / onions' top grids (plate-frame heights, 0 = none)
        this.noodles = null;      // () => the noodles' read-back positions
        // what's drawn: two rice surfaces, each a flat grid lifted to
        // (what it sits on) + (how thick the rice is), and cut out along a
        // smooth outline:
        //   0 = rice on the plate (and on food lying on the plate)
        //   1 = rice on top of a jello
        // (One surface for both would have to connect plate rice to jello
        // rice with stretched triangles up the jello's side; hiding those
        // left a staircase along the jello. Two surfaces each end on their
        // own smooth line.)
        // `mask`: 1 = rice, 0 = none, softened a little (a small blur, on
        // the CPU when the rice changes). Each pixel blends it from the 4
        // grid points around it and keeps the rice where it's over a half,
        // so the edge is a smooth rounded line, not steps along the grid.
        const layer = () => ({
            buf: instancedArray(N * N, 'float'),
            base: instancedArray(N * N, 'float'),
            mask: instancedArray(N * N, 'float'),
        });
        this.layers = [layer(), layer()];
        this.buf = this.layers[0].buf; // (plate rice)
        this.maskTmp = new Float32Array(N * N);
        this.any = false;

        const u = this.u = {
            color: uniform(new THREE.Color(RICE.color)),
            texScale: uniform(RICE.texScale),
            ballR: uniform(0.1), // the spoon's rice ball's size (its photo at the same grain size)
            rimAB: uniform(new THREE.Vector2(99, 99)), // the plate's rim (an oval, half-length x half-width): no rice past it
            rimLobes: uniform(new THREE.Vector3(0, 0, 1)), // its scallops: count, depth, sharpness (0 depth = a plain oval)
            bump: uniform(RICE.bump),
            roughness: uniform(RICE.roughness),
            sideShade: uniform(RICE.sideShade),
            sauce: uniform(RICE.sauce),
            plateR: uniform(1), // the sauce layer spans -plateR..plateR on the plate
        };

        const geo = new THREE.PlaneGeometry(HALF * 2, HALF * 2, N - 1, N - 1);
        geo.rotateX(-Math.PI / 2);
        const idx = (ix, iz) => clamp(iz, int(0), int(N - 1)).mul(N).add(clamp(ix, int(0), int(N - 1)));
        const makeMesh = (L) => {
            const pos = attribute('position', 'vec3'); // the flat grid point (not the lifted one)
            const gx = int(pos.x.div(HALF * 2).add(0.5).mul(N - 1).round());
            const gz = int(pos.z.div(HALF * 2).add(0.5).mul(N - 1).round());
            // (no rice: just on the surface too, so the cut-out outline
            // decides where the rice ends)
            const yAt = (ix, iz) => {
                const k = idx(ix, iz);
                return L.base.element(k).add(max(L.buf.element(k), 0)).add(0.002);
            };
            const y = yAt(gx, gz);
            const dX = yAt(gx.add(1), gz).sub(yAt(gx.sub(1), gz));
            const dZ = yAt(gx, gz.add(1)).sub(yAt(gx, gz.sub(1)));
            const nLocal = normalize(vec3(dX.negate(), CELL * 2, dZ.negate()));

            const coord = varying(pos.xz, 'vRiceCoord');
            const nSmooth = varying(nLocal, 'vRiceNormal');
            const nView = normalize(modelViewMatrix.mul(vec4(nSmooth, 0)).xyz);
            const mat = riceMaterial(u, coord, nView);
            // steeper = darker: lit from above, the camera looks down, so
            // without this a pile looks like a flat patch
            const flat = normalize(nSmooth).y;
            mat.aoNode = mat.aoNode.mul(mix(float(1).sub(u.sideShade), float(1), flat.mul(flat).mul(flat).mul(flat)));
            // sauce painted over the rice (its own: see `sauce`) tints it, like
            // the noodles: a colour, not a shiny layer; pesto is oil + bits
            {
                const sf = coord.div(HALF * 2).add(0.5).mul(N - 1);
                const ss = smoothSauce((ix, iz) => this.sauceBuf.element(iz.mul(N).add(ix)), sf.x, sf.y, N, N);
                // (the sauce's own colour, shaded by the grains so they still
                // read: the rice picture is near white, so its brightness
                // is used, not its colour, and the sauce doesn't go pale)
                const lum = dot(mat.colorNode, vec3(0.299, 0.587, 0.114));
                const col = mix(ss.sv.rgb, pestoLook(mat.colorNode, coord.div(0.01), 1.9), ss.pesto)
                    .mul(clamp(lum.mul(0.5).add(0.6), 0, 1.05));
                // (a crisp edge, like sauce on the other food: js/project/foodsauce.js)
                const amount = smoothstep(0.12, 0.45, ss.sv.a).mul(u.sauce);
                mat.colorNode = mix(mat.colorNode, col, amount);
                mat.roughnessNode = mix(mat.roughnessNode, float(0.2), amount); // (sauce: wet and glossy, js/project/foodsauce.js)
            }
            mat.positionNode = vec3(pos.x, y, pos.z);
            // the outline, blended per pixel between the 4 grid points around it
            const mf = coord.div(HALF * 2).add(0.5).mul(N - 1);
            const mx = clamp(mf.x, 0, N - 1), mz = clamp(mf.y, 0, N - 1);
            const x0 = floor(mx), z0 = floor(mz), tx = mx.sub(x0), tz = mz.sub(z0);
            const ix0 = int(x0), iz0 = int(z0), ix1 = int(min(x0.add(1), N - 1)), iz1 = int(min(z0.add(1), N - 1));
            const M = (ix, iz) => L.mask.element(iz.mul(N).add(ix));
            // (a bowl: cut off cleanly along the rim's circle, per pixel, not
            // in grid steps)
            const rq = coord.div(u.rimAB);
            const lobe = abs(cos(u.rimLobes.x.mul(atan(rq.y, rq.x)).mul(0.5)));
            const rimD = length(rq).div(float(1).sub(u.rimLobes.y.mul(pow(float(1).sub(lobe), u.rimLobes.z)))); // (1 = on the rim)
            const inRim = smoothstep(float(1), float(1).sub(float(0.004).div(u.rimAB.y)), rimD);
            mat.opacityNode = mix(mix(M(ix0, iz0), M(ix1, iz0), tx), mix(M(ix0, iz1), M(ix1, iz1), tx), tz).mul(2).mul(inRim);
            mat.alphaTest = 0.5;
            const mesh = new THREE.Mesh(geo, mat);
            // no shadow FROM the rice: the shadow pass can't use the smooth
            // cut-out edge, so it came out blocky (the cell grid). The steep
            // sides are shaded instead (sideShade). Peas/noodles still shade it.
            mesh.castShadow = false;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
            mesh.visible = false;
            return mesh;
        };
        this.mesh = makeMesh(this.layers[0]);
        this.meshTop = makeMesh(this.layers[1]); // (rice on the jellos)

        // ---- the ball of rice in the spoon ----
        // (the middle of the photo, on the ball itself: it moves with the
        // spoon; same grain size as the rice on the plate)
        const ballMat = riceMaterial(u, positionLocal.xz.mul(u.ballR), normalView);
        ballMat.transparent = true; // drawn after the cursor picture, so it shows in front of the spoon
        ballMat.depthWrite = true;
        this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), ballMat);
        this.ball.renderOrder = 2;
        this.ball.castShadow = true;
        this.ball.visible = false;
        game.scene.add(this.ball);

        // ---- rice put down on the table (from the spoon) ----
        // Each spoonful is a low mound sitting on the table (half of it
        // under the tabletop, so just a dome shows). Photo in table
        // coordinates: the same grain size, and it never moves
        this.tableMat = riceMaterial(u, positionWorld.xz, normalView);
        this.tableGeo = new THREE.IcosahedronGeometry(1, 3);
        this.tableMounds = [];
    }

    // a spoonful put down on the table at world (x, z): a mound as big as
    // the rice (dome volume = 2/3 pi a^2 c)
    toTable(x, z, volume) {
        if (volume <= 0) return;
        const a = Math.cbrt((3 * volume) / (2 * Math.PI * 0.35)); // (c = 0.35 a: a low mound)
        const m = new THREE.Mesh(this.tableGeo, this.tableMat);
        m.scale.set(a, a * 0.35, a);
        m.position.set(x, 0, z);
        m.castShadow = true;
        m.receiveShadow = true;
        m.userData.volume = volume;
        this.game.scene.add(m);
        this.tableMounds.push(m);
        return a;
    }
    // the spoon at world point p: takes the mound it's in (its rice volume)
    takeFromTable(p, reach = 0) {
        let best = null, bestD = Infinity;
        for (const m of this.tableMounds) {
            const d = Math.hypot(m.position.x - p.x, m.position.z - p.z) - m.scale.x - reach * 0.5;
            if (d < 0 && d < bestD) { bestD = d; best = m; }
        }
        if (!best) return 0;
        best.removeFromParent();
        this.tableMounds.splice(this.tableMounds.indexOf(best), 1);
        return best.userData.volume;
    }
    clearTable() {
        for (const m of this.tableMounds) m.removeFromParent();
        this.tableMounds.length = 0;
    }

    apply() {
        const u = this.u;
        u.color.value.set(RICE.color);
        u.texScale.value = RICE.texScale;
        u.bump.value = RICE.bump;
        u.roughness.value = RICE.roughness;
        u.sideShade.value = RICE.sideShade;
        u.sauce.value = RICE.sauce;
    }

    // a new plate: no rice, and the surface goes onto that plate
    reset(plate) {
        this.clearTable();
        // a bowl keeps its rice inside its rim (plate.riceRim: radius + top height)
        this.rim = riceRimOf(plate);
        this.u.rimAB.value.set(this.rim ? this.rim.a : 99, this.rim ? this.rim.b : 99);
        this.u.rimLobes.value.set(this.rim?.scallops ?? 0, this.rim?.depth ?? 0, this.rim?.sharp ?? 1);
        this.h.fill(0);
        this.scoops.clear();
        this.others.fill(0);
        this.lift.fill(0); this.up.fill(0); this.upOrder.fill(0);
        this.nUnder.fill(0); this.nBottom.fill(0);
        this.clean.fill(0);
        this.sauce.fill(0);
        this.uploadClean();
        this.any = false;
        this.peaBase = null;
        this.mesh.removeFromParent();
        this.meshTop.removeFromParent();
        if (plate) { plate.tilt.add(this.mesh, this.meshTop); this.u.plateR.value = plate.radius; }
        // the peas' height map (plates that have one), without rice
        const pu = this.game.peas.u;
        if (pu.useMap.value > 0.5) this.peaBase = this.game.peas.heightMap.value.array.slice();
        this.upload();
    }

    // world point -> grid spot (the plate's own frame, as tilted right now)
    toGrid(worldPoint) {
        const L = worldPoint.clone().applyMatrix4(this.guard.toLocal.value);
        return { x: L.x, z: L.z, gx: (L.x + HALF) / CELL, gz: (L.z + HALF) / CELL };
    }

    // send the new heights everywhere they're used
    uploadClean() {
        this.sauceBuf.value.array.set(this.sauce);
        this.sauceBuf.value.needsUpdate = true;
    }

    // sauce was painted at (u, v) on the plate's sauce layer, `radius` in
    // the same units: the rice there now has sauce on top of it
    // colour: the sauce's colour (null = wiping it off); pesto: 1 = it's pesto
    sauced(u, v, radius, colour = null, pesto = 0) {
        if (!this.any) return;
        const R = this.u.plateR.value;
        const x = (u * 2 - 1) * R, z = -(v * 2 - 1) * R;
        const spot = { gx: (x + HALF) / CELL, gz: (z + HALF) / CELL };
        const r = radius * 2 * R;
        let changed = false;
        this.each(spot, r, (i, d) => {
            const a = dabAmount(d, r);
            if (a <= 0) return;
            if (colour) paintCell(this.sauce, i, colour, a, pesto);
            else if (this.sauce[i * 4 + 3] > 0) wipeCell(this.sauce, i, a);
            changed = true;
        });
        if (changed) this.uploadClean();
    }

    // a bowl: rice can't go past the rim or above it. Anything outside the
    // rim's circle, or higher than the rim, is trimmed off (rice stays level
    // with the rim, it doesn't climb over it)
    keepInRim() {
        const rim = this.rim;
        if (!rim) return;
        for (let i = 0; i < N * N; i++) {
            if (this.h[i] <= 0) continue;
            this.h[i] = Math.max(0, Math.min(this.h[i], this.rimCap(i)));
        }
    }
    // how high rice may be at grid point i: 0 past the rim; at the rim, up
    // to the rim's top; further in, a little more for each step in (a heap's
    // slope). (It used to be the rim's height everywhere, which sliced
    // every pile flat on top with a sharp edge: one scoop is taller than a
    // paper plate's rim)
    rimCap(i) {
        const rim = this.rim, plate = this.guard.plateGrid;
        if (!rim) return Infinity;
        const x = i % N, z = (i - x) / N;
        const k = CELL / Math.min(rim.a, rim.b);
        const qx = (x * CELL - HALF) / rim.a, qz = (z * CELL - HALF) / rim.b;
        const lobe = Math.abs(Math.cos(((rim.scallops ?? 0) * Math.atan2(qz, qx)) / 2));
        const edge = 1 - (rim.depth ?? 0) * Math.pow(1 - lobe, rim.sharp ?? 1);
        const d = Math.hypot(qx, qz) / edge; // (1 = on the rim)
        if (d > 1 + k) return 0;
        const inside = Math.max(0, 1 - d) * Math.min(rim.a, rim.b);
        return (plate ? rim.y - plate[i] : Infinity) + RICE.heapSlope * inside;
    }

    upload() {
        this.keepInRim();
        this.uploadClean();
        // layer 0: rice on the plate, all of it, also under a jello (the
        // jello rests on it, and you see it through the jello: food on top
        // never changes the rice's shape, only the spoon does)
        // layer 1: rice on a jello's top
        const plate = this.guard.plateGrid;
        const [P, T] = this.layers;
        const d0 = P.buf.value.array, b0 = P.base.value.array;
        const d1 = T.buf.value.array, b1 = T.base.value.array;
        let any = false, anyTop = false;
        for (let i = 0; i < d0.length; i++) {
            const c = this.cover[i] && this.top[i] > 0.0005;
            d0[i] = this.h[i] + this.raised(i);
            b0[i] = plate ? plate[i] : 0;
            d1[i] = c ? this.top[i] : 0;
            b1[i] = c ? this.coverTop[i] : -1; // (-1: filled in just below)
            if (d0[i] > 0.0005) any = true;
            if (c) anyTop = true;
        }
        // the peas keep away from the rice on the plate (a soft cushion
        // round it, js/project/peafence.js, like the jello). On a round
        // plate the peas' own physics doesn't see the rice at all: they
        // rolled into it, and were drawn lifted onto it, jumping about as
        // they moved underneath (jitter). (Rice lower than this is just
        // a scatter the peas roll over.)
        if (this.fence) {
            const filled = this.fenceCells ??= new Uint8Array(N * N);
            for (let i = 0; i < d0.length; i++) filled[i] = d0[i] > 0.006 ? 1 : 0;
            this.fence.setSource('rice', filled);
        }
        if (anyTop) {
            // just past the edge of the rice on a jello, its surface carries
            // on at the jello's top height (the outline cuts it there), so
            // nothing stretches down to the plate
            const tmp = this.maskTmp;
            tmp.set(b1);
            for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
                const i = z * N + x;
                if (b1[i] >= 0) continue;
                let m = -1;
                for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
                    const xx = x + dx, zz = z + dz;
                    if (xx < 0 || zz < 0 || xx >= N || zz >= N) continue;
                    m = Math.max(m, b1[zz * N + xx]);
                }
                tmp[i] = m >= 0 ? m : (plate ? plate[i] : 0);
            }
            b1.set(tmp);
        }
        for (const L of anyTop ? [P, T] : [P]) {
            L.buf.value.needsUpdate = true;
            L.base.value.needsUpdate = true;
            this.outline(L);
        }
        for (let i = 0; i < this.sum.length; i++) this.sum[i] = this.h[i] + Math.max(this.others[i], this.raised(i));
        // what the noodles under rice rest on: the rice under them, not its
        // top (rice spooned away down to them: they're out again)
        const low = this.lowTmp;
        for (let i = 0; i < low.length; i++) {
            if (this.nBottom[i] > 0 && this.h[i] < this.nBottom[i] + 0.004) { this.nBottom[i] = 0; this.nUnder[i] = 0; }
            low[i] = this.nBottom[i] > 0 ? Math.min(this.h[i], this.nUnder[i]) : this.h[i];
        }
        this.guard.setExtra(this.sum, low);
        this.sendBottom();
        if (this.peaBase) {
            const m = this.game.peas.heightMap.value.array;
            // the peas roll on the plate + rice. Not on the jello: they're
            // kept away from it instead (js/project/peafence.js), unless
            // that's switched off
            const feel = this.peasFeelOthers ? this.sum : this.h;
            for (let i = 0; i < m.length; i++) m[i] = this.peaBase[i] + feel[i];
            this.game.peas.heightMap.value.needsUpdate = true;
        }
        this.any = any || anyTop;
        this.mesh.visible = any;
        this.meshTop.visible = anyTop;
    }

    // a layer's outline: 1/0 rice, then a small blur (1 4 6 4 1) across and down
    outline(L) {
        const drawn = L.buf.value.array, mask = L.mask.value.array, tmp = this.maskTmp;
        for (let i = 0; i < mask.length; i++) mask[i] = drawn[i] > 0.0005 ? 1 : 0;
        const K = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
        for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
            let v = 0;
            for (let k = -2; k <= 2; k++) v += K[k + 2] * mask[z * N + Math.min(N - 1, Math.max(0, x + k))];
            tmp[z * N + x] = v;
        }
        for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
            let v = 0;
            for (let k = -2; k <= 2; k++) v += K[k + 2] * tmp[Math.min(N - 1, Math.max(0, z + k)) * N + x];
            mask[z * N + x] = v;
        }
        L.mask.value.needsUpdate = true;
    }

    // how much of the rice at a grid point was put down before `order`
    // (food put down then lies on that, and later rice covers it). No
    // order: all of it
    hBefore(i, order) {
        const h = this.h[i];
        if (!order) return h;
        const L = this.scoops.get(i);
        if (!L) return h;
        let sum = 0;
        for (let k = 0; k < L.length; k += 2) if (L[k] < order) sum += L[k + 1];
        return Math.min(h, sum);
    }
    // keep a grid point's scoop list in step with its rice height (rice
    // taken off since comes off the newest scoops first)
    syncLayers(i) {
        const h = this.h[i];
        let L = this.scoops.get(i);
        if (!L) { if (h > 0) this.scoops.set(i, [0, h]); return; }
        let sum = 0;
        for (let k = 1; k < L.length; k += 2) sum += L[k];
        let extra = sum - h;
        while (extra > 1e-6 && L.length) {
            const take = Math.min(extra, L[L.length - 1]);
            L[L.length - 1] -= take; extra -= take;
            if (L[L.length - 1] <= 1e-6) L.length -= 2;
        }
        if (extra < -1e-6) L.unshift(0, -extra); // (rice from somewhere else: the oldest)
        if (!L.length) this.scoops.delete(i);
    }

    // the rice on top of food at a grid point (with the food under it), 0 if none
    raised(i) { return this.up[i] > 0.0005 ? this.lift[i] + this.up[i] : 0; }
    // the same, but only if it was put down before `order` (what lies on it)
    raisedBefore(i, order) { return this.upOrder[i] < order ? this.raised(i) : 0; }

    // the undersides things stay under (js/project/plateguard.js layer 2):
    // the jellos', and the rice on top of food (so the noodles under it stay under)
    sendBottom() {
        const plate = this.guard.plateGrid;
        if (!plate) return;
        const b = this.bottomMerged ??= new Float32Array(N * N);
        const jb = this.jelloBottom;
        for (let i = 0; i < b.length; i++) {
            const r = this.up[i] > 0.0005 ? plate[i] + this.h[i] + 0.001 : 0;
            const n = this.nBottom[i] > 0 ? plate[i] + this.nBottom[i] : 0; // (rice over noodles)
            b[i] = Math.max(jb ? jb[i] : 0, r, n);
        }
        this.guard.setBottom(b);
    }

    // how high the food (anchovies, green onions, noodles) reaches above the
    // plate rice around a spot, smoothed so a scoop drapes over it
    foodLift(spot, reach) {
        const plate = this.guard.plateGrid;
        const L = this.liftTmp ??= new Float32Array(N * N), T = this.liftTmp2 ??= new Float32Array(N * N);
        const cells = [];
        this.each(spot, reach + CELL * 3, (i) => { cells.push(i); L[i] = 0; T[i] = 0; });
        const grids = this.foodTops?.() ?? [];
        for (const i of cells) {
            let top = 0;
            for (const g of grids) if (g && g[i] > top) top = g[i];
            if (top > 0) L[i] = Math.max(0, top - plate[i] - this.h[i]);
        }
        // the noodles (world positions -> the plate's frame)
        const nd = this.noodles?.();
        if (nd) {
            const M = this.guard.toLocal.value.elements, pos = nd.pos, r = nd.radius;
            const rc = Math.ceil(r / CELL);
            for (let k = 0; k < pos.length; k += 4) {
                const wx = pos[k], wy = pos[k + 1], wz = pos[k + 2];
                const x = M[0] * wx + M[4] * wy + M[8] * wz + M[12];
                const y = M[1] * wx + M[5] * wy + M[9] * wz + M[13];
                const z = M[2] * wx + M[6] * wy + M[10] * wz + M[14];
                if (Math.hypot(x - spot.x, z - spot.z) > reach + r + CELL * 3) continue;
                const gx = Math.round((x + HALF) / CELL), gz = Math.round((z + HALF) / CELL);
                for (let dz = -rc; dz <= rc; dz++) for (let dx = -rc; dx <= rc; dx++) {
                    const ax = gx + dx, az = gz + dz;
                    if (ax < 0 || az < 0 || ax >= N || az >= N) continue;
                    const i = az * N + ax;
                    L[i] = Math.max(L[i], y + r - plate[i] - this.h[i]);
                }
            }
        }
        // widen by a cell, then soften twice (rice drapes, no cliff at the food's edge)
        const pass = (src, dst, fn) => {
            for (const i of cells) {
                const x = i % N, z = (i - x) / N;
                let m = 0, s = 0, n = 0;
                for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
                    const ax = x + dx, az = z + dz;
                    if (ax < 0 || az < 0 || ax >= N || az >= N) continue;
                    const v = src[az * N + ax]; m = Math.max(m, v); s += v; n++;
                }
                dst[i] = fn(m, s / n);
            }
        };
        pass(L, T, (m) => m);
        pass(T, L, (m, a) => a);
        pass(L, T, (m, a) => a);
        return T;
    }

    // visit the grid points within `radius` of a grid spot
    each(spot, radius, fn) {
        const rc = Math.ceil(radius / CELL) + 1;
        const cx = Math.round(spot.gx), cz = Math.round(spot.gz);
        for (let z = Math.max(0, cz - rc); z <= Math.min(N - 1, cz + rc); z++) {
            for (let x = Math.max(0, cx - rc); x <= Math.min(N - 1, cx + rc); x++) {
                const dx = (x - spot.gx) * CELL, dz = (z - spot.gz) * CELL;
                const d = Math.hypot(dx, dz);
                if (d < radius) fn(z * N + x, d, Math.atan2(dz, dx));
            }
        }
    }

    // drop one lumpy scoop (adds to whatever is there: scoops merge)
    drop(worldPoint, radius = RICE.scoopSize, height = RICE.scoopHeight) {
        const spot = this.toGrid(worldPoint);
        // on a pile already: wider and flatter, the same amount of rice
        // (only smooth domes are ever added, so the pile stays smooth)
        let under = 0;
        this.each(spot, radius * 0.5, (i) => { under = Math.max(under, this.h[i] + this.raised(i)); });
        const grow = 1 + RICE.spread * under / height;
        radius *= Math.sqrt(grow); height /= grow;
        const lumpy = RICE.lumpy;
        const p1 = Math.random() * 6.28, p2 = Math.random() * 6.28, p3 = Math.random() * 6.28;
        const bumps = [0, 1, 2].map(() => [Math.random() * 6.28, Math.random() * 6.28]);
        // the outline wobbles (3 and 5 lobes), so no two scoops are the same
        const edge = (a) => 1 + lumpy * (0.18 * Math.sin(3 * a + p1) + 0.1 * Math.sin(5 * a + p2) + 0.06 * Math.sin(2 * a + p3));
        // the scoop's height at a spot (plate frame)
        const domeAt = (x, z) => {
            const dx = x - spot.x, dz = z - spot.z, d = Math.hypot(dx, dz), a = Math.atan2(dz, dx);
            const R = radius * edge(a);
            if (d >= R) return 0;
            const t = d / R;
            let h = height * Math.pow(1 - t * t, 0.75); // a soft dome, rounded at the edge
            // a few gentle lumps on top
            for (const [ba, bp] of bumps) h *= 1 + lumpy * 0.12 * Math.sin(d / radius * 7 + ba) * Math.cos(a * 2 + bp);
            return Math.max(0, h);
        };
        const reach = radius * (1 + lumpy * 0.4);
        // the part that lands on a jello is painted onto that jello
        const onJello = this.topping?.addRice(spot.x, spot.z, reach, domeAt) ?? false;
        // the part that lands on other food lies on top of it (a second layer)
        const order = nextOrder(); // (keeps the order of what's put down)
        // how high the food already there (noodles, anchovies, onions)
        // reaches above the rice: the scoop builds up over it, so it's
        // covered (food put down before the rice stays under it)
        const over = this.foodLift(spot, reach);
        this.each(spot, reach, (i) => {
            const x = (i % N) * CELL - HALF, z = Math.floor(i / N) * CELL - HALF;
            if (onJello && this.topping.covers(x, z)) { if (domeAt(x, z) > 0) this.sauce[i * 4 + 3] = 0; return; }
            const h = domeAt(x, z);
            if (h <= 0) return;
            this.sauce[i * 4 + 3] = 0; // fresh rice: no sauce on it
            // the scoop is added onto the rice there (smooth domes added
            // together stay smooth and round)
            // (over food: the rice lies on the food's top, eased in toward
            // the scoop's edge so it drapes off it instead of a cliff)
            const under = (over[i] || 0) * Math.min(1, h / (height * 0.35));
            const T = this.h[i] + this.raised(i) + under + h;
            if (under > 0.002 && !(this.nBottom[i] > 0)) {
                // noodles (or fish) under this rice: they stay under it
                this.nUnder[i] = this.h[i] + this.raised(i);
                this.nBottom[i] = this.nUnder[i] + under;
            }
            // all of it is one layer of rice on the plate: it fills in round
            // and over any food there (food lies on top of the rice from
            // then on). Rice that was lying on food merges in. (Rice on a
            // separate layer over food, beside rice on the plate, met it in
            // sharp shelves, and the food under it kept getting pushed up)
            if (this.up[i] > 0.0005) { this.up[i] = 0; this.lift[i] = 0; this.upOrder[i] = 0; }
            this.syncLayers(i);
            const old = this.h[i];
            this.h[i] = Math.max(0, smin(T, this.rimCap(i), 0.03)); // (eased in under the rim's limit, no sharp edge)
            // remember this scoop's share: food put down before it stays under it
            if (this.h[i] > old) {
                const L = this.scoops.get(i) ?? [];
                L.push(order, this.h[i] - old);
                this.scoops.set(i, L);
            } else this.syncLayers(i);
        });
        if (onJello) this.topping.shareHeights(); else this.upload();
    }

    // the spoon digs a bowl shape into the TOP of the rice: never deeper
    // than RICE.spoonDepth anywhere. Returns how much rice it took (volume).
    dig(worldPoint, radius) {
        const spot = this.toGrid(worldPoint);
        let taken = 0;
        this.each(spot, radius, (i, d) => {
            const bowl = RICE.spoonDepth * Math.sqrt(1 - (d / radius) ** 2); // deepest in the middle
            if (this.up[i] > 0.0005) { // the rice on top of food first
                const cut = Math.min(this.up[i], bowl);
                this.up[i] -= cut;
                if (cut > 0.002) this.sauce[i * 4 + 3] = 0; // (the sauce on top goes with the spoonful)
                if (this.up[i] <= 0.0005) { this.up[i] = 0; this.lift[i] = 0; }
                taken += cut * CELL_AREA;
                return;
            }
            const cut = Math.min(this.h[i], bowl);
            this.h[i] -= cut;
            if (cut > 0.002) this.sauce[i * 4 + 3] = 0;
            taken += cut * CELL_AREA;
        });
        if (taken > 0) this.upload();
        return taken;
    }

    // put a spoonful (volume) back down as a mound of the same amount
    place(worldPoint, volume, radius) {
        if (volume <= 0) return;
        // a dome h * (1 - t^2) holds pi r^2 h / 2
        const r = radius * 0.9;
        const h = (2 * volume) / (Math.PI * r * r);
        this.drop(worldPoint, r, h);
    }

    // the knife presses a groove along a line (world points a -> b)
    groove(a, b, width = 0.018) {
        if (!this.any) return;
        const A = this.toGrid(a), B = this.toGrid(b);
        const ax = A.x, az = A.z, bx = B.x, bz = B.z;
        const len2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1e-9;
        const mid = { gx: (A.gx + B.gx) / 2, gz: (A.gz + B.gz) / 2 };
        const reach = Math.sqrt(len2) / 2 + width;
        let changed = false;
        this.each(mid, reach, (i) => {
            const x = (i % N) * CELL - HALF, z = Math.floor(i / N) * CELL - HALF;
            const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / len2));
            const d = Math.hypot(x - (ax + t * (bx - ax)), z - (az + t * (bz - az)));
            const top = this.up[i] > 0.0005;
            if (d >= width || (!top && this.h[i] <= 0)) return;
            if (top) this.up[i] *= 1 - RICE.knifeDepth * (1 - d / width);
            else this.h[i] *= 1 - RICE.knifeDepth * (1 - d / width);
            changed = true;
        });
        if (changed) this.upload();
    }

    // the ball in the spoon: as big as the rice it holds
    showBall(volume, at) {
        if (volume <= 0) { this.ball.visible = false; return; }
        const r = Math.cbrt((3 * volume) / (4 * Math.PI));
        this.ball.scale.set(r, r * 0.8, r);
        this.u.ballR.value = r;
        this.ball.position.copy(at).y += r * 0.6;
        this.ball.visible = true;
    }
    hideBall() { this.ball.visible = false; }
}
