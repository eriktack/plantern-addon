// The server's GLB cache (docs/archive/2026-10-14-object-templates.md, T4; decisions 185, 186, 189).
//
// A placed object names a blueprint (a built-in model of object-designs/models/ or a house's blueprints/<id>.json), its
// params and partMaterials. The server resolves the params, hashes everything the output depends on, builds the GLB when
// that hash is not cached, and keeps it in the settings folder (never in the house). A page asks for the hash and the size,
// then fetches the file, which never changes for that hash.
//
//   cache.ensure({ houseDir, blueprint, params, partMaterials }) → { hash, size }   (builds when needed)
//   cache.read(hash) → Buffer | null
//
// Errors are GlbError with the HTTP status to answer: 400 for a bad blueprint or bad params (the reason is the message),
// 404 for a blueprint that does not exist, 503 when the code that builds changed since the server started.

import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveParams } from '../../object-designs/lib/params.js';
import { parseHouseBlueprint, loadBlueprints } from '../../src/blueprints/load.js';
import { blueprintModule } from '../../src/blueprints/build.js';
import { renameRetry } from '../store/settings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESIGNS_DIR = path.resolve(HERE, '../../object-designs');
const SRC_DIR = path.resolve(HERE, '../../src');
const BLUEPRINT_ID = /^[a-z][a-z0-9-]*$/;
const HASH = /^[0-9a-f]{64}$/;
const sha = data => createHash('sha256').update(data).digest('hex');

export class GlbError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** JSON with sorted keys, so the same settings always give the same text. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** Every file below `dir` (relative paths, forward slashes), or none when the folder is missing. */
async function walk(dir, rel = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walk(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

// The files the cache writes, and the temporary ones it may leave behind (a half-written file of a stopped server).
const CACHE_FILE = /^[0-9a-f]{64}\.(glb|json)(\.tmp-\d+)?$/;

/**
 * The size limit of the cache in bytes, from `glbCacheLimitMB` in Plantern's settings.json (optional; null when there is
 * none or it is not a positive number). Read on every build, so a change needs no restart.
 */
export async function readCacheLimit(dataDir) {
  let settings;
  try { settings = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')); }
  catch { return null; }
  const mb = settings?.glbCacheLimitMB;
  return Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : null;
}

/**
 * The Node options the build thread gets: the server's own, without --input-type. A thread inherits them, and Node refuses
 * to load a thread's file with --input-type set (ERR_INPUT_TYPE_NOT_ALLOWED), so a server started with it (`node --input-type=module …`,
 * or in NODE_OPTIONS, see workerOptions()) built no object at all: every blueprint object was a red box.
 */
export function workerExecArgv(argv = process.execArgv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input-type') { i++; continue; }
    if (!argv[i].startsWith('--input-type=')) out.push(argv[i]);
  }
  return out;
}

/**
 * The thread's options. execArgv is given only when --input-type had to be taken out: without it a thread inherits the
 * server's options, which Node accepts, while a list that is given is checked flag by flag, and Node 24 under `node --test`
 * puts defaults into execArgv that a thread refuses (ERR_WORKER_INVALID_EXEC_ARGV; see startWorker()). NODE_OPTIONS
 * (which a thread reads too) loses --input-type as well.
 */
export function workerOptions(env = process.env, argv = process.execArgv) {
  const opts = {};
  const kept = workerExecArgv(argv);
  if (kept.length !== argv.length) opts.execArgv = kept;
  if (/--input-type/.test(env.NODE_OPTIONS || '')) {
    opts.env = { ...env, NODE_OPTIONS: workerExecArgv(env.NODE_OPTIONS.trim().split(/\s+/)).join(' ') };
  }
  return opts;
}

/** The flags a Worker refused, from its ERR_WORKER_INVALID_EXEC_ARGV message ("…invalid execArgv flags: --a=1, --b"). */
export function refusedFlags(message) {
  const list = /invalid execArgv flags?:\s*(.*)$/s.exec(String(message || ''))?.[1];
  // a flag's value may hold commas (a cipher list), so the list is split only before the next "--"
  return list ? list.split(/,\s*(?=--)/).map(f => f.trim()).filter(Boolean) : [];
}

/**
 * new Worker(url, options), and when Node refuses flags of the given execArgv, once more without them (and, should it
 * refuse again, with no execArgv of its own at all), so a default Node adds to execArgv never stops every build.
 */
export function startWorker(url, options = workerOptions(), WorkerImpl = Worker) {
  try { return new WorkerImpl(url, options); }
  catch (e) {
    if (e?.code !== 'ERR_WORKER_INVALID_EXEC_ARGV' || !options.execArgv) throw e;
    const refused = new Set(refusedFlags(e.message));
    try { return new WorkerImpl(url, { ...options, execArgv: options.execArgv.filter(a => !refused.has(a)) }); }
    catch (e2) {
      if (e2?.code !== 'ERR_WORKER_INVALID_EXEC_ARGV') throw e2;
      return new WorkerImpl(url, { ...options, execArgv: [] });
    }
  }
}

/**
 * The thread that builds (build-worker.js, decision 287): one at a time, in the order asked. Started on the first build,
 * it keeps the process alive only while it has work, and a crashed one is replaced on the next build.
 * A build that takes longer than timeoutMs ends the thread (RF10): that build fails with the reason, and the builds waiting
 * behind it are sent again to a fresh thread, so one model that never returns cannot block every later build.
 * run(job, textures) → { glb, size, colour, meta? }; a failed build rejects with its message.
 */
export function createBuilder({ workerUrl = new URL('./build-worker.js', import.meta.url), timeoutMs = 60000 } = {}) {
  let worker = null, nextId = 1, timer = null;
  const waiting = new Map();             // id → { job, resolve, reject }, in the order sent: the first one is being built
  const stopTimer = () => { clearTimeout(timer); timer = null; };
  // the build at the head of the queue has timeoutMs from when it started (when the one before it finished)
  const watchHead = () => {
    stopTimer();
    const head = waiting.keys().next();
    if (head.done) return;
    const id = head.value, w = worker;
    timer = setTimeout(() => {
      if (worker !== w || !waiting.has(id)) return;
      const stuck = waiting.get(id);
      waiting.delete(id);
      stuck.reject(new Error(`the build took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`));
      restart(w);
    }, timeoutMs);
    timer.unref?.();
  };
  // end thread w and send what still waits to a fresh one
  function restart(w) {
    if (worker === w) worker = null;
    w?.terminate().catch(() => {});
    if (!waiting.size) { stopTimer(); return; }
    start();
    for (const [id, x] of waiting) worker.postMessage({ ...x.job, id });
    worker.ref();
    watchHead();
  }
  function start() {
    const w = startWorker(workerUrl);
    worker = w;
    w.unref();
    w.on('message', m => {
      if (worker !== w) return;                                  // an answer from a thread already replaced
      const x = waiting.get(m.id);
      if (!x) return;
      waiting.delete(m.id);
      if (!waiting.size) { w.unref(); stopTimer(); } else watchHead();
      m.error !== undefined ? x.reject(new Error(m.error)) : x.resolve({ glb: Buffer.from(m.glb.buffer, m.glb.byteOffset, m.glb.byteLength), size: m.size, colour: m.colour, meta: m.meta });
    });
    // a thread that fails or ends by itself: everything it had fails (a crash is not retried); this thread's own events only
    const fail = e => {
      if (worker !== w) return;
      worker = null; stopTimer();
      for (const x of waiting.values()) x.reject(new Error(`the build stopped: ${e?.message || e}`));
      waiting.clear();
      w.terminate().catch(() => {});
    };
    w.on('error', fail);
    w.on('exit', code => fail(`its thread ended (${code})`));
  }
  return {
    run(job) {
      if (!worker) start();
      const id = nextId++;
      worker.ref();
      return new Promise((resolve, reject) => {
        waiting.set(id, { job, resolve, reject });
        worker.postMessage({ ...job, id });
        if (waiting.size === 1) watchHead();
      });
    },
    /** Stop the thread; builds still waiting fail (RF10: nobody waits for an answer that never comes). A later build starts a new one. */
    async close() {
      stopTimer();
      const w = worker; worker = null;
      for (const x of waiting.values()) x.reject(new Error('the builder was closed'));
      waiting.clear();
      await w?.terminate();
    },
  };
}

export function createGlbCache({ dir, designsDir = DESIGNS_DIR, srcDir = SRC_DIR, limitBytes = async () => null, builder = createBuilder() } = {}) {
  if (!dir) throw new Error('createGlbCache needs a folder');
  const building = new Map();            // hash → promise, so two requests for one object build it once
  const digests = new Map();             // a digest of a set of files, kept while their size and times do not change

  /** A digest of the given files ([base, rel]): their names and bytes, re-read only when a size or time changed. */
  async function digestOf(label, files) {
    const stats = await Promise.all(files.map(async ([base, rel]) => {
      const s = await fs.stat(path.join(base, rel)).catch(() => null);
      return `${rel}:${s ? `${s.size}:${s.mtimeMs}` : 'missing'}`;
    }));
    const signature = stats.join('|');
    const hit = digests.get(label);
    if (hit?.signature === signature) return hit.digest;
    const h = createHash('sha256');
    for (const [base, rel] of files) {
      h.update(`${rel}\0`);
      h.update(await fs.readFile(path.join(base, rel)).catch(() => 'missing'));
    }
    const digest = h.digest('hex');
    digests.set(label, { signature, digest });
    return digest;
  }

  /** The code that builds: lib/, the vendored jscad and the blueprint reader and interpreter. Loaded once, so a change needs a restart. */
  async function codeDigest() {
    const files = [
      ...(await walk(path.join(designsDir, 'lib'))).map(r => [designsDir, `lib/${r}`]),
      ...(await walk(path.join(designsDir, 'vendor/jscad'))).map(r => [designsDir, `vendor/jscad/${r}`]),
      // only the reader and the interpreter shape a GLB (not place.js and the like), so those are what a change must not slip past
      ...['blueprints/load.js', 'blueprints/build.js'].map(r => [srcDir, r]),
    ];
    return digestOf('code', files);
  }
  const started = codeDigest().catch(() => null);

  async function readLibrary() {
    try { return JSON.parse(await fs.readFile(path.join(designsDir, 'materials/library.json'), 'utf8')); }
    catch (e) { throw new GlbError(500, `the materials library cannot be read: ${e.message}`); }
  }

  /** The materials library and the texture files it names: they change without a restart. */
  async function dataDigest(library) {
    const textures = [...new Set(Object.values(library).map(e => e?.texture).filter(Boolean))].sort();
    return digestOf('data', [[designsDir, 'materials/library.json'], ...textures.map(t => [designsDir, t])]);
  }

  async function loadTextures(library) {
    const out = new Map();
    for (const entry of Object.values(library)) {
      const p = entry?.texture;
      if (!p || out.has(p)) continue;
      const bytes = await fs.readFile(path.join(designsDir, p)).catch(() => null);
      if (bytes) out.set(p, { bytes: new Uint8Array(bytes), mime: /\.png$/i.test(p) ? 'image/png' : 'image/jpeg' });
    }
    return out;
  }

  /** The blueprint a request names: { kind, text, model: { meta, build }, extraMaterials }. Built-in models win over house files. */
  async function findBlueprint(id, houseDir, library) {
    if (typeof id !== 'string' || !BLUEPRINT_ID.test(id)) throw new GlbError(400, 'blueprint must be a blueprint id (lowercase letters, digits and dashes)');
    const modelFile = path.join(designsDir, 'models', `${id}.js`);
    const builtIn = await fs.readFile(modelFile, 'utf8').catch(() => null);
    if (builtIn !== null) {
      // one module per version of the file, so an edited model is read again without restarting the server
      const model = await import(`${pathToFileURL(modelFile).href}?v=${sha(builtIn).slice(0, 16)}`).catch(e => { throw new GlbError(400, `the model "${id}" cannot be loaded: ${e.message}`); });
      return { kind: 'built-in', text: builtIn, model, extraMaterials: {}, source: { kind: 'built-in', file: modelFile, version: sha(builtIn).slice(0, 16) } };
    }
    const text = houseDir ? await fs.readFile(path.join(houseDir, 'blueprints', `${id}.json`), 'utf8').catch(() => null) : null;
    if (text === null) throw new GlbError(404, `there is no blueprint "${id}"`);
    const parsed = parseHouseBlueprint(text, { file: `${id}.json`, libraryNames: new Set(Object.keys(library)) });
    if (!parsed.ok) throw new GlbError(400, `the blueprint "${id}" is not valid: ${parsed.problems.join('; ')}`);
    return { kind: 'house', text, model: blueprintModule(parsed.json), extraMaterials: parsed.json.materials ?? {}, source: { kind: 'house', text, file: `${id}.json` } };
  }

  /** Resolve a request and its hash (decision 186) without building. */
  async function resolve({ houseDir, blueprint, params, partMaterials } = {}) {
    if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) throw new GlbError(400, 'params must be an object');
    if (partMaterials !== undefined && (typeof partMaterials !== 'object' || partMaterials === null || Array.isArray(partMaterials))) throw new GlbError(400, 'partMaterials must be an object');
    const library = await readLibrary();
    const found = await findBlueprint(blueprint, houseDir, library);
    let resolved;
    try { resolved = resolveParams(found.model.meta, { ...params, ...(partMaterials ? { partMaterials } : {}) }); }
    catch (e) { throw new GlbError(400, e.message); }
    const hash = sha(['plantern-glb-1', await codeDigest(), await dataDigest(library), found.kind, found.text, canonical(resolved)].join('\n'));
    return { hash, found, resolved, library };
  }

  /** The built model for a resolved request, on the builder thread: { glb, size, colour, meta? }; nothing is written. */
  async function buildOnly({ found, resolved, library }, { op = 'build', source } = {}) {
    if ((await started) !== (await codeDigest())) {
      throw new GlbError(503, 'the code that builds objects (object-designs/lib, the vendored jscad or src/blueprints/load.js and build.js) changed since the server started: restart Plantern');
    }
    const textures = [...await loadTextures(library)];
    try { return await builder.run({ op, model: found.source, resolved, library, extraMaterials: found.extraMaterials, textures, source }); }
    catch (e) { throw new GlbError(400, e.message); }
  }

  /**
   * Where a lit model’s light is, [x, y, z] in mm in the model’s own frame (AGENT_INSTRUCTIONS §3.3): its lightPoint() for the
   * resolved params. null for a model that has none, or when it fails (a light is an extra, the object is still built).
   */
  function lightOf(found, resolved) {
    if (typeof found.model?.lightPoint !== 'function') return null;
    try { const p = found.model.lightPoint(resolved); return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p.map(v => Math.round(v)) : null; }
    catch { return null; }
  }

  /**
   * The holes a model needs in what it is set into (decision 284, AGENT_INSTRUCTIONS §3.4): its cutout() for the resolved
   * params, [{ x, y, width, depth, radius }] in mm in its own frame, rounded to 0.1 mm. null for a model that has none, or
   * when it fails. Cheap and pure, so it is worked out on every answer, never kept in the cache note.
   */
  function cutoutOf(found, resolved) {
    if (typeof found.model?.cutout !== 'function') return null;
    const r1 = v => Math.round(v * 10) / 10;
    try {
      const list = found.model.cutout(resolved);
      if (!Array.isArray(list)) return null;
      const holes = list.filter(h => ['x', 'y', 'width', 'depth'].every(k => Number.isFinite(h?.[k])) && h.width > 0 && h.depth > 0);
      // none is null, so an object that needs no hole (a fridge of a model with a hob) stores nothing
      return holes.length ? holes.map(h => ({ x: r1(h.x), y: r1(h.y), width: r1(h.width), depth: r1(h.depth), radius: r1(Number.isFinite(h.radius) ? h.radius : 0) })) : null;
    } catch { return null; }
  }

  /** The height of a model above its bottom that rests on what it is set into (its rest()), rounded to 0.1 mm; null when it has none. */
  function restOf(found, resolved) {
    if (typeof found.model?.rest !== 'function') return null;
    try { const v = found.model.rest(resolved); return Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : null; } catch { return null; }
  }

  /** The niches a model has for appliances (its niches()), each { kind, x, y, z, width, depth, height, front } rounded to 0.1 mm; null when none. */
  function nichesOf(found, resolved) {
    if (typeof found.model?.niches !== 'function') return null;
    const r1 = v => Math.round(v * 10) / 10;
    try {
      const list = (found.model.niches(resolved) || []).filter(n => ['x', 'y', 'z', 'width', 'depth', 'height', 'front'].every(k => Number.isFinite(n?.[k])));
      return list.length ? list.map(n => ({ kind: String(n.kind ?? ''), ...Object.fromEntries(['x', 'y', 'z', 'width', 'depth', 'height', 'front'].map(k => [k, r1(n[k])])) })) : null;
    } catch { return null; }
  }

  async function build(r, blueprint) {
    const { hash } = r;
    const { glb, size, colour } = await buildOnly(r);                      // colour: the footprint's colour in the Editor's plan (PF14)
    const light = lightOf(r.found, r.resolved);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${hash}.glb.tmp-${process.pid}`);
    await fs.writeFile(tmp, glb);
    await renameRetry(tmp, path.join(dir, `${hash}.glb`));
    // the entry is complete once its note exists, so a half-written one is never answered
    const noteTmp = path.join(dir, `${hash}.json.tmp-${process.pid}`);
    await fs.writeFile(noteTmp, JSON.stringify({ blueprint, size, light, colour, built: new Date().toISOString() }) + '\n');
    await renameRetry(noteTmp, path.join(dir, `${hash}.json`));
    await prune(hash).catch(() => { /* a failed clean-up must not fail the build that succeeded */ });
    return { hash, size, light, colour, cutout: cutoutOf(r.found, r.resolved), rest: restOf(r.found, r.resolved), niches: nichesOf(r.found, r.resolved) };
  }

  /**
   * Keeps the cache under its limit: the oldest-built objects go first (reading one does not count as use), never the
   * one just built (`keep`). Does nothing without a limit.
   */
  async function prune(keep) {
    const limit = await limitBytes();
    if (!limit) return;
    const entries = [];
    for (const name of await fs.readdir(dir).catch(() => [])) {
      const m = /^([0-9a-f]{64})\.glb$/.exec(name);
      if (!m) continue;
      const glb = await fs.stat(path.join(dir, name)).catch(() => null);
      if (!glb) continue;
      const note = await fs.stat(path.join(dir, `${m[1]}.json`)).catch(() => null);
      entries.push({ hash: m[1], bytes: glb.size + (note?.size ?? 0), time: glb.mtimeMs });
    }
    let total = entries.reduce((sum, e) => sum + e.bytes, 0);
    for (const e of entries.sort((a, b) => a.time - b.time)) {
      if (total <= limit) break;
      if (e.hash === keep) continue;
      await fs.rm(path.join(dir, `${e.hash}.glb`), { force: true }).catch(() => {});
      await fs.rm(path.join(dir, `${e.hash}.json`), { force: true }).catch(() => {});
      total -= e.bytes;
    }
  }

  return {
    dir,

    /**
     * Every blueprint a house can use: the built-in models and the house's blueprints/*.json, as loadBlueprints() lists them
     * ({ blueprints: [{ id, source, meta, json? }], refused }). For the Objects page and the validator (decision 188).
     */
    async list(houseDir) {
      const library = await readLibrary();
      const files = await fs.readFile(path.join(designsDir, 'models/index.json'), 'utf8').then(t => JSON.parse(t).models, () => []);
      const builtIn = [];
      for (const f of files) {
        const file = path.join(designsDir, 'models', f);
        const text = await fs.readFile(file, 'utf8').catch(() => null);
        if (text === null) continue;
        try { builtIn.push(await import(`${pathToFileURL(file).href}?v=${sha(text).slice(0, 16)}`)); } catch { /* a model that cannot load is not offered */ }
      }
      const house = [];
      for (const name of houseDir ? await fs.readdir(path.join(houseDir, 'blueprints')).catch(() => []) : []) {
        if (!name.endsWith('.json')) continue;
        const text = await fs.readFile(path.join(houseDir, 'blueprints', name), 'utf8').catch(() => null);
        if (text !== null) house.push({ file: name, text });
      }
      const listed = loadBlueprints({ builtIn, house, libraryNames: new Set(Object.keys(library)) });
      // a model with a lightPoint() gives light: the Add menu marks it (openings-and-lit-objects LA5)
      const lit = new Set(builtIn.filter(m => typeof m.lightPoint === 'function').map(m => m.meta?.id));
      return { ...listed, blueprints: listed.blueprints.map(b => (b.source === 'built-in' && lit.has(b.id) ? { ...b, light: true } : b)) };
    },

    /** The hash a request would have, without building it. */
    async key(request) { return (await resolve(request)).hash; },

    /**
     * The files of an exported asset (decision 225): the GLB the placed object uses and its meta.json (assetMeta: the size,
     * the parameters and the parts). Built now, not cached, since it is written into the house's own assets/ folder.
     */
    async exportAsset(request) {
      const r = await resolve(request);
      const { glb, meta } = await buildOnly(r, { op: 'export', source: `${r.found.kind}: ${request.blueprint}` });
      return { glb, meta, size: meta.size };
    },

    /** The hash and size of the request's GLB, built (and cached) when it is not there yet. */
    async ensure(request) {
      const r = await resolve(request);
      try {
        // both files: a pruned object has neither, and a half-removed one must not be answered
        const note = JSON.parse(await fs.readFile(path.join(dir, `${r.hash}.json`), 'utf8'));
        await fs.access(path.join(dir, `${r.hash}.glb`));
        // an entry from before the light point or the main colour was kept lacks that field: it is built again once, which writes it
        if (HASH.test(r.hash) && Array.isArray(note.size) && 'light' in note && 'colour' in note) return { hash: r.hash, size: note.size, light: note.light, colour: note.colour, cutout: cutoutOf(r.found, r.resolved), rest: restOf(r.found, r.resolved), niches: nichesOf(r.found, r.resolved) };
      } catch { /* not cached */ }
      if (!building.has(r.hash)) building.set(r.hash, build(r, request.blueprint).finally(() => building.delete(r.hash)));
      return building.get(r.hash);
    },

    /** Stops the builder thread (a server that closes; tests). */
    close() { return builder.close(); },

    /** The GLB bytes for a hash, or null. */
    async read(hash) {
      if (!HASH.test(hash)) return null;
      return fs.readFile(path.join(dir, `${hash}.glb`)).catch(() => null);
    },

    /**
     * Removes every cached object (the *Clear cache* button). Only the cache's own files are touched. Objects are built
     * again the next time they are asked for. Answers how many objects and bytes went.
     */
    async clear() {
      let objects = 0, bytes = 0;
      for (const name of await fs.readdir(dir).catch(() => [])) {
        if (!CACHE_FILE.test(name)) continue;
        const s = await fs.stat(path.join(dir, name)).catch(() => null);
        if (!s) continue;
        await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
        bytes += s.size;
        if (name.endsWith('.glb')) objects++;
      }
      return { objects, bytes };
    },
  };
}
