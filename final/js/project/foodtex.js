// ------------------------------------------------------------------
// PROJECT ONLY: photo textures for the food, used like materials in a
// game engine: each picture is wrapped around its food along the food's
// own surface (along a noodle / onion / fish, across a jello's top,
// around a pea), and its light and dark also give the surface a little
// relief (a "bump": no extra geometry).
//
//   assets/project/textures/jello.webp      - every jello (re-coloured to
//                                              each jello's own colour)
//   assets/project/textures/peas.jpg        - the peas
//   assets/project/textures/anchovy.webp    - the anchovies' bodies (the
//                                              painted head and tail stay)
//   assets/project/textures/greenonion.webp - the green onions
//   assets/project/textures/noodles.jpg     - the noodles
//   assets/project/textures/rice.jpg        - the rice
//
// A picture is NEVER repeated: each object is laid over one single part
// of its photo (the whole object fits inside the picture, same scale
// both ways, so nothing is stretched), a different part for each piece.
// Around a tube (noodle, onion, fish) the picture folds back at the far
// side instead of meeting itself in a seam. "zoom" = how much of the
// picture one object takes (1 = as much as fits, less = zoomed in).
//
// Sliders: kitchen -> food textures (how much of each photo, its zoom,
// its bumpiness). Cost: one or a few texture lookups per food pixel.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import {
    texture, uniform, vec2, vec3, float, dot, mix, clamp, max, min, pow, abs, sign, normalize, cross,
    dFdx, dFdy, positionView, floor, fract, select, hash, sin, cos,
} from 'three/tsl';

const DIR = 'assets/project/textures/';
// amount: 0 = the old look, 1 = all photo; zoom: how much of the picture
// one object covers (1 = all that fits); bump: how deep its relief is
export const FOOD_TEX = {
    jello: { file: 'jello.webp', amount: 0.45, zoom: 0.6, bump: 0.3, contrast: 0.9 }, // (faint: mostly the jello's own colour)
    peas: { file: 'peas.jpg', amount: 1, zoom: 0.4, bump: 0.5 },
    anchovy: { file: 'anchovy.webp', amount: 1, zoom: 1, bump: 0.6 },
    greenOnion: { file: 'greenonion.webp', amount: 1, zoom: 1, bump: 0.5 },
    noodles: { file: 'noodles.jpg', amount: 1, zoom: 1, bump: 0.5 },
    rice: { file: 'rice.jpg' },                                          // (rice: its own size/bump sliders, js/project/rice.js)
};

const cache = {};

// the picture, its average colour and the sliders as uniforms (once each)
export function foodTex(name) {
    if (cache[name]) return cache[name];
    const cfg = FOOD_TEX[name];
    const avg = uniform(new THREE.Color(0.5, 0.5, 0.5));
    const t = new THREE.Texture();
    const img = new Image();
    img.onload = () => {
        const tile = img;
        u.aspect.value = img.naturalWidth / img.naturalHeight;
        t.image = tile;
        t.needsUpdate = true;
        // its average colour (the jello is re-coloured relative to it)
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        const g = c.getContext('2d');
        g.drawImage(tile, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data;
        const s = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
        avg.value.setRGB(s[0] / 256 / 255, s[1] / 256 / 255, s[2] / 256 / 255, THREE.SRGBColorSpace);
    };
    img.src = DIR + cfg.file;
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; // (never repeated)
    t.anisotropy = 8;
    const u = {
        amount: uniform(cfg.amount ?? 1), zoom: uniform(cfg.zoom ?? 1), aspect: uniform(1),
        bump: uniform(cfg.bump ?? 0.5), contrast: uniform(cfg.contrast ?? 1),
    };
    return (cache[name] = { tex: t, avg, u });
}

// keep the uniforms in step with the sliders
export function syncFoodTex() {
    for (const [name, c] of Object.entries(cache)) {
        const cfg = FOOD_TEX[name];
        c.u.amount.value = cfg.amount ?? 1;
        c.u.zoom.value = cfg.zoom ?? 1;
        c.u.bump.value = cfg.bump ?? 0.5;
        c.u.contrast.value = cfg.contrast ?? 1;
    }
}

// where an object sits on its photo: uv01 = the spot on the object
// (0 .. extent, same scale both ways), shrunk by zoom (and to fit if the
// object is longer than the picture), then moved to this piece's own
// part of the picture (rnd: 0..1 per piece). Always inside the picture.
export function place(name, uv01, extent, rnd) {
    const { u } = foodTex(name);
    // (in picture-height units: the picture is aspect wide, 1 tall)
    const k = u.zoom.mul(min(u.aspect.div(extent.x), float(1).div(extent.y))); // biggest that fits, x zoom
    const q = uv01.mul(k).add(rnd.mul(vec2(u.aspect, 1).sub(extent.mul(k))));
    return vec2(q.x.div(u.aspect), q.y);
}

const LUM = vec3(0.299, 0.587, 0.114);
export const lum = (rgb) => dot(rgb, LUM);

// the photo's colour at uv, faded in by its "amount" over `old`
export function photoColor(name, uv, old) {
    const { tex, u } = foodTex(name);
    return mix(old, texture(tex, uv).rgb, u.amount);
}

// re-colour: `color` darkened and lightened the way the photo is
// (its brightness against its average), so any jello colour gets the
// photo's look
export function photoTint(name, uv, color) {
    const { tex, avg, u } = foodTex(name);
    const shade = pow(lum(texture(tex, uv).rgb).div(max(lum(vec3(avg)), 0.02)), u.contrast);
    return mix(color, color.mul(clamp(shade, 0, 2.2)), u.amount);
}

// the photo's relief: its brightness tilts the surface normal across the
// screen (the classic bump trick, like the rice). `scale` = how tall the
// brightest bump is, in table units; N = the smooth normal (view space)
export function photoBump(name, uv, N, scale) {
    const { tex, u } = foodTex(name);
    return heightBump(lum(texture(tex, uv).rgb).mul(u.bump).mul(u.amount).mul(scale), N);
}
// the same from any height (table units)
export function heightBump(H, N) {
    const sx = dFdx(positionView), sy = dFdy(positionView);
    const r1 = cross(sy, N), r2 = cross(N, sx);
    const det = dot(sx, r1);
    const grad = sign(det).mul(dFdx(H).mul(r1).add(dFdy(H).mul(r2)));
    return normalize(abs(det).mul(N).sub(grad));
}

// three flat projections blended by which way the surface faces (no seam
// on a ball): p = the point, n = its normal, both in the object's own frame
export function photoTriplanar(name, p, n, old, rnd) {
    const { tex, u } = foodTex(name);
    const w = pow(abs(n), vec3(4));
    const ws = w.div(w.x.add(w.y).add(w.z));
    // p: -0.5..0.5 across the ball -> one part of the picture
    const at = (q) => place(name, q.add(0.5), vec2(1), rnd);
    const c = texture(tex, at(p.yz)).rgb.mul(ws.x).add(texture(tex, at(p.xz)).rgb.mul(ws.y)).add(texture(tex, at(p.xy)).rgb.mul(ws.z));
    return { color: mix(old, c, u.amount), height: lum(c).mul(u.bump).mul(u.amount) };
}

// sliders: kitchen -> food textures
export function addFoodTexPane(game) {
    const f = game.pane.kitchen.addFolder({ title: 'food textures', expanded: false });
    const names = { jello: 'jello', peas: 'peas', anchovy: 'anchovy', greenOnion: 'green onion', noodles: 'noodles' };
    for (const [k, label] of Object.entries(names)) {
        const c = FOOD_TEX[k], g = f.addFolder({ title: label, expanded: false });
        g.addBinding(c, 'amount', { label: 'photo (0 = old look)', min: 0, max: 1 });
        g.addBinding(c, 'zoom', { label: 'photo zoom (less = closer)', min: 0.1, max: 1 });
        g.addBinding(c, 'bump', { label: 'bumpiness', min: 0, max: 2 });
        if ('contrast' in c) g.addBinding(c, 'contrast', { label: 'light/dark', min: 0.3, max: 3 });
    }
    game.onFrame?.(syncFoodTex);
}

// ---- a photo laid over any area with no repeat and no stretch ----
// One photo can only cover so much at a given size. This covers any area
// with small patches of it (hex cells, each a random spot of the photo,
// turned a random way) melting into each other: no tiled copy, no visible
// repeat, and the photo's detail is always the same size. (The rice and
// the tool tray use it.)
// uv: where, in photo heights (1 = the photo's height); aspect: the photo's
// width / height; side: a cell's size, in photo heights (a patch reaches
// about this far from its corner, so it must fit inside the photo)
// GPU cost: 3 photo reads instead of 1 (+ a few hashes) per pixel.
export function patchSample(tex, uv, aspect = 1, side = 0.4) {
    const g = uv.div(side);
    const sk = vec2(g.x.sub(g.y.mul(0.57735027)), g.y.mul(1.15470054));
    const base = floor(sk), f = fract(sk);
    const z = float(1).sub(f.x).sub(f.y);
    const up = z.greaterThan(0);
    const w = select(up, vec3(z, f.y, f.x), vec3(z.negate(), float(1).sub(f.y), float(1).sub(f.x)));
    const v1 = select(up, base, base.add(1));
    const v2 = select(up, base.add(vec2(0, 1)), base.add(vec2(1, 0)));
    const v3 = select(up, base.add(vec2(1, 0)), base.add(vec2(0, 1)));
    const toTex = (q) => vec2(q.x.div(aspect), q.y);
    const dx = toTex(dFdx(uv)), dy = toTex(dFdy(uv));
    // where a patch's middle can be: far enough in that it stays on the photo
    const mx = Math.min(side * 0.625, aspect / 2), my = Math.min(side * 0.625, 0.5);
    const patch = (v) => {
        const seed = v.x.add(v.y.mul(157.1));
        const corner = vec2(v.x.add(v.y.mul(0.5)), v.y.mul(0.8660254)).mul(side);
        const a = hash(seed.add(3.7)).mul(6.2831853);
        const c = cos(a), s = sin(a);
        const rot = (q) => vec2(q.x.mul(c).sub(q.y.mul(s)), q.x.mul(s).add(q.y.mul(c)));
        const centre = vec2(hash(seed).mul(aspect - 2 * mx).add(mx), hash(seed.add(11.3)).mul(1 - 2 * my).add(my));
        const rd = (q) => toTex(rot(q));
        return texture(tex, toTex(rot(uv.sub(corner)).add(centre))).grad(rd(dFdx(uv)), rd(dFdy(uv)));
    };
    const W = pow(w, vec3(6)), sum = W.x.add(W.y).add(W.z);
    return patch(v1).mul(W.x).add(patch(v2).mul(W.y)).add(patch(v3).mul(W.z)).div(sum);
}
