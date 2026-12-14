// ------------------------------------------------------------------
// PROJECT ONLY: the napkin.
//
// A flat paper napkin (a photo, assets/project/textures/napkin.jpg) lies
// on the table above the fork, knife and spoon, no wider than the three of
// them together. Click it to pick it up: it becomes the cursor, held by its
// top-left corner, leaning (a fixed angle, turned about that corner). Click its empty spot on the table to put it back.
//
// Its only job: wiping sauce off, like Photoshop's eraser, at the corner
// you hold. Press and drag:
//   slow  = a small, hard-edged pencil eraser that takes it all off
//   fast  = a wider, soft, blurry eraser that only takes some off
// It wipes the sauce on the plate and the sauce on top of any food (rice,
// jello, anchovies, green onions, peas, noodles), but never moves or
// changes the food itself.
//
// GPU cost: tiny. The napkin on the table is one flat picture with no
// lighting (plus a soft painted shadow); the held napkin is the same kind
// of flat cursor picture as the fork / spoon. Wiping is CPU canvas work on
// the sauce layer, plus one small pass over the peas' and noodles' sauce
// coats per frame, only while you're wiping.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { Fn, If, instanceIndex, uniform, vec2, vec4, float, length, clamp, max, dot, smoothstep } from 'three/tsl';
import { WIPE } from './foodsauce.js';

export const NAPKIN = {
    width: 0.76,       // part of the fork + knife + spoon's width together (1 = just as wide)
    gap: 0.06,         // space between the utensils' top ends and the napkin
    contrast: 3,       // how strongly the paper's texture shows (1 = the photo as it is)
    tone: 222,         // the napkin's overall grey after that (0..255, 255 = white)
    shadow: 0.35,      // its soft drop shadow
    tilt: -18,         // degrees the held napkin leans (from its top-left corner; fixed)
    slow: 200,         // px/s: this slow or slower = the hard pencil eraser
    fast: 1600,        // px/s: this fast or faster = the light, blurry eraser
    hardR: 0.022,      // eraser radius when slow (table units; the plate is 2 across)
    softR: 0.085,      // ...when fast
    hardEdge: 0.9,     // slow: how much of the eraser is solid (1 = a sharp edge)
    softEdge: 0.05,    // fast: (0 = fades from the middle out)
    softTake: 0.3,     // fast: how much of the sauce one pass takes off (slow takes all of it)
};

const TEX = 'assets/project/textures/napkin.jpg';

export class Napkin {
    constructor(game, utensils, noodles) {
        this.game = game;
        this.utensils = utensils;
        this.noodles = noodles;
        this.size = 0.5;
        this.speed = 0;
        this.last = null;       // last wipe spot { uv, x, z }
        this.lastMouse = null;
        this.lastT = performance.now();

        // the photo with its texture made stronger, once (CPU, at load):
        // one picture for the napkin on the table and the held one
        // (the napkin on the table stays hidden until that picture is ready)
        this.image = new Image();
        this.image.src = TEX;
        this.ready = this.image.decode().then(() => this.strengthen()).catch(() => {});

        this.buildCard();
        this.buildWipePasses();

        // the held napkin's cursor picture (js/project/utensils.js draws it)
        utensils.customSprites ??= {};
        utensils.customSprites.napkin = () => this.sprite();

        game.onFrame((dt) => this.update(dt));
        // letting go mid-stroke: wipe the last bit, up to where it was let go
        // (the frame loop only sees the stroke while the button is down)
        game.renderer.domElement.addEventListener('pointerup', (e) => {
            const plate = game.plate;
            if (!this.last || game.hand.id !== 'napkin' || !plate) return;
            const hit = utensils.hitAt(e);
            if (hit?.object === plate.decal && hit.uv) this.wipe(this.last, { uv: hit.uv.clone(), x: hit.point.x, z: hit.point.z });
            this.last = null;
        });
    }

    // ---- on the table ----
    buildCard() {
        const { game } = this;
        const card = this.card = new THREE.Group();
        // unlit: the photo already has its light
        const mat = this.mat = new THREE.MeshBasicMaterial({ toneMapped: false });
        const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
        const mesh = this.mesh = new THREE.Mesh(geo, mat);
        mesh.visible = false;
        mesh.renderOrder = 2;
        // soft shadow: a dark square with blurry edges, a little down and right
        const sc = document.createElement('canvas');
        sc.width = sc.height = 128;
        const g = sc.getContext('2d');
        g.filter = 'blur(6px)';
        g.fillStyle = '#000';
        g.fillRect(16, 16, 96, 96);
        const shadow = this.shadow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
            map: new THREE.CanvasTexture(sc), transparent: true, opacity: NAPKIN.shadow, depthWrite: false, toneMapped: false,
        }));
        shadow.renderOrder = 1;
        shadow.raycast = () => {};
        // (flat: the flat-utensil pictures and the plastic cutlery leave it alone)
        mesh.userData.flat = shadow.userData.flat = true;
        card.add(shadow, mesh);
        this.rest = { pos: new THREE.Vector3(1.45, 0.003, -1.1), rotY: 0 };
        this.place();
        card.position.copy(this.rest.pos);
        game.addUtensil('napkin', card, this.rest);
    }

    // above the fork, knife and spoon (narrower than the three together),
    // its left edge in line with the fork's
    place() {
        const { cards } = this.game;
        const box = new THREE.Box3();
        for (const t of ['fork', 'knife', 'spoon']) if (cards[t]) box.expandByObject(cards[t]);
        if (box.isEmpty()) return;
        // (its left edge lines up with the fork's)
        // (the fork's real shape: not its flat picture, which has a margin)
        const fork = new THREE.Box3();
        cards.fork?.updateMatrixWorld(true);
        cards.fork?.traverse((o) => { if (o.isMesh && !o.userData.flat) fork.expandByObject(o); });
        if (fork.isEmpty()) fork.copy(box);
        const S = (box.max.x - box.min.x) * NAPKIN.width;
        this.size = S;
        this.mesh.scale.set(S, 1, S);
        // (the shadow picture has a soft border: 128 px for 96 px of napkin)
        this.shadow.scale.set(S * 128 / 96, 1, S * 128 / 96);
        this.shadow.position.set(0.012, -0.002, 0.016);
        // (main.js adds its own shift for longer plates to every utensil's spot)
        const shift = this.game.plateExtent.x - 1;
        this.rest.pos.set(fork.min.x + S / 2 - shift, 0.003, box.min.z - NAPKIN.gap - S / 2);
    }

    // stretch the photo's light and dark around its own average (the
    // embossed dots and the paper's grain stand out), then set its tone
    strengthen() {
        const img = this.image, W = img.naturalWidth, H = img.naturalHeight;
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const im = g.getImageData(0, 0, W, H), d = im.data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
        const mean = sum / (d.length / 4);
        for (let i = 0; i < d.length; i += 4) {
            for (let k = 0; k < 3; k++) d[i + k] = NAPKIN.tone + (d[i + k] - mean) * NAPKIN.contrast;
        }
        g.putImageData(im, 0, 0);
        this.pic = c;
        // a new texture each time (changing a texture's picture size in place
        // stops the WebGPU renderer drawing; this only runs at load or when
        // the texture setting is changed)
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        this.mat.map = tex;
        this.mat.needsUpdate = true;
        this.mesh.visible = true;
        this.utensils.clearSprites?.(); // (the held picture is made again from it)
    }

    // ---- held: the cursor picture, hanging from its top-left corner ----
    async sprite() {
        await this.ready;
        const N = 360;
        const c = document.createElement('canvas');
        c.width = c.height = N;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(this.pic, 0, 0, N, N);
        const self = this;
        return {
            canvas: c, w: N, h: N, hot: [0, 0], onTop: true,
            get world() { return self.size; }, // drawn as big as the napkin on the table
            angle: () => THREE.MathUtils.degToRad(NAPKIN.tilt),
        };
    }

    // ---- wiping the peas' and noodles' sauce coats (GPU) ----
    buildWipePasses() {
        const { peas } = this.game;
        this.u = {
            a: uniform(new THREE.Vector2()), b: uniform(new THREE.Vector2()),
            r: uniform(0.05), edge: uniform(0.5), take: uniform(1),
        };
        const u = this.u;
        // how much to take off at (x, z): along the stroke from a to b
        // (`size`: the pea's / noodle's own radius: touching it is enough)
        const amount = (p, size) => {
            const ab = u.b.sub(u.a);
            const t = clamp(dot(p.sub(u.a), ab).div(max(dot(ab, ab), 1e-8)), 0, 1);
            const d = max(length(p.sub(u.a.add(ab.mul(t)))).sub(size), 0);
            return float(1).sub(smoothstep(u.r.mul(u.edge), u.r, d)).mul(u.take);
        };
        const pass = (pos, coat, count, size) => Fn(() => {
            const P = pos.element(instanceIndex);
            const C = coat.element(instanceIndex);
            If(P.w.greaterThan(0.5).and(C.w.greaterThan(0)), () => {
                const k = amount(vec2(P.x, P.z), size);
                C.assign(vec4(C.xyz, C.w.mul(float(1).sub(k))));
            });
        })().compute(count);
        this.peaPass = pass(peas.pos, peas.coat, peas.count, peas.u.radius);
        const nn = this.noodles;
        this.noodlePass = nn ? pass(nn.pos, nn.coat, nn.coat.value.count, nn.u.radius) : null;
    }

    // ---- every frame ----
    update(dt) {
        const { game } = this;
        const { hand, pointer } = game;
        this.place();
        this.shadow.material.opacity = NAPKIN.shadow;

        // the mouse's speed (screen px a second), smoothed
        const now = performance.now();
        const step = Math.max((now - this.lastT) / 1000, 1e-3);
        this.lastT = now;
        const m = this.utensils.mouse;
        if (this.lastMouse) {
            const dx = m.x - this.lastMouse[0], dy = m.y - this.lastMouse[1];
            this.speed += (Math.hypot(dx, dy) / step - this.speed) * Math.min(1, step * 12);
        }
        this.lastMouse = [m.x, m.y];


        // wiping: the napkin held, pressed down, on the plate
        const held = hand.kind === 'utensil' && hand.id === 'napkin';
        const plate = game.plate;
        const hit = pointer.hit;
        if (!held || !pointer.down || !plate || hit?.object !== plate.decal || !hit.uv) { this.last = null; return; }
        const at = { uv: hit.uv.clone(), x: hit.point.x, z: hit.point.z };
        const from = this.last ?? at;
        this.last = at;
        this.wipe(from, at);
    }

    // slow -> hard pencil, fast -> light blurry brush
    feel() {
        const h = 1 - THREE.MathUtils.smoothstep(this.speed, NAPKIN.slow, NAPKIN.fast); // 1 = hard
        const L = THREE.MathUtils.lerp;
        return { r: L(NAPKIN.softR, NAPKIN.hardR, h), edge: L(NAPKIN.softEdge, NAPKIN.hardEdge, h), take: L(NAPKIN.softTake, 1, h) };
    }

    wipe(a, b) {
        const { game } = this;
        const { sauce, renderer } = game;
        const plate = game.plate;
        const { r, edge, take } = this.feel();
        const rUV = r / (2 * plate.radius);

        // the plate's sauce layer: dabs along the stroke. Each spot gets about
        // 1 / spacing dabs, so each dab takes a share (together: `take`)
        const spacing = 0.2;
        const per = 1 - Math.pow(1 - Math.min(take, 0.999), spacing * 2);
        const du = b.uv.x - a.uv.x, dv = b.uv.y - a.uv.y;
        const len = Math.hypot(du, dv);
        const fresh = a === b;
        const n = fresh ? 1 : Math.max(1, Math.ceil(len / (rUV * spacing)));
        if (!fresh && len < 1e-6) return; // holding still: nothing more comes off
        const ctxs = [[sauce.color, sauce.colorCanvas], [sauce.height, sauce.heightCanvas]];
        if (sauce.speckCanvas) ctxs.push([sauce.speckCanvas.getContext('2d'), sauce.speckCanvas]); // pesto bits
        for (let i = fresh ? 0 : 1; i <= n; i++) {
            const t = fresh ? 1 : i / n;
            const u = a.uv.x + du * t, v = a.uv.y + dv * t;
            for (const [ctx, canvas] of ctxs) eraseDab(ctx, canvas, u, v, rUV, edge, per);
        }
        sauce.dirty = true;

        // sauce on top of food (rice, jello, fish, onions): fewer, wider-spaced
        // wipes (each one updates that food), each a share of `take` too
        const fs = 0.5;
        const fper = 1 - Math.pow(1 - Math.min(take, 0.999), fs);
        const fn = fresh ? 1 : Math.max(1, Math.ceil(len / (rUV * fs)));
        WIPE.k = fper;
        try {
            for (let i = fresh ? 0 : 1; i <= fn; i++) {
                const t = fresh ? 1 : i / fn;
                sauce.onWipe?.(a.uv.x + du * t, a.uv.y + dv * t, rUV);
            }
        } finally { WIPE.k = 1; }

        // peas and noodles: one pass each along the whole stroke
        const u = this.u;
        u.a.value.set(a.x, a.z); u.b.value.set(b.x, b.z);
        u.r.value = r; u.edge.value = edge;
        // (a short move takes a share: together, a pass over it takes `take`;
        // the hard eraser takes it all at once)
        u.take.value = take >= 0.999 ? 1 : 1 - Math.pow(1 - take, fresh ? 0.5 : Math.min(1, len / (rUV * 2)));
        renderer.compute(this.peaPass);
        if (this.noodlePass && this.noodles.active !== false) renderer.compute(this.noodlePass);
    }
}

// rub out a round spot of a sauce picture: solid out to `edge` of the
// radius, then fading to nothing at the radius; `take` = how much
function eraseDab(ctx, canvas, u, v, r, edge, take) {
    const S = canvas.width;
    const x = u * S, y = (1 - v) * S, rr = Math.max(r * S, 0.5);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
    g.addColorStop(0, `rgba(0,0,0,${take})`);
    g.addColorStop(Math.min(edge, 0.98), `rgba(0,0,0,${take})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rr, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}
