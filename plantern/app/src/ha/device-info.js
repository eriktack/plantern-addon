// What a device's popover says (docs/plans/devices.md DV10 to DV12): its state from Home Assistant and its own values.
// Pure: a device fixture, its binding (location.json `bindings[<id>]`) and a getState(entityId) → the lines to show.
//   bindings[<id>] = { entity?: "camera.front" | "binary_sensor.ap_hall" | …, clients?, battery?, temperature?, humidity?, media? }
// `entity` is the device itself (a camera's camera.*, an access point's connectivity sensor or tracker, …); the extra names
// are sensors shown as lines of the popover. Nothing here writes to Home Assistant.

import { isDevice, fixtureNoun } from '../model/devices.js';

/** The extra entities a device's binding may name, in the order the popover lists them. */
export const DEVICE_EXTRAS = ['clients', 'battery', 'temperature', 'humidity', 'media'];
export const EXTRA_LABEL = { clients: 'Clients', battery: 'Battery', temperature: 'Temperature', humidity: 'Humidity', media: 'Playing' };

/** Every entity a device's binding names (the device's own first). */
export const deviceEntities = b => [b?.entity, ...DEVICE_EXTRAS.map(k => b?.[k])].filter(e => typeof e === 'string' && e);

const DOWN = new Set(['off', 'not_home', 'disconnected', 'offline', 'unavailable']);

/**
 * Whether a device is there: 'unbound' (no entity), 'unknown' (HA has no state for it, or `unknown`), 'offline'
 * (`unavailable`, or a connectivity sensor or tracker that says off / not_home), else 'online'. A smoke detector's
 * binary_sensor is its alarm, not its connection: off is online there.
 */
export function deviceStatus(fx, binding, getState) {
  const e = binding?.entity || deviceEntities(binding)[0];       // a room sensor may have only its temperature and humidity
  if (!e) return 'unbound';
  const s = getState(e)?.state;
  if (s === undefined || s === 'unknown') return 'unknown';
  if (s === 'unavailable') return 'offline';
  if (fx?.role === 'smoke' || fx?.role === 'climate' || fx?.role === 'speaker' || /^(camera|media_player|sensor)\./.test(e)) return 'online';
  return DOWN.has(s) ? 'offline' : 'online';
}

export const STATUS_TEXT = { unbound: 'not linked to Home Assistant', unknown: 'no state from Home Assistant', offline: 'offline', online: 'online' };

/** An HA state as a person reads it: the value with its unit, a media player's title. */
export function stateText(st) {
  if (!st) return 'not found in Home Assistant';
  const a = st.attributes || {};
  if (st.state === 'unavailable' || st.state === 'unknown') return st.state;
  if (st.entity_id?.startsWith('media_player.')) {
    const title = [a.media_artist, a.media_title].filter(Boolean).join(' – ');
    return title && st.state === 'playing' ? `${title}` : st.state;
  }
  const unit = a.unit_of_measurement;
  return unit ? `${st.state}${unit === '%' ? '' : ' '}${unit}` : st.state;
}

/** The model's own values of a device, as short lines (what was measured or set in the Editor). */
export function deviceFacts(fx) {
  const out = [];
  if (fx.kind === 'camera') {
    if (Number.isFinite(fx.bearing)) out.push({ label: 'Looks towards', value: `${Math.round(fx.bearing)}°` });
    if (Number.isFinite(fx.fov)) out.push({ label: 'Angle of view', value: `${fx.fov}°` });
    if (Number.isFinite(fx.range)) out.push({ label: 'Range', value: `${(fx.range / 1000).toFixed(1)} m` });
  } else if (fx.kind === 'ap') {
    if (fx.bands?.length) out.push({ label: 'Bands', value: fx.bands.map(b => `${b} GHz`).join(', ') });
    if (fx.mount) out.push({ label: 'Mounted', value: fx.mount === 'ceiling' ? 'on the ceiling' : 'on a wall' });
    if (fx.outdoor) out.push({ label: 'Outdoor', value: 'yes' });
  } else if (fx.kind === 'device' && Number.isFinite(fx.range)) out.push({ label: 'Reach', value: `${(fx.range / 1000).toFixed(1)} m` });
  if (Number.isFinite(fx.z)) out.push({ label: 'Height', value: `${fx.z} mm` });
  return out;
}

/**
 * The popover of a device: { title, noun, status, statusText, entity, rows: [{ label, value, entity }], facts, camera }.
 * `camera` is the camera entity whose still image the popover shows (DV11), or null.
 */
export function deviceInfo(fx, binding, getState) {
  if (!isDevice(fx)) return null;
  const status = deviceStatus(fx, binding, getState);
  const own = binding?.entity;
  const rows = [];
  // a smoke detector's state is its alarm (DV14): said as such, not as on / off
  const smokeText = st => (st?.state === 'on' ? 'Smoke alarm!' : st?.state === 'off' ? 'Clear' : stateText(st));
  if (own) rows.push({ label: fx.role === 'smoke' ? 'Alarm' : fx.role === 'speaker' ? 'Playing' : 'State', value: fx.role === 'smoke' ? smokeText(getState(own)) : stateText(getState(own)), entity: own });
  for (const k of DEVICE_EXTRAS) if (binding?.[k]) rows.push({ label: EXTRA_LABEL[k], value: stateText(getState(binding[k])), entity: binding[k] });
  const noun = fixtureNoun(fx);
  return {
    title: fx.name || noun[0].toUpperCase() + noun.slice(1),
    noun, status, statusText: STATUS_TEXT[status], entity: own || null, rows,
    facts: deviceFacts(fx),
    camera: fx.kind === 'camera' && /^camera\./.test(own || '') && status !== 'offline' ? own : null,
  };
}

/** Problems with a device's binding: extra entities on something that is not a device, or names that are not entity ids. */
export function checkDeviceBinding(id, b, fx) {
  const out = [], extras = DEVICE_EXTRAS.filter(k => b?.[k] !== undefined);
  if (extras.length && !isDevice(fx)) out.push({ severity: 'error', id, msg: `${extras.join(', ')}: only a device (camera, access point, sensor) takes these links` });
  for (const k of extras) if (typeof b[k] !== 'string' || !/^[a-z_]+\.[a-z0-9_]+$/.test(b[k])) out.push({ severity: 'warn', id, msg: `${k}: "${b[k]}" does not look like an HA entity id` });
  if (fx?.kind === 'camera' && b?.entity && !/^camera\./.test(b.entity)) out.push({ severity: 'warn', id, msg: `a camera is linked to a camera.* entity, not "${b.entity}"` });
  return out;
}

/** The extra entities the Editor offers for a device (DV12): an access point's client count, a sensor's battery, a room sensor's values. */
export function deviceExtraKeys(fx) {
  if (fx?.kind === 'ap') return ['clients'];
  if (fx?.kind !== 'device') return [];
  if (fx.role === 'climate') return ['temperature', 'humidity', 'battery'];
  if (fx.role === 'speaker') return [];
  return ['battery'];
}

/** The kind suggestEntities() takes for a device's own entity (src/ha/suggest.js). */
export const deviceSuggestKind = fx => (fx?.kind === 'device' ? `device:${fx.role}` : fx?.kind);
