// ------------------------------------------------------------------
// PROJECT ONLY: the paper plate, built in code and dressed with a photo
// of a real one (assets/project/paperplate.jpg).
//
// Two layers:
//   shape   the 3D plate: a flat well, a curved wall, a flared rim, with
//           real pleats (folds) pressed in around the wall and rim
//   photo   the picture is laid over the top, seen from straight above:
//             colour  - the photo's own paper colour and marks
//                       (`flatten` takes out the photo's lighting, so the
//                       scene's lights do the shading instead)
//             creases - a normal map made from the photo's light and dark
//                       detail, so every little fold and dent catches the
//                       light like a real bump
//
// Every number is a slider in the panel (kitchen tab -> "paper plate").
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { topHeightMap } from './heightmap.js';

export const PAPER = {
    wellRadius: 0.626,
    wellHeight: 0.009,
    rimStart: 0.801,
    rimHeight: 0.075,
    edgeDrop: 0.012,
    pleats: 3,
    pleatDepth: 0.002,
    edgeWobble: 0.023,
    photoX: 0.496,
    photoY: 0.496,
    photoSize: 0.41,
    photoTurn: 0,
    photoColor: 0.728,
    flatten: 0.75,
    creases: 1.217,
    creaseDetail: 10,
    creaseSoften: 1,
    color: "#f6f4ef",
    roughness: 0.92,
};

// the fork and spoon turn into white plastic cutlery while the paper
// plate is out (sliders: kitchen tab -> paper plate -> plastic cutlery)
export const PLASTIC = {
    color: '#f3f2ee',
    roughness: 0.38,
    gloss: 0.35,        // a thin shiny layer, like moulded plastic
    sheen: 0.2,         // the soft milky edge glow of white plastic
};

const PHOTO_URL = 'assets/project/paperplate.jpg';
const N = 512; // texture size

// ---- the shape maths ----
const smooth = (a, b, x) => {
    const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
};
// height at distance r from the centre (no pleats): used for the mesh AND the peas
export function paperProfile(p, r) {
    if (r > 1) return 0;
    if (r < p.wellRadius) return p.wellHeight;
    if (r < p.rimStart) {
        const k = (r - p.wellRadius) / (p.rimStart - p.wellRadius);
        // a bowl-like curve: gentle at the bottom, steeper towards the rim
        return p.wellHeight + (p.rimHeight - p.wellHeight) * (k * k * (3 - 2 * k) * 0.6 + k * k * 0.4);
    }
    const k = (r - p.rimStart) / (1 - p.rimStart);
    // the rim keeps rising a little, then rolls down at the very edge
    return p.rimHeight + 0.008 * Math.sin(Math.PI * 0.5 * k) - p.edgeDrop * k ** 3;
}
// the folds: up and down around the plate, only on the wall and rim
const pleatAt = (p, r, t) => p.pleatDepth * Math.sin(p.pleats * t) * smooth(p.wellRadius, p.wellRadius + 0.08, r);

// ---- the photo -> colour + crease textures (shared by every rebuild) ----
const colorCanvas = document.createElement('canvas');
const normalCanvas = document.createElement('canvas');
colorCanvas.width = colorCanvas.height = normalCanvas.width = normalCanvas.height = N;
// paint them plain right away (white paper, flat creases): a canvas nobody has
// drawn on yet can't be sent to the GPU, so the plate would error if it showed
// before the photo finished loading
{
    const cg = colorCanvas.getContext('2d', { willReadFrequently: true });
    cg.fillStyle = '#fff'; cg.fillRect(0, 0, N, N);
    const ng = normalCanvas.getContext('2d');
    ng.fillStyle = 'rgb(128,128,255)'; ng.fillRect(0, 0, N, N);
}
const colorTex = new THREE.CanvasTexture(colorCanvas);
colorTex.colorSpace = THREE.SRGBColorSpace;
const normalTex = new THREE.CanvasTexture(normalCanvas);
for (const t of [colorTex, normalTex]) t.anisotropy = 8;

const photo = new Image();
let photoReady = false;
let reachNow = 1; // the plate's reach (the textures cover a square this big)
photo.onload = () => { photoReady = true; refreshPaperTextures(PAPER); };
photo.src = PHOTO_URL;

// blur a float image in place (3 box blurs ~ a gaussian)
function blur(src, r) {
    r = Math.round(r);
    if (r < 1) return src;
    let a = src, b = new Float32Array(src.length);
    for (let pass = 0; pass < 3; pass++) {
        for (let y = 0; y < N; y++) { // across
            let sum = 0;
            for (let x = -r; x <= r; x++) sum += a[y * N + Math.min(N - 1, Math.max(0, x))];
            for (let x = 0; x < N; x++) {
                b[y * N + x] = sum / (2 * r + 1);
                sum += a[y * N + Math.min(N - 1, x + r + 1)] - a[y * N + Math.max(0, x - r)];
            }
        }
        for (let x = 0; x < N; x++) { // down
            let sum = 0;
            for (let y = -r; y <= r; y++) sum += b[Math.min(N - 1, Math.max(0, y)) * N + x];
            for (let y = 0; y < N; y++) {
                a[y * N + x] = sum / (2 * r + 1);
                sum += b[Math.min(N - 1, y + r + 1) * N + x] - b[Math.max(0, y - r) * N + x];
            }
        }
    }
    return a;
}

export function refreshPaperTextures(p) {
    if (!photoReady) return;
    // 1. lay the photo over the plate, seen from above: the canvas covers
    //    the square from -reach to +reach (same as the plate's uv)
    const g = colorCanvas.getContext('2d', { willReadFrequently: true });
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, N, N);
    const W = photo.width, H = photo.height;
    g.translate(N / 2, N / 2);
    g.scale(N / (2 * reachNow), N / (2 * reachNow)); // now 1 unit = 1 world unit
    g.rotate((p.photoTurn * Math.PI) / 180);
    g.scale(1 / (p.photoSize * W), 1 / (p.photoSize * W)); // now 1 unit = 1 photo pixel
    g.drawImage(photo, -p.photoX * W, -p.photoY * H);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const img = g.getImageData(0, 0, N, N);
    const d = img.data;

    // 2. brightness, and its broad version (the photo's lighting)
    const lum = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) lum[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    const broad = blur(lum.slice(), p.creaseDetail);
    let mean = 0;
    for (let i = 0; i < N * N; i++) mean += broad[i];
    mean /= N * N;

    // 3. creases: only the fine detail (brightness minus the broad light),
    //    softened a touch, turned into surface slopes (a normal map)
    const fine = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) fine[i] = lum[i] - broad[i];
    const h = blur(fine, p.creaseSoften);
    const ng = normalCanvas.getContext('2d');
    const nImg = ng.createImageData(N, N);
    const nd = nImg.data;
    const K = 6; // slope scale (the "creases" slider multiplies this live)
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const L = h[y * N + Math.max(0, x - 1)], R = h[y * N + Math.min(N - 1, x + 1)];
            const U = h[Math.max(0, y - 1) * N + x], D = h[Math.min(N - 1, y + 1) * N + x];
            let nx = -(R - L) * K, ny = (D - U) * K; // (canvas rows run down, the texture's v runs up)
            const len = Math.hypot(nx, ny, 1);
            const o = (y * N + x) * 4;
            nd[o] = (0.5 + 0.5 * nx / len) * 255;
            nd[o + 1] = (0.5 + 0.5 * ny / len) * 255;
            nd[o + 2] = (0.5 + 0.5 / len) * 255;
            nd[o + 3] = 255;
        }
    }
    ng.putImageData(nImg, 0, 0);

    // 4. colour: take out the photo's lighting (flatten), then fade
    //    towards plain white (photoColor 0 = no photo colour at all)
    for (let i = 0; i < N * N; i++) {
        const lift = 1 + p.flatten * (mean / Math.max(broad[i], 0.05) - 1);
        for (let c = 0; c < 3; c++) {
            const v = Math.min(255, d[i * 4 + c] * lift);
            d[i * 4 + c] = 255 + (v - 255) * p.photoColor;
        }
    }
    g.putImageData(img, 0, 0);

    colorTex.needsUpdate = true;
    normalTex.needsUpdate = true;
}

// ---- the build: same object shape as plates.js's buildPlate ----
export function buildPaperPlate(sauce, p = PAPER) {
    const group = new THREE.Group(); // sits on the table (contact shadow)
    const tilt = new THREE.Group();  // the plate itself: the player tilts this
    group.add(tilt);

    const reach = 1 + p.edgeWobble; // furthest the edge goes
    if (reach !== reachNow) { reachNow = reach; refreshPaperTextures(p); }

    // rings from the centre out: a few across the flat well, many through
    // the wall and rim (where the shape and the pleats are)
    const rings = [0, 0.15, 0.3, 0.45];
    for (let i = 0; i <= 36; i++) rings.push(p.wellRadius + (1 - p.wellRadius) * (i / 36));
    const SEG = Math.min(720, Math.max(240, Math.round(p.pleats) * 6)); // enough to show each fold
    const ringCount = rings.length;

    const pos = [];
    const uvs = [];
    for (let j = 0; j < SEG; j++) {
        const t = (j / SEG) * Math.PI * 2;
        for (const r of rings) {
            // the pleats also wobble the edge in and out a little
            const rr = r * (1 + p.edgeWobble * 0.5 * (1 + Math.sin(p.pleats * t)) * smooth(p.wellRadius, 1, r));
            const x = Math.cos(t) * rr, z = Math.sin(t) * rr;
            pos.push(x, paperProfile(p, r) + pleatAt(p, r, t), z);
            uvs.push((x / reach + 1) / 2, (-z / reach + 1) / 2);
        }
    }
    const index = [];
    for (let j = 0; j < SEG; j++) {
        const j2 = (j + 1) % SEG; // wrap around, so there's no seam
        for (let i = 0; i < ringCount - 1; i++) {
            const a0 = j * ringCount + i, a1 = a0 + 1;
            const b0 = j2 * ringCount + i, b1 = b0 + 1;
            index.push(a0, b0, a1, a1, b0, b1); // (this order makes the top face up)
        }
    }
    const top = new THREE.BufferGeometry();
    top.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    top.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    top.setIndex(index);
    top.computeVertexNormals();
    top.computeBoundingSphere();

    // paper: one thin sheet, both sides drawn
    const paper = new THREE.MeshStandardMaterial({
        color: p.color, roughness: p.roughness, side: THREE.DoubleSide,
        map: colorTex, normalMap: normalTex, normalScale: new THREE.Vector2(p.creases, p.creases),
    });
    const body = new THREE.Mesh(top, paper);
    body.castShadow = true;
    body.receiveShadow = true;
    tilt.add(body);

    // soft contact shadow (same idea as the other plates)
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
    const contactGeo = new THREE.PlaneGeometry(reach * 2.6, reach * 2.6).rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
        color: '#2b2a22', alphaMap: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false,
    });
    const contact = new THREE.Mesh(contactGeo, contactMat);
    contact.position.y = 0.002;
    group.add(contact);

    // the see-through sauce layer, hugging the top (pleats and all)
    // the real top surface (pleats, wobbly edge), measured for the physics
    const surface2D = topHeightMap(top);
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

    // height at each distance from the centre, for the pea physics
    // (the pleats are too small to matter to a pea)
    const heights = new Float32Array(128);
    for (let i = 0; i < 128; i++) heights[i] = paperProfile(p, (i / 127) * 1.3);

    return {
        type: 'paper',
        def: { label: 'paper plate', color: p.color, roughness: p.roughness, soaks: true },
        group, tilt, body, decal,
        paper,
        heights,
        radius: reach,
        extent: { x: 1, z: 1 }, // frame the view like the other round plates
        surface2D, // peas + noodles follow the exact pleated shape
        heightAt: (r) => paperProfile(p, r),
        dispose() {
            top.dispose(); paper.dispose();
            decalGeo.dispose(); decalMat.dispose();
            contactGeo.dispose(); contactMat.dispose();
        },
    };
}
