// Home Assistant connections kept by Plantern's server (roadmap 11, docs/archive/ha-11-12.md S2/S3).
// The URL is in <dataDir>/ha.json, the token in secrets.json under "ha:<name>"; the token never
// leaves the server (responses say only tokenSet). One bridge per connection, opened when first
// needed and kept open (tools/ha/bridge.js).
//   GET    /api/ha/connections              → { connections: [{ name, url, tokenSet, status, version }] }
//   PUT    /api/ha/connections/:name        { url, token? } (token omitted = keep the stored one, only for the stored address: RF2)
//   DELETE /api/ha/connections/:name
//   POST   /api/ha/connections/:name/test   { url?, token? } → { ok, version, entities } | { ok: false, error } (the stored token only with the stored address)
//   POST   /api/ha/connections/:name/rename { to, houses? } → { name, houses: [ids changed], failed: [{ id, error }] }
//   GET    /api/ha/:name/states[?entities=a,b] → { status, states: [HA state objects] } (connects on first use)
//   POST   /api/ha/:name/call               { domain, service, data?, target? } (only the domains the pages use)
//   GET    /api/ha/:name/camera/:entity      a camera's still image, through HA's camera proxy (docs/plans/devices.md DV11)
// Live: `ha` { connection, entity, state } and `ha-status` { connection, status } on /api/events.

import path from 'node:path';
import { EventEmitter } from 'node:events';
import { promises as fs, readFileSync } from 'node:fs';
import { loadSecrets, updateSecrets, writeAtomic, redact } from '../store/settings.js';
import { createHaBridge, connectWithin } from './bridge.js';
import { CALLABLE } from '../../src/ha/callable.js';

const NAME = /^[a-z0-9_]{1,40}$/;
const URL_OK = /^(https?|wss?):\/\/[^\s]+$/i;
const key = name => `ha:${name}`;
const bare = u => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
/** The stored token goes only to the stored address (decision 327, RF2): another address needs the token typed again. */
const ANOTHER_ADDRESS = 'the address changed: type the long-lived access token again (the stored one is only sent to the stored address)';
/** Service domains a page may call (toggling lamps and switches): one list with the pages (src/ha/callable.js, RF3). */
export { CALLABLE };

/** The add-on's own connection: HA's Supervisor proxy, signed in with SUPERVISOR_TOKEN (never stored or shown). Its name is an add-on option (connection_name). */
export const BUILTIN = 'home_assistant';
export const SUPERVISOR_URL = 'ws://supervisor/core/websocket';
/** The connection name from the add-on's options (/data/options.json): BUILTIN when it is missing or not a valid name (logged). */
export function connectionNameFromOptions(options, log = () => {}) {
  const v = options?.connection_name;
  if (v === undefined || v === null || v === '') return BUILTIN;
  if (typeof v === 'string' && NAME.test(v) && v !== 'connections') return v;
  log(`Plantern: the add-on option connection_name "${v}" is not a valid name (lowercase letters, digits and _); using ${BUILTIN}`);
  return BUILTIN;
}
/** Reads the add-on's options file; {} when there is none or it is not JSON. */
export function readAddonOptions(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}
/** { token, url, name } when running as an HA add-on (env has SUPERVISOR_TOKEN), else null. name: the built-in connection's name (options.connection_name, default home_assistant). */
export function supervisorFromEnv(env = process.env, { options = {}, log } = {}) {
  return env.SUPERVISOR_TOKEN ? { token: env.SUPERVISOR_TOKEN, url: env.PLANTERN_SUPERVISOR_URL || SUPERVISOR_URL, name: connectionNameFromOptions(options, log) } : null;
}

/** The connections and their bridges; emits 'state' { connection, entity, state } and 'status' { connection, status }. */
export function createHaHub({ dataDir, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, testTimeout = 8000, supervisor = null, handshakeMs, log = () => {} } = {}) {
  const builtin = supervisor ? (supervisor.name || BUILTIN) : null;       // the built-in connection's name
  const hub = new EventEmitter(), bridges = new Map(), file = path.join(dataDir, 'ha.json');
  hub.dataDir = dataDir;                                          // for masking secrets in error answers (haApi)
  const read = async () => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { connections: {} }; throw e; } };
  const write = conf => writeAtomic(file, JSON.stringify(conf, null, 2) + '\n');
  const stop = name => { bridges.get(name)?.close(); bridges.delete(name); };

  hub.builtin = builtin;
  const guardBuiltin = name => { if (supervisor && name === builtin) throw Object.assign(new Error('this connection belongs to the add-on and cannot be changed'), { status: 400 }); };
  hub.list = async () => {
    const conf = await read(), secrets = await loadSecrets(dataDir);
    // a stored connection with the built-in's name is shadowed by it: listed with shadowed: true, so the Settings page can say so and offer to remove it
    const own = Object.entries(conf.connections || {}).map(([name, c]) => {
      const shadowed = !!supervisor && name === builtin, b = shadowed ? null : bridges.get(name);
      return { name, url: c.url, tokenSet: !!secrets[key(name)]?.token, status: b?.status ?? 'idle', ...(shadowed ? { shadowed: true } : {}), ...(b?.haVersion ? { version: b.haVersion } : {}) };
    });
    if (!supervisor) return own;
    const b = bridges.get(builtin);
    return [{ name: builtin, url: 'Home Assistant (this add-on)', tokenSet: true, builtin: true, status: b?.status ?? 'idle', ...(b?.haVersion ? { version: b.haVersion } : {}) }, ...own];
  };
  hub.set = async (name, { url, token } = {}) => {
    guardBuiltin(name);
    if (!NAME.test(name || '') || name === 'connections') throw Object.assign(new Error('a connection name: lowercase letters, digits and _'), { status: 400 });
    if (!URL_OK.test(url || '')) throw Object.assign(new Error('the address must start with http://, https://, ws:// or wss://'), { status: 400 });
    const conf = await read(), before = conf.connections?.[name]?.url;
    if (!token && before && bare(before) !== bare(url) && (await loadSecrets(dataDir))[key(name)]?.token) throw Object.assign(new Error(ANOTHER_ADDRESS), { status: 400 });
    conf.connections = { ...(conf.connections || {}), [name]: { url: url.replace(/\/+$/, '') } };
    await write(conf);
    if (token) await updateSecrets(dataDir, s => { s[key(name)] = { token: String(token) }; });
    stop(name);                                                     // the next use connects with what is stored now
  };
  hub.remove = async name => {
    const conf = await read();
    if (!conf.connections?.[name]) guardBuiltin(name);                // the built-in has nothing stored; a stored one it shadows can go
    delete conf.connections?.[name];
    await write(conf);
    if ((await loadSecrets(dataDir))[key(name)]) await updateSecrets(dataDir, s => { delete s[key(name)]; });
    stop(name);
  };
  /**
   * Gives a stored connection another name: its address and token move to the new key (the new one first, then the old removed) and the old bridge is closed.
   * Refuses a bad name, the built-in connection (its name is the add-on option) and a name that is taken. Houses are not touched here (renameConnection does that).
   */
  hub.rename = async (from, to) => {
    guardBuiltin(from);
    if (!NAME.test(to || '') || to === 'connections') throw Object.assign(new Error('a connection name: lowercase letters, digits and _'), { status: 400 });
    if (supervisor && to === builtin) throw Object.assign(new Error(`"${to}" is the name of the add-on's own connection`), { status: 400 });
    const conf = await read();
    if (!conf.connections?.[from]) throw Object.assign(new Error(`no connection "${from}"`), { status: 404 });
    if (conf.connections[to]) throw Object.assign(new Error(`there is already a connection "${to}"`), { status: 409 });
    const secrets = await loadSecrets(dataDir);
    if (secrets[key(from)]) await updateSecrets(dataDir, s => { if (s[key(from)]) s[key(to)] = s[key(from)]; });
    conf.connections = { ...conf.connections, [to]: conf.connections[from] };
    await write(conf);
    delete conf.connections[from];
    await write(conf);
    if (secrets[key(from)]) await updateSecrets(dataDir, s => { delete s[key(from)]; });
    stop(from);
  };
  /** The bridge of a stored connection, connecting on first use (null when there is no such connection or token). */
  hub.bridge = async name => {
    if (bridges.has(name)) return bridges.get(name);
    let url, token;
    if (supervisor && name === builtin) ({ url, token } = supervisor);
    else {
      const c = (await read()).connections?.[name];
      url = c?.url; token = (await loadSecrets(dataDir))[key(name)]?.token;
    }
    if (!url || !token) return null;
    const b = createHaBridge({ url, token }, { WebSocketImpl, handshakeMs });
    bridges.set(name, b);
    let said;
    b.onStatus((status, detail) => {
      hub.emit('status', { connection: name, status });
      // in the log (the add-on's Log tab), so a connection that does not come up says why; the token never goes in
      const line = `Home Assistant connection "${name}": ${status}${detail ? ` (${redact(String(detail), { t: { token } })})` : ''}`;
      if (status && line !== said) { said = line; log(line); }
    });
    b.subscribe((entity, state) => hub.emit('state', { connection: name, entity, state }));
    b.connect().catch(() => {});
    return b;
  };
  /** Try an address and token (given, or the stored ones) without keeping the connection. */
  hub.test = async (name, { url, token } = {}) => {
    guardBuiltin(name);
    const c = (await read()).connections?.[name], secrets = await loadSecrets(dataDir);
    if (url && !token && c?.url && bare(url) !== bare(c.url) && secrets[key(name)]?.token) return { ok: false, error: ANOTHER_ADDRESS };
    if (url && !token && !c?.url) return { ok: false, error: 'give the address and a long-lived access token' };
    url ||= c?.url; token ||= secrets[key(name)]?.token;
    if (!url || !token) return { ok: false, error: 'give the address and a long-lived access token' };
    let b;
    try {
      b = createHaBridge({ url, token }, { WebSocketImpl });
      const ok = await connectWithin(b, testTimeout);
      if (ok) return { ok: true, version: b.haVersion, entities: b.states.size };
      return { ok: false, error: b.status === 'auth_invalid' ? 'Home Assistant refused the token' : `no answer from ${url} (is the address right, and reachable from this computer?)` };
    } catch (e) {
      return { ok: false, error: redact(e.message, { t: { token } }) };
    } finally { b?.close(); }
  };
  /**
   * A camera's still image (DV11): HA's REST camera proxy, `GET <base>/api/camera_proxy/<entity>` with the connection's
   * token, so the token never reaches a page. Resolves { type, body } (an image, at most 8 MB, within 10 s); throws with a
   * status otherwise. Only camera.* entities.
   */
  hub.cameraImage = async (name, entity) => {
    if (!/^camera\.[a-z0-9_]+$/.test(entity || '')) throw Object.assign(new Error('only camera.* entities'), { status: 400 });
    let url, token;
    if (supervisor && name === builtin) ({ url, token } = supervisor);
    else { url = (await read()).connections?.[name]?.url; token = (await loadSecrets(dataDir))[key(name)]?.token; }
    if (!url || !token) throw Object.assign(new Error(`no Home Assistant connection "${name}" with a token`), { status: 404 });
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetchImpl(`${restBase(url)}/api/camera_proxy/${entity}`, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: ctl.signal });
      if (!r.ok) throw Object.assign(new Error(`Home Assistant answered ${r.status} for ${entity}`), { status: r.status === 404 ? 404 : 502 });
      const type = r.headers.get('content-type') || '';
      if (!/^image\//.test(type)) throw Object.assign(new Error(`Home Assistant did not send an image for ${entity}`), { status: 502 });
      const body = Buffer.from(await r.arrayBuffer());
      if (body.length > 8 * 1024 * 1024) throw Object.assign(new Error('the image is larger than 8 MB'), { status: 502 });
      return { type, body };
    } catch (e) {
      if (e.status) throw e;
      throw Object.assign(new Error(ctl.signal.aborted ? `no image from Home Assistant within 10 s` : redact(e.message, { t: { token } })), { status: 502 });
    } finally { clearTimeout(timer); }
  };
  hub.close = () => { for (const name of [...bridges.keys()]) stop(name); };
  return hub;
}

/**
 * The REST address of a connection's stored address: an http(s) address as it is; a ws(s) address with its
 * /api/websocket (or the Supervisor's /websocket) taken off and http in place of ws.
 */
export function restBase(url) {
  const u = String(url).replace(/\/+$/, '');
  return /^wss?:/i.test(u) ? u.replace(/^ws/i, 'http').replace(/\/(api\/)?websocket$/i, '') : u;
}

/** Handle /api/ha/…; false when the path is not ours. helpers: { json, readJsonBody, writeGuard }. */
export async function haApi(hub, req, res, url, { json, readJsonBody, writeGuard, registry = null }) {
  const p = url.pathname;
  if (!p.startsWith('/api/ha/')) return false;
  try {
    if (req.method !== 'GET') { const bad = writeGuard(req); if (bad) return json(res, 403, { error: bad }), true; }
    if (p === '/api/ha/connections' && req.method === 'GET') return json(res, 200, { connections: await hub.list() }), true;
    const m = /^\/api\/ha\/connections\/([^/]+)(\/test|\/rename)?$/.exec(p);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (m[2] === '/rename' && req.method === 'POST') return json(res, 200, await renameConnection(hub, registry, name, await readJsonBody(req))), true;
      if (m[2] === '/test' && req.method === 'POST') return json(res, 200, await hub.test(name, await readJsonBody(req))), true;
      if (!m[2] && req.method === 'PUT') { await hub.set(name, await readJsonBody(req)); return json(res, 200, { ok: true }), true; }
      if (!m[2] && req.method === 'DELETE') { await hub.remove(name); return json(res, 200, { ok: true }), true; }
    }
    const cam = /^\/api\/ha\/([^/]+)\/camera\/([^/]+)$/.exec(p);
    if (cam && req.method === 'GET') {
      const img = await hub.cameraImage(decodeURIComponent(cam[1]), decodeURIComponent(cam[2]));
      res.writeHead(200, { 'Content-Type': img.type, 'Content-Length': img.body.length, 'Cache-Control': 'no-store' });
      res.end(img.body);
      return true;
    }
    const s = /^\/api\/ha\/([^/]+)\/(states|call)$/.exec(p);
    if (s) {
      const b = await hub.bridge(decodeURIComponent(s[1]));
      if (!b) return json(res, 404, { error: `no Home Assistant connection "${decodeURIComponent(s[1])}" with a token` }), true;
      await connectWithin(b, 5000);
      if (s[2] === 'states' && req.method === 'GET') {
        const want = url.searchParams.get('entities')?.split(',').filter(Boolean);
        return json(res, 200, { status: b.status, states: want ? want.map(id => b.getState(id)).filter(Boolean) : [...b.states.values()] }), true;
      }
      if (s[2] === 'call' && req.method === 'POST') {
        const { domain, service, data = {}, target = {} } = await readJsonBody(req);
        if (!CALLABLE.includes(domain) || !/^[a-z_]+$/.test(service || '')) return json(res, 400, { error: `only ${CALLABLE.join(', ')} services` }), true;
        if (b.status !== 'connected') return json(res, 503, { error: `Home Assistant is ${b.status}` }), true;
        await b.callService(domain, service, data, target);
        return json(res, 200, { ok: true }), true;
      }
    }
    return json(res, 404, { error: 'no such API' }), true;
  } catch (e) {
    // an error may quote a token (RF12): the stored ones, and the add-on's own
    const secrets = await loadSecrets(hub.dataDir).catch(() => ({}));
    json(res, e.status || 500, { error: redact(e.message, { ...secrets, supervisor: { token: process.env.SUPERVISOR_TOKEN } }) });
    return true;
  }
}

/** The houses on this server whose location.json names connection `name`: [{ id, name, readOnly }] (read-only storages included, they cannot be changed). */
export async function housesUsing(registry, name) {
  const out = [];
  for (const h of registry?.houses?.() || []) {
    try { const d = await registry.load(h.id); if (JSON.parse(d.location.text).integrations?.ha?.connection === name) out.push({ id: h.id, name: h.name, readOnly: !!d.readOnly }); } catch { /* unreadable: not ours to change */ }
  }
  return out;
}

/** Rename a stored connection; with houses: true also the houses that name it, through the registry's save (a git storage commits and pushes). */
export async function renameConnection(hub, registry, from, { to, houses = false } = {}) {
  const users = houses ? await housesUsing(registry, from) : [];
  await hub.rename(from, to);
  const changed = [], failed = [];
  for (const h of users) {
    try {
      if (h.readOnly) throw new Error('its storage is read-only');
      const d = await registry.load(h.id), loc = JSON.parse(d.location.text);
      loc.integrations.ha.connection = to;
      const r = await registry.save(h.id, 'location', loc, d.location.text);
      if (r.conflict) throw new Error('it was changed elsewhere meanwhile');
      changed.push(h.id);
    } catch (e) { failed.push({ id: h.id, error: e.message }); }
  }
  return { name: to, houses: changed, failed };
}
