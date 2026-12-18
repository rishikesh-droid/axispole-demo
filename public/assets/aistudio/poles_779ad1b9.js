/* ============================================================
   Pole rigs.

   Every pole belongs to a line item and is built from THAT item's spec, so
   a room can hold a 50mm brass pole next to a 40mm silicone one. Materials
   are cached per finish rather than mutated in place, which is what makes
   mixed finishes possible at all.

   Height: a pole reaching its local ceiling gets the ceiling plate and
   collar. A shorter one physically cannot be ceiling-mounted, so it is
   built freestanding — the hardware follows the geometry rather than the
   dropdown.
   ============================================================ */

import * as THREE from 'three';
import { FINISHES, MOUNTS, ceilingMounting, LIMITS, STAGE, mmToFt } from './config.js?v=20261029_1820';
import { ceilingHeightAt } from './room.js';
import { knurlTexture } from './textures.js';
import { S, allPoles, clamp, getClearance } from './state.js';
import { makePoleBillboard, dressPoleBillboard } from './assets.js';

/* Every pole is now the Standard type, so its hardware dimensions are a
   constant rather than a per-item lookup. */
const MOUNT = MOUNTS.Standard;

/* The real product photography in assets/pole/** used to render in place of
   the procedural rig, but only for the X-Pert Pro pole type. With Pole Type
   gone there is no longer a spec that selects it, so the photo path is off
   and every pole is built procedurally. The code and the assets are both
   left in place: flip this to true to show the photos for every pole. */
const USE_PRODUCT_PHOTOS = false;

/* A real pole is only ~1 inch across, far too thin to click reliably. Each
   rig carries an invisible, wider column so a click anywhere near the pole
   selects and drags it. Kept well under the 5 ft pole spacing. */
const PICK_R = 0.5;

const V2 = (x, y) => new THREE.Vector2(x, y);

/** Unit cylinder spanning y = 0..1, so length is a pure scale. */
function unitCylinder(seg = 40) {
  const g = new THREE.CylinderGeometry(1, 1, 1, seg, 1, true);
  g.translate(0, 0.5, 0);
  return g;
}

/** Lathe profile for a floor base dome. */
function baseGeometry(R, H, tiers, rTop) {
  const p = [V2(0, 0), V2(R, 0)];
  let r0 = R, y0 = 0;
  if (tiers >= 2) {
    p.push(V2(R, H * 0.30), V2(R * 0.86, H * 0.36));
    r0 = R * 0.86; y0 = H * 0.36;
  }
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    const r = rTop + (r0 - rTop) * Math.pow(Math.cos((t * Math.PI) / 2), 1.35);
    const y = y0 + (H - y0) * Math.sin((t * Math.PI) / 2);
    p.push(V2(Math.max(r, rTop), y));
  }
  return new THREE.LatheGeometry(p, 48);
}

const geoCache = new Map();
const cached = (key, make) => {
  if (!geoCache.has(key)) geoCache.set(key, make());
  return geoCache.get(key);
};

/* ---------- height ---------- */

/** Tallest a pole may be at world x — the ceiling, never more. */
export const maxHeightAt = (S, x) => ceilingHeightAt(S, x);

/**
 * Finished height of one pole of `item` at world x.
 * `item.height === null` means "follow the ceiling", which is the default
 * and keeps working when the room or ceiling type changes.
 */
export function heightOf(S, item, x) {
  const max = maxHeightAt(S, x);
  if (item.height == null) return max;
  return clamp(item.height, LIMITS.poleH.min, max);
}

export class Poles {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.rigs = [];
    this.mats = new Map();          // finish key -> { pole, hw, knurl }
    this.assembly = null;

    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0x5b21c9, transparent: true, opacity: 0.85, depthWrite: false
    });

    /* stage/elevator podium for poles that don't reach the ceiling */
    this.stageMat = new THREE.MeshStandardMaterial({
      color: 0x2b2c31, metalness: 0.15, roughness: 0.7
    });

    /* invisible but present: renders nothing, still raycasts for easy grabbing */
    this.hitMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  }

  /** Invisible full-height grab column, so the thin pole is easy to click. */
  addHitProxy(g) {
    const hit = new THREE.Mesh(
      cached('hitcyl', () => new THREE.CylinderGeometry(1, 1, 1, 16).translate(0, 0.5, 0)),
      this.hitMat);
    hit.castShadow = hit.receiveShadow = false;
    g.add(hit);
    return hit;
  }

  /** A low podium a non-full-height pole stands on. Hidden until needed. */
  addStage(g) {
    const stage = new THREE.Mesh(
      cached('stage', () => new THREE.CylinderGeometry(STAGE.radius, STAGE.radius * 1.06, STAGE.height, 48)
        .translate(0, STAGE.height / 2, 0)),
      this.stageMat);
    stage.castShadow = true;
    stage.receiveShadow = true;
    stage.visible = false;
    g.add(stage);
    return stage;
  }

  /** The same podium shown at the ceiling instead of the floor, for a pole
      whose extra space is drawn at the top. Mirrored vertically so it flares
      against the ceiling exactly as the stage flares against the floor. */
  addTopSpacer(g) {
    const spacer = new THREE.Mesh(
      cached('spacer', () => new THREE.CylinderGeometry(STAGE.radius * 1.06, STAGE.radius, STAGE.height, 48)
        .translate(0, STAGE.height / 2, 0)),
      this.stageMat);
    spacer.castShadow = true;
    spacer.visible = false;
    g.add(spacer);
    return spacer;
  }

  setAssembly(assembly) {
    this.assembly = assembly;
  }

  /** Materials per finish, built once and shared by every pole using it. */
  matsFor(finishKey) {
    if (this.mats.has(finishKey)) return this.mats.get(finishKey);
    const f = FINISHES[finishKey] || FINISHES.chrome;
    const col = new THREE.Color(f.color);
    const envInt = f.envMapIntensity ?? ((f.metalness > 0.5) ? 1.4 : 0.8);
    const set = {
      pole: new THREE.MeshStandardMaterial({
        color: col,
        metalness: f.metalness,
        roughness: f.roughness,
        envMapIntensity: envInt
      }),
      hw: new THREE.MeshStandardMaterial({
        color: col,
        metalness: f.metalness,
        roughness: Math.min(1, f.roughness + 0.06),
        envMapIntensity: envInt
      }),
      knurl: new THREE.MeshStandardMaterial({
        color: (f.metalness > 0.5) ? new THREE.Color(0x3a3c40) : col,
        metalness: f.metalness,
        roughness: Math.min(1, f.roughness + 0.28),
        roughnessMap: knurlTexture(),
        envMapIntensity: envInt
      })
    };
    this.mats.set(finishKey, set);
    return set;
  }

  /** The selected pole's 2.5 ft keep-out ring (its personal-space radius). */
  addRing(g) {
    const ring = new THREE.Mesh(
      cached('ring', () => new THREE.RingGeometry(0.94, 1, 56).rotateX(-Math.PI / 2)),
      this.ringMat);
    ring.scale.set(getClearance(S).radius, 1, getClearance(S).radius);
    ring.position.y = 0.02;
    ring.visible = false;
    ring.raycast = () => {};
    g.add(ring);
    return ring;
  }

  /** Rebuild every rig from the current line items. */
  rebuild(S) {
    this.rigs.forEach(r => this.group.remove(r.group));
    this.rigs = [];

    allPoles(S).forEach(({ item, ii, pi }, gi) => {
      const mount = MOUNT;
      const r = mmToFt(item.dia) / 2;

      const g = new THREE.Group();
      g.userData = { poleIndex: gi, itemIndex: ii, unitIndex: pi };

      /* real product photo as a flat cut-out, in place of the procedural
         pole entirely — disabled, see USE_PRODUCT_PHOTOS */
      if (USE_PRODUCT_PHOTOS) {
        const sprite = makePoleBillboard();
        g.add(sprite);
        const parts = {
          sprite, stage: this.addStage(g), spacer: this.addTopSpacer(g),
          hit: this.addHitProxy(g), ring: this.addRing(g)
        };
        this.group.add(g);
        this.rigs.push({ group: g, parts, mount, item, ii, pi, gi, kind: 'photo' });
        return;
      }

      /* Authentic 3D GLB model instance (full parity with the animated single pole) */
      const modelEntry = this.assembly ? this.assembly.cloneModel(item.finish) : null;
      if (!modelEntry && this.assembly) {
        if (!this._loadingFinishes) this._loadingFinishes = new Set();
        if (!this._loadingFinishes.has(item.finish)) {
          this._loadingFinishes.add(item.finish);
          this.assembly.load(item.finish).then(() => {
            this._loadingFinishes.delete(item.finish);
            this.rebuild(S);
            this.layout(S);
          }).catch(() => {
            this._loadingFinishes.delete(item.finish);
          });
        }
      }

      if (modelEntry) {
        const holder = new THREE.Group();
        holder.add(modelEntry.model);
        g.add(holder);

        const parts = {
          holder,
          stage: this.addStage(g),
          spacer: this.addTopSpacer(g),
          hit: this.addHitProxy(g),
          ring: this.addRing(g)
        };
        this.group.add(g);
        this.rigs.push({ group: g, parts, mount, item, ii, pi, gi, kind: 'model' });
        return;
      }

      const M = this.matsFor(item.finish);

      const pole = new THREE.Mesh(cached('cyl', () => unitCylinder()), M.pole);
      pole.scale.set(r, 1, r);
      pole.castShadow = true;
      g.add(pole);

      const cap = new THREE.Mesh(
        cached('cap', () => new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2)), M.hw);
      cap.scale.set(r, 1, r);
      g.add(cap);

      const parts = { pole, cap };

      /* ceiling hardware only exists if the pole actually gets there */
      if (mount.ceiling) {
        const plate = new THREE.Mesh(
          cached('plate', () =>
            new THREE.CylinderGeometry(mount.plateR, mount.plateR * 0.94, mount.plateH, 40)), M.hw);
        plate.castShadow = true;
        g.add(plate);

        const collar = new THREE.Mesh(
          cached(`collar${item.dia}`, () =>
            new THREE.CylinderGeometry(r * mount.collarScale, r * mount.collarScale * 0.92,
                                       mount.collarH, 32)), M.hw);
        g.add(collar);
        parts.plate = plate;
        parts.collar = collar;

        if (mount.adjuster) {
          const adj = new THREE.Mesh(
            cached(`adj${item.dia}`, () =>
              new THREE.CylinderGeometry(r * 1.55, r * 1.55, 0.42, 32)), M.knurl);
          g.add(adj);
          parts.adj = adj;
        }
      }

      const base = new THREE.Mesh(
        cached(`base${item.dia}`, () =>
          baseGeometry(mount.baseR, mount.baseH, mount.baseTiers, r * 1.08)), M.hw);
      base.castShadow = true;
      base.receiveShadow = true;
      g.add(base);
      parts.base = base;

      parts.stage = this.addStage(g);
      parts.spacer = this.addTopSpacer(g);
      parts.hit = this.addHitProxy(g);
      parts.ring = this.addRing(g);

      this.group.add(g);
      this.rigs.push({ group: g, parts, mount, item, ii, pi, gi, kind: 'proc' });
    });
  }

  /** Cheap update: positions, lengths, selection highlight. */
  layout(S) {
    const list = allPoles(S);
    this.rigs.forEach(rig => {
      const entry = list[rig.gi];
      if (!entry) return;
      const { item, p } = entry;
      const x = (p.u - 0.5) * S.w;
      const z = (0.5 - p.v) * S.l;
      const m = rig.mount;
      const poleLen = heightOf(S, item, x);      // the pole's own (graspable) height
      const ceil = maxHeightAt(S, x);            // ceiling at this pole
      /* whatever ceiling the pole doesn't fill is drawn as a space at one end
         — a stage it stands on, or a spacer above it. Either way the space is
         exactly the shortfall, so the pole still reads floor-to-ceiling. */
      const gap = Math.max(0, ceil - poleLen);
      const showGap = gap > 0.02;
      const atTop = item.gapFill === 'top';
      const y0 = atTop ? 0 : gap;                // pole stands on the floor, or on the stage
      const ceilHW = m.ceiling;                  // this pole type fits to the ceiling

      rig.group.position.set(x, 0, z);

      rig.parts.stage.visible = showGap && !atTop;
      rig.parts.spacer.visible = showGap && atTop;
      if (showGap) {
        const grow = gap / STAGE.height;
        if (atTop) {
          rig.parts.spacer.position.y = poleLen;
          rig.parts.spacer.scale.set(1, grow, 1);
        } else {
          rig.parts.stage.scale.set(1, grow, 1);
        }
      }
      const selRing = S.selected === rig.gi && list.length > 1;

      /* invisible grab column over the whole thing (stage + pole), easy to click */
      rig.parts.hit.scale.set(PICK_R, Math.max(1, ceil), PICK_R);

      if (rig.kind === 'model') {
        rig.parts.holder.position.y = y0;
        const diaScale = (item.dia || 45) / 45;
        rig.parts.holder.scale.set(poleLen * diaScale, poleLen, poleLen * diaScale);
        rig.parts.ring.visible = selRing;
        rig.parts.ring.scale.set(getClearance(S).radius, 1, getClearance(S).radius);
        return;
      }

      if (rig.kind === 'photo') {
        /* product cut-out: real photo for this finish, with the top fitting
           the ceiling calls for, standing on the stage so it meets the ceiling */
        rig.parts.sprite.position.y = y0;
        dressPoleBillboard(rig.parts.sprite, {
          mounting: ceilingMounting(S.ceil),
          finish: item.finish, dia: item.dia, heightFt: poleLen
        });
        rig.parts.ring.visible = selRing;
      rig.parts.ring.scale.set(getClearance(S).radius, 1, getClearance(S).radius);
        return;
      }

      const mountTop = y0 + poleLen;   // the pole's own top, wherever it stands
      let len;
      if (ceilHW) {
        /* The top mount belongs to the POLE, so it rides on the pole's own top
           rather than the room's ceiling: at the ceiling when the pole stands
           on a stage, and at the underside of the spacer when the space is
           drawn above it. The tube stops just under the plate either way. */
        len = Math.max(1, poleLen - m.plateH);
        rig.parts.plate.position.y = mountTop - m.plateH / 2;
        rig.parts.collar.position.y = mountTop - m.plateH - m.collarH / 2;
        if (rig.parts.adj) rig.parts.adj.position.y = mountTop - m.plateH - m.collarH - 0.3;
      } else {
        len = Math.max(1, poleLen);              // freestanding: full pole, no ceiling fixing
      }
      if (rig.parts.plate) rig.parts.plate.visible = ceilHW;
      if (rig.parts.collar) rig.parts.collar.visible = ceilHW;
      if (rig.parts.adj) rig.parts.adj.visible = ceilHW;
      rig.parts.base.position.y = y0;

      rig.parts.pole.position.y = y0;
      rig.parts.pole.scale.y = len;
      rig.parts.cap.position.y = y0 + len - 0.001;
      rig.parts.ring.visible = selRing;
      rig.parts.ring.scale.set(getClearance(S).radius, 1, getClearance(S).radius);
    });
  }

  pickTargets() { return this.rigs.map(r => r.group); }
}
