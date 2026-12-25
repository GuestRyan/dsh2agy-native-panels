import { PLUGIN_VERSION } from './panel-registry.mjs';
import { APP_PROTOCOL_VERSION } from './ui-protocol.mjs';

export const DEFAULT_TOP_INSET = 44;
export const OVERLAY_Z_INDEX = 20;
export const NAV_CONTAINER_ID = 'dsh-native-panels-nav';
export const OVERLAY_ID = 'dsh-native-panels-overlay';

export function rendererCss() {
  return [
    '.dsnp-nav-group{display:flex;flex-direction:column;gap:4px;width:100%;}',
    '.dsnp-nav-btn{display:flex;align-items:center;justify-content:flex-start;width:100%;height:32px;min-width:0;gap:8px;padding:4px 8px 4px 10px;border-radius:8px;font-size:14px;font-weight:400;line-height:20px;font-family:"Google Sans Flex Variable","Google Sans Flex","Noto Sans SC",inherit;font-synthesis:none;text-align:left;white-space:nowrap;cursor:pointer;outline:none;box-sizing:border-box;border:1px solid transparent;color:rgb(188,189,198);background-color:transparent;transition:background-color 150ms cubic-bezier(0.23,1,0.32,1),color 150ms cubic-bezier(0.23,1,0.32,1),border-color 150ms cubic-bezier(0.23,1,0.32,1),box-shadow 150ms cubic-bezier(0.23,1,0.32,1),transform 120ms cubic-bezier(0.23,1,0.32,1);}',
    '.dsnp-nav-btn:hover{background-color:var(--sidebar-muted,rgba(255,255,255,0.07))!important;color:#e6edf3!important;}',
    '.dsnp-nav-btn:active{transform:scale(0.985);}',
    '.dsnp-nav-btn:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--primary,#2F71E3) 70%,transparent);}',
    '.dsnp-nav-btn.is-active{background-color:var(--sidebar-muted,rgba(255,255,255,0.07))!important;background-image:linear-gradient(180deg,rgba(255,255,255,0.08),rgba(255,255,255,0.02))!important;color:color-mix(in srgb,var(--primary,#60a5fa) 48%,#ffffff)!important;border-color:color-mix(in srgb,var(--primary,#60a5fa) 55%,rgba(255,255,255,0.12))!important;box-shadow:inset 2px 0 0 var(--primary,#60a5fa),inset 0 1px 0 rgba(255,255,255,0.14);}',
    '.dsnp-nav-icon{width:16px;height:16px;flex:0 0 16px;display:block;object-fit:contain;pointer-events:none;border-radius:3px;}',
    '.dsnp-nav-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none;}',
    '.dsnp-overlay{position:fixed;z-index:20;background:#0b0f17;overflow:hidden;box-sizing:border-box;}',
    '.dsnp-frame{position:absolute;inset:0;width:100%;height:100%;border:0;display:none;background:#0b0f17;color-scheme:dark;}',
    '.dsnp-placeholder{position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:#8b95a5;font:14px "Google Sans Flex","Noto Sans SC",system-ui,sans-serif;background:#0b0f17;}',
    '@media (prefers-reduced-motion:reduce){.dsnp-nav-btn{transition:none!important;}.dsnp-nav-btn:active{transform:none!important;}}',
  ].join('');
}

// 注入到 Antigravity 主窗口（非 iframe）的浏览器侧脚本。所有 DOM 写入都带 dsh-native-panels 命名空间，不触碰 React 管理的节点内部。
export function buildRendererBootstrapScript(options = {}) {
  const version = options.version || PLUGIN_VERSION;
  const protocolVersion = options.protocolVersion || APP_PROTOCOL_VERSION;
  const topInset = Number.isFinite(options.topInset) ? options.topInset : DEFAULT_TOP_INSET;
  const panels = (options.panels || []).map((panel) => ({ id: String(panel.id), title: String(panel.title), icon: String(panel.icon || '') }));
  const httpOrigin = String(options.httpOrigin || '').replace(/\/+$/, '');
  const pageToken = String(options.pageToken || '');
  const forceReset = options.forceReset === true;
  const preloadMode = ['none', 'hover', 'idle'].includes(options.preload) ? options.preload : 'none';
  if (!panels.length) throw new Error('buildRendererBootstrapScript requires at least one panel');
  if (!/^https?:\/\/[^/]+/.test(httpOrigin)) throw new Error('buildRendererBootstrapScript requires an http(s) httpOrigin');
  if (pageToken.length < 16) throw new Error('buildRendererBootstrapScript requires a pageToken');
  const lines = [
    '(function(){',
    '  var VERSION = ' + JSON.stringify(version) + ';',
    '  var PROTOCOL_VERSION = ' + JSON.stringify(protocolVersion) + ';',
    '  var HTTP_ORIGIN = ' + JSON.stringify(httpOrigin) + ';',
    '  var PAGE_TOKEN = ' + JSON.stringify(pageToken) + ';',
    '  var FORCE_RESET = ' + (forceReset ? 'true' : 'false') + ';',
    '  var PRELOAD_MODE = ' + JSON.stringify(preloadMode) + ';',
    '  var PANELS = ' + JSON.stringify(panels) + ';',
    '  var TOP_INSET = ' + String(topInset) + ';',
    '  var Z_INDEX = ' + String(OVERLAY_Z_INDEX) + ';',
    '  var NS = ' + JSON.stringify(NAV_CONTAINER_ID) + ';',
    '  var OVERLAY = ' + JSON.stringify(OVERLAY_ID) + ';',
    '  if (!FORCE_RESET && window.__dshNativePanels && window.__dshNativePanels.__version === VERSION) { try { if (window.__dshNativePanels.health().mounted) { window.__dshNativePanels.refreshPanels && window.__dshNativePanels.refreshPanels(); return; } } catch (_) {} }',
    '  if (window.__dshNativePanels && typeof window.__dshNativePanels.dispose === "function") { try { window.__dshNativePanels.dispose(); } catch (_) {} }',
    '  var CSS = ' + JSON.stringify(rendererCss()) + ';',
    '  var state = { mounted:false, activeId:null, visible:false, lastHideReason:null, openCount:0, lastOpen:null, mountMs:0, appMessages:0, delivered:0 };',
    '  var navEl = null, navObserver = null, bodyObserver = null, btnHost = null, overlay = null, styleEl = null, placeholders = new Map(), buttons = new Map(), entries = new Map(), hoverTimers = new Map();',
    '  var frameOwners = typeof WeakMap === "function" ? new WeakMap() : null;',
    '  var layout = { left:0, top:0, width:0, height:0, insetTop:TOP_INSET, rawRect:null, updatedAt:0 };',
    '  var resizeObserver = null, observedMain = null, observedSplit = null, syncTimer = null, bound = false, disposed = false, mutatingNav = false;',
    '  var navReattachCount = 0;',
    '  function report(payload) { if (disposed) return; try { if (typeof window.__dshNativePanelsReport === "function") window.__dshNativePanelsReport(JSON.stringify(payload)); } catch (_) {} }',
    '  function copyLayout() { return { left:layout.left, top:layout.top, width:layout.width, height:layout.height, insetTop:layout.insetTop, rawRect:layout.rawRect, updatedAt:layout.updatedAt }; }',
    '  function ensureStyle() {',
    '    if (styleEl && styleEl.isConnected) return styleEl;',
    '    styleEl = document.getElementById("dsh-native-panels-style");',
    '    if (!styleEl) { styleEl = document.createElement("style"); styleEl.id = "dsh-native-panels-style"; styleEl.setAttribute("data-dsh-native-panels", VERSION); (document.head || document.documentElement).appendChild(styleEl); }',
    '    if (styleEl.textContent !== CSS) styleEl.textContent = CSS;',
    '    return styleEl;',
    '  }',
    '  function ensureNavContainer() {',
    '    if (btnHost && btnHost.isConnected) return btnHost;',
    '    var existing = document.getElementById(NS);',
    '    if (existing) existing.remove();',
    '    btnHost = document.createElement("div");',
    '    btnHost.id = NS;',
    '    btnHost.className = "dsnp-nav-group";',
    '    btnHost.setAttribute("role", "group");',
    '    btnHost.setAttribute("aria-label", "原生面板");',
    '    btnHost.setAttribute("data-dsh-native-panels", VERSION);',
    '    buttons.clear();',
    '    PANELS.forEach(function(item){',
    '      var btn = document.createElement("button");',
    '      btn.type = "button";',
    '      btn.className = "dsnp-nav-btn";',
    '      btn.setAttribute("data-dsnp-panel", item.id);',
    '      btn.setAttribute("data-dsh-native-panel-button", item.id);',
    '      btn.setAttribute("aria-label", "打开原生面板 " + item.title);',
    '      btn.setAttribute("aria-pressed", "false");',
    '      btn.title = item.title;',
    '      var icon = document.createElement("img");',
    '      icon.className = "dsnp-nav-icon";',
    '      icon.src = item.icon; icon.alt = ""; icon.width = 16; icon.height = 16; icon.draggable = false;',
    '      icon.setAttribute("aria-hidden", "true");',
    '      var label = document.createElement("span");',
    '      label.className = "dsnp-nav-label"; label.textContent = item.title;',
    '      btn.appendChild(icon); btn.appendChild(label);',
    '      btn.addEventListener("pointerdown", function(event){ event.stopPropagation(); });',
    '      if (PRELOAD_MODE === "hover") {',
    '        btn.addEventListener("pointerenter", function(){ if (disposed || entries.has(item.id) || hoverTimers.has(item.id)) return; var t = setTimeout(function(){ hoverTimers.delete(item.id); if (!disposed && state.mounted && overlay && !entries.has(item.id)) ensureEntry(item); }, 120); hoverTimers.set(item.id, t); });',
    '        btn.addEventListener("pointerleave", function(){ var t = hoverTimers.get(item.id); if (t) { clearTimeout(t); hoverTimers.delete(item.id); } });',
    '      }',
    '      btn.addEventListener("click", function(event){ var t = hoverTimers.get(item.id); if (t) { clearTimeout(t); hoverTimers.delete(item.id); } event.preventDefault(); event.stopPropagation(); api.open(item.id); });',
    '      btnHost.appendChild(btn); buttons.set(item.id, btn);',
    '    });',
    '    return btnHost;',
    '  }',
    '  function placeNav() {',
    '    if (disposed) return false;',
    '    var nav = document.querySelector("[data-testid=sidebar-navigation-items]");',
    '    if (!nav) return false;',
    '    if (navEl !== nav) {',
    '      if (navObserver) navObserver.disconnect();',
    '      navEl = nav;',
    '      if (typeof MutationObserver === "function") { navObserver = new MutationObserver(function(){ if (!disposed && !mutatingNav) scheduleSync(); }); navObserver.observe(nav, { childList:true }); }',
    '    }',
    '    var host = ensureNavContainer();',
    '    var mgmt = document.querySelector("[data-testid=agy-management-trigger]");',
    '    var mgmtAnchor = null;',
    '    if (mgmt && nav.contains(mgmt)) {',
    '      mgmtAnchor = mgmt;',
    '      while (mgmtAnchor.parentElement && mgmtAnchor.parentElement !== nav) mgmtAnchor = mgmtAnchor.parentElement;',
    '      if (mgmtAnchor.parentElement !== nav) mgmtAnchor = null;',
    '    }',
    '    var customLink = nav.querySelector("a[href=\\"/customizations\\"]");',
    '    var customAnchor = null;',
    '    if (customLink && nav.contains(customLink)) {',
    '      customAnchor = customLink;',
    '      while (customAnchor.parentElement && customAnchor.parentElement !== nav) customAnchor = customAnchor.parentElement;',
    '      if (customAnchor.parentElement !== nav) customAnchor = null;',
    '    }',
    '    var pluginTop = nav.querySelector("[data-testid=plugin-nav-items]");',
    '    if (pluginTop) { while (pluginTop.parentElement && pluginTop.parentElement !== nav) pluginTop = pluginTop.parentElement; if (pluginTop.parentElement !== nav) pluginTop = null; }',
    '    mutatingNav = true;',
    '    try {',
    '      if (mgmtAnchor) {',
    '        // Place panels directly BEFORE Powertools so both MutationObservers reach a stable fixed point (no ping-pong).',
    '        if (host.parentElement !== nav || host.nextElementSibling !== mgmtAnchor) { nav.insertBefore(host, mgmtAnchor); navReattachCount += 1; }',
    '      } else if (customAnchor) {',
    '        if (host.parentElement !== nav || host.previousElementSibling !== customAnchor) { customAnchor.insertAdjacentElement("afterend", host); navReattachCount += 1; }',
    '      } else if (pluginTop) {',
    '        if (host.parentElement !== nav || host.nextElementSibling !== pluginTop) { nav.insertBefore(host, pluginTop); navReattachCount += 1; }',
    '      } else {',
    '        if (host.parentElement !== nav) { nav.appendChild(host); navReattachCount += 1; }',
    '      }',
    '    } finally { mutatingNav = false; }',
    '    return host.parentElement === nav;',
    '  }',
    '  function findMainElement(split) {',
    '    if (!split) return null;',
    '    var nav = document.querySelector("[data-testid=sidebar-navigation-items]");',
    '    function acceptable(el){ if (!el || el.nodeType !== 1) return false; if (nav && (el.contains(nav) || nav.contains(el))) return false; var r = el.getBoundingClientRect(); if (r.width <= 48 || r.height <= 0) return false; if (getComputedStyle(el).display === "contents") return false; return true; }',
    '    var kids = Array.prototype.slice.call(split.children);',
    '    if (kids.length >= 3 && acceptable(kids[2])) return kids[2];',
    '    for (var i = kids.length - 1; i >= 0; i -= 1) { if (acceptable(kids[i])) return kids[i]; }',
    '    return null;',
    '  }',
    '  function syncBounds() {',
    '    layout.updatedAt = Date.now();',
    '    var split = document.querySelector("[data-testid=sidebar-split]");',
    '    var main = findMainElement(split);',
    '    if (resizeObserver && main && (main !== observedMain || split !== observedSplit)) { resizeObserver.disconnect(); try { resizeObserver.observe(main); if (split) resizeObserver.observe(split); } catch (_) {} observedMain = main; observedSplit = split; }',
    '    var vw = window.innerWidth || document.documentElement.clientWidth || 0; var vh = window.innerHeight || document.documentElement.clientHeight || 0;',
    '    if (!main) { layout.left = 0; layout.top = 0; layout.width = 0; layout.height = 0; layout.rawRect = null; applyOverlayStyle(); return layout; }',
    '    var r = main.getBoundingClientRect();',
    '    layout.rawRect = { left:Math.round(r.left), top:Math.round(r.top), width:Math.round(r.width), height:Math.round(r.height) };',
    '    layout.left = Math.max(0, Math.round(r.left));',
    '    layout.top = Math.max(0, Math.round(r.top) + TOP_INSET);',
    '    layout.width = Math.max(0, Math.min(vw || 1e9, Math.round(r.right)) - layout.left);',
    '    layout.height = Math.max(0, Math.min(vh || 1e9, Math.round(r.bottom)) - layout.top);',
    '    applyOverlayStyle();',
    '    return layout;',
    '  }',
    '  function applyOverlayStyle() {',
    '    if (!overlay) return;',
    '    overlay.style.position = "fixed"; overlay.style.zIndex = String(Z_INDEX);',
    '    overlay.style.left = layout.left + "px"; overlay.style.top = layout.top + "px";',
    '    overlay.style.width = layout.width + "px"; overlay.style.height = layout.height + "px";',
    '    var show = Boolean(state.activeId && layout.width > 0 && layout.height > 0);',
    '    state.visible = show;',
    '    overlay.style.display = show ? "block" : "none";',
    '    overlay.setAttribute("data-active-panel", state.activeId || "");',
    '    overlay.setAttribute("aria-hidden", show ? "false" : "true");',
    '  }',
    '  function ensureEntry(item) {',
    '    var entry = entries.get(item.id);',
    '    if (entry) return { entry:entry, created:false };',
    '    var frame = document.createElement("iframe");',
    '    frame.className = "dsnp-frame";',
    '    frame.setAttribute("data-dsnp-frame", item.id);',
    '    frame.setAttribute("data-dsh-native-panel", item.id);',
    '    frame.title = "原生面板：" + item.title;',
    '    frame.allow = "clipboard-read; clipboard-write";',
    '    frame.setAttribute("allowtransparency", "false");',
    '    frame.style.display = "none";',
    '    entry = { id:item.id, frame:frame, placeholder:null, createdAt:Date.now(), loaded:false, loadCount:0, loadedAt:0, firstVisibleAt:null };',
    '    entry.onLoad = function(){ entry.loaded = true; entry.loadCount += 1; entry.loadedAt = Date.now(); if (entry.placeholder) entry.placeholder.style.display = "none"; };',
    '    frame.addEventListener("load", entry.onLoad);',
    '    entry.placeholder = document.createElement("div"); entry.placeholder.className = "dsnp-placeholder"; entry.placeholder.textContent = "正在预热 " + item.title + " …";',
    '    overlay.appendChild(entry.placeholder);',
    '    overlay.appendChild(frame);',
    '    if (frameOwners && frame.contentWindow) { try { frameOwners.set(frame.contentWindow, item.id); } catch (_) {} }',
    '    entries.set(item.id, entry); placeholders.set(item.id, entry.placeholder);',
    '    frame.src = HTTP_ORIGIN + "/panel/" + encodeURIComponent(item.id) + "?token=" + encodeURIComponent(PAGE_TOKEN);',
    '    return { entry:entry, created:true };',
    '  }',
    '  function refreshFrameVisibility() {',
    '    entries.forEach(function(entry, id){',
    '      var active = state.visible && id === state.activeId;',
    '      entry.frame.style.display = active ? "block" : "none";',
    '      entry.frame.setAttribute("aria-hidden", active ? "false" : "true");',
    '      if (active && !entry.loaded && entry.placeholder) entry.placeholder.style.display = "flex"; else if (entry.placeholder) entry.placeholder.style.display = "none";',
    '    });',
    '    buttons.forEach(function(btn, id){ var active = id === state.activeId; btn.classList.toggle("is-active", active); btn.setAttribute("aria-pressed", active ? "true" : "false"); if (active) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current"); });',
    '  }',
    '  function hide(reason) {',
    '    var had = Boolean(state.activeId);',
    '    state.activeId = null; state.visible = false; state.lastHideReason = had ? reason : state.lastHideReason;',
    '    applyOverlayStyle(); refreshFrameVisibility();',
    '    if (had) report({ type:"hide", reason:reason });',
    '  }',
    '  function open(id) {',
    '    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();',
    '    var item = PANELS.filter(function(p){ return p.id === id; })[0];',
    '    if (!item) return false;',
    '    if (!state.mounted) mount();',
    '    if (!placeNav()) { report({ type:"nav-missing" }); return false; }',
    '    ensureStyle();',
    '    if (state.activeId === id && state.visible) return true;',
    '    syncBounds();',
    '    var wasHidden = !state.activeId;',
    '    var result = ensureEntry(item);',
    '    state.activeId = id;',
    '    applyOverlayStyle();',
    '    refreshFrameVisibility();',
    '    var dt = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;',
    '    if (wasHidden) { state.openCount += 1; result.entry.firstVisibleAt = Date.now(); }',
    '    state.lastOpen = { panelId:id, created:result.created, mode:result.created ? "create" : (wasHidden ? "switch-back" : "switch"), ms: Math.round(dt * 1000) / 1000, at: Date.now() };',
    '    report({ type:result.created ? "open-new" : (wasHidden ? "open-cached" : "switch"), id:id, panelId:id, ms:state.lastOpen.ms });',
    '    return true;',
    '  }',
    '  function onPointerDown(event) {',
    '    if (disposed || !state.activeId) return;',
    '    var target = event.target;',
    '    if (btnHost && target && btnHost.contains(target)) return;',
    '    if (overlay && target && overlay.contains(target)) return;',
    '    hide("outside-pointer");',
    '  }',
    '  function onResize() { if (!disposed && state.activeId) syncBounds(); }',
    '  function onHistoryCall() { if (disposed) return; hide("navigation"); scheduleSync(); }',
    '  function onPopState() { if (disposed) return; hide("navigation"); scheduleSync(); }',
    '  function scheduleSync() { if (disposed || syncTimer) return; syncTimer = setTimeout(function(){ syncTimer = null; if (disposed || !state.mounted) return; var attached = placeNav(); if (state.activeId) syncBounds(); if (!attached) report({ type:"nav-waiting" }); }, 30); }',
    '  function onFrameMessage(event) {',
    '    if (disposed || !state.mounted || !overlay || !event.source) return;',
    '    if (HTTP_ORIGIN && event.origin !== HTTP_ORIGIN) return;',
    '    var matched = frameOwners ? frameOwners.get(event.source) : null;',
    '    if (!matched) { entries.forEach(function(entry, id){ if (entry.frame && entry.frame.contentWindow === event.source) { matched = id; if (frameOwners) { try { frameOwners.set(event.source, id); } catch (_) {} } } }); }',
    '    if (!matched || !event.data || typeof event.data !== "object") return;',
    '    state.appMessages += 1;',
    '    report({ type:"app-message", panelId:matched, message:event.data });',
    '  }',
    '  function bindEvents() {',
    '    if (bound) return; bound = true;',
    '    document.addEventListener("pointerdown", onPointerDown, true);',
    '    window.addEventListener("resize", onResize, { passive:true });',
    '    window.addEventListener("popstate", onPopState);',
    '    window.addEventListener("hashchange", onPopState);',
    '    window.addEventListener("message", onFrameMessage);',
    '    var histList = window.__dshNativePanelsHistoryListeners;',
    '    if (!Array.isArray(histList)) { histList = []; window.__dshNativePanelsHistoryListeners = histList; }',
    '    if (histList.indexOf(onHistoryCall) === -1) histList.push(onHistoryCall);',
    '    if (!window.__dshNativePanelsHistoryPatched) {',
    '      window.__dshNativePanelsHistoryPatched = true;',
    '      var origPush = history.pushState, origReplace = history.replaceState;',
    '      history.pushState = function(){ var r = origPush.apply(this, arguments); var list = (window.__dshNativePanelsHistoryListeners || []).slice(); for (var i = 0; i < list.length; i += 1) { try { list[i](); } catch (_) {} } return r; };',
    '      history.replaceState = function(){ var r = origReplace.apply(this, arguments); var list = (window.__dshNativePanelsHistoryListeners || []).slice(); for (var i = 0; i < list.length; i += 1) { try { list[i](); } catch (_) {} } return r; };',
    '    }',
    '  }',
    '  function dispose() {',
    '    if (disposed) return;',
    '    disposed = true;',
    '    state.mounted = false; state.activeId = null; state.visible = false;',
    '    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }',
    '    hoverTimers.forEach(function(t){ clearTimeout(t); }); hoverTimers.clear();',
    '    if (navObserver) { try { navObserver.disconnect(); } catch (_) {} navObserver = null; }',
    '    if (bodyObserver) { try { bodyObserver.disconnect(); } catch (_) {} bodyObserver = null; }',
    '    if (resizeObserver) { try { resizeObserver.disconnect(); } catch (_) {} resizeObserver = null; }',
    '    if (bound) {',
    '      document.removeEventListener("pointerdown", onPointerDown, true);',
    '      window.removeEventListener("resize", onResize);',
    '      window.removeEventListener("popstate", onPopState);',
    '      window.removeEventListener("hashchange", onPopState);',
    '      window.removeEventListener("message", onFrameMessage);',
    '      var histList = window.__dshNativePanelsHistoryListeners;',
    '      if (Array.isArray(histList)) { var idx = histList.indexOf(onHistoryCall); if (idx !== -1) histList.splice(idx, 1); }',
    '      bound = false;',
    '    }',
    '    entries.forEach(function(entry){ if (entry.frame && entry.onLoad) { try { entry.frame.removeEventListener("load", entry.onLoad); } catch (_) {} } });',
    '    entries.clear(); placeholders.clear(); buttons.clear();',
    '    if (btnHost && btnHost.isConnected) { try { btnHost.remove(); } catch (_) {} }',
    '    if (overlay && overlay.isConnected) { try { overlay.remove(); } catch (_) {} }',
    '    btnHost = null; overlay = null; navEl = null; observedMain = null; observedSplit = null;',
    '  }',
    '  function mount() {',
    '    if (disposed) return;',
    '    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();',
    '    ensureStyle();',
    '    var oldOverlay = document.getElementById(OVERLAY); if (oldOverlay) oldOverlay.remove();',
    '    var existingNav = document.getElementById(NS); if (existingNav) existingNav.remove();',
    '    overlay = document.createElement("div"); overlay.id = OVERLAY; overlay.className = "dsnp-overlay"; overlay.setAttribute("data-dsh-native-panels", VERSION); overlay.style.cssText = "position:fixed;z-index:" + Z_INDEX + ";display:none;background:#0b0f17;overflow:hidden;box-sizing:border-box;left:0;top:0;width:0;height:0;";',
    '    entries.clear(); placeholders.clear();',
    '    var rootEl = document.body || document.documentElement;',
    '    rootEl.appendChild(overlay);',
    '    if (typeof ResizeObserver === "function") { resizeObserver = new ResizeObserver(function(){ if (!disposed && state.mounted) { if (state.activeId) syncBounds(); } }); }',
    '    if (typeof MutationObserver === "function") {',
    '      if (bodyObserver) bodyObserver.disconnect();',
    '      bodyObserver = new MutationObserver(function(){ if (disposed || mutatingNav || syncTimer) return; if (btnHost && btnHost.isConnected && navEl && navEl.isConnected) return; scheduleSync(); });',
    '      bodyObserver.observe(rootEl, { childList:true, subtree:true });',
    '    }',
    '    bound = false; bindEvents();',
    '    state.mounted = true; state.mountMs = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0);',
    '    placeNav(); syncBounds();',
    '    if (PRELOAD_MODE === "idle" && typeof window.requestIdleCallback === "function") { window.requestIdleCallback(function(){ if (!disposed && state.mounted && overlay && PANELS[0] && !entries.has(PANELS[0].id)) ensureEntry(PANELS[0]); }, { timeout: 2000 }); }',
    '    scheduleSync();',
    '  }',
    '  function health() {',
    '    if (!disposed && state.mounted && (!navEl || !document.contains(navEl) || !btnHost || !btnHost.isConnected || !navEl.contains(btnHost))) { try { placeNav(); } catch (_) {} }',
    '    var nav = navEl;',
    '    var btnHostConnected = Boolean(btnHost && btnHost.isConnected);',
    '    var navAttached = Boolean(nav && document.contains(nav) && nav.contains(btnHost) && btnHostConnected && buttons.size === PANELS.length);',
    '    var activeEntry = state.activeId ? entries.get(state.activeId) : null;',
    '    var ordered = [];',
    '    if (nav && btnHost) { var siblings = Array.prototype.slice.call(nav.children); ordered = siblings.map(function(el){ if (el === btnHost) return "[native-panels]"; var t = el.getAttribute && el.getAttribute("data-testid"); return t ? "[" + t + "]" : (el === btnHost.children[0] ? "" : el.tagName.toLowerCase()); }).filter(Boolean); }',
    '    return {',
    '      ok: Boolean(state.mounted && overlay && overlay.isConnected && styleEl && styleEl.isConnected && navAttached),',
    '      version: VERSION, protocolVersion: PROTOCOL_VERSION, mounted: state.mounted, navAttached: navAttached,',
    '      styleApplied: Boolean(styleEl && styleEl.isConnected), overlayConnected: Boolean(overlay && overlay.isConnected),',
    '      active: state.activeId, activeLoaded: Boolean(activeEntry && activeEntry.loaded), iframeCount: entries.size,',
    '      layout: copyLayout(), visible: state.visible, openCount: state.openCount, lastOpen: state.lastOpen, lastHideReason: state.lastHideReason,',
    '      mountMs: state.mountMs, navReattachCount: navReattachCount, navOrder: ordered, appMessages: state.appMessages, delivered: state.delivered, forceReset: FORCE_RESET,',
    '      buttons: PANELS.map(function(item){ var b = buttons.get(item.id); var r = b ? b.getBoundingClientRect() : null; var cs = b ? getComputedStyle(b) : null; return { id:item.id, title:item.title, connected:Boolean(b && b.isConnected), active:Boolean(state.activeId === item.id), rect:r ? [Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)] : null, height:cs ? cs.height : null, fontSize:cs ? cs.fontSize : null, gap:cs ? cs.gap : null, paddingLeft:cs ? cs.paddingLeft : null, borderRadius:cs ? cs.borderRadius : null, color:cs ? cs.color : null, background:cs ? cs.backgroundColor : null }; })',
    '    };',
    '  }',
    '  var api = {',
    '    __version: VERSION,',
    '    open: function(id){ try { return open(id); } catch (err) { report({ type:"error", message:String(err && err.message || err) }); return false; } },',
    '    close: function(){ try { hide("api"); return true; } catch (_) { return false; } },',
    '    active: function(){ return state.activeId; },',
    '    panels: function(){ return PANELS.map(function(p){ return { id:p.id, title:p.title }; }); },',
    '    health: health,',
    '    sync: function(){ placeNav(); if (state.activeId) syncBounds(); return health(); },',
    '    refreshPanels: function(){ var fresh = PANELS; var changed = fresh.length !== buttons.size || fresh.some(function(p){ return !buttons.has(p.id); }); if (changed && btnHost) { var parent = btnHost.parentNode, next = btnHost.nextSibling; btnHost.remove(); btnHost = null; ensureNavContainer(); if (parent) parent.insertBefore(btnHost, next); } scheduleSync(); return health(); },',
    '    dispose: dispose,',
    '    deliver: function(panelId, payload){ var entry = entries.get(panelId); if (!entry || !entry.frame || !entry.frame.isConnected || !entry.frame.contentWindow || !HTTP_ORIGIN) return false; try { entry.frame.contentWindow.postMessage(payload, HTTP_ORIGIN); state.delivered += 1; return true; } catch (_) { return false; } },',
    '    reload: function(panelId){ var entry = entries.get(panelId); if (!entry || !entry.frame) return false; entry.loaded = false; entry.frame.src = HTTP_ORIGIN + "/panel/" + encodeURIComponent(panelId) + "?token=" + encodeURIComponent(PAGE_TOKEN) + "&_r=" + Date.now(); if (entry.placeholder) entry.placeholder.style.display = state.activeId === panelId ? "flex" : "none"; return true; }',
    '  };',
    '  try { Object.defineProperty(window, "__dshNativePanels", { value: api, configurable: true, enumerable: false, writable: false }); } catch (_) { window.__dshNativePanels = api; }',
    '  function boot(){ try { mount(); } catch (err) { report({ type:"error", message:String(err && err.message || err) }); } }',
    '  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", boot, { once:true }); setTimeout(function(){ if (!state.mounted) boot(); }, 1500); } else { boot(); }',
    '})();',
  ];
  return lines.join('\n');
}

export function buildRendererHealthScript() {
  return '(function(){ var api = window.__dshNativePanels; if (!api || typeof api.health !== "function") return { ok:false, error:"api-missing", hasRoot: Boolean(document.getElementById("root")) }; var h = api.health(); h.hasRoot = Boolean(document.getElementById("root")); h.title = document.title; return h; })()';
}

// Node 侧 CDP 连接封装：不直接接触 DOM；只把控制台表达式发送到当前主窗口 target。
export class RendererClient {
  constructor(cdp, options = {}) {
    this.cdp = cdp;
    this.log = options.log || (() => {});
    this.awaitPromise = options.awaitPromise !== false;
  }

  async evaluate(expression, options = {}) {
    const response = await this.cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: options.returnByValue !== false,
      awaitPromise: options.awaitPromise === undefined ? this.awaitPromise : options.awaitPromise,
      userGesture: Boolean(options.userGesture),
    });
    if (response && response.exceptionDetails) {
      const desc = response.exceptionDetails.exception && response.exceptionDetails.exception.description || response.exceptionDetails.text || 'evaluation failed';
      throw new Error('Renderer evaluation failed: ' + desc);
    }
    return response && response.result ? response.result.value : undefined;
  }

  async injectPanelHost(options = {}) {
    const script = buildRendererBootstrapScript(options);
    const response = await this.cdp.send('Runtime.evaluate', { expression: script, returnByValue: true, awaitPromise: false });
    if (response && response.exceptionDetails) {
      const desc = response.exceptionDetails.exception && response.exceptionDetails.exception.description || response.exceptionDetails.text || 'injection failed';
      throw new Error('Panel host injection failed: ' + desc);
    }
    return true;
  }

  async getHealth() {
    return this.evaluate(buildRendererHealthScript(), { awaitPromise: false });
  }

  async openPanel(panelId) {
    return this.evaluate('window.__dshNativePanels ? window.__dshNativePanels.open(' + JSON.stringify(panelId) + ') : false', { awaitPromise: true });
  }

  async closePanels() {
    return this.evaluate('window.__dshNativePanels ? window.__dshNativePanels.close() : false', { awaitPromise: true });
  }

  async reloadPanel(panelId) {
    return this.evaluate('window.__dshNativePanels && typeof window.__dshNativePanels.reload === "function" ? window.__dshNativePanels.reload(' + JSON.stringify(panelId) + ') : false', { awaitPromise: false });
  }

  async deliverToPanel(panelId, message) {
    const expr = '(function(){ var a = window.__dshNativePanels; return a && typeof a.deliver === "function" ? a.deliver(' + JSON.stringify(panelId) + ', ' + JSON.stringify(message) + ') : false; })()';
    return this.evaluate(expr, { awaitPromise: false });
  }

  async syncPanelHost() {
    return this.evaluate('(function(){ var a = window.__dshNativePanels; return a && typeof a.sync === "function" ? a.sync() : null; })()', { awaitPromise: false });
  }

  async openExternal(url) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    return this.evaluate('(function(){ try { window.open(' + JSON.stringify(url) + ', "_blank", "noopener,noreferrer"); return true; } catch (_) { return false; } })()', { awaitPromise: false, userGesture: true });
  }
}
