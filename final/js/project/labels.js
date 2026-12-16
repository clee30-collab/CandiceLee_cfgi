// ------------------------------------------------------------------
// PROJECT ONLY: the hand-made text labels (white PNGs from Illustrator,
// assets/project/labels/) and when each one shows.
//
//   spoon / fork / knife / napkin   hovering that utensil (an area a bit
//                                   bigger than it; areas never overlap)
//   trash                           follows the mouse inside the trash
//                                   zones at the window edges, the mouse
//                                   in the gap between its two lines
//   choosedish                      from the start, until a dish is
//                                   picked; hidden while the mouse is over
//                                   the dish buttons
//   (before a dish is chosen the food buttons are hidden, with no names
//   or food text on hover)
//   textforfood                     hovering a food button that isn't the
//                                   chosen one (nor just clicked), centred
//                                   under that food's name
//   serve                           the serve button itself; the version
//                                   with the extra line shows on hover
//
// The plate and food buttons also get their name (Cossette Texte, 15px,
// caps, one word per line) on top of the picture, on hover and while
// chosen.
//
// SIZE: every label is shown at its Illustrator size, 1 pt = 1 px. The
// files are the 300 ppi exports, trimmed to the lettering and saved at 2x
// (sharp on a retina screen), so on screen: width = file width / 2.
//
// PLACING: open the game with ?place at the end of the address
// (localhost:8000/final/?place). Every label shows; drag them where you
// want, then "copy positions" and paste the result into SPOTS below.
// Each spot is measured from what the label belongs to (the tray, the
// plate, or its utensil), so it stays in place on other window sizes.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';

// where each label sits: its top-left corner, in px from its anchor
//   tray        the tray's top-left corner
//   trayBottom  the tray's bottom-left corner
//   plate       the middle of the plate on screen
//   fork, knife, spoon, napkin   the middle of that utensil on screen
export const SPOTS = {
    // (placed by hand on 2026-12-15)
    choosedish:  { a: 'tray', x: 22, y: 86 },
    serve:       { a: 'trayBottom', x: 52, y: -76 },
    spoon:       { a: 'spoon', x: -43, y: 87 },
    fork:        { a: 'fork', x: -50, y: 92 },
    knife:       { a: 'knife', x: -48, y: -171 },
    napkin:      { a: 'napkin', x: -66, y: -103 },
};
export const LABELS = {
    hoverPad: 10,       // px the utensil hover areas reach past the utensil
    // how wide each hover area is, as a part of the utensil's own width
    // (1 = the utensil's width; the pad above is added after)
    hoverWidth: { spoon: 1, fork: 0.6, knife: 1, napkin: 1 },
    // where the mouse sits on the trash label (px from its top-left): the
    // middle of the gap between the big and the small lettering, across the
    // middle (the gap is rows 30-72 of the 2x file: 15-36 px on screen)
    trashHot: { x: 66, y: 25.75 },
    nameSize: 15,       // px, the names on the tray buttons
    foodTextGap: 19,    // px from the bottom of a food's name (its capitals) down to the "click & place" lettering
};

const FILES = ['choosedish', 'textforfood', 'servewithouttext', 'servebuttonwithtext', 'spoon', 'fork', 'knife', 'napkin', 'trash'];
const UTENSILS = ['spoon', 'fork', 'knife', 'napkin'];

export function addLabels(game, utensils) {
    const placing = new URLSearchParams(location.search).has('place');
    let testing = false; // (placing mode: trying the hovers out)
    const saved = placing && JSON.parse(localStorage.getItem('labelSpots') || 'null');
    if (saved) { delete saved.textforfood; Object.assign(SPOTS, saved); }

    // ---- styles ----
    const style = document.createElement('style');
    style.textContent = `
        @font-face {
            font-family: 'Cossette Texte';
            src: url('assets/project/fonts/CossetteTexte-Regular.ttf') format('truetype');
            font-display: block;
        }
        #labels { position: fixed; inset: 0; z-index: 900; pointer-events: none; }
        #labels img { position: absolute; left: 0; top: 0; display: none; user-select: none; -webkit-user-drag: none; }
        #labels img.on { display: block; }
        /* the names on the plate and food buttons */
        #tray button.tray-icon { position: relative; }
        #tray button.tray-icon .tray-name {
            position: absolute; inset: 0;
            display: none; align-items: center; justify-content: center;
            font: ${LABELS.nameSize}px/1.05 'Cossette Texte', Helvetica, Arial, sans-serif;
            text-transform: uppercase; text-align: center; color: #fff;
            font-weight: 400; font-synthesis: none;
            /* (on a Mac, light text on a dark background is drawn heavier
               unless it's smoothed in grey: this matches the weight of the
               Illustrator labels) */
            -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;
            pointer-events: none;
        }
        #tray button.tray-icon.hover .tray-name,
        #tray button.tray-icon[aria-pressed="true"] .tray-name { display: flex; }
        #tray .tray-base { display: inline-block; width: 0; height: 0; vertical-align: baseline; }
        /* (no white outline / white square on the chosen one any more) */
        #tray button.tray-icon[data-plate][aria-pressed="true"] img { filter: none !important; }
        #tray button.tray-icon[data-food][aria-pressed="true"] { background: none !important; }
        /* serve: the picture is the button */
        #serve.label-serve {
            position: fixed; left: 0; top: 0; z-index: 901;
            width: auto; height: auto; margin: 0; padding: 0;
            background: none !important; border: 0; border-radius: 0; cursor: pointer;
        }
        #serve.label-serve img { display: block; pointer-events: none; user-select: none; -webkit-user-drag: none; }
        #serve.label-serve img.over { position: absolute; left: 0; top: 0; display: none; }
        #serve.label-serve:hover img.over { display: block; }
        #serve.label-serve:disabled { cursor: default; }
        /* until a dish is chosen, the food buttons aren't there at all */
        body:not(.dish-chosen) #tray button[data-food] { visibility: hidden; }
        #tray button.tray-icon[data-food]:disabled { opacity: 1; }
        .minigame-mode #labels, .minigame-mode #serve.label-serve, .minigame-mode .tray-name { display: none !important; }
    `;
    document.head.appendChild(style);

    // ---- the pictures (shown at half their pixel size: see SIZE above) ----
    const layer = document.createElement('div');
    layer.id = 'labels';
    document.body.appendChild(layer);
    const img = {};
    const size = (el) => { const s = () => { el.style.width = `${el.naturalWidth / 2}px`; el.style.height = `${el.naturalHeight / 2}px`; }; if (el.complete && el.naturalWidth) s(); else el.addEventListener('load', s, { once: true }); };
    for (const n of FILES) {
        if (n.startsWith('serve')) continue;
        const el = document.createElement('img');
        el.src = `assets/project/labels/${n}.png`;
        el.alt = '';
        el.dataset.label = n;
        size(el);
        layer.appendChild(el);
        img[n] = el;
    }

    // ---- serve: the picture becomes the button, out of the tray ----
    const serve = document.getElementById('serve');
    if (serve) {
        const plain = document.createElement('img'), over = document.createElement('img');
        plain.src = 'assets/project/labels/servewithouttext.png'; plain.alt = '';
        over.src = 'assets/project/labels/servebuttonwithtext.png'; over.alt = ''; over.className = 'over';
        size(plain); size(over);
        serve.replaceChildren(plain, over);
        serve.setAttribute('aria-label', 'serve: saves your plate as a PNG file');
        serve.removeAttribute('title'); // (no browser tooltip)
        serve.classList.add('label-serve');
        document.body.appendChild(serve); // (the tray is moved with a transform, which would carry it along)
    }

    // ---- names on the plate and food buttons ----
    for (const btn of document.querySelectorAll('#tray button.tray-icon')) {
        const name = document.createElement('span');
        name.className = 'tray-name';
        const words = document.createElement('span'); // (just the words: measured to place the food text under them)
        words.className = 'tray-words';
        words.innerHTML = (btn.getAttribute('aria-label') || '').trim().split(/\s+/).join('<br>')
            + '<i class="tray-base"></i>'; // (an empty mark on the last line's baseline: the bottom of the capitals)
        name.appendChild(words);
        btn.appendChild(name);
    }

    // ---- where things are on screen ----
    const v = new THREE.Vector3();
    const toScreen = (p) => {
        v.copy(p).project(game.camera);
        const r = game.renderer.domElement.getBoundingClientRect();
        return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
    };
    const box = new THREE.Box3(), corner = new THREE.Vector3();
    function utensilRect(type) {
        const card = game.cards?.[type];
        if (!card || !card.visible) return null;
        card.updateMatrixWorld(true);
        box.makeEmpty();
        let real = false;
        card.traverse((o) => { if (o.isMesh && o.visible && !o.userData.flat) { box.expandByObject(o); real = true; } });
        if (!real) card.traverse((o) => { if (o.isMesh && o.visible) box.expandByObject(o); }); // (the napkin is flat)
        if (box.isEmpty()) return null;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < 8; i++) {
            corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
            const s = toScreen(corner);
            x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
        }
        return { x0, y0, x1, y1 };
    }
    // the hover areas: each utensil plus a margin, cut apart where they'd overlap
    function hoverAreas() {
        const P = LABELS.hoverPad, areas = {};
        for (const t of UTENSILS) {
            const r = utensilRect(t);
            if (!r) continue;
            const cx = (r.x0 + r.x1) / 2, half = (r.x1 - r.x0) / 2 * (LABELS.hoverWidth[t] ?? 1);
            areas[t] = { x0: cx - half - P, y0: r.y0 - P, x1: cx + half + P, y1: r.y1 + P, cx, cy: (r.y0 + r.y1) / 2 };
        }
        const ks = Object.keys(areas);
        for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
            const a = areas[ks[i]], b = areas[ks[j]];
            const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
            if (ox <= 0 || oy <= 0) continue;
            if (ox < oy) { // side by side: split down the middle of the overlap
                const m = (Math.min(a.x1, b.x1) + Math.max(a.x0, b.x0)) / 2;
                if (a.cx < b.cx) { a.x1 = m; b.x0 = m; } else { b.x1 = m; a.x0 = m; }
            } else {        // one above the other
                const m = (Math.min(a.y1, b.y1) + Math.max(a.y0, b.y0)) / 2;
                if (a.cy < b.cy) { a.y1 = m; b.y0 = m; } else { b.y1 = m; a.y0 = m; }
            }
        }
        return areas;
    }
    const plateCenter = () => {
        const g = game.plate?.group;
        if (!g) return { x: innerWidth / 2, y: innerHeight / 2 };
        return toScreen(g.getWorldPosition(new THREE.Vector3()));
    };
    function anchor(a, areas) {
        const t = document.getElementById('tray')?.getBoundingClientRect();
        if (a === 'tray' && t) return { x: t.left, y: t.top };
        if (a === 'trayBottom' && t) return { x: t.left, y: t.bottom };
        if (areas?.[a]) return { x: areas[a].cx, y: areas[a].cy };
        if (UTENSILS.includes(a)) { const r = utensilRect(a); if (r) return { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 }; }
        return plateCenter();
    }
    const elFor = (n) => (n === 'serve' ? serve : img[n]);
    function place(n, areas) {
        const el = elFor(n), s = SPOTS[n];
        if (!el || !s) return;
        const p = anchor(s.a, areas);
        el.style.transform = `translate(${Math.round(p.x + s.x)}px, ${Math.round(p.y + s.y)}px)`;
    }
    const rectOf = (el) => el.getBoundingClientRect();
    const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

    // ---- what the mouse is over ----
    const mouse = { x: -1, y: -1, buttons: 0, in: false };
    let dishChosen = false, clickedFood = null, dragging = false;
    document.addEventListener('click', (e) => {
        const b = e.target.closest?.('#tray button[data-plate]');
        if (b) { dishChosen = true; document.body.classList.add('dish-chosen'); }
    }, true);
    // (food buttons can be disabled, which gets no mouse events: so by position)
    const foodButtons = () => [...document.querySelectorAll('#tray button.tray-icon[data-food]')];
    const plateButtons = () => [...document.querySelectorAll('#tray button.tray-icon[data-plate]')];
    window.addEventListener('pointerdown', (e) => {
        const f = foodButtons().find((b) => inside(rectOf(b), e.clientX, e.clientY));
        if (f) clickedFood = f;
    }, true);
    window.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.buttons = e.buttons; mouse.in = true; update(e); }, true);
    document.documentElement.addEventListener('pointerleave', () => { mouse.in = false; update(null); });

    function update(e) {
        if (placing && !testing) return;
        const { x, y } = mouse;
        const tray = document.getElementById('tray')?.getBoundingClientRect();
        const overTray = tray && inside(tray, x, y);
        // the tray buttons' names
        let overFood = null;
        for (const b of document.querySelectorAll('#tray button.tray-icon')) {
            // (no food hovers before a dish is chosen: the food isn't there yet)
            const on = mouse.in && inside(rectOf(b), x, y) && (dishChosen || !b.dataset.food);
            b.classList.toggle('hover', on);
            if (on && b.dataset.food) overFood = b;
        }
        if (clickedFood && clickedFood !== overFood) clickedFood = null;
        // choose your dish: until a dish is picked, not while over the dish buttons
        let overDishes = false;
        const pb = plateButtons();
        if (pb.length) {
            const r = pb.map(rectOf);
            const x0 = Math.min(...r.map((q) => q.left)), x1 = Math.max(...r.map((q) => q.right));
            const y0 = Math.min(...r.map((q) => q.top)), y1 = Math.max(...r.map((q) => q.bottom));
            overDishes = mouse.in && x >= x0 && x <= x1 && y >= y0 && y <= y1;
        }
        show('choosedish', !dishChosen && !overDishes);
        // click & place: hovering a food that isn't the chosen one (nor just
        // clicked), centred under that food's name, LABELS.foodTextGap below it
        const foodText = !!overFood && overFood !== clickedFood && overFood.getAttribute('aria-pressed') !== 'true';
        img.textforfood.classList.toggle('on', foodText);
        if (foodText) {
            const w = overFood.querySelector('.tray-base')?.getBoundingClientRect(), b = overFood.getBoundingClientRect();
            const el = img.textforfood, iw = el.offsetWidth, PAD = 1; // (the file has 1px of clear edge around the lettering)
            const left = (b.left + b.right) / 2 - iw / 2, top = (w ? w.top : b.bottom) + LABELS.foodTextGap - PAD;
            el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
        }
        // trash zone (not over the tray, which catches its own clicks)
        const edge = mouse.in && !overTray && utensils?.atEdge?.({ clientX: x, clientY: y });
        // utensils: only with no utensil in hand, and not in the trash zone
        const holdingTool = UTENSILS.includes(game.hand?.id) || utensils?.holding || utensils?.state;
        const areas = hoverAreas();
        let overTool = null;
        if (mouse.in && !overTray && !edge && !holdingTool && !(mouse.buttons & 1)) {
            for (const [t, a] of Object.entries(areas)) if (x >= a.x0 && x <= a.x1 && y >= a.y0 && y <= a.y1) overTool = t;
        }
        for (const t of UTENSILS) show(t, t === overTool, areas);
        // trash: follows the mouse in the trash zones
        if (edge) {
            const el = img.trash, w = el.offsetWidth || 132, H = LABELS.trashHot;
            const tx = x - (el.offsetWidth ? w / 2 : H.x), ty = y - H.y;
            el.style.transform = `translate(${tx}px, ${ty}px)`;
        }
        img.trash.classList.toggle('on', !!edge);
    }
    function show(n, on, areas) {
        img[n]?.classList.toggle('on', on);
        if (on) place(n, areas);
    }
    // keep everything in place as the window changes
    const placeAll = () => { const areas = hoverAreas(); for (const n of Object.keys(SPOTS)) place(n, areas); };
    addEventListener('resize', () => requestAnimationFrame(() => { placeAll(); update(null); }));
    // (the utensils and plate settle in the first frames)
    let frames = 0;
    game.onFrame?.(() => { if (frames < 120 || frames % 30 === 0) { placeAll(); if (!placing || testing) update(null); } frames++; });
    placeAll();
    update(null);

    // ---- placing mode (?place) ----
    if (placing) placingMode();
    function placingMode() {
        const css = document.createElement('style');
        css.textContent = `
            #labels.placing img { display: block !important; pointer-events: auto; cursor: move; outline: 1px dashed rgba(255,255,255,0.5); }
            #labels.placing img[data-label="trash"],
            #labels.placing img[data-label="textforfood"] { display: none !important; } /* (follows the hovered food: not placed by hand) */
            #serve.label-serve.placing { cursor: move; outline: 1px dashed rgba(255,255,255,0.5); }
            #serve.label-serve.placing img.over { display: block; }
            .label-area { position: fixed; border: 1px dashed rgba(255,220,0,0.8); pointer-events: none; z-index: 899; }
            .label-area span { position: absolute; left: 2px; top: 1px; font: 10px Helvetica, sans-serif; color: rgba(255,220,0,0.9); }
            #place-panel {
                position: fixed; right: 12px; bottom: 12px; z-index: 2000; width: 250px;
                background: rgba(20,20,20,0.92); color: #eee; padding: 10px; border-radius: 6px;
                font: 12px/1.4 Helvetica, Arial, sans-serif;
            }
            #place-panel button { margin: 6px 6px 0 0; font: inherit; padding: 4px 8px; cursor: pointer; }
            #place-panel textarea { width: 100%; height: 90px; margin-top: 6px; font: 10px monospace; display: none; }
        `;
        document.head.appendChild(css);
        layer.classList.add('placing');
        serve?.classList.add('placing');
        // the utensil hover areas, drawn
        const boxes = {};
        for (const t of UTENSILS) {
            const d = document.createElement('div'); d.className = 'label-area'; d.innerHTML = `<span>${t} hover area</span>`;
            document.body.appendChild(d); boxes[t] = d;
        }
        const drawAreas = () => {
            const areas = hoverAreas();
            for (const t of UTENSILS) {
                const a = areas[t], d = boxes[t];
                d.style.display = a ? 'block' : 'none';
                if (a) Object.assign(d.style, { left: `${a.x0}px`, top: `${a.y0}px`, width: `${a.x1 - a.x0}px`, height: `${a.y1 - a.y0}px` });
            }
        };
        game.onFrame?.(drawAreas);

        const panel = document.createElement('div');
        panel.id = 'place-panel';
        panel.innerHTML = `
            <b>placing labels</b><br>
            Drag each label where you want it. Positions are kept if you reload.
            <div>
                <button data-do="copy">copy positions</button>
                <button data-do="test">test hovers</button>
                <button data-do="reset">reset</button>
            </div>
            <textarea readonly></textarea>`;
        document.body.appendChild(panel);
        const text = panel.querySelector('textarea');
        const json = () => JSON.stringify(SPOTS, null, 0).replace(/},/g, '},\n');
        panel.addEventListener('click', async (e) => {
            const what = e.target.dataset?.do;
            if (what === 'copy') {
                text.value = json(); text.style.display = 'block'; text.select();
                try { await navigator.clipboard.writeText(text.value); e.target.textContent = 'copied: paste it to Claude'; } catch { e.target.textContent = 'copy the text below'; }
            } else if (what === 'reset') {
                localStorage.removeItem('labelSpots'); location.reload();
            } else if (what === 'test') {
                testing = !testing;
                e.target.textContent = testing ? 'back to placing' : 'test hovers';
                layer.classList.toggle('placing', !testing);
                serve?.classList.toggle('placing', !testing);
                for (const d of Object.values(boxes)) d.style.visibility = testing ? 'hidden' : 'visible';
                if (!testing) for (const n of Object.keys(SPOTS)) elFor(n)?.classList.remove('hover');
                update(null);
            }
        });

        // dragging: the new spot is measured from what the label is over
        let drag = null;
        const start = (n) => (e) => {
            if (testing || e.button !== 0) return;
            e.preventDefault(); e.stopPropagation();
            const r = elFor(n).getBoundingClientRect();
            drag = { n, dx: e.clientX - r.left, dy: e.clientY - r.top };
        };
        for (const n of Object.keys(SPOTS)) elFor(n)?.addEventListener('pointerdown', start(n), true);
        serve?.addEventListener('click', (e) => { if (!testing) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
        window.addEventListener('pointermove', (e) => {
            if (!drag) return;
            const el = elFor(drag.n), left = e.clientX - drag.dx, top = e.clientY - drag.dy;
            const w = el.offsetWidth, h = el.offsetHeight, cx = left + w / 2, cy = top + h / 2;
            const t = document.getElementById('tray').getBoundingClientRect();
            let a;
            if (inside(t, cx, cy)) a = cy < (t.top + t.bottom) / 2 ? 'tray' : 'trayBottom';
            else a = UTENSILS.includes(drag.n) ? drag.n : 'plate';
            const p = anchor(a);
            SPOTS[drag.n] = { a, x: Math.round(left - p.x), y: Math.round(top - p.y) };
            place(drag.n);
        }, true);
        window.addEventListener('pointerup', () => {
            if (!drag) return;
            drag = null;
            localStorage.setItem('labelSpots', JSON.stringify(SPOTS));
        }, true);
    }

    return { SPOTS, update, placeAll };
}
