/* ============================================================
   X-Pole logo loader + texture factory.
   Loads the SVG once, rasterises it to a canvas at the requested
   width, and hands back either an HTMLImageElement (for 2D canvas
   compositing) or a Three.js Texture (for 3D scene decals).

   Usage:
     import { loadLogoImage, logoTexture } from './logo.js';
     const img = await loadLogoImage();          // HTMLImageElement
     const tex = await logoTexture(renderer);    // THREE.Texture
   ============================================================ */

import * as THREE from 'three';

const LOGO_PATH = 'assets/xpole-logo.svg';

/* ---------- HTMLImageElement (cached) ---------- */
let _imgPromise = null;

/** Resolves to an HTMLImageElement of the SVG logo. Cached. */
export function loadLogoImage() {
  if (_imgPromise) return _imgPromise;
  _imgPromise = new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = LOGO_PATH;
  });
  return _imgPromise;
}

/* ---------- Three.js Texture (cached by variant) ---------- */
const _texPromises = new Map();

/**
 * Resolves to a THREE.Texture of the logo rasterised at `width` px.
 * variant: 'white' (re-coloured white) or 'original' (original logo / brand purple & dark text).
 *
 * The texture has premultiplied alpha OFF and uses SRGBColorSpace.
 */
export function logoTexture(variant = 'white', width = 512) {
  const key = `${variant}-${width}`;
  if (_texPromises.has(key)) return _texPromises.get(key);

  const p = loadLogoImage().then(img => {
    const aspect = img.naturalWidth / img.naturalHeight;
    const h = Math.round(width / aspect);
    const c = document.createElement('canvas');
    c.width = width;
    c.height = h;
    const g = c.getContext('2d');

    /* Draw original SVG */
    g.drawImage(img, 0, 0, width, h);

    if (variant === 'white') {
      /* Re-colour to white: draw with 'source-in' so all opaque pixels become white */
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, width, h);
      g.globalCompositeOperation = 'source-over';
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.premultiplyAlpha = false;
    tex.needsUpdate = true;
    return tex;
  });

  _texPromises.set(key, p);
  return p;
}

