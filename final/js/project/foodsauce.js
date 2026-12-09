// ------------------------------------------------------------------
// SAUCE ON FOOD (project mode): sauce painted over the jello, anchovies
// and green onions sticks to them. Each food keeps a small grid of sauce
// colour (r, g, b, how much) on itself, so the sauce goes wherever the
// food goes (slides, is cut, picked up). These helpers do the painting
// into one cell of such a grid.
// ------------------------------------------------------------------

// how much sauce one dab leaves at a distance d from its middle (radius r)
export function dabAmount(d, r) {
    const k = d / r;
    if (k >= 1) return 0;
    return 0.9 * (k < 0.65 ? 1 : (1 - k) / 0.35);
}

// put colour c (THREE.Color, linear) over cell i of grid `arr` (rgba floats)
export function paintCell(arr, i, c, a) {
    const o = i * 4, oa = arr[o + 3], na = a + oa * (1 - a);
    if (na <= 0) return;
    const keep = oa * (1 - a);
    arr[o] = (c.r * a + arr[o] * keep) / na;
    arr[o + 1] = (c.g * a + arr[o + 1] * keep) / na;
    arr[o + 2] = (c.b * a + arr[o + 2] * keep) / na;
    arr[o + 3] = na;
}

// wipe cell i (the napkin, the knife's wipe)
export function wipeCell(arr, i, a) {
    arr[i * 4 + 3] *= 1 - a;
}
