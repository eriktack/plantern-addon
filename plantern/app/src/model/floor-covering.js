// A floor covering (a rug, a mat): something lying flat on the floor. The 2D plans of the viewer and the card leave
// them out, as they only add noise there (Erik, decision 337); the Editor's plan and the 3D views keep them.

/** The tallest thing that still counts as lying flat on the floor, mm (a rug's pile is at most 30). */
export const FLOOR_COVERING_MAX = 30;

/** True for an object lying flat on the floor: the library's rug, or any object standing on the floor (z 0, not on a
 *  wall, an opening, another object or the ceiling) whose height is at most FLOOR_COVERING_MAX. */
export function isFloorCovering(o) {
  if (!o || typeof o !== 'object') return false;
  if (o.blueprint === 'rug') return true;
  if (o.attach || o.on || o.hangs) return false;
  const h = Array.isArray(o.size) ? Number(o.size[2]) : NaN;
  return Number.isFinite(h) && h > 0 && h <= FLOOR_COVERING_MAX && !(Number(o.z) > 0);
}
