// The light of each room, for the clean plan's wash (docs/plans/clean-plan.md CL2, decision 322). Pure.
// A room's lamps are the lamps and LED strips standing in it (lit objects included: they are derived lamps on the level);
// switches and devices are not lamps. The wash is the mean colour of the lamps that are on, weighted by brightness, and
// its strength grows with each lamp on: 1 − Π(1 − brightness), so two half-bright lamps are brighter than one, never over 1.

import { pointInPolygon } from '../geometry/polygon.js';
import { isDevice } from '../model/devices.js';

export const isLamp = fx => (fx?.kind === 'lamp' || fx?.kind === 'strip') && !isDevice(fx);

/** The id of the room a point stands in (the first room whose outline holds it), or null. */
export function roomAt(level, p) {
  if (!p) return null;
  return (level?.rooms || []).find(r => r.polygon?.length >= 3 && pointInPolygon(p, r.polygon))?.id ?? null;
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
