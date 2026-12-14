import * as THREE from 'three/webgpu';
import { MODELS, loadModel } from '../models.js';
import { buildPlate } from '../plates.js';

// The project's dinner plate: the same Blender model (assets/models/plate2.glb,
// shared with the mini game, so the file isn't touched), but with a bigger
// eating area and a narrower rim. As it loads, every point of the model is
// moved outward or inward along its radius: the flat middle is stretched
// out and the rim is squeezed in. The outer edge stays where it was (same
// size plate), and the heights don't change, so it keeps its curves.
// The physics measures this reshaped plate as usual.

export const DINNER = {
    well: 0.64,   // where the edge of the flat middle sits (radius; the model's own is 0.5, the plate's edge is 1)
};
const OLD_WELL = 0.5, EDGE = 1.0;

// radius -> new radius (and how much it stretches along / around the radius there)
function remap(r) {
    const a = OLD_WELL, b = DINNER.well;
    if (r <= a) return [r * b / a, b / a];
    if (r <= EDGE) return [b + (r - a) * (EDGE - b) / (EDGE - a), (EDGE - b) / (EDGE - a)];
    return [r, 1];
}

function reshape(original) {
    const model = original.clone(true);
    model.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
    const toPlate = new THREE.Matrix4(), back = new THREE.Matrix4(), nToPlate = new THREE.Matrix3(), nBack = new THREE.Matrix3();
    const v = new THREE.Vector3(), n = new THREE.Vector3();
    model.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry = o.geometry.clone();
        toPlate.multiplyMatrices(inv, o.matrixWorld); back.copy(toPlate).invert();
        nToPlate.getNormalMatrix(toPlate); nBack.getNormalMatrix(back);
        const pos = g.attributes.position, nor = g.attributes.normal;
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(toPlate);
            const r = Math.hypot(v.x, v.z);
            const [r2, along] = remap(r);
            const k = r > 1e-6 ? r2 / r : 1;        // (around the circle it stretches by r2 / r)
            if (nor) {
                // the surface's facing: squeezed along the radius = steeper
                n.fromBufferAttribute(nor, i).applyMatrix3(nToPlate);
                if (r > 1e-6) {
                    const ux = v.x / r, uz = v.z / r;
                    const nr = n.x * ux + n.z * uz;           // part along the radius
                    const tx = n.x - nr * ux, tz = n.z - nr * uz; // part around the circle
                    const nr2 = nr / along;
                    n.set(tx / k + nr2 * ux, n.y, tz / k + nr2 * uz);
                }
                n.applyMatrix3(nBack).normalize();
                nor.setXYZ(i, n.x, n.y, n.z);
            }
            v.x *= k; v.z *= k;
            v.applyMatrix4(back);
            pos.setXYZ(i, v.x, v.y, v.z);
        }
        pos.needsUpdate = true;
        if (nor) nor.needsUpdate = true;
        g.computeBoundingBox(); g.computeBoundingSphere();
    });
    return model;
}

export function addDinnerPlate(game) {
    const spec = MODELS.dinner;
    if (!spec) return; // (no model: the built-in placeholder plate stays)
    loadModel(spec.file, spec).then((original) => {
        let shaped = reshape(original);
        game.addPlate('dinner', 'dinner plate', (s) => buildPlate('dinner', s, shaped.clone()));

        // the panel: kitchen -> dinner plate (rebuilds the plate, clearing its food, once the slider settles)
        const f = (game.pane.kitchen ?? game.pane).addFolder({ title: 'dinner plate', expanded: false });
        let timer = null;
        f.addBinding(DINNER, 'well', { label: 'middle size', min: 0.4, max: 0.85 }).on('change', () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                shaped = reshape(original);
                if (game.plate?.type === 'dinner') game.setPlate('dinner');
            }, 150);
        });
    }).catch((err) => console.warn('project dinner plate: kept the original', err));
}
