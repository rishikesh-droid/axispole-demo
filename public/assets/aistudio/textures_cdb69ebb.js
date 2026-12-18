/* ============================================================
   Procedural canvas textures + IBL environment.
   Everything is generated at runtime so the prototype stays
   self-contained (no image assets, no network).
   ============================================================ */

import * as THREE from 'three';
import { FLOORS } from './config.js';

/* deterministic RNG so a texture looks the same every reload */
const mulberry = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const cvs = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};

/* ---------- wood / vinyl plank floor ---------- */
const floorCache = new Map();

export function floorTextures(renderer, name) {
  if (floorCache.has(name)) return floorCache.get(name);

  const spec = FLOORS[name] || FLOORS.Oak;
  /* one texture tile = 5 ft x 5 ft of floor (see repeat in room.js) */
  const W = 1024, H = 1024;
  const c = cvs(W, H), g = c.getContext('2d');
  const rows = 12, plankH = H / rows;          // ~5 in planks
  const plankW = W / 1.5;                      // ~40 in courses
  const rnd = mulberry(name.length * 7919);

  g.fillStyle = spec.base;
  g.fillRect(0, 0, W, H);

  for (let r = 0; r < rows; r++) {
    /* stagger courses like a real floor, wrapping so tiles still line up */
    const offset = ((r * 0.37) % 1) * plankW;
    for (let p = -1; p <= Math.ceil(W / plankW); p++) {
      const x = offset + p * plankW;
      const y = r * plankH;
      const tone = 0.93 + rnd() * 0.11;        // gentle, not blocky

      g.save();
      g.beginPath();
      g.rect(x, y, plankW - 1.5, plankH - 1.5);
      g.clip();
      g.fillStyle = shade(spec.base, tone);
      g.fillRect(x - 2, y - 2, plankW + 4, plankH + 4);

      /* grain: long low-contrast strokes along the plank */
      g.strokeStyle = spec.dark;
      g.lineWidth = 1;
      const grains = 22;
      for (let i = 0; i < grains; i++) {
        g.globalAlpha = 0.04 + rnd() * 0.06;
        const gy = y + ((i + 0.5) / grains) * plankH;
        const amp = 0.6 + rnd() * 1.8;
        const ph = rnd() * 6.28;
        g.beginPath();
        g.moveTo(x, gy);
        for (let sx = 0; sx <= plankW; sx += 18) {
          g.lineTo(x + sx, gy + Math.sin(sx * 0.008 + ph) * amp);
        }
        g.stroke();
      }
      g.globalAlpha = 1;
      g.restore();

      /* seams: dark groove + light highlight on the far edge */
      g.strokeStyle = 'rgba(0,0,0,.18)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(x, y + plankH - 0.75); g.lineTo(x + plankW, y + plankH - 0.75);
      g.moveTo(x + plankW - 0.75, y); g.lineTo(x + plankW - 0.75, y + plankH);
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.16)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y + 0.5); g.lineTo(x + plankW, y + 0.5);
      g.stroke();
    }
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = renderer.capabilities.getMaxAnisotropy();

  /* roughness map: seams read slightly glossier, grain slightly rougher */
  const rc = cvs(512, 512), rg = rc.getContext('2d');
  rg.fillStyle = name === 'Studio' ? '#6a6a6a' : '#8c8c8c';
  rg.fillRect(0, 0, 512, 512);
  rg.globalAlpha = 0.22;
  const rr = mulberry(1337);
  for (let i = 0; i < 900; i++) {
    rg.fillStyle = rr() > 0.5 ? '#ffffff' : '#4a4a4a';
    rg.fillRect(rr() * 512, rr() * 512, 26, 2);
  }
  const rough = new THREE.CanvasTexture(rc);
  rough.wrapS = rough.wrapT = THREE.RepeatWrapping;

  const out = { map, rough };
  floorCache.set(name, out);
  return out;
}

const shade = (hex, mul) => {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) * mul) | 0;
  const g = Math.min(255, ((n >> 8) & 255) * mul) | 0;
  const b = Math.min(255, (n & 255) * mul) | 0;
  return `rgb(${r},${g},${b})`;
};

/* ---------- suspended-tile ceiling ---------- */
let tileTex = null;
export function ceilingTileTexture() {
  if (tileTex) return tileTex;
  const c = cvs(512, 512), g = c.getContext('2d');
  g.fillStyle = '#f2f1ee'; g.fillRect(0, 0, 512, 512);
  g.globalAlpha = 0.5;
  for (let i = 0; i < 4000; i++) {
    g.fillStyle = i % 2 ? '#dedcd7' : '#ffffff';
    g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }
  g.globalAlpha = 1;
  g.strokeStyle = '#c7c5c0'; g.lineWidth = 8;
  g.strokeRect(0, 0, 512, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  tileTex = t;
  return t;
}

/* ---------- knurled band for adjustment collars ---------- */
let knurlTex = null;
export function knurlTexture() {
  if (knurlTex) return knurlTex;
  const c = cvs(256, 64), g = c.getContext('2d');
  g.fillStyle = '#909090'; g.fillRect(0, 0, 256, 64);
  g.strokeStyle = '#3f3f3f'; g.lineWidth = 2;
  for (let x = -64; x < 320; x += 7) {
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 32, 64); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  knurlTex = t;
  return t;
}

/* ---------- IBL: procedural equirectangular studio environment ---------- */
export function buildEnvironment(renderer) {
  const W = 1024, H = 512;
  const c = cvs(W, H), g = c.getContext('2d');

  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.00, '#ffffff');
  grad.addColorStop(0.34, '#e7e6ec');
  grad.addColorStop(0.50, '#bdbac6');
  grad.addColorStop(0.52, '#9e9ba6');
  grad.addColorStop(1.00, '#6d6a76');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);

  // soft "window" light sources — these are what chrome actually reflects
  g.filter = 'blur(26px)';
  g.fillStyle = 'rgba(255,255,255,.95)';
  g.fillRect(W * 0.06, H * 0.16, W * 0.20, H * 0.26);
  g.fillRect(W * 0.58, H * 0.20, W * 0.14, H * 0.22);
  g.fillStyle = 'rgba(255,246,230,.75)';
  g.fillRect(W * 0.34, H * 0.08, W * 0.10, H * 0.14);
  g.filter = 'none';

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(tex).texture;
  pmrem.dispose();
  tex.dispose();
  return env;
}
