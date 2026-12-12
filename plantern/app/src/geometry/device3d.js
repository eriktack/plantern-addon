// The devices in 3D (docs/plans/devices.md DV19, decision 333). Pure: a level, its geometry and what the plan's drawDevices()
// is given (ha/device-live.js devicesDrawn()), out come plan-mm shapes the 3D view turns into meshes:
//   - a marker per shown device at its height, with its layer, an alarm, a speaker playing, offline;
//   - a camera's view as a volume: the plan's cone (cut by walls, as in 2D) swept between the upper and lower edges of its
//     picture, tilted down by `tilt`, held between the floor and the ceiling;
//   - a Bluetooth proxy's reach as a flat area 1 m up; the Wi-Fi estimate as a grid of steps 1 m up (where it is worked out).
// The same layers and steps as the plan: a device shows when its layer is on, or when it must (an alarm, a camera offline).

import { cameraCone, reachArea, wifiGrid, wifiStep } from './coverage.js';
import { layerOf } from '../model/device-layers.js';
import { DEVICE_DEFAULTS } from '../model/devices.js';
import { headingFromBearing } from '../model/orientation.js';

const RAD = Math.PI / 180;
/** The picture's height over its width: a camera's angle of view is across; up and down it sees this much of it (16:9). */
export const PICTURE = 9 / 16;
/** Where the flat coverage (Bluetooth, Wi-Fi) is drawn, mm above the floor: about table height, where the estimate is made. */
export const COVERAGE_Z = 1000;

/** The vertical angle of view of a camera from its horizontal one, for a 16:9 picture. */
export const verticalFov = fov => 2 * Math.atan(Math.tan((fov / 2) * RAD) * PICTURE) / RAD;

/**
 * A camera's view as a closed volume: { positions: [[x, y, z]…], triangles: [[i, j, k]…] } in plan mm (z above the floor).
 * `rim`: the plan cone (cameraCone(), without its apex), `apex` [x, y], `z` the camera's height, `tilt` degrees down,
 * `fov` across; heights held between 0 and `ceiling`.
 */
export function coneVolume(apex, z, rim, { tilt = 0, fov = 90, ceiling = 2500 } = {}) {
  const vh = verticalFov(fov) / 2, clamp = v => Math.max(0, Math.min(ceiling, v));
  const positions = [[apex[0], apex[1], clamp(z)]], triangles = [];
  for (const p of rim) {
    const d = Math.hypot(p[0] - apex[0], p[1] - apex[1]);
    positions.push([p[0], p[1], clamp(z - d * Math.tan((tilt - vh) * RAD))], [p[0], p[1], clamp(z - d * Math.tan((tilt + vh) * RAD))]);
  }
  const up = i => 1 + 2 * i, lo = i => 2 + 2 * i, n = rim.length;
  for (let i = 0; i + 1 < n; i++) {
    triangles.push([0, up(i + 1), up(i)], [0, lo(i), lo(i + 1)]);                     // the top and the bottom of the view
    triangles.push([up(i), up(i + 1), lo(i + 1)], [up(i), lo(i + 1), lo(i)]);         // the far side, where the walls stop it
  }
  if (n) triangles.push([0, up(0), lo(0)], [0, lo(n - 1), up(n - 1)]);               // its two flat sides
  return { positions, triangles };
}

/**
 * What the 3D view draws of the devices of `level`: { markers, cones, areas, wifi }.
 * devices: devicesDrawn()'s object (layers, northAngle, always, alarm, playing, status, wifi); occ: occluders() of the level
 * (for a Bluetooth reach), occCamera: the same without door leaves (a camera sees over an open door); ceiling: mm.
 */
export function deviceScene(level, geo, devices, { occ = [], occCamera = occ, ceiling = 2500 } = {}) {
  const out = { markers: [], cones: [], areas: [], wifi: null };
  if (!level || !geo || !devices) return out;
  const L = devices.layers || {}, north = devices.northAngle ?? 0;
  for (const fx of level.fixtures || []) {
    const layer = layerOf(fx); if (!layer) continue;
    const step = L[layer] && L[layer] !== 'off' ? L[layer] : devices.always?.(fx) === true ? 'icons' : 'off';
    if (step === 'off') continue;
    const c = geo.fixturePos(fx); if (!c) continue;
    const z = geo.fixtureZ(fx) ?? (fx.kind === 'camera' ? DEVICE_DEFAULTS.camera.z : DEVICE_DEFAULTS.device.z);
    out.markers.push({ id: fx.id, layer, pos: [c[0], c[1], z], alarm: !!devices.alarm?.(fx), playing: devices.playing?.(fx) ?? null, offline: devices.status?.(fx) === 'offline' });
    if (step !== 'coverage') continue;
    if (fx.kind === 'camera' && Number.isFinite(fx.bearing)) {
      const fov = fx.fov ?? DEVICE_DEFAULTS.camera.fov, R = fx.range ?? DEVICE_DEFAULTS.camera.range;
      const rim = cameraCone(c, headingFromBearing(fx.bearing, north), fov, R, occCamera).slice(1);
      out.cones.push({ id: fx.id, layer, ...coneVolume(c, z, rim, { tilt: fx.tilt ?? DEVICE_DEFAULTS.camera.tilt, fov, ceiling }) });
    } else if (fx.kind === 'device' && fx.role === 'bt-proxy') {
      out.areas.push({ id: fx.id, layer, polygon: reachArea(c, fx.range ?? DEVICE_DEFAULTS.device.range, occ), z: COVERAGE_Z });
    }
  }
  if (L.wifi === 'coverage' && devices.wifi) {
    const w = devices.wifi, grid = wifiGrid({ aps: w.aps, walls: w.walls, band: w.band, bounds: w.bounds, cell: w.cell });
    const steps = new Uint8Array(grid.cols * grid.rows);
    for (let i = 0; i < steps.length; i++) steps[i] = wifiStep(grid.dbm[i], w.limits);
    out.wifi = { x0: grid.x0, y0: grid.y0, cell: grid.cell, cols: grid.cols, rows: grid.rows, steps, z: COVERAGE_Z };
  }
  return out;
}
