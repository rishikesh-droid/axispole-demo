/* ============================================================
   Bottom-up assembly animation for the single-pole view.

   The parts GLB (assets/model/xpert-pro-stainless.glb, compressed from
   assets/pole/stainless-steel-finish/X-Pert pro.glb) is the real
   X-Pert Pro Stainless Steel body with authentic materials and hardware.
   When the build is ONE pole and the customer picks a finish, we play a
   short "installation" animation — parts seat into place from the floor
   up (base → tube sections → ceiling mount) — then hand back to the
   lightweight procedural pole.

   The model is flattened (every mesh re-parented to one group so no nested
   scale fights the animation) and normalised to a unit-tall pole standing on
   y = 0; the group is then scaled to the pole's real height at play time.
   ============================================================ */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '../vendor/libs/meshopt_decoder.module.js';
import { STAGE } from './config.js?v=20261029_1820';

const DURATION = 6.0;      // seconds — slow enough to read as a step-by-step install
const SEG = 0.34;          // fraction of the timeline one part takes to seat
const ENTRY = 0.16;        // how far above its seat a part starts (fraction of pole height)
const SCREW_TURNS = 5;     // full turns a bolt/screw spins as it drives in
const isScrew = n => /bolt|screw|torx|nut/i.test(n || '');
const easeOut = t => 1 - Math.pow(1 - t, 3);

/** Mapping of finish keys to their compressed authentic 3D models in assets/model */
export const FINISH_MODELS = {
  chrome: 'assets/model/xpert-pro-chrome.glb',
  stainless: 'assets/model/xpert-pro-stainless.glb',
  brass: 'assets/model/xpert-pro-brass.glb',
  powder: 'assets/model/xpert-pro-powder-black.glb',
  powder_black: 'assets/model/xpert-pro-powder-black.glb',
  powder_white: 'assets/model/xpert-pro-powder-white.glb',
  silicone: 'assets/model/xpert-pro-silicone.glb'
};

const FALLBACK_MODEL = 'assets/model/xpert-pro-stainless.glb';

export class Assembly {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

    this.models = new Map();     // finishKey -> { model, parts, hLocal }
    this.loading = new Map();    // finishKey -> Promise
    this.activeFinish = null;

    this.model = null;
    this.poleHolder = new THREE.Group();  // scales/lifts the pole; the group stays in world feet
    this.group.add(this.poleHolder);

    this.parts = [];         // { mesh, y0, normY }  y0 = seated local Y, normY = 0(base)..1(top)
    this.hLocal = 1;
    this.playing = false;
    this.t = 0;
    this.onDone = null;
    this.stageMat = new THREE.MeshStandardMaterial({ color: 0x2b2c31, metalness: 0.15, roughness: 0.7 });

    /* gap-fill podium (flares at the floor) and spacer (flares at the ceiling),
       matching the procedural pole's stage */
    const stageGeo = new THREE.CylinderGeometry(STAGE.radius, STAGE.radius * 1.06, STAGE.height, 48).translate(0, STAGE.height / 2, 0);
    const spacerGeo = new THREE.CylinderGeometry(STAGE.radius * 1.06, STAGE.radius, STAGE.height, 48).translate(0, STAGE.height / 2, 0);
    this.stage = new THREE.Mesh(stageGeo, this.stageMat);
    this.spacer = new THREE.Mesh(spacerGeo, this.stageMat);
    this.stage.castShadow = this.spacer.castShadow = true;
    this.stage.visible = this.spacer.visible = false;
    this.group.add(this.stage, this.spacer);
  }

  ready(finish) {
    if (finish) {
      const key = FINISH_MODELS[finish] ? finish : 'chrome';
      return this.models.has(key);
    }
    return !!this.model;
  }

  /** Clone an authentic 3D model instance for a finish (shared by multi-pole view). */
  cloneModel(finishKey) {
    const key = FINISH_MODELS[finishKey] ? finishKey : 'chrome';
    const entry = this.models.get(key);
    if (!entry || !entry.model) return null;

    // Guarantee all parts of the source model are fully seated/assembled before cloning
    if (entry.parts && entry.parts.length) {
      entry.parts.forEach(p => {
        p.mesh.position.y = p.y0;
        p.mesh.rotation.y = p.rot0;
        if (p.mesh.material) {
          p.mesh.material.opacity = 1;
        }
      });
    }

    const cloned = entry.model.clone(true);
    cloned.traverse(obj => {
      if (obj.isMesh) {
        obj.material = obj.material.clone();
        obj.material.opacity = 1;
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    return {
      model: cloned,
      finishKey: key
    };
  }

  /** Install progress 0..1 (for a camera to follow the active zone). */
  get progress() { return Math.min(1, this.t / DURATION); }

  load(target = 'chrome') {
    let key = 'chrome';
    let url = FALLBACK_MODEL;

    if (target && FINISH_MODELS[target]) {
      key = target;
      url = FINISH_MODELS[key];
    } else if (typeof target === 'string' && (target.includes('/') || target.endsWith('.glb'))) {
      url = target;
      key = Object.keys(FINISH_MODELS).find(k => FINISH_MODELS[k] === target) || 'stainless';
    } else if (typeof target === 'string') {
      key = FINISH_MODELS[target] ? target : 'chrome';
      url = FINISH_MODELS[key] || FALLBACK_MODEL;
    }

    if (this.models.has(key)) return Promise.resolve(this.models.get(key));
    if (this.loading.has(key)) return this.loading.get(key);

    const p = new Promise((resolve, reject) => {
      this.loader.load(url, gltf => {
        try {
          const built = this._build(gltf.scene, key);
          this.models.set(key, built);
          if (key === 'powder_black' && !this.models.has('powder')) this.models.set('powder', built);
          if (key === 'powder' && !this.models.has('powder_black')) this.models.set('powder_black', built);

          if (!this.model) {
            this._select(key);
          }
          resolve(built);
        } catch (e) {
          reject(e);
        }
      }, undefined, err => {
        if (url !== FALLBACK_MODEL) {
          console.warn(`Failed to load ${url}, falling back to ${FALLBACK_MODEL}:`, err);
          this.loader.load(FALLBACK_MODEL, gltf => {
            try {
              const built = this._build(gltf.scene, 'stainless');
              this.models.set(key, built);
              if (!this.model) this._select(key);
              resolve(built);
            } catch (e) {
              reject(e);
            }
          }, undefined, reject);
        } else {
          reject(err);
        }
      });
    }).finally(() => {
      this.loading.delete(key);
    });

    this.loading.set(key, p);
    return p;
  }

  _select(finishKey) {
    const key = FINISH_MODELS[finishKey] ? finishKey : (this.models.has(finishKey) ? finishKey : 'chrome');
    let entry = this.models.get(key);
    let isAuthentic = true;
    if (!entry) {
      entry = this.models.size > 0 ? this.models.values().next().value : null;
      isAuthentic = false;
    }
    if (!entry) return false;

    if (this.model && this.model !== entry.model && this.model.parent === this.poleHolder) {
      this.poleHolder.remove(this.model);
    }
    this.model = entry.model;
    this.parts = entry.parts;
    this.hLocal = entry.hLocal;
    if (this.model.parent !== this.poleHolder) {
      this.poleHolder.add(this.model);
    }
    this.activeFinish = isAuthentic ? key : (entry.finishKey || null);
    if (this.playing) {
      this._apply(Math.min(1, this.t / DURATION));
    } else {
      this._apply(1);
    }
    return true;
  }

  _build(scene, finishKey) {
    const model = new THREE.Group();
    /* flatten: re-parent every mesh to `model`, baking world transforms so a
       part's local position is independent of any original nesting/scale */
    const allMeshes = [];
    scene.updateWorldMatrix(true, true);
    scene.traverse(o => { if (o.isMesh) allMeshes.push(o); });
    allMeshes.forEach(mesh => {
      model.attach(mesh);                         // preserves world transform
      mesh.castShadow = true;
      mesh.material = mesh.material.clone();       // own instance: tint + fade freely
      mesh.material.transparent = true;
      mesh.material.envMapIntensity = (finishKey === 'chrome' || finishKey === 'brass' || finishKey === 'stainless') ? 1.4 : 0.8;
    });
    model.updateMatrixWorld(true);

    /* Some primitives survive as degenerate/NaN-bounded meshes; a single one
       poisons any whole-group measurement, so keep only finite-bounded parts
       and hide the rest. */
    const box = new THREE.Box3();
    const parts = [];
    const finite = b => Number.isFinite(b.min.y) && Number.isFinite(b.max.y) &&
                        Number.isFinite(b.min.x) && Number.isFinite(b.min.z) && !b.isEmpty();
    allMeshes.forEach(mesh => {
      box.setFromObject(mesh);
      if (!finite(box)) { mesh.visible = false; return; }
      parts.push({ mesh, cy: (box.min.y + box.max.y) / 2,
        minY: box.min.y, maxY: box.max.y,
        cx: (box.min.x + box.max.x) / 2, cz: (box.min.z + box.max.z) / 2 });
    });

    /* robust floor: ignore a single low outlier (the floor-mount screw) */
    const mins = parts.map(p => p.minY).sort((a, b) => a - b);
    const floorY = (mins[1] !== undefined && mins[1] - mins[0] > 0.2) ? mins[1] : mins[0];

    /* Ceiling-mount fixing screws are designed to drive into the ceiling rafters/studs.
       We identify the top plate mesh and ensure screws above the plate don't float in air. */
    const plateMesh = parts.find(p => /top[_ ]?plate|ball[_ ]?mount/i.test(p.mesh.name));
    const maxPlateY = plateMesh ? plateMesh.maxY : Math.max(...parts.map(p => p.maxY));
    
    // Hide screws that stick out above the top ceiling plate
    parts.forEach(p => {
      if (isScrew(p.mesh.name) && p.cy > maxPlateY - 0.05) {
        p.mesh.visible = false;
      }
    });

    const visibleParts = parts.filter(p => p.mesh.visible);
    const topY = Math.max(...visibleParts.map(p => p.maxY));

    /* centre X/Z using the tallest part (the main pole tube) rather than the
       median of all parts, so asymmetrical pieces like screws don't pull the
       visual model off its true axis */
    const tallest = parts.reduce((a, b) => (a.maxY - a.minY > b.maxY - b.minY) ? a : b);
    const cx = tallest.cx, cz = tallest.cz;

    const hLocal = Math.max(0.001, topY - floorY);
    /* normalise: unit-tall pole, base on y=0, centred (scale first, then offset) */
    model.scale.setScalar(1 / hLocal);
    model.position.set(-cx / hLocal, -floorY / hLocal, -cz / hLocal);

    const builtParts = visibleParts.map(p => {
      const m = p.mesh.material;
      return {
        mesh: p.mesh,
        y0: p.mesh.position.y,
        rot0: p.mesh.rotation.y,
        screw: isScrew(p.mesh.name),
        normY: THREE.MathUtils.clamp((p.cy - floorY) / hLocal, 0, 1),
        /* keep original material settings */
        orig: { map: m.map, color: m.color.clone(), metalness: m.metalness,
                roughness: m.roughness, env: m.envMapIntensity }
      };
    });

    return { model, parts: builtParts, hLocal, finishKey };
  }

  /**
   * Place the pole at (x,z) scaled to its real height. Whatever ceiling the
   * pole doesn't fill is drawn as a stage it stands on (gapFill 'stage') or a
   * spacer above it (gapFill 'top'), so it still reads floor-to-ceiling.
   */
  reposition({ x, z, heightFt, ceil, gapFill }) {
    this.group.position.set(x, 0, z);
    this.group.scale.setScalar(1);                 // world feet; the holder scales the pole
    const gap = Math.max(0, (ceil || heightFt) - heightFt);
    const atTop = gapFill === 'top';
    const y0 = atTop ? 0 : gap;
    this.poleHolder.scale.setScalar(heightFt);
    this.poleHolder.position.y = y0;

    const show = gap > 0.02, grow = gap / STAGE.height;
    this.stage.visible = show && !atTop;
    this.spacer.visible = show && atTop;
    if (show && !atTop) this.stage.scale.set(1, grow, 1);          // 0 .. gap
    if (show && atTop) { this.spacer.position.y = heightFt; this.spacer.scale.set(1, grow, 1); }  // top .. ceil
  }

  /**
   * Surface the parts for a finish. When the model matches the active finish,
   * we preserve its genuine authored materials and PBR textures.
   * If standing in before the model arrives, we procedurally tint materials.
   */
  _surface(finish, map) {
    if (this.activeFinish === finish) {
      // The authentic finish model from assets/model is in use; preserve its genuine PBR textures and colors
      this.parts.forEach(p => {
        const m = p.mesh.material;
        m.envMapIntensity = (finish === 'chrome' || finish === 'brass' || finish === 'stainless') ? 1.4 : 0.8;
        m.needsUpdate = true;
      });
      return;
    }

    // Fallback path: procedurally tint materials on the generic model
    const isStainless = finish === 'stainless';
    this.parts.forEach(p => {
      const m = p.mesh.material, o = p.orig;
      if (isStainless) {
        if (m.map !== o.map) m.map = o.map;
        m.color.copy(o.color);
        m.metalness = 0.98;
        m.roughness = 0.14;
        m.envMapIntensity = 1.4;
      } else {
        if (map && m.map !== map) m.map = map;
        if (finish === 'powder_white') {
          m.color.setRGB(0.96, 0.96, 0.97);
          m.metalness = 0.05;
          m.roughness = 0.55;
          m.envMapIntensity = 0.8;
        } else if (finish === 'powder_black' || finish === 'powder') {
          m.color.setRGB(0.12, 0.12, 0.13);
          m.metalness = 0.05;
          m.roughness = 0.62;
          m.envMapIntensity = 0.8;
        } else if (finish === 'silicone') {
          m.color.setRGB(0.08, 0.08, 0.09);
          m.metalness = 0.0;
          m.roughness = 0.92;
          m.envMapIntensity = 0.5;
        } else if (finish === 'brass') {
          m.color.setRGB(0.90, 0.70, 0.24);
          m.metalness = 0.95;
          m.roughness = 0.14;
          m.envMapIntensity = 1.4;
        } else {
          // chrome
          m.color.setRGB(0.198933, 0.198933, 0.198933);
          m.metalness = 1.0;
          m.roughness = 0.0;
          m.envMapIntensity = 1.4;
        }
      }
      m.needsUpdate = true;
    });
  }

  /** Show the pole fully assembled, no animation (the resting single-pole view). */
  place(opts) {
    if (opts.finish) {
      this._select(opts.finish);
    }
    if (!this.model) return false;
    this.reposition(opts);
    this._surface(opts.finish, opts.map);
    this.playing = false;
    this.group.visible = true;
    this._apply(1);
    return true;
  }

  /** Play the bottom-up install animation, then hold the assembled pole. */
  play(opts) {
    if (opts.finish) {
      this._select(opts.finish);
    }
    if (!this.model) return false;
    this.reposition(opts);
    this._surface(opts.finish, opts.map);
    this.t = 0;
    this.playing = true;
    this.group.visible = true;
    this._apply(0);
    return true;
  }

  hide() {
    this.playing = false;
    this.group.visible = false;
    // Guarantee all loaded models are restored to their fully seated resting state
    for (const entry of this.models.values()) {
      if (entry && entry.parts) {
        entry.parts.forEach(p => {
          p.mesh.position.y = p.y0;
          p.mesh.rotation.y = p.rot0;
          if (p.mesh.material) p.mesh.material.opacity = 1;
        });
      }
    }
  }
  stop() { this.hide(); }

  /** Advance by dt seconds; call every frame. Ends assembled (stays visible). */
  update(dt) {
    if (!this.playing) return;
    this.t += dt;
    this._apply(Math.min(1, this.t / DURATION));
    if (this.t >= DURATION) { this.playing = false; this._apply(1); }
  }

  /**
   * Seat every part for global timeline position g (0..1). Parts install
   * bottom-up: a low part (normY~0) seats first, the ceiling mount last. Each
   * drops into its seat from just above; bolts/screws spin as they drive in.
   */
  _apply(g) {
    this.parts.forEach(p => {
      const start = p.normY * (1 - SEG);
      const local = THREE.MathUtils.clamp((g - start) / SEG, 0, 1);
      const e = easeOut(local);
      /* ENTRY is a fraction of pole height (unit space); convert to the
         flattened model's local units via hLocal */
      p.mesh.position.y = p.y0 + ENTRY * this.hLocal * (1 - e);
      p.mesh.material.opacity = Math.min(1, local * 4);   // quick fade-in; motion carries it
      p.mesh.rotation.y = p.screw ? p.rot0 + SCREW_TURNS * Math.PI * 2 * (1 - e) : p.rot0;
    });
  }
}
