// Local dev server: static files plus ONE write endpoint, so the capture editor and the phone wizard
// can save the house (locations/**/*.json) without a browser folder picker. No dependencies.
//
//   POST /api/glb · GET /api/glb/<hash>   the GLB of a placed blueprint, built and cached here (tools/blueprints/)
//   GET  /api/info            → { plantern: true, save: true }          (pages use this to detect saving)
//   POST /api/save            { path, value, expectedBefore? } → { ok, path }
//        path: relative, below locations/, .json only (same rules as src/model/save.js)
//        value: the JSON to write, formatted with formatJson() (canonical)
//        expectedBefore: text the page loaded; 409 if the file on disk differs (Syncthing, other editor)
//
// Meant for your own network: writes are accepted only from loopback/private addresses, only from
// same-origin pages, only as application/json, only inside locations/. Not for the public internet.

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { gzipSync } from 'node:zlib';
import { checkWritablePath } from '../src/model/save.js';
import { formatJson } from '../src/model/format.js';
import { Registry } from './store/registry.js';
import { defaultDataDir, renameRetry, redact } from './store/settings.js';
import { houseApi, readJsonBody, sameOrigin, writeGuard } from './store/api.js';
import { createHaHub, haApi, supervisorFromEnv, readAddonOptions } from './ha/api.js';
import { createPublisher, publishDir } from './ha/publish.js';
import { createGlbCache, readCacheLimit } from './blueprints/cache.js';
import { glbApi } from './blueprints/api.js';
import { libraryApi } from './library/api.js';
import { terrainApi } from './terrain/api.js';
import { createHostGuard } from './hosts.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8',
};
const MAX_BODY = 5 * 1024 * 1024;

/** Loopback or private-network peer (IPv4, IPv6, IPv4-mapped). */
export function isLocalAddress(addr = '') {
  const a = addr.replace(/^::ffff:/, '');
  if (a === '::1' || a.startsWith('127.') || a.startsWith('10.') || a.startsWith('192.168.') || a.startsWith('169.254.')) return true;
  const m = a.match(/^172\.(\d+)\./);
  if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe80:/i.test(a);
}

const send = (res, status, body, headers = {}) => {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Cache-Control': 'no-store', ...(isObj ? { 'Content-Type': 'application/json; charset=utf-8' } : {}), ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
};

const norm = t => String(t).replace(/\r\n/g, '\n');
const url0 = req => { try { return new URL(req.url, 'http://x'); } catch { return new URL('http://x/'); } };

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('request too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleSave(root, req, res) {
  if (!isLocalAddress(req.socket.remoteAddress)) return send(res, 403, { error: 'saving is only allowed from your own network' });
  if (!sameOrigin(req)) return send(res, 403, { error: 'cross-origin save refused' });
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'send application/json' });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'malformed JSON body' }); }
  const rel = body?.path, bad = checkWritablePath(rel);
  if (bad) return send(res, 400, { error: bad });
  if (body.value === undefined || typeof body.value !== 'object' || body.value === null) return send(res, 400, { error: 'value must be a JSON object or array' });
  const file = path.resolve(root, ...rel.split('/'));
  if (!file.startsWith(path.resolve(root, 'locations') + path.sep)) return send(res, 400, { error: 'path escapes locations/' });
  let current = null;
  try { current = await fs.readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return send(res, 500, { error: e.message }); }
  if (body.expectedBefore !== undefined && current !== null && norm(current) !== norm(body.expectedBefore)) {
    return send(res, 409, { error: `${rel} changed on disk since it was loaded; reload the page before saving (Syncthing or another editor?)` });
  }
  const text = formatJson(body.value);
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, text, 'utf8');
    await renameRetry(tmp, file);                                // atomic: a reader never sees half a file
  } catch (e) { return send(res, 500, { error: `could not write ${rel}: ${e.message}` }); }
  send(res, 200, { ok: true, path: rel });
}

async function handleStatic(root, req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(res, 400, 'bad url'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(root, '.' + rel);
  const base = path.resolve(root);
  if (file !== base && !file.startsWith(base + path.sep)) return send(res, 403, 'forbidden');
  const relParts = path.relative(base, file).split(path.sep);
  // Windows opens ".GIT" and ".git." as .git, so the name is compared the way the file system reads it
  const top = relParts[0].toLowerCase().replace(/[. ]+$/, '');
  if (top === '.git' || top === 'node_modules') return send(res, 404, 'not found');
  try {
    let target = file;
    // clean URLs: /wizard → wizard.html (old links and bookmarks keep working)
    if (!path.extname(file) && !(await fs.stat(file).then(s => s.isFile(), () => false))) target = file + '.html';
    const st = await fs.stat(target);
    if (!st.isFile()) throw new Error('not a file');
    // decision 327 (RF4): the browser keeps the file and asks each time whether it changed (an edited file still shows at
    // once), answered 304 while size and time are the same; text is sent gzipped when the browser takes it (HA's ingress
    // strips Accept-Encoding and compresses at its own border, so there only the 304s count)
    const ext = path.extname(target).toLowerCase(), etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (fresh(req.headers['if-none-match'], etag)) { res.writeHead(304, headers); return res.end(); }
    let data = await fs.readFile(target);
    if (COMPRESS.has(ext) && data.length > 1024 && /\bgzip\b/i.test(req.headers['accept-encoding'] || '')) {
      data = gzipped(target, etag, data); headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = data.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch { send(res, 404, 'not found'); }
}

const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.md']);
/** Whether an If-None-Match header names this ETag (a list, weak or strong, or *). */
export const fresh = (header, etag) => !!header && (header.trim() === '*' || header.split(',').some(t => t.trim().replace(/^W\//, '') === etag.replace(/^W\//, '')));
// gzipped files by path, kept while their ETag is the same; at most GZ_MAX of them (the oldest goes first)
const gzCache = new Map(), GZ_MAX = 400;
function gzipped(file, etag, data) {
  const hit = gzCache.get(file);
  if (hit?.etag === etag) return hit.data;
  const out = gzipSync(data, { level: 6 });
  gzCache.delete(file); gzCache.set(file, { etag, data: out });
  if (gzCache.size > GZ_MAX) gzCache.delete(gzCache.keys().next().value);
  return out;
}

/**
 * Build the (not yet listening) server for the app folder. dataDir: Plantern's settings folder (its
 * storages and their secrets; default per platform, see store/settings.js; tests pass a temporary one).
 */
export function createPlanternServer(root, { env = process.env, dataDir = defaultDataDir(env), WebSocketImpl, fetchImpl, publishTo = publishDir(env), publishDebounce, publishTimers, watch = true } = {}) {
  const registry = new Registry({ appRoot: root, dataDir, watch });
  // as an add-on, the built-in connection is named by the add-on's configuration (connection_name in /data/options.json, default home_assistant)
  const supervisor = supervisorFromEnv(env, { options: env.SUPERVISOR_TOKEN ? readAddonOptions(env.PLANTERN_OPTIONS || path.join(dataDir, 'options.json')) : {}, log: m => console.log(m) });
  const ha = createHaHub({ dataDir, supervisor, log: m => console.log(m), ...(WebSocketImpl ? { WebSocketImpl } : {}), ...(fetchImpl ? { fetchImpl } : {}) });       // Home Assistant connections (tools/ha/)
  const glb = createGlbCache({ dir: path.join(dataDir, 'glb-cache'), limitBytes: () => readCacheLimit(dataDir) });   // built GLBs of placed objects, in the settings folder; limit in settings.json
  registry.ready.catch(e => console.error(`Plantern settings (${dataDir}): ${e.message}`));
  // RF1 (decision 328): only from your own network, and only by an address this server is known by (tools/hosts.js)
  const hostGuard = createHostGuard({ hostname: os.hostname(), addon: !!supervisor, dataDir, isLocal: isLocalAddress }), refused = new Set();
  const server = http.createServer(async (req, res) => {
    try {
      const why = hostGuard(req);
      if (why) {
        const key = `${req.socket.remoteAddress} ${req.headers.host}`;
        if (!refused.has(key) && refused.size < 100) { refused.add(key); console.log(`Plantern refused a request from ${req.socket.remoteAddress} to "${req.headers.host}": ${why}`); }
        return send(res, 403, url0(req).pathname.startsWith('/api/') ? { error: why } : why, url0(req).pathname.startsWith('/api/') ? {} : { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/info' && req.method === 'GET') return send(res, 200, { plantern: true, save: true, stores: true, addon: !!supervisor, host: os.hostname(), builtinConnection: ha.builtin ?? null });
      if (await haApi(ha, req, res, url, { json: send, readJsonBody, writeGuard, registry })) return;
      if (await glbApi(glb, registry, req, res, url)) return;
      if (await libraryApi(req, res, url, { addon: !!supervisor })) return;
      if (await terrainApi(req, res, url, { dataDir, json: send, readJsonBody, writeGuard })) return;
      if (await houseApi(registry, req, res, url, { ha })) return;
      if (url.pathname === '/api/save') return req.method === 'POST' ? await handleSave(root, req, res) : send(res, 405, { error: 'POST only' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
      await handleStatic(root, req, res);
    } catch (e) { send(res, 500, { error: redact(e.message, { ...registry.secrets, env: { token: env.SUPERVISOR_TOKEN } }) }); }   // RF12
  });
  // As an add-on: mirror the Lovelace card and the houses to /config/www/plantern (tools/ha/publish.js, S15)
  let publisher = null;
  if (publishTo) {
    publisher = createPublisher({ registry, hub: ha, glb, root, target: publishTo, ...(ha.builtin ? { connection: ha.builtin } : {}), ...(publishDebounce ? { debounceMs: publishDebounce } : {}), ...(publishTimers ? { timers: publishTimers } : {}) });
    const explicit = publishTo !== publishDir({ SUPERVISOR_TOKEN: env.SUPERVISOR_TOKEN });
    // the default folder is inside the add-on's /config mapping: without the mapping there is nothing to publish to
    const mapped = explicit ? Promise.resolve() : fs.access(path.dirname(path.dirname(publishTo)));
    server.published = mapped.then(() => publisher.start(), () => { console.log('Plantern card: the add-on has no access to the Home Assistant config folder (/homeassistant or /config), so the card is not published. Check the add-on is up to date.'); publisher = null; });
  }
  server.registry = registry; server.glb = glb; server.ha = ha; server.publisher = () => publisher;
  server.on('close', () => { publisher?.stop(); registry.close(); ha.close(); });
  return server;
}
