/* Android host for the pinned Paiquan Mini Program. */
(() => {
  const config = window.miniProgram;
  const pageRoot = document.querySelector("#page");
  const backButton = document.querySelector("#back");
  const tabbar = document.querySelector("#tabs");
  const modal = document.querySelector("#modal");
  const message = document.querySelector("#message");
  const modules = {};
  const definitions = {};
  const tabPages = new Map();
  const media = matchMedia("(prefers-color-scheme: dark)");
  const stack = [];
  const tabButtons = [];
  const callbacks = new WeakMap();
  const svgNamespace = "http://www.w3.org/2000/svg";

  function icon(name, className) {
    const node = document.createElementNS(svgNamespace, "svg");
    node.setAttribute("class", className ? "evo-icon " + className : "evo-icon");
    node.setAttribute("aria-hidden", "true");
    node.setAttribute("focusable", "false");
    const outline = document.createElementNS(svgNamespace, "use");
    outline.setAttribute("href", "/icons.svg#" + name);
    outline.wxKey = "outline";
    node.append(outline);
    return node;
  }
  window.evoIcon = icon;
  const themeListeners = [];
  const style = document.createElement("style");
  const localStyle = document.createElement("style");
  style.textContent = config.style;
  document.querySelector("#evo-styles").before(style, localStyle);
  let app;
  let queued = false;
  let toastTimer;
  let safeArea = { top: 0, right: 0, bottom: 0, left: 0 };

  function applySafeArea(top, right, bottom, left) {
    const clean = (value) => (Number.isFinite(+value) && +value > 0 ? Math.round(+value * 100) / 100 : 0);
    safeArea = { top: clean(top), right: clean(right), bottom: clean(bottom), left: clean(left) };
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--evo-safe-top", `${safeArea.top}px`);
    rootStyle.setProperty("--evo-safe-right", `${safeArea.right}px`);
    rootStyle.setProperty("--evo-safe-bottom", `${safeArea.bottom}px`);
    rootStyle.setProperty("--evo-safe-left", `${safeArea.left}px`);
  }
  window.onEvoSafeArea = applySafeArea;
  if (window.PaiquanAndroid?.getSafeAreaInsets) {
    const parts = String(window.PaiquanAndroid.getSafeAreaInsets()).split(",");
    if (parts.length === 4) applySafeArea(parts[0], parts[1], parts[2], parts[3]);
  }

  function load(file) {
    if (modules[file]) return modules[file].exports;
    const factory = window.miniModules[file];
    if (!factory) throw new Error("Missing module " + file);
    const module = { exports: {} };
    modules[file] = module;
    const require = (relative) => {
      const url = new URL(relative, location.origin + "/" + file);
      const name = url.pathname.slice(1);
      return load(name.endsWith(".js") ? name : name + ".js");
    };
    const register = (definition) => { definitions[file.slice(0, -3)] = definition; };
    factory(require, module, module.exports, register, register, (definition) => { app = definition; });
    return module.exports;
  }

  function expression(source, scope) {
    const code = source.trim().replace(/^\{\{|\}\}$/g, "").trim();
    try {
      return window.miniExpressions.get(code)(scope);
    } catch {
      return undefined;
    }
  }

  function value(source, scope) {
    if (/^\{\{(?:(?!\}\})[\s\S])*\}\}$/.test(source)) return expression(source, scope);
    return source.replace(/\{\{([\s\S]*?)\}\}/g, (_, code) => expression(code, scope) ?? "");
  }

  function flush() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render();
    });
  }

  function setPath(object, key, value) {
    const parts = key.match(/[^.[\]]+/g);
    for (const part of parts.slice(0, -1)) {
      if (object[part] == null) object[part] = {};
      object = object[part];
    }
    object[parts.at(-1)] = value;
  }

  function selector(scope) {
    const jobs = [];
    const query = {
      in() { return query; },
      select(css) {
        const job = { css };
        jobs.push(job);
        return {
          fields(fields, callback) { Object.assign(job, { fields, callback }); return query; },
          boundingClientRect(callback) { job.callback = callback; return query; },
        };
      },
      exec(callback) {
        requestAnimationFrame(() => {
          const results = jobs.map((job) => {
            const node = (scope?.element || pageRoot).querySelector(job.css);
            const rect = node?.getBoundingClientRect();
            const result = rect ? {
              left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
              width: rect.width, height: rect.height,
              ...(job.fields?.node ? { node } : {}),
            } : null;
            job.callback?.(result);
            return result;
          });
          callback?.(results);
        });
      },
    };
    return query;
  }

  function instantiate(route, args, registration) {
    load(route + ".js");
    const definition = definitions[route];
    const instance = Object.assign({}, definition, definition.methods);
    instance.route = route;
    instance.options = args;
    instance.data = JSON.parse(JSON.stringify(definition.data || {}));
    instance.parts = new Map();
    instance.createSelectorQuery = () => selector(instance);
    instance.selectComponent = (query) => Array.from(instance.parts.values())
      .find((child) => child.element?.isConnected && "#" + child.registration?.id === query) || null;
    instance.triggerEvent = (type, detail) => {
      const listener = instance.registration?.["bind:" + type] || instance.registration?.["bind" + type];
      instance.parent?.[listener]?.({ detail });
    };
    instance.setData = (patch, callback) => {
      for (const [key, value] of Object.entries(patch)) setPath(instance.data, key, value);
      flush();
      if (callback) requestAnimationFrame(() => callback.call(instance));
    };
    if (registration) instance.registration = registration;
    return instance;
  }

  function invoke(instance, name, args) {
    instance?.[name]?.(args);
  }

  function hide(instance, unload) {
    if (!instance) return;
    if (pageRoot.wxOwner === instance) instance.scrollTop = window.scrollY;
    invoke(instance, "onHide");
    for (const child of instance.parts.values()) {
      child.pageLifetimes?.hide?.call(child);
      if (unload) child.lifetimes?.detached?.call(child);
    }
    if (unload) invoke(instance, "onUnload");
  }

  function show(instance, first) {
    flush();
    invoke(instance, "onShow");
    for (const child of instance.parts.values()) child.pageLifetimes?.show?.call(child);
    if (instance.evoRecordsDirty) refreshEvoPage(instance);
    if (first) requestAnimationFrame(() => invoke(instance, "onReady"));
  }

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function changePage(commit, direction) {
    if (!direction || reducedMotion.matches) {
      commit();
      return;
    }
    document.documentElement.dataset.navigation = direction;
    if (direction === "tab") {
      commit();
      queued = false;
      render();
      pageRoot.animate(
        [{ opacity: 0.78, transform: "translateY(3px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: 150, easing: "cubic-bezier(.22, 1, .36, 1)" },
      );
      return;
    }
    if (document.startViewTransition) {
      document.startViewTransition(() => {
        commit();
        queued = false;
        render();
      });
    } else {
      commit();
      pageRoot.animate([{ opacity: .75 }, { opacity: 1 }], { duration: 160 });
    }
  }

  function refreshEvoPage(page) {
    page.evoRecordsDirty = false;
    if (page.route === "pages/me/me") window.refreshEvoProfile?.();
    for (const child of page.parts.values()) {
      if (["evo/components/home/index", "evo/components/overview/index", "evo/components/mystats/index"].includes(child.route)) {
        child.load?.();
      }
    }
    if (page.route === "evo/matches/matches") page.load(1);
    if (page.route === "evo/match/match") page.load();
  }

  window.refreshEvoRecords = () => {
    for (const page of new Set([...tabPages.values(), ...stack])) page.evoRecordsDirty = true;
    if (stack.length) refreshEvoPage(stack.at(-1));
  };

  function navigate(url, tab = false) {
    const uri = new URL(url, location.origin + "/" + (stack.at(-1)?.route || ""));
    const route = uri.pathname.slice(1);
    if (!config.pages.includes(route)) return false;
    const previous = stack.at(-1);
    if (tab && previous?.route === route) {
      scrollTo(0, 0);
      return true;
    }
    const commit = () => {
      if (tab) {
        while (stack.length) {
          const dismissed = stack.pop();
          hide(dismissed, !tabPages.has(dismissed.route));
        }
      } else {
        hide(previous, false);
      }
      let instance = tabPages.get(route);
      const first = !instance;
      if (first) {
        instance = instantiate(route, Object.fromEntries(uri.searchParams));
        if (tab) tabPages.set(route, instance);
      }
      stack.push(instance);
      if (first) invoke(instance, "onLoad", instance.options);
      show(instance, first);
    };
    changePage(commit, previous && (tab ? "tab" : "forward"));
    return true;
  }

  function back(delta = 1) {
    if (stack.length < 2) return false;
    const commit = () => {
      while (delta-- > 0 && stack.length > 1) hide(stack.pop(), true);
      show(stack.at(-1), false);
    };
    changePage(commit, "back");
    return true;
  }

  function children(nodes, scope, owner, prefix) {
    const rendered = [];
    let condition = false;
    nodes.forEach((item, index) => {
      const key = prefix + "." + index;
      if ("text" in item) {
        const node = document.createTextNode(String(value(item.text, scope) ?? ""));
        node.wxKey = key;
        rendered.push(node);
        return;
      }
      const attrs = item.attrs;
      if ("wx:if" in attrs && !("wx:for" in attrs)) {
        condition = Boolean(expression(attrs["wx:if"], scope));
        if (!condition) return;
      } else if ("wx:elif" in attrs) {
        if (condition) return;
        condition = Boolean(expression(attrs["wx:elif"], scope));
        if (!condition) return;
      } else if ("wx:else" in attrs) {
        if (condition) return;
      } else {
        condition = false;
      }
      rendered.push(...element(item, scope, owner, key));
    });
    return rendered;
  }

  function element(item, scope, owner, key, iterated = false) {
    const { tag, attrs, kids } = item;
    if ("wx:for" in attrs && !iterated) {
      let entries = expression(attrs["wx:for"], scope);
      if (typeof entries === "number") entries = Array.from({ length: entries }, (_, index) => index);
      if (!Array.isArray(entries)) return [];
      return entries.flatMap((entry, index) => {
        const childScope = Object.assign({}, scope, {
          [attrs["wx:for-item"] || "item"]: entry,
          [attrs["wx:for-index"] || "index"]: index,
        });
        const property = attrs["wx:key"];
        const id = property === "*this" ? entry : entry?.[property];
        return element(item, childScope, owner, key + ":" + (id ?? index) + "." + index, true);
      });
    }
    if (iterated && "wx:if" in attrs && !expression(attrs["wx:if"], scope)) return [];
    if (tag === "block") return children(kids, scope, owner, key);
    if (tag === "ad") return [];
    const parsed = Object.fromEntries(Object.entries(attrs).map(([name, source]) => [name, value(source, scope)]));
    if (tag === "evo-icon") {
      const glyph = icon(parsed.name, parsed.class);
      glyph.wxKey = key;
      return [glyph];
    }
    const sub = config.screens[owner.route].config.usingComponents?.[tag];
    if (sub) return [component(sub, parsed, owner, key)];

    const tagName = { view: "div", text: "span", image: "img", "scroll-view": "div", picker: "button" }[tag] || tag;
    const node = document.createElement(tagName);
    node.wxKey = key;
    const data = {};
    const handlers = {};
    for (const [name, raw] of Object.entries(parsed)) {
      const event = name.match(/^(bind|catch):?(tap|change|input|confirm|touchstart|touchmove|touchend|touchcancel|scroll|error|load)$/);
      if (event) handlers[event[2]] = { method: raw, stop: event[1] === "catch" };
      if (name.startsWith("data-")) {
        const attr = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
        data[attr] = raw;
      }
      if (name === "style" && raw) {
        node.style.cssText = String(raw).replace(/(-?\d*\.?\d+)rpx\b/g, (_, n) => `calc(${n} * var(--evo-rpx, 0.5px))`);
      }
      if ((name.startsWith("aria-") || ["id", "class", "role", "placeholder", "maxlength", "width", "height", "min", "max", "step"].includes(name)) && raw != null) {
        node.setAttribute(name, raw);
      }
      if (name === "hidden" || name === "disabled") node.toggleAttribute(name, Boolean(raw));
      if (name === "user-select" && raw && raw !== "false") node.setAttribute("data-user-select", "");
    }
    if (tag === "image") {
      if (parsed.src) node.src = asset(parsed.src, owner.route);
      if (parsed.mode === "aspectFit") node.style.objectFit = "contain";
      if (parsed.mode === "aspectFill") node.style.objectFit = "cover";
      if (!parsed.alt) node.alt = "";
    }
    if (tag === "scroll-view") {
      const active = parsed["scroll-x"] ? "overflowX" : "overflowY";
      node.style[active] = "auto";
    }
    if (tag === "input") {
      node.type = ["range", "number", "search"].includes(parsed.type) ? parsed.type : "text";
      node.value = parsed.value ?? "";
    }
    if (tag === "picker") {
      node.type = "button";
      node.classList.add("lg-picker");
      const items = (Array.isArray(parsed.range) ? parsed.range : []).map((option) =>
        String(parsed["range-key"] ? option[parsed["range-key"]] : option)
      );
      const idx = Math.max(0, Math.min(Number(parsed.value ?? 0) || 0, Math.max(items.length - 1, 0)));
      const label = document.createElement("span");
      label.wxKey = key + ".label";
      label.className = "lg-picker-label";
      label.textContent = items[idx] || "";
      node.append(label);
      if (!node.classList.contains("evo-account-select")) {
        const caret = icon("chevron-down", "lg-picker-caret");
        caret.wxKey = key + ".caret";
        node.append(caret);
      }
      node.value = String(idx);
      if (!parsed["aria-label"]) node.setAttribute("aria-label", items[idx] || "");
      node.setAttribute("aria-haspopup", "listbox");
      handlers.picker = { items, index: idx, title: parsed["aria-label"] || items[idx] || "" };
    } else if (tag !== "canvas") {
      node.append(...children(kids, scope, owner, key));
    }
    if (Object.keys(handlers).some((event) => event.startsWith("touch"))) node.dataset.touch = "";
    if (parsed["aria-label"]) node.setAttribute("aria-label", parsed["aria-label"]);
    if (parsed["open-type"] === "share") handlers.share = true;
    if ((handlers.tap || handlers.share) && handlers.tap?.method !== "noop" &&
        !node.matches(".nx-mask, .ss-mask, [data-touch], [disabled], .whub-off, .btn-disabled")) {
      node.dataset.motionPress = "";
    }
    if ((handlers.tap || handlers.share) && !parsed.role && !["a", "button", "input", "select", "dialog"].includes(tagName)) {
      node.setAttribute("role", "button");
      if (!parsed.disabled) node.tabIndex = 0;
      else node.setAttribute("aria-disabled", "true");
    }
    if (owner.route === "pages/home/home" && node.classList.contains("hhero") && owner.data.hero?.image) {
      node.style.setProperty("--rotation-image", 'url("' + asset(owner.data.hero.image, owner.route) + '")');
    }
    callbacks.set(node, { owner, handlers, data });
    if (owner.route === "pages/me/me" && node.classList.contains("me-group")) {
      const firstAction = kids.find(({ tag }) => tag === "view")?.attrs.bindtap;
      const settings = {
        onShareSetting: ["preferences", "偏好设置", "Preferences"],
        onAppearance: ["appearance"],
        onPrivacy: ["information", "支持与信息", "Support & information"],
        onGroup: ["community"],
      };
      const group = settings[firstAction];
      if (group) {
        node.dataset.settings = group[0];
        if (group.length > 1) {
          const heading = document.createElement("h2");
          heading.wxKey = key + ".heading";
          heading.className = "android-settings-heading";
          const caption = document.createTextNode(scope.lang === "en" ? group[2] : group[1]);
          caption.wxKey = heading.wxKey + ".text";
          if (group[0] === "preferences") {
            const glyph = icon("cogwheel");
            glyph.wxKey = heading.wxKey + ".icon";
            heading.append(glyph);
          }
          heading.append(caption);
          return [heading, node];
        }
      }
    }
    return [node];
  }

  function component(reference, properties, owner, key) {
    const route = new URL(reference, location.origin + "/" + owner.route).pathname.slice(1);
    const definition = config.screens[route];
    if (!definition) throw new Error("Unknown component " + reference);
    let child = owner.parts.get(key);
    const first = !child;
    if (first) {
      child = instantiate(route, {}, properties);
      child.parent = owner;
      owner.parts.set(key, child);
    }
    const changed = new Set();
    for (const [name, info] of Object.entries(definitions[route].properties || {})) {
      const raw = properties[name] ?? info.value;
      const val = info.type === Boolean ? Boolean(raw) : raw;
      if (!Object.is(child.data[name], val)) changed.add(name);
      child.data[name] = val;
    }
    child.registration = properties;
    for (const [names, callback] of Object.entries(child.observers || {})) {
      const keys = names.split(",").map((name) => name.trim());
      if (keys.some((name) => changed.has(name))) callback.apply(child, keys.map((name) => child.data[name]));
    }
    const wrapper = document.createElement("wx-component");
    wrapper.wxKey = key;
    const accountLoading = route === "evo/components/devices/index" && child.data.state === "loading";
    if (!accountLoading) wrapper.append(...children(definition.tree, child.data, child, key));
    wrapper.wxComponent = child;
    if (first) {
      requestAnimationFrame(() => {
        if (stack.at(-1) !== owner) return;
        child.lifetimes?.attached?.call(child);
        child.lifetimes?.ready?.call(child);
      });
    }
    return wrapper;
  }

  function asset(source, route) {
    const path = String(source);
    if (path.startsWith("/") && !path.startsWith("//")) return "/mini" + path;
    if (/^https:\/\//.test(path)) return path;
    if (path.includes(":")) return "";
    return new URL(path, location.origin + "/mini/" + route).pathname;
  }

  function update(target, next) {
    if (target.nodeType === Node.TEXT_NODE) {
      if (target.nodeValue !== next.nodeValue) target.nodeValue = next.nodeValue;
      return;
    }
    const glassManaged = target.hasAttribute("data-glass-host") || target.hasAttribute("data-glass-lens-host") ||
      target.hasAttribute("data-glass-switch") || target.hasAttribute("data-glass-checkbox") || target.hasAttribute("data-glass-input");
    const savedTranslate = glassManaged ? target.style.translate : "";
    const savedScale = glassManaged ? target.style.scale : "";
    for (const attr of [...target.attributes]) {
      if (target.tagName === "CANVAS" && ["width", "height", "style"].includes(attr.name)) continue;
      if (target.tagName === "DIALOG" && attr.name === "open") continue;
      if (attr.name.startsWith("data-glass-") || attr.name.startsWith("data-lg-")) continue;
      if (glassManaged && attr.name === "style") continue;
      if (!next.hasAttribute(attr.name)) target.removeAttribute(attr.name);
    }
    for (const attr of next.attributes) {
      if (target.getAttribute(attr.name) !== attr.value) target.setAttribute(attr.name, attr.value);
    }
    if (glassManaged) {
      if (savedTranslate) target.style.translate = savedTranslate;
      if (savedScale) target.style.scale = savedScale;
    }
    callbacks.set(target, callbacks.get(next));
    if (next.wxComponent) next.wxComponent.element = target;
    if (target.tagName !== "CANVAS") reconcile(target, [...next.childNodes]);
    if (["INPUT", "SELECT"].includes(target.tagName) && target.value !== next.value) target.value = next.value;
  }

  // Keep a closing sheet in place for its exit. A rapid reopen reuses the
  // keyed node and cancels removal, so the new picker retains its focus.
  const closingSheets = new WeakMap();
  function removeNode(node) {
    if (!node.matches?.(".ss-mask, .nx-mask") || reducedMotion.matches) {
      node.remove();
      return;
    }
    if (closingSheets.has(node)) return;
    node.inert = true;
    node.dataset.retiring = "";
    const exit = getComputedStyle(node).getPropertyValue("--motion-exit");
    const timer = setTimeout(() => {
      node.remove();
      closingSheets.delete(node);
    }, parseFloat(exit) || 140);
    closingSheets.set(node, timer);
  }

  function reconcile(parent, expected) {
    const isOwned = (node) => node.nodeType === Node.ELEMENT_NODE && node.hasAttribute("data-lg-owned");
    const existing = new Map([...parent.childNodes]
      .filter((node) => node.id !== "paiquan-link" && !isOwned(node))
      .map((node) => [node.wxKey, node]));
    let position = parent.firstChild;
    while (position && isOwned(position)) position = position.nextSibling;
    for (const next of expected) {
      while (position && isOwned(position)) position = position.nextSibling;
      const previous = existing.get(next.wxKey);
      const matches = previous?.nodeName === next.nodeName;
      const node = matches ? previous : next;
      if (matches) {
        if (closingSheets.has(node)) {
          clearTimeout(closingSheets.get(node));
          closingSheets.delete(node);
        }
        update(node, next);
        existing.delete(next.wxKey);
      } else if (next.wxComponent) {
        next.wxComponent.element = node;
      }
      if (node !== position) parent.insertBefore(node, position);
      position = node.nextSibling;
    }
    for (const old of existing.values()) removeNode(old);
    // New groups already have their children attached by the renderer.
    for (const component of parent.querySelectorAll("wx-component")) {
      if (component.wxComponent) component.wxComponent.element = component;
    }
  }

  let observedGameMap;
  const gameMapObserver = new ResizeObserver(() => {
    const owner = stack.at(-1);
    if (owner?.route === "games/ringguessr/ringguessr") owner.measure();
  });

  function render() {
    const owner = stack.at(-1);
    if (!owner) return;
    const page = config.screens[owner.route];
    const styles = Object.values(page.config.usingComponents || {}).map((reference) => {
      const route = new URL(reference, location.origin + "/" + owner.route).pathname.slice(1);
      return config.screens[route]?.style || "";
    });
    const combined = page.style + "\n" + styles.join("\n");
    if (localStyle.textContent !== combined) localStyle.textContent = combined;
    const changedPage = pageRoot.wxOwner !== owner;
    if (changedPage) {
      pageRoot.replaceChildren();
      pageRoot.wxOwner = owner;
    }
    reconcile(pageRoot, children(page.tree, owner.data, owner, owner.route));
    const gameMap = owner.route === "games/ringguessr/ringguessr" && pageRoot.querySelector("#rgmap");
    if (gameMap !== observedGameMap) {
      gameMapObserver.disconnect();
      observedGameMap = gameMap;
      if (gameMap) {
        gameMapObserver.observe(gameMap);
        // The stage can recenter the square map without resizing it.
        gameMapObserver.observe(gameMap.parentElement);
      }
    }
    const picker = pageRoot.querySelector("dialog.ss-mask");
    if (picker && !picker.open && !picker.inert) {
      picker.oncancel = event => { event.preventDefault(); closeTeamPicker(); };
      picker.showModal();
    }
    window.showEvoImport(owner, pageRoot);
    const tabs = config.tabs.some(({ pagePath }) => pagePath === owner.route);
    tabbar.hidden = !tabs;
    pageRoot.classList.toggle("with-tabs", tabs);
    backButton.hidden = tabs || stack.length < 2 || owner.route.startsWith("games/");
    if (changedPage) window.scrollTo(0, owner.scrollTop || 0);
    document.title = owner.navTitle || page.config.navigationBarTitleText || "EVO";
    pageRoot.setAttribute("aria-label", document.title);
    const theme = owner.data.theme || load("utils/theme.js").getTheme();
    const root = document.documentElement;
    if (root.dataset.theme !== theme) {
      root.dataset.theme = theme;
      window.PaiquanAndroid?.setLightChrome?.(theme === "light");
    }
    const english = owner.data.lang === "en";
    root.lang = english ? "en" : "zh-Hans";
    backButton.setAttribute("aria-label", english ? "Back" : "返回");
    if (owner.data.proExpand) positionPlayerList();
    tabbar.setAttribute("aria-label", english ? "Navigation" : "导航");
    for (const [index, definition] of config.tabs.entries()) {
      const button = tabButtons[index];
      const selected = definition.pagePath === owner.route;
      button.lastChild.textContent = definition.text;
      if (selected) {
        button.setAttribute("aria-current", "page");
        const prev = Number(tabbar.dataset.i ?? index);
        tabbar.dataset.i = index;
        tabbar.style.setProperty("--tab-i", index);
        if (prev !== index && !tabbar.hasAttribute("data-glass-lens-host")) {
          const hop = Math.min(Math.abs(index - prev), 3);
          tabbar.style.setProperty("--tab-sx", (1 + hop * 0.13).toFixed(2));
          tabbar.style.setProperty("--tab-sy", (1 - hop * 0.04).toFixed(2));
          clearTimeout(tabbar.wxMorph);
          tabbar.wxMorph = setTimeout(() => {
            tabbar.style.setProperty("--tab-sx", 1);
            tabbar.style.setProperty("--tab-sy", 1);
          }, 210);
        }
      } else {
        button.removeAttribute("aria-current");
      }
    }
    window.evoGlass?.sync(pageRoot, tabbar, modal, backButton, message);
  }

  function dispatch(event, type) {
    for (let node = event.target; node && node !== pageRoot; node = node.parentElement) {
      const route = callbacks.get(node);
      const handler = route?.handlers[type];
      if (type === "tap" && route?.handlers.picker) {
        const { items, index, title } = route.handlers.picker;
        if (items.length && !node.disabled) {
          choose(
            title,
            "",
            items,
            (tapIndex) => {
              node.value = String(tapIndex);
              const change = route.handlers.change;
              if (change) {
                route.owner[change.method]?.({
                  type: "change",
                  currentTarget: { dataset: route.data, id: node.id },
                  target: { dataset: route.data, id: node.id },
                  detail: { value: String(tapIndex) },
                  touches: [],
                  changedTouches: [],
                });
              }
            },
            null,
            true,
            index,
          );
        }
        return;
      }
      if (type === "tap" && route?.handlers.share) {
        share(route.owner, route.data);
      }
      if (!handler) continue;
      const touches = (points) => Array.from(points || [], (p) => ({
        x: p.clientX, y: p.clientY, clientX: p.clientX, clientY: p.clientY, pageX: p.pageX, pageY: p.pageY,
      }));
      route.owner[handler.method]?.({
        type,
        currentTarget: { dataset: route.data, id: node.id },
        target: { dataset: callbacks.get(event.target)?.data || {}, id: event.target.id },
        detail: { value: event.target.value, x: event.clientX, y: event.clientY },
        touches: touches(event.touches),
        changedTouches: touches(event.changedTouches),
      });
      if (handler.stop) {
        if (event.cancelable) event.preventDefault();
        break;
      }
    }
  }

  function share(owner, data) {
    const route = stack.at(-1);
    const share = (owner.onShareAppMessage || route.onShareAppMessage)?.call(route,
      { from: "button", target: { dataset: data } });
    if (share && window.PaiquanAndroid) window.PaiquanAndroid.share(share.title || "", share.path || "");
  }

  function toast(options) {
    message.textContent = options.title || "";
    message.hidden = false;
    window.evoGlass?.sync(null, null, null, null, message);
    clearTimeout(toastTimer);
    if (options.duration !== 0) toastTimer = setTimeout(() => { message.hidden = true; }, options.duration || 1800);
  }

  function choose(title, text, items, callback, cancel, sheet = false, selectedIndex) {
    if (modal.open) modal.close();
    modal.toggleAttribute("data-sheet", sheet);
    const heading = document.createElement("h3");
    heading.id = "dialog-title";
    heading.textContent = title;
    modal.setAttribute("aria-labelledby", heading.id);
    const body = document.createElement("p");
    body.textContent = text;
    const buttons = document.createElement("footer");
    for (const [index, label] of items.entries()) {
      const button = document.createElement("button");
      button.textContent = label;
      if (index === selectedIndex) {
        button.setAttribute("aria-current", "true");
        button.append(icon("check", "sheet-selection-icon"));
      }
      button.onclick = () => { modal.close(); callback(index); };
      buttons.append(button);
    }
    if (sheet) {
      const dismiss = document.createElement("button");
      dismiss.className = "sheet-cancel";
      dismiss.textContent = document.documentElement.lang === "en" ? "Cancel" : "取消";
      dismiss.onclick = () => { modal.close(); cancel?.(); };
      buttons.append(dismiss);
    }
    modal.oncancel = () => cancel?.();
    const handle = document.createElement("div");
    handle.className = "sheet-handle";
    handle.setAttribute("aria-hidden", "true");
    modal.replaceChildren(...(sheet ? [handle] : []), heading, ...(text ? [body] : []), buttons);
    modal.showModal();
    window.evoGlass?.sync(null, null, modal, null, null);
  }

  function windowInfo() {
    const top = safeArea.top, left = safeArea.left;
    const right = Math.max(left, innerWidth - safeArea.right);
    const bottom = Math.max(top, innerHeight - safeArea.bottom);
    return { statusBarHeight: 0, windowWidth: innerWidth, windowHeight: innerHeight,
      screenWidth: screen.width, screenHeight: screen.height, pixelRatio: devicePixelRatio,
      safeArea: { top, left, right, bottom, width: right - left, height: bottom - top } };
  }

  window.getApp = () => app;
  window.getCurrentPages = () => stack;
  function closeTeamPicker() {
    const season = stack.at(-1)?.selectComponent("#season");
    if (!season?.data.picking) return false;
    season.onPickClose();
    return true;
  }
  function positionPlayerList() {
    const list = pageRoot.querySelector(".prolist");
    if (!list) return;
    const anchor = list.parentElement.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = Math.max(viewport?.offsetTop || 0, safeArea.top);
    const bottom = Math.min((viewport?.offsetTop || 0) + (viewport?.height || innerHeight), tabbar.getBoundingClientRect().top);
    const above = anchor.top - top - 12;
    const below = bottom - anchor.bottom - 12;
    const up = below < 200 && above > below;
    list.classList.toggle("prolist-above", up);
    list.style.maxHeight = Math.max(0, Math.min(340, up ? above : below)) + "px";
  }
  function dismissPlayerList(restoreFocus) {
    const owner = stack.at(-1);
    if (!owner?.data.proExpand) return false;
    owner.onProToggle();
    if (restoreFocus) pageRoot.querySelector(".proswitch")?.focus({ preventScroll: true });
    return true;
  }
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest(".pro-anchor")) dismissPlayerList(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && dismissPlayerList(true)) event.preventDefault();
  });
  pageRoot.addEventListener("click", event => {
    if (event.target.closest(".proitem")) pageRoot.querySelector(".proswitch")?.focus({ preventScroll: true });
  });
  for (const target of [window, window.visualViewport].filter(Boolean)) {
    for (const type of ["resize", "scroll"]) target.addEventListener(type, () => {
      if (stack.at(-1)?.data.proExpand) positionPlayerList();
    }, { passive: true });
  }
  window.androidBack = () => {
    if (pageRoot.querySelector("[data-retiring]")) return true;
    if (modal.open) {
      modal.oncancel?.();
      modal.close();
      return true;
    }
    if (closeTeamPicker() || dismissPlayerList(true)) return true;
    const page = stack.at(-1);
    if (page?.route === "pro/event/event" && page.data.openTeam) {
      page.onCloseTeam();
      return true;
    }
    if (page?.route === "games/ringguessr/ringguessr" && page.data.tutStep) {
      page.onTutSkip();
      return true;
    }
    if (page?.data.panelOpen && page.onTogglePanel) {
      page.onTogglePanel();
      return true;
    }
    return back();
  };
  modal.addEventListener("click", event => {
    if (event.target !== modal) return;
    const rect = modal.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      modal.oncancel?.();
      modal.close();
    }
  });
  window.wx = {
    cloud: {
      init() {},
      callFunction(options) {
        const call = window.callPaiquanData(options.name, options.data).then(result => ({ result }));
        if (options.success || options.fail) {
          call.then(options.success, (error) => options.fail?.({ errMsg: error.message }));
        }
        return call;
      },
    },
    getStorageSync(key) {
      try { return JSON.parse(localStorage.getItem(key)); } catch { return undefined; }
    },
    setStorageSync(key, item) { localStorage.setItem(key, JSON.stringify(item)); },
    removeStorageSync(key) { localStorage.removeItem(key); },
    getWindowInfo: windowInfo,
    getSystemInfoSync: windowInfo,
    getMenuButtonBoundingClientRect: () => ({ left: innerWidth - 12, right: innerWidth - 12, top: 0, bottom: 0, height: 0, width: 0 }),
    getAppBaseInfo: () => ({ theme: systemTheme() }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop", version: window.PaiquanAndroid?.getVersionName?.() } }),
    onThemeChange: (listener) => themeListeners.push(listener),
    setNavigationBarTitle({ title }) { const page = stack.at(-1); if (page) page.navTitle = title; flush(); },
    setNavigationBarColor() {},
    setBackgroundColor() {},
    setTabBarItem({ index, text }) { config.tabs[index].text = text; flush(); },
    setTabBarStyle() {},
    navigateTo: ({ url }) => navigate(url),
    switchTab: ({ url }) => navigate(url, true),
    navigateBack: ({ delta = 1 } = {}) => back(delta),
    createSelectorQuery: () => selector(stack.at(-1)),
    stopPullDownRefresh() {},
    showToast: toast,
    showLoading({ title }) { toast({ title, duration: 0 }); },
    hideLoading() { message.hidden = true; },
    showModal(options) {
      const labels = options.showCancel === false ? [] : [options.cancelText || "取消"];
      labels.push(options.confirmText || "确定");
      const done = (index) => options.success?.({ confirm: index === labels.length - 1, cancel: index !== labels.length - 1 });
      choose(options.title, options.content, labels, done, () => done(-1));
    },
    showActionSheet(options) {
      choose(options.title || (document.documentElement.lang === "en" ? "Options" : "选项"), "",
        options.itemList,
        (tapIndex) => { const result = { tapIndex }; options.success?.(result); options.complete?.(result); },
        () => { const result = { errMsg: "showActionSheet:fail cancel" }; options.fail?.(result); options.complete?.(result); },
        true, options.selectedIndex);
    },
    importEvoRecords: window.chooseEvoImport,
    vibrateShort() { navigator.vibrate?.(18); },
  };

  backButton.onclick = () => window.androidBack();
  for (const tab of config.tabs) {
    const button = document.createElement("button");
    const glyph = icon(tab.iconPath.split("/").pop().replace(/\.png$/, ""), "tab-icon");
    const label = document.createElement("span");
    button.append(glyph, label);
    button.onclick = () => navigate("/" + tab.pagePath, true);
    tabButtons.push(button);
    tabbar.append(button);
  }
  const clearPress = () => tabbar.removeAttribute("data-pressed");
  tabbar.addEventListener("pointerdown", () => tabbar.setAttribute("data-pressed", ""), { passive: true });
  for (const event of ["pointerup", "pointercancel", "pointerleave", "touchend", "touchcancel", "click"]) {
    tabbar.addEventListener(event, clearPress, { passive: true });
  }
  for (const event of ["pointerup", "touchend"]) {
    window.addEventListener(event, clearPress, { capture: true, passive: true });
  }

  for (const [dom, type] of Object.entries({
    click: "tap", change: "change", input: "input", touchstart: "touchstart",
    touchmove: "touchmove", touchend: "touchend", touchcancel: "touchcancel", scroll: "scroll",
  })) pageRoot.addEventListener(dom, (event) => dispatch(event, type), { passive: dom !== "touchmove" });
  for (const event of ["error", "load"]) pageRoot.addEventListener(event, (e) => dispatch(e, event), true);
  pageRoot.addEventListener("keydown", (event) => {
    const action = (event.key === "Enter" || event.key === " ") && event.target.matches('[role="button"]:not([aria-disabled="true"])');
    if (action) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
    } else if (event.key === "Enter") dispatch(event, "confirm");
  });
  function systemTheme() {
    return (window.PaiquanAndroid?.isSystemDark?.() ?? media.matches) ? "dark" : "light";
  }
  window.onEvoSystemTheme = () => {
    for (const listener of themeListeners) listener({ theme: systemTheme() });
  };
  media.addEventListener("change", window.onEvoSystemTheme);
  window.paiquanRequire = load;
  const prefs = load("utils/prefs.js");
  if (prefs.get("theme", null) === null) prefs.set("theme", "dark");
  const statsView = load("evo/utils/view.js");
  const originalError = statsView.errText;
  statsView.errText = (code, words) => code === "local_read"
    ? (load("utils/i18n.js").getLang() === "en" ? "Could not read local matches." : "暂时无法读取本机战绩。")
    : originalError(code, words);
  load("app.js");
  app?.onLaunch?.();
  const importing = location.hash === "#import";
  if (importing) history.replaceState(null, "", location.pathname);
  navigate("/" + (importing ? "pages/predator/predator" : config.pages[0]), true);
  if (importing) stack.at(-1).setData({ seg: "mine" });
  const notice = sessionStorage.getItem("evo-import-result");
  if (notice) {
    sessionStorage.removeItem("evo-import-result");
    toast({ title: notice, duration: 4200 });
  }
})();
