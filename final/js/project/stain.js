// ------------------------------------------------------------------
// PROJECT ONLY: the title card as a drink stain on the tablecloth, in the
// top right corner of the screen.
//
// The art (assets/project/stain.webp) is black ink on white. When it
// loads, the white becomes see-through and the ink becomes a coffee-brown
// stain, soaked slightly into the cloth (soft edges, a little uneven, a
// darker line where the ring dried). It's laid flat on the table, lit by
// the room like the cloth, under the food and utensils. It stays put on
// the table; it's only placed again when the window or the plate changes
// how much of the table is on screen.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';

export const STAIN = {
    url: 'assets/project/stain.webp',
    color: '#a3122f',   // the drink: red wine
    strength: 1,        // how dark the stain is (1 = as dark as the drink colour)
    size: 0.43,         // how big, as a part of the screen's height
    margin: 0,          // gap to the screen's edges, same units
};

// ink -> a brown stain picture (canvas with see-through background)
function stainPicture(img) {
    // crop to the art (the file has a lot of white below it)
    const W = img.naturalWidth, H = img.naturalHeight;
    const src = document.createElement('canvas');
    src.width = W; src.height = H;
    const sg = src.getContext('2d', { willReadFrequently: true });
    sg.fillStyle = '#fff'; // (the file's background may be see-through: put it on white first)
    sg.fillRect(0, 0, W, H);
    sg.drawImage(img, 0, 0);
    const d = sg.getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4] < 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    const pad = 24;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;

    // soaked into the cloth: a touch of blur
    const soft = document.createElement('canvas');
    soft.width = w; soft.height = h;
    const fg = soft.getContext('2d', { willReadFrequently: true });
    fg.fillStyle = '#fff';
    fg.fillRect(0, 0, w, h);
    fg.filter = 'blur(1.2px)';
    fg.drawImage(src, x0, y0, w, h, 0, 0, w, h);
    fg.filter = 'none';
    const px = fg.getImageData(0, 0, w, h);
    const p = px.data;
    const c = new THREE.Color(STAIN.color);
    const R = c.r * 255, G = c.g * 255, B = c.b * 255;
    // a slow, blotchy unevenness (a few soft sine waves; no texture files)
    const blot = (x, y) => 0.85 + 0.15 * Math.sin(x * 0.011 + Math.sin(y * 0.007) * 2) * Math.sin(y * 0.013 + 1.3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const ink = 1 - p[i] / 255;                 // 0 = cloth, 1 = full stain
        // the dried edge of the stain is darker than its middle
        const edge = ink > 0.05 && ink < 0.95 ? 1.25 : 1;
        p[i] = R; p[i + 1] = G; p[i + 2] = B;
        p[i + 3] = Math.min(255, ink * edge * blot(x, y) * 255);
    }
    fg.putImageData(px, 0, 0);
    return soft;
}

export async function addStain(game) {
    const img = new Image();
    img.src = STAIN.url;
    await img.decode();
    const pic = stainPicture(img);
    const map = new THREE.CanvasTexture(pic);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    // (a lit cloth-like surface, so it takes the same room light as the table)
    const mat = new THREE.MeshStandardMaterial({
        map, roughness: 1, transparent: true, opacity: STAIN.strength, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const aspect = pic.width / pic.height;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(aspect, 1).rotateX(-Math.PI / 2), mat);
    mesh.position.y = 0.0006;
    mesh.receiveShadow = true;
    mesh.renderOrder = -1; // under the food and utensils
    mesh.raycast = () => {}; // clicks go through to the table
    game.scene.add(mesh);

    // place it in the top right corner of what the camera sees of the table
    // (only when that changes: resizing, another plate)
    const { camera } = game;
    let last = '';
    game.onFrame(() => {
        const dist = camera.position.length(); // (the camera looks down at the table's middle)
        const key = `${dist.toFixed(3)} ${camera.aspect.toFixed(4)} ${STAIN.size} ${STAIN.margin} ${STAIN.strength}`;
        if (key === last) return;
        last = key;
        const halfH = dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const halfW = halfH * camera.aspect;
        const s = STAIN.size * 2 * halfH, m = STAIN.margin * 2 * halfH;
        mesh.scale.setScalar(s);
        mesh.position.x = halfW - m - (s * aspect) / 2;
        mesh.position.z = -halfH + m + s / 2; // (top of the screen = away across the table)
        mat.opacity = STAIN.strength;
    });
    game.stain = mesh;
    return mesh;
}
