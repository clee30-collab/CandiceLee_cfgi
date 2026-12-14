// ------------------------------------------------------------------
// PROJECT ONLY: the handmade ceramic bowl, built in code.
//
//   shape   a thrown bowl: rounded walls, a rounded rim, a foot ring
//           underneath. "Handmade" = it's slightly out of round, the rim
//           rises and dips, it leans a touch, and there are throwing
//           rings (the spiral your fingers leave on the wheel) inside.
//   glaze   a shader (no image files): an off-white glaze that's uneven
//           (patches of slightly different tone, thicker and glossier
//           where it pools in the bottom), iron speckles, a clay-brown
//           rim where the glaze thins out, and a bare clay foot.
//           The bumps (rings, orange-peel glaze, speckle pits) are lit
//           like real bumps.
//
// Shape sliders rebuild the bowl; glaze sliders change live.
// Every number is a slider in the panel (kitchen tab -> "bowl").
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { topHeightMap } from './heightmap.js';
import {
    Fn, uniform, attribute, positionLocal, positionView, normalViewGeometry,
    float, vec3, mix, smoothstep, sin, atan, dFdx, dFdy, cross, dot, normalize, abs, sign, clamp, max,
    mx_noise_float, mx_fractal_noise_float, mx_worley_noise_float,
} from 'three/tsl';

export const BOWL = {
    radius: 0.817,
    height: 0.5,
    wall: 0.022,
    flat: 0.14,
    footRadius: 0.38,
    footHeight: 0.06,
    wobble: 0.018,
    rimWave: 0.012,
    lean: 0.01,
    seed: 3,
    glazeColor: "#c5c4c1",
    glazeColor2: "#ebe3d2",
    uneven: 0.63,
    poolColor: "#d3d3c4",
    pool: 0.207,
    speckleColor: "#83593a",
    speckles: 0,
    speckleSize: 0.1,
    rimColor: "#6c6055",
    rimWidth: 0.023,
    rimRagged: 0.522,
    clayColor: "#b89a7a",
    roughness: 0.696,
    gloss: 0.75,
    rings: 0.696,
    ringSpacing: 0.088,
    texture: 0.37,
    clay: 1,            // 1 = bare matte clay all over (no glaze, rim or shine), 0 = the glazed look
};

// ---- the profile: a path of [r, y] points from the inside centre, up the
// inside wall, over the rim, down the outside, round the foot, across the
// bottom. Spun around the centre it makes the bowl.
function profile(p) {
    const pts = []; // [r, y, inside(1/0)]
    const t = p.wall / 2;
    const rimY = p.height;
    const bottomIn = p.footHeight + 0.05;
    const rIn = p.radius - t, rOut = p.radius + t;
    const flatOut = p.footRadius + 0.05;
    // inside: a rounded curve from the flat bottom up to the rim
    pts.push([0, bottomIn, 1]);
    const N = 44;
    for (let i = 0; i <= N; i++) {
        const a = (i / N) * (Math.PI / 2) * 0.985;
        pts.push([p.flat + (rIn - p.flat) * Math.sin(a), bottomIn + (rimY - bottomIn) * (1 - Math.cos(a)), 1]);
    }
    // rim: rounded over the top
    for (let i = 1; i < 10; i++) {
        const f = Math.PI * (1 - i / 10);
        pts.push([p.radius + t * Math.cos(f), rimY + t * Math.sin(f) * 0.9, i < 5 ? 1 : 0]);
    }
    // outside: down and in to the foot
    for (let i = 0; i <= N; i++) {
        const a = (Math.PI / 2) * 0.985 * (1 - i / N);
        pts.push([flatOut + (rOut - flatOut) * Math.sin(a), p.footHeight + (rimY - p.footHeight) * (1 - Math.cos(a)), 0]);
    }
    // foot ring
    const fr = p.footRadius, fh = p.footHeight;
    pts.push([fr + 0.012, fh * 0.9, 0], [fr, fh * 0.6, 0], [fr - 0.003, fh * 0.15, 0], [fr - 0.015, 0, 0],
        [fr - 0.05, 0, 0], [fr - 0.06, fh * 0.15, 0], [fr - 0.07, fh * 0.55, 0], [0, fh * 0.55, 0]);
    return { pts, bottomIn, rIn, rOut, rimY };
}

// ---- the glaze shader (built once; the sliders feed it uniforms) ----
const U = {};
function u(name, v) { U[name] = uniform(v); return U[name]; }
function makeGlaze(p) {
    const glazeColor = u('glazeColor', new THREE.Color(p.glazeColor));
    const glazeColor2 = u('glazeColor2', new THREE.Color(p.glazeColor2));
    const poolColor = u('poolColor', new THREE.Color(p.poolColor));
    const speckleColor = u('speckleColor', new THREE.Color(p.speckleColor));
    const rimColor = u('rimColor', new THREE.Color(p.rimColor));
    const clayColor = u('clayColor', new THREE.Color(p.clayColor));
    const uneven = u('uneven', p.uneven), pool = u('pool', p.pool);
    const speckles = u('speckles', p.speckles), speckleSize = u('speckleSize', p.speckleSize);
    const rimWidth = u('rimWidth', p.rimWidth), rimRagged = u('rimRagged', p.rimRagged);
    const roughness = u('roughness', p.roughness), gloss = u('gloss', p.gloss);
    const rings = u('rings', p.rings), ringSpacing = u('ringSpacing', p.ringSpacing), texture = u('texture', p.texture);
    const seed = u('seed', p.seed), clay = u('clay', p.clay);
    const footLine = u('footLine', p.footHeight + 0.025);
    const bottomIn = u('bottomIn', p.footHeight + 0.05);

    const P = positionLocal.add(seed.mul(7.31));      // where on the bowl (noise is 3D, so no stretching)
    const rimDist = attribute('rimDist', 'float');     // distance along the surface from the rim top
    const inside = attribute('inside', 'float');       // 1 inside the bowl, 0 outside

    // how present each ingredient is at this point
    const ragged = mx_fractal_noise_float(P.mul(22), 3, 2, 0.5).mul(rimRagged).mul(0.03);
    const rimAmt = smoothstep(rimWidth.add(ragged), rimWidth.mul(0.35).add(ragged), rimDist); // brown rim
    const raw = smoothstep(footLine.add(0.008), footLine.sub(0.008),
        positionLocal.y.add(mx_noise_float(P.mul(30)).mul(0.008))).mul(float(1).sub(inside)); // bare foot
    const poolAmt = smoothstep(0.12, 0, positionLocal.y.sub(bottomIn)).mul(inside).mul(pool);
    const patches = mx_fractal_noise_float(P.mul(2.5), 4, 2, 0.55).mul(0.5).add(0.5);

    // speckles: two sizes of iron spots, thinned out unevenly
    const speck = (scale, size) => {
        const d = mx_worley_noise_float(P.mul(scale));
        const r = speckleSize.mul(size);
        return smoothstep(r, r.mul(0.45), d);
    };
    const gate = smoothstep(float(1).sub(speckles), float(1).sub(speckles).add(0.25),
        mx_noise_float(P.mul(9)).mul(0.5).add(0.5));
    const speckAmt = clamp(speck(34, 0.22).mul(gate).add(speck(14, 0.16).mul(gate).mul(0.9)), 0, 1)
        .mul(float(1).sub(raw));

    // colour
    const colorNode = Fn(() => {
        let c = mix(glazeColor, glazeColor2, patches.mul(uneven));
        c = mix(c, poolColor, poolAmt);
        // the speckles bleed a little into the glaze around them
        c = mix(c, speckleColor, speckAmt);
        c = mix(c, rimColor, rimAmt.mul(float(1).sub(raw)));
        c = mix(c, clayColor, raw);
        // bare clay: just the clay colour, a little uneven from the hand
        const bare = clayColor.mul(patches.sub(0.5).mul(0.12).add(1));
        return mix(c, bare, clay);
    })();

    // bumps (in world units): throwing rings + glaze orange peel + speckle pits + rough clay
    const height = Fn(() => {
        const turn = atan(positionLocal.z, positionLocal.x); // around the bowl
        // wobbly, uneven rings: the phase wanders and the depth comes and goes
        const wob = mx_fractal_noise_float(P.mul(3), 2, 2, 0.5).mul(3);
        const fade = mx_noise_float(P.mul(5)).mul(0.6).add(0.6).max(0);
        const ring = sin(rimDist.div(ringSpacing).mul(6.2832).add(turn).add(wob))
            .mul(fade).mul(smoothstep(0, 0.12, rimDist)).mul(mix(0.35, 1, inside)).mul(rings).mul(0.0016);
        const peel = mx_fractal_noise_float(P.mul(60), 3, 2, 0.5).mul(texture).mul(0.0006);
        const clay = mx_fractal_noise_float(P.mul(140), 2, 2, 0.5).mul(raw.add(rimAmt.mul(0.5))).mul(0.0007);
        return ring.add(peel).add(clay).sub(speckAmt.mul(0.0004));
    })();
    // a bump normal from the height (Mikkelsen's method)
    const normalNode = Fn(() => {
        const n = normalViewGeometry;
        const dpdx = dFdx(positionView), dpdy = dFdy(positionView);
        const dhdx = dFdx(height), dhdy = dFdy(height);
        const r1 = cross(dpdy, n), r2 = cross(n, dpdx);
        const det = dot(dpdx, r1);
        const grad = sign(det).mul(dhdx.mul(r1).add(dhdy.mul(r2)));
        return normalize(abs(det).mul(n).sub(grad));
    })();

    const glazed = float(1).sub(raw);
    const mat = new THREE.MeshPhysicalNodeMaterial();
    mat.colorNode = colorNode;
    mat.normalNode = normalNode;
    mat.clearcoatNormalNode = normalNode;
    mat.roughnessNode = mix(mix(roughness.add(patches.sub(0.5).mul(0.15)).sub(poolAmt.mul(0.15)), float(0.85), max(raw, rimAmt.mul(0.6))), float(0.95), clay);
    mat.clearcoatNode = gloss.mul(glazed).mul(float(1).sub(rimAmt.mul(0.7))).add(poolAmt.mul(0.3)).mul(float(1).sub(clay));
    mat.clearcoatRoughnessNode = float(0.12).add(patches.mul(0.12));
    mat.metalness = 0;
    return mat;
}

let glaze = null;
export function updateGlaze(p) {
    if (!glaze) return;
    for (const [k, v] of Object.entries(p)) {
        if (!U[k]) continue;
        if (U[k].value?.isColor) U[k].value.set(v); else U[k].value = v;
    }
    U.footLine.value = p.footHeight + 0.025;
    U.bottomIn.value = p.footHeight + 0.05;
}

// spin a [r, y] path around the centre into a mesh, with the handmade wobble
function lathe(p, pts, rimS, keep = pts.length) {
    const SEG = 192;
    const rnd = (k) => Math.sin(p.seed * 12.9898 + k * 78.233) * 0.5 + 0.5; // the seed's random phases
    const pos = [], rimDist = [], inside = [], uvs = [];
    const radiusOut = p.radius + p.wall / 2;
    // distance along the path from the start
    const s = [0];
    for (let i = 1; i < keep; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    for (let j = 0; j < SEG; j++) {
        const th = (j / SEG) * Math.PI * 2;
        const round = 1 + p.wobble * (0.6 * Math.sin(th + rnd(1) * 6.3) + 0.3 * Math.sin(2 * th + rnd(2) * 6.3) + 0.15 * Math.sin(3 * th + rnd(3) * 6.3));
        const wave = p.rimWave * (Math.sin(2 * th + rnd(4) * 6.3) * 0.6 + Math.sin(3 * th + rnd(5) * 6.3) * 0.4);
        for (let i = 0; i < keep; i++) {
            const [r, y, ins] = pts[i];
            const up = Math.max(0, y / p.height); // the base stays true, the rim wanders
            const rr = r * (1 + (round - 1) * up);
            const x = Math.cos(th) * rr + p.lean * up * up;
            const z = Math.sin(th) * rr;
            const yy = y + wave * up ** 3;
            pos.push(x, yy, z);
            rimDist.push(Math.abs(s[i] - rimS));
            inside.push(ins);
            uvs.push((x / radiusOut + 1) / 2, (-z / radiusOut + 1) / 2);
        }
    }
    const index = [];
    for (let j = 0; j < SEG; j++) {
        const j2 = (j + 1) % SEG;
        for (let i = 0; i < keep - 1; i++) {
            const a0 = j * keep + i, a1 = a0 + 1, b0 = j2 * keep + i, b1 = b0 + 1;
            index.push(a0, b0, a1, a1, b0, b1);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('rimDist', new THREE.Float32BufferAttribute(rimDist, 1));
    g.setAttribute('inside', new THREE.Float32BufferAttribute(inside, 1));
    g.setIndex(index);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
}

export function buildBowl(sauce, p = BOWL) {
    const group = new THREE.Group();
    const tilt = new THREE.Group();
    group.add(tilt);

    const prof = profile(p);
    const pts = prof.pts;
    // where the rim top is, along the path
    let top = 0;
    for (let i = 0; i < pts.length; i++) if (pts[i][1] > pts[top][1]) top = i;
    let rimS = 0;
    for (let i = 1; i <= top; i++) rimS += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);

    const geo = lathe(p, pts, rimS);
    // the real shape seen from above (wobble, wavy rim, lean, the whole
    // rim and outside wall), measured for the physics: nothing can tuck
    // under the rim or sink into the wall
    const surface2D = topHeightMap(geo);
    if (!glaze) glaze = makeGlaze(p);
    updateGlaze(p);
    const body = new THREE.Mesh(geo, glaze);
    body.castShadow = true;
    body.receiveShadow = true;
    tilt.add(body);

    // soft contact shadow under the foot
    const sc = document.createElement('canvas');
    sc.width = sc.height = 256;
    const sg = sc.getContext('2d');
    const grad = sg.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgb(130,130,130)');
    grad.addColorStop(0.5, 'rgb(90,90,90)');
    grad.addColorStop(0.8, 'rgb(25,25,25)');
    grad.addColorStop(1, 'rgb(0,0,0)');
    sg.fillStyle = grad;
    sg.fillRect(0, 0, 256, 256);
    const contactGeo = new THREE.PlaneGeometry(prof.rOut * 2.3, prof.rOut * 2.3).rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
        color: '#2b2a22', alphaMap: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false,
    });
    const contact = new THREE.Mesh(contactGeo, contactMat);
    contact.position.y = 0.002;
    group.add(contact);

    // the sauce layer: the inside and the rim only
    const decalGeo = lathe(p, pts, rimS, top + 1);
    // the real top surface (wobble, wavy rim, lean and all), measured for the physics
    decalGeo.translate(0, 0.003, 0);
    const decalMat = new THREE.MeshStandardMaterial({
        map: sauce.colorTexture, normalMap: sauce.normalTexture, roughnessMap: sauce.roughTexture,
        roughness: 1, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const decal = new THREE.Mesh(decalGeo, decalMat);
    decal.receiveShadow = true;
    tilt.add(decal);

    // height at each distance from the centre, for the peas: the inside
    // curve, then the rim top, then the table
    const inner = pts.slice(0, top + 1);
    const heightAt = (r) => {
        if (r > prof.rOut) return 0;
        for (let i = 1; i < inner.length; i++) {
            if (r <= inner[i][0]) {
                const [r0, y0] = inner[i - 1], [r1, y1] = inner[i];
                return y0 + (y1 - y0) * ((r - r0) / Math.max(1e-6, r1 - r0));
            }
        }
        return pts[top][1];
    };
    const heights = new Float32Array(128);
    for (let i = 0; i < 128; i++) heights[i] = heightAt((i / 127) * 1.3);

    return {
        type: 'bowl',
        def: { label: 'bowl', color: p.glazeColor, roughness: p.roughness },
        group, tilt, body, decal,
        heights,
        radius: prof.rOut,
        extent: { x: 1, z: 1 }, // frame the view like the other round plates
        heightAt,
        surface2D, // peas + noodles follow the exact handmade shape
        // rice stays inside the rim and no higher than it (js/project/rice.js):
        // the inside of the wall at the top, less a little for the handmade wobble
        noodleRim: prof.rIn, // noodles can't cross the inside of the rim (js/project/noodles.js)
        riceRim: { r: prof.rIn - 0.008, y: prof.rimY - 0.005 }, // (was 0.03 / 0.015 in: too far from the rim)
        dispose() {
            geo.dispose(); decalGeo.dispose(); decalMat.dispose();
            contactGeo.dispose(); contactMat.dispose();
            // (the glaze material is shared by every rebuild, so it stays)
        },
    };
}
