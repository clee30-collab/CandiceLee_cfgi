// ------------------------------------------------------------------
// PROJECT ONLY: peas never show inside the plate.
//
// The pea physics (js/peas.js) is shared with the mini game, so it isn't
// touched. Instead, after the peas move each frame, this GPU pass works
// out where each pea can be DRAWN without touching the plate: its real
// 3D shape, tilted exactly, the pea's own size + a small gap (the same
// guard the noodles use, js/project/plateguard.js). The peas are then
// drawn at those safe spots. So under a tipped rim a pea is shown
// resting against it instead of sunk into it.
// ------------------------------------------------------------------
import {
    Fn, If, instancedArray, instanceIndex, uniform, vec4, float, hash, positionLocal,
} from 'three/tsl';

export const PEA_GUARD = {
    on: true,
    gap: 0.002, // space kept between a pea and the plate
};

export class PeaGuard {
    constructor(peas, guard) {
        this.peas = peas;
        const u = this.u = { gap: uniform(PEA_GUARD.gap) };
        this.shown = instancedArray(peas.count, 'vec4'); // where each pea is drawn

        // each pea's drawn size (the same random size js/peas.js gives it)
        const sizeOf = (i) => peas.u.radius.mul(hash(float(i).add(3.3)).mul(0.3).add(0.85));

        this.pass = Fn(() => {
            const p = peas.pos.element(instanceIndex);
            const s = this.shown.element(instanceIndex);
            s.assign(p);
            If(p.w.greaterThan(0.5), () => {
                // (plate + rice only: next to a jello the pea would otherwise be
                // drawn flickering on top of it. js/project/peafence.js keeps
                // peas away from the jello instead)
                const safe = guard.keepOutLow(p.xyz, sizeOf(instanceIndex).add(u.gap));
                s.assign(vec4(safe.xyz, p.w));
            });
        })().compute(peas.count);

        // draw the peas at their safe spots (same size + look as before)
        const mat = peas.mesh.material;
        this.original = mat.positionNode;
        const shown = this.shown.toAttribute();
        this.safeNode = positionLocal.mul(sizeOf(instanceIndex)).mul(shown.w).add(shown.xyz);
        this.apply();
    }

    // on/off + gap from the sliders
    apply() {
        this.u.gap.value = PEA_GUARD.gap;
        const mat = this.peas.mesh.material;
        const want = PEA_GUARD.on ? this.safeNode : this.original;
        if (mat.positionNode !== want) { mat.positionNode = want; mat.needsUpdate = true; }
    }

    step(renderer) {
        if (PEA_GUARD.on) renderer.compute(this.pass);
    }
}
