// ------------------------------------------------------------------
// PROJECT ONLY: code here runs only on final/ (the ongoing final
// project). The mini game never loads this file.
//
// `game` is the shared scene's API (see the bottom of js/main.js).
// Things that should be in BOTH the project and the mini game belong in
// the shared files (js/*.js), not here.
// ------------------------------------------------------------------
import { PLATTER, buildPlatter } from './platter.js';
import { addLabels } from './labels.js';
import { NoodleFloor } from './noodlefloor.js';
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
import { NAPKIN, Napkin } from './napkin.js';
import { CUTLERY } from './cutlery.js';
import { addMetalPane } from './metaltex.js';
import { RICE, Rice } from './rice.js';
import { JELLO, JELLO_COLORS, Jellos } from './jello.js';
import { addStain } from './stain.js';
import { SCENE_TRAY, addSceneTray } from './scenetray.js';
import { addDinnerPlate } from './dinnerplate.js';
import { MAP_N, MAP_HALF } from '../peas.js';
import { PESTO_FOOD, setPestoLook, pestoLook } from './foodsauce.js';
import { addFoodTexPane, photoTriplanar, heightBump } from './foodtex.js';
import * as THREE from 'three/webgpu';
import { texture, max, min, pow, PCFShadowFilter, mix, float, vec2, vec3, hash, instanceIndex, attribute, normalView, floor, clamp, abs, select } from 'three/tsl';

export function start(game) {
    // food only moves when you move something: no random fidgets or
    // table bumps from the mood machine (you can still switch it back on
    // in the panel: kitchen -> mood)
    game.params.mood.enabled = false;
    game.pane.refresh();

    softShadows(game);
    addFoodTexPane(game); // photo textures on the food (js/project/foodtex.js)
    addMetalPane(game);   // the metal photo on the utensils, platter, tray (js/project/metaltex.js)

    // no intro text printed on the plate in the project (the mini game
    // keeps its own). To bring it back, delete this line.
    game.intro.slides.length = 0;

    addSauceLook(game);
    // the side tray is a real steel slab on the table: lit like the rest of
    // the scene, casting a shadow (js/project/scenetray.js)
    addSceneTray(game);
    // on a narrow window the plate and utensils shrink together to the
    // right of the tray (which keeps its size) instead of going under it
    if (game.fit) {
        const tray = document.getElementById('tray');
        game.fit.clearLeft = (tray?.offsetWidth ?? 200) + 16 + 20; // (tray + its 16px gap + a little air)
        game.fitCamera();
    }
    {
        const f = game.pane.kitchen.addFolder({ title: 'tray', expanded: false });
        f.addBinding(SCENE_TRAY, 'thickness', { label: 'thickness (px)', min: 1, max: 40, step: 1 });
        f.addBinding(SCENE_TRAY, 'corner', { label: 'rounded edges (px)', min: 0, max: 20, step: 1 });
        f.addBinding(SCENE_TRAY, 'roughness', { label: 'shine (roughness)', min: 0, max: 1 });
        f.addBinding(SCENE_TRAY, 'spread', { label: 'reflection spread', min: 0, max: 2 });
        f.addBinding(SCENE_TRAY, 'tilt', { label: 'reflects (window..ceiling)', min: 0.05, max: 1 });
        f.addBinding(SCENE_TRAY, 'lean', { label: 'reflection lean', min: -3, max: 3 });
        f.addBinding(SCENE_TRAY, 'brightness', { min: 0.2, max: 3 });
        f.addBinding(SCENE_TRAY, 'metalSize', { label: 'metal photo size', min: 0.1, max: 1 });
    }
    addDinnerPlate(game); // a bigger middle, a narrower rim (js/project/dinnerplate.js)
    addSteelPlatter(game);
    addPaperPlate(game);
    addBowl(game);
    if (SHOW_LOGO) addStain(game).catch((err) => console.warn('title stain:', err));
    if (SHOW_SERVE) addServe(game);
    else document.getElementById('serve')?.style.setProperty('display', 'none');
    // the controls panel is hidden for now (set SHOW_PANEL to true to bring it back)
    if (!SHOW_PANEL) document.getElementById('pane')?.style.setProperty('display', 'none');
    // no plate tilting in the project: the tilt keys (WASD / arrows) are
    // caught before js/main.js sees them (Escape, Space etc. still work).
    // Set CAN_TILT to true to bring tilting back
    if (!CAN_TILT) {
        const TILT = new Set(['w', 'a', 's', 'd', 'W', 'A', 'S', 'D', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
        window.addEventListener('keydown', (e) => {
            if (TILT.has(e.key) && !e.target.closest?.('input, textarea')) { e.stopImmediatePropagation(); e.preventDefault(); }
        }, true);
    }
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
    // jello put down after the noodles lands on top of them (layered in order)
    utensils.jellos.noodles = () => noodles.cpu;
    utensils.anchovies = addAnchovies(game, rest, guard, utensils.rice, utensils.jellos.fence);
    utensils.anchovies.jellos = utensils.jellos; // (anchovies lie on jellos put down before them)
    utensils.onions = addGreenOnions(game, rest, guard, utensils.rice, utensils.jellos.fence);
    trayIcons(); // pictures instead of text on the plate and food buttons (after every button is set up)
    addLabels(game, utensils); // the Illustrator text labels and their hovers (js/project/labels.js)
    hideLoading(); // the white "loading" screen goes once all of this is on screen
    utensils.onions.jellos = utensils.jellos; // (onions lie on jellos put down before them)
    // anchovies and onions put down after the noodles lie on top of them
    const noodleFloor = new NoodleFloor(guard, () => noodles.cpu);
    utensils.anchovies.noodleFloor = noodleFloor;
    utensils.onions.noodleFloor = noodleFloor;
    // rice put down on these lies on top of them
    utensils.rice.foodTops = () => [utensils.anchovies.tops, utensils.onions.tops];
    utensils.rice.noodles = () => noodles.cpu;
    addSauceOnFood(game, utensils.rice, [utensils.jellos, utensils.anchovies, utensils.onions]);
    utensils.napkin = addNapkin(game, utensils, noodles); // wipes sauce off (after the sauce-on-food wiring)
    addPeaGuard(game, rest, guard);
}

// ---- the napkin (js/project/napkin.js): above the utensils, wipes sauce ----
function addNapkin(game, utensils, noodles) {
    const napkin = new Napkin(game, utensils, noodles);
    const f = game.pane.kitchen.addFolder({ title: 'napkin', expanded: false });
    f.addBinding(NAPKIN, 'width', { label: 'width (of the utensils)', min: 0.4, max: 1 });
    f.addBinding(NAPKIN, 'gap', { label: 'gap above utensils', min: 0, max: 0.4 });
    f.addBinding(NAPKIN, 'contrast', { label: 'texture strength', min: 1, max: 8 }).on('change', () => napkin.strengthen());
    f.addBinding(NAPKIN, 'tone', { label: 'grey (255 = white)', min: 150, max: 255 }).on('change', () => napkin.strengthen());
    f.addBinding(NAPKIN, 'shadow', { min: 0, max: 1 });
    f.addBinding(NAPKIN, 'tilt', { label: 'held lean (deg)', min: -30, max: 30 });
    f.addBinding(NAPKIN, 'slow', { label: 'hard below (px/s)', min: 20, max: 1000 });
    f.addBinding(NAPKIN, 'fast', { label: 'soft above (px/s)', min: 200, max: 4000 });
    f.addBinding(NAPKIN, 'hardR', { label: 'hard eraser size', min: 0.005, max: 0.1 });
    f.addBinding(NAPKIN, 'softR', { label: 'soft eraser size', min: 0.02, max: 0.25 });
    f.addBinding(NAPKIN, 'softTake', { label: 'soft: how much it takes', min: 0.02, max: 1 });
    const copy = f.addButton({ title: 'copy settings' });
    copy.on('click', () => copySettings(copy, 'NAPKIN', NAPKIN, 'napkin.js'));
    return napkin;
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
    cursor.addBinding(UTENSIL, 'shadow', { min: 0, max: 1 });
    cursor.on('change', () => utensils.clearSprites());
    f.addBinding(UTENSIL, 'lift', { label: 'hold height', min: 0.03, max: 0.5 });
    f.addBinding(UTENSIL, 'forkReach', { label: 'fork reach', min: 0.02, max: 0.2 });
    f.addBinding(UTENSIL, 'spoonRadius', { label: 'spoon radius', min: 0.04, max: 0.35 });
    f.addBinding(UTENSIL, 'sauceFade', { label: 'spoon thins sauce', min: 0, max: 1 });
    f.addBinding(UTENSIL, 'trashEdge', { label: 'trash: window edge width', min: 0.01, max: 0.25 });
    f.addBinding(UTENSIL, 'trashTime', { label: 'trash: fly-off time (s)', min: 0.15, max: 1.5 });
    f.addBinding(CUTLERY, 'color', { label: 'steel colour' });
    f.addBinding(CUTLERY, 'bright', { label: 'steel brightness', min: 0.6, max: 2 });
    f.addBinding(CUTLERY, 'roughness', { label: 'steel satin (0 = mirror)', min: 0, max: 1 });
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
// sauces painted over each other mix like wet paint (js/project/project.js, addSauceLook)
// ---- soft shadow edges (food shadows were stair-stepped) ----
// The renderer's "soft" shadow mode only blurs across one shadow-map
// pixel (it ignores each light's shadow radius), so the edges of the
// jello's and other food's shadows showed the map's pixels. Here each
// shadow-casting light uses the PCF filter instead: 17 samples spread
// over its radius (main.js sets 6 on the spot, 4 on the window light).
// Project only: the mini game keeps its shadows as they were.
export const SHADOWS = {
    soft: true,
    spotRadius: 6,      // spot light: how soft (shadow-map pixels)
};
function softShadows(game) {
    const lights = [];
    game.scene.traverse((o) => { if (o.isLight && o.shadow) lights.push(o); });
    const apply = () => {
        for (const l of lights) l.shadow.filterNode = SHADOWS.soft ? PCFShadowFilter : null;
        // the shadow may already be built (the first frames are drawn before
        // the project starts): switch it off for a frame and back on, so it's
        // built again with this filter
        const on = lights.filter((l) => l.castShadow);
        for (const l of on) l.castShadow = false;
        requestAnimationFrame(() => requestAnimationFrame(() => { for (const l of on) l.castShadow = true; }));
    };
    apply();
    const spot = lights.find((l) => l.isSpotLight);
    game.onFrame?.(() => { if (spot) spot.shadow.radius = SHADOWS.spotRadius; });
    const f = game.pane.kitchen.addFolder({ title: 'shadows', expanded: false });
    f.addBinding(SHADOWS, 'soft', { label: 'soft edges' }).on('change', apply);
    f.addBinding(SHADOWS, 'spotRadius', { label: 'softness', min: 1, max: 16 });
}

export const SAUCE_MIX = {
    wet: 0.45,  // how much one stroke of a new colour covers another sauce: low = they mix
                // more (go over it again for more), 1 = it covers at once, no mixing
};

export const SAUCE_LOOK = {
    bump: 1.1,    // how 3D the sauce looks (the shared default is 3)
    smooth: 6,    // px of blur on the sauce's thickness: higher = softer, blobbier
    level: 0.35,  // stacked sauce levels off at about this thickness (no steep piles,
                  // so no deep dark edges or bright shiny peaks); 1 = no limit
    shine: 0.25,  // how much glossier thick sauce gets (the shared default is 0.6)
    ketchup: '#a0100a', // project ketchup colour (deep red)
    spreadTime: 3,      // paper plate: seconds fresh sauce keeps spreading, then it stops
    soakIn: 1.2,        // paper plate: seconds before fresh sauce is fully soaking (it starts
                        // sharp and eases into the spread, instead of blurring at once)
    spread: 6,          // paper plate: how far it blurs outward each half second (px)
    minRough: 0.45, // never shinier than this: below ~0.3 the sauce turns into a
                    // mirror of the room (hard white highlights + near-black reflections)
};
// the pesto brush (see addSauceLook): oil wash + solid bits
// the Tweakpane controls panel: hidden until it's wanted again
const SHOW_PANEL = false;
// tilting the plate with WASD / the arrow keys (off in the project for now)
const CAN_TILT = false;
// the serve button (off for now: set to true to bring it back)
const SHOW_SERVE = true;
// the red wine stain title / logo, top right (off for now: true brings it back)
const SHOW_LOGO = false;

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
    // (the stroke's size: SAUCE_SIZE below)
};

// how big a sauce stroke is, as a part of the brush size (all sauces).
// A stroke starts small and grows the longer you keep moving slowly (like
// squeezing the bottle for longer); moving fast keeps it thin, and it
// shrinks back quickly if you speed up
export const SAUCE_SIZE = {
    start: 0.3,      // the first dab of a stroke (was 0.667)
    max: 1.25,       // as big as it gets, moving slowly (1 = the old full size)
    grow: 0.9,       // seconds to grow most of the way, moving slowly
    shrink: 0.12,    // seconds to shrink back, moving fast
    speedThin: 0.6,  // how much speed holds it back (0 = speed doesn't matter)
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
    f.addBinding(SAUCE_LOOK, 'soakIn', { label: 'paper: starts spreading over (s)', min: 0.1, max: 5 });
    f.addBinding(SAUCE_LOOK, 'minRough', { label: 'least rough', min: 0, max: 1 })
        .on('change', () => { sauce.dirty = true; });
    f.addBinding(SAUCE_MIX, 'wet', { label: 'new sauce covers (low = mix)', min: 0.05, max: 1 });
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
    // Fresh sauce is "fresh" (its own mask, stamped with every dab): it
    // starts sharp, and over `soakIn` seconds turns "wet". While wet, the
    // sauce blurs a little at a time (10 small steps a second, paper plate
    // only): it spreads outward and the spread part gets more see-through
    // toward its edge, like ink in paper. The wetness dries over
    // `spreadTime` seconds, and then that sauce never moves again.
    // (The shared page soaks in one big step every half second, which made
    // fresh sauce jump from sharp to blurry; that's replaced here.)
    // Cost: CPU canvas work, only while some sauce is still soaking.
    const wet = document.createElement('canvas');
    wet.width = wet.height = S;
    const wctx = wet.getContext('2d');
    const fresh = document.createElement('canvas');
    fresh.width = fresh.height = S;
    const fctx = fresh.getContext('2d');
    let soakLeft = 0; // seconds of soaking left (0 = nothing wet: no work)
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
        // (as the colour is written: THREE.Color keeps it in linear light,
        // which as canvas numbers would be a much darker colour)
        const c = new THREE.Color(hex).getRGB(new THREE.Color(), THREE.SRGBColorSpace);
        return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`;
    };
    // lay a dab's colour into the ink picture, like wet paint:
    //  1. under the dab, the colour already there counts only as much as
    //     that sauce is thick (thin edges and bare plate count for nothing,
    //     so an old colour that reaches past its sauce can't show through)
    //  2. the rest is filled with the new colour
    //  3. then a soft wash of the new colour on top, a little per dab, so
    //     over another sauce the two mix and the new one takes over only
    //     where you keep painting
    // Call it BEFORE the dab adds its own thickness.
    const inkDab = (x, y, r, color) => {
        const R = r * 1.4, b = Math.ceil(R) + 1;
        const x0 = Math.max(0, Math.floor(x - b)), y0 = Math.max(0, Math.floor(y - b));
        const w = Math.min(S, Math.ceil(x + b)) - x0, h = Math.min(S, Math.ceil(y + b)) - y0;
        if (w <= 0 || h <= 0) return;
        // how thick the sauce is here, boosted (stacked 4x: 1-(1-a)^4) so
        // ordinary sauce counts as fully there; only the thin, nearly
        // invisible edge lets its colour go. (Exactly solid = no change, so
        // painting over the same sauce again and again can't slowly darken
        // it through rounding.)
        tctx.save();
        tctx.globalCompositeOperation = 'copy';
        tctx.drawImage(sauce.colorCanvas, x0, y0, w, h, x0, y0, w, h);
        tctx.globalCompositeOperation = 'source-over';
        for (let k = 0; k < 3; k++) tctx.drawImage(sauce.colorCanvas, x0, y0, w, h, x0, y0, w, h);
        tctx.restore();
        ictx.save();
        ictx.beginPath();
        ictx.arc(x, y, R, 0, Math.PI * 2);
        ictx.clip();
        ictx.globalCompositeOperation = 'destination-in';
        ictx.drawImage(tmp, x0, y0, w, h, x0, y0, w, h);
        ictx.globalCompositeOperation = 'destination-over';
        ictx.fillStyle = color;
        ictx.fillRect(x0, y0, w, h);
        ictx.restore();
        // (a stroke stamps a dab every 0.3 radius, so ~7 dabs pile up on
        // each spot: each lays on its share of `wet`)
        const per = SAUCE_MIX.wet >= 1 ? 1 : 1 - (1 - SAUCE_MIX.wet) ** 0.2;
        const wash = ictx.createRadialGradient(x, y, 0, x, y, r);
        wash.addColorStop(0, rgba(color, per));
        wash.addColorStop(0.5, rgba(color, per * 0.8));
        wash.addColorStop(1, rgba(color, 0));
        ictx.fillStyle = wash;
        ictx.beginPath();
        ictx.arc(x, y, r, 0, Math.PI * 2);
        ictx.fill();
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
        if (sauce.onFood?.(u, v)) return; // (it's on the food, not the plate under it)
        const x = u * S, y = (1 - v) * S, R = radius * S;
        inkDab(x, y, R, PESTO.oilColor); // its colour (ink picture)
        // oil: how see-through each spot is (sauce picture)
        const c = sauce.color;
        c.globalCompositeOperation = 'source-over';
        for (let k = 0; k < PESTO.blobs; k++) {
            const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * R * 0.6;
            const br = R * (0.35 + Math.random() * 0.45);
            const al = PESTO.oil * (0.35 + Math.random() * 0.65);
            blob(c, x + Math.cos(a) * d, y + Math.sin(a) * d, br, rgba(PESTO.oilColor, al), rgba(PESTO.oilColor, 0));
        }
        // fresh (paper plate soaking)
        fctx.fillStyle = '#fff';
        fctx.beginPath();
        fctx.arc(x, y, R * 1.3, 0, Math.PI * 2);
        fctx.fill();
        soakLeft = SAUCE_LOOK.soakIn * 3 + SAUCE_LOOK.spreadTime;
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

    // every sauce's stroke (pesto's brush feel, for ketchup and mustard
    // too): it starts thin and swells (taper), a fast stroke is thinner than
    // a slow one (like pen pressure), and holding still doesn't keep
    // pouring. Ketchup / mustard also get thinner (less piled up) where the
    // stroke is thin. (Wiping is unchanged.)
    const stroke = { size: SAUCE_SIZE.start, last: null, t: 0 };
    const line = sauce.line.bind(sauce);
    sauce.line = (a, b, opts) => {
        if (opts.mode !== 'paint') { stroke.last = null; return line(a, b, opts); }
        const pesto = isPesto(opts);
        const fresh = !stroke.last || stroke.last.x !== a.x || stroke.last.y !== a.y;
        const now = performance.now() / 1000;
        if (fresh) { stroke.size = SAUCE_SIZE.start; stroke.t = now; }
        stroke.last = { x: b.x, y: b.y };
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (!fresh && d < 1e-6) { stroke.t = now; return; } // holding still: no more sauce (and no growing)
        // the size heads for a goal set by the speed: big when slow, small
        // when fast. It grows toward it slowly and shrinks toward it fast
        const dt = Math.min(0.1, Math.max(0, now - stroke.t));
        stroke.t = now;
        const speed = d / opts.radius; // brush widths moved this frame
        const goal = SAUCE_SIZE.max / (1 + speed * SAUCE_SIZE.speedThin);
        const from = stroke.size;
        if (!fresh) {
            const tc = goal > from ? SAUCE_SIZE.grow : SAUCE_SIZE.shrink;
            stroke.size = from + (goal - from) * (1 - Math.exp(-dt * 2.3 / tc)); // (2.3: "most of the way" = 90%)
        }
        // (ketchup / mustard keep their own dab spacing: their colour mixing counts on it)
        const steps = Math.max(1, Math.ceil(d / (opts.radius * Math.max(0.15, Math.min(from, stroke.size)) * (pesto ? PESTO.spacing : 0.3))));
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const k = from + (stroke.size - from) * t, u = a.x + (b.x - a.x) * t, v = a.y + (b.y - a.y) * t;
            if (pesto) pestoDab(u, v, opts.radius * k, opts);
            else sauce.stamp(u, v, { ...opts, radius: opts.radius * k, thickness: (opts.thickness ?? 0.3) * k });
        }
    };

    // a plate change clears the bits too
    const reset = sauce.reset.bind(sauce);
    sauce.reset = (...args) => {
        kctx.clearRect(0, 0, S, S); wctx.clearRect(0, 0, S, S); fctx.clearRect(0, 0, S, S);
        stroke.last = null; soakLeft = 0;
        return reset(...args);
    };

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
    const sz = pane.kitchen.addFolder({ title: 'sauce stroke size (all sauces)', expanded: false });
    sz.addBinding(SAUCE_SIZE, 'start', { label: 'first dab', min: 0.05, max: 1 });
    sz.addBinding(SAUCE_SIZE, 'max', { label: 'biggest (slow)', min: 0.5, max: 2.5 });
    sz.addBinding(SAUCE_SIZE, 'grow', { label: 'grow time (s)', min: 0.1, max: 4 });
    sz.addBinding(SAUCE_SIZE, 'shrink', { label: 'shrink time (s)', min: 0.02, max: 1 });
    sz.addBinding(SAUCE_SIZE, 'speedThin', { label: 'thinner when fast', min: 0, max: 3 });
    // pesto painted over food: the same oil + bits (js/project/foodsauce.js)
    const pestoFood = () => setPestoLook({ oil: PESTO.oilColor, green: params.sauce.colors.pesto, nut: PESTO.nut });
    pestoFood();
    pf.addBinding(PESTO_FOOD, 'bits', { label: 'on food: bits', min: 0, max: 1 });
    pf.addBinding(PESTO_FOOD, 'oil', { label: 'on food: oil tint', min: 0, max: 1 });
    pf.addBinding(PESTO_FOOD, 'size', { label: 'on food: bit size', min: 0.5, max: 6 });
    pf.on('change', pestoFood);
    pane.on?.('change', pestoFood); // (the pesto colour lives in kitchen -> sauce)
    const pcopy = pf.addButton({ title: 'copy pesto settings' });
    pcopy.on('click', () => copySettings(pcopy, 'PESTO', PESTO, 'project.js'));

    const stamp = sauce.stamp.bind(sauce);
    sauce.stamp = (u, v, opts) => {
        // on food: the sauce goes on the food only, not the plate under it
        if (opts.mode !== 'erase' && sauce.onFood?.(u, v)) { sauce.onPaint?.(u, v, opts.radius, opts.color); return; }
        const x = u * S, y = (1 - v) * S, r = opts.radius * S;
        if (opts.mode !== 'erase') inkDab(x, y, r, opts.color); // (before the dab adds its thickness)
        stamp(u, v, opts);
        // another sauce (or wiping) covers the pesto bits under it
        kctx.save();
        kctx.globalCompositeOperation = 'destination-out';
        kctx.beginPath();
        kctx.arc(x, y, r, 0, Math.PI * 2);
        kctx.fill();
        kctx.restore();
        if (opts.mode === 'erase') { sauce.onWipe?.(u, v, opts.radius); return; } // (wipes the food too)
        sauce.onPaint?.(u, v, opts.radius, opts.color); // (the rice, jello, fish, onions: sauce on top of them)
        fctx.fillStyle = '#fff';
        fctx.beginPath();
        fctx.arc(x, y, r * 1.3, 0, Math.PI * 2);
        fctx.fill();
        soakLeft = SAUCE_LOOK.soakIn * 3 + SAUCE_LOOK.spreadTime;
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

    // one small soak step, `f` = its share of half a second (the old step)
    const soakStep = (f) => {
        // fresh sauce turns wet bit by bit
        const k = 1 - Math.exp(-(f * 0.5) / Math.max(0.05, SAUCE_LOOK.soakIn));
        wctx.save();
        wctx.globalAlpha = k;
        wctx.drawImage(fresh, 0, 0);
        wctx.restore();
        fctx.save();
        fctx.globalCompositeOperation = 'destination-out';
        fctx.fillStyle = `rgba(0,0,0,${k})`;
        fctx.fillRect(0, 0, S, S);
        fctx.restore();
        // (small blurs add up like one big one: radius x sqrt(share))
        const px = SAUCE_LOOK.spread * Math.sqrt(f);
        if (px > 0.05) {
            blurWhereWet(sauce.colorCanvas, px);
            blurWhereWet(sauce.heightCanvas, px);
            // the ink keeps ahead of the spread (solid copies nudged outward,
            // tucked under what's there, so colours never mix into grey)
            const n = Math.max(1, Math.round(px));
            ictx.save();
            ictx.globalCompositeOperation = 'destination-over';
            for (const [dx, dy] of [[n, 0], [-n, 0], [0, n], [0, -n]]) ictx.drawImage(ink, dx, dy);
            ictx.restore();
        }
        // the wet area follows the spread a little, and dries
        wctx.save();
        wctx.globalCompositeOperation = 'copy';
        wctx.filter = `blur(${Math.max(SAUCE_LOOK.spread, 1) * 0.5 * Math.sqrt(f)}px)`;
        wctx.drawImage(wet, 0, 0);
        wctx.restore();
        const steps = Math.max(1, SAUCE_LOOK.spreadTime / 0.5);
        wctx.save();
        wctx.globalCompositeOperation = 'destination-out';
        wctx.fillStyle = `rgba(0,0,0,${1 - (1 - Math.min(1, 1.2 / steps)) ** f})`;
        wctx.fillRect(0, 0, S, S);
        wctx.restore();
        sauce.dirty = true;
    };
    sauce.soak = () => {}; // (the shared half-second soak: replaced by the steps below)
    const STEP = 0.1;
    let soakTimer = 0;
    game.onFrame((dt) => {
        if (soakLeft <= 0 || !game.plate?.def?.soaks) return;
        soakTimer += dt;
        if (soakTimer < STEP) return;
        soakLeft -= soakTimer;
        soakStep(soakTimer / 0.5);
        soakTimer = 0;
    });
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
    peaPhoto(game);
}

// ---- where a noodle drops in a bowl ----
// Outside the bowl's rim: nowhere (no noodle). Inside but near the wall: a
// little further in, so the whole loose strand lands inside the bowl and
// isn't snapped in by the rim's wall (that flung it across the bowl).
// Not a bowl: right where the mouse is.
const NOODLE_SPREAD = 0.4; // about how far a dropped strand reaches from its middle
function bowlDrop(plate, point) {
    const rim = plate?.noodleRim;
    if (!rim) return point;
    const L = plate.tilt.worldToLocal(point.clone());
    const r = Math.hypot(L.x, L.z);
    if (r > rim) return null;
    const keep = Math.max(0, rim - NOODLE_SPREAD);
    if (r > keep) { L.x *= keep / r; L.z *= keep / r; }
    return plate.tilt.localToWorld(L);
}

// ---- the peas wear the pea photo (js/project/foodtex.js) ----
// Wrapped from three sides and blended (no seam on a ball), each pea
// turned to a different part of the picture. Sauce on a pea still covers
// it like before. Project only: js/peas.js and the mini game are untouched,
// this just swaps the peas' colour and normal from here.
function peaPhoto(game) {
    const peas = game.peas, mat = peas.mesh.material;
    const id = float(instanceIndex);
    const coat = peas.coat.toAttribute();
    const old = mix(peas.u.color, peas.u.color.mul(0.7), hash(id.add(9.1)));
    const spot = vec2(hash(id.add(1.1)), hash(id.add(2.2))); // (each pea: its own part of the photo, never repeated)
    // (the ball's own points, not where the pea is now: the picture stays put on it)
    const p = photoTriplanar('peas', attribute('position', 'vec3').mul(0.5), attribute('normal', 'vec3'), old, spot);
    // pesto on a pea: its oil + little bits, like on the other food. How much
    // of the coat is pesto rides in its blue (js/peas.js paintPesto)
    peas.u.paintPesto.value = 0; // (turn the pesto tracking on; the mini game leaves it off)
    const kP = floor(coat.z.mul(0.5));
    const coatRGB = clamp(vec3(coat.x, coat.y, coat.z.sub(kP.mul(2))), 0, 1);
    const pesto = clamp(kP.div(255), 0, 1);
    // where on the pea, in pesto-bit cells (0.01 across, like the noodles):
    // the ball's own points seen from its most-facing side, so the bits
    // stay put on the pea as it rolls; each pea a different patch
    const ball = attribute('position', 'vec3'), n = abs(attribute('normal', 'vec3'));
    const side = select(n.x.greaterThan(max(n.y, n.z)), ball.yz, select(n.y.greaterThan(n.z), ball.xz, ball.xy));
    const at = side.mul(peas.u.radius.div(0.01)).add(vec2(hash(id.add(5.5)), hash(id.add(6.6))).mul(40));
    const photo = p.color.mul(mix(float(1), float(0.82), hash(id.add(9.1))));
    const sauceCol = mix(coatRGB, pestoLook(photo, at, 1.6), pesto);
    mat.colorNode = mix(photo, sauceCol, coat.w.mul(0.9));
    mat.normalNode = heightBump(p.height.mul(0.0006), normalView);
    mat.needsUpdate = true;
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

// how the peas feel: heavier, grippy, not skating like on glass. Set over
// the shared pea settings when the project starts (the mini game keeps its own)
export const PEA_FEEL = {
    damping: 8,     // slows rolling peas (was 4, then 7)
    friction: 2.5,  // steady braking on whatever they lie on; slow peas stop dead (was none, then 1.5)
    // in the bowl: grippier still, so peas cling to its sloped sides instead
    // of all rolling to the bottom (they hold on a slope up to about
    // bowlFriction / 6.4: 4 = the steeper part of the wall still lets go)
    bowlFriction: 4,
    bowlDamping: 14,
    // real static friction: a resting pea only moves when something pushes
    // it harder than its friction (a pea on a gentle slope, or squeezed a
    // little by its neighbours, stays exactly still: no creeping, no jitter)
    stiction: true,
    stiffness: 2.5, // how hard touching peas push apart (was 6: lower = no jumpy shoving)
    bounce: 0.05,   // how much a dropped pea springs back up (was 0.25)
    // a pea squeezed by several others gets a share of their pushes, not the
    // full sum (0 = full sum, as before; 1 = the average). The full sum
    // overshot in a packed heap against food, so those peas shook; the full
    // average let peas sink into each other.
    share: 0.4,
};

function addResting(game) {
    const { peas, pointer, pane } = game;
    const state = { asleep: false, calm: 0, quiet: 0, busy: [], late: [] };
    state.watch = (fn) => state.busy.push(fn);
    // things to run right after the peas step: by then the plate's tilt
    // for this frame is applied (the noodles need it to stay out of the plate)
    state.afterTilt = (fn) => state.late.push(fn);

    const feel = () => {
        const bowl = game.plate?.type === 'bowl';
        game.params.peas.damping = bowl ? PEA_FEEL.bowlDamping : PEA_FEEL.damping;
        game.params.peas.stiffness = PEA_FEEL.stiffness;
        peas.u.friction.value = bowl ? PEA_FEEL.bowlFriction : PEA_FEEL.friction;
        peas.u.bounce.value = PEA_FEEL.bounce;
        peas.u.stiction.value = PEA_FEEL.stiction ? 1 : 0;
        peas.u.shareContacts.value = PEA_FEEL.share;
    };
    feel();

    game.onFrame((dt) => {
        feel(); // (the bowl has its own; a few numbers, every frame)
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
    const pf = pane.kitchen.addFolder({ title: 'pea feel', expanded: false });
    pf.addBinding(PEA_FEEL, 'damping', { label: 'rolling damping', min: 0, max: 20 });
    pf.addBinding(PEA_FEEL, 'friction', { min: 0, max: 6 });
    pf.addBinding(PEA_FEEL, 'stiction', { label: 'resting peas stay put' });
    pf.addBinding(PEA_FEEL, 'bowlFriction', { label: 'bowl: friction', min: 0, max: 10 });
    pf.addBinding(PEA_FEEL, 'bowlDamping', { label: 'bowl: rolling damping', min: 0, max: 30 });
    pf.addBinding(PEA_FEEL, 'stiffness', { label: 'push apart', min: 0.5, max: 10 });
    pf.addBinding(PEA_FEEL, 'bounce', { min: 0, max: 0.6 });
    pf.addBinding(PEA_FEEL, 'share', { label: 'crowd push share', min: 0, max: 1 });
    pf.on('change', feel);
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
    metal.on('change', () => {
        const m = game.plate?.type === 'platter' ? game.plate.steel : null;
        if (!m) return;
        m.color.set(PLATTER.color);
        m.roughness = PLATTER.roughness;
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
    shape.addBinding(BOWL, 'wall', { label: 'wall thickness', min: 0.01, max: 0.1 });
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

// ---- plate and food buttons show a picture instead of a text label.
// The chosen one gets a white outline that follows the picture's shape.
// (The food pictures are the game's own models, posed and rendered on
// their own: noodles in a nest, three anchovies, green onion stalks + rings.)
// (Only the project: style.css is shared with the mini game, so the look
// is added here.) Pictures live in assets/project/icons/
const TRAY_ICONS = {
    '[data-plate="dinner"]': 'dinner.png',
    '[data-plate="bowl"]': 'bowl.png',
    '[data-plate="paper"]': 'paper.png',
    '[data-plate="platter"]': 'platter.png',
    '[data-food="peas"]': 'peas.png',
    '[data-food="sauce"][data-color="ketchup"]': 'ketchup.png',
    '[data-food="sauce"][data-color="mustard"]': 'mustard.png',
    '[data-food="sauce"][data-color="pesto"]': 'pesto.png',
    '[data-food="noodles"]': 'noodles.png',
    '[data-food="rice"]': 'rice.png',
    '[data-food="jello"]': 'jello.png',
    '[data-food="anchovy"]': 'anchovy.png',
    '[data-food="greenonion"]': 'greenonion.png',
};
const OUTLINE = 3;    // px of white around the chosen plate
const ICON_SIZE = 78; // px per button (two fill the tray's width)
// how much bigger the pictures are drawn than their button (1 = fit inside
// it). Grown from the middle, so the names stay centred on them; much past
// 1.2 and neighbours start to touch
const ICON_SCALE = 1.2;
function trayIcons() {
    const style = document.createElement('style');
    const o = OUTLINE;
    style.textContent = `
        #tray .slots { grid-template-columns: repeat(auto-fill, ${ICON_SIZE}px); }
        #tray button.tray-icon {
            width: ${ICON_SIZE}px;
            height: ${ICON_SIZE}px;
            background: none;
            padding: ${o + 1}px;
            border-radius: 0;
        }
        /* the chosen food: a white square behind its picture */
        #tray button.tray-icon[data-food] { padding: 6px; }
        #tray button.tray-icon[data-food][aria-pressed="true"] { background: #fff; }
        #tray button.tray-icon img {
            display: block;
            width: 100%;
            height: 100%;
            object-fit: contain;
            pointer-events: none;
            transform: scale(${ICON_SCALE});
        }
        #tray button.tray-icon[aria-pressed="true"] { box-shadow: none; }
        #tray button.tray-icon[data-plate][aria-pressed="true"] img {
            filter: drop-shadow(${o}px 0 0 #fff) drop-shadow(-${o}px 0 0 #fff)
                    drop-shadow(0 ${o}px 0 #fff) drop-shadow(0 -${o}px 0 #fff);
        }
        #tray button.tray-icon:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    `;
    document.head.appendChild(style);
    // pesto first, where peas were (and peas where pesto was)
    const peas = document.querySelector('#tray [data-food="peas"]');
    const pesto = document.querySelector('#tray [data-food="sauce"][data-color="pesto"]');
    if (peas && pesto && peas.parentNode === pesto.parentNode) {
        const mark = document.createComment('');
        peas.replaceWith(mark); pesto.replaceWith(peas); mark.replaceWith(pesto);
    }
    for (const [selector, file] of Object.entries(TRAY_ICONS)) {
        const btn = document.querySelector(selector);
        if (!btn) continue;
        const label = btn.textContent.trim();
        const img = document.createElement('img');
        img.src = `assets/project/icons/${file}`;
        img.alt = '';
        btn.replaceChildren(img);
        btn.classList.add('tray-icon');
        btn.setAttribute('aria-label', label); // screen readers still hear the name
        btn.removeAttribute('title'); // (no browser tooltip: the name shows on the logo itself, js/project/labels.js)
    }
}

// ---- the white "loading" screen (in index.html) covers the page until the
// project is set up, its tray pictures have loaded and the scene has drawn
// a few frames, so the plain page underneath never flashes on screen
async function hideLoading() {
    const screen = document.getElementById('loading');
    if (!screen) return;
    const pics = [...document.querySelectorAll('#tray img')];
    await Promise.all(pics.map((img) => img.decode().catch(() => {})));
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    screen.classList.add('gone');
    setTimeout(() => screen.remove(), 400);
}

// ---- serve: a white button at the very bottom of the tray that saves a
// picture of the plate and the food on it (seen from straight above), on
// plain white. Anything outside the plate's edge (the table, food on the
// table, a noodle hanging over the rim) is cut away.
// (Replaces the mini game's "served" screen in the project only.)
const SERVE_SIZE = 2048; // px along the picture's longer side
const SERVE_FILTER = true; // the saved picture gets the game's photo filter (false = plain)
function addServe(game) {
    const btn = document.getElementById('serve');
    if (!btn) return;
    const style = document.createElement('style');
    style.textContent = `
        #tray-surface { display: flex; flex-direction: column; }
        #tray #serve {
            margin-top: auto;           /* pushed to the very bottom of the tray */
            width: 100%;
            height: 44px;
            background: #fff;
            color: #111;
            border-radius: 0;
            flex: none;
        }
    `;
    document.head.appendChild(style);
    // always usable while there's a plate (the mini game only allows it
    // once a utensil has been picked up)
    const enable = () => { if (btn.disabled && window.food?.plate) btn.disabled = false; };
    new MutationObserver(enable).observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    enable();
    // caught before the mini game's own serve click (the button may sit
    // outside the tray: js/project/labels.js)
    window.addEventListener('click', (e) => {
        if (e.target !== btn) return;
        e.stopPropagation();
        if (!btn.disabled) savePlatePicture(game).catch((err) => console.warn('serve:', err));
    }, true);
}

async function savePlatePicture(game) {
    const food = window.food, plate = food?.plate;
    if (!plate) return;
    const { renderer, scene } = game;
    // the plate's footprint, seen from above
    plate.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(plate.body);
    const c = box.getCenter(new THREE.Vector3());
    const w = (box.max.x - box.min.x) * 1.02, d = (box.max.z - box.min.z) * 1.02;
    const W = Math.round(w >= d ? SERVE_SIZE : SERVE_SIZE * w / d), H = Math.round(w >= d ? SERVE_SIZE * d / w : SERVE_SIZE);
    const cam = new THREE.OrthographicCamera(-w / 2, w / 2, d / 2, -d / 2, 0.01, 20);
    cam.up.set(0, 0, -1);
    cam.position.set(c.x, box.max.y + 5, c.z);
    cam.lookAt(c.x, c.y, c.z);
    cam.updateMatrixWorld();

    // pause the game for a moment and remember everything we change
    renderer.setAnimationLoop(null);
    const size = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio();
    const background = scene.background, seen = [];
    scene.traverse((o) => { if (o.isMesh || o.isSprite || o.isPoints || o.isLine) seen.push([o, o.visible]); });
    const under = (o, root) => { for (let p = o; p; p = p.parent) if (p === root) return true; return false; };
    const grab = async () => createImageBitmap(await new Promise((r) => renderer.domElement.toBlob(r, 'image/png')));
    let pic, mask;
    try {
        renderer.setPixelRatio(1);
        renderer.setSize(W, H, false);
        // 1. the plate and its food on white
        const foodMeshes = [game.peas?.mesh, game.noodles?.mesh].filter(Boolean);
        for (const [o] of seen) o.visible = o.visible && (under(o, plate.group) || foodMeshes.includes(o));
        scene.background = new THREE.Color(60, 60, 60); // (bright enough to stay pure white after tone mapping)
        // with the game's photo filter (js/look.js), seen from the serve camera
        const look = game.look, scenePass = look?.scenePass;
        if (SERVE_FILTER && scenePass && look.settings.enabled) {
            // (the filter's scene pass draws once per game frame, and the game
            // is paused here: step the frame count on, so it draws again)
            const was = scenePass.camera;
            scenePass.camera = cam;
            const frame = renderer._nodes?.nodeFrame;
            if (frame) frame.frameId++;
            try { look.render(renderer, scene, cam); } finally { scenePass.camera = was; }
        } else {
            renderer.render(scene, cam);
        }
        pic = await grab();
        // 2. the plate alone, flat white on black: where the plate is
        for (const [o, v] of seen) o.visible = v && under(o, plate.body);
        scene.background = new THREE.Color(0, 0, 0);
        scene.overrideMaterial = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(60, 60, 60) });
        renderer.render(scene, cam);
        mask = await grab();
    } finally {
        scene.overrideMaterial?.dispose();
        scene.overrideMaterial = null;
        scene.background = background;
        for (const [o, v] of seen) o.visible = v;
        renderer.setPixelRatio(ratio);
        renderer.setSize(size.x, size.y, false);
        renderer.setAnimationLoop(food.frame);
    }
    // 3. keep the picture where the plate is, white everywhere else
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(mask, 0, 0);
    const m = g.getImageData(0, 0, W, H).data;
    g.drawImage(pic, 0, 0);
    const img = g.getImageData(0, 0, W, H), px = img.data;
    for (let i = 0; i < px.length; i += 4) {
        const k = m[i] / 255;
        for (let j = 0; j < 3; j++) px[i + j] = px[i + j] * k + 255 * (1 - k);
        px[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const t = new Date(), two = (n) => String(n).padStart(2, '0');
    a.download = `plate ${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}.${two(t.getMinutes())}.${two(t.getSeconds())}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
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
    f.addBinding(RICE, 'texScale', { label: 'grain size (photo width)', min: 0.3, max: 3.2 });
    f.addBinding(RICE, 'bump', { label: 'grain bump', min: 0, max: 2 });
    f.addBinding(RICE, 'roughness', { min: 0, max: 1 });
    f.addBinding(RICE, 'sideShade', { label: 'shade on sides', min: 0, max: 1 });
    f.addBinding(RICE, 'sauce', { label: 'sauce on rice', min: 0, max: 1 });
    f.on('change', () => rice.apply());
    f.addButton({ title: 'clear rice' }).on('click', () => rice.reset(game.plate));
    const copy = f.addButton({ title: 'copy rice settings' });
    copy.on('click', () => copySettings(copy, 'RICE', RICE, 'rice.js'));

    // sauce painted from now on, over rice, colours that rice
    // (its own colour, like the jellos: js/project/rice.js `sauce`)
    const tint = new THREE.Color();
    game.sauce.onPaint = (u, v, r, color) => {
        if (!color) return;
        tint.set(color);
        const pesto = PESTO.on && color === game.params.sauce.colors.pesto ? 1 : 0;
        rice.sauced(u, v, r, tint, pesto);
        if (game.noodles) game.noodles.u.paintPesto.value = pesto; // (noodles: oil + bits too)
        game.peas.u.paintPesto.value = pesto; // (peas too)
    };
    game.sauce.onWipe = (u, v, r) => rice.sauced(u, v, r, null);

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
    rice.fence = fence; // peas keep away from the rice piles too
    rice.upload();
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
    f.addBinding(JELLO, 'forkSpin', { label: 'spins on fork', min: 0, max: 1 });
    f.addBinding(JELLO, 'rim', { label: 'rim holds jello', min: 0, max: 3 });
    f.addBinding(JELLO, 'slideOff', { label: 'can slide off plate' });
    f.addBinding(JELLO, 'spoonDepth', { label: 'spoon depth', min: 0.01, max: 0.2 });
    f.addBinding(JELLO, 'minPiece', { label: 'smallest cut piece', min: 10, max: 300, step: 1 });
    f.addBinding(JELLO, 'forkReach', { label: 'fork reach', min: 0, max: 0.12 });
    f.addBlade({ view: 'separator' });
    f.addBinding(PEA_FENCE, 'on', { label: 'peas keep away' }).on('change', fenceSwitch);
    f.addBinding(PEA_FENCE, 'gap', { label: 'pea gap', min: 0, max: 0.06 });
    f.addBinding(PEA_FENCE, 'ease', { label: 'pea deep ease-out', min: 0.05, max: 1 });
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
    // painting sauce or dropping peas can't move a noodle: then the noodles
    // only take on the sauce. Anything else (noodles dropping, a utensil in
    // hand, rice or jello landing, ...) lets them move, and they keep
    // settling for REST.settle seconds after it stops
    let stirred = Infinity; // seconds since something that can move a noodle
    // where the noodles are, read back from the GPU after they move (a few
    // times a second at most, and once more when they stop), so food put down
    // later (jello) can land on top of them
    let moved = false, reading = false, sinceRead = 0;
    noodles.cpu = null;
    game.onFrame((dt) => {
        frameDt = dt;
        sinceRead += dt;
        if (moved && !reading && sinceRead > 0.2) {
            moved = false; reading = true; sinceRead = 0;
            noodles.read(renderer).then((pos) => {
                noodles.cpu = noodles.active ? { pos, radius: noodles.u.radius.value + noodles.u.clearance.value } : null;
            }).finally(() => { reading = false; });
        }
        const paintOnly = hand.kind === 'food' && (hand.id === 'sauce' || hand.id === 'peas');
        const others = rest.busy.some((fn) => fn());
        stirred = (noodles.busy || hand.kind === 'utensil' || others || (pointer.down && !paintOnly)) ? 0 : stirred + dt;
        // a new plate clears the noodles (like the peas)
        if (game.plate !== lastPlate) {
            lastPlate = game.plate;
            noodles.reset(renderer);
            noodles.cpu = null;
            noodles.u.rimR.value = game.plate?.noodleRim ?? 0; // (a bowl keeps them in)
        }
        // holding the mouse down with noodles in hand drops them
        const canPlay = flow.state === 'utensil' || flow.state === 'play';
        if (canPlay && pointer.down && pointer.hit && hand.kind === 'food' && hand.id === 'noodles') {
            dropTimer -= dt;
            if (dropTimer <= 0) {
                const p = bowlDrop(game.plate, pointer.hit.point);
                if (p) noodles.spawn(p.x, p.y, p.z); // (a bowl: none if the mouse is outside its rim)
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
        const frozen = stirred > REST.settle;
        noodles.step(renderer, Math.round(NOODLES.substeps), frameDt, frozen);
        if (!frozen) moved = true;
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
    f.addBinding(NOODLES, 'sauceRough', { label: 'sauce shine (1 = none)', min: 0.2, max: 1 });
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
    f.addBinding(ANCHOVY, 'photoMetal', { label: 'skin metal (0 = photo colours)', min: 0, max: 1 });
    f.addBinding(ANCHOVY, 'photoShine', { label: 'skin roughness', min: 0.05, max: 1 });
    f.addBinding(ANCHOVY, 'gloss', { label: 'skin gloss coat', min: 0, max: 1 });
    f.addBinding(ANCHOVY, 'face', { label: 'face photo strength', min: 0, max: 1 });
    f.addBinding(ANCHOVY, 'faceBlend', { label: 'face blend', options: { normal: 'source-over', overlay: 'overlay', 'soft light': 'soft-light', 'hard light': 'hard-light', multiply: 'multiply', screen: 'screen', luminosity: 'luminosity', colour: 'color' } });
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
    f.addBinding(ANCHOVY, 'droop', { label: 'hangs over edges', min: 0.1, max: 2 }).on('change', () => { fish.dirty = true; });
    f.on('change', () => fish.apply());
    game.onFrame?.(() => fish.photoSkin.draw()); // (the food textures' anchovy zoom: redraws only when it changes)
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
    // is there food at this spot of the sauce layer (rice, a jello, a fish,
    // an onion)? Sauce painted there lands on the food, not on the plate
    // under it (so it can't mix with the sauce down there, or show through
    // a see-through jello, or be found under the food when it's moved)
    const [anchovies, onions] = [foods[1], foods[2]];
    const CELL = (MAP_HALF * 2) / (MAP_N - 1);
    sauce.onFood = (u, v) => {
        const [x, z] = toPlate(u, v, 0);
        const gx = Math.round((x + MAP_HALF) / CELL), gz = Math.round((z + MAP_HALF) / CELL);
        if (gx < 0 || gz < 0 || gx >= MAP_N || gz >= MAP_N) return false;
        const i = gz * MAP_N + gx;
        return rice.cover[i] > 0 || rice.h[i] + rice.raised(i) > 0.003
            || anchovies?.tops?.[i] > 0 || onions?.tops?.[i] > 0;
    };
    const paint = sauce.onPaint;
    sauce.onPaint = (u, v, r, color) => {
        paint?.(u, v, r, color);
        if (!color) return;
        colour.set(color);
        // pesto (with the oily brush on): drawn as oil + bits on the food too
        const pesto = PESTO.on && color === game.params.sauce.colors.pesto ? 1 : 0;
        const [x, z, rr] = toPlate(u, v, r);
        for (const f of foods) f?.sauceAt(x, z, rr, colour, false, pesto);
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
    f.addBinding(FLAT_UTENSILS, 'shadow', { label: 'shadow darkness', min: 0, max: 1 });
    f.addBinding(FLAT_UTENSILS, 'shadowX', { label: 'shadow x', min: -0.15, max: 0.15 });
    f.addBinding(FLAT_UTENSILS, 'shadowZ', { label: 'shadow z', min: -0.15, max: 0.15 });
    f.addBinding(FLAT_UTENSILS, 'blur', { label: 'shadow softness', min: 0, max: 30, step: 1 });
    game.flatUtensils = flat;
    return flat;
}
