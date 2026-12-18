/* ============================================================
   Canvas floor plan — true top view of the same room model.
   Poles are drawn to scale (base footprint + pole section) and
   can be dragged; the camera marker tracks the 3D view live.
   ============================================================ */

import { MOUNTS, mmToFt } from './config.js';
import { S, commit, clamp, allPoles, poleClearAt, getClearance } from './state.js';
import { loadLogoImage } from './logo.js';

const PURPLE = '#5b21c9';

export class FloorPlan {
  constructor(canvas, { big = false, getCamera = null } = {}) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.big = big;
    this.getCamera = getCamera;
    this.drag = null;
    this._logo = null;
    loadLogoImage().then(img => { this._logo = img; }).catch(() => {});
    this.bind();
  }

  /* ---- layout maths: room ft -> canvas px ---- */
  metrics() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = this.c.clientWidth || 300;
    const ch = this.c.clientHeight || 200;
    if (this.c.width !== cw * dpr || this.c.height !== ch * dpr) {
      this.c.width = cw * dpr;
      this.c.height = ch * dpr;
    }
    const pad = this.big ? 44 : 30;
    const availW = cw - pad * 2, availH = ch - pad * 2;
    /* plan is drawn with room LENGTH horizontal, WIDTH vertical */
    const scale = Math.min(availW / S.l, availH / S.w);
    const rw = S.l * scale, rh = S.w * scale;
    return { dpr, cw, ch, scale, x0: (cw - rw) / 2, y0: (ch - rh) / 2, rw, rh };
  }

  /** normalised pole coords -> canvas px */
  toPx(p, m) { return { x: m.x0 + (1 - p.v) * m.rw, y: m.y0 + p.u * m.rh }; }
  /** canvas px -> normalised */
  toUV(x, y, m) { return { u: (y - m.y0) / m.rh, v: 1 - (x - m.x0) / m.rw }; }

  draw() {
    const g = this.g, m = this.metrics();
    g.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
    g.clearRect(0, 0, m.cw, m.ch);

    /* room slab */
    g.fillStyle = '#ece7de';
    g.fillRect(m.x0, m.y0, m.rw, m.rh);

    /* logo watermark centred on the room slab */
    if (this._logo) {
      const aspect = this._logo.naturalWidth / this._logo.naturalHeight;
      const lw = m.rw * 0.45;              // 45 % of slab width
      const lh = lw / aspect;
      g.save();
      g.globalAlpha = 0.18;
      g.drawImage(this._logo, m.x0 + (m.rw - lw) / 2, m.y0 + (m.rh - lh) / 2, lw, lh);
      g.restore();
    }

    /* 1 ft grid */
    g.strokeStyle = 'rgba(0,0,0,.07)';
    g.lineWidth = 1;
    g.beginPath();
    for (let f = 1; f < S.l; f++) {
      const x = Math.round(m.x0 + f * m.scale) + 0.5;
      g.moveTo(x, m.y0); g.lineTo(x, m.y0 + m.rh);
    }
    for (let f = 1; f < S.w; f++) {
      const y = Math.round(m.y0 + f * m.scale) + 0.5;
      g.moveTo(m.x0, y); g.lineTo(m.x0 + m.rw, y);
    }
    g.stroke();

    /* centre lines */
    g.strokeStyle = 'rgba(91,33,201,.22)';
    g.setLineDash([5, 4]);
    g.beginPath();
    g.moveTo(m.x0 + m.rw / 2, m.y0); g.lineTo(m.x0 + m.rw / 2, m.y0 + m.rh);
    g.moveTo(m.x0, m.y0 + m.rh / 2); g.lineTo(m.x0 + m.rw, m.y0 + m.rh / 2);
    g.stroke();
    g.setLineDash([]);

    /* walls */
    g.strokeStyle = '#4a4a4a';
    g.lineWidth = this.big ? 5 : 4;
    g.strokeRect(m.x0, m.y0, m.rw, m.rh);

    /* doorway hint on the front (right) edge */
    g.strokeStyle = '#ece7de';
    g.lineWidth = this.big ? 5 : 4;
    g.beginPath();
    g.moveTo(m.x0 + m.rw, m.y0 + m.rh * 0.62);
    g.lineTo(m.x0 + m.rw, m.y0 + m.rh * 0.62 + Math.min(m.rh * 0.22, 3 * m.scale));
    g.stroke();

    this.drawCamera(m);
    this.drawDims(m);
    this.drawPoles(m);
  }

  drawDims(m) {
    const g = this.g;
    g.strokeStyle = '#7a7a86';
    g.fillStyle = '#33313a';
    g.lineWidth = 1;
    g.font = `700 ${this.big ? 12 : 10}px -apple-system, "Segoe UI", Inter, Arial`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';

    const oy = m.y0 - (this.big ? 24 : 17);
    arrow(g, m.x0, oy, m.x0 + m.rw, oy);
    label(g, `${S.l} ft`, m.x0 + m.rw / 2, oy);

    const ox = m.x0 - (this.big ? 26 : 19);
    arrow(g, ox, m.y0, ox, m.y0 + m.rh);
    g.save();
    g.translate(ox, m.y0 + m.rh / 2);
    g.rotate(-Math.PI / 2);
    label(g, `${S.w} ft`, 0, 0);
    g.restore();
  }

  drawCamera(m) {
    if (!this.getCamera) return;
    const cam = this.getCamera();
    if (!cam) return;
    const g = this.g;
    const world = p => this.toPx({ u: p.x / S.w + 0.5, v: 0.5 - p.z / S.l }, m);
    const cp = world(cam.pos), ct = world(cam.target);
    const x = clamp(cp.x, m.x0 - 26, m.x0 + m.rw + 26);
    const y = clamp(cp.y, m.y0 - 26, m.y0 + m.rh + 26);
    const tx = ct.x, ty = ct.y;
    const a = Math.atan2(ty - y, tx - x);

    g.save();
    g.strokeStyle = 'rgba(91,33,201,.35)';
    g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(x, y); g.lineTo(tx, ty); g.stroke();
    g.setLineDash([]);
    g.translate(x, y); g.rotate(a);
    g.fillStyle = '#2b2b33';
    g.beginPath();
    g.moveTo(9, 0); g.lineTo(-6, 6); g.lineTo(-6, -6);
    g.closePath(); g.fill();
    g.restore();
  }

  drawPoles(m) {
    const g = this.g;
    const list = allPoles(S);

    list.forEach(({ item, p, ii }, i) => {
      /* each pole is drawn to its OWN item's footprint and section */
      const baseR = MOUNTS.Standard.baseR * m.scale;
      const poleR = Math.max(2, (mmToFt(item.dia) / 2) * m.scale);
      const { x, y } = this.toPx(p, m);
      const sel = S.selected === i;

      g.fillStyle = 'rgba(91,33,201,.13)';
      g.beginPath(); g.arc(x, y, Math.max(baseR, 6), 0, 7); g.fill();

      if (sel && list.length > 1) {
        g.strokeStyle = PURPLE; g.lineWidth = 1.5;
        g.setLineDash([3, 3]);
        g.beginPath(); g.arc(x, y, Math.max(baseR, 6) + 5, 0, 7); g.stroke();
        g.setLineDash([]);
      }

      g.fillStyle = '#fff';
      g.beginPath(); g.arc(x, y, Math.max(poleR + 4, 8), 0, 7); g.fill();
      g.fillStyle = PURPLE;
      g.beginPath(); g.arc(x, y, Math.max(poleR, 4.5), 0, 7); g.fill();

      if (this.big || list.length > 1) {
        g.fillStyle = PURPLE;
        g.font = `900 ${this.big ? 11 : 9}px -apple-system, "Segoe UI", Inter, Arial`;
        g.textAlign = 'center';
        /* label by line item, so which spec a pole belongs to is readable */
        g.fillText('P' + (ii + 1), x, y - Math.max(baseR, 10) - 8);
      }
    });
  }

  /* ---- dragging ---- */
  bind() {
    const hitTest = (x, y, m) => {
      let best = null, bestD = 1e9;
      allPoles(S).forEach(({ p }, i) => {
        const q = this.toPx(p, m);
        const d = Math.hypot(q.x - x, q.y - y);
        if (d < bestD) { bestD = d; best = i; }
      });
      return bestD < (this.big ? 26 : 20) ? best : null;
    };

    const local = e => {
      const r = this.c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    this.c.addEventListener('pointerdown', e => {
      const m = this.metrics(), p = local(e);
      const i = hitTest(p.x, p.y, m);
      if (i === null) return;
      this.drag = i;
      S.selected = i;
      S.selectedItem = allPoles(S)[i].ii;
      this.c.setPointerCapture?.(e.pointerId);
      commit('select');
    });

    this.c.addEventListener('pointermove', e => {
      if (this.drag === null) {
        const m = this.metrics(), p = local(e);
        this.c.style.cursor = hitTest(p.x, p.y, m) === null ? '' : 'grab';
        return;
      }
      const m = this.metrics(), p = local(e);
      const uv = this.toUV(p.x, p.y, m);
      const entry = allPoles(S)[this.drag];
      if (!entry) return;
      /* Same rule as the 3D view: 5 ft off every wall and never within 5 ft of
         another pole. The move sticks until the pointer reaches a legal spot,
         rather than sliding the pole to the nearest legal point. */
      const mw = getClearance(S).wall;
      const x = clamp((uv.u - 0.5) * S.w, -S.w / 2 + mw, S.w / 2 - mw);
      const z = clamp((0.5 - uv.v) * S.l, -S.l / 2 + mw, S.l / 2 - mw);
      if (poleClearAt(S, x, z, entry.p)) {
        /* a dragged pole is "manual" — kept exactly here when others re-pack */
        entry.item.poles[entry.pi] = { u: x / S.w + 0.5, v: 0.5 - z / S.l, manual: true };
        commit('poles');
      }
    });

    const end = () => { this.drag = null; };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
}

function arrow(g, x1, y1, x2, y2) {
  g.beginPath();
  g.moveTo(x1, y1); g.lineTo(x2, y2);
  const t = 4;
  if (y1 === y2) {
    g.moveTo(x1, y1 - t); g.lineTo(x1, y1 + t);
    g.moveTo(x2, y2 - t); g.lineTo(x2, y2 + t);
  } else {
    g.moveTo(x1 - t, y1); g.lineTo(x1 + t, y1);
    g.moveTo(x2 - t, y2); g.lineTo(x2 + t, y2);
  }
  g.stroke();
}

function label(g, text, x, y) {
  const w = g.measureText(text).width + 10;
  g.save();
  g.fillStyle = '#fff';
  g.fillRect(x - w / 2, y - 8, w, 16);
  g.fillStyle = '#33313a';
  g.fillText(text, x, y + 1);
  g.restore();
}
