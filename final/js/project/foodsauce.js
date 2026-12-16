// ------------------------------------------------------------------
// SAUCE ON FOOD (project mode): sauce painted over the jello, anchovies
// and green onions sticks to them. Each food keeps a small grid of sauce
// colour (r, g, b, how much) on itself, so the sauce goes wherever the
// food goes (slides, is cut, picked up). These helpers do the painting
// into one cell of such a grid.
// ------------------------------------------------------------------

import * as THREE from 'three/webgpu';
import { smoothstep, mix, float, floor, fract, sin, atan, clamp, int, min, max, vec2, vec3, vec4, length, hash, select, uniform } from 'three/tsl';

// how much sauce one dab leaves at a distance d from its middle (radius r)
// (a smooth fall-off over the outer 60%: a short, straight one was about
// one grid cell wide on the food, and the sauce's edge came out wavy)
export function dabAmount(d, r) {
    const k = d / r;
    if (k >= 1) return 0;
    if (k <= 0.4) return 0.9;
    const t = (1 - k) / 0.6;
    return 0.9 * t * t * (3 - 2 * t);
}

// Each cell is 4 numbers: r, g, b, how much. How much of it is PESTO
// (0..1, drawn as oil + bits, not a flat colour) rides along in the blue
// number: blue + 2 x (pesto, in 255ths). Blue is never over 1, so they
// come apart again: pesto = floor(B / 2) / 255, blue = B - 2 x that.
const unpackB = (B) => { const k = Math.floor(B / 2); return [B - 2 * k, k / 255]; };
const packB = (b, p) => Math.min(b, 1) + 2 * Math.round(Math.min(Math.max(p, 0), 1) * 255);

// put colour c (THREE.Color, linear) over cell i of grid `arr` (rgba floats);
// pesto: 1 = this is pesto
export function paintCell(arr, i, c, a, pesto = 0) {
    const o = i * 4, oa = arr[o + 3], na = a + oa * (1 - a);
    if (na <= 0) return;
    const keep = oa * (1 - a);
    const [ob, op] = unpackB(arr[o + 2]);
    arr[o] = (c.r * a + arr[o] * keep) / na;
    arr[o + 1] = (c.g * a + arr[o + 1] * keep) / na;
    arr[o + 2] = packB((c.b * a + ob * keep) / na, (pesto * a + op * keep) / na);
    arr[o + 3] = na;
}

// wipe cell i (the napkin, the knife's wipe). WIPE.k: how much of a full
// wipe (the napkin sets it lower for a light, fast wipe, js/project/napkin.js)
export const WIPE = { k: 1 };
export function wipeCell(arr, i, a) {
    arr[i * 4 + 3] *= 1 - a * WIPE.k;
}

// ---- how sauce looks on a food (in its shader) ----
// Sauce is a material, not a tint: where it sits the surface is glossy and
// wet, its edge is crisp (not a soft blur), and right at the edge there's
// a slightly darker line where the sauce is thickest, like a real blob of
// ketchup. No extra geometry: it's all in the shading. `sv` is the food's
// sauce (rgb, how much); returns the colour, roughness and how much sauce.
export const SAUCE_LOOK = {
    edgeIn: 0.12,     // where the sauce's edge starts and ends (crisp = close together)
    edgeOut: 0.45,
    gloss: 0.4,       // roughness where there's sauce (low = wet and shiny; 0.2 mirrored the studio's ring lights as blown-out white rings)
    rim: 0.22,        // how dark the thick line at the sauce's edge is
};
// sv: from smoothSauce ({ sv, pesto, at }: at = where on the food, in pesto-bit cells)
export function sauceLook(baseColor, baseRough, s) {
    const sv = s.sv;
    const a = smoothstep(SAUCE_LOOK.edgeIn, SAUCE_LOOK.edgeOut, sv.a);
    const rim = a.mul(float(1).sub(a)).mul(4).mul(SAUCE_LOOK.rim);
    let top = sv.rgb.mul(float(1).sub(rim));
    if (s.pesto && s.at) top = mix(top, pestoLook(baseColor, s.at), s.pesto);
    const color = mix(baseColor, top, a);
    const roughness = mix(baseRough, float(SAUCE_LOOK.gloss), a);
    return { color, roughness, amount: a };
}

// ---- smooth sauce: read a food's sauce grid in between its cells ----
// Looking up just the nearest cell gives the sauce's edge stair steps
// (one step per cell). This blends the 4 cells around the spot instead,
// per pixel, so the edge is a smooth curve. Blended as "colour x how
// much", so an empty cell (no colour) can't pull the edge dark.
// fetch(ix, iy) -> the cell (vec4: rgb, how much); fx, fy = where, in
// cells (0..W-1, 0..H-1); wrapY: the grid goes round (around a fish/onion).
// GPU cost: 4 small reads instead of 1, per pixel of sauced food. Tiny.
export function smoothSauce(fetch, fx, fy, W, H, wrapY = false) {
    const x = clamp(fx, 0, W - 1);
    const x0 = floor(x), tx = x.sub(x0);
    const ix0 = int(x0), ix1 = int(min(x0.add(1), W - 1));
    let iy0, iy1, ty;
    if (wrapY) {
        const y = fy.sub(floor(fy.div(H)).mul(H));
        const y0 = floor(y);
        ty = y.sub(y0);
        iy0 = int(y0).mod(H);
        iy1 = int(y0).add(1).mod(H);
    } else {
        const y = clamp(fy, 0, H - 1);
        const y0 = floor(y);
        ty = y.sub(y0);
        iy0 = int(y0);
        iy1 = int(min(y0.add(1), H - 1));
    }
    // (unpack the pesto from blue; blend everything as "x how much")
    const cell = (ix, iy) => {
        const c = fetch(ix, iy);
        const k = floor(c.b.mul(0.5));
        return { c: vec4(c.r, c.g, c.b.sub(k.mul(2)), 1).mul(c.a), p: k.div(255).mul(c.a) };
    };
    const c00 = cell(ix0, iy0), c10 = cell(ix1, iy0), c01 = cell(ix0, iy1), c11 = cell(ix1, iy1);
    const v = mix(mix(c00.c, c10.c, tx), mix(c01.c, c11.c, tx), ty);
    const p = mix(mix(c00.p, c10.p, tx), mix(c01.p, c11.p, tx), ty);
    const has = max(v.a, 0.0001);
    return { sv: vec4(v.rgb.div(has), v.a), pesto: clamp(p.div(has), 0, 1) };
}

// ---- pesto on food: see-through oil with little solid bits in it ----
// (like the pesto brush on the plate: js/project/project.js, PESTO).
// The bits are made up in the shader from where on the food the pixel is
// (`at`, in bit-sized cells), so they stay put on the food as it moves.
// GPU cost: a few hashes per sauced food pixel; nothing where there's no pesto.
export const PESTO_FOOD = {
    bits: 0.75,     // how many of the little cells get a bit (0..1)
    oil: 0.4,       // how strongly the oil tints the food under it
    size: 2.5,      // how big the bits are (1 = the old, small ones)
};
const PU = {
    oil: uniform(new THREE.Color('#b8ba09')),
    green: uniform(new THREE.Color('#3f6b1e')),
    nut: uniform(new THREE.Color('#efe7cc')),
    dark: uniform(new THREE.Color('#1c2e10')),
    bits: uniform(PESTO_FOOD.bits),
    oilA: uniform(PESTO_FOOD.oil),
    size: uniform(PESTO_FOOD.size),
};
// (project.js keeps these in step with the pesto brush's colours)
export function setPestoLook({ oil, green, nut } = {}) {
    if (oil) PU.oil.value.set(oil);
    if (green) PU.green.value.set(green);
    if (nut) PU.nut.value.set(nut);
    PU.bits.value = PESTO_FOOD.bits;
    PU.oilA.value = PESTO_FOOD.oil;
    PU.size.value = PESTO_FOOD.size;
}
export function pestoLook(baseColor, at, oilBoost = 1) {
    // one layer of bits: at most one bit per cell, somewhere in the
    // middle, a lumpy round shape; its size and colour picked from the
    // cell's own random numbers
    const layer = (q, salt, density) => {
        const id = floor(q), f = fract(q);
        const seed = id.x.add(id.y.mul(1013.0)).add(salt);
        const h1 = hash(seed), h2 = hash(seed.add(17.3)), h3 = hash(seed.add(41.9)), h4 = hash(seed.add(73.1)), h5 = hash(seed.add(91.7));
        // (anywhere in its cell, and sizes from small to big: no tidy grid)
        const r = h4.mul(h4).mul(0.22).add(0.1);
        const centre = vec2(h2, h3).mul(float(1).sub(r.mul(2.2))).add(r.mul(1.1));
        const v = f.sub(centre);
        // (lumpy, not a perfect circle)
        const lump = sin(atan(v.y, v.x).mul(3).add(h2.mul(20))).mul(0.18).add(sin(atan(v.y, v.x).mul(5).add(h3.mul(20))).mul(0.1)).add(1);
        const d = length(v).div(lump);
        const bit = smoothstep(r, r.mul(0.75), d).mul(select(h1.lessThan(min(PU.bits.mul(density), 1)), float(1), float(0)));
        // mostly greens (lighter and darker), the odd dark fleck or pale nut
        const green = vec3(PU.green).mul(h5.mul(0.7).add(0.65));
        const col = select(h5.lessThan(0.03), vec3(PU.nut), select(h5.lessThan(0.08), vec3(PU.dark), green));
        return { bit, col };
    };
    // three sizes of bits, overlapping into clumps (the plate's pesto brush
    // scatters about a dozen bits a dab, so about half of it is bits)
    // (each layer's grid turned a different way, so the bits never line up
    // in rows; `size` makes them all bigger)
    const q = at.div(PU.size);
    const turn = (v, c, s) => vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
    const a = layer(turn(q, 0.83, 0.56).mul(0.3), 0, 1);             // big
    const b = layer(turn(q, 0.31, -0.95).mul(0.5).add(3.7), 500, 1.1);
    const c = layer(turn(q, -0.6, 0.8).mul(0.8).add(7.1), 900, 1.2); // small, filling in between
    const oily = mix(baseColor, vec3(PU.oil), min(PU.oilA.mul(oilBoost), 1));
    return mix(mix(mix(oily, c.col, c.bit), b.col, b.bit), a.col, a.bit);
}
