// ------------------------------------------------------------------
// PROJECT ONLY: code here runs only on final/ (the ongoing final
// project). The mini game never loads this file.
//
// `game` is the shared scene's API (see the bottom of js/main.js).
// Things that should be in BOTH the project and the mini game belong in
// the shared files (js/*.js), not here.
// ------------------------------------------------------------------
import { PLATTER, buildPlatter } from './platter.js';
import { PAPER, PLASTIC, buildPaperPlate, refreshPaperTextures } from './paperplate.js';
import { BOWL, buildBowl, updateGlaze } from './bowl.js';
import { NOODLES, Noodles } from './noodles.js';
import { PlateGuard } from './plateguard.js';
import { PEA_GUARD, PeaGuard } from './peaguard.js';
import { PEA_FENCE, PeaFence } from './peafence.js';
import { ANCHOVY, Anchovies } from './anchovy.js';
import { GREEN_ONION, GreenOnions } from './greenonion.js';
import { FLAT_UTENSILS, FlatUtensils } from './flatutensils.js';
import { UTENSIL, Utensils } from './utensils.js';
import { RICE, Rice } from './rice.js';
import { JELLO, JELLO_COLORS, Jellos } from './jello.js';
import { addStain } from './stain.js';
import * as THREE from 'three/webgpu';
import { texture, max, min, pow } from 'three/tsl';

export function start(game) {
    // food only moves when you move something: no random fidgets or
    // table bumps from the mood machine (you can still switch it back on
    // in the panel: kitchen -> mood)
    game.params.mood.enabled = false;
    game.pane.refresh();

    // no intro text printed on the plate in the project (the mini game
    // keeps its own). To bring it back, delete this line.
    game.intro.slides.length = 0;

    addSauceLook(game);
    addSteelPlatter(game);
    addPaperPlate(game);
    addBowl(game);
    addStain(game).catch((err) => console.warn('title stain:', err));
    // the controls panel is hidden for now (set SHOW_PANEL to true to bring it back)
    if (!SHOW_PANEL) document.getElementById('pane')?.style.setProperty('display', 'none');
    // no title / prompt / "rendering with" text over the table (the stain is the title)
    document.getElementById('title')?.style.setProperty('display', 'none');
    const rest = addResting(game);

    // keeps food out of the plate (js/project/plateguard.js): measures each
    // new plate, and follows its tilt every frame (before the food uses it)
    const guard = new PlateGuard();
    let measured;
    game.onFrame(() => {
        if (game.plate !== measured) { measured = game.plate; guard.setPlate(measured); }
    });
    rest.afterTilt(() => guard.setFrame(game.plate));
    // the utensils move what they hold before the noodles step and before
    // the peas are drawn (made below, once the noodles exist)
    let utensils = null;
    rest.afterTilt(() => utensils?.update());

    const noodles = addNoodles(game, rest, guard);
    rest.watch(() => noodles.busy);
    utensils = addUtensils(game, noodles);
    addFlatUtensils(game);
    rest.watch(() => utensils.holding);
    utensils.rice = addRice(game, guard);
    utensils.guard = guard; // utensils only touch food on the plate
    utensils.jellos = addJellos(game, rest, guard, utensils.rice);
    utensils.anchovies = addAnchovies(game, rest, guard, utensils.rice, utensils.jellos.fence);
    utensils.onions = addGreenOnions(game, rest, guard, utensils.rice, utensils.jellos.fence);
    addSauceOnFood(game, utensils.rice, [utensils.jellos, utensils.anchovies, utensils.onions]);
    addPeaGuard(game, rest, guard);
}

// ---- the fork, spoon and knife (js/project/utensils.js) ----
// held utensil = a cursor picture; fork picks one thing up, spoon scoops
// a ball, knife slices noodles. The old push/sauce grooves are off here.
function addUtensils(game, noodles) {
    const utensils = new Utensils(game, noodles);
    const f = game.pane.kitchen.addFolder({ title: 'utensils', expanded: false });
    const cursor = f.addFolder({ title: 'cursor' });
    cursor.addBinding(UTENSIL, 'size', { label: 'size (px)', min: 80, max: 400, step: 1 });
    cursor.addBinding(UTENSIL, 'tilt', { label: 'lean', min: -60, max: 60 });
    cursor.addBinding(UTENSIL, 'shadow', { min: 0, max: 0.8 });
    cursor.on('change', () => utensils.clearSprites());
    f.addBinding(UTENSIL, 'lift', { label: 'hold height', min: 0.03, max: 0.5 });
    f.addBinding(UTENSIL, 'forkReach', { label: 'fork reach', min: 0.02, max: 0.2 });
    f.addBinding(UTENSIL, 'spoonRadius', { label: 'spoon radius', min: 0.04, max: 0.35 });
    f.addBinding(UTENSIL, 'sauceFade', { label: 'spoon thins sauce', min: 0, max: 1 });
    f.addBinding(UTENSIL, 'knifeLine', { label: 'knife line' });
    f.addBinding(UTENSIL, 'knifeWidth', { label: 'knife line px', min: 0.5, max: 4 });
    f.addBinding(UTENSIL, 'knifeX', { label: 'knife on table x', min: 1.1, max: 2.6 }).on('change', () => utensils.placeKnife());
    f.addBinding(UTENSIL, 'knifeZ', { label: 'knife on table z', min: -0.6, max: 0.8 }).on('change', () => utensils.placeKnife());
    const copy = f.addButton({ title: 'copy settings' });
    copy.on('click', () => copySettings(copy, 'UTENSIL', UTENSIL, 'utensils.js'));
    game.utensilTools = utensils; // for poking at from the console
    return utensils;
}

// ---- sauce: softer, flatter look (project only) ----
// The sauce is a painted layer with a bumpy "normal map" made from how
// thick it is. Here: less bump (less light/dark contrast), and the
// thickness is blurred before the bumps are made, so the sauce reads as a
// few smooth blobs instead of lots of sharp little ridges (the "low poly"
// look for a painted layer: fewer, softer shapes).
// GPU cost: none. The blur is a small CPU canvas step, only while painting.
export const SAUCE_LOOK = {
    bump: 1.1,    // how 3D the sauce looks (the shared default is 3)
    smooth: 6,    // px of blur on the sauce's thickness: higher = softer, blobbier
    level: 0.35,  // stacked sauce levels off at about this thickness (no steep piles,
                  // so no deep dark edges or bright shiny peaks); 1 = no limit
    shine: 0.25,  // how much glossier thick sauce gets (the shared default is 0.6)
    ketchup: '#a0100a', // project ketchup colour (deep red)
    spreadTime: 3,      // paper plate: seconds fresh sauce keeps spreading, then it stops
    spread: 6,          // paper plate: how far it blurs outward each half second (px)
    minRough: 0.45, // never shinier than this: below ~0.3 the sauce turns into a
                    // mirror of the room (hard white highlights + near-black reflections)
};
// the pesto brush (see addSauceLook): oil wash + solid bits
// the Tweakpane controls panel: hidden until it's wanted again
const SHOW_PANEL = false;

export const PESTO = {
    on: true,
    oilColor: "#b8ba09",
    oil: 0.367,
    blobs: 6,
    specks: 15.978,
    speckSize: 2.293,
    clump: 0.652,
    nut: "#efe7cc",
    spacing: 0.328,
    taper: 0.667,
    speedThin: 0.5,
};

function addSauceLook(game) {
    const { sauce, params, pane } = game;
    params.sauce.normalStrength = SAUCE_LOOK.bump;
    params.sauce.gloss = SAUCE_LOOK.shine;
    // a deep tomato red: the shared ketchup (#c8321e) is an orange-red, and
    // the renderer's colour curve pushes bright reds a little more orange.
    // (Change it any time: kitchen tab -> sauce -> ketchup.)
    params.sauce.colors.ketchup = SAUCE_LOOK.ketchup;
    pane.refresh();

    // after the sauce makes its shine map: raise anything too glossy up to
    // `minRough` (a 'lighten' fill = the larger of the two, per pixel)
    const matte = () => {
        const c = sauce.roughCanvas, ctx = c.getContext('2d');
        ctx.save();
        ctx.globalCompositeOperation = 'lighten';
        const g = Math.round(SAUCE_LOOK.minRough * 255);
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.restore();
    };

    const soft = document.createElement('canvas');
    const real = sauce.heightCanvas;
    soft.width = real.width; soft.height = real.height;
    const sctx = soft.getContext('2d', { willReadFrequently: true });
    const update = sauce.update.bind(sauce);
    sauce.update = (strength, gloss) => {
        const changed = sauce.dirty || strength !== sauce.lastStrength || gloss !== sauce.lastGloss;
        if (!changed) return update(strength, gloss);
        if (SAUCE_LOOK.smooth <= 0 && SAUCE_LOOK.level >= 1) { update(strength, gloss); matte(); return; }
        sctx.clearRect(0, 0, soft.width, soft.height);
        sctx.filter = SAUCE_LOOK.smooth > 0 ? `blur(${SAUCE_LOOK.smooth}px)` : 'none';
        sctx.drawImage(real, 0, 0);
        sctx.filter = 'none';
        // level off thick stacks: thin sauce is unchanged, thick sauce
        // eases toward a flat top (the thickness is the alpha channel)
        if (SAUCE_LOOK.level < 1) {
            const img = sctx.getImageData(0, 0, soft.width, soft.height);
            const d = img.data;
            const top = 255 * Math.max(SAUCE_LOOK.level, 0.02);
            for (let i = 3; i < d.length; i += 4) if (d[i]) d[i] = top * (1 - Math.exp(-d[i] / top));
            sctx.putImageData(img, 0, 0);
        }
        sauce.heightCanvas = soft; // make the bumps from the blurred copy
        try { update(strength, gloss); } finally { sauce.heightCanvas = real; }
        matte();
    };

    const f = pane.kitchen.addFolder({ title: 'sauce look', expanded: false });
    f.addBinding(SAUCE_LOOK, 'bump', { label: 'shading', min: 0, max: 5 })
        .on('change', () => { params.sauce.normalStrength = SAUCE_LOOK.bump; pane.refresh(); });
    f.addBinding(SAUCE_LOOK, 'smooth', { label: 'smoothness', min: 0, max: 20, step: 1 })
        .on('change', () => { sauce.dirty = true; });
    f.addBinding(SAUCE_LOOK, 'level', { label: 'level off stacks', min: 0.05, max: 1 })
        .on('change', () => { sauce.dirty = true; });
    f.addBinding(SAUCE_LOOK, 'shine', { label: 'thick = shinier', min: 0, max: 1 })
        .on('change', () => { params.sauce.gloss = SAUCE_LOOK.shine; pane.refresh(); });
    f.addBinding(SAUCE_LOOK, 'spreadTime', { label: 'paper: spread for (s)', min: 0, max: 10 });
    f.addBinding(SAUCE_LOOK, 'spread', { label: 'paper: spread blur', min: 0, max: 10 });
    f.addBinding(SAUCE_LOOK, 'minRough', { label: 'least rough', min: 0, max: 1 })
        .on('change', () => { sauce.dirty = true; });
    const copy = f.addButton({ title: 'copy settings' });
    copy.on('click', () => copySettings(copy, 'SAUCE_LOOK', SAUCE_LOOK, 'project.js'));

    // ---- soft sauce edges keep their colour (no dark rim) ----
    // The shared sauce layer is one picture: colour + how see-through.
    // Soaking (paper plate) and the spoon make lots of nearly see-through
    // pixels, and at 8 bits the colour of a nearly invisible pixel rounds to
    // black; soaking stacks those over and over into a black rim.
    // So here the COLOUR lives in its own always-solid "ink" picture (every
    // dab is also stamped there, solid, a bit wider; it creeps outward as
    // the sauce soaks), and the sauce picture is only used for how
    // see-through each spot is. Shown = ink colour x sauce see-through:
    // spread or thinned sauce is the same colour, just lighter.
    // GPU cost: none (two quick image copies on the CPU canvas while the
    // sauce changes; the texture is the same size as before).
    const S = sauce.colorCanvas.width;
    const ink = document.createElement('canvas');
    ink.width = ink.height = S;
    const ictx = ink.getContext('2d');
    // ---- paper plate soaking: a short, soft blur, then it stops ----
    // Fresh sauce is "wet" (its own mask, stamped with every dab). While
    // wet, each soak step (every half second, paper plate only) blurs the
    // sauce a little where it's wet: it spreads outward and the spread
    // part gets more see-through toward its edge, like ink in paper. The
    // wetness dries over `spreadTime` seconds, and then that sauce never
    // moves again. New sauce is wet again (only where you paint).
    const wet = document.createElement('canvas');
    wet.width = wet.height = S;
    const wctx = wet.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = S;
    const tctx = tmp.getContext('2d');

    // ---- pesto: an oily, speckled brush (like a textured brush preset) ----
    // Real pesto is mostly oil (see-through, yellow-green) with bits of
    // basil, nuts and cheese in it. So a pesto dab is:
    //   - a thin, uneven oil wash: a few soft blobs at random, each faint,
    //     so the edge is irregular and it only builds up where you go over
    //     it again
    //   - specks: little solid bits (several greens, some clumps, the odd
    //     pale nut or dark fleck) on their own layer, drawn on top
    // Along a stroke the brush starts thin and swells (taper), and a fast
    // stroke is thinner than a slow one (like pen pressure). Holding still
    // doesn't keep pouring oil.
    // GPU cost: none extra (CPU canvas drawing while you paint; same
    // sauce texture as before).
    const specks = document.createElement('canvas');
    specks.width = specks.height = S;
    const kctx = specks.getContext('2d');
    sauce.speckCanvas = specks; // (the spoon thins these too)
    const isPesto = (opts) => opts.mode === 'paint' && PESTO.on && opts.color === params.sauce.colors.pesto;
    const rgba = (hex, a) => {
        const c = new THREE.Color(hex);
        return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`;
    };
    const jitter = (hex, amount) => {
        const c = new THREE.Color(hex);
        const k = 1 + (Math.random() * 2 - 1) * amount;
        return `rgb(${Math.min(255, Math.round(c.r * 255 * k))},${Math.min(255, Math.round(c.g * 255 * k))},${Math.min(255, Math.round(c.b * 255 * k))})`;
    };
    const blob = (ctx, x, y, r, inner, outer) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, inner);
        g.addColorStop(0.55, inner);
        g.addColorStop(1, outer);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    };
    const dot = (ctx, x, y, r, color) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        // a little lumpy, not a perfect circle
        const n = 7, rot = Math.random() * 6.28;
        for (let k = 0; k <= n; k++) {
            const a = rot + (k / n) * Math.PI * 2, rr = r * (0.7 + Math.random() * 0.5);
            const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
            if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.fill();
    };

    const pestoDab = (u, v, radius, opts) => {
        sauce.onPaint?.(u, v, radius, opts?.color ?? PESTO.oilColor);
        const x = u * S, y = (1 - v) * S, R = radius * S;
        // oil: how see-through each spot is (sauce picture)...
        const c = sauce.color;
        c.globalCompositeOperation = 'source-over';
        for (let k = 0; k < PESTO.blobs; k++) {
            const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * R * 0.6;
            const br = R * (0.35 + Math.random() * 0.45);
            const al = PESTO.oil * (0.35 + Math.random() * 0.65);
            blob(c, x + Math.cos(a) * d, y + Math.sin(a) * d, br, rgba(PESTO.oilColor, al), rgba(PESTO.oilColor, 0));
        }
        // ...its colour (ink picture, solid)
        ictx.fillStyle = PESTO.oilColor;
        ictx.beginPath();
        ictx.arc(x, y, R * 1.4, 0, Math.PI * 2);
        ictx.fill();
        // fresh = wet (paper plate soaking)
        wctx.fillStyle = '#fff';
        wctx.beginPath();
        wctx.arc(x, y, R * 1.3, 0, Math.PI * 2);
        wctx.fill();
        // a thin, smooth film of height (oil is flat and shiny), bits raised
        const H = sauce.heightCanvas.width / S, h = sauce.height;
        h.globalCompositeOperation = 'source-over';
        blob(h, x * H, y * H, R * H, `rgba(255,255,255,${opts.thickness * 0.12})`, 'rgba(255,255,255,0)');
        // specks: solid bits, more in the middle of the dab
        // (patchy: most dabs get a few bits, now and then a dab gets lots)
        const count = Math.round(PESTO.specks * (R / 40) ** 2 * Math.random() ** 2 * 3);
        for (let k = 0; k < count; k++) {
            const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * R * 0.9;
            const sx = x + Math.cos(a) * d, sy = y + Math.sin(a) * d;
            const size = PESTO.speckSize * (0.4 + Math.random() ** 3 * 2.2);
            const roll = Math.random();
            const color = roll < 0.03 ? jitter(PESTO.nut, 0.05)
                : roll < 0.08 ? jitter('#1c2e10', 0.2)
                : jitter(params.sauce.colors.pesto, 0.35);
            if (Math.random() < PESTO.clump) {
                // a clump: a few bits stuck together
                const m = 3 + Math.floor(Math.random() * 4);
                for (let j = 0; j < m; j++) dot(kctx, sx + (Math.random() - 0.5) * size * 2.5, sy + (Math.random() - 0.5) * size * 2.5, size * (0.6 + Math.random() * 0.6), color);
            } else {
                dot(kctx, sx, sy, size, color);
            }
            h.fillStyle = `rgba(255,255,255,${opts.thickness * 0.25})`;
            h.beginPath();
            h.arc(sx * H, sy * H, Math.max(1, size * H * 1.2), 0, Math.PI * 2);
            h.fill();
        }
        sauce.dirty = true;
    };

    // the pesto stroke: spacing, taper at the start, thinner when fast
    const stroke = { len: 0, last: null };
    const line = sauce.line.bind(sauce);
    sauce.line = (a, b, opts) => {
        if (!isPesto(opts)) { stroke.last = null; return line(a, b, opts); }
        const fresh = !stroke.last || stroke.last.x !== a.x || stroke.last.y !== a.y;
        if (fresh) stroke.len = 0;
        stroke.last = { x: b.x, y: b.y };
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (!fresh && d < 1e-6) return; // holding still: no more oil
        const speed = d / opts.radius; // brush widths moved this frame
        const thin = 1 / (1 + speed * PESTO.speedThin);
        const steps = Math.max(1, Math.ceil(d / (opts.radius * PESTO.spacing)));
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            stroke.len += d / steps;
            const taper = Math.min(1, PESTO.taper + (1 - PESTO.taper) * stroke.len / (opts.radius * 6));
            pestoDab(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, opts.radius * taper * thin, opts);
        }
    };

    // a plate change clears the bits too
    const reset = sauce.reset.bind(sauce);
    sauce.reset = (...args) => { kctx.clearRect(0, 0, S, S); stroke.last = null; return reset(...args); };

    const pf = pane.kitchen.addFolder({ title: 'pesto brush', expanded: false });
    pf.addBinding(PESTO, 'on', { label: 'oily pesto brush' });
    pf.addBinding(PESTO, 'oilColor', { label: 'oil colour' });
    pf.addBinding(PESTO, 'oil', { label: 'oil (more = less see-through)', min: 0.02, max: 0.6 });
    pf.addBinding(PESTO, 'blobs', { label: 'unevenness', min: 1, max: 8, step: 1 });
    pf.addBinding(PESTO, 'specks', { label: 'green bits', min: 0, max: 30 });
    pf.addBinding(PESTO, 'speckSize', { label: 'bit size', min: 0.5, max: 8 });
    pf.addBinding(PESTO, 'clump', { label: 'clumps', min: 0, max: 1 });
    pf.addBinding(PESTO, 'nut', { label: 'nut colour' });
    pf.addBinding(PESTO, 'spacing', { label: 'stamp spacing', min: 0.1, max: 1.5 });
    pf.addBinding(PESTO, 'taper', { label: 'start thickness', min: 0.1, max: 1 });
    pf.addBinding(PESTO, 'speedThin', { label: 'thinner when fast', min: 0, max: 2 });
    const pcopy = pf.addButton({ title: 'copy pesto settings' });
    pcopy.on('click', () => copySettings(pcopy, 'PESTO', PESTO, 'project.js'));

    const stamp = sauce.stamp.bind(sauce);
    sauce.stamp = (u, v, opts) => {
        stamp(u, v, opts);
        const x = u * S, y = (1 - v) * S, r = opts.radius * S;
        // another sauce (or wiping) covers the pesto bits under it
        kctx.save();
        kctx.globalCompositeOperation = 'destination-out';
        kctx.beginPath();
        kctx.arc(x, y, r, 0, Math.PI * 2);
        kctx.fill();
        kctx.restore();
        if (opts.mode === 'erase') { sauce.onWipe?.(u, v, opts.radius); return; } // (wipes the food too)
        sauce.onPaint?.(u, v, opts.radius, opts.color); // (the rice, jello, fish, onions: sauce on top of them)
        ictx.fillStyle = opts.color;
        ictx.beginPath();
        ictx.arc(x, y, r * 1.4, 0, Math.PI * 2);
        ictx.fill();
        wctx.fillStyle = '#fff';
        wctx.beginPath();
        wctx.arc(x, y, r * 1.3, 0, Math.PI * 2);
        wctx.fill();
    };

    // blur `canvas` toward a blurred copy of itself, only where it's wet:
    // result = sharp x (1 - wet) + blurred x wet
    const blurWhereWet = (canvas, px) => {
        const ctx = canvas.getContext('2d');
        tctx.globalCompositeOperation = 'copy';
        tctx.filter = `blur(${px}px)`;
        tctx.drawImage(canvas, 0, 0);
        tctx.filter = 'none';
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(wet, 0, 0);
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.drawImage(wet, 0, 0);
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(tmp, 0, 0);
        ctx.restore();
    };

    sauce.soak = () => {
        const steps = Math.max(1, SAUCE_LOOK.spreadTime / 0.5); // (main.js soaks every 0.5 s)
        const px = SAUCE_LOOK.spread;
        if (px > 0) {
            blurWhereWet(sauce.colorCanvas, px);
            blurWhereWet(sauce.heightCanvas, px);
            // the ink keeps ahead of the spread (solid copies nudged outward,
            // tucked under what's there, so colours never mix into grey)
            ictx.save();
            ictx.globalCompositeOperation = 'destination-over';
            for (const [dx, dy] of [[px, 0], [-px, 0], [0, px], [0, -px]]) ictx.drawImage(ink, dx, dy);
            ictx.restore();
        }
        // the wet area follows the spread a little, and dries
        wctx.save();
        wctx.globalCompositeOperation = 'copy';
        wctx.filter = `blur(${Math.max(px, 1) * 0.5}px)`;
        wctx.drawImage(wet, 0, 0);
        wctx.restore();
        wctx.save();
        wctx.globalCompositeOperation = 'destination-out';
        wctx.fillStyle = `rgba(0,0,0,${Math.min(1, 1.2 / steps)})`;
        wctx.fillRect(0, 0, S, S);
        wctx.restore();
        sauce.dirty = true;
    };
    const shown = document.createElement('canvas');
    shown.width = shown.height = S;
    const sctx2 = shown.getContext('2d');
    const compose = () => {
        sctx2.globalCompositeOperation = 'copy';
        sctx2.drawImage(ink, 0, 0);
        sctx2.globalCompositeOperation = 'destination-in'; // keep the ink only as solid as the sauce
        sctx2.drawImage(sauce.colorCanvas, 0, 0);
        sctx2.globalCompositeOperation = 'source-over';
        sctx2.drawImage(specks, 0, 0); // pesto bits, solid, on top
        shownTex.needsUpdate = true;
    };
    const shownTex = new THREE.CanvasTexture(shown);
    shownTex.colorSpace = THREE.SRGBColorSpace;
    shownTex.premultiplyAlpha = true; // (so the GPU's smoothing can't pull black in either)
    shownTex.anisotropy = 4;
    sauce.shownTex = shownTex; // the rice reads it too (sauce on top of rice)
    const update2 = sauce.update;
    sauce.update = (strength, gloss) => {
        const changed = sauce.dirty;
        update2(strength, gloss);
        if (changed) compose();
    };
    const tex = texture(shownTex);
    let ours = null;
    game.onFrame(() => {
        const plate = game.plate;
        if (!plate?.decal || plate.decal.material === ours) return;
        const old = plate.decal.material;
        ours?.dispose();
        const m = ours = new THREE.MeshStandardNodeMaterial({
            normalMap: sauce.normalTexture, roughnessMap: sauce.roughTexture, roughness: 1,
            transparent: true, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: old.polygonOffsetFactor ?? -2, polygonOffsetUnits: old.polygonOffsetUnits ?? -2,
        });
        // (the texture is sRGB: the GPU decodes the scaled colour before we see
        // it, so the scale comes back as alpha^2.2, not alpha)
        m.colorNode = min(tex.rgb.div(max(pow(tex.a, 2.2), 0.0001)), 1);
        m.opacityNode = tex.a;
        plate.decal.material = m;
    });

    // the peas too: drawn after the sauce layer, so it never paints over them
    game.peas.mesh.material.transparent = true;
    game.peas.mesh.material.depthWrite = true;
    game.peas.mesh.renderOrder = 2;
}

// ---- peas never show inside the plate (js/project/peaguard.js) ----
function addPeaGuard(game, rest, guard) {
    const peaGuard = new PeaGuard(game.peas, guard);
    // runs every frame after the peas (and the noodles) move
    rest.afterTilt((renderer) => peaGuard.step(renderer));

    const f = game.pane.kitchen.addFolder({ title: 'peas: no clipping', expanded: false });
    f.addBinding(PEA_GUARD, 'on', { label: 'keep out of plate' });
    f.addBinding(PEA_GUARD, 'gap', { label: 'plate gap', min: 0, max: 0.02 });
    f.on('change', () => peaGuard.apply());
    game.peaGuard = peaGuard; // for poking at from the console
}

// ---- resting: food stays still until you move something ----
// "moving something" = the mouse is down on the table (dropping food,
// pushing with a utensil, painting sauce) or the plate is tilted.
// When that stops, the food gets `settle` seconds with damping turned up
// (so it slows to a stop instead of freezing mid-roll), then the physics
// pauses completely until you touch something again.
export const REST = {
    on: true,
    settle: 1.2,   // seconds to come to a stop
    calm: 6,       // how much extra damping while settling
};

function addResting(game) {
    const { peas, pointer, pane } = game;
    const state = { asleep: false, calm: 0, quiet: 0, busy: [], late: [] };
    state.watch = (fn) => state.busy.push(fn);
    // things to run right after the peas step: by then the plate's tilt
    // for this frame is applied (the noodles need it to stay out of the plate)
    state.afterTilt = (fn) => state.late.push(fn);

    game.onFrame((dt) => {
        const tilted = peas.u.tiltSlope.value.lengthSq() > 1e-8;
        const moving = pointer.down || tilted || state.busy.some((fn) => fn());
        state.quiet = (!REST.on || moving) ? 0 : state.quiet + dt;
        state.calm = REST.on ? Math.min(1, state.quiet / Math.max(REST.settle, 0.01)) : 0;
        state.asleep = REST.on && state.quiet >= REST.settle;
    });

    // the peas: js/main.js sets their dt and damping every frame right
    // before stepping them, so adjust those at that moment
    const step = peas.step.bind(peas);
    peas.step = (renderer) => {
        if (state.asleep) peas.u.dt.value = 0; // paused: nothing moves
        else peas.u.damping.value *= 1 + REST.calm * state.calm;
        step(renderer);
        for (const fn of state.late) fn(renderer);
    };

    const f = pane.kitchen.addFolder({ title: 'food resting', expanded: false });
    f.addBinding(REST, 'on', { label: 'stay still' });
    f.addBinding(REST, 'settle', { label: 'settle time', min: 0.2, max: 4 });
    f.addBinding(REST, 'calm', { label: 'settle damping', min: 0, max: 20 });
    f.addBinding(state, 'asleep', { readonly: true, label: 'resting now' });
    return state;
}

// ---- the steel oval platter: a tray button + panel sliders ----
function addSteelPlatter(game) {
    const { sauce, pane } = game;

    // a "steel platter" button in the tray's plate section
    game.addPlate('platter', 'steel platter', (s) => buildPlatter(s, PLATTER));

    // sliders: kitchen tab -> "steel platter"
    const kitchen = pane.kitchen ?? pane; // the panel's kitchen tab
    const f = kitchen.addFolder({ title: 'steel platter', expanded: false });

    // shape: rebuilding the platter (it also clears its food), so wait
    // until the slider stops moving for a moment
    let rebuild = null;
    const reshape = () => {
        clearTimeout(rebuild);
        rebuild = setTimeout(() => {
            if (game.plate?.type === 'platter') game.setPlate('platter');
        }, 150);
    };
    const shape = f.addFolder({ title: 'shape' });
    shape.addBinding(PLATTER, 'length', { min: 1.4, max: 3.0 });
    shape.addBinding(PLATTER, 'width', { min: 1.0, max: 2.2 });
    shape.addBinding(PLATTER, 'scallops', { min: 0, max: 24, step: 2 });
    shape.addBinding(PLATTER, 'scallopDepth', { label: 'scallop depth', min: 0, max: 0.12 });
    shape.addBinding(PLATTER, 'scallopSharpness', { label: 'notch sharpness', min: 1, max: 10 });
    shape.addBinding(PLATTER, 'rimWidth', { label: 'rim width', min: 0.05, max: 0.45 });
    shape.addBinding(PLATTER, 'rimHeight', { label: 'rim height', min: 0.03, max: 0.2 });
    shape.addBinding(PLATTER, 'wallWidth', { label: 'wall width', min: 0.01, max: 0.2 });
    shape.addBinding(PLATTER, 'wellHeight', { label: 'well height', min: 0.005, max: 0.08 });
    shape.addBinding(PLATTER, 'lipHeight', { label: 'lip height', min: 0, max: 0.04 });
    shape.addBinding(PLATTER, 'lipInset', { label: 'lip inset', min: 0.005, max: 0.08 });
    shape.addBinding(PLATTER, 'lobeDent', { label: 'lobe dent', min: 0, max: 0.04 });
    shape.on('change', reshape);

    // metal: changes live, no rebuild
    const metal = f.addFolder({ title: 'metal' });
    metal.addBinding(PLATTER, 'color');
    metal.addBinding(PLATTER, 'roughness', { min: 0, max: 1 });
    metal.addBinding(PLATTER, 'brushed', { min: 0, max: 1 });
    metal.on('change', () => {
        const m = game.plate?.type === 'platter' ? game.plate.steel : null;
        if (!m) return;
        m.color.set(PLATTER.color);
        m.roughness = PLATTER.roughness;
        m.anisotropy = PLATTER.brushed;
    });

    // copy the numbers to paste over PLATTER in js/project/platter.js
    const copy = f.addButton({ title: 'copy platter settings' });
    copy.on('click', async () => {
        const r = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
        const text = `export const PLATTER = {\n${Object.entries(PLATTER).map(([k, v]) => `    ${k}: ${JSON.stringify(r(v))},`).join('\n')}\n};`;
        try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked */ }
        console.log(text);
        copy.title = 'copied! paste over PLATTER in platter.js';
        setTimeout(() => { copy.title = 'copy platter settings'; }, 2500);
    });
}

// copy a settings object as code, to paste over it in its file
async function copySettings(btn, name, obj, file) {
    const r = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
    const text = `export const ${name} = {\n${Object.entries(obj).map(([k, v]) => `    ${k}: ${JSON.stringify(r(v))},`).join('\n')}\n};`;
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked */ }
    console.log(text);
    const old = btn.title;
    btn.title = `copied! paste over ${name} in ${file}`;
    setTimeout(() => { btn.title = old; }, 2500);
}

// ---- the paper plate: the tray's "paper plate" button now builds this
// one (photo colour + creases), with panel sliders ----
function addPaperPlate(game) {
    const { pane } = game;
    game.addPlate('paper', 'paper plate', (s) => buildPaperPlate(s, PAPER));

    const kitchen = pane.kitchen ?? pane;
    const f = kitchen.addFolder({ title: 'paper plate', expanded: false });
    const isPaper = () => game.plate?.type === 'paper';

    // shape: rebuilds the plate (clears its food) once the slider settles
    let rebuild = null;
    const reshape = () => {
        clearTimeout(rebuild);
        rebuild = setTimeout(() => { if (isPaper()) game.setPlate('paper'); }, 150);
    };
    const shape = f.addFolder({ title: 'shape' });
    shape.addBinding(PAPER, 'wellRadius', { label: 'well size', min: 0.3, max: 0.8 });
    shape.addBinding(PAPER, 'wellHeight', { label: 'well height', min: 0, max: 0.03 });
    shape.addBinding(PAPER, 'rimStart', { label: 'rim starts', min: 0.6, max: 0.97 });
    shape.addBinding(PAPER, 'rimHeight', { label: 'rim height', min: 0.02, max: 0.2 });
    shape.addBinding(PAPER, 'edgeDrop', { label: 'edge roll', min: 0, max: 0.04 });
    shape.addBinding(PAPER, 'pleats', { min: 0, max: 120, step: 1 });
    shape.addBinding(PAPER, 'pleatDepth', { label: 'pleat depth', min: 0, max: 0.015 });
    shape.addBinding(PAPER, 'edgeWobble', { label: 'edge wobble', min: 0, max: 0.03 });
    shape.on('change', reshape);

    // photo: re-reads the picture (a quick redo of the two textures)
    let redo = null;
    const rephoto = () => {
        clearTimeout(redo);
        redo = setTimeout(() => refreshPaperTextures(PAPER), 60);
    };
    const pic = f.addFolder({ title: 'photo' });
    pic.addBinding(PAPER, 'photoX', { label: 'photo x', min: 0.3, max: 0.7 });
    pic.addBinding(PAPER, 'photoY', { label: 'photo y', min: 0.3, max: 0.7 });
    pic.addBinding(PAPER, 'photoSize', { label: 'photo size', min: 0.25, max: 0.6 });
    pic.addBinding(PAPER, 'photoTurn', { label: 'photo turn', min: -180, max: 180 });
    pic.addBinding(PAPER, 'photoColor', { label: 'photo colour', min: 0, max: 1 });
    pic.addBinding(PAPER, 'flatten', { label: 'remove photo light', min: 0, max: 1 });
    pic.addBinding(PAPER, 'creaseDetail', { label: 'crease detail', min: 2, max: 40, step: 1 });
    pic.addBinding(PAPER, 'creaseSoften', { label: 'crease soften', min: 0, max: 4, step: 1 });
    pic.on('change', rephoto);

    // paper: changes live
    const look = f.addFolder({ title: 'paper' });
    look.addBinding(PAPER, 'creases', { label: 'crease depth', min: -4, max: 4 });
    look.addBinding(PAPER, 'color');
    look.addBinding(PAPER, 'roughness', { min: 0, max: 1 });
    look.on('change', () => {
        const m = isPaper() ? game.plate.paper : null;
        if (!m) return;
        m.normalScale.set(PAPER.creases, PAPER.creases);
        m.color.set(PAPER.color);
        m.roughness = PAPER.roughness;
    });

    // plastic cutlery: the fork and spoon swap to white plastic while the
    // paper plate is out, and back to steel for every other plate
    const plastic = new game.THREE.MeshPhysicalMaterial({ side: game.THREE.DoubleSide, metalness: 0 });
    const applyPlastic = () => {
        plastic.color.set(PLASTIC.color);
        plastic.roughness = PLASTIC.roughness;
        plastic.clearcoat = PLASTIC.gloss;
        plastic.clearcoatRoughness = 0.25;
        plastic.sheen = PLASTIC.sheen;
        plastic.sheenColor.set('#ffffff');
        plastic.sheenRoughness = 0.6;
    };
    applyPlastic();
    let wasPaper = null;
    game.onFrame(() => {
        const paper = isPaper();
        if (paper === wasPaper) return;
        wasPaper = paper;
        for (const card of Object.values(game.cards)) {
            card.traverse((o) => {
                if (!o.isMesh || o.userData.flat) return; // (not the flat pictures)
                o.userData.steel ??= o.material; // remember its own material
                o.material = paper ? plastic : o.userData.steel;
            });
        }
    });
    const cut = f.addFolder({ title: 'plastic cutlery' });
    cut.addBinding(PLASTIC, 'color');
    cut.addBinding(PLASTIC, 'roughness', { min: 0, max: 1 });
    cut.addBinding(PLASTIC, 'gloss', { min: 0, max: 1 });
    cut.addBinding(PLASTIC, 'sheen', { label: 'milky edge', min: 0, max: 1 });
    cut.on('change', applyPlastic);
    const copyCut = cut.addButton({ title: 'copy cutlery settings' });
    copyCut.on('click', () => copySettings(copyCut, 'PLASTIC', PLASTIC, 'paperplate.js'));

    const copy = f.addButton({ title: 'copy paper plate settings' });
    copy.on('click', () => copySettings(copy, 'PAPER', PAPER, 'paperplate.js'));
}

// ---- the handmade bowl: the tray's "bowl" button now builds this one ----
function addBowl(game) {
    const { pane } = game;
    game.addPlate('bowl', 'bowl', (s) => buildBowl(s, BOWL));

    const kitchen = pane.kitchen ?? pane;
    const f = kitchen.addFolder({ title: 'bowl', expanded: false });

    // shape: rebuilds the bowl (clears its food) once the slider settles
    let rebuild = null;
    const reshape = () => {
        clearTimeout(rebuild);
        rebuild = setTimeout(() => { if (game.plate?.type === 'bowl') game.setPlate('bowl'); }, 150);
    };
    const shape = f.addFolder({ title: 'shape' });
    shape.addBinding(BOWL, 'radius', { min: 0.6, max: 1.1 });
    shape.addBinding(BOWL, 'height', { min: 0.2, max: 0.8 });
    shape.addBinding(BOWL, 'wall', { label: 'wall thickness', min: 0.02, max: 0.1 });
    shape.addBinding(BOWL, 'flat', { label: 'flat bottom', min: 0, max: 0.5 });
    shape.addBinding(BOWL, 'footRadius', { label: 'foot size', min: 0.2, max: 0.6 });
    shape.addBinding(BOWL, 'footHeight', { label: 'foot height', min: 0.02, max: 0.15 });
    shape.addBinding(BOWL, 'wobble', { label: 'out of round', min: 0, max: 0.06 });
    shape.addBinding(BOWL, 'rimWave', { label: 'rim wave', min: 0, max: 0.04 });
    shape.addBinding(BOWL, 'lean', { min: 0, max: 0.05 });
    shape.addBinding(BOWL, 'seed', { label: 'handmade seed', min: 0, max: 20, step: 1 });
    shape.on('change', reshape);

    // glaze: all live
    const g = f.addFolder({ title: 'glaze' });
    g.addBinding(BOWL, 'glazeColor', { label: 'glaze' });
    g.addBinding(BOWL, 'glazeColor2', { label: 'glaze patches' });
    g.addBinding(BOWL, 'uneven', { min: 0, max: 1 });
    g.addBinding(BOWL, 'poolColor', { label: 'pooled glaze' });
    g.addBinding(BOWL, 'pool', { label: 'pooling', min: 0, max: 1 });
    g.addBinding(BOWL, 'speckleColor', { label: 'speckles' });
    g.addBinding(BOWL, 'speckles', { label: 'speckle amount', min: 0, max: 1 });
    g.addBinding(BOWL, 'speckleSize', { label: 'speckle size', min: 0.1, max: 1.5 });
    g.addBinding(BOWL, 'rimColor', { label: 'rim clay' });
    g.addBinding(BOWL, 'rimWidth', { label: 'rim width', min: 0, max: 0.1 });
    g.addBinding(BOWL, 'rimRagged', { label: 'rim ragged', min: 0, max: 2 });
    g.addBinding(BOWL, 'clayColor', { label: 'foot clay' });
    g.addBinding(BOWL, 'clay', { label: 'bare clay', min: 0, max: 1 });
    g.addBinding(BOWL, 'roughness', { min: 0, max: 1 });
    g.addBinding(BOWL, 'gloss', { min: 0, max: 1 });
    g.addBinding(BOWL, 'rings', { label: 'throwing rings', min: 0, max: 2 });
    g.addBinding(BOWL, 'ringSpacing', { label: 'ring spacing', min: 0.015, max: 0.12 });
    g.addBinding(BOWL, 'texture', { label: 'glaze texture', min: 0, max: 2 });
    g.on('change', () => updateGlaze(BOWL));

    const copy = f.addButton({ title: 'copy bowl settings' });
    copy.on('click', () => copySettings(copy, 'BOWL', BOWL, 'bowl.js'));
}

// ---- rice: the tray's "rice" button now works (js/project/rice.js) ----
// hold the mouse down to drop scoops; they merge into one clay-like
// surface. The spoon digs at most `spoon depth` per scoop; the knife
// presses a groove.
function addRice(game, guard) {
    const { pointer, hand, flow, pane } = game;
    const rice = new Rice(game, guard);

    const btn = document.querySelector('[data-food="rice"]');
    if (btn) {
        btn.removeAttribute('data-soon');
        btn.removeAttribute('title');
        btn.disabled = document.querySelector('[data-food="peas"]')?.disabled ?? false;
    }

    let lastPlate;
    let dropTimer = 0;
    game.onFrame((dt) => {
        // a new plate clears the rice (runs after the guard measured it)
        if (game.plate !== lastPlate) { lastPlate = game.plate; rice.reset(game.plate); }
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && game.plate && pointer.down && pointer.hit && hand.kind === 'food' && hand.id === 'rice') {
            dropTimer -= dt;
            if (dropTimer <= 0) {
                rice.drop(pointer.hit.point);
                dropTimer = 1 / RICE.dropRate;
            }
        } else {
            dropTimer = 0; // the first scoop drops the moment you click
        }
    });

    const f = pane.kitchen.addFolder({ title: 'rice', expanded: false });
    f.addBinding(RICE, 'scoopSize', { label: 'scoop size', min: 0.05, max: 0.4 });
    f.addBinding(RICE, 'scoopHeight', { label: 'scoop height', min: 0.02, max: 0.25 });
    f.addBinding(RICE, 'lumpy', { label: 'lumpy', min: 0, max: 1 });
    f.addBinding(RICE, 'dropRate', { label: 'drop rate', min: 0.5, max: 10 });
    f.addBinding(RICE, 'spoonDepth', { label: 'spoon depth', min: 0.01, max: 0.2 });
    f.addBinding(RICE, 'knifeDepth', { label: 'knife groove', min: 0, max: 1 });
    f.addBinding(RICE, 'color', { label: 'tint' });
    f.addBinding(RICE, 'texScale', { label: 'grain size (more = smaller)', min: 0.5, max: 8 });
    f.addBinding(RICE, 'bump', { label: 'grain bump', min: 0, max: 2 });
    f.addBinding(RICE, 'roughness', { min: 0, max: 1 });
    f.addBinding(RICE, 'sideShade', { label: 'shade on sides', min: 0, max: 1 });
    f.addBinding(RICE, 'sauce', { label: 'sauce on rice', min: 0, max: 1 });
    f.on('change', () => rice.apply());
    f.addButton({ title: 'clear rice' }).on('click', () => rice.reset(game.plate));
    const copy = f.addButton({ title: 'copy rice settings' });
    copy.on('click', () => copySettings(copy, 'RICE', RICE, 'rice.js'));

    // sauce painted from now on, over rice, colours that rice
    game.sauce.onPaint = (u, v, r) => rice.sauced(u, v, r);

    game.rice = rice; // for poking at from the console
    return rice;
}

// ---- jellos: the tray's "jello" button now works (js/project/jello.js) ----
// each click on the plate puts down a new, randomly made jello
function addJellos(game, rest, guard, rice) {
    const { pointer, hand, flow, pane } = game;
    const jellos = new Jellos(game, guard, rice);
    // peas never touch the jello: a soft cushion around each one, run right
    // after the peas move (before anything that draws them)
    const fence = jellos.fence = new PeaFence(game.peas);
    rest.late.unshift((renderer) => fence.step(renderer));
    const fenceSwitch = () => { rice.peasFeelOthers = !PEA_FENCE.on; jellos.dirty = true; };
    fenceSwitch();

    const btn = document.querySelector('[data-food="jello"]');
    if (btn) {
        btn.removeAttribute('data-soon');
        btn.removeAttribute('title');
        btn.disabled = document.querySelector('[data-food="peas"]')?.disabled ?? false;
    }

    let lastPlate;
    // one jello per click (caught on the press itself, so even a very
    // quick click counts); placed on the next frame, where the pointer is
    let pressed = false;
    game.renderer.domElement.addEventListener('pointerdown', () => { pressed = true; });
    game.onFrame((dt) => {
        // a new plate clears them (after the rice has reset)
        if (game.plate !== lastPlate) { lastPlate = game.plate; jellos.reset(); }
        jellos.step(dt); // sliding, riding, jiggling (nothing to do when all are still)
        if (!pressed) return;
        pressed = false;
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && hand.kind === 'food' && hand.id === 'jello' && pointer.hit?.object === game.plate?.decal) {
            jellos.place(pointer.hit.point, game.plate);
        }
    });

    rest.watch(() => jellos.busy); // keep the food awake while jello moves

    const f = pane.kitchen.addFolder({ title: 'jello', expanded: false });
    f.addBinding(JELLO, 'size', { label: 'size (all the same)', min: 0.15, max: 0.32 });
    f.addBinding(JELLO, 'ridgeDepth', { label: 'scallop depth', min: 0, max: 0.25 });
    f.addBinding(JELLO, 'roughness', { min: 0, max: 0.6 });
    f.addBinding(JELLO, 'clearMin', { label: 'clear ones: see-through (low = more)', min: 0.1, max: 1 });
    f.addBinding(JELLO, 'glow', { label: 'creamy ones: glow through', min: 0, max: 2 });
    for (const c of JELLO_COLORS) f.addBinding(c, 'color', { label: c.name });
    f.addBlade({ view: 'separator' });
    f.addBinding(JELLO, 'slide', { label: 'slides when tilted' });
    f.addBinding(JELLO, 'gravity', { label: 'slide pull', min: 0, max: 8 });
    f.addBinding(JELLO, 'stick', { label: 'tilt to start sliding', min: 0, max: 0.5 });
    f.addBinding(JELLO, 'friction', { min: 0, max: 2 });
    f.addBinding(JELLO, 'maxSpeed', { label: 'top slide speed', min: 0.05, max: 1.5 });
    f.addBinding(JELLO, 'rim', { label: 'rim holds jello', min: 0, max: 3 });
    f.addBinding(JELLO, 'slideOff', { label: 'can slide off plate' });
    f.addBinding(JELLO, 'spoonDepth', { label: 'spoon depth', min: 0.01, max: 0.2 });
    f.addBinding(JELLO, 'minPiece', { label: 'smallest cut piece', min: 10, max: 300, step: 1 });
    f.addBinding(JELLO, 'forkReach', { label: 'fork reach', min: 0, max: 0.12 });
    f.addBlade({ view: 'separator' });
    f.addBinding(PEA_FENCE, 'on', { label: 'peas keep away' }).on('change', fenceSwitch);
    f.addBinding(PEA_FENCE, 'gap', { label: 'pea gap', min: 0, max: 0.06 });
    f.addBinding(PEA_FENCE, 'ease', { label: 'pea ease-out', min: 0.05, max: 1 });
    f.addBinding(PEA_FENCE, 'stick', { label: 'pea keeps speed', min: 0, max: 1 });
    f.addBinding(JELLO, 'bounce', { label: 'fall-off hop', min: 0, max: 0.2 });
    f.addBinding(JELLO, 'clearance', { label: 'lands past rim', min: 0, max: 0.3 });
    f.addBlade({ view: 'separator' });
    f.addBinding(JELLO, 'wobble', { label: 'jiggle size', min: 0, max: 3 });
    f.addBinding(JELLO, 'springiness', { label: 'jiggle speed', min: 20, max: 400 });
    f.addBinding(JELLO, 'settle', { label: 'jiggle stops', min: 0.5, max: 20 });
    f.addBinding(JELLO, 'jiggleOnPlace', { label: 'jiggle when: put down' });
    f.addBinding(JELLO, 'jiggleOnCut', { label: 'jiggle when: cut' });
    f.addBinding(JELLO, 'jiggleOnScoop', { label: 'jiggle when: scooped' });
    f.addBinding(JELLO, 'jiggleOnPoke', { label: 'jiggle when: poked' });
    f.addBinding(JELLO, 'jiggleOnBump', { label: 'jiggle when: bumped' });
    f.addBinding(JELLO, 'jiggleOnTilt', { label: 'jiggle when: tilted' });
    f.on('change', () => jellos.apply());
    f.addButton({ title: 'clear jellos' }).on('click', () => jellos.reset());
    const copy = f.addButton({ title: 'copy jello settings' });
    copy.on('click', () => copySettings(copy, 'JELLO', JELLO, 'jello.js'));

    game.jellos = jellos; // for poking at from the console
    return jellos;
}

// ---- noodles: the tray's "noodles" button now works ----
function addNoodles(game, rest, guard) {
    const { scene, renderer, peas, pointer, hand, flow, pane } = game;
    const noodles = new Noodles(peas, guard);
    noodles.warmUp(renderer); // compile now, not on the first drop
    let frameDt = 1 / 60;
    scene.add(noodles.mesh);

    // cook the button: it was greyed out as "not cooked yet"
    const btn = document.querySelector('[data-food="noodles"]');
    if (btn) {
        btn.removeAttribute('data-soon');
        btn.removeAttribute('title');
        btn.disabled = document.querySelector('[data-food="peas"]')?.disabled ?? false;
    }

    let lastPlate = null;
    let dropTimer = 0;
    game.onFrame((dt) => {
        frameDt = dt;
        // a new plate clears the noodles (like the peas)
        if (game.plate !== lastPlate) {
            lastPlate = game.plate;
            noodles.reset(renderer);
        }
        // holding the mouse down with noodles in hand drops them
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && pointer.down && pointer.hit && hand.kind === 'food' && hand.id === 'noodles') {
            dropTimer -= dt;
            if (dropTimer <= 0) {
                const p = pointer.hit.point;
                noodles.spawn(p.x, p.y, p.z);
                dropTimer = 1 / NOODLES.dropRate;
            }
        } else {
            dropTimer = 0; // the first noodle drops the moment you click
        }
    });

    // step the noodles once the plate's tilt for this frame is in place
    rest.afterTilt(() => {
        noodles.u.calm.value = rest.calm;
        if (rest.asleep) return; // resting: costs nothing
        noodles.step(renderer, Math.round(NOODLES.substeps), frameDt);
    });

    // sliders: kitchen tab -> "noodles" (all live)
    const f = pane.kitchen.addFolder({ title: 'noodles', expanded: false });
    f.addBinding(NOODLES, 'length', { min: 0.3, max: 3.5 });
    f.addBinding(NOODLES, 'thickness', { min: 0.005, max: 0.07 });
    f.addBinding(NOODLES, 'bendLimit', { label: 'bend limit', min: 5, max: 170 });
    f.addBinding(NOODLES, 'wave', { label: 'wavy drop', min: 0, max: 2 });
    f.addBinding(NOODLES, 'stiffness', { min: 0, max: 0.5 });
    f.addBinding(NOODLES, 'gravity', { min: 2, max: 60 });
    f.addBinding(NOODLES, 'friction', { min: 0, max: 1 });
    f.addBinding(NOODLES, 'still', { label: 'stillness', min: 0, max: 0.6 });
    f.addBinding(NOODLES, 'maxPop', { label: 'pop from below (max)', min: 0, max: 0.02 });
    f.addBinding(NOODLES, 'minPiece', { label: 'smallest cut piece', min: 2, max: 10, step: 1 });
    f.addBinding(NOODLES, 'airDrag', { label: 'air drag', min: 0, max: 0.1 });
    f.addBinding(NOODLES, 'iterations', { min: 1, max: 24, step: 1 });
    f.addBinding(NOODLES, 'substeps', { min: 1, max: 4, step: 1 });
    f.addBinding(NOODLES, 'collide', { label: 'pile up' });
    f.addBinding(NOODLES, 'clearance', { label: 'plate gap', min: 0, max: 0.02 });
    f.addBinding(NOODLES, 'dropRate', { label: 'drop rate', min: 1, max: 15 });
    f.addBinding(NOODLES, 'color');
    f.addBinding(NOODLES, 'roughness', { min: 0, max: 1 });
    f.addBinding(NOODLES, 'shade', { label: 'shade under others', min: 0, max: 2 });
    f.addBinding(NOODLES, 'fill', { label: 'soft fill light', min: 0, max: 0.5 });
    f.addBinding(NOODLES, 'tint', { label: 'sauce tint', min: 0, max: 1 });
    f.addBinding(NOODLES, 'selfShadow', { label: 'shadows on each other' });
    f.on('change', () => noodles.apply(NOODLES));
    f.addButton({ title: 'clear noodles' }).on('click', () => noodles.reset(renderer));
    const copy = f.addButton({ title: 'copy noodle settings' });
    copy.on('click', () => copySettings(copy, 'NOODLES', NOODLES, 'noodles.js'));

    game.noodles = noodles; // for poking at from the console
    return noodles;
}

// ---- anchovies: a tray button, one fish per click, and sliders ----
function addAnchovies(game, rest, guard, rice, fence) {
    const { pointer, hand, flow, pane } = game;
    const fish = new Anchovies(game, guard, rice);
    fish.fence = fence; // peas keep away from them too

    const btn = document.querySelector('[data-food="anchovy"]');
    if (btn) {
        btn.removeAttribute('data-soon');
        btn.removeAttribute('title');
        btn.disabled = document.querySelector('[data-food="peas"]')?.disabled ?? false;
    }

    let lastPlate;
    let pressed = false;
    game.renderer.domElement.addEventListener('pointerdown', () => { pressed = true; });
    game.onFrame((dt) => {
        if (game.plate !== lastPlate) { lastPlate = game.plate; fish.reset(); }
        fish.step(dt); // sliding (nothing to do when all are still)
        if (!pressed) return;
        pressed = false;
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && hand.kind === 'food' && hand.id === 'anchovy' && pointer.hit?.object === game.plate?.decal) {
            fish.place(pointer.hit.point);
        }
    });
    rest.watch(() => fish.busy);

    const f = pane.kitchen.addFolder({ title: 'anchovy', expanded: false });
    const range = (key, label, min, max) => {
        const o = { lo: ANCHOVY[key][0], hi: ANCHOVY[key][1] };
        f.addBinding(o, 'lo', { label: label + ' (min)', min, max }).on('change', () => { ANCHOVY[key][0] = Math.min(o.lo, o.hi); });
        f.addBinding(o, 'hi', { label: label + ' (max)', min, max }).on('change', () => { ANCHOVY[key][1] = Math.max(o.lo, o.hi); });
    };
    range('length', 'length', 0.15, 0.6);
    range('depth', 'width', 0.015, 0.06);
    range('thick', 'thickness', 0.3, 1);
    range('head', 'head size', 0.12, 0.32);
    range('tail', 'tail starts at', 0.78, 0.92);
    f.addBinding(ANCHOVY, 'bendMin', { label: 'bend (min deg)', min: 0, max: 45 });
    f.addBinding(ANCHOVY, 'bendMax', { label: 'bend (max deg)', min: 0, max: 60 });
    f.addBinding(ANCHOVY, 'bendSharp', { label: 'bend length', min: 0.01, max: 0.12 });
    f.addBinding(ANCHOVY, 'flesh', { label: 'cut inside colour' });
    f.addBinding(ANCHOVY, 'scales', { label: 'scale pattern', min: 0, max: 1 });
    f.addBinding(ANCHOVY, 'scaleSize', { label: 'scale size', min: 0.3, max: 3 });
    f.addBlade({ view: 'separator' });
    f.addBinding(ANCHOVY, 'minCut', { label: 'shortest cut piece', min: 0.05, max: 0.4 });
    f.addBinding(ANCHOVY, 'reach', { label: 'fork reach', min: 0, max: 0.1 });
    f.addBinding(ANCHOVY, 'forkSpin', { label: 'spins on fork', min: 0, max: 1 });
    f.addBinding(ANCHOVY, 'slide', { label: 'slides when tilted' });
    f.addBinding(ANCHOVY, 'slideOff', { label: 'slides off the plate' });
    f.addBinding(ANCHOVY, 'stick', { label: 'tilt to start sliding', min: 0, max: 0.5 });
    f.addBinding(ANCHOVY, 'friction', { min: 0, max: 2 });
    f.addBinding(ANCHOVY, 'maxSpeed', { label: 'top slide speed', min: 0.05, max: 1.5 });
    f.addBinding(ANCHOVY, 'rim', { label: 'rim holds them', min: 0, max: 3 });
    f.on('change', () => fish.apply());
    f.addButton({ title: 'clear anchovies' }).on('click', () => fish.reset());
    const copy = f.addButton({ title: 'copy anchovy settings' });
    copy.on('click', () => copySettings(copy, 'ANCHOVY', ANCHOVY, 'anchovy.js'));

    game.anchovies = fish; // for poking at from the console
    return fish;
}

// ---- sauce painted over jello, anchovies and green onions sticks to them ----
// (each keeps its own sauce, js/project/foodsauce.js, so it moves with them)
function addSauceOnFood(game, rice, foods) {
    const sauce = game.sauce;
    if (!sauce) return;
    const colour = new game.THREE.Color();
    // the sauce layer's uv -> the plate's own frame (as the rice does it)
    const toPlate = (u, v, r) => {
        const R = rice.u.plateR.value;
        return [(u * 2 - 1) * R, -(v * 2 - 1) * R, r * 2 * R];
    };
    const paint = sauce.onPaint;
    sauce.onPaint = (u, v, r, color) => {
        paint?.(u, v, r, color);
        if (!color) return;
        colour.set(color);
        const [x, z, rr] = toPlate(u, v, r);
        for (const f of foods) f?.sauceAt(x, z, rr, colour);
    };
    const wipe = sauce.onWipe;
    sauce.onWipe = (u, v, r) => {
        wipe?.(u, v, r);
        const [x, z, rr] = toPlate(u, v, r);
        for (const f of foods) f?.sauceAt(x, z, rr, null, true);
    };
}

// ---- green onions: the tray's "sprinkles" button becomes green onion ----
// (renamed here, so the page itself and the mini game are unchanged)
function addGreenOnions(game, rest, guard, rice, fence) {
    const { pointer, hand, flow, pane } = game;
    const onions = new GreenOnions(game, guard, rice);
    onions.fence = fence; // peas keep away from them too

    const btn = document.querySelector('[data-food="sprinkles"]');
    if (btn) {
        btn.dataset.food = 'greenonion';
        btn.textContent = 'green onion';
        btn.removeAttribute('data-soon');
        btn.removeAttribute('title');
        btn.disabled = document.querySelector('[data-food="peas"]')?.disabled ?? false;
    }

    let lastPlate;
    let pressed = false;
    game.renderer.domElement.addEventListener('pointerdown', () => { pressed = true; });
    game.onFrame((dt) => {
        if (game.plate !== lastPlate) { lastPlate = game.plate; onions.reset(); }
        onions.step(dt);
        if (!pressed) return;
        pressed = false;
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && hand.kind === 'food' && hand.id === 'greenonion' && pointer.hit?.object === game.plate?.decal) {
            onions.place(pointer.hit.point);
        }
    });
    rest.watch(() => onions.busy);

    const f = pane.kitchen.addFolder({ title: 'green onion', expanded: false });
    f.addBinding(onions, 'placed', { label: 'onions put down', readonly: true, format: (v) => v.toFixed(0) });
    const range = (key, label, min, max) => {
        const o = { lo: GREEN_ONION[key][0], hi: GREEN_ONION[key][1] };
        f.addBinding(o, 'lo', { label: label + ' (min)', min, max }).on('change', () => { GREEN_ONION[key][0] = Math.min(o.lo, o.hi); });
        f.addBinding(o, 'hi', { label: label + ' (max)', min, max }).on('change', () => { GREEN_ONION[key][1] = Math.max(o.lo, o.hi); });
    };
    range('length', 'length', 0.08, 0.6);
    range('radius', 'radius', 0.01, 0.06);
    f.addBinding(GREEN_ONION, 'wall', { label: 'wall thickness', min: 0.08, max: 0.6 });
    GREEN_ONION.greens.forEach((c, i) => {
        const o = { c };
        f.addBinding(o, 'c', { label: `green ${i + 1}` }).on('change', () => { GREEN_ONION.greens[i] = o.c; });
    });
    f.addBinding(GREEN_ONION, 'ivory', { label: 'root colour' });
    f.addBinding(GREEN_ONION, 'ivoryPart', { label: 'ivory part of length', min: 0, max: 1 });
    f.addBlade({ view: 'separator' });
    f.addBinding(GREEN_ONION, 'minLen', { label: 'shortest cut piece', min: 0.005, max: 0.1 });
    f.addBinding(GREEN_ONION, 'minArc', { label: 'smallest ring part (deg)', min: 20, max: 170 });
    f.addBinding(GREEN_ONION, 'standBelow', { label: 'falls on end below (x width)', min: 0, max: 3 });
    f.addBinding(GREEN_ONION, 'reach', { label: 'fork reach', min: 0, max: 0.1 });
    f.addBinding(GREEN_ONION, 'forkSpin', { label: 'spins on fork', min: 0, max: 1 });
    f.addBinding(GREEN_ONION, 'slide', { label: 'slides when tilted' });
    f.addBinding(GREEN_ONION, 'slideOff', { label: 'slides off the plate' });
    f.addBinding(GREEN_ONION, 'stick', { label: 'tilt to start sliding', min: 0, max: 0.5 });
    f.addBinding(GREEN_ONION, 'friction', { min: 0, max: 2 });
    f.addBinding(GREEN_ONION, 'maxSpeed', { label: 'top slide speed', min: 0.05, max: 1.5 });
    f.addBinding(GREEN_ONION, 'rim', { label: 'rim holds them', min: 0, max: 3 });
    f.on('change', () => onions.apply());
    f.addButton({ title: 'clear green onions' }).on('click', () => { onions.reset(); onions.placed = 0; });
    const copy = f.addButton({ title: 'copy green onion settings' });
    copy.on('click', () => copySettings(copy, 'GREEN_ONION', GREEN_ONION, 'greenonion.js'));

    game.greenOnions = onions; // for poking at from the console
    return onions;
}

// ---- the utensils on the table as flat pictures (saves GPU) ----
function addFlatUtensils(game) {
    const flat = new FlatUtensils(game);
    game.onFrame(() => flat.update()); // (only redraws when the look changes)
    const f = game.pane.kitchen.addFolder({ title: 'flat utensils', expanded: false });
    f.addBinding(FLAT_UTENSILS, 'on', { label: 'flat (no live shading)' });
    f.addBinding(FLAT_UTENSILS, 'shadow', { label: 'shadow darkness', min: 0, max: 0.8 });
    f.addBinding(FLAT_UTENSILS, 'shadowX', { label: 'shadow x', min: -0.15, max: 0.15 });
    f.addBinding(FLAT_UTENSILS, 'shadowZ', { label: 'shadow z', min: -0.15, max: 0.15 });
    f.addBinding(FLAT_UTENSILS, 'blur', { label: 'shadow softness', min: 0, max: 30, step: 1 });
    game.flatUtensils = flat;
    return flat;
}
