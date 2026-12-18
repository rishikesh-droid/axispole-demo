/* ============================================================
   Static configuration: catalogue, materials, pricing, limits.
   All world units are FEET (1 three.js unit = 1 ft).
   ============================================================ */

export const MM_PER_FT = 304.8;
export const mmToFt = mm => mm / MM_PER_FT;

/* Ceiling / pole heights are clamped to the range the price list actually
   covers (≈ 2641–4344 mm / 8'8"–14'3"), so a configuration always resolves to
   a price. These are FALLBACKS: main.js syncs h.min/h.max and poleH.min from
   the loaded pricing data at boot, so extending the catalogue widens the app
   automatically. The ceiling is entered in ft+in / mm for exact band control;
   a vaulted ceiling can still push an edge pole just outside the band, and the
   lookup reports that pole as "not available for this height". */
export const LIMITS = {
  w: { min: 8, max: 100, step: 0.5 },
  l: { min: 8, max: 100, step: 0.5 },
  h: { min: mmToFt(2641), max: mmToFt(4344), step: 0.5 },
  qty: { min: 1, max: Infinity }, // per line item (bounded by room capacity & role)
  items: { max: 6 },              // distinct pole specs
  /* A pole can be shorter than the room but never taller: the upper bound
     is the ceiling at that pole's own position, which a pitched ceiling
     makes different for every pole. The lower bound matches the priced range. */
  poleH: { min: mmToFt(2641), step: 0.5 }
};

/* ---- pole finishes ----
   Matches the live X-Pole "Configure your build" dropdown, which folds what
   used to be two questions (material + finish) into one. Powder coat and
   silicone are genuinely non-metallic, hence the low metalness. */
export const FINISHES = {
  chrome:       { label: 'Chrome',               color: 0x7b7b7b, metalness: 1.0,  roughness: 0.0,   envMapIntensity: 1.4 },
  stainless:    { label: 'Stainless Steel',      color: 0x8e9297, metalness: 0.98, roughness: 0.14,  envMapIntensity: 1.4 },
  brass:        { label: 'Brass',                color: 0xc9a227, metalness: 0.98, roughness: 0.14,  envMapIntensity: 1.4 },
  powder_black: { label: 'Powder Coated Black',  shortLabel: 'Powder Coated', sub: 'Black',
                                                 color: 0x1b1b1f, metalness: 0.05, roughness: 0.62, envMapIntensity: 0.8 },
  powder_white: { label: 'Powder Coated White',  shortLabel: 'Powder Coated', sub: 'White',
                                                 color: 0xf5f5f7, metalness: 0.05, roughness: 0.62, envMapIntensity: 0.8 },
  silicone:     { label: 'Silicone Black',       color: 0x131315, metalness: 0.0,  roughness: 0.92, envMapIntensity: 0.5 }
};
/* Backward-compatibility alias */
FINISHES.powder = FINISHES.powder_black;

export const DIAMETERS = [40, 45];

/* ---- ceiling mount hardware ----
   No longer a customer choice: the top fitting follows the ceiling, which is
   what decided it in practice anyway. Dome is a flush disc for a flat
   ceiling, Ball a pivoting joint for a slanted one. Still reported on the
   quote, and still picks the product photo if that rig is switched back on. */
export const ceilingMounting = ceil => (ceil === 'Flat' ? 'Dome' : 'Ball');

/* ---- safety spacing (feet) ----
   Every pole owns a 2.5 ft-radius clear zone, so two poles keep 5 ft between
   centres and every pole keeps 5 ft from the walls. When a requested pole
   can't be placed within these limits the UI refuses it and toasts. */
export const CLEARANCE_OPTIONS = [6, 7, 8];
export const DEFAULT_CLEARANCE = 6;

/* ---- stage / elevator ----
   A pole that doesn't reach the ceiling (freestanding or custom height) is
   stood on a low stage so it reads as a deliberate install, not a pole
   floating short. Placeholder geometry until the designer supplies one. */
export const STAGE = { height: 0.4, radius: 1.6 };

/* ---- mounting systems: real hardware dimensions in feet ----
   "Pole Type" is no longer a customer-facing option: every BAP build is the
   Standard pole, so only MOUNTS.Standard is read. The other two entries are
   kept as a record of their real dimensions should a type ever return. */
export const MOUNTS = {
  'Standard': {
    ceiling: true,
    plateR: 0.30, plateH: 0.035,
    collarH: 0.13, collarScale: 1.7,
    baseR: 0.72, baseH: 0.13, baseTiers: 1,
    heightFactor: 1
  },
  'Xpert Pro': {
    ceiling: true,
    plateR: 0.36, plateH: 0.045,
    collarH: 0.20, collarScale: 2.0,
    baseR: 0.86, baseH: 0.19, baseTiers: 2,
    heightFactor: 1,
    adjuster: true          // knurled adjustment collar under the ceiling plate
  },
  'Removable': {
    ceiling: false,
    baseR: 1.30, baseH: 0.24, baseTiers: 2,
    heightFactor: 0.96      // free-standing: stops just short of the ceiling
  }
};

/* ---- ceiling ----
   The live configurator asks one question with two answers, so this does
   too. "Vaulted/Slanted" is modelled as a pitched ceiling falling `drop` ft
   across the room width, which is what makes each pole a different length. */
export const CEILINGS = {
  'Flat':            { icon: '▭' },
  'Vaulted/Slanted': { icon: '⟋', drop: 2.5 }
};

/* ---- room shell looks ---- */
export const FLOORS = {
  Oak:    { base: '#c39a63', dark: '#8f6a3c', label: 'Oak' },
  Ash:    { base: '#c6c3bd', dark: '#9c9994', label: 'Ash' },
  Studio: { base: '#2b2c31', dark: '#1b1c20', label: 'Studio' }
};

export const WALLS = {
  Warm:     { color: 0xe9e3da, label: 'Warm' },
  Grey:     { color: 0xb6b3bb, label: 'Grey' },
  Charcoal: { color: 0x3a3841, label: 'Charcoal' }
};

/* ---- lighting presets ---- */
export const LIGHTING = {
  Bright:  { exposure: 1.05, env: 1.00, key: 2.3, fill: 0.55, amb: 0.70, bounce: 0.55, bg: 0xe8e6ee, accent: 0.0 },
  Neutral: { exposure: 0.94, env: 0.80, key: 1.5, fill: 0.40, amb: 0.48, bounce: 0.38, bg: 0xd8d6de, accent: 0.0 },
  Dark:    { exposure: 0.82, env: 0.28, key: 0.45, fill: 0.12, amb: 0.14, bounce: 0.10, bg: 0x141220, accent: 1.6 }
};

/* ---- pricing ----
   The additive V6 table (base + dia + finish + mount) is gone. Price is now a
   lookup against build-a-pole-price-v2.json, driven by the pole's effective
   height; see js/pricing.js. Diameter and mount no longer affect price — they
   remain as geometry/visual controls only. */

/* A missing price must degrade to "—", not throw: an exception here aborts the
   whole UI sync and leaves the 3D view blank. */
export const money = n =>
  Number.isFinite(n)
    ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—';
