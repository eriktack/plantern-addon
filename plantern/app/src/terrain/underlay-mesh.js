// The photo under the plan in 3D (docs/archive/2026-12-12-underlay-plan.md UL8, decision 331). Pure: plan mm in, a mesh with texture
// coordinates out. On the yard's level in the Yard view the photo lies on the ground, draped over its heights and cut to the
// yard's outline and round the floors (as the ground is); elsewhere it is one flat quad just under the level's floor.
import { imageCorners, pixelAt } from '../geometry/underlay.js';
import { clipToConvex } from '../geometry/polygon.js';
import { groundMesh } from './ground.js';

/**
 * Above the ground (mm). The yard's areas lie on it as their own layers, 10 mm up and 2 mm more for each later one (view.js
 * addGround), solid in 3D; the photo lies just over all of them, so it shows through at its own opacity, as the plan's
 * see-through areas let it show under them.
 */
export const drapeLift = yard => 10 + 2 * (yard?.areas?.length || 0) + 5;
export const DRAPE_LIFT = drapeLift(null);
/** Under the level's floor (mm): hidden under every floor (inside its slab, with no depth pull), seen round them. */
export const FLAT_DROP = 20;

/** The texture coordinate of a plan point: [s, t], 0 to 1 across the image, t up (the image's top row is t = 1). */
export function underlayUv(matrix, [w, h], p) {
  const px = pixelAt(matrix, p);
  return px ? [px[0] / w, 1 - px[1] / h] : [0, 0];
}

/**
 * u = { matrix, size } (placedUnderlays()). Options: `yard` (with a boundary: drape on its ground), `holes` (polygons with no
 * photo, the floors on the yard's level), `cell` (mm). Returns { positions: [[x, y, z]…] plan mm, uvs: [[s, t]…],
 * triangles: [[i, j, k]…] anticlockwise in the plan } or null when nothing is left.
 */
export function underlayMesh(u, { yard = null, holes = [], cell = 400 } = {}) {
  if (!u?.matrix || !(u.size?.[0] > 0 && u.size?.[1] > 0)) return null;
  const quad = imageCorners(u.matrix, u.size);
  if (yard?.boundary?.length >= 3) {
    const part = clipToConvex(yard.boundary, quad);
    // on the ground's own cells (its grid starts at the yard outline's lowest corner), so the two meshes are the same surface
    const grid = [Math.min(...yard.boundary.map(p => p[0])), Math.min(...yard.boundary.map(p => p[1]))];
    const g = part.length ? groundMesh({ ...yard, boundary: part }, { cell, holes, grid }) : null;
    if (!g?.triangles.length) return null;
    const lift = drapeLift(yard);
    return { positions: g.positions.map(p => [p[0], p[1], p[2] + lift]), uvs: g.positions.map(p => underlayUv(u.matrix, u.size, p)), triangles: g.triangles };
  }
  const ccw = (quad[1][0] - quad[0][0]) * (quad[2][1] - quad[0][1]) - (quad[1][1] - quad[0][1]) * (quad[2][0] - quad[0][0]) > 0;
  return {
    positions: quad.map(p => [p[0], p[1], -FLAT_DROP]),
    uvs: [[0, 1], [1, 1], [1, 0], [0, 0]],
    triangles: ccw ? [[0, 1, 2], [0, 2, 3]] : [[0, 2, 1], [0, 3, 2]],
  };
}
