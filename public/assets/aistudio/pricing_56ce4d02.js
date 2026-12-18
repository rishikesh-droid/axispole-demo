/* ============================================================
   Pricing engine — source of truth is build-a-pole-price-v2.json.

   Price is NOT an additive formula. It is a lookup:
     effective height (mm) -> valid "part" (A-Pole + extension kit)
                            -> filter by finish availability
                            -> price column chosen by the user's role.

   A part is valid within [heightMinMm, heightMaxMm]. Bands overlap, so
   several parts can match one height; CX ("Studio") parts sort first and
   are the default, mirroring the WordPress calculator.

   Ported (DOM/auth/Gravity stripped) from build-a-pole-calculator-v2.js.
   ============================================================ */

/* Prices come from /api/pricing, which trims the list to the columns the
   signed-in user may see — the file is not served statically. */
let DATA = null;
let USER = null;

export async function loadPricing() {
  try {
    const res = await fetch('/api/pricing', { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`pricing data ${res.status}`);
    DATA = await res.json();
  } catch (err) {
    // Fallback for local dev-server.py which doesn't serve /api routes
    const res = await fetch('/build-a-pole-price-v2.json');
    if (!res.ok) throw err;
    DATA = await res.json();
  }
  return DATA;
}

/** Signed-in user ({name,email,type,site}) from the verified session, or null. */
export async function loadUser() {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    USER = res.ok ? await res.json() : null;
  } catch {
    USER = null;
  }
  
  // Local testing fallback if the backend API is unavailable or returns 401/404,
  // but only when local test cookies were set via set-cookies.html
  const isLocal = typeof window !== 'undefined' && 
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  if (!USER && isLocal && document.cookie.includes('xp_uid=')) {
    const getC = (name) => {
      const match = document.cookie.match(new RegExp('(^|; )' + name + '=([^;]+)'));
      return match ? decodeURIComponent(match[2]) : null;
    };
    USER = {
      name: getC('xp_name') || 'Test User',
      email: getC('xp_email') || 'test@example.com',
      type: getC('xp_type') || 'retail',
      site: getC('xp_site') || 'US'
    };
  }
  
  return USER;
}
export const currentUser = () => USER;

export const pricingData = () => DATA;
export const finishesList = () => (DATA ? DATA.finishes : []);

/* ---- role / price tier ----
   The tier is decided by the server from the signed session (never from a
   cookie or query string the browser could edit). xpole30 maps to the flat 30%
   `wholesale30` column; everything else is retail and pays list. The server
   also withholds columns the user isn't entitled to, so this is display only. */
export function currentRole() {
  return USER && USER.type === 'wholesale' ? 'xpole30' : 'retail';
}

export const isWholesale = role => role === 'xpole30';
export const priceField = role => (isWholesale(role) ? 'wholesale30' : 'retail');

/* ---- part resolution ---- */

/** Parts whose height band contains `heightMm`, CX-first. */
export function resolveParts(heightMm) {
  if (!DATA) return [];
  return DATA.parts
    .filter(p => heightMm >= p.heightMinMm && heightMm <= p.heightMaxMm)
    .sort((a, b) => (b.isCX === true) - (a.isCX === true));
}

/** The full height span the price list covers, in mm — used to clamp inputs
    so a configuration always resolves. Derived from the data, not hard-coded,
    so extending the catalogue widens the app automatically. */
export function priceableRangeMm() {
  if (!DATA || !DATA.parts.length) return { min: 0, max: 0 };
  let min = Infinity, max = -Infinity;
  DATA.parts.forEach(p => {
    min = Math.min(min, p.heightMinMm);
    max = Math.max(max, p.heightMaxMm);
  });
  return { min, max };
}

export function normalizeFinishKey(k) {
  if (k === 'powder_black' || k === 'powder_white') return 'powder';
  return k;
}

/** Of those parts, the ones actually offered in `finishKey`. */
export const partsForFinish = (parts, finishKey) => {
  const k = normalizeFinishKey(finishKey);
  return parts.filter(p => p.finishes[k] != null);
};

/** Price of one part in a finish for a role, or null if unavailable. */
export function priceFor(part, finishKey, role) {
  const k = normalizeFinishKey(finishKey);
  const f = part && part.finishes[k];
  return f ? f[priceField(role)] : null;
}

/** "What's included": the part's per-finish items + the always-included set. */
export function resolveIncluded(part, finishKey) {
  const k = normalizeFinishKey(finishKey);
  const per =
    part.included && Array.isArray(part.included[k])
      ? part.included[k]
      : [];
  return per.concat((DATA && DATA.alwaysIncluded) || []);
}

/** stainless (etc.) on a material-mix part → X-Joint is supplied in chrome. */
export const hasMaterialMix = (part, finishKey) => {
  const k = normalizeFinishKey(finishKey);
  return !!part.materialMix && ((DATA && DATA.materialMixFinishes) || []).includes(k);
};

/** Customer-facing pole class. Display only — never sent as raw data. */
export const poleTypeTag = part => (part.isCX ? 'Studio' : 'Standard');

/* ---- one-call resolver for a configured pole ----
   Given an effective height (mm), a finish and a role, return everything the
   UI and the quote payload need. `available:false` carries a reason so the
   UI can say "not available for this height" vs "…in this finish". */
export function resolveItemPricing(heightMm, finishKey, role, preferredId) {
  const parts = resolveParts(heightMm);
  if (!parts.length) return { available: false, reason: 'height', options: [] };

  const offered = partsForFinish(parts, finishKey);
  if (!offered.length) return { available: false, reason: 'finish', options: [] };

  /* Honour the customer's explicit pole choice when it's still valid for this
     height + finish; otherwise default to CX-first (offered is sorted). */
  const part = (preferredId && offered.find(p => p.id === preferredId)) || offered[0];
  return {
    available: true,
    part,
    partId: part.id,
    isCX: part.isCX,
    tag: poleTypeTag(part),
    price: priceFor(part, finishKey, role),
    included: resolveIncluded(part, finishKey),
    materialMix: hasMaterialMix(part, finishKey),
    /* Every part that fits this height + finish, for the "Pole option" picker;
       length > 1 means the bands overlap and the customer has a real choice. */
    options: offered.map(p => ({ id: p.id, tag: poleTypeTag(p), isCX: p.isCX }))
  };
}
