// ------------------------------------------------------------------
// PROJECT ONLY: the metal photo (the old aluminium spoons you sent,
// assets/project/textures/metal.jpg: the left spoon's bowl, the part of
// the photo that is all metal).
//
// Used on the utensils, the steel platter and the tool tray. That's all
// the metal has: this photo and the shine of the material (its colour and
// roughness sliders). No painted tarnish, bumps, brushing or bending.
//
// The photo is never repeated: each object shows it once, the biggest
// part of it that fits the object's shape (so it isn't stretched), each
// piece its own part.
//
// strength: how much of the photo shows (0 = plain shiny metal,
// 1 = the photo's full light and dark). Slider: kitchen -> metal photo.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';

export const METAL = {
    strength: 0.45,
};

const P = 96 / 152; // the photo's width / height
const canvas = document.createElement('canvas');
// (the photo's size from the start, plain white until it loads: a canvas
// texture mustn't change size once it's on the GPU)
canvas.width = 96; canvas.height = 152;
{ const g = canvas.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 96, 152); }
let photo = null;    // its pixels
let drawn = -1;      // the strength the canvas was last drawn at
const made = [];     // every texture made from it (they share the canvas)

const img = new Image();
img.onload = () => {
    const c = document.createElement('canvas');
    c.width = canvas.width; c.height = canvas.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, c.width, c.height);
    photo = g.getImageData(0, 0, c.width, c.height);
    syncMetal(true);
};
img.src = 'assets/project/textures/metal.jpg';

// the photo, made to multiply the metal's colour: its brightest = 1
// (white: the metal's own colour), faded toward 1 by (1 - strength)
export function syncMetal(force = false) {
    if (!photo || (!force && drawn === METAL.strength)) return;
    drawn = METAL.strength;
    const d = photo.data, out = new ImageData(photo.width, photo.height), o = out.data;
    let top = 1;
    for (let i = 0; i < d.length; i += 4) top = Math.max(top, (d[i] + d[i + 1] + d[i + 2]) / 3);
    const k = METAL.strength;
    for (let i = 0; i < d.length; i += 4) {
        for (let c = 0; c < 3; c++) o[i + c] = Math.round(255 * (1 - k + k * Math.min(1, d[i + c] / top)));
        o[i + 3] = 255;
    }
    canvas.getContext('2d').putImageData(out, 0, 0);
    for (const t of made) t.needsUpdate = true;
}

// a texture of the photo for something `aspect` wide (width / height, in
// its uv), showing the biggest part of the photo with that shape, at
// `at` (0..1) along the photo's spare length. Never repeated.
export function metalTexture(aspect, at = 0.5) {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 4;
    if (aspect < P) { const r = aspect / P; t.repeat.set(r, 1); t.offset.set(at * (1 - r), 0); }
    else { const r = P / aspect; t.repeat.set(1, r); t.offset.set(0, at * (1 - r)); }
    made.push(t);
    t.addEventListener('dispose', () => made.splice(made.indexOf(t), 1));
    t.needsUpdate = true;
    return t;
}

// changes when the photo arrives or its strength moves (for pictures of
// the utensils to know to redraw)
export const metalKey = () => `${photo ? 1 : 0}-${drawn}`;

export const METAL_ASPECT = P; // (for shaders that place the photo themselves: metalTexture(METAL_ASPECT) is the whole photo)

export function addMetalPane(game) {
    const f = game.pane.kitchen.addFolder({ title: 'metal photo', expanded: false });
    f.addBinding(METAL, 'strength', { label: 'photo strength', min: 0, max: 1 });
    game.onFrame(() => syncMetal());
}
