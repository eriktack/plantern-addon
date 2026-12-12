// The pure parts of the Lovelace card (docs/archive/ha-11-12.md S14): its config, where the files of a house
// are, and which level it opens on. No DOM, so Node tests cover them; the element is plantern-card.js.

import { levelStack, STACK_MODES } from '../geometry/stack.js';
import { SHADOW_LEVELS } from '../model/shadows.js';
import { LIGHT_MODES, cleanLightMode, configPercent } from '../model/light.js';
import { yardLevelId, yardName } from '../model/yard.js';
import { DEVICE_LAYERS } from '../model/device-layers.js';

export const STACK_CHOICES = STACK_MODES;

/** Where the add-on mirrors the houses (S15); the editor looks here for the list of houses. */
export const DEFAULT_INDEX = '/local/plantern/locations/index.json';

export const CARD_VIEWS = ['2d', '3d', 'birdseye'];
/** dark: the plan's own dark background; card: the theme's card colour; transparent: no card chrome either, the dashboard shows through. */
export const CARD_BACKGROUNDS = ['dark', 'card', 'transparent'];
/** normal: the plan as the viewer draws it; clean: the clean plan for a wall display (docs/plans/clean-plan.md, decision 322). */
export const CARD_STYLES = ['normal', 'clean'];

/**
 * The card's `devices:` (docs/plans/devices.md DV20): which device layers it shows and how, as the viewer's Devices panel does.
 * A map `{ cameras: icons, wifi: coverage }`, or a list `[cameras, smoke]` / `"cameras, smoke"` (icons; `wifi:coverage` for
 * coverage). Returns { layer: 'icons' | 'coverage' } with only the layers on, or undefined for none; throws a message for a
 * layer or step that does not exist, coverage on a layer without one, or coverage on two layers (one at a time, V3).
 */
export function cardDevices(value) {
  if (value === undefined || value === null || value === '' || value === false) return undefined;
  const pairs = Array.isArray(value) || typeof value === 'string'
    ? (Array.isArray(value) ? value : value.split(',')).map(x => String(x).trim()).filter(Boolean).map(x => { const [id, step = 'icons'] = x.split(':').map(s => s.trim().toLowerCase()); return [id, step]; })
    : typeof value === 'object' ? Object.entries(value).map(([id, step]) => [String(id).trim().toLowerCase(), String(step ?? 'icons').trim().toLowerCase()]) : null;
  if (!pairs) throw new Error('devices is a list of layers (cameras, wifi, zigbee, bluetooth, smoke, climate, speakers, other) or a map of layer: icons / coverage.');
  const out = {};
  for (const [id, step] of pairs) {
    const layer = DEVICE_LAYERS.find(l => l.id === id);
    if (!layer) throw new Error(`devices: "${id}" is not a layer (${DEVICE_LAYERS.map(l => l.id).join(', ')}).`);
    if (!['off', 'icons', 'coverage'].includes(step)) throw new Error(`devices: ${id} is off, icons or coverage, not "${step}".`);
    if (step === 'coverage' && !layer.coverage) throw new Error(`devices: ${id} has no coverage to show; use icons.`);
    if (step !== 'off') out[id] = step;
  }
  const covered = Object.keys(out).filter(id => out[id] === 'coverage');
  if (covered.length > 1) throw new Error(`devices: only one layer shows its coverage at a time, not ${covered.join(' and ')}.`);
  return Object.keys(out).length ? out : undefined;
}

/** Check a card config { location, level?, levels?, cycle?, title?, height?, view?, background? }; returns the cleaned config or throws a message for the dashboard editor. */
export function cardConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('The card needs a configuration with a location.');
  const location = String(config.location ?? '').trim();
  if (!location) throw new Error('Choose a house: set location to the URL of its location.json (for example /local/plantern/locations/<house>/location.json).');
  if (!/\.json(\?.*)?$/i.test(location)) throw new Error(`location should be the URL of a location.json, not "${location}".`);
  const height = config.height === undefined || config.height === '' ? undefined : Number(config.height);
  if (height !== undefined && !(height >= 120 && height <= 2000)) throw new Error('height is in pixels, between 120 and 2000.');
  const view = config.view === undefined || config.view === '' ? undefined : String(config.view).toLowerCase();
  if (view !== undefined && !CARD_VIEWS.includes(view)) throw new Error(`view is "2d", "3d" or "birdseye", not "${config.view}".`);
  // angle: the tilt of the bird's-eye view, 0 (straight down) to 60 degrees; empty = 0 (decision 323)
  const angle = config.angle === undefined || config.angle === '' || config.angle === null ? undefined : Number(config.angle);
  if (angle !== undefined && !(angle >= 0 && angle <= 60)) throw new Error('angle is the tilt of the bird\'s-eye view in degrees, between 0 (straight down) and 60.');
  const background = config.background === undefined || config.background === '' ? undefined : String(config.background).toLowerCase();
  if (background !== undefined && !CARD_BACKGROUNDS.includes(background)) throw new Error(`background is one of ${CARD_BACKGROUNDS.join(', ')}, not "${config.background}".`);
  const style = config.style === undefined || config.style === '' ? undefined : String(config.style).toLowerCase();
  if (style !== undefined && !CARD_STYLES.includes(style)) throw new Error(`style is "normal" or "clean", not "${config.style}".`);
  const levels = (Array.isArray(config.levels) ? config.levels : String(config.levels ?? '').split(','))
    .map(x => String(x).trim()).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
  const cycle = config.cycle === undefined || config.cycle === '' || config.cycle === null ? undefined : Number(config.cycle);
  if (cycle !== undefined && !(cycle >= 2 && cycle <= 3600)) throw new Error('cycle is the seconds each floor stays on show, between 2 and 3600.');
  const shadows = config.shadows === undefined || config.shadows === '' ? undefined : String(config.shadows).toLowerCase();
  if (shadows !== undefined && !SHADOW_LEVELS.includes(shadows)) throw new Error(`shadows is one of ${SHADOW_LEVELS.join(', ')}, not "${config.shadows}".`);
  const light = config.light === undefined || config.light === '' ? undefined : cleanLightMode(config.light);
  if (config.light !== undefined && config.light !== '' && light === undefined) throw new Error(`light is one of ${LIGHT_MODES.join(', ')}, not "${config.light}".`);
  const lightMin = configPercent(config.light_min, 'light_min'), lightMax = configPercent(config.light_max, 'light_max');
  if (lightMin !== undefined && lightMax !== undefined && lightMin > lightMax) throw new Error('light_min is above light_max: the low end of the light is at most the high end.');
  // underlay: the house's photo or drawing under the plan (docs/archive/2026-12-12-underlay-plan.md UL7); off unless asked for
  const underlay = config.underlay === undefined || config.underlay === '' || config.underlay === null ? undefined : config.underlay === true || String(config.underlay).toLowerCase() === 'true' ? true : config.underlay === false || String(config.underlay).toLowerCase() === 'false' ? false : null;
  if (underlay === null) throw new Error(`underlay is true or false, not "${config.underlay}".`);
  // yard: false leaves the Yard view out of the floor switch (docs/archive/2026-12-07-yard-plan.md Y12); it is there by default when the house has a yard
  const yard = config.yard === undefined || config.yard === '' || config.yard === null ? undefined : config.yard === true || String(config.yard).toLowerCase() === 'true' ? true : config.yard === false || String(config.yard).toLowerCase() === 'false' ? false : null;
  if (yard === null) throw new Error(`yard is true or false, not "${config.yard}".`);
  const devices = cardDevices(config.devices);
  const wifiBand = config.wifi_band === undefined || config.wifi_band === '' || config.wifi_band === null ? undefined : String(config.wifi_band).replace(/\s*ghz$/i, '');
  if (wifiBand !== undefined && !['2.4', '5'].includes(wifiBand)) throw new Error(`wifi_band is 2.4 or 5, not "${config.wifi_band}".`);
  return {
    ...(shadows ? { shadows } : {}),
    ...(light && light !== 'default' ? { light } : {}),
    ...(lightMin !== undefined ? { light_min: lightMin } : {}),
    ...(lightMax !== undefined ? { light_max: lightMax } : {}),
    location,
    ...(levels.length ? { levels } : {}),
    ...(cycle !== undefined ? { cycle } : {}),
    ...(view && view !== '2d' ? { view } : {}),
    ...(angle !== undefined ? { angle } : {}),
    ...(background && background !== 'dark' ? { background } : {}),
    ...(style === 'clean' ? { style } : {}),
    ...(config.level ? { level: String(config.level) } : {}),
    ...(config.title ? { title: String(config.title) } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(underlay ? { underlay: true } : {}),
    ...(yard === false ? { yard: false } : {}),
    ...(devices ? { devices } : {}),
    ...(wifiBand === '5' ? { wifi_band: '5' } : {}),
  };
}

/** The folder of a URL, with its trailing slash ("/a/b/location.json" gives "/a/b/"). */
export const dirOf = url => url.replace(/[?#].*$/, '').replace(/[^/]*$/, '');

/** { baseUrl, modelUrl } of a house from its location.json URL and the parsed file (its `model` names the model file). */
export function houseUrls(locationUrl, location) {
  const baseUrl = dirOf(locationUrl), model = location?.model || 'model.json';
  // the name comes from the house's own file: a .json file inside the house folder, as the server has it (tools/store/folder.js)
  if (typeof model !== 'string' || !/\.json$/i.test(model) || /^[\\/]|^[a-z][a-z0-9+.-]*:|(^|[\\/])\.\.([\\/]|$)/i.test(model)) throw new Error('the house\'s location.json names a model file that is not a .json file inside the house folder');
  return { baseUrl, modelUrl: baseUrl + model };
}

/** The houses in a mirrored locations/index.json as [{ id, name, url }]: url is what a card's `location` holds. */
export function housesFromIndex(indexUrl, index) {
  const dir = dirOf(indexUrl);
  return (index?.locations || []).map(h => ({ id: h.id, name: h.name || h.id, url: `${dir}${h.path || `${h.id}/`}location.json` }));
}

/** The level a card opens on: the configured one, else the ground floor (elevation 0), else the first. */
export function chooseCardLevel(model, wanted) {
  const levels = model?.levels || [];
  return levels.find(l => l.id === wanted) || levels.find(l => l.elevation === 0) || levels[0] || null;
}

/**
 * Which floors a card shows and how: { levels, mode }.
 *   select   no floors chosen: every floor, with a picker
 *   single   one floor chosen: just that one, no picker
 *   together several floors chosen: all on show at once, no picker
 *   cycle    `cycle` seconds set (with more than one floor to show): one at a time, a slideshow
 * Floors come in elevation order, bottom first; an unknown id in the config is ignored.
 */
export function cardLevels(model, cfg) {
  const all = (model?.levels || []).slice().sort((a, b) => (a.elevation || 0) - (b.elevation || 0));
  const wanted = new Set(cfg?.levels || []);
  const picked = all.filter(l => wanted.has(l.id));
  // every floor ticked is the same as none ticked: all floors, with the floor picker (not "together", which has no picker)
  const everyFloor = picked.length === all.length;
  const levels = picked.length && !everyFloor ? picked : all;
  const mode = cfg?.cycle > 0 && levels.length > 1 ? 'cycle' : picked.length > 1 && !everyFloor ? 'together' : picked.length === 1 && !everyFloor ? 'single' : 'select';
  return { levels, mode };
}

/** The id of the Yard entry in the card's floor switch (not a level id: level ids have no '@'). */
export const YARD_ENTRY = '@yard';

/**
 * The floors of the card's switch: cardLevels(), plus the Yard view first (below the floors, as in the viewer) when the
 * house has a yard with a boundary, the card picks among all floors (`select`) and `yard: false` is not set (Y12).
 * The Yard entry is { id: YARD_ENTRY, name, yard: true, level }: `level` is the ground floor it is drawn on.
 * `level: yard` in the config opens on it.
 */
export function cardPool(model, cfg) {
  const { levels, mode } = cardLevels(model, cfg);
  const ground = model?.yard?.boundary?.length >= 3 && mode === 'select' && cfg?.yard !== false ? levels.find(l => l.id === yardLevelId(model)) : null;
  return { levels: ground ? [{ id: YARD_ENTRY, name: yardName(model), yard: true, level: ground }, ...levels] : levels, mode };
}

/** The level an entry of the switch draws: the ground floor for the Yard entry, else the level itself. */
export const entryLevel = e => (e?.yard ? e.level : e) ?? null;

/** The floor after `current` in a slideshow (the first again after the last). */
export function nextLevel(levels, current) {
  if (!levels?.length) return null;
  const i = levels.indexOf(current);
  return levels[(i + 1) % levels.length];
}

/** The floor one step away (dir +1 or −1, wrapping), for the arrows and swipes. From nowhere: the first or the last. */
export function stepLevel(levels, current, dir) {
  if (!levels?.length) return null;
  const n = levels.length, i = levels.indexOf(current);
  if (i < 0) return dir > 0 ? levels[0] : levels[n - 1];
  return levels[(i + (dir > 0 ? 1 : n - 1)) % n];
}

/**
 * The stack shown in the card's 3D view (CD4). `choice` is the header's switch ('this' | 'below' | 'all', remembered in
 * the browser) or undefined: then one floor is shown alone and several are pulled apart, as they always were.
 * With a choice, the floors stack as chosen; with several floors on show only those are kept.
 */
// The 3D stack of the card. Several floors on show (ticked together) are pulled apart as the 2D plan shows them, and the stack
// menu does not apply. Otherwise the stack choice (this, below, all) is taken within `allowed` (the floors the card may show), if given.
export function cardStack(model, levels, choice, allowed) {
  const first = levels?.[0];
  if (!first) return [];
  if (first.yard) return levelStack(model, first.level, 'all', false);   // the Yard view: the whole house from outside, every floor (as the viewer's)
  if (levels.length > 1) return levelStack(model, first, 'all', true).filter(st => levels.includes(st.level));
  const mode = choice || 'this', scope = allowed?.length ? allowed : null;   // no list: the building's floors, as before
  return levelStack(model, first, mode, mode !== 'this').filter(st => !scope || scope.includes(st.level));
}
