// ------------------------------------------------------------------
// FALLING OFF THE PLATE (project mode), for the anchovies and green
// onions: once a piece's middle slides past the rim, it hops outward,
// clear of the plate (so it never ends up under the rim), and lands on
// the table, where it stays. (The jello does its own version of this.)
//
// A piece on the table keeps its spot in world units (p.tx, p.tz). The
// food is still drawn in the plate's frame, so each frame it's drawn at
// that world spot seen from the (maybe tilted) plate.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';

const v = new THREE.Vector3();

// start the hop. center: the piece's middle (plate frame); extent: how far
// the piece reaches from its middle; onPlate(x, z): is that spot (plate
// frame) on the plate; others: pieces already on the table
export function startFall(game, p, center, extent, onPlate, others) {
    const tilt = game.plate?.tilt;
    if (!tilt) return false;
    tilt.updateWorldMatrix(true, false);
    const W = v.set(center.x, center.y, center.z).applyMatrix4(tilt.matrixWorld).clone();
    const c = new THREE.Vector3().setFromMatrixPosition(tilt.matrixWorld);
    const inv = tilt.matrixWorld.clone().invert(), t = new THREE.Vector3();
    let ox = W.x - c.x, oz = W.z - c.z;
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol; oz /= ol;
    // far enough out that no part of it is over the plate, as it is now
    // (tilted) or lying flat again (then it reaches furthest), and not on
    // top of what's already fallen there
    const gap = extent + 0.03;
    const overPlate = (X, Z) => {
        for (let k = 0; k <= 8; k++) {
            const a = k / 8 * Math.PI * 2, r = k === 8 ? 0 : gap;
            const x = X + Math.cos(a) * r, z = Z + Math.sin(a) * r;
            if (onPlate(x - c.x, z - c.z)) return true;
            t.set(x, 0.05, z).applyMatrix4(inv);
            if (onPlate(t.x, t.z)) return true;
        }
        return false;
    };
    const taken = (X, Z) => others.some((q) => q !== p && Math.hypot(q.landX - X, q.landZ - Z) < q.ext + extent);
    let s = 0;
    while (s < 3 && (overPlate(W.x + ox * s, W.z + oz * s) || taken(W.x + ox * s, W.z + oz * s))) s += 0.01;
    p.onTable = true;
    p.held = false;
    p.vx = p.vz = 0;
    p.ext = extent;
    p.landX = W.x + ox * s; p.landZ = W.z + oz * s;
    p.tx = W.x; p.tz = W.z; p.lift = Math.max(0, W.y);
    p.escape = { x0: W.x, z0: W.z, y0: Math.max(0, W.y), t: 0, dur: 0.25 + s * 0.6 };
    return true;
}

// move along the hop (an arc over the rim). True while it's moving
export function stepFall(p, dt, bounce = 0.06) {
    const e = p.escape;
    if (!e) return false;
    e.t = Math.min(1, e.t + dt / e.dur);
    const k = e.t;
    p.tx = e.x0 + (p.landX - e.x0) * k;
    p.tz = e.z0 + (p.landZ - e.z0) * k;
    p.lift = e.y0 * (1 - k) + bounce * 4 * k * (1 - k);
    if (k >= 1) { p.escape = null; p.lift = 0; }
    return true;
}

// a world point -> the plate's frame (as the plate is tilted right now)
export function tableToPlate(guard, x, y, z) {
    return v.set(x, y, z).applyMatrix4(guard.toLocal.value);
}

// has the plate tilted since last time? (table pieces need redrawing)
export function tiltChanged(owner, guard) {
    const e = guard.toLocal.value.elements;
    const last = owner.lastTilt;
    const changed = !last || e.some((x, i) => Math.abs(x - last[i]) > 1e-6);
    if (changed) owner.lastTilt = e.slice();
    return changed;
}
