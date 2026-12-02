// ------------------------------------------------------------------
// PROJECT ONLY: code here runs only on final/ (the ongoing final
// project). The mini game never loads this file.
//
// `game` is the shared scene's API (see the bottom of js/main.js).
// Things that should be in BOTH the project and the mini game belong in
// the shared files (js/*.js), not here.
// ------------------------------------------------------------------
import { PLATTER, buildPlatter } from './platter.js';
import { PAPER, buildPaperPlate, refreshPaperTextures } from './paperplate.js';
import { BOWL, buildBowl, updateGlaze } from './bowl.js';
import { NOODLES, Noodles } from './noodles.js';

export function start(game) {
    // food only moves when you move something: no random fidgets or
    // table bumps from the mood machine (you can still switch it back on
    // in the panel: kitchen -> mood)
    game.params.mood.enabled = false;
    game.pane.refresh();

    addSteelPlatter(game);
    addPaperPlate(game);
    addBowl(game);
    const rest = addResting(game);
    const noodles = addNoodles(game, rest);
    rest.watch(() => noodles.busy);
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
    const state = { asleep: false, calm: 0, quiet: 0, busy: [] };
    state.watch = (fn) => state.busy.push(fn);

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
    g.addBinding(BOWL, 'roughness', { min: 0, max: 1 });
    g.addBinding(BOWL, 'gloss', { min: 0, max: 1 });
    g.addBinding(BOWL, 'rings', { label: 'throwing rings', min: 0, max: 2 });
    g.addBinding(BOWL, 'ringSpacing', { label: 'ring spacing', min: 0.015, max: 0.12 });
    g.addBinding(BOWL, 'texture', { label: 'glaze texture', min: 0, max: 2 });
    g.on('change', () => updateGlaze(BOWL));

    const copy = f.addButton({ title: 'copy bowl settings' });
    copy.on('click', () => copySettings(copy, 'BOWL', BOWL, 'bowl.js'));
}

// ---- noodles: the tray's "noodles" button now works ----
function addNoodles(game, rest) {
    const { scene, renderer, peas, pointer, hand, flow, pane } = game;
    const noodles = new Noodles(peas);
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
        // a new plate clears the noodles (like the peas)
        if (game.plate !== lastPlate) {
            lastPlate = game.plate;
            if (lastPlate) noodles.setPlate(lastPlate);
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
        // resting: settle, then pause (costs nothing while paused)
        noodles.u.calm.value = rest.calm;
        if (!rest.asleep) noodles.step(renderer, Math.round(NOODLES.substeps));
    });

    // sliders: kitchen tab -> "noodles" (all live)
    const f = pane.kitchen.addFolder({ title: 'noodles', expanded: false });
    f.addBinding(NOODLES, 'length', { min: 0.3, max: 2.5 });
    f.addBinding(NOODLES, 'thickness', { min: 0.005, max: 0.04 });
    f.addBinding(NOODLES, 'bendLimit', { label: 'bend limit', min: 5, max: 170 });
    f.addBinding(NOODLES, 'stiffness', { min: 0, max: 0.5 });
    f.addBinding(NOODLES, 'gravity', { min: 2, max: 60 });
    f.addBinding(NOODLES, 'friction', { min: 0, max: 1 });
    f.addBinding(NOODLES, 'airDrag', { label: 'air drag', min: 0, max: 0.1 });
    f.addBinding(NOODLES, 'iterations', { min: 1, max: 24, step: 1 });
    f.addBinding(NOODLES, 'substeps', { min: 1, max: 4, step: 1 });
    f.addBinding(NOODLES, 'collide', { label: 'pile up' });
    f.addBinding(NOODLES, 'dropRate', { label: 'drop rate', min: 1, max: 15 });
    f.addBinding(NOODLES, 'color');
    f.addBinding(NOODLES, 'roughness', { min: 0, max: 1 });
    f.on('change', () => noodles.apply(NOODLES));
    f.addButton({ title: 'clear noodles' }).on('click', () => noodles.reset(renderer));
    const copy = f.addButton({ title: 'copy noodle settings' });
    copy.on('click', () => copySettings(copy, 'NOODLES', NOODLES, 'noodles.js'));

    game.noodles = noodles; // for poking at from the console
    return noodles;
}
