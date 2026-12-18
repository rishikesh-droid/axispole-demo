/* ============================================================
   Product-specific assets for the X-Pert Pro spec.

   The rest of the app builds poles procedurally (textures.js), but the
   Xpert Pro mounting option is shown with the real product photos the
   designer supplied — a clean cut-out per finish, standing in the room in
   place of the generic pole. There are two ceiling-mount variants:

     • dome  — flush disc, used on FLAT ceilings
     • ball  — pivoting T-bar, used on VAULTED / SLANTED ceilings

   so the top hardware matches the room. Each variant ships in every finish;
   diameter is handled by scaling width. No in-engine tinting any more — the
   colour is the real photograph.
   ============================================================ */

import * as THREE from 'three';

/* Multiplier tints for recolouring a real (brushed-steel) model to a finish.
   Light metals stay ~white (multiply can't brighten, so chrome/stainless read
   as the base material); brass warms it; the coated blacks darken it while
   keeping the surface detail. Shared by the assembly animation. */
const FINISH_TINT = {
  chrome: 0xffffff, stainless: 0xf2f4f6, brass: 0xe7b23c,
  powder: 0x2c2c30, powder_black: 0x2c2c30, powder_white: 0xf4f4f6, silicone: 0x1b1b1e
};
export const finishTint = key => new THREE.Color(FINISH_TINT[key] ?? 0xffffff);

/* The designer's finish swatches (assets/finishes/<key>.png) are brushed-metal
   material tiles — used as the surface texture so the pole reads as the real
   material, not a flat colour. Cached and tiled. */
const finishTexCache = new Map();
export function finishTexture(key) {
  let fileKey = key;
  if (key === 'powder_black' || key === 'powder') fileKey = 'powder';
  else if (key === 'powder_white') fileKey = 'powder-white';
  const k = FINISH_TINT[key] !== undefined ? fileKey : 'chrome';
  if (!finishTexCache.has(k)) {
    const t = new THREE.TextureLoader().load(`assets/finishes/${k}.webp`);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    finishTexCache.set(k, t);
  }
  return finishTexCache.get(k);
}

const PHOTO_ASPECT = 3840 / 2160;  // w / h, shared by every supplied image

/* Alpha-measured framing per ceiling-mount variant: what fraction of the
   frame the pole spans, and how far its foot sits above the bottom edge.
   Anchoring the foot to the floor and scaling by `pole` makes the cut-out
   span exactly floor-to-ceiling. */
const VARIANT = {
  dome: { pole: 0.952, base: 0.011 },
  ball: { pole: 0.981, base: 0.011 }
};

const REF_DIA_MM = 45;             // the diameter the photos represent

/* App finish key -> image basename. Powder coat ships black + white. */
const FINISH_FILE = {
  chrome: 'chrome', stainless: 'stainless', brass: 'brass',
  silicone: 'silicone', powder: 'powder-black',
  powder_black: 'powder-black', powder_white: 'powder-white'
};

/* Mounting label ("Dome" / "Ball") -> asset-folder key. */
const MOUNT_VARIANT = { Dome: 'dome', Ball: 'ball' };

const texCache = new Map();
function poleTexture(variant, finishKey) {
  const file = FINISH_FILE[finishKey] || 'stainless';
  const key = `${variant}/${file}`;
  if (!texCache.has(key)) {
    const t = new THREE.TextureLoader().load(`assets/pole/${variant}/${file}.webp`);
    t.colorSpace = THREE.SRGBColorSpace;
    texCache.set(key, t);
  }
  return texCache.get(key);
}

/** A camera-facing cut-out standing in for an Xpert Pro pole. */
export function makePoleBillboard() {
  const mat = new THREE.SpriteMaterial({ transparent: true, depthWrite: false });
  const s = new THREE.Sprite(mat);
  /* The photo quad is ~18 ft wide with transparent margins; left raycastable
     it would hijack every click and orbit-drag near the pole. Selection and
     dragging come from the rig's tight pick column instead. */
  s.raycast = () => {};
  return s;
}

/**
 * Point the billboard at the right photo for this ceiling + finish, and size
 * it so the pictured pole is `heightFt` tall on the floor and `diaMM` thick.
 */
export function dressPoleBillboard(sprite, { mounting, finish, dia, heightFt }) {
  const variant = MOUNT_VARIANT[mounting] || 'dome';
  const f = VARIANT[variant];

  const tex = poleTexture(variant, finish);
  if (sprite.material.map !== tex) {
    sprite.material.map = tex;
    sprite.material.needsUpdate = true;
  }
  sprite.center.set(0.5, f.base);        // anchor at the pole's foot

  const h = heightFt / f.pole;
  const widthK = (dia || REF_DIA_MM) / REF_DIA_MM;
  sprite.scale.set(h * PHOTO_ASPECT * widthK, h, 1);
}
