// The light of each room, for the clean plan's wash (docs/plans/clean-plan.md CL2, decision 322). Pure.
// A room's lamps are the lamps and LED strips standing in it (lit objects included: they are derived lamps on the level);
// switches and devices are not lamps. The wash is the mean colour of the lamps that are on, weighted by brightness, and
// its strength grows with each lamp on: 1 − Π(1 − brightness), so two half-bright lamps are brighter than one, never over 1.

import { pointInPolygon } from '../geometry/polygon.js';
import { isDevice } from '../model/devices.js';

export const isLamp = fx => (fx?.kind === 'lamp' || fx?.kind === 'strip') && !isDevice(fx);

/** How far outside a room a lamp may stand and still be its lamp: one on a wall face or in a window stands on the room's edge. */
export const NEAR_ROOM = 600;

const segDist = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};

/**
 * The id of the room a point stands in (the first room whose outline holds it); else the nearest room within NEAR_ROOM mm
 * (a lamp on a wall, in a window); else null. `prefer` (room ids) wins among rooms equally near: a wall lamp's own side.
 */
export function roomAt(level, p, prefer = []) {
  if (!p) return null;
  const rooms = (level?.rooms || []).filter(r => r.polygon?.length >= 3);
  const inside = rooms.find(r => pointInPolygon(p, r.polygon));
  if (inside) return inside.id;
  let best = null, bestD = NEAR_ROOM;
  for (const r of rooms) {
    const d = Math.min(...r.polygon.map((q, i) => segDist(p, q, r.polygon[(i + 1) % r.polygon.length]))) - (prefer.includes(r.id) ? 1 : 0);
    if (d <= bestD) { best = r.id; bestD = d; }
  }
  return best;
}

/** fixture id → room id, for the lamps of a level. posOf(fx) is where it stands ([x, y]; a strip's middle). */
export function lampRooms(level, posOf) {
  const out = new Map();
  for (const fx of level?.fixtures || []) if (isLamp(fx)) out.set(fx.id, roomAt(level, posOf(fx)));
  return out;
}

/**
 * The wash of one room from the appearances of its lamps ([{ available, on, brightness 0–1, rgb }]):
 * { on, total, rgb, strength }; strength 0 when none is on (rgb then null).
 */
export function roomWash(apps) {
  const lit = apps.filter(a => a?.available && a.on && a.brightness > 0);
  if (!lit.length) return { on: 0, total: apps.length, rgb: null, strength: 0 };
  const w = lit.reduce((s, a) => s + a.brightness, 0);
  const rgb = [0, 1, 2].map(i => Math.round(lit.reduce((s, a) => s + a.rgb[i] * a.brightness, 0) / w));
  const strength = 1 - lit.reduce((p, a) => p * (1 - Math.min(1, a.brightness)), 1);
  return { on: lit.length, total: apps.length, rgb, strength };
}

/** Every room's wash: Map room id → roomWash(); rooms without lamps are left out. appearanceOf(fixtureId) → appearance. */
export function roomLights(level, posOf, appearanceOf) {
  const by = new Map();
  for (const [id, room] of lampRooms(level, posOf)) if (room) by.set(room, [...(by.get(room) || []), appearanceOf(id)]);
  return new Map([...by].map(([room, apps]) => [room, roomWash(apps)]));
}

/** The warm white a lit room's colour is lifted toward: golden, so a warm lamp reads as light, not as peach or brown. */
export const WARM_WHITE = [255, 232, 160];

/**
 * The colour a lit room's floor is drawn in, from its lamps' mean colour: lifted `lift` of the way toward white, and the warmer the
 * light (red over blue) the more toward WARM_WHITE than plain white. A blue or green light keeps its own hue.
 */
export function washColour(rgb, lift) {
  if (!rgb) return null;
  const warmth = Math.max(0, Math.min(1, (rgb[0] - rgb[2]) / 160));
  const target = [0, 1, 2].map(i => 255 + (WARM_WHITE[i] - 255) * warmth);
  return rgb.map((v, i) => Math.round(v + (target[i] - v) * lift));
}

/**
 * What a tap on a room does in the clean plan (docs/plans/clean-plan.md CL5): { toggle: fixture } when the room has one lamp
 * (it is switched at once), { card: [fixtures] } with two or more (the room card lists them), null with none.
 */
export function roomTap(lamps) {
  if (!lamps?.length) return null;
  return lamps.length === 1 ? { toggle: lamps[0] } : { card: lamps };
}
