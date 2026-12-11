// What fills an opening in 3D (decision 124): a window's frame, sash bars, glass and sill board; a door's casing and closed
// leaf (or two). Pure, in plan mm: prisms for levelPrisms(), and the unit's place across the wall for the plan symbol.
//
// Optional fields of an opening (all additive, PLANTERN.md §6.1):
//   color       the frame, sash and leaf colour "#rrggbb" (default: white for a window, wood for a door)
//   placement   where the unit sits across the wall: "left" (flush with the left face), "middle" (default), "right"
//               (left and right are relative to the wall's direction a → b, like sides.left / sides.right)
//   shift       mm, signed: moves the unit from that place toward the left face (+) or the right face (−)
//   sillDepth   (windows) how far the sill board reaches out beyond the wall face on the side the window opens into
//   sillColor   its colour (default a light stone grey)
//   glazing     glazing bars (spröjs): { cols, rows, bar? } panes across and up each sash (a window) or the door's glass,
//               bar mm wide (default 25); cols 2, rows 1 is one upright bar down the middle
//   doorGlass   (doors) a window in the leaf: { height: "half" | "full", frame?, edge? }: half = glass in the top half, the
//               bottom half solid; full = a glass door. `edge` mm of leaf round the window (default 100), `frame` mm of frame
//               round the glass inside it (default 40)
// `thickness` is the depth of the unit itself (default 70 for a window, 40 for a door; never more than the wall).

import { add, mul } from './vec.js';
import { isHingedDoor } from '../model/doors.js';

export const DOOR_CASING = 40;   // mm: a door's frame (jambs and head); the plan symbol draws the same jambs
export const FITTING_DEFAULTS = Object.freeze({ window: { color: '#f2f0ea', depth: 70 }, door: { color: '#a9855f', depth: 40 }, sill: { color: '#d8d4cc' } });
export const PLACEMENTS = ['left', 'middle', 'right'];
const FRAME = 55;       // mm: width of a window frame's bars
const MULLION = 45;     // mm: the bar between two sashes
const CASING = DOOR_CASING;
const SILL_BOARD = 30;  // mm: thickness of the sill board
const SILL_OVER = 20;   // mm: how far it reaches past each side of the opening
// a door's leaf is drawn see-through for now (not a closed wall in 3D, so the room behind it stays visible): its frame shows that it is a door
// The leaf's outline (view.js) shows whether it is open: `open` tells which (issue #29). Still see-through, so it does not hide the room.
const LEAF = { opacity: 0.35, open: false };
const LEAF_OPEN = { opacity: 0.35, open: true };
const GAP = 25;         // mm: a sliding door's leaf in front of the face
export const GLAZING_DEFAULTS = Object.freeze({ bar: 25 });
export const DOOR_GLASS_DEFAULTS = Object.freeze({ frame: 40, edge: 100 });
const GLASS = { color: '#9fd3ff', opacity: 0.25 };

/**
 * The glazing bars over a pane from a to b (along) and z0 to z1 (up): [{ a, b, z0, z1 }], cols − 1 upright bars and rows − 1
 * across, evenly spaced and each `bar` mm wide, centred on the lines between the panes. None for one pane or no glazing.
 */
export function glazingBars(a, b, z0, z1, g) {
  if (!g) return [];
  const cols = Math.max(1, Math.floor(g.cols ?? 1)), rows = Math.max(1, Math.floor(g.rows ?? 1)), w = (g.bar ?? GLAZING_DEFAULTS.bar) / 2, out = [];
  for (let i = 1; i < cols; i++) { const x = a + (b - a) * i / cols; out.push({ a: x - w, b: x + w, z0, z1 }); }
  for (let j = 1; j < rows; j++) { const z = z0 + (z1 - z0) * j / rows; out.push({ a, b, z0: z - w, z1: z + w }); }
  return out;
}

/**
 * A door leaf W mm wide from z0 to z1, with a window in it (doorGlass), in the leaf's own x (0 to W across it):
 * { solid: [[x0, x1, za, zb]], frame: [...], glass: [x0, x1, za, zb] | null }. Without doorGlass (or no room for glass) the
 * whole leaf is solid. Half: the glass's frame from the leaf's middle height to `edge` below its top; full: `edge` all round.
 */
export function doorGlassParts(W, z0, z1, dg) {
  const whole = { solid: [[0, W, z0, z1]], frame: [], glass: null };
  if (!dg || (dg.height !== 'half' && dg.height !== 'full')) return whole;
  const e = dg.edge ?? DOOR_GLASS_DEFAULTS.edge, f = dg.frame ?? DOOR_GLASS_DEFAULTS.frame;
  const x0 = e, x1 = W - e, wb = dg.height === 'half' ? (z0 + z1) / 2 : z0 + e, wt = z1 - e;   // the window, frame included
  if (x1 - x0 <= 2 * f || wt - wb <= 2 * f) return whole;
  return {
    solid: [[0, W, z0, wb], [0, x0, wb, wt], [x1, W, wb, wt], [0, W, wt, z1]],
    frame: [[x0, x1, wb, wb + f], [x0, x1, wt - f, wt], [x0, x0 + f, wb + f, wt - f], [x1 - f, x1, wb + f, wt - f]],
    glass: [x0 + f, x1 - f, wb + f, wt - f],
  };
}

/** { t0, t1, depth }: the unit's extent across the wall (offsets along the wall's left normal from its reference line). */
export function unitSpan(w, f, o) {
  const depth = Math.min(o.thickness ?? FITTING_DEFAULTS[o.type]?.depth ?? 60, w.thickness || 1e9);
  const left = f.offL, right = -f.offR, mid = (left + right) / 2;
  const [t0, t1] = o.placement === 'left' ? [left - depth, left] : o.placement === 'right' ? [right, right + depth] : [mid - depth / 2, mid + depth / 2];
  // the shift (decision 253) moves it along the wall's normal; none leaves the numbers exactly as they were
  return o.shift ? { t0: t0 + o.shift, t1: t1 + o.shift, depth } : { t0, t1, depth };
}

/**
 * Prisms of an opening's fittings: [{ id, kind: 'frame' | 'leaf' | 'glass' | 'sill', poly, z0, z1, color, opacity? }].
 * `open` (a hinged door only): the leaf swung open at 90° instead of closed. Default closed.
 */
export function openingFittings(w, f, o, { open = false } = {}) {
  if (o.type === 'passage' || !(o.head > o.sill)) return [];
  const out = [], at = (s, t) => add(add(w.a, mul(f.u, s)), mul(f.n, t));
  const quad = (s0, s1, t0, t1) => [at(s0, t0), at(s1, t0), at(s1, t1), at(s0, t1)];
  const bar = (kind, s0, s1, t0, t1, z0, z1, color, extra = {}) => { if (s1 > s0 && z1 > z0 && t1 > t0) out.push({ id: o.id, kind, poly: quad(s0, s1, t0, t1), z0, z1, color, ...extra }); };
  const s0 = o.offset, s1 = o.offset + o.width, sill = o.sill, head = o.head, u = unitSpan(w, f, o);
  const color = o.color || FITTING_DEFAULTS[o.type].color;

  if (o.type === 'window') {
    bar('frame', s0, s1, u.t0, u.t1, sill, sill + FRAME, color);                         // bottom
    bar('frame', s0, s1, u.t0, u.t1, head - FRAME, head, color);                         // top
    bar('frame', s0, s0 + FRAME, u.t0, u.t1, sill + FRAME, head - FRAME, color);         // sides
    bar('frame', s1 - FRAME, s1, u.t0, u.t1, sill + FRAME, head - FRAME, color);
    const inner = [s0 + FRAME, s1 - FRAME], two = o.leaves === 2 || o.opens === 'sliding', tc = (u.t0 + u.t1) / 2;
    if (two) bar('frame', (s0 + s1) / 2 - MULLION / 2, (s0 + s1) / 2 + MULLION / 2, u.t0, u.t1, sill + FRAME, head - FRAME, color);   // where the two sashes meet
    // a sash: a slimmer ring just inside the frame, for a window that opens
    if (o.opens && o.opens !== 'fixed' && o.width > 4 * FRAME && head - sill > 4 * FRAME) {
      const k = 35, st0 = tc - u.depth * 0.3, st1 = tc + u.depth * 0.3, a = inner[0], b = inner[1], z0 = sill + FRAME, z1 = head - FRAME;
      bar('frame', a, b, st0, st1, z0, z0 + k, color); bar('frame', a, b, st0, st1, z1 - k, z1, color);
      bar('frame', a, a + k, st0, st1, z0 + k, z1 - k, color); bar('frame', b - k, b, st0, st1, z0 + k, z1 - k, color);
    }
    bar('glass', inner[0], inner[1], tc - 4, tc + 4, sill + FRAME, head - FRAME, GLASS.color, { opacity: GLASS.opacity });
    if (o.glazing) {                                                                     // glazing bars: a grid in each sash's glass
      const sashK = o.opens && o.opens !== 'fixed' && o.width > 4 * FRAME && head - sill > 4 * FRAME ? 35 : 0, mid = (s0 + s1) / 2;
      const panes = two ? [[inner[0], mid - MULLION / 2], [mid + MULLION / 2, inner[1]]] : [inner];
      const bt0 = tc - u.depth * 0.22, bt1 = tc + u.depth * 0.22;
      for (const [pa, pb] of panes) for (const g of glazingBars(pa + sashK, pb - sashK, sill + FRAME + sashK, head - FRAME - sashK, o.glazing)) bar('frame', g.a, g.b, bt0, bt1, g.z0, g.z1, color);
    }
    if (o.sillDepth > 0) {                                                               // the sill board, on the side the window opens into
      const faceT = o.swing === 'left' ? f.offL : -f.offR, inside = o.swing === 'left';
      bar('sill', s0 - SILL_OVER, s1 + SILL_OVER, inside ? u.t0 : Math.min(faceT - o.sillDepth, u.t0), inside ? Math.max(faceT + o.sillDepth, u.t1) : u.t1, sill - 5, sill - 5 + SILL_BOARD, o.sillColor || FITTING_DEFAULTS.sill.color);
    }
    return out;
  }

  // a door: its casing, and the leaf (two, meeting in the middle) closed; a sliding one runs just in front of the face it slides on
  bar('frame', s0, s0 + CASING, u.t0, u.t1, sill, head, color);
  bar('frame', s1 - CASING, s1, u.t0, u.t1, sill, head, color);
  bar('frame', s0 + CASING, s1 - CASING, u.t0, u.t1, head - CASING, head, color);
  const a = s0 + CASING, b = s1 - CASING, top = head - CASING;
  // one leaf W mm wide, as parts in its own x (0 at `from`, along `dir` = +1 / −1) mapped by place(x0, x1) → [s0, s1, t0, t1]:
  // solid leaf, the glass's frame, the glass and its bars (doorGlass, glazing); a leaf with no window is one solid part
  const leafParts = (W, place, look) => {
    const p = doorGlassParts(W, sill, top, o.doorGlass);
    if (!p.glass) { const [sa, sb, ta, tb] = place(0, W, 1); bar('leaf', sa, sb, ta, tb, sill, top, color, look); return; }
    // with a window the leaf is in pieces round it: they draw no outline of their own, one unseen box over the whole leaf does
    // (the open / closed outline, issue #29)
    for (const [x0, x1, za, zb] of p.solid) { const [sa, sb, ta, tb] = place(x0, x1, 1); bar('leaf', sa, sb, ta, tb, za, zb, color, { ...look, edges: false }); }
    { const [sa, sb, ta, tb] = place(0, W, 1); bar('leaf', sa, sb, ta, tb, sill, top, color, { ...look, opacity: 0 }); }
    for (const [x0, x1, za, zb] of p.frame) { const [sa, sb, ta, tb] = place(x0, x1, 1); bar('frame', sa, sb, ta, tb, za, zb, color); }
    if (p.glass) {
      const [gx0, gx1, gz0, gz1] = p.glass, [sa, sb, ta, tb] = place(gx0, gx1, 0.2);
      bar('glass', sa, sb, ta, tb, gz0, gz1, GLASS.color, { opacity: GLASS.opacity });
      for (const g of glazingBars(gx0, gx1, gz0, gz1, o.glazing)) { const [ba, bb, bta, btb] = place(g.a, g.b, 0.5); bar('frame', ba, bb, bta, btb, g.z0, g.z1, color); }
    }
  };
  if (open && isHingedDoor(o)) {
    // an open hinged door: each leaf swung out at 90° from its hinge, into the side it swings to (doorOpen() in model/doors.js),
    // hinged at its frame's face on that side, where the door sits across the wall (decision 320; it was the wall's face)
    const toLeft = o.swing === 'left', face = toLeft ? u.t1 : u.t0, dir = toLeft ? 1 : -1;
    const swung = (hinge, near, width) => {
      const s = near ? [hinge, hinge + u.depth] : [hinge - u.depth, hinge], mid = (s[0] + s[1]) / 2;
      // across the swung leaf (x from the hinge's face out), its thickness along the wall; k < 1 a thinner part in its middle
      leafParts(width, (x0, x1, k) => { const t = [face + dir * x0, face + dir * x1].sort((p, q) => p - q), h = (s[1] - s[0]) * k / 2; return [mid - h, mid + h, t[0], t[1]]; }, LEAF_OPEN);
    };
    if (o.leaves === 2) { const half = (b - a) / 2 - 2; swung(a, true, half); swung(b, false, half); }
    else if (o.hinge === 'far') swung(b, false, b - a);
    else swung(a, true, b - a);
    return out;
  }
  let l0 = u.t0, l1 = u.t1;
  if (o.opens === 'sliding') {
    const toLeft = o.swing === 'left', face = toLeft ? f.offL : -f.offR;
    [l0, l1] = toLeft ? [face + GAP, face + GAP + u.depth] : [face - GAP - u.depth, face - GAP];
  }
  const lm = (l0 + l1) / 2, shut = from => (x0, x1, k) => { const h = (l1 - l0) * k / 2; return [from + x0, from + x1, lm - h, lm + h]; };
  if (o.leaves === 2) { const m = (a + b) / 2; leafParts(m - 2 - a, shut(a), LEAF); leafParts(b - m - 2, shut(m + 2), LEAF); }
  else leafParts(b - a, shut(a), LEAF);
  return out;
}
