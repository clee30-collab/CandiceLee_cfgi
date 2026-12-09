// ------------------------------------------------------------------
// PROJECT ONLY: the fork, knife and spoon,
// traced from the user's three vector drawings: every handle is the same
// straight bar with a round end; the fork has four tines cut into its top,
// the spoon a round bowl, the knife a blade sweeping up to its point.
//
// They're real 3D steel, but only for a moment: the table copies are
// drawn once into flat pictures (js/project/flatutensils.js) and the
// held one is a picture too (js/project/utensils.js). So the extra
// detail here costs nothing per frame.
//
// Each lies flat, tip toward -z, centred on its spot like models.js does.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js';

export const CUTLERY = {
    length: 1.0,        // fork and spoon, tip to end (the knife is a bit longer, as drawn)
    thick: 0.008,       // how thick the steel sheet is (thin, stamped)
    shade: 0.35,        // soft light/dark sweeping along each piece, like polished steel
    across: 0.05,       // ...and a hint of it across (keep low: more looks like a tube)
    edge: 0.003,        // the thin bright edge where the sheet is cut
    bowlDepth: 0.32,    // how deep the spoon's bowl dips (x its radius)
    rim: 0.035,         // how wide the spoon's rim is (x the bowl's radius)
    bend: 7,            // degrees the fork's and spoon's heads tip up from the handle, at the neck
    bendLength: 0.07,   // how long the curve of that bend is
    // where each lies, nudged from its old spot so all three fit side by
    // side in the drawings' order: fork, knife, spoon
    forkShift: -0.1,    // (the fork's spot is x 1.3, the spoon's 1.62: these move them to 1.2 and 1.7)
    spoonShift: 0.08,
    // ...and down the screen: the handle ends sit this far below the table's
    // middle (the fork's and spoon's spots are at 0.03; the knife's is
    // UTENSIL.knifeZ in utensils.js)
    bottom: 0.95,
};

// The shapes are traced from the three vector drawings (fork 01, spoon 02,
// knife 03), in the drawings' own pixels: fork and spoon run from y 210
// to 1882 (1672 px), the knife from 44. K turns pixels into table units.
const K = () => CUTLERY.length / 1672;

// a thin flat sheet in the shape `s` (drawing pixels, tip toward -y), lying
// on the table, with a hair of a bevel so the cut edge catches the light.
// Its uv: across the handle 0..1, along the piece 0..1 (for the shading)
function sheet(s, mat, cx, curveSegments = 24) {
    const k = K(), t = CUTLERY.thick;
    const geo = new THREE.ExtrudeGeometry(s, {
        depth: t * 0.6 / k, bevelEnabled: true, bevelThickness: t * 0.2 / k, bevelSize: CUTLERY.edge / k, bevelSegments: 1, curveSegments,
    });
    geo.translate(-cx, -1046, 0);
    geo.scale(k, k, k);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / (238 * k) + 0.5, pos.getY(i) / CUTLERY.length + 0.5);
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = Math.PI / 2; // lie flat: the shape's -y (tip) -> world -z
    m.position.y = t;
    return m;
}

// the round end of a handle: half an oval, from the right side to the left
function roundEnd(s, cx, right, left, top, ry) {
    s.lineTo(right, top);
    s.absellipse(cx, top, (right - left) / 2, ry, 0, Math.PI, false);
}

// bend it at the neck (drawing pixel y): the handle stays flat on the
// table, the head tips up by CUTLERY.bend along a short curve. Each mesh is
// baked into its group's frame, finely cut up (so the curve has points to
// bend), then every point and its normal turned by how far round the curve
// it is
function bendAt(group, neckPx) {
    const a = THREE.MathUtils.degToRad(CUTLERY.bend), b = CUTLERY.bendLength;
    if (a <= 0) return;
    const zN = (neckPx - 1046) * K(), rho = b / a;
    const tess = new TessellateModifier(0.02, 12);
    for (const m of group.children) {
        m.updateMatrix();
        let geo = m.geometry.clone().applyMatrix4(m.matrix);
        m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.set(1, 1, 1);
        if (geo.index) geo = geo.toNonIndexed();
        geo = tess.modify(geo);
        const pos = geo.attributes.position, nor = geo.attributes.normal;
        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i), z = pos.getZ(i), sAlong = zN - z; // (how far toward the tip)
            if (sAlong <= 0) continue;
            const r = rho - y, th = Math.min(sAlong, b) / rho;
            let ny = rho - r * Math.cos(th), nz = zN - r * Math.sin(th);
            if (sAlong > b) { ny += (sAlong - b) * Math.sin(a); nz -= (sAlong - b) * Math.cos(a); }
            pos.setY(i, ny); pos.setZ(i, nz);
            const vy = nor.getY(i), vz = nor.getZ(i);
            nor.setY(i, vy * Math.cos(th) - vz * Math.sin(th));
            nor.setZ(i, vy * Math.sin(th) + vz * Math.cos(th));
        }
        m.geometry.dispose();
        m.geometry = geo;
    }
}

// centre it on its spot (left/right by `shift`) and sit it on the table
function finish(group, shift = 0, down = 0) {
    group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    const c = box.getCenter(new THREE.Vector3());
    for (const ch of group.children) { ch.position.x -= c.x - shift; ch.position.z -= c.z - down; ch.position.y -= box.min.y; }
    return group;
}

// 01: a straight bar, four square-ended tines cut into its top, the
// slots ending in a little round dip
export function buildFork(mat) {
    const s = new THREE.Shape();
    const tines = [[492, 528], [558, 596], [626, 663], [693, 730]];
    const top = 210, slot = 447, dip = 13;
    s.moveTo(492, top);
    for (let i = 0; i < tines.length; i++) {
        const [, x1] = tines[i];
        s.lineTo(x1, top);
        if (i < tines.length - 1) {
            const x2 = tines[i + 1][0];
            s.lineTo(x1, slot);
            s.bezierCurveTo(x1, slot + dip, x2, slot + dip, x2, slot);
            s.lineTo(x2, top);
        }
    }
    roundEnd(s, 611, 730, 492, 1775, 107);
    s.lineTo(492, top);
    const g = new THREE.Group();
    g.add(sheet(s, mat, 611, 16));
    bendAt(g, 540); // (just below the slots)
    return finish(g, CUTLERY.forkShift, CUTLERY.bottom - CUTLERY.length / 2 - 0.03);
}

// 02: a round bowl on a straight bar; the bowl dips down into a hollow
export function buildSpoon(mat) {
    const cx = 627.5, cy = 443, R = 233, join = cy + Math.sqrt(R * R - 117.5 * 117.5);
    const s = new THREE.Shape();
    s.moveTo(745, join);
    roundEnd(s, cx, 745, 510, 1775, 107);
    s.lineTo(510, join);
    const a0 = Math.atan2(join - cy, 510 - cx), a1 = Math.atan2(join - cy, 745 - cx) + Math.PI * 2;
    s.absarc(cx, cy, R, a0, a1, false);
    // (a hole where the hollow goes, leaving a thin, crisp rim)
    const rIn = R * (1 - CUTLERY.rim);
    const hole = new THREE.Path();
    hole.absarc(cx, cy, rIn, 0, Math.PI * 2, true);
    s.holes.push(hole);
    const g = new THREE.Group();
    const flat = sheet(s, mat, cx, 96);
    g.add(flat);
    // the hollow: a shallow cap of a big sphere, seen from inside, its rim
    // meeting the sheet. The whole spoon sits up so the hollow's bottom
    // touches the table
    const k = K(), r = rIn * k, d = r * CUTLERY.bowlDepth;
    const Rs = (r * r + d * d) / (2 * d), th = Math.asin(r / Rs);
    const cap = new THREE.SphereGeometry(Rs, 192, 24, 0, Math.PI * 2, Math.PI - th, th);
    // (its own curve is the shading: point its uv at the flat middle of the normal map)
    const flatV = (Math.PI - 0.5) / (1.4 * Math.PI);
    for (let i = 0; i < cap.attributes.uv.count; i++) cap.attributes.uv.setXY(i, 0.5, flatV);
    const bowl = new THREE.Mesh(cap, mat);
    const rimY = d + CUTLERY.thick;
    bowl.position.set(0, rimY + Rs * Math.cos(th), (cy - 1046) * k);
    flat.position.y += d;
    g.add(bowl);
    bendAt(g, join + 40); // (just below where the bowl meets the handle)
    return finish(g, CUTLERY.spoonShift, CUTLERY.bottom - CUTLERY.length / 2 - 0.03);
}

// 03: a straight back on the right, the edge sweeping up from the handle
// on the left to the point at the top right
export function buildKnife(mat) {
    const s = new THREE.Shape();
    s.moveTo(762, 44);
    roundEnd(s, 644, 762, 526, 1775, 105);
    s.lineTo(526, 410);
    s.bezierCurveTo(532, 150, 620, 60, 762, 44);
    const g = new THREE.Group();
    g.add(sheet(s, mat, 644, 24));
    return finish(g);
}

// swap the fork and spoon models on the table for these (the knife is
// made by js/project/utensils.js with buildKnife). Same card objects, so
// clicking, picking up and putting back all work as before.
export function restyleCutlery(game, mat) {
    for (const [type, build] of [['fork', buildFork], ['spoon', buildSpoon]]) {
        const card = game.cards[type];
        if (!card) continue;
        for (const ch of [...card.children]) card.remove(ch);
        card.scale.set(1, 1, 1);
        const model = build(mat);
        model.traverse((o) => { o.userData.utensil = type; });
        card.add(model);
    }
}

// the steel, following the steel colour/roughness sliders
// (with a soft normal map: each piece is almost flat, but a very gentle
// warp along it sweeps the room's reflection from light to dark, the way
// thin polished steel looks in the photo)
export function cutlerySteel(game) {
    const p = game.params.steel;
    const mat = new THREE.MeshPhysicalMaterial({ color: p.color, metalness: 1, roughness: p.roughness, side: THREE.DoubleSide });
    const W = 32, H = 128, d = new Uint8Array(W * H * 4);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const u = (i + 0.5) / W * 2 - 1, v = (j + 0.5) / H;
        const sx = u * CUTLERY.across;
        const sy = Math.sin(v * Math.PI * 1.4 + 0.5) * CUTLERY.shade;
        const l = Math.hypot(sx, sy, 1), o = (j * W + i) * 4;
        d[o] = (sx / l * 0.5 + 0.5) * 255; d[o + 1] = (sy / l * 0.5 + 0.5) * 255; d[o + 2] = (1 / l * 0.5 + 0.5) * 255; d[o + 3] = 255;
    }
    const nm = new THREE.DataTexture(d, W, H);
    nm.wrapS = nm.wrapT = THREE.ClampToEdgeWrapping;
    nm.magFilter = nm.minFilter = THREE.LinearFilter;
    nm.needsUpdate = true;
    mat.normalMap = nm;
    const want = new THREE.Color();
    game.onFrame?.(() => {
        if (!mat.color.equals(want.set(p.color))) mat.color.set(p.color);
        mat.roughness = p.roughness;
    });
    return mat;
}
