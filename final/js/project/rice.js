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
    floor, fract, dot, cross, abs, sign, length, smoothstep, sin, cos, hash,
    positionLocal, positionView, normalView, dFdx, dFdy, varying, modelViewMatrix, select, attribute, texture, pow, positionWorld,
} from 'three/tsl';
import { MAP_N, MAP_HALF } from '../peas.js';

export const RICE = {
    scoopSize: 0.17,     // radius of one scoop dropped on the plate
    scoopHeight: 0.09,   // how tall one scoop is
    lumpy: 0.35,         // how irregular a scoop's outline and top are (0 = perfect dome)
    dropRate: 3,         // scoops per second while you hold the mouse down
    spoonDepth: 0.045,   // the deepest the spoon digs in one go (half a scoop: a pile
                         // two scoops tall takes about four spoonfuls to clear)
    knifeDepth: 0.5,     // knife groove: fraction of the rice it presses down (0..1)
    color: '#ffffff',    // tint over the rice picture (white = as drawn)
    texScale: 0.9,       // picture repeats per unit (bigger = smaller grains)
    bump: 0.6,           // how raised the grains look
    roughness: 0.75,
    sideShade: 0.45,     // how much darker the steep sides are (makes piles read as mounds from above)
    sauce: 0.85,         // how strongly sauce colours the rice (sauce painted over a pile soaks in)
};

const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);
const CELL_AREA = CELL * CELL;

// ---- the rice texture (assets/project/rice.png): a seamless picture of
// packed cooked rice, drawn for this project (made by a small script, no
// photo). Tiled over the rice. ----
const RICE_URL = 'assets/project/rice.png';
let riceMap = null;
function riceTexture() {
    if (riceMap) return riceMap;
    riceMap = new THREE.TextureLoader().load(RICE_URL);
    riceMap.colorSpace = THREE.SRGBColorSpace;
    riceMap.wrapS = riceMap.wrapT = THREE.RepeatWrapping;
    riceMap.anisotropy = 8;
    return riceMap;
}

// coord: where on the rice this pixel is (plate units); baseNormal: the
// surface's smooth normal (view space) that the grain bumps sit on
function riceMaterial(u, coord, baseNormal) {
    const mat = new THREE.MeshStandardNodeMaterial();
    const t = texture(riceTexture(), coord.mul(u.texScale));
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

export class Rice {
    constructor(game, guard) {
        this.game = game;
        this.guard = guard;
        this.h = new Float32Array(N * N);      // rice height at each grid point
        this.buf = instancedArray(N * N, 'float');
        // 1 where the rice was put down AFTER the sauce there (so the sauce
        // under it doesn't show); painting sauce on top sets it back to 0
        this.clean = new Float32Array(N * N);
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
        // what's drawn: the surface the rice sits on, and how thick it is
        this.baseBuf = instancedArray(N * N, 'float');
        // 1 = this grid point's rice is on a jello, 0 = on the plate. The
        // triangles between the two kinds would stretch rice up the jello's
        // side (a zigzag curtain), so they're not drawn
        this.layerBuf = instancedArray(N * N, 'float');
        this.cleanBuf = instancedArray(N * N, 'float');
        this.any = false;

        const u = this.u = {
            color: uniform(new THREE.Color(RICE.color)),
            texScale: uniform(RICE.texScale),
            bump: uniform(RICE.bump),
            roughness: uniform(RICE.roughness),
            sideShade: uniform(RICE.sideShade),
            sauce: uniform(RICE.sauce),
            plateR: uniform(1), // the sauce layer spans -plateR..plateR on the plate
        };

        // ---- the surface: a flat grid, each point lifted to plate + rice ----
        const geo = new THREE.PlaneGeometry(HALF * 2, HALF * 2, N - 1, N - 1);
        geo.rotateX(-Math.PI / 2);
        const base = this.baseBuf; // what the rice sits on (plate, or a jello's top)
        const idx = (ix, iz) => clamp(iz, int(0), int(N - 1)).mul(N).add(clamp(ix, int(0), int(N - 1)));
        const pos = attribute('position', 'vec3'); // the flat grid point (not the lifted one)
        const gx = int(pos.x.div(HALF * 2).add(0.5).mul(N - 1).round());
        const gz = int(pos.z.div(HALF * 2).add(0.5).mul(N - 1).round());
        // where there's no rice, the point tucks just under the plate (the
        // edge of a pile then meets the plate cleanly)
        const yAt = (ix, iz) => {
            const k = idx(ix, iz);
            const r = this.buf.element(k);
            return select(r.greaterThan(0.0005), base.element(k).add(r).add(0.002), base.element(k).sub(0.02));
        };
        const y = yAt(gx, gz);
        // 1 where this grid point has rice: pixels between rice and no-rice
        // points are cut at halfway, so only the rice itself is drawn
        // (the rice height itself, so the cut-off line runs smoothly across
        // each triangle instead of stepping cell by cell)
        const has = varying(this.buf.element(idx(gx, gz)), 'vRiceHas');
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
        // sauce: the plate's sauce layer, read at the spot under each bit
        // of rice, tints it (like the noodles: a colour, not a shiny layer)
        const sauceTex = game.sauce?.shownTex;
        if (sauceTex) {
            const uv = vec2(coord.x.div(u.plateR).add(1).mul(0.5), coord.y.div(u.plateR).negate().add(1).mul(0.5));
            const t = texture(sauceTex, uv);
            const col = min(t.rgb.div(max(pow(t.a, 2.2), 0.0001)), 1); // (stored premultiplied, sRGB)
            // only sauce painted on top of the rice shows (not the sauce under it)
            const onTop = float(1).sub(varying(this.cleanBuf.element(idx(gx, gz)), 'vRiceClean'));
            const amount = t.a.mul(u.sauce).mul(onTop);
            mat.colorNode = mix(mat.colorNode, col, amount);
            mat.roughnessNode = mix(mat.roughnessNode, float(0.55), amount);
        }
        mat.positionNode = vec3(pos.x, y, pos.z);
        // (a triangle with both kinds of corner has an in-between value inside)
        const layer = varying(this.layerBuf.element(idx(gx, gz)), 'vRiceLayer');
        const mixed = abs(layer.sub(layer.round())).greaterThan(0.002);
        mat.opacityNode = select(mixed, float(0), has.div(0.006));
        mat.alphaTest = 0.5;
        this.mesh = new THREE.Mesh(geo, mat);
        // no shadow FROM the rice: the shadow pass can't use the smooth
        // cut-out edge, so it came out blocky (the cell grid). The steep
        // sides are shaded instead (sideShade). Peas/noodles still shade it.
        this.mesh.castShadow = false;
        this.mesh.receiveShadow = true;
        this.mesh.frustumCulled = false;
        this.mesh.visible = false;

        // ---- the ball of rice in the spoon ----
        const ballMat = riceMaterial(u, positionWorld.xz.add(positionWorld.y), normalView);
        ballMat.transparent = true; // drawn after the cursor picture, so it shows in front of the spoon
        ballMat.depthWrite = true;
        this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), ballMat);
        this.ball.renderOrder = 2;
        this.ball.castShadow = true;
        this.ball.visible = false;
        game.scene.add(this.ball);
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
        this.h.fill(0);
        this.others.fill(0);
        this.clean.fill(0);
        this.uploadClean();
        this.any = false;
        this.peaBase = null;
        this.mesh.removeFromParent();
        if (plate) { plate.tilt.add(this.mesh); this.u.plateR.value = plate.radius; }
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
        this.cleanBuf.value.array.set(this.clean);
        this.cleanBuf.value.needsUpdate = true;
    }

    // sauce was painted at (u, v) on the plate's sauce layer, `radius` in
    // the same units: the rice there now has sauce on top of it
    sauced(u, v, radius) {
        if (!this.any) return;
        const R = this.u.plateR.value;
        const x = (u * 2 - 1) * R, z = -(v * 2 - 1) * R;
        const spot = { gx: (x + HALF) / CELL, gz: (z + HALF) / CELL };
        let changed = false;
        this.each(spot, radius * 2 * R, (i) => {
            if (this.clean[i] > 0) { this.clean[i] = 0; changed = true; }
        });
        if (changed) this.uploadClean();
    }

    upload() {
        this.uploadClean();
        // drawn: on the plate, or (where a jello is) on the jello's top
        const plate = this.guard.plateGrid, drawn = this.buf.value.array, base = this.baseBuf.value.array;
        const layer = this.layerBuf.value.array;
        let any = false;
        for (let i = 0; i < drawn.length; i++) {
            // under a jello with no rice on top: counts as plate (no rice
            // there), so the plate rice's edge is cut off under the jello
            const c = this.cover[i] && this.top[i] > 0.0005;
            drawn[i] = c ? this.top[i] : (this.cover[i] ? 0 : this.h[i]);
            base[i] = c ? this.coverTop[i] : (plate ? plate[i] : 0);
            layer[i] = c ? 1 : 0;
            if (drawn[i] > 0.0005) any = true;
        }
        this.buf.value.needsUpdate = true;
        this.baseBuf.value.needsUpdate = true;
        this.layerBuf.value.needsUpdate = true;
        for (let i = 0; i < this.sum.length; i++) this.sum[i] = this.h[i] + this.others[i];
        this.guard.setExtra(this.sum);
        if (this.peaBase) {
            const m = this.game.peas.heightMap.value.array;
            // the peas roll on the plate + rice. Not on the jello: they're
            // kept away from it instead (js/project/peafence.js), unless
            // that's switched off
            const feel = this.peasFeelOthers ? this.sum : this.h;
            for (let i = 0; i < m.length; i++) m[i] = this.peaBase[i] + feel[i];
            this.game.peas.heightMap.value.needsUpdate = true;
        }
        this.any = any;
        this.mesh.visible = any;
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
        this.each(spot, reach, (i) => {
            const x = (i % N) * CELL - HALF, z = Math.floor(i / N) * CELL - HALF;
            if (onJello && this.topping.covers(x, z)) return;
            const h = domeAt(x, z);
            if (h <= 0) return;
            this.h[i] += h;
            this.clean[i] = 1; // fresh rice: no sauce on it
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
            const cut = Math.min(this.h[i], bowl);
            this.h[i] -= cut;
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
            if (d >= width || this.h[i] <= 0) return;
            this.h[i] *= 1 - RICE.knifeDepth * (1 - d / width);
            changed = true;
        });
        if (changed) this.upload();
    }

    // the ball in the spoon: as big as the rice it holds
    showBall(volume, at) {
        if (volume <= 0) { this.ball.visible = false; return; }
        const r = Math.cbrt((3 * volume) / (4 * Math.PI));
        this.ball.scale.set(r, r * 0.8, r);
        this.ball.position.copy(at).y += r * 0.6;
        this.ball.visible = true;
    }
    hideBall() { this.ball.visible = false; }
}
