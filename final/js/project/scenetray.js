import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { uniform, vec2, vec3, sin, cos, normalize, normalLocal, positionLocal, pmremTexture, texture, select, float, color as tslColor } from 'three/tsl';
import { metalTexture, METAL_ASPECT } from './metaltex.js';
import { patchSample } from './foodtex.js';

// The instrument tray as a real object lying on the table.
//
// The buttons are still the page's own (#tray), but the steel under them is
// a slab in the 3D scene: it casts a real shadow on the table and gets the
// same photo filter. Every frame it's lined up under the page's tray (its
// top face covers exactly the tray's rectangle on screen), so it slides in
// and out with it. (The separate little render of the tray that main.js
// makes is switched off: js/tray3d.js)
//
// It must look the same whatever the window's width. On a narrow window the
// camera backs off (so the plate fits beside the tray), which moves the slab
// in the scene and changes its size there. So:
//  - its thickness and rounded edges are set in screen pixels, not scene units
//  - its steel isn't lit by where it sits (the spotlight's pool, the
//    shadows, the angle to the camera would all change with the window): it
//    reflects the same room photo as everything else, but always the same
//    part of it, from the tray's own point of view. The room light's
//    brightness and rotation sliders still change it, like the table

export const SCENE_TRAY = {
    thickness: 10,     // how thick the slab is (screen pixels)
    corner: 6,         // how rounded its edges are (screen pixels)
    roughness: 0.45,   // brushed steel (0 = mirror)
    spread: 1,         // how much of the room it reflects across it (more = more light-and-dark bands)
    tilt: 0.25,        // where in the room it looks: 1 = straight up at the (dark) ceiling, low = toward the bright windows/lamps
    lean: 2.4,         // and leaning away from straight overhead (there's a dark lamp fixture there that showed as a cross)
    brightness: 1.4,
    metalSize: 0.3,    // how tall the metal photo shows on the tray, as a share of the tray's length (was 1: too zoomed in)
};

export function addSceneTray(game) {
    const { scene, camera, params } = game;
    const el = document.getElementById('tray');
    if (!el) return null;
    game.useSceneTray?.();

    // ---- the steel: the room photo, seen from the tray ----
    const u = {
        size: uniform(new THREE.Vector2(1, 1)),       // the shape's width / depth (scene units)
        turn: uniform(0),                             // the room light's rotation (around the vertical)
        roughness: uniform(SCENE_TRAY.roughness),
        spread: uniform(SCENE_TRAY.spread),
        tilt: uniform(SCENE_TRAY.tilt),
        lean: uniform(SCENE_TRAY.lean),
        light: uniform(1),                            // room brightness x tray brightness
        tint: uniform(new THREE.Color(params.steel.color)),
        metalSize: uniform(SCENE_TRAY.metalSize),
    };
    // the metal photo (js/project/metaltex.js) over the tray's top, at a
    // smaller size than the tray (metalSize): the photo is only a small
    // patch of real metal, so stretched over the whole tray it looked
    // zoomed in. Laid in blended patches of it instead (no repeat, no
    // stretch, js/project/foodtex.js patchSample)
    const trayLen = u.size.x.max(u.size.y); // (its longer side)
    const photo = patchSample(metalTexture(METAL_ASPECT), positionLocal.xz.div(trayLen.mul(u.metalSize)), METAL_ASPECT, 0.25);
    const material = new THREE.MeshBasicNodeMaterial();
    if (scene.environment) {
        {
            // which way it "looks" into the room: up, but tipped toward the
            // horizon (`tilt`: straight up is the dark ceiling), swept across
            // the room from one end of the tray to the other (so the steel
            // has bands of light, not one flat colour), and bent by the
            // slab's own curve at its rounded edges
            const across = positionLocal.xz.div(u.size).mul(vec2(1.5, 4)).mul(u.spread);
            const dir = normalize(vec3(normalLocal.x.add(across.x), normalLocal.y.mul(u.tilt), normalLocal.z.add(across.y).add(u.lean)));
            const c = cos(u.turn), s = sin(u.turn);
            const turned = vec3(dir.x.mul(c).add(dir.z.mul(s)), dir.y, dir.z.mul(c).sub(dir.x.mul(s)));
            const room = pmremTexture(scene.environment, turned, u.roughness);
            material.colorNode = room.rgb.mul(u.tint).mul(u.light).mul(photo.rgb);
        }
    } else {
        material.colorNode = tslColor(params.steel.color);
    }
    // (a real box from the start, hidden until it's lined up: the shader is
    // built for the first shape it sees, and an empty one has no normals)
    const mesh = new THREE.Mesh(new RoundedBoxGeometry(1, 1, 1, 3, 0.1), material);
    mesh.visible = false;
    mesh.castShadow = true;       // a real shadow on the table
    mesh.receiveShadow = false;   // (nothing lands on it, and its look doesn't change)
    mesh.name = 'tray';
    scene.add(mesh);

    // a point on screen (pixels) -> where it is on a level plane at height y
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const onPlane = (sx, sy, y, out) => {
        plane.constant = -y;
        ndc.set((sx / window.innerWidth) * 2 - 1, -(sy / window.innerHeight) * 2 + 1);
        ray.setFromCamera(ndc, camera);
        return ray.ray.intersectPlane(plane, out);
    };
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    let w0 = 0, d0 = 0, t0 = 0, c0 = 0;

    // lined up right before each frame is drawn, after the camera has moved
    // (earlier, it would use last frame's camera and jump while resizing)
    (game.onBeforeRender ?? game.onFrame)(() => {
        camera.updateMatrixWorld();
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        // scene units per screen pixel here (pixel sizes -> scene sizes)
        if (!onPlane(r.left, r.top, 0, a) || !onPlane(r.right, r.top, 0, b)) return;
        const perPx = Math.abs(b.x - a.x) / r.width;
        const T = SCENE_TRAY.thickness * perPx, C = SCENE_TRAY.corner * perPx;
        // the top face covers the page's tray exactly
        if (!onPlane(r.left, r.top, T, a) || !onPlane(r.right, r.bottom, T, b)) return;
        const w = Math.abs(b.x - a.x), d = Math.abs(b.z - a.z);
        // a new shape only when the size really changed (window resized),
        // not for the camera's tiny drift
        const changed = (x, x0) => Math.abs(x - x0) > Math.abs(x0) * 0.005;
        if (changed(w, w0) || changed(d, d0) || changed(T, t0) || changed(C, c0)) {
            w0 = w; d0 = d; t0 = T; c0 = C;
            mesh.geometry.dispose();
            mesh.geometry = new RoundedBoxGeometry(w, T, d, 3, Math.min(C, T / 2, w / 2));
            u.size.value.set(w, d);
        }
        mesh.position.set((a.x + b.x) / 2, T / 2, (a.z + b.z) / 2);
        mesh.visible = true;
        mesh.scale.set(w / w0, T / t0, d / d0);
        // follow the panel: steel colour, the room light's brightness and turn
        u.tint.value.set(params.steel.color);
        u.roughness.value = SCENE_TRAY.roughness;
        u.spread.value = SCENE_TRAY.spread;
        u.metalSize.value = SCENE_TRAY.metalSize;
        u.tilt.value = SCENE_TRAY.tilt;
        u.lean.value = SCENE_TRAY.lean;
        u.light.value = (scene.environmentIntensity ?? 1) * SCENE_TRAY.brightness;
        u.turn.value = scene.environmentRotation.y;
    });
    return mesh;
}
