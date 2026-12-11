// Which addresses Plantern's server answers to (decision 328, RF1, review S2 and S11). A web page on a name of its own
// that resolves to this computer (DNS rebinding) sends that name as Host, so a request is answered only when its Host is
// an address this server is known by:
//   - an IP address (a rebinding page cannot make the browser send an IP as Host), localhost;
//   - this computer's name, bare or with .local, .lan, .home, .home.arpa or .localdomain (letter case ignored);
//   - in the Home Assistant add-on also homeassistant and homeassistant.local;
//   - the names listed in `hosts` in settings.json in Plantern's settings folder (a name of your own, e.g. "plantern.example.com").
// Home Assistant's ingress passes on the browser's own Host (Nabu Casa, a domain of your own), so a request from the
// Supervisor itself (172.30.32.2, `DOCKER_IPV4_NETWORK_MASK[2]` in the Supervisor's source) is answered whatever its Host,
// in the add-on only: ingress needs a Home Assistant login, so a page cannot rebind to it. And every request, static files
// included, must come from your own network (isLocalAddress), as the API already had to.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';

export const SUPERVISOR_PEER = '172.30.32.2';
const SUFFIXES = ['', '.local', '.lan', '.home', '.home.arpa', '.localdomain'];

/** The host name of a Host header, lower case, without the port ("[::1]:3000" → "::1"); '' when there is none. */
export function hostOf(header) {
  const h = String(header || '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') > 0 ? h.indexOf(']') : undefined);
  return h.replace(/:\d+$/, '').replace(/\.$/, '');
}

/** The `hosts` list in settings.json ([] when there is none or it is not a list of names). */
export function readHosts(dataDir) {
  try {
    const list = JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8'))?.hosts;
    return Array.isArray(list) ? list.filter(x => typeof x === 'string').map(x => hostOf(x)).filter(Boolean) : [];
  } catch { return []; }
}

/**
 * A checker for requests: check(req) → null when it may be answered, else the reason (for the 403 and the log).
 * `isLocal(addr)` is the own-network test; `hostname` this computer's name; `addon` whether this is the add-on.
 */
export function createHostGuard({ hostname, addon = false, dataDir, isLocal }) {
  const own = new Set(['localhost']);
  const name = String(hostname || '').toLowerCase();
  if (name) for (const s of SUFFIXES) own.add(name + s);
  if (addon) for (const s of ['', '.local']) own.add('homeassistant' + s);
  let extra = dataDir ? readHosts(dataDir) : [];
  const known = h => isIP(h) !== 0 || own.has(h) || h.endsWith('.localhost') || extra.includes(h);
  const check = req => {
    const peer = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    if (!isLocal(peer)) return 'only from your own network';
    if (addon && peer === SUPERVISOR_PEER) return null;                            // Home Assistant's ingress
    const header = req.headers.host;
    if (header === undefined) return null;                                         // HTTP/1.0 without a Host: no name to rebind
    const h = hostOf(header);
    if (known(h)) return null;
    if (dataDir) { extra = readHosts(dataDir); if (known(h)) return null; }         // a name just added to settings.json
    return `Plantern does not answer to the address "${h}". Open it by this computer's IP address, ${name ? `${name}.local or ` : ''}localhost, or add "${h}" to "hosts" in settings.json in Plantern's settings folder.`;
  };
  check.names = () => [...own, ...extra];
  return check;
}
