// ------------------------------------------------------------------
// PROJECT ONLY: measure a plate's REAL top surface into a 2D height map.
//
// The physics (peas + noodles) needs to know how high the plate is at
// every spot. Round plates get away with one height per distance from
// the centre, but the handmade bowl (out of round, wavy rim, leaning)
// and the paper plate (pleats, wobbly edge) aren't round. So: lay the
// mesh's top triangles onto a grid seen from above and record the
// highest surface over each grid point. The physics then follows the
// exact shape you see, wobbles and all.
// ------------------------------------------------------------------
import * as THREE from 'three/webgpu';
import { MAP_N, MAP_HALF } from '../peas.js';

// the grid itself: lay every triangle of `geometry` (moved by `matrix`,
// if given) onto `grid`, keeping the highest surface at each grid point
function rasterize(grid, geometry, matrix = null) {
    const pos = geometry.attributes.position;
    const idx = geometry.index;
    const cell = (MAP_HALF * 2) / (MAP_N - 1);
    const toGrid = (v) => (v + MAP_HALF) / cell;
    const count = idx ? idx.count : pos.count;
    const at = (k) => (idx ? idx.getX(k) : k);
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    for (let t = 0; t < count; t += 3) {
        A.fromBufferAttribute(pos, at(t)); B.fromBufferAttribute(pos, at(t + 1)); C.fromBufferAttribute(pos, at(t + 2));
        if (matrix) { A.applyMatrix4(matrix); B.applyMatrix4(matrix); C.applyMatrix4(matrix); }
        const ax = toGrid(A.x), az = toGrid(A.z), ay = A.y;
        const bx = toGrid(B.x), bz = toGrid(B.z), by = B.y;
        const cx = toGrid(C.x), cz = toGrid(C.z), cy = C.y;
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(MAP_N - 1, Math.ceil(Math.max(ax, bx, cx)));
        const z0 = Math.max(0, Math.floor(Math.min(az, bz, cz))), z1 = Math.min(MAP_N - 1, Math.ceil(Math.max(az, bz, cz)));
        const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(det) < 1e-9) continue; // seen edge-on from above (a vertical wall)
        for (let gz = z0; gz <= z1; gz++) {
            for (let gx = x0; gx <= x1; gx++) {
                // barycentric: is this grid point inside the triangle (seen from above)?
                const w0 = ((bz - cz) * (gx - cx) + (cx - bx) * (gz - cz)) / det;
                const w1 = ((cz - az) * (gx - cx) + (ax - cx) * (gz - cz)) / det;
                const w2 = 1 - w0 - w1;
                if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
                const y = w0 * ay + w1 * by + w2 * cy;
                const k = gz * MAP_N + gx;
                if (y > grid[k]) grid[k] = y; // the highest surface wins (e.g. the rim over the wall)
            }
        }
    }    return grid;
}

// play it safe at steep edges (the rim, a wall, the plate's edge): there
// a grid point takes the highest of its neighbours, so blending between
// grid points never dips below the real surface. Things sit a hair high
// at an edge, never inside it. Gentle slopes are left exact.
function safeEdges(grid) {
    const safe = new Float32Array(MAP_N * MAP_N);
    for (let gz = 0; gz < MAP_N; gz++) {
        for (let gx = 0; gx < MAP_N; gx++) {
            let m = 0;
            for (let dz = -1; dz <= 1; dz++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const x = gx + dx, z = gz + dz;
                    if (x >= 0 && z >= 0 && x < MAP_N && z < MAP_N) m = Math.max(m, grid[z * MAP_N + x]);
                }
            }
            const own = grid[gz * MAP_N + gx];
            safe[gz * MAP_N + gx] = m - own > 0.02 ? m : own; // only where it's steep
        }
    }
    grid.set(safe);
    return grid;
}

// geometry: a plate's top surface (plate-local coords). returns
// surface2D(x, z) for the plate object (the same grid the physics uses,
// so its samples land exactly on these values).
export function topHeightMap(geometry) {
    const grid = safeEdges(rasterize(new Float32Array(MAP_N * MAP_N), geometry));
    const cell = (MAP_HALF * 2) / (MAP_N - 1);
    const toGrid = (v) => (v + MAP_HALF) / cell;
    return (x, z) => {
        const gx = Math.round(toGrid(x)), gz = Math.round(toGrid(z));
        if (gx < 0 || gz < 0 || gx >= MAP_N || gz >= MAP_N) return 0;
        return grid[gz * MAP_N + gx];
    };
}

// every mesh of a plate's body, in the plate's own (untilted) frame: the
// grid the noodles collide with, for ANY plate (your Blender ones too)
export function plateHeightGrid(plate) {
    const grid = new Float32Array(MAP_N * MAP_N);
    plate.tilt.updateWorldMatrix(true, true);
    const toPlate = plate.tilt.matrixWorld.clone().invert();
    const m = new THREE.Matrix4();
    plate.body.traverse((o) => {
        if (o.isMesh && o.geometry?.attributes.position) rasterize(grid, o.geometry, m.multiplyMatrices(toPlate, o.matrixWorld));
    });
    return safeEdges(grid);
}
