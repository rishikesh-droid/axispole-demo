/* ============================================================
   Single source of truth.

   Poles are LINE ITEMS, not one global spec repeated N times: each item
   carries its own finish, diameter, height and quantity, and owns one floor
   position per unit. The 3D view, the floor plan and the price all read the
   same flattened list.

   Positions are normalised:
     u = 0..1 across room WIDTH  (0 = -X wall, 1 = +X wall)
     v = 0..1 along room LENGTH  (0 = front / +Z, 1 = back / -Z)
   ============================================================ */

import { LIMITS, DEFAULT_CLEARANCE } from './config.js';

export const getClearance = (st = S) => ({ wall: st.clearance, pole: st.clearance, radius: st.clearance / 2 });
import { currentRole, isWholesale } from './pricing.js';

export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

/* ---- role limits ----
   Retail can buy a single pole only; wholesale (xpole30) keeps the full
   multi-pole build. The role is fixed for the session by the query string. */
export const isRetail = () => !isWholesale(currentRole());
export const maxPoles = () => (isWholesale(currentRole()) ? Infinity : 1);

let nextId = 1;

/** A fresh line item, optionally copying another one's spec. */
export function makeItem(from) {
  return {
    id: nextId++,
    dia: from ? from.dia : 45,
    finish: from ? from.finish : 'chrome',
    /* "Pole Type" (Standard / Xpert Pro / Removable) and "Mounting"
       (Dome / Ball) are both gone as customer choices: every BAP build is the
       Standard pole, and the top fitting follows the ceiling — see
       MOUNTS.Standard and ceilingMounting() in config.js. */
    height: null,          // null = follow the ceiling at each position
    /* Where the unfilled ceiling space is drawn when the pole is shorter than
       the room: 'stage' at the floor, 'top' at the ceiling. Illustration only
       — nothing here is priced, quoted as a product, or sold. */
    gapFill: from ? from.gapFill : 'stage',
    partId: null,          // chosen "Pole option" when bands overlap; null = auto (CX-first)
    qty: 1,
    poles: []              // filled by ensurePositions()
  };
}

export const defaults = () => {
  nextId = 1;
  return {
    /* room */
    w: 12, l: 15, h: 10,
    clearance: DEFAULT_CLEARANCE,
    ceil: 'Flat',
    floor: 'Oak',
    wall: 'Warm',

    /* poles */
    items: [makeItem()],
    selectedItem: 0,
    selected: 0,           // global pole index, for the drag highlight

    /* view */
    tab: '3d',
    cfgTab: 'room',
    light: 'Bright'
  };
};

export const S = defaults();

const subs = new Set();
export const onChange = fn => { subs.add(fn); return () => subs.delete(fn); };

export function commit(...tags) {
  const t = new Set(tags.length ? tags : ['all']);
  subs.forEach(fn => fn(t, S));
}

export function reset() {
  Object.assign(S, defaults());
  ensurePositions(S);
  commit('all');
}

/* ---- room helpers ---- */
export function setRoom(key, value) {
  const lim = LIMITS[key];
  S[key] = clamp(Number(value) || lim.min, lim.min, lim.max);
}
export const area = () => Math.round(S.w * S.l);

/* ---- flattening ----
   Everything downstream works from this, so a pole and its spec can never
   drift apart. */
export function allPoles(st = S) {
  const out = [];
  st.items.forEach((item, ii) =>
    item.poles.forEach((p, pi) => out.push({ item, ii, pi, p })));
  return out;
}
export const poleCount = (st = S) => st.items.reduce((n, i) => n + i.poles.length, 0);

/* ---- placement ----
   Every pole keeps CLEARANCE.pole (5 ft) from other pole centres and
   CLEARANCE.wall (5 ft) from every wall, so placement is a search over the
   legal interior rectangle rather than a fixed slot list. */

/** True if a pole centred at world (x, z) would sit too close to another. */
function tooClose(st, x, z, exceptP) {
  return allPoles(st).some(({ p }) => {
    if (p === exceptP) return false;
    const dx = (p.u - 0.5) * st.w - x, dz = (0.5 - p.v) * st.l - z;
    return Math.hypot(dx, dz) < getClearance(st).pole - 1e-3;
  });
}

/** The legal centre rectangle in world feet, or null if the room is too small. */
export function legalBox(st = S) {
  const hx = st.w / 2 - getClearance(st).wall, hz = st.l / 2 - getClearance(st).wall;
  if (hx < 0 || hz < 0) return null;
  return { hx, hz };
}

/** Evenly spaced coordinates that fit within +/-half at CLEARANCE.pole apart. */
function axisPoints(half, st) {
  const gap = getClearance(st).pole;
  const n = Math.floor((2 * half) / gap + 1e-6) + 1;   // most points that fit
  const start = -((n - 1) * gap) / 2;                  // centred in the box
  return Array.from({ length: n }, (_, i) => start + i * gap);
}

/**
 * The maximum-packing lattice for the room: a 5 ft grid inside the legal
 * rectangle, ordered centre-out so the first poles land nearest the middle.
 * Placing poles on distinct lattice points guarantees the room holds as many
 * as geometry allows.
 */
export function latticePoints(st = S) {
  const box = legalBox(st);
  if (!box) return [];
  const xs = axisPoints(box.hx, st), zs = axisPoints(box.hz, st);
  const pts = [];
  xs.forEach(x => zs.forEach(z => pts.push({ x, z })));
  return pts.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z));
}

/** Manual (dragged) pole centres in world feet — these are kept put. */
function manualCentres(st) {
  const out = [];
  st.items.forEach(item => item.poles.forEach(p => {
    if (p.manual) out.push({ x: (p.u - 0.5) * st.w, z: (0.5 - p.v) * st.l });
  }));
  return out;
}

/** Lattice points not blocked by a manually placed pole. */
function freeLattice(st) {
  const manual = manualCentres(st);
  return latticePoints(st).filter(pt =>
    !manual.some(m => Math.hypot(m.x - pt.x, m.z - pt.z) < getClearance(st).pole - 1e-3));
}

/** How many poles the room can hold in total right now (manual + free grid). */
export function capacity(st = S) {
  return manualCentres(st).length + freeLattice(st).length;
}

/** Can at least one more pole be placed right now? */
export const canAddPole = (st = S) => poleCount(st) < capacity(st);

/** True if a pole (ignoring `exceptP`) may sit at world (x, z) — used by drag. */
export const poleClearAt = (st, x, z, exceptP) => !tooClose(st, x, z, exceptP);

const toUV = (st, x, z) => ({ u: x / st.w + 0.5, v: 0.5 - z / st.l });

/**
 * Re-derive positions from the current item quantities. Poles the user has
 * dragged (`manual`) stay exactly where they are; every other pole is packed
 * onto the centre-out lattice so the room fills to capacity. A lone auto pole
 * sits dead-centre; adding a second re-packs both so they fit. A quantity that
 * can't fit is capped and `qty` kept truthful so the UI can toast.
 */
export function ensurePositions(st = S) {
  st.items.forEach(item => { while (item.poles.length > item.qty) item.poles.pop(); });

  const autoTotal = st.items.reduce((n, it) =>
    n + it.poles.filter(p => !p.manual).length + Math.max(0, it.qty - it.poles.length), 0);
  const centred = legalBox(st) &&
    manualCentres(st).length === 0 && autoTotal === 1;   // a single pole looks best centred

  const free = centred ? [{ x: 0, z: 0 }] : freeLattice(st);
  let fi = 0;

  st.items.forEach(item => {
    const manual = item.poles.filter(p => p.manual);
    const autoNeed = Math.max(0, item.qty - manual.length);
    const autos = [];
    for (let k = 0; k < autoNeed && fi < free.length; k++) {
      const pt = free[fi++];
      autos.push(toUV(st, pt.x, pt.z));
    }
    item.poles = manual.concat(autos);
    item.qty = item.poles.length;      // never promise more poles than fit
  });

  const total = poleCount(st);
  if (st.selected >= total) st.selected = Math.max(0, total - 1);
  st.selectedItem = clamp(st.selectedItem, 0, st.items.length - 1);
}

/* ---- items ---- */
export function addItem() {
  if (S.items.length >= LIMITS.items.max) return false;
  if (poleCount(S) >= maxPoles()) return false;  // role cap (retail: 1 pole total)
  if (!canAddPole(S)) return false;              // no room for its first pole
  S.items.push(makeItem(S.items[S.selectedItem]));
  S.selectedItem = S.items.length - 1;
  ensurePositions(S);
  return true;
}

export function removeItem(i) {
  if (S.items.length <= 1) return false;
  S.items.splice(i, 1);
  S.selectedItem = clamp(S.selectedItem, 0, S.items.length - 1);
  ensurePositions(S);
  return true;
}

/** Set an item's quantity. Returns false if the room couldn't fit the
    requested count (it is capped to what fits), so the UI can toast. */
export function setQty(i, qty) {
  const item = S.items[i];
  if (!item) return true;
  const others = poleCount(S) - item.poles.length;       // poles in the other specs
  const roleRoom = maxPoles() - others;                  // how many this spec may hold
  const cap = Math.max(LIMITS.qty.min, Math.min(LIMITS.qty.max, roleRoom));
  const want = clamp(qty, LIMITS.qty.min, cap);
  if (want === item.qty) return true;
  if (want > item.qty && !canAddPole(S)) return false;

  const prevTotal = poleCount(S);
  const prevSnapshot = S.items.map(it => ({
    qty: it.qty,
    poles: it.poles.map(p => ({ ...p }))
  }));

  item.qty = want;
  ensurePositions(S);                 // caps item.qty to what actually fits
  if (item.poles.length < want || (want > prevSnapshot[i].qty && poleCount(S) < prevTotal + (want - prevSnapshot[i].qty))) {
    S.items.forEach((it, idx) => {
      it.qty = prevSnapshot[idx].qty;
      it.poles = prevSnapshot[idx].poles;
    });
    return false;
  }
  return true;
}
