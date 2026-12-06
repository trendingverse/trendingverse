/* ══════════════════════════════════════════════════════════════════
 * TrendingVerse Universal Ad Tag  —  tv-universal-ads.js  v4.1
 *
 * Proper ad server client. No ads are hard-coded here.
 * Everything is assignment-driven from the server.
 *
 * Publishers add ONE script tag:
 *   <script src="https://trendingverse-pages.pages.dev/tv-universal-ads.js"
 *           data-tv-key="PUBLISHER_KEY"></script>
 *
 * Mark slots anywhere in the page:
 *   <div class="tv-ad" data-position="in_content" data-w="728" data-h="90"></div>
 *   <div class="tv-ad" data-position="footer"></div>
 *   <div class="tv-ad" data-position="sidebar_top" data-w="300" data-h="600"></div>
 *
 * What this tag does:
 *  • Lazy-loads each slot as it nears the viewport (IntersectionObserver)
 *  • Requests the assigned ad unit from the server (zero direct serving)
 *  • Runs a waterfall — tries demand items in order, falls back on nofill
 *  • IAB viewability: fires 'viewable' when ≥50% in view for ≥1 continuous second
 *  • Tracks clicks on all ad types (direct + network)
 *  • Collapses unfilled slots to zero height (no blank space)
 *  • Footer / sticky positions slide up from bottom with a mandatory close button
 *  • All other positions get a subtle close ✕ that collapses the slot
 *  • Collects geo-agnostic user signals (device, screen, lang, tz) for targeting
 *  • All events fire to /api/mediation/event — geo enriched server-side from CF headers
 * ══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  // ── CONFIG ───────────────────────────────────────────────────────
  var _scriptEl = document.currentScript;
  var _scriptSrc = _scriptEl ? _scriptEl.src : '';
  // Derive API base from the script's own origin so it works on any domain
  var API_BASE = (function () {
    try { return new URL(_scriptSrc).origin + '/api/mediation'; } catch (e) {}
    return 'https://trendingverse-pages.pages.dev/api/mediation';
  })();
  var SERVE = API_BASE + '/serve-slot';
  var EVENT = API_BASE + '/event';

  var PUB_KEY = _scriptEl ? (_scriptEl.getAttribute('data-tv-key') || '') : '';
  var SITE = window.location.origin;

  // ── FINGERPRINT ──────────────────────────────────────────────────
  var _fp = null;
  function fp() {
    if (_fp) return _fp;
    if (window.tvFingerprint) { _fp = window.tvFingerprint; return _fp; }
    try {
      var k = localStorage.getItem('_tvfp');
      if (k) { _fp = k; return _fp; }
      _fp = 'fp_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('_tvfp', _fp);
    } catch (e) {
      _fp = 'fp_' + Math.random().toString(36).slice(2);
    }
    return _fp;
  }

  // ── USER SIGNALS (geo-agnostic, server enriches geo from CF headers) ──
  var _signals = null;
  function userSignals() {
    if (_signals) return _signals;
    var ua = navigator.userAgent || '';
    var isMobile = /Mobi|Android/i.test(ua);
    var isTablet = !isMobile && /Tablet|iPad/i.test(ua);
    _signals = {
      device_type: isMobile ? 'mobile' : (isTablet ? 'tablet' : 'desktop'),
      screen_width: window.screen ? window.screen.width : 0,
      screen_height: window.screen ? window.screen.height : 0,
      lang: navigator.language || '',
      tz: (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
        ? (Intl.DateTimeFormat().resolvedOptions().timeZone || '') : '',
    };
    return _signals;
  }

  // ── BEACON ───────────────────────────────────────────────────────
  function beacon(payload) {
    var body = JSON.stringify(
      Object.assign({ fingerprint: fp(), site_url: SITE, pub_key: PUB_KEY }, userSignals(), payload)
    );
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon(EVENT, body);
        return;
      }
    } catch (e) {}
    try {
      fetch(EVENT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
      }).catch(function () {});
    } catch (e) {}
  }

  // ── IAB VIEWABILITY TRACKER ──────────────────────────────────────
  // Standard: ≥50% of ad pixels visible for ≥1 continuous second
  function trackViewability(el, slotId, adUnitId, partnerSlug) {
    if (!('IntersectionObserver' in window)) return;
    var viewStart = null;
    var fired = false;
    var timer = null;
    var vio = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (fired) return;
        if (entry.intersectionRatio >= 0.5) {
          if (!viewStart) {
            viewStart = Date.now();
            timer = setTimeout(function () {
              if (fired) return;
              // Confirm still visible at 1s mark
              var r = el.getBoundingClientRect();
              if (r.height > 0 && r.width > 0) {
                fired = true;
                vio.disconnect();
                beacon({
                  event_type: 'viewable',
                  slot_id: slotId,
                  ad_unit_id: adUnitId || null,
                  partner_slug: partnerSlug || null,
                  viewable_ms: Date.now() - viewStart,
                });
              }
            }, 1000);
          }
        } else {
          // Scrolled out before 1s — reset timer
          if (timer) { clearTimeout(timer); timer = null; }
          viewStart = null;
        }
      });
    }, { threshold: [0, 0.5] });
    vio.observe(el);
  }

  // ── CLICK TRACKER ────────────────────────────────────────────────
  // Capture clicks on the slot container (works for network ads too)
  function trackClicks(el, slotId, adUnitId, partnerSlug) {
    el.addEventListener('click', function () {
      beacon({
        event_type: 'click',
        slot_id: slotId,
        ad_unit_id: adUnitId || null,
        partner_slug: partnerSlug || null,
      });
    }, { passive: true, capture: true });
  }

  // ── SLOT SIZE MANAGEMENT ─────────────────────────────────────────
  // Set explicit min-height while loading so page doesn't reflow.
  // Collapse immediately if unfilled.
  function reserveSpace(slotEl, h) {
    slotEl.style.minHeight = h + 'px';
    slotEl.style.overflow = 'hidden';
    slotEl.style.transition = 'min-height 0.25s ease';
  }
  function releaseSpace(slotEl) {
    slotEl.style.minHeight = '0';
    slotEl.style.maxHeight = '0';
    slotEl.style.overflow = 'hidden';
    slotEl.style.display = 'none';
  }
  function lockSize(slotEl) {
    slotEl.style.minHeight = '';
    slotEl.style.transition = '';
    // Shrink slot to actual rendered content — prevents blank space
    // when a network ad serves smaller than the reserved size
    slotEl.style.overflow = 'hidden';
    var actual = slotEl.scrollHeight;
    if (actual > 0) {
      slotEl.style.maxHeight = actual + 'px';
    }
    // After a brief settle, let content control height naturally
    setTimeout(function () {
      slotEl.style.overflow = '';
      slotEl.style.maxHeight = '';
    }, 400);
  }

  // ── CLOSE BUTTON (inline slots) ──────────────────────────────────
  // Appears after 3s. Collapses the slot DOM space when clicked.
  function addCloseButton(slotEl, slotId, adUnitId, delayMs) {
    setTimeout(function () {
      var btn = document.createElement('button');
      btn.setAttribute('aria-label', 'Close advertisement');
      btn.innerHTML = '&#x2715;';
      btn.style.cssText = [
        'position:absolute',
        'top:4px',
        'right:4px',
        'width:20px',
        'height:20px',
        'border-radius:50%',
        'background:rgba(0,0,0,0.5)',
        'border:none',
        'color:#fff',
        'font-size:10px',
        'cursor:pointer',
        'z-index:9999',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'line-height:1',
        'padding:0',
        'flex-shrink:0',
      ].join(';');
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        e.preventDefault();
        beacon({ event_type: 'close', slot_id: slotId, ad_unit_id: adUnitId || null });
        // Animate collapse
        var h = slotEl.offsetHeight;
        slotEl.style.transition = 'max-height 0.3s ease, opacity 0.3s ease, margin 0.3s ease, padding 0.3s ease';
        slotEl.style.maxHeight = h + 'px';
        slotEl.style.opacity = '1';
        slotEl.style.overflow = 'hidden';
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            slotEl.style.maxHeight = '0';
            slotEl.style.opacity = '0';
            slotEl.style.marginTop = '0';
            slotEl.style.marginBottom = '0';
            slotEl.style.paddingTop = '0';
            slotEl.style.paddingBottom = '0';
          });
        });
        setTimeout(function () { slotEl.style.display = 'none'; }, 350);
      });
      if (getComputedStyle(slotEl).position === 'static') {
        slotEl.style.position = 'relative';
      }
      slotEl.appendChild(btn);
    }, delayMs || 3000);
  }

  // ── FOOTER STICKY BAR ────────────────────────────────────────────
  var _footerUsed = false;
  function createFooterBar(demand, slotId) {
    if (_footerUsed) return;
    _footerUsed = true;
    var item = demand[0];
    if (!item) return;

    var collapsed = false;
    var wrap; // forward ref for collapse toggle

    // Outer bar — fixed at bottom, no inline padding
    var bar = document.createElement('div');
    bar.id = 'tv-footer-bar';
    bar.style.cssText = [
      'position:fixed',
      'bottom:0',
      'left:0',
      'right:0',
      'width:100%',
      'z-index:2147483645',
      'background:#fff',
      'box-shadow:0 -2px 10px rgba(0,0,0,0.18)',
      'transform:translateY(100%)',
      'transition:transform 0.35s cubic-bezier(0.4,0,0.2,1)',
      'overflow:hidden',
      'box-sizing:border-box',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    ].join(';');

    // ── Header strip: label + collapse + close ───────────────────
    var header = document.createElement('div');
    header.style.cssText = [
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'padding:3px 8px 3px 10px',
      'background:#f7f7f7',
      'border-bottom:1px solid #e8e8e8',
      'min-height:24px',
      'box-sizing:border-box',
    ].join(';');

    var lbl = document.createElement('span');
    lbl.textContent = 'Advertisement';
    lbl.style.cssText = 'font-size:9px;color:#bbb;text-transform:uppercase;letter-spacing:0.07em;user-select:none;';
    header.appendChild(lbl);

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;align-items:center;gap:2px;';

    // Shared button style
    var btnBase = 'background:none;border:none;cursor:pointer;padding:3px 7px;border-radius:4px;line-height:1;font-size:12px;color:#666;';

    // Minimize / expand toggle
    var collapseBtn = document.createElement('button');
    collapseBtn.setAttribute('aria-label', 'Minimize advertisement');
    collapseBtn.title = 'Minimize';
    collapseBtn.innerHTML = '&#x25BC;'; // ▼
    collapseBtn.style.cssText = btnBase;
    collapseBtn.addEventListener('mouseover', function () { collapseBtn.style.background = '#eee'; });
    collapseBtn.addEventListener('mouseout',  function () { collapseBtn.style.background = 'none'; });
    collapseBtn.addEventListener('click', function () {
      collapsed = !collapsed;
      wrap.style.display = collapsed ? 'none' : '';
      collapseBtn.innerHTML  = collapsed ? '&#x25B2;' : '&#x25BC;'; // ▲ or ▼
      collapseBtn.title      = collapsed ? 'Expand' : 'Minimize';
      collapseBtn.setAttribute('aria-label', collapsed ? 'Expand advertisement' : 'Minimize advertisement');
    });
    btnRow.appendChild(collapseBtn);

    // Close / dismiss button
    var closeBtn = document.createElement('button');
    closeBtn.setAttribute('aria-label', 'Close advertisement');
    closeBtn.title = 'Close';
    closeBtn.innerHTML = '&#x2715;'; // ✕
    closeBtn.style.cssText = btnBase + 'font-weight:700;';
    closeBtn.addEventListener('mouseover', function () { closeBtn.style.background = '#eee'; });
    closeBtn.addEventListener('mouseout',  function () { closeBtn.style.background = 'none'; });
    closeBtn.addEventListener('click', function () {
      beacon({ event_type: 'close', slot_id: slotId, ad_unit_id: item.ad_unit_id || null, partner_slug: item.source || null });
      bar.style.transform = 'translateY(100%)';
      setTimeout(function () { if (bar.parentNode) bar.parentNode.removeChild(bar); }, 400);
    });
    btnRow.appendChild(closeBtn);

    header.appendChild(btnRow);
    bar.appendChild(header);

    // ── Ad content area ──────────────────────────────────────────
    wrap = document.createElement('div');
    wrap.style.cssText = [
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'width:100%',
      'max-height:60px',      // cap so tall iframes don't blow out the bar
      'overflow:hidden',
      'box-sizing:border-box',
      'padding:4px 8px',
    ].join(';');
    bar.appendChild(wrap);

    document.body.appendChild(bar);

    // Inject ad
    if (item.type === 'direct') {
      renderDirectInto(wrap, item);
    } else {
      renderNetworkInto(wrap, item);
    }

    // Slide up after 1.5s (let page settle first)
    setTimeout(function () {
      bar.style.transform = 'translateY(0)';
      beacon({ event_type: 'impression', slot_id: slotId, ad_unit_id: item.ad_unit_id || null, partner_slug: item.source || null, position: 'footer' });
      trackViewability(bar, slotId, item.ad_unit_id || null, item.source || null);
      trackClicks(bar, slotId, item.ad_unit_id || null, item.source || null);
    }, 1500);
  }

  // ── DIRECT AD RENDERER ───────────────────────────────────────────
  function renderDirectInto(container, ad) {
    var w = parseInt(ad.size_width, 10) || 300;

    // Outstream / video
    if ((ad.ad_type === 'outstream' || ad.ad_type === 'inbanner_video') && ad.video_url) {
      var vidWrap = document.createElement('div');
      vidWrap.style.cssText = 'position:relative;max-width:' + w + 'px;margin:0 auto;background:#000;border-radius:8px;overflow:hidden;';
      var vid = document.createElement('video');
      vid.src = ad.video_url;
      if (ad.video_thumbnail) vid.poster = ad.video_thumbnail;
      vid.muted = true;
      vid.loop = false;
      vid.playsInline = true;
      vid.preload = 'metadata';
      vid.style.cssText = 'width:100%;display:block;cursor:pointer;';
      vid.addEventListener('click', function () {
        if (ad.destination_url) window.open(ad.destination_url, '_blank', 'noopener');
      });
      var muteBtn = document.createElement('button');
      muteBtn.innerHTML = '🔇';
      muteBtn.style.cssText = 'position:absolute;bottom:8px;left:8px;width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,0.55);border:none;color:#fff;font-size:14px;cursor:pointer;padding:0;z-index:10;';
      muteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        vid.muted = !vid.muted;
        muteBtn.innerHTML = vid.muted ? '🔇' : '🔊';
      });
      vidWrap.appendChild(vid);
      vidWrap.appendChild(muteBtn);
      if (ad.headline) {
        var cap = document.createElement('div');
        cap.style.cssText = 'padding:8px 12px;background:#fff;font-family:sans-serif;';
        cap.innerHTML = '<p style="font-weight:700;font-size:13px;color:#111;margin:0 0 4px;">' + ad.headline + '</p>' +
          (ad.cta_text ? '<span style="display:inline-block;background:#d1382c;color:#fff;font-size:11px;font-weight:600;padding:3px 10px;border-radius:4px;cursor:pointer;">' + ad.cta_text + '</span>' : '');
        vidWrap.appendChild(cap);
      }
      container.appendChild(vidWrap);
      // Autoplay on 50% visibility
      if ('IntersectionObserver' in window) {
        var vio = new IntersectionObserver(function (entries) {
          entries.forEach(function (e) {
            if (e.intersectionRatio >= 0.5) vid.play().catch(function () {});
            else vid.pause();
          });
        }, { threshold: [0, 0.5] });
        vio.observe(vidWrap);
      } else {
        vid.play().catch(function () {});
      }
      return;
    }

    // Image / native
    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'max-width:' + w + 'px',
      'margin:0 auto',
      'border:1px solid #e5e7eb',
      'border-radius:8px',
      'overflow:hidden',
      'background:#fff',
      'cursor:pointer',
      'font-family:-apple-system,BlinkMacSystemFont,sans-serif',
    ].join(';');
    if (ad.image_url) {
      var img = document.createElement('img');
      img.src = ad.image_url;
      img.alt = '';
      img.style.cssText = 'width:100%;display:block;';
      wrap.appendChild(img);
    }
    if (ad.headline || ad.description || ad.cta_text) {
      var info = document.createElement('div');
      info.style.cssText = 'padding:10px 12px;';
      if (ad.headline) {
        var hl = document.createElement('p');
        hl.textContent = ad.headline;
        hl.style.cssText = 'font-weight:700;font-size:14px;color:#111;margin:0 0 4px;';
        info.appendChild(hl);
      }
      if (ad.description) {
        var desc = document.createElement('p');
        desc.textContent = ad.description;
        desc.style.cssText = 'font-size:12px;color:#666;margin:0 0 8px;';
        info.appendChild(desc);
      }
      if (ad.cta_text) {
        var cta = document.createElement('span');
        cta.textContent = ad.cta_text;
        cta.style.cssText = 'display:inline-block;background:#d1382c;color:#fff;font-size:12px;font-weight:600;padding:5px 12px;border-radius:5px;';
        info.appendChild(cta);
      }
      wrap.appendChild(info);
    }
    wrap.addEventListener('click', function () {
      if (ad.destination_url) window.open(ad.destination_url, '_blank', 'noopener');
    });
    container.appendChild(wrap);
  }

  // ── NETWORK AD RENDERER ──────────────────────────────────────────
  // Executes ad code (may contain inline <script>s) using createContextualFragment
  function renderNetworkInto(container, item) {
    try {
      var range = document.createRange();
      range.selectNode(container);
      container.appendChild(range.createContextualFragment(item.ad_code));
    } catch (e) {
      try { container.innerHTML = item.ad_code; } catch (e2) {}
    }
  }

  // ── FILL DETECTION ───────────────────────────────────────────────
  function isFilled(el) {
    if (el.querySelector('iframe')) return el.querySelector('iframe').offsetHeight > 10;
    if (el.querySelector('ins[style]')) return true;
    if (el.querySelector('img[src]')) return el.querySelector('img[src]').offsetHeight > 10;
    return el.offsetHeight > 20;
  }

  // ── WATERFALL ────────────────────────────────────────────────────
  function runWaterfall(slotEl, demand, i, slotId, pos, w, h) {
    if (i >= demand.length) {
      releaseSpace(slotEl);
      beacon({ event_type: 'unfilled', slot_id: slotId, position: pos });
      return;
    }
    var item = demand[i];

    if (item.type === 'direct') {
      lockSize(slotEl);
      renderDirectInto(slotEl, item);
      beacon({ event_type: 'impression', slot_id: slotId, ad_unit_id: item.ad_unit_id || null, partner_slug: 'direct', position: pos });
      trackViewability(slotEl, slotId, item.ad_unit_id || null, 'direct');
      trackClicks(slotEl, slotId, item.ad_unit_id || null, 'direct');
      addCloseButton(slotEl, slotId, item.ad_unit_id || null, 3000);
      return;
    }

    // Network: inject and check fill after 2.2s
    renderNetworkInto(slotEl, item);
    setTimeout(function () {
      if (isFilled(slotEl)) {
        lockSize(slotEl);
        beacon({ event_type: 'impression', slot_id: slotId, ad_unit_id: item.ad_unit_id || null, partner_slug: item.source || null, position: pos });
        trackViewability(slotEl, slotId, item.ad_unit_id || null, item.source || null);
        trackClicks(slotEl, slotId, item.ad_unit_id || null, item.source || null);
        addCloseButton(slotEl, slotId, item.ad_unit_id || null, 3000);
      } else {
        // Nofill — clear and try next
        slotEl.innerHTML = '';
        beacon({ event_type: 'nofill', slot_id: slotId, ad_unit_id: item.ad_unit_id || null, partner_slug: item.source || null, position: pos });
        runWaterfall(slotEl, demand, i + 1, slotId, pos, w, h);
      }
    }, 2200);
  }

  // ── FILL SLOT ────────────────────────────────────────────────────
  var _slotCounter = 0;

  function fillSlot(slotEl) {
    if (slotEl.dataset.tvFilled === '1') return;
    slotEl.dataset.tvFilled = '1';

    var idx = _slotCounter++;
    var slotId = 'tvs_' + Date.now().toString(36) + '_' + idx;
    var pos = slotEl.dataset.position || slotEl.dataset.tvPosition || 'in_content';
    var w = parseInt(slotEl.dataset.w || slotEl.dataset.width || '300', 10);
    var h = parseInt(slotEl.dataset.h || slotEl.dataset.height || '250', 10);

    // Footer/sticky slots don't reserve inline space
    if (pos !== 'footer' && pos !== 'sticky') {
      reserveSpace(slotEl, h);
    }

    fetch(SERVE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pub_key: PUB_KEY,
        site_url: SITE,
        position: pos,
        width: w,
        height: h,
        fingerprint: fp(),
        slot_id: slotId,
        slot_index: idx,
      }),
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.demand || !data.demand.length) {
          releaseSpace(slotEl);
          beacon({ event_type: 'unfilled', slot_id: slotId, position: pos });
          return;
        }
        // Footer / sticky → sliding bar, not inline
        if (pos === 'footer' || pos === 'sticky') {
          createFooterBar(data.demand, slotId);
          return;
        }
        runWaterfall(slotEl, data.demand, 0, slotId, pos, w, h);
      })
      .catch(function () {
        releaseSpace(slotEl);
      });
  }

  // ── INIT ─────────────────────────────────────────────────────────
  function init() {
    // Find by class (new standard) OR legacy tvp-ad-* IDs (WP theme compat)
    var byClass = document.querySelectorAll('.tv-ad');
    var byId = document.querySelectorAll('[id^="tvp-ad-"]');
    var seen = {};
    var allSlots = [];

    function add(el) {
      var key = el.id || (el.className + el.dataset.position);
      if (!seen[key]) { seen[key] = 1; allSlots.push(el); }
    }
    Array.prototype.forEach.call(byClass, add);
    Array.prototype.forEach.call(byId, function (el) {
      // Inject class + position attributes for legacy ID-based slots
      if (!el.classList.contains('tv-ad')) {
        var id = el.id; // e.g. tvp-ad-single-top
        var posMap = {
          'tvp-ad-single-top': 'in_content',
          'tvp-ad-single-bottom': 'in_content',
          'tvp-ad-sidebar-top': 'sidebar_top',
          'tvp-ad-sidebar-bottom': 'sidebar_bottom',
          'tvp-ad-footer': 'footer',
        };
        if (!el.dataset.position) el.dataset.position = posMap[id] || 'in_content';
        el.classList.add('tv-ad');
      }
      add(el);
    });

    if (!allSlots.length) return;

    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { fillSlot(e.target); io.unobserve(e.target); }
        });
      }, { rootMargin: '600px 0px' });
      allSlots.forEach(function (s) { io.observe(s); });
    } else {
      allSlots.forEach(fillSlot);
    }
  }

  // Run after page load so we don't compete with publisher content
  if (document.readyState === 'complete') {
    init();
  } else {
    window.addEventListener('load', init);
  }
})();
