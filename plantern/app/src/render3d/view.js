import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { levelPrisms, DEFAULT_COLORS } from '../geometry/prisms.js';
import { MM, toThree, dirToThree, prismGeometry, cylinderGeometry, barGeometry, ballGeometry } from './coords.js';
import { groundHoles, groundMesh } from '../terrain/ground.js';
import { underlayMesh } from '../terrain/underlay-mesh.js';
import { pointInPolygon as inRoom } from '../geometry/polygon.js';
import { yardPlantSpots } from '../terrain/planting.js';
import { pointAlong, polylineLength } from '../geometry/strip.js';
import { pickShadowLamps, SHADOW_COUNT, leakOfLamp } from '../model/shadows.js';
import { lampReach } from '../geometry/leak.js';
import { lumensScale } from '../ha/appearance.js';

/** The faint ball round a lit object's light, clicked with the object (m, and its opacity off / on). */
const LIT_HALO_RADIUS = 0.16, LIT_HALO_OFF = 0.1, LIT_HALO_ON = 0.2;
const GLOW_MIN = 0.5, GLOW_MAX = 1.6;      // how bright a lamp's shining part is (emissive intensity), dimmed to full (decision 290)
import { installLampMask, setLampMasks, packMasks, decayFor, MAX_MASKS } from './lamp-mask.js';
import { DEFAULT_NIGHT_LIGHT } from '../model/night.js';
import { assetPlacement } from '../model/assets.js';
import { textureUrl, resolveSide } from '../model/materials.js';
import { isDevice } from '../model/devices.js';
import { DARK_PALETTE } from '../render2d/palette.js';
import { triangulate } from '../geometry/polygon.js';
import { birdCamera, clampAngle, iconSize, ICON_HIT } from './birdseye.js';
import { roomAt, roomWash, washColour } from '../ha/room-light.js';

// The clean look in 3D (the bird's-eye view on a wall display, decision 323): one grey for walls, a dark floor, see-through
// furniture, no textures; a lit room's floor is filled with its light, as in the clean plan (room-light.js).
const CLEAN = { wall: 0x6b717c, floor: 0x1d2026, solid: 0x3a3f47, stair: 0x4a4f58, object: 0x8b93a1, other: 0x59606b };
const CLEAN_OBJECT_OPACITY = 0.28, CLEAN_WASH = 0.84, CLEAN_LIFT = 0.5, CLEAN_GLOW = 0.45;   // the wash as strong as the clean plan's; walls glow a little of their own grey, so they read at night

/**
 * three.js view of one level. Geometry comes only from levelPrisms() (pure, tested);
 * this module only turns prisms into meshes and fixtures into lights.
 * Renders on demand (camera change, HA state change), never in a continuous loop.
 * hooks: { onFixtureClick(fx) }
 */
export function createView3d(container, hooks = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0xdde6ff, 0x3a3226, 0.3);
  const sun = new THREE.DirectionalLight(0xfff4e0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.autoUpdate = false;                  // drawn when something changed (flushShadows), not on every frame
  sun.shadow.bias = -0.0005;
  // curved, smooth-shaded models (a Blender sofa) striped themselves with their own shadow (acne): the lookup is moved out along the
  // surface's normal, about a texel of the map
  sun.shadow.normalBias = 0.02;
  scene.add(hemi, sun, sun.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x24272c, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const root = new THREE.Group();   // everything generated from the model (this is what GLB export writes)
  root.name = 'plantern';
  scene.add(root);

  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 500);
  const persp = new THREE.PerspectiveCamera(40, 1, 0.05, 500);
  let camera = ortho, controls = null, bounds = new THREE.Box3(), daylight = false, fixtures = new Map(), pickables = [];
  let settings = {};
  let bird = null;           // the bird's-eye tilt in degrees (setBirdseye), or null for the free 3D view
  let cleanBuild = false;    // the clean look (build({ clean })): its washes per room, and the lamps of each
  const washes = new Map(), lampRoom = new Map(), cleanApps = new Map();
  const icons = new Map();   // the bird's-eye view's lamp and switch icons: fixture id → { sprite, ctx, tex, kind }, a fixed size on screen
  let cleanObjectMat = null;
  let transparent = false;   // setBackground: nothing behind the house (the page shows through), only its shadows on the ground
  let shadowBudget = SHADOW_COUNT.average;   // lamps that may cast shadows (setShadows)
  const leakOf = new Map();                  // lamp id → mm² of its reach that walls hide (geometry/leak.js), set by build
  const maskInput = [];                      // the lamps a mask is made for: { id, reach, group, level }, set by build (lamp-mask.js)
  const maskUniforms = installLampMask(THREE);   // null when this three.js is not the one the shader patch is for: the lights stay as they are
  let nightLight = DEFAULT_NIGHT_LIGHT;      // the ambient light with daylight off (setNightLight): the floor the sun adds to
  let sunlight = 0;                          // how much daylight the house has now, 0 to 1 (setSunlight, geometry/sun.js)
  let ambientMax = 1;                        // the ambient light at full sun with daylight off (setLight)
  let buildGen = 0;
  let sized = [0, 0];                        // the canvas size last set (resize)
  let disposed = false;                     // dispose(): nothing is drawn after it, a callback that is still queued does nothing

  // Light counts stay the same whatever is on. Three compiles a shader for every material for every number of lights and of
  // shadow casters, so lamps that were switched off and on (visible = false / true) recompiled every shader the first time each new
  // count was reached: a stall on the first change, none on the second, and one that depended on which other lamps were on. A lamp that is
  // off now keeps its light in the scene at no intensity, and the lamps that cast shadows are chosen when the house is built, not by what is on.
  // Their shadow maps are then drawn when something changed (a lamp turned on, a model arrived), not on every frame. A house with
  // more lights than STEADY_LIGHTS_MAX (every light is in every shader, and the GPU has a limit) keeps the old way.
  const STEADY_LIGHTS_MAX = 40, SHADOWS_PER_FRAME = 6;
  let steadyLights = true;
  const shadowDirty = new Set();             // lamp ids whose shadow map is out of date
  let sunShadowDirty = true;
  // a model that arrived in one level's group: that level's lamps and the sun (the other floors' lamps do not reach it)
  const markShadowsDirtyIn = g => { for (const [k, f] of fixtures) if (f.kind === 'lamp') { let x = f.light; while (x && x !== g) x = x.parent; if (x) shadowDirty.add(k); } sunShadowDirty = true; };
  const markShadowsDirty = id => { if (id === undefined) { for (const [k, f] of fixtures) if (f.kind === 'lamp') shadowDirty.add(k); sunShadowDirty = true; } else shadowDirty.add(id); };
  // the shadow maps that are out of date, for the lamps that are on and cast one: a few per frame, the rest on the next
  function flushShadows() {
    if (!steadyLights) return;
    let done = 0, waiting = false;
    for (const id of shadowDirty) {
      const f = fixtures.get(id);
      if (!f || !f.light.castShadow) { shadowDirty.delete(id); continue; }
      if (!f.state?.on) continue;                                        // an off lamp's map is made when it goes on
      if (done >= SHADOWS_PER_FRAME) { waiting = true; continue; }
      f.light.shadow.needsUpdate = true; shadowDirty.delete(id); done++;
    }
    if (sunShadowDirty) { sun.shadow.needsUpdate = true; sunShadowDirty = false; }
    if (waiting) renderSoon();
  }
  // timing (perf.js, the viewer's ?perf=1): each build and each frame is reported to hooks.perf; without it no clock is read
  const perf = hooks.perf || null;
  let framesSinceBuild = 0;
  const draw = () => {
    if (!perf) { renderer.render(scene, camera); return; }
    const t = performance.now(), before = renderer.info.programs.length;
    renderer.render(scene, camera);
    perf({ type: 'render', n: buildGen, nth: ++framesSinceBuild, ms: performance.now() - t, programs: [before, renderer.info.programs.length] });
  };
  // A new set of lights (another floor, more floors, another number of shadows) is a new shader for every kind of material, and the browser
  // compiles a shader the first time it is drawn with: seconds in which the page answers nothing (measured on the demo: 3.7 s for the ground
  // floor, 8.2 s for all three floors). So a build draws nothing itself. It asks for the shaders to be compiled beside the page
  // (compileAhead) and draws one frame when they are there; until then every frame asked for waits, and the last frame stays on screen.
  // hooks.onBusy(true / false) tells the page, so it can say that the view is being built.
  let waiting = false, presentToken = 0;
  const render = () => { if (disposed || waiting) return; flushShadows(); draw(); };
  // three's own compileAsync waits on every material it compiled, and fails for good when one of them is given back meanwhile (a newer build
  // replaced it). So the wait is done here: the shaders are started (compile), and the promise settles when each is ready, when `alive()` says
  // nobody waits for them any more, or after COMPILE_MAX_MS (a lost graphics context never gets ready). Without parallel compiling in the
  // browser there is nothing to wait for: the first frame compiles, as it always did.
  const COMPILE_MAX_MS = 60000;
  function compileAhead(object, target, alive) {
    let materials;
    try { materials = new Set(renderer.compile(object, camera, target)); } catch (e) { console.warn('3D: the shaders could not be compiled ahead:', e); return Promise.resolve(); }
    if (!renderer.extensions.has('KHR_parallel_shader_compile')) return Promise.resolve();
    const from = performance.now();
    return new Promise(resolve => {
      const check = () => {
        if (!alive() || performance.now() - from > COMPILE_MAX_MS) { resolve(); return; }
        for (const m of materials) { const program = renderer.properties.get(m).currentProgram; if (!program || program.isReady()) materials.delete(m); }
        if (materials.size) setTimeout(check, 10); else resolve();
      };
      check();
    });
  }
  const hold = () => { if (!waiting) { waiting = true; hooks.onBusy?.(true); } };
  function present() {
    if (disposed) return;
    hold();
    const token = ++presentToken, t = perf ? performance.now() : 0, before = perf ? renderer.info.programs.length : 0;
    const done = () => {
      if (disposed || token !== presentToken) return;                    // a newer build or change is being compiled: it draws
      waiting = false;
      perf?.({ type: 'compile', n: buildGen, ms: performance.now() - t, parallel: renderer.extensions.has('KHR_parallel_shader_compile'), programs: [before, renderer.info.programs.length] });
      render();
      releaseRetired();
      hooks.onBusy?.(false);
    };
    compileAhead(scene, null, () => !disposed && token === presentToken).then(done, done);
  }
  // What a build replaced is given back only after the new scene's first frame: a shader both scenes use then never loses its last
  // user, so it is not thrown away and compiled again. A model's own geometries and materials belong to the page's model cache (every copy
  // of a model shares them, and the next build uses them again), so they are kept; `all` gives those back too (dispose()).
  const retired = [];
  const release = (o, all = false) => o.traverse(x => {
    if (x.geometry && (all || !x.geometry.userData.cached)) x.geometry.dispose();
    for (const m of [].concat(x.material || [])) if (all || !m.userData.cached) m.dispose();
  });
  const releaseRetired = (all = false) => { for (const o of retired.splice(0)) release(o, all); };
  // a change of state (a lamp, the shadows, the light) asks for one frame, not one each: a loop that sets 30 lamps draws once.
  // A frame per lamp was the slow start of a house with many lights: each frame compiled the shaders for the lights on so far.
  let frameQueued = false;
  // models arrive one after another, each in a task of its own: one frame after the last of a quiet stretch, not a full render for each
  let frameWanted = false;
  const renderSoon = () => { if (frameWanted) return; frameWanted = true; requestAnimationFrame(() => { frameWanted = false; render(); }); };
  const requestRender = () => { if (frameQueued) return; frameQueued = true; queueMicrotask(() => { frameQueued = false; render(); }); };
  function makeControls() {
    controls?.dispose();
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;   // stay above ground
    if (bird !== null) {                            // the bird's-eye view: the tilt stays; drag pans, wheel and pinch zoom
      controls.enableRotate = false;
      controls.screenSpacePanning = true;
      controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
    }
    controls.addEventListener('change', render);
    controls.addEventListener('end', () => hooks.onView?.(getCamera()));   // after a drag or zoom: the page may keep it
  }

  /** Where the camera is: { projection, position, target, zoom } (three.js metres), to be kept and restored. */
  function getCamera() {
    const r = v => v.toArray().map(x => Math.round(x * 1000) / 1000);
    return { projection: camera === persp ? 'persp' : 'ortho', position: r(camera.position), target: r(controls.target), zoom: Math.round(camera.zoom * 1000) / 1000 };
  }

  /** Put the camera back where getCamera() found it (anything missing keeps the framed default). */
  function setCamera(c) {
    if (!c) return;
    if (c.projection) setProjection(c.projection);
    if (Array.isArray(c.position)) camera.position.fromArray(c.position);
    if (Array.isArray(c.target)) controls.target.fromArray(c.target);
    if (c.zoom > 0) { camera.zoom = c.zoom; camera.updateProjectionMatrix(); }
    controls.update();
    render();
  }

  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1, aspect = w / h;
    if (w !== sized[0] || h !== sized[1]) { renderer.setSize(w, h, false); sized = [w, h]; }   // setting a canvas's size empties it: only when it changed, so the last frame stays while a build waits
    persp.aspect = aspect;
    persp.updateProjectionMatrix();
    sizeIcons();
    const size = ortho.userData.size || 10;
    Object.assign(ortho, { left: -size * aspect / 2, right: size * aspect / 2, top: size / 2, bottom: -size / 2 });
    ortho.updateProjectionMatrix();
    render();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  /** The bird's-eye camera over what is built (birdseye.js): perspective, north up, the floor framed. */
  function frameBird() {
    camera = persp;
    const aspect = (container.clientWidth || 1) / (container.clientHeight || 1);
    const c = birdCamera({ min: bounds.min.toArray(), max: bounds.max.toArray() }, bird, { fov: persp.fov, aspect });
    persp.up.set(0, 1, 0);
    persp.position.fromArray(c.position);
    persp.zoom = 1;
    persp.lookAt(...c.target);
    persp.updateProjectionMatrix();
    makeControls();
    controls.target.fromArray(c.target);
    controls.update();
    resize();
  }
  /** The bird's-eye view at this tilt (0° straight down to 60°), or null for the free 3D view (the caller sets its projection). */
  function setBirdseye(angle) {
    bird = angle == null ? null : clampAngle(angle);
    if (bird !== null) frameBird(); else makeControls();
  }

  /** Isometric-ish view from the south-east, framing the whole model. */
  function resetView() {
    if (bird !== null) return frameBird();
    const c = bounds.getCenter(new THREE.Vector3()), s = bounds.getSize(new THREE.Vector3());
    const span = Math.max(s.x, s.z, 4) + Math.max(0, s.y - 3) * 1.1, dir = new THREE.Vector3(0.75, 1.05, 0.95).normalize();
    ortho.userData.size = span * 1.05;
    ortho.position.copy(c).addScaledVector(dir, span * 3);
    persp.position.copy(c).addScaledVector(dir, span * 1.6);
    for (const cam of [ortho, persp]) { cam.lookAt(c); cam.zoom = 1; cam.updateProjectionMatrix(); }
    makeControls();
    controls.target.copy(c);
    controls.update();
    resize();
  }

  /**
   * Aims the camera at one thing: `focus` = { centre: [x, y], z, radius } in plan mm (the Editor's preview, focus.js), on a level whose floor is at `elevation` mm.
   * The same angle as resetView() (or looking along `azimuth`), but the view is as wide as the thing (twice its radius) instead of the whole model.
   */
  function frame(focus, elevation = 0, { azimuth = null } = {}) {
    const c = new THREE.Vector3(...toThree(focus.centre, (focus.z ?? 1000) + elevation)), span = Math.max((focus.radius ?? 1500) * 2 * MM, 1.2);
    // azimuth: the plan direction from the thing to the camera (a wall's normal looks at its face); the angle above the floor stays as in resetView()
    const dir = (azimuth ? new THREE.Vector3(...dirToThree(azimuth)).normalize().multiplyScalar(1.21).setY(1.05) : new THREE.Vector3(0.75, 1.05, 0.95)).normalize();
    ortho.userData.size = span * 1.05;
    ortho.position.copy(c).addScaledVector(dir, span * 3);
    persp.position.copy(c).addScaledVector(dir, span * 1.6);
    for (const cam of [ortho, persp]) { cam.lookAt(c); cam.zoom = 1; cam.updateProjectionMatrix(); }
    makeControls();
    controls.target.copy(c);
    controls.update();
    resize();
  }

  function material(p) {
    if (cleanBuild && p.kind !== 'glass') {
      const k = p.kind, col = ['wall', 'railing', 'rail', 'leaf', 'frame', 'sash', 'sill'].includes(k) ? CLEAN.wall : k === 'floor' ? CLEAN.floor : k === 'solid' || k === 'paint' ? CLEAN.solid : k === 'stair' || k === 'handrail' || k === 'post' ? CLEAN.stair : k === 'object' ? CLEAN.object : CLEAN.other;
      const see = k === 'object' ? CLEAN_OBJECT_OPACITY : p.opacity != null && p.opacity < 1 ? p.opacity : 1;
      const self = col === CLEAN.floor ? 0 : CLEAN_GLOW;
      return new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: self, roughness: 0.95, metalness: 0, ...(see < 1 ? { transparent: true, opacity: see, depthWrite: false } : {}) });
    }
    const opts = { color: p.sides ? 0xffffff : new THREE.Color(p.color), roughness: p.kind === 'glass' || p.cover === 'glass' ? 0.1 : 0.85, metalness: 0, vertexColors: !!p.sides };
    if (p.opacity != null && p.opacity < 1) Object.assign(opts, { transparent: true, opacity: p.opacity, depthWrite: false });
    return new THREE.MeshStandardMaterial(opts);
  }

  const SIDE_DOT = 0.9;   // how squarely a face must point along the wall's normal to count as a side

  /** Colour each triangle by which wall face it belongs to (left / right / top and ends). */
  function paintSides(geo, sides) {
    const n = new THREE.Vector3(...dirToThree(sides.n)), nrm = geo.attributes.normal, cols = new Float32Array(nrm.count * 3);
    const cL = new THREE.Color(sides.left), cR = new THREE.Color(sides.right), cO = new THREE.Color(sides.other), v = new THREE.Vector3();
    for (let i = 0; i < nrm.count; i++) {
      // a side face points straight out (±n); a mitred end points at most 45° sideways, so it stays an end
      const d = v.fromBufferAttribute(nrm, i).dot(n), c = d > SIDE_DOT ? cL : d < -SIDE_DOT ? cR : cO;
      cols.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }

  // ---- textures (wall sides with a material that has an image) ----
  const textures = new Map();
  function texture(url) {
    if (!textures.has(url)) {
      const t = new THREE.TextureLoader().load(url, () => render(), undefined, () => console.warn(`texture ${url} could not be loaded; the material's colour is used`));
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      textures.set(url, t);
    }
    return textures.get(url);
  }

  /** A photo under the plan (one image, not repeated): kept like the other textures, by its address. */
  function photoTexture(url) {
    const key = `photo:${url}`;
    if (!textures.has(key)) {
      const t = new THREE.TextureLoader().load(url, () => render(), undefined, () => console.warn(`photo ${url} could not be loaded`));
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 1);   // seen at a slant from the default view
      textures.set(key, t);
    }
    return textures.get(key);
  }

  // ---- the photos under the plan (docs/archive/2026-12-12-underlay-plan.md UL8, decision 331) ----
  const photos = new Map();   // underlay id → its meshes in this build (setUnderlays changes how they show without a build)
  let pendingPhotos = [];     // put in after the framing: a photo three times as wide as the house must not set the view
  /** The level's photos: on the yard's ground in the Yard view, else flat just under its floor. */
  function addPhotos(g, level, list, yardHere) {
    for (const u of list || []) {
      const mesh = underlayMesh(u, yardHere ? { yard: yardHere, holes: groundHoles(level) } : {});
      if (!mesh) continue;
      const pos = new Float32Array(mesh.positions.length * 3), uv = new Float32Array(mesh.uvs.length * 2), idx = [];
      mesh.positions.forEach((p, i) => pos.set(toThree([p[0], p[1]], p[2]), i * 3));
      mesh.uvs.forEach((t, i) => uv.set(t, i * 2));
      for (const t of mesh.triangles) idx.push(t[0], t[1], t[2]);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geom.setIndex(idx); geom.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({ map: photoTexture(u.href), transparent: true, opacity: u.opacity ?? 0.6, depthWrite: false, roughness: 1, metalness: 0, side: THREE.DoubleSide,
        // draped on the yard: pulled over the yard's area layers (-1 - k). Flat under a floor: no pull at all, or it came out over the
        // floors, which then showed the photo (the offset outweighs a few mm seen from a distance)
        ...(yardHere ? { polygonOffset: true, polygonOffsetFactor: -2 - (yardHere.areas?.length || 0), polygonOffsetUnits: -2 - (yardHere.areas?.length || 0) } : {}) });
      const m = new THREE.Mesh(geom, mat);
      m.name = `${u.id}:underlay`; m.userData = { id: u.id, kind: 'underlay' };
      m.visible = u.on !== false; m.receiveShadow = !yardHere; m.renderOrder = -1;
      pendingPhotos.push([g, m]);
      if (!photos.has(u.id)) photos.set(u.id, []);
      photos.get(u.id).push(m);
    }
  }
  // ---- the devices (docs/plans/devices.md DV19, decision 333; src/geometry/device3d.js) ----
  let deviceGroups = [];
  /**
   * The devices of the shown floors, without a build: [{ levelId, scene }] (deviceScene()). A marker per device in its layer's
   * colour (a red halo in alarm, a ring while a speaker plays, grey when offline), a camera's view as a see-through volume,
   * a Bluetooth reach and the Wi-Fi estimate flat at table height. Not clicked: the plan's popover is the place for a device.
   */
  function setDevices(list) {
    for (const g of deviceGroups) { g.parent?.remove(g); g.traverse(x => [].concat(x.material || []).forEach(m => m.map?.dispose())); release(g); }   // nothing draws them once removed: given back now (the Wi-Fi image too)
    deviceGroups = [];
    const colour = id => new THREE.Color(DARK_PALETTE.deviceLayer[id] || DARK_PALETTE.deviceLayer.other);
    const see = (c, opacity) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
    for (const { levelId, scene: s } of list || []) {
      const host = root.children.find(c => c.name === levelId);
      if (!host || !s) continue;
      const g = new THREE.Group(); g.name = 'devices';
      for (const m of s.markers) {
        const at = new THREE.Vector3(...toThree([m.pos[0], m.pos[1]], m.pos[2]));
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshBasicMaterial({ color: m.offline ? 0x8a8f98 : colour(m.layer) }));
        dot.position.copy(at); dot.name = `${m.id}:device`; g.add(dot);
        const halo = (r, c, o) => { const h = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), see(c, o)); h.position.copy(at); g.add(h); };
        if (m.alarm) halo(0.32, 0xff3b3b, 0.35);
        else if (m.offline) halo(0.2, 0xff3b3b, 0.3);
        else if (m.playing === 'playing') halo(0.22, colour(m.layer), 0.3);
      }
      for (const c of s.cones) {
        const pos = new Float32Array(c.positions.length * 3), idx = [];
        c.positions.forEach((p, i) => pos.set(toThree([p[0], p[1]], p[2]), i * 3));
        for (const t of c.triangles) idx.push(...t);
        const geom = new THREE.BufferGeometry(); geom.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geom.setIndex(idx);
        const m = new THREE.Mesh(geom, see(colour(c.layer), 0.14)); m.name = `${c.id}:view`; m.renderOrder = 2; g.add(m);
      }
      for (const a of s.areas) {
        const tris = triangulate(a.polygon), pos = new Float32Array(tris.length * 9);
        tris.forEach((t, i) => t.forEach((p, k) => pos.set(toThree(p, a.z), (i * 3 + k) * 3)));
        const geom = new THREE.BufferGeometry(); geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        const m = new THREE.Mesh(geom, see(colour(a.layer), 0.18)); m.name = `${a.id}:reach`; m.renderOrder = 2; g.add(m);
      }
      if (s.wifi) {
        const w = s.wifi, P = DARK_PALETTE.wifi, rgb = [null, P.weak, P.fair, P.good].map(h => h && new THREE.Color(h));
        const data = new Uint8Array(w.cols * w.rows * 4);
        for (let i = 0; i < w.steps.length; i++) { const c = rgb[w.steps[i]]; if (!c) continue; data.set([c.r * 255, c.g * 255, c.b * 255, 255 * 0.45], i * 4); }   // row 0 is the south edge, as v = 0
        const tex = new THREE.DataTexture(data, w.cols, w.rows, THREE.RGBAFormat); tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(w.cols * w.cell * MM, w.rows * w.cell * MM), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
        plane.rotation.x = -Math.PI / 2;
        plane.position.set(...toThree([w.x0 + w.cols * w.cell / 2, w.y0 + w.rows * w.cell / 2], w.z));
        plane.name = 'wifi:estimate'; plane.renderOrder = 1; g.add(plane);
      }
      g.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
      host.add(g); deviceGroups.push(g);
    }
    renderSoon();
  }

  /** How the photos show, without a build: [{ id, opacity, on }]. */
  function setUnderlays(list) {
    for (const u of list || []) for (const m of photos.get(u.id) || []) { m.visible = u.on !== false; if (u.opacity != null) m.material.opacity = u.opacity; }
    renderSoon();
  }

  /**
   * A wall prism whose side(s) carry a texture: the triangles are regrouped by face (top and ends,
   * left, right) so each textured face gets its own material, with UVs running along the wall and up
   * it in repeats of the material's uvScale (mm).
   */
  function texturedWall(geom, p, baseUrl, base) {
    const g = geom.index ? geom.toNonIndexed() : geom;
    const pos = g.attributes.position, nrm = g.attributes.normal, col = g.attributes.color;
    const n = new THREE.Vector3(...dirToThree(p.sides.n)), u = new THREE.Vector3(...dirToThree(p.sides.u)), v = new THREE.Vector3();
    const groups = [[], [], []];                                     // top and ends, left, right
    for (let t = 0; t < pos.count / 3; t++) { const d = v.fromBufferAttribute(nrm, t * 3).dot(n); groups[d > SIDE_DOT ? 1 : d < -SIDE_DOT ? 2 : 0].push(t); }
    const order = groups.flat(), out = new THREE.BufferGeometry();
    const copy = (attr, size) => { const a = new Float32Array(order.length * 3 * size); order.forEach((t, k) => { for (let i = 0; i < 3 * size; i++) a[k * 3 * size + i] = attr.array[t * 3 * size + i]; }); return new THREE.BufferAttribute(a, size); };
    out.setAttribute('position', copy(pos, 3)); out.setAttribute('normal', copy(nrm, 3)); if (col) out.setAttribute('color', copy(col, 3));
    const uv = new Float32Array(order.length * 3 * 2), P = out.attributes.position;
    order.forEach((t, k) => {
      const side = k < groups[0].length ? null : k < groups[0].length + groups[1].length ? 'left' : 'right';
      const scale = (p.sides.tex?.[side]?.uvScale || 1000) * MM;
      for (let i = 0; i < 3; i++) {
        const j = k * 3 + i; v.fromBufferAttribute(P, j);
        uv[j * 2] = (v.x * u.x + v.z * u.z) / scale; uv[j * 2 + 1] = v.y / scale;
      }
    });
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    let at = 0;
    groups.forEach((gr, i) => { out.addGroup(at, gr.length * 3, i); at += gr.length * 3; });
    const face = side => {
      const t = p.sides.tex?.[side];
      return t ? new THREE.MeshStandardMaterial({ map: texture(textureUrl(t.texture, baseUrl)), roughness: 0.85, metalness: 0 }) : base;
    };
    return { geometry: out, materials: [base, face('left'), face('right')] };
  }

  /**
   * A floor, post or box with a material that has an image: UVs laid flat in plan on the top and bottom (the boards running
   * along `tex.along`) and along the face and up it on the sides, in repeats of uvScale (mm).
   */
  function texturedSurface(geom, p, baseUrl, base) {
    const pos = geom.attributes.position, nrm = geom.attributes.normal, uv = new Float32Array(pos.count * 2), scale = (p.tex.uvScale || 1000) * MM;
    const a = dirToThree([p.tex.along[0], p.tex.along[1]]), au = new THREE.Vector3(a[0], 0, a[2]).normalize(), av = new THREE.Vector3(-au.z, 0, au.x), v = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i); n.fromBufferAttribute(nrm, i);
      if (Math.abs(n.y) > 0.7) { uv[i * 2] = v.dot(au) / scale; uv[i * 2 + 1] = v.dot(av) / scale; }
      else { const t = new THREE.Vector3(-n.z, 0, n.x).normalize(); uv[i * 2] = v.dot(t) / scale; uv[i * 2 + 1] = v.y / scale; }
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const m = new THREE.MeshStandardMaterial({ map: texture(textureUrl(p.tex.texture, baseUrl)), roughness: 0.85, metalness: 0 });
    if (base.transparent) Object.assign(m, { transparent: true, opacity: base.opacity, depthWrite: false });
    base.dispose();
    return m;
  }

  // ---- the yard's ground (docs/archive/2026-12-07-yard-plan.md Y11; src/terrain/ground.js) ----
  const GROUND = { grass: '#5f8a45', gravel: '#a69d8c', asphalt: '#26272a', paving: '#9c8775', deck: '#8a6a45', bed: '#5a4632', rock: '#8a8a85', forest: '#3a6a3a', water: '#4d7fae', other: '#7a8088' };
  const LINE_LOOK = { picket: { t: 22, h: 900, color: '#ece8de' }, retaining: { t: 250, color: '#8d877b' }, stonewall: { t: 400, h: 600, color: '#8d877b' }, fence: { t: 40, h: 1000, color: '#8a6f4a' }, hedge: { t: 600, h: 1200, color: '#3f6f32' } };
  /** The ground mesh under the yard's level, its areas coloured on it, and the walls, fences and hedges standing on it. */
  function addGround(g, level, yard, materials = {}, baseUrl = '') {
    const matOf = id => (id ? resolveSide({ material: id }, materials) : null);
    const holes = groundHoles(level);
    const mesh = groundMesh(yard, { cell: 400, holes, colorOf: (surface, a) => a.color || matOf(a.material)?.color || GROUND[surface] || GROUND.other, fallback: GROUND.grass });
    if (!mesh) return null;
    const pos = new Float32Array(mesh.positions.length * 3), col = new Float32Array(mesh.colors.length * 3), idx = [];
    mesh.positions.forEach((p, i) => pos.set(toThree([p[0], p[1]], p[2]), i * 3));
    mesh.colors.forEach((c, i) => col.set(c, i * 3));
    for (const t of mesh.triangles) idx.push(t[0], t[1], t[2]);                        // anticlockwise in the plan is anticlockwise from above in three too
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geom.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geom.setIndex(idx); geom.computeVertexNormals();
    const m = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }));
    m.name = 'yard:ground'; m.receiveShadow = false;                 // a large mesh: lamp shadows on it cost more than they show
    g.add(m);
    // each area again as its own layer on the ground (decision 305): a textured material's image laid flat in plan coordinates,
    // else its colour; later areas a little higher, so a path on the cobbles lies on top without cutting a hole in them
    const areas = yard.areas || [];
    if (areas.some(a => matOf(a.material)?.texture)) areas.forEach((a, k) => {
      if (!(a.polygon?.length >= 3)) return;
      const t = matOf(a.material);
      const part = groundMesh({ ...yard, boundary: a.polygon }, { cell: 400, holes }); if (!part?.triangles.length) return;
      const p3 = new Float32Array(part.positions.length * 3), uv = new Float32Array(part.positions.length * 2), ix = [];
      const s = t?.uvScale || 1000;
      part.positions.forEach((p, i) => { p3.set(toThree([p[0], p[1]], mesh.at(p) + 10 + 2 * k), i * 3); uv[i * 2] = p[0] / s; uv[i * 2 + 1] = p[1] / s; });
      for (const tr of part.triangles) ix.push(tr[0], tr[1], tr[2]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(p3, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(ix); geo.computeVertexNormals();
      const look = t?.texture ? { map: texture(textureUrl(t.texture, baseUrl)) } : { color: new THREE.Color(a.color || t?.color || GROUND[a.surface] || GROUND.other) };
      const mat = new THREE.MeshStandardMaterial({ ...look, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1 - k, polygonOffsetUnits: -1 - k });
      const o = new THREE.Mesh(geo, mat); o.name = `${a.id}:yard`; o.receiveShadow = true; g.add(o);
    });
    // retaining walls from their low side's ground up to their high side's; the others standing on the ground
    for (const l of yard.lines || []) {
      const look = LINE_LOOK[l.kind]; if (!look || !(l.points?.length >= 2)) continue;
      if (l.kind === 'picket') { const f = picketFence(l, look, mesh.at); if (f) g.add(f); continue; }
      const t = l.thickness || look.t;
      for (let i = 0; i + 1 < l.points.length; i++) {
        const a = l.points[i], b = l.points[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1) continue;
        const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], h = t / 2;
        const poly = [[a[0] + n[0] * h, a[1] + n[1] * h], [b[0] + n[0] * h, b[1] + n[1] * h], [b[0] - n[0] * h, b[1] - n[1] * h], [a[0] - n[0] * h, a[1] - n[1] * h]];
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], left = [mid[0] + n[0] * 600, mid[1] + n[1] * 600], right = [mid[0] - n[0] * 600, mid[1] - n[1] * 600];
        let z0, z1;
        if (l.kind === 'retaining') { const hi = l.high === 'left' ? left : right, lo = l.high === 'left' ? right : left; z1 = mesh.at(hi); z0 = Math.min(mesh.at(lo), z1 - (l.drop || 0)) - 100; }
        else { z0 = mesh.at(mid) - 50; z1 = z0 + 50 + (l.height || look.h); }
        if (!Number.isFinite(z0) || !Number.isFinite(z1) || z1 <= z0) continue;
        const lm = matOf(l.material), geom = prismGeometry(THREE, poly, z0, z1);
        let wm = new THREE.MeshStandardMaterial({ color: new THREE.Color(l.color || lm?.color || look.color), roughness: 0.9, metalness: 0 });
        if (lm?.texture) wm = texturedSurface(geom, { tex: { texture: lm.texture, uvScale: lm.uvScale, along: u } }, baseUrl, wm);   // wall blocks: courses level along the face
        const w = new THREE.Mesh(geom, wm);
        w.name = `${l.id}:yard`; w.castShadow = true; w.receiveShadow = true;
        g.add(w);
      }
    }
    const plants = flowerBeds(yard, mesh.at); if (plants) g.add(plants);
    return mesh.at;
  }

  /**
   * What grows in the flower beds (decision 304): each spot a green clump (a squashed ball) and, for flowers, a blossom on top
   * in its colour; two instanced meshes, so a large bed costs two draw calls.
   */
  function flowerBeds(yard, at) {
    const spots = yardPlantSpots(yard).filter(s => Number.isFinite(at(s.at)));
    if (!spots.length) return null;
    const grp = new THREE.Group(); grp.name = 'yard:plants';
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    const leaves = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }), spots.length);
    spots.forEach((s, i) => {
      const z = at(s.at), leafH = s.blossom ? s.h * 0.6 : s.h;
      v.fromArray(toThree(s.at, z + leafH / 2)); sc.set(s.r * MM, leafH / 2 * MM, s.r * MM);
      leaves.setMatrixAt(i, m4.compose(v, q, sc)); leaves.setColorAt(i, new THREE.Color(s.blossom ? '#4f7f3a' : '#5d8f45'));
    });
    leaves.castShadow = true; leaves.receiveShadow = true; grp.add(leaves);
    const fl = spots.filter(s => s.blossom);
    if (fl.length) {
      const heads = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0 }), fl.length);
      fl.forEach((s, i) => {
        const r = s.r * 0.6; v.fromArray(toThree(s.at, at(s.at) + s.h - r * 0.4)); sc.set(r * MM, r * 0.6 * MM, r * MM);
        heads.setMatrixAt(i, m4.compose(v, q, sc)); heads.setColorAt(i, new THREE.Color(s.blossom));
      });
      heads.castShadow = true; grp.add(heads);
    }
    return grp;
  }

  /**
   * The sides of an outdoor floor that stands above the ground (decision 309): a deck, a raised part, a porch. Each edge of an
   * exterior room is closed from its floor down to the ground (sampled every 400 mm, so the side follows a slope), in the floor's
   * material, unless a real wall stands on that edge. A floor at or below the ground has no side.
   */
  function addFloorSides(g, level, at, materials, baseUrl) {
    for (const r of level.rooms || []) {
      if (!r.exterior || !(r.polygon?.length >= 3)) continue;
      const top = r.floorOffset ?? 0, P = r.polygon;
      const walled = new Set((level.walls || []).filter(w => w.kind !== 'virtual').flatMap(w => (w.from || []).filter(f => f.startsWith(`${r.id}#e`)).map(f => Number(f.slice(r.id.length + 2)))));
      const look = r.floorMaterial ? resolveSide({ material: r.floorMaterial }, materials) : null;
      const colour = look?.color || r.floorColor || DEFAULT_COLORS.floorExterior;
      // all the room's sides in one mesh with one material: every material costs a shader of its own (lamp masks)
      const pos = [], idx = [];
      for (let i = 0; i < P.length; i++) {
        if (walled.has(i)) continue;
        const a = P[i], b = P[(i + 1) % P.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1) continue;
        const n = Math.max(1, Math.ceil(L / 400)), col = [];
        for (let k = 0; k <= n; k++) { const p = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n], z = at(p); col.push([p, Number.isFinite(z) ? Math.min(z, top) - 50 : top - 150]); }
        if (col.every(([, z]) => top - z < 80)) continue;              // on the ground: nothing to close
        const base = pos.length / 3;
        col.forEach(([p, z]) => pos.push(...toThree(p, top), ...toThree(p, z)));
        for (let k = 0; k < n; k++) { const q = base + 2 * k; idx.push(q, q + 1, q + 3, q, q + 3, q + 2); }
      }
      if (!idx.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3)); geom.setIndex(idx); geom.computeVertexNormals();
      let mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(colour), roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
      if (look?.texture) { mat = texturedSurface(geom, { tex: { texture: look.texture, uvScale: look.uvScale, along: [1, 0] } }, baseUrl, mat); mat.side = THREE.DoubleSide; }
      const m = new THREE.Mesh(geom, mat); m.name = `${r.id}:sides`; m.castShadow = true; m.receiveShadow = true; g.add(m);
    }
  }

  /** A picket fence: two rails and a picket every 120 mm (70 wide, 22 thick, pointed tops), on the ground, as one mesh. */
  function picketFence(l, look, at) {
    const H = l.height || look.h, pos = [], idx = [];
    const box = (a, b, w, z0, z1, peak = 0) => {          // a box from plan point a to b, w thick, z0..z1 (a pointed top adds peak)
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1) return;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1] * w / 2, u[0] * w / 2], base = pos.length / 3;
      const c = [[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]], [b[0] - n[0], b[1] - n[1]], [a[0] - n[0], a[1] - n[1]]];
      for (const z of [z0, z1]) for (const p of c) pos.push(...toThree(p, z));
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (peak) { pos.push(...toThree([m[0] + n[0], m[1] + n[1]], z1 + peak), ...toThree([m[0] - n[0], m[1] - n[1]], z1 + peak)); }
      const q = (i, j, k, l2) => idx.push(base + i, base + j, base + k, base + i, base + k, base + l2);
      q(0, 1, 2, 3); q(4, 7, 6, 5); q(0, 4, 5, 1); q(1, 5, 6, 2); q(2, 6, 7, 3); q(3, 7, 4, 0);
      if (peak) { idx.push(base + 4, base + 5, base + 8, base + 7, base + 9, base + 6, base + 4, base + 8, base + 9, base + 4, base + 9, base + 7, base + 5, base + 6, base + 9, base + 5, base + 9, base + 8); }
    };
    for (let i = 0; i + 1 < l.points.length; i++) {
      const a = l.points[i], b = l.points[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1) continue;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      for (const h of [0.25, 0.75]) {                          // the rails, following the ground along the run
        const steps = Math.max(1, Math.ceil(L / 1000));
        for (let k = 0; k < steps; k++) {
          const p = [a[0] + u[0] * L * k / steps, a[1] + u[1] * L * k / steps], q2 = [a[0] + u[0] * L * (k + 1) / steps, a[1] + u[1] * L * (k + 1) / steps];
          const z = (at(p) + at(q2)) / 2 + H * h; box(p, q2, 22, z - 35, z + 35);
        }
      }
      for (let s = 35; s < L; s += 120) {                       // the pickets, each on the ground where it stands
        const c = [a[0] + u[0] * s, a[1] + u[1] * s], z = at(c);
        if (!Number.isFinite(z)) continue;
        box([c[0] - u[0] * 35, c[1] - u[1] * 35], [c[0] + u[0] * 35, c[1] + u[1] * 35], 22, z - 50, z + H - 60, 60);
      }
    }
    if (!idx.length) return null;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3)); geom.setIndex(idx); geom.computeVertexNormals();
    const m = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: new THREE.Color(l.color || look.color), roughness: 0.8, metalness: 0, side: THREE.DoubleSide }));
    m.name = `${l.id}:yard`; m.castShadow = true; m.receiveShadow = true;
    return m;
  }

  function clear() {
    retired.push(...root.children);          // given back after the next frame (releaseRetired)
    root.clear();
    fixtures.clear();
    washes.clear(); lampRoom.clear(); cleanApps.clear();
    for (const i of icons.values()) i.tex.dispose();
    icons.clear();
    for (const g of deviceGroups) g.traverse(x => [].concat(x.material || []).forEach(m => m.map?.dispose()));
    photos.clear(); pendingPhotos = []; deviceGroups = [];
    pickables = [];
    maskInput.length = 0;
  }

  /**
   * Build one level (level + geo = buildLevelGeometry) or several: `levels` = [{ level, geo, lift, shift }] (lift in mm moves
   * a level up, shift [dx, dy] sideways in the plan, for the exploded view). Lamps and switches of every shown level are live; the number of lamps casting
   * shadows is shared between them.
   */
  function build({ level, geo, levels, settings: s, fixtureLabel = fx => fx.id, materials = {}, baseUrl = '', ceilings = false, assets = null, doorStates = null, keepView = false, dim = null, yard = null, cause = null, shadows = null, roofs = true, clean = false, underlays = null }) {
    const gen = ++buildGen;     // asset models that finish loading after a newer build are dropped
    const perfStart = perf ? performance.now() : 0, perfPrograms = perf ? renderer.info.programs.length : 0;
    framesSinceBuild = 0;
    hold();                     // nothing is drawn until the shaders of this build are there (present)
    const placeNow = [];        // the models that are already loaded: put in before the build is finished (placeAsset)
    clear();
    cleanBuild = !!clean;
    settings = s;
    if (shadows != null) shadowBudget = shadows;   // how many lamps cast shadows is part of every shader: known before the first frame, not changed after it
    const shown = levels ?? (level ? [{ level, geo, lift: 0 }] : []);
    if (!shown.length) { bounds.set(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(2, 1, 2)); resetView(); present(); return; }
    // whatever goes wrong while building, the view is let go again (present): it must not stay waiting, with the note up and no frame drawn
    try {
      // levels drawn in their own place (not exploded): a level above leaves out the steps it would show of their stairs through its
      // opening, which they draw themselves (the same faces twice flickered)
      const inPlace = new Set(shown.filter(sh => !sh.lift && !(sh.shift?.[0] || sh.shift?.[1])).map(sh => sh.level.id));
      // the photos under the plan (underlays: level id → [{ id, href, size, matrix, opacity, on }]) are drawn on the yard's level in the
      // Yard view (on its ground) and on the lowest level shown, never over a floor below them; the clean look has none
      const lowest = shown.reduce((a, b) => ((b.level.elevation || 0) + (b.lift || 0) < (a.level.elevation || 0) + (a.lift || 0) ? b : a)).level.id;
      const photoLevels = new Set(underlays && !clean ? [lowest, ...(yard ? [yard.levelId] : [])] : []);
      for (const sh of shown) buildLevel(sh.level, sh.geo, sh.lift || 0, sh.shift || [0, 0], inPlace.has(sh.level.id) ? inPlace : null, photoLevels.has(sh.level.id) ? underlays[sh.level.id] : null);
      finishBuild(keepView);
      for (const place of placeNow) place();   // after the framing: the default view, the ground and the sun follow the house, not which models had loaded
      perf?.({ type: 'build', n: gen, cause, ms: performance.now() - perfStart, programs: [perfPrograms, renderer.info.programs.length] });
    } finally {
      present();
    }

    // An asset object: its model replaces the object's box once loaded, at its footprint's centre and heading (the
    // model's own x axis is the object's width). A missing model leaves the box, in red with a red outline.
    function seeThrough(m) { return (Array.isArray(m) ? m : [m]).some(x => x && x.transparent && x.opacity < 1); }
    function placeAsset(o, geo, g, box, lit) {
      const fp = geo.objectFootprint(o);
      if (!fp) return;
      const { centre, z, heading } = assetPlacement(o, fp, geo.objectZ(o));   // a hosted object has no z of its own: its opening gives the height
      const entry = assets.loadFor(o);
      // the copy of a loaded model that stands for this object
      const copyOf = source => {
        // the model's own geometries and materials stay the cache's (release)
        if (!source.userData.cached) { source.userData.cached = true; source.traverse(c => { if (c.geometry) c.geometry.userData.cached = true; for (const mat of [].concat(c.material || [])) mat.userData.cached = true; }); }
        const m = source.clone(true);
        m.name = `${o.id}:asset`;
        m.userData = { id: o.id, kind: 'asset' };
        m.position.set(...toThree(centre, z));
        m.rotation.y = heading;
        // a lit object does not shadow its own light: the light sits inside its shade, so its stem, base and shade would throw dark wedges across the room
        m.traverse(c => { if (c.isMesh) { c.castShadow = !lit && !seeThrough(c.material); c.receiveShadow = true; } });   // glass and other see-through parts let the light pass
        if (cleanBuild) {                                           // the clean look: every model one see-through grey, casting no shadow
          cleanObjectMat ??= Object.assign(new THREE.MeshStandardMaterial({ color: CLEAN.object, roughness: 0.95, transparent: true, opacity: CLEAN_OBJECT_OPACITY, depthWrite: false }), { userData: { cached: true } });
          m.traverse(c => { if (c.isMesh) { c.material = c.geometry?.userData?.glows && lit ? c.material : cleanObjectMat; c.castShadow = false; } });
        }
        // the part that shines (the model's `glows` part: a shade, a globe) lights up while the lamp is on, as a strip does;
        // its material is this object's own copy, since every copy of a model shares the cached one
        if (lit) m.traverse(c => { if (c.isMesh && c.geometry?.userData?.glows) { c.material = c.material.clone(); c.material.userData.cached = false; c.userData.glow = true; } });
        return m;
      };
      let shownSource = null, shown = null;
      const attach = (source, m) => {
        if (shown) { g.remove(shown); pickables = pickables.filter(p => { let x = p; while (x && x !== shown) x = x.parent; return !x; }); retired.push(shown); }
        g.add(m);
        shownSource = source; shown = m;
        if (box) box.visible = false;
        // a lit object is its lamp (lit.js): its model is what is clicked to switch the light, not a ball at the light
        if (lit) {
          if (box) { const k = pickables.indexOf(box); if (k >= 0) pickables.splice(k, 1); }
          const f = fixtures.get(lit.id), glow = [];
          m.traverse(c => { if (c.isMesh) { c.userData = { ...c.userData, fixture: lit, label: fixtureLabel(lit) }; pickables.push(c); if (c.userData.glow) glow.push(c.material); } });
          if (f && glow.length) { f.glow = glow; if (f.state) glowLamp(f, f.state); }
        }
      };
      // a model that is already there is part of the build (and of its one compile); one that arrives later is compiled beside the page with
      // the lights of the scene, and put in when its shaders are there
      if (entry.scene) { const source = entry.scene; placeNow.push(() => attach(source, copyOf(source))); }   // once the level's lamps exist: a lit object's glow is its lamp's
      entry.ready.then(() => {
        if (gen !== buildGen) return;
        if (entry.scene) {
          if (entry.scene === shownSource) return;
          const source = entry.scene, m = copyOf(source);
          const put = () => { if (gen !== buildGen || disposed) return; attach(source, m); markShadowsDirtyIn(g); renderSoon(); };
          compileAhead(m, scene, () => !disposed && gen === buildGen).then(put, put);
          return;
        } else {
          // a kept copy was put in and the server then said the model is missing or broken: the marked box stands for it again
          if (shown) { g.remove(shown); pickables = pickables.filter(p => { let x = p; while (x && x !== shown) x = x.parent; return !x; }); retired.push(shown); shown = shownSource = null; if (box) box.visible = true; }
          if (box) box.material.color.set(0xb00020);
          const [w, d, h] = o.size;
          const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w * MM, h * MM, d * MM)), new THREE.LineBasicMaterial({ color: 0xff2a2a }));
          outline.name = `${o.id}:missing`;
          outline.position.set(...toThree(centre, z + h / 2));
          outline.rotation.y = heading;
          g.add(outline);
        }
        markShadowsDirty();
        renderSoon();
      });
    }

    function buildLevel(level, geo, lift, shift, drawnHere = null, photoList = null) {
    const g = new THREE.Group();
    g.name = level.id;
    g.position.y = ((level.elevation || 0) + lift) * MM;
    g.position.x = shift[0] * MM; g.position.z = -shift[1] * MM;      // plan (x, y) → three (x, -y)
    root.add(g);
    if (yard && level.id === yard.levelId) {
      const at = addGround(g, level, yard, materials, baseUrl);
      // an object out in the yard (in no room) with no height of its own stands on the ground there: a tree
      if (at) level = { ...level, objects: (level.objects || []).map(o => {
        if (o.z || o.attach) return o;
        const fp = geo.objectFootprint(o); if (!fp) return o;
        const c = fp.reduce((s, p) => [s[0] + p[0] / fp.length, s[1] + p[1] / fp.length], [0, 0]);
        if ((level.rooms || []).some(r => r.polygon?.length >= 3 && inRoom(c, r.polygon))) return o;
        const z = at(c); return Number.isFinite(z) ? { ...o, z } : o;
      }) };
      if (at) addFloorSides(g, level, at, materials, baseUrl);
    }
    if (photoList?.length) addPhotos(g, level, photoList, yard && level.id === yard.levelId ? yard : null);

    // the shadows go to the lamps whose light the walls would otherwise let through (a shadowless lamp lights through walls)
    const reachOptions = { cutPlane: settings?.cutPlane ?? 1200, doorStates, leaves: false };
    const lampFixtures = (level.fixtures || []).filter(f => f.kind === 'lamp');
    for (const [id, reach] of lampReach(geo, lampFixtures, reachOptions)) {
      leakOf.set(id, leakOfLamp(lampFixtures.find(f => f.id === id), reach.leak));   // a light in an object first: its walls must stop it
      maskInput.push({ id, reach, group: g, level });
    }
    // an LED strip's three lights reach 1.8 times its radius (addStrip): each gets the mask of where its place sees (a vertical strip is one place, one mask)
    for (const fx of (level.fixtures || []).filter(f => f.kind === 'strip')) {
      const line = stripLine(fx, geo);
      if (!line) continue;
      const vertical = fx.attach?.vertical === true && fx.attach?.wall !== undefined, at = vertical ? [0] : [0, 0.5, 1];
      const points = at.map(t => ({ id: `${fx.id}:${t}`, kind: 'lamp', pos: pointAlong(line, polylineLength(line) * t), radius: (fx.radius || 1200) * 1.8 }));
      for (const [id, reach] of lampReach(geo, points, reachOptions)) maskInput.push({ id, reach, group: g, level, strip: fx.id, lightIndexes: vertical ? [0, 1, 2] : [at.indexOf(Number(id.split(':')[1]))] });
    }

    const objectMeshes = new Map();
    for (const p of levelPrisms(level, geo, materials, { ceilings, doorStates, roofs, ...(drawnHere ? { drawnLevels: drawnHere } : {}) })) {
      let geom = p.bar ? barGeometry(THREE, p.bar.a, p.bar.b, p.bar.diameter) : p.ball ? ballGeometry(THREE, p.ball.center, p.ball.diameter) : p.circle ? cylinderGeometry(THREE, p.circle.center, p.circle.diameter / 2, p.z0, p.z1) : prismGeometry(THREE, p.poly, p.z0, p.z1, p.slope, p.holes), mat;
      if (p.sides && !cleanBuild) paintSides(geom, p.sides);
      mat = material(p);
      if (cleanBuild) { /* one grey, no textures */ } else if (p.sides?.tex) ({ geometry: geom, materials: mat } = texturedWall(geom, p, baseUrl, mat));
      else if (p.tex) mat = texturedSurface(geom, p, baseUrl, mat);
      // `dim` ({ ids, opacity }): the walls round the thing being edited (and the pieces of them round its openings) are drawn see-through (the Editor's preview)
      const dimmed = !!dim && ['wall', 'railing', 'rail'].includes(p.kind) && dim.ids.has(p.id);
      if (dimmed) for (const x of [].concat(mat)) Object.assign(x, { transparent: true, opacity: dim.opacity ?? 0.3, depthWrite: false });
      const m = new THREE.Mesh(geom, mat);
      m.name = `${p.id}:${p.kind}`;
      m.userData = { id: p.id, kind: p.kind };
      m.castShadow = !dimmed && !['glass', 'railing', 'floor'].includes(p.kind) && p.cover !== 'glass' && p.opacity !== 0;
      m.receiveShadow = p.kind !== 'glass';
      // a door's leaf gets a thin outline, amber when it is open and grey when closed (issue #29): the leaf stays see-through
      if (p.kind === 'leaf' && p.edges !== false) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), new THREE.LineBasicMaterial({ color: p.open ? 0xffb454 : 0xc9ced8, transparent: true, opacity: 0.85, depthWrite: false })));
      g.add(m);
      if (p.kind === 'object') objectMeshes.set(p.id, m);
    }
    if (cleanBuild) addWashes(level, geo, g);
    if (assets) for (const o of level.objects || []) if (o.kind === 'asset') placeAsset(o, geo, g, objectMeshes.get(o.id), (level.fixtures || []).find(f => f.derived && f.id === o.id));


    for (const fx of level.fixtures || []) {
      const pos = geo.fixturePos(fx);
      if (!pos) continue;
      if (isDevice(fx)) continue;                                   // cameras, access points, devices: drawn on their own layers (docs/plans/devices.md DV5)
      if (fx.kind === 'strip') { addStrip(fx, geo, level, g, fixtureLabel); continue; }
      const at = new THREE.Vector3(...toThree(pos, geo.fixtureZ(fx) ?? (fx.kind === 'lamp' ? level.ceilingHeight - 100 : 1100)));
      if (fx.kind === 'lamp') {
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshStandardMaterial({ color: 0x444444, emissive: 0x000000 }));
        bulb.position.copy(at);
        bulb.name = fx.id;
        bulb.userData = { fixture: fx, label: fixtureLabel(fx) };
        // the light stops at the lamp's radius, as the plan's glow does (it used to reach 1.8 times as far, through walls)
        const light = new THREE.PointLight(0xffffff, 0, (fx.radius || 3000) * MM, 2);
        light.position.copy(at);
        light.name = `${fx.id}:light`;
        // whether it casts a shadow is decided by assignShadows(): lamps that are on, brightest first, up to the budget
        light.shadow.mapSize.set(512, 512);
        light.shadow.bias = -0.002;
        light.shadow.normalBias = 0.03;                              // as the sun's: no stripes on curved models
        light.shadow.camera.near = 0.05;
        g.add(bulb, light);
        const box = fx.derived ? objectMeshes.get(fx.id) : null;
        let halo = null;
        if (box) {
          // a lit object's lamp has no ball: the object is clicked (its box until its model has loaded, then the model)
          bulb.visible = false;
          box.userData = { ...box.userData, fixture: fx, label: fixtureLabel(fx) };
          pickables.push(box);
          // a small lamp is hard to hit from some sides: a faint ball round its light is clicked too (a little stronger while it is on)
          halo = new THREE.Mesh(new THREE.SphereGeometry(LIT_HALO_RADIUS, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffd6aa, transparent: true, opacity: LIT_HALO_OFF, depthWrite: false }));
          halo.position.copy(at);
          halo.name = `${fx.id}:halo`;
          halo.userData = { fixture: fx, label: fixtureLabel(fx) };
          halo.castShadow = false;
          g.add(halo);
          pickables.push(halo);
        } else pickables.push(bulb);
        fixtures.set(fx.id, { kind: 'lamp', bulb, light, halo });
      } else {
        const a = fx.attach && geo.resolveAttach(fx.attach);
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        box.position.copy(at);
        if (a) box.lookAt(at.clone().add(new THREE.Vector3(...dirToThree(a.dir))));
        box.name = fx.id;
        box.userData = { fixture: fx, label: fixtureLabel(fx) };
        g.add(box);
        pickables.push(box);
        fixtures.set(fx.id, { kind: 'switch', box });
      }
    }
    if (bird !== null) addIcons(level, g);
    }

    /**
   * An LED strip (decision 121): thin emissive segments along its line, and three real lights (its two ends and its middle),
   * so the room is lit along it without one light per few centimetres. Strips never cast shadows.
   */
  /** The plan line of a strip, just off the wall face (a strip on a wall or along a window); one on an object follows the object's edge as it is. */
  function stripLine(fx, geo) {
    const line = geo.fixtureLine(fx);
    if (!line) return null;
    const face = fx.attach?.wall !== undefined ? fx.attach : fx.attach?.opening !== undefined ? { wall: geo.level.openings?.find(o => o.id === fx.attach.opening)?.wall, side: fx.attach.side, offset: 0 } : null;
    const a = face?.wall && geo.resolveAttach(face);
    return a ? line.map(p => [p[0] + a.dir[0] * 12, p[1] + a.dir[1] * 12]) : line;
  }

  function addStrip(fx, geo, level, g, fixtureLabel) {
    const line = stripLine(fx, geo);
    if (!line) return;
    const z = geo.fixtureZ(fx) ?? 1400, meshes = [], halos = [];
    // a vertical strip (fixes list 48): one bar from its bottom z up its length, on the wall face
    const vertical = fx.attach?.vertical === true && fx.attach?.wall !== undefined, H = vertical ? (fx.attach.length || 0) : 0;
    if (vertical) {
      const p = line[0];
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.02, H * MM, 0.02), new THREE.MeshStandardMaterial({ color: 0x444444, emissive: 0x000000 }));
      m.position.set(...toThree(p, z + H / 2));
      m.name = fx.id;
      m.userData = { fixture: fx, label: fixtureLabel(fx) };
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.07, H * MM, 0.07), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      h.position.copy(m.position); h.raycast = () => {};
      g.add(m, h); pickables.push(m); meshes.push(m); halos.push(h);
    } else for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!(len > 0)) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(len * MM, 0.02, 0.02), new THREE.MeshStandardMaterial({ color: 0x444444, emissive: 0x000000 }));
      m.position.set(...toThree([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], z));
      m.rotation.y = Math.atan2(b[1] - a[1], b[0] - a[0]);
      m.name = fx.id;
      m.userData = { fixture: fx, label: fixtureLabel(fx) };
      // a soft halo round it (the look of a diffuser): wider, additive, only visible when the strip is on
      const h = new THREE.Mesh(new THREE.BoxGeometry(len * MM, 0.07, 0.07), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      h.position.copy(m.position); h.rotation.y = m.rotation.y; h.raycast = () => {};
      g.add(m, h); pickables.push(m); meshes.push(m); halos.push(h);
    }
    const lights = [0, 0.5, 1].map(t => {
      const L = new THREE.PointLight(0xffffff, 0, (fx.radius || 1200) * MM * 1.8, 2);
      L.position.set(...toThree(pointAlong(line, polylineLength(line) * t), vertical ? z + H * t : z));
      L.name = `${fx.id}:light`;
      g.add(L);
      return L;
    });
    fixtures.set(fx.id, { kind: 'strip', meshes, halos, lights });
  }

  function finishBuild(keepView = false) {
    bounds = new THREE.Box3().setFromObject(root);
    for (const [g, m] of pendingPhotos) g.add(m);
    pendingPhotos = [];
    ground.position.y = bounds.min.y - 0.002;
    const c = bounds.getCenter(new THREE.Vector3()), r = bounds.getSize(new THREE.Vector3()).length() / 2 + 1;
    sun.position.copy(c).add(new THREE.Vector3(-0.6, 1.2, 0.8).normalize().multiplyScalar(r * 2));
    sun.target.position.copy(c);
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: r * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    // every light in every shader, or the old way for a house with very many lights
    const lights = [...fixtures.values()].reduce((n, f) => n + (f.kind === 'lamp' ? 1 : f.kind === 'strip' ? f.lights.length : 0), 0);
    steadyLights = lights <= STEADY_LIGHTS_MAX;
    renderer.shadowMap.needsUpdate = true;
    makeLampMasks();
    assignShadows();
    markShadowsDirty();
    if (keepView && controls) resize(); else resetView();          // keepView: the person's orbit stays while the thing changes (the Editor's preview)
    }
  }

  // Each lamp whose light walls would let through gets a mask of where its light may go (lamp-mask.js), so it does not shine through them
  // whether or not it casts a shadow. Lamps with nothing in the way need none. `settings.render3d.lampMask: false` turns it off.
  function makeLampMasks() {
    if (!maskUniforms) return;
    const on = settings?.render3d?.lampMask !== false;
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3(), picked = [];
    for (const m of maskInput) {
      const f = fixtures.get(m.strip ?? m.id);
      if (!f || (m.strip ? f.kind !== 'strip' : f.kind !== 'lamp')) continue;
      const lights = m.strip ? m.lightIndexes.map(i => f.lights[i]).filter(Boolean) : [f.light];
      for (const L of lights) L.decay = 2;
      const disc = Math.PI * m.reach.radius * m.reach.radius;
      if (!on || m.reach.leak < disc * 0.03 || picked.length >= MAX_MASKS || !lights.length) continue;     // nothing much in the way: no mask
      lights[0].getWorldPosition(v);
      const floorY = m.group.position.y;
      picked.push({ id: m.id, lights, polygon: m.reach.polygon, centre: m.reach.centre, radius: m.reach.radius, world: [v.x, v.z], yMin: floorY - 0.03, yMax: floorY + (m.level.ceilingHeight ?? 2400) * MM + 0.06 });
    }
    const packed = packMasks(picked);
    picked.forEach((p, i) => { for (const L of p.lights) L.decay = decayFor(i); });
    setLampMasks(THREE, maskUniforms, packed);
  }

  /** How many lamps may cast shadows (shadows.js); the lit ones get them, brightest first. */
  function setShadows(count) { shadowBudget = count; if (assignShadows()) present(); else requestRender(); }   // another number of shadows is another shader: compiled beside the page
  /** Returns whether a lamp started or stopped casting a shadow. */
  function assignShadows() {
    let changed = false;
    // steady: the lamps that cast shadows are the ones with the most to hide behind walls, whatever is on (the count never changes);
    // otherwise only the lamps that are on count
    const lamps = [...fixtures].filter(([, f]) => f.kind === 'lamp').map(([id, f]) => ({ id, f, on: steadyLights || !!f.state?.on, brightness: steadyLights ? 1 : (f.state?.brightness ?? 1), leak: leakOf.get(id) ?? 1 }));
    // every shadow map and the two lamp masks take a texture unit of the shader (a GPU has sixteen, and the materials need some)
    const chosen = pickShadowLamps(lamps, Math.min(shadowBudget, Math.max(0, renderer.capabilities.maxTextures - 6)));
    for (const l of lamps) {
      const cast = chosen.has(l.id);
      if (l.f.light.castShadow !== cast) { l.f.light.castShadow = cast; changed = true; if (cast) shadowDirty.add(l.id); }   // changes only: each one rebuilds shaders
      l.f.light.shadow.autoUpdate = !steadyLights;
    }
    return changed;
  }

  /** A lit object's shining part (its `glows` meshes) in the light's colour while it is on, dimmer when dimmed; its own colour when off. */
  function glowLamp(f, a) {
    if (!f.glow) return;
    // halfway to white: a lit shade or globe looks warm white, not the light's own colour (that is what it throws on the walls)
    const col = new THREE.Color(`rgb(${a.rgb.join(',')})`).lerp(new THREE.Color(1, 1, 1), 0.5);
    for (const mat of f.glow) {
      mat.emissive.copy(a.on ? col : new THREE.Color(0));
      mat.emissiveIntensity = a.on ? GLOW_MIN + (GLOW_MAX - GLOW_MIN) * a.brightness : 0;
    }
  }

  // the clean look: a thin plate over each room's floor, filled with the light of its lamps that are on (as the clean plan's wash)
  function addWashes(level, geo, g) {
    for (const fx of level.fixtures || []) {
      if ((fx.kind !== 'lamp' && fx.kind !== 'strip') || isDevice(fx)) continue;
      const room = roomAt(level, geo.fixturePos(fx));
      if (room) lampRoom.set(fx.id, room);
    }
    const rooms = new Set(lampRoom.values());
    for (const r of level.rooms || []) {
      if (!rooms.has(r.id) || !(r.polygon?.length >= 3) || r.floor === 'none') continue;
      const z = r.floorOffset || 0;
      const m = new THREE.Mesh(prismGeometry(THREE, r.polygon, z + 4, z + 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));   // its colour as the plan has it, not tone-mapped
      m.name = `${r.id}:wash`;
      m.visible = false;
      g.add(m);
      washes.set(r.id, m);
    }
  }
  function updateWash(room) {
    const m = washes.get(room);
    if (!m) return;
    const w = roomWash([...lampRoom].filter(([, rm]) => rm === room).map(([id]) => cleanApps.get(id)).filter(Boolean));
    const rgb = washColour(w.rgb, CLEAN_LIFT);
    m.visible = !!rgb;
    if (rgb) { m.material.color.set(`rgb(${rgb.join(',')})`); m.material.opacity = CLEAN_WASH * (0.35 + 0.65 * w.strength); }
  }

  // ---- the bird's-eye view's icons (decision 323): every lamp, LED strip and switch as a symbol, always on top and the same size on screen
  // however far the view is zoomed. Its size follows the view (iconSize(): smaller on a phone), but what a finger hits is always 44 px
  // (an unseen sprite behind it). A lamp is a lightbulb on a dark disc: outlined when off, filled in its light with rays when on, red and
  // dashed when unavailable; a strip a bar, a switch a rounded square, by the same rules.
  // The bulb, drawn on a 24-unit grid: a round globe narrowing to its neck, and the screw base under it.
  const BULB = typeof Path2D === 'function' ? new Path2D('M12 2.5A6.5 6.5 0 0 1 15.75 14.3V16.5A1 1 0 0 1 14.75 17.5H9.25A1 1 0 0 1 8.25 16.5V14.3A6.5 6.5 0 0 1 12 2.5Z') : null;
  const BASE = typeof Path2D === 'function' ? new Path2D('M9.25 19H14.75V20A1.5 1.5 0 0 1 13.25 21.5H10.75A1.5 1.5 0 0 1 9.25 20Z') : null;
  function sizeIcons() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1, k = 2 * Math.tan(persp.fov * Math.PI / 360) / h;
    for (const i of icons.values()) {
      const px = iconSize(w, h, i.kind);
      i.sprite.scale.setScalar(px * k);
      i.hit.scale.setScalar(Math.max(px, ICON_HIT) * k);
    }
  }
  function drawIcon(i, a) {
    const c = i.ctx, on = a?.available && a.on, na = a && !a.available, col = a?.rgb ? `rgb(${a.rgb.join(',')})` : '#ffd27a';
    const ink = na ? '#e5534b' : on ? col : '#c9ced8';
    c.clearRect(0, 0, 128, 128);
    c.setLineDash(na ? [12, 9] : []);
    c.lineWidth = 6;
    c.fillStyle = 'rgba(29,33,40,0.9)';
    c.strokeStyle = na ? '#e5534b' : on ? col : '#6b7482';
    c.beginPath();
    if (i.kind === 'lamp') c.arc(64, 64, 58, 0, Math.PI * 2);
    else if (i.kind === 'strip') c.roundRect(6, 38, 116, 52, 26);
    else c.roundRect(14, 14, 100, 100, 24);
    c.fill(); c.stroke();
    c.setLineDash([]);
    if (i.kind === 'lamp' && BULB) {
      c.save();
      c.translate(64 - 12 * 3.6, 64 - 12 * 3.6 + 2); c.scale(3.6, 3.6);
      if (on) {
        c.fillStyle = col; c.fill(BULB); c.fill(BASE);
        c.strokeStyle = col; c.lineWidth = 1.5; c.lineCap = 'round';   // rays round the globe
        c.beginPath();
        for (const d of [-150, -110, -70, -30, 10, 170]) { const r = d * Math.PI / 180; c.moveTo(12 + 8.6 * Math.cos(r), 9 + 8.6 * Math.sin(r)); c.lineTo(12 + 10.8 * Math.cos(r), 9 + 10.8 * Math.sin(r)); }
        c.stroke();
      } else {
        c.strokeStyle = ink; c.lineWidth = 1.6; c.lineJoin = 'round';
        c.stroke(BULB); c.fillStyle = ink; c.fill(BASE);
      }
      c.restore();
    } else if (i.kind === 'strip') {
      c.fillStyle = ink;
      c.beginPath(); c.roundRect(26, 56, 76, 16, 8); c.fill();
    } else if (i.kind === 'switch') {
      c.fillStyle = ink;
      c.beginPath(); c.arc(64, on ? 46 : 82, 16, 0, Math.PI * 2); c.fill();
    }
    i.tex.needsUpdate = true;
  }
  function addIcons(level, g) {
    for (const fx of level.fixtures || []) {
      const f = fixtures.get(fx.id);
      if (!f) continue;
      const at = f.kind === 'lamp' ? f.light.position : f.kind === 'strip' ? (f.lights[1] ?? f.lights[0])?.position : f.box?.position;
      if (!at) continue;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
      sprite.position.copy(at);
      sprite.renderOrder = 10;
      sprite.name = `${fx.id}:icon`;
      sprite.userData = { fixture: fx, label: f.bulb?.userData.label ?? f.box?.userData.label ?? fx.name ?? fx.id };
      // what a finger hits: an unseen sprite of at least ICON_HIT px behind the icon (a raycast does not look at its opacity)
      const hit = new THREE.Sprite(new THREE.SpriteMaterial({ sizeAttenuation: false, transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
      hit.position.copy(at);
      hit.name = `${fx.id}:hit`;
      hit.userData = sprite.userData;
      g.add(sprite, hit);
      pickables.push(sprite, hit);
      const i = { sprite, hit, ctx: canvas.getContext('2d'), tex, kind: f.kind };
      icons.set(fx.id, i);
      drawIcon(i, f.state);
    }
    sizeIcons();
  }

  /** a = appearance(state): { available, on, brightness 0..1, rgb } */
  function setFixture(id, a) {
    if (icons.has(id)) drawIcon(icons.get(id), a);
    if (cleanBuild && lampRoom.has(id)) { cleanApps.set(id, a); updateWash(lampRoom.get(id)); }
    const f = fixtures.get(id);
    if (!f) return;
    const prev = f.state;
    f.state = a;
    const col = new THREE.Color(`rgb(${a.rgb.join(',')})`);
    if (f.kind === 'strip') {
      for (const L of f.lights) { L.visible = steadyLights || a.on; L.color.copy(col); L.intensity = a.on || !steadyLights ? (settings.render3d?.lampIntensity ?? 80) * a.brightness * 0.5 * lumensScale(a.lumens) : 0; }
      for (const m of f.meshes) {
        m.material.color.set(a.available ? (a.on ? col : 0x555555) : 0x7a2a2a);
        m.material.emissive.copy(a.on ? col : new THREE.Color(0));
        m.material.emissiveIntensity = a.on ? 2 : 0;
      }
      for (const h of f.halos) { h.material.color.copy(col); h.material.opacity = a.on ? 0.25 * a.brightness : 0; }
    } else if (f.kind === 'lamp') {
      if (a.on && !prev?.on) shadowDirty.add(id);                        // its shadow map is made when it goes on
      f.light.visible = steadyLights || a.on;
      f.light.color.copy(col);
      f.light.intensity = a.on || !steadyLights ? (settings.render3d?.lampIntensity ?? 80) * a.brightness * lumensScale(a.lumens) : 0;
      if (f.halo) { f.halo.material.color.copy(a.on ? col : new THREE.Color(0xffd6aa)); f.halo.material.opacity = a.on ? LIT_HALO_ON : LIT_HALO_OFF; }
      f.bulb.material.color.set(a.available ? (a.on ? col : 0x555555) : 0x7a2a2a);
      f.bulb.material.emissive.copy(a.on ? col : new THREE.Color(0));
      f.bulb.material.emissiveIntensity = a.on ? 2 : 0;
      glowLamp(f, a);
      assignShadows();
    } else {
      f.box.material.color.set(!a.available ? 0x7a2a2a : a.on ? col : 0x666666);
      f.box.material.emissive.copy(a.on ? col : new THREE.Color(0));
      f.box.material.emissiveIntensity = a.on ? 0.6 : 0;
    }
    requestRender();
  }

  // The light with daylight off (decision 283): the ambient light runs from nightLight (the low end, night.js) to ambientMax (at
  // full sun), by how much daylight the house has now (sunlight, geometry/sun.js). With daylight on it is the daylight ambient
  // and the sun's own light.
  const DAY_AMBIENT = 1.1;
  const clamp01 = v => Math.min(1, Math.max(0, v));
  const ambientNow = () => nightLight + (ambientMax - nightLight) * sunlight;

  function applyLight() {
    hemi.intensity = daylight ? DAY_AMBIENT : ambientNow();
    sun.intensity = daylight ? 2.2 : 0;
    scene.background = transparent ? null : new THREE.Color(daylight ? 0xb9cde0 : 0x14161a);
    requestRender();
  }

  /** The low end of the ambient light with daylight off, 0 to 1 (night.js): the slider in the viewer. */
  function setNightLight(v) {
    nightLight = v;
    applyLight();
  }

  /** How much daylight the house has now, 0 to 1 (geometry/sun.js). Only the ambient light follows it, and only with daylight off. */
  function setSunlight(v) {
    sunlight = clamp01(v);
    applyLight();
  }

  /** The whole light at once (model/light.js lightFor): daylight on or off, the daylight now, and the ambient range, 0 to 1. */
  function setLight({ daylight: on, sunlight: now, min, max }) {
    daylight = on;
    sunlight = clamp01(now);
    nightLight = min;
    ambientMax = max;
    applyLight();
    return daylight;
  }

  function setDaylight(on) {
    daylight = on;
    applyLight();
    return daylight;
  }

  /** 'dark' (the default: sky or night behind, a dark ground) or 'transparent' (the page behind shows through; the ground only catches shadows). */
  function setBackground(kind) {
    transparent = kind === 'transparent';
    ground.material = transparent ? new THREE.ShadowMaterial({ opacity: 0.3 }) : new THREE.MeshStandardMaterial({ color: 0x24272c, roughness: 1 });
    renderer.setClearAlpha(transparent ? 0 : 1);
    return setDaylight(daylight);
  }

  function setProjection(kind) {
    camera = kind === 'persp' ? persp : ortho;
    makeControls();
    controls.target.copy(bounds.getCenter(new THREE.Vector3()));
    controls.update();
    resize();
    return kind;
  }

  // Click (not drag) on a bulb or switch → hooks.onFixtureClick
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let down = null;
  const onPointerDown = e => { down = [e.clientX, e.clientY]; };
  const onPointerUp = e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    if (hit) hooks.onFixtureClick?.(hit.object.userData.fixture);
  };
  const onPointerMove = e => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    renderer.domElement.style.cursor = hit ? 'pointer' : '';
    renderer.domElement.title = hit ? hit.object.userData.label : '';
  };
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointermove', onPointerMove);

  /**
   * Gives everything back: the scene's geometries, materials and textures, the controls, the renderer and its GL context, the resize observer and the
   * pointer listeners, and takes the canvas out of the page. The viewer and the card live as long as their page and never call it; the Editor's preview
   * pane does when it is closed. Nothing is drawn afterwards; a view is not reused (make another).
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    clear();
    releaseRetired(true);
    for (const t of textures.values()) t.dispose();
    textures.clear();
    ground.geometry.dispose();
    [].concat(ground.material).forEach(m => m.dispose());
    sun.shadow.map?.dispose();
    controls?.dispose();
    resizeObserver.disconnect();
    const el = renderer.domElement;
    el.removeEventListener('pointerdown', onPointerDown);
    el.removeEventListener('pointerup', onPointerUp);
    el.removeEventListener('pointermove', onPointerMove);
    renderer.dispose();
    renderer.forceContextLoss();
    el.remove();
  }

  setDaylight(false);
  return { build, setFixture, setUnderlays, setDevices, setBirdseye, isBirdseye: () => bird !== null, setShadows, setNightLight, setSunlight, setLight, setDaylight, setBackground, setProjection, resetView, frame, getCamera, setCamera, render, dispose, root, isDaylight: () => daylight };
}
