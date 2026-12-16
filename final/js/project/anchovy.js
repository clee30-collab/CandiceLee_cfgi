// ------------------------------------------------------------------
// PROJECT ONLY: anchovies.
//
// Each anchovy is a little silver fish lying on its side on the plate,
// a bit different every time (length, width, head size, tail size), with
// three gentle bends along its body.
//
// How it's drawn (cheap): ONE mesh for every anchovy and every piece of
// one (one draw call). The mesh is a plain tube; on the GPU each copy is
// bent along its own spine (25 points the CPU works out whenever it
// moves) and shaped by the fish's profile (pointy nose, deep body, thin
// waist, forked tail). The look is one painted texture (silver back,
// bright side stripe, a flat painted face: eye, gill, mouth; a fin with
// a V cut-out) on a shiny metal material, so it catches the room light.
//
// The knife cuts the body crosswise into pieces. It can never cut the
// head: a cut that lands in the head moves to the neck, so the head
// always comes off whole. No piece can be shorter than `minCut`.
// The fork and spoon lift pieces; they slide when the plate tilts; and
// peas keep away from them (js/project/peafence.js).
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    vec2, vec3, vec4, float, int, mix, clamp, select, sin, cos, floor, pow, sqrt, min, max,
    normalize, smoothstep, uniform, varying, attribute, instancedArray, instanceIndex,
    modelViewMatrix, texture, hash,
} from 'three/tsl';
import { MAP_N, MAP_HALF } from '../peas.js';
import { dabAmount, paintCell, wipeCell, sauceLook, smoothSauce } from './foodsauce.js';
import { startFall, stepFall, tableToPlate, tiltChanged } from './tablefall.js';
import { nextOrder } from './jello.js';
import { foodTex, heightBump, lum, FOOD_TEX } from './foodtex.js';

export const ANCHOVY = {
    // the random shape (each fish picks a value in each range)
    length: [0.5, 0.65],          // nose to tail tip
    depth: [0.042, 0.052],        // half the body's depth (back to belly), as it lies on its side
    thick: [0.55, 0.7],           // how thick it is, compared to the depth
    head: [0.24, 0.28],           // how much of the length is head (was 0.19-0.24: the head photo came out squashed)
    tail: [0.84, 0.88],           // where the tail fin starts (0 = nose, 1 = tail tip)
    // the bends: three along the body
    bendMin: 8,                   // degrees
    bendMax: 26,
    bendSharp: 0.035,             // how short each bend is (small = a sharp kink)
    // look
    metal: 0.9,
    shine: 0.22,                  // roughness (lower = shinier)
    flesh: '#c99a8c',             // the inside, where it's been cut
    scales: 0.6,                  // how strong the scale pattern is (0 = none)
    scaleSize: 1,                 // bigger = bigger scales
    photoMetal: 0,                // how metal the photo skin is (0 = its own colours; 0.9 turned it dark grey: metal shows the room, not its colour)
    photoShine: 0.35,             // the photo skin's roughness (lower = sharper shine)
    gloss: 0.6,                   // a clear wet-looking coat over it: the shine (0 = none)
    face: 0.75,                   // how strongly the head photo shows over the body photo (0 = not at all)
    faceBlend: 'source-over',     // how it's blended on: source-over (normal), overlay, soft-light, multiply...
    // knife
    minCut: 0.12,                 // shortest piece a cut can leave (part of the fish's length)
    // sliding
    slide: true,
    slideOff: true,   // tilted far enough, they slide off the plate onto the table
    gravity: 1.6,
    stick: 0.24,
    friction: 0.7,
    maxSpeed: 0.3,
    rim: 0.35,
    droop: 0.4,                   // where it hangs off something (a jello's edge): how steeply it leans down (rise per length; small = stiffer)
    reach: 0.03,                  // a fork/spoon click this close to a piece still gets it
    forkSpin: 1,                  // held by the fork off-centre, it swings round behind as you move (0 = never turns, 1 = trails like a stick pulled by one end)
};

const N = MAP_N, HALF = MAP_HALF;
const CELL = (HALF * 2) / (N - 1);
const MAXP = 160;                 // pieces (all fish together)
const SP = 25;                    // spine points per piece
const RINGS = 72, AROUND = 24;    // the tube
const TABLE = 256;                // the fish's own spine, worked out once
const FS = 40, FA = 12;           // sauce on a fish: along x around (js/project/foodsauce.js)

// ---------------- the painted skin (original, drawn here) ----------------
// u = along the fish (0 nose .. 1 tail tip); v = around it: 0 the back,
// 0.25 the side facing up (the face), 0.5 the belly, 0.75 the side down.
// The head is always painted into u 0..HEAD_U (the shader squeezes or
// stretches each fish's own head to fit), the tail fin into TAIL_U..1.
const HEAD_U = 0.21, TAIL_U = 0.86;
function paintSkin() {
    const W = 1024, H = 512;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const props = document.createElement('canvas');
    props.width = W; props.height = H;
    const pg = props.getContext('2d');

    // body colour by how far round from the back
    const img = g.createImageData(W, H);
    const pim = pg.createImageData(W, H);
    const lerp = (a, b, t) => a + (b - a) * t;
    const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    const back = [58, 70, 86], blue = [120, 138, 156], silver = [205, 212, 220], stripe = [238, 242, 246], belly = [226, 226, 222];
    for (let y = 0; y < H; y++) {
        const c = Math.cos((y / H) * Math.PI * 2); // 1 at the back, -1 at the belly
        let col;
        if (c > 0.75) col = mixc(blue, back, (c - 0.75) / 0.25);
        else if (c > 0.3) col = mixc(silver, blue, (c - 0.3) / 0.45);
        else col = mixc(belly, silver, Math.max(0, (c + 1) / 1.3));
        // the bright silver band along the side (a little toward the back)
        const band = Math.exp(-(((c - 0.18) / 0.09) ** 2));
        col = mixc(col, stripe, band * 0.8);
        for (let x = 0; x < W; x++) {
            const u = x / W;
            // fine scales: faint diagonal shimmer
            const sc = 0.94 + 0.06 * Math.sin((x * 0.9 + y * 1.3)) * Math.sin((x * 0.9 - y * 1.3));
            // the back darkens toward the tail a touch
            const k = sc * (1 - 0.08 * u * Math.max(0, c));
            const i = (y * W + x) * 4;
            img.data[i] = col[0] * k; img.data[i + 1] = col[1] * k; img.data[i + 2] = col[2] * k; img.data[i + 3] = 255;
            // metal (R) + roughness (G)
            pim.data[i] = 255 * ANCHOVY.metal; pim.data[i + 1] = 255 * (ANCHOVY.shine + 0.08 * (1 - band)); pim.data[i + 2] = 0; pim.data[i + 3] = 255;
        }
    }
    g.putImageData(img, 0, 0);
    pg.putImageData(pim, 0, 0);

    const hx = HEAD_U * W, tx = TAIL_U * W;
    // draw the face on the up side (centre y = H/4) and mirrored on the down side
    for (const [cy, flip] of [[H * 0.25, 1], [H * 0.75, -1]]) {
        const Y = (dy) => cy + dy * flip; // dy < 0 = toward the back (for the up side)
        // the head: a touch darker and more see-through-looking at the snout
        const sn = g.createLinearGradient(0, 0, hx, 0);
        sn.addColorStop(0, 'rgba(70,78,90,0.55)');
        sn.addColorStop(0.5, 'rgba(160,170,180,0.15)');
        sn.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = sn;
        g.fillRect(0, cy - H * 0.25, hx, H * 0.5);
        // gill: a soft pink flush and the curved edge of the gill cover
        const gl = g.createRadialGradient(hx * 0.82, Y(10), 4, hx * 0.82, Y(10), 70);
        gl.addColorStop(0, 'rgba(214,140,140,0.45)');
        gl.addColorStop(1, 'rgba(214,140,140,0)');
        g.fillStyle = gl;
        g.fillRect(hx * 0.4, cy - 110, hx * 0.8, 220);
        g.strokeStyle = 'rgba(60,64,72,0.55)';
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(hx * 0.86, Y(-95));
        g.quadraticCurveTo(hx * 1.02, Y(5), hx * 0.8, Y(100));
        g.stroke();
        // the long jaw, from the snout back under the eye
        g.strokeStyle = 'rgba(55,60,68,0.6)';
        g.lineWidth = 2.5;
        g.beginPath();
        g.moveTo(4, Y(28));
        g.quadraticCurveTo(hx * 0.4, Y(52), hx * 0.66, Y(58));
        g.stroke();
        // the eye: big, like a real anchovy's: a silver ring with a dark
        // outline, a large dark pupil, a small highlight (flat, not deep).
        // (drawn taller than wide: the texture is squeezed round the head)
        const ex = hx * 0.36, ey = Y(-4), rx = 36, ry = 48;
        const ring = g.createRadialGradient(ex, ey, 8, ex, ey, ry);
        ring.addColorStop(0, '#8c949e');
        ring.addColorStop(0.6, '#e8ecef');
        ring.addColorStop(1, '#b4bcc5');
        g.fillStyle = ring;
        g.beginPath(); g.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(40,44,52,0.85)'; g.lineWidth = 4;
        g.stroke();
        g.fillStyle = '#0d0f12';
        g.beginPath(); g.ellipse(ex + 2, ey, rx * 0.6, ry * 0.6, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.beginPath(); g.ellipse(ex - 6, ey - 10 * flip, 5, 7, 0, 0, Math.PI * 2); g.fill();
        // the eye isn't metal: ring half-metal, pupil not at all, a bit rougher
        pg.fillStyle = 'rgb(120,90,0)';
        pg.beginPath(); pg.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2); pg.fill();
        pg.fillStyle = 'rgb(20,50,0)';
        pg.beginPath(); pg.ellipse(ex + 2, ey, rx * 0.6, ry * 0.6, 0, 0, Math.PI * 2); pg.fill();
    }

    // the tail fin: grey, see-through-looking, with rays; a V cut out of
    // its middle (alpha 0 there) so it forks
    const fin = g.createLinearGradient(tx, 0, W, 0);
    fin.addColorStop(0, 'rgba(120,132,146,0.0)');
    fin.addColorStop(0.25, 'rgba(120,132,146,0.85)');
    fin.addColorStop(1, 'rgba(95,106,120,0.95)');
    g.fillStyle = fin;
    g.fillRect(tx, 0, W - tx, H);
    g.strokeStyle = 'rgba(60,66,78,0.35)';
    g.lineWidth = 1.5;
    for (const cy of [H * 0.25, H * 0.75]) {
        for (let k = -6; k <= 6; k++) {
            g.beginPath(); g.moveTo(tx + 20, cy + k * 6); g.lineTo(W, cy + k * 20); g.stroke();
        }
    }
    pg.fillStyle = 'rgb(110,90,0)';
    pg.fillRect(tx + 10, 0, W - tx, H);
    // the fork: clear a V in the middle of each side
    g.globalCompositeOperation = 'destination-out';
    for (const cy of [H * 0.25, H * 0.75]) {
        g.beginPath();
        g.moveTo(W + 2, cy - H * 0.2);
        g.lineTo(lerp(tx, W, 0.45), cy);
        g.lineTo(W + 2, cy + H * 0.2);
        g.closePath();
        g.fill();
    }
    g.globalCompositeOperation = 'source-over';

    const skin = new THREE.CanvasTexture(cv);
    const scales = paintScales();
    skin.colorSpace = THREE.SRGBColorSpace;
    skin.wrapT = THREE.RepeatWrapping;
    skin.anisotropy = 4;
    const pr = new THREE.CanvasTexture(props);
    pr.wrapT = THREE.RepeatWrapping;
    return { skin, props: pr, scales };
}

// ---- the fish's photo skin, made once (CPU), read once per pixel (GPU) ----
// Your anchovy body photo (assets/project/textures/anchovy.webp) with your
// head photo (anchovyhead.png) blended onto its front, drawn into one
// picture when the page loads. The fish shader then reads just this one
// picture: no separate head and body photos to mix per pixel.
//   x: along the whole fish, nose (0) to the tail fin's tip (1); the tail
//      fin (TAIL_U..1) is your tail photo (anchovytail.jpg), the whole of
//      it fitted to the fin, fading in from the body
//   y: the back (top) down the side to the belly (bottom), the same both sides
// FACE_VARIANTS strips stacked top to bottom, each a different square of
// the body photo, so the fish don't all look alike.
// The head photo is a side view, nose on the left, on white: each column is
// cut out from the white and stretched from the back edge to the belly
// edge, and laid on so that seen from above it's spread evenly (not
// bulging round the eye). It fades out over the neck. Its strength and blend
// mode are the "face" sliders (changing them redraws this picture once).
const FACE_VARIANTS = 4, SKIN_W = 2048, SKIN_H = 256;
const NECK = 0.84; // where the head photo's head ends (its right edge has white gaps)
export const FACE_BLENDS = ['source-over', 'overlay', 'soft-light', 'hard-light', 'multiply', 'screen', 'luminosity', 'color'];
function loadImg(src) {
    return new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
}
// the head photo, cut out and straightened (back to belly), as pixels
function straightHead(img) {
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, W, H).data;
    // background: near-white and grey (the fish's silver highlights are
    // inside its outline, found from the edges in, so they stay)
    const bg = (x, y) => {
        const i = (y * W + x) * 4, r = d[i], gg = d[i + 1], b = d[i + 2];
        return d[i + 3] < 40 || (Math.min(r, gg, b) > 232 && Math.max(r, gg, b) - Math.min(r, gg, b) < 20);
    };
    const top = new Float32Array(W).fill(-1), bot = new Float32Array(W).fill(-1);
    let nose = -1;
    for (let x = 0; x < W; x++) {
        let a = -1, b = -1;
        for (let y = 0; y < H - 2; y++) if (!bg(x, y) && !bg(x, y + 1) && !bg(x, y + 2)) { a = y; break; }
        for (let y = H - 1; y >= 2; y--) if (!bg(x, y) && !bg(x, y - 1) && !bg(x, y - 2)) { b = y; break; }
        if (a >= 0 && b - a > 6) { top[x] = a; bot[x] = b; if (nose < 0) nose = x; }
    }
    if (nose < 0) return null;
    const neck = Math.floor(W * NECK);
    for (let x = nose + 1; x <= neck; x++) if (top[x] < 0) { top[x] = top[x - 1]; bot[x] = bot[x - 1]; }
    // (smoothed outline: no wobbly edge)
    const sm = (arr) => {
        const o = arr.slice();
        for (let x = nose; x <= neck; x++) {
            let s = 0, n = 0;
            for (let k = -5; k <= 5; k++) { const j = x + k; if (j >= nose && j <= neck) { s += arr[j]; n++; } }
            o[x] = s / n;
        }
        return o;
    };
    const T = sm(top), B = sm(bot);
    // sample at (fx 0 nose .. 1 neck, fy 0 back .. 1 belly), 2 px in from the edges (no white fringe)
    return (fx, fy) => {
        const sx = Math.min(neck, Math.round(nose + fx * (neck - nose)));
        const a = T[sx] + 2, b = B[sx] - 2;
        const sy = Math.min(H - 1, Math.max(0, Math.round(a + fy * (b - a))));
        const i = (sy * W + sx) * 4;
        return [d[i], d[i + 1], d[i + 2]];
    };
}
function fishSkin() {
    const cv = document.createElement('canvas');
    cv.width = SKIN_W; cv.height = SKIN_H * FACE_VARIANTS;
    const g = cv.getContext('2d');
    g.fillStyle = '#9aa3ad'; g.fillRect(0, 0, cv.width, cv.height); // (until the photos arrive)
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 4;
    let body = null, head = null, tail = null, fin = null, drawnKey = '';
    const draw = () => {
        if (!body || !head) return;
        const key = `${ANCHOVY.face}-${ANCHOVY.faceBlend}-${FOOD_TEX.anchovy.zoom}-${tail ? 1 : 0}`;
        if (key === drawnKey) return;
        drawnKey = key;
        const hw = Math.round(HEAD_U * SKIN_W);                 // where the head ends
        const bw = Math.round(TAIL_U * SKIN_W);                 // where the tail fin starts
        // the tail fin: the whole tail photo fitted to the fin, its left edge
        // fading in over the end of the body (no line where they meet)
        if (tail && !fin) {
            fin = document.createElement('canvas');
            fin.width = SKIN_W; fin.height = SKIN_H;
            const fg = fin.getContext('2d');
            const fade = Math.round(SKIN_W * 0.03);
            fg.drawImage(tail, bw - fade, 0, SKIN_W - bw + fade, SKIN_H);
            fg.globalCompositeOperation = 'destination-in';
            const ramp = fg.createLinearGradient(bw - fade, 0, bw + fade * 0.3, 0);
            ramp.addColorStop(0, 'rgba(0,0,0,0)');
            ramp.addColorStop(1, 'rgba(0,0,0,1)');
            fg.fillStyle = ramp;
            fg.fillRect(0, 0, SKIN_W, SKIN_H);
        }
        // the head, as its own layer (see-through past the neck)
        const fadeA = Math.round(hw * 0.72), fadeB = Math.round(hw * 1.08);
        const layer = document.createElement('canvas');
        layer.width = SKIN_W; layer.height = SKIN_H;
        const lg = layer.getContext('2d');
        const im = lg.createImageData(SKIN_W, SKIN_H), o = im.data;
        for (let x = 0; x < fadeB; x++) {
            const fx = Math.min(1, x / hw);
            const al = x < fadeA ? 1 : 1 - (x - fadeA) / (fadeB - fadeA);
            const fa = al * al * (3 - 2 * al);
            for (let y = 0; y < SKIN_H; y++) {
                const fy = (1 - Math.cos((Math.PI * y) / (SKIN_H - 1))) / 2; // (spread evenly seen from above)
                const [r, gg, b] = head(fx, fy);
                const j = (y * SKIN_W + x) * 4;
                o[j] = r; o[j + 1] = gg; o[j + 2] = b; o[j + 3] = 255 * fa;
            }
        }
        lg.putImageData(im, 0, 0);
        // each strip: a square of the body photo along the whole fish, then the head over it
        const side = body.naturalHeight * Math.min(1, FOOD_TEX.anchovy.zoom ?? 1);
        for (let k = 0; k < FACE_VARIANTS; k++) {
            const sx = ((k + 0.5) / FACE_VARIANTS) * (body.naturalWidth - side);
            const sy = (body.naturalHeight - side) / 2;
            g.globalCompositeOperation = 'source-over';
            g.globalAlpha = 1;
            g.drawImage(body, sx, sy, side, side, 0, k * SKIN_H, bw, SKIN_H);
            if (fin) g.drawImage(fin, 0, k * SKIN_H);
            g.globalCompositeOperation = ANCHOVY.faceBlend;
            g.globalAlpha = ANCHOVY.face;
            g.drawImage(layer, 0, k * SKIN_H);
        }
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = 1;
        t.needsUpdate = true;
    };
    Promise.all([loadImg('assets/project/textures/anchovy.webp'), loadImg('assets/project/textures/anchovyhead.png'), loadImg('assets/project/textures/anchovytail.jpg')]).then(([b, h, tl]) => {
        body = b;
        tail = tl;
        head = h && straightHead(h);
        draw();
    });
    return { tex: t, draw };
}

// a tiling picture of overlapping fish scales (white = the scale's middle,
// dark = its edge). Original, drawn here; swap for your own image if you like.
function paintScales() {
    const S = 256, cols = 8, rows = 16;
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d');
    g.fillStyle = '#7a7a7a';
    g.fillRect(0, 0, S, S);
    const w = S / cols, h = S / rows;
    // each scale: a rounded edge facing the tail (+x). Drawn from the tail
    // end toward the head, so each one overlaps the one behind it and only
    // its curved back edge shows
    for (let c = cols; c >= -1; c--) {
        for (let r = -1; r <= rows; r++) {
            const x = c * w + (r % 2 ? w / 2 : 0), y = r * h + h / 2;
            for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
                const cx = x + ox, cy = y + oy;
                const grd = g.createRadialGradient(cx - w * 0.2, cy, 1, cx, cy, w * 0.8);
                grd.addColorStop(0, '#ffffff');
                grd.addColorStop(0.7, '#d0d0d0');
                grd.addColorStop(1, '#6a6a6a');
                g.fillStyle = grd;
                g.beginPath();
                g.ellipse(cx, cy, w * 0.8, h * 1.1, 0, 0, Math.PI * 2);
                g.fill();
                g.strokeStyle = 'rgba(40,40,40,0.6)';
                g.lineWidth = 1.5;
                g.beginPath();
                g.ellipse(cx, cy, w * 0.8, h * 1.1, 0, -Math.PI / 2, Math.PI / 2);
                g.stroke();
            }
        }
    }
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
}

// ---------------- the tube every piece is drawn with ----------------
// position.x = t (0..1 along the piece), .y = how far round (0..1),
// .z = 0 for the skin, -1 / -2 for the rim / middle of the end caps
function tubeGeometry() {
    const pos = [], idx = [];
    const ring = (t, kind) => { const s = pos.length / 3; for (let a = 0; a <= AROUND; a++) pos.push(t, a / AROUND, kind); return s; };
    let prev = null;
    for (let r = 0; r <= RINGS; r++) {
        const s = ring(r / RINGS, 0);
        if (prev !== null) for (let a = 0; a < AROUND; a++) {
            const p0 = prev + a, p1 = prev + a + 1, q0 = s + a, q1 = s + a + 1;
            idx.push(p0, q0, p1, p1, q0, q1);
        }
        prev = s;
    }
    for (const t of [0, 1]) {
        const rim = ring(t, -1);
        const c = pos.length / 3;
        pos.push(t, 0, -2);
        for (let a = 0; a < AROUND; a++) idx.push(c, rim + a, rim + a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);
    return geo;
}

// ---------------- the fish's shape along its length (same on CPU + GPU) ----------------
// depth (back to belly) and thickness, as a part of the fish's biggest
// size, at s (0 nose .. 1 tail tip), for head size hf and fin start ts
function depthAt(s, hf, ts) {
    if (s < hf) return 0.36 + 0.64 * Math.pow(Math.sin(Math.min(s / hf, 1) * Math.PI / 2), 0.6);
    if (s < ts) return 1 - 0.78 * smooth(0.5, ts, s);
    return 0.22 + 0.9 * smooth(ts, 1, s);
}
function smooth(a, b, x) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

export class Anchovies {
    constructor(game, guard, rice) {
        this.game = game;
        this.guard = guard;
        this.rice = rice;
        this.pieces = [];
        this.dirty = false;
        this.moving = false;
        this.fence = null;

        this.spine = instancedArray(MAXP * SP, 'vec4');  // x, y, z, heading
        this.info = instancedArray(MAXP, 'vec4');        // s0, s1, caps (1 start, 2 end), -
        this.shape = instancedArray(MAXP, 'vec4');       // depth, thickness, head, fin start
        this.sauce = instancedArray(MAXP * FS * FA, 'vec4'); // sauce on each piece's fish
        const tex = this.tex = paintSkin();
        this.photoSkin = fishSkin();
        this.u = {
            flesh: uniform(new THREE.Color(ANCHOVY.flesh)),
            scales: uniform(ANCHOVY.scales),
            scaleSize: uniform(ANCHOVY.scaleSize),
            photoMetal: uniform(ANCHOVY.photoMetal),
            photoShine: uniform(ANCHOVY.photoShine),
            gloss: uniform(ANCHOVY.gloss),
        };

        const raw = attribute('position', 'vec3');
        const t = raw.x, around = raw.y, kind = raw.z;
        const I = this.info.element(instanceIndex), S = this.shape.element(instanceIndex);
        const base = instanceIndex.mul(SP);
        const f = t.mul(SP - 1);
        const i0 = clamp(int(floor(f)), int(0), int(SP - 2));
        const fr = f.sub(float(i0));
        const A = this.spine.element(base.add(i0)), B = this.spine.element(base.add(i0).add(1));
        const C = mix(A, B, fr);
        const s = mix(I.x, I.y, t);
        const hf = S.z, ts = S.w;
        // the profile (as depthAt above)
        const head = float(0.36).add(float(0.64).mul(pow(sin(clamp(s.div(hf), 0, 1).mul(Math.PI / 2)), 0.6)));
        const body = float(1).sub(float(0.78).mul(smoothstep(0.5, ts, s)));
        const finD = float(0.22).add(float(0.9).mul(smoothstep(ts, 1, s)));
        const prof = select(s.lessThan(hf), head, select(s.lessThan(ts), body, finD));
        const thickProf = select(s.lessThan(ts), prof.mul(0.95), mix(float(0.22), float(0.05), smoothstep(ts, ts.add(0.04), s)));
        const D = S.x.mul(prof), T = S.y.mul(thickProf);
        const th = around.mul(Math.PI * 2);
        const ct = cos(th), st = sin(th);
        const dir = vec3(cos(C.w), 0, sin(C.w));
        const side = vec3(sin(C.w).negate(), 0, cos(C.w));
        const up = vec3(0, 1, 0);
        // the end caps: only where the piece was cut (a whole nose or tail has none)
        const caps = I.z;
        const isStart = t.lessThan(0.5);
        const want = select(isStart, caps.mod(2), floor(caps.div(2)));
        const isCap = kind.lessThan(-0.5);
        const rimR = select(kind.lessThan(-1.5), float(0), float(1)).mul(select(isCap, want, float(1)));
        const offset = side.mul(D.mul(ct)).add(up.mul(T.mul(st))).mul(rimR);
        const position = C.xyz.add(offset);
        const nSkin = normalize(side.mul(ct.mul(T)).add(up.mul(st.mul(D))));
        const nCap = select(isStart, dir.negate(), dir);
        const n = select(isCap, nCap, nSkin);
        const nView = normalize(modelViewMatrix.mul(vec4(varying(n, 'vFishN'), 0)).xyz);
        // texture: each fish's head squeezed into the painted head, its fin into the painted fin
        const uTex = select(s.lessThan(hf), s.div(hf).mul(HEAD_U),
            select(s.lessThan(ts), mix(float(HEAD_U), float(TAIL_U), s.sub(hf).div(ts.sub(hf))), mix(float(TAIL_U), float(1), s.sub(ts).div(float(1).sub(ts)))));
        const uv = vec2(varying(uTex, 'vFishU'), varying(around, 'vFishV'));
        const capV = varying(select(isCap, float(1), float(0)), 'vFishCap');
        const skin = texture(tex.skin, uv), pr = texture(tex.props, uv);
        const cap = capV.greaterThan(0.5);
        // fish scales: a flat tiling picture on the body (not the head or
        // fin), using the same texture layout, under the metal finish
        const scaleUV = vec2(uv.x.mul(4.5), uv.y.mul(1.25)).div(this.u.scaleSize); // (about 36 scales along, 20 around)
        const sc = texture(tex.scales, scaleUV).r;
        const onBody = smoothstep(HEAD_U, HEAD_U + 0.03, uv.x).mul(float(1).sub(smoothstep(TAIL_U - 0.04, TAIL_U, uv.x)));
        const scaleK = this.u.scales.mul(onBody);
        const skinCol0 = skin.rgb.mul(mix(float(1), sc.mul(0.9).add(0.3), scaleK));
        // the photo skin (see fishSkin): body photo + head photo, blended
        // once when the page loads; ONE read here. Each fish picks one of its
        // strips. Along: nose to where the tail fin starts; around: from the
        // back down each side to the belly
        const ft = foodTex('anchovy');
        const strip = varying(floor(hash(float(instanceIndex).add(3.1)).mul(FACE_VARIANTS)), 'vFishStrip');
        const onPhoto = ft.u.amount; // (the whole fish now, tail fin included)
        const skinUV = vec2(clamp(uv.x, 0, 1), strip.add(clamp(min(uv.y, float(1).sub(uv.y)).mul(2), 0.01, 0.99)).div(FACE_VARIANTS));
        const photoCol = texture(this.photoSkin.tex, skinUV).rgb;
        const skinCol = mix(skinCol0, photoCol, onPhoto);
        const onHead = float(1).sub(smoothstep(HEAD_U - 0.05, HEAD_U + 0.01, uv.x));
        // sauce painted on it (rgb, how much): not shiny metal where it's on
        // (blended per pixel between its cells, so its edge is a smooth line)
        const fBase = varying(float(instanceIndex.mul(FS * FA)), 'vFishSB');
        const fPos = varying(vec2(clamp(s, 0, 1).mul(FS - 1), around.mul(FA)), 'vFishSP');
        const sv = smoothSauce((i, j) => this.sauce.element(int(fBase.round()).add(i.mul(FA)).add(j)), fPos.x, fPos.y, FS, FA, true);
        sv.at = vec2(fPos.x.mul(57 / (FS - 1)), fPos.y.mul(18 / FA)); // (pesto bits: ~0.01 cells, 18 around)

        const mat = new THREE.MeshPhysicalNodeMaterial();
        mat.positionNode = position;
        // (bumps from the same picture's light and dark: no extra read)
        mat.normalNode = heightBump(lum(photoCol).mul(ft.u.bump).mul(onPhoto).mul(0.0015).mul(onBody), nView);
        // (the photo skin: its own colours, not metal, with a shine;
        // the painted skin, only where there's no photo, keeps its metal)
        const rough0 = mix(pr.g.add(float(1).sub(sc).mul(0.35).mul(scaleK).mul(float(1).sub(onPhoto))), this.u.photoShine, onPhoto);
        const sl = sauceLook(select(cap, vec3(this.u.flesh), skinCol), select(cap, float(0.65), rough0), sv);
        mat.colorNode = sl.color;
        mat.metalnessNode = select(cap, float(0), mix(pr.r, this.u.photoMetal, onPhoto)).mul(float(1).sub(sl.amount)); // (sauce isn't metal)
        // the shine: a clear coat over the photo (not the cut face or sauce)
        mat.clearcoatNode = select(cap, float(0), this.u.gloss.mul(onPhoto)).mul(float(1).sub(sl.amount));
        mat.clearcoatRoughnessNode = float(0.3); // (0.12 mirrored the studio's ring lights as blown-out white streaks)
        // the scale edges are a touch rougher, so they catch the light differently
        mat.roughnessNode = sl.roughness;
        mat.opacityNode = select(cap, float(1), skin.a);
        mat.alphaTest = 0.5;
        mat.side = THREE.DoubleSide;
        // black: this colour also tints the shadow (white would let light
        // through, and punch light holes in the plate's shadow)
        mat.castShadowNode = vec4(0, 0, 0, select(cap.or(skin.a.greaterThan(0.5)), float(1), float(0)));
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
        this.photoSkin.draw(); // (only redraws if the face sliders changed)
        this.u.flesh.value.set(ANCHOVY.flesh);
        this.u.scales.value = ANCHOVY.scales;
        this.u.scaleSize.value = ANCHOVY.scaleSize;
        this.u.photoMetal.value = ANCHOVY.photoMetal;
        this.u.photoShine.value = ANCHOVY.photoShine;
        this.u.gloss.value = ANCHOVY.gloss;
    }

    reset(plate = this.game.plate) {
        this.pieces.length = 0;
        this.noodleFloor?.clear();
        this.mesh.count = 0;
        this.mesh.removeFromParent();
        if (plate?.tilt) plate.tilt.add(this.mesh);
        this.fence?.setSource('anchovy', null);
    }

    // ---- frames: world <-> the plate's (tilted) frame ----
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

    // ---- a new fish ----
    newFish() {
        const r = (a) => a[0] + Math.random() * (a[1] - a[0]);
        const fish = {
            L: r(ANCHOVY.length), D: r(ANCHOVY.depth), hf: r(ANCHOVY.head), ts: r(ANCHOVY.tail),
        };
        fish.T = fish.D * r(ANCHOVY.thick);
        // three bends, spread along the body (behind the head, before the fin)
        const span = fish.ts - fish.hf;
        const joints = [0.2, 0.5, 0.8].map((k) => fish.hf + span * (k + (Math.random() - 0.5) * 0.12));
        const bends = joints.map(() => (Math.random() < 0.5 ? -1 : 1) * r([ANCHOVY.bendMin, ANCHOVY.bendMax]) * Math.PI / 180);
        // walk along the spine: heading turns at each bend
        const tab = new Float32Array((TABLE + 1) * 3);
        let x = 0, z = 0;
        const w = ANCHOVY.bendSharp;
        for (let i = 0; i <= TABLE; i++) {
            const s = i / TABLE;
            let a = 0;
            for (let j = 0; j < 3; j++) a += bends[j] * smooth(joints[j] - w, joints[j] + w, s);
            if (i > 0) { x += Math.cos(a) * fish.L / TABLE; z += Math.sin(a) * fish.L / TABLE; }
            tab.set([x, z, a], i * 3);
        }
        fish.tab = tab;
        return fish;
    }

    // the fish's own spine at s: [x, z, heading]
    fishAt(fish, s) {
        const f = Math.max(0, Math.min(1, s)) * TABLE, i = Math.min(TABLE - 1, Math.floor(f)), k = f - i, t = fish.tab;
        return [t[i * 3] + (t[i * 3 + 3] - t[i * 3]) * k, t[i * 3 + 1] + (t[i * 3 + 4] - t[i * 3 + 1]) * k, t[i * 3 + 2] + (t[i * 3 + 5] - t[i * 3 + 2]) * k];
    }

    // a piece's point at s, in the plate's frame (optionally as if at x, z)
    pointAt(p, s, x = p.x, z = p.z) {
        const [fx, fz, fa] = this.fishAt(p.fish, s);
        const dx = fx - p.mid[0], dz = fz - p.mid[1];
        const c = Math.cos(p.rot), sn = Math.sin(p.rot);
        return [dx * c - dz * sn + x, dx * sn + dz * c + z, fa + p.rot];
    }

    // how deep (half, back to belly) the fish is at s, in plate units
    halfDepth(fish, s) { return fish.D * depthAt(s, fish.hf, fish.ts); }

    newPiece(fish, s0, s1, x, z, rot) {
        if (this.pieces.length >= MAXP) return null;
        const [mx, mz] = this.fishAt(fish, (s0 + s1) / 2);
        const p = { fish, s0, s1, x, z, rot, mid: [mx, mz], vx: 0, vz: 0, held: false, y: 0 };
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

    // a click on the plate with anchovy in hand: a new fish there
    place(worldPoint) {
        const L = this.toLocal(worldPoint);
        const p = this.newPiece(this.newFish(), 0, 1, L.x, L.z, Math.random() * Math.PI * 2);
        if (p) { p.order = nextOrder(); this.fitOnPlate(p); this.upload(); }
        return p;
    }

    // is every part of the piece (its full width too) on the plate?
    fits(p, x = p.x, z = p.z) {
        for (let i = 0; i <= 12; i++) {
            const s = p.s0 + (p.s1 - p.s0) * i / 12;
            const [px, pz, a] = this.pointAt(p, s, x, z);
            const r = this.halfDepth(p.fish, s), sx = -Math.sin(a) * r, sz = Math.cos(a) * r;
            if (!this.onPlate(px, pz) || !this.onPlate(px + sx, pz + sz) || !this.onPlate(px - sx, pz - sz)) return false;
        }
        return true;
    }

    // put down partly off the plate: slide it in (toward the middle) until
    // all of it is on the plate, so nothing hangs over the rim
    fitOnPlate(p) {
        for (let k = 0; k < 200 && !this.fits(p); k++) {
            const d = Math.hypot(p.x, p.z) || 1;
            p.x -= p.x / d * 0.01; p.z -= p.z / d * 0.01;
        }
    }

    // ---- the knife ----
    // where the stroke a->b crosses a piece's spine: cut there, crosswise.
    // In the head: cut at the neck instead. Never leave a piece shorter
    // than minCut (then there's no cut at all).
    cut(a, b) {
        const A = this.toLocal(a), B = this.toLocal(b);
        let any = false;
        for (const p of [...this.pieces]) {
            if (p.held || p.onTable) continue;
            const s = this.crossing(p, A.x, A.z, B.x, B.z);
            if (s === null) continue;
            let at = s;
            const hf = p.fish.hf;
            if (at < hf) at = hf;                         // the head stays whole
            const m = ANCHOVY.minCut;
            if (at - p.s0 < m * 0.999 || p.s1 - at < m * 0.999) continue;
            if (Math.abs(at - p.s0) < 1e-4 || Math.abs(p.s1 - at) < 1e-4) continue;
            if (this.pieces.length >= MAXP) break;
            // the two parts move a little apart, along the fish
            const [ax, az] = this.pointAt(p, (p.s0 + at) / 2), [bx, bz] = this.pointAt(p, (at + p.s1) / 2);
            const [cx, cz, ca] = this.pointAt(p, at);
            const gx = Math.cos(ca) * 0.012, gz = Math.sin(ca) * 0.012;
            const fish = p.fish, rot = p.rot, s0 = p.s0, s1 = p.s1;
            this.removePiece(p);
            const q1 = this.newPiece(fish, s0, at, 0, 0, rot);
            const q2 = this.newPiece(fish, at, s1, 0, 0, rot);
            if (q1) q1.order = p.order;
            if (q2) q2.order = p.order;
            // place each so its points stay where they were (minus the gap)
            for (const [q, sx, sz, sgn] of [[q1, ax, az, -1], [q2, bx, bz, 1]]) {
                if (!q) continue;
                const [px, pz] = this.pointAt(q, (q.s0 + q.s1) / 2, 0, 0);
                q.x = sx - px + gx * sgn; q.z = sz - pz + gz * sgn;
            }
            void cx; void cz;
            any = true;
        }
        if (any) this.upload();
    }
    endCut() {}

    // where (as s) the segment crosses the piece's spine, or null
    crossing(p, ax, az, bx, bz) {
        const n = 24;
        let prev = this.pointAt(p, p.s0);
        for (let i = 1; i <= n; i++) {
            const s = p.s0 + (p.s1 - p.s0) * i / n;
            const cur = this.pointAt(p, s);
            const k = segHit(ax, az, bx, bz, prev[0], prev[1], cur[0], cur[1]);
            if (k !== null) return p.s0 + (p.s1 - p.s0) * (i - 1 + k) / n;
            prev = cur;
        }
        return null;
    }

    // ---- fork / spoon ----
    // the piece under (or right next to) a click
    // pieces on the table: where they are now, in the plate's frame (so
    // the fork/spoon can find them and pick them back up)
    syncTable() {
        for (const p of this.pieces) {
            if (!p.onTable || p.escape) continue;
            const L = tableToPlate(this.guard, p.tx + p.midOff[0], 0, p.tz + p.midOff[1]);
            p.x = L.x; p.z = L.z;
        }
    }
    findPiece(worldPoint) {
        const L = this.toLocal(worldPoint);
        this.syncTable();
        let best = null, bestD = Infinity;
        for (const p of this.pieces) {
            if (p.held || p.escape) continue;
            for (let i = 0; i <= 12; i++) {
                const s = p.s0 + (p.s1 - p.s0) * i / 12;
                const [x, z] = this.pointAt(p, s);
                const d = Math.hypot(x - L.x, z - L.z) - this.halfDepth(p.fish, s) - ANCHOVY.reach;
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
        // where along the fish the fork went in (it stays on the fork there)
        const L = this.toLocal(worldPoint);
        let best = Infinity;
        for (let i = 0; i <= 32; i++) {
            const s = p.s0 + (p.s1 - p.s0) * i / 32, [x, z] = this.pointAt(p, s);
            const d = Math.hypot(x - L.x, z - L.z);
            if (d < best) { best = d; p.gs = s; }
        }
        return p;
    }
    // in the fork: the spot it was picked up by stays on the fork. Moving
    // pulls it by that spot, so the rest swings round behind (like a stick
    // pulled by one end): off-centre = it spins, from the middle = it doesn't
    hold(p, worldPoint) {
        const L = this.toLocal(worldPoint);
        const gs = p.gs ?? (p.s0 + p.s1) / 2;
        const [gx, gz] = this.pointAt(p, gs), [mx, mz] = this.pointAt(p, (p.s0 + p.s1) / 2);
        const lx = mx - gx, lz = mz - gz; // fork -> middle
        const vx = mx - L.x, vz = mz - L.z; // the middle, seen from where the fork is now
        if (Math.hypot(lx, lz) > 1e-5 && Math.hypot(vx, vz) > 1e-5) {
            let turn = Math.atan2(vz, vx) - Math.atan2(lz, lx);
            p.rot += Math.atan2(Math.sin(turn), Math.cos(turn)) * ANCHOVY.forkSpin;
        }
        const [nx, nz] = this.pointAt(p, gs);
        p.x += L.x - nx; p.z += L.z - nz;  // the picked-up spot is on the fork
        p.heldY = L.y - p.fish.T;
        this.dirty = true;
    }
    drop(p, worldPoint = null) {
        p.held = false;
        p.order = nextOrder(); // (put down again: on top of whatever's there now)
        if (worldPoint) {
            const L = this.toLocal(worldPoint);
            if (this.onPlate(L.x, L.z)) { p.x = L.x; p.z = L.z; }
            else {
                // put down off the plate: it drops onto the table there
                // (nudged out just clear of the rim if it would hang over it)
                const [cx, cz] = this.pointAt(p, (p.s0 + p.s1) / 2);
                p.midOff = [p.x - cx, p.z - cz];
                startFall(this.game, p, { x: cx, y: (p.heldY ?? L.y) + p.fish.T, z: cz },
                    (p.s1 - p.s0) * p.fish.L / 2, (x, z) => this.onPlate(x, z), this.pieces.filter((q) => q.onTable));
                this.moving = true;
                this.dirty = true;
                return;
            }
        }
        this.fitOnPlate(p);
        this.dirty = true;
    }

    // ---- sauce ----
    // sauce painted at plate-frame (x, z), radius r, colour c: onto the
    // upper side of every fish under it (wipe: the napkin takes it off)
    sauceAt(x, z, r, c, wipe = false, pesto = 0) {
        for (const p of this.pieces) {
            if (p.held || p.onTable) continue;
            const f = p.fish;
            if (wipe && !f.sauce) continue;
            let changed = false;
            const i0 = Math.max(0, Math.ceil(p.s0 * (FS - 1) - 0.5)), i1 = Math.min(FS - 1, Math.floor(p.s1 * (FS - 1) + 0.5));
            for (let i = i0; i <= i1; i++) {
                const sAt = Math.max(p.s0, Math.min(p.s1, i / (FS - 1)));
                const [px, pz, a] = this.pointAt(p, sAt), D = this.halfDepth(f, sAt);
                if (Math.hypot(px - x, pz - z) > r + D) continue;
                const sx = -Math.sin(a), sz = Math.cos(a);
                for (let j = 0; j < FA; j++) {
                    const th = j / FA * Math.PI * 2;
                    if (Math.sin(th) < -0.2) continue; // (only the side facing up)
                    const amt = dabAmount(Math.hypot(px + sx * D * Math.cos(th) - x, pz + sz * D * Math.cos(th) - z), r);
                    if (amt <= 0) continue;
                    if (wipe) wipeCell(f.sauce, i * FA + j, amt);
                    else { f.sauce ??= new Float32Array(FS * FA * 4); paintCell(f.sauce, i * FA + j, c, amt, pesto); }
                    changed = true;
                }
            }
            if (changed) { f.sauceVer = (f.sauceVer ?? 0) + 1; this.dirty = true; }
        }
    }

    // ---- every frame: sliding ----
    step(dt) {
        dt = Math.min(dt, 1 / 30);
        if (!this.pieces.length) { this.moving = false; return; }
        const slope = this.game.peas.u.tiltSlope.value;
        let moving = false;
        // on the table: finish the hop off the plate; redraw if the plate tilts
        const onTable = this.pieces.filter((p) => p.onTable);
        for (const p of onTable) if (stepFall(p, dt)) { moving = true; this.dirty = true; }
        if (onTable.length && tiltChanged(this, this.guard)) this.dirty = true;
        // the jellos under it moved or jiggled: redraw at their new height
        const jv = this.jellos?.heightVer;
        if (jv !== this.jelloVer) { this.jelloVer = jv; if (this.pieces.length) this.dirty = true; }
        for (const p of this.pieces) {
            if (p.held || p.onTable) continue;
            if (!ANCHOVY.slide) { p.vx = p.vz = 0; continue; }
            const [mx, mz] = this.pointAt(p, (p.s0 + p.s1) / 2);
            const d = 0.04, r = ANCHOVY.rim;
            const o = p.order;
            const gx = slope.x + r * (this.floorAt(mx + d, mz, o) - this.floorAt(mx - d, mz, o)) / (2 * d);
            const gz = slope.y + r * (this.floorAt(mx, mz + d, o) - this.floorAt(mx, mz - d, o)) / (2 * d);
            if (Math.hypot(p.vx, p.vz) < 1e-3 && Math.hypot(gx, gz) < ANCHOVY.stick) { p.vx = p.vz = 0; continue; }
            p.vx -= gx * ANCHOVY.gravity * dt;
            p.vz -= gz * ANCHOVY.gravity * dt;
            const sp = Math.hypot(p.vx, p.vz), f = ANCHOVY.friction * ANCHOVY.gravity * 0.4 * dt;
            if (sp <= f) { p.vx = p.vz = 0; continue; }
            const keep = Math.min(sp - f, ANCHOVY.maxSpeed) / sp;
            p.vx *= keep; p.vz *= keep;
            const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
            if (this.blocked(p, nx, nz)) { p.vx *= -0.15; p.vz *= -0.15; continue; }
            p.x = nx; p.z = nz;
            moving = true;
            this.dirty = true;
            // its middle went over the rim: off it goes
            const [cx, cz] = this.pointAt(p, (p.s0 + p.s1) / 2);
            if (ANCHOVY.slideOff && !this.onPlate(cx, cz)) {
                p.midOff = [p.x - cx, p.z - cz]; // (where the piece's own spot is, from its middle)
                startFall(this.game, p, { x: cx, y: this.floorAt(cx, cz) + p.fish.T, z: cz },
                    (p.s1 - p.s0) * p.fish.L / 2, (x, z) => this.onPlate(x, z), onTable);
                onTable.push(p);
            }
        }
        this.moving = moving;
        if (this.dirty) this.upload();
    }

    // would p at (x, z) go off the plate, or further into another piece?
    blocked(p, x, z) {
        const pts = (q, X, Z) => {
            const out = [];
            for (let i = 0; i <= 8; i++) {
                const s = q.s0 + (q.s1 - q.s0) * i / 8;
                const [px, pz] = this.pointAt(q, s, X, Z);
                out.push([px, pz, this.halfDepth(q.fish, s) * 0.8]);
            }
            return out;
        };
        const now = pts(p, p.x, p.z), next = pts(p, x, z);
        // (it may go over the rim when it can slide off; otherwise it stays on)
        if (!ANCHOVY.slideOff) for (const [px, pz, r] of next) if (!this.onPlate(px, pz) || !this.onPlate(px + r, pz) || !this.onPlate(px - r, pz)) return true;
        const overlap = (A, B) => {
            let o = 0;
            for (const a of A) for (const b of B) { const d = a[2] + b[2] - Math.hypot(a[0] - b[0], a[1] - b[1]); if (d > 0) o += d; }
            return o;
        };
        for (const q of this.pieces) {
            if (q === p || q.held || q.onTable) continue;
            if (Math.hypot(q.x - x, q.z - z) > 0.5) continue;
            const Q = pts(q, q.x, q.z);
            if (overlap(next, Q) > overlap(now, Q) + 1e-5) return true;
        }
        return false;
    }

    // a fish is a bit stiff: where it hangs off something higher (a jello's
    // edge), it leans down at most `droop` instead of dropping straight down
    // the side (which stretched it). Points are only ever raised, never pushed
    // into what's under them. Then the bend at the bottom is rounded a little
    stiffen(sp, first) {
        const y = (i) => sp[(first + i) * 4 + 1];
        const setY = (i, v) => { sp[(first + i) * 4 + 1] = v; };
        const seg = (i, j) => Math.hypot(sp[(first + i) * 4] - sp[(first + j) * 4], sp[(first + i) * 4 + 2] - sp[(first + j) * 4 + 2]);
        const k = ANCHOVY.droop;
        for (let i = 1; i < SP; i++) setY(i, Math.max(y(i), y(i - 1) - k * seg(i, i - 1)));
        for (let i = SP - 2; i >= 0; i--) setY(i, Math.max(y(i), y(i + 1) - k * seg(i, i + 1)));
        for (let it = 0; it < 2; it++) for (let i = 1; i < SP - 1; i++) setY(i, Math.max(y(i), (y(i - 1) + y(i + 1)) / 2));
    }

    // ---- to the GPU (and to the peas' cushion) ----
    upload() {
        this.dirty = false;
        const sp = this.spine.value.array, info = this.info.value.array, sh = this.shape.value.array;
        const filled = this.fence ? (this.filled ??= new Uint8Array(N * N)) : null;
        filled?.fill(0);
        // how high it reaches at each grid point (rice put on it lies on top)
        const tops = this.tops ??= new Float32Array(N * N);
        tops.fill(0);
        for (const p of this.pieces) {
            const f = p.fish;
            let prevA = null, lastFloor = null;
            // on the table: laid out at its spot in the room (no tilt), then
            // seen from the plate's point of view
            const tX = p.onTable ? p.tx + p.midOff[0] : 0, tZ = p.onTable ? p.tz + p.midOff[1] : 0;
            for (let i = 0; i < SP; i++) {
                const s = p.s0 + (p.s1 - p.s0) * i / (SP - 1);
                let [x, z, a0] = p.onTable ? this.pointAt(p, s, tX, tZ) : this.pointAt(p, s);
                // keep the heading continuous (no jumps of a full turn)
                let a = a0;
                if (prevA !== null) while (a - prevA > Math.PI) a -= Math.PI * 2;
                if (prevA !== null) while (a - prevA < -Math.PI) a += Math.PI * 2;
                prevA = a;
                const thick = f.T * (s < f.ts ? depthAt(s, f.hf, f.ts) * 0.95 : 0.22);
                // (never droops: a point that's somehow off the plate stays at
                // the height of the last point that was on it)
                let y;
                if (p.onTable) {
                    const L = tableToPlate(this.guard, x, thick + 0.001 + (p.lift ?? 0), z);
                    x = L.x; y = L.y; z = L.z;
                } else {
                    let floor = this.floorAt(x, z, p.order);
                    if (!p.held) { if (this.onPlate(x, z)) lastFloor = floor; else if (lastFloor !== null) floor = lastFloor; }
                    y = p.held ? p.heldY + f.T : floor + thick + 0.001;
                }
                sp.set([x, y, z, a], (p.slot * SP + i) * 4);
                // mark the grid where the fish lies (for the peas)
                if (!p.held && !p.onTable) {
                    const r = this.halfDepth(f, s), top = y + thick;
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
            if (!p.held && !p.onTable) this.stiffen(sp, p.slot * SP);
            info.set([p.s0, p.s1, (p.s0 > 1e-4 ? 1 : 0) + (p.s1 < 1 - 1e-4 ? 2 : 0), 0], p.slot * 4);
            // its fish's sauce (only when that changed, or the piece moved slot)
            if (p.sauceVer !== (f.sauceVer ?? 0) || p.sauceSlot !== p.slot) {
                const sa = this.sauce.value.array, o = p.slot * FS * FA * 4;
                if (f.sauce) sa.set(f.sauce, o); else sa.fill(0, o, o + FS * FA * 4);
                p.sauceVer = f.sauceVer ?? 0; p.sauceSlot = p.slot;
                this.sauce.value.needsUpdate = true;
            }
            sh.set([f.D, f.T, f.hf, f.ts], p.slot * 4);
        }
        this.spine.value.needsUpdate = true;
        this.info.value.needsUpdate = true;
        this.shape.value.needsUpdate = true;
        this.fence?.setSource('anchovy', filled);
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
