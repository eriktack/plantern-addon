// What devices say on the plan from their Home Assistant state (docs/plans/devices.md DV14 to DV16, V6). Pure: a level, the
// bindings (location.json) and getState(entityId).
//   - a smoke detector's alarm: its bound binary_sensor on (or a sensor saying detected / smoke), shown even with its layer off (V6);
//   - a camera or an access point that is offline is shown even with its layer off (V6), ringed red as before (DV11);
//   - room climate: the mean temperature (and humidity) of the climate sensors standing in each room (DV15);
//   - a speaker: playing, paused or idle from its media_player (DV16); its title is in the popover (stateText()).

import { deviceStatus } from './device-info.js';
import { pointInPolygon } from '../geometry/polygon.js';
import { wifiInputs } from '../model/wifi.js';
import { northAngleOf } from '../model/orientation.js';

const ALARM = new Set(['on', 'detected', 'smoke', 'alarm', 'emergency', 'problem']);

/** Whether a smoke detector is in alarm: its own entity (a binary_sensor: on = smoke) says so. */
export function smokeAlarm(fx, binding, getState) {
  if (fx?.kind !== 'device' || fx.role !== 'smoke' || !binding?.entity) return false;
  return ALARM.has(String(getState(binding.entity)?.state ?? '').toLowerCase());
}

/** A speaker's state: 'playing', 'paused', 'idle' (on, standby, idle) or null (off, unknown, not linked). */
export function speakerState(fx, binding, getState) {
  if (fx?.kind !== 'device' || fx.role !== 'speaker' || !binding?.entity) return null;
  const s = getState(binding.entity)?.state;
  if (s === 'playing' || s === 'paused') return s;
  if (s === 'idle' || s === 'on' || s === 'standby' || s === 'buffering') return s === 'buffering' ? 'playing' : 'idle';
  return null;
}

/**
 * Whether a device is shown although its layer is off (V6): a smoke detector in alarm, a camera or access point offline.
 * Only its icon (no coverage).
 */
export function alwaysShown(fx, binding, getState) {
  if (smokeAlarm(fx, binding, getState)) return true;
  return (fx?.kind === 'camera' || fx?.kind === 'ap') && deviceStatus(fx, binding, getState) === 'offline';
}

const number = st => { const v = Number(st?.state); return st && Number.isFinite(v) ? v : null; };

/**
 * The climate of each room with a climate sensor in it (DV15): [{ room, temperature, humidity, sensors }], the mean of the
 * room's sensors that answer (a sensor's `temperature` / `humidity` links, or its own entity when that is a temperature).
 * `pos(fx)` is the fixture's plan position (geo.fixturePos). Rooms whose sensors give nothing are left out.
 */
export function roomClimate(level, bindings, getState, pos) {
  const rooms = new Map();
  for (const fx of level?.fixtures || []) {
    if (fx.kind !== 'device' || fx.role !== 'climate') continue;
    const p = pos(fx), room = p && (level.rooms || []).find(r => r.polygon?.length >= 3 && pointInPolygon(p, r.polygon));
    if (!room) continue;
    const b = bindings?.[fx.id] || {};
    const own = b.entity && getState(b.entity);
    const t = number(b.temperature && getState(b.temperature)) ?? (own?.attributes?.device_class === 'temperature' ? number(own) : null);
    const h = number(b.humidity && getState(b.humidity)) ?? (own?.attributes?.device_class === 'humidity' ? number(own) : null);
    if (t === null && h === null) continue;
    const e = rooms.get(room.id) || { room, t: [], h: [] };
    if (t !== null) e.t.push(t); if (h !== null) e.h.push(h);
    rooms.set(room.id, e);
  }
  const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  return [...rooms.values()].map(e => ({ room: e.room, temperature: mean(e.t), humidity: mean(e.h), sensors: Math.max(e.t.length, e.h.length) }));
}

/** A room's climate as written on the plan: "21.4°" or "21.4° · 45 %". */
export function climateText(c) {
  const parts = [];
  if (c.temperature !== null) parts.push(`${c.temperature.toFixed(1)}°`);
  if (c.humidity !== null) parts.push(`${Math.round(c.humidity)} %`);
  return parts.join(' · ');
}

/**
 * What the plan's drawDevices() is given, for the viewer and the card alike (DV20): the layer steps, the device states and the
 * room climate, and the Wi-Fi estimate when that layer shows its coverage. `level` is the level as drawn (the house part of the
 * ground floor), `levelId` the model's level; `allGeos` every level's geometry (the Wi-Fi of the floors above and below counts).
 * `always` (default alwaysShown): what shows with its layer off; the card passes smokeAlarm when it has no `devices:` of its own.
 */
export function devicesDrawn({ model, level, levelId = level?.id, geo, allGeos, settings, bindings = {}, getState, layers, band = '2.4', focus = null, status = null, always = alwaysShown }) {
  let wifi = layers.wifi === 'coverage' && levelId ? wifiInputs(model, levelId, allGeos, settings, band) : null;
  if (wifi && wifi.aps.some(a => a.id === focus)) wifi = { ...wifi, aps: wifi.aps.filter(a => a.id === focus) };   // one access point in focus: its own reach
  const climate = layers.climate !== 'off' && level && geo ? roomClimate(level, bindings, getState, fx => geo.fixturePos(fx)) : [];
  return {
    layers, northAngle: northAngleOf(model), status: status || (fx => deviceStatus(fx, bindings[fx.id], getState)), focus,
    always: fx => always(fx, bindings[fx.id], getState), alarm: fx => smokeAlarm(fx, bindings[fx.id], getState), playing: fx => speakerState(fx, bindings[fx.id], getState),
    climate, ...(wifi ? { wifi } : {}),
  };
}

/**
 * A key of what the devices show (alarm, playing, online and, with `climate`, each room's text): the card draws its plans again
 * only when it changes, not on every state Home Assistant sends (a temperature to the hundredth, a battery level). `geoOf(levelId)`.
 */
export function deviceKey(model, bindings, getState, { climate = false, geoOf = null } = {}) {
  const parts = [];
  for (const lv of model?.levels || []) {
    for (const fx of lv.fixtures || []) {
      if (!['camera', 'ap', 'device'].includes(fx.kind)) continue;
      const b = bindings?.[fx.id];
      parts.push(`${fx.id}:${smokeAlarm(fx, b, getState) ? 'A' : ''}${speakerState(fx, b, getState) ?? ''}:${deviceStatus(fx, b, getState)}`);
    }
    if (climate && geoOf) for (const c of roomClimate(lv, bindings, getState, fx => geoOf(lv.id)?.fixturePos(fx))) parts.push(`${c.room.id}=${climateText(c)}`);
  }
  return parts.join('|');
}
