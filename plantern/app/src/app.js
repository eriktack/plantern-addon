import { deviceInfo, deviceStatus, deviceEntities } from './ha/device-info.js';
import { devicesDrawn } from './ha/device-live.js';
import { deviceScene } from './geometry/device3d.js';
import { createDevicePopover } from './device-popover.js';
import { loadLocalConfig } from './model/load.js';
import { listHouses, openHouse, houseOptions } from './model/house.js';
import { resolveSettings } from './model/settings.js';
import { validateModel, validateBindings, validateEntities } from './model/validate.js';
import { materialTable, setDesignLibrary } from './model/materials.js';
import { buildModelGeometry, buildLevelGeometry, occluders } from './geometry/level.js';
import { houseOnly } from './model/house-part.js';
import { levelStack, STACK_MODES } from './geometry/stack.js';
import { addLitLamps, rebuildForLights } from './model/lit.js';
import { assetKey } from './model/assets.js';
import { collectSnapPoints } from './tools/snap.js';
import { createMeasureTool } from './tools/measure.js';
import { addCheck, deleteCheck } from './edit/ops.js';
import { createPlanView } from './render2d/plan.js';
import { createAssetCache } from './render3d/assets.js';
import { coalesce } from './coalesce.js';
import { createPerf3d } from './render3d/perf.js';
import { createHaClient, resolveConnection, boundEntities } from './ha/client.js';
import { appearance } from './ha/appearance.js';
import { lampGroups, isControllable, readOnlyStatus } from './ha/lamp-list.js';
import { fixtureAppearance as fixtureAppearanceOf, toggleCalls, canPreview, previewLook } from './ha/fixture.js';
import { doorStates, doorEntities, doorKey } from './ha/door.js';
import { exportSvg } from './export/svg.js';

const $ = id => document.getElementById(id);
import { chooseLocation, chooseLevel, remember, linkPages } from './model/current.js';
import { compassSvg } from './render2d/compass.js';
import { wirePanelResize, wireAsideCollapse } from './panel-resize.js';
import { foldOnPhone } from './fold-note.js';
import { readPrefs, writePrefs, cameraKey } from './model/prefs.js';
import { shadowLevel, SHADOW_LEVELS, SHADOW_LABEL, SHADOW_COUNT } from './model/shadows.js';
import { houseDaylight } from './geometry/sun.js';
import { lightFor, lightPrefs, lightPercents, LIGHT_MODES, LIGHT_LABELS } from './model/light.js';
import { createDualSlider } from './dual-slider.js';
import { northAngleOf } from './model/orientation.js';

// nicer dropdowns (ND2): every select on the page is drawn as the page menu
import { enhanceAll } from './select.js';
import { createFloorSwitch, showFloorSwitch } from './floor-switch.js';
import { placedUnderlays } from './model/underlays.js';
import { normalizeLayers, setLayerStep, layersInModel } from './model/device-layers.js';
import { DARK_PALETTE, CLEAN_PALETTE } from './render2d/palette.js';
import { roomTap } from './ha/room-light.js';
import { BIRD_ANGLE, clampAngle } from './render3d/birdseye.js';
import { fallbackName } from './model/names.js';
import { createRoomCard } from './room-card.js';
import { yardLevelId, yardName, roofsAbove as roofsAboveOf } from './model/yard.js';
enhanceAll();

const params = new URLSearchParams(location.search);
// ?perf=1: the 3D view's builds, frames and the page's long tasks are timed and logged (render3d/perf.js); window.__perf3d holds them
const perf3d = params.get('perf') === '1' ? (globalThis.__perf3d = createPerf3d()) : null;
const status = t => ($('status').textContent = t);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The design library's materials (object-designs/materials/library.json): name → entry. Empty when the page cannot read it.
async function loadDesignLibrary() {
  try {
    const res = await fetch('object-designs/materials/library.json', { cache: 'no-store' });
    return res.ok ? await res.json() : {};
  } catch { return {}; }
}

async function main() {
  wirePanelResize($('resizer'), document.querySelector('aside'), 'plantern.viewer.aside', () => window.dispatchEvent(new Event('resize')));
  wireAsideCollapse($('asideToggle'), 'plantern.viewer.aside.min', () => window.dispatchEvent(new Event('resize')));   // a phone: the controls fold away, the plan gets the screen
  // ---- location ----
  const index = await listHouses();
  const locId = chooseLocation(index, params.get('loc'));
  const house = await openHouse(index, locId);
  remember(locId); linkPages(locId);
  const locSel = $('loc');
  locSel.innerHTML = houseOptions(index, locId);
  locSel.onchange = () => { remember(locSel.value); params.set('loc', locSel.value); params.delete('level'); location.search = params; };

  const { location: loc, model, baseUrl } = house, localConfig = await loadLocalConfig();
  // saved elsewhere (the Editor, a phone, a git pull): show the new version (the camera and choices are remembered)
  house.watch(() => location.reload());
  // asset models (decision 146): the house's own copy first, then the repo's shared assets/; a model that has loaded
  // (or failed) redraws the plan, and the 3D view places it itself
  // a model can finish loading before the plan exists: the first showLevel() below draws it then
  let planReady = false;
  // Every model that has loaded changes the plan a little (its footprint, its colour). Fifty models loading one after another must not draw
  // the whole level fifty times, so the plan is drawn again after a quiet moment; the 3D view places each model itself when it arrives.
  // A lit object's light arrives from the server after the first drawing: when that adds or moves a lamp, the whole level is drawn again
  // (the 3D view builds its lights and what is clicked from the lamps it is given), otherwise the plan alone.
  const litKey = () => model.levels.flatMap(l => (l.fixtures || []).filter(f => f.derived).map(f => `${f.id}@${f.pos}@${f.z}`)).join('|');
  let litShown = '';
  // Lights that arrive while models are still loading are taken together (rebuildForLights): each build for them is a new set of shaders.
  const modelsLoading = () => model.levels.some(l => (l.objects || []).some(o => o.kind === 'asset' && assets.status(o.blueprint ? assetKey(o) : o.asset) === 'loading'));
  let litWaitFrom = null;
  const planAfterAssets = coalesce(() => {
    if (!planReady) return;
    refreshLit();
    const changed = litKey() !== litShown, now = performance.now();
    if (changed) litWaitFrom ??= now;
    if (rebuildForLights({ changed, loading: modelsLoading(), waitedMs: now - (litWaitFrom ?? now) })) { litWaitFrom = null; showLevel('lit'); return; }
    drawPlan();
    if (changed) setTimeout(planAfterAssets, 1000);                // looked at again, also when no further model arrives
  });
  const assets = createAssetCache({ houseBase: baseUrl, sharedBase: '', house: house.id, onChange: planAfterAssets });
  for (const lv of model.levels) for (const o of lv.objects || []) if (o.kind === 'asset') assets.loadFor(o);
  // the design library's colours (decision 64, materials-library plan): a wall side may name one of them
  const library = await loadDesignLibrary();
  setDesignLibrary(library);
  const looks = { materials: materialTable(model, library), baseUrl, assets, assetStatus: n => assets.status(n), assetColour: n => assets.mainColour(n) };     // wall sides: colours, materials, textures; asset models
  document.title = `Plantern · ${loc.name}`;
  $('compass').innerHTML = compassSvg(northAngleOf(model));
  const bindings = loc.bindings || {};

  // ---- derived geometry for all levels (checks and snap refs may span levels) ----
  const geos = buildModelGeometry(model, { headroom: l => resolveSettings(loc, l).stairHeadroom });
  // a lit object is a lamp: its light comes from the server's build (assets.light), and is shown as a lamp of its level (lit.js)
  const refreshLit = () => addLitLamps(model, geos, o => assets.light(o) ?? o.light);
  refreshLit();
  litShown = litKey();
  const allSnaps = model.levels.flatMap(l => collectSnapPoints(model, l, geos.get(l.id)));
  const snapIndex = new Map(allSnaps.map(s => [s.ref, s]));

  // ---- validation ----
  const issues = [...validateModel(model, geos, { library }), ...validateBindings(loc, model)];
  const showIssues = () => {
    $('issues').innerHTML = issues.length
      ? issues.map(i => `<div class="iss ${i.severity}"><b>${esc(i.name || i.id)}</b>${i.name ? ` <small>${esc(i.id)}</small>` : ''}${i.level ?` <small>${esc(i.level)}</small>` : ''}<br>${esc(i.msg)}</div>`).join('')
      : '<small>No problems found.</small>';
    $('issueCount').textContent = issues.length ? `(${issues.length})` : '';
  };
  issues.forEach(i => console[i.severity === 'error' ? 'error' : 'warn'](`[validate] ${i.id}: ${i.msg}`));
  showIssues();

  // ---- level ----
  // the Yard view (docs/archive/2026-12-07-yard-plan.md Y3): not a level, the ground floor framed to the whole yard with the yard at full strength
  const YARD = '@yard', hasYard = () => model.yard?.boundary?.length >= 3;
  let yardView = params.get('level') === 'yard' && hasYard();
  let level = model.levels.find(l => l.id === (yardView ? yardLevelId(model) : chooseLevel(model, locId, params.get('level')))) || null;
  linkPages(locId, yardView ? 'yard' : level?.id);
  const levelSel = $('level');
  levelSel.innerHTML = model.levels.map(l => `<option value="${esc(l.id)}">${esc(l.name || l.id)}</option>`).join('') + (hasYard() ? `<option value="${YARD}">${esc(yardName(model))}</option>` : '');
  levelSel.hidden = model.levels.length + (hasYard() ? 1 : 0) < 2;
  if (level) levelSel.value = yardView ? YARD : level.id;
  // the floor switch on the map (in addition to the select above): buttons where they fit beside the 2D / 3D bar, else a dropdown;
  // only while the view shows one floor (2D, or 3D with only this level in its stack)
  const floorSwitch = createFloorSwitch(document.querySelector('main'), {
    onPick: id => { levelSel.value = id; levelSel.onchange(); },
    reserve: () => $('viewbar').offsetWidth + 10,
  });
  const floorsUp = [...(hasYard() ? [{ id: YARD, name: yardName(model) }] : []), ...model.levels.slice().sort((a, b) => (a.elevation || 0) - (b.elevation || 0))];
  let viewMode = '2d';
  const updateFloorSwitch = () => {
    floorSwitch.set(floorsUp, yardView ? YARD : level?.id);
    // the Yard view draws every floor in 3D, but it is still one choice in the switch: the switch stays
    floorSwitch.show(!!level && showFloorSwitch(floorsUp.length, viewMode === '3d' && !yardView ? shownLevels().length : 1));
  };
  // the ground floor's own view shows the house only; the Yard view shows the yard's outbuildings, trees and posts too (decision 314)
  const houseMemo = new Map();
  const viewOf = lv => {
    if (!lv || yardView || !model.yard?.boundary || lv.id !== yardLevelId(model)) return { level: lv, geo: lv && geos.get(lv.id) };
    if (!houseMemo.has(lv.id)) { const l2 = houseOnly(lv, geos.get(lv.id)); houseMemo.set(lv.id, { level: l2, geo: l2 === lv ? geos.get(lv.id) : buildLevelGeometry(l2) }); }
    return houseMemo.get(lv.id);
  };
  const shownLevel = () => viewOf(level).level;
  const state = () => ({
    geo: viewOf(level).geo,
    snaps: level ? allSnaps.filter(s => s.level === level.id) : [],
    index: snapIndex,
    settings: resolveSettings(loc, level),
  });

  // ---- HA ----
  // connections kept by Plantern's server (the token stays there), else config.local.json
  const serverConns = house.server ? await fetch('api/ha/connections').then(r => (r.ok ? r.json() : { connections: [] })).then(b => b.connections).catch(() => []) : [];
  const { name: connName, conn, note } = resolveConnection(loc, localConfig, serverConns);
  let ha;
  try { ha = createHaClient(conn, { entities: boundEntities(loc), doc: document, win: window }); }
  catch (e) { issues.push({ severity: 'error', id: connName || 'ha', msg: e.message }); showIssues(); ha = createHaClient({ type: 'mock' }, { entities: boundEntities(loc) }); }
  const haNote = foldOnPhone($('haStatus'));                      // on a phone the long note is one line until opened (mobile UX plan S5)
  ha.onStatus((s, detail) => { $('haStatus').textContent = `${connName || 'no connection'} · ${s}${detail ? ` (${detail})` : ''}${note && s === 'mock' ? ` — ${note}` : ''}`; haNote.update(); });

  // A lamp with no link to Home Assistant, or whose light HA cannot reach, can still be clicked on and off here, to see a room lit: a preview in the
  // colour set on the light (its look), kept only until the page is reloaded. Whatever HA reports wins as soon as it reports something.
  const preview = new Map();                                       // fixture id → on
  const previewing = fx => preview.has(fx.id) && canPreview(bindings, id => ha.getState(id), fx);
  const fixtureAppearance = fx => (previewing(fx) ? previewLook(preview.get(fx.id), bindings[fx.id]?.look) : fixtureAppearanceOf(bindings, id => ha.getState(id), fx));
  // door states (a binary_sensor per door, PLANTERN.md §6.1): an open door is drawn open and lets light past
  const doors = () => doorStates(model, bindings, id => ha.getState(id));
  const doorIds = doorEntities(model, bindings);
  // Both views show the same fixture state; the 3D view exists only after it was first opened.
  let view3d = null;
  function applyFixture(fx) {
    const a = fixtureAppearance(fx);
    view.setFixture(fx.id, a);
    view3d?.setFixture(fx.id, a);
  }
  // the 3D view can show several levels: their lamps and switches are all live
  let stackMode = STACK_MODES.includes(readPrefs().stack) ? readPrefs().stack : 'this', exploded = !!readPrefs().exploded, ceilings = !!readPrefs().ceilings;
  // the Yard view: the whole house from outside (every floor, the roof) on the yard
  // the bird's-eye view shows one floor (Erik, 2026-12-07), the Yard view all of them
  const bird = () => viewMode === 'birdseye';
  const birdAngle = () => clampAngle(readPrefs().birdAngle ?? BIRD_ANGLE);
  const shownLevels = () => levelStack(model, level, bird() ? 'this' : yardView ? 'all' : stackMode, bird() || yardView ? false : exploded).map(s => ({ ...s, ...viewOf(s.level) }));
  // the roofs of the floors above, drawn over the plan in the Yard view (the house seen from above)
  const roofsAbove = () => roofsAboveOf(model, level);
  const refreshFixtures = () => shownLevels().forEach(s => s.level.fixtures?.forEach(applyFixture));
  // the yard's ground under the ground floor, with the Yard switch (docs/archive/2026-12-07-yard-plan.md Y11)
  const yard3d = () => (yardView && model.yard?.boundary?.length >= 3 ? { ...model.yard, site: model.site, levelId: yardLevelId(model) } : null);
  // how many lamps cast shadows goes in with the build: it is part of every shader, so it is not changed after the first frame
  const shadowCount = () => { const dev = globalThis.matchMedia?.('(pointer: coarse)').matches ? 'mobile' : 'desktop'; return SHADOW_COUNT[shadowLevel(state().settings?.render3d, dev, readPrefs().shadows?.[dev])]; };
  const build3d = (cause = 'view') => { build3dOnly(cause); devices3d(); };
  const build3dOnly = (cause = 'view') => view3d.build({ cause, shadows: shadowCount(), level: shownLevel(), geo: state().geo, levels: shownLevels(), settings: state().settings, fixtureLabel, ceilings: !bird() && (ceilings || yardView), ...looks, doorStates: doors(), yard: yard3d(), roofs: yardView && !bird(), clean: bird() && cleanLook(), underlays: underlays3dOf(shownLevels().map(s => s.level)) });   // the Yard view sees the house from outside: closed, its roof solid; a floor's own view has no roofs (decision 318)

  async function toggleFixture(fx) {
    const why = canPreview(bindings, id => ha.getState(id), fx);
    if (why) {
      preview.set(fx.id, !preview.get(fx.id));
      refreshFixtures();
      return status(`${fixtureLabel(fx).split(' → ')[0]}: ${why === 'unbound' ? 'not linked to Home Assistant' : 'Home Assistant has no state for it'}, so this is a preview only${why === 'unbound' ? ' (link it in the Editor to switch the real light)' : ''}`);
    }
    const r = toggleCalls(bindings, id => ha.getState(id), fx);
    if (r.error) return status(r.error);
    try { await Promise.all(r.calls.map(c => ha.callService(c.domain, c.service, {}, c.target))); }
    catch (e) { status(`HA: ${e.message}`); }
  }

  // ---- view + tools ----
  let measure = null, roomCard = null;
  // the clean plan for a wall display (docs/plans/clean-plan.md, decision 322): ?look=clean or ?look=normal, else this browser's choice
  const cleanLook = () => (params.get('look') ? params.get('look') === 'clean' : readPrefs().look === 'clean');
  const view = createPlanView($('plan'), {
    palette: cleanLook() ? CLEAN_PALETTE : DARK_PALETTE,
    onRoomClick: (room, ev) => {                                   // CL5: one lamp toggles, more open the room card
      if (measure?.isActive()) return;
      const t = roomTap(view.lampsIn(room.id));
      if (t?.toggle) toggleFixture(t.toggle); else if (t?.card) roomCard.open(room, t.card, ev);
    },
    onAppearance: id => { if (roomCard?.has(id)) roomCard.update(); },
    onFixtureClick: fx => { if (!measure?.isActive()) toggleFixture(fx); },
    onDeviceClick: (fx, ev) => { if (!measure?.isActive()) openDevice(fx, ev); },
    onTap: e => measure?.tap(e),
    onHover: e => measure?.hoverAt(e),
    onView: () => measure?.draw(),
  });
  roomCard = createRoomCard(document.querySelector('main'), {
    onToggle: fx => toggleFixture(fx),
    onAll: (fxs, on) => fxs.forEach(fx => { const a = view.appearanceOf(fx.id); if (a?.available && !!a.on !== on) toggleFixture(fx); }),
    label: fx => fallbackName(fx, 'fixture'),
    appearance: fx => view.appearanceOf(fx.id),
  });
  const showClean = () => { const on = cleanLook(); $('cleanBtn').classList.toggle('on', on); $('cleanBtn').setAttribute('aria-pressed', String(on)); };
  showClean();
  $('cleanBtn').addEventListener('click', () => {
    const on = !cleanLook();
    writePrefs({ look: on ? 'clean' : 'normal' });
    if (params.get('look')) { params.delete('look'); history.replaceState(null, '', `?${params}`); }   // the choice wins over the link from now on
    showClean();
    roomCard.close();
    view.setPalette(on ? CLEAN_PALETTE : DARK_PALETTE);
    drawPlan();
    if (view3d && bird()) { build3d('look'); refreshFixtures(); }
  });
  measure = createMeasureTool({
    view, model, getState: state,
    dom: { read: $('read'), pin: $('pin'), checks: $('checks'), status: $('status'), toggle: $('mbtn'), note: $('ckNote') },
    onPin: (a, b, measured) => keepChecks(addCheck(model, { a, b, measured, note: 'pinned in the viewer' }), 'pinned'),
    onRemove: id => keepChecks(deleteCheck(model, id), 'removed', model.checks.find(c => c.id === id)?.solve),
  });
  /**
   * A check pinned or removed here is saved like the Editor saves (only the checks change on this page;
   * the model object is shared by the plan, the snap points and the tools, so its checks are replaced in
   * place). A page that cannot save (read-only storage, a plain static server) keeps it until reload.
   * Removing a check that was in a room's solve re-solves that room: then the page reloads.
   */
  async function keepChecks(r, what, resolves = false) {
    if (r.report.errors.length) { measure.note(r.report.errors.join('; ')); return; }
    const use = checks => { model.checks.splice(0, model.checks.length, ...(checks || [])); measure.refreshChecks(); };
    if (!house.canSave) { use(r.model.checks); measure.note(`Check ${what}, but this house cannot be saved from here (read-only, or no Plantern server): it is kept until the page is reloaded.`); return; }
    measure.note('Saving…');
    try {
      const s = await house.save(r.model);
      if (resolves) { location.reload(); return; }
      use(s.value.checks);
      measure.note(`Check ${what} and saved.`);
    } catch (e) {
      measure.note(e.conflict ? 'Not saved: this house was changed elsewhere meanwhile. Reload the page and try again.' : `Not saved: ${e.message}`);
    }
  }
  const fixtureLabel = fx => {
    const b = bindings[fx.id];
    return `${fx.name ? `${fx.name} (${fx.id})` : fx.id} → ${b?.entity || (b?.controls ? 'controls ' + b.controls.join(', ') : 'unbound')}`;
  };
  // the yard (docs/archive/2026-12-07-yard-plan.md): drawn in the Yard view only
  const yardShown = () => (yardView && model.yard && level && level.id === yardLevelId(model) ? model.yard : null);
  function updateYardRow() {
    $('yardRow').hidden = true;                                   // the yard has its own view now (decision 314): no switch on the ground floor
    $('yardOn').checked = readPrefs().yard !== false;
  }
  $('yardOn').addEventListener('change', e => { writePrefs({ yard: e.target.checked ? undefined : false }); drawPlan(); if (view3d) build3d('yard'); });
  // the Devices layers (docs/plans/devices.md DV4): off / icons / coverage per subject, this browser's choice
  const devLayers = () => normalizeLayers(readPrefs().devices);
  const wifiBand = () => (['2.4', '5'].includes(readPrefs().wifiBand) ? readPrefs().wifiBand : '2.4');
  let geosMemo = null, geosFor = null;
  const allGeos = () => { if (geosFor !== model) { geosMemo = buildModelGeometry(model); geosFor = model; } return geosMemo; };
  // the popover of a device (DV10): its state and values; while it is open the device is in focus (V5: the others' coverage faint,
  // one access point's Wi-Fi alone). A camera's still image comes through Plantern's server (DV11), never with the token in the page.
  let devFocus = null;
  const devStatus = fx => deviceStatus(fx, bindings[fx.id], id => ha.getState(id));
  const devInfo = fx => deviceInfo(fx, bindings[fx.id], id => ha.getState(id));
  const devPop = createDevicePopover(document.querySelector('main'), {
    cameraUrl: e => (conn.type === 'server' ? `api/ha/${encodeURIComponent(connName)}/camera/${encodeURIComponent(e)}` : null),
    cameraNote: 'The camera image comes through Plantern\'s server; this page reaches Home Assistant another way.',
    onClose: () => { if (devFocus) { devFocus = null; drawPlan(); } },
  });
  function openDevice(fx, ev) {
    devFocus = fx.id;
    devPop.open(fx, devInfo(fx), ev);
    drawPlan();
  }
  // DV14 to DV16 and V6: alarms and offline cameras show with their layer off, speakers say whether they play, rooms their climate
  const devicesShown = () => devicesDrawn({ model, level: shownLevel(), levelId: level?.id, geo: state().geo, allGeos: allGeos(), settings: state().settings, bindings, getState: id => ha.getState(id), layers: devLayers(), band: wifiBand(), focus: devFocus, status: devStatus });
  const LAYER_SWATCH = DARK_PALETTE.deviceLayer;
  function renderDeviceLayers() {
    const offered = layersInModel(model), state = devLayers(), box = $('devLayers');
    $('devRow').hidden = !offered.length;
    box.replaceChildren();
    for (const l of offered) {
      const name = document.createElement('span');
      name.innerHTML = `<span class="sw" style="background:${LAYER_SWATCH[l.id]}"></span>`;
      name.append(l.label);
      const seg = document.createElement('div');
      seg.className = 'seg';
      for (const step of ['off', 'icons', ...(l.coverage ? ['coverage'] : [])]) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = { off: 'Off', icons: 'Icons', coverage: 'Coverage' }[step];
        b.classList.toggle('on', state[l.id] === step);
        b.setAttribute('aria-pressed', String(state[l.id] === step));
        b.onclick = () => { writePrefs({ devices: setLayerStep(devLayers(), l.id, step) }); renderDeviceLayers(); drawPlan(); };
        seg.append(b);
      }
      box.append(name, seg);
      if (l.id === 'wifi' && state.wifi === 'coverage') {                 // which band the estimate shows
        const lab = document.createElement('span'); lab.className = 'muted'; lab.textContent = 'Band';
        const bands = document.createElement('div'); bands.className = 'seg';
        for (const bnd of ['2.4', '5']) {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = `${bnd} GHz`;
          b.classList.toggle('on', wifiBand() === bnd); b.setAttribute('aria-pressed', String(wifiBand() === bnd));
          b.onclick = () => { writePrefs({ wifiBand: bnd }); renderDeviceLayers(); drawPlan(); };
          bands.append(b);
        }
        box.append(lab, bands);
      }
    }
  }
  // images under the plan of this level (docs/archive/2026-12-12-underlay-plan.md), from the house's own folder
  // on or off, and how strongly, are this browser's choice (prefs.js): { on: false } hides them, opacity overrides the house's
  const underlaysHere = () => (level ? placedUnderlays(model, level.id, geos.get(level.id)) : []);
  const underlayPref = () => readPrefs().underlay || {};
  const underlaysShown = () => (underlayPref().on === false ? [] : underlaysHere().map(u => ({ ...u, href: baseUrl + u.file, opacity: underlayPref().opacity ?? u.opacity })));
  // in 3D every shown level's photos are built, switched off when the browser says so, so the switch and the slider need no build
  const underlays3dOf = levels => Object.fromEntries(levels.map(l => [l.id, placedUnderlays(model, l.id, geos.get(l.id)).map(u => ({ ...u, href: baseUrl + u.file, opacity: underlayPref().opacity ?? u.opacity, on: underlayPref().on !== false }))]));
  const underlays3d = () => underlays3dOf(model.levels);
  function updateUnderlayRow() {
    const here = underlaysHere(), pref = underlayPref(), row = $('underlayRow');
    row.hidden = !here.length;
    if (!here.length) return;
    const op = pref.opacity ?? here[0].opacity;
    $('underlayOn').checked = pref.on !== false;
    $('underlayOpacity').value = op;
    $('underlayOpacity').disabled = pref.on === false;
    $('underlayTxt').textContent = pref.on === false ? 'off' : `${Math.round(op * 100)} %`;
    $('underlayReset').hidden = pref.on === undefined && pref.opacity === undefined;
  }
  const setUnderlayPref = patch => {
    const next = { ...underlayPref(), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    writePrefs({ underlay: next });
    updateUnderlayRow(); drawPlan();
    view3d?.setUnderlays(Object.values(underlays3d()).flat());
  };
  $('underlayOn').addEventListener('change', e => setUnderlayPref({ on: e.target.checked ? undefined : false }));
  $('underlayOpacity').addEventListener('input', e => setUnderlayPref({ opacity: Number(e.target.value) }));
  $('underlayReset').addEventListener('click', () => { writePrefs({ underlay: {} }); updateUnderlayRow(); drawPlan(); view3d?.setUnderlays(Object.values(underlays3d()).flat()); });
  // the 2D plan alone, with the lamps as they are (a render draws every lamp as unavailable until they are applied again)
  let drawnDoors = null;                                           // the door and lock states the plan and the 3D view were drawn with (doorKey)
  const doorsNow = () => doorKey(model, bindings, id => ha.getState(id));
  function drawPlan() {
    refreshLit();                                                  // a light that has just arrived from the server shows now
    if (view3d && drawnDoors !== null && doorsNow() !== drawnDoors) { showLevel('door'); return; }   // the plan alone would leave 3D with the old doors
    view.render({ level: shownLevel(), geo: state().geo, settings: state().settings, fixtureLabel, ...looks, doorStates: doors(), underlays: underlaysShown(), devices: devicesShown(), yard: yardShown(), yardView, roofs: yardView ? roofsAbove() : [] });
    refreshFixtures();
    devices3d();
  }
  // the devices in 3D (DV19): the same layers and states as the plan, put in without a build
  function devices3d() {
    if (!view3d) return;
    const lv = shownLevel(), geo = state().geo, cut = state().settings?.cutPlane ?? 1200;
    if (!lv || !geo) { view3d.setDevices([]); return; }
    const scene = deviceScene(lv, geo, devicesShown(), { occ: occluders(geo, { cutPlane: cut, doorStates: doors() }), occCamera: occluders(geo, { cutPlane: cut, doorStates: doors(), leaves: false }), ceiling: lv.ceilingHeight ?? 2500 });
    view3d.setDevices([{ levelId: lv.id, scene }]);
  }
  function showLevel(cause = 'level') {
    refreshLit();
    litShown = litKey(); litWaitFrom = null;
    drawnDoors = doorsNow();
    planAfterAssets.cancel();                                      // this draws the plan now
    view.render({ level: shownLevel(), geo: state().geo, settings: state().settings, fixtureLabel, ...looks, doorStates: doors(), underlays: underlaysShown(), devices: devicesShown(), yard: yardShown(), yardView, roofs: yardView ? roofsAbove() : [] });
    if (view3d) build3d(cause);
    restoreCamera();
    refreshFixtures();
    measure.reset();
    updateFloorSwitch();
    updateUnderlayRow();
    renderDeviceLayers();
    updateYardRow();
  }

  // ---- 2D / 3D ----
  // three.js loads lazily (CDN via the import map), so the 2D plan works even when offline.
  let loading3d = null;
  function ensure3d() {
    loading3d ??= import('./render3d/view.js').then(m => {
      // while the shaders of a build are compiled the last frame stays on screen (view.js present): a note says so, after a moment
      const busy = document.createElement('div');
      busy.className = 'busy'; busy.textContent = 'Building the 3D view…'; busy.hidden = true;
      let busyTimer = 0;
      const onBusy = on => { clearTimeout(busyTimer); if (on) busyTimer = setTimeout(() => { busy.hidden = false; }, 250); else busy.hidden = true; };
      $('view3d').replaceChildren(busy);
      view3d = m.createView3d($('view3d'), { onFixtureClick: toggleFixture, onView: keepCamera, perf: perf3d, onBusy });
      if (perf3d) perf3d.view = view3d;                             // ?perf=1: the view can be looked at from the console
      view3d.setBirdseye(bird() ? birdAngle() : null);
      build3d('open');
      // the 3D choices last made in this browser: daylight, projection, and the camera for this house and level
      const p = readPrefs();
      applyShadows();
      applyLight();
      $('proj').classList.toggle('on', projection() === 'persp');
      restoreCamera();
      refreshFixtures();
      return view3d;
    }).catch(e => {
      loading3d = null;
      console.error(e);
      $('view3d').innerHTML = `<div class="msg">3D view could not load three.js (${esc(e.message)}).<br>It is served from vendor/three/ next to the page; check that folder is there.</div>`;
      throw e;
    });
    return loading3d;
  }
  function setView(v) {
    const is3d = v === '3d' || v === 'birdseye', was = viewMode;
    viewMode = v;
    updateFloorSwitch();
    $('plan').toggleAttribute('hidden', is3d);        // SVG elements have no .hidden property
    $('view3d').hidden = !is3d;
    $('dayBtn').hidden = !is3d;
    $('panel3d').hidden = !is3d;
    $('panel2d').hidden = is3d;
    $('cleanBtn').hidden = v === '3d';
    $('birdRow').hidden = v !== 'birdseye';
    $('stackRow').hidden = v === 'birdseye' || model.levels.length < 2;
    $('proj').hidden = v === 'birdseye';
    updateBirdTxt();
    $('compass').hidden = is3d;
    if (!is3d) view.fit();
    document.querySelectorAll('#viewbar button[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    params.set('view', v);
    history.replaceState(null, '', '?' + params);
    writePrefs({ view: v });
    if (is3d) ensure3d().then(() => {
      if (was === v) return;
      view3d.setBirdseye(bird() ? birdAngle() : null);
      build3d('view');                                             // another floor stack and look: built again
      if (!bird()) restoreCamera();
      refreshFixtures();
    }).catch(() => {});
  }
  function updateBirdTxt() { $('birdAngle').value = birdAngle(); $('birdTxt').textContent = `${birdAngle()}°`; }
  $('birdAngle').addEventListener('input', e => { writePrefs({ birdAngle: clampAngle(e.target.value) }); updateBirdTxt(); if (view3d && bird()) view3d.setBirdseye(birdAngle()); });
  /** Perspective, unless orthographic was picked with the button in this browser (`proj`; the older `projection` was kept with every orbit, so it is not read). */
  const projection = () => (readPrefs().proj === 'ortho' ? 'ortho' : 'persp');
  /** The camera for this house and level, as last left (else the framed default), in the chosen projection. */
  function restoreCamera() {
    if (!view3d || !level || bird()) return;                      // the bird's-eye view frames the floor itself
    const cam = readPrefs().cameras?.[cameraKey(locId, level.id)];
    // a camera kept in the other projection (before perspective became the default) gives way to the framed default in this one
    if (cam?.projection === projection()) view3d.setCamera(cam);
    else view3d.setProjection(projection());
  }
  const keepCamera = cam => { if (level && !bird()) writePrefs({ cameras: { [cameraKey(locId, level.id)]: cam } }); };
  document.querySelectorAll('#viewbar button[data-view]').forEach(b => (b.onclick = () => setView(b.dataset.view)));
  $('stackRow').hidden = model.levels.length < 2;
  $('stackMode').value = stackMode; $('exploded').checked = exploded; $('ceilings').checked = ceilings;
  const restack = () => { stackMode = $('stackMode').value; exploded = $('exploded').checked; ceilings = $('ceilings').checked; writePrefs({ stack: stackMode, exploded, ceilings }); updateFloorSwitch(); if (!view3d) return; build3d('stack'); view3d.resetView(); refreshFixtures(); };
  $('stackMode').onchange = restack; $('exploded').onchange = restack; $('ceilings').onchange = restack;
  // shadows: a level per kind of device (the house's settings), changed with the slider and remembered in this browser
  const device = globalThis.matchMedia?.('(pointer: coarse)').matches ? 'mobile' : 'desktop';
  $('shadowDev').textContent = device === 'mobile' ? 'on this phone or tablet' : 'on this computer';
  function applyShadows() {
    const lvl = shadowLevel(state().settings?.render3d, device, readPrefs().shadows?.[device]);
    $('shadowLvl').value = SHADOW_LEVELS.indexOf(lvl); $('shadowTxt').textContent = SHADOW_LABEL[lvl];
    view3d?.setShadows(SHADOW_COUNT[lvl]);
  }
  $('shadowLvl').oninput = () => {
    const lvl = SHADOW_LEVELS[Number($('shadowLvl').value)];
    writePrefs({ shadows: { ...(readPrefs().shadows || {}), [device]: lvl } });
    applyShadows();
  };
  applyShadows();
  // the 3D light (decision 283): a mode and the range of the ambient light with daylight off, remembered in this browser (light.js)
  const lightRange = createDualSlider($('lightRange'), {
    label: 'Light range',
    onInput: (low, high) => {
      writePrefs({ light: { ...lightPrefs(readPrefs()), min: low, max: high } });
      applyLight();
    },
  });
  function applyLight() {
    const p = lightPrefs(readPrefs()), r3 = state().settings?.render3d;
    const { min, max } = lightPercents(p, r3);
    $('lightMode').value = p.mode ?? 'default';
    $('dayBtn').setAttribute('aria-pressed', String(p.mode === 'daylight')); $('dayBtn').classList.toggle('on', p.mode === 'daylight');
    lightRange.set(min, max);
    $('lightTxt').textContent = `${min} – ${max} %`;
    view3d?.setLight(lightFor({ mode: p.mode, min: p.min, max: p.max, sun: houseDaylight(model.site) }, r3));
  }
  $('lightMode').onchange = () => {
    const p = lightPrefs(readPrefs());
    writePrefs({ light: { mode: $('lightMode').value, min: p.min, max: p.max } });
    applyLight();
  };
  // the quick switch on the 3D view: daylight, or back to the house's day/night
  $('dayBtn').onclick = () => { const p = lightPrefs(readPrefs()); writePrefs({ light: { ...p, mode: p.mode === 'daylight' ? 'default' : 'daylight' } }); applyLight(); };
  $('lightReset').onclick = () => { writePrefs({ light: null, daylight: null, night: null }); applyLight(); };
  $('shadowReset').onclick = () => { writePrefs({ shadows: { ...(readPrefs().shadows || {}), [device]: null } }); applyShadows(); };
  applyLight();
  // the sun moves: the light follows it every 5 minutes (sun.js); with no position there is no sun and the low end stays
  setInterval(applyLight, 5 * 60 * 1000);
  $('proj').onclick = () => { if (!view3d) return; const p = $('proj').classList.toggle('on') ? 'persp' : 'ortho'; writePrefs({ proj: p }); view3d.setProjection(p); keepCamera(view3d.getCamera()); };
  $('resetView').onclick = () => { if (!view3d) return; view3d.resetView(); if (bird()) return; view3d.setProjection(projection()); keepCamera(view3d.getCamera()); };
  levelSel.onchange = () => {
    yardView = levelSel.value === YARD;
    level = model.levels.find(l => l.id === (yardView ? yardLevelId(model) : levelSel.value));
    params.set('level', yardView ? 'yard' : level.id);
    history.replaceState(null, '', '?' + params);
    remember(locId, level.id); linkPages(locId, yardView ? 'yard' : level.id);
    showLevel();
  };
  planReady = true;
  showLevel();
  { const v = params.get('view') || readPrefs().view; setView(v === '3d' || v === 'birdseye' ? v : '2d'); }      // the URL, else what was used last
  if (!level) status(`${loc.name}: model has no levels yet`);

  // ---- entity panel ----
  const rows = {};
  // grouped by level and room, highest level first (UX33); what a person reads: the lamp's name in the plan, else what it is and
  // where ("Terrace ceiling lamp", UX29), else Home Assistant's friendly name (filled in below), else the id; the entity id and
  // its state are in the tooltip, not on the row
  const middle = fp => fp && [fp.reduce((t, q) => t + q[0], 0) / fp.length, fp.reduce((t, q) => t + q[1], 0) / fp.length];
  const groups = lampGroups(model, bindings, (lv, x) => geos.get(lv.id)?.fixturePos(x) ?? null, (lv, o) => middle(geos.get(lv.id)?.objectFootprint(o)));
  const openGroups = readPrefs().lampGroupsClosed || {};
  for (const g of groups) {
    const box = document.createElement('details');
    box.className = 'lampgroup'; box.open = !openGroups[g.key];
    const title = g.level ? `${g.room?.name || 'No room'} · ${g.level.name || g.level.id}` : 'Other';
    box.innerHTML = `<summary><span>${esc(title)}</span>${g.entities.filter(e => isControllable(e.id)).length > 1 ? '<span class="all"><button type="button" data-all="on" title="Every light here on">All on</button><button type="button" data-all="off" title="Every light here off">All off</button></span>' : ''}</summary>`;
    box.addEventListener('toggle', () => writePrefs({ lampGroupsClosed: { ...(readPrefs().lampGroupsClosed || {}), [g.key]: !box.open } }));
    box.querySelectorAll('[data-all]').forEach(b => (b.onclick = e => {
      e.preventDefault();
      for (const { id } of g.entities.filter(e => isControllable(e.id))) ha.callService(id.split('.')[0], b.dataset.all === 'on' ? 'turn_on' : 'turn_off', {}, { entity_id: id }).catch(err => status(`HA: ${err.message}`));
    }));
    $('ents').appendChild(box);
    for (const { id, name } of g.entities) {
      const d = document.createElement('div');
      d.className = 'row';
      d.innerHTML = `<div class="ent"><span class="nm">${esc(name)}</span>${isControllable(id) ? `<label class="sw"><input type="checkbox" role="switch" aria-label="${esc(name)}"><span class="knob"></span></label>` : '<span class="status" role="status"></span>'}</div>${id.startsWith('light.') ? '<input type="range" min="1" max="255" aria-label="Brightness">' : ''}`;
      box.appendChild(d);
      const [cb, rg] = d.querySelectorAll('input');
      rows[id] = { d, cb, rg, nm: d.querySelector('.nm'), st: d.querySelector('.status'), named: name !== id };
      const domain = id.split('.')[0], call = (svc, data) => ha.callService(domain, svc, data, { entity_id: id }).catch(e => status(`HA: ${e.message}`));
      if (cb) cb.onchange = () => call(cb.checked ? 'turn_on' : 'turn_off', {});
      if (rg) rg.onchange = () => call('turn_on', { brightness: +rg.value });
    }
  }
  if (!Object.keys(rows).length) $('ents').innerHTML = '<small>No bindings in location.json.</small>';
  const refreshRow = id => {
    const r = rows[id];
    if (!r) return;
    const s = ha.getState(id), a = appearance(s);
    r.d.classList.toggle('missing', !a.available);
    if (!r.named && s?.attributes?.friendly_name) { r.nm.textContent = s.attributes.friendly_name; r.cb?.setAttribute('aria-label', s.attributes.friendly_name); }
    r.nm.title = `${id} · ${s ? s.state : 'not found in HA'}`;
    if (r.st) {                                                      // a sensor or a lock: its state in words, nothing to switch
      const ro = readOnlyStatus(id, s, doorIds.has(id));
      r.st.textContent = ro.text; r.st.className = `status ${ro.tone}`;
      r.d.classList.toggle('missing', false);
      return;
    }
    r.cb.disabled = !a.available;
    r.cb.checked = a.on;
    if (r.rg) { r.rg.disabled = !a.on; r.rg.value = s?.attributes?.brightness ?? 255; }
  };
  Object.keys(rows).forEach(refreshRow);

  // Only fixtures touched by the changed entity are updated.
  const affected = new Map();
  for (const [fxId, b] of Object.entries(bindings)) {
    const ents = b.entity ? [b.entity] : (b.controls || []).map(c => bindings[c]?.entity).filter(Boolean);
    for (const e of ents) affected.set(e, [...(affected.get(e) || []), fxId]);
  }
  const doorsChanged = coalesce(() => { if (level && doorsNow() !== drawnDoors) showLevel('door'); }, { quiet: 50, max: 300 });
  // a device's state changed: its ring on the plan and its open popover follow (DV10, DV11)
  const devIds = new Map();
  for (const lv of model.levels) for (const fx of lv.fixtures || []) for (const e of deviceEntities(bindings[fx.id])) devIds.set(e, [...(devIds.get(e) || []), fx]);
  const devicesChanged = coalesce(() => drawPlan(), { quiet: 100, max: 500 });
  ha.subscribe(id => {
    refreshRow(id);
    if (devIds.has(id)) {
      const open = devIds.get(id).find(f => f.id === devPop.openId());
      if (open) devPop.update(devInfo(open));
      devicesChanged();                                               // also with every layer off: an alarm shows anyway (V6)
    }
    // every level on show, not only the selected one: the 3D view can show the floors below and above too (stack setting)
    const fxs = level ? shownLevels().flatMap(s => s.level.fixtures || []) : [];
    for (const fxId of affected.get(id) || []) { const fx = fxs.find(f => f.id === fxId); if (fx) applyFixture(fx); }
    // a door sensor changed: the leaf and the light through the door follow. The whole level is drawn again the way a level change does it, so the
    // lamps keep their state and the 3D camera stays where it was (a render alone draws every lamp as unavailable)
    // Only when a door's state really is another: Home Assistant sends every state again each time its connection (re)opens (coming back to the
    // tab), and several doors changing together are one drawing, not one each.
    if (level && doorIds.has(id) && doorsNow() !== drawnDoors) doorsChanged();
  });

  ha.connect().then(() => {
    issues.push(...validateEntities(loc, ha));
    showIssues();
    refreshFixtures();
    Object.keys(rows).forEach(refreshRow);
  }).catch(e => status(`HA: ${e.message}`));

  // ---- export ----
  const fileBase = () => `${loc.id}${level ? '-' + level.id : ''}`;
  $('expSvg').onclick = () => { if (!level) return status('nothing to export'); exportSvg($('plan'), fileBase() + '.svg'); };
  $('expGlb').onclick = async () => {
    if (!level) return status('nothing to export');
    try {
      const v = await ensure3d();
      const { exportGlb } = await import('./export/glb.js');
      await exportGlb(v.root, fileBase() + '.glb');
      status(`${fileBase()}.glb exported`);
    } catch (e) { status(`GLB export failed: ${e.message}`); }
  };
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(model, null, 2)); status(`${loc.model || 'model.json'} copied`); }
    catch { status('clipboard blocked'); }
  };
}

main().catch(e => {
  console.error(e);
  if (e.noHouses) { status(e.message); $('issues').innerHTML = `<div class="iss">${e.html}</div>`; return; }
  status(`Failed to start: ${e.message}`);
  $('issues').innerHTML = `<div class="iss error">${esc(e.message)}</div>`;
});
