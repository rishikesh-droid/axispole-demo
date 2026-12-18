/* ============================================================
   The room shell: floor, walls, ceiling (flat or pitched) and the 3D
   dimension annotations.

   All wall/ceiling normals point INWARD and materials are
   FrontSide, so whichever wall sits between the camera and the
   room is back-facing and gets culled — a free cut-away view.
   ============================================================ */

import * as THREE from 'three';
import { CEILINGS, WALLS } from './config.js';
import { floorTextures, ceilingTileTexture } from './textures.js';
import { logoTexture } from './logo.js';

/* ---------- ceiling height field ---------- */
/** Height of the mounting surface above the floor at world (x,z), in ft. */
export function ceilingHeightAt(S, x) {
  const c = CEILINGS[S.ceil] || CEILINGS.Flat;
  switch (S.ceil) {
    case 'Vaulted/Slanted': return S.h - c.drop * (0.5 - x / S.w);
    default:                return S.h;
  }
}

/* ---------- geometry helpers ---------- */

/** Height-field grid over the room footprint. `down` flips normals. */
function gridSurface(w, l, nx, nz, fy, down) {
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= nz; j++) {
    const z = -l / 2 + (l * j) / nz;
    for (let i = 0; i <= nx; i++) {
      const x = -w / 2 + (w * i) / nx;
      pos.push(x, fy(x, z), z);
      uv.push(i / nx, j / nz);
    }
  }
  const id = (i, j) => j * (nx + 1) + i;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
      // winding a,b,c yields -Y normals; reversed yields +Y
      if (down) idx.push(a, b, c, a, c, d);
      else idx.push(a, c, b, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Vertical strip standing on the base polyline, top edge following hFn.
 * Walking the room perimeter in the order
 *   (-w,-l) → (+w,-l) → (+w,+l) → (-w,+l) → close
 * makes every quad normal point into the room.
 */
function verticalStrip(basePts, hFn) {
  const pos = [], uv = [], idx = [];
  let run = 0;
  for (let i = 0; i < basePts.length; i++) {
    const [x, z] = basePts[i];
    if (i > 0) {
      const [px, pz] = basePts[i - 1];
      run += Math.hypot(x - px, z - pz);
    }
    const top = hFn(x, z);
    pos.push(x, 0, z, x, top, z);
    uv.push(run, 0, run, top);
  }
  for (let i = 0; i < basePts.length - 1; i++) {
    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
    idx.push(a, c, b, c, d, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function perimeter(w, l, nx, nz) {
  const pts = [];
  const edge = (x0, z0, x1, z1, n, includeLast) => {
    for (let i = 0; i < n + (includeLast ? 1 : 0); i++) {
      const t = i / n;
      pts.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
    }
  };
  edge(-w / 2, -l / 2,  w / 2, -l / 2, nx, false);
  edge( w / 2, -l / 2,  w / 2,  l / 2, nz, false);
  edge( w / 2,  l / 2, -w / 2,  l / 2, nx, false);
  edge(-w / 2,  l / 2, -w / 2, -l / 2, nz, true);
  return pts;
}

/* ---------- dimension labels ---------- */
function labelSprite(text) {
  const pad = 18, fs = 46;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = `800 ${fs}px -apple-system, "Segoe UI", Inter, Arial`;
  const tw = Math.ceil(g.measureText(text).width);
  c.width = tw + pad * 2;
  c.height = fs + pad * 1.4;

  const g2 = c.getContext('2d');
  g2.font = `800 ${fs}px -apple-system, "Segoe UI", Inter, Arial`;
  g2.fillStyle = '#ffffff';
  roundRect(g2, 0, 0, c.width, c.height, 14);
  g2.fill();
  g2.strokeStyle = 'rgba(91,33,201,.35)';
  g2.lineWidth = 3;
  roundRect(g2, 1.5, 1.5, c.width - 3, c.height - 3, 13);
  g2.stroke();
  g2.fillStyle = '#5b21c9';
  g2.textBaseline = 'middle';
  g2.fillText(text, pad, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, depthTest: false, depthWrite: false, transparent: true
  }));
  const hFt = 0.85;
  spr.scale.set((c.width / c.height) * hFt, hFt, 1);
  spr.renderOrder = 30;
  return spr;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Release GPU resources for everything under `obj` (canvas textures,
    geometries, materials) — build() re-runs on every dimension keystroke,
    so anything created there has to be freed. */
function disposeTree(obj) {
  obj.traverse(o => {
    o.geometry?.dispose?.();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach(m => {
      Object.values(m).forEach(v => { if (v && v.isTexture) v.dispose(); });
      m.dispose?.();
    });
  });
}

function dimLine(points) {
  const g = new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(...p)));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({
    color: 0x5b21c9, transparent: true, opacity: 0.9, depthTest: false
  }));
}

/* ============================================================
   Room
   ============================================================ */
export class Room {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;

    this.group = new THREE.Group();
    scene.add(this.group);

    this.floorMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.04 });
    this.wallMat  = new THREE.MeshStandardMaterial({ color: WALLS.Warm.color, roughness: 0.92, metalness: 0.0, side: THREE.FrontSide });
    this.ceilMat  = new THREE.MeshStandardMaterial({ color: 0xf6f5f8, roughness: 0.95, metalness: 0.0, side: THREE.FrontSide });

    this.floor = new THREE.Mesh(new THREE.BufferGeometry(), this.floorMat);
    this.floor.receiveShadow = true;
    this.floor.name = 'floor';

    this.walls = new THREE.Mesh(new THREE.BufferGeometry(), this.wallMat);
    this.walls.receiveShadow = true;

    this.ceiling = new THREE.Mesh(new THREE.BufferGeometry(), this.ceilMat);

    /* painted skirting: gives the wall/floor junction a readable edge */
    this.skirtMat = new THREE.MeshStandardMaterial({ color: 0xf4f2f5, roughness: 0.55, metalness: 0, side: THREE.FrontSide });
    this.skirt = new THREE.Mesh(new THREE.BufferGeometry(), this.skirtMat);
    this.skirt.receiveShadow = true;

    this.dims = new THREE.Group();

    /* --- X-Pole logo decals (floor + back wall) --- */
    this.logoFloor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.35, depthWrite: false, side: THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: -1
    }));
    this.logoFloor.rotation.x = -Math.PI / 2;
    this.logoFloor.position.y = 0.005;       // hair above floor — avoids z-fight
    this.logoFloor.renderOrder = 1;
    this.logoFloor.receiveShadow = false;
    this.logoFloor.visible = false;          // hidden until texture loads

    this.logoWall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.30, depthWrite: false, side: THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: -1
    }));
    this.logoWall.renderOrder = 1;
    this.logoWall.receiveShadow = false;
    this.logoWall.visible = false;

    /* pre-load both white and original (brand dark) textures */
    this._logoAspect = 8742 / 3316.5;       // from SVG viewBox
    this._logoTex = {};
    Promise.all([
      logoTexture('white', 512).then(tex => { this._logoTex.white = tex; }),
      logoTexture('original', 512).then(tex => { this._logoTex.original = tex; })
    ]).then(() => {
      this.updateLogoVariants(this._lastState);
    });

    this.group.add(this.floor, this.walls, this.ceiling, this.skirt, this.dims,
                   this.logoFloor, this.logoWall);
  }

  /** Rebuild everything that depends on room dimensions / type. */
  build(S) {
    const { w, l } = S;
    const hFn = x => ceilingHeightAt(S, x);
    const curvy = S.ceil === 'Vaulted';
    const nx = curvy ? 64 : 24, nz = 24;

    /* floor */
    this.floor.geometry.dispose();
    this.floor.geometry = gridSurface(w, l, 1, 1, () => 0, false);

    const ft = floorTextures(this.renderer, S.floor);
    const rx = w / 5, rz = l / 5;
    ft.map.repeat.set(rx, rz);
    ft.rough.repeat.set(rx, rz);
    this.floorMat.map = ft.map;
    this.floorMat.roughnessMap = ft.rough;
    this.floorMat.roughness = S.floor === 'Studio' ? 0.5 : 0.6;
    this.floorMat.color.set(0xffffff);
    this.floorMat.needsUpdate = true;

    /* walls */
    this.walls.geometry.dispose();
    this.walls.geometry = verticalStrip(perimeter(w, l, nx, nz), hFn);
    this.wallMat.color.set((WALLS[S.wall] || WALLS.Warm).color);

    /* skirting, inset a hair so it sits proud of the wall */
    this.skirt.geometry.dispose();
    this.skirt.geometry = verticalStrip(perimeter(w - 0.07, l - 0.07, 1, 1), () => 0.45);

    /* ceiling */
    this.ceiling.geometry.dispose();
    this.ceiling.geometry = gridSurface(w, l, nx, curvy ? 8 : 1, hFn, true);
    if (S.ceil === 'Drop') {
      const t = ceilingTileTexture();
      t.repeat.set(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(l / 2)));
      this.ceilMat.map = t;
    } else {
      this.ceilMat.map = null;
    }
    this.ceilMat.needsUpdate = true;

    /* --- logo decals: scale + position to current room dims --- */
    const a = this._logoAspect;
    const floorW = w * 0.30;                // 30 % of room width
    const floorH = floorW / a;
    this.logoFloor.scale.set(floorW, floorH, 1);
    this.logoFloor.position.set(0, 0.005, 0);

    const wallW = w * 0.35;                 // 35 % of back wall width
    const wallH = wallW / a;
    this.logoWall.scale.set(wallW, wallH, 1);
    const wallCentre = ceilingHeightAt(S, 0) * 0.6;
    this.logoWall.position.set(0, wallCentre, -l / 2 + 0.01);

    this.buildDims(S);
    this.updateLogoVariants(S);
    this.applyVisibility();
  }

  /**
   * Selects logo texture variant and opacity based on background darkness.
   * Dark floors/walls -> white logo.
   * Light floors/walls -> original (dark/purple brand) logo.
   */
  updateLogoVariants(S) {
    if (!S) return;
    this._lastState = S;
    if (!this._logoTex.white || !this._logoTex.original) return;

    // Floors: 'Studio' is very dark (#2b2c31) -> white logo.
    // 'Oak' (#c39a63) and 'Ash' (#c6c3bd) are light wood -> original logo.
    const isDarkFloor = S.floor === 'Studio';
    const floorTex = isDarkFloor ? this._logoTex.white : this._logoTex.original;
    this.logoFloor.material.map = floorTex;
    this.logoFloor.material.opacity = isDarkFloor ? 0.35 : 0.45;
    this.logoFloor.material.needsUpdate = true;
    this.logoFloor.visible = true;

    // Walls: 'Charcoal' (0x3a3841) is dark -> white logo.
    // 'Warm' (0xe9e3da) and 'Grey' (0xb6b3bb) are light -> original logo.
    const isDarkWall = S.wall === 'Charcoal';
    const wallTex = isDarkWall ? this._logoTex.white : this._logoTex.original;
    this.logoWall.material.map = wallTex;
    this.logoWall.material.opacity = isDarkWall ? 0.35 : 0.45;
    this.logoWall.material.needsUpdate = true;
    this.logoWall.visible = true;
  }

  buildDims(S) {
    const { w, l, h } = S;
    disposeTree(this.dims);
    this.dims.clear();
    const o = 0.6, t = 0.22;   // offset from wall, tick size

    /* width, along the front edge */
    const zW = l / 2 + o;
    this.dims.add(dimLine([
      [-w / 2, 0.02, zW], [w / 2, 0.02, zW],
      [-w / 2, 0.02, zW - t], [-w / 2, 0.02, zW + t],
      [w / 2, 0.02, zW - t], [w / 2, 0.02, zW + t]
    ]));
    const lw = labelSprite(`${w} ft`);
    lw.position.set(0, 0.5, zW);
    this.dims.add(lw);

    /* length, along the right edge */
    const xL = w / 2 + o;
    this.dims.add(dimLine([
      [xL, 0.02, -l / 2], [xL, 0.02, l / 2],
      [xL - t, 0.02, -l / 2], [xL + t, 0.02, -l / 2],
      [xL - t, 0.02, l / 2], [xL + t, 0.02, l / 2]
    ]));
    const ll = labelSprite(`${l} ft`);
    ll.position.set(xL, 0.5, 0);
    this.dims.add(ll);

    /* ceiling height, at the front-left corner */
    const xH = -w / 2 - o * 0.5, zH = l / 2 + o * 0.5;
    const top = ceilingHeightAt(S, -w / 2);
    this.dims.add(dimLine([
      [xH, 0, zH], [xH, top, zH],
      [xH - t, 0, zH], [xH + t, 0, zH],
      [xH - t, top, zH], [xH + t, top, zH]
    ]));
    /* Ceiling height can now be any precise value (ft+in / mm entry), so show
       it as feet+inches rather than the raw float. */
    const totIn = Math.round(h * 12);
    const lh = labelSprite(`${Math.floor(totIn / 12)}'${totIn % 12}"`);
    lh.position.set(xH, top * 0.5, zH);
    this.dims.add(lh);

  }

  /** Ceiling type can change what the vaulted geometry needs; nothing
      else is optional any more. */
  applyVisibility() {
    this.floor.visible = true;
    this.walls.visible = true;
    this.skirt.visible = true;
    this.ceiling.visible = true;
    this.dims.visible = true;
  }
}
