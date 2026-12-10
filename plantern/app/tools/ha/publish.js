// Publishes the Lovelace card from the add-on (docs/archive/ha-11-12.md S15): mirrors what the card needs to
// Home Assistant's /config/www/plantern/ (served as /local/plantern/, without login: the trade-off accepted
// in the plan) and registers the card as a dashboard resource over the HA WebSocket API.
//
//   <target>/src/…                the modules the card imports (its import closure, nothing else)
//   <target>/locations/index.json the houses; <target>/locations/<id>/{location.json,<model>,assets/…}
//   <target>/locations/<id>/glb/   the models of the house's library objects (docs/archive/2026-10-20-card-blueprint-models.md): <hash>.glb
//                                  and index.json, which maps an object's settings (assetKey()) to its file; built by the server's
//                                  GLB cache, so the card reads them and never has to reach the add-on's API
//
// Runs at start and after every change to a house (registry events), debounced. Never touches anything outside
// <target>. Pure Node, no dependencies.

import path from 'node:path';
import crypto from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import { writeAtomic } from '../store/settings.js';
import { connectWithin } from './bridge.js';
import { assetKey } from '../../src/model/assets.js';

export const CARD_ENTRY = 'src/card/plantern-card.js';
export const BUILTIN_CONNECTION = 'home_assistant';

/** Where to publish: PLANTERN_PUBLISH_DIR, else Home Assistant's config folder as an add-on (/homeassistant, where the
    `homeassistant_config` mapping puts it; /config in older setups), else nowhere. */
export function publishDir(env = process.env, exists = existsSync) {
  if (env.PLANTERN_PUBLISH_DIR) return env.PLANTERN_PUBLISH_DIR;
  if (!env.SUPERVISOR_TOKEN) return null;
  return exists('/homeassistant') ? '/homeassistant/www/plantern' : '/config/www/plantern';
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/** The files a module needs: itself and everything it imports by a relative path, transitively (relative to root, sorted). */
export async function importClosure(entry, root) {
  const seen = new Set(), todo = [entry];
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const text = await fs.readFile(path.join(root, ...rel.split('/')), 'utf8');
    for (const m of text.matchAll(IMPORT)) {
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (next.startsWith('..')) throw new Error(`${rel} imports ${m[1]}, outside the app folder`);
      todo.push(next);
    }
  }
  return [...seen].sort();
}

/**
 * The card's 3D view needs three.js, which the pages get from an import map (index.html). Home Assistant's pages
 * have none, so the mirrored copies get relative imports instead: `from 'three'` and `from 'three/addons/…'` point
 * at the vendored files, which are mirrored too (only what the view uses: the library and the orbit controls).
 */
/**
 * Bump this whenever the way the files are mirrored changes (the rewrites above). The card's version hash covers the
 * source files and this number, so a change in the mirroring alone still makes every URL new; without it, a release that
 * only changed the mirroring left the entry URL as it was and browsers kept running the cached entry.
 */
export const MIRROR_FORMAT = 3;

export const THREE_FILES = [
  'vendor/three/three.module.js', 'vendor/three/addons/controls/OrbitControls.js',
  'vendor/three/addons/loaders/GLTFLoader.js', 'vendor/three/addons/utils/BufferGeometryUtils.js',   // asset models (decision 146)
];

export function rewriteThreeImports(rel, text) {
  const dir = path.posix.dirname(rel);
  const to = target => { const r = path.posix.relative(dir, target); return r.startsWith('.') ? r : `./${r}`; };
  return text
    .replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])three\/addons\/([^'"]+)\2/g, (_, pre, q, p) => `${pre}${q}${to(`vendor/three/addons/${p}`)}${q}`)
    .replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])three\2/g, (_, pre, q) => `${pre}${q}${to('vendor/three/three.module.js')}${q}`);
}

/**
 * Home Assistant serves /local with a cache time of weeks, and only the card's entry file carries `?v=<hash>`, so after
 * an update the browser would run the new entry against the old cached modules it imports (a missing export, and the
 * card never registers). Every relative import in the mirrored copies therefore carries the same `?v=` as the entry.
 */
export function versionImports(text, version) {
  return text.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"?]+)\2/g, (_, pre, q, spec) => `${pre}${q}${spec}?v=${version}${q}`);
}

/** The dashboard resource URL for a card version (the query makes browsers fetch a changed card). */
export const resourceUrl = hash => `/local/plantern/${CARD_ENTRY}?v=${hash}`;

/**
 * Make sure the card is a dashboard resource of type module: 'created', 'updated' (another version was
 * registered) or 'unchanged'. bridge: a connected HA bridge. Throws when HA refuses (a dashboard in YAML mode,
 * or a connection that is not an administrator).
 */
export async function ensureResource(bridge, url) {
  const base = url.split('?')[0];
  const list = await bridge.request({ type: 'lovelace/resources' });
  const have = (list || []).find(r => String(r.url).split('?')[0] === base);
  if (!have) { await bridge.request({ type: 'lovelace/resources/create', res_type: 'module', url }); return 'created'; }
  if (have.url === url && have.type === 'module') return 'unchanged';
  await bridge.request({ type: 'lovelace/resources/update', resource_id: have.id, res_type: 'module', url });
  return 'updated';
}

async function writeIfChanged(file, content) {
  try { if ((await fs.readFile(file)).equals(content)) return false; } catch { /* new file */ }
  await writeAtomic(file, content);
  return true;
}

async function listFiles(dir, rel = '') {
  let entries;
  try { entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await listFiles(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out;
}

/**
 * Copy the files of a house's assets/ folder (textures, photos under the plan) into target; returns the relative names.
 * prune: remove what target has and the house no longer does (RF8: a deleted photo must not stay readable without login).
 */
async function mirrorAssets(from, to, { prune = false } = {}) {
  const names = await listFiles(from);
  for (const n of names) await writeIfChanged(path.join(to, ...n.split('/')), await fs.readFile(path.join(from, ...n.split('/'))));
  if (prune) {
    const have = new Set(names);
    for (const n of await listFiles(to)) if (!have.has(n)) await fs.rm(path.join(to, ...n.split('/')), { force: true });
  }
  return names;
}

/** The storage states in which its houses cannot be seen right now (a share not mounted, a folder gone): keep their copies. */
const UNREACHABLE = new Set(['offline', 'error']);
const MANIFEST = '.published.json';     // locations/.published.json: which storage each published house came from

/**
 * The publisher. registry: the Registry (houses(), load(), find(), events 'changed' and 'houses'); hub: the HA hub
 * (bridge(name)) used to register the resource, or null; root: the app folder; target: the folder to publish to.
 * glb: the server's GLB cache (createGlbCache(): ensure(), read()); with it the models of every library object of a house are built
 * and published next to the house. Without it nothing is built and no glb/ folder is written.
 */
export function createPublisher({ registry, hub = null, glb = null, root, target, connection = BUILTIN_CONNECTION, log = console.log, debounceMs = 1000, timers = { set: setTimeout, clear: clearTimeout } }) {
  let timer = null, running = null, again = false, registered = null, warned = false, warnedStale = false, stopped = false;

  /**
   * Builds (or finds in the cache) the model of every blueprint object of a house and writes it to <dir>/<hash>.glb, with
   * index.json mapping assetKey(object) to { hash, size, light, colour }. An object that cannot be built is skipped, listed in
   * summary.skipped; the others are still published. Files the index no longer names are removed. Returns how many are published.
   */
  async function publishModels(houseId, model, houseDir, dir, summary) {
    const index = {};
    for (const level of model.levels || []) {
      for (const o of level.objects || []) {
        if (o.kind !== 'asset' || !o.blueprint) continue;
        const key = assetKey(o);
        if (key in index) continue;                                  // two objects with the same settings share one model
        try {
          const built = await glb.ensure({ houseDir, blueprint: o.blueprint, params: o.params, partMaterials: o.partMaterials });
          const bytes = await glb.read(built.hash);
          if (!bytes) throw new Error('the built file is missing from the cache');
          await writeIfChanged(path.join(dir, `${built.hash}.glb`), bytes);
          index[key] = { hash: built.hash, size: built.size, light: built.light ?? null, colour: built.colour ?? null };
        } catch (e) {
          summary.skipped.push(`${houseId}/${o.id}: ${e.message}`);
          if (e.status === 503 && !warnedStale) { warnedStale = true; log(`Plantern card: library objects are not published: ${e.message}`); }
        }
      }
    }
    const sorted = Object.fromEntries(Object.keys(index).sort().map(k => [k, index[k]]));   // canonical: it only changes when an object does
    await writeIfChanged(path.join(dir, 'index.json'), Buffer.from(JSON.stringify(sorted, null, 2) + '\n'));
    const named = new Set(Object.values(index).map(i => `${i.hash}.glb`));
    for (const f of await listFiles(dir)) if (f.endsWith('.glb') && !named.has(f)) await fs.rm(path.join(dir, f), { force: true });
    return Object.keys(index).length;
  }

  async function publish() {
    const summary = { files: 0, houses: [], skipped: [], resource: 'none', models: 0 };
    // 1. the card's modules
    const closure = await importClosure(CARD_ENTRY, root), hash = crypto.createHash('sha1').update(`mirror-format-${MIRROR_FORMAT}`);
    const files = [...closure, ...THREE_FILES], sources = new Map();
    for (const rel of files) {
      const data = await fs.readFile(path.join(root, ...rel.split('/')));
      hash.update(rel).update(data);
      sources.set(rel, data);
    }
    const version = hash.digest('hex').slice(0, 10);
    for (const [rel, source] of sources) {
      const data = rel.endsWith('.js') ? Buffer.from(versionImports(rewriteThreeImports(rel, source.toString('utf8')), version)) : source;
      await writeIfChanged(path.join(target, ...rel.split('/')), data);
    }
    summary.files = files.length;
    for (const dir of ['src', 'vendor']) {
      for (const rel of await listFiles(path.join(target, dir))) if (!files.includes(`${dir}/${rel}`)) await fs.rm(path.join(target, dir, ...rel.split('/')), { force: true });
    }
    // 1b. the design library's materials and their textures: the card's wall looks read them (object-designs/ under the root)
    const libraryData = await fs.readFile(path.join(root, 'object-designs', 'materials', 'library.json')).catch(() => null);
    if (libraryData) await writeIfChanged(path.join(target, 'object-designs', 'materials', 'library.json'), libraryData);
    await mirrorAssets(path.join(root, 'object-designs', 'textures'), path.join(target, 'object-designs', 'textures'));
    // 2. the houses
    await registry.ready;
    const houses = registry.houses(), listed = [], keep = new Set();
    // what was published before: the index (names and paths) and which storage each house came from
    const readJson = async f => { try { return JSON.parse(await fs.readFile(path.join(target, 'locations', f), 'utf8')); } catch { return null; } };
    const before = new Map(((await readJson('index.json'))?.locations || []).map(l => [l.id, l]));
    const cameFrom = (await readJson(MANIFEST)) || {}, nowFrom = {};
    const carry = id => { if (before.has(id) && !listed.some(l => l.id === id)) listed.push(before.get(id)); };
    for (const h of houses) {
      keep.add(h.id);
      if (h.store) nowFrom[h.id] = h.store;
      try {
        const loaded = await registry.load(h.id), loc = JSON.parse(loaded.location.text);
        const dir = path.join(target, 'locations', h.id);
        await writeIfChanged(path.join(dir, 'location.json'), Buffer.from(loaded.location.text));
        await writeIfChanged(path.join(dir, loc.model || 'model.json'), Buffer.from(loaded.model.text));
        const src = registry.find(h.id)?.house?.dir;
        if (src) await mirrorAssets(path.join(src, 'assets'), path.join(dir, 'assets'), { prune: true });
        if (glb) summary.models += await publishModels(h.id, JSON.parse(loaded.model.text), src, path.join(dir, 'glb'), summary);
        listed.push({ id: h.id, name: h.name || h.id, path: `${h.id}/` });
        summary.houses.push(h.id);
      } catch (e) { summary.skipped.push(`${h.id}: ${e.message}`); carry(h.id); }   // its old copy stays, and stays listed
    }
    // houses that are gone (or hidden) disappear from /local too, but not those whose storage cannot be seen right now (RF8):
    // an unmounted share lists no houses, and its houses come back when it does
    const stores = new Map((registry.stores || []).map(st => [st.id, st]));
    try {
      for (const e of await fs.readdir(path.join(target, 'locations'), { withFileTypes: true })) {
        if (!e.isDirectory() || keep.has(e.name)) continue;
        const st = stores.get(cameFrom[e.name]);
        if (st && UNREACHABLE.has(st.status?.state)) { nowFrom[e.name] = st.id; carry(e.name); summary.skipped.push(`${e.name}: its storage is ${st.status.state}, the copy is kept`); continue; }
        await fs.rm(path.join(target, 'locations', e.name), { recursive: true, force: true });
      }
    } catch { /* nothing yet */ }
    await writeIfChanged(path.join(target, 'locations', 'index.json'), Buffer.from(JSON.stringify({ default: listed[0]?.id, locations: listed }, null, 2) + '\n'));
    await writeIfChanged(path.join(target, 'locations', MANIFEST), Buffer.from(JSON.stringify(nowFrom, null, 2) + '\n'));
    // 3. the dashboard resource
    const url = resourceUrl(version);
    if (registered !== url) {
      try {
        const bridge = hub && await hub.bridge(connection);
        if (!bridge || !(await connectWithin(bridge, 8000))) throw new Error('no connection to Home Assistant yet');
        summary.resource = await ensureResource(bridge, url);
        registered = url;
      } catch (e) {
        summary.resource = 'manual';
        if (!warned) { warned = true; log(`Plantern card: could not add it as a dashboard resource automatically (${e.message}). Add it yourself in Settings, Dashboards, three dots, Resources: URL ${url.split('?')[0]}, type JavaScript module.`); }
      }
    }
    return summary;
  }

  /** One publish at a time; a request that arrives meanwhile runs once more afterwards. */
  function run() {
    if (running) { again = true; return running; }
    running = publish().catch(e => { log(`Plantern card: publishing failed: ${e.message}`); return null; }).then(s => {
      running = null;
      if (s) log(`Plantern card published: ${s.files} files, houses ${s.houses.join(', ') || 'none'}${s.models ? `, ${s.models} library models` : ''}${s.skipped.length ? `; skipped ${s.skipped.join('; ')}` : ''}${s.resource === 'created' || s.resource === 'updated' ? `; dashboard resource ${s.resource}` : ''}.`);
      if (again && !stopped) { again = false; return run(); }
      return s;
    });
    return running;
  }
  const soon = () => { if (stopped) return; timers.clear(timer); timer = timers.set(run, debounceMs); timer?.unref?.(); };

  return {
    /** Publish now, and again after every change to a house. Resolves with the first publish's summary. */
    start() { registry.on('changed', soon); registry.on('houses', soon); return run(); },
    publish: run,
    stop() { stopped = true; timers.clear(timer); registry.off('changed', soon); registry.off('houses', soon); },
  };
}
