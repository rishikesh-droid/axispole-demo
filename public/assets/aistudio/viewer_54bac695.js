/* ============================================================
   WebGL viewer: renderer, IBL, lighting presets, orbit camera,
   view presets and raycast pole dragging on the floor plane.
   ============================================================ */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LIGHTING } from './config.js?v=20261029_1820';
import { buildEnvironment } from './textures.js';
import { Room, ceilingHeightAt } from './room.js';
import { Poles } from './poles.js?v=20261029_1820';
import { S, commit, clamp, allPoles, poleClearAt, getClearance } from './state.js';
import { loadLogoImage } from './logo.js';

const UP = new THREE.Vector3(0, 1, 0);
const TMP2 = new THREE.Vector2();

/* Phones pay for every pixel and every shadow texel, and they are exactly
   where this gets shown to customers, so trim both there. */
export const isSmallScreen = () =>
  window.matchMedia('(max-width: 760px)').matches;

export class Viewer {
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;

    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true
    });
    this.small = isSmallScreen();
    this.renderer.setPixelRatio(Math.min(this.small ? 1.5 : 2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(LIGHTING.Bright.bg);
    this.scene.environment = buildEnvironment(this.renderer);

    this.camera = new THREE.PerspectiveCamera(44, 1, 0.1, 1000);
    this.camera.position.set(11, 6.4, 17);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 500;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.autoRotateSpeed = 0.9;
    this.controls.target.set(0, 4.2, 0);

    this.buildLights();

    this.room = new Room(this.renderer, this.scene);
    this.poles = new Poles(this.scene);
    this.frameHooks = [];

    this.ray = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.floorPlane = new THREE.Plane(UP.clone(), 0);
    this.dragNdc = new THREE.Vector2();
    this.dragIndex = null;
    this.hoverIndex = null;
    this.bindPointer();

    this.resize();
    window.addEventListener('resize', () => this.resize());
    if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(host);

    /* Pre-load the logo image for snapshot watermarking */
    this._snapshotLogo = null;
    loadLogoImage().then(img => { this._snapshotLogo = img; }).catch(() => {});
  }

  /* ---------------- lighting ---------------- */
  buildLights() {
    this.amb = new THREE.HemisphereLight(0xffffff, 0xbdb7c4, 0.55);
    this.scene.add(this.amb);

    /* cheap indirect bounce: lights the ceiling underside and wall feet,
       which a single overhead key can never reach in a closed room */
    this.bounce = new THREE.DirectionalLight(0xfff4e8, 0.5);
    this.bounce.position.set(0, -6, 2);
    this.scene.add(this.bounce, this.bounce.target);

    this.key = new THREE.DirectionalLight(0xfff6ea, 2.4);
    this.key.position.set(-9, 16, 12);
    this.key.castShadow = true;
    const sm = this.small ? 1024 : 2048;
    this.key.shadow.mapSize.set(sm, sm);
    this.key.shadow.bias = -0.0006;
    this.key.shadow.normalBias = 0.03;
    this.scene.add(this.key, this.key.target);

    this.fill = new THREE.DirectionalLight(0xdfe6ff, 0.55);
    this.fill.position.set(10, 9, -8);
    this.scene.add(this.fill);

    /* club accents, only used by the Dark preset */
    this.accents = [0x7c3aed, 0xff2f7b].map((c, i) => {
      const s = new THREE.SpotLight(c, 0, 40, 0.55, 0.6, 1.4);
      s.position.set(i ? 7 : -7, 9, i ? -6 : 6);
      this.scene.add(s, s.target);
      return s;
    });

    this.ceilLights = [0, 1].map(i => {
      const p = new THREE.PointLight(0xfff1dc, 0, 30, 2);
      this.scene.add(p);
      return p;
    });
  }

  applyLighting(st) {
    const L = LIGHTING[st.light] || LIGHTING.Bright;
    this.renderer.toneMappingExposure = L.exposure;
    this.scene.environmentIntensity = L.env;
    this.scene.background.set(L.bg);
    this.amb.intensity = L.amb;
    this.key.intensity = L.key;
    this.fill.intensity = L.fill;
    this.bounce.intensity = L.bounce;
    this.accents.forEach(s => (s.intensity = L.accent * 60));
    this.ceilLights.forEach(p => (p.intensity = st.light === 'Dark' ? 6 : 0));
  }

  /** Keep shadow frustum and light rigs matched to the room size. */
  fitLights(st) {
    const r = Math.max(st.w, st.l) * 0.8 + 4;
    const s = this.key.shadow.camera;
    s.left = -r; s.right = r; s.top = r; s.bottom = -r;
    s.near = 0.5; s.far = r * 4;
    s.updateProjectionMatrix();
    this.key.position.set(-st.w * 0.45, st.h + 9, st.l * 0.30 + 3);
    this.key.target.position.set(0, 0, 0);
    this.bounce.position.set(0, -st.h * 0.6, st.l * 0.2);
    this.bounce.target.position.set(0, st.h, 0);

    const cy = ceilingHeightAt(st, 0) - 0.6;
    this.ceilLights[0].position.set(-st.w * 0.22, cy, -st.l * 0.22);
    this.ceilLights[1].position.set(st.w * 0.22, cy, st.l * 0.22);

    this.accents.forEach((a, i) => {
      a.position.set(i ? st.w * 0.42 : -st.w * 0.42, st.h - 0.5, i ? -st.l * 0.3 : st.l * 0.3);
      a.target.position.set(0, st.h * 0.4, 0);
      a.distance = Math.max(st.w, st.l) * 3;
    });
  }

  /* ---------------- interaction ---------------- */
  bindPointer() {
    const c = this.canvas;

    const setPointer = e => {
      const r = c.getBoundingClientRect();
      this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1,
                       -((e.clientY - r.top) / r.height) * 2 + 1);
    };

    c.addEventListener('pointerdown', e => {
      setPointer(e);
      const hit = this.pick();
      if (!hit) return;

      /* Remember, in screen space, how far the grab point sits from the
         pole's base. During the drag we re-aim the ray at the base instead
         of the grab point, so the ray always meets the floor at a
         well-conditioned angle — grabbing a pole at eye level would
         otherwise send it to infinity, since a ray from an eye-level
         camera is nearly parallel to any plane at that height. */
      const entry = allPoles(S)[hit.index];
      if (!entry) return;
      const p = entry.p;
      const base = new THREE.Vector3((p.u - 0.5) * S.w, 0, (0.5 - p.v) * S.l);
      base.project(this.camera);
      this.dragNdc.set(base.x - this.pointer.x, base.y - this.pointer.y);

      this.dragIndex = hit.index;
      S.selected = hit.index;
      S.selectedItem = entry.ii;      // selecting a pole selects its line item
      this.controls.enabled = false;
      c.setPointerCapture?.(e.pointerId);
      c.style.cursor = 'grabbing';
      commit('select');
    });

    c.addEventListener('pointermove', e => {
      setPointer(e);
      if (this.dragIndex !== null) {
        const hit = this.floorPointAt(this.pointer.x + this.dragNdc.x,
                                      this.pointer.y + this.dragNdc.y);
        const entry = allPoles(S)[this.dragIndex];
        if (hit && entry) {
          /* keep the required clearance: 5 ft off every wall, and never
             within 5 ft of another pole (the move just sticks until the
             pointer reaches a legal spot) */
          const m = getClearance(S).wall;
          const x = clamp(hit.x, -S.w / 2 + m, S.w / 2 - m);
          const z = clamp(hit.z, -S.l / 2 + m, S.l / 2 - m);
          if (poleClearAt(S, x, z, entry.p)) {
            /* a dragged pole is "manual" — kept exactly here when others re-pack */
            entry.item.poles[entry.pi] = { u: x / S.w + 0.5, v: 0.5 - z / S.l, manual: true };
            this.poles.layout(S);
            commit('poles');
          }
        }
        return;
      }
      const h = this.pick();
      const idx = h ? h.index : null;
      if (idx !== this.hoverIndex) {
        this.hoverIndex = idx;
        c.style.cursor = idx === null ? '' : 'grab';
      }
    });

    const end = () => {
      if (this.dragIndex === null) return;
      this.dragIndex = null;
      this.controls.enabled = true;
      this.canvas.style.cursor = '';
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  /** Topmost pole under the pointer: { index, point } or null. */
  pick() {
    this.ray.setFromCamera(this.pointer, this.camera);
    const hits = this.ray.intersectObjects(this.poles.pickTargets(), true);
    for (const h of hits) {
      let o = h.object;
      while (o) {
        if (o.userData.poleIndex !== undefined) return { index: o.userData.poleIndex, point: h.point };
        o = o.parent;
      }
    }
    return null;
  }

  /** Where the ray through NDC (x, y) meets the floor plane. */
  floorPointAt(x, y) {
    this.ray.setFromCamera(TMP2.set(x, y), this.camera);
    const out = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.floorPlane, out) ? out : null;
  }

  /* ---------------- view presets ---------------- */

  view(kind, st = S) {
    const span = Math.max(st.w, st.l);
    const t = this.controls.target;
    switch (kind) {
      case 'top':
        this.camera.position.set(0.001, span * 1.55 + st.h, 0.001);
        t.set(0, 0, 0);
        break;
      case 'front':
        this.camera.position.set(0, st.h * 0.55, st.l / 2 + span * 0.95);
        t.set(0, st.h * 0.45, 0);
        break;
      case 'eye':
        this.camera.position.set(st.w * 0.24, 5.4, st.l / 2 - 1.2);
        t.set(-st.w * 0.1, 4.4, -st.l * 0.35);
        break;
      default: /* 3/4 hero shot — eye-ish height so the ceiling doesn't dominate */
        this.camera.position.set(st.w * 0.66 + 3.4, Math.min(st.h * 0.55, 6.2), st.l * 0.60 + 6.5);
        t.set(0, st.h * 0.34, 0);
    }
    this.frameForAspect();
    this.controls.update();
  }

  /**
   * Every preset is framed for a wide viewport. A phone in portrait is
   * much narrower than it is tall, so the horizontal field of view shrinks
   * and the room gets cropped at the sides — pull back to compensate.
   */
  frameForAspect() {
    const a = this.camera.aspect || 1;
    if (a >= 1.5) return;
    const t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    off.multiplyScalar(Math.min(2.1, 1.5 / Math.max(a, 0.45)));
    this.camera.position.copy(t).add(off);
  }

  zoom(dir) {
    const t = this.controls.target;
    const v = this.camera.position.clone().sub(t);
    v.multiplyScalar(dir > 0 ? 0.86 : 1.16);
    const d = clamp(v.length(), this.controls.minDistance, this.controls.maxDistance);
    this.camera.position.copy(t).add(v.setLength(d));
    this.controls.update();
  }

  snapshot() {
    this.render();
    /* Composite the logo watermark onto an offscreen canvas so the
       downloaded PNG always carries X-Pole branding without cluttering
       the live 3D view.  Falls back to a raw dump if the logo SVG
       hasn't loaded yet (unlikely — it's tiny). */
    const logo = this._snapshotLogo;
    if (!logo) return this.canvas.toDataURL('image/png');

    const cw = this.canvas.width, ch = this.canvas.height;
    const off = document.createElement('canvas');
    off.width = cw; off.height = ch;
    const g = off.getContext('2d');
    g.drawImage(this.canvas, 0, 0);

    const logoW = cw * 0.15;                               // 15 % of image width
    const logoH = logoW / (logo.naturalWidth / logo.naturalHeight);
    const pad = cw * 0.025;                                // small margin
    g.globalAlpha = 0.30;
    g.drawImage(logo, cw - logoW - pad, ch - logoH - pad, logoW, logoH);
    g.globalAlpha = 1;
    return off.toDataURL('image/png');
  }

  /* ---------------- loop ---------------- */
  resize() {
    const w = this.host.clientWidth || 800;
    const h = this.host.clientHeight || 500;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * One loop for both modes. `renderer.setAnimationLoop` drives off
   * requestAnimationFrame normally and off the XRSession's frame loop once
   * a session is active — so AR only has to supply `onFrame`, never take
   * over the loop (two competing loops was the bug this avoids).
   */
  start() {
    let last = performance.now();
    this.renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);   // clamp so a stall never jumps the animation
      last = now;
      this.controls.update();
      this.frameHooks.forEach(fn => fn(dt));
      this.render();
    });
  }

  /** Register a per-frame callback (dt in seconds) — used by the assembly animation. */
  onFrame(fn) { this.frameHooks.push(fn); }
}
