// ------------------------------------------------------------------
// PROJECT ONLY: what the utensils do.
//
// A utensil you pick up leaves the table and becomes the mouse cursor: a
// flat picture of the real 3D model (rendered once, when you pick it up),
// so it costs nothing per frame. It never dips or turns.
//   FORK   click: picks up ONE thing (the top pea or noodle under it).
//          click again: lets it go.
//   SPOON  click: scoops everything within its radius into a ball (peas
//          stay whole, noodles break where they leave the scoop), and
//          thins out the sauce there. click again: drops the ball.
//   KNIFE  click, hold and drag: a thin line follows the cursor and cuts
//          every noodle it crosses (never peas or sprinkles).
//
// GPU cost: a click reads the food's positions back from the GPU once
// (about 100 KB, a frame or two of waiting); holding food is one tiny pass
// over the peas each frame; the knife runs one pass over the noodle points
// only while it's moving. Nothing at all while you just move the cursor.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { buildKnife, restyleCutlery, cutlerySteel } from './cutlery.js';
import { Fn, If, instancedArray, instanceIndex, uniform, vec4 } from 'three/tsl';
import { drawUtensil } from '../cards.js';
import { MAP_N, MAP_HALF } from '../peas.js';

export const UTENSIL = {
    size: 230,         // cursor picture, px along its longest side
    tilt: 22,          // degrees the cursor picture leans (0 = straight up)
    shadow: 0.35,      // cursor drop shadow
    lift: 0.14,        // how high held food floats above where you point
    forkReach: 0.1,   // how close the fork has to be to pick something up
    spoonRadius: 0.13, // how much the spoon scoops
    sauceFade: 0.45,   // how much see-through the spoon leaves in the sauce (0 = none, 1 = all)
    knifeLine: '#2b2b2b',
    knifeWidth: 1.5,   // px
    knifeX: 1.43,      // where the knife lies on the table (between the fork and spoon)
    knifeZ: 0.4,       // ...and how far down (its end in line with theirs, near the bottom)
};

export class Utensils {
    constructor(game, noodles) {
        this.game = game;
        this.noodles = noodles;
        const { peas } = game;
        this.state = null;   // null | { tool: 'fork' | 'spoon', peas: bool, noodles: bool }
        this.pending = false;
        this.sprites = {};
        this.lastCut = null;
        this.rice = null;    // the rice (js/project/rice.js), set once it exists
        this.guard = null;   // the plate's height grid (js/project/plateguard.js), to tell on/off the plate
        this.jellos = null;  // the jellos (js/project/jello.js)
        this.anchovies = null; // the anchovies (js/project/anchovy.js)
        this.onions = null;    // the green onions (js/project/greenonion.js)

        // ---- peas in the fork/spoon: pinned to the cursor each frame ----
        this.peaHold = instancedArray(peas.count, 'vec4'); // w = 1 held, xyz offset from the cursor
        this.holdAt = uniform(new THREE.Vector3());
        this.peaPass = Fn(() => {
            const h = this.peaHold.element(instanceIndex);
            If(h.w.greaterThan(0.5).and(peas.pos.element(instanceIndex).w.greaterThan(0.5)), () => {
                peas.pos.element(instanceIndex).assign(vec4(this.holdAt.add(h.xyz), 1));
                peas.vel.element(instanceIndex).assign(vec4(0));
            });
        })().compute(peas.count);

        this.buildCursor();
        this.addKnife();

        game.utensils.custom = true;
        game.utensils.down = (e) => this.down(e);
        game.utensils.up = () => this.up();
    }

    get holding() { return !!this.state || this.pending; }

    // ---------------- the cursor picture ----------------
    // The picture is a flat square INSIDE the 3D scene, always facing the
    // camera and always the same size on screen. It sits just behind what
    // the utensil holds, so the scooped ball / the pea on the fork shows in
    // front of the spoon or fork, and food lying on the plate stays behind it.
    buildCursor() {
        const mat = new THREE.MeshBasicMaterial({
            transparent: true, depthTest: false, depthWrite: true, alphaTest: 0.35, toneMapped: false,
        });
        const quad = this.cursor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
        quad.renderOrder = 1; // after the plate and its sauce, before the food (the food then shows only where it's in front)
        quad.frustumCulled = false;
        quad.visible = false;
        this.game.scene.add(quad);
        this.ray = new THREE.Raycaster();

        // the knife's slice line: a flat overlay over the page
        const line = this.line = document.createElement('canvas');
        Object.assign(line.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '49' });
        document.body.appendChild(line);
        this.trail = [];
        this.trailFade = 0;

        const canvas = this.game.renderer.domElement;
        this.mouse = { x: 0, y: 0, over: false };
        window.addEventListener('pointermove', (e) => {
            this.mouse.x = e.clientX; this.mouse.y = e.clientY;
            if (this.knifeDown) this.trail.push([e.clientX, e.clientY]);
        });
        canvas.addEventListener('pointerenter', () => { this.mouse.over = true; });
        canvas.addEventListener('pointerleave', () => { this.mouse.over = false; });
        canvas.addEventListener('pointermove', () => { this.mouse.over = true; });
    }

    async sprite(type) {
        const paper = this.game.plate?.type === 'paper';
        const key = `${type}-${paper}-${UTENSIL.size}-${UTENSIL.tilt}`;
        if (!this.sprites[key]) {
            this.sprites[key] = renderSprite(this.game, type).catch((err) => {
                // couldn't render the model: use the flat drawing instead
                console.warn('utensil cursor: using the flat drawing', err);
                const c = drawUtensil(type);
                const h = UTENSIL.size, w = Math.round(h * c.width / c.height);
                return { canvas: c, w, h, hot: [w / 2, 4] };
            });
        }
        return this.sprites[key];
    }

    // ---------------- the knife on the table ----------------
    addKnife() {
        const { game } = this;
        // fork, knife and spoon after the reference photo (js/project/cutlery.js)
        const steel = cutlerySteel(game);
        restyleCutlery(game, steel);
        const knife = buildKnife(steel);
        this.knifeRest = { pos: new THREE.Vector3(UTENSIL.knifeX, 0.005, UTENSIL.knifeZ), rotY: 0.03 };
        game.addUtensil('knife', knife, this.knifeRest);
        this.knife = knife;
    }

    // ---------------- clicks ----------------
    // exactly where a click lands (the shared pointer is updated once a
    // frame, so on a quick click it can still be where the mouse just was)
    hitAt(e) {
        const { renderer, camera, plate, table } = this.game;
        if (!e) return this.game.pointer.hit;
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        this.ray.setFromCamera(ndc, camera);
        const targets = [plate?.decal, table].filter(Boolean);
        return this.ray.intersectObjects(targets, false)[0] ?? null;
    }

    down(e) {
        const { hand } = this.game;
        const tool = hand.id;
        if (e) { this.mouse.x = e.clientX; this.mouse.y = e.clientY; this.mouse.over = true; }
        const hit = this.hitAt(e);
        // put it back: click its empty spot on the table (or press Escape).
        // Anywhere else, the utensil works, on the plate or off it.
        if (!this.state && !this.pending && this.onRestSpot(tool, hit)) {
            this.game.putDownUtensil();
            return;
        }
        if (tool === 'knife') {
            this.knifeDown = true;
            this.trail = [[this.mouse.x, this.mouse.y]];
            this.trailFade = 1;
            this.lastCut = null;
            return;
        }
        if (this.pending) return;
        if (this.state) { this.release(); return; }
        // only food ON the plate can be picked up (spilled food on the
        // table stays where it is)
        if (!hit || hit.object !== this.game.plate?.decal) return;
        // jello first: the fork lifts any piece it clicks, the
        // spoon scoops some out
        if ((tool === 'fork' || tool === 'spoon') && this.jellos) {
            const got = this.jellos.grab(hit.point, tool, UTENSIL.spoonRadius);
            if (got === 'poked') return;
            if (got) {
                this.updateHoldAt();
                this.jellos.hold(got, this.holdAt.value);
                this.state = { tool, jello: got };
                return;
            }
        }
        // then anchovies: the fork or spoon lifts the piece it clicks
        if ((tool === 'fork' || tool === 'spoon') && this.anchovies) {
            const got = this.anchovies.grab(hit.point);
            if (got) {
                this.updateHoldAt();
                this.anchovies.hold(got, this.holdAt.value);
                this.state = { tool, anchovy: got };
                return;
            }
        }
        // then green onions: the spoon takes every piece in its bowl
        if (tool === 'spoon' && this.onions) {
            const got = this.onions.grabArea(hit.point, UTENSIL.spoonRadius);
            if (got) {
                this.updateHoldAt();
                this.onions.holdArea(got, this.holdAt.value);
                this.state = { tool, onions: got };
                return;
            }
        }
        // (the fork: the one piece it clicks)
        if (tool === 'fork' && this.onions) {
            const got = this.onions.grab(hit.point);
            if (got) {
                this.updateHoldAt();
                this.onions.hold(got, this.holdAt.value);
                this.state = { tool, onion: got };
                return;
            }
        }
        if (tool === 'fork') this.pick(hit, 'fork');
        if (tool === 'spoon') this.pick(hit, 'spoon');
    }

    // is the click on this utensil's own (empty) spot on the table?
    onRestSpot(tool, hit) {
        const card = this.game.cards[tool];
        if (!card || !hit || hit.object === this.game.plate?.decal) return false;
        const box = new THREE.Box3().setFromObject(card, true);
        box.expandByScalar(0.04);
        return hit.point.x > box.min.x && hit.point.x < box.max.x && hit.point.z > box.min.z && hit.point.z < box.max.z;
    }

    up() {
        this.knifeDown = false;
        this.lastCut = null;
        this.jellos?.endCut(); // a knife stroke that didn't go through leaves no mark
        this.onions?.endCut();
    }

    // read the food back from the GPU and choose what the click takes
    async pick(hit, tool) {
        const { game, noodles } = this;
        const { peas, renderer } = game;
        this.pending = true;
        const center = new THREE.Vector2(hit.point.x, hit.point.z);
        if (tool === 'spoon') this.fadeSauce(hit);
        // the spoon digs into the rice right away (at most its depth)
        const rice = tool === 'spoon' && this.rice ? this.rice.dig(hit.point, UTENSIL.spoonRadius) : 0;
        try {
            const [pp, np] = await Promise.all([
                renderer.getArrayBufferAsync(peas.pos.value).then((b) => new Float32Array(b)),
                noodles.active ? noodles.read(renderer) : Promise.resolve(null),
            ]);
            if (game.hand.id !== tool) { // put down while waiting
                if (rice) this.rice.place(hit.point, rice, UTENSIL.spoonRadius);
                return;
            }
            // anything lying off the plate is left alone
            const offPlate = (arr, i) => !this.onPlate(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2]);
            const hide = (arr) => { if (arr) for (let i = 0; i < arr.length / 4; i++) if (offPlate(arr, i)) arr[i * 4 + 3] = 0; };
            hide(pp); hide(np);
            const peaHold = new Float32Array(peas.count * 4);
            const noodleHold = np ? new Float32Array(np.length) : null;
            let gotPeas = 0, gotNoodles = 0;

            if (tool === 'fork') {
                // the top thing under the fork
                let best = null;
                const consider = (arr, i, kind) => {
                    if (arr[i * 4 + 3] < 0.5) return;
                    const d = Math.hypot(arr[i * 4] - center.x, arr[i * 4 + 2] - center.y);
                    if (d > UTENSIL.forkReach) return;
                    const score = arr[i * 4 + 1] - d * 0.5; // higher up wins, then closer
                    if (!best || score > best.score) best = { kind, i, score };
                };
                for (let i = 0; i < peas.count; i++) consider(pp, i, 'pea');
                if (np) for (let i = 0; i < np.length / 4; i++) consider(np, i, 'noodle');
                if (best?.kind === 'pea') { peaHold[best.i * 4 + 3] = 1; gotPeas = 1; }
                if (best?.kind === 'noodle') { noodleHold[best.i * 4 + 3] = 1; gotNoodles = 1; }
            } else {
                // everything in the scoop
                const R = UTENSIL.spoonRadius;
                const inScoop = (arr, i) => arr[i * 4 + 3] > 0.5 &&
                    Math.hypot(arr[i * 4] - center.x, arr[i * 4 + 2] - center.y) < R;
                const peaIds = [];
                for (let i = 0; i < peas.count; i++) if (inScoop(pp, i)) peaIds.push(i);
                // peas: packed into a ball (closest to the click in the middle)
                peaIds.sort((a, b) => Math.hypot(pp[a * 4] - center.x, pp[a * 4 + 2] - center.y) -
                    Math.hypot(pp[b * 4] - center.x, pp[b * 4 + 2] - center.y));
                const spots = ballSpots(peaIds.length, peas.u.radius.value * 2.15);
                const ballR = spots.radius;
                peaIds.forEach((id, k) => {
                    const s = spots[k];
                    peaHold.set([s.x, s.y + ballR, s.z, 1], id * 4);
                });
                gotPeas = peaIds.length;
                // noodle points: squeezed into the same ball, in their own shape
                if (np) {
                    const ids = [];
                    for (let i = 0; i < np.length / 4; i++) if (inScoop(np, i)) ids.push(i);
                    if (ids.length) {
                        let minY = Infinity;
                        for (const i of ids) minY = Math.min(minY, np[i * 4 + 1]);
                        const squeeze = Math.min(0.75, Math.max(ballR, 0.06) / R);
                        for (const i of ids) {
                            noodleHold.set([
                                (np[i * 4] - center.x) * squeeze,
                                (np[i * 4 + 1] - minY) * 0.6 + ballR * 0.6,
                                (np[i * 4 + 2] - center.y) * squeeze, 1,
                            ], i * 4);
                        }
                    }
                    gotNoodles = ids.length;
                }
            }

            if (gotPeas) this.uploadPeas(peaHold);
            if (gotNoodles) noodles.setHold(noodleHold, renderer, tool === 'spoon'); // spoon: break at the edge
            if (gotPeas || gotNoodles || rice) {
                this.updateHoldAt();
                this.state = { tool, peas: !!gotPeas, noodles: !!gotNoodles, rice };
            }
        } finally {
            this.pending = false;
        }
    }

    // is this world point over the plate? (the plate's measured height
    // grid is 0 wherever there's no plate)
    onPlate(x, y, z) {
        const g = this.guard?.plateGrid;
        if (!g) return true;
        const L = new THREE.Vector3(x, y, z).applyMatrix4(this.guard.toLocal.value);
        const cell = (MAP_HALF * 2) / (MAP_N - 1);
        const gx = Math.round((L.x + MAP_HALF) / cell), gz = Math.round((L.z + MAP_HALF) / cell);
        if (gx < 0 || gz < 0 || gx >= MAP_N || gz >= MAP_N) return false;
        return g[gz * MAP_N + gx] > 0.001;
    }

    uploadPeas(arr) {
        this.peaHold.value.array.set(arr);
        this.peaHold.value.needsUpdate = true;
    }

    // let go: everything falls from where it is
    release() {
        const s = this.state;
        if (!s) return;
        if (s.peas) this.uploadPeas(new Float32Array(this.game.peas.count * 4));
        if (s.noodles) this.noodles.setHold(new Float32Array(this.noodles.hold.value.array.length), this.game.renderer);
        if (s.jello) this.jellos.drop(s.jello, this.game.pointer.hit?.point ?? null);
        if (s.anchovy) this.anchovies.drop(s.anchovy, this.game.pointer.hit?.point ?? null);
        if (s.onion) this.onions.drop(s.onion, this.game.pointer.hit?.point ?? null);
        if (s.onions) this.onions.dropArea(s.onions, this.game.pointer.hit?.point ?? null);
        if (s.rice) {
            // the spoonful goes back down as a mound, under the spoon
            const at = this.game.pointer.hit?.point ?? this.holdAt.value;
            this.rice.place(at, s.rice, UTENSIL.spoonRadius);
            this.rice.hideBall();
        }
        this.state = null;
    }

    // the spoon leaves the sauce thinner where it scooped (it doesn't take
    // it all): rubs out part of the sauce layer's colour and thickness
    fadeSauce(hit) {
        const { game } = this;
        const { sauce } = game;
        const plate = game.plate;
        if (!plate || hit.object !== plate.decal || !hit.uv || UTENSIL.sauceFade <= 0) return;
        const r = UTENSIL.spoonRadius / (2 * plate.radius);
        const rub = (ctx, canvas, amount) => {
            const S = canvas.width;
            const x = hit.uv.x * S, y = (1 - hit.uv.y) * S, rr = r * S;
            const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
            g.addColorStop(0, `rgba(0,0,0,${amount})`);
            g.addColorStop(0.7, `rgba(0,0,0,${amount * 0.8})`);
            g.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.save();
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, rr, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        };
        rub(sauce.color, sauce.colorCanvas, UTENSIL.sauceFade);
        rub(sauce.height, sauce.heightCanvas, UTENSIL.sauceFade);
        if (sauce.speckCanvas) rub(sauce.speckCanvas.getContext('2d'), sauce.speckCanvas, UTENSIL.sauceFade); // pesto bits
        sauce.dirty = true;
    }

    // the point in the air under the cursor where held food floats: on the
    // line from the camera through the pointer, so it stays right on the
    // fork tip / spoon bowl wherever you point
    updateHoldAt() {
        const { camera, pointer } = this.game;
        const hit = pointer.hit;
        if (!hit) return;
        const cam = camera.getWorldPosition(new THREE.Vector3());
        const p = hit.point;
        const y = p.y + UTENSIL.lift;
        const s = (y - cam.y) / (p.y - cam.y || 1e-6);
        const at = cam.clone().lerp(p, s);
        this.holdAt.value.copy(at);
        this.noodles.u.holdAt.value.copy(at);
    }

    // ---------------- every frame (after the plate's tilt, before the
    // noodles and the pea display) ----------------
    update() {
        const { game } = this;
        const { hand, pointer, renderer } = game;
        const tool = hand.kind === 'utensil' ? hand.id : null;

        // put the utensil down (or swapped it): drop what it held
        if (this.state && tool !== this.state.tool) this.release();

        if (this.state) {
            this.updateHoldAt();
            if (this.state.peas) renderer.compute(this.peaPass);
            if (this.state.rice) this.rice.showBall(this.state.rice, this.holdAt.value);
            if (this.state.jello) this.jellos.hold(this.state.jello, this.holdAt.value);
            if (this.state.anchovy) this.anchovies.hold(this.state.anchovy, this.holdAt.value);
            if (this.state.onion) this.onions.hold(this.state.onion, this.holdAt.value);
            if (this.state.onions) this.onions.holdArea(this.state.onions, this.holdAt.value);
        }

        // knife: cut along the stroke since last frame
        // (only on the plate: a stroke off the plate cuts nothing)
        if (tool === 'knife' && this.knifeDown && pointer.hit?.object === game.plate?.decal) {
            const now = new THREE.Vector2(pointer.hit.point.x, pointer.hit.point.z);
            if (this.lastCut && now.distanceTo(this.lastCut) > 0.002) {
                this.noodles.cut(renderer, this.lastCut, now);
                this.rice?.groove(this.lastCut3, pointer.hit.point); // a groove in the rice too
                this.jellos?.cut(this.lastCut3, pointer.hit.point);  // and slice jello
                this.anchovies?.cut(this.lastCut3, pointer.hit.point); // and anchovies (never the head)
                this.onions?.cut(this.lastCut3, pointer.hit.point);    // and green onions (across, along, rings)
            }
            if (!this.lastCut || now.distanceTo(this.lastCut) > 0.002) {
                this.lastCut = now;
                this.lastCut3 = pointer.hit.point.clone();
            }
        } else if (tool === 'knife') {
            if (this.lastCut) { this.jellos?.endCut(); this.onions?.endCut(); }
            this.lastCut = null; // left the plate: start the next cut afresh
        }

        this.drawCursor(tool);
        this.drawTrail();
    }

    drawCursor(tool) {
        const quad = this.cursor;
        const { game } = this;
        const show = tool && this.mouse.over && game.flow.state !== 'served';
        if (!show) { quad.visible = false; this.cursorFor = null; return; }
        const key = `${tool}-${game.plate?.type === 'paper'}-${UTENSIL.size}-${UTENSIL.tilt}-${UTENSIL.shadow}`;
        if (this.cursorFor !== key) {
            this.cursorFor = key;
            quad.visible = false;
            this.sp = null;
            this.sprite(tool).then((sp) => {
                if (this.cursorFor !== key || !sp) return;
                const tex = new THREE.CanvasTexture(withShadow(sp));
                tex.colorSpace = THREE.SRGBColorSpace;
                quad.material.map?.dispose();
                quad.material.map = tex;
                quad.material.needsUpdate = true;
                this.sp = sp;
            });
        }
        const sp = this.sp;
        if (!sp) return;

        // the line from the camera through the mouse
        const { camera, renderer, pointer } = game;
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(((this.mouse.x - rect.left) / rect.width) * 2 - 1, -((this.mouse.y - rect.top) / rect.height) * 2 + 1);
        camera.updateMatrixWorld();
        this.ray.setFromCamera(ndc, camera);
        const { origin, direction } = this.ray.ray;
        // anchor: below the held food on that line (so the food is in front)
        const y = (pointer.hit?.point.y ?? 0) + UTENSIL.lift * 0.4;
        const s = Math.abs(direction.y) > 1e-4 ? (y - origin.y) / direction.y : 3;
        const anchor = origin.clone().addScaledVector(direction, Math.max(s, 0.1));
        // size: so one picture pixel = one screen pixel at that distance
        const depth = anchor.clone().applyMatrix4(camera.matrixWorldInverse).z * -1;
        const perPx = (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / rect.height;
        const W = sp.fullW, H = sp.fullH;
        quad.quaternion.copy(camera.quaternion);
        quad.scale.set(W * perPx, H * perPx, 1);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        quad.position.copy(anchor)
            .addScaledVector(right, (W / 2 - sp.hot[0]) * perPx)
            .addScaledVector(up, (sp.hot[1] - H / 2) * perPx);
        quad.visible = true;
    }

    drawTrail() {
        const c = this.line;
        if (!this.knifeDown) this.trailFade = Math.max(0, this.trailFade - 0.06);
        if (c.width !== innerWidth || c.height !== innerHeight) { c.width = innerWidth; c.height = innerHeight; }
        const ctx = c.getContext('2d');
        if (!this.trailDrawn && this.trailFade <= 0) return;
        ctx.clearRect(0, 0, c.width, c.height);
        this.trailDrawn = this.trailFade > 0;
        if (this.trail.length < 2 || this.trailFade <= 0) return;
        ctx.globalAlpha = this.trailFade;
        ctx.strokeStyle = UTENSIL.knifeLine;
        ctx.lineWidth = UTENSIL.knifeWidth;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(...this.trail[0]);
        for (const p of this.trail) ctx.lineTo(...p);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }

    clearSprites() { this.sprites = {}; this.cursorFor = null; }

    // put the knife back where the slider says
    placeKnife() { this.knifeRest.pos.set(UTENSIL.knifeX, 0.005, UTENSIL.knifeZ); }
}

// the picture plus a soft drop shadow (down and to the right), so the
// flat utensil reads as lifted off the table
function withShadow(sp) {
    const pad = 28;
    const c = document.createElement('canvas');
    c.width = sp.w + pad; c.height = sp.h + pad;
    const ctx = c.getContext('2d');
    ctx.filter = `drop-shadow(10px 14px 8px rgba(0,0,0,${UTENSIL.shadow}))`;
    ctx.drawImage(sp.canvas, 0, 0, sp.w, sp.h);
    sp.fullW = c.width; sp.fullH = c.height;
    return c;
}

// a ball of n spots `gap` apart (closest-packed, the middle first)
function ballSpots(n, gap) {
    const out = [];
    const k = Math.ceil(Math.cbrt(n)) + 2;
    for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) for (let l = -k; l <= k; l++) {
        if ((i + j + l) % 2 !== 0) continue; // face-centred cubic: the tightest packing
        const s = gap / Math.SQRT2;
        out.push(new THREE.Vector3(i * s, j * s, l * s));
    }
    out.sort((a, b) => a.length() - b.length());
    const spots = out.slice(0, n);
    spots.radius = spots.length ? spots[spots.length - 1].length() + gap / 2 : 0;
    return spots;
}

// ---------------- render a utensil once into a picture ----------------
// The real model (with whatever material it has right now: steel, or
// plastic beside the paper plate), lit by the same HDRI, seen from above
// and a little to the side so it reads as 3D. The renderer draws it into
// a small off-screen texture, reads the pixels back once, and it becomes a
// plain <img>. Cost: one small render when you first pick a utensil up.
async function renderSprite(game, type) {
    const { renderer, scene: mainScene, cards } = game;
    const src = cards[type];
    if (!src) return null;

    const scene = new THREE.Scene();
    scene.environment = mainScene.environment;
    scene.environmentIntensity = mainScene.environmentIntensity;
    scene.environmentRotation.copy(mainScene.environmentRotation);
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(-1, 3, -1);
    scene.add(sun);

    const holder = new THREE.Group();
    const model = src.clone(true);
    model.visible = true;
    // the table copy may be a flat picture (js/project/flatutensils.js):
    // draw the real model, not the picture
    const flat = [];
    model.traverse((o) => { if (o.userData.flat) flat.push(o); if (o.userData.flatHidden) o.visible = true; });
    for (const o of flat) o.removeFromParent();
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    holder.add(model);
    scene.add(holder);

    // where the "business end" is: the end toward -z (the tip). The
    // spoon's hot spot is its bowl, a bit in from the tip.
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const len = box.max.z - box.min.z;
    const into = { fork: 0.03, spoon: 0.13, knife: 0.12 }[type] ?? 0.05;
    const hot = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, box.min.z + len * into);

    // lean it: tip up and to the left, handle down to the right
    holder.rotation.y = THREE.MathUtils.degToRad(UTENSIL.tilt);
    holder.updateMatrixWorld(true);

    // a camera straight above: flat, like the drawings (no side showing).
    // Far up, so the steel reads as one even tone (the shading works out
    // its view direction as if from a point, which would fade the handle)
    const cam = new THREE.OrthographicCamera();
    cam.position.set(0, 60, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    // fit the frame around the model
    const corners = [];
    const b = new THREE.Box3().setFromObject(holder);
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        corners.push(new THREE.Vector3(x, y, z).applyMatrix4(cam.matrixWorldInverse));
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of corners) { x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x); y0 = Math.min(y0, c.y); y1 = Math.max(y1, c.y); }
    const pad = 0.04 * Math.max(x1 - x0, y1 - y0);
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    Object.assign(cam, { left: x0, right: x1, top: y1, bottom: y0, near: 1, far: 120 });
    cam.updateProjectionMatrix();

    // on-screen size, and the texture at 2x for crisp edges (widths a
    // multiple of 64 px, which the GPU read-back needs)
    const aspect = (x1 - x0) / (y1 - y0);
    const w = aspect >= 1 ? UTENSIL.size : Math.round(UTENSIL.size * aspect);
    const h = aspect >= 1 ? Math.round(UTENSIL.size / aspect) : UTENSIL.size;
    const W = Math.ceil((w * 2) / 64) * 64, H = Math.ceil((h * 2) / 64) * 64;
    // keep the frame's shape matching the texture's
    const sx = (W / (w * 2)), sy = (H / (h * 2));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hw = (x1 - x0) / 2 * sx, hh = (y1 - y0) / 2 * sy;
    Object.assign(cam, { left: cx - hw, right: cx + hw, top: cy + hh, bottom: cy - hh });
    cam.updateProjectionMatrix();

    const rt = new THREE.RenderTarget(W, H, { samples: 4 });
    const prevTarget = renderer.getRenderTarget();
    const prevOut = renderer.getOutputRenderTarget();
    const prevClear = renderer.getClearAlpha();
    const prevColor = renderer.getClearColor(new THREE.Color());
    let pixels;
    try {
        renderer.setRenderTarget(rt);
        renderer.setOutputRenderTarget(rt); // so it gets the same tone mapping + colour as the screen
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(scene, cam);
        pixels = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
    } finally {
        renderer.setRenderTarget(prevTarget);
        renderer.setOutputRenderTarget(prevOut);
        renderer.setClearColor(prevColor, prevClear);
        rt.dispose();
    }

    // pixels -> a picture
    const big = document.createElement('canvas');
    big.width = W; big.height = H;
    const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, W * H * 4).slice();
    for (let i = 0; i < data.length; i += 4) {
        // the edges come back premultiplied (colour already faded by alpha)
        const a = data[i + 3];
        if (a > 0 && a < 255) { const k = 255 / a; data[i] *= k; data[i + 1] *= k; data[i + 2] *= k; }
    }
    const img = new ImageData(data, W, H);
    big.getContext('2d').putImageData(img, 0, 0);
    const out = document.createElement('canvas');
    out.width = Math.round(W / 2); out.height = Math.round(H / 2);
    const ctx = out.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(big, 0, 0, out.width, out.height);

    // where the hot spot lands in the picture
    const v = hot.clone().applyMatrix4(holder.matrixWorld).project(cam);
    const hotPx = [(v.x + 1) / 2 * out.width, (1 - v.y) / 2 * out.height];
    return { canvas: out, w: out.width, h: out.height, hot: hotPx };
}
