/* ============================================================
   Sidebar wiring.

   The pole section is a list of LINE ITEMS. Each row collapses to a
   one-line summary and expands into its own editor, so a room with four
   different poles still fits the column. Structure is re-rendered only
   when the list changes; values are synced separately, which is what
   keeps the height input from losing focus while it is being typed in.
   ============================================================ */

import {
  FINISHES, MOUNTS, ceilingMounting, CEILINGS, DIAMETERS, FLOORS, WALLS,
  LIGHTING, LIMITS, MM_PER_FT, money, CLEARANCE_OPTIONS
} from './config.js?v=20261029_1820';
import {
  S, commit, reset, setRoom, area, clamp,
  allPoles, poleCount, addItem, removeItem, setQty, canAddPole, isRetail, getClearance, ensurePositions
} from './state.js';
import { ceilingHeightAt } from './room.js';
import { heightOf, maxHeightAt } from './poles.js?v=20261029_1820';
import { currentRole, currentUser, priceField, resolveItemPricing } from './pricing.js';

const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Ensure powder_black and powder_white are always populated even if an old config.js was cached
if (!FINISHES.powder_black) {
  FINISHES.powder_black = { label: 'Powder Coated Black', shortLabel: 'Powder Black', color: 0x1b1b1f, metalness: 0.05, roughness: 0.62 };
}
if (!FINISHES.powder_white) {
  FINISHES.powder_white = { label: 'Powder Coated White', shortLabel: 'Powder White', color: 0xf5f5f7, metalness: 0.05, roughness: 0.62 };
}
FINISHES.powder = FINISHES.powder_black;

export const FINISH_LIST = [
  { key: 'chrome', label: 'Chrome' },
  { key: 'stainless', label: 'Stainless' },
  { key: 'brass', label: 'Brass' },
  { key: 'powder_black', label: 'Powder Black' },
  { key: 'powder_white', label: 'Powder White' },
  { key: 'silicone', label: 'Silicone' }
];

/* the intro video (single X-Pert Pro pole) is shown once until dismissed or a
   second pole is added; this survives re-syncs but resets with the app */
let introDismissed = false;

const FIT_MSG = (c) => `No more poles can fit in the room — every pole needs ${c} ft clear all round.`;

/** Brief bottom-centre toast; re-uses one element so messages don't stack. */
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 3200);
}

/* ---------- generic option group ---------- */
function group(host, items, isActive, onPick) {
  host.innerHTML = '';
  items.forEach(it => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = it.html || it.label;
    b.dataset.key = it.key;
    b.onclick = () => onPick(it.key);
    host.appendChild(b);
  });
  host._sync = () => [...host.children].forEach(b =>
    b.classList.toggle('active', isActive(b.dataset.key)));
  host._sync();
}

/* ============================================================
   Height entry (feet + inches, or mm)

   The room ceiling height decides which pole part — and therefore which
   price — applies, so it is entered precisely rather than on a 0.5 ft grid.
   A pole's own height is entered the same way, in the same unit, so the two
   can be read against each other without converting in your head.
   Internally both stay feet floats (S.h, item.height); these helpers only
   change how they are read and shown. Default unit is ft; ?unit=mm switches
   it, and the one toggle by the ceiling height drives every height field. */
let HEIGHT_UNIT =
  new URLSearchParams(location.search).get('unit') === 'mm' ? 'mm' : 'ft';

/** ft float -> whole feet + remainder inches, as the fields show it. */
const toFtIn = ft => {
  const total = Math.round(ft * 12);
  return { ft: Math.floor(total / 12), in: total % 12 };
};

const ceilClampFt = ft => clamp(ft, LIMITS.h.min, LIMITS.h.max);

/** ft float -> "8'8"" for the range hint. */
function fmtFtIn(ft) {
  const total = Math.round(ft * 12);
  return `${Math.floor(total / 12)}'${total % 12}"`;
}

/** Read the visible fields into S.h, clamped to the priced band. */
function setCeilingFromInputs() {
  if (HEIGHT_UNIT === 'mm') {
    const mm = Number($('hMm').value);
    if (!Number.isFinite(mm) || mm <= 0) return;
    S.h = ceilClampFt(mm / MM_PER_FT);
  } else {
    const ft = Number($('hFt').value) || 0;
    let inch = Number($('hIn').value) || 0;
    inch = clamp(inch, 0, 11.9);          // inches are a remainder of a foot
    if (ft === 0 && inch === 0) return;
    S.h = ceilClampFt(ft + inch / 12);
  }
  commit('room');
}

/** Push S.h back into the fields (skipping whichever one has focus) and
    refresh the unit toggle + range hint. */
function syncCeilingFields() {
  $('hgtRow').classList.toggle('mm', HEIGHT_UNIT === 'mm');
  $('hUnit').value = HEIGHT_UNIT;
  /* keep the field limits in step with the priced band so the steppers and
     native validation respect min/max, not just the on-blur clamp */
  $('hMm').min = Math.round(LIMITS.h.min * MM_PER_FT);
  $('hMm').max = Math.round(LIMITS.h.max * MM_PER_FT);
  $('hFt').min = Math.floor(LIMITS.h.min);
  $('hFt').max = Math.ceil(LIMITS.h.max);
  const mm = Math.round(S.h * MM_PER_FT);
  if (HEIGHT_UNIT === 'mm') {
    if (document.activeElement !== $('hMm')) $('hMm').value = mm;
  } else {
    const total = Math.round(S.h * 12);
    if (document.activeElement !== $('hFt')) $('hFt').value = Math.floor(total / 12);
    if (document.activeElement !== $('hIn')) $('hIn').value = total % 12;
  }
  $('hgtNote').textContent =
    `Range ${fmtFtIn(LIMITS.h.min)}–${fmtFtIn(LIMITS.h.max)} · ${mm} mm`;
}

export function buildUI(ctx) {
  /* --- room --- */
  const co = $('clearanceOpt');
  if (co) {
    CLEARANCE_OPTIONS.forEach(opt => {
      const el = document.createElement('option');
      el.value = opt;
      el.textContent = `${opt} ft`;
      co.appendChild(el);
    });
    co.value = S.clearance;
    co.addEventListener('change', e => {
      S.clearance = parseFloat(e.target.value);
      ensurePositions(S);
      commit('all');
    });
  }

  group($('ceilBtns'), Object.keys(CEILINGS).map(k => ({ key: k, label: k })),
    k => S.ceil === k, k => { S.ceil = k; commit('room'); });

  group($('floorBtns'), Object.entries(FLOORS).map(([k, v]) => ({ key: k, label: v.label })),
    k => S.floor === k, k => { S.floor = k; commit('room'); });

  group($('wallBtns'), Object.entries(WALLS).map(([k, v]) => ({ key: k, label: v.label })),
    k => S.wall === k, k => { S.wall = k; commit('room'); });

  group($('lightBtns'), Object.keys(LIGHTING).map(k => ({ key: k, label: k })),
    k => S.light === k, k => { S.light = k; commit('light'); });

  /* --- dimensions (width / length) --- */
  ['w', 'l'].forEach(id => {
    const el = $(id);
    const lim = LIMITS[id];
    el.min = lim.min;
    el.max = lim.max;
    el.step = lim.step;

    const syncClearanceForRoom = () => {
      const maxAllowed = Math.min(S.w, S.l) / 2;
      if (S.clearance > maxAllowed) {
        const validOpts = CLEARANCE_OPTIONS.filter(o => o <= maxAllowed);
        S.clearance = validOpts.length ? Math.max(...validOpts) : Math.min(...CLEARANCE_OPTIONS);
        ensurePositions(S);
      }
    };

    el.addEventListener('input', () => {
      const raw = Number(el.value);
      if (!Number.isFinite(raw) || raw < lim.min) return;
      S[id] = clamp(raw, lim.min, lim.max);
      syncClearanceForRoom();
      commit('room');
    });
    el.addEventListener('blur', () => {
      setRoom(id, el.value);
      el.value = S[id];
      syncClearanceForRoom();
      commit('room');
    });
  });

  /* --- ceiling height (ft+in / mm) --- */
  ['hFt', 'hIn', 'hMm'].forEach(id => {
    $(id).addEventListener('input', setCeilingFromInputs);
    $(id).addEventListener('blur', () => { setCeilingFromInputs(); commit('room'); });
  });
  $('hUnit').addEventListener('change', e => {
    HEIGHT_UNIT = e.target.value === 'mm' ? 'mm' : 'ft';
    syncCeilingFields();
    commit('items');          // the pole height fields follow this toggle too
  });

  /* --- pole line items --- */
  $('addPole').onclick = () => {
    if (!addItem()) {
      toast(canAddPole(S) ? `Up to ${LIMITS.items.max} pole specs.` : FIT_MSG(getClearance(S).pole));
      return;
    }
    commit('items');
  };

  /* --- configurator tabs --- */
  const switchCfgTab = (tabKey) => {
    S.cfgTab = tabKey;
    ['tabRoom', 'tabPole', 'tabSelection'].forEach(id => {
      const btn = $(id);
      if (btn) btn.classList.toggle('active', btn.dataset.tab === tabKey);
    });
    ['panelRoom', 'panelPoles', 'panelSelection'].forEach(id => {
      const p = $(id);
      if (p) p.classList.toggle('active', p.dataset.panel === tabKey);
    });
    const scroller = $('scroller');
    if (scroller) scroller.scrollTop = 0;
  };

  $('tabRoom')?.addEventListener('click', () => switchCfgTab('room'));
  $('tabPole')?.addEventListener('click', () => switchCfgTab('poles'));
  $('tabSelection')?.addEventListener('click', () => switchCfgTab('selection'));

  $('btnNextToPoles')?.addEventListener('click', () => switchCfgTab('poles'));
  $('btnBackToRoom')?.addEventListener('click', () => switchCfgTab('room'));
  $('btnNextToSelection')?.addEventListener('click', () => switchCfgTab('selection'));
  $('btnBackToPoles')?.addEventListener('click', () => switchCfgTab('poles'));

  /* --- overlay --- */
  $('tab3d').onclick = () => { S.tab = '3d'; commit('tab'); };
  $('tabplan').onclick = () => { S.tab = 'plan'; commit('tab'); };
  $('tabfilm').onclick = () => { S.tab = 'film'; commit('tab'); };
  $('introClose').onclick = () => { introDismissed = true; syncUI(); };
  $('helpBtn').onclick = () => $('helpbox').classList.toggle('on');
  $('shotBtn').onclick = () => {
    const a = document.createElement('a');
    a.href = ctx.viewer.snapshot();
    a.download = `build-a-pole-${S.w}x${S.l}-${poleCount()}pole.png`;
    a.click();
    flash($('shotBtn'), 'SAVED ✓');
  };

  $('zoomI').onclick = () => ctx.viewer.zoom(1);
  $('zoomO').onclick = () => ctx.viewer.zoom(-1);
  $('resetV').onclick = () => ctx.viewer.view('hero');
  $('topV').onclick = () => { S.tab = '3d'; ctx.viewer.view('top'); commit('tab'); };
  $('frontV').onclick = () => { S.tab = '3d'; ctx.viewer.view('front'); commit('tab'); };
  $('eyeV').onclick = () => { S.tab = '3d'; ctx.viewer.view('eye'); commit('tab'); };

  if ($('prToggle')) {
    $('prToggle').onclick = () => {
      const open = $('prlines')?.classList.toggle('on');
      $('prToggle').textContent = open ? 'Breakdown ▴' : 'Breakdown ▾';
    };
  }

  $('resetAll').onclick = () => {
    introDismissed = false;
    reset();
    switchCfgTab('room');
    ctx.viewer.view('hero');
  };

  const openQuoteModal = () => {
    // Populate form with known details using official decoding
    const user = currentUser();
    const name = user && user.name;
    const email = user && user.email;

    if (name && name !== 'undefined' && name !== 'null') {
      $('reqName').value = name;
      $('reqName').readOnly = true;
      $('reqName').style.backgroundColor = '#f4f4f4';
      $('reqName').style.color = '#555';
      $('reqName').style.cursor = 'not-allowed';
    }
    if (email && email !== 'undefined' && email !== 'null') {
      $('reqEmail').value = email;
      $('reqEmail').readOnly = true;
      $('reqEmail').style.backgroundColor = '#f4f4f4';
      $('reqEmail').style.color = '#555';
      $('reqEmail').style.cursor = 'not-allowed';
    }

    // Populate configuration summary table
    const tbody = $('confTbody');
    tbody.innerHTML = '';
    
    let total = 0;
    S.items.forEach(item => {
      const r = itemPricing(item);
      if (!r.available) return;
      
      const tr = document.createElement('tr');
      const poleName = `${r.partId} ${r.isCX ? '(Studio)' : '(Standard)'}`;
      const finish = FINISHES[item.finish].label;
      const height = itemLengthText(item);
      const unit = money(r.price);
      const qty = item.qty;
      const lineTotal = r.price * qty;
      total += lineTotal;
      
      tr.innerHTML = `
        <td>${esc(poleName)}</td>
        <td>${esc(finish)}</td>
        <td>${esc(height)}</td>
        <td>${unit}</td>
        <td>${qty}</td>
        <td>${money(lineTotal)}</td>
      `;
      tbody.appendChild(tr);
    });
    
    $('confTotal').textContent = money(total);
    $('requestModal').classList.add('open');
    renderTurnstile();
  };

  let turnstileSiteKey = '1x00000000000000000000AA';
  let turnstileWidgetId = null;

  fetch('/api/config')
    .then(res => res.json())
    .then(cfg => {
      if (cfg && cfg.turnstileSiteKey) turnstileSiteKey = cfg.turnstileSiteKey;
    })
    .catch(() => {});

  const renderTurnstile = () => {
    if (typeof window.turnstile === 'undefined') {
      setTimeout(renderTurnstile, 150);
      return;
    }
    const container = $('cfTurnstile');
    if (!container) return;
    if (turnstileWidgetId === null) {
      try {
        turnstileWidgetId = window.turnstile.render('#cfTurnstile', {
          sitekey: turnstileSiteKey,
          theme: 'light'
        });
      } catch (err) {
        console.warn('Turnstile render warning:', err);
      }
    } else {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch (err) {
        console.warn('Turnstile reset warning:', err);
      }
    }
  };

  if ($('quoteBtn')) $('quoteBtn').onclick = openQuoteModal;
  if ($('selectionQuoteBtn')) $('selectionQuoteBtn').onclick = openQuoteModal;
  if ($('topQuoteBtn')) $('topQuoteBtn').onclick = openQuoteModal;

  $('closeRequestModal').onclick = () => {
    $('requestModal').classList.remove('open');
  };

  $('requestForm').onsubmit = async (e) => {
    e.preventDefault();

    const btn = $('submitRequestBtn');
    $('formError').textContent = '';

    // Verify Turnstile response
    let cfToken = '';
    if (typeof window.turnstile !== 'undefined' && turnstileWidgetId !== null) {
      cfToken = window.turnstile.getResponse(turnstileWidgetId);
      if (!cfToken && turnstileSiteKey !== '1x00000000000000000000AA') {
        $('formError').textContent = 'Please complete the security verification before submitting.';
        return;
      }
    }

    btn.disabled = true;
    btn.textContent = 'SUBMITTING...';
    
    // Build payload
    const items = S.items.map(it => {
      const r = itemPricing(it);
      if (!r.available) return null;
      return {
        uid: Math.random().toString(36).substring(2, 15),
        poleLabel: `${r.partId} - ${r.tag}`,
        partId: r.partId,
        isCX: r.isCX,
        finish: FINISHES[it.finish].label,
        diameter: it.dia + 'mm',
        ceilingType: S.ceil,
        heightMm: Math.round(effectiveHeightFt(it) * MM_PER_FT),
        included: r.included,
        unitPrice: r.price,
        qty: it.qty
      };
    }).filter(Boolean);

    const configObj = {
      kind: currentRole() === 'xpole30' ? 'wholesale' : 'retail',
      items
    };

    const payload = {
      customer_name: $('reqName').value,
      customer_email: $('reqEmail').value,
      config_json: JSON.stringify(configObj),
      cf_token: cfToken
    };

    try {
      const res = await fetch('/api/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && errJson.error) || `Submission failed (${res.status})`);
      }
      const resData = await res.json();
      window.__inquirySubmitted = true;
      
      $('formSuccess').classList.add('show');
      btn.style.display = 'none';
      setTimeout(() => {
        if (resData.redirectUrl) {
          window.parent.location.href = resData.redirectUrl;
        } else {
          // Fallback if missing
          window.parent.location.href = '/account/?tab=inquiries';
        }
      }, 1500);
      
    } catch (err) {
      console.error(err);
      $('formError').textContent = err.message || 'Failed to submit request. Please try again.';
      btn.disabled = false;
      btn.textContent = 'SUBMIT';
      if (typeof window.turnstile !== 'undefined' && turnstileWidgetId !== null) {
        try { window.turnstile.reset(turnstileWidgetId); } catch (_) {}
      }
    }
  };
}

function flash(btn, msg) {
  const el = btn.querySelector('.lbl') || btn;
  const old = el.textContent;
  el.textContent = msg;
  setTimeout(() => (el.textContent = old), 1400);
}

/* ============================================================
   Line-item list
   ============================================================ */

/** Ceiling range this item can be built to, across its own positions. */
function heightRange(item) {
  if (!item.poles.length) return { min: LIMITS.poleH.min, max: S.h };
  const maxes = item.poles.map(p => maxHeightAt(S, (p.u - 0.5) * S.w));
  return { min: LIMITS.poleH.min, max: Math.min(...maxes) };
}

/* ---- the unfilled ceiling ----
   Ceiling a pole doesn't reach, drawn as a space at one end of it. Measured
   per unit against that unit's OWN ceiling, exactly as the 3D view builds it,
   so a pitched ceiling — where one pole can have a big gap and its neighbour
   none — reports what is actually on screen. Illustration only: never priced,
   and not a product we sell. */
function gapsFt(item) {
  if (item.height == null || !item.poles.length) return [];
  return item.poles.map(p => {
    const x = (p.u - 0.5) * S.w;
    return Math.max(0, maxHeightAt(S, x) - heightOf(S, item, x));
  });
}

/** The largest gap across the item's units — what decides if there is one. */
function gapFt(item) {
  const g = gapsFt(item);
  return g.length ? Math.max(...g) : 0;
}

/** Those gaps as a display string, a range when the units differ. */
function gapText(item) {
  const g = gapsFt(item);
  if (!g.length) return '';
  const lo = Math.min(...g), hi = Math.max(...g);
  return hi - lo > 0.02 ? `${lo.toFixed(2)}–${hi.toFixed(2)} ft` : `${hi.toFixed(2)} ft`;
}

/** Built length of each pole in the item, as a display string. */
function itemLengthText(item) {
  if (!item.poles.length) return '—';
  const hs = item.poles.map(p => heightOf(S, item, (p.u - 0.5) * S.w));
  const lo = Math.min(...hs), hi = Math.max(...hs);
  return hi - lo > 0.02 ? `${lo.toFixed(2)}–${hi.toFixed(2)} ft` : `${hi.toFixed(2)} ft`;
}

export function renderItems() {
  const host = $('itemList');
  host.innerHTML = '';

  S.items.forEach((item, i) => {
    const open = S.selectedItem === i;
    const card = document.createElement('div');
    card.className = 'item' + (open ? ' open' : '');

    const range = heightRange(item);
    const auto = item.height == null;

    /* what the height fields show: the pole's own height, or the ceiling it
       is following while "full height" is ticked */
    const shownFt = auto ? range.max : item.height;
    const shown = toFtIn(shownFt);
    const shownMm = Math.round(shownFt * MM_PER_FT);

    /* ceiling the pole doesn't fill. Only worth asking about once there is
       actually a space to put somewhere. */
    const gap = gapFt(item);
    const gapHtml = gap > 0.02
      ? `<label class="grp">Extra space</label>
         <div class="buttons c2" data-g="gap"></div>
         <div class="hgtnote">For illustration only — the ${gapText(item)} space
           shown is not a product we sell.</div>`
      : '';

    /* resolved part / price / availability for this item's effective height */
    const r = itemPricing(item);

    /* "Pole option" picker only when overlapping bands give a real choice */
    const optHtml = (r.available && r.options.length > 1)
      ? `<label class="grp">Pole option</label>
         <select class="poleopt" data-a="pole">
           ${r.options.map(o =>
             `<option value="${esc(o.id)}"${o.id === r.partId ? ' selected' : ''}>${esc(o.id)} (${o.tag})</option>`).join('')}
         </select>`
      : '';

    const infoHtml = r.available
      ? `<div class="iinfo">
           <div class="model">Model: ${esc(r.partId)}<span class="tag">${r.tag}</span></div>
           ${r.included.length ? `<div class="incltitle">What's included</div>
             <ul class="iincl">${r.included.map(x =>
               `<li><span class="ck">✓</span><span>${esc(x)}</span></li>`).join('')}</ul>` : ''}
           ${r.materialMix ? `<div class="mixnote"><strong>Please note:</strong> the A-Pole is
             ${esc(FINISHES[item.finish].label)}, but the X-Joint is supplied in Chrome — different
             materials may differ slightly in appearance.</div>` : ''}
         </div>`
      : `<div class="iinfo unavail">${unavailableText(r)}</div>`;

    card.innerHTML = `
      <button class="ihead" type="button">
        <span class="ibadge">P${i + 1}</span>
        <span class="ititle">
          ${esc(FINISHES[item.finish].label)}
          <small>${item.dia}mm · ${itemLengthText(item)}</small>
        </span>
        ${isRetail() ? '' : `<span class="iqty">×${item.qty}</span>`}
        <span class="ichev">▾</span>
      </button>
      <div class="ibody">
        <label class="grp">Pole height</label>
        <div class="hrow">
          <label class="chk"><input type="checkbox" data-a="auto" ${auto ? 'checked' : ''}>
            <span>Full height (to ceiling)</span></label>
        </div>
        <div class="hgtrow${HEIGHT_UNIT === 'mm' ? ' mm' : ''}${auto ? ' off' : ''}">
          <span class="unit ftin"><input type="number" data-a="hft" min="${Math.floor(range.min)}" max="${Math.ceil(range.max)}" step="1"
            placeholder="ft" value="${shown.ft}" ${auto ? 'disabled' : ''}><i>ft</i></span>
          <span class="unit ftin"><input type="number" data-a="hin" min="0" max="11.9" step="0.1"
            inputmode="decimal" placeholder="in" value="${shown.in}" ${auto ? 'disabled' : ''}><i>in</i></span>
          <span class="unit mmonly"><input type="number" data-a="hmm" min="${Math.round(range.min * MM_PER_FT)}" max="${Math.round(range.max * MM_PER_FT)}" step="1"
            placeholder="mm" value="${shownMm}" ${auto ? 'disabled' : ''}><i>mm</i></span>
        </div>
        <div class="hgtnote">Range ${fmtFtIn(range.min)}–${fmtFtIn(range.max)} · ${Math.round(range.max * MM_PER_FT)} mm max</div>
        ${gapHtml}

        ${optHtml}
        ${infoHtml}

        <label class="grp">Finish</label>
        <div class="buttons c3 finish" data-g="fin"></div>
        <label class="grp">Diameter</label>
        <div class="buttons c2" data-g="dia"></div>

        ${isRetail() ? '' : `<div class="qtyrow">Quantity
          <div class="qty">
            <button data-a="minus">−</button><b>${item.qty}</b><button data-a="plus">+</button>
          </div>
        </div>`}
        ${isRetail() ? '' : `<button class="removeitem" data-a="remove" ${S.items.length < 2 ? 'disabled' : ''}>Remove this spec</button>`}
      </div>`;

    /* Header always selects — never collapses to nothing. A "no item
       selected" state would be clamped straight back to 0 by
       ensurePositions anyway, which read as an unexplained jump to P1. */
    card.querySelector('.ihead').onclick = () => {
      S.selectedItem = i;
      const first = allPoles(S).findIndex(e => e.ii === i);
      if (first >= 0) S.selected = first;
      commit('items');
    };

    /* option groups inside the card */
    group(card.querySelector('[data-g="fin"]'),
      FINISH_LIST.map(v => ({
        key: v.key,
        html: `<div class="dotc sw-${v.key}"></div>${v.label}`
      })),
      k => (item.finish === k || (k === 'powder_black' && item.finish === 'powder')),
      k => { item.finish = k; commit('items'); });

    group(card.querySelector('[data-g="dia"]'),
      DIAMETERS.map(d => ({ key: String(d), label: d + 'mm' })),
      k => item.dia === +k,
      k => { item.dia = +k; commit('items'); });

    /* where the unfilled ceiling goes (only present when there is a gap) */
    const gapGrp = card.querySelector('[data-g="gap"]');
    if (gapGrp) group(gapGrp,
      [{ key: 'stage', label: 'At bottom' }, { key: 'top', label: 'At top' }],
      k => (item.gapFill || 'stage') === k,
      k => { item.gapFill = k; commit('items'); });

    /* pole option (only present when bands overlap) */
    const poleSel = card.querySelector('[data-a="pole"]');
    if (poleSel) poleSel.onchange = () => { item.partId = poleSel.value; commit('items'); };

    /* height — same ft+in / mm entry as the ceiling, in the same unit */
    const autoBox = card.querySelector('[data-a="auto"]');
    const hFt = card.querySelector('[data-a="hft"]');
    const hIn = card.querySelector('[data-a="hin"]');
    const hMm = card.querySelector('[data-a="hmm"]');
    autoBox.onchange = () => {
      item.height = autoBox.checked ? null : heightRange(item).max;
      commit('items');
    };

    /* Reads whichever fields are visible into item.height. An empty or
       part-typed entry is ignored rather than snapped, so backspacing a
       figure doesn't fight the person typing the next one. */
    const readHeight = () => {
      const r = heightRange(item);
      let ft;
      if (HEIGHT_UNIT === 'mm') {
        const mm = Number(hMm.value);
        if (!Number.isFinite(mm) || mm <= 0) return;
        ft = mm / MM_PER_FT;
      } else {
        const whole = Number(hFt.value) || 0;
        const inch = clamp(Number(hIn.value) || 0, 0, 11.9);
        if (whole === 0 && inch === 0) return;
        ft = whole + inch / 12;
      }
      item.height = clamp(ft, r.min, r.max);
    };

    [hFt, hIn, hMm].forEach(el => {
      el.addEventListener('input', () => { readHeight(); commit('poles'); });
      el.addEventListener('blur', () => { readHeight(); commit('items'); });
    });

    const minusBtn = card.querySelector('[data-a="minus"]');
    if (minusBtn) minusBtn.onclick = () => { setQty(i, item.qty - 1); commit('items'); };
    const plusBtn = card.querySelector('[data-a="plus"]');
    if (plusBtn) plusBtn.onclick = () => {
      const ok = setQty(i, item.qty + 1);
      commit('items');
      if (!ok) toast(FIT_MSG(getClearance(S).pole));
    };
    const removeBtn = card.querySelector('[data-a="remove"]');
    if (removeBtn) removeBtn.onclick = () => {
      if (removeItem(i)) commit('items');
    };

    host.appendChild(card);
  });

  const addBtn = $('addPole');
  addBtn.style.display = isRetail() ? 'none' : '';
  addBtn.disabled = S.items.length >= LIMITS.items.max;
}

/* ============================================================
   Derived numbers
   ============================================================ */

/** Smallest gap between any pole's base edge and a wall, in ft. */
export function clearance() {
  let min = Infinity;
  allPoles(S).forEach(({ p }) => {
    const m = MOUNTS.Standard;
    const x = (p.u - 0.5) * S.w, z = (0.5 - p.v) * S.l;
    min = Math.min(min, S.w / 2 - Math.abs(x) - m.baseR, S.l / 2 - Math.abs(z) - m.baseR);
  });
  return min === Infinity ? 0 : min;
}

/* ---- pricing ----
   Price is a lookup, not a formula. Each line item is priced off its
   EFFECTIVE height — the explicit `item.height` when set, otherwise the
   ceiling at the pole's position (exactly what `heightOf` returns) — turned
   into mm and resolved against build-a-pole-price-v2.json for the current
   role. Diameter and mount no longer affect price. */

/** Representative height (ft) used to price the whole line item.
    Under a vaulted ceiling different units can differ slightly; we price off
    the item's first placed unit (falling back to room centre). Per-unit
    pricing is a Phase 2 refinement. */
function effectiveHeightFt(item) {
  const x = item.poles.length ? (item.poles[0].u - 0.5) * S.w : 0;
  return heightOf(S, item, x);
}

/** Full pricing resolution for a line item (part, price, availability…).
    `item.partId` is the customer's "Pole option" choice, honoured when it's
    still valid for the current height + finish. */
function itemPricing(item) {
  const mm = Math.round(effectiveHeightFt(item) * MM_PER_FT);
  return resolveItemPricing(mm, item.finish, currentRole(), item.partId);
}

/** Unit price, or 0 when this configuration isn't available. */
const unitPrice = item => {
  const r = itemPricing(item);
  return r.available ? r.price : 0;
};

/** Available line items still contribute; unavailable ones count as 0. */
const grandTotal = () =>
  S.items.reduce((a, it) => a + unitPrice(it) * it.qty, 0);

/** Human reason an item can't be priced, or '' when it can. */
function unavailableText(r) {
  if (r.available) return '';
  return r.reason === 'finish'
    ? 'Not available in this finish'
    : 'Not available for this height';
}

function specText() {
  const lines = [
    'BUILD A POLE — configuration',
    `Room: ${S.w} ft x ${S.l} ft x ${fmtFtIn(S.h)} (${area()} sq ft), ${S.ceil.toLowerCase()} ceiling`,
    `Pricing: ${currentRole() === 'retail' ? 'retail' : 'wholesale (30%)'}`,
    ''
  ];
  S.items.forEach((item, i) => {
    const r = itemPricing(item);
    const partLabel = r.available ? `${r.partId} (${r.tag})` : '—';
    lines.push(`P${i + 1} — ${partLabel}, ${item.dia}mm, ${FINISHES[item.finish].label}, ${ceilingMounting(S.ceil)} mount`);
    lines.push(`     height: ${itemLengthText(item)}${item.height == null ? ' (full height)' : ''}`);
    if (gapFt(item) > 0.02) lines.push(`     extra space: ${gapText(item)} shown at the ${item.gapFill === 'top' ? 'top' : 'bottom'} — illustration only, not sold`);
    if (r.available) {
      lines.push(`     quantity: ${item.qty} @ ${money(r.price)} = ${money(r.price * item.qty)}`);
      if (r.included.length) lines.push(`     included: ${r.included.join(', ')}`);
      if (r.materialMix) lines.push('     note: X-Joint supplied in Chrome (different material to the A-Pole).');
    } else {
      lines.push(`     quantity: ${item.qty} — ${unavailableText(r)}`);
    }
    item.poles.forEach((p, k) => lines.push(
      `     · unit ${k + 1}: ${((p.u - 0.5) * S.w).toFixed(2)} ft / ${((0.5 - p.v) * S.l).toFixed(2)} ft from centre`));
  });
  lines.push('', `Nearest-wall clearance: ${clearance().toFixed(2)} ft`,
    `Estimated total: ${money(grandTotal())}`);
  return lines.join('\n');
}

/** Structured version of the quote, for a host page to act on. Mirrors the
    WordPress inquiry snapshot so a Gravity/CSV hand-off stays compatible. */
function quotePayload(text) {
  return {
    tier: currentRole(),
    priceField: priceField(currentRole()),
    room: { w: S.w, l: S.l, h: +S.h.toFixed(2), heightMm: Math.round(S.h * MM_PER_FT), ceiling: S.ceil, area: area() },
    items: S.items.map((it, i) => {
      const r = itemPricing(it);
      return {
        ref: 'P' + (i + 1),
        available: r.available,
        unavailableReason: r.available ? null : r.reason,
        partId: r.available ? r.partId : null,
        isCX: r.available ? r.isCX : null,
        poleType: r.available ? r.tag : null,    // Studio / Standard
        included: r.available ? r.included : [],
        materialMix: r.available ? r.materialMix : false,
        diameterMm: it.dia,
        finish: FINISHES[it.finish].label,
        finishKey: it.finish,
        mounting: ceilingMounting(S.ceil),   // derived from the ceiling, not chosen
        heightFt: it.height,                 // null = full height to ceiling
        /* purely descriptive: nothing here is priced, ordered or sold */
        extraSpace: gapFt(it) > 0.02
          ? { at: it.gapFill === 'top' ? 'top' : 'bottom', ft: +gapFt(it).toFixed(2),
              mm: Math.round(gapFt(it) * MM_PER_FT), illustrationOnly: true }
          : null,
        heightMm: Math.round(effectiveHeightFt(it) * MM_PER_FT),
        builtHeight: itemLengthText(it),
        qty: it.qty,
        unitPrice: r.available ? r.price : null,
        lineTotal: r.available ? r.price * it.qty : null,
        positionsFt: it.poles.map(p => ({
          acrossWidth: +((p.u - 0.5) * S.w).toFixed(2),
          alongLength: +((0.5 - p.v) * S.l).toFixed(2)
        }))
      };
    }),
    poles: poleCount(),
    clearanceFt: +clearance().toFixed(2),
    total: grandTotal(),
    currency: 'USD',
    text
  };
}

/* ============================================================
   State -> DOM
   ============================================================ */
export function syncUI() {
  /* configurator tabs */
  const curCfgTab = S.cfgTab || 'room';
  ['tabRoom', 'tabPole', 'tabSelection'].forEach(id => {
    const btn = $(id);
    if (btn) btn.classList.toggle('active', btn.dataset.tab === curCfgTab);
  });
  ['panelRoom', 'panelPoles', 'panelSelection'].forEach(id => {
    const p = $(id);
    if (p) p.classList.toggle('active', p.dataset.panel === curCfgTab);
  });

  if ($('clearanceOpt')) {
    $('clearanceOpt').value = S.clearance;
    const maxAllowed = Math.min(S.w, S.l) / 2;
    Array.from($('clearanceOpt').options).forEach(opt => {
      const val = parseFloat(opt.value);
      opt.disabled = val > maxAllowed;
    });
  }
  ['ceilBtns', 'floorBtns', 'wallBtns', 'lightBtns'].forEach(id => $(id)._sync?.());

  if (document.activeElement !== $('w')) $('w').value = S.w;
  if (document.activeElement !== $('l')) $('l').value = S.l;
  syncCeilingFields();
  $('area').textContent = area() + ' sq ft';

  const total = poleCount();
  $('poleCount').textContent = `${total} pole${total === 1 ? '' : 's'}`;

  /* tabs */
  /* the installation demo covers every pole, so the tab is always offered */
  $('tab3d').classList.toggle('active', S.tab === '3d');
  $('tabplan').classList.toggle('active', S.tab === 'plan');
  $('tabfilm').classList.toggle('active', S.tab === 'film');
  $('planview').classList.toggle('on', S.tab === 'plan');

  /* product film: shown only on its own "Pole Installation Demo" tab now. The
     single-pole 3D view plays the bottom-up assembly animation instead of the
     mp4 auto-intro (see js/assembly.js), so there is no intro overlay here. */
  const onFilm = S.tab === 'film';
  const fv = $('filmview');
  fv.classList.toggle('on', onFilm);
  fv.classList.remove('intro');
  const vid = $('filmvideo');
  if (onFilm) {
    if (!vid.src) vid.src = vid.dataset.src;   // 28 MB fetched only when the tab is opened
    vid.play?.().catch(() => {});
  } else if (vid.src) {
    vid.pause?.();
  }

  /* specification */
  $('sr').textContent = `${S.w} × ${S.l} × ${fmtFtIn(S.h)} (${area()} sq ft)`;
  $('sc').textContent = S.ceil;
  if ($('sfw')) $('sfw').textContent = `${FLOORS[S.floor]?.label || S.floor} / ${WALLS[S.wall]?.label || S.wall}`;
  $('sq').textContent = `${total} pole${total === 1 ? '' : 's'}`;
  const cl = clearance();
  $('scl').textContent = `${cl.toFixed(2)} ft`;
  $('scl').classList.toggle('warn', cl < getClearance(S).radius);
  $('specItems').innerHTML = S.items.map((it, i) => {
    const r = itemPricing(it);
    const tag = r.available ? ` · ${r.partId} (${r.tag})` : '';
    return `<div class="sumrow"><span>P${i + 1}${it.qty > 1 ? ` × ${it.qty}` : ''}</span><b>${esc(FINISHES[it.finish].label)}
      ${it.dia}mm · ${itemLengthText(it)}${tag}</b></div>`;
  }).join('');

  /* selection tab rich pole cards */
  const selList = $('selectionPolesList');
  if (selList) {
    selList.innerHTML = S.items.map((it, i) => {
      const r = itemPricing(it);
      const fin = FINISHES[it.finish];
      const modelTag = r.available ? `${r.partId} (${r.tag})` : 'Unavailable';
      const autoHeight = it.height == null;
      const heightStr = `${itemLengthText(it)}${autoHeight ? ' (Full height)' : ''}`;
      const unitCost = r.available ? money(r.price) : '—';
      const totalCost = r.available ? money(r.price * it.qty) : '—';

      return `
        <div class="selection-pole-item">
          <div class="sel-pole-head">
            <span class="ibadge">P${i + 1}</span>
            <div class="sel-pole-title">
              <strong>${esc(fin?.label || it.finish)}</strong>
              <small>${it.dia}mm · ${heightStr}</small>
            </div>
            ${isRetail() ? '' : `<span class="iqty">×${it.qty}</span>`}
          </div>
          <div class="sel-pole-meta">
            <div class="sel-meta-row">
              <span class="sel-meta-lbl">Model:</span>
              <span class="sel-meta-val">${esc(modelTag)}</span>
            </div>
            ${r.available ? `
            <div class="sel-meta-row">
              <span class="sel-meta-lbl">Price:</span>
              <span class="sel-meta-val">${unitCost} ${it.qty > 1 ? `× ${it.qty} = <b>${totalCost}</b>` : ''}</span>
            </div>` : `
            <div class="sel-meta-row unavail">
              <span class="sel-meta-val">${unavailableText(r)}</span>
            </div>`}
            ${r.included?.length ? `
            <div class="sel-included">
              <span class="sel-incl-title">Included:</span>
              <div class="sel-incl-tags">
                ${r.included.map(x => `<span class="sel-tag">✓ ${esc(x)}</span>`).join('')}
              </div>
            </div>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  /* price — a height/finish lookup per line item, no additive breakdown */
  const formattedTotal = money(grandTotal());
  if ($('price')) $('price').textContent = formattedTotal;
  if ($('topPrice')) $('topPrice').textContent = formattedTotal;
  const priceLinesHtml = S.items.map((it, i) => {
    const r = itemPricing(it);
    const head = `P${i + 1} · ${it.dia}mm ${esc(FINISHES[it.finish].label)}${it.qty > 1 ? ` × ${it.qty}` : ''}`;
    if (!r.available) {
      return `<div class="pr-line"><span>${head}</span><span>—</span></div>
        <div class="pr-sub">${unavailableText(r)}</div>`;
    }
    return `<div class="pr-line"><span>${head}</span><span>${money(r.price * it.qty)}</span></div>
      <div class="pr-sub">${r.partId} (${r.tag}) · ${money(r.price)} each</div>`;
  }).join('')
    + `<div class="pr-line total"><span>Total</span><span>${money(grandTotal())}</span></div>`;

  if ($('prlines')) $('prlines').innerHTML = priceLinesHtml;
  if ($('selectionPrLines')) $('selectionPrLines').innerHTML = priceLinesHtml;
  if ($('selectionTotalPrice')) $('selectionTotalPrice').textContent = money(grandTotal());

  const anyUnavailable = S.items.some(it => !itemPricing(it).available);
  const quoteBtn = $('quoteBtn');
  if (quoteBtn) quoteBtn.disabled = anyUnavailable;
  const selQuoteBtn = $('selectionQuoteBtn');
  if (selQuoteBtn) selQuoteBtn.disabled = anyUnavailable;
  const topQuoteBtn = $('topQuoteBtn');
  if (topQuoteBtn) topQuoteBtn.disabled = anyUnavailable;
}
