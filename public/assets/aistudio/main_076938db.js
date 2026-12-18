/* ============================================================
   Bootstrap: build the viewer, the two floor plans and the UI,
   then route state changes to the minimum amount of work.
   ============================================================ */

import { Viewer } from './viewer.js';
import { FloorPlan } from './floorplan.js';
import { buildUI, syncUI, renderItems } from './ui.js';
import { S, onChange, commit, ensurePositions, allPoles, poleCount } from './state.js';
import { loadPricing, loadUser, priceableRangeMm } from './pricing.js';
import { LIMITS, mmToFt } from './config.js?v=20261029_1820';
import { Assembly } from './assembly.js?v=20261029_1820';
import { finishTexture } from './assets.js?v=20261029_1820';
import { heightOf, maxHeightAt } from './poles.js?v=20261029_1820';

const $ = id => document.getElementById(id);

/* ---- WebGL guard ---- */
function webglOK() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGL2RenderingContext && c.getContext('webgl2')) ||
      !!(window.WebGLRenderingContext && c.getContext('webgl'));
  } catch { return false; }
}

if (!webglOK()) {
  $('nogl').classList.add('on');
  $('gl').style.display = 'none';
} else {
  boot();
}

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const s = params.get('s');
  const t = params.get('t');

  if (s && t) {
    try {
      // On success the server sets the signed, HttpOnly session cookie.
      await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ s, t })
      });
    } catch (err) {
      console.warn('Session exchange failed:', err);
    }

    // Remove s and t from the URL without reloading the page
    const url = new URL(window.location);
    url.searchParams.delete('s');
    url.searchParams.delete('t');
    window.history.replaceState({}, document.title, url);
  }

  /* TEMPORARY test bypass until the WordPress binding is in place:
     ?visitor_type=visitor|wholesale&test_key=<key>. The server decides whether
     it is honoured; the key is stripped from the URL straight away. */
  const visitorType = params.get('visitor_type');
  if (visitorType && !(s && t)) {
    try {
      await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitor_type: visitorType, test_key: params.get('test_key') || '' })
      });
    } catch (err) {
      console.warn('Test session failed:', err);
    }
    const url = new URL(window.location);
    url.searchParams.delete('visitor_type');
    url.searchParams.delete('test_key');
    window.history.replaceState({}, document.title, url);
  }

  // The only source of truth is the server's verification of the session cookie.
  const isValidated = !!(await loadUser());

  // Enforce restriction
  if (!isValidated) {
    $('appBox').remove(); // completely remove the app from the DOM so it cannot be inspected
    if ($('requestModal')) $('requestModal').remove(); // remove any modals
    $('gatekeeper').style.display = 'flex';

    // Fetch the dynamic login URLs from the environment variables
    fetch('/api/config')
      .then(res => res.json())
      .then(config => {
        if (config.US) $('gkLinkUS').href = config.US;
        if (config.CA) $('gkLinkCA').href = config.CA;
      })
      .catch(e => console.warn('Failed to load login URLs from ENV', e));

    return; // Halt boot sequence
  }

  $('appBox').style.display = 'flex';
  $('appBox').style.flexDirection = 'column';
  start();
}

async function start() {
  /* Prices come from build-a-pole-price-v2.json, so load it before the first
     paint. If it can't be fetched the app still runs — every pole simply
     reads as "not available" until the data is there — and the console says
     why, rather than the whole configurator failing to boot. */
  try {
    await loadPricing();
    /* Clamp heights to exactly what the price list covers — data-driven, so a
       future catalogue edit widens the app without a code change. */
    const range = priceableRangeMm();
    if (range.max) {
      LIMITS.h.min = mmToFt(range.min);
      LIMITS.h.max = mmToFt(range.max);
      LIMITS.poleH.min = mmToFt(range.min);
    }
  } catch (e) { console.error('Build-a-Pole pricing failed to load:', e); }

  const viewer = new Viewer($('gl'), $('preview'));

  const camInfo = () => ({
    pos: viewer.camera.position,
    target: viewer.controls.target
  });

  /* only the full-screen plan survives — the small duplicate card is gone */
  const big = new FloorPlan($('bigplan'), { big: true, getCamera: camInfo });

  const ctx = { viewer, big };
  ensurePositions(S);
  buildUI(ctx);

  const drawPlans = () => big.draw();

  /* ---- single-pole assembly ----
     A single-pole build shows the REAL assembled X-Pert Pro (the parts model),
     not the generic procedural pole; picking a finish replays the bottom-up
     installation animation (parts seat from the floor up, screws spin in) and
     then it holds, assembled. Two or more poles fall back to the procedural
     3D view as-is. The model loads lazily; until then the procedural pole shows. */
  const assembly = new Assembly(viewer.scene);
  viewer.poles.setAssembly(assembly);
  let lastFinish = null;
  let install = null;                 // { x, z, h } while an install is playing
  const easeInOut = t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

  /* Advance the install and let the camera follow the active zone from the
     base up to the ceiling mount, so the parts (and screws) stay close and
     legible on a thin pole; hand control back when it finishes. */
  viewer.onFrame(dt => {
    assembly.update(dt);
    if (!install) return;
    if (assembly.playing) {
      viewer.controls.enabled = false;
      const g = easeInOut(assembly.progress);
      const { x, z, h } = install;
      const focusY = h * (0.12 + 0.76 * g);        // rise base -> top
      viewer.controls.target.set(x, focusY, z);
      viewer.camera.position.set(x + h * 0.32, focusY + h * 0.10, z + h * 0.5);
      viewer.controls.update();
    } else {                                        // finished: zoom back out to the room so the whole pole is in view
      viewer.controls.enabled = true;
      viewer.view('hero');
      install = null;
    }
  });

  const updateAssembly = () => {
    const single = poleCount(S) === 1;
    if (!single) {
      assembly.stop();
      if (install) {
        install = null;
        viewer.controls.enabled = true;
        viewer.view('hero');
      }
      viewer.poles.group.visible = true;         // authentic multi-pole rigs
      lastFinish = null;                        // so returning to one pole re-installs
      return;
    }
    if (!assembly.ready(S.items[0]?.finish)) {
      assembly.stop();
      viewer.poles.group.visible = true;
      return;
    }
    const item = S.items[0], entry = allPoles(S)[0];
    if (!entry) return;
    const x = (entry.p.u - 0.5) * S.w, z = (0.5 - entry.p.v) * S.l;
    const h = heightOf(S, item, x);
    const opts = {
      x, z, heightFt: h, ceil: maxHeightAt(S, x), gapFill: item.gapFill,
      finish: item.finish, map: finishTexture(item.finish)
    };
    viewer.poles.group.visible = false;          // the assembled model stands in for the pole
    if (item.finish !== lastFinish) {             // finish changed -> re-install with camera follow
      lastFinish = item.finish;
      install = { x, z, h };

      if (assembly.ready(item.finish)) {
        assembly.play(opts);
      } else {
        assembly.play(opts);
        assembly.load(item.finish).then(() => {
          if (S.items[0]?.finish === item.finish && poleCount(S) === 1) {
            install = { x, z, h };
            assembly.play(opts);
          }
        }).catch(err => console.warn(`Failed to load ${item.finish} model:`, err));
      }
    } else {
      if (assembly.ready(item.finish) && assembly.activeFinish !== item.finish) {
        assembly._select(item.finish);
        assembly._surface(item.finish, opts.map);
      }
      assembly.reposition(opts);                 // lightweight update for dragging
      if (!assembly.playing) assembly.group.visible = true; // ensure visible when resting
    }
  };

  /* install once the initial model arrives, if we're still on a single pole */
  const initialFinish = S.items[0]?.finish || 'chrome';
  assembly.load(initialFinish)
    .then(() => {
      lastFinish = null;
      updateAssembly();
      viewer.poles.rebuild(S);
      viewer.poles.layout(S);
      // Preload the remaining finishes in background so switching is instantaneous
      ['chrome', 'stainless', 'brass', 'powder_black', 'powder_white', 'silicone'].forEach(f => {
        if (f !== initialFinish) {
          assembly.load(f).then(() => {
            viewer.poles.rebuild(S);
            viewer.poles.layout(S);
          }).catch(() => {});
        }
      });
    })
    .catch(err => console.warn('Assembly model failed to load:', err));

  /* ---- state router ---- */
  onChange(tags => {
    const has = t => tags.has(t) || tags.has('all');

    /* Stop single-pole install animation and release camera if multiple poles exist */
    if (has('items') || has('room') || has('poles')) {
      if (poleCount(S) !== 1) {
        assembly.stop();
        if (install) {
          install = null;
          viewer.controls.enabled = true;
          viewer.view('hero');
        }
      }
    }

    if (has('room')) {
      viewer.room.build(S);
      viewer.fitLights(S);
    }
    /* any change to the line items can change how many rigs exist, which
       materials they use and how long they are, so rebuild on all of them */
    if (has('items') || has('room')) {
      ensurePositions(S);
      viewer.poles.rebuild(S);
    }
    if (has('light')) viewer.applyLighting(S);

    /* Re-render the item list when the list changes AND when the room changes:
       a pole's resolved part, price, "what's included" and height range all
       depend on the ceiling, so a room edit must refresh the cards. The room
       inputs live outside the cards, so rebuilding them never steals focus
       from the field being typed in. */
    if (has('items') || has('room') || has('poles')) renderItems();
    viewer.poles.layout(S);
    /* keep the single-pole assembled model in sync; a finish change re-installs */
    if (has('items') || has('room') || has('poles')) updateAssembly();
    syncUI();
    drawPlans();
  });

  /* keep the plan's camera marker live while orbiting */
  /* the plan draws a live camera marker, so it must follow the orbit */
  viewer.controls.addEventListener('change', () => {
    if (S.tab === 'plan') big.draw();
  });

  window.addEventListener('resize', drawPlans);

  /* The plans size themselves from their container at draw time, so a layout
     change that doesn't fire window.resize (breakpoint reflow, card growing,
     phone rotation) would leave them drawn at a stale size and clipped.
     Watching the elements themselves is the reliable trigger. */
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => drawPlans());
    ro.observe($('bigplan'));
  }

  /* ---- keyboard shortcuts ---- */
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === '1') viewer.view('hero');
    if (k === '2') viewer.view('front');
    if (k === '3') viewer.view('top');
    if (k === '4') viewer.view('eye');
    if (k === 'tab') { e.preventDefault(); S.tab = S.tab === '3d' ? 'plan' : '3d'; commit('tab'); }
  });

  /* ---- first paint ---- */
  viewer.applyLighting(S);
  viewer.view('hero');
  commit('all');
  viewer.start();

  /* ---- Session inactivity & 30-min browsing timeout ---- */
  const urlParams = new URLSearchParams(window.location.search);
  const isTimeoutTest = urlParams.has('test_timeout');
  const SESSION_MAX_MS = isTimeoutTest ? 10 * 1000 : 30 * 60 * 1000;  // 30 min (10s in test mode)
  const IDLE_LIMIT_MS = isTimeoutTest ? 5 * 1000 : 15 * 60 * 1000;    // 15 min idle (5s in test mode)

  const sessionStartTime = Date.now();
  let lastInteractionTime = Date.now();
  let hasLoggedOut = false;

  // Track customer interaction across the page and 3D canvas
  const onUserActivity = () => {
    lastInteractionTime = Date.now();
  };
  ['pointerdown', 'mousemove', 'keydown', 'wheel', 'touchstart'].forEach(evt => {
    window.addEventListener(evt, onUserActivity, { passive: true });
  });
  viewer.controls.addEventListener('change', onUserActivity);

  const directLogoutToShowSignIn = async () => {
    if (hasLoggedOut) return;
    hasLoggedOut = true;

    // Stop 3D renderer & animation loops
    try { viewer.stop(); } catch (_) {}

    // Call edge API to expire the signed HttpOnly session cookie
    try {
      await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' })
      });
    } catch (_) {}

    // Clear any client-side cookies
    const exp = '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
    ['__Host-xp_sess', 'xp_site', 'xp_type', 'xp_uid', 'xp_email', 'xp_name'].forEach(c => {
      document.cookie = c + exp;
    });

    // Remove 3D configurator and modals from the DOM
    $('appBox')?.remove();
    $('requestModal')?.remove();

    // Show the notice on the login button section
    const notice = $('gkNotice');
    if (notice) notice.style.display = 'block';

    const title = $('gkTitle');
    if (title) title.textContent = 'Session Timed Out';

    const msg = $('gkMsg');
    if (msg) msg.textContent = 'Please sign in to your X-Pole account to continue.';

    // Show the Sign In Required section (Gatekeeper)
    $('gatekeeper').style.display = 'flex';

    // Refresh dynamic store login URLs
    fetch('/api/config')
      .then(res => res.json())
      .then(config => {
        if (config.US) $('gkLinkUS').href = config.US;
        if (config.CA) $('gkLinkCA').href = config.CA;
      })
      .catch(() => {});
  };

  const checkSessionStatus = () => {
    if (hasLoggedOut) return;

    // Do NOT interrupt if the customer is actively in the inquiry form or has submitted
    const isQuoteModalOpen = $('requestModal')?.classList.contains('open');
    if (isQuoteModalOpen || window.__inquirySubmitted) return;

    const now = Date.now();
    const isPlayingWithoutInquiry = (now - sessionStartTime) >= SESSION_MAX_MS;
    const isIdle = (now - lastInteractionTime) >= IDLE_LIMIT_MS;

    if (isPlayingWithoutInquiry || isIdle) {
      directLogoutToShowSignIn();
    }
  };

  // Heartbeat check every 5 seconds (gracefully handles background tabs)
  setInterval(checkSessionStatus, 5000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkSessionStatus();
  });

  window.__xpole = { S, viewer, big, commit, assembly };   // handy for poking in the console
}
