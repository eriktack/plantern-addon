import { add, mul } from './vec.js';
import { facePoint, centrePoint, wallProfile, hasBody } from './walls.js';
import { resolveSide } from '../model/materials.js';
import { solidStretches, solidTop, clipConvex, quadOrder } from './solids.js';
import { solidCircle } from './circle.js';
import { wallLookPieces } from './paint.js';
import { pointInPolygon, distToOutline } from './polygon.js';
import { stairSolids, stairRails } from './stairs.js';
import { openingFittings } from './fittings.js';
import { doorOpen } from '../model/doors.js';
import { roofPieces } from './roof.js';
import { lockOf } from '../ha/door.js';
import { padlockPrisms } from './padlock.js';
import { roomCeiling } from '../model/rooms.js';

/** Default colours; model colours (sides.*.color, solid/object color) win. */
const ROOF_COLORS = { solid: '#7a5236', translucent: '#f2f1ea', glass: '#9fd3ff' };
export const DEFAULT_COLORS = Object.freeze({
  wall: '#e6e2da', wallTop: '#9a958c', railing: '#3a3d42', glass: '#9fd3ff',
  ceiling: '#f2efe8', roof: '#7a5236', floor: '#c8b293', floorExterior: '#8f8f86', solid: '#6b4f3a', object: '#888888', stair: '#b59f7e', handrail: '#6b5442',
});

const RAIL_CAP = 50;   // mm: solid top rail of a railing
const SEEN_BELOW = 600; // mm: how far below a floor the stairs seen through its opening are drawn
const CEILING = 30;     // mm: thickness of a ceiling plate, above the ceiling line
const PAINT = 3;       // mm: the paint skin on a solid's face where a room has its own look for it

/**
 * All vertical prisms of a level in plan coordinates (mm, z relative to the level's finished floor).
 * Pure: the 3D renderer only extrudes these, so every rule about what is solid lives here.
 * Prism: { id, kind, poly, z0, z1, color, sides?: { left, right, other, n, u, tex? }, slope?, opacity? }
 *   slope (sloped walls): { top?, bottom? }, each { origin, u, L, a, b }: the height runs straight from
 *   a (at origin) to b (L mm along u); z0 / z1 are then the lowest and highest points.
 *   bar: { a, b, diameter } a round cylinder between two 3D points, ball: { center, diameter }, circle: { center, diameter } an upright round solid
 *   (round handrails, round pillars): the renderer draws those, `poly` and z0 / z1 are their outline in plan and their extent.
 *   kind: floor | ceiling | roof | wall | railing | rail | glass | frame | leaf | sill | handrail | post | solid | paint | object
 *   frame, leaf, sill, glass: what fills an opening (geometry/fittings.js)
 *   padlock: a door's lock from Home Assistant, on each face of its wall (geometry/padlock.js; body prism and `bar` shackle)
 *   paint: a thin skin on the stretch of a solid's face along a room painted for that room (solids[].sides)
 *   sides: colours of the wall's left / right faces (and top and ends), n = its left normal, u = its
 *   direction; tex = { left?, right? } { texture, uvScale } when that side's material has an image.
 * `materials` = the model's materials table (sides may name one instead of a colour).
 * `options.ceilings`: draw a ceiling plate over every indoor room (default: only over rooms with their own lower ceiling, translucent,
 * so the lamps under them still show from above; decision 127). A room with its own roof (a sauna, a greenhouse) has no plate
 * from this: its roof closes it (decision 318).
 * `options.roofs`: false leaves out the rooms' roofs (a floor's own view; the Yard view shows them, decision 318).
 * `options.drawnLevels`: ids of levels drawn in the same place in this build (a stack, not exploded): the steps of their stairs seen
 * through this floor's openings are left out, as those levels draw them (ticket #13).
 */
/** A surface material ({ material: id }) as a prism's look: its colour, and its texture laid out along `along` (plan direction). */
function surface(id, materials, along, fallback) {
  const m = id ? resolveSide({ material: id }, materials) : null;
  if (!m) return { color: fallback };
  return { color: m.color || fallback, ...(m.texture ? { tex: { texture: m.texture, uvScale: m.uvScale, along } } : {}) };
}
const longest = poly => { let best = [1, 0], bl = -1; poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l > bl) { bl = l; best = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; } }); return best; };
// a convex polygon minus a convex region: the convex pieces of what is left
function minusConvex(A, R) {
  const area = P => Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const ccw = R.reduce((s, p, i) => { const q = R[(i + 1) % R.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0, sg = ccw ? 1 : -1;
  const out = []; let rest = A;
  R.forEach((p, i) => {
    if (rest.length < 3) return;
    const q = R[(i + 1) % R.length], d = [q[0] - p[0], q[1] - p[1]], side = x => sg * (d[0] * (x[1] - p[1]) - d[1] * (x[0] - p[0]));
    const outside = clipConvex(rest, x => -side(x));
    if (outside.length >= 3 && area(outside) > 1) out.push(outside);
    rest = clipConvex(rest, side);
  });
  return out;
}
const centroid = P => [P.reduce((s, p) => s + p[0], 0) / P.length, P.reduce((s, p) => s + p[1], 0) / P.length];
const planeAt = pc => pc.slope?.top ? (x => { const t = pc.slope.top; return t.a + (t.b - t.a) * ((x[0] - t.origin[0]) * t.u[0] + (x[1] - t.origin[1]) * t.u[1]) / t.L; }) : (() => pc.z1);
const convex = poly => { let sign = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length]; const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); if (Math.abs(z) < 1e-6) continue; if (sign && Math.sign(z) !== sign) return false; sign = Math.sign(z); } return true; };
// two convex polygons share some area (not just an edge): A clipped by every edge of B keeps more than a sliver
const overlaps = (A, B) => {
  const ccw = B.reduce((s, p, i) => { const q = B[(i + 1) % B.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0;
  let C = A;
  B.forEach((p, i) => { if (C.length < 3) return; const q = B[(i + 1) % B.length], d = [q[0] - p[0], q[1] - p[1]];
    C = clipConvex(C, x => (ccw ? 1 : -1) * (d[0] * (x[1] - p[1]) - d[1] * (x[0] - p[0]))); });
  return C.length >= 3 && Math.abs(C.reduce((s, p, i) => { const q = C[(i + 1) % C.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2 > 1000;
};

// ---- a roof over the level caps it (decision 321) ----------------------------------------------------------------
const polyArea = P => Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
/** A convex polygon cut to a convex region (every edge of R as a half-plane). */
function clipToConvex(A, R) {
  const ccw = R.reduce((s, p, i) => { const q = R[(i + 1) % R.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0;
  let C = A;
  R.forEach((p, i) => { if (C.length < 3) return; const q = R[(i + 1) % R.length], d = [q[0] - p[0], q[1] - p[1]];
    C = clipConvex(C, x => (ccw ? 1 : -1) * (d[0] * (x[1] - p[1]) - d[1] * (x[0] - p[0]))); });
  return C.length >= 3 && polyArea(C) > 1 ? C : [];
}
/** A roof piece's underside as a plane: height = c + g·x (mm above the level's floor). */
function undersideOf(p) {
  const t = p.slope?.bottom;
  if (!t) return { c: p.z0, g: [0, 0] };
  const k = (t.b - t.a) / t.L, g = [t.u[0] * k, t.u[1] * k];
  return { c: t.a - (g[0] * t.origin[0] + g[1] * t.origin[1]), g };
}
/**
 * The level under its roofs (decision 321): a wall that reaches the ceiling, where a roof is over it, reaches the roof's underside
 * instead, plane by plane: up to it (an outer wall: the gap between the top floor's ceiling and the roof is wall, as in a real house)
 * and down to it (a wall under a low roof: a room under the eaves, a sauna, a greenhouse). Across a wall's thickness the lower
 * side counts, so nothing shows through the roof. A ceiling plate is kept only where the roof is above it. Only when the roofs are
 * drawn; a floor's own view has none, and its walls stay at the ceiling.
 */
function capToRoofs(out, roofs, level) {
  if (!roofs.length) return out.slice();
  const ceiling = level.ceilingHeight ?? 2400;
  const pieces = roofs.flatMap(({ p, polys }) => polys.map(poly => ({ poly, h: undersideOf(p) })));
  const wallOf = new Map((level.walls || []).map(w => [w.id, w]));
  for (const o of level.openings || []) if (wallOf.has(o.wall)) wallOf.set(o.id, wallOf.get(o.wall));
  const indoorPolys = (level.rooms || []).filter(r => !r.exterior && r.polygon?.length >= 3).map(r => r.polygon);
  // an outer wall (a house's): beside it, on one side, is no indoor room; walls between rooms stay at the ceiling under a high roof
  const outer = (poly, n, w) => {
    const c = poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]), d = (w?.thickness || 0) / 2 + 100;
    return [1, -1].some(k => !indoorPolys.some(R => pointInPolygon([c[0] + n[0] * d * k, c[1] + n[1] * d * k], R)));
  };
  // reaches the ceiling: a flat top there, or a "sloped" one that is level at the ceiling at both ends
  const atCeiling = pr => (pr.slope?.top ? Math.abs(pr.slope.top.a - ceiling) < 1 && Math.abs(pr.slope.top.b - ceiling) < 1 : Math.abs(pr.z1 - ceiling) < 1);
  const res = [];
  for (const pr of out) {
    if (pr.kind === 'ceiling') {
      const parts = pieces.map(q => ({ q, A: clipToConvex(pr.poly, q.poly) })).filter(x => x.A.length);
      if (!parts.length) { res.push(pr); continue; }
      if (parts.reduce((s, x) => s + polyArea(x.A), 0) < polyArea(pr.poly) - 1) { res.push(pr); continue; }   // only partly under the roof: left as it is
      for (const { q, A } of parts) {
        const keep = clipConvex(A, x => q.h.c + q.h.g[0] * x[0] + q.h.g[1] * x[1] - pr.z1);
        if (keep.length >= 3 && polyArea(keep) > 1) res.push({ ...pr, poly: keep });
      }
      continue;
    }
    if (pr.kind !== 'wall' || !atCeiling(pr) || !convex(pr.poly)) { res.push(pr); continue; }
    const w = wallOf.get(pr.id);
    const u = pr.sides?.u ?? (w ? (d => { const L = Math.hypot(...d) || 1; return [d[0] / L, d[1] / L]; })([w.b[0] - w.a[0], w.b[1] - w.a[1]]) : [1, 0]);
    const n = [-u[1], u[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1], raise = outer(pr.poly, n, w);
    let rest = [pr.poly];
    for (const q of pieces) {
      const next = [];
      for (const A of rest) {
        const C = clipToConvex(A, q.poly);
        if (!C.length) { next.push(A); continue; }
        next.push(...minusConvex(A, q.poly));
        // the underside along the wall, on its lower side across the thickness
        const k = dot(q.h.g, u), m = dot(q.h.g, n), ss = C.map(v => dot(v, u)), ts = C.map(v => dot(v, n));
        const t = m >= 0 ? Math.min(...ts) : Math.max(...ts), s0 = Math.min(...ss), s1 = Math.max(...ss);
        const hAt = s => q.h.c + k * s + m * t;
        // split where the underside crosses the ceiling (an inner wall keeps the ceiling where the roof is higher) and its foot
        const cuts = [ceiling, pr.z0].map(z => (Math.abs(k) > 1e-9 ? (z - q.h.c - m * t) / k : null)).filter(s => s !== null && s > s0 + 0.5 && s < s1 - 0.5).sort((x, y) => x - y);
        const bounds = [s0, ...cuts, s1];
        for (let i = 0; i + 1 < bounds.length; i++) {
          const a = bounds[i], b = bounds[i + 1], part = clipConvex(clipConvex(C, x => dot(x, u) - a + 1e-6), x => b + 1e-6 - dot(x, u));
          if (part.length < 3 || polyArea(part) <= 1) continue;
          const ha = hAt(a), hb = hAt(b), mid = (ha + hb) / 2;
          if (mid <= pr.z0 + 1) continue;                                       // all of it above the roof: none
          if (!raise && mid >= ceiling) { res.push({ ...pr, poly: part }); continue; }
          res.push({ ...pr, poly: part, z1: Math.max(ha, hb), slope: { ...(pr.slope || {}), top: { origin: [u[0] * a, u[1] * a], u, L: Math.max(b - a, 1e-6), a: ha, b: hb } } });
        }
      }
      rest = next;
    }
    for (const A of rest) res.push({ ...pr, poly: A });
  }
  return res;
}

export function levelPrisms(level, geo, materials = {}, options = {}) {
  const out = [], P = p => out.push(p);
  const ft = level.floorThickness ?? 0;

  // floors: a room with floor "none" is open to the level below (no slab); floorOffset raises its floor (a step);
  // the openings stairs from below make in the floor are cut out of the room they lie in
  for (const r of level.rooms || []) {
    if (r.floor === 'none') continue;
    const holes = (geo.holes || []).filter(h => pointInPolygon([h.poly.reduce((s, p) => s + p[0], 0) / h.poly.length, h.poly.reduce((s, p) => s + p[1], 0) / h.poly.length], r.polygon)).map(h => h.poly);
    // a step within the level fills down to the level's slab; a floor well above or below it (an outbuilding or a deck up or
    // down the slope) is a slab of its own thickness, not a block reaching down to the house's floor
    const z1 = r.floorOffset ?? 0, slab = r.exterior ? Math.min(ft, 150) : ft, step = Math.abs(z1) <= slab;
    const look = surface(r.floorMaterial, materials, longest(r.polygon), r.floorColor || (r.exterior ? DEFAULT_COLORS.floorExterior : DEFAULT_COLORS.floor));
    // a hole that reaches the room's edge (a stair opening against a wall) is cut out of the outline, the floor in pieces round it:
    // as an inner ring touching the outline its edge face lay in the plane of the wall's face, which runs down through the
    // slab, both facing into the hole, and the two flickered (ticket #13). A hole wholly inside the room stays a ring.
    const inner = holes.filter(h => h.every(p => pointInPolygon(p, r.polygon) && distToOutline(p, r.polygon) > 1));
    let pieces = [r.polygon];
    for (const h of holes) if (!inner.includes(h) && convex(h)) pieces = pieces.flatMap(A => minusConvex(A, h));
    const rings = holes.filter(h => inner.includes(h) || !convex(h));
    const z0 = step ? Math.min(-slab, z1 - slab) : z1 - slab;
    for (const poly of pieces) {
      const own = rings.filter(h => pointInPolygon(h[0], poly) || pointInPolygon(centroid(h), poly));
      P({ id: r.id, kind: 'floor', poly, z0, z1, ...look, ...(own.length ? { holes: own } : {}) });
    }
  }

  // ceilings: a room with its own lower ceiling always has its plate (translucent, so it can be seen through from above); with
  // `options.ceilings` every indoor room has one, opaque (for a view from inside)
  for (const r of level.rooms || []) {
    if (r.exterior || !(r.polygon?.length >= 3)) continue;
    const lowered = Number.isFinite(r.ceilingHeight) && r.ceilingHeight < (level.ceilingHeight ?? 2400) - 1;
    if (!lowered && !options.ceilings) continue;
    if (!lowered && r.roof) continue;                               // its roof is its top: the house's ceiling height means nothing there
    const top = roomCeiling(level, r);
    P({ id: r.id, kind: 'ceiling', poly: r.polygon, z0: top, z1: top + CEILING, color: r.ceilingColor || DEFAULT_COLORS.ceiling, ...(options.ceilings ? {} : { opacity: 0.45 }) });
  }

  // roofs over rooms (an outdoor room, a small building; docs/archive/2026-12-07-yard-plan.md Y9): sloped slabs, see-through unless every ceiling is drawn
  // the cover: a solid roof is opaque in a view from inside; white plastic lets some light through; glass is clear
  // where two rooms' roofs meet (a cross gable: a porch roof running into the main roof), each keeps only where it is the upper
  // surface: their pieces are planes, so that is a straight line (the valley) and each convex piece is cut along it
  const roofs = [];
  if (options.roofs !== false) for (const r of level.rooms || []) for (const [k, p] of roofPieces(r).entries()) roofs.push({ r, k, p, polys: [p.poly] });
  for (const A of roofs) for (const B of roofs) {
    if (A.r === B.r || !convex(A.p.poly) || !convex(B.p.poly) || !overlaps(A.p.poly, B.p.poly)) continue;
    const ha = planeAt(A.p), hb = planeAt(B.p);
    const under = clipConvex(B.p.poly, x => hb(x) - ha(x) - 1e-6);       // where B is above A, within B
    if (under.length >= 3) A.polys = A.polys.flatMap(P => minusConvex(P, under));
  }
  for (const { r, k, p, polys } of roofs) for (const poly of polys) {
    const cover = r.roof.cover ?? 'solid', opacity = cover === 'glass' ? 0.25 : cover === 'translucent' ? (options.ceilings ? 0.8 : 0.55) : options.ceilings ? null : 0.55;
    P({ id: r.id, kind: 'roof', part: k, cover, poly, z0: p.z0, z1: p.z1, ...(p.slope ? { slope: p.slope } : {}), color: r.roof.color || ROOF_COLORS[cover], ...(opacity == null ? {} : { opacity }) });
  }

  // stairs starting here: one block per step from the floor up to its surface (open undersides: a thin tread)
  for (const s of geo.stairs || []) {
    if (!s.layout) continue;
    for (const b of stairSolids(s.layout, s.stairs)) P({ id: s.id, kind: 'stair', ...b, color: DEFAULT_COLORS.stair });
    // its handrail and posts (decision 125)
    for (const { rail, post, ...b } of stairRails(s.layout, s.stairs)) P({ id: s.id, kind: post ? 'post' : 'handrail', ...b, color: DEFAULT_COLORS.handrail });
  }
  // stairs arriving from below: the steps seen through the opening in this floor, from their own floor up (below this level's floor)
  const seen = new Set();
  for (const h of geo.holes || []) {
    if (seen.has(h.id) || !h.layout) continue;
    if (options.drawnLevels?.has(h.from)) continue;                   // the level the stair starts on is drawn too, in its place: it shows them
    seen.add(h.id);
    // only a bit of them: down to SEEN_BELOW under the slab, the rest is in the dark below
    const lowest = -ft - SEEN_BELOW;
    for (const b of stairSolids(h.layout, h.stairs, { steps: h.blocks, dz: -h.drop })) {
      if (b.z1 <= lowest) continue;
      const cut = b.z0 < lowest;
      P({ id: h.id, kind: 'stair', ...b, ...(cut ? { z0: lowest, slope: b.slope?.top ? { top: b.slope.top } : undefined } : {}), color: DEFAULT_COLORS.stair });
    }
  }

  for (const w of level.walls || []) {
    if (!hasBody(w)) continue;
    const f = geo.frames.get(w.id), prof = wallProfile(w, level), { base, top } = prof;
    const T = resolveSide(w.sides?.top, materials);
    // the colours (and textures) of the two faces; a side left on default gets the default colour, not the other side's
    const sidesFor = (lSpec, rSpec) => {
      const L = resolveSide(lSpec, materials), R = resolveSide(rSpec, materials), tex = {};
      if (L?.texture) tex.left = { texture: L.texture, uvScale: L.uvScale };
      if (R?.texture) tex.right = { texture: R.texture, uvScale: R.uvScale };
      return { left: L?.color || DEFAULT_COLORS.wall, right: R?.color || DEFAULT_COLORS.wall, other: T?.color || DEFAULT_COLORS.wallTop, n: f.n, u: f.u, ...(tex.left || tex.right ? { tex } : {}) };
    };
    const left = resolveSide(w.sides?.left, materials)?.color, right = resolveSide(w.sides?.right, materials)?.color;
    // a wall painted per room (roomSides) is split where its look changes; each part has its own faces
    const looks = polys => wallLookPieces(w, f, polys, level.rooms).map(lp => ({ poly: lp.poly, sides: sidesFor(lp.left, lp.right) }));
    // a sloped wall: its top (and bottom) run straight from the a end to the b end, or level for a stretch at
    // either end first (flatA / flatB). Pieces are split where a slope starts or ends, so each part's top and
    // bottom are one straight line: { origin, u, L, a, b } (shift lowers it, for a railing's cap)
    const { bottom: eb, top: et } = prof.ends;
    const lineOf = (which, s, shift = 0) => { const g = prof.segment(which, s), s0 = Math.max(g.s0, -1e5), s1 = Math.min(g.s1, f.L + 1e5); return { origin: add(w.a, mul(f.u, s0)), u: f.u, L: (s1 - s0) || 1, a: g.h0 - shift, b: g.h1 - shift }; };
    const slopeParts = polys => !prof.sloped ? polys.map(poly => ({ poly })) : polys.flatMap(poly => {
      const loc = p => [(p[0] - w.a[0]) * f.u[0] + (p[1] - w.a[1]) * f.u[1], (p[0] - w.a[0]) * f.n[0] + (p[1] - w.a[1]) * f.n[1]];
      const world = ([s, t]) => [w.a[0] + f.u[0] * s + f.n[0] * t, w.a[1] + f.u[1] * s + f.n[1] * t];
      let parts = [poly.map(loc)];
      // also at the wall's own ends: a mitred corner reaching past an end stays level at that end's height
      // (otherwise the slope would run on into the corner and the two walls' tops would not meet)
      for (const c of [0, f.L, ...prof.breaks]) parts = parts.flatMap(P => [clipConvex(P, p => c - p[0]), clipConvex(P, p => p[0] - c)]).filter(P => P.length >= 3 && Math.max(...P.map(p => p[0])) - Math.min(...P.map(p => p[0])) > 0.5);
      return parts.map(P => ({ poly: quadOrder(P).map(world), s: (Math.min(...P.map(p => p[0])) + Math.max(...P.map(p => p[0]))) / 2 }));
    });

    if (w.kind === 'railing') {
      const color = left || right || DEFAULT_COLORS.railing, capLine = { a: et.a - RAIL_CAP, b: et.b - RAIL_CAP };
      for (const poly of geo.pieces.get(w.id)) {
        if (!prof.sloped) {
          P({ id: w.id, kind: 'railing', poly, z0: base, z1: Math.max(base, top - RAIL_CAP), color, opacity: 0.35 });
          P({ id: w.id, kind: 'rail', poly, z0: Math.max(base, top - RAIL_CAP), z1: top, color });
        } else for (const sp of slopeParts([poly])) {
          // a railing along a stair: body and rail follow the slope
          P({ id: w.id, kind: 'railing', poly: sp.poly, z0: base, z1: top - RAIL_CAP, color, opacity: 0.35, slope: { bottom: lineOf('bottom', sp.s), top: lineOf('top', sp.s, RAIL_CAP) } });
          P({ id: w.id, kind: 'rail', poly: sp.poly, z0: Math.min(capLine.a, capLine.b), z1: top, color, slope: { bottom: lineOf('top', sp.s, RAIL_CAP), top: lineOf('top', sp.s) } });
        }
      }
      continue;
    }

    // A full wall standing on the floor continues down through the slab (closes the slab edge).
    const onFloor = eb.a === 0 && eb.b === 0;
    const z0 = onFloor ? -ft : base;
    const wallSlope = s => ({ top: lineOf('top', s), ...(onFloor ? {} : { bottom: lineOf('bottom', s) }) });
    for (const lp of looks(geo.pieces.get(w.id))) for (const sp of slopeParts([lp.poly])) P({ id: w.id, kind: 'wall', poly: sp.poly, z0, z1: top, color: lp.sides.right, sides: lp.sides, ...(prof.sloped ? { slope: wallSlope(sp.s) } : {}) });

    // Parts of the wall below the sill and above the head of each opening.
    for (const o of (level.openings || []).filter(o => o.wall === w.id)) {
      const s0 = o.offset, s1 = o.offset + o.width;
      const quad = [facePoint(w, f, 'left', s0), facePoint(w, f, 'left', s1), facePoint(w, f, 'right', s1), facePoint(w, f, 'right', s0)];
      const lowAt = Math.max(prof.at(s0).base, prof.at(s1).base), highAt = Math.min(prof.at(s0).top, prof.at(s1).top);
      const sill = Math.max(o.sill ?? 0, lowAt), head = Math.min(o.head ?? highAt, highAt);
      // below the opening, down to where the wall itself starts (through the slab for a wall on the floor):
      // a doorway at floor level gets a threshold whose top is the floor, so the floor runs through it
      if (sill > lowAt) for (const lp of looks([quad])) for (const sp of slopeParts([lp.poly])) P({ id: o.id, kind: 'wall', poly: sp.poly, z0, z1: sill, color: lp.sides.right, sides: lp.sides, ...(prof.sloped && !onFloor ? { slope: { bottom: lineOf('bottom', sp.s) } } : {}) });
      else if (z0 < base) P({ id: o.id, kind: 'floor', poly: quad, z0, z1: base, color: DEFAULT_COLORS.floor });
      if (head < highAt || (prof.sloped && head < top)) for (const lp of looks([quad])) for (const sp of slopeParts([lp.poly])) P({ id: o.id, kind: 'wall', poly: sp.poly, z0: head, z1: top, color: lp.sides.right, sides: lp.sides, ...(prof.sloped ? { slope: { top: lineOf('top', sp.s) } } : {}) });
      // what fills the opening: a window's frame, sash, glass and sill board; a door's casing and closed leaf (geometry/fittings.js)
      for (const fit of openingFittings(w, f, { ...o, sill, head }, { open: doorOpen(o, options.doorStates) })) P(fit);
      // a door's lock from Home Assistant: a padlock on both faces (geometry/padlock.js)
      const lock = o.type === 'door' ? lockOf(options.doorStates, o) : undefined;
      if (lock !== undefined) padlockPrisms(w, f, { ...o, sill, head }, lock).forEach(P);
    }
  }

  // a floor's own view (no roofs) ends at its ceiling: what rises above it (a chimney through the roof) is the Yard view's (decision 321)
  const ownView = options.roofs === false, ceilingTop = level.ceilingHeight ?? 2400;
  for (const s of level.solids || []) {
    const base = s.base ?? 0;
    if (ownView && base >= ceilingTop - 1) continue;
    const z1 = ownView ? Math.min(solidTop(s, level), ceilingTop) : solidTop(s, level);   // a beam without a height reaches the ceiling
    const circle = solidCircle(s);                                   // a round pillar: a smooth cylinder in 3D
    P({ id: s.id, kind: 'solid', poly: s.polygon, z0: base, z1, ...surface(s.material, materials, [1, 0], s.color || DEFAULT_COLORS.solid), ...(circle ? { circle } : {}) });
    // painted per room: a skin a few mm thick in front of each stretch of face along that room
    if (s.sides) for (const st of solidStretches(s, level.rooms)) {
      const look = resolveSide(s.sides[st.room], materials);
      if (!look?.color && !look?.texture) continue;
      const L = Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]), u = [(st.b[0] - st.a[0]) / L, (st.b[1] - st.a[1]) / L], d = mul(st.out, PAINT);
      const c = look.color || s.color || DEFAULT_COLORS.solid;
      P({ id: s.id, kind: 'paint', poly: [st.a, st.b, add(st.b, d), add(st.a, d)], z0: base, z1, color: c,
          sides: { left: c, right: c, other: c, n: st.out, u, ...(look.texture ? { tex: { left: { texture: look.texture, uvScale: look.uvScale } } } : {}) } });
    }
  }
  for (const o of level.objects || []) {
    const fp = geo.objectFootprint(o);
    const z = geo.objectZ(o);
    if (fp) P({ id: o.id, kind: 'object', poly: fp, z0: z, z1: z + o.size[2], ...surface(o.material, materials, longest(fp), o.color || DEFAULT_COLORS.object) });
  }
  const capped = capToRoofs(out, roofs, level);
  out.length = 0; out.push(...capped);
  // a glass wall (a greenhouse): its body, and the parts of it above and below openings, are glass
  const glass = new Set((level.walls || []).filter(w => w.glass).map(w => w.id));
  for (const o of level.openings || []) if (glass.has(o.wall)) glass.add(o.id);
  for (const p of out) if (glass.has(p.id) && p.kind === 'wall') { p.kind = 'glass'; p.color = DEFAULT_COLORS.glass; p.opacity = 0.25; delete p.sides; }
  return out;
}
