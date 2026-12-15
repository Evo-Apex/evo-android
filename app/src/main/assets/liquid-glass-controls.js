/*
 * Evo Android Liquid Glass Controls — vanilla JS control enhancers built on
 * EvoLiquidGlass (single shared WebGL2 optical engine).
 *
 * Covers:
 * - GlassLens: bottom tabbar (#tabs) & all segmented controls (.segsw, .evo-range, .rs-seg, .wtabs, .wmodes)
 * - GlassButton: tinted WebGL2 optical buttons with GLOW, LIGHT, PULL, COHESION & async pulse
 * - GlassSwitch: interactive drag/flick refracting switch (.ss-sw)
 * - GlassCheckbox: permanent refracting glass cap checkbox (.panel-box)
 * - GlassRangeLens: velocity-stretched refracting loupe while scrubbing RP chart (.evo-chart-slider)
 * - GlassInput: frosted input styling, droplet clear button & INPUT_SHAKE validation feedback
 * - GlassSurface / Toast: swipe-to-dismiss glass toast & touch-origin choice glow
 */
(() => {
  "use strict";

  const G = window.EvoLiquidGlass;
  if (!G) return;

  const {
    PULL,
    SPRINGS,
    INPUT_SHAKE,
    sliderOptics,
    scaleOptics,
    pressedLens,
    lerp,
    clamp,
    mixRgb,
    rubberBand,
    stepSpring,
    isVisibleColor,
    roundRectPath,
    getGlassEngine,
  } = G;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  /* ── Shared /icons.svg sprite cache for crisp GlassLens SVG refraction ── */
  const iconSymbols = new Map();
  const svgImageCache = new Map();
  let iconsLoaded = false;
  let iconsLoading = false;
  let iconsFailed = false;
  const iconWaiters = new Set();

  function loadIconSprite() {
    if (iconsLoaded || iconsLoading || iconsFailed) return;
    iconsLoading = true;
    fetch("/icons.svg")
      .then((res) => (res.ok ? res.text() : ""))
      .then((xml) => {
        if (!xml) {
          iconsFailed = true;
          iconWaiters.clear();
          return;
        }
        const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
        for (const sym of doc.querySelectorAll("symbol[id]")) {
          iconSymbols.set(sym.id, {
            viewBox: sym.getAttribute("viewBox") || "0 0 24 24",
            inner: sym.innerHTML,
          });
        }
        iconsLoaded = true;
        for (const cb of iconWaiters) cb();
        iconWaiters.clear();
      })
      .catch(() => {
        iconsFailed = true;
        iconWaiters.clear();
      });
  }

  function drawSvgElement(ctx, el, color, x, y, w, h, redraw) {
    const use = el.querySelector("use");
    const href = use ? use.getAttribute("href") || use.getAttribute("xlink:href") || "" : "";
    let cacheKey = "";
    let svgMarkup = "";

    if (href) {
      const hash = href.indexOf("#");
      const symbolId = hash >= 0 ? href.slice(hash + 1) : href;
      const sym = iconSymbols.get(symbolId);
      if (!sym) {
        if (!iconsLoaded && !iconsFailed) {
          iconWaiters.add(redraw);
          loadIconSprite();
        }
        return;
      }
      cacheKey = `sym:${symbolId}:${color}`;
      svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${sym.viewBox}" width="${Math.ceil(w)}" height="${Math.ceil(h)}" fill="${color}" color="${color}">${sym.inner}</svg>`;
    } else {
      const clone = el.cloneNode(true);
      clone.removeAttribute("class");
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(Math.ceil(w)));
      clone.setAttribute("height", String(Math.ceil(h)));
      clone.style.color = color;
      svgMarkup = new XMLSerializer().serializeToString(clone);
      cacheKey = `raw:${svgMarkup}:${color}`;
    }

    let img = svgImageCache.get(cacheKey);
    if (!img) {
      if (svgImageCache.size > 160) svgImageCache.clear();
      img = new Image();
      img.onload = redraw;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      svgImageCache.set(cacheKey, img);
    }
    if (img.complete && img.naturalWidth) {
      ctx.drawImage(img, x, y, w, h);
      return true;
    }
    return false;
  }

  /* ── Lifecycle Registry (prevents leaks across SPA route transitions) ── */
  const controllers = new WeakMap();
  const activeSet = new Set();

  function registerController(host, ctrl) {
    controllers.set(host, ctrl);
    activeSet.add(ctrl);
    return ctrl;
  }

  function pruneDetached() {
    for (const ctrl of [...activeSet]) {
      if (!ctrl.host.isConnected) {
        ctrl.destroy();
        activeSet.delete(ctrl);
        controllers.delete(ctrl.host);
      }
    }
  }

  /* ── Shared lightweight spring rAF loop (0 idle frames, zero WebGL blit) ── */
  const springDrivers = new Set();
  let springRaf = 0;
  let springLast = 0;
  function tickSprings(now) {
    springRaf = 0;
    if (document.hidden) {
      springLast = 0;
      return;
    }
    const dt = springLast ? Math.min((now - springLast) / 1000, 1 / 30) : 1 / 60;
    springLast = now;
    let alive = false;
    for (const fn of [...springDrivers]) {
      if (fn(dt)) alive = true;
      else springDrivers.delete(fn);
    }
    if (alive) springRaf = requestAnimationFrame(tickSprings);
    else springLast = 0;
  }
  function driveSpring(fn) {
    springDrivers.add(fn);
    if (!springRaf && !document.hidden) springRaf = requestAnimationFrame(tickSprings);
    return () => {
      springDrivers.delete(fn);
    };
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && springDrivers.size && !springRaf) {
      springRaf = requestAnimationFrame(tickSprings);
    }
  });

  /* ── 1. GlassButton (zero-blit pure-GPU compositor glass + PULL spring) ── */
  const BTN_PRESS_SCALE = 1.038;
  const BTN_MAX_GROW_PX = 4;

  function attachGlassButton(host, opts = {}) {
    const existing = controllers.get(host);
    if (existing) return existing;

    const swell = opts.swell !== false;
    const pull = opts.pull !== false;

    host.dataset.glassHost = "";
    host.dataset.glassReady = "";
    if (opts.kind) host.dataset.glassKind = opts.kind;

    let pressed = false;
    let by = null;
    let stopSpring = null;
    let pulseTimer = 0;
    let movedStr = "";
    let scaledStr = "";
    const px = { x: 0, v: 0 };
    const py = { x: 0, v: 0 };
    const sc = { x: 1, v: 0 };

    const isDisabled = () =>
      host.matches(':disabled, [aria-disabled="true"], .ss-cta-off, .whub-off, .btn-disabled, .evo-busy');

    const step = (dt) => {
      if (reduced.matches) {
        px.x = px.v = py.x = py.v = 0;
        sc.x = 1;
        sc.v = 0;
        if (movedStr) host.style.translate = movedStr = "";
        if (scaledStr) host.style.scale = scaledStr = "";
        stopSpring = null;
        return false;
      }
      const w = Math.max(host.offsetWidth, 1);
      const h = Math.max(host.offsetHeight, 1);
      const size = Math.max(w, h);
      const small = size <= PULL.smallUntil;
      let tx = 0;
      let ty = 0;
      if (by && pull && !isDisabled()) {
        const dx = small ? by.nowX - by.x : by.nowX - clamp(by.nowX, by.cx - w / 2, by.cx + w / 2);
        const dy = small ? by.nowY - by.y : by.nowY - clamp(by.nowY, by.cy - h / 2, by.cy + h / 2);
        const limit = small ? PULL.smallReach + PULL.smallReachPerPx * size : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * size);
        tx = rubberBand(dx, limit, PULL.resistance);
        ty = rubberBand(dy, limit, PULL.resistance);
      }
      const moveSpec = by
        ? { omega: (2 * Math.PI) / (PULL.follow + PULL.followPerPx * size), zeta: 1 }
        : { omega: (2 * Math.PI) / PULL.release, zeta: 1 - PULL.releaseBounce };
      const mx = stepSpring(px, tx, moveSpec, dt);
      const my = stepSpring(py, ty, moveSpec, dt);
      const maxS = 1 + (2 * BTN_MAX_GROW_PX) / size;
      const targetScale = swell && pressed && !isDisabled() ? Math.min(BTN_PRESS_SCALE, maxS) : 1;
      const ms = stepSpring(sc, targetScale, SPRINGS.press, dt);

      const most = small ? PULL.smallStretchMax : PULL.stretchMax;
      const kx = Math.min(most, (PULL.stretch * Math.abs(px.x)) / w + PULL.stretchPerSpeed * Math.abs(px.v));
      const ky = Math.min(most, (PULL.stretch * Math.abs(py.x)) / h + PULL.stretchPerSpeed * Math.abs(py.v));
      const sx = (1 + kx) / Math.sqrt(1 + ky);
      const sy = (1 + ky) / Math.sqrt(1 + kx);

      const hasMove = Math.abs(px.x) > 0.02 || Math.abs(py.x) > 0.02;
      const nextMoved = hasMove ? `${px.x.toFixed(3)}px ${py.x.toFixed(3)}px` : "";
      const even = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4;
      const nextScaled = even
        ? Math.abs(sc.x - 1) < 5e-4 ? "" : sc.x.toFixed(4)
        : `${(sc.x * sx).toFixed(5)} ${(sc.x * sy).toFixed(5)}`;

      if (nextMoved !== movedStr) host.style.translate = movedStr = nextMoved;
      if (nextScaled !== scaledStr) host.style.scale = scaledStr = nextScaled;

      const moving = !!by || pressed || mx || my || ms || hasMove || nextScaled !== "";
      if (!moving) stopSpring = null;
      return moving;
    };

    const wake = () => {
      if (!stopSpring) stopSpring = driveSpring(step);
    };

    const setGlowPoint = (e) => {
      const r = host.getBoundingClientRect();
      host.style.setProperty("--lg-bx", `${(((e.clientX - r.left) / Math.max(r.width, 1)) * 100).toFixed(1)}%`);
      host.style.setProperty("--lg-by", `${(((e.clientY - r.top) / Math.max(r.height, 1)) * 100).toFixed(1)}%`);
    };

    const onMove = (e) => {
      if (!by || e.pointerId !== by.id) return;
      by.nowX = e.clientX;
      by.nowY = e.clientY;
      setGlowPoint(e);
      wake();
    };
    const onUp = (e) => {
      if (by && e.pointerId !== by.id) return;
      by = null;
      pressed = false;
      delete host.dataset.glassPressed;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      wake();
    };
    const onDown = (e) => {
      if (e.button !== 0 || !swell || isDisabled()) return;
      pressed = true;
      setGlowPoint(e);
      host.dataset.glassPressed = "";
      if (pull && !reduced.matches) {
        const r = host.getBoundingClientRect();
        by = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          nowX: e.clientX,
          nowY: e.clientY,
          cx: r.left + r.width / 2 - px.x,
          cy: r.top + r.height / 2 - py.x,
        };
      }
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp, { passive: true });
      window.addEventListener("pointercancel", onUp, { passive: true });
      if (host.matches(".paiquan-link-primary, .evo-cta, .evo-hm-scan, .ss-cta, .rbig-on, .qbig-on")) {
        navigator.vibrate?.(8);
      }
      wake();
    };

    host.addEventListener("pointerdown", onDown, { passive: true });

    const ctrl = {
      host,
      refresh() {},
      pulse() {
        if (!swell || isDisabled() || reduced.matches) return;
        host.style.setProperty("--lg-bx", "50%");
        host.style.setProperty("--lg-by", "50%");
        host.dataset.glassPulsing = "";
        sc.v += 1.45;
        clearTimeout(pulseTimer);
        pulseTimer = window.setTimeout(() => delete host.dataset.glassPulsing, 320);
        wake();
      },
      destroy() {
        stopSpring?.();
        stopSpring = null;
        clearTimeout(pulseTimer);
        host.removeEventListener("pointerdown", onDown);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (movedStr) host.style.translate = "";
        if (scaledStr) host.style.scale = "";
        host.style.removeProperty("--lg-bx");
        host.style.removeProperty("--lg-by");
        delete host.dataset.glassPressed;
        delete host.dataset.glassPulsing;
        delete host.dataset.glassReady;
        delete host.dataset.glassHost;
        delete host.dataset.glassKind;
      },
    };
    return registerController(host, ctrl);
  }

  /* ── 2. GlassLens (travelling refracting lens for #tabs & segmented controls) ── */
  const OPTION_UNITS = 80;
  const LENS_OPTICS = (OPTION_UNITS * 1.35) / 120;
  const TRAVEL_W = 0.12;
  const TRAVEL_H = 0.35;
  const SLIDE_SPRING = { omega: 15, zeta: 0.82 };
  const LENS_OPEN = { omega: 16, zeta: 0.6 };
  const LENS_CLOSE = { omega: 15, zeta: 0.74 };
  const HOLD_MOUSE_MS = 105;
  const HOLD_TOUCH_MS = 220;
  const GRACE_MS = 75;

  function cornerOf(el, w, h) {
    const v = getComputedStyle(el).borderTopLeftRadius;
    return v.endsWith("%") ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0;
  }

  function paintOptions(back, front, root, items, selectedColor, through, redraw, skipRootBg) {
    const o = root.getBoundingClientRect();
    const ox = o.left + root.clientLeft;
    const oy = o.top + root.clientTop;
    let complete = true;
    let lang;
    try {
      lang = Intl.getCanonicalLocales(document.documentElement.lang)[0];
    } catch {}

    const rs = getComputedStyle(root);
    const rw = root.clientWidth || o.width;
    const rh = root.clientHeight || o.height;
    const rRad = Math.min(parseFloat(rs.borderTopLeftRadius) || 0, rw / 2, rh / 2);
    if (!skipRootBg && isVisibleColor(rs.backgroundColor)) {
      roundRectPath(back, 0, 0, rw, rh, rRad);
      back.fillStyle = rs.backgroundColor;
      back.fill();
    }

    const walk = (el) => {
      if (el instanceof HTMLCanvasElement || el.hasAttribute("data-lg-owned")) return;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return;
      const r = el.getBoundingClientRect();
      const x = r.left - ox;
      const y = r.top - oy;
      if (el instanceof SVGSVGElement) {
        if (r.width < 1 || r.height < 1) return;
        const okBack = drawSvgElement(back, el, skipRootBg ? st.color : through(st.color), x, y, r.width, r.height, redraw);
        const okFront = drawSvgElement(front, el, selectedColor, x, y, r.width, r.height, redraw);
        if (!okBack || !okFront) complete = false;
        return;
      }
      for (const n of el.childNodes) {
        if (n instanceof Element) walk(n);
        else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(n);
          const m = range.getBoundingClientRect();
          if (m.width < 1) continue;
          const raw = n.textContent.trim();
          const text =
            st.textTransform === "uppercase"
              ? raw.toLocaleUpperCase(lang)
              : st.textTransform === "lowercase"
                ? raw.toLocaleLowerCase(lang)
                : raw;
          for (const [ctx, col] of [[back, skipRootBg ? st.color : through(st.color)], [front, selectedColor]]) {
            ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
            if ("letterSpacing" in ctx) ctx.letterSpacing = st.letterSpacing === "normal" ? "0px" : st.letterSpacing;
            ctx.textAlign = "left";
            ctx.textBaseline = "alphabetic";
            const mt = ctx.measureText(text);
            const ascent = mt.fontBoundingBoxAscent || parseFloat(st.fontSize) * 0.8;
            const descent = mt.fontBoundingBoxDescent || parseFloat(st.fontSize) * 0.2;
            ctx.fillStyle = col;
            ctx.fillText(text, m.left - ox, m.top - oy + (m.height - ascent - descent) / 2 + ascent);
          }
        }
      }
    };
    for (const item of items) walk(item);
    return complete;
  }

  function attachGlassLens(root, opts) {
    const existing = controllers.get(root);
    if (existing) {
      existing.check();
      return existing;
    }
    const engine = getGlassEngine();
    if (!engine) return null;

    loadIconSprite();
    const warmIcons = () => {
      const svgs = root.querySelectorAll("svg");
      if (!svgs.length) return;
      const scratch = document.createElement("canvas");
      scratch.width = scratch.height = 1;
      const sctx = scratch.getContext("2d");
      if (!sctx) return;
      for (const svg of svgs) {
        const col = getComputedStyle(svg).color || "#ffffff";
        drawSvgElement(sctx, svg, col, 0, 0, 24, 24, () => {});
        drawSvgElement(sctx, svg, "rgba(255, 255, 255, 0.92)", 0, 0, 24, 24, () => {});
        drawSvgElement(sctx, svg, "rgba(15, 23, 42, 0.86)", 0, 0, 24, 24, () => {});
        drawSvgElement(sctx, svg, "rgb(108, 150, 209)", 0, 0, 24, 24, () => {});
        drawSvgElement(sctx, svg, "rgb(61, 108, 179)", 0, 0, 24, 24, () => {});
      }
    };
    if (iconsLoaded) warmIcons();
    else if (!iconsFailed) iconWaiters.add(warmIcons);

    const pill = document.createElement("span");
    pill.setAttribute("aria-hidden", "true");
    pill.setAttribute("data-lg-owned", "");
    pill.setAttribute("data-glass-highlight", "");
    pill.className = opts.pillClass || "lg-lens-pill";

    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-lg-owned", "");
    canvas.className = "lg-lens-canvas";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    root.dataset.glassLensHost = "";
    root.prepend(pill);
    root.append(canvas);

    let target = null;
    let active = false;
    let pressed = false;
    let finger = -1;
    let byKey = false;
    let dragX = null;
    let dragY = null;
    let apart = false;
    let leaving = false;
    let restAlpha = 0.09;
    let lastActiveEl = null;
    let lastTheme = "";
    let lastPaintKey = "";
    let paintEpoch = 0;
    let holdTimer = 0;
    let graceTimer = 0;
    let fade = null;
    let color = [0.14, 0.2, 0.27];
    let surface = [0.043, 0.059, 0.09];
    let selectedColor = "#0b0f17";
    let track = [0.06, 0.09, 0.13];

    const mx = { x: 0, v: 0 };
    const my = { x: 0, v: 0 };
    const mw = { x: 0, v: 0 };
    const mh = { x: 0, v: 0 };
    const mr = { x: 0, v: 0 };
    const press = { x: 0, v: 0 };
    const bud = { x: 1, v: 0 };

    const luminance = (c) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const reads = (css) => {
      const c = engine.resolveColor(css);
      const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])));
      const b = luminance(track);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const through = (own) => (reads(selectedColor) >= Math.min(reads(own), 3.5) ? selectedColor : own);

    const place = (b) => {
      mx.x = b.x;
      my.x = b.y;
      mw.x = b.w;
      mh.x = b.h;
      mr.x = b.r ?? Math.min(b.w, b.h) / 2;
      mx.v = my.v = mw.v = mh.v = mr.v = 0;
    };

    const getItems = () => [...root.querySelectorAll(opts.itemSelector)];
    const getActiveItem = () => root.querySelector(opts.activeSelector);

    const optionBoxes = () => {
      const a = root.getBoundingClientRect();
      const ax = a.left + root.clientLeft;
      const ay = a.top + root.clientTop;
      return getItems().map((el) => {
        const b = el.getBoundingClientRect();
        return { el, x: b.left - ax + b.width / 2, y: b.top - ay + b.height / 2, w: b.width, h: b.height };
      });
    };

    const nearest = (x, y, list = optionBoxes()) => {
      let best = null;
      let d = Infinity;
      for (const o of list) {
        const dd = Math.abs(o.x - x) + (y !== null && y !== undefined ? Math.abs(o.y - y) * 3 : 0);
        if (dd < d) {
          d = dd;
          best = o;
        }
      }
      return best;
    };

    const placePill = (b) => {
      if (!b) {
        pill.style.opacity = "0";
        return;
      }
      pill.style.left = `${(b.x - b.w / 2).toFixed(2)}px`;
      pill.style.top = `${(b.y - b.h / 2).toFixed(2)}px`;
      pill.style.width = `${b.w.toFixed(2)}px`;
      pill.style.height = `${b.h.toFixed(2)}px`;
      pill.style.borderRadius = b.r === null ? "999px" : `${b.r}px`;
      pill.style.opacity = "";
    };

    const stop = () => {
      active = false;
      press.x = press.v = 0;
      apart = leaving = false;
      bud.x = 1;
      bud.v = 0;
      if (canvas.width && canvas.height) ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.style.opacity = "0";
      fade?.cancel();
      fade = null;
      if (target) {
        place(target);
        placePill(target);
      }
      delete root.dataset.glassMoving;
      delete root.dataset.glassTraveling;
      view.dirty = true;
      setTimeout(() => {
        const el = getActiveItem();
        if (!active && el) selectedColor = getComputedStyle(el).color;
      }, 260);
    };

    const start = () => {
      if (active || !target) return;
      canvas.style.opacity = "1";
      place(target);
      active = true;
    };

    const view = {
      canvas,
      ctx,
      dirty: false,
      visible: false,
      step(dt, still) {
        if (!active || !target) return false;
        if (still) {
          stop();
          return false;
        }
        let goal = target;
        const dragging = dragX !== null;
        if (dragging) {
          const all = optionBoxes();
          const near = nearest(dragX, dragY, all);
          if (near && all.length) {
            const rowItems = all.filter((o) => Math.abs(o.y - near.y) < near.h * 0.5);
            const xs = (rowItems.length ? rowItems : all).map((o) => o.x);
            goal = { x: clamp(dragX, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r };
          }
        } else if (apart) {
          goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r };
        }
        const spring = dragging ? SPRINGS.drag : SLIDE_SPRING;
        const a = stepSpring(mx, goal.x, spring, dt);
        const b = stepSpring(my, goal.y, spring, dt);
        const c = stepSpring(mw, goal.w, spring, dt);
        const d = stepSpring(mh, goal.h, spring, dt);
        const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt);
        const dist = Math.hypot(mx.x - goal.x, my.x - goal.y);
        const speed = Math.hypot(mx.v, my.v);
        const traveling = !dragging && (dist > target.w * 0.06 || speed > 55);
        const open = pressed || traveling || apart;
        if (!open || leaving) delete root.dataset.glassTraveling;
        else if ("glassMoving" in root.dataset) root.dataset.glassTraveling = "";
        const e = stepSpring(press, open ? 1 : 0, open ? LENS_OPEN : LENS_CLOSE, dt);
        const g = stepSpring(bud, leaving ? 0 : 1, LENS_OPEN, dt);
        if (leaving && bud.x < 0.02) {
          stop();
          return false;
        }
        const aligned = dist <= 1.2 && Math.abs(mw.x - goal.w) <= 1.2 && Math.abs(mh.x - goal.h) <= 1.2;
        const landed =
          !open &&
          !leaving &&
          aligned &&
          !a &&
          !b &&
          !c &&
          !d &&
          !f &&
          Math.abs(press.x) < 0.015 &&
          Math.abs(press.v) < 0.12;
        if (landed) {
          press.x = press.v = 0;
        }
        const moving = !landed && (a || b || c || d || e || f || g);
        if (!moving && !pressed && !apart && !engine.lit(view)) stop();
        return moving;
      },
      lens() {
        if (!active || !target) return null;
        const s = clamp(bud.x, 0, 1.15);
        if (s < 0.02) return null;
        const p = clamp(press.x, -0.1, 1.15);
        const pc = clamp(press.x);
        const frost = 1 - pc;
        const padX = 18;
        const tall = Math.max(target.h, mh.x);
        const padTop = Math.round(tall * 0.3 + 6);
        const padBottom = Math.round(tall * 1.05 + 8);
        const box = root.getBoundingClientRect();
        const rw = root.clientWidth || root.offsetWidth;
        const rh = root.clientHeight || root.offsetHeight;
        const unit = (mh.x / OPTION_UNITS) * s;
        const swellH = 1 + TRAVEL_H * p;
        const hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s;
        const hy = (mh.x / 2) * swellH * s;
        const bevel = lerp(OPTION_UNITS * 0.42, 62 * LENS_OPTICS, pc);
        const isPill = target.r === null;
        const radius = isPill ? 999 : Math.min(mr.x * swellH * s, hx, hy);

        const baseLens = {
          left: -padX,
          top: -padTop,
          width: rw + 2 * padX,
          height: rh + padTop + padBottom,
          unit,
          cx: padX + mx.x,
          cy: padTop + my.x,
          hx,
          hy,
          radius,
          bodyX: 0,
          bevel: isPill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
          band: isPill ? undefined : bevel * 0.35,
          shadow: 0.12 * lerp(0.55, 1, pc) * (opts.translucent ? pc : 1),
          shadowSoftness: 34 * LENS_OPTICS * lerp(0.6, 1, pc),
          shadowOffset: 22 * LENS_OPTICS * lerp(0.5, 1, pc),
          strength: pc,
          color,
          surface,
          edgeClear: 0,
          cursorLight: true,
          pointerLight: true,
          screenX: box.left + root.clientLeft + mx.x,
          screenY: box.top + root.clientTop + my.x,
        };

        if (opts.translucent) {
          baseLens.glassAlpha = lerp(restAlpha, Math.max(0.05, restAlpha * 0.6), pc);
        }

        baseLens.refraction = {
          paint: (back, front) => {
            const items = getItems();
            const activeIdx = items.indexOf(getActiveItem());
            const labels = items.map((el) => el.textContent.trim()).join("|");
            const key = `${back.canvas.width}x${back.canvas.height}|${padX}|${padTop}|${lastTheme}|${selectedColor}|${activeIdx}|${paintEpoch}|${labels}`;
            if (key === lastPaintKey) return false;
            const hadTrav = "glassTraveling" in root.dataset;
            if (!hadTrav) root.dataset.glassTraveling = "";
            let done = true;
            try {
              back.translate(padX, padTop);
              front.translate(padX, padTop);
              done = paintOptions(
                back,
                front,
                root,
                items,
                selectedColor,
                through,
                () => {
                  paintEpoch++;
                  lastPaintKey = "";
                  view.dirty = true;
                  engine.wake();
                },
                opts.translucent,
              );
            } finally {
              if (!hadTrav) delete root.dataset.glassTraveling;
            }
            lastPaintKey = done ? key : "";
          },
          refract: lerp(6, 37, pc) * LENS_OPTICS * lerp(0.06, 1, pc),
          magnify: 0.12 * pc,
          dispersion: 0.12 * pc,
          blurCenter: opts.translucent ? lerp(0.15, 0.6, frost) : lerp(0.35, 4, frost),
          blurEdge: opts.translucent ? lerp(1.0, 1.8, pc) : lerp(2.2, 4, frost),
          frost,
          tintFloor: (opts.tintFloor || 0) * pc,
        };
        return baseLens;
      },
      drawn() {
        if (!active || "glassMoving" in root.dataset) return;
        root.dataset.glassMoving = "";
        root.dataset.glassTraveling = "";
        if (target) placePill(target);
      },
      lost() {
        clearTimeout(holdTimer);
        clearTimeout(graceTimer);
        holdTimer = 0;
        graceTimer = 0;
        lastPaintKey = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        pressed = false;
        finger = -1;
        dragX = dragY = null;
        stop();
      },
    };

    const engineAlive = () => getGlassEngine() === engine && engine.stats().webgl;

    const measure = () => {
      const el = getActiveItem();
      if (!el) return null;
      const a = root.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      if (b.width < 2 || b.height < 2) return null;
      const ax = a.left + root.clientLeft;
      const ay = a.top + root.clientTop;
      const c = engine.resolveColor(getComputedStyle(pill).backgroundColor);
      surface = engine.resolveSurface(root.parentElement);
      track = engine.resolveSurface(root);
      if (opts.translucent) {
        restAlpha = c[3] > 0.01 ? c[3] : 0.09;
        color = restAlpha >= 0.25 ? [1, 1, 1] : [1, 1, 1];
      } else {
        color = mixRgb(c[3] < 0.99 ? track : surface, [c[0], c[1], c[2]], Math.max(c[3], 0.14));
      }
      const wasTrav = "glassTraveling" in root.dataset;
      if (wasTrav) delete root.dataset.glassTraveling;
      selectedColor = getComputedStyle(el).color;
      if (wasTrav) root.dataset.glassTraveling = "";
      lastActiveEl = el;
      lastTheme = document.documentElement.dataset.theme || "";
      const r = opts.pill ? null : cornerOf(el, b.width, b.height);
      const radius = r === null || r >= Math.min(b.width, b.height) / 2 - 0.5 ? null : r;
      return { x: b.left - ax + b.width / 2, y: b.top - ay + b.height / 2, w: b.width, h: b.height, r: radius };
    };

    const sync = (slide) => {
      const old = target;
      const next = measure();
      if (!next) return;
      const same =
        !!old &&
        Math.abs(next.x - old.x) < 0.5 &&
        Math.abs(next.y - old.y) < 0.5 &&
        Math.abs(next.w - old.w) < 0.5 &&
        Math.abs(next.h - old.h) < 0.5 &&
        next.r === old.r;
      if (same) {
        if (!active) placePill(next);
        return;
      }
      if (apart) {
        apart = leaving = false;
        clearTimeout(graceTimer);
        fade?.cancel();
        fade = null;
      }
      if (!slide || byKey || !old || !view.visible || reduced.matches || !engineAlive()) {
        target = next;
        placePill(next);
        if (active && (!pressed || !engineAlive())) stop();
        return;
      }
      if (!pressed && dragX === null && !apart) {
        navigator.vibrate?.(8);
      }
      start();
      target = next;
      root.dataset.glassTraveling = "";
      if ("glassMoving" in root.dataset) placePill(next);
      view.dirty = true;
      engine.wake();
    };

    let downX = 0;
    let downY = 0;
    let moved = false;
    let suppressClick = false;
    let programmaticClick = false;
    const localX = (e) => e.clientX - (root.getBoundingClientRect().left + root.clientLeft);
    const localY = (e) => e.clientY - (root.getBoundingClientRect().top + root.clientTop);

    const appear = () => {
      holdTimer = 0;
      if (!pressed || active || !target || !view.visible || !engineAlive()) return;
      const all = optionBoxes();
      if (!all.length) return;
      const x = dragX ?? downX;
      const y = dragY ?? downY;
      const near = nearest(x, y, all);
      if (!near) return;
      const rowItems = all.filter((o) => Math.abs(o.y - near.y) < near.h * 0.5);
      const xs = (rowItems.length ? rowItems : all).map((o) => o.x);
      place({ x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r });
      bud.x = bud.v = 0;
      press.x = 1;
      press.v = 0;
      apart = active = true;
      canvas.style.opacity = "1";
      dragX = x;
      dragY = y;
      fade = pill.animate([{ opacity: getComputedStyle(pill).opacity }, { opacity: 0 }], { duration: 140, easing: "ease-out", fill: "both" });
      engine.wake();
    };

    const leave = () => {
      graceTimer = 0;
      if (!apart || pressed) return;
      leaving = true;
      fade?.reverse();
      engine.wake();
    };

    const onMove = (e) => {
      if (e.pointerId !== finger) return;
      const x = localX(e);
      const y = localY(e);
      if (!moved && Math.hypot(x - downX, y - downY) < 4) return;
      moved = true;
      dragX = x;
      dragY = y;
      if (holdTimer) {
        clearTimeout(holdTimer);
        appear();
      }
      engine.wake();
    };

    const onUp = (e) => {
      if (e.pointerId !== finger) return;
      finger = -1;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      clearTimeout(holdTimer);
      holdTimer = 0;
      pressed = false;
      if (moved && dragX !== null && e.type === "pointerup") {
        const near = nearest(dragX, dragY);
        if (near && near.el !== getActiveItem()) {
          navigator.vibrate?.(10);
          programmaticClick = true;
          try {
            near.el.click();
          } finally {
            programmaticClick = false;
          }
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 120);
        } else {
          apart = false;
        }
      }
      if (apart) {
        if (e.type === "pointercancel") leave();
        else graceTimer = window.setTimeout(leave, GRACE_MS);
      }
      dragX = dragY = null;
      engine.wake();
    };

    const onDown = (e) => {
      byKey = false;
      if (e.button !== 0 || finger !== -1 || reduced.matches || !target || !view.visible || !engineAlive()) return;
      const item = e.target instanceof Node ? getItems().find((el) => el.contains(e.target)) : null;
      if (!item) return;
      clearTimeout(holdTimer);
      clearTimeout(graceTimer);
      if (leaving) stop();
      pressed = true;
      finger = e.pointerId;
      moved = false;
      downX = localX(e);
      downY = localY(e);
      const isOther = !active && item !== getActiveItem();
      if (isOther) holdTimer = window.setTimeout(appear, e.pointerType === "touch" ? HOLD_TOUCH_MS : HOLD_MOUSE_MS);
      else start();
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp, { passive: true });
      window.addEventListener("pointercancel", onUp, { passive: true });
      engine.wake();
    };

    const onKey = () => {
      byKey = true;
    };
    const onClickCapture = (e) => {
      if (programmaticClick) return;
      if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    };
    root.addEventListener("pointerdown", onDown, { passive: true });
    root.addEventListener("keydown", onKey, { capture: true });
    root.addEventListener("click", onClickCapture, { capture: true });

    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting;
      if (view.visible && !active) sync(false);
    });
    io.observe(root);
    const ro = new ResizeObserver(() => {
      if (!active) sync(false);
    });
    ro.observe(root);

    engine.add(view);
    sync(false);

    const ctrl = {
      host: root,
      sync,
      check() {
        const curEl = getActiveItem();
        const curTheme = document.documentElement.dataset.theme || "";
        if (!target || curEl !== lastActiveEl || curTheme !== lastTheme) {
          sync(curEl !== lastActiveEl && !!lastActiveEl);
        }
      },
      refresh: () => sync(true),
      destroy() {
        engine.remove(view);
        io.disconnect();
        ro.disconnect();
        clearTimeout(holdTimer);
        clearTimeout(graceTimer);
        fade?.cancel();
        root.removeEventListener("pointerdown", onDown);
        root.removeEventListener("keydown", onKey, { capture: true });
        root.removeEventListener("click", onClickCapture, { capture: true });
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        pill.remove();
        canvas.remove();
        delete root.dataset.glassLensHost;
        delete root.dataset.glassMoving;
        delete root.dataset.glassTraveling;
      },
    };
    return registerController(root, ctrl);
  }

  /* ── 3. GlassSwitch (faithful Switch port for .ss-toggle > .ss-sw) ── */
  const SW_TRACK = { w: 137, h: 60 };
  const SW_KNOB = { w: 81, h: 51 };
  const SW_PAD = (SW_TRACK.h - SW_KNOB.h) / 2;
  const SW_MARGIN = { x: 46, top: 38, bottom: 72 };
  const SW_FLICK = { speed: 0.11, window: 80 };

  function attachGlassSwitch(sw) {
    const existing = controllers.get(sw);
    if (existing) return existing;
    const engine = getGlassEngine();
    if (!engine) return null;

    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-lg-owned", "");
    canvas.className = "lg-switch-canvas";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    sw.dataset.glassSwitch = "";
    sw.append(canvas);

    const isOn = () => sw.classList.contains("ss-sw-on");
    let on = isOn();
    const pos = { x: on ? 1 : 0, v: 0 };
    const press = { x: 0, v: 0 };
    let pressed = false;
    let dragPos = null;
    let drag = null;
    let suppressClick = false;
    let programmaticClick = false;
    const hPx = 28;
    const unit = hPx / SW_TRACK.h;
    const wPx = SW_TRACK.w * unit;
    const travel = SW_TRACK.w - SW_KNOB.w - SW_PAD * 2;
    const lensScale = 1.55;

    const view = {
      canvas,
      ctx,
      dirty: true,
      visible: false,
      step(dt, still) {
        const nextOn = isOn();
        if (nextOn !== on && dragPos === null) on = nextOn;
        const target = dragPos ?? (on ? 1 : 0);
        if (still) {
          pos.x = target;
          pos.v = 0;
          press.x = pressed ? 1 : 0;
          press.v = 0;
          return false;
        }
        const travelling = dragPos === null && Math.abs(pos.x - target) > 0.08;
        const a = dragPos !== null ? stepSpring(pos, target, { omega: 40, zeta: 1 }, dt) : stepSpring(pos, target, { omega: 15, zeta: 0.7 }, dt);
        const b = stepSpring(press, pressed || travelling ? 1 : 0, SPRINGS.press, dt);
        return a || b;
      },
      lens() {
        const rect = sw.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return null;
        const surface = engine.resolveSurface(sw.parentElement);
        const accentCss = getComputedStyle(document.documentElement).getPropertyValue("--evo-blue-fill").trim() || "#2266bd";
        const trackCss = getComputedStyle(document.documentElement).getPropertyValue("--evo-track").trim() || "#1e293b";
        const k = (SW_KNOB.h * lensScale) / 120;
        const opt = { ...scaleOptics(sliderOptics, k), refraction: 26, cornerRadius: 999 };
        const l = pressedLens(press.x, SW_KNOB, { w: SW_KNOB.w * lensScale, h: SW_KNOB.h * lensScale }, 1, opt);
        const totalW = (SW_TRACK.w + SW_MARGIN.x * 2) * unit;
        const totalH = (SW_TRACK.h + SW_MARGIN.top + SW_MARGIN.bottom) * unit;
        const cx = (SW_MARGIN.x + SW_PAD + SW_KNOB.w / 2 + pos.x * travel) * unit;
        const cy = (SW_MARGIN.top + SW_TRACK.h / 2) * unit;

        return {
          left: -SW_MARGIN.x * unit,
          top: -SW_MARGIN.top * unit,
          width: totalW,
          height: totalH,
          unit,
          cx,
          cy,
          hx: l.hx * unit,
          hy: l.hy * unit,
          radius: l.radius * unit,
          bodyX: 0,
          bevel: l.bevel,
          shadow: l.shadowOpacity,
          shadowSoftness: l.shadowSoftness,
          shadowOffset: l.shadowOffset,
          strength: l.strength,
          color: [1, 1, 1],
          surface,
          edgeClear: 0,
          refraction: {
            paint: (bg) => {
              const tx = SW_MARGIN.x * unit;
              const ty = SW_MARGIN.top * unit;
              roundRectPath(bg, tx, ty, wPx, hPx, hPx / 2);
              bg.fillStyle = trackCss;
              bg.fill();
              const fillAlpha = clamp(pos.x);
              if (fillAlpha > 0.005) {
                bg.save();
                bg.globalAlpha = fillAlpha;
                roundRectPath(bg, tx, ty, wPx, hPx, hPx / 2);
                bg.fillStyle = accentCss;
                bg.fill();
                bg.restore();
              }
            },
            refract: l.refract,
            magnify: l.mag,
            dispersion: l.disp,
            blurCenter: l.blurCenter,
            blurEdge: l.blurEdge,
            frost: l.frost,
          },
          cursorLight: true,
          pointerLight: true,
          screenX: rect.left + (cx - SW_MARGIN.x * unit),
          screenY: rect.top + hPx / 2,
        };
      },
      drawn() {
        sw.dataset.glassReady = "";
      },
      lost() {
        delete sw.dataset.glassReady;
      },
    };

    const engineAlive = () => getGlassEngine() === engine && engine.stats().webgl;
    const toggleRow = sw.closest(".ss-toggle") || sw;
    const localX = (e) => e.clientX - sw.getBoundingClientRect().left;

    const onDown = (e) => {
      if (e.button !== 0 || drag || !engineAlive()) return;
      try { sw.setPointerCapture(e.pointerId); } catch {}
      pressed = true;
      drag = { id: e.pointerId, startX: localX(e), startPos: on ? 1 : 0, moved: false, trail: [{ x: localX(e), t: e.timeStamp }] };
      engine.wake();
    };
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const x = localX(e);
      drag.trail.push({ x, t: e.timeStamp });
      while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > SW_FLICK.window) drag.trail.shift();
      const dx = x - drag.startX;
      if (!drag.moved && Math.abs(dx) < 3) return;
      drag.moved = true;
      dragPos = clamp(drag.startPos + dx / (travel * unit));
      engine.wake();
    };
    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      pressed = false;
      if (e.type === "pointercancel") {
        dragPos = null;
        engine.wake();
        return;
      }
      if (d.moved) {
        const first = d.trail[0];
        const span = e.timeStamp - first.t;
        const speed = span > 0 && span <= SW_FLICK.window * 2 ? (localX(e) - first.x) / span : 0;
        const next = Math.abs(speed) >= SW_FLICK.speed ? speed > 0 : (dragPos ?? 0) > 0.5;
        dragPos = null;
        if (next !== on) {
          on = next;
          navigator.vibrate?.(10);
          programmaticClick = true;
          try {
            toggleRow.click();
          } finally {
            programmaticClick = false;
          }
        }
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 120);
      } else {
        dragPos = null;
      }
      engine.wake();
    };
    const onClickCapture = (e) => {
      if (programmaticClick) return;
      if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    };

    sw.addEventListener("pointerdown", onDown, { passive: true });
    sw.addEventListener("pointermove", onMove, { passive: true });
    sw.addEventListener("pointerup", onUp, { passive: true });
    sw.addEventListener("pointercancel", onUp, { passive: true });
    sw.addEventListener("click", onClickCapture, true);

    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting;
      if (view.visible) {
        view.dirty = true;
        engine.wake();
      }
    });
    io.observe(sw);
    const mo = new MutationObserver(() => {
      on = isOn();
      view.dirty = true;
      engine.wake();
    });
    mo.observe(sw, { attributes: true, attributeFilter: ["class"] });
    engine.add(view);

    const ctrl = {
      host: sw,
      refresh() {
        on = isOn();
        view.dirty = true;
        engine.wake();
      },
      destroy() {
        engine.remove(view);
        io.disconnect();
        mo.disconnect();
        sw.removeEventListener("pointerdown", onDown);
        sw.removeEventListener("pointermove", onMove);
        sw.removeEventListener("pointerup", onUp);
        sw.removeEventListener("pointercancel", onUp);
        sw.removeEventListener("click", onClickCapture, true);
        canvas.remove();
        delete sw.dataset.glassSwitch;
        delete sw.dataset.glassReady;
      },
    };
    return registerController(sw, ctrl);
  }

  /* ── 4. GlassCheckbox (faithful Checkbox cap port for .panel-box) ── */
  const CB_BOX = 100;
  const CB_MARGIN = { x: 34, top: 34, bottom: 82 };
  const CB_CAP = 1.2;
  const CB_REST_BEND = 0.55;
  const CB_SWELL = 1.18;

  function attachGlassCheckbox(box) {
    const existing = controllers.get(box);
    if (existing) return existing;
    const engine = getGlassEngine();
    if (!engine) return null;

    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-lg-owned", "");
    canvas.className = "lg-checkbox-canvas";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    box.dataset.glassCheckbox = "";
    box.append(canvas);

    const isOn = () => box.classList.contains("panel-on");
    let on = isOn();
    const fill = { x: on ? 1 : 0, v: 0 };
    const press = { x: 0, v: 0 };
    let pressed = false;
    const row = box.closest(".panel-row") || box;

    const view = {
      canvas,
      ctx,
      dirty: true,
      visible: false,
      step(dt, still) {
        on = isOn();
        if (still) {
          fill.x = on ? 1 : 0;
          fill.v = 0;
          press.x = pressed ? 1 : 0;
          press.v = 0;
          return false;
        }
        const a = stepSpring(fill, on ? 1 : 0, { omega: 18, zeta: 1 }, dt);
        const b = stepSpring(press, pressed ? 1 : 0, SPRINGS.press, dt);
        return a || b;
      },
      lens() {
        const sizePx = Math.max(box.offsetWidth || 22, 18);
        const unit = sizePx / CB_BOX;
        const rect = box.getBoundingClientRect();
        const surface = engine.resolveSurface(box.parentElement);
        const wellCss = getComputedStyle(document.documentElement).getPropertyValue("--evo-track").trim() || "#1e293b";
        const accentCss = getComputedStyle(document.documentElement).getPropertyValue("--evo-blue-fill").trim() || "#2266bd";
        const scaled = scaleOptics(sliderOptics, (CB_BOX * CB_CAP * CB_SWELL) / 120);
        const opt = { ...scaled, restRefraction: scaled.refraction * CB_REST_BEND, cornerRadius: 30 * CB_CAP * CB_SWELL };
        const l = pressedLens(press.x, { w: CB_BOX * CB_CAP, h: CB_BOX * CB_CAP }, { w: CB_BOX * CB_CAP * CB_SWELL, h: CB_BOX * CB_CAP * CB_SWELL }, 0, opt);
        const rad = 30 * (l.hy / (CB_BOX / 2));

        return {
          left: -CB_MARGIN.x * unit,
          top: -CB_MARGIN.top * unit,
          width: (CB_BOX + CB_MARGIN.x * 2) * unit,
          height: (CB_BOX + CB_MARGIN.top + CB_MARGIN.bottom) * unit,
          unit,
          cx: (CB_MARGIN.x + CB_BOX / 2) * unit,
          cy: (CB_MARGIN.top + CB_BOX / 2) * unit,
          hx: l.hx * unit,
          hy: l.hy * unit,
          radius: rad * unit,
          bodyX: 0,
          bevel: l.bevel,
          shadow: l.shadowOpacity,
          shadowSoftness: l.shadowSoftness,
          shadowOffset: l.shadowOffset,
          strength: l.strength,
          color: [1, 1, 1],
          surface,
          edgeClear: 0,
          refraction: {
            paint: (bg) => {
              const x = CB_MARGIN.x * unit;
              const y = CB_MARGIN.top * unit;
              const r = 0.3 * sizePx;
              roundRectPath(bg, x, y, sizePx, sizePx, r);
              bg.fillStyle = wellCss;
              bg.fill();
              const p = clamp(fill.x);
              if (p > 0.01) {
                bg.save();
                bg.globalAlpha = p;
                roundRectPath(bg, x, y, sizePx, sizePx, r);
                bg.fillStyle = accentCss;
                bg.fill();
                const cx = x + sizePx / 2;
                const cy = y + sizePx / 2;
                const pts = [[-0.27, 0.02], [-0.08, 0.2], [0.29, -0.2]].map(([px, py]) => [cx + px * sizePx, cy + py * sizePx]);
                const l1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
                const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
                bg.strokeStyle = "#ffffff";
                bg.lineWidth = sizePx * 0.13;
                bg.lineCap = "round";
                bg.lineJoin = "round";
                bg.setLineDash([l1 + l2, l1 + l2]);
                bg.lineDashOffset = (l1 + l2) * (1 - p);
                bg.beginPath();
                bg.moveTo(pts[0][0], pts[0][1]);
                bg.lineTo(pts[1][0], pts[1][1]);
                bg.lineTo(pts[2][0], pts[2][1]);
                bg.stroke();
                bg.restore();
              }
            },
            refract: l.refract,
            magnify: l.mag,
            dispersion: l.disp,
            blurCenter: l.blurCenter,
            blurEdge: l.blurEdge,
            frost: 0,
          },
          cursorLight: true,
          pointerLight: true,
          screenX: rect.left + sizePx / 2,
          screenY: rect.top + sizePx / 2,
        };
      },
      drawn() {
        box.dataset.glassReady = "";
      },
      lost() {
        delete box.dataset.glassReady;
      },
    };

    const engineAlive = () => getGlassEngine() === engine && engine.stats().webgl;
    const onDown = () => {
      if (!engineAlive()) return;
      pressed = true;
      engine.wake();
    };
    const onUp = () => {
      pressed = false;
      if (engineAlive()) engine.wake();
    };
    row.addEventListener("pointerdown", onDown, { passive: true });
    row.addEventListener("pointerup", onUp, { passive: true });
    row.addEventListener("pointercancel", onUp, { passive: true });
    row.addEventListener("pointerleave", onUp, { passive: true });

    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting;
      if (view.visible) {
        view.dirty = true;
        engine.wake();
      }
    });
    io.observe(box);
    const mo = new MutationObserver(() => {
      view.dirty = true;
      engine.wake();
    });
    mo.observe(box, { attributes: true, attributeFilter: ["class"] });
    engine.add(view);

    const ctrl = {
      host: box,
      refresh() {
        view.dirty = true;
        engine.wake();
      },
      destroy() {
        engine.remove(view);
        io.disconnect();
        mo.disconnect();
        row.removeEventListener("pointerdown", onDown);
        row.removeEventListener("pointerup", onUp);
        row.removeEventListener("pointercancel", onUp);
        row.removeEventListener("pointerleave", onUp);
        canvas.remove();
        delete box.dataset.glassCheckbox;
        delete box.dataset.glassReady;
      },
    };
    return registerController(box, ctrl);
  }

  /* ── 5. GlassRangeLens (RP chart scrub loupe inspired by RangeSlider) ── */
  function attachGlassRangeLens(slider) {
    const existing = controllers.get(slider);
    if (existing) return existing;

    const plot = slider.closest(".evo-chart-plot");
    if (!plot) return null;

    const loupe = document.createElement("div");
    loupe.setAttribute("aria-hidden", "true");
    loupe.setAttribute("data-lg-owned", "");
    loupe.className = "lg-range-loupe";
    const valueEl = document.createElement("span");
    valueEl.className = "lg-range-val";
    const deltaEl = document.createElement("span");
    deltaEl.className = "lg-range-delta";
    loupe.append(valueEl, deltaEl);
    plot.append(loupe);

    let active = false;
    let driveEngine = null;
    let stopDrive = null;
    let fallbackRaf = 0;
    let fallbackLast = 0;
    const xSpring = { x: 0, v: 0 };
    const pSpring = { x: 0, v: 0 };
    let stretch = 0;

    const targetFrac = () => {
      const min = Number(slider.min) || 0;
      const max = Number(slider.max) || 1;
      return max > min ? clamp((Number(slider.value) - min) / (max - min)) : 0;
    };

    const syncCopy = () => {
      const card = plot.parentElement?.querySelector(".evo-chart-match");
      const score = card?.querySelector(".evo-chart-score")?.textContent?.trim() || "";
      const delta = card?.querySelector(".evo-chart-delta")?.textContent?.trim() || "";
      valueEl.textContent = score;
      deltaEl.textContent = delta;
    };

    const runStep = (dt) => {
      const width = Math.max(slider.offsetWidth || plot.offsetWidth, 1);
      const goal = targetFrac();
      if (reduced.matches) {
        xSpring.x = goal;
        xSpring.v = 0;
        pSpring.x = active ? 1 : 0;
        pSpring.v = 0;
        stretch = 0;
      } else {
        const moving = stepSpring(xSpring, goal, { omega: 30, zeta: 1 }, dt);
        const speed = xSpring.v * width;
        const targetStretch = clamp(speed * 1.2e-4, -0.07, 0.07);
        stretch += (targetStretch - stretch) * Math.min(1, dt * 18);
        const pressing = stepSpring(pSpring, active ? 1 : 0, SPRINGS.press, dt);
        const lw = loupe.offsetWidth || 88;
        const px = clamp(xSpring.x * width, lw / 2 + 4, Math.max(lw / 2 + 4, width - lw / 2 - 4));
        const pc = clamp(pSpring.x);
        const sx = (0.86 + 0.14 * pSpring.x) * (1 + Math.abs(stretch));
        const sy = (0.86 + 0.14 * pSpring.x) * (1 - Math.abs(stretch) * 0.45);
        loupe.style.opacity = pc > 0.01 ? pc.toFixed(3) : "0";
        loupe.style.transform = `translate3d(${(px - lw / 2).toFixed(2)}px, ${(-6 - 6 * pc).toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        if (!moving && !pressing && Math.abs(stretch) < 1e-4 && !active) {
          stopDrive = null;
          driveEngine = null;
          return false;
        }
        return true;
      }
      const lw = loupe.offsetWidth || 88;
      const px = clamp(xSpring.x * width, lw / 2 + 4, Math.max(lw / 2 + 4, width - lw / 2 - 4));
      loupe.style.opacity = active ? "1" : "0";
      loupe.style.transform = `translate3d(${(px - lw / 2).toFixed(2)}px, -10px, 0)`;
      stopDrive = null;
      driveEngine = null;
      return false;
    };

    const tickFallback = (now) => {
      fallbackRaf = 0;
      const dt = fallbackLast ? Math.min((now - fallbackLast) / 1000, 1 / 30) : 1 / 60;
      fallbackLast = now;
      if (runStep(dt)) fallbackRaf = requestAnimationFrame(tickFallback);
      else fallbackLast = 0;
    };

    const wakeLoupe = () => {
      syncCopy();
      const liveEngine = getGlassEngine();
      if (liveEngine && liveEngine.stats().webgl) {
        if (fallbackRaf) {
          cancelAnimationFrame(fallbackRaf);
          fallbackRaf = 0;
          fallbackLast = 0;
        }
        if (stopDrive && driveEngine === liveEngine) return;
        driveEngine = liveEngine;
        stopDrive = liveEngine.drive(runStep);
      } else {
        stopDrive = null;
        driveEngine = null;
        if (!fallbackRaf) fallbackRaf = requestAnimationFrame(tickFallback);
      }
    };

    const onStart = () => {
      active = true;
      xSpring.x = targetFrac();
      xSpring.v = 0;
      wakeLoupe();
    };
    const onInput = () => {
      if (!active) active = true;
      requestAnimationFrame(wakeLoupe);
    };
    const onEnd = () => {
      active = false;
      wakeLoupe();
    };

    slider.addEventListener("pointerdown", onStart, { passive: true });
    slider.addEventListener("input", onInput, { passive: true });
    slider.addEventListener("pointerup", onEnd, { passive: true });
    slider.addEventListener("pointercancel", onEnd, { passive: true });
    slider.addEventListener("blur", onEnd, { passive: true });

    const ctrl = {
      host: slider,
      refresh: syncCopy,
      destroy() {
        stopDrive?.();
        stopDrive = null;
        driveEngine = null;
        if (fallbackRaf) {
          cancelAnimationFrame(fallbackRaf);
          fallbackRaf = 0;
        }
        slider.removeEventListener("pointerdown", onStart);
        slider.removeEventListener("input", onInput);
        slider.removeEventListener("pointerup", onEnd);
        slider.removeEventListener("pointercancel", onEnd);
        slider.removeEventListener("blur", onEnd);
        loupe.remove();
      },
    };
    return registerController(slider, ctrl);
  }

  /* ── 6. GlassInput (droplet clear button + INPUT_SHAKE validation) ── */
  function shakeElement(el) {
    if (!el || reduced.matches || typeof el.animate !== "function") return;
    el.animate(
      INPUT_SHAKE.x.map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: INPUT_SHAKE.ms, easing: INPUT_SHAKE.ease },
    );
  }

  function attachGlassInput(input) {
    const existing = controllers.get(input);
    if (existing) {
      existing.refresh();
      return existing;
    }

    input.dataset.glassInput = "";
    const parent = input.parentElement;
    const isSyncLabel = !!parent && parent.matches(".evo-sync-form label");
    let clearBtn = null;

    if (isSyncLabel) {
      parent.classList.add("lg-field");
      clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.setAttribute("data-lg-owned", "");
      clearBtn.className = "lg-input-clear";
      clearBtn.setAttribute("aria-label", document.documentElement.lang === "en" ? "Clear" : "清除");
      clearBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';
      parent.append(clearBtn);
      clearBtn.addEventListener("pointerdown", (e) => e.preventDefault());
      clearBtn.addEventListener("click", () => {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
        syncEmpty();
      });
    }

    const syncEmpty = () => {
      const hasVal = input.value.length > 0;
      input.dataset.glassHasValue = hasVal ? "true" : "false";
      if (clearBtn) {
        clearBtn.dataset.open = hasVal ? "true" : "false";
        clearBtn.tabIndex = hasVal ? 0 : -1;
        clearBtn.setAttribute("aria-hidden", hasVal ? "false" : "true");
      }
    };

    const onInvalid = () => {
      shakeElement(isSyncLabel ? parent : input);
      navigator.vibrate?.(18);
    };

    input.addEventListener("input", syncEmpty, { passive: true });
    input.addEventListener("invalid", onInvalid);
    syncEmpty();

    const ctrl = {
      host: input,
      refresh: syncEmpty,
      destroy() {
        input.removeEventListener("input", syncEmpty);
        input.removeEventListener("invalid", onInvalid);
        clearBtn?.remove();
        delete input.dataset.glassInput;
        delete input.dataset.glassHasValue;
      },
    };
    return registerController(input, ctrl);
  }

  /* ── 7. GlassToaster swipe-to-dismiss (#message) ── */
  function attachGlassToast(messageEl) {
    if (!messageEl || controllers.get(messageEl)) return;
    messageEl.dataset.glassToast = "";

    let startY = 0;
    let dy = 0;
    let pid = -1;

    const onDown = (e) => {
      if (e.button !== 0 || messageEl.hidden) return;
      pid = e.pointerId;
      startY = e.clientY;
      dy = 0;
      try { messageEl.setPointerCapture(pid); } catch {}
      messageEl.style.transition = "none";
    };
    const onMove = (e) => {
      if (e.pointerId !== pid) return;
      dy = e.clientY - startY;
      const offset = dy > 0 ? dy : rubberBand(dy, 18, 0.55);
      messageEl.style.setProperty("--lg-toast-y", `${offset.toFixed(1)}px`);
      messageEl.style.opacity = dy > 0 ? String(clamp(1 - dy / 72, 0.25, 1)) : "";
    };
    const onUp = (e) => {
      if (e.pointerId !== pid) return;
      pid = -1;
      messageEl.style.transition = "";
      if (dy > 26) {
        messageEl.hidden = true;
      }
      messageEl.style.removeProperty("--lg-toast-y");
      messageEl.style.opacity = "";
    };

    messageEl.addEventListener("pointerdown", onDown, { passive: true });
    messageEl.addEventListener("pointermove", onMove, { passive: true });
    messageEl.addEventListener("pointerup", onUp, { passive: true });
    messageEl.addEventListener("pointercancel", onUp, { passive: true });

    registerController(messageEl, {
      host: messageEl,
      refresh() {},
      destroy() {
        messageEl.removeEventListener("pointerdown", onDown);
        messageEl.removeEventListener("pointermove", onMove);
        messageEl.removeEventListener("pointerup", onUp);
        messageEl.removeEventListener("pointercancel", onUp);
      },
    });
  }

  /* ── 8. Global touch-origin selection light for choice items (GLOW.select CSS bridge) ── */
  let choiceGlowBound = false;
  function bindChoiceItemGlow() {
    if (choiceGlowBound) return;
    choiceGlowBound = true;
    const ITEM_SEL = '#modal[data-sheet] footer button, .proitem, .ss-tpick, .nx-player-tap, .me-group .me-row[role="button"], .evo-list .evo-row, .gcard, .qopt-t, .plats > .plat';
    let activeItem = null;
    const clearItem = () => {
      if (!activeItem) return;
      const prev = activeItem;
      activeItem = null;
      setTimeout(() => delete prev.dataset.glassLit, 180);
    };
    document.addEventListener("pointerdown", (e) => {
      if (reduced.matches || !(e.target instanceof Element)) return;
      const item = e.target.closest(ITEM_SEL);
      if (!item || item.matches(':disabled, [aria-disabled="true"]')) return;
      const r = item.getBoundingClientRect();
      item.style.setProperty("--lg-px", `${(((e.clientX - r.left) / Math.max(r.width, 1)) * 100).toFixed(1)}%`);
      item.style.setProperty("--lg-py", `${(((e.clientY - r.top) / Math.max(r.height, 1)) * 100).toFixed(1)}%`);
      item.dataset.glassLit = "";
      activeItem = item;
    }, { passive: true, capture: true });
    window.addEventListener("pointerup", clearItem, { passive: true, capture: true });
    window.addEventListener("pointercancel", clearItem, { passive: true, capture: true });
  }

  /* ── Master Sync Entry Point (invoked by runtime.js after render/modal/toast) ── */
  const BUTTON_PULL_SELECTOR = [
    ".evo-cta",
    ".evo-btn2",
    ".evo-hm-scan",
    ".paiquan-link-button",
    ".evo-retry",
    ".rotation-retry",
    ".lookup > .btn",
    ".sched-toggle",
    ".ss-cta",
    ".ss-btn",
    ".ss-btn2",
    ".ss-home-chg",
    ".ss-sheet-x",
    ".nx-sheet-x",
    ".ss-more",
    ".evo-more",
    ".pmore",
    ".me-btn",
    ".proswitch",
    ".lg-picker",
    ".evo-modes > .tab:not([data-mode])",
    ".rbig",
    ".rmini",
    ".qbig",
    ".game-again",
    ".game-back",
    ".whub",
    ".rzoombar",
  ].join(", ");

  const BUTTON_STATIC_SELECTOR = [
    ".prochip",
  ].join(", ");

  const LENS_GROUPS = [
    { sel: ".segsw", itemSelector: ":scope > .segsw-i", activeSelector: ":scope > .segsw-on", pill: true },
    { sel: ".evo-range", itemSelector: ":scope > .langsw-i", activeSelector: ":scope > .langsw-on", pill: true },
    { sel: ".evo-modes", itemSelector: ":scope > .tab[data-mode]", activeSelector: ":scope > .tab[data-mode].tab-on", pill: true },
    { sel: ".ms-ranges", itemSelector: ":scope > .tab", activeSelector: ":scope > .tab-on", pill: true },
    { sel: ".ss-chips", itemSelector: ":scope > .ss-chip", activeSelector: ":scope > .ss-chip-on", pill: true },
    { sel: ".rs-seg", itemSelector: ":scope > .rs-seg-i", activeSelector: ":scope > .rs-seg-on", pill: true },
    { sel: ".wtabs", itemSelector: ":scope > .wtab", activeSelector: ":scope > .wtab-on", pill: true },
    { sel: ".wmodes", itemSelector: ":scope > .wmode", activeSelector: ":scope > .wmode-on", pill: true },
  ];

  function sync(pageRoot, tabbar, modal, backButton, messageEl) {
    pruneDetached();
    bindChoiceItemGlow();

    if (tabbar && tabbar.querySelector("button")) {
      attachGlassLens(tabbar, {
        itemSelector: ":scope > button",
        activeSelector: ':scope > button[aria-current="page"]',
        pill: true,
        translucent: true,
        pillClass: "lg-tab-pill",
      });
    }

    if (backButton && !backButton.hidden) {
      attachGlassButton(backButton, { kind: "fab", pull: true, swell: true });
    }

    if (messageEl) attachGlassToast(messageEl);

    if (modal && modal.open && !modal.hasAttribute("data-sheet")) {
      for (const btn of modal.querySelectorAll("footer > button")) {
        attachGlassButton(btn, { kind: "dialog-action", pull: true, swell: true });
      }
    }

    if (!pageRoot) return;

    for (const grp of LENS_GROUPS) {
      for (const el of pageRoot.querySelectorAll(grp.sel)) {
        attachGlassLens(el, grp);
      }
    }

    for (const btn of pageRoot.querySelectorAll(BUTTON_PULL_SELECTOR)) {
      attachGlassButton(btn, { kind: "action", pull: true, swell: true });
    }

    for (const btn of pageRoot.querySelectorAll(BUTTON_STATIC_SELECTOR)) {
      attachGlassButton(btn, { kind: "chip", pull: false, swell: true });
    }

    const proList = pageRoot.querySelector(".prolist");
    if (proList) {
      let idx = 0;
      for (const item of proList.querySelectorAll(".proitem")) {
        item.style.setProperty("--lg-i", String(Math.min(idx++, 10)));
      }
    }

    for (const sw of pageRoot.querySelectorAll(".ss-sw")) {
      attachGlassSwitch(sw);
    }

    for (const cb of pageRoot.querySelectorAll(".panel-box")) {
      attachGlassCheckbox(cb);
    }

    for (const slider of pageRoot.querySelectorAll(".evo-chart-slider")) {
      attachGlassRangeLens(slider);
    }

    for (const inp of pageRoot.querySelectorAll(".prosearch-in, .lookup > .inp, .ss-search, .evo-sync-form input")) {
      attachGlassInput(inp);
    }
  }

  window.evoGlass = {
    sync,
    pulse(target) {
      const el = typeof target === "string" ? document.querySelector(target) : target;
      const ctrl = el && controllers.get(el);
      if (ctrl?.pulse) ctrl.pulse();
    },
    shake: shakeElement,
    stats() {
      return { ...G.stats(), controllers: activeSet.size };
    },
  };
})();
