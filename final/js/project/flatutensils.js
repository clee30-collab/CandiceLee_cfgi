// ------------------------------------------------------------------
// PROJECT ONLY: the utensils on the table are flat pictures.
//
// Saves GPU: the real 3D fork / spoon / knife are shiny metal lit by the
// room every frame, and cast real shadows. Instead, each one is drawn
// ONCE from straight above (same light and room as the scene, so it looks
// the same) into a picture, and that picture is laid on the table as a
// flat card with no lighting at all, plus a soft painted drop shadow.
// The 3D model stays where it was but invisible, so clicking a utensil
// to pick it up works exactly as before.
//
// It redraws the pictures by itself when something about the look
// changes (the room light arriving, steel colour/roughness, plastic
// cutlery beside the paper plate). The held utensil was already a
// picture (js/project/utensils.js).
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { CUTLERY } from './cutlery.js';
import { metalKey } from './metaltex.js';

export const FLAT_UTENSILS = {
    on: true,
    shadow: 0.8,         // how dark the painted drop shadow is (was 0.28: too faint)
    shadowX: 0.012,      // where it falls (table units; was 0.03, 0.04: too far out)
    shadowZ: 0.016,
    blur: 8,             // how soft (px in the picture)
    detail: 600,         // picture pixels per table unit
};

export class FlatUtensils {
    constructor(game) {
        this.game = game;
        this.key = null;
        this.baking = false;
        this.flats = new Map(); // type -> { card, pic, shadow }
    }

    // call every frame: redraws when the look changed
    update() {
        const { game } = this;
        const types = Object.keys(game.cards);
        const steel = game.params.steel;
        const paper = game.plate?.type === 'paper';
        const key = JSON.stringify([FLAT_UTENSILS, types, steel.color, steel.roughness, CUTLERY.color, CUTLERY.bright, CUTLERY.roughness, metalKey(), paper, !!game.scene.environment]);
        if (key === this.key || this.baking) return;
        this.key = key;
        if (!FLAT_UTENSILS.on) { this.restore(); return; }
        this.baking = true;
        // wait one frame, so a material swap this frame (plastic) has happened
        requestAnimationFrame(() => {
            this.bakeAll(types).catch((err) => { console.warn('flat utensils: keeping them 3D', err); this.restore(); })
                .finally(() => { this.baking = false; });
        });
    }

    // back to real 3D
    restore() {
        for (const { card, pic, shadow } of this.flats.values()) {
            pic.removeFromParent(); shadow.removeFromParent();
            // The old pictures' materials and images are NOT freed: in this
            // three.js version, disposing either breaks the new pictures
            // (they share shader state), and every frame then throws
            // "Invalid value used as weak map key" (seen going from the paper
            // plate to any other). Only a few small images per redraw, and
            // redraws only happen when the look changes.
            setTimeout(() => pic.geometry.dispose(), 1000);
            card.traverse((o) => { if (o.userData.flatHidden) { o.visible = true; o.castShadow = o.userData.flatShadow; delete o.userData.flatHidden; } });
        }
        this.flats.clear();
    }

    async bakeAll(types) {
        const made = [];
        for (const type of types) {
            const card = this.game.cards[type];
            if (!card) continue;
            made.push([type, card, await this.bake(card)]);
        }
        this.restore(); // swap the old pictures for the new ones in one go
        for (const [type, card, bake] of made) if (bake) this.flats.set(type, this.lay(card, bake));
    }

    // draw one utensil from straight above into a picture
    async bake(card) {
        const { renderer, scene: mainScene } = this.game;
        const scene = new THREE.Scene();
        scene.environment = mainScene.environment;
        scene.environmentIntensity = mainScene.environmentIntensity;
        scene.environmentRotation.copy(mainScene.environmentRotation);
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(-1, 3, -1);
        scene.add(sun);

        // a copy of the real model, lying as it does (its own scale), not turned
        const model = card.clone(true);
        model.position.set(0, 0, 0);
        model.rotation.set(0, 0, 0);
        model.visible = true;
        const drop = [];
        model.traverse((o) => {
            if (o.userData.flat) drop.push(o);
            if (o.userData.flatHidden) o.visible = true;
        });
        for (const o of drop) o.removeFromParent();
        scene.add(model);
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        if (box.isEmpty()) return null;
        const pad = 0.03;
        const x0 = box.min.x - pad, x1 = box.max.x + pad, z0 = box.min.z - pad, z1 = box.max.z + pad;

        const W = Math.max(64, Math.ceil(((x1 - x0) * FLAT_UTENSILS.detail) / 64) * 64);
        const H = Math.max(64, Math.ceil(((z1 - z0) * FLAT_UTENSILS.detail) / 64) * 64);
        // straight down, "up" on the picture = away across the table (-z), like the main camera
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        const hw = (W / FLAT_UTENSILS.detail) / 2, hh = (H / FLAT_UTENSILS.detail) / 2;
        const cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 1, 120);
        cam.position.set(cx, 60, cz); // (far up: one even tone, see utensils.js)
        cam.up.set(0, 0, -1);
        cam.lookAt(cx, 0, cz);
        cam.updateMatrixWorld(true);

        const rt = new THREE.RenderTarget(W, H, { samples: 4 });
        const prevTarget = renderer.getRenderTarget();
        const prevOut = renderer.getOutputRenderTarget();
        const prevClear = renderer.getClearAlpha();
        const prevColor = renderer.getClearColor(new THREE.Color());
        let pixels;
        try {
            renderer.setRenderTarget(rt);
            renderer.setOutputRenderTarget(rt); // same tone mapping + colour as the screen
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, cam);
        } finally {
            // put the screen back BEFORE waiting for the pixels: the main
            // loop keeps drawing meanwhile and must not draw into this picture
            renderer.setRenderTarget(prevTarget);
            renderer.setOutputRenderTarget(prevOut);
            renderer.setClearColor(prevColor, prevClear);
        }
        try {
            pixels = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
        } finally {
            rt.dispose();
        }
        const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, W * H * 4).slice();
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3]; // edges come back premultiplied
            if (a > 0 && a < 255) { const k = 255 / a; data[i] *= k; data[i + 1] *= k; data[i + 2] *= k; }
        }
        const pic = document.createElement('canvas');
        pic.width = W; pic.height = H;
        pic.getContext('2d').putImageData(new ImageData(data, W, H), 0, 0);
        return { canvas: pic, cx, cz, w: hw * 2, h: hh * 2, top: box.max.y };
    }

    // lay the picture (and its shadow) on the table in place of the model
    lay(card, { canvas, cx, cz, w, h, top }) {
        // hide the real model (it stays clickable)
        card.traverse((o) => {
            if (o.isMesh && !o.userData.flat) {
                o.userData.flatHidden = true;
                o.userData.flatShadow = o.castShadow;
                o.visible = false;
                o.castShadow = false;
            }
        });
        const map = new THREE.CanvasTexture(canvas);
        map.colorSpace = THREE.SRGBColorSpace;
        map.anisotropy = 4;
        const geo = new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2);
        // unlit: the picture already has its shading
        const pic = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
            map, transparent: true, alphaTest: 0.02, depthWrite: false, toneMapped: false,
        }));
        // the soft drop shadow: the same shape, dark and blurred
        // (a plain black picture with soft see-through edges: the same kind
        // of texture as the utensil picture. An alphaMap here broke the
        // paper plate's extra render pass in this three.js version)
        const sil = document.createElement('canvas');
        sil.width = canvas.width; sil.height = canvas.height;
        const sg = sil.getContext('2d');
        const shape = document.createElement('canvas');
        shape.width = canvas.width; shape.height = canvas.height;
        const shg = shape.getContext('2d');
        shg.drawImage(canvas, 0, 0);
        shg.globalCompositeOperation = 'source-in';
        shg.fillStyle = '#000';
        shg.fillRect(0, 0, shape.width, shape.height);
        sg.filter = `blur(${FLAT_UTENSILS.blur}px)`;
        sg.drawImage(shape, 0, 0);
        sg.filter = 'none';
        const shadow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
            map: new THREE.CanvasTexture(sil), transparent: true,
            opacity: FLAT_UTENSILS.shadow, depthWrite: false, toneMapped: false,
        }));
        for (const m of [pic, shadow]) { m.userData.flat = true; m.raycast = () => {}; }

        // the picture was taken with the model at its own scale, unturned:
        // as children of the card, undo the card's scale
        const s = card.scale;
        pic.scale.set(1 / s.x, 1 / s.y, 1 / s.z);
        pic.position.set(cx / s.x, (top + 0.002) / s.y, cz / s.z);
        pic.renderOrder = 3;
        // shadow: on the table, offset in the room's directions (undo the card's turn)
        const off = new THREE.Vector3(FLAT_UTENSILS.shadowX, 0, FLAT_UTENSILS.shadowZ).applyAxisAngle(new THREE.Vector3(0, 1, 0), -card.rotation.y);
        shadow.scale.copy(pic.scale);
        shadow.position.set((cx + off.x) / s.x, (0.001 - card.position.y) / s.y, (cz + off.z) / s.z);
        shadow.renderOrder = 1;
        card.add(pic, shadow);
        return { card, pic, shadow };
    }
}
