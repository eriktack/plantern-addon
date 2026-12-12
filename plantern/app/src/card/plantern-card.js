// The Plantern Lovelace card (docs/archive/ha-11-12.md S14): the plan of a house with its lamps and switches
// live, in 2D or 3D. Home Assistant hands the card `hass`, so there is no URL and no token (HassHA). The house files
// are the ones the add-on mirrors to /local/plantern/ (S15). Config:
//   type: custom:plantern-card
//   location: /local/plantern/locations/<house>/location.json
//   level: <level id>   (optional, the floor it opens on)   title: <text>   (optional)
//   levels: [<level id>, …]   (optional: only these floors. One: that floor, no picker. Several: shown together, no picker)
//   cycle: <seconds>          (optional: with several floors, show them one at a time, a slideshow; no levels = all of them)
//   view: 2d | 3d | birdseye  (optional, what it opens on; the header has a switch. birdseye: one floor from above at a tilt, north up)
//   angle: 0-60               (optional: the bird's-eye tilt in degrees, 0 straight down; empty = 0)
//   style: normal | clean     (optional: clean is the calm plan for a wall display: lit rooms filled with their light, a tap in a room switches its lamp or lists its lamps)
//   background: dark | card | transparent   (optional: the plan's dark, the theme's card colour, or the dashboard behind; on a light theme the plan goes light)
//   shadows: none | few | average | lots | all   (optional: how many lamps cast shadows in 3D; empty = the house's setting for this kind of device)
//   light: default | daylight | set   (optional, 3D: default (day/night) follows the sun at the house, daylight keeps it on, set holds the light at the low end of the range)
//   light_min: 0-100, light_max: 0-100   (optional: the low end (night, or the set light) and the high end (full sun), in percent; empty = the house's night light, and 100)
//   height: <px>              (optional, the least height: the card fills the space its dashboard gives it)
//   yard: false               (optional: no Yard view in the floor switch; it is there when the house has a yard. level: yard opens on it)
// Everything but the DOM lives in card-core.js, ../ha/fixture.js and the same geometry and plan modules the viewer uses.

import { cardConfig, houseUrls, housesFromIndex, chooseCardLevel, cardPool, entryLevel, YARD_ENTRY, nextLevel, stepLevel, cardStack, STACK_CHOICES, DEFAULT_INDEX } from './card-core.js';
import { paletteFor, backgroundColour, CLEAN_PALETTE } from '../render2d/palette.js';
import { roomTap } from '../ha/room-light.js';
import { BIRD_ANGLE } from '../render3d/birdseye.js';
import { createRoomCard } from '../room-card.js';
import { readPrefs, writePrefs } from '../model/prefs.js';
import { shadowLevel, SHADOW_COUNT, SHADOW_LEVELS, SHADOW_LABEL } from '../model/shadows.js';
import { lightFor, lightPercents, LIGHT_MODES, LIGHT_LABELS } from '../model/light.js';
import { houseDaylight } from '../geometry/sun.js';
import { createDualSlider } from '../dual-slider.js';
import { buildModelGeometry, buildLevelGeometry, occluders } from '../geometry/level.js';
import { addLitLamps } from '../model/lit.js';
import { resolveSettings } from '../model/settings.js';
import { createPlanView } from '../render2d/plan.js';
import { createAssetCache } from '../render3d/assets.js';
import { HassHA } from '../ha/hass.js';
import { boundEntities } from '../ha/client.js';
import { fixtureAppearance, toggleCalls } from '../ha/fixture.js';
import { doorStates, doorEntities, doorKey as doorKeyOf } from '../ha/door.js';
import { coalesce } from '../coalesce.js';
import { createFloorSwitch, showFloorSwitch } from '../floor-switch.js';
import { materialTable, setDesignLibrary, setLibraryTextureBase } from '../model/materials.js';
import { placedUnderlays } from '../model/underlays.js';
import { devicesDrawn, smokeAlarm, alwaysShown, deviceKey } from '../ha/device-live.js';
import { normalizeLayers, layerOf } from '../model/device-layers.js';
import { deviceScene } from '../geometry/device3d.js';
import { deviceEntities } from '../ha/device-info.js';
import { yardLevelId, roofsAbove } from '../model/yard.js';
import { houseOnly } from '../model/house-part.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const getText = async url => {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
};
const parseJson = (url, text) => { try { return JSON.parse(text); } catch (e) { throw new Error(`${url}: malformed JSON (${e.message})`); } };
const getJson = async url => parseJson(url, await getText(url));

// how often the card looks for a changed house (the add-on publishes within about a minute of a save)
const WATCH_MS = 30 * 1000;

const STYLE = `
  :host { display: block; height: 100%; }
  ha-card { display: flex; flex-direction: column; height: 100%; overflow: hidden; box-sizing: border-box; }
  /* the header wraps instead of squeezing: the title keeps a readable width, the 2D / 3D switch is never cut, and the floors choice of the 3D view is one compact menu (issue #32) */
  .hd { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 12px 16px 0; }
  .hd .t { flex: 1 1 7em; min-width: 0; font-size: 1.1em; font-weight: 500; color: var(--primary-text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hd .view { flex: none; }
  .hd select.stack { flex: 0 1 auto; min-width: 0; max-width: 100%; font: inherit; padding: 5px 28px 5px 14px; border: 1px solid var(--divider-color, #888); border-radius: 999px; color: var(--primary-text-color); background: var(--card-background-color, transparent); cursor: pointer; }
  .seg { display: inline-flex; border: 1px solid var(--divider-color, #888); border-radius: 999px; overflow: hidden; }
  .seg button { font: inherit; border: 0; padding: 4px 14px; cursor: pointer; color: var(--primary-text-color); background: transparent; }
  .seg button.on { background: var(--primary-color, #03a9f4); color: var(--text-primary-color, #fff); }
  .lv { display: flex; flex: 0 0 auto; gap: 8px; padding: 10px 16px 0; overflow-x: auto; scrollbar-width: none; }   /* never squeezed by the stage: the floor pills keep their height (3D) */
  .lv button { font: inherit; font-weight: 500; flex: 0 0 auto; border: 1px solid var(--divider-color, #888); border-radius: 999px; padding: 7px 18px; cursor: pointer; color: var(--primary-text-color); background: transparent; transition: background .15s, color .15s; }
  .lv button:hover { background: var(--secondary-background-color, #0001); }
  .lv button.on { background: var(--primary-color, #03a9f4); border-color: var(--primary-color, #03a9f4); color: var(--text-primary-color, #fff); }
  .lv .now { flex: 0 0 auto; padding: 6px 4px; color: var(--secondary-text-color); font-weight: 500; }
  .lv button.arr { padding: 6px 12px; }
  .stage { position: relative; flex: 1 1 auto; min-height: var(--plantern-height, 420px); margin-top: 8px; }
  .plans { position: absolute; inset: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); grid-auto-rows: minmax(0, 1fr); gap: 2px; }
  .pl { position: relative; min-width: 0; min-height: 0; }
  svg, .v3d { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  svg { background: #1a1d22; touch-action: pan-y; user-select: none; }
  .cap { position: absolute; left: 10px; top: 8px; padding: 2px 10px; border-radius: 999px; font-size: 0.85em; color: #fff; background: rgba(0, 0, 0, .45); pointer-events: none; }
  .v3d canvas { display: block; width: 100%; height: 100%; }
  [hidden] { display: none !important; }
  ha-card[data-bg="card"] svg, ha-card[data-bg="transparent"] svg { background: transparent; }
  ha-card[data-bg="card"] .cap, ha-card[data-bg="transparent"] .cap { color: var(--primary-text-color); background: var(--secondary-background-color, #0001); }
  ha-card[data-bg="transparent"] { background: none; box-shadow: none; border: 0; }
  .fix { cursor: pointer; }
  .lbl { pointer-events: none; }
  ha-card { position: relative; }
  /* messages float over the plan as a toast, so showing or hiding one never moves the plan */
  .msg { position: absolute; left: 50%; bottom: 14px; transform: translate(-50%, 8px); max-width: calc(100% - 32px); box-sizing: border-box;
         padding: 8px 16px; border-radius: 999px; font-size: 0.9em; line-height: 1.3; text-align: center; color: #fff;
         background: rgba(32, 36, 42, .92); box-shadow: 0 2px 8px rgba(0, 0, 0, .35); opacity: 0; pointer-events: none; transition: opacity .2s, transform .2s; z-index: 2; }
  .msg.show { opacity: 1; transform: translate(-50%, 0); }
  .msg.err { background: var(--error-color, #db4437); }
  /* the floor switch on the plan (floor-switch.js) in the dashboard's theme */
  .fsw { --fs-bg: color-mix(in srgb, var(--card-background-color, #1c1f25) 88%, transparent); --fs-fg: var(--primary-text-color, #e1e1e1);
         --fs-line: var(--divider-color, #3a404b); --fs-acc: var(--primary-color, #03a9f4); --fs-on: var(--text-primary-color, #fff);
         --fs-hover: color-mix(in srgb, var(--primary-text-color, #fff) 9%, transparent); font-family: inherit; }
`;

class PlanternCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._token = 0;                                              // a newer load makes an older one stop
    this._plans = [];                                             // the 2D plans on show: [{ level, svg, view }]
  }

  setConfig(config) {
    this._cfg = cardConfig(config);                               // throws a message HA shows in the editor
    this._load();
  }

  set hass(hass) {
    this._hass = hass;
    this._ha?.setHass(hass);
    // the dashboard's theme (or its light/dark mode) changed: the plan may need the other palette, once HA has applied the colours
    const theme = `${hass?.themes?.theme ?? ''}|${hass?.themes?.darkMode ?? ''}`;
    if (this._theme !== undefined && theme !== this._theme) requestAnimationFrame(() => this._themeChanged?.());
    this._theme = theme;
  }

  getCardSize() { return Math.max(3, Math.round((this._cfg?.height || 420) / 50)); }

  connectedCallback() {
    this._startWatch?.();
    this._ro ??= new ResizeObserver(() => { if (this._mode === '2d') this._plans.forEach(p => p.view.fit()); });
    this._plans.forEach(p => this._ro.observe(p.svg));
    this._startCycle?.();
    this._startLight?.();
  }
  disconnectedCallback() { this._ro?.disconnect(); this._stopCycle?.(); this._stopLight?.(); this._stopWatch?.(); }

  static getConfigElement() { return document.createElement('plantern-card-editor'); }
  static async getStubConfig() {
    try {
      const first = housesFromIndex(DEFAULT_INDEX, await getJson(DEFAULT_INDEX))[0];
      if (first) return { location: first.url };
    } catch { /* not mirrored yet: the editor explains */ }
    return { location: '/local/plantern/locations/demo/location.json' };
  }

  /** A toast over the plan. `''` hides it. It fades out by itself after a few seconds (longer for errors) unless `sticky`. */
  _say(text, err = false, sticky = false) {
    const m = this.shadowRoot.querySelector('.msg');
    if (!m) return;
    clearTimeout(this._toast);
    if (!text) { m.classList.remove('show'); return; }
    m.textContent = text;
    m.className = err ? 'msg err show' : 'msg show';
    if (!sticky) this._toast = setTimeout(() => m.classList.remove('show'), err ? 7000 : 4000);
  }

  async _load() {
    const token = ++this._token, cfg = this._cfg;
    this._stopCycle?.(); this._startCycle = this._stopCycle = null;
    this._stopLight?.(); this._startLight = this._stopLight = null;
    this._stopWatch?.(); this._startWatch = this._stopWatch = null;
    this._view3d?.dispose?.();                                       // a reload gives back the old 3D view's renderer
    this._ro?.disconnect();
    for (const p of this._plans || []) p.view.dispose();
    this._plans = [];
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card data-bg="${cfg.background || 'dark'}"><div class="hd"></div><div class="lv" hidden></div><div class="stage"><div class="plans"></div><div class="v3d" hidden></div></div><div class="msg"></div></ha-card>`;
    this._say('Loading…', false, true);
    this._v3dEl = this.shadowRoot.querySelector('.v3d');
    this._view3d = null; this._loading3d = null; this._mode = '2d';
    try {
      const locText = await getText(cfg.location), loc = parseJson(cfg.location, locText);
      const { baseUrl, modelUrl } = houseUrls(cfg.location, loc);
      const modelText = await getText(modelUrl), model = parseJson(modelUrl, modelText);
      model.levels ??= []; model.checks ??= [];
      // the design library's materials, published next to the card (object-designs/ under the same root as the card)
      const root = cfg.location.replace(/locations\/.*$/, '');
      setDesignLibrary(await getJson(`${root}object-designs/materials/library.json`).catch(() => ({})));
      setLibraryTextureBase(`${root}object-designs/textures/`);
      if (token !== this._token) return;
      this._show(cfg, loc, model, baseUrl);
      this._watch(cfg, baseUrl, modelUrl, [locText, modelText, await getText(`${baseUrl}glb/index.json`).catch(() => '')]);
    } catch (e) {
      if (token === this._token) this._say(`Plantern: ${e.message}`, true, true);
    }
  }

  /**
   * Looks for a changed house now and then (the add-on publishes a saved change within about a minute, and the card used to
   * read it only when the dashboard loaded): when the house, its model or the published library models differ from what was
   * drawn, the card loads again, on the same floor and in the same view.
   */
  _watch(cfg, baseUrl, modelUrl, drawn) {
    const token = this._token;
    let timer = null, busy = false;
    const look = async () => {
      if (busy || document.hidden || !this.isConnected || token !== this._token) return;
      busy = true;
      try {
        const now = [await getText(cfg.location), await getText(modelUrl), await getText(`${baseUrl}glb/index.json`).catch(() => '')];
        if (token === this._token && now.some((t, i) => t !== drawn[i])) {
          this._keep = this._state?.() ?? null;
          this._load();
        }
      } catch { /* the add-on is restarting or the network is away: look again next time */ }
      busy = false;
    };
    const onVisible = () => { if (!document.hidden) look(); };
    this._startWatch = () => { timer ??= setInterval(look, WATCH_MS); document.addEventListener('visibilitychange', onVisible); };
    this._stopWatch = () => { clearInterval(timer); timer = null; document.removeEventListener('visibilitychange', onVisible); };
    if (this.isConnected) this._startWatch();
  }

  _show(cfg, loc, model, baseUrl) {
    const root = this.shadowRoot, bindings = loc.bindings || {};
    const geos = buildModelGeometry(model, { headroom: l => resolveSettings(loc, l).stairHeadroom });
    addLitLamps(model, geos, o => o.light);   // a lit object is a lamp (lit.js); the card has no server, so only the light its object stores
    const ha = new HassHA({ entities: boundEntities(loc) });
    const getState = id => ha.getState(id);
    const { levels: pool, mode: levelMode } = cardPool(model, cfg);     // select | single | together | cycle; with select, the Yard view first when the house has one (Y12)
    const keep = this._keep; this._keep = null;                     // a reload after a change: the same floor and view as before
    let current = pool.find(l => l.id === keep?.level) || pool.find(l => l.id === (cfg.level === 'yard' ? YARD_ENTRY : cfg.level)) || (levelMode === 'select' ? chooseCardLevel(model, cfg.level) : pool[0]) || null;
    const shown = () => levelMode === 'together' ? pool : current ? [current] : [];
    const levelName = l => l.name || l.id;

    const hd = root.querySelector('.hd'), lv = root.querySelector('.lv'), plansEl = root.querySelector('.plans');
    hd.innerHTML = `<div class="t">${esc(cfg.title ?? loc.name ?? '')}</div><span class="seg view"><button data-v="2d" class="on">2D</button><button data-v="3d">3D</button><button data-v="birdseye" title="One floor from above at a tilt">Bird's-eye</button></span><select class="stack" hidden aria-label="Floors in the 3D view"><option value="this">This floor</option><option value="below">This and below</option><option value="all">All floors</option></select>`;
    if (cfg.height) this.shadowRoot.host.style.setProperty('--plantern-height', `${cfg.height}px`);

    const fixtureLabel = fx => fx.name || fx.id;
    const hooks = {
      onFixtureClick: async fx => {
        const r = toggleCalls(bindings, getState, fx);
        if (r.error) return this._say(r.error, true);
        try { await Promise.all(r.calls.map(c => ha.callService(c.domain, c.service, {}, c.target))); this._say(''); }
        catch (e) { this._say(`Home Assistant: ${e.message}`, true); }
      },
    };
    let view3d = null;
    // the clean plan's room card (CL5): the lamps of a room, each switched with a tap; `view` is the plan it was opened on
    const roomCard = createRoomCard(root.querySelector('.stage'), {
      onToggle: fx => hooks.onFixtureClick(fx),
      onAll: (fxs, on) => fxs.forEach(fx => { const a = roomCard.view?.appearanceOf(fx.id); if (a?.available && !!a.on !== on) hooks.onFixtureClick(fx); }),
      label: fixtureLabel,
      appearance: fx => roomCard.view?.appearanceOf(fx.id),
    });
    hooks.onAppearance = id => { if (roomCard.has(id)) roomCard.update(); };
    // asset models of the house (its own assets/ folder; the card has no shared one), decision 146; the models of its library objects are published by
    // the add-on next to the house's files (glb/index.json, glb/<hash>.glb), because the card cannot reach the add-on's API (docs/archive/2026-10-20-card-blueprint-models.md)
    // models that have loaded redraw the plans once after a quiet moment, not once each; the 3D view places each model itself when it arrives
    const plansAfterAssets = coalesce(() => renderPlans({ with3d: false }));
    const assets = createAssetCache({ houseBase: baseUrl, sharedBase: null, published: `${baseUrl}glb/`, onChange: plansAfterAssets });
    for (const lv of model.levels) for (const o of lv.objects || []) if (o.kind === 'asset') assets.loadFor(o);   // a library object is read from what the add-on published, so its colour and marker are right before 3D opens
    const looks = { materials: materialTable(model), baseUrl, assets, assetStatus: n => assets.status(n), assetColour: n => assets.mainColour(n) };
    // the plan's colours: the dark plan, or the light one on a light theme (CD3); the 3D shadows: the house's setting for this device, or the card's own (CD6)
    // (what the plan sits on is read again when the dashboard's theme changes, see `set hass`)
    const cardStyle = getComputedStyle(root.querySelector('ha-card'));
    const pickPalette = () => cfg.style === 'clean' ? CLEAN_PALETTE : paletteFor(cfg.background, backgroundColour(cfg.background, name => cardStyle.getPropertyValue(name)));
    let palette = pickPalette();
    this._themeChanged = () => { const next = pickPalette(); if (next !== palette) { palette = next; renderPlans(); } };
    const deviceKind = () => (globalThis.matchMedia?.('(pointer: coarse)').matches ? 'mobile' : 'desktop');
    const stackChoice = () => (STACK_CHOICES.includes(readPrefs().stack) ? readPrefs().stack : undefined);
    const doorKey = () => doorKeyOf(model, bindings, getState);
    let drawnDoors = null;                                          // the door states the plans were drawn with
    const refresh = () => {
      shown().forEach(e => entryLevel(e)?.fixtures?.forEach(fx => {
        const a = fixtureAppearance(bindings, getState, fx);
        this._plans.find(p => p.entry === e)?.view.setFixture(fx.id, a);
        view3d?.setFixture(fx.id, a);
      }));
      // the Yard view's 3D shows every floor: their lamps are live too
      if (view3d && shown()[0]?.yard) model.levels.forEach(l => l !== shown()[0].level && l.fixtures?.forEach(fx => view3d.setFixture(fx.id, fixtureAppearance(bindings, getState, fx))));
    };
    const build3d = () => {
      const list = shown(), yardView = !!list[0]?.yard, first = entryLevel(list[0]);
      // several floors at once are pulled apart, so the lower ones are not hidden under the upper ones; the header's stack switch (CD4) chooses otherwise
      const bird = this._mode === 'birdseye' || this._wantMode === 'birdseye';
      // the ground floor's own bird's-eye view shows the house only, as its plan does (decision 314); the Yard view keeps the yard
      const birdLevel = l => (!yardView && model.yard?.boundary && l.id === yardLevelId(model) ? houseOnly(l, geos.get(l.id)) : l);
      const levels = bird ? (first ? [(hv => ({ level: hv, geo: hv === first ? geos.get(first.id) : buildLevelGeometry(hv), lift: 0 }))(birdLevel(first))] : []) : cardStack(model, list, stackChoice(), pool.filter(e => !e.yard));   // the bird's-eye view: one floor (decision 323)
      // the Yard view sees the house from outside on its yard: closed, the roof on (decision 318); a floor's own view has no roofs
      view3d.build({ level: first, geo: first && geos.get(first.id), levels: levels.map(st => ({ ...st, geo: st.geo ?? geos.get(st.level.id) })), settings: resolveSettings(loc, first), fixtureLabel, ...looks, doorStates: doorStates(model, bindings, getState),
        roofs: yardView && !bird, ceilings: yardView && !bird, clean: bird && cfg.style === 'clean', yard: yardView ? { ...model.yard, site: model.site, levelId: first.id } : null,
        shadows: SHADOW_COUNT[shadowLevel(resolveSettings(loc, first).render3d, deviceKind(), cfg.shadows)],   // with the build: the number of shadows is part of every shader
        // the photo under the plan (underlay: true), on the lowest floor shown and on the yard's ground (decision 331)
        underlays: cfg.underlay ? Object.fromEntries(levels.map(st => [st.level.id, placedUnderlays(model, st.level.id, geos.get(st.level.id)).map(u => ({ ...u, href: baseUrl + u.file }))])) : null });
      devices3d();
    };
    // the devices of the floor in 3D (DV19), with the card's layers (`devices:`); without them only a smoke alarm shows
    const devices3d = () => {
      const first = entryLevel(shown()[0]);
      if (!view3d || !first) return;
      const geo = geos.get(first.id), s = resolveSettings(loc, first), cut = s.cutPlane ?? 1200;
      const drawn = devicesDrawn({ model, level: first, geo, allGeos: geos, settings: s, bindings, getState, layers: normalizeLayers(cfg.devices), band: cfg.wifi_band || '2.4', always: cfg.devices ? alwaysShown : smokeAlarm });
      const scene = deviceScene(first, geo, drawn, { occ: occluders(geo, { cutPlane: cut, doorStates: doorStates(model, bindings, getState) }), occCamera: occluders(geo, { cutPlane: cut, doorStates: doorStates(model, bindings, getState), leaves: false }), ceiling: first.ceilingHeight ?? 2500 });
      view3d.setDevices([{ levelId: first.id, scene }]);
    };

    // the 3D light (decision 283): the card's mode and range, with the sun at the house; the sun moves, so it is worked out again
    // every 5 minutes while the card is on the page
    const applyLight = () => view3d?.setLight(lightFor({ mode: this._cfg.light, min: this._cfg.light_min, max: this._cfg.light_max, sun: houseDaylight(model.site) }, resolveSettings(loc, entryLevel(shown()[0])).render3d));
    let lightTimer = null;
    this._startLight = () => { lightTimer ??= setInterval(applyLight, 5 * 60 * 1000); };
    this._stopLight = () => { clearInterval(lightTimer); lightTimer = null; };

    // ---- the floors on show ----
    const renderPlans = ({ with3d = true } = {}) => {
      plansAfterAssets.cancel();
      roomCard.close();
      this._ro?.disconnect();
      plansEl.replaceChildren();
      for (const p of this._plans) p.view.dispose();                // the old views let go of the window's resize listener
      this._plans = [];
      const list = shown();
      plansEl.style.gridTemplateColumns = list.length > 1 ? '' : '1fr';
      for (const e of list.length ? list : [null]) {
        const l = entryLevel(e);
        const block = document.createElement('div');
        block.className = 'pl';
        block.innerHTML = `<svg></svg>${list.length > 1 ? `<span class="cap">${esc(levelName(e))}</span>` : ''}`;
        plansEl.append(block);
        const svg = block.querySelector('svg');
        const view = createPlanView(svg, { interactive: false, palette, ...hooks, onRoomClick: (room, ev) => {   // the clean plan: one lamp toggles, more open the room card (CL5)
          const t = roomTap(view.lampsIn(room.id));
          if (t?.toggle) hooks.onFixtureClick(t.toggle); else if (t?.card) { roomCard.view = view; roomCard.open(room, t.card, ev); }
        } });   // the page keeps its scroll; only taps on lamps and switches act
        const underlays = cfg.underlay && l ? placedUnderlays(model, l.id, geos.get(l.id)).map(u => ({ ...u, href: baseUrl + u.file })) : [];   // the house's photo under the plan (underlay: true)
        // the device layers the card's `devices:` turns on (DV20); without it a smoke alarm still shows, nothing else (decision 333)
        const devicesFor = (lv, geo) => devicesDrawn({ model, level: lv, levelId: l?.id, geo, allGeos: geos, settings: resolveSettings(loc, l), bindings, getState, layers: normalizeLayers(cfg.devices), band: cfg.wifi_band || '2.4', always: cfg.devices ? alwaysShown : smokeAlarm });
        if (e?.yard) {
          // the Yard view (Y12): the ground floor with everything on it, the yard at full strength, the roofs of the floors above, framed to the whole yard
          view.render({ level: l, geo: geos.get(l.id), settings: resolveSettings(loc, l), fixtureLabel, ...looks, doorStates: doorStates(model, bindings, getState), underlays, yard: model.yard, yardView: true, roofs: roofsAbove(model, l), devices: l ? devicesFor(l, geos.get(l.id)) : null });
        } else {
          // the ground floor shows the house only, as in the viewer (decision 314)
          const hv = l && model.yard?.boundary && l.id === yardLevelId(model) ? houseOnly(l, geos.get(l.id)) : l;
          const hgeo = hv && (hv === l ? geos.get(l.id) : buildLevelGeometry(hv));
          view.render({ level: hv, geo: hgeo, settings: resolveSettings(loc, l), fixtureLabel, ...looks, doorStates: doorStates(model, bindings, getState), underlays, yard: null, devices: hv ? devicesFor(hv, hgeo) : null });
        }
        this._plans.push({ entry: e, level: l, svg, view });
        this._ro?.observe(svg);
      }
      if (view3d && with3d) build3d();
      refresh();
      drawnDoors = doorKey();
      if (this._mode === '2d') requestAnimationFrame(() => this._plans.forEach(p => p.view.fit()));
    };

    // ---- the floor picker: on the plan, buttons or a dropdown (floor-switch.js) while one floor is on show; the pills above the plan
    // only while 3D shows this floor and the ones below it (the floor picked is still the top one); a plain name while a slideshow runs ----
    // the arrows and swipes step one floor; in a slideshow that restarts the floor's time (CD5)
    let restartCycle = () => {};
    const stepFloor = dir => { current = stepLevel(pool, current, dir); drawPicker(); renderPlans(); restartCycle(); };
    const stage = root.querySelector('.stage');
    const floorSwitch = createFloorSwitch(stage, { onPick: id => { current = pool.find(l => l.id === id) || current; drawPicker(); renderPlans(); } });
    const floorsOnShow = () => (this._mode === '3d' && !shown()[0]?.yard ? cardStack(model, shown(), stackChoice(), pool.filter(e => !e.yard)).length : shown().length);   // the Yard view is one choice, though 3D draws every floor
    const drawPicker = () => {
      const arrows = '<button class="arr" data-d="-1" aria-label="Previous floor">‹</button>', arrowsNext = '<button class="arr" data-d="1" aria-label="Next floor">›</button>';
      const onPlan = levelMode === 'select' && !!current && showFloorSwitch(pool.length, floorsOnShow());
      floorSwitch.set(pool, current?.id);
      floorSwitch.show(onPlan);
      if (this._mode === '3d' && levelMode === 'select') root.querySelector('.stack').hidden = !!current?.yard;   // the Yard view always shows every floor
      if (levelMode === 'select' && pool.length > 1 && !onPlan && this._mode === '3d' && stackChoice() === 'below') {
        lv.hidden = false;
        lv.innerHTML = arrows + pool.map(l => `<button data-l="${esc(l.id)}"${l === current ? ' class="on"' : ''}>${esc(levelName(l))}</button>`).join('') + arrowsNext;
        for (const b of lv.querySelectorAll('button[data-l]')) b.onclick = () => { current = pool.find(l => l.id === b.dataset.l); drawPicker(); renderPlans(); };
      } else if (levelMode === 'cycle' && current) {
        lv.hidden = false;
        lv.innerHTML = `${arrows}<span class="now">${esc(levelName(current))}</span>${arrowsNext}`;
      } else lv.hidden = true;
      for (const b of lv.querySelectorAll('button.arr')) b.onclick = () => stepFloor(Number(b.dataset.d));
    };
    drawPicker(); renderPlans();

    // ---- the slideshow ----
    if (levelMode === 'cycle') {
      let timer = null, hovering = false;
      const tick = () => {
        if (hovering || document.hidden || !this.isConnected) return;
        current = nextLevel(pool, current);
        drawPicker(); renderPlans();
      };
      this._startCycle = () => { if (!timer) timer = setInterval(tick, cfg.cycle * 1000); };
      restartCycle = () => { if (timer) { clearInterval(timer); timer = setInterval(tick, cfg.cycle * 1000); } };
      this._stopCycle = () => { clearInterval(timer); timer = null; };
      const ha1 = root.querySelector('ha-card');
      ha1.addEventListener('pointerenter', () => { hovering = true; });
      ha1.addEventListener('pointerleave', () => { hovering = false; });
      if (this.isConnected) this._startCycle();
    }

    // a swipe across the plan steps one floor (touch), and the arrow keys do too while the card has the focus
    if (levelMode === 'select' || levelMode === 'cycle') {
      let x0 = null, y0 = null;
      plansEl.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
      plansEl.addEventListener('touchend', e => {
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
        x0 = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) stepFloor(dx < 0 ? 1 : -1);
      }, { passive: true });
      const card = root.querySelector('ha-card');
      card.tabIndex = 0;
      card.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); stepFloor(e.key === 'ArrowRight' ? 1 : -1); } });
    }

    // ---- 2D / 3D; three.js loads only when 3D is first asked for (the add-on mirrors it next to the card, with plain relative imports) ----
    const ensure3d = () => this._loading3d ??= import('../render3d/view.js').then(m => {
      // while the shaders of a build are compiled the last frame stays (view.js present): the card says so after a moment
      let busyTimer = 0, busySaid = false;
      const onBusy = on => {
        clearTimeout(busyTimer);
        if (on) busyTimer = setTimeout(() => { if (this._mode !== '2d') { busySaid = true; this._say('Building the 3D view…', false, true); } }, 250);
        else if (busySaid) { busySaid = false; this._say(''); }
      };
      view3d = this._view3d = m.createView3d(this._v3dEl, { ...hooks, onBusy });
      view3d.setProjection('persp');                                // the card opens in perspective (issue #3)
      view3d.setBirdseye(this._wantMode === 'birdseye' ? cfg.angle ?? BIRD_ANGLE : null);
      view3d.setBackground(cfg.background && cfg.background !== 'dark' ? 'transparent' : 'dark');
      build3d(); refresh();
      applyLight(); this._startLight?.();
      return view3d;
    }).catch(e => { this._loading3d = null; throw e; });
    const mark = mode => { for (const b of hd.querySelectorAll('.view button')) b.classList.toggle('on', b.dataset.v === mode); };
    // the 3D stack: this floor, this and below, or all (remembered in this browser; without a choice, several floors are pulled apart)
    const stackEl = hd.querySelector('.stack');
    const markStack = () => { stackEl.value = stackChoice() ?? (shown().length > 1 ? 'all' : 'this'); };
    stackEl.onchange = () => { writePrefs({ stack: stackEl.value }); markStack(); drawPicker(); if (view3d) { build3d(); view3d.render(); } };
    const setMode = async mode => {
      if (mode !== '2d') {
        this._wantMode = mode;
        try {
          const fresh = !view3d;
          await ensure3d(); this._say('');
          const bird = mode === 'birdseye';
          if (!fresh && view3d.isBirdseye() !== bird) {               // between 3D and bird's-eye: another stack and look, built again
            view3d.setBirdseye(bird ? cfg.angle ?? BIRD_ANGLE : null);
            this._mode = mode;
            if (!bird) view3d.setProjection('persp');
            build3d(); refresh();
          }
        } catch (e) { this._say(`Plantern: the 3D view could not load (${e.message})`, true); mode = '2d'; }
      }
      this._mode = mode; mark(mode);
      plansEl.hidden = mode !== '2d'; this._v3dEl.hidden = mode === '2d';
      stackEl.hidden = mode !== '3d' || levelMode === 'together' || levelMode === 'single' || !!current?.yard; markStack();   // one or several floors ticked: no choice of floors to stack
      drawPicker();
      if (mode !== '2d') view3d.render(); else requestAnimationFrame(() => this._plans.forEach(p => p.view.fit()));
    };
    for (const b of hd.querySelectorAll('.view button')) b.onclick = () => setMode(b.dataset.v);
    { const m = keep?.mode ?? cfg.view; if (m === '3d' || m === 'birdseye') setMode(m); }
    this._state = () => ({ level: current?.id, mode: this._mode });

    // a door sensor changed (or its state arrived after the first drawing): the plans and the 3D view are drawn again with the leaf and the light
    // as they are now. The 3D camera stays where it was (a build frames the house again).
    const doorSensors = doorEntities(model, bindings);
    // a device's state (an alarm, a speaker, a room's temperature, a camera going offline) redraws the plans, once after a quiet moment (DV20)
    const deviceSensors = new Set(model.levels.flatMap(lv => (lv.fixtures || []).filter(fx => layerOf(fx)).flatMap(fx => deviceEntities(bindings[fx.id]))));
    const devicesNow = () => deviceKey(model, bindings, getState, { climate: !!cfg.devices?.climate, geoOf: id => geos.get(id) });
    let drawnDevices = devicesNow();
    const plansAfterDevices = coalesce(() => { const k = devicesNow(); if (k !== drawnDevices) { drawnDevices = k; renderPlans({ with3d: false }); devices3d(); } });
    ha.subscribe(id => {
      if (deviceSensors.has(id)) plansAfterDevices();
      if (doorSensors.has(id) && doorKey() !== drawnDoors) {
        const cam = view3d?.getCamera?.();
        renderPlans();
        if (cam && view3d) { view3d.setCamera(cam); view3d.render(); }
      } else refresh();
    });
    ha.onStatus(s => { if (s === 'connected') this._say(''); });
    this._say(this._hass ? '' : 'Waiting for Home Assistant…', false, true);
    this._ha = ha;
    if (this._hass) ha.setHass(this._hass);
  }
}

/** The card's visual editor: a house picker (from the mirrored index), the floors, how it looks, title and height. */
class PlanternCardEditor extends HTMLElement {
  setConfig(config) { this._config = config || {}; this._render(); }
  set hass(h) { this._hass = h; }

  async _levelsOf(url) {
    this._levelCache ??= {};
    if (!url) return [];
    if (!(url in this._levelCache)) {
      try {
        const loc = await getJson(url), model = await getJson(houseUrls(url, loc).modelUrl);
        (this._houseNight ??= {})[url] = loc.settings?.render3d?.nightLight;   // the house's night light: the low end of the light by default
        this._levelCache[url] = (model.levels || []).slice().sort((a, b) => a.elevation - b.elevation).map(l => ({ id: l.id, name: l.name || l.id }));
      } catch { this._levelCache[url] = []; }
    }
    return this._levelCache[url];
  }

  async _render() {
    if (!this._houses) {
      try { this._houses = housesFromIndex(DEFAULT_INDEX, await getJson(DEFAULT_INDEX)); } catch { this._houses = []; }
    }
    const c = this._config, houses = this._houses;
    const known = houses.some(h => h.url === c.location);
    const levels = await this._levelsOf(c.location);
    const picked = new Set(Array.isArray(c.levels) ? c.levels : String(c.levels || '').split(',').map(x => x.trim()).filter(Boolean));
    this.innerHTML = `
      <div style="display:grid;gap:12px;padding:4px 0">
        ${houses.length ? `<label>House<br><select id="house">${known || !c.location ? '' : `<option value="${esc(c.location)}" selected>${esc(c.location)}</option>`}${houses.map(h => `<option value="${esc(h.url)}"${h.url === c.location ? ' selected' : ''}>${esc(h.name)}</option>`).join('')}</select></label>`
          : `<label>Location (URL of the house's location.json)<br><input id="loc" style="width:100%" value="${esc(c.location || '')}" placeholder="/local/plantern/locations/&lt;house&gt;/location.json"></label>
             <div style="opacity:.7;font-size:.9em">No mirrored houses found at ${esc(DEFAULT_INDEX)}. Start the Plantern add-on and connect a storage first.</div>`}
        <label>Title (optional)<br><input id="title" style="width:100%" value="${esc(c.title || '')}"></label>
        ${levels.length > 1 ? `<fieldset id="levels" style="border:1px solid var(--divider-color,#888);border-radius:6px"><legend>Floors shown</legend>
          ${levels.map(l => `<label style="display:block"><input type="checkbox" data-l="${esc(l.id)}"${picked.has(l.id) ? ' checked' : ''}> ${esc(l.name)}</label>`).join('')}
          <div style="opacity:.7;font-size:.9em;margin-top:4px">None ticked: all floors, with a floor picker. One: only that floor. Several: shown together (or one at a time with a slideshow), no picker.</div></fieldset>
        <label>Slideshow: seconds per floor (empty = off)<br><input id="cycle" type="number" min="2" max="3600" value="${esc(c.cycle ?? '')}"></label>` : ''}
        <label>Opens in<br><select id="view">${[['2d', '2D plan'], ['3d', '3D view'], ['birdseye', "Bird's-eye (one floor from above)"]].map(([v, n]) => `<option value="${v}"${(c.view || '2d') === v ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label>Bird's-eye tilt in degrees, 0 = straight down (empty: 0)<br><input id="angle" type="number" min="0" max="60" step="5" value="${esc(c.angle ?? '')}"></label>
        <label>Style of the plan<br><select id="style"><option value="normal"${c.style === 'clean' ? '' : ' selected'}>Normal</option><option value="clean"${c.style === 'clean' ? ' selected' : ''}>Simple (for a wall display: lit rooms filled with their light, a tap in a room switches its lamps)</option></select></label>
        <label>Background<br><select id="background">${[['dark', "Dark (the plan's own)"], ['card', 'Card colour (follows the theme)'], ['transparent', 'Transparent (the dashboard shows through)']].map(([v, n]) => `<option value="${v}"${(c.background || 'dark') === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label>Shadows in 3D (empty: the house's setting for this kind of device)<br><select id="shadows">${['', ...SHADOW_LEVELS].map(v => `<option value="${v}"${(c.shadows || '') === v ? ' selected' : ''}>${v ? esc(SHADOW_LABEL[v]) : 'House setting'}</option>`).join('')}</select></label>
        <label>Light in 3D<br><select id="light">${LIGHT_MODES.map(m => `<option value="${m}"${(c.light || 'default') === m ? ' selected' : ''}>${esc(LIGHT_LABELS[m])}</option>`).join('')}</select></label>
        <div><div style="opacity:.7;font-size:.9em">Range of the light, in percent: the low end at night (or the whole light with Set), the high end at full sun.</div><div id="lightRange"></div></div>
        <label>Least height in pixels (optional; the card fills the space it is given)<br><input id="height" type="number" min="120" max="2000" value="${esc(c.height ?? '')}"></label>
      </div>`;
    // the light range: the house's night light and full sun until someone moves it; moving it writes it
    const houseNight = this._houseNight?.[c.location];
    const start = lightPercents({ min: c.light_min, max: c.light_max }, { nightLight: houseNight });
    let rangeMoved = false;
    const range = createDualSlider(this.querySelector('#lightRange'), {
      label: 'Light range', low: start.min, high: start.max,
      onInput: () => { rangeMoved = true; changed(); },
    });
    const changed = ev => {
      const next = { ...this._config, location: (this.querySelector('#house') || this.querySelector('#loc'))?.value || '' };
      if (ev?.target?.id === 'house') { delete next.levels; delete next.level; delete next.cycle; }   // another house has other floors
      for (const [k, id] of [['title', '#title'], ['height', '#height'], ['cycle', '#cycle'], ['angle', '#angle']]) {
        const v = this.querySelector(id)?.value.trim();
        if (v) next[k] = k === 'title' ? v : Number(v); else delete next[k];
      }
      for (const k of ['view', 'background', 'style']) {
        const v = this.querySelector(`#${k}`).value;
        if (v && v !== ({ view: '2d', background: 'dark', style: 'normal' })[k]) next[k] = v; else delete next[k];
      }
      if (this.querySelector('#levels') && ev?.target?.id !== 'house') {
        const ids = [...this.querySelectorAll('#levels input:checked')].map(i => i.dataset.l);
        if (ids.length) next.levels = ids; else delete next.levels;
      }
      const shadows = this.querySelector('#shadows')?.value;
      if (shadows) next.shadows = shadows; else delete next.shadows;
      const light = this.querySelector('#light').value;
      if (light && light !== 'default') next.light = light; else delete next.light;
      if (rangeMoved || c.light_min !== undefined || c.light_max !== undefined) {
        const [lo, hi] = range.get();
        next.light_min = lo; next.light_max = hi;
      } else { delete next.light_min; delete next.light_max; }
      this._config = next;
      this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: next }, bubbles: true, composed: true }));
      if (ev?.target?.id === 'house') this._render();
    };
    this.querySelectorAll('select, input').forEach(i => i.addEventListener('change', changed));
  }
}

if (!customElements.get('plantern-card')) {
  customElements.define('plantern-card', PlanternCard);
  customElements.define('plantern-card-editor', PlanternCardEditor);
}
window.customCards = window.customCards || [];
if (!window.customCards.some(c => c.type === 'plantern-card')) {
  window.customCards.push({ type: 'plantern-card', name: 'Plantern', description: 'A floor plan of your house with its lights live.', preview: false });
}
