// The room card of the clean plan (docs/plans/clean-plan.md CL5, decision 322): a tap in a room with two or more lamps opens
// a small card by it with each lamp, on or off, and a switch for each; a tap on a row toggles that lamp. Used by the viewer
// and the Lovelace card (its styles go into the root the container is in: the page, or the card's shadow root). Closed with
// ×, Esc or a tap elsewhere. Drawing only: what a lamp is and what a toggle does come from the caller.

const CSS = `
.roomcard{position:absolute;z-index:30;min-width:220px;max-width:min(320px,calc(100% - 16px));background:#1d2128;color:#e6ebf3;border:1px solid #3a404b;border-radius:12px;box-shadow:0 6px 24px #0008;font:14px/1.35 system-ui,sans-serif;padding:10px 12px}
.roomcard h3{margin:0 30px 6px 0;font-size:15px}
.roomcard .sum{color:#8b93a1;font-size:12px;font-weight:normal;margin-left:6px}
.roomcard .x{position:absolute;top:4px;right:6px;background:none;border:0;color:#8b93a1;font-size:20px;cursor:pointer;min-width:36px;min-height:36px}
.roomcard ul{list-style:none;margin:0;padding:0}
.roomcard li button{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;background:none;border:0;border-top:1px solid #2b303a;color:inherit;font:inherit;text-align:left;cursor:pointer;padding:4px 0}
.roomcard li:first-child button{border-top:0}
.roomcard .dot{flex:none;width:18px;height:18px;border-radius:50%;border:2px solid #59606b;box-sizing:border-box}
.roomcard .dot.on{border-color:transparent}
.roomcard .dot.na{border:2px dashed #e5534b}
.roomcard .nm{flex:1}
.roomcard .st{color:#8b93a1;font-size:12px}
.roomcard .all{margin-top:8px;display:flex;gap:8px}
.roomcard .all button{flex:1;min-height:40px;background:#2b303a;color:inherit;border:0;border-radius:8px;font:inherit;cursor:pointer}
`;

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * container: the positioned element over the plan. opts: { onToggle(fx), onAll(fxs, on), label(fx) → name, appearance(fx) →
 * { available, on, brightness, rgb } }. Returns { open(room, lamps, ev), update(), close(), openRoom() }.
 */
export function createRoomCard(container, { onToggle = () => {}, onAll = null, label = fx => fx.name || fx.id, appearance = () => null } = {}) {
  const doc = container.ownerDocument, root = container.getRootNode();
  if (!(root.getElementById?.('roomcard-css') || root.querySelector?.('#roomcard-css'))) {
    const st = doc.createElement('style'); st.id = 'roomcard-css'; st.textContent = CSS;
    (root === doc ? doc.head : root).append(st);
  }
  let box = null, room = null, lamps = [];

  const row = (fx, i) => {
    const a = appearance(fx) || {}, on = a.available && a.on;
    const dot = !a.available ? 'na' : on ? 'on' : '';
    const bg = on && a.rgb ? ` style="background:rgb(${a.rgb.join(',')})"` : '';
    const st = !a.available ? 'unavailable' : on ? (a.brightness < 1 ? `on · ${Math.round(a.brightness * 100)} %` : 'on') : 'off';
    return `<li><button type="button" data-i="${i}"${a.available ? '' : ' disabled'}><span class="dot ${dot}"${bg}></span><span class="nm">${esc(label(fx))}</span><span class="st">${st}</span></button></li>`;
  };
  const body = () => {
    const on = lamps.filter(fx => { const a = appearance(fx); return a?.available && a.on; }).length;
    return `<button class="x" type="button" aria-label="Close">×</button>
      <h3>${esc(room.name || room.id)}<span class="sum">${on} of ${lamps.length} on</span></h3>
      <ul>${lamps.map(row).join('')}</ul>
      ${onAll ? '<div class="all"><button type="button" data-all="1">All on</button><button type="button" data-all="0">All off</button></div>' : ''}`;
  };
  const wire = () => {
    box.querySelector('.x').onclick = () => close();
    box.querySelectorAll('li button').forEach(b => { b.onclick = () => onToggle(lamps[Number(b.dataset.i)]); });
    box.querySelectorAll('[data-all]').forEach(b => { b.onclick = () => onAll(lamps, b.dataset.all === '1'); });
  };
  function place(ev) {
    const r = container.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let x = (ev?.clientX ?? r.left + r.width / 2) - r.left + 14, y = (ev?.clientY ?? r.top + r.height / 2) - r.top - 20;
    if (x + w > r.width - 8) x = Math.max(8, x - w - 28);
    if (y + h > r.height - 8) y = Math.max(8, r.height - h - 8);
    box.style.left = `${Math.max(8, x)}px`; box.style.top = `${Math.max(8, y)}px`;
  }
  const onKey = e => { if (e.key === 'Escape') close(); };
  const onDown = e => { if (box && !e.composedPath().includes(box)) close(); };

  function open(r, list, ev) {
    close();
    room = r; lamps = list;
    box = doc.createElement('div');
    box.className = 'roomcard'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', r.name || r.id);
    box.innerHTML = body(); wire();
    container.append(box);
    place(ev);
    doc.addEventListener('keydown', onKey);
    setTimeout(() => doc.addEventListener('pointerdown', onDown, true));   // not the tap that opened it
  }
  /** A lamp's state changed: the rows follow. */
  function update() { if (box) { box.innerHTML = body(); wire(); } }
  function close() {
    box?.remove(); box = null; room = null; lamps = [];
    doc.removeEventListener('keydown', onKey);
    doc.removeEventListener('pointerdown', onDown, true);
  }
  return { open, update, close, openRoom: () => room?.id ?? null, has: id => lamps.some(fx => fx.id === id) };
}
