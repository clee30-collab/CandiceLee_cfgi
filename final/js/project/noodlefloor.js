// ------------------------------------------------------------------
// PROJECT ONLY: food put down after the noodles lies on top of them.
//
// The anchovies and green onions don't move the noodles (and the noodles
// don't feel them), so each piece remembers where the noodles were under
// it at the moment it was put down (a snapshot per put-down: its `order`),
// and lies on that. Noodles added later fall past it as before, and never
// lift it. Pieces cut from one share its order, so they share its snapshot.
// (The jellos do the same thing their own way: js/project/jello.js.)
// CPU only, once per put-down: no GPU cost.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';

const REACH = 0.6; // how far around the spot it was put down to look (plate units)

export class NoodleFloor {
    // noodles: () => { pos (world xyzw, w = 1 alive), radius } or null
    constructor(guard, noodles) {
        this.guard = guard;
        this.noodles = noodles;
        this.snaps = new Map(); // order -> Float32Array [x, z, top, ...] (plate frame)
        this.v = new THREE.Vector3();
    }
    clear() { this.snaps.clear(); }
    forget(order) { this.snaps.delete(order); }

    // the top of the noodles under (x, z) for the piece put down as
    // `order`, `pad` = how far the piece reaches sideways there (-Infinity: none)
    at(order, x, z, pad = 0) {
        if (!order || !this.noodles) return -Infinity;
        let s = this.snaps.get(order);
        if (!s) { s = this.snap(x, z); this.snaps.set(order, s); }
        const r = this.radius + pad;
        let top = -Infinity;
        for (let k = 0; k < s.length; k += 3) {
            if (s[k + 2] <= top) continue;
            const dx = s[k] - x, dz = s[k + 1] - z;
            if (dx * dx + dz * dz < r * r) top = s[k + 2];
        }
        return top;
    }

    // the noodles around (x, z) right now
    snap(x, z) {
        const n = this.noodles?.();
        this.radius = n?.radius ?? 0;
        if (!n?.pos) return new Float32Array(0);
        const { pos, radius } = n, m = this.guard.toLocal.value, v = this.v, out = [];
        for (let k = 0; k < pos.length; k += 4) {
            if (pos[k + 3] < 0.5) continue;
            v.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(m);
            if (Math.hypot(v.x - x, v.z - z) > REACH) continue;
            out.push(v.x, v.z, v.y + radius);
        }
        return Float32Array.from(out);
    }
}
