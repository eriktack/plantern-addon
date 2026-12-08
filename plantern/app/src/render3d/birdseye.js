// The bird's-eye view (docs/plans/birdseye.md, decision 323): a perspective camera over one floor at a set tilt, north up, framing it.
// Pure: no three.js. In three.js coordinates (metres, y up, plan north = −z; render3d/coords.js).
//   angle 0° looks straight down; 60° is the steepest offered. The camera stands south of the floor and looks north, so north stays up.

export const BIRD_ANGLE = 0;             // the default tilt: straight down, like the plan (Erik, 2026-12-07; first 30°)
export const BIRD_MAX = 60;
const MIN = 0.5;                         // straight down exactly would leave three.js's camera without an up direction

export const clampAngle = a => Math.min(BIRD_MAX, Math.max(0, Number.isFinite(Number(a)) ? Number(a) : BIRD_ANGLE));

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The camera's axes for a tilt: forward (where it looks), up (screen up, toward north) and right (east). */
export function birdAxes(angleDeg) {
  const a = Math.max(MIN, clampAngle(angleDeg)) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return { dir: [0, c, s], forward: [0, -c, -s], up: [0, s, -c], right: [1, 0, 0] };
}

/** Where a point lands on screen, -1 … 1 each way (beyond 1: outside), for a camera at `pos` with these axes; null behind it. */
export function project(p, pos, axes, fovDeg, aspect) {
  const rel = [p[0] - pos[0], p[1] - pos[1], p[2] - pos[2]], z = dot(rel, axes.forward);
  if (z <= 1e-6) return null;
  const tv = Math.tan(fovDeg * Math.PI / 360), th = tv * aspect;
  return [dot(rel, axes.right) / (z * th), dot(rel, axes.up) / (z * tv)];
}

/**
 * The camera that frames a box (the floor and what stands on it): { position, target } in metres. box = { min: [x, y, z], max: [x, y, z] },
 * fov the vertical field of view in degrees, aspect width / height, margin the room left round it (1.08: 8 %).
 */
export function birdCamera(box, angleDeg, { fov = 40, aspect = 1, margin = 1.08 } = {}) {
  const axes = birdAxes(angleDeg);
  const target = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2);
  const corners = [];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) corners.push([x, y, z]);
  const at = d => target.map((t, i) => t + axes.dir[i] * d);
  const fits = d => corners.every(p => { const q = project(p, at(d), axes, fov, aspect); return q && Math.abs(q[0]) * margin <= 1 && Math.abs(q[1]) * margin <= 1; });
  let lo = 0.1, hi = 2000;
  if (!fits(hi)) return { position: at(hi), target, axes };
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
  return { position: at(hi), target, axes };
}

/** What a finger hits on an icon, in CSS pixels, however small it is drawn. */
export const ICON_HIT = 44;

/**
 * How big a lamp, strip or switch icon is drawn (CSS pixels) in a view w × h pixels: 6 % of its shorter side, from 26 to 40,
 * so a phone gets small icons and a wall display or desktop larger ones; a switch three quarters of that.
 */
export function iconSize(w, h, kind = 'lamp') {
  const px = Math.min(40, Math.max(26, Math.min(w, h) * 0.06));
  return Math.round(kind === 'switch' ? px * 0.75 : px);
}
