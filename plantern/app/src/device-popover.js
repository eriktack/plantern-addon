// The device popover (docs/plans/devices.md DV10, DV11): a small card by a device on the plan with its state from Home
// Assistant, its extra sensors, its own values and, for a camera, a still image through Plantern's server (refreshed every
// 10 s while open). The content is deviceInfo() (src/ha/device-info.js); this module only draws it. Used by the viewer and
// the Editor. Closed with ×, Esc or a click elsewhere.

const CSS = `
.devpop{position:absolute;z-index:30;min-width:220px;max-width:min(340px,calc(100% - 16px));background:#1d2128;color:#e6ebf3;border:1px solid #3a404b;border-radius:10px;box-shadow:0 6px 24px #0008;font:13px/1.35 system-ui,sans-serif;padding:10px 12px}
.devpop h3{margin:0 26px 2px 0;font-size:14px}
.devpop .noun{color:#8b93a1;font-size:12px}
.devpop .st{display:inline-flex;align-items:center;gap:6px;margin:6px 0 4px}
.devpop .dot{width:9px;height:9px;border-radius:50%;background:#6b7482}
.devpop .dot.online{background:#3fbf5f}.devpop .dot.offline{background:#e5534b}.devpop .dot.unknown{background:#e8c33a}
.devpop table{border-collapse:collapse;width:100%;margin-top:4px}
.devpop td{padding:2px 0;vertical-align:top}.devpop td:first-child{color:#8b93a1;padding-right:10px;white-space:nowrap}
.devpop .ent{color:#6b7482;font-size:11px}
.devpop .x{position:absolute;top:4px;right:6px;background:none;border:0;color:#8b93a1;font-size:18px;cursor:pointer;min-width:32px;min-height:32px}
.devpop .snap{margin-top:8px;width:100%;border-radius:6px;background:#000;min-height:40px;display:block}
.devpop .snapnote{color:#8b93a1;font-size:12px;margin-top:6px}
.devpop .facts{border-top:1px solid #2b303a;margin-top:6px;padding-top:4px}
`;

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * container: the positioned element over the plan. opts: { cameraUrl(entity) → url | null (null: no image, the reason in
 * cameraNote), cameraNote, onClose() }. Returns { open(fx, info, ev), update(info), close(), openId() }.
 */
export function createDevicePopover(container, { cameraUrl = () => null, cameraNote = '', onClose = () => {} } = {}) {
  const doc = container.ownerDocument;
  if (!doc.getElementById('devpop-css')) { const st = doc.createElement('style'); st.id = 'devpop-css'; st.textContent = CSS; doc.head.append(st); }
  let box = null, id = null, timer = null, img = null;

  const rows = list => list.map(r => `<tr><td>${esc(r.label)}</td><td>${esc(r.value)}${r.entity ? `<div class="ent">${esc(r.entity)}</div>` : ''}</td></tr>`).join('');
  const body = info => `<button class="x" type="button" aria-label="Close">×</button>
    <h3>${esc(info.title)}</h3><div class="noun">${esc(info.noun)}</div>
    <div class="st"><span class="dot ${esc(info.status)}"></span>${esc(info.statusText)}</div>
    ${info.rows.length ? `<table>${rows(info.rows)}</table>` : ''}
    ${info.facts.length ? `<table class="facts">${rows(info.facts)}</table>` : ''}
    <div class="cam"></div>`;

  function snapshot(info) {
    const cam = box.querySelector('.cam');
    clearInterval(timer); timer = null; img = null;
    if (!info.camera) return;
    const url = cameraUrl(info.camera);
    if (!url) { cam.innerHTML = `<div class="snapnote">${esc(cameraNote || 'The camera image needs Plantern\'s server.')}</div>`; return; }
    img = doc.createElement('img');
    img.className = 'snap'; img.alt = `Still image from ${info.camera}`;
    img.onerror = () => { cam.innerHTML = '<div class="snapnote">No image from Home Assistant.</div>'; clearInterval(timer); };
    const load = () => { img.src = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`; };
    load();
    cam.append(img);
    timer = setInterval(load, 10000);
  }

  function place(ev) {
    const r = container.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let x = (ev?.clientX ?? r.left + r.width / 2) - r.left + 14, y = (ev?.clientY ?? r.top + r.height / 2) - r.top - 20;
    if (x + w > r.width - 8) x = Math.max(8, x - w - 28);
    if (y + h > r.height - 8) y = Math.max(8, r.height - h - 8);
    box.style.left = `${Math.max(8, x)}px`; box.style.top = `${Math.max(8, y)}px`;
  }

  const onKey = e => { if (e.key === 'Escape') close(); };
  const onDown = e => { if (box && !box.contains(e.target) && !e.target.closest?.('.device')) close(); };

  function open(fx, info, ev) {
    close(true);
    id = fx.id;
    box = doc.createElement('div');
    box.className = 'devpop'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', info.title);
    box.innerHTML = body(info);
    box.querySelector('.x').onclick = () => close();
    container.append(box);
    snapshot(info);
    place(ev);
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('pointerdown', onDown, true);
  }
  /** New states arrived: the lines change, the image keeps loading. */
  function update(info) {
    if (!box || !info) return;
    const cam = box.querySelector('.cam');
    const keepCam = cam && img && info.camera;
    const next = doc.createElement('div'); next.innerHTML = body(info);
    box.replaceChildren(...next.childNodes);
    box.querySelector('.x').onclick = () => close();
    if (keepCam) box.querySelector('.cam').replaceWith(cam); else snapshot(info);
  }
  function close(quiet = false) {
    clearInterval(timer); timer = null; img = null;
    box?.remove(); box = null;
    const was = id; id = null;
    doc.removeEventListener('keydown', onKey);
    doc.removeEventListener('pointerdown', onDown, true);
    if (was && !quiet) onClose(was);
  }
  return { open, update, close, openId: () => id };
}
