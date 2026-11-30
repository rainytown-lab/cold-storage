/* Cold Storage — single-page frontend (vanilla JS, no build step). */
'use strict';

// ------------------------------------------------------------------------ //
// Constants
// ------------------------------------------------------------------------ //
const TYPES = {
  'ln2': { label: 'Liquid nitrogen', short: 'LN₂', temp: '−196 °C', cls: 't-ln2',
           layout: { racks: 6, boxes: 12, grid_rows: 9, grid_cols: 9 },
           sizes: ['Dewar, 35 L', 'Tank, 240 L', 'Tank, 500 L', 'Tank, 800 L'] },
  '-80': { label: '−80 °C freezer', short: '−80', temp: '−80 °C', cls: 't-80',
           layout: { shelves: 5, racks: 4, rows: 4, boxes: 4, grid_rows: 9, grid_cols: 9 },
           sizes: ['Upright, 25 cu ft', 'Upright, 21 cu ft', 'Upright, 17 cu ft', 'Chest, 20 cu ft', 'Undercounter, 3.5 cu ft'] },
  '-20': { label: '−20 °C freezer', short: '−20', temp: '−20 °C', cls: 't-20',
           layout: { shelves: 4, racks: 2, rows: 3, boxes: 3, grid_rows: 9, grid_cols: 9 },
           sizes: ['Upright, 20 cu ft', 'Upright, 12 cu ft', 'Undercounter, 5 cu ft', 'Chest, 15 cu ft'] },
  '+4':  { label: '+4 °C fridge', short: '+4', temp: '+4 °C', cls: 't-4',
           layout: { shelves: 4, racks: 0, rows: 1, boxes: 4, grid_rows: 9, grid_cols: 9, mode: 'loose', sections: 1, containers: 0, container_type: 'Box' },
           sizes: ['Upright, 23 cu ft', 'Upright, 49 cu ft (double door)', 'Undercounter, 5 cu ft', 'Chromatography fridge'] },
};
const TYPE_ORDER = ['ln2', '-80', '-20', '+4'];
const API_VERSION = 20;   // must match API_VERSION in app.py
const LEVEL = { shelf: 'Shelf', rack: 'Rack', row: 'Row', box: 'Box', space: 'Loose space', bin: 'Container' };
const LAYOUT_KEY = { shelf: 'shelves', rack: 'racks', row: 'rows', box: 'boxes' };
// Levels per storage type. LN2 tanks have no shelves or rows: racks stand in the tank and
// hold a vertical stack of boxes.
const CHAINS = { ln2: ['rack', 'box'] };
const chainFor = type => CHAINS[type] || ['shelf', 'rack', 'row', 'box'];
/** The level below `level` for this type (`null` = the unit itself). */
function childLevel(type, level) {
  const c = chainFor(type);
  if (level == null) return c[0];
  const i = c.indexOf(level);
  return i >= 0 && i + 1 < c.length ? c[i + 1] : null;
}
const isTank = m => m.unit.type === 'ln2';
const levelPlural = l => ({ shelf: 'shelves', box: 'boxes', space: 'loose spaces' }[l] || l + 's');
const GRID_PRESETS = [[9, 9], [10, 10], [8, 12], [5, 5], [7, 7], [8, 8], [4, 4]];
const USER_COLORS = ['#e4572e', '#3b82f6', '#8b5cf6', '#059669', '#d97706', '#db2777', '#0891b2', '#65a30d', '#7c3aed', '#dc2626', '#0d9488', '#9333ea'];
const REMOVE_REASONS = ['Used up', 'Discarded', 'Thawed for culture', 'Shipped / given away', 'Expired', 'Moved to another lab'];

const state = {
  me: null, lab: 'Cold Storage', users: [], usersById: new Map(), cats: [], catsById: new Map(),
  moving: null,                 // {id, name} while an item is being moved
  highlight: '',                // owner filter in the diagram: '' | 'common' | userId
  boxSel: { box: null, cells: new Set() },
  pieceSel: { unit: null, holder: null, ids: new Set(), on: false },   // selected racks / loose spaces
  renderSeq: 0,
};

// ------------------------------------------------------------------------ //
// Small helpers
// ------------------------------------------------------------------------ //
const $ = (s, el = document) => el.querySelector(s);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [p, pv] of Object.entries(v)) {
          if (pv == null) continue;
          if (p.startsWith('--')) el.style.setProperty(p, pv); else el.style[p] = pv;
        }
      } else if (['value', 'checked', 'selected', 'disabled', 'indeterminate'].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  appendKids(el, kids);
  return el;
}
function appendKids(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : String(k));
  }
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayISO = () => new Date().toLocaleDateString('en-CA');
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso.length <= 10 ? iso + 'T00:00:00' : iso);
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtWhen(utc) {
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  const diff = (Date.now() - d) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 6) return `${Math.floor(diff / 86400)} d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function ago(iso) {
  if (!iso) return '';
  const days = Math.round((Date.now() - new Date(iso + 'T00:00:00')) / 86400000);
  if (days < 0) return 'in the future';
  if (days < 45) return `${days} d ago`;
  const mo = Math.round(days / 30.4);
  return mo < 18 ? `${mo} mo ago` : `${(days / 365).toFixed(1)} yr ago`;
}
function daysSince(iso) { return iso ? (Date.now() - new Date(iso + 'T00:00:00')) / 86400000 : Infinity; }
const pluralWord = (w, n) => n === 1 ? w : /(x|s|sh|ch)$/i.test(w) ? w + 'es' : w + 's';
const plural = (n, w) => `${n} ${pluralWord(w, n)}`;
const initials = name => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
const userColor = id => USER_COLORS[(id || 0) % USER_COLORS.length];
const fillColor = f => f <= 0 ? 'var(--empty)' : `color-mix(in srgb, var(--fill) ${Math.round(18 + f * 82)}%, var(--empty))`;

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = err ? 'err' : ''; }, err ? 4200 : 2400);
}

async function api(method, path, body) {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !['/api/login', '/api/setup'].includes(path)) {
    state.me = null;
    showAuth();
    throw new Error(data.error || 'Please sign in');
  }
  if (r.status === 404 && data.error === 'Not found') {
    // The page knows an endpoint the server doesn't: the server is running older code.
    serverOutdated();
    throw new Error('The server is running an older version — restart it to use this.');
  }
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}
// Run an action, toasting errors. Returns the result or undefined on failure.
async function attempt(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r ?? true; }
  catch (e) { toast(e.message, true); return undefined; }
}

// ------------------------------------------------------------------------ //
// People / categories
// ------------------------------------------------------------------------ //
async function loadRefs() {
  const [users, cats, ctypes] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/categories'), api('GET', '/api/container-types')]);
  state.containerTypes = ctypes;
  state.users = users; state.usersById = new Map(users.map(u => [u.id, u]));
  state.cats = cats; state.catsById = new Map(cats.map(c => [c.id, c]));
}
function ownerChip(ownerId, common, opts = {}) {
  if (common) return h('span', { class: 'chip common' + (opts.inherit ? ' inherit' : ''), title: opts.title }, h('span', { class: 'av' }, '★'), 'Common');
  if (!ownerId) return opts.none ?? null;
  const u = state.usersById.get(ownerId);
  const name = u ? u.name : 'Unknown';
  return h('span', { class: 'chip' + (opts.inherit ? ' inherit' : ''), title: opts.title || name },
    h('span', { class: 'av', style: { background: userColor(ownerId) } }, initials(name)), opts.short ? name.split(' ')[0] : name);
}
function ownerName(ownerId, common) {
  if (common) return 'Common';
  return ownerId ? (state.usersById.get(ownerId)?.name || 'Unknown') : 'Unassigned';
}
/** <select> for owner. value: '' | 'common' | id. inheritLabel shown for ''. */
function ownerSelect(ownerId, common, inheritLabel = 'Unassigned', name = 'owner') {
  const cur = common ? 'common' : (ownerId ? String(ownerId) : '');
  const sel = h('select', { name, class: 'input' },
    h('option', { value: '' }, inheritLabel),
    h('option', { value: 'common' }, '★ Common (shared by the lab)'),
    h('optgroup', { label: 'Person' },
      state.users.filter(u => u.active || String(u.id) === cur).map(u => h('option', { value: u.id }, u.name + (u.active ? '' : ' (inactive)')))));
  sel.value = cur;
  return sel;
}
const ownerPayload = v => v === 'common' ? { owner_id: null, is_common: true } : { owner_id: v ? +v : null, is_common: false };
function categorySelect(val) {
  const sel = h('select', { name: 'category_id', class: 'input' }, h('option', { value: '' }, '— None —'),
    state.cats.map(c => h('option', { value: c.id }, c.name)));
  sel.value = val ? String(val) : '';
  return sel;
}
const catColor = id => state.catsById.get(id)?.color || '#9ca3af';

// ------------------------------------------------------------------------ //
// Modal
// ------------------------------------------------------------------------ //
function openModal({ title, body, foot, wide = false, onClose }) {
  const root = $('#modal-root');
  const back = h('div', { class: 'modal-back' });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  const modal = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' }, typeof title === 'string' ? h('h2', null, title) : title,
      h('button', { class: 'btn ghost sm', onclick: close, 'aria-label': 'Close' }, '✕')),
    h('div', { class: 'modal-body' }, body),
    foot ? h('div', { class: 'modal-foot' }, foot) : null);
  back.append(modal);
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  root.append(back);
  setTimeout(() => modal.querySelector('input:not([type=hidden]), select, textarea')?.focus(), 30);
  return close;
}
function confirmBox(title, message, { okText = 'Confirm', danger = false } = {}) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } close(); };
    const close = openModal({
      title, body: h('p', null, message),
      foot: [h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'),
             h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => finish(true) }, okText)],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}
function field(label, input, hint, cls) {
  return h('label', { class: 'field' + (cls ? ' ' + cls : '') }, h('span', null, label, hint ? h('span', { class: 'hint' }, ' — ' + hint) : null), input);
}
const inp = (name, value, attrs = {}) => h('input', { name, value: value ?? '', class: 'input', ...attrs });
function formData(form) {
  const o = {};
  for (const el of form.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else o[el.name] = el.value.trim();
  }
  return o;
}

// ------------------------------------------------------------------------ //
// Router
// ------------------------------------------------------------------------ //
function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
async function route() {
  if (!state.me) return;
  const seq = ++state.renderSeq;
  state.boxPaste = null;
  state.boxUI = null;
  const { parts, query } = parseHash();
  const top = parts[0] || '';
  for (const a of document.querySelectorAll('#nav a')) {
    a.classList.toggle('active', a.dataset.nav === ({ '': 'home', unit: 'home', new: 'home', search: 'search', activity: 'activity', settings: 'settings' }[top]));
  }
  const app = $('#app');
  let view;
  try {
    if (top === '') view = await viewHome();
    else if (top === 'new') view = await viewUnitForm(null);
    else if (top === 'unit' && parts[2] === 'edit') view = await viewUnitForm(+parts[1]);
    else if (top === 'unit') view = await viewUnit(+parts[1], parts[2] === 'n' ? +parts[3] : null, query);
    else if (top === 'search') view = await viewSearch(query);
    else if (top === 'activity') view = await viewActivity(query);
    else if (top === 'settings') view = await viewSettings();
    else view = h('div', { class: 'empty-note' }, 'Page not found. ', h('a', { href: '#/' }, 'Go home'));
  } catch (e) {
    if (!state.me) return;
    view = h('div', { class: 'card' }, h('p', { class: 'error' }, e.message), h('p', null, h('a', { href: '#/' }, '← Back to storage')));
  }
  if (seq !== state.renderSeq) return;   // a newer navigation won
  app.replaceChildren(view);
  renderBanner();
}
async function refresh() {
  const y = window.scrollY;
  await route();
  window.scrollTo(0, y);
}
window.addEventListener('hashchange', () => { route().then(() => window.scrollTo(0, 0)); });
document.addEventListener('click', e => {
  if (Date.now() < dnd.suppressClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
  const piece = e.target.closest('[data-piece]');
  if (piece && piece.closest('[data-dnd]') && (state.pieceSel.on || e.shiftKey || e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    togglePiece(+piece.dataset.piece, piece.closest('[data-drop-parent]')?.dataset.dropParent ?? null);
    return;
  }
  const spot = state.movingBox && e.target.closest('[data-move-target]');
  if (spot && spot.closest('[data-dnd]')) {
    e.preventDefault(); e.stopPropagation();
    finishBoxMove(+spot.dataset.moveTarget, spot.classList.contains('is-empty'), spot.dataset.label);
    return;
  }
  const t = e.target.closest('[data-href]');
  if (t && !e.defaultPrevented) { e.preventDefault(); location.hash = t.dataset.href; }
});
/** Start moving a box: browse to where it should go, then click an empty box space, a box to swap with,
 *  or "Put it here" in a loose space. */
function startBoxMove(m, box) {
  state.moving = null;
  state.movingBox = { id: box.id, name: nodeLabel(box) };
  renderBanner();
  toast('Now go to where it should go');
  refresh();
}
async function finishBoxMove(targetId, empty, label) {
  const mv = state.movingBox;
  if (!mv) return;
  if (targetId === mv.id) { toast('That is the box you are moving — pick another spot', true); return; }
  if (label && !empty && !(await confirmBox(`Swap ${mv.name} and ${label}?`,
    `${label} holds tubes, so the two boxes trade places. Their tubes stay inside them.`, { okText: 'Swap them' }))) return;
  const r = await attempt(() => api('POST', `/api/nodes/${mv.id}/relocate`, { target_id: targetId }));
  if (!r) return;
  state.movingBox = null;
  renderBanner();
  toast(`Moved — it's now ${r.label}`);
  refresh();
}

// ------------------------------------------------------------------------ //
// Drag & drop of racks / loose spaces between positions and shelves.
// Pointer events (not HTML5 DnD) so it works on SVG (LN2 view) and touch.
// Mouse: drag after moving 6px.  Touch/pen: long-press 350 ms, then drag.
// ------------------------------------------------------------------------ //
const dnd = { st: null, suppressClickUntil: 0 };
function dndClear() { for (const el of document.querySelectorAll('.drop-before, .drop-after, .drop-into, .drop-swap')) el.classList.remove('drop-before', 'drop-after', 'drop-before-v', 'drop-after-v', 'drop-into', 'drop-swap'); }
function dndStart() {
  const st = dnd.st;
  st.active = true;
  st.src.classList.add('dragging');
  document.body.classList.add('is-dragging');
  const zone = zoneOf(st.src);
  const sel = state.pieceSel;
  // Dragging one of several selected racks/spaces moves the whole group (not in fixed-slot tanks).
  if (sel.ids.size > 1 && sel.ids.has(st.id) && !zone.dataset.plan) {
    const els = [...zone.querySelectorAll('[data-piece]')].filter(el => sel.ids.has(+el.dataset.piece));
    st.group = els.map(el => +el.dataset.piece);
    els.forEach(el => el.classList.add('dragging'));
  }
  const label = st.group ? `${st.group.length} pieces` : st.src.querySelector('.lbl span')?.textContent || st.src.querySelector('title')?.textContent.split(' — ')[0] || 'Rack';
  st.ghost = h('div', { class: 'drag-ghost', style: { left: st.x + 'px', top: st.y + 'px' } }, label);
  document.body.append(st.ghost);
  if (navigator.vibrate && st.touch) navigator.vibrate(15);
}
// A draggable belongs to the nearest drop zone above it (never itself — a freezer row is both a
// draggable piece of its rack and the drop zone for its own boxes).
const zoneOf = el => el.parentElement && el.parentElement.closest('[data-drop-parent]');
const memberTiles = zone => [...zone.querySelectorAll('[data-drag]')].filter(t => zoneOf(t) === zone);
function dndTarget(x, y) {
  const st = dnd.st;
  dndClear();
  st.target = null;
  const el = document.elementFromPoint(x, y);
  if (!el) return;
  if (st.isBox) {
    // A box goes onto a box space (empty: it takes it; full: they swap) or into a loose space.
    const t = el.closest('[data-box], [data-loose]');
    if (t && t !== st.src && t.closest('[data-dnd]')) { t.classList.add('drop-swap'); st.target = { relocate: +(t.dataset.box || t.dataset.loose) }; }
    return;
  }
  // Only zones that hold the same kind of thing as where the drag started (rows → a rack, boxes → a row…).
  let zone = el.closest('[data-drop-parent]');
  while (zone && zone.dataset.accepts !== st.accepts) zone = zoneOf(zone);
  if (!zone || !zone.closest('[data-dnd]')) return;
  const parent = +zone.dataset.dropParent;
  let tile = el.closest('[data-drag]');
  while (tile && zoneOf(tile) !== zone) tile = tile.parentElement && tile.parentElement.closest('[data-drag]');
  if (zone.dataset.plan) {
    // Arranged tank: racks live in fixed slots — drop on a rack to swap, on an empty slot to move there.
    const slotEl = el.closest('[data-slot]');
    if (tile && tile !== st.src && zone.contains(tile)) { tile.classList.add('drop-swap'); st.target = { parent, swap_with: +tile.dataset.drag }; }
    else if (slotEl && zone.contains(slotEl)) { slotEl.classList.add('drop-swap'); st.target = { parent, slot: +slotEl.dataset.slot }; }
    return;
  }
  const own = t => t === st.src || (st.group && st.group.includes(+t.dataset.drag));
  if (tile && !own(tile) && zone.contains(tile)) {
    const r = tile.getBoundingClientRect();
    const vertical = getComputedStyle(tile.parentElement).flexDirection === 'column';
    const after = vertical ? y > r.top + r.height / 2 : x > r.left + r.width / 2;
    const order = memberTiles(zone).filter(t => !own(t));
    const idx = order.indexOf(tile);
    const before = after ? (order[idx + 1] ? +order[idx + 1].dataset.drag : null) : +tile.dataset.drag;
    tile.classList.add((after ? 'drop-after' : 'drop-before') + (vertical ? '-v' : ''), after ? 'drop-after' : 'drop-before');
    st.target = { parent, before };
  } else if (!tile || own(tile)) {
    zone.classList.add('drop-into');
    st.target = tile && own(tile) ? null : { parent, before: null };
  }
}
function dndEnd(commit) {
  const st = dnd.st;
  dnd.st = null;
  if (!st) return;
  clearTimeout(st.timer);
  if (!st.active) return;
  dnd.suppressClickUntil = Date.now() + 400;
  for (const el of document.querySelectorAll('.dragging')) el.classList.remove('dragging');
  document.body.classList.remove('is-dragging');
  st.ghost?.remove();
  dndClear();
  if (!commit || !st.target) return;
  const t = st.target;
  if (t.relocate != null) {
    attempt(() => api('POST', `/api/nodes/${st.id}/relocate`, { target_id: t.relocate }))
      .then(r => { if (r) toast(`Moved — it's now ${r.label}`); refresh(); });
    return;
  }
  if (st.group) {
    attempt(() => api('POST', '/api/nodes/place-many', { ids: st.group, parent_id: t.parent || null, before_id: t.before }))
      .then(r => { if (r) toast(r.renamed && r.renamed.length ? `Moved — renamed ${r.renamed.join(', ')} (names were taken there)` : `Moved ${st.group.length} together`); refresh(); });
    return;
  }
  if (t.swap_with != null || t.slot != null) {
    attempt(() => api('POST', `/api/nodes/${st.id}/place`, { parent_id: t.parent, swap_with: t.swap_with, slot: t.slot }))
      .then(r => { if (r) toast(t.swap_with != null ? 'Swapped' : 'Moved'); refresh(); });
    return;
  }
  // Skip no-op drops (same shelf, same slot).
  const sibs = memberTiles(zoneOf(st.src)).map(t => +t.dataset.drag);
  const i = sibs.indexOf(st.id);
  if (st.target.parent === st.fromParent && (st.target.before === sibs[i + 1] || (st.target.before === null && i === sibs.length - 1))) return;
  attempt(() => api('POST', `/api/nodes/${st.id}/place`, { parent_id: st.target.parent, before_id: st.target.before }))
    .then(r => { if (r) toast(r.renamed ? `Moved — renamed to “${r.renamed}” (that name was already taken there)` : 'Moved'); refresh(); });
}
document.addEventListener('pointerdown', e => {
  if (e.button !== 0 || dnd.st) return;
  const src = e.target.closest('[data-drag]');
  if (!src || !src.closest('[data-dnd]')) return;
  const zone = zoneOf(src);
  if (!zone) return;
  const touch = e.pointerType !== 'mouse';
  dnd.st = { src, id: +src.dataset.drag, fromParent: +zone.dataset.dropParent, accepts: zone.dataset.accepts, x: e.clientX, y: e.clientY, touch, active: false, target: null,
    isBox: !!src.dataset.box };
  if (touch) dnd.st.timer = setTimeout(() => { if (dnd.st && !dnd.st.active) { dndStart(); dndTarget(dnd.st.x, dnd.st.y); } }, 350);
});
document.addEventListener('pointermove', e => {
  const st = dnd.st;
  if (!st) return;
  if (!st.active) {
    const d = Math.hypot(e.clientX - st.x, e.clientY - st.y);
    if (st.touch) { if (d > 10) { clearTimeout(st.timer); dnd.st = null; } return; }   // finger moved first: it's a scroll
    if (d < 6) return;
    dndStart();
  }
  st.ghost.style.left = e.clientX + 'px';
  st.ghost.style.top = e.clientY + 'px';
  dndTarget(e.clientX, e.clientY);
});
document.addEventListener('pointerup', () => dndEnd(true));
document.addEventListener('pointercancel', () => dndEnd(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && dnd.st) dndEnd(false); });
// While dragging on a touch screen, stop the page from scrolling.
document.addEventListener('touchmove', e => { if (dnd.st && dnd.st.active) e.preventDefault(); }, { passive: false });
// Long-press would otherwise open the browser's context menu / link preview.
document.addEventListener('contextmenu', e => { if (dnd.st) e.preventDefault(); });

function serverOutdated() {
  if ($('#outdated')) return;
  document.body.prepend(h('div', { id: 'outdated', class: 'outdated' },
    h('b', null, 'The Cold Storage server is out of date.'),
    ' This page was updated but the server process wasn\'t restarted, so newer actions (moving, converting…) will fail. ',
    'In the terminal running it press Ctrl-C, then run ', h('code', null, 'python3 app.py'), ' again and reload this page.'));
}
function renderBanner() {
  const b = $('#banner');
  document.body.classList.toggle('moving-box', !!state.movingBox);
  if (state.movingBox) {
    b.hidden = false;
    b.replaceChildren(
      h('span', null, h('b', null, `Moving ${state.movingBox.name}. `),
        'Go to where it should go and click an empty box space, or a box to swap with. For a loose space, open it and choose “Put it here”.'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm', onclick: () => { state.movingBox = null; renderBanner(); refresh(); } }, 'Cancel move'));
    return;
  }
  if (!state.moving) { b.hidden = true; return; }
  b.hidden = false;
  b.replaceChildren(
    h('span', null, `Moving “${state.moving.name}” — open any box and click an empty position, or use “Put here as loose item”.`),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn sm', onclick: () => { state.moving = null; refresh(); } }, 'Cancel move'));
}

// ------------------------------------------------------------------------ //
// Auth screens
// ------------------------------------------------------------------------ //
async function boot() {
  const st = await fetch('/api/status').then(r => r.json());
  state.lab = st.lab_name;
  if (st.api_version !== API_VERSION) serverOutdated();
  if (st.needs_setup) return showSetup();
  try {
    const me = await api('GET', '/api/me');
    state.me = me.user; state.lab = me.lab_name;
  } catch { return; }
  await startApp();
}
async function startApp() {
  await loadRefs();
  $('#topbar').hidden = false;
  $('#lab-name').textContent = state.lab;
  document.title = `${state.lab} · Cold Storage`;
  $('#me-box').replaceChildren(
    h('a', { class: 'me-name', href: '#/settings', title: `Signed in as ${state.me.email}` }, ownerChip(state.me.id, false, { short: true })),
    h('button', { class: 'btn sm ghost', onclick: signOut }, 'Sign out'));
  route();
}
function authShell(title, form) {
  $('#topbar').hidden = true;
  $('#banner').hidden = true;
  $('#app').replaceChildren(h('div', { class: 'auth' },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }), state.lab || 'Cold Storage'),
    h('div', { class: 'card stack' }, title ? h('h2', null, title) : null, form)));
}
function showAuth(mode = 'signin') {
  const err = h('p', { class: 'error' });
  const tabs = h('div', { class: 'auth-tabs' },
    h('button', { type: 'button', class: mode === 'signin' ? 'on' : '', onclick: () => showAuth('signin') }, 'Sign in'),
    h('button', { type: 'button', class: mode === 'join' ? 'on' : '', onclick: () => showAuth('join') }, 'Join a lab'));
  const done = async () => {
    const me = await api('GET', '/api/me');
    state.me = me.user; state.lab = me.lab_name;
    await startApp();
  };
  let form;
  if (mode === 'join') {
    const code = inp('code', '', { required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'e.g. SHERMN', class: 'input code-input' });
    code.addEventListener('input', () => { code.value = code.value.toUpperCase(); });
    form = h('form', { class: 'stack' },
      h('p', { class: 'small muted' }, 'New here? Enter the lab code (anyone in the lab can find it under Settings › Lab) and make your account.'),
      field('Lab code', code),
      field('Your name', inp('name', '', { required: true, autocomplete: 'name' })),
      field('Email', inp('email', '', { type: 'email', required: true, autocomplete: 'username' })),
      field('Password', inp('password', '', { type: 'password', minlength: 6, required: true, autocomplete: 'new-password' }), 'at least 6 characters'),
      err, h('button', { class: 'btn primary', type: 'submit', style: { width: '100%' } }, 'Join lab'));
    form.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      try { await api('POST', '/api/join', formData(form)); await done(); toast(`Welcome to ${state.lab}!`); }
      catch (x) { err.textContent = x.message; }
    };
  } else {
    form = h('form', { class: 'stack' },
      field('Email', inp('email', '', { type: 'email', autocomplete: 'username', required: true })),
      field('Password', inp('password', '', { type: 'password', autocomplete: 'current-password', required: true })),
      err, h('button', { class: 'btn primary', type: 'submit', style: { width: '100%' } }, 'Sign in'),
      h('p', { class: 'small muted' }, 'No account yet? ', h('a', { href: '#', onclick: e => { e.preventDefault(); showAuth('join'); } }, 'Join with your lab code'), '.'));
    form.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      try { await api('POST', '/api/login', formData(form)); await done(); }
      catch (x) { err.textContent = x.message; }
    };
  }
  authShell(null, h('div', { class: 'stack' }, tabs, form));
}
async function signOut() {
  await api('POST', '/api/logout').catch(() => {});
  state.me = null;
  $('#me-box').replaceChildren();
  showAuth();
  toast('Signed out');
}
function showSetup() {
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'stack' },
    h('p', { class: 'muted small' }, 'Welcome! Create the first account — it becomes the lab admin, who can then add everyone else.'),
    field('Lab name', inp('lab_name', '', { placeholder: 'e.g. Sherman Lab', required: true })),
    field('Your name', inp('name', '', { required: true })),
    field('Email', inp('email', '', { type: 'email', required: true })),
    field('Password', inp('password', '', { type: 'password', minlength: 6, required: true }), 'at least 6 characters'),
    err, h('button', { class: 'btn primary', type: 'submit', style: { width: '100%' } }, 'Create lab'));
  form.onsubmit = async e => {
    e.preventDefault(); err.textContent = '';
    try {
      await api('POST', '/api/setup', formData(form));
      const me = await api('GET', '/api/me');
      state.me = me.user; state.lab = me.lab_name;
      await startApp();
    } catch (x) { err.textContent = x.message; }
  };
  authShell('Set up Cold Storage', form);
}

// ------------------------------------------------------------------------ //
// Home
// ------------------------------------------------------------------------ //
async function viewHome() {
  const [units, feed] = await Promise.all([api('GET', '/api/units?layout=1'), api('GET', '/api/activity?limit=12')]);
  const groups = new Map();
  for (const u of units) {
    const k = u.location || 'No location set';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(u);
  }
  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', { class: 'titles' }, h('h1', null, 'Cold storage'), h('p', null, `${plural(units.length, 'unit')} across ${plural(groups.size, 'location')}`)),
      h('a', { class: 'btn primary', href: '#/new' }, '+ Add storage')),
    units.length === 0
      ? h('div', { class: 'units' }, h('a', { class: 'unit-card add', href: '#/new' }, '+ Add your first freezer, fridge or LN₂ tank'))
      : [...groups.entries()].map(([loc, list]) => h('section', { class: 'loc-group' },
          h('h3', null, loc), h('div', { class: 'units' }, list.map(unitCard)))),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, 'Recent activity'), h('a', { href: '#/activity', class: 'small' }, 'Full log →')),
      feedList(feed)));
}
/** A little drawing of a unit's set-up for the Storage page (same style as the "you are here" map):
 *  a portrait freezer of shelves with their racks and loose spaces, or a tank seen from above. */
function miniMap(u) {
  const holders = u.mini || [];
  if (u.type === 'ln2') {
    const pieces = (holders[0] || []).map(([k, w, pos]) => ({ level: k === 's' ? 'space' : 'rack', span: w, position: pos }));
    const plan = unitPlan(u);
    let shapes = '';
    if (planFits(plan, pieces)) {
      const { pos, size } = planGeom(plan, 50, 44);
      const byPos = new Map(pieces.map(p => [p.position, p]));
      shapes = (plan.dividers ? '<line class="divider" x1="50" y1="6" x2="50" y2="94"/><line class="divider" x1="6" y1="50" x2="94" y2="50"/>' : '')
        + plan.slots.map((sl, i) => { const [x, y] = pos(sl), p = byPos.get(i);
          return `<rect class="${p ? (p.level === 'space' ? 'space' : '') : 'empty'}" x="${(x - size / 2).toFixed(1)}" y="${(y - size / 2).toFixed(1)}" width="${size.toFixed(1)}" height="${size.toFixed(1)}" rx="1.5"/>`; }).join('');
    } else {
      const n = pieces.length;
      const r = Math.max(3, Math.min(9, n ? 70 / n : 9));
      shapes = pieces.map((p, i) => {
        const R = n <= 1 ? 0 : n <= 4 ? 20 : 28, a = -Math.PI / 2 + 2 * Math.PI * i / Math.max(n, 1);
        return `<circle class="${p.level === 'space' ? 'space' : ''}" cx="${(50 + R * Math.cos(a)).toFixed(1)}" cy="${(50 + R * Math.sin(a)).toFixed(1)}" r="${r}"/>`;
      }).join('');
    }
    return h('div', { class: 'loc-map unit-mini', html: `<svg viewBox="0 0 100 100" class="loc-dewar"><circle class="wall" cx="50" cy="50" r="48"/>${shapes}</svg>` });
  }
  if (!holders.length) return h('div', { class: 'loc-map loc-cab unit-mini' }, h('div', { class: 'loc-shelf' }, h('i', { class: 'loc-cell empty' })));
  return h('div', { class: 'loc-map loc-cab unit-mini' }, holders.map(pieces =>
    h('div', { class: 'loc-shelf' }, pieces.length
      ? pieces.map(([k, w]) => h('i', { class: 'loc-cell' + (k === 's' ? ' space' : ''), style: { flex: `${w} 1 0` } }))
      : h('i', { class: 'loc-cell empty' }))));
}
function unitCard(u) {
  const t = TYPES[u.type];
  const boxed = u.stored - u.loose;
  const pct = u.capacity ? Math.min(100, Math.round(100 * boxed / u.capacity)) : 0;
  const contents = [u.capacity ? `${boxed.toLocaleString()} / ${u.capacity.toLocaleString()} positions` : null,
                    u.loose ? plural(u.loose, 'loose item') : null].filter(Boolean).join(' · ') || 'Empty';
  return h('a', { class: `unit-card ${t.cls}`, href: `#/unit/${u.id}` },
    miniMap(u),
    h('div', { class: 'unit-card-body' },
      h('div', { class: 'row' }, h('span', { class: 'type-badge' }, t.short), h('span', { class: 'small muted type-label' }, t.label), h('span', { class: 'spacer' }),
        ownerChip(u.owner_id, u.is_common, { short: true })),
      h('h2', null, u.name),
      h('div', { class: 'meta model' }, [u.device_name || u.manufacturer, u.model].filter(Boolean).join(' ') || u.size || ''),
      u.capacity ? h('div', { class: 'fillbar' }, h('i', { style: { width: pct + '%' } })) : null,
      h('div', { class: 'meta contents' }, contents)));
}
function feedList(feed) {
  if (!feed.length) return h('p', { class: 'empty-note' }, 'Nothing has happened yet.');
  return h('ul', { class: 'feed' }, feed.map(a => {
    const kind = a.action.split('.')[1];
    return h('li', { class: a.item_id ? 'clickable' : '', onclick: a.item_id ? () => openItem(a.item_id) : null },
      h('span', { class: 'act ' + kind }),
      h('span', { class: 'when', title: a.at + ' UTC' }, fmtWhen(a.at)),
      h('span', null, h('span', { class: 'who' }, a.user_name || 'Someone'), ' ', h('span', { class: 'what' }, lowerFirst(a.summary))));
  }));
}
const lowerFirst = s => s ? s[0].toLowerCase() + s.slice(1) : s;

// ------------------------------------------------------------------------ //
// Unit model (built from GET /api/units/:id)
// ------------------------------------------------------------------------ //
function buildModel(data) {
  const m = { unit: data.unit, nodes: new Map(), kids: new Map(), items: data.items, byBox: new Map(), loose: [], memo: new Map(), match: new Map() };
  for (const n of data.nodes) {
    m.nodes.set(n.id, n);
    const k = n.parent_id || 0;
    if (!m.kids.has(k)) m.kids.set(k, []);
    m.kids.get(k).push(n);
  }
  for (const list of m.kids.values()) {
    list.sort((a, b) => a.position - b.position || a.id - b.id);
    const per = {};   // number per level: "Rack 3" ignores loose spaces between racks
    for (const n of list) { const k = isContainer(n) ? 'bin:' + (n.kind || '') : n.level; n.index = per[k] = (per[k] ?? -1) + 1; }
  }
  for (const it of data.items) {
    if (it.pos_row == null) m.loose.push(it);
    else {
      if (!m.byBox.has(it.node_id)) m.byBox.set(it.node_id, []);
      m.byBox.get(it.node_id).push(it);
    }
  }
  return m;
}
const kidsOf = (m, id) => m.kids.get(id || 0) || [];
/** A container in a loose space: a plain one, or a box there with a position grid. */
const isContainer = n => n.level === 'bin' || (n.level === 'box' && !!n.kind);
const nodeLabel = n => n.name || `${isContainer(n) ? (n.kind || 'Container') : LEVEL[n.level]} ${n.index + 1}`;
function chainOf(m, id) {
  const out = [];
  let n = m.nodes.get(id);
  while (n) { out.unshift(n); n = m.nodes.get(n.parent_id); }
  return out;
}
/** Effective owner for a node (or null = unit). Returns {owner_id, common, from}. */
function nodeOwner(m, id) {
  for (const n of chainOf(m, id).reverse()) {
    if (n.owner_id || n.is_common) return { owner_id: n.owner_id, common: !!n.is_common, from: nodeLabel(n) };
  }
  const u = m.unit;
  if (u.owner_id || u.is_common) return { owner_id: u.owner_id, common: !!u.is_common, from: u.name };
  return { owner_id: null, common: false, from: null };
}
function itemOwner(m, it) {
  if (it.owner_id || it.is_common) return { owner_id: it.owner_id, common: !!it.is_common, from: 'item' };
  return nodeOwner(m, it.node_id);
}
function stats(m, id) {           // {used, cap} for a node subtree
  if (m.memo.has(id)) return m.memo.get(id);
  const n = m.nodes.get(id);
  let s;
  if (n.level === 'box') s = { used: (m.byBox.get(id) || []).length, cap: n.grid_rows * n.grid_cols };
  else if (n.level === 'space') s = { used: 0, cap: 0 };
  else {
    s = { used: 0, cap: 0 };
    for (const c of kidsOf(m, id)) { const cs = stats(m, c.id); s.used += cs.used; s.cap += cs.cap; }
  }
  m.memo.set(id, s);
  return s;
}
const frac = s => s.cap ? s.used / s.cap : 0;
function ownerMatch(o) {
  const f = state.highlight;
  if (!f) return true;
  if (f === 'common') return o.common;
  return !o.common && String(o.owner_id) === f;
}
function nodeMatches(m, id) {     // does anything under this node belong to the highlighted owner?
  if (!state.highlight) return true;
  if (m.match.has(id)) return m.match.get(id);
  const n = m.nodes.get(id);
  let r;
  if (n.level === 'box') r = ownerMatch(nodeOwner(m, id)) || (m.byBox.get(id) || []).some(it => ownerMatch(itemOwner(m, it)));
  else {
    const kids = kidsOf(m, id);
    r = kids.length ? kids.some(k => nodeMatches(m, k.id)) : ownerMatch(nodeOwner(m, id));
    if (!r) r = m.loose.some(it => it.node_id === id && ownerMatch(itemOwner(m, it)));
  }
  m.match.set(id, r);
  return r;
}
function posLabel(box, r, c) {
  if (box.label_style === 'number') return String(r * box.grid_cols + c + 1);
  return String.fromCharCode(65 + r) + (c + 1);
}
const nodeHref = (m, id) => id ? `#/unit/${m.unit.id}/n/${id}` : `#/unit/${m.unit.id}`;

// ------------------------------------------------------------------------ //
// Unit page
// ------------------------------------------------------------------------ //
async function viewUnit(uid, nid, query) {
  const m = buildModel(await api('GET', `/api/units/${uid}`));
  const node = nid ? m.nodes.get(nid) : null;
  if (nid && !node) throw new Error('That part of the layout no longer exists.');
  const t = TYPES[m.unit.type];
  if (state.pieceSel.unit !== uid) state.pieceSel = { unit: uid, holder: null, ids: new Set(), on: false };
  if (!node || node.level !== 'box' || state.boxSel.box !== node.id) state.boxSel = { box: node?.level === 'box' ? node.id : null, cells: new Set() };

  const chain = node ? chainOf(m, node.id) : [];
  const crumbs = h('div', { class: 'crumbs' },
    h('a', { href: '#/' }, 'Storage'), '›',
    node ? h('a', { href: nodeHref(m, null) }, m.unit.name) : h('span', { class: 'cur' }, m.unit.name),
    chain.map((n, i) => [' › ', i === chain.length - 1 ? h('span', { class: 'cur' }, nodeLabel(n)) : h('a', { href: nodeHref(m, n.id) }, nodeLabel(n))]));

  const hl = ownerSelect(null, false, 'Highlight: everyone', 'hl');
  hl.querySelector('option[value=""]').textContent = 'Highlight: everyone';
  hl.value = state.highlight;
  hl.onchange = () => { state.highlight = hl.value; refresh(); };

  const title = node ? nodeLabel(node) : m.unit.name;
  const sub = node
    ? `${LEVEL[node.level]} in ${m.unit.name}` + (node.level === 'box' ? ` · ${node.grid_rows}×${node.grid_cols}` : '')
    : [t.label, m.unit.location].filter(Boolean).join(' · ');
  const back = node ? nodeHref(m, node.parent_id) : '#/';

  let diagram;
  if (!node) diagram = m.unit.type === 'ln2' ? dewarView(m) : cabinetView(m);
  else if (node.level === 'shelf') diagram = shelfView(m, node);
  else if (node.level === 'rack') diagram = rackView(m, node);
  else if (node.level === 'row') diagram = rowView(m, node);
  else if (node.level === 'space') diagram = spaceView(m, node);
  else if (node.level === 'bin') diagram = binView(m, node);
  else diagram = boxView(m, node, query);

  const backTo = node ? (node.parent_id ? nodeLabel(m.nodes.get(node.parent_id)) : m.unit.name) : 'all storage';
  return h('div', { class: t.cls },
    h('div', { class: 'nav-row' },
      h('a', { class: 'btn back-btn', href: back, title: 'Go back one level' }, h('span', { class: 'arrow' }, '←'), `Back to ${backTo}`),
      crumbs),
    h('div', { class: 'page-head' },
      node ? locator(m, node) : null,
      h('div', { class: 'titles' }, h('div', { class: 'row' }, h('span', { class: 'type-badge' }, t.short), h('h1', null, title)), h('p', null, sub)),
      node ? null : h('a', { class: 'btn', href: `#/unit/${uid}/edit` }, 'Edit details')),
    h('div', { class: 'unit-layout' },
      h('div', { class: 'diagram' + (node && node.level === 'box' ? ' wide' : ''), 'data-dnd': true, 'data-unit': uid },
        h('div', { class: 'toolbar' }, hl, h('span', { class: 'spacer' })), legend(m),
        !node || node.level === 'shelf' ? pieceToolbar(m) : null, diagram),
      h('div', { class: 'side' }, node?.level === 'box' ? state.boxUI.panel : null, node ? nodeSide(m, node) : unitSide(m))));
}
/** "You are here": a tiny map of the whole unit (and of the rack, once inside one), current spot highlighted. */
function locator(m, node) {
  const chain = chainOf(m, node.id);
  const at = lvl => chain.find(n => n.level === lvl);
  const shelf = at('shelf'), piece = chain.find(n => n.level === 'rack' || n.level === 'space');
  const shelves = kidsOf(m, null);
  const cellTitle = n => n.level === 'space' ? `${nodeLabel(n)} (${plural(looseCount(m, n.id), 'item')})` : `${nodeLabel(n)} — ${stats(m, n.id).used}/${stats(m, n.id).cap}`;
  let unitMap;
  const lplan = unitPlan(m.unit);
  const tankPieces = kidsOf(m, null).filter(p => p.level === 'rack' || p.level === 'space');
  if (isTank(m) && planFits(lplan, tankPieces)) {
    const { pos, size } = planGeom(lplan, 50, 44);
    const byPos = new Map(tankPieces.map(p => [p.position, p]));
    const cells = lplan.slots.map((sl, i) => {
      const [x, y] = pos(sl), p = byPos.get(i);
      return `<rect class="${p && piece && p.id === piece.id ? 'on' : ''}${p ? '' : ' empty'}${p && p.level === 'space' ? ' space' : ''}" ${p ? `data-href="${nodeHref(m, p.id)}"` : ''} x="${(x - size / 2).toFixed(1)}" y="${(y - size / 2).toFixed(1)}" width="${size.toFixed(1)}" height="${size.toFixed(1)}" rx="1.5"><title>${esc(p ? cellTitle(p) : 'Empty slot ' + sl.name)}</title></rect>`;
    }).join('');
    const walls = lplan.dividers ? '<line class="divider" x1="50" y1="6" x2="50" y2="94"/><line class="divider" x1="6" y1="50" x2="94" y2="50"/>' : '';
    unitMap = h('div', { class: 'loc-map', html: `<svg viewBox="0 0 100 100" class="loc-dewar"><circle class="wall" cx="50" cy="50" r="48"/>${walls}${cells}</svg>` });
  } else if (isTank(m)) {
    const pieces = tankPieces;
    const slots = [];
    pieces.forEach(p => { for (let k = 0; k < (p.level === 'space' ? (p.span || 1) : 1); k++) slots.push(p); });
    const n = slots.length, C = 50;
    const pos = i => {
      if (n === 1) return [C, C];
      const outer = n > 9 ? n - Math.min(7, Math.round(n / 3)) : n;
      const [idx, cnt, R] = i < outer ? [i, outer, n <= 4 ? 20 : n > 9 ? 32 : 27] : [i - outer, n - outer, 15];
      const a = -Math.PI / 2 + 2 * Math.PI * idx / cnt;
      return [C + R * Math.cos(a), C + R * Math.sin(a)];
    };
    const r = Math.max(3, Math.min(8, n ? 70 / n : 8));
    const dots = slots.map((p, i) => {
      const [x, y] = pos(i);
      const on = piece && p.id === piece.id;
      return `<circle class="${on ? 'on' : ''}${p.level === 'space' ? ' space' : ''}" data-href="${nodeHref(m, p.id)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}"><title>${esc(cellTitle(p))}</title></circle>`;
    }).join('');
    unitMap = h('div', { class: 'loc-map', html: `<svg viewBox="0 0 100 100" class="loc-dewar"><circle class="wall" cx="50" cy="50" r="48"/>${dots}</svg>` });
  } else {
    // Portrait mini-freezer: shelves share its height, racks share each shelf's width.
    unitMap = h('div', { class: 'loc-map loc-cab' }, shelves.map(sh =>
      h('div', { class: 'loc-shelf' + (shelf && sh.id === shelf.id ? ' on' : ''), 'data-href': nodeHref(m, sh.id), title: nodeLabel(sh) },
        kidsOf(m, sh.id).length ? kidsOf(m, sh.id).map(p => h('i', {
          class: 'loc-cell' + (p.level === 'space' ? ' space' : '') + (piece && p.id === piece.id ? ' on' : ''),
          style: { flex: `${p.level === 'space' ? (p.span || 1) : 1} 1 0` },
          'data-href': nodeHref(m, p.id), title: cellTitle(p) })) : h('i', { class: 'loc-cell empty' }))));
  }
  const parts = [h('div', { class: 'loc-part' }, unitMap,
    h('span', null, [shelf, piece].filter(Boolean).map(nodeLabel).join(' · ') || m.unit.name))];
  return h('div', { class: 'locator', 'aria-label': 'Where you are in this unit' }, h('div', { class: 'loc-title' }, 'You are here'), h('div', { class: 'loc-parts' }, parts));
}
// ---------- Selecting several racks / loose spaces ----------
function togglePiece(id, holder) {
  const sel = state.pieceSel;
  if (sel.ids.size && sel.holder !== holder) sel.ids.clear();   // one shelf (or tank) at a time
  sel.holder = holder;
  sel.ids.has(id) ? sel.ids.delete(id) : sel.ids.add(id);
  refresh();
}
function pieceToolbar(m) {
  const sel = state.pieceSel;
  const picked = [...sel.ids].map(id => m.nodes.get(id)).filter(Boolean);
  const arranged = isTank(m) && planFits(unitPlan(m.unit), kidsOf(m, null));
  const clear = () => { sel.ids.clear(); sel.on = false; refresh(); };
  const parts = [h('button', { class: 'btn sm' + (sel.on ? ' on' : ''), onclick: () => { sel.on = !sel.on; if (!sel.on) sel.ids.clear(); refresh(); } },
    sel.on ? 'Done selecting' : 'Select racks')];
  if (!picked.length) parts.push(h('span', { class: 'small faint' }, sel.on ? 'Click racks or loose spaces to select them' : 'Tip: shift-click racks to select several'));
  else {
    parts.push(h('span', { class: 'small muted' }, `${picked.length} selected`));
    if (picked.some(p => p.level === 'rack') || picked.length > 1)
      parts.push(h('button', { class: 'btn sm primary', onclick: () => groupToSpace(m, picked) }, 'Make loose space…'));
    if (picked.every(p => p.level === 'space'))
      parts.push(h('button', { class: 'btn sm', onclick: () => groupToRacks(m, picked) }, 'Make into racks'));
    parts.push(h('button', { class: 'btn sm', onclick: () => groupAssign(m, picked) }, 'Assign…'));
    parts.push(h('button', { class: 'btn sm ghost', onclick: clear }, 'Clear'));
    if (picked.length > 1 && !arranged) parts.push(h('span', { class: 'small faint' }, 'Drag any of them to move them together'));
  }
  return h('div', { class: 'toolbar sel-bar' }, parts);
}
function groupToSpace(m, picked) {
  const sibs = kidsOf(m, picked[0].parent_id);
  const ordered = [...picked].sort((a, b) => sibs.indexOf(a) - sibs.indexOf(b));
  const busy = ordered.filter(p => p.level === 'rack' && stats(m, p.id).used);
  if (busy.length) { toast(`${busy.map(nodeLabel).join(', ')} still hold${busy.length === 1 ? 's' : ''} items — move or remove them first.`, true); return; }
  const idx = ordered.map(p => sibs.indexOf(p));
  const adjacent = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  const arranged = isTank(m) && planFits(unitPlan(m.unit), sibs);
  const width = ordered.reduce((a, p) => a + (p.level === 'space' ? (p.span || 1) : 1), 0);
  const racks = ordered.filter(p => p.level === 'rack');
  const canOne = adjacent && !arranged && ordered.length > 1;
  const why = arranged ? 'This tank has fixed slots, so racks can’t be combined.' : !adjacent ? 'The selected pieces aren’t side by side.' : '';
  const opt = (value, title, desc, enabled = true) => h('label', { class: 'choice' + (enabled ? '' : ' off') },
    h('input', { type: 'radio', name: 'mode', value, disabled: !enabled }), h('span', null, h('b', null, title), h('span', { class: 'small muted' }, desc)));
  const form = h('form', { class: 'stack' },
    h('p', { class: 'small muted' }, `Selected: ${ordered.map(nodeLabel).join(', ')}. Empty racks and their boxes are removed.`),
    opt('one', `One loose space, ${width} rack-widths wide`, canOne ? 'Combines them into a single space in the same place. Items already in selected loose spaces move into it.' : (why || 'Select at least two pieces.'), canOne),
    opt('each', `A separate loose space for each rack (${plural(racks.length, 'space')})`, racks.length ? 'Each rack becomes its own 1-wide loose space in its own spot. Selected loose spaces stay as they are.' : 'No racks are selected.', racks.length > 0));
  const first = form.querySelector('input[name=mode]:not(:disabled)');
  if (first) first.checked = true;
  const err = h('p', { class: 'error' });
  form.append(err);
  const go = async () => {
    const mode = form.querySelector('input[name=mode]:checked')?.value;
    if (!mode) { err.textContent = 'Nothing to do for this selection.'; return; }
    try {
      await api('POST', '/api/nodes/to-space', { ids: ordered.map(p => p.id), mode });
      close(); toast(mode === 'one' ? 'Made one loose space' : `Made ${plural(racks.length, 'loose space')}`);
      state.pieceSel.ids.clear(); state.pieceSel.on = false; refresh();
    } catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: 'Make loose space', body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Make loose space')] });
}
function groupAssign(m, picked) {
  const holder = picked[0].parent_id ? m.nodes.get(picked[0].parent_id) : null;
  const inh = nodeOwner(m, picked[0].parent_id || null);
  const inhLabel = inh.owner_id || inh.common
    ? `Inherit — ${ownerName(inh.owner_id, inh.common)} (from ${inh.from})` : `Nobody — inherit from ${holder ? nodeLabel(holder) : m.unit.name}`;
  const sel = ownerSelect(null, false, inhLabel);
  const same = picked.every(p => p.owner_id === picked[0].owner_id && !!p.is_common === !!picked[0].is_common);
  if (same) sel.value = picked[0].is_common ? 'common' : (picked[0].owner_id ? String(picked[0].owner_id) : '');
  const go = async () => {
    if (await attempt(() => api('POST', '/api/nodes/assign', { ids: picked.map(p => p.id), ...ownerPayload(sel.value) }),
      `Assigned ${plural(picked.length, 'piece')}`)) { close(); refresh(); }
  };
  const close = openModal({ title: `Assign ${picked.length > 1 ? plural(picked.length, 'piece') : nodeLabel(picked[0])}`,
    body: h('div', { class: 'stack' }, h('p', { class: 'small muted' }, `${picked.map(nodeLabel).join(', ')} — everything inside follows unless it has its own owner.`),
      field('Assign to', sel)),
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Assign')] });
}
function groupToRacks(m, picked) {
  if (picked.some(p => looseCount(m, p.id))) { toast('Empty the selected loose spaces first — their items need a new home.', true); return; }
  const arranged = isTank(m) && planFits(unitPlan(m.unit), kidsOf(m, null));
  const n = arranged ? picked.length : picked.reduce((a, p) => a + (p.span || 1), 0);
  const d = guessLayout(m, picked[0].parent_id, 'rack');
  if (!kidsOf(m, picked[0].parent_id).some(x => x.level === 'rack')) Object.assign(d, TYPES[m.unit.type].layout);
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'stack' },
    h('p', { class: 'small muted' }, `Makes ${plural(n, 'rack')} (one per rack-width) in the same place. What goes in each rack:`),
    h('div', { class: 'grid2' }, layoutFieldsBelow(m.unit.type, 'rack', d)), gridFields(d), err);
  const go = async () => {
    const v = formData(form);
    const layout = { grid_rows: +v.grid_rows, grid_cols: +v.grid_cols, label_style: v.label_style };
    for (const k of ['rows', 'boxes']) if (v[k] !== undefined) layout[k] = +v[k];
    try {
      await api('POST', '/api/nodes/to-racks', { ids: picked.map(p => p.id), layout });
      close(); toast(`Made ${plural(n, 'rack')}`); state.pieceSel.ids.clear(); state.pieceSel.on = false; refresh();
    } catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: `Make ${picked.length > 1 ? 'these loose spaces' : nodeLabel(picked[0])} into racks`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, `Make ${plural(n, 'rack')}`)] });
}
function legend(m) {
  const used = new Set(m.items.map(i => i.category_id));
  const cats = state.cats.filter(c => used.has(c.id));
  if (!cats.length) return null;
  return h('div', { class: 'legend' }, cats.map(c => h('span', null, h('i', { class: 'dot', style: { background: c.color } }), c.name)));
}
/** Thin fill gauge: a summary of this container only, not a picture of what's inside it. */
function fillGauge(s) {
  return h('div', { class: 'gauge' }, h('i', { style: { width: (s.cap ? Math.round(100 * frac(s)) : 0) + '%' } }));
}
function ownerBar(n) {
  return (n.owner_id || n.is_common) ? h('div', { class: 'owner-bar', style: { background: n.is_common ? 'var(--text-faint)' : userColor(n.owner_id) }, title: ownerName(n.owner_id, n.is_common) }) : null;
}
function rackTile(m, rack) {
  const s = stats(m, rack.id);
  return h('div', { class: 'rack-tile' + (nodeMatches(m, rack.id) ? '' : ' dim') + (state.pieceSel.ids.has(rack.id) ? ' picked' : ''), 'data-href': nodeHref(m, rack.id), 'data-drag': rack.id, 'data-piece': rack.id,
      title: `${nodeLabel(rack)} — ${s.used}/${s.cap} positions filled · drag to move` },
    h('div', { class: 'lbl' }, h('span', null, shortLabel(nodeLabel(rack)))),
    h('div', { class: 'tile-sub' }, s.cap ? Math.round(100 * frac(s)) + '% full' : 'empty'),
    fillGauge(s), ownerBar(rack));
}
/** "Rack 3" → "Rack " + "3", so narrow tiles can drop the word and keep the number. */
function shortLabel(label) {
  const mm = /^(Rack|Box|Loose space) (\d+)$/.exec(label);
  if (!mm) return label;
  return [h('span', { class: 'pfx' }, mm[1] + ' '), mm[1] === 'Loose space' ? h('span', { class: 'alt' }, 'L') : null, mm[2]];
}
function looseCount(m, nodeId) {
  // Loose items here, including those in its containers (a loose space's boxes, cylinders…).
  const ids = new Set([nodeId || 0, ...kidsOf(m, nodeId).filter(k => k.level === 'bin').map(k => k.id)]);
  return m.loose.filter(i => ids.has(i.node_id || 0)).length;
}
function spaceTile(m, sp) {
  const list = m.loose.filter(i => i.node_id === sp.id);
  const span = sp.span || 1;
  const match = !state.highlight || ownerMatch(nodeOwner(m, sp.id)) || list.some(it => ownerMatch(itemOwner(m, it)));
  // --w = span: a 2-wide space is exactly two rack-widths (see .racks sizing in style.css).
  return h('div', { class: 'rack-tile space-tile' + (match ? '' : ' dim') + (state.pieceSel.ids.has(sp.id) ? ' picked' : ''), 'data-href': nodeHref(m, sp.id), 'data-drag': sp.id, 'data-piece': sp.id,
      style: { '--w': String(span) },
      title: `${nodeLabel(sp)} — ${plural(list.length, 'loose item')} · ${span} rack-width${span > 1 ? 's' : ''} · drag to move` },
    h('div', { class: 'lbl' }, h('span', null, shortLabel(nodeLabel(sp)))),
    h('div', { class: 'tile-sub' }, spaceSummary(m, sp)),
    ownerBar(sp));
}
const shelfPiece = (m, n) => n.level === 'space' ? spaceTile(m, n) : rackTile(m, n);
const pieceWidth = p => p.level === 'space' ? (p.span || 1) : 1;
/** Every rack in a unit is the same width: the shelf with the most rack-widths sets the scale. */
function unitSlots(m) {
  return Math.max(1, ...kidsOf(m, null).filter(s => s.level === 'shelf').map(sh => kidsOf(m, sh.id).reduce((a, p) => a + pieceWidth(p), 0)));
}
/** The rest of a shelf that holds no rack or loose space: click to fill it. */
function freeSlot(m, holder, width) {
  if (width <= 0) return null;
  const kind = childLevel(m.unit.type, holder.level);
  return h('div', { class: 'free-slot', style: { '--w': String(width) }, title: `Empty — click to add a ${LEVEL[kind].toLowerCase()} or loose space here`,
    onclick: e => { e.stopPropagation(); fillFreeSlot(m, holder, width); } }, h('span', null, 'Empty'), h('b', null, '+'));
}
function fillFreeSlot(m, holder, width) {
  const kind = childLevel(m.unit.type, holder.level);
  const close = openModal({ title: `Fill the empty space in ${nodeLabel(holder)}`,
    body: h('div', { class: 'stack' }, h('p', { class: 'small muted' }, `There’s room for ${width} more ${width === 1 ? LEVEL[kind].toLowerCase() : levelPlural(kind)} here.`),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => { close(); addChildrenDialog(m, holder, width); } }, `+ Add ${width === 1 ? LEVEL[kind].toLowerCase() : levelPlural(kind)}`),
        h('button', { class: 'btn', onclick: () => { close(); addSpaceDialog(m, holder, width); } }, '+ Add loose space'))) });
}


function cabinetView(m) {
  const shelves = kidsOf(m, null);
  const slots = unitSlots(m);
  const t = TYPES[m.unit.type];
  return h('div', { class: 'cabinet' },
    h('div', { class: 'cabinet-top' }, h('span', { class: 'display' }, t.temp), h('span', { class: 'nm' }, m.unit.name),
      h('span', { class: 'spacer' }), m.unit.manufacturer ? h('span', { class: 'small muted' }, m.unit.manufacturer) : null),
    h('div', { class: 'cabinet-inner' },
      shelves.length ? shelves.map(sh => {
        const racks = kidsOf(m, sh.id);
        const lc = looseCount(m, sh.id);
        const used = racks.reduce((a, p) => a + pieceWidth(p), 0);
        return h('div', { class: 'shelf', 'data-drop-parent': sh.id, 'data-accepts': 'shelf' },
          h('div', { class: 'shelf-head' }, h('a', { href: nodeHref(m, sh.id) }, nodeLabel(sh)),
            ownerChip(sh.owner_id, sh.is_common, { short: true }), lc ? h('span', { class: 'pill' }, `${lc} loose`) : null),
          h('div', { class: 'racks', style: { '--slots': String(slots) } }, racks.map(r => shelfPiece(m, r)), freeSlot(m, sh, slots - used)));
      }) : h('div', { class: 'empty-note' }, 'No shelves yet — add one under Details › Edit.')));
}
// ---------- Arranged tanks (racks in fixed compartment slots, e.g. CryoExtra CE8120) ----------
function unitPlan(unit) {
  const p = unit && unit.plan;
  if (!p) return null;
  try { return typeof p === 'string' ? JSON.parse(p) : p; } catch { return null; }
}
/** The arrangement applies to a tier when every rack sits in a distinct, existing slot. */
function planFits(plan, pieces) {
  return !!plan && pieces.every(p => p.position < plan.slots.length) && new Set(pieces.map(p => p.position)).size === pieces.length;
}
/** Slot centres inside a circle of radius R around (C, C), as seen from above. */
function planGeom(plan, C, R) {
  const n = Math.max(plan.cols, plan.rows);
  const pitch = (2 * R * 0.86) / n, size = pitch * 0.9, gap = plan.dividers ? pitch * 0.06 : 0;
  const pos = sl => {
    const dx = sl.c - (plan.cols - 1) / 2, dy = sl.r - (plan.rows - 1) / 2;
    return [C + dx * pitch + Math.sign(dx) * gap, C + dy * pitch + Math.sign(dy) * gap];
  };
  return { pos, size };
}
function planSVG(m, sh, plan, pieces) {
  const { pos, size } = planGeom(plan, 160, 142);
  const bySlot = new Map(pieces.map(p => [p.position, p]));
  const walls = plan.dividers ? `<line class="divider" x1="160" y1="18" x2="160" y2="302"/><line class="divider" x1="18" y1="160" x2="302" y2="160"/>` : '';
  const cells = plan.slots.map((sl, i) => {
    const [x, y] = pos(sl), x0 = x - size / 2, y0 = y - size / 2, rx = size * 0.1;
    const p = bySlot.get(i);
    if (!p) return `<g class="slot-empty" data-slot="${i}"><title>Empty slot ${esc(sl.name)} — drop a rack here</title>
      <rect x="${x0}" y="${y0}" width="${size}" height="${size}" rx="${rx}"/><text x="${x}" y="${y}">${esc(sl.name)}</text></g>`;
    const name = nodeLabel(p), lbl = esc(name.length > 6 ? name.slice(0, 6) : name), long = name.length > 3 ? 'long' : '';
    if (p.level === 'space') {
      const cnt = looseCount(m, p.id);
      return `<g class="rk space${state.pieceSel.ids.has(p.id) ? ' picked' : ''}" data-href="${nodeHref(m, p.id)}" data-drag="${p.id}" data-piece="${p.id}"><title>${esc(name)} (slot ${esc(sl.name)}) — ${cnt} loose item(s) · drag onto another slot to swap</title>
        <rect x="${x0}" y="${y0}" width="${size}" height="${size}" rx="${rx}"/><text class="${long}" x="${x}" y="${y - 6}">${lbl}</text><text class="sub" x="${x}" y="${y + 9}">${cnt} item${cnt === 1 ? '' : 's'}</text></g>`;
    }
    const s = stats(m, p.id), own = p.owner_id || p.is_common;
    return `<g class="rk${nodeMatches(m, p.id) ? '' : ' dim'}${state.pieceSel.ids.has(p.id) ? ' picked' : ''}" data-href="${nodeHref(m, p.id)}" data-drag="${p.id}" data-piece="${p.id}">
      <title>${esc(name)}${name !== sl.name ? ` (in slot ${esc(sl.name)})` : ''} — ${s.used}/${s.cap} filled${own ? ' · ' + esc(ownerName(p.owner_id, p.is_common)) : ''} · drag onto another slot to swap</title>
      <rect x="${x0}" y="${y0}" width="${size}" height="${size}" rx="${rx}" style="fill:${fillColor(frac(s))}"/>
      ${own ? `<rect x="${x0 + 4}" y="${y0 + size - 7}" width="${size - 8}" height="3" rx="1.5" style="fill:${p.is_common ? 'var(--text-faint)' : userColor(p.owner_id)};stroke:none"/>` : ''}
      <text class="${long}" x="${x}" y="${y - 6}">${lbl}</text><text class="sub" x="${x}" y="${y + 9}">${s.cap ? Math.round(100 * frac(s)) + '%' : '—'}</text></g>`;
  }).join('');
  return walls + cells;
}

function dewarView(m) {
  const pieces = kidsOf(m, null).filter(p => p.level === 'rack' || p.level === 'space');
  if (!pieces.length) return h('div', { class: 'card empty-note' }, 'No racks yet — add racks from the panel on the right.');
  const plan = unitPlan(m.unit);
  const arranged = planFits(plan, pieces);
  let parts;
  if (arranged) parts = planSVG(m, null, plan, pieces);
  else {
    // Each rack takes one slot round the tank; a loose space takes `span` consecutive slots.
      const slots = [];
      pieces.forEach(p => { for (let k = 0; k < (p.level === 'space' ? (p.span || 1) : 1); k++) slots.push(p); });
      const n = slots.length;
      const C = 160, places = [];
      function ring(i, count, R) { const a = -Math.PI / 2 + 2 * Math.PI * i / count; return [C + R * Math.cos(a), C + R * Math.sin(a), R * 2 * Math.sin(Math.PI / Math.max(count, 2))]; }
      if (n === 1) places.push([C, C, 0]);
      else if (n <= 9) slots.forEach((_, i) => places.push(ring(i, n, n <= 4 ? 62 : 82)));
      else {
        const inner = Math.min(7, Math.round(n / 3)), outer = n - inner;
        for (let i = 0; i < outer; i++) places.push(ring(i, outer, 100));
        for (let i = 0; i < inner; i++) places.push(ring(i, inner, 46));
      }
      const size = Math.max(22, Math.min(58, ...places.map(p => p[2] ? p[2] * 0.78 : 80)));
      const bySlot = new Map();
      slots.forEach((p, i) => { if (!bySlot.has(p.id)) bySlot.set(p.id, []); bySlot.get(p.id).push(places[i]); });
      parts = pieces.map(r => {
        const pl = bySlot.get(r.id) || [];
        const [x, y] = pl[0] || [C, C];
        const own = r.owner_id || r.is_common;
        if (r.level === 'space') {
          const cnt = looseCount(m, r.id);
          const match = !state.highlight || ownerMatch(nodeOwner(m, r.id)) || m.loose.some(it => it.node_id === r.id && ownerMatch(itemOwner(m, it)));
          const cx = pl.reduce((a, p) => a + p[0], 0) / pl.length, cy = pl.reduce((a, p) => a + p[1], 0) / pl.length;
          return `<g class="rk space${match ? '' : ' dim'}${state.pieceSel.ids.has(r.id) ? ' picked' : ''}" data-href="${nodeHref(m, r.id)}" data-drag="${r.id}" data-piece="${r.id}">
            <title>${esc(nodeLabel(r))} — ${cnt} loose item(s) · ${pl.length} slot(s) · drag to move</title>
            ${pl.map(([px, py]) => `<rect x="${px - size / 2}" y="${py - size / 2}" width="${size}" height="${size}" rx="${size * 0.22}"/>`).join('')}
            <text class="long" x="${cx}" y="${cy - (size > 34 ? 5 : 0)}">${esc(r.name && !/^Loose space \d+$/.test(r.name) ? r.name.slice(0, 7) : 'Loose')}</text>
            ${size > 34 ? `<text class="sub" x="${cx}" y="${cy + 9}">${cnt} item${cnt === 1 ? '' : 's'}</text>` : ''}
          </g>`;
        }
        const s = stats(m, r.id);
        const lbl = r.name ? r.name.replace(/^Rack /, '').slice(0, 6) : String(r.index + 1);
        return `<g class="rk${nodeMatches(m, r.id) ? '' : ' dim'}${state.pieceSel.ids.has(r.id) ? ' picked' : ''}" data-href="${nodeHref(m, r.id)}" data-drag="${r.id}" data-piece="${r.id}">
          <title>${esc(nodeLabel(r))} — ${s.used}/${s.cap} filled${own ? ' · ' + esc(ownerName(r.owner_id, r.is_common)) : ''} · drag to move</title>
          <rect x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}" rx="${size * 0.22}" style="fill:${fillColor(frac(s))}"/>
          ${own ? `<rect x="${x - size / 2 + 4}" y="${y + size / 2 - 7}" width="${size - 8}" height="3" rx="1.5" style="fill:${r.is_common ? 'var(--text-faint)' : userColor(r.owner_id)};stroke:none"/>` : ''}
          <text class="${lbl.length > 3 ? 'long' : ''}" x="${x}" y="${y - (size > 34 ? 5 : 0)}">${esc(lbl)}</text>
          ${size > 34 ? `<text class="sub" x="${x}" y="${y + 9}">${s.cap ? Math.round(100 * frac(s)) + '%' : '—'}</text>` : ''}
        </g>`;
      }).join('');
  }
  const lc = looseCount(m, null);
  const nr = pieces.filter(p => p.level === 'rack').length, ns = pieces.length - nr;
  return h('div', { class: 'dewar-wrap' }, h('div', { class: 'dewar', 'data-drop-parent': '', 'data-accepts': 'tank', 'data-plan': arranged ? '1' : null, style: { flex: '1 1 100%' } },
    h('div', { class: 'shelf-head' }, h('span', null, 'Top view'), lc ? h('span', { class: 'pill' }, `${lc} loose`) : null,
      h('span', { class: 'spacer' }), h('span', { class: 'faint' },
        arranged ? `${pieces.length}/${plan.slots.length} slots used` : plural(nr, 'rack') + (ns ? ` · ${plural(ns, 'loose space')}` : ''))),
    h('div', { html: `<svg viewBox="0 0 320 320" role="img" aria-label="Top view of ${esc(m.unit.name)}">
      <circle class="wall" cx="160" cy="160" r="156"/><circle class="inner" cx="160" cy="160" r="142"/>
      ${arranged ? '' : '<circle class="vapor" cx="160" cy="160" r="128"/>'}${parts}</svg>` })));
}
function shelfView(m, shelf) {
  const racks = kidsOf(m, shelf.id);
  return h('div', null,
    h('div', { class: 'cabinet' }, h('div', { class: 'cabinet-inner' }, h('div', { class: 'shelf', 'data-drop-parent': shelf.id, 'data-accepts': 'shelf' },
      h('div', { class: 'racks big', style: { '--slots': String(unitSlots(m)) } }, racks.map(r => shelfPiece(m, r)),
        freeSlot(m, shelf, unitSlots(m) - racks.reduce((a, p) => a + pieceWidth(p), 0)))))),
    h('p', { class: 'small faint', style: { marginTop: '8px' } }, 'Drag racks and loose spaces to reorder them (long-press on a phone).'));
}
function boxTile(m, b, big = false) {
  const s = stats(m, b.id);
  return h('div', { class: 'box-tile' + (big ? ' big' : '') + (nodeMatches(m, b.id) ? '' : ' dim') + (s.used ? '' : ' is-empty') + (state.movingBox?.id === b.id ? ' is-moving' : ''),
      'data-href': nodeHref(m, b.id), 'data-drag': b.id, 'data-box': b.id, 'data-move-target': b.id, 'data-label': nodeLabel(b),
      title: `${nodeLabel(b)} — ${s.used}/${s.cap} positions filled (${b.grid_rows}×${b.grid_cols})` },
    h('div', { class: 'lbl' }, h('span', null, shortLabel(nodeLabel(b)))),
    h('div', { class: 'tile-sub' }, `${s.used}/${s.cap}`),
    fillGauge(s), ownerBar(b));
}
/** "3 boxes · 2 items" — what's in a loose space at a glance. */
function spaceSummary(m, sp) {
  const bins = kidsOf(m, sp.id).filter(k => k.level === 'bin');
  const kinds = [...new Set(bins.map(b => b.kind || 'container'))];
  const n = looseCount(m, sp.id);
  return [bins.length ? plural(bins.length, kinds.length === 1 ? kinds[0].toLowerCase() : 'container') : null,
          n ? plural(n, 'item') : null].filter(Boolean).join(' · ') || 'empty';
}
/** A loose space standing where a box would be (in a row, or a tank rack). */
function boxSpaceTile(m, sp, big = false) {
  const n = looseCount(m, sp.id);
  return h('div', { class: 'box-tile space-box' + (big ? ' big' : ''), style: { '--w': String(sp.span || 1) }, 'data-href': nodeHref(m, sp.id), 'data-drag': sp.id, 'data-loose': sp.id,
      title: `${nodeLabel(sp)} — ${plural(n, 'loose item')}` },
    h('div', { class: 'lbl' }, h('span', null, shortLabel(nodeLabel(sp)))), h('div', { class: 'tile-sub' }, spaceSummary(m, sp)), ownerBar(sp));
}
const boxPiece = (m, b, big) => b.level === 'space' ? boxSpaceTile(m, b, big) : boxTile(m, b, big);
/** A loose space standing where a row would be (in a freezer rack): a dashed strip. */
function rowSpaceStrip(m, sp) {
  const n = looseCount(m, sp.id);
  return h('div', { class: 'rack-row space-row', style: { flexGrow: String(sp.span || 1) }, 'data-href': nodeHref(m, sp.id), 'data-drag': sp.id, 'data-loose': sp.id,
      title: `${nodeLabel(sp)} — ${plural(n, 'loose item')}` },
    h('b', null, nodeLabel(sp)), h('span', { class: 'small' }, spaceSummary(m, sp)), ownerBar(sp));
}
/** A loose space: a dashed area (wider for wider spaces) holding its loose items as cards. */
function itemCard(m, it) {
  const o = itemOwner(m, it);
  return h('button', { class: 'space-item' + (ownerMatch(o) ? '' : ' dim'), style: { '--cc': catColor(it.category_id) }, onclick: e => { e.stopPropagation(); openItem(it.id); } },
    h('b', null, it.name), h('span', null, [it.quantity, it.loose_where].filter(Boolean).join(' · ') || ' '));
}
function addHereButton(m, spot, label = '+ Add item') {
  return state.moving
    ? h('button', { class: 'space-item add', onclick: () => moveLoose(m, spot) }, `Put “${state.moving.name}” here`)
    : h('button', { class: 'space-item add', onclick: () => openItemForm({ m, shelf: spot, loose: true }) }, label);
}
/** A loose space: a dashed area holding containers (boxes, freezing cylinders…) and loose items. */
function spaceView(m, sp) {
  const list = m.loose.filter(i => i.node_id === sp.id);
  const bins = kidsOf(m, sp.id).filter(isContainer);
  const span = sp.span || 1;
  return h('div', null,
    h('div', { class: 'space-frame', style: { maxWidth: `${Math.min((bins.length ? 420 : 240) + 110 * span, 680)}px` } },
      bins.length ? h('div', { class: 'bins', 'data-drop-parent': sp.id, 'data-accepts': 'space' }, bins.map(b => {
        if (b.level === 'box') {
          const n = (m.byBox.get(b.id) || []).length, cap = b.grid_rows * b.grid_cols;
          return h('div', { class: 'bin-card' + (n ? '' : ' is-empty') + (state.movingBox?.id === b.id ? ' is-moving' : ''), 'data-href': nodeHref(m, b.id), 'data-drag': b.id,
              'data-box': b.id, 'data-move-target': b.id, 'data-label': nodeLabel(b), title: `Open ${nodeLabel(b)} · drag onto another box to swap` },
            h('div', { class: 'bin-head' }, h('span', { class: 'bin-kind' }, b.kind), h('b', null, nodeLabel(b)), h('span', { class: 'spacer' }),
              h('span', { class: 'small faint' }, `${b.grid_rows}×${b.grid_cols} · ${n}/${cap}`), ownerBar(b)),
            h('div', { class: 'bin-fill' }, h('i', { style: { width: `${cap ? Math.round(100 * n / cap) : 0}%` } })));
        }
        const its = m.loose.filter(i => i.node_id === b.id);
        return h('div', { class: 'bin-card', 'data-href': nodeHref(m, b.id), 'data-drag': b.id, title: `Open ${nodeLabel(b)} · drag to reorder` },
          h('div', { class: 'bin-head' }, h('span', { class: 'bin-kind' }, b.kind || 'Container'), h('b', null, nodeLabel(b)), h('span', { class: 'spacer' }),
            h('span', { class: 'small faint' }, plural(its.length, 'item')), ownerBar(b)),
          its.length ? h('div', { class: 'bin-items' }, its.slice(0, 6).map(it => itemCard(m, it)),
            its.length > 6 ? h('span', { class: 'small faint' }, `+${its.length - 6} more`) : null) : null);
      })) : null,
      list.length ? (bins.length ? h('h3', { class: 'space-sub' }, 'Not in a container') : null) : null,
      list.map(it => itemCard(m, it)),
      h('div', { class: 'row' }, addHereButton(m, sp),
        state.movingBox && !bins.some(x => x.id === state.movingBox.id)
          ? h('button', { class: 'space-item add put-box', onclick: () => finishBoxMove(sp.id, true) }, `Put ${state.movingBox.name} here`) : null,
        h('button', { class: 'space-item add', onclick: () => addContainerDialog(m, sp) }, '+ Add container'))),
    h('p', { class: 'small faint', style: { marginTop: '8px' } },
      `${span} ${spanWord(m, sp.parent_id ? m.nodes.get(sp.parent_id).level : null, span)} · ${plural(bins.length, 'container')} · ${plural(looseCount(m, sp.id), 'item')}`));
}
/** A container in a loose space (box, freezing cylinder…): its loose items. */
function binView(m, b) {
  const list = m.loose.filter(i => i.node_id === b.id);
  return h('div', null,
    h('div', { class: 'space-frame bin-frame' },
      h('div', { class: 'bin-head big' }, h('span', { class: 'bin-kind' }, b.kind || 'Container'), h('b', null, nodeLabel(b))),
      list.map(it => itemCard(m, it)), addHereButton(m, b)),
    h('p', { class: 'small faint', style: { marginTop: '8px' } }, `${plural(list.length, 'item')} · in ${nodeLabel(m.nodes.get(b.parent_id))}`));
}
/** Rows / columns / position-label fields for a box grid. */
function gridInputs(rows, cols, style) {
  const s = h('select', { name: 'label_style', class: 'input' }, h('option', { value: 'grid' }, 'A1, A2, … (grid)'), h('option', { value: 'number' }, '1, 2, 3 … (numbered)'));
  s.value = style || 'grid';
  return h('div', { class: 'grid3' },
    field('Rows', inp('grid_rows', rows, { type: 'number', min: 1, max: 26 })),
    field('Columns', inp('grid_cols', cols, { type: 'number', min: 1, max: 26 })),
    field('Position labels', s));
}
function addContainerDialog(m, sp) {
  const types = state.containerTypes || [];
  const err = h('p', { class: 'error' });
  const kind = h('select', { name: 'kind', class: 'input' }, types.map(t => h('option', { value: t.name }, t.name)));
  const boxy = () => /box/i.test(kind.value);
  const gridOn = h('input', { type: 'checkbox', name: 'has_grid' });
  const gridFields = gridInputs(9, 9, 'grid');
  let touched = false;
  const sync = () => { if (!touched) gridOn.checked = boxy(); gridFields.hidden = !gridOn.checked; };
  kind.addEventListener('change', sync);
  gridOn.addEventListener('change', () => { touched = true; sync(); });
  const form = h('form', { class: 'stack' },
    h('p', { class: 'small muted' }, `A container in ${nodeLabel(sp)} — e.g. a cardboard box or a freezing cylinder. New types can be added under Settings.`),
    h('div', { class: 'grid3' }, field('Type', kind), field('How many', inp('count', 1, { type: 'number', min: 1, max: 50 })),
      field('Name', inp('name', '', { placeholder: 'optional — only for one' }))),
    h('label', { class: 'check' }, gridOn, ' Give it a grid of tube positions (like a box in a rack)'),
    gridFields, err);
  sync();
  const go = async () => {
    const v = formData(form);
    if (!v.kind) { err.textContent = 'Add a container type under Settings first.'; return; }
    const n = Math.max(1, +v.count || 1);
    const grid = gridOn.checked ? { grid_rows: +v.grid_rows, grid_cols: +v.grid_cols, label_style: v.label_style } : null;
    try { await api('POST', `/api/units/${m.unit.id}/nodes`, { parent_id: sp.id, level: 'bin', kind: v.kind, name: v.name, count: n, grid }); close(); toast(n > 1 ? `Added ${n} ${v.kind.toLowerCase()}s` : `${v.kind} added`); refresh(); }
    catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: `Add a container to ${nodeLabel(sp)}`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Add')] });
}
function rackView(m, rack) {
  if (isTank(m)) {
    const boxes = kidsOf(m, rack.id);
    if (!boxes.length) return h('div', { class: 'card empty-note' }, 'This rack has no boxes yet — add boxes from the panel.');
    return h('div', null,
      h('div', { class: 'rack-frame row-frame tank-rack' }, h('div', { class: 'rack-row', 'data-drop-parent': rack.id, 'data-accepts': 'rack' },
        h('div', { class: 'row-boxes col' }, boxes.map(b => boxPiece(m, b, true))))),
      h('p', { class: 'small faint', style: { marginTop: '8px' } }, 'Box 1 is at the top of the rack. Drag a box onto an empty box to move it there, or onto another box to swap them (long-press on a phone).'));
  }
  const rowsN = kidsOf(m, rack.id);
  if (!rowsN.length) return h('div', { class: 'card empty-note' }, 'This rack has no rows yet — add rows from the panel.');
  // Every box in the rack is the same width: the fullest row sets the scale.
  const realRows = rowsN.filter(r => r.level === 'row');
  const boxSlots = Math.max(1, ...realRows.map(r => kidsOf(m, r.id).reduce((a, b) => a + pieceWidth(b), 0)));
  return h('div', { class: 'rack-frame', style: { '--slots': String(boxSlots) }, 'data-drop-parent': rack.id, 'data-accepts': 'rack' }, rowsN.map(r => {
    if (r.level === 'space') return rowSpaceStrip(m, r);
    const s = stats(m, r.id);
    const kids = kidsOf(m, r.id);
    return h('div', { class: 'rack-row' + (nodeMatches(m, r.id) ? '' : ' dim'), 'data-drop-parent': r.id, 'data-accepts': 'row', 'data-drag': r.id },
      h('div', { class: 'row-lbl', 'data-href': nodeHref(m, r.id), title: 'Open row' }, nodeLabel(r), h('small', null, `${s.used}/${s.cap}`)),
      h('div', { class: 'row-boxes' }, kids.map(b => boxPiece(m, b)), freeSlot(m, r, boxSlots - kids.reduce((a, b) => a + pieceWidth(b), 0))));
  }), h('p', { class: 'small faint rack-hint' }, 'Drag rows by their label to reorder them. Drag a box onto an empty box to move it there, onto another box to swap them, or onto a loose space (long-press on a phone).'));
}
function rowView(m, row) {
  const boxes = kidsOf(m, row.id);
  if (!boxes.length) return h('div', { class: 'card empty-note' }, 'This row has no boxes yet — add boxes from the panel.');
  return h('div', null,
    h('div', { class: 'rack-frame row-frame' }, h('div', { class: 'rack-row', 'data-drop-parent': row.id, 'data-accepts': 'row' }, h('div', { class: 'row-boxes col' }, boxes.map(b => boxPiece(m, b, true))))),
    h('p', { class: 'small faint', style: { marginTop: '8px' } }, 'Drag a box onto an empty box to move it there, or onto another box to swap them (long-press on a phone). To move a box further, open it and choose “Move box”.'));
}

// ---------- Box view ----------
function boxView(m, box, query) {
  const items = m.byBox.get(box.id) || [];
  const grid = new Map(items.map(it => [it.pos_row + ',' + it.pos_col, it]));
  const sel = state.boxSel;
  const hlId = query.hl ? +query.hl : null;
  const R = box.grid_rows, C = box.grid_cols;
  const compact = C > 12;
  const g = h('div', { class: 'box-grid' + (compact ? ' compact' : ''), 'data-box-keep': true, style: { gridTemplateColumns: `22px repeat(${C}, minmax(0, 1fr))` } });
  g.append(h('div'));
  for (let c = 0; c < C; c++) g.append(h('div', { class: 'hdr' }, box.label_style === 'number' ? '' : c + 1));
  for (let r = 0; r < R; r++) {
    g.append(h('div', { class: 'hdr' }, box.label_style === 'number' ? '' : String.fromCharCode(65 + r)));
    for (let c = 0; c < C; c++) {
      const key = r + ',' + c, it = grid.get(key), pl = posLabel(box, r, c);
      const dim = it && !ownerMatch(itemOwner(m, it));
      const cell = h('div', {
        'data-r': r, 'data-c': c,
        class: 'cell ' + (it ? 'filled' : 'empty') + (sel.cells.has(key) ? ' sel' : '') + (it && it.id === hlId ? ' hl' : '') + (dim ? ' dim' : ''),
        style: it ? { '--cc': catColor(it.category_id) } : null,
        title: it ? `${pl}: ${it.name}${it.category_id ? ' · ' + state.catsById.get(it.category_id)?.name : ''}${it.quantity ? ' · ' + it.quantity : ''}` : `${pl} — empty`,
      }, h('span', { class: 'pos' }, pl), it ? h('span', { class: 'nm' }, it.name) : null);
      cell.addEventListener('click', e => onCell(e, m, box, r, c, it));
      g.append(cell);
    }
  }
  enableBoxDragSelect(g, box);
  state.boxPaste = { m, box };
  const ui = state.boxUI = { m, box, grid, g, panelKey: null,
    toolbar: h('div', { class: 'toolbar', 'data-box-keep': true }),
    panel: h('div', { class: 'card pos-panel', 'data-box-keep': true, hidden: true }) };
  paintBoxSelection();
  const sorted = [...items].sort((a, b) => a.pos_row - b.pos_row || a.pos_col - b.pos_col);
  return h('div', { class: 'box-wrap' + (state.moving ? ' moving' : '') },
    ui.toolbar, g,
    h('div', { class: 'card', 'data-box-keep': true, style: { marginTop: '16px' } },
      h('div', { class: 'card-head' }, h('h2', null, `Contents (${items.length}/${R * C})`)),
      sorted.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'list' },
        h('thead', null, h('tr', null, ['Pos', 'Item', 'Category', 'Owner', 'Qty', 'Added'].map(x => h('th', null, x)))),
        h('tbody', null, sorted.map(it => {
          const o = itemOwner(m, it);
          return h('tr', { class: 'clickable', onclick: () => selectBoxCell(it.pos_row, it.pos_col) },
            h('td', { class: 'mono' }, posLabel(box, it.pos_row, it.pos_col)), h('td', { class: 'nm' }, it.name),
            h('td', null, catLabel(it.category_id)), h('td', null, ownerChip(o.owner_id, o.common, { short: true, inherit: o.from !== 'item' })),
            h('td', null, it.quantity || ''), h('td', { class: 'small muted' }, fmtDate(it.date_added)));
        })))) : h('p', { class: 'empty-note' }, 'Empty box. Select a position above to add an item.')));
}
function selectBoxCell(r, c) {
  state.boxSel.cells.clear();
  state.boxSel.cells.add(r + ',' + c);
  paintBoxSelection();
}
function clearBoxSelection() {
  state.boxSel.cells.clear();
  paintBoxSelection();
}
/** Show the current selection on the grid, toolbar and side panel, without reloading the page. */
function paintBoxSelection() {
  const ui = state.boxUI;
  if (!ui) return;
  const sel = state.boxSel;
  for (const el of ui.g.querySelectorAll('.cell')) el.classList.toggle('sel', sel.cells.has(el.dataset.r + ',' + el.dataset.c));
  ui.toolbar.replaceChildren(...boxToolbarParts(ui));
  paintPositionPanel(ui);
}
function boxToolbarParts(ui) {
  const { m, box, grid } = ui, sel = state.boxSel, keys = [...sel.cells], n = keys.length;
  if (!n) {
    const mouse = matchMedia('(hover: hover)').matches;
    return [h('span', { class: 'small faint' }, mouse
      ? `Click a position to select it, or drag across several. Press ${PASTE_KEY} to paste from Excel into the selection.`
      : 'Tap a position to select it. Press and hold, then drag, to select several.')];
  }
  const items = keys.map(k => grid.get(k)).filter(Boolean), empty = keys.filter(k => !grid.has(k));
  const [r, c] = keys[0].split(',').map(Number);
  return [
    h('span', { class: 'small muted' }, n === 1 ? `${posLabel(box, r, c)} selected` : `${n} selected`),
    n > 1 && empty.length ? h('button', { class: 'btn sm primary', onclick: () => openItemForm({ m, box, positions: empty.map(k => k.split(',').map(Number)) }) }, `+ Add item to ${plural(empty.length, 'position')}`) : null,
    n > 1 && items.length ? h('button', { class: 'btn sm', onclick: () => openBulkEdit(m, box, items) }, `Edit ${plural(items.length, 'item')}`) : null,
    n > 1 && items.length ? h('button', { class: 'btn sm danger', onclick: () => removeDialog(items, () => { sel.cells.clear(); refresh(); }) }, `Remove ${plural(items.length, 'item')}`) : null,
    h('button', { class: 'btn sm ghost', onclick: clearBoxSelection }, 'Deselect all'),
  ].filter(Boolean);
}
/** Side panel for a single selected position: what's in it, or a way to add something. */
async function paintPositionPanel(ui) {
  const keys = [...state.boxSel.cells], key = keys.length === 1 ? keys[0] : null, { panel, box, m } = ui;
  if (ui.panelKey === key) return;
  ui.panelKey = key;
  panel.hidden = !key;
  if (!key) { panel.replaceChildren(); return; }
  const [r, c] = key.split(',').map(Number), pl = posLabel(box, r, c), summary = ui.grid.get(key);
  const head = title => h('div', { class: 'card-head' },
    h('div', { style: { minWidth: 0 } }, h('div', { class: 'small muted' }, `${nodeLabel(box)} · ${pl}`), h('h2', { class: 'pos-title' }, title)),
    h('button', { class: 'btn sm ghost', 'aria-label': 'Deselect', onclick: clearBoxSelection }, '✕'));
  if (!summary) {
    panel.replaceChildren(head('Empty position'),
      h('button', { class: 'btn primary', onclick: () => openItemForm({ m, box, positions: [[r, c]], allowFill: true }) }, '+ Add item'));
    return;
  }
  panel.replaceChildren(head(summary.name), h('p', { class: 'small faint' }, 'Loading…'));
  let it;
  try { it = await api('GET', `/api/items/${summary.id}`); }
  catch (e) { if (ui.panelKey === key) panel.replaceChildren(head(summary.name), h('p', { class: 'error' }, e.message)); return; }
  if (ui.panelKey !== key || state.boxUI !== ui) return;
  panel.replaceChildren(...[head(it.name),
    h('dl', { class: 'kv' }, itemKv(it).filter(([k]) => k !== 'Location').map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
    it.notes ? h('div', { class: 'pos-section' }, h('h3', null, 'Notes'), h('p', { style: { whiteSpace: 'pre-wrap', marginTop: '4px' } }, it.notes)) : null,
    h('div', { class: 'row pos-actions' },
      h('button', { class: 'btn sm', onclick: () => openItemForm({ item: it }) }, 'Edit'),
      h('button', { class: 'btn sm', onclick: () => { state.boxSel.cells.clear(); state.movingBox = null; state.moving = { id: it.id, name: it.name }; renderBanner(); toast('Pick the new spot'); refresh(); } }, 'Move'),
      h('button', { class: 'btn sm danger', onclick: () => removeDialog([it], refresh) }, 'Remove…')),
    h('details', { class: 'pos-section' }, h('summary', null, `History (${it.history.length})`),
      h('ul', { class: 'feed' }, it.history.map(a => h('li', null,
        h('span', { class: 'act ' + a.action.split('.')[1] }), h('span', { class: 'when', title: a.at + ' UTC' }, fmtWhen(a.at)),
        h('span', null, h('span', { class: 'who' }, a.user_name || 'Someone'), ' ', lowerFirst(a.summary)))))),
  ].filter(Boolean));
}
// Clicking anywhere outside the box (or pressing Esc) clears the selection.
document.addEventListener('click', e => {
  if (!state.boxUI || !state.boxSel.cells.size || Date.now() < boxDrag.suppressClickUntil) return;
  if (!e.target.isConnected || e.target.closest('[data-box-keep], .modal-back, #toast, select, input, textarea')) return;
  clearBoxSelection();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && state.boxUI && !boxDrag.active && !document.querySelector('.modal-back')) clearBoxSelection();
});
function catLabel(id) {
  const c = state.catsById.get(id);
  return c ? h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, h('i', { class: 'dot', style: { background: c.color } }), c.name) : h('span', { class: 'faint' }, '—');
}
/** Drag across a box to select a rectangle of positions. Touch: press and hold first, so a normal swipe
 *  still scrolls the page. Shift/Cmd adds to the selection. */
function enableBoxDragSelect(grid, box) {
  grid.addEventListener('pointerdown', e => {
    if (e.button !== 0 || state.moving || boxDrag.active) return;
    const start = e.target.closest('.cell');
    const sel = state.boxSel;
    if (!start) return;
    const touch = e.pointerType !== 'mouse';
    let held = !touch, holdTimer = null;
    const r0 = +start.dataset.r, c0 = +start.dataset.c;
    const adding = e.shiftKey || e.metaKey || e.ctrlKey;
    const cells = [...grid.querySelectorAll('.cell')];
    let rect = null;
    // The position under the pointer, clamped so dragging past an edge selects up to that edge.
    const at = (x, y) => {
      const a = cells[0].getBoundingClientRect(), b = cells[cells.length - 1].getBoundingClientRect();
      const px = box.grid_cols > 1 ? (b.left - a.left) / (box.grid_cols - 1) : 1, py = box.grid_rows > 1 ? (b.top - a.top) / (box.grid_rows - 1) : 1;
      return [Math.max(0, Math.min(box.grid_rows - 1, Math.floor((y - a.top + (py - a.height) / 2) / py))),
              Math.max(0, Math.min(box.grid_cols - 1, Math.floor((x - a.left + (px - a.width) / 2) / px)))];
    };
    const inRect = el => rect && +el.dataset.r >= rect[0] && +el.dataset.r <= rect[2] && +el.dataset.c >= rect[1] && +el.dataset.c <= rect[3];
    const paint = () => { grid.classList.toggle('replacing', !!rect && !adding); for (const el of cells) el.classList.toggle('sel-preview', !!inRect(el)); };
    const stop = () => {
      boxDrag.active = false;
      clearTimeout(holdTimer);
      document.removeEventListener('touchmove', noScroll);
      grid.removeEventListener('contextmenu', noMenu);
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel); document.removeEventListener('keydown', key);
    };
    const move = ev => {
      if (ev.pointerId !== e.pointerId) return;
      if (!held) {       // a swipe before the hold finishes is a normal scroll
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 8) stop();
        return;
      }
      const [r, c] = at(ev.clientX, ev.clientY);
      if (!rect && r === r0 && c === c0) return;       // still a plain click
      rect = [Math.min(r0, r), Math.min(c0, c), Math.max(r0, r), Math.max(c0, c)];
      ev.preventDefault();
      paint();
    };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      stop();
      if (!rect) return;
      boxDrag.suppressClickUntil = Date.now() + 300;
      if (!adding) sel.cells.clear();
      for (let r = rect[0]; r <= rect[2]; r++) for (let c = rect[1]; c <= rect[3]; c++) sel.cells.add(r + ',' + c);
      rect = null;
      paint();
      paintBoxSelection();
    };
    const noScroll = ev => { if (held) ev.preventDefault(); };
    const noMenu = ev => ev.preventDefault();
    const cancel = () => { stop(); rect = null; paint(); };
    const key = ev => { if (ev.key === 'Escape') { if (rect) boxDrag.suppressClickUntil = Date.now() + 300; cancel(); } };
    boxDrag.active = true;
    if (touch) {
      document.addEventListener('touchmove', noScroll, { passive: false });
      grid.addEventListener('contextmenu', noMenu);
      holdTimer = setTimeout(() => { held = true; rect = [r0, c0, r0, c0]; paint(); }, 320);
    }
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel); document.addEventListener('keydown', key);
  });
}
const boxDrag = { active: false, suppressClickUntil: 0 };

// ---------- Paste a section from Excel / Google Sheets into a box ----------
/** Spreadsheet clipboard text (tabs + newlines, quoted when a cell contains them) → rows of cells. */
function parseSheet(text, keepBlanks = false) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  let rows = [], row = [], cell = '', quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (t[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (quoted) rows = t.split('\n').map(l => l.split('\t'));   // a stray quote: read it literally
  else { row.push(cell); rows.push(row); }
  rows = rows.map(r => r.map(v => v.replace(/\s+/g, ' ').trim()));
  if (keepBlanks) {   // the exact copied range: only the clipboard's final line break is dropped
    if (rows.length > 1 && rows[rows.length - 1].length === 1 && !rows[rows.length - 1][0]) rows.pop();
    const full = Math.max(...rows.map(r => r.length));
    return rows.map(r => Array.from({ length: full }, (_, i) => r[i] || ''));
  }
  while (rows.length && rows[rows.length - 1].every(v => !v)) rows.pop();
  const width = Math.max(0, ...rows.map(r => r.reduce((w, v, i) => v ? i + 1 : w, 0)));
  return rows.map(r => Array.from({ length: width }, (_, i) => r[i] || ''));
}
const PASTE_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';
/** Paste spreadsheet cells into a box. One position selected: it's the top-left corner.
 *  Several selected: they must form a rectangle the same size as the copied section. */
async function pasteIntoBox(m, box, text) {
  const R = box.grid_rows, C = box.grid_cols;
  const picked = [...state.boxSel.cells].map(k => k.split(',').map(Number));
  if (!picked.length) { toast('Select a position in the box first, then paste', true); return; }
  const r0 = Math.min(...picked.map(p => p[0])), c0 = Math.min(...picked.map(p => p[1]));
  const copied = parseSheet(text, true), tall = copied.length, wide = copied[0]?.length || 0;
  const cells = [];
  copied.forEach((row, i) => row.forEach((name, j) => { if (name) cells.push({ r: r0 + i, c: c0 + j, name }); }));
  if (!cells.length) return;
  if (picked.length > 1) {
    const selTall = Math.max(...picked.map(p => p[0])) - r0 + 1, selWide = Math.max(...picked.map(p => p[1])) - c0 + 1;
    if (selTall * selWide !== picked.length) { toast(`Nothing pasted: the selection isn't a solid rectangle. The copied section is ${tall} × ${wide}.`, true); return; }
    if (selTall !== tall || selWide !== wide) { toast(`Nothing pasted: you copied ${tall} × ${wide}, but selected ${selTall} × ${selWide}.`, true); return; }
  } else if (cells.some(x => x.r >= R || x.c >= C)) { toast(`Nothing pasted: this ${tall} × ${wide} section doesn't fit. Only ${R - r0} × ${C - c0} positions are available from ${posLabel(box, r0, c0)}.`, true); return; }
  if (cells.some(x => x.name.length > 200)) { toast('Nothing pasted: a cell is longer than the 200-character limit for item names.', true); return; }
  const existing = new Map((m.byBox.get(box.id) || []).map(it => [it.pos_row + ',' + it.pos_col, it]));
  const over = cells.map(x => [x, existing.get(x.r + ',' + x.c)]).filter(([x, old]) => old && old.name !== x.name).map(([, old]) => old);
  if (cells.every(x => existing.get(x.r + ',' + x.c)?.name === x.name)) { toast('Those positions already match'); return; }
  const send = async overwrite => {
    try {
      const r = await api('POST', '/api/items/paste', { node_id: box.id, category_id: null, cells, overwrite_ids: overwrite ? over.map(it => it.id) : [] });
      if (r.conflicts) { toast('This box just changed, so nothing was pasted. Try again.', true); refresh(); return false; }
      state.boxSel.cells.clear();
      for (const x of cells) state.boxSel.cells.add(x.r + ',' + x.c);   // leave what was pasted selected, ready to edit
      toast(`Pasted ${plural(r.created, 'item')} at ${posLabel(box, r0, c0)}${r.replaced ? ` (${r.replaced} replaced)` : ''}`);
      refresh();
      return true;
    } catch (x) { toast(x.message, true); return false; }
  };
  if (!over.length) { await send(false); return; }
  const go = h('button', { class: 'btn danger', onclick: async () => { go.disabled = true; await send(true); close(); } }, `Replace ${plural(over.length, 'item')}`);
  const close = openModal({ title: `Replace ${plural(over.length, 'item')}?`,
    body: h('div', { class: 'stack' },
      h('p', null, `Pasting at ${posLabel(box, r0, c0)} would replace:`),
      h('ul', { class: 'small' }, over.slice(0, 12).map(it => h('li', null, `${posLabel(box, it.pos_row, it.pos_col)}: ${it.name}`)),
        over.length > 12 ? h('li', null, `and ${over.length - 12} more`) : null),
      h('p', { class: 'small muted' }, 'Replaced items are logged as removed. You can undo the whole paste from the Log.')),
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go] });
}
// Cmd/Ctrl+V on a box page pastes into the box (typing fields and open dialogs keep normal paste).
document.addEventListener('paste', e => {
  const ctx = state.boxPaste;
  if (!ctx || state.moving || document.querySelector('.modal-back')) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const text = e.clipboardData?.getData('text/plain');
  if (!text || !text.trim()) return;
  e.preventDefault();
  pasteIntoBox(ctx.m, ctx.box, text);
});
async function onCell(e, m, box, r, c, it) {
  if (Date.now() < boxDrag.suppressClickUntil) return;   // the click that ends a drag-selection
  const key = r + ',' + c, sel = state.boxSel;
  if (state.moving && !it) {
    const mv = state.moving;
    const ok = await attempt(() => api('POST', `/api/items/${mv.id}/move`, { unit_id: m.unit.id, node_id: box.id, pos: [r, c] }), `Moved to ${nodeLabel(box)} ${posLabel(box, r, c)}`);
    if (ok) { state.moving = null; sel.cells.clear(); sel.cells.add(key); refresh(); }
    return;
  }
  if (state.moving) return;
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    sel.cells.has(key) ? sel.cells.delete(key) : sel.cells.add(key);
    paintBoxSelection();
    return;
  }
  selectBoxCell(r, c);
}

// ---------- Side panels ----------
function unitSide(m) {
  const u = m.unit, t = TYPES[u.type];
  const kv = [['Type', t.label], ['Location', u.location], ['Size', u.size], ['Manufacturer', u.manufacturer], ['Device name', u.device_name], ['Model', u.model],
    ['Serial no.', u.serial_number], ['Inventory no.', u.inventory_number],
    ['Last defrost', u.last_defrost ? `${fmtDate(u.last_defrost)} (${ago(u.last_defrost)})` : null],
    ['Last PM', u.last_pm ? `${fmtDate(u.last_pm)} (${ago(u.last_pm)})` : null]].filter(([, v]) => v);
  const boxed = u.stored - u.loose;
  return [
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', null, 'Details'), h('a', { class: 'btn sm', href: `#/unit/${u.id}/edit` }, 'Edit')),
      h('dl', { class: 'kv' }, kv.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]),
        h('dt', null, 'Assigned to'), h('dd', null, ownerChip(u.owner_id, u.is_common, { none: h('span', { class: 'faint' }, 'Unassigned') })),
        h('dt', null, 'Contents'), h('dd', null, `${boxed} / ${u.capacity} positions · ${u.loose} loose`)),
      u.notes ? h('p', { class: 'small muted', style: { marginTop: '10px', whiteSpace: 'pre-wrap' } }, u.notes) : null,
      h('div', { class: 'row', style: { marginTop: '12px' } },
        h('a', { class: 'btn sm ghost', href: `#/search?unit_id=${u.id}` }, 'List all items'),
        h('a', { class: 'btn sm ghost', href: `#/activity?unit_id=${u.id}` }, 'History'))),
  ];
}
/** Layout controls, shown on Details › Edit: what's in the unit, and adding to it. */
function layoutEditCard(m) {
  const u = m.unit;
  const describe = holderId => {
    const kids = kidsOf(m, holderId);
    const racks = kids.filter(x => x.level === 'rack'), spaces = kids.filter(x => x.level === 'space');
    const parts = [];
    if (racks.length) {
      const inner = childLevel(u.type, 'rack');
      const per = kidsOf(m, racks[0].id).length;
      parts.push(`${plural(racks.length, 'rack')}` + (per ? ` (${per} ${per === 1 ? inner : levelPlural(inner)} each)` : ''));
    }
    if (spaces.length) parts.push(spaces.map(sp => `${nodeLabel(sp)}${(sp.span || 1) > 1 ? ` (${sp.span} wide)` : ''}`).join(', '));
    return parts.join(' · ') || 'empty';
  };
  const rowsList = isTank(m)
    ? [h('li', null, h('a', { href: `#/unit/${u.id}` }, 'Tank'), ' — ', describe(null))]
    : kidsOf(m, null).map(sh => h('li', null, h('a', { href: nodeHref(m, sh.id) }, nodeLabel(sh)), ' — ', describe(sh.id)));
  return h('div', { class: 'card stack' },
    h('div', { class: 'card-head' }, h('h2', null, 'Layout')),
    rowsList.length ? h('ul', { class: 'layout-list' }, rowsList) : h('p', { class: 'small faint' }, 'Nothing set up yet.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn sm', type: 'button', onclick: () => addChildrenDialog(m, null) }, isTank(m) ? '+ Add rack' : '+ Add shelf'),
      isTank(m) ? h('button', { class: 'btn sm', type: 'button', onclick: () => addSpaceDialog(m, null) }, '+ Add loose space') : null,
      h('button', { class: 'btn sm', type: 'button', onclick: () => savePreset(m) }, 'Save as preset')),
    h('p', { class: 'small muted' }, isTank(m)
      ? 'To rename, reassign, re-fill or convert a rack, click it in the tank diagram. Shift-click (or “Select racks”) to pick several and turn them into one loose space, or drag them together.'
      : 'To rename, reassign or convert a shelf or rack, click it in the freezer diagram. Shift-click (or “Select racks”) to pick several racks and turn them into one loose space, or drag them together.'));
}
/** Loose spaces within reach of `scope`: the whole unit (null), a shelf, or a single loose space. */
function spacesIn(m, scope) {
  if (scope && (scope.level === 'space' || scope.level === 'bin')) return [scope];
  // Every loose space inside `scope` at any depth (beside racks, rows or boxes), in diagram order.
  const out = [];
  const walk = id => { for (const n of kidsOf(m, id)) { if (n.level === 'space') out.push(n); else if (n.level !== 'bin') walk(n.id); } };
  walk(scope ? scope.id : null);
  return out;
}
/** Where loose items can go: each loose space, then each container in it. */
function looseSpotsIn(m, scope) {
  if (scope && scope.level === 'bin') return [scope];
  return spacesIn(m, scope).flatMap(sp => [sp, ...kidsOf(m, sp.id).filter(k => k.level === 'bin')]);
}
/** Loose items card: everything lives in a loose space, so this lists the items in the spaces in scope. */
function looseCard(m, scope) {
  const spaces = looseSpotsIn(m, scope);
  const ids = new Set(spaces.map(sp => sp.id));
  const list = m.loose.filter(i => ids.has(i.node_id));
  const isSpace = scope && (scope.level === 'space' || scope.level === 'bin');
  const where = it => [chainOf(m, it.node_id).slice(scope ? 1 : 0).map(nodeLabel).join(' › '), it.loose_where].filter(Boolean).join(' · ');
  return h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', null, `Loose items (${list.length})`),
      spaces.length ? h('button', { class: 'btn sm', onclick: () => openItemForm({ m, shelf: scope, loose: true }) }, '+ Add') : null),
    isSpace && state.moving ? h('button', { class: 'btn sm primary', style: { marginBottom: '10px' }, onclick: () => moveLoose(m, scope) }, `Put “${state.moving.name}” here`) : null,
    list.length ? h('ul', { class: 'feed' }, list.map(it => {
      const o = itemOwner(m, it);
      return h('li', { class: 'clickable' + (ownerMatch(o) ? '' : ' dim'), onclick: () => openItem(it.id) },
        h('i', { class: 'dot', style: { background: catColor(it.category_id), marginTop: '5px' } }),
        h('span', { style: { flex: 1, minWidth: 0 } }, h('span', { class: 'what', style: { fontWeight: 600 } }, it.name),
          it.quantity ? h('span', { class: 'muted' }, ' · ' + it.quantity) : null,
          h('div', { class: 'small faint' }, where(it))),
        ownerChip(o.owner_id, o.common, { short: true, inherit: o.from !== 'item' }));
    })) : h('p', { class: 'small faint' }, spaces.length
      ? (isSpace ? 'Nothing in this loose space yet.' : 'Nothing in the loose spaces here yet.')
      : `Loose items (bottles, bags, kits…) go in a loose space on the diagram. ${scope ? 'This shelf has none yet — use “+ Add loose space” below, or select racks and choose “Make loose space…”.' : 'There are none yet — select racks and choose “Make loose space…”, or add one from a shelf or Details › Edit.'}`));
}
async function moveLoose(m, space) {
  const mv = state.moving;
  const ok = await attempt(() => api('POST', `/api/items/${mv.id}/move`, { unit_id: m.unit.id, node_id: space.id }), 'Moved');
  if (ok) { state.moving = null; refresh(); }
}
function nodeSide(m, node) {
  const inherited = node.parent_id ? nodeOwner(m, node.parent_id) : nodeOwner(m, null);
  const inhLabel = inherited.owner_id || inherited.common
    ? `Inherit — ${ownerName(inherited.owner_id, inherited.common)} (from ${inherited.from})` : 'Unassigned (inherit)';
  const form = h('form', { class: 'stack' },
    field('Name', inp('name', node.name, { placeholder: `${LEVEL[node.level]} ${node.index + 1}` }), 'optional'),
    field('Assigned to', ownerSelect(node.owner_id, node.is_common, inhLabel)),
    isContainer(node) ? field('Type', (() => { const sel = h('select', { name: 'kind', class: 'input' },
      [...new Set([...(state.containerTypes || []).map(t => t.name), node.kind].filter(Boolean))].map(n => h('option', { value: n }, n))); sel.value = node.kind || ''; return sel; })()) : null,
    node.level === 'space' ? field(kindHere(m, node) === 'row' ? 'Height' : 'Width', inp('span', node.span || 1, { type: 'number', min: 1, max: 30 }),
      `how many ${spanWord(m, node.parent_id ? m.nodes.get(node.parent_id).level : null, 2)} it takes up`) : null,
    isContainer(node) ? h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'has_grid', checked: node.level === 'box',
      onchange: e => { const el = e.target.closest('form').querySelector('.grid-fields'); if (el) el.hidden = !e.target.checked; } }),
      ' Grid of tube positions', h('span', { class: 'hint' }, ' — only while it holds nothing')) : null,
    node.level === 'bin' ? h('div', { class: 'grid-fields', hidden: true }, gridInputs(9, 9, 'grid')) : null,
    node.level === 'box' ? h('div', { class: 'grid2' },
      field('Rows', inp('grid_rows', node.grid_rows, { type: 'number', min: 1, max: 26 })),
      field('Columns', inp('grid_cols', node.grid_cols, { type: 'number', min: 1, max: 26 })),
      field('Position labels', (() => { const s = h('select', { name: 'label_style', class: 'input' }, h('option', { value: 'grid' }, 'A1, A2, … (grid)'), h('option', { value: 'number' }, '1, 2, 3 … (numbered)')); s.value = node.label_style; return s; })(), null, 'span-all')) : null,
    field('Notes', h('textarea', { name: 'notes', class: 'input' }, node.notes || '')),
    h('button', { class: 'btn primary', type: 'submit' }, 'Save'));
  form.onsubmit = async e => {
    e.preventDefault();
    const d = formData(form);
    const body = { name: d.name, notes: d.notes, ...ownerPayload(d.owner) };
    if (isContainer(node)) { body.kind = d.kind; body.has_grid = d.has_grid; }
    if ((node.level === 'box' || d.has_grid) && d.grid_rows) Object.assign(body, { grid_rows: +d.grid_rows, grid_cols: +d.grid_cols, label_style: d.label_style });
    if (node.level === 'space') body.span = +d.span || 1;
    if (await attempt(() => api('PUT', `/api/nodes/${node.id}`, body), 'Saved')) refresh();
  };
  const s = stats(m, node.id);
  const child = childLevel(m.unit.type, node.level);
  return [
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', null, LEVEL[node.level] + ' settings'),
        node.level === 'space' ? h('span', { class: 'small muted' }, plural(looseCount(m, node.id), 'item')) : h('span', { class: 'small muted' }, `${s.used}/${s.cap} filled`)),
      form),
    node.level === 'space' || node.level === 'bin' ? looseCard(m, node) : null,
    h('div', { class: 'card' },
      h('div', { class: 'row' },
        child ? h('button', { class: 'btn sm', onclick: () => addChildrenDialog(m, node) }, `+ Add ${levelPlural(child)}`) : null,
        ['shelf', 'rack', 'row'].includes(node.level) ? h('button', { class: 'btn sm', onclick: () => addSpaceDialog(m, node) }, '+ Add loose space') : null,
        ['rack', 'row', 'box'].includes(node.level) && !isContainer(node) ? h('button', { class: 'btn sm', onclick: () => convertNode(m, node) }, 'Replace with loose space') : null,
        node.level === 'space' ? h('button', { class: 'btn sm', onclick: () => convertNode(m, node) }, `Replace with ${LEVEL[kindHere(m, node)].toLowerCase()}`) : null,
        node.level === 'space' ? mergeButtons(m, node) : null,
        node.level === 'space' ? h('button', { class: 'btn sm', onclick: () => addContainerDialog(m, node) }, '+ Add container') : null,
        node.level === 'box' ? h('button', { class: 'btn sm', onclick: () => startBoxMove(m, node) }, 'Move box') : null,
        node.level === 'box' ? h('a', { class: 'btn sm', href: `#/search?unit_id=${m.unit.id}&q=${encodeURIComponent('"' + chainOf(m, node.id).map(nodeLabel).join(' › ') + ' ›"')}` }, 'Search in box') : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm danger', onclick: () => deleteNode(m, node) }, `Delete ${LEVEL[node.level].toLowerCase()}`))),
  ];
}
/** What normally stands where `node` stands: a rack on a shelf / in a tank, a row in a freezer rack, a box in a row or tank rack. */
const kindHere = (m, node) => childLevel(m.unit.type, node.parent_id ? m.nodes.get(node.parent_id).level : null);
/** Width unit for a loose space in `holder`. */
const spanWord = (m, holderLevel, n) => {
  const k = childLevel(m.unit.type, holderLevel);
  const w = { rack: 'rack-width', row: 'row', box: 'box-width' }[k] || 'slot';
  return n === 1 ? w : w + 's';
};
function addSpaceDialog(m, shelf, defaultSpan = 1) {
  const err = h('p', { class: 'error' });
  const kind = childLevel(m.unit.type, shelf ? shelf.level : null);
  const where = !shelf ? 'in the tank' : `in ${nodeLabel(shelf)}, in place of ${kind === 'row' ? 'a row' : 'a ' + kind}`;
  const form = h('form', { class: 'stack' },
    h('p', { class: 'small muted' }, `A loose space is room ${where} for things that aren't in boxes: bottles, bags, canes, bulky kits.`),
    h('div', { class: 'grid2' },
      field(kind === 'row' ? 'Height' : 'Width', inp('span', defaultSpan, { type: 'number', min: 1, max: 30 }), `in ${spanWord(m, shelf ? shelf.level : null, 2)}`),
      field('Name', inp('name', '', { placeholder: 'optional, e.g. Media bottles' }))), err);
  const go = async () => {
    const v = formData(form);
    try { await api('POST', `/api/units/${m.unit.id}/nodes`, { parent_id: shelf ? shelf.id : null, level: 'space', span: +v.span || 1, name: v.name }); close(); toast('Loose space added'); refresh(); }
    catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: `Add loose space to ${shelf ? nodeLabel(shelf) : m.unit.name}`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Add')] });
}
/** "Merge with …" for a loose space whose direct neighbour is also a loose space. */
function mergeButtons(m, node) {
  const sibs = kidsOf(m, node.parent_id);
  if (!node.parent_id && planFits(unitPlan(m.unit), sibs)) return null;   // fixed tank slots
  const i = sibs.findIndex(x => x.id === node.id);
  return [sibs[i - 1], sibs[i + 1]].map((nb, k) => nb && nb.level === 'space'
    ? h('button', { class: 'btn sm', title: 'Combine the two spaces into one (widths add up, items move over)', onclick: () => mergeSpaces(m, node, nb) },
        k === 0 ? `◀ Merge with ${nodeLabel(nb)}` : `Merge with ${nodeLabel(nb)} ▶`) : null);
}
async function mergeSpaces(m, a, b) {
  const [left, right] = kidsOf(m, a.parent_id).findIndex(x => x.id === a.id) < kidsOf(m, a.parent_id).findIndex(x => x.id === b.id) ? [a, b] : [b, a];
  const nItems = looseCount(m, right.id);
  const ok = await confirmBox(`Merge ${nodeLabel(right)} into ${nodeLabel(left)}?`,
    `${nodeLabel(left)} becomes ${(left.span || 1) + (right.span || 1)} rack-widths wide` +
    (nItems ? ` and takes over ${plural(nItems, 'item')} from ${nodeLabel(right)}` : '') + `. ${nodeLabel(right)} is removed. To split it again later, make it narrower and add a new loose space.`,
    { okText: 'Merge' });
  if (!ok) return;
  const r = await attempt(() => api('POST', `/api/nodes/${a.id}/merge`, { with_id: b.id }), 'Merged');
  if (r) location.hash = nodeHref(m, r.id);
}
async function convertNode(m, node) {
  if (node.level !== 'space') {
    const s = stats(m, node.id);
    if (s.used) { toast(`${nodeLabel(node)} still holds ${plural(s.used, 'item')} — move or remove them first.`, true); return; }
    const what = { rack: 'rack (and its empty boxes)', row: 'row (and its empty boxes)', box: 'box' }[node.level];
    const ok = await confirmBox(`Replace ${nodeLabel(node)} with a loose space?`,
      `The empty ${what} is removed and a loose-item space takes its place. You can resize the space afterwards, or turn it back.`,
      { okText: 'Replace with loose space' });
    if (ok && await attempt(() => api('POST', `/api/nodes/${node.id}/convert`), 'Now a loose space')) refresh();
    return;
  }
  if (looseCount(m, node.id)) { toast(`${nodeLabel(node)} still holds ${plural(looseCount(m, node.id), 'item')} — move or remove them first.`, true); return; }
  // Space → whatever stands beside it; ask what goes inside, defaulting to its neighbours.
  const kind = kindHere(m, node);
  const d = guessLayout(m, node.parent_id, kind);
  if (!kidsOf(m, node.parent_id).some(x => x.level === kind)) Object.assign(d, TYPES[m.unit.type].layout);
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'stack' },
    h('div', { class: 'grid2' }, layoutFieldsBelow(m.unit.type, kind, d)), gridFields(d), err);
  const go = async () => {
    const v = formData(form);
    const layout = { grid_rows: +v.grid_rows, grid_cols: +v.grid_cols, label_style: v.label_style };
    for (const k of ['rows', 'boxes']) if (v[k] !== undefined) layout[k] = +v[k];
    try { await api('POST', `/api/nodes/${node.id}/convert`, { layout }); close(); toast(`Now a ${LEVEL[kind].toLowerCase()}`); refresh(); }
    catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: `Replace ${nodeLabel(node)} with a ${LEVEL[kind].toLowerCase()}`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, `Replace with ${LEVEL[kind].toLowerCase()}`)] });
}
function layoutFieldsBelow(type, level, defaults) {
  // inputs for the levels strictly below `level` (the level being added)
  const out = [];
  const labels = { racks: 'Racks per shelf', rows: 'Rows per rack', boxes: type === 'ln2' ? 'Boxes per rack' : 'Boxes per row' };
  let lvl = childLevel(type, level);
  while (lvl) {
    const k = LAYOUT_KEY[lvl];
    out.push(field(labels[k], inp(k, defaults[k] ?? 1, { type: 'number', min: 0, max: 40 })));
    lvl = childLevel(type, lvl);
  }
  return out;
}
function guessLayout(m, parentId, level) {
  // Copy structure from an existing sibling so "add rack" makes racks like the others.
  const sib = kidsOf(m, parentId).find(x => x.level === level);
  const d = { racks: 4, rows: 4, boxes: 4, grid_rows: 9, grid_cols: 9, ...TYPES[m.unit.type].layout };
  let n = sib;
  let lvl = level;
  while (n && childLevel(m.unit.type, lvl)) {
    const kids = kidsOf(m, n.id);
    lvl = childLevel(m.unit.type, lvl);
    d[LAYOUT_KEY[lvl]] = kids.length;
    n = kids[0];
  }
  if (n && n.level === 'box') { d.grid_rows = n.grid_rows; d.grid_cols = n.grid_cols; d.label_style = n.label_style; }
  return d;
}
function addChildrenDialog(m, parent, defaultCount = 1) {
  const level = childLevel(m.unit.type, parent ? parent.level : null);
  const d = guessLayout(m, parent ? parent.id : null, level);
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'stack' },
    h('div', { class: 'grid2' },
      field(`Number of ${levelPlural(level)} to add`, inp('count', defaultCount, { type: 'number', min: 1, max: 40 }), null, 'span-all'),
      layoutFieldsBelow(m.unit.type, level, d)),
    gridFields(d),
    level === 'shelf' ? (() => {
      // New shelves can also get loose-space sections (with containers), like the existing ones.
      const first = kidsOf(m, null).find(x => x.level === 'shelf');
      const spaces = first ? kidsOf(m, first.id).filter(x => x.level === 'space') : [];
      const ctype = h('select', { name: 'container_type', class: 'input' }, (state.containerTypes || []).map(t => h('option', { value: t.name }, t.name)));
      return [h('div', { class: 'grid3' },
        field('Loose-space sections / shelf', inp('sections', spaces.length, { type: 'number', min: 0, max: 20 })),
        field('Containers in each', inp('containers', 0, { type: 'number', min: 0, max: 50 })),
        field('Container type', ctype)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'container_grid', checked: /box/i.test(ctype.value || '') }),
          ' Give the containers a grid of tube positions (box size above)')];
    })() : null,
    err);
  const go = async () => {
    const v = formData(form);
    const layout = {};
    for (const k of ['racks', 'rows', 'boxes', 'grid_rows', 'grid_cols', 'sections', 'containers']) if (v[k] !== undefined) layout[k] = +v[k];
    if (v.container_type) layout.container_type = v.container_type;
    layout.container_grid = !!v.container_grid;
    layout.label_style = v.label_style;
    try {
      await api('POST', `/api/units/${m.unit.id}/nodes`, { parent_id: parent ? parent.id : null, count: +v.count, layout });
      close(); toast('Added'); refresh();
    } catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({
    title: `Add ${LEVEL[level].toLowerCase()}s to ${parent ? nodeLabel(parent) : m.unit.name}`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Add')],
  });
}
function gridFields(d) {
  const preset = h('select', { class: 'input' },
    GRID_PRESETS.map(([r, c]) => h('option', { value: `${r}x${c}` }, `${r} × ${c} (${r * c})`)), h('option', { value: 'custom' }, 'Custom…'));
  const rIn = inp('grid_rows', d.grid_rows, { type: 'number', min: 1, max: 26 });
  const cIn = inp('grid_cols', d.grid_cols, { type: 'number', min: 1, max: 26 });
  const style = h('select', { name: 'label_style', class: 'input' }, h('option', { value: 'grid' }, 'A1, A2, … (grid)'), h('option', { value: 'number' }, '1, 2, 3 … (numbered)'));
  style.value = d.label_style || 'grid';
  const sync = () => { const k = `${rIn.value}x${cIn.value}`; preset.value = GRID_PRESETS.some(([r, c]) => `${r}x${c}` === k) ? k : 'custom'; };
  preset.onchange = () => { if (preset.value !== 'custom') { const [r, c] = preset.value.split('x'); rIn.value = r; cIn.value = c; rIn.dispatchEvent(new Event('input', { bubbles: true })); } };
  rIn.addEventListener('input', sync); cIn.addEventListener('input', sync);
  sync();
  return h('div', { class: 'grid2' },
    field('Box format', preset, null, 'span-all'),
    field('Box rows', rIn), field('Box columns', cIn),
    field('Position labels', style, null, 'span-all'));
}
async function deleteNode(m, node) {
  const s = stats(m, node.id);
  const ok = await confirmBox(`Delete ${nodeLabel(node)}?`,
    `This removes ${nodeLabel(node)}${node.level !== 'box' ? ' and everything inside it' : ''} from the layout. ` +
    (s.used ? `It still holds ${plural(s.used, 'item')}, so the delete will be refused until they're moved or removed.` : 'It is empty.'),
    { okText: 'Delete', danger: true });
  if (!ok) return;
  if (await attempt(() => api('DELETE', `/api/nodes/${node.id}`), 'Deleted')) location.hash = nodeHref(m, node.parent_id);
}
function savePreset(m) {
  const u = m.unit;
  const name = inp('name', [u.manufacturer && u.manufacturer.split(' ')[0], u.device_name, u.model].filter(Boolean).join(' ') || u.name, { required: true });
  const err = h('p', { class: 'error' });
  const go = async () => {
    try { await api('POST', '/api/presets', { from_unit: u.id, name: name.value }); close(); toast('Preset saved — pick it when adding a unit'); }
    catch (x) { err.textContent = x.message; }
  };
  const close = openModal({ title: 'Save as preset', body: h('div', { class: 'stack' },
      h('p', { class: 'small muted' }, `Saves ${u.name}'s type, manufacturer, device name, model, size and layout${unitPlan(u) ? ' (including its compartment arrangement)' : ''} so the next unit like it is one click away. Contents aren't copied.`),
      field('Preset name', name), err),
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Save preset')] });
}
async function deleteUnit(m) {
  const typed = h('input', { class: 'input', placeholder: m.unit.name });
  const err = h('p', { class: 'error' });
  const go = async () => {
    if (typed.value.trim() !== m.unit.name) { err.textContent = 'Type the name exactly to confirm.'; return; }
    try { await api('DELETE', `/api/units/${m.unit.id}`); close(); toast('Storage unit deleted'); location.hash = '#/'; }
    catch (x) { err.textContent = x.message; }
  };
  const close = openModal({
    title: `Delete ${m.unit.name}?`,
    body: h('div', { class: 'stack' },
      h('p', null, `This deletes the unit and its whole layout. ${m.unit.stored ? `The ${plural(m.unit.stored, 'item')} still inside will be logged as removed (reason “Storage unit deleted”) so their history is kept.` : 'It is empty.'}`),
      field('Type the unit name to confirm', typed), err),
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn danger', onclick: go }, 'Delete permanently')],
  });
}

// ------------------------------------------------------------------------ //
// Unit create / edit form (with live layout preview)
// ------------------------------------------------------------------------ //
async function viewUnitForm(uid) {
  const editing = !!uid;
  const unitData = editing ? await api('GET', `/api/units/${uid}`) : null;
  const u = editing ? unitData.unit : { type: '-80' };
  const em = editing ? buildModel(unitData) : null;
  const presets = editing ? [] : await api('GET', '/api/presets').catch(() => []);
  let type = u.type;
  let layoutTouched = false;
  let plan = editing ? unitPlan(u) : null;     // rack arrangement from a preset (LN2 only)
  const planActive = L => type === 'ln2' && !!plan && L.racks === plan.slots.length;
  const err = h('p', { class: 'error' });
  const sizeList = h('datalist', { id: 'size-list' });
  const typePick = h('div', { class: 'type-pick' });
  const drawTypes = () => {
    typePick.replaceChildren(...TYPE_ORDER.map(k => h('button', {
      type: 'button', class: `type-opt ${TYPES[k].cls}` + (type === k ? ' on' : ''),
      onclick: () => { type = k; drawTypes(); if (!editing) drawLayout(layoutTouched ? { ...TYPES[type].layout, ...readLayout(true) } : TYPES[type].layout); sizeList.replaceChildren(...TYPES[type].sizes.map(s => h('option', { value: s }))); drawPreview(); },
    }, h('b', null, TYPES[k].short), h('span', null, TYPES[k].label))));
  };
  sizeList.replaceChildren(...TYPES[type].sizes.map(s => h('option', { value: s })));
  const layoutBox = h('div');
  const preview = h('div');
  const presetNote = h('p', { class: 'small muted' });
  const presetSel = presets.length ? h('select', { class: 'input' }, h('option', { value: '' }, '— None: set it up myself —'),
    TYPE_ORDER.filter(t => presets.some(p => p.type === t)).map(t => h('optgroup', { label: TYPES[t].label },
      presets.filter(p => p.type === t).map(p => h('option', { value: p.id }, p.name))))) : null;
  const planToggle = editing && plan ? h('input', { type: 'checkbox', checked: true }) : null;
  const form = h('form', { class: 'stack' },
    presetSel ? h('div', { class: 'card stack' },
      h('h2', null, 'Start from a preset'),
      field('Common set-up', presetSel, 'fills in the details and layout below — all still editable'), presetNote) : null,
    h('div', { class: 'card stack' },
      h('h2', null, 'Storage type'), typePick,
      h('div', { class: 'grid2' },
        field('Name', inp('name', u.name, { required: true, placeholder: 'e.g. Freezer A / Tank 2' }), null, 'span-all'),
        field('Location', inp('location', u.location, { placeholder: 'Room, bench, corridor…', list: 'loc-list' })),
        field('Size', inp('size', u.size, { list: 'size-list', placeholder: 'Pick or type' })),
        field('Manufacturer', inp('manufacturer', u.manufacturer, { placeholder: 'e.g. Thermo Fisher' })),
        field('Device name', inp('device_name', u.device_name, { placeholder: 'e.g. CryoExtra' }), "manufacturer's product name"),
        field('Model', inp('model', u.model, { placeholder: 'e.g. CE8120' })),
        field('Serial number', inp('serial_number', u.serial_number)),
        field('Inventory number', inp('inventory_number', u.inventory_number)),
        field('Date of last defrost', inp('last_defrost', u.last_defrost, { type: 'date', max: todayISO() })),
        field('Date of last PM', inp('last_pm', u.last_pm, { type: 'date', max: todayISO() }), 'preventive maintenance'),
        field('Assigned to', ownerSelect(u.owner_id, u.is_common, 'Unassigned'), 'the whole unit', 'span-all'),
        field('Notes', h('textarea', { name: 'notes', class: 'input' }, u.notes || ''), null, 'span-all')),
      sizeList, h('datalist', { id: 'loc-list' })),
    editing ? h('div', { class: 'stack' },
      planToggle ? h('label', { class: 'row small' }, planToggle, `Use the tank's compartment arrangement (${plan.slots.map(x => x.name).filter(Boolean).slice(0, 1)}–${plan.slots.map(x => x.name).filter(Boolean).slice(-1)} slots). Unticking switches to a plain round layout and can't be undone here.`) : null,
      null) : layoutBox,
    err,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'submit' }, editing ? 'Save changes' : 'Create storage unit'),
      h('a', { class: 'btn', href: editing ? `#/unit/${uid}` : '#/' }, 'Cancel')));
  drawTypes();

  if (presetSel) presetSel.onchange = () => {
    const p = presets.find(x => String(x.id) === presetSel.value);
    if (!p) { plan = null; presetNote.textContent = ''; drawPreview(); return; }
    type = p.type; drawTypes();
    sizeList.replaceChildren(...TYPES[type].sizes.map(sz => h('option', { value: sz })));
    for (const k of ['manufacturer', 'device_name', 'model', 'size']) { const el = form.querySelector(`[name=${k}]`); if (el && p[k] != null) el.value = p[k]; }
    drawLayout({ ...TYPES[type].layout, ...p.layout });
    plan = p.plan;
    layoutTouched = true;
    presetNote.textContent = [p.notes, plan ? `Racks are named ${plan.slots[0].name}–${plan.slots[plan.slots.length - 1].name} and placed as in the tank.` : null,
      'Check the rack contents (rows, boxes per row, box format) match yours.'].filter(Boolean).join(' ');
    drawPreview();
  };

  // Fill location suggestions from existing units.
  api('GET', '/api/units').then(list => {
    const locs = [...new Set(list.map(x => x.location).filter(Boolean))];
    $('#loc-list', form)?.replaceChildren(...locs.map(l => h('option', { value: l })));
  }).catch(() => {});

  /** The layout card's fields follow the storage type: a tank is racks × boxes per rack,
   *  anything else shelves × racks × rows × boxes. */
  /** What goes on each shelf (or in a tank): racks, loose-space sections, or both. */
  let layoutMode = 'racks';
  function drawLayout(d) {
    const tank = type === 'ln2';
    layoutMode = d.mode || (d.sections ? (d.racks ? 'both' : 'loose') : 'racks');
    const num = (k, label, min, max, dflt = 1) => field(label, inp(k, d[k] ?? dflt, { type: 'number', min, max }));
    const where = tank ? 'in the tank' : 'on each shelf';
    const modeBtn = (value, title, hint) => h('button', { type: 'button', class: 'mode-opt' + (layoutMode === value ? ' on' : ''),
      onclick: () => { layoutTouched = true; drawLayout({ ...readLayout(true), sections: readLayout(true).sections || 1, mode: value }); drawPreview(); } },
      h('b', null, title), h('span', null, hint));
    const ctype = h('select', { name: 'container_type', class: 'input' }, (state.containerTypes || []).map(t => h('option', { value: t.name }, t.name)));
    if (d.container_type) ctype.value = d.container_type;
    layoutBox.replaceChildren(h('div', { class: 'card stack' },
      h('h2', null, 'Layout'),
      h('div', null, h('div', { class: 'field' }, h('span', null, `What goes ${where}?`)),
        h('div', { class: 'mode-pick' },
          modeBtn('racks', 'Racks', tank ? 'racks of stacked boxes' : 'racks → rows → boxes'),
          modeBtn('loose', 'Loose space only', tank ? 'e.g. a dry shipper' : 'e.g. an under-counter fridge'),
          modeBtn('both', 'Both', 'racks plus loose space'))),
      tank ? null : h('div', { class: 'grid4' }, num('shelves', 'Shelves', 1, 30)),
      layoutMode !== 'loose' ? h('div', { class: tank ? 'grid2' : 'grid4' },
        tank ? [num('racks', 'Racks', 1, 30), num('boxes', 'Boxes per rack', 0, 40)]
          : [num('racks', 'Racks / shelf', 1, 30), num('rows', 'Rows / rack', 0, 40), num('boxes', 'Boxes / row', 0, 40)]) : null,
      layoutMode !== 'loose' ? gridFields(d) : null,
      layoutMode !== 'racks' ? h('div', { class: 'grid3' },
        num('sections', `Loose-space sections ${tank ? 'in the tank' : 'per shelf'}`, 1, 20),
        num('containers', 'Containers in each', 0, 50, 0),
        field('Container type', ctype)) : null,
      layoutMode !== 'racks' ? h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'container_grid',
        checked: d.container_grid ?? /box/i.test(d.container_type || ctype.value || ''),
        onchange: () => { layoutTouched = true; drawLayout({ ...readLayout(true) }); drawPreview(); } }),
        ' Give the containers a grid of tube positions', h('span', { class: 'hint' }, layoutMode === 'loose' ? ' — size below' : ' — same size as the rack boxes')) : null,
      layoutMode === 'loose' && d.container_grid !== false && (d.container_grid || /box/i.test(d.container_type || ctype.value || '')) ? gridFields(d) : null,
      h('p', { class: 'small muted' }, layoutMode === 'racks'
        ? 'Every shelf starts the same — you can add, remove, rename or resize shelves, racks, rows and boxes afterwards.'
        : 'A loose-space section holds loose items, optionally inside containers (boxes, freezing cylinders, bags…). You can split, merge, resize or add sections and containers afterwards.')));
  }
  if (!editing) {
    drawLayout(TYPES[type].layout);
    layoutBox.addEventListener('input', () => { layoutTouched = true; drawPreview(); });
    layoutBox.addEventListener('change', drawPreview);
  }
  /** Counts for this type's levels only (raw = keep whatever fields exist, for carrying values over). */
  function readLayout(raw = false) {
    const v = formData(layoutBox);
    const out = { grid_rows: +v.grid_rows || 9, grid_cols: +v.grid_cols || 9, label_style: v.label_style };
    for (const lvl of raw ? Object.keys(LAYOUT_KEY) : chainFor(type)) {
      const k = LAYOUT_KEY[lvl];
      if (v[k] !== undefined) out[k] = +v[k] || 0;
    }
    if (v.sections !== undefined) out.sections = +v.sections || 0;
    if (v.containers !== undefined) out.containers = +v.containers || 0;
    if (v.container_type) out.container_type = v.container_type;
    if (v.container_grid !== undefined) out.container_grid = !!v.container_grid;
    out.mode = layoutMode;
    if (raw) return out;
    // Fields that don't apply to the chosen mode count as zero.
    if (layoutMode === 'loose') { out.racks = 0; out.rows = 0; out.boxes = 0; }
    if (layoutMode === 'racks') { out.sections = 0; out.containers = 0; }
    if (type !== 'ln2' && out.shelves === undefined) out.shelves = 1;
    return out;
  }
  function drawPreview() {
    if (editing) return;
    const L = readLayout();
    const chain = chainFor(type);
    const nb = chain.reduce((a, l) => a * (L[LAYOUT_KEY[l]] || 0), 1);
    const holders = type === 'ln2' ? 1 : (L.shelves || 0);
    const nSections = holders * (L.sections || 0);
    if (nb > 6000 || chain.some(l => (L[LAYOUT_KEY[l]] || 0) > 40)) {
      preview.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'error' }, 'That layout is too large to preview.')));
      return;
    }
    // Build a fake model and reuse the real diagram renderers.
    const nodes = []; let id = 1;
    const mk = (parent, level, count) => {
      for (let i = 0; i < count; i++) {
        const n = { id: id++, parent_id: parent, level, position: i, name: null, owner_id: null, is_common: 0, grid_rows: L.grid_rows, grid_cols: L.grid_cols, label_style: L.label_style };
        nodes.push(n);
        const c = childLevel(type, level);
        if (c) mk(n.id, c, L[LAYOUT_KEY[c]]);
      }
    };
    mk(null, chain[0], L[LAYOUT_KEY[chain[0]]]);
    // Loose-space sections go after the racks on each shelf (or in the tank).
    for (const hid of type === 'ln2' ? [null] : nodes.filter(n => n.level === 'shelf').map(n => n.id)) {
      const after = nodes.filter(n => n.parent_id === hid).length;
      for (let i = 0; i < (L.sections || 0); i++) nodes.push({ id: id++, parent_id: hid, level: 'space', position: after + i, span: 1, name: null, owner_id: null, is_common: 0 });
    }
    const usePlan = planActive(L);
    if (usePlan) for (const n of nodes) if (n.level === 'rack') n.name = plan.slots[n.position].name || null;
    const m = buildModel({ unit: { id: 0, name: formData(form).name || 'New unit', type, manufacturer: formData(form).manufacturer, plan: usePlan ? plan : null }, nodes, items: [] });
    const diagram = type === 'ln2' ? dewarView(m) : cabinetView(m);
    for (const el of diagram.querySelectorAll('[data-href]')) el.removeAttribute('data-href');
    for (const el of diagram.querySelectorAll('a')) el.removeAttribute('href');
    preview.replaceChildren(h('div', { class: `card ${TYPES[type].cls}` },
      h('div', { class: 'card-head' }, h('h3', null, 'Preview'), h('span', { class: 'small muted' },
        [nb ? `${nb.toLocaleString()} boxes · ${(nb * L.grid_rows * L.grid_cols).toLocaleString()} positions` : null,
         nSections ? `${plural(nSections, 'loose-space section')}${L.containers ? ` · ${plural(nSections * L.containers, (L.container_type || 'container').toLowerCase())}` : ''}` : null]
          .filter(Boolean).join(' · '))),
      plan && type === 'ln2' && !usePlan ? h('p', { class: 'notice', style: { marginBottom: '10px' } },
        `The preset's compartment arrangement needs exactly ${plan.slots.length} racks per tier, so a plain round layout is shown.`) : null,
      diagram));
  }
  form.addEventListener('input', e => { if (e.target.name === 'name') drawPreview(); });

  form.onsubmit = async e => {
    e.preventDefault(); err.textContent = '';
    const v = formData(form);
    const body = { type, name: v.name, location: v.location, size: v.size, manufacturer: v.manufacturer, device_name: v.device_name, model: v.model,
      serial_number: v.serial_number, inventory_number: v.inventory_number, last_defrost: v.last_defrost, last_pm: v.last_pm,
      notes: v.notes, ...ownerPayload(v.owner) };
    try {
      if (editing) {
        if (planToggle && !planToggle.checked) body.plan = null;
        await api('PUT', `/api/units/${uid}`, body); toast('Saved'); location.hash = `#/unit/${uid}`;
      }
      else { body.layout = readLayout(); if (planActive(body.layout)) body.plan = plan; const r = await api('POST', '/api/units', body); toast('Storage unit created'); location.hash = `#/unit/${r.id}`; }
    } catch (x) { err.textContent = x.message; }
  };
  setTimeout(drawPreview, 0);
  return h('div', null,
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Storage'), '›', editing ? [h('a', { href: `#/unit/${uid}` }, u.name), '›'] : null, h('span', { class: 'cur' }, editing ? 'Edit' : 'New')),
    h('div', { class: 'page-head' }, h('div', { class: 'titles' }, h('h1', null, editing ? `Edit ${u.name}` : 'Add cold storage'))),
    editing ? h('div', { class: 'stack', style: { maxWidth: '760px' } }, form, layoutEditCard(em),
      state.me.role === 'admin' ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Delete')),
        h('p', { class: 'small muted', style: { marginBottom: '10px' } }, 'Removes the unit and its layout. Items still inside are logged as removed, so their history is kept.'),
        h('button', { class: 'btn danger sm', type: 'button', onclick: () => deleteUnit(em) }, 'Delete this storage unit…')) : null)
      : h('div', { class: 'form-layout' }, form, h('div', { class: 'preview' }, preview)));
}

// ------------------------------------------------------------------------ //
// Items: add / edit / detail / remove
// ------------------------------------------------------------------------ //
// ---------- Category-specific item fields ----------
// "concentration", "source" and "lot" live in the item's own columns; other keys go in item.extra.
const COLUMN_FIELDS = ['concentration', 'source', 'lot'];
const GENERIC_FIELDS = [{ key: 'concentration', label: 'Concentration', type: 'text' }, { key: 'source', label: 'Source', type: 'text' },
  { key: 'lot', label: 'Lot / batch', type: 'text' }];
const itemExtra = it => { try { return it && it.extra ? (typeof it.extra === 'string' ? JSON.parse(it.extra) : it.extra) : {}; } catch { return {}; } };
/** The fields to show for an item of this category, plus any values it already has outside them. */
function itemFields(catId, it) {
  const cat = state.catsById.get(+catId);
  const fields = cat ? (cat.fields || []) : GENERIC_FIELDS;
  const have = new Set(fields.map(f => f.key));
  const ex = itemExtra(it);
  const extra = [
    ...COLUMN_FIELDS.filter(k => it && it[k] && !have.has(k)).map(k => GENERIC_FIELDS.find(g => g.key === k)),
    ...Object.keys(ex).filter(k => !have.has(k)).map(k => ({ key: k, label: k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()), type: 'text' })),
  ];
  return [...fields, ...extra];
}
const itemValue = (it, key) => COLUMN_FIELDS.includes(key) ? (it && it[key]) || '' : itemExtra(it)[key] || '';
function fieldInput(f, value) {
  const attrs = { 'data-fkey': f.key, class: 'input' };
  let el;
  if (f.type === 'longtext') el = h('textarea', { ...attrs, class: 'input' + (/seq/i.test(f.key) ? ' mono-input' : ''), rows: 2 }, value || '');
  else if (f.type === 'choice') {
    const opts = [...(f.options || [])];
    if (value && !opts.includes(value)) opts.push(value);
    el = h('select', attrs, h('option', { value: '' }, '—'), opts.map(o => h('option', { value: o }, o)));
    el.value = value || '';
  } else el = h('input', { ...attrs, type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text', step: f.type === 'number' ? 'any' : null, value: value || '' });
  return field(f.label, el, null, f.type === 'longtext' ? 'span-all' : null);
}
/** opts: {m, box, positions, allowFill} for a box; {m, shelf, loose:true} for loose; {item} to edit. */
function openItemForm(opts) {
  const { m, box, item } = opts;
  const editing = !!item;
  const src = item || {};
  let inheritLabel = 'Inherit from location';
  if (m) {
    const o = box ? nodeOwner(m, box.id) : nodeOwner(m, opts.shelf ? opts.shelf.id : null);
    if (o.owner_id || o.common) inheritLabel = `Inherit — ${ownerName(o.owner_id, o.common)} (from ${o.from})`;
    else inheritLabel = 'Unassigned (inherit)';
  } else if (item) {
    inheritLabel = item.owner_from && item.owner_from !== 'item' ? `Inherit — ${ownerName(item.eff_owner_id, item.eff_common)} (from ${item.owner_from})` : 'Unassigned (inherit)';
  }
  const loose = opts.loose || (editing && item.pos_row == null);
  const err = h('p', { class: 'error' });
  let whereSel = null;
  if (opts.loose && m) {
    // Loose items always go into a loose space: offer the spaces in reach (all of them as a fallback).
    const choices = looseSpotsIn(m, opts.shelf || null).length ? looseSpotsIn(m, opts.shelf || null) : looseSpotsIn(m, null);
    whereSel = h('select', { class: 'input', name: '_where', required: true },
      choices.map(sp => h('option', { value: sp.id }, chainOf(m, sp.id).map(nodeLabel).join(' › '))));
  }
  const fillIn = opts.allowFill ? inp('_fill', 1, { type: 'number', min: 1, max: box.grid_rows * box.grid_cols }) : null;
  const fillNote = h('span', { class: 'hint' });
  const posText = () => {
    if (!box) return null;
    const ps = fillPositions();
    return ps.map(([r, c]) => posLabel(box, r, c)).join(', ');
  };
  function fillPositions() {
    if (!opts.allowFill) return opts.positions;
    const want = Math.max(1, +(fillIn.value || 1));
    const taken = new Set((m.byBox.get(box.id) || []).map(i => i.pos_row + ',' + i.pos_col));
    const [r0, c0] = opts.positions[0];
    const out = [];
    for (let k = r0 * box.grid_cols + c0; k < box.grid_rows * box.grid_cols && out.length < want; k++) {
      const r = Math.floor(k / box.grid_cols), c = k % box.grid_cols;
      if (!taken.has(r + ',' + c)) out.push([r, c]);
    }
    return out;
  }
  const posLine = h('p', { class: 'small muted' });
  const updatePos = () => {
    if (!box) return;
    const ps = fillPositions();
    posLine.textContent = `${nodeLabel(box)} · ${ps.length > 1 ? 'positions' : 'position'} ${posText()}`;
    if (fillIn) fillNote.textContent = ps.length < +(fillIn.value || 1) ? ` only ${ps.length} empty position(s) left after this one` : ' fills the next empty positions, left→right, top→bottom';
  };
  fillIn && fillIn.addEventListener('input', updatePos);
  updatePos();

  // Category first: it decides which detail fields the item gets.
  const catSel = categorySelect(src.category_id);
  catSel.options[0].textContent = '— Choose a category —';
  const detailHead = h('h3', { class: 'span-all details-head' });
  const detailBox = h('div', { class: 'grid2 span-all' });
  const drawDetails = () => {
    const typed = {};
    for (const el of detailBox.querySelectorAll('[data-fkey]')) if (el.value) typed[el.dataset.fkey] = el.value;
    const cat = state.catsById.get(+catSel.value);
    const fields = itemFields(catSel.value, editing ? item : null);
    detailHead.textContent = cat ? `${cat.name} details` : 'Details';
    detailBox.replaceChildren(...fields.map(f => fieldInput(f, typed[f.key] ?? (editing ? itemValue(item, f.key) : ''))));
    if (!fields.length) detailBox.append(h('p', { class: 'small faint span-all' }, `No extra fields for ${cat.name} — add some under Settings › Item categories.`));
  };
  catSel.addEventListener('change', drawDetails);
  drawDetails();
  const form = h('form', { class: 'stack' },
    box && !editing ? posLine : null,
    h('div', { class: 'grid2' },
      field('Category', catSel, null, 'span-all'),
      field('Name', inp('name', src.name, { required: true, placeholder: 'e.g. HEK293T p12, GAPDH-F, anti-CD3 (OKT3)' }), null, 'span-all'),
      field('Owner', ownerSelect(src.owner_id, src.is_common, inheritLabel)),
      field('Quantity', inp('quantity', src.quantity, { placeholder: 'e.g. 1 vial, 500 µL, 2×10⁶ cells' })),
      fillIn ? field('Number of tubes / aliquots', fillIn, null, 'span-all') : null,
      fillIn ? h('div', { class: 'span-all small faint', style: { marginTop: '-6px' } }, fillNote) : null,
      detailHead, detailBox,
      field('Date added', inp('date_added', src.date_added || todayISO(), { type: 'date' })),
      field('Expiry date', inp('expiry_date', src.expiry_date, { type: 'date' })),
      loose && whereSel ? field('Loose space', whereSel) : null,
      loose ? field('Spot', inp('loose_where', src.loose_where, { placeholder: 'e.g. door, bottom bin, bag 3' }), 'optional', whereSel ? null : 'span-all') : null,
      editing && item.status === 'removed' ? field('Date removed', inp('date_removed', item.date_removed, { type: 'date' })) : null,
      editing && item.status === 'removed' ? field('Removal reason', inp('removal_reason', item.removal_reason, { list: 'reason-list' })) : null,
      field('Notes', h('textarea', { name: 'notes', class: 'input' }, src.notes || ''), null, 'span-all')),
    h('datalist', { id: 'reason-list' }, REMOVE_REASONS.map(r => h('option', { value: r }))),
    err);
  const save = async () => {
    if (!form.reportValidity()) return;
    const v = formData(form);
    const body = { name: v.name, category_id: v.category_id ? +v.category_id : null, ...ownerPayload(v.owner),
      quantity: v.quantity, date_added: v.date_added, expiry_date: v.expiry_date, notes: v.notes };
    // Category details: concentration / source / lot go to their columns, the rest to extra.
    const extra = {};
    for (const el of detailBox.querySelectorAll('[data-fkey]')) {
      const k = el.dataset.fkey, val = el.value.trim();
      if (COLUMN_FIELDS.includes(k)) body[k] = val; else if (val) extra[k] = val;
    }
    if (!editing) for (const k of COLUMN_FIELDS) if (!(k in body)) body[k] = '';
    body.extra = extra;
    if (loose) body.loose_where = v.loose_where;
    try {
      if (editing) {
        if (item.status === 'removed') { body.date_removed = v.date_removed; body.removal_reason = v.removal_reason; }
        await api('PUT', `/api/items/${item.id}`, body);
        toast('Saved');
      } else {
        body.unit_id = m.unit.id;
        if (box) { body.node_id = box.id; body.positions = fillPositions(); }
        else {
          if (!whereSel || !whereSel.value) throw new Error('Pick a loose space — or add one to the diagram first.');
          body.node_id = +whereSel.value;
        }
        if (box && !body.positions.length) throw new Error('No empty positions left in this box.');
        const r = await api('POST', '/api/items', body);
        toast(r.ids.length > 1 ? `Added ${r.ids.length} items` : 'Item added');
        state.boxSel.cells.clear();
      }
      close();
      refresh();
      if (editing && opts.reopen) openItem(item.id);
    } catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); save(); };
  const close = openModal({
    title: editing ? `Edit ${item.name}` : (box ? 'Add item' : 'Add loose item'), body: form, wide: true,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, editing ? 'Save' : 'Add')],
  });
}

/** Edit several items at once. Only ticked fields change; typing in a field ticks it. */
function openBulkEdit(m, box, items) {
  const MIXED = '__mixed__';
  const shared = get => {
    const vals = new Set(items.map(it => String(get(it) ?? '')));
    return vals.size === 1 ? { value: [...vals][0], mixed: false } : { value: '', mixed: true };
  };
  const err = h('p', { class: 'error' });
  const summary = h('p', { class: 'small muted' });
  const applyBtn = h('button', { class: 'btn primary' }, 'Apply');
  const rows = new Map();
  const update = () => {
    const on = [...rows.values()].filter(x => x.check.checked);
    applyBtn.disabled = !on.length;
    applyBtn.textContent = on.length ? `Apply to ${plural(items.length, 'item')}` : 'Apply';
    const cleared = on.filter(x => !x.el.value).map(x => x.label);
    summary.textContent = on.length
      ? `Changing ${on.map(x => x.label).join(', ')}.${cleared.length ? ` Clearing: ${cleared.join(', ')}.` : ''} Everything else stays as it is.`
      : 'Tick a field, or start typing in one. Unticked fields stay as they are.';
  };
  const bulkRow = (key, label, el, cur, cls, onChange) => {
    if (cur.mixed && el.tagName === 'SELECT') { el.prepend(h('option', { value: MIXED, hidden: true }, 'Mixed values')); el.value = MIXED; }
    else { el.value = cur.value; if (cur.mixed && el.type !== 'date') el.placeholder = 'Mixed values'; }
    const start = el.value;
    const check = h('input', { type: 'checkbox', 'aria-label': `Change ${label}` });
    const wrap = h('div', { class: 'bulk-row' + (cls ? ' ' + cls : '') },
      h('label', { class: 'bulk-check' }, check, h('span', null, label), cur.mixed ? h('span', { class: 'hint' }, 'mixed') : null), el);
    const paint = () => { wrap.classList.toggle('on', check.checked); update(); onChange && onChange(); };
    check.addEventListener('change', () => {
      if (check.checked && el.value === MIXED) el.value = '';
      if (!check.checked) el.value = start;
      paint();
    });
    const touched = () => { check.checked = true; paint(); };
    el.addEventListener('input', touched);
    if (el.tagName === 'SELECT') el.addEventListener('change', touched);
    rows.set(key, { key, label, el, check });
    return wrap;
  };
  const o = nodeOwner(m, box.id);
  const inherit = o.owner_id || o.common ? `Inherit — ${ownerName(o.owner_id, o.common)} (from ${o.from})` : 'Unassigned (inherit)';
  const detailBox = h('div', { class: 'grid2 span-all' });
  const detailHead = h('h3', { class: 'span-all details-head' }, 'Details');
  const catSel = categorySelect(null);
  let lastCat = null;
  const drawDetails = () => {
    const newCat = rows.get('category_id')?.check.checked ? catSel.value : null;
    if (rows.has('category_id') && newCat === lastCat && detailBox.childElementCount) return;
    lastCat = newCat;
    const typed = {};
    for (const [k, x] of [...rows]) if (k.startsWith('x:')) { if (x.check.checked) typed[k] = x.el.value; rows.delete(k); }
    const fields = new Map();
    for (const it of items) for (const f of itemFields(newCat !== null ? newCat : it.category_id, it)) if (!fields.has(f.key)) fields.set(f.key, f);
    const built = [...fields.values()].map(f => {
      const key = 'x:' + f.key, cur = shared(it => itemValue(it, f.key));
      const el = fieldInput(f, cur.value).querySelector('[data-fkey]');
      const row = bulkRow(key, f.label, el, cur, f.type === 'longtext' ? 'span-all' : null);
      if (key in typed) { el.value = typed[key]; rows.get(key).check.checked = true; row.classList.add('on'); }
      return row;
    });
    detailBox.replaceChildren(...built);
    detailHead.hidden = detailBox.hidden = !built.length;
    update();
  };
  const first = items[0];
  const form = h('form', { class: 'stack' },
    h('p', { class: 'small muted' }, `${nodeLabel(box)} · ${items.map(it => posLabel(box, it.pos_row, it.pos_col)).join(', ')}`),
    h('div', { class: 'grid2' },
      bulkRow('category_id', 'Category', catSel, shared(it => it.category_id), 'span-all', drawDetails),
      bulkRow('owner', 'Owner', ownerSelect(first.owner_id, first.is_common, inherit), shared(it => it.is_common ? 'common' : it.owner_id || '')),
      bulkRow('quantity', 'Quantity', inp('quantity', ''), shared(it => it.quantity)),
      bulkRow('name', 'Name', inp('name', ''), shared(it => it.name), 'span-all'),
      detailHead, detailBox,
      bulkRow('date_added', 'Date added', inp('date_added', '', { type: 'date' }), shared(it => it.date_added)),
      bulkRow('expiry_date', 'Expiry date', inp('expiry_date', '', { type: 'date' }), shared(it => it.expiry_date)),
      bulkRow('notes', 'Notes', h('textarea', { name: 'notes', class: 'input', rows: 2 }), shared(it => it.notes), 'span-all')),
    summary, err);
  const save = async () => {
    err.textContent = '';
    const changes = {}, extra = {};
    for (const x of rows.values()) {
      if (!x.check.checked) continue;
      const v = x.el.value.trim();
      if ((x.key === 'name' || x.key === 'date_added') && !v) { err.textContent = `${x.label} can't be blank.`; return; }
      if (x.key === 'category_id') changes.category_id = v ? +v : null;
      else if (x.key === 'owner') Object.assign(changes, ownerPayload(v));
      else if (x.key.startsWith('x:')) { const k = x.key.slice(2); if (COLUMN_FIELDS.includes(k)) changes[k] = v; else extra[k] = v; }
      else changes[x.key] = v;
    }
    try {
      const r = await api('POST', '/api/items/bulk-edit', { item_ids: items.map(it => it.id), changes, extra });
      close();
      state.boxSel.cells.clear();
      toast(r.updated ? `Updated ${plural(r.updated, 'item')}` : 'Nothing needed changing');
      refresh();
    } catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); save(); };
  applyBtn.onclick = save;
  drawDetails();
  update();
  const close = openModal({ title: `Edit ${plural(items.length, 'item')}`, body: form, wide: true,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), applyBtn] });
}

/** The label/value rows describing an item, for the item popup and the box side panel. */
function itemKv(it) {
  const loc = it.location, removed = it.status === 'removed';
  const ownerEl = ownerChip(it.eff_owner_id, it.eff_common, { inherit: it.owner_from !== 'item', none: h('span', { class: 'faint' }, 'Unassigned') });
  return [
    ['Category', catLabel(it.category_id)],
    ['Owner', h('span', null, ownerEl, it.owner_from && it.owner_from !== 'item' ? h('span', { class: 'small faint' }, ` via ${it.owner_from}`) : null)],
    ['Location', h('span', null, removed ? h('span', { class: 'muted' }, 'was in ') : null, removed ? it.last_location : loc.text)],
    ['Quantity', it.quantity],
    // this category's own details (sequence, passage, catalog number…), in the category's order
    ...itemFields(it.category_id, it).map(f => [f.label, itemValue(it, f.key) ? h('span', { class: /seq/i.test(f.key) ? 'mono-input' : null }, itemValue(it, f.key)) : null]),
    ['Expiry', it.expiry_date ? h('span', null, fmtDate(it.expiry_date), ' ', it.expiry_date < todayISO() ? h('span', { class: 'pill bad' }, 'expired') : null) : null],
    ['Added', `${fmtDate(it.date_added)}${it.added_by_name ? ' by ' + it.added_by_name : ''}`],
    removed ? ['Removed', `${fmtDate(it.date_removed)}${it.removed_by_name ? ' by ' + it.removed_by_name : ''}${it.removal_reason ? ' — ' + it.removal_reason : ''}`] : null,
  ].filter(x => x && x[1]);
}

async function openItem(id) {
  let it;
  try { it = await api('GET', `/api/items/${id}`); } catch (e) { toast(e.message, true); return; }
  const loc = it.location;
  const boxPart = [...loc.parts].reverse().find(p => p.kind === 'box');
  const anyPart = loc.parts[loc.parts.length - 1];
  const showHref = it.status === 'stored' && anyPart ? (boxPart ? `#/unit/${loc.parts[0].id}/n/${boxPart.id}?hl=${it.id}` : (anyPart.kind === 'unit' ? `#/unit/${anyPart.id}` : `#/unit/${loc.parts[0].id}/n/${anyPart.id}`)) : null;
  const removed = it.status === 'removed';
  const kv = itemKv(it);
  const close = openModal({
    wide: true,
    title: h('div', { style: { flex: 1, minWidth: 0 } }, h('h2', null, it.name), h('div', { class: 'row small muted', style: { marginTop: '2px' } },
      removed ? h('span', { class: 'pill bad' }, 'Removed') : h('span', { class: 'pill' }, 'In storage'), `#${it.id}`)),
    body: h('div', { class: 'stack' },
      h('dl', { class: 'kv' }, kv.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
      it.notes ? h('div', null, h('h3', null, 'Notes'), h('p', { style: { whiteSpace: 'pre-wrap', marginTop: '4px' } }, it.notes)) : null,
      h('div', null, h('h3', null, 'History'), h('ul', { class: 'feed' }, it.history.map(a => h('li', null,
        h('span', { class: 'act ' + a.action.split('.')[1] }), h('span', { class: 'when', title: a.at + ' UTC' }, fmtWhen(a.at)),
        h('span', null, h('span', { class: 'who' }, a.user_name || 'Someone'), ' ', lowerFirst(a.summary))))))),
    foot: [
      h('div', { class: 'left' },
        showHref ? h('a', { class: 'btn', href: showHref, onclick: () => close() }, 'Show in storage') : null,
        !removed ? h('button', { class: 'btn', onclick: () => { close(); state.moving = { id: it.id, name: it.name }; renderBanner(); toast('Pick the new spot'); refresh(); } }, 'Move') : null),
      h('button', { class: 'btn', onclick: () => { close(); openItemForm({ item: it, reopen: true }); } }, 'Edit'),
      removed
        ? h('button', { class: 'btn primary', onclick: async () => { if (await attempt(() => api('POST', `/api/items/${it.id}/restore`), 'Put back')) { close(); refresh(); } } }, 'Put back')
        : h('button', { class: 'btn danger', onclick: () => { close(); removeDialog([it], refresh); } }, 'Remove…'),
    ],
  });
}
function removeDialog(items, after) {
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'stack' },
    h('p', null, items.length === 1 ? `Take “${items[0].name}” out of storage. It stays in the log and search (as removed).` : `Take ${items.length} items out of storage. They stay in the log and search (as removed).`),
    h('div', { class: 'grid2' },
      field('Date removed', inp('date', todayISO(), { type: 'date' })),
      field('Reason', inp('reason', '', { list: 'reason-list2', placeholder: 'optional' }))),
    h('datalist', { id: 'reason-list2' }, REMOVE_REASONS.map(r => h('option', { value: r }))), err);
  const go = async () => {
    const v = formData(form);
    try { const r = await api('POST', '/api/items/remove', { ids: items.map(i => i.id), date: v.date, reason: v.reason }); close(); toast(`Removed ${plural(r.removed, 'item')}`); after && after(); }
    catch (x) { err.textContent = x.message; }
  };
  form.onsubmit = e => { e.preventDefault(); go(); };
  const close = openModal({ title: items.length === 1 ? 'Remove item' : `Remove ${items.length} items`, body: form,
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn danger', onclick: go }, 'Remove')] });
}

// ------------------------------------------------------------------------ //
// Search
// ------------------------------------------------------------------------ //
async function viewSearch(query) {
  const units = await api('GET', '/api/units');
  const q = inp('q', query.q || '', { type: 'search', placeholder: 'Name, notes, source, lot, location… (use "quotes" for phrases)' });
  const cat = categorySelect(query.category_id);
  cat.options[0].textContent = 'All categories';
  const owner = h('select', { name: 'owner', class: 'input' }, h('option', { value: '' }, 'Anyone'), h('option', { value: 'me' }, 'Mine'),
    h('option', { value: 'common' }, '★ Common'), h('option', { value: 'none' }, 'Unassigned'),
    h('optgroup', { label: 'Person' }, state.users.map(u => h('option', { value: u.id }, u.name))));
  owner.value = query.owner || '';
  const unit = h('select', { name: 'unit_id', class: 'input' }, h('option', { value: '' }, 'All storage'),
    TYPE_ORDER.map(t => h('option', { value: 't:' + t }, `All ${TYPES[t].label}s`)),
    h('optgroup', { label: 'Unit' }, units.map(u => h('option', { value: u.id }, `${u.name}${u.location ? ' — ' + u.location : ''}`))));
  unit.value = query.unit_id || (query.unit_type ? 't:' + query.unit_type : '');
  const status = h('select', { name: 'status', class: 'input' }, h('option', { value: 'stored' }, 'In storage'), h('option', { value: 'removed' }, 'Removed'), h('option', { value: 'all' }, 'Everything'));
  status.value = query.status || 'stored';
  const extra = { added_from: query.added_from, removed_from: query.removed_from, expiring: query.expiring };
  const results = h('div');
  const params = () => {
    const p = new URLSearchParams();
    if (q.value.trim()) p.set('q', q.value.trim());
    if (cat.value) p.set('category_id', cat.value);
    if (owner.value) p.set('owner', owner.value);
    if (unit.value.startsWith('t:')) p.set('unit_type', unit.value.slice(2)); else if (unit.value) p.set('unit_id', unit.value);
    if (status.value !== 'stored') p.set('status', status.value);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    return p;
  };
  let seq = 0;
  const run = async () => {
    const p = params();
    history.replaceState(null, '', '#/search' + (p.toString() ? '?' + p : ''));
    const mine = ++seq;
    let data;
    try { data = await api('GET', '/api/items?' + p + '&limit=1000'); } catch (e) { results.replaceChildren(h('p', { class: 'error' }, e.message)); return; }
    if (mine !== seq) return;
    let items = data.items;
    if (extra.expiring) items = items.filter(i => i.expiry_date && i.expiry_date <= daysAhead(30));
    results.replaceChildren(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', null, `${data.total > 1000 && !extra.expiring ? 'First 1000 of ' + data.total.toLocaleString() : items.length.toLocaleString()} ${items.length === 1 ? 'item' : 'items'}`),
        Object.values(extra).some(Boolean) ? h('button', { class: 'btn sm ghost', onclick: () => { for (const k in extra) extra[k] = null; run(); } },
          `Clear date filter (${extra.expiring ? 'expiring' : extra.added_from ? 'added since ' + fmtDate(extra.added_from) : 'removed since ' + fmtDate(extra.removed_from)}) ✕`) : null,
        h('a', { class: 'btn sm', href: '/api/items.csv?' + p, download: '' }, 'Export CSV')),
      items.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'list' },
        h('thead', null, h('tr', null, ['Item', 'Category', 'Owner', 'Location', 'Qty', 'Added', status.value === 'stored' ? 'Expiry' : 'Removed'].map(x => h('th', null, x)))),
        h('tbody', null, items.map(it => h('tr', { class: 'clickable' + (it.status === 'removed' ? ' removed' : ''), onclick: () => openItem(it.id) },
          h('td', { class: 'nm' }, it.name), h('td', null, catLabel(it.category_id)),
          h('td', null, ownerChip(it.eff_owner_id, it.eff_common, { short: true }) || h('span', { class: 'faint' }, '—')),
          h('td', { class: 'small' }, it.status === 'removed' ? h('span', null, h('span', { class: 'pill bad' }, 'removed'), ' ', it.last_location || '') : it.location.text),
          h('td', { class: 'small' }, it.quantity || ''),
          h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' } }, fmtDate(it.date_added)),
          h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' } }, it.status === 'removed' ? fmtDate(it.date_removed) : (it.expiry_date ? h('span', { class: it.expiry_date < todayISO() ? 'pill bad' : it.expiry_date <= daysAhead(30) ? 'pill warn' : '' }, fmtDate(it.expiry_date)) : '')))))))
        : h('p', { class: 'empty-note' }, 'No items match.')));
  };
  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 220); });
  for (const s of [cat, owner, unit, status]) s.addEventListener('change', run);
  run();
  setTimeout(() => q.focus(), 0);
  return h('div', null,
    h('div', { class: 'page-head' }, h('div', { class: 'titles' }, h('h1', null, 'Search items'), h('p', null, 'Searches every freezer, fridge and tank. Click a result to see it, move it, or take it out.'))),
    h('div', { class: 'filters' }, q, cat, owner, unit, status),
    results);
}
function daysAhead(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); }

// ------------------------------------------------------------------------ //
// Activity log
// ------------------------------------------------------------------------ //
async function undoActivity(a, rowsA, after) {
  const same = a.batch ? rowsA.filter(r => r.batch === a.batch) : [a];
  const ok = await confirmBox('Undo this change?',
    same.length > 1
      ? `This reverses the whole action — ${same.length} log entries, e.g. “${lowerFirst(same[same.length - 1].summary)}”.`
      : `This reverses: “${lowerFirst(a.summary)}”.`,
    { okText: 'Undo' });
  if (!ok) return;
  if (await attempt(() => api('POST', `/api/activity/${a.id}/undo`), same.length > 1 ? `Undid ${same.length} changes` : 'Undone')) after();
}
async function viewActivity(query) {
  const units = await api('GET', '/api/units');
  const unit = h('select', { class: 'input' }, h('option', { value: '' }, 'All storage'), units.map(u => h('option', { value: u.id }, u.name)));
  unit.value = query.unit_id || '';
  const user = h('select', { class: 'input' }, h('option', { value: '' }, 'Everyone'), state.users.map(u => h('option', { value: u.id }, u.name)));
  user.value = query.user_id || '';
  const action = h('select', { class: 'input' }, h('option', { value: '' }, 'All actions'),
    [['item.add', 'Added'], ['item.remove', 'Removed'], ['item.move', 'Moved'], ['item.edit', 'Edited'], ['item.restore', 'Put back'], ['unit', 'Storage units'], ['node', 'Layout changes'], ['undo', 'Undos']]
      .map(([v, l]) => h('option', { value: v }, l)));
  action.value = query.action || '';
  const from = inp('from', query.from, { type: 'date' });
  const to = inp('to', query.to, { type: 'date' });
  const out = h('div');
  const run = async () => {
    const p = new URLSearchParams({ limit: 500 });
    if (unit.value) p.set('unit_id', unit.value);
    if (user.value) p.set('user_id', user.value);
    if (action.value) p.set('action', action.value);
    if (from.value) p.set('from', from.value);
    if (to.value) p.set('to', to.value);
    const rowsA = await api('GET', '/api/activity?' + p);
    out.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, rowsA.length ? h('table', { class: 'list' },
      h('thead', null, h('tr', null, ['When', 'Who', 'What', ''].map(x => h('th', null, x)))),
      h('tbody', null, rowsA.map(a => h('tr', { class: (a.item_id ? 'clickable' : '') + (a.undone_at ? ' undone' : ''), onclick: a.item_id ? () => openItem(a.item_id) : null },
        h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' }, title: a.at + ' UTC' }, new Date(a.at.replace(' ', 'T') + 'Z').toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
        h('td', { style: { whiteSpace: 'nowrap', fontWeight: 600 } }, a.user_name || '—'),
        h('td', null, h('span', { class: 'row', style: { flexWrap: 'nowrap', alignItems: 'flex-start' } }, h('span', { class: 'feed' }, h('span', { class: 'act ' + (a.action.split('.')[1] || a.action), style: { display: 'inline-block', marginTop: '6px' } })),
          h('span', null, h('span', { class: 'what' }, a.summary),
            a.undone_at ? h('span', { class: 'small faint' }, ` — undone${a.undone_by_name ? ' by ' + a.undone_by_name : ''} ${fmtWhen(a.undone_at)}`) : null))),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, a.can_undo
          ? h('button', { class: 'btn sm', title: 'Reverse this change', onclick: e => { e.stopPropagation(); undoActivity(a, rowsA, run); } }, '↶ Undo') : null)))))
      : h('p', { class: 'empty-note' }, 'No activity matches.'))));
  };
  for (const s of [unit, user, action, from, to]) s.addEventListener('change', run);
  run();
  return h('div', null,
    h('div', { class: 'page-head' }, h('div', { class: 'titles' }, h('h1', null, 'Activity log'), h('p', null, 'Every addition, removal, move and layout change, with who did it and when.'))),
    h('div', { class: 'filters' }, unit, user, action, from, to),
    out);
}

// ------------------------------------------------------------------------ //
// Settings
// ------------------------------------------------------------------------ //
/** Edit the detail fields a category's items get (label, type, options, order). */
function editCategoryFields(cat, after) {
  const TYPE_LABELS = { text: 'Text', longtext: 'Long text', number: 'Number', date: 'Date', choice: 'Choice (dropdown)' };
  let rows = (cat.fields || []).map(f => ({ ...f, options: (f.options || []).join(', ') }));
  const list = h('div', { class: 'field-rows' });
  const err = h('p', { class: 'error' });
  const draw = () => list.replaceChildren(...rows.map((f, i) => {
    const label = h('input', { class: 'input', value: f.label, placeholder: 'Field name, e.g. Passage number' });
    label.oninput = () => { f.label = label.value; };
    const type = h('select', { class: 'input' }, Object.entries(TYPE_LABELS).map(([v, l]) => h('option', { value: v }, l)));
    type.value = f.type || 'text';
    const opts = h('input', { class: 'input', value: f.options || '', placeholder: 'Options, comma-separated', hidden: type.value !== 'choice' });
    opts.oninput = () => { f.options = opts.value; };
    type.onchange = () => { f.type = type.value; opts.hidden = type.value !== 'choice'; };
    const move = d => { const j = i + d; if (j < 0 || j >= rows.length) return; [rows[i], rows[j]] = [rows[j], rows[i]]; draw(); };
    return h('div', { class: 'field-row' }, label, type,
      h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '2px' } },
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Move up', disabled: i === 0, onclick: () => move(-1) }, '↑'),
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Move down', disabled: i === rows.length - 1, onclick: () => move(1) }, '↓'),
        h('button', { class: 'btn sm ghost danger', type: 'button', title: 'Remove field', onclick: () => { rows.splice(i, 1); draw(); } }, '✕')),
      opts);
  }));
  draw();
  const go = async () => {
    const fields = rows.filter(f => (f.label || '').trim()).map(f => ({ key: f.key, label: f.label.trim(), type: f.type || 'text',
      options: f.type === 'choice' ? String(f.options || '').split(',').map(o => o.trim()).filter(Boolean) : undefined }));
    try { await api('PUT', `/api/categories/${cat.id}`, { fields }); close(); toast(`${cat.name} fields saved`); after && after(); }
    catch (x) { err.textContent = x.message; }
  };
  const close = openModal({ title: `${cat.name}: item fields`, wide: true,
    body: h('div', { class: 'stack' },
      h('p', { class: 'small muted' }, `These appear under “${cat.name} details” when adding or editing an item. Every item also has name, owner, quantity, dates and notes. Removing a field here doesn't delete values already saved on items.`),
      list,
      h('button', { class: 'btn sm', type: 'button', onclick: () => { rows.push({ label: '', type: 'text' }); draw(); list.lastChild?.querySelector('input')?.focus(); } }, '+ Add field'),
      err),
    foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Save fields')] });
}
async function viewSettings() {
  await loadRefs();
  const presets = await api('GET', '/api/presets').catch(() => []);
  // Container types (Box, Freezing cylinder, …) for containers inside loose spaces
  const ctypes = await api('GET', '/api/container-types').catch(() => []);
  const newType = h('input', { class: 'input', placeholder: 'New type, e.g. Cane, Tube rack, Bottle carrier' });
  const typeCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Container types')),
    h('p', { class: 'small muted', style: { marginBottom: '8px' } }, 'Containers sit inside a loose space and hold loose items. Renaming a type renames it on every container of that type.'),
    ctypes.map(t => {
      const name = h('input', { class: 'input', value: t.name });
      name.addEventListener('change', async () => { if (await attempt(() => api('PUT', `/api/container-types/${t.id}`, { name: name.value }), 'Type renamed')) { await loadRefs(); refresh(); } });
      return h('div', { class: 'cat-row' }, name, h('span', { class: 'small faint', style: { minWidth: '90px', textAlign: 'right' } }, plural(t.used, 'container')),
        h('button', { class: 'btn sm ghost danger', title: 'Delete type', onclick: async () => {
          if (!await confirmBox(`Delete “${t.name}”?`, 'Only types no container uses can be deleted.', { okText: 'Delete', danger: true })) return;
          if (await attempt(() => api('DELETE', `/api/container-types/${t.id}`), 'Deleted')) { await loadRefs(); refresh(); }
        } }, '✕'));
    }),
    h('form', { class: 'cat-row', style: { marginTop: '8px' }, onsubmit: async e => {
      e.preventDefault();
      if (newType.value.trim() && await attempt(() => api('POST', '/api/container-types', { name: newType.value }), 'Type added')) { await loadRefs(); refresh(); }
    } }, newType, h('button', { class: 'btn', type: 'submit' }, 'Add')));
  const presetCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Storage presets')),
    h('p', { class: 'small muted', style: { marginBottom: '8px' } }, 'Ready-made set-ups for common models, offered when you add a unit. To add one, set a unit up the way you want, then use “Save as preset” on its page.'),
    presets.length ? presets.map(p => {
      const name = h('input', { class: 'input', value: p.name });
      name.addEventListener('change', () => attempt(() => api('PUT', `/api/presets/${p.id}`, { name: name.value }), 'Preset renamed'));
      const L = p.layout;
      const summary = [[p.manufacturer, p.device_name, p.model].filter(Boolean).join(' · '),
        chainFor(p.type).map(l => `${L[LAYOUT_KEY[l]] ?? 0} ${L[LAYOUT_KEY[l]] === 1 ? l : levelPlural(l)}`).join(' × ') + ` (${L.grid_rows}×${L.grid_cols} boxes)`,
        p.plan ? `compartment arrangement ${p.plan.slots[0].name}–${p.plan.slots[p.plan.slots.length - 1].name}` : null].filter(Boolean).join(' — ');
      return h('div', { class: 'preset-row' },
        h('span', { class: `type-badge ${TYPES[p.type].cls}` }, TYPES[p.type].short),
        h('div', { style: { flex: 1, minWidth: 0 } }, name, h('div', { class: 'small faint', style: { marginTop: '3px' } }, summary)),
        h('button', { class: 'btn sm ghost danger', title: 'Delete preset', onclick: async () => {
          if (!await confirmBox(`Delete preset “${p.name}”?`, 'Units already created from it are not affected.', { okText: 'Delete', danger: true })) return;
          if (await attempt(() => api('DELETE', `/api/presets/${p.id}`), 'Preset deleted')) refresh();
        } }, '✕'));
    }) : h('p', { class: 'small faint' }, 'No presets yet.'));
  const isAdmin = state.me.role === 'admin';

  // Categories
  const catList = h('div');
  const drawCats = () => catList.replaceChildren(...state.cats.map(c => {
    const name = h('input', { class: 'input', value: c.name });
    const color = h('input', { type: 'color', value: c.color });
    const save = async () => {
      if (name.value.trim() === c.name && color.value === c.color) return;
      if (await attempt(() => api('PUT', `/api/categories/${c.id}`, { name: name.value, color: color.value }), 'Category saved')) { await loadRefs(); drawCats(); }
    };
    name.addEventListener('change', save); color.addEventListener('change', save);
    return h('div', { class: 'cat-row' }, color, name, h('span', { class: 'small faint', style: { minWidth: '64px', textAlign: 'right' } }, `${c.stored} stored`),
      h('button', { class: 'btn sm', title: `Fields for ${c.name} items`, onclick: () => editCategoryFields(c, async () => { await loadRefs(); drawCats(); }) },
        `Fields (${(c.fields || []).length})…`),
      h('button', { class: 'btn sm ghost danger', title: 'Delete category', onclick: async () => {
        if (!await confirmBox(`Delete “${c.name}”?`, 'Only categories with no items (stored or removed) can be deleted.', { okText: 'Delete', danger: true })) return;
        if (await attempt(() => api('DELETE', `/api/categories/${c.id}`), 'Deleted')) { await loadRefs(); drawCats(); }
      } }, '✕'));
  }));
  drawCats();
  const newCatName = h('input', { class: 'input', placeholder: 'New category, e.g. sgRNA, Primers, Bacterial strains' });
  const newCatColor = h('input', { type: 'color', value: USER_COLORS[state.cats.length % USER_COLORS.length] });
  const addCat = async e => {
    e.preventDefault();
    if (!newCatName.value.trim()) return;
    if (await attempt(() => api('POST', '/api/categories', { name: newCatName.value, color: newCatColor.value }), 'Category added')) {
      newCatName.value = ''; await loadRefs(); drawCats();
    }
  };

  // Users
  const userTable = h('table', { class: 'list' },
    h('thead', null, h('tr', null, ['Name', 'Email', 'Role', ''].map(x => h('th', null, x)))),
    h('tbody', null, state.users.map(u => h('tr', { class: u.active ? '' : 'removed' },
      h('td', null, ownerChip(u.id, false)), h('td', { class: 'small' }, u.email),
      h('td', null, u.role === 'admin' ? h('span', { class: 'pill' }, 'admin') : 'member', u.active ? null : [' ', h('span', { class: 'pill bad' }, 'inactive')]),
      h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, isAdmin && u.id !== state.me.id ? [
        h('button', { class: 'btn sm ghost', onclick: () => resetPw(u) }, 'Reset password'),
        h('button', { class: 'btn sm ghost', onclick: async () => { if (await attempt(() => api('PUT', `/api/users/${u.id}`, { role: u.role === 'admin' ? 'member' : 'admin' }), 'Updated')) refresh(); } }, u.role === 'admin' ? 'Make member' : 'Make admin'),
        h('button', { class: 'btn sm ghost' + (u.active ? ' danger' : ''), onclick: async () => { if (await attempt(() => api('PUT', `/api/users/${u.id}`, { active: !u.active }), 'Updated')) refresh(); } }, u.active ? 'Deactivate' : 'Activate'),
      ] : null)))));
  const addUserForm = h('form', { class: 'grid4', style: { marginTop: '14px', alignItems: 'end' } },
    field('Name', inp('name', '', { required: true })), field('Email', inp('email', '', { type: 'email', required: true })),
    field('Temporary password', inp('password', '', { required: true, minlength: 6 })),
    h('button', { class: 'btn primary', type: 'submit' }, 'Add person'));
  addUserForm.onsubmit = async e => {
    e.preventDefault();
    if (await attempt(() => api('POST', '/api/users', formData(addUserForm)), 'Person added — share their temporary password with them')) refresh();
  };
  function resetPw(u) {
    const pw = inp('password', '', { minlength: 6, required: true });
    const go = async () => { if (await attempt(() => api('PUT', `/api/users/${u.id}`, { password: pw.value }), 'Password reset')) close(); };
    const close = openModal({ title: `Reset password for ${u.name}`, body: h('div', { class: 'stack' }, field('New temporary password', pw, 'at least 6 characters'), h('p', { class: 'small muted' }, 'They will be signed out everywhere.')),
      foot: [h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Reset')] });
  }

  // Me
  const meForm = h('form', { class: 'stack' },
    field('Your name', inp('name', state.me.name, { required: true })),
    h('div', { class: 'grid2' },
      field('Current password', inp('current_password', '', { type: 'password', autocomplete: 'current-password' })),
      field('New password', inp('password', '', { type: 'password', autocomplete: 'new-password', minlength: 6 }), 'leave blank to keep')),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save'), h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out')));
  meForm.onsubmit = async e => {
    e.preventDefault();
    const v = formData(meForm);
    const body = { name: v.name };
    if (v.password) { body.password = v.password; body.current_password = v.current_password; }
    if (await attempt(() => api('PUT', `/api/users/${state.me.id}`, body), 'Saved')) { state.me.name = v.name; refresh(); }
  };

  const lab = await api('GET', '/api/lab');
  const codeBox = h('div', { class: 'join-code' }, h('span', { class: 'code' }, lab.join_code || '—'),
    h('button', { class: 'btn sm', type: 'button', onclick: () => {
      navigator.clipboard?.writeText(lab.join_code).then(() => toast('Lab code copied'), () => toast(lab.join_code));
    } }, 'Copy'));
  const labForm = h('form', { class: 'stack' },
    h('div', { class: 'grid2' },
      field('Lab name', h('input', { class: 'input', name: 'lab_name', value: state.lab })),
      field('Lab code', h('input', { class: 'input code-input', name: 'join_code', value: lab.join_code || '', autocomplete: 'off' }), '4–12 letters or digits')),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save'),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (!await confirmBox('Make a new lab code?', 'The current code stops working for new sign-ups. People who already joined are not affected.', { okText: 'New code' })) return;
        if (await attempt(() => api('PUT', '/api/lab', { regenerate_code: true }), 'New lab code made')) refresh();
      } }, 'Generate a new code')));
  labForm.onsubmit = async e => {
    e.preventDefault();
    const v = formData(labForm);
    if (await attempt(() => api('PUT', '/api/lab', { lab_name: v.lab_name, join_code: v.join_code }), 'Saved')) {
      state.lab = v.lab_name; $('#lab-name').textContent = v.lab_name; refresh();
    }
  };
  const labCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Lab')),
    h('p', { class: 'small muted', style: { marginBottom: '8px' } }, `To bring someone into ${state.lab}, give them this code. They choose “Join a lab” on the sign-in page and make their own account.`),
    codeBox, isAdmin ? h('div', { style: { marginTop: '16px' } }, labForm) : null);

  return h('div', { style: { maxWidth: '860px' } },
    h('div', { class: 'page-head' }, h('div', { class: 'titles' }, h('h1', null, 'Settings'))),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Item categories')),
      h('p', { class: 'small muted', style: { marginBottom: '8px' } }, 'Colours are used for tubes in the box diagrams. Changes save automatically.'),
      catList,
      h('form', { class: 'cat-row', style: { marginTop: '8px' }, onsubmit: addCat }, newCatColor, newCatName, h('button', { class: 'btn', type: 'submit' }, 'Add'))),
    typeCard,
    presetCard,
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'People')),
      h('p', { class: 'small muted', style: { marginBottom: '8px' } }, 'Anyone here can be assigned to a whole unit, a shelf, rack, row, box or a single item. Mark things “Common” for shared lab stock.'),
      h('div', { class: 'table-wrap' }, userTable),
      isAdmin ? [h('p', { class: 'small muted', style: { marginTop: '14px' } }, 'People can join themselves with the lab code (below), or you can add them here with a temporary password:'), addUserForm]
        : h('p', { class: 'small faint', style: { marginTop: '10px' } }, 'New people can join with the lab code below.')),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'My account')), meForm),
    labCard);
}

// ------------------------------------------------------------------------ //
// Global wiring
// ------------------------------------------------------------------------ //
$('#quick-search').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('#quick-search input').value.trim();
  location.hash = '#/search' + (v ? '?q=' + encodeURIComponent(v) : '');
  $('#quick-search input').value = '';
});
boot();
