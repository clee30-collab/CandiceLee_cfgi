// ------------------------------------------------------------------
// PROJECT ONLY: the steel oval platter, built in code (no model file).
//
// The shape comes from one height formula, heightAt(x, z), that both
// the visible mesh AND the pea physics use, so peas sit, roll and fall
// exactly where the metal is.
//
//   outline: an oval (length x width) with scalloped lobes around it.
//            `scallops` lobes, notches between them cut in by `scallopDepth`
//            (`scallopSharpness` makes the notches pointier)
//   profile, measured inward from the outer edge:
//     lip     a thin raised bead just inside the edge
//     rim     a broad flat band (`rimWidth`) at `rimHeight`, each lobe
//             pressed in slightly (`lobeDent`)
//     wall    curves down (`wallWidth`) into...
//     well    the flat oval middle at `wellHeight`
//
// Every number is a slider in the panel (kitchen tab -> "steel platter").
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { metalTexture } from './metaltex.js';

export const PLATTER = {
    length: 2.374,
    width: 1.5,
    scallops: 6,
    scallopDepth: 0.039,
    scallopSharpness: 4.62,
    rimWidth: 0.22,
    rimHeight: 0.073,
    wallWidth: 0.084,
    wellHeight: 0.022,
    lipHeight: 0.014,
    lipInset: 0.022,
    lobeDent: 0.01,
    color: "#f0f6fc",   // (the utensils' worn aluminium: #b9bdc2 x their brightness 1.3; was #c6c9cd)
    roughness: 0.5,     // (matte like the utensils; was 0.337)
};

// ---- the metal photo (js/project/metaltex.js) ----
// uv1: across the oval (its width) 0..1, along it (its length) 0..1: the
// photo is taller than wide, like the oval turned lengthwise, so it fits
// once with little cropped
function metalUV(pos, sh) {
    const uv = [];
    for (let i = 0; i < pos.length; i += 3) uv.push(pos[i + 2] / (2 * sh.b) + 0.5, pos[i] / (2 * sh.a) + 0.5);
    return new THREE.Float32BufferAttribute(uv, 2);
}

// ---- the shape maths ----
// a point (x, z) in "oval angle" terms: theta = where around the oval,
// u = how far out (0 at the centre, the scalloped edge at S(theta))
function shape(p) {
    const a = p.length / 2;
    const b = p.width / 2;
    // lobe: 1 at the middle of a lobe, 0 at the notch between two lobes
    const lobe = (t) => Math.abs(Math.cos((p.scallops * t) / 2));
    // the edge, as a share of the plain oval: notches pulled in
    const S = (t) => 1 - p.scallopDepth * Math.pow(1 - lobe(t), p.scallopSharpness);
    // world distance from the centre to the plain oval in that direction
    const reach = (t) => Math.hypot(a * Math.cos(t), b * Math.sin(t));

    // height of the top surface, given how far in from the edge (d) we are
    function profile(d, t) {
        if (d < 0) return 0;
        const lip = p.lipHeight * Math.exp(-(((d - p.lipInset) / 0.014) ** 2));
        if (d < p.rimWidth) {
            const dent = p.lobeDent * lobe(t) ** 2 * Math.sin(Math.PI * (d / p.rimWidth));
            return p.rimHeight + lip - dent;
        }
        if (d < p.rimWidth + p.wallWidth) {
            const k = (d - p.rimWidth) / p.wallWidth;
            const s = k * k * (3 - 2 * k); // smoothstep
            return p.rimHeight + (p.wellHeight - p.rimHeight) * s;
        }
        return p.wellHeight;
    }

    function heightAt(x, z) {
        const t = Math.atan2(z / b, x / a);
        const u = Math.hypot(x / a, z / b);
        const d = (S(t) - u) * reach(t); // distance in from the edge
        return profile(d, t);
    }

    return { a, b, S, reach, profile, heightAt };
}

// ---- the build: same object shape as plates.js's buildPlate ----
export function buildPlatter(sauce, p = PLATTER) {
    const sh = shape(p);
    const group = new THREE.Group(); // sits on the table (contact shadow)
    const tilt = new THREE.Group();  // the platter itself: the player tilts this
    group.add(tilt);

    // rings, from the edge inward: dense through the rim and wall (where
    // the shape changes), sparse across the flat well
    const SEG = 240; // around the oval (enough for crisp scallops)
    const zone = p.rimWidth + p.wallWidth;
    const rimRings = [];
    for (let i = 0; i <= 26; i++) rimRings.push((i / 26) * zone);
    const wellRings = [0.75, 0.5, 0.25, 0]; // share of the way to the centre

    const pos = [];
    const uvs = [];
    const R = sh.a; // the sauce layer's picture covers a square this big
    const ringCount = rimRings.length + wellRings.length;
    const vertex = (t, u, y) => {
        const x = sh.a * Math.cos(t) * u;
        const z = sh.b * Math.sin(t) * u;
        pos.push(x, y, z);
        uvs.push((x / R + 1) / 2, (-z / R + 1) / 2);
    };
    for (let j = 0; j < SEG; j++) {
        const t = (j / SEG) * Math.PI * 2;
        const edgeU = sh.S(t);
        const reach = sh.reach(t);
        for (const d of rimRings) vertex(t, edgeU - d / reach, sh.profile(d, t));
        const innerU = edgeU - zone / reach;
        for (const f of wellRings) vertex(t, innerU * f, p.wellHeight);
    }
    const index = [];
    for (let j = 0; j < SEG; j++) {
        const j2 = (j + 1) % SEG; // wrap around, so there's no seam
        for (let i = 0; i < ringCount - 1; i++) {
            const a0 = j * ringCount + i, a1 = a0 + 1;
            const b0 = j2 * ringCount + i, b1 = b0 + 1;
            index.push(a0, a1, b0, a1, b1, b0); // (this order makes the top face up)
        }
    }
    const top = new THREE.BufferGeometry();
    top.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    top.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    top.setAttribute('uv1', metalUV(pos, sh)); // (the worn metal: once over the whole oval)
    top.setIndex(index);
    top.computeVertexNormals();
    top.computeBoundingSphere();

    // the outer side wall and the underside, so it has thickness and a shadow
    const side = [];
    const sideIndex = [];
    for (let j = 0; j < SEG; j++) {
        const t = (j / SEG) * Math.PI * 2;
        const u = sh.S(t);
        const x = sh.a * Math.cos(t) * u, z = sh.b * Math.sin(t) * u;
        side.push(x, sh.profile(0, t), z, x, 0, z);
    }
    // the underside gets its own copy of the bottom edge, so its lighting
    // doesn't blur into the wall's
    const under0 = SEG * 2;
    for (let j = 0; j < SEG; j++) side.push(side[j * 6 + 3], 0, side[j * 6 + 5]);
    side.push(0, 0, 0); // underside centre
    const centre = under0 + SEG;
    for (let j = 0; j < SEG; j++) {
        const j2 = (j + 1) % SEG;
        const t0 = j * 2, b0 = t0 + 1, t1 = j2 * 2, b1 = t1 + 1;
        sideIndex.push(t0, t1, b0, b0, t1, b1);                 // wall, facing out
        sideIndex.push(under0 + j, under0 + j2, centre);        // underside, facing down
    }
    const under = new THREE.BufferGeometry();
    under.setAttribute('position', new THREE.Float32BufferAttribute(side, 3));
    under.setAttribute('uv1', metalUV(side, sh));
    under.setIndex(sideIndex);
    under.computeVertexNormals();

    // shiny steel with the metal photo on it, once (nothing else)
    const photo = metalTexture(sh.b / sh.a);
    photo.channel = 1;
    const steel = new THREE.MeshPhysicalMaterial({
        color: p.color, metalness: 1, roughness: p.roughness, side: THREE.DoubleSide, map: photo,
    });
    const body = new THREE.Group();
    for (const g of [top, under]) {
        const m = new THREE.Mesh(g, steel);
        m.castShadow = true;
        m.receiveShadow = true;
        body.add(m);
    }
    tilt.add(body);

    // soft contact shadow under the oval (same idea as the round plates)
    const sc = document.createElement('canvas');
    sc.width = sc.height = 256;
    const sg = sc.getContext('2d');
    const grad = sg.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgb(115,115,115)');
    grad.addColorStop(0.55, 'rgb(90,90,90)');
    grad.addColorStop(0.8, 'rgb(25,25,25)');
    grad.addColorStop(1, 'rgb(0,0,0)');
    sg.fillStyle = grad;
    sg.fillRect(0, 0, 256, 256);
    const contactGeo = new THREE.PlaneGeometry(sh.a * 2.6, sh.b * 2.6).rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
        color: '#2b2a22', alphaMap: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false,
    });
    const contact = new THREE.Mesh(contactGeo, contactMat);
    contact.position.y = 0.002;
    group.add(contact);

    // the see-through sauce layer, hugging the top surface
    const decalGeo = top.clone();
    decalGeo.translate(0, 0.003, 0);
    const decalMat = new THREE.MeshStandardMaterial({
        map: sauce.colorTexture, normalMap: sauce.normalTexture, roughnessMap: sauce.roughTexture,
        roughness: 1, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const decal = new THREE.Mesh(decalGeo, decalMat);
    decal.receiveShadow = true;
    tilt.add(decal);

    // a round-plate style height table (along the long axis) for code that
    // still expects one, e.g. the plate print
    const heights = new Float32Array(128);
    for (let i = 0; i < 128; i++) heights[i] = sh.heightAt((i / 127) * 1.3, 0);

    return {
        type: 'platter',
        def: { label: 'steel platter', color: p.color, roughness: p.roughness },
        group, tilt, body, decal,
        steel,
        heights,
        radius: sh.a,                    // half the length
        extent: { x: sh.a, z: sh.b },    // half-length and half-width (for framing the view)
        surface2D: (x, z) => sh.heightAt(x, z), // the true 2D surface, for the pea physics
        // rice stays inside the rim (js/project/rice.js): an oval just inside
        // the scalloped edge's deepest notch, no higher than the rim's lip
        // rice stays inside the rim (js/project/rice.js): the scalloped
        // outline, a little in from the edge, no higher than the rim's lip
        riceRim: {
            a: sh.a - 0.02, b: sh.b - 0.02, y: p.rimHeight + p.lipHeight - 0.005,
            scallops: p.scallops, depth: p.scallopDepth, sharp: p.scallopSharpness,
        },
        dispose() {
            top.dispose(); under.dispose(); steel.dispose(); photo.dispose();
            decalGeo.dispose(); decalMat.dispose();
            contactGeo.dispose(); contactMat.dispose();
        },
    };
}
