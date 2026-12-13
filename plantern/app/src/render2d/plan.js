import { toSvg, fromSvg, svgPoints } from './coords.js';
import { yardPlantSpots } from '../terrain/planting.js';
import { holeOutlines } from '../model/assets.js';
import { isFloorCovering } from '../model/floor-covering.js';
import { DARK_PALETTE } from './palette.js';
import { occluders, labelObstacles } from '../geometry/level.js';
import { visibility } from '../geometry/visibility.js';
import { roomNameLayout } from '../geometry/polygon.js';
import { openingSymbol, arcPathSvg } from '../geometry/openings.js';
import { sideStrips, wallCut } from '../geometry/walls.js';
import { resolveSide, textureUrl } from '../model/materials.js';
import { doorOpen } from '../model/doors.js';
import { lockOf, padlockLook } from '../ha/door.js';
import { drawPadlock } from './padlock.js';
import { solidStretches, paintStrip } from '../geometry/solids.js';
import { solidCircle } from '../geometry/circle.js';
import { wallLookPieces } from '../geometry/paint.js';
import { stairsPlan } from '../geometry/stairs.js';
import { stripSamples } from '../geometry/strip.js';
import { assetKey } from '../model/assets.js';
import { isDevice, DEVICE_DEFAULTS } from '../model/devices.js';
import { layerOf } from '../model/device-layers.js';
import { climateText } from '../ha/device-live.js';
import { headingFromBearing } from '../model/orientation.js';
import { cameraCone, sectorOutline, panSpan, reachArea, wifiGrid, wifiStep } from '../geometry/coverage.js';
import { parseColour } from './palette.js';
import { roofPieces } from '../geometry/roof.js';
import { roomAt as roomOf, roomWash, washColour } from '../ha/room-light.js';

const NS = 'http://www.w3.org/2000/svg';
export const el = (t, a = {}, parent) => {
  const e = document.createElementNS(NS, t);
  for (const k in a) e.setAttribute(k, a[k]);
  if (parent) parent.appendChild(e);
  return e;
};

/**
 * Images under the plan (docs/archive/2026-12-12-underlay-plan.md): each { href, size: [w, h], opacity, matrix } (matrix: image pixel → plan mm,
 * src/geometry/underlay.js). The SVG transform is built from three mapped points through toSvg(), so the y-flip stays in coords.js.
 * They never count towards the plan's bounds: a photo is usually much larger than the house.
 */
export function underlayTransform(m) {
  const o = toSvg([m.e, m.f]), u = toSvg([m.a + m.e, m.b + m.f]), v = toSvg([m.c + m.e, m.d + m.f]);
  return `matrix(${u[0] - o[0]} ${u[1] - o[1]} ${v[0] - o[0]} ${v[1] - o[1]} ${o[0]} ${o[1]})`;
}
function drawUnderlays(g, list) {
  for (const u of list || []) {
    if (!u?.href || !u.matrix || !Array.isArray(u.size)) continue;
    el('image', { href: u.href, x: 0, y: 0, width: u.size[0], height: u.size[1], preserveAspectRatio: 'none', opacity: u.opacity ?? 0.6,
      transform: underlayTransform(u.matrix), 'pointer-events': 'none', 'data-underlay': u.id || '' }, g);
  }
}

// ---- devices (docs/plans/devices.md DV5, DV6): icons and coverage on their layers ----
const ROLE_MARK = { 'zigbee-coordinator': 'ZC', 'zigbee-router': 'Z', 'bt-proxy': 'BT', smoke: 'S', climate: '°', speaker: '♪' };
const ICON_R = 150;                                     // mm: an icon's radius in the plan

/**
 * The devices of a level whose layer is on: devices = { layers: { cameras: 'off' | 'icons' | 'coverage', … }, northAngle,
 * status?(fx) → 'online' | 'offline' | 'unknown' | 'unbound' (an offline device gets a red dashed ring, DV11), focus? (a device
 * id: the others' coverage is dimmed, V5), always?(fx) (shown with its layer off, V6), alarm?(fx) (a smoke alarm, pulsing red, DV14),
 * playing?(fx) ('playing' | 'paused' | 'idle', DV16), climate? (roomClimate(): written under room names with Climate on, DV15) }.
 * A click on an icon calls onClick(fx, ev) (the popover, DV10).
 * Coverage (one layer at a time, device-layers.js) goes under the walls: a camera's cone cut by walls and its pan span
 * faintly, a Bluetooth proxy's reach. Icons go on top, each with its name on hover.
 */
function drawDevices(level, geo, occ, devices, gCov, gDev, fixtureLabel, palette, occCamera = occ, onClick = null) {
  const L = devices.layers || {}, north = devices.northAngle ?? 0, headingOf = b => headingFromBearing(b, north);
  const dim = fx => (devices.focus && devices.focus !== fx.id ? 0.25 : 1);   // V5: one device in focus, the others' coverage faint
  if (L.wifi === 'coverage' && devices.wifi) drawWifi(gCov, devices.wifi, palette);
  // room climate (DV15): the mean temperature of the room's sensors, written small under the room's name, only with Climate on
  if (L.climate && L.climate !== 'off') for (const c of devices.climate || []) {
    const text = climateText(c);
    if (!text) continue;
    const lay = roomNameLayout(c.room.polygon, c.room.name || c.room.id, { avoid: labelObstacles(level, geo) }), at = toSvg(lay.pos);
    const t = el('text', { x: at[0], y: at[1] + lay.size * (lay.lines.length * 0.625 + 0.75), 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': lay.size * 0.7, fill: palette.deviceLayer.climate, 'pointer-events': 'none', 'data-climate': c.room.id }, gDev);
    t.textContent = text;
  }
  for (const fx of level.fixtures || []) {
    const id = layerOf(fx), forced = devices.always?.(fx) === true;
    const step = id && (L[id] && L[id] !== 'off' ? L[id] : forced ? 'icons' : 'off');   // V6: an alarm or an offline camera shows with its layer off
    if (!step || step === 'off') continue;
    const c = geo.fixturePos(fx);
    if (!c) continue;
    const colour = palette.deviceLayer[id], ink = palette.deviceInk;
    if (step === 'coverage') {
      // the clean plan (decision 322) keeps coverage quiet: a dotted outline over a very faint fill
      const k = dim(fx), q = palette.clean ? { fill: 0.25, dash: { 'stroke-dasharray': '2 5', 'stroke-linecap': 'round' }, width: 1.5 } : { fill: 1, dash: {}, width: 1.2 };
      if (fx.kind === 'camera' && Number.isFinite(fx.bearing)) {
        const R = fx.range ?? DEVICE_DEFAULTS.camera.range, fov = fx.fov ?? DEVICE_DEFAULTS.camera.fov;
        if (Array.isArray(fx.pan)) { const sp = panSpan(fx.pan, headingOf); el('polygon', { points: svgPoints(sectorOutline(c, sp.from, sp.sweep, R)), fill: colour, 'fill-opacity': 0.05 * k * q.fill, stroke: colour, 'stroke-opacity': (palette.clean ? 0.3 : 0.5) * k, 'stroke-dasharray': '120 90', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, gCov); }
        el('polygon', { points: svgPoints(cameraCone(c, headingOf(fx.bearing), fov, R, occCamera)), fill: colour, 'fill-opacity': 0.22 * k * q.fill, stroke: colour, 'stroke-opacity': 0.8 * k, 'stroke-width': q.width, ...q.dash, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none', 'data-cone': fx.id }, gCov);
      } else if (fx.kind === 'device' && fx.role === 'bt-proxy') {
        el('polygon', { points: svgPoints(reachArea(c, fx.range ?? DEVICE_DEFAULTS.device.range, occ)), fill: colour, 'fill-opacity': 0.16 * k * q.fill, stroke: colour, 'stroke-opacity': 0.7 * k, 'stroke-width': q.width, ...q.dash, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, gCov);
      }
    }
    const [x, y] = toSvg(c), g = el('g', { class: 'device', 'data-device': fx.id, 'data-layer': id, transform: `translate(${x} ${y})` }, gDev);
    el('title', {}, g).textContent = fixtureLabel(fx);
    if (onClick) { g.style.cursor = 'pointer'; g.addEventListener('click', ev => { ev.stopPropagation(); onClick(fx, ev); }); }
    const st = devices.status?.(fx);
    if (st === 'offline' || st === 'unknown') {                    // DV11: a device that is not there is ringed red (dashed when its state is unknown)
      el('circle', { r: ICON_R * 1.45, fill: 'none', stroke: palette.fixtureUnavailable, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', ...(st === 'unknown' ? { 'stroke-dasharray': '4 3' } : {}), 'data-status': st }, g);
    }
    if (devices.alarm?.(fx)) {                                      // DV14: a smoke alarm, red and pulsing
      const ring = el('circle', { r: ICON_R * 1.6, fill: palette.deviceLayer.smoke, 'fill-opacity': 0.35, stroke: palette.deviceLayer.smoke, 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke', 'data-alarm': fx.id }, g);
      el('animate', { attributeName: 'r', values: `${ICON_R * 1.3};${ICON_R * 2.6};${ICON_R * 1.3}`, dur: '1.2s', repeatCount: 'indefinite' }, ring);
      el('animate', { attributeName: 'fill-opacity', values: '0.5;0.05;0.5', dur: '1.2s', repeatCount: 'indefinite' }, ring);
    }
    const playing = devices.playing?.(fx);
    if (playing === 'playing') el('circle', { r: ICON_R * 1.45, fill: 'none', stroke: colour, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', 'data-playing': fx.id }, g);   // DV16
    if (devices.focus === fx.id) el('circle', { r: ICON_R * 1.8, fill: 'none', stroke: colour, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'data-focus': '1' }, g);
    if (fx.kind === 'camera' && Number.isFinite(fx.bearing)) {
      const h = headingOf(fx.bearing) * Math.PI / 180, tip = toSvg([Math.cos(h) * ICON_R * 2.4, Math.sin(h) * ICON_R * 2.4]);
      el('line', { x1: 0, y1: 0, x2: tip[0], y2: tip[1], stroke: colour, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' }, g);
    }
    el('circle', { r: ICON_R, fill: colour, stroke: ink, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', ...(playing && playing !== 'playing' ? { 'fill-opacity': 0.55 } : {}) }, g);
    if (fx.kind === 'ap') {
      for (const r of [55, 100]) el('path', { d: `M ${-r * 0.7} ${-r * 0.2 + 40} A ${r} ${r} 0 0 1 ${r * 0.7} ${-r * 0.2 + 40}`, fill: 'none', stroke: ink, 'stroke-width': 22, 'stroke-linecap': 'round' }, g);
      el('circle', { cx: 0, cy: 55, r: 22, fill: ink }, g);
    } else if (fx.kind === 'camera') {
      el('rect', { x: -75, y: -50, width: 150, height: 100, rx: 18, fill: ink }, g);
      el('circle', { r: 30, fill: colour }, g);
    } else {
      const t = el('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 150, 'font-weight': 700, fill: ink }, g);
      t.textContent = ROLE_MARK[fx.role] || '•';
    }
  }
}

/**
 * The Wi-Fi estimate (DV7) as a soft image under the walls: each grid cell coloured by its band (good / fair / weak, none
 * left clear), laid on the plan through the same transform as an underlay. wifi = wifiInputs() (model/wifi.js).
 */
function drawWifi(g, wifi, palette) {
  const grid = wifiGrid({ aps: wifi.aps, walls: wifi.walls, band: wifi.band, bounds: wifi.bounds, cell: wifi.cell });
  if (typeof document === 'undefined') return;
  const cv = document.createElement('canvas'); cv.width = grid.cols; cv.height = grid.rows;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(grid.cols, grid.rows), P = palette.wifi;
  const rgb = [null, parseColour(P.weak), parseColour(P.fair), parseColour(P.good)], a = Math.round(P.alpha * 255);
  for (let r = 0; r < grid.rows; r++) for (let c = 0; c < grid.cols; c++) {
    const st = wifiStep(grid.dbm[r * grid.cols + c], wifi.limits);
    if (!st || !rgb[st]) continue;
    const i = ((grid.rows - 1 - r) * grid.cols + c) * 4;             // row 0 is the south edge: the image's last row
    img.data[i] = rgb[st][0]; img.data[i + 1] = rgb[st][1]; img.data[i + 2] = rgb[st][2]; img.data[i + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  const m = { a: grid.cell, b: 0, c: 0, d: -grid.cell, e: grid.x0, f: grid.y0 + grid.rows * grid.cell };   // image pixel → plan mm
  el('image', { href: cv.toDataURL('image/png'), x: 0, y: 0, width: grid.cols, height: grid.rows, preserveAspectRatio: 'none', transform: underlayTransform(m), 'pointer-events': 'none', 'data-wifi': '1' }, g);
}

/**
 * The yard (docs/archive/2026-12-07-yard-plan.md) under the floor of the ground level: its areas in order (later ones on top), each filled by its
 * surface, then its lines by kind; a retaining wall gets ticks on its low side. yard = model.yard.
 */
/** Roofs over rooms (docs/archive/2026-12-07-yard-plan.md Y9): each piece's outline dashed, the ridge of a gable, the fall of a single slope as an arrow. */
function drawRoofs(level, g, palette) {
  for (const r of level.rooms || []) {
    const ps = roofPieces(r);
    if (!ps.length) continue;
    const sw = { stroke: palette.roof, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' };
    if (r.roof.cover === 'glass') sw['stroke-opacity'] = 0.6;
    for (const p of ps) el('polygon', { points: svgPoints(p.poly), fill: 'none', ...sw, 'stroke-dasharray': r.roof.cover === 'glass' ? '3 4' : '8 5' }, g);
    const ridge = ps.find(p => p.ridge)?.ridge;
    if (ridge) el('polyline', { points: svgPoints(ridge), fill: 'none', ...sw, 'stroke-width': 2.5 }, g);
    // the way down as an arrow, for a roof of one plane; a hipped or pyramid roof's planes show by their hip lines (decision 316)
    for (const p of ps.length === 1 ? ps.filter(q => q.fallTo) : []) {
      const c = p.poly.reduce((a, q) => [a[0] + q[0] / p.poly.length, a[1] + q[1] / p.poly.length], [0, 0]), [x0, y0] = toSvg(c), [x1, y1] = toSvg(p.fallTo);
      const a = Math.atan2(y1 - y0, x1 - x0), h = Math.min(400, Math.hypot(x1 - x0, y1 - y0) / 3), w = 0.45;
      el('polyline', { points: `${x0},${y0} ${x1},${y1}`, fill: 'none', ...sw, 'stroke-width': 2.5 }, g);
      el('polygon', { points: `${x1},${y1} ${x1 - h * Math.cos(a - w)},${y1 - h * Math.sin(a - w)} ${x1 - h * Math.cos(a + w)},${y1 - h * Math.sin(a + w)}`, fill: palette.roof, 'pointer-events': 'none' }, g);
    }
  }
}

function drawYard(g, yard, palette, materials = {}, baseUrl = '', defs = null) {
  const pats = new Map();
  // an area of a textured material (paving stones; decision 305) is filled with its image, one repeat per uvScale mm
  const fillOf = a => {
    const m = a.material ? resolveSide({ material: a.material }, materials) : null;
    if (m?.texture && defs) {
      if (!pats.has(a.material)) {
        const id = `ytex-${pats.size}`, s = m.uvScale || 1000;
        const pat = el('pattern', { id, patternUnits: 'userSpaceOnUse', width: s, height: s }, defs);
        el('image', { href: textureUrl(m.texture, baseUrl), width: s, height: s, preserveAspectRatio: 'none' }, pat);
        pats.set(a.material, `url(#${id})`);
      }
      return pats.get(a.material);
    }
    return a.color || m?.color || palette.yardSurface[a.surface] || palette.yardSurface.other;
  };
  for (const a of yard.areas || []) {
    if (!Array.isArray(a.polygon) || a.polygon.length < 3) continue;
    const p = el('polygon', { points: svgPoints(a.polygon), fill: fillOf(a), 'fill-opacity': palette.yardAlpha, stroke: 'none', 'data-yard': a.id }, g);
    el('title', {}, p).textContent = a.name ? `${a.name} (${a.surface})` : a.surface;
  }
  // what grows in the flower beds (decision 304): a dot per plant, its blossom's colour or green
  for (const s of yardPlantSpots(yard)) el('circle', { cx: toSvg(s.at)[0], cy: toSvg(s.at)[1], r: Math.round(s.r * 0.55), fill: s.blossom || palette.yardPlant, 'fill-opacity': 0.85, 'pointer-events': 'none' }, g);
  for (const l of yard.lines || []) {
    if (!Array.isArray(l.points) || l.points.length < 2) continue;
    const colour = palette.yardLine[l.kind] || palette.yardLine.edging;
    const look = { fence: { w: 2, dash: '6 4' }, picket: { w: 2.5, dash: '2 3' }, hedge: { w: 9, op: 0.8 }, stonewall: { w: 6 }, retaining: { w: 5 }, edging: { w: 1.5 } }[l.kind] || { w: 2 };
    const pl = el('polyline', { points: svgPoints(l.points), fill: 'none', stroke: colour, 'stroke-width': look.w, 'stroke-opacity': look.op ?? 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke', ...(look.dash ? { 'stroke-dasharray': look.dash } : {}), 'data-yard': l.id }, g);
    el('title', {}, pl).textContent = l.name || l.kind + (l.kind === 'retaining' && l.drop ? `, ${l.drop} mm` : '');
    if (l.kind === 'retaining' && (l.high === 'left' || l.high === 'right')) {
      const sgn = l.high === 'left' ? -1 : 1;                    // ticks point down to the low side: the right of the direction when the left is high
      for (let i = 1; i < l.points.length; i++) {
        const [a, b] = [l.points[i - 1], l.points[i]], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!L) continue;
        const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [u[1] * -sgn, -u[0] * -sgn];
        for (let t = 150; t < L; t += 350) { const p0 = [a[0] + u[0] * t, a[1] + u[1] * t]; el('line', { x1: toSvg(p0)[0], y1: toSvg(p0)[1], x2: toSvg([p0[0] + n[0] * 220, p0[1] + n[1] * 220])[0], y2: toSvg([p0[0] + n[0] * 220, p0[1] + n[1] * 220])[1], stroke: colour, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }, g); }
      }
    }
  }
  // measured ground heights (yard.ground): a small cross and the height in metres from the ground floor's floor
  for (const p of yard.ground || []) {
    if (!Array.isArray(p.pos) || !Number.isFinite(p.z)) continue;
    const [x, y] = toSvg(p.pos), r = 120;
    el('path', { d: `M${x - r} ${y}H${x + r}M${x} ${y - r}V${y + r}`, stroke: palette.label, 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, g);
    const t = el('text', { x: x + 160, y: y - 80, 'font-size': 260, fill: palette.label, 'data-ground': p.id || '' }, g);
    t.textContent = `${p.z >= 0 ? '+' : '−'}${(Math.abs(p.z) / 1000).toFixed(2)}`;
    if (p.name) el('title', {}, t).textContent = `${p.name}: ${p.z >= 0 ? '+' : '−'}${Math.abs(p.z)} mm from the ground floor's floor`;
  }
}

/** The lamp symbol in the plan: a light bulb about 220 mm tall, centred on the lamp (globe, neck, two lines for the base). */
const BULB_PATH = 'M -46 52 C -118 12 -102 -104 0 -104 C 102 -104 118 12 46 52 Z M -40 74 H 40 M -28 96 H 28';

/** A strip's many overlapping glows are each dimmer than a lamp's, so they add up to about one lamp's light. */
/** The clean plan's lamp: a lightbulb on a 24-unit grid (globe and neck, the screw base, rays when on), the same as the bird's-eye icon (render3d/view.js). */
const CLEAN_BULB = 'M12 2.5A6.5 6.5 0 0 1 15.75 14.3V16.5A1 1 0 0 1 14.75 17.5H9.25A1 1 0 0 1 8.25 16.5V14.3A6.5 6.5 0 0 1 12 2.5Z';
const CLEAN_BULB_BASE = 'M9.25 19H14.75V20A1.5 1.5 0 0 1 13.25 21.5H10.75A1.5 1.5 0 0 1 9.25 20Z';
const CLEAN_BULB_RAYS = 'M4.55 4.70L2.65 3.60M9.06 0.92L8.31 -1.15M14.94 0.92L15.69 -1.15M19.45 4.70L21.35 3.60M20.47 10.49L22.64 10.88M3.53 10.49L1.36 10.88';
const STRIP_GLOW = 0.55;
const PADLOCK_MM = 260;
const LAMP_R = 220;
/** The rooms on the wall face a fixture is attached to (its own side), for which room's wash it lights. */
const sideRooms = (geo, fx) => {
  const w = fx.attach?.wall && geo.wallById?.get(fx.attach.wall);
  return w?.rooms || [];
};                     // the clean plan's lamp symbol, radius in mm                 // width of a door's padlock in the plan
/**
 * SVG plan renderer + pan/zoom. Reads only derived geometry (buildLevelGeometry), never computes its own.
 * hooks: { onFixtureClick(fx, ev), onDeviceClick(fx, ev) (a device's icon, DV10), onRoomClick(room, ev) and onAppearance(fixtureId) (the clean plan's room card, CL5), onTap(ev), onHover(ev), onView(), interactive, palette (render2d/palette.js; default dark) }
 * interactive: false = no pan/zoom (and the page keeps its scroll), for a plan inside a dashboard card.
 */
export function createPlanView(svg, hooks = {}) {
  let palette = hooks.palette || DARK_PALETTE;     // the colours of the plan (render2d/palette.js)
  const vb = { x: 0, y: 0, w: 1, h: 1 };
  let fixEls = {}, lightEls = {}, overlay = null, bounds = null;
  // the clean plan (decision 322): a wash per lit room, glows kept in their room, lamp dots with a halo
  let clean = !!palette.clean;
  let drawnLevel = null, labelEls = new Map(), washEls = new Map(), fixRoom = new Map(), apps = new Map(), fixHalo = {}, roomClips = new Map();

  const pxScale = () => vb.w / (svg.clientWidth || 1);
  function setVB() {
    vb.h = vb.w * (svg.clientHeight || 1) / (svg.clientWidth || 1);
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    hooks.onView?.();
  }
  function fit() {
    const b = bounds || { minx: -1000, maxx: 5000, miny: -1000, maxy: 5000 }, m = 900;
    const minx = b.minx - m, maxx = b.maxx + m, miny = b.miny - m, maxy = b.maxy + m;
    const ar = (svg.clientWidth || 1) / (svg.clientHeight || 1);
    vb.w = Math.max(maxx - minx, (maxy - miny) * ar);
    vb.h = vb.w / ar;
    vb.x = (minx + maxx) / 2 - vb.w / 2;
    vb.y = -(miny + maxy) / 2 - vb.h / 2;
    setVB();
  }
  /** Event → plan coordinates (mm). */
  function planPt(e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    return fromSvg([q.x, q.y]);
  }

  function render({ level, geo, settings, fixtureLabel = fx => fx.id, materials = {}, baseUrl = '', assetStatus = () => 'unknown', assetColour = () => null, doorStates = null, underlays = [], devices = null, yard = null, yardView = false, roofs = [] }) {
    svg.replaceChildren();
    drawnLevel = level;
    fixEls = {}; lightEls = {}; labelEls = new Map(); washEls = new Map(); fixRoom = new Map(); apps = new Map(); fixHalo = {}; roomClips = new Map();
    const defs = el('defs', {}, svg), layer = id => el('g', { id }, svg);
    drawUnderlays(layer('underlay'), level && !clean ? underlays : []);   // the clean plan has no photo under it: calm, for a wall display
    // the yard: at full strength in the Yard view, faint around the ground floor (docs/archive/2026-12-07-yard-plan.md Y3, Y5)
    if (level && yard && (!clean || yardView)) { const gy = layer('yard'); if (!yardView) gy.setAttribute('opacity', '0.45'); drawYard(gy, yard, palette, materials, baseUrl, defs); }
    const gFloor = layer('floor'), gWash = clean ? layer('wash') : null, gLabels = clean ? layer('labels') : null, gLight = layer('light'), gCov = layer('coverage'), gObj = layer('objects'), gWall = layer('walls'), gRoof = layer('roofs'), gFix = layer('fixtures'), gDev = layer('devices');
    overlay = layer('overlay');
    const all = [];
    if (!level) {
      el('text', { x: 2000, y: -2000, 'text-anchor': 'middle', 'font-size': 260, fill: palette.label }, gFloor).textContent = 'No levels in this model yet';
      bounds = null; fit(); return;
    }

    for (const r of level.rooms || []) {
      // no floor (open to the level below): darker, outline dashed
      if (clean && r.polygon?.length >= 3) {                       // the room's wash (shown when a lamp in it is on) and the clip its glows stay in
        const cp = el('clipPath', { id: `room_${r.id}` }, defs); el('polygon', { points: svgPoints(r.polygon) }, cp); roomClips.set(r.id, `url(#room_${r.id})`);
        // bright: a soft halo of the room's light just past its walls, then its floor lit, brightest in the middle (a radial gradient)
        let halo = null, stops = null;
        if (palette.washStyle === 'bright') {
          if (!defs.querySelector('#roomHalo')) { const f = el('filter', { id: 'roomHalo', x: '-20%', y: '-20%', width: '140%', height: '140%' }, defs); el('feGaussianBlur', { stdDeviation: 220 }, f); }
          halo = el('polygon', { points: svgPoints(r.polygon), fill: 'none', filter: 'url(#roomHalo)', 'pointer-events': 'none' }, gWash);
          const ctr = r.polygon.reduce((a, p) => [a[0] + p[0] / r.polygon.length, a[1] + p[1] / r.polygon.length], [0, 0]), sc = toSvg(ctr);
          const gr = el('radialGradient', { id: `wash_${r.id}`, gradientUnits: 'userSpaceOnUse', cx: sc[0], cy: sc[1], r: Math.max(...r.polygon.map(p => Math.hypot(p[0] - ctr[0], p[1] - ctr[1]))) }, defs);
          stops = [0, 1].map(o => el('stop', { offset: o }, gr));
        }
        const w = el('polygon', { points: svgPoints(r.polygon), fill: 'none', 'pointer-events': 'none', 'data-wash': r.id }, gWash);
        w.halo = halo; w.stops = stops;
        washEls.set(r.id, w);
      }
      const floor = el('polygon', { points: svgPoints(r.polygon), fill: r.floor === 'none' ? palette.floorNone : (!clean && r.floorMaterial && resolveSide({ material: r.floorMaterial }, materials)?.color) || (r.exterior ? palette.floorExterior : palette.floor), ...(r.exterior && (underlays.length || yard) ? { 'fill-opacity': 0.5 } : {}), ...(r.floor === 'none' ? { stroke: palette.floorNoneOutline, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '6 4' } : {}) }, gFloor);
      if (clean && hooks.onRoomClick) { floor.style.cursor = 'pointer'; floor.addEventListener('click', ev => hooks.onRoomClick(r, ev)); }   // the room card (CL5)
      all.push(...r.polygon);
      // the name where the room is widest, sized to fit (two lines when that is bigger)
      const lay = roomNameLayout(r.polygon, r.name || r.id, { avoid: labelObstacles(level, geo) }), c = toSvg(lay.pos);
      const t = el('text', { x: c[0], y: c[1], 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': lay.size, fill: palette.label, class: 'lbl', ...(clean ? { 'pointer-events': 'none' } : {}) }, gLabels || gFloor);
      if (clean) labelEls.set(r.id, t);   // the clean plan: room names over the stairs
      lay.lines.forEach((line, k) => { el('tspan', { x: c[0], dy: k ? '1.25em' : `${-(lay.lines.length - 1) * 0.625}em` }, t).textContent = line; });
      el('title', {}, t).textContent = [r.floor === 'none' ? 'open to the level below' : '', r.floorOffset ? `floor ${r.floorOffset > 0 ? '+' : ''}${r.floorOffset} mm` : '', r.ceilingHeight ? `ceiling ${r.ceilingHeight} mm` : ''].filter(Boolean).join(' · ') || (r.name || r.id);
    }
    // stairs going up from here (steps above the cut plane only outlined, dashed) and, dimmed in the opening in the floor, the ones arriving from below
    const sp = stairsPlan(geo, settings.cutPlane);
    for (const h of sp.down) {
      const cid = `clip_${h.id}_${gFloor.childNodes.length}`;
      el('polygon', { points: svgPoints(h.poly), fill: palette.downBg, stroke: palette.downOutline, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '6 4' }, gFloor);
      const cp = el('clipPath', { id: cid }, defs);
      el('polygon', { points: svgPoints(h.poly) }, cp);
      const g = el('g', { 'clip-path': `url(#${cid})`, opacity: 0.4 }, gFloor);
      for (const p of h.steps) el('polygon', { points: svgPoints(p), fill: palette.downStep, stroke: palette.downStepStroke, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, g);
      if (h.arrow.length > 1) el('polyline', { points: svgPoints(h.arrow), fill: 'none', stroke: palette.downArrow, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }, g);
      if (h.head) el('polygon', { points: svgPoints(h.head), fill: palette.downArrow }, g);
    }
    for (const s of sp.up) {
      const g = el('g', { class: 'stairs', 'data-id': s.id }, gFloor);
      for (const st of s.steps) { all.push(...st.poly); el('polygon', st.above ? { points: svgPoints(st.poly), fill: 'none', stroke: palette.upAboveOutline, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '6 4' } : { points: svgPoints(st.poly), fill: palette.upStep, stroke: palette.upStepStroke, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, g); }
      if (s.arrow.length > 1) el('polyline', { points: svgPoints(s.arrow), fill: 'none', stroke: palette.upArrow, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }, g);
      if (s.head) el('polygon', { points: svgPoints(s.head), fill: palette.upArrow }, g);
    }
    for (const w of level.walls || []) {
      for (const poly of geo.pieces.get(w.id) || []) {
        all.push(...poly);
        const fill = w.kind === 'railing' ? palette.wallRailing : w.glass ? palette.wallGlass : palette.wall;
        // above the plan's cut height (a lintel): dashed and see-through, like a wall cabinet
        const cut = wallCut(w, level, settings.cutPlane);
        if (cut === 'above') { el('polygon', { points: svgPoints(poly), fill, 'fill-opacity': 0.3, stroke: fill, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '6 4' }, gWall); continue; }
        // Stroke in the fill colour hides anti-aliasing seams between joined pieces. A half-height wall (its top
        // below the cut plane) is seen from above, not cut: lighter, with its outline
        if (cut === 'low' && w.kind === 'wall') el('polygon', { points: svgPoints(poly), fill, 'fill-opacity': 0.4, stroke: fill, 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }, gWall);
        else el('polygon', { points: svgPoints(poly), fill, stroke: fill, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }, gWall);
        // each side's own colour (or its material's, or a room's: roomSides) as a strip along that face
        if (!clean) for (const lp of wallLookPieces(w, geo.frames.get(w.id), [poly], level.rooms)) {
          const strips = sideStrips(lp.poly, w.thickness, 40, w, geo.frames.get(w.id));
          for (const side of ['left', 'right']) {
            const look = resolveSide(lp[side], materials);
            if (look?.color) el('polygon', { points: svgPoints(strips[side]), fill: look.color }, gWall);
          }
        }
      }
      if (w.kind === 'virtual') {
        const a = toSvg(w.a), b = toSvg(w.b);
        el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: palette.wallVirtual, 'stroke-width': 1, 'stroke-dasharray': '4 4', 'vector-effect': 'non-scaling-stroke' }, gWall);
      }
    }
    // openings: door leaf and swing, window frame (and leaf when it is side-hung), passage faces dashed
    for (const o of level.openings || []) {
      const w = geo.wallById.get(o.wall);
      if (!w) continue;
      const sym = openingSymbol(w, geo.frames.get(w.id), o, { open: doorOpen(o, doorStates) }), color = palette.opening[o.type] || palette.opening.passage;
      const line = ([p, q], dash) => { const [a, b] = [toSvg(p), toSvg(q)]; el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: color, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', ...(dash ? { 'stroke-dasharray': '4 3' } : {}) }, gWall); };
      sym.lines.forEach(l => line(l, false));
      sym.dashed.forEach(l => line(l, true));
      for (const [p, q] of sym.glass || []) { const [a, b] = [toSvg(p), toSvg(q)]; el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: palette.opening.window, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' }, gWall); }   // a door's window
      for (const arc of sym.arcs) el('path', { d: arcPathSvg(toSvg(arc.c), arc.r, toSvg(arc.from), toSvg(arc.to)), fill: 'none', stroke: color, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': arc.dashed ? '4 3' : '3 2' }, gWall);
    }
    // a door's lock from Home Assistant: a padlock on the door, on top of everything
    for (const o of level.openings || []) {
      const state = lockOf(doorStates, o), line = state !== undefined && geo.openingLine(o);
      if (!line) continue;
      drawPadlock(el, gFix, toSvg([(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2]), PADLOCK_MM, padlockLook(state), o.id);
    }
    for (const s of level.solids || []) {
      // above the plan's cut height (a beam, a lintel): dashed, like a wall cabinet
      const above = (s.base ?? 0) >= settings.cutPlane;
      const style = { fill: (!clean && s.color) || palette.solid, 'fill-opacity': above ? 0.35 : 1, stroke: palette.solidStroke, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', ...(above ? { 'stroke-dasharray': '6 4' } : {}) }, circle = solidCircle(s);
      if (circle) { const [cx, cy] = toSvg(circle.center); el('circle', { cx, cy, r: circle.diameter / 2, ...style }, gObj); }   // a round pillar: the true circle
      else el('polygon', { points: svgPoints(s.polygon), ...style }, gObj);
      // painted per room: a strip along each stretch of face that room sees
      if (s.sides && !clean) for (const st of solidStretches(s, level.rooms)) {
        const look = resolveSide(s.sides[st.room], materials);
        if (look?.color) el('polygon', { points: svgPoints(paintStrip(st)), fill: look.color, 'pointer-events': 'none' }, gObj);
      }
    }
    for (const o of level.objects || []) {
      if (isFloorCovering(o)) continue;                              // rugs and mats only add noise to the plan (decision 337)
      const fp = geo.objectFootprint(o);
      if (!fp) continue;
      if (o.blueprint === 'tree') {                                   // a tree or a bush: its crown as a circle, the trunk a dot (yard plan Y10)
        const c = fp.reduce((s, p) => [s[0] + p[0] / fp.length, s[1] + p[1] / fp.length], [0, 0]), [cx, cy] = toSvg(c);
        const r = (o.params?.crownDiameter ?? o.size?.[0] ?? 4000) / 2, col = clean ? palette.objectDefault : o.color || palette.yardSurface.forest;
        const circle = el('circle', { cx, cy, r, fill: clean ? 'none' : col, 'fill-opacity': 0.35, ...(clean ? { 'stroke-opacity': palette.objectAlpha } : {}), stroke: col, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }, gObj);
        el('circle', { cx, cy, r: Math.max(80, (o.params?.trunkDiameter ?? 300) / 2), fill: palette.yardLine.hedge, 'pointer-events': 'none' }, gObj);
        el('title', {}, circle).textContent = `${o.name || 'Tree'}: ${(o.params?.height ?? o.size?.[2] ?? 0) / 1000} m high, crown ${r * 2 / 1000} m`;
        all.push(...fp);
        continue;
      }
      const above = geo.objectZ(o) >= settings.cutPlane;
      if (clean) {                                                    // the clean plan: every piece a thin dim outline, one colour (decision 322)
        el('polygon', { points: svgPoints(fp), fill: 'none', stroke: palette.objectDefault, 'stroke-opacity': palette.objectAlpha, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': above ? '4 4' : '' }, gObj);
        continue;
      }
      // an asset whose model is missing is drawn in red, dashed, so it is seen and fixed (decision 146)
      const missing = o.kind === 'asset' && ['missing', 'broken'].includes(assetStatus(assetKey(o)));
      // a model's footprint takes the colour of its main part (the largest), grey until it has loaded
      const colour = missing ? palette.missing : o.color || (o.kind === 'asset' && assetColour(assetKey(o))) || palette.objectDefault;
      const shape = el('polygon', { points: svgPoints(fp), fill: colour, 'fill-opacity': missing ? 0.2 : 0.25, stroke: colour, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': above || missing ? '6 4' : '' }, gObj);
      // the holes of a worktop (what is set into it, on-object.js): dashed outlines inside its footprint
      for (const h of holeOutlines(o, fp)) el('polygon', { points: svgPoints(h), fill: 'none', stroke: colour, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '3 3', 'pointer-events': 'none' }, gObj);
      if (o.kind === 'asset') {
        const what = o.blueprint ? `blueprint "${o.blueprint}"` : `model "${o.asset}"`;
        el('title', {}, shape).textContent = missing ? `${o.name || o.id}: ${what} is missing` : `${o.name || o.id}: ${what}`;
      }
    }

    if (!clean || yardView) drawRoofs(level, gRoof, palette);   // the clean plan draws no roof outlines on a floor's own view; the Yard view keeps its roofs
    // the Yard view: the roofs of the floors above, filled, so the house is seen from above (decision 314)
    for (const r of roofs) for (const pc of roofPieces(r)) {
      el('polygon', { points: svgPoints(pc.poly), fill: palette.roofFill, 'fill-opacity': r.roof.cover === 'translucent' || r.roof.cover === 'glass' ? 0.45 : 0.95, stroke: palette.roofEdge, 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'pointer-events': 'none' }, gRoof);
    }
    const occ = occluders(geo, { cutPlane: settings.cutPlane, doorStates });
    // a camera hangs above the doors: an open door's leaf (2D, no height) must not cut its view, as it does a lamp's light
    if (devices) drawDevices(level, geo, occ, devices, gCov, gDev, fixtureLabel, palette, occluders(geo, { cutPlane: settings.cutPlane, doorStates, leaves: false }), hooks.onDeviceClick || null);
    for (const fx of level.fixtures || []) {
      const c = geo.fixturePos(fx);
      if (!c) continue;
      if (isDevice(fx)) continue;                                   // cameras, access points, devices: drawn on their own layers (docs/plans/devices.md DV5)
      if (clean && fx.kind === 'strip') fixRoom.set(fx.id, roomOf(level, c, sideRooms(geo, fx)));   // a strip's place is its middle
      if (fx.kind === 'strip') { drawStrip(fx, geo.fixtureLine(fx), fixtureLabel, defs, gFix, gLight, occ); continue; }
      const s = toSvg(c), g = el('g', { class: 'fix', transform: `translate(${s[0]} ${s[1]})` }, gFix);
      el('title', {}, g).textContent = fixtureLabel(fx);
      if (clean && fx.kind === 'lamp') {                             // the lamp symbol: a lightbulb on a dark disc, filled in its light with rays when on (decision 322, as the bird's-eye icons)
        fixRoom.set(fx.id, roomOf(level, c, sideRooms(geo, fx)));
        el('circle', { r: 300, fill: 'transparent' }, g);             // the part to tap
        fixEls[fx.id] = el('circle', { r: LAMP_R }, g);
        const b = el('g', { transform: `scale(${LAMP_R * 2 * 0.7 / 24}) translate(-12 -11.5)`, 'pointer-events': 'none' }, g);
        fixHalo[fx.id] = {
          bulb: el('path', { d: CLEAN_BULB, 'stroke-linejoin': 'round' }, b),
          base: el('path', { d: CLEAN_BULB_BASE }, b),
          rays: el('path', { d: CLEAN_BULB_RAYS, fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 1.5 }, b),
        };
      } else fixEls[fx.id] = fx.kind === 'lamp' ? el('path', { d: BULB_PATH }, g) : el('rect', { x: -90, y: -90, width: 180, height: 180, rx: 30 }, g);
      g.addEventListener('click', ev => hooks.onFixtureClick?.(fx, ev));
      if (fx.kind === 'lamp' && fx.radius && !clean) {              // the clean plan has no glow: the room's wash says it is lit
        const gr = el('radialGradient', { id: 'g_' + fx.id, gradientUnits: 'userSpaceOnUse', cx: s[0], cy: s[1], r: fx.radius }, defs);
        lightEls[fx.id] = {
          stops: [0, 0.45, 1].map(o => el('stop', { offset: o }, gr)),
          path: el('polygon', { points: svgPoints(visibility(c, fx.radius, occ)), fill: `url(#g_${fx.id})`, style: `mix-blend-mode:${palette.glowBlend}`, ...(clean && roomClips.has(fixRoom.get(fx.id)) ? { 'clip-path': roomClips.get(fixRoom.get(fx.id)) } : {}) }, gLight),
        };
      }
      setFixture(fx.id, { available: false, on: false, brightness: 0, rgb: [255, 214, 170] });
    }
    if (yardView && yard?.boundary?.length >= 3) all.push(...yard.boundary);          // the Yard view frames the whole yard
    bounds = all.length ? {
      minx: Math.min(...all.map(p => p[0])), maxx: Math.max(...all.map(p => p[0])),
      miny: Math.min(...all.map(p => p[1])), maxy: Math.max(...all.map(p => p[1])),
    } : null;
    fit();
  }

  /** Update one fixture from its appearance ({ available, on, brightness, rgb }). Touches only that fixture. */
  /**
   * An LED strip (decision 121): a line along its polyline, and a glow that is the union of the light of sample points along it
   * (each one a lamp-like visibility polygon with the strip's radius), so the light stops at walls and spreads along the line.
   */
  function drawStrip(fx, line, fixtureLabel, defs, gFix, gLight, occ) {
    if (!line) return;
    const pts = svgPoints(line), g = el('g', { class: 'fix' }, gFix);
    el('title', {}, g).textContent = fixtureLabel(fx);
    el('polyline', { points: pts, fill: 'none', stroke: 'transparent', 'stroke-width': 300, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);   // the part to click
    fixEls[fx.id] = el('polyline', { points: pts, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none' }, g);
    g.addEventListener('click', ev => hooks.onFixtureClick?.(fx, ev));   // a tap toggles the strip, as a lamp's does
    if (fx.radius && !clean) {
      const group = el('g', clean && roomClips.has(fixRoom.get(fx.id)) ? { 'clip-path': roomClips.get(fixRoom.get(fx.id)) } : {}, gLight), stops = [];
      stripSamples(line).forEach((c, i) => {
        const s = toSvg(c), gr = el('radialGradient', { id: `g_${fx.id}_${i}`, gradientUnits: 'userSpaceOnUse', cx: s[0], cy: s[1], r: fx.radius }, defs);
        for (const o of [0, 0.45, 1]) stops.push(el('stop', { offset: o }, gr));
        el('polygon', { points: svgPoints(visibility(c, fx.radius, occ)), fill: `url(#g_${fx.id}_${i})`, style: `mix-blend-mode:${palette.glowBlend}` }, group);
      });
      lightEls[fx.id] = { stops, path: group, k: STRIP_GLOW };
    }
    setFixture(fx.id, { available: false, on: false, brightness: 0, rgb: [255, 214, 170] });
  }

  function setFixture(id, a) {
    const sh = fixEls[id];
    if (!sh) return;
    const col = `rgb(${a.rgb.join(',')})`;
    if (sh.tagName === 'polyline') {                                  // an LED strip: a line
      sh.setAttribute('stroke', !a.available ? palette.fixtureUnavailable : a.on ? col : palette.fixtureOff === 'none' ? palette.fixtureOffStroke : palette.fixtureOff);   // the clean plan's off is a hollow mark: a strip keeps a dim line
      sh.setAttribute('stroke-width', 60);
      sh.setAttribute('stroke-dasharray', a.available ? '' : '120 90');
    } else {
      sh.setAttribute('fill', !a.available ? 'none' : a.on ? col : palette.fixtureOff);
      sh.setAttribute('stroke', !a.available ? palette.fixtureUnavailable : a.on ? palette.fixtureOn : palette.fixtureOffStroke);
      sh.setAttribute('stroke-width', 24);
      sh.setAttribute('stroke-dasharray', a.available ? '' : '40 30');
    }
    const le = lightEls[id];
    if (le) {
      le.path.style.display = a.on ? '' : 'none';
      le.stops.forEach((s, i) => { s.setAttribute('stop-color', col); s.setAttribute('stop-opacity', [0.9, 0.5, 0][i % 3] * a.brightness * (le.k ?? 1) * (palette.glowScale ?? 1)); });
    }
    if (clean) {
      const lit = a.available && a.on, h = fixHalo[id];
      if (sh.tagName === 'circle') {                                  // the lamp symbol: a dark disc ringed in its light when on, grey when off
        sh.setAttribute('stroke', !a.available ? palette.fixtureUnavailable : lit ? col : palette.fixtureOffStroke);
        sh.setAttribute('fill', palette.floor);
        sh.setAttribute('stroke-width', 26);
      }
      if (h) {                                                        // the bulb: filled in its light with rays when on, an outline when off
        const ink = !a.available ? palette.fixtureUnavailable : lit ? col : palette.fixtureOffStroke;
        h.bulb.setAttribute('fill', lit ? col : 'none');
        h.bulb.setAttribute('stroke', ink);
        h.bulb.setAttribute('stroke-width', lit ? 0 : 1.6);
        h.bulb.setAttribute('stroke-dasharray', a.available ? '' : '2.5 1.8');
        h.base.setAttribute('fill', ink);
        h.rays.setAttribute('stroke', col);
        h.rays.style.display = lit ? '' : 'none';
      }
      if (sh.tagName === 'polyline') sh.setAttribute('stroke-width', 110);
      apps.set(id, a);
      const room = fixRoom.get(id), w = room && washEls.get(room);
      if (w) {                                                        // the room's wash follows its lamps (room-light.js)
        const wash = roomWash([...fixRoom].filter(([, rm]) => rm === room).map(([fid]) => apps.get(fid)).filter(Boolean));
        // lifted toward white, so a warm lamp reads as light on the dark plan, not as a brown floor
        const rgb = washColour(wash.rgb, palette.washLift ?? 0);
        const k = (palette.washAlpha ?? 0.25) * (0.35 + 0.65 * wash.strength), c = rgb ? `rgb(${rgb.join(',')})` : 'none';
        if (w.stops) {                                         // bright: the floor lit, a little brighter in the middle, and its halo
          w.stops.forEach((st, i) => { st.setAttribute('stop-color', c); st.setAttribute('stop-opacity', k * [1, 0.78][i]); });
          w.setAttribute('fill', rgb ? `url(#wash_${room})` : 'none');
          w.halo.setAttribute('fill', c); w.halo.setAttribute('fill-opacity', rgb ? (palette.haloAlpha ?? 0.4) * k : 0);
        } else { w.setAttribute('fill', c); w.setAttribute('fill-opacity', k); }
        labelEls.get(room)?.setAttribute('fill', rgb && palette.washStyle === 'bright' ? palette.labelLit : palette.label);   // dark names on a bright floor
      }
      hooks.onAppearance?.(id);                                       // an open room card follows
    }
  }

  // pan / zoom / tap. One pointer drags (or taps); two pointers pinch: the view zooms about the point between them
  // and follows their midpoint, so a pinch can also pan (touch-action: none on the svg leaves the gesture to us).
  if (hooks.interactive !== false) {
    let drag = null, pinch = null;
    const down = new Map();                                  // pointer id → { x, y } of every pointer on the plan now
    const svgAt = (x, y) => { const pt = svg.createSVGPoint(); pt.x = x; pt.y = y; const q = pt.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y]; };
    const mid = () => { const [a, b] = [...down.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    svg.addEventListener('pointerdown', e => {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 2) {
        drag = null;
        const m = mid();
        pinch = { d: m.d, w: vb.w, at: svgAt(m.x, m.y) };
      } else if (down.size === 1) drag = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y, moved: false, id: e.pointerId };
    });
    svg.addEventListener('pointermove', e => {
      if (down.has(e.pointerId)) down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && down.size === 2) {
        const m = mid(), w = Math.min(Math.max(pinch.w * pinch.d / m.d, 1), 1e9), k = w / vb.w;
        vb.x = pinch.at[0] - (pinch.at[0] - vb.x) * k; vb.y = pinch.at[1] - (pinch.at[1] - vb.y) * k; vb.w = w;
        setVB();                                             // the new view first: the midpoint is read through it
        const now = svgAt(m.x, m.y);                         // keep the start midpoint under the fingers' midpoint
        vb.x += pinch.at[0] - now[0]; vb.y += pinch.at[1] - now[1];
        setVB();
        return;
      }
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; svg.setPointerCapture(drag.id); }
        if (drag.moved) { vb.x = drag.vx - dx * pxScale(); vb.y = drag.vy - dy * pxScale(); setVB(); return; }
      }
      hooks.onHover?.(e);
    });
    const up = e => {
      down.delete(e.pointerId);
      if (down.size < 2) pinch = null;
      const was = drag; drag = null;
      if (was && !was.moved && down.size === 0) hooks.onTap?.(e);
    };
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    svg.addEventListener('wheel', e => {
      e.preventDefault();
      const p = toSvg(planPt(e)), f = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      vb.x = p[0] - (p[0] - vb.x) * f; vb.y = p[1] - (p[1] - vb.y) * f; vb.w *= f;
      setVB();
    }, { passive: false });
  }
  addEventListener('resize', setVB);
  /** Lets go of the window: a page that makes a new view for every drawing (the card) calls this for the old one, or each would stay alive on the resize listener. */
  const dispose = () => removeEventListener('resize', setVB);

  /** The lamps (and LED strips) of a room on the drawn level, as the clean plan counts them (room-light.js). */
  const lampsIn = roomId => (drawnLevel?.fixtures || []).filter(fx => fixRoom.get(fx.id) === roomId);
  /** Another palette (the viewer's Clean choice); the caller renders again. */
  const setPalette = p => { palette = p || DARK_PALETTE; clean = !!palette.clean; };
  return { render, setFixture, planPt, pxScale, overlay: () => overlay, fit, dispose, lampsIn, setPalette, appearanceOf: id => apps.get(id) };
}
