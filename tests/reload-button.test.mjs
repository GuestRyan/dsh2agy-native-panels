import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  RELOAD_BTN_ID,
  RELOAD_MENU_ID,
  NAV_CONTAINER_ID,
  SIDEBAR_SETTINGS_BTN_ID,
  SETTINGS_SECTION_ID,
  SETTINGS_NAV_ITEM_ID,
  SETTINGS_PANE_ID,
  HOST_SETTINGS_PANEL_ID,
  HOST_SETTINGS_TITLE,
  HOST_SETTINGS_SECTION_TITLE,
  rendererCss,
  buildRendererBootstrapScript,
} from '../lib/renderer-client.mjs';
import {
  discoverSidecarLeaderPids,
  resolveAntigravityExecutable,
  createReloadController,
  scrubElectronEnv,
  buildRestartHelperScript,
} from '../lib/reload-controller.mjs';
import { defaultConfig, normalizeConfig, readConfig, writeConfig } from '../lib/panel-registry.mjs';
import { LocalPanelHttpHost } from '../lib/local-http-host.mjs';

function makeDomHarness({ showReloadButton = true, hasPowertools = true, panels = null } = {}) {
  const reports = [];
  const byId = new Map();

  function makeNode(tag, attrs = {}) {
    const listeners = new Map();
    const captureListeners = new Map();
    const attrMap = new Map(Object.entries(attrs));
    const classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
    const node = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id: attrs.id || '',
      className: String(attrs.class || ''),
      textContent: '',
      innerHTML: '',
      src: '',
      style: { cssText: '', setProperty(k, v) { this[k] = v; } },
      children: [],
      parentElement: null,
      parentNode: null,
      get firstChild() { return node.children[0] || null; },
      get firstElementChild() { return node.children[0] || null; },
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      get previousElementSibling() {
        if (!node.parentElement) return null;
        const i = node.parentElement.children.indexOf(node);
        return i > 0 ? node.parentElement.children[i - 1] : null;
      },
      get nextElementSibling() {
        if (!node.parentElement) return null;
        const i = node.parentElement.children.indexOf(node);
        return i >= 0 && i < node.parentElement.children.length - 1 ? node.parentElement.children[i + 1] : null;
      },
      get nextSibling() { return node.nextElementSibling; },
      classList: {
        add(...ns) { for (const n of ns) classes.add(n); node.className = [...classes].join(' '); },
        remove(...ns) { for (const n of ns) classes.delete(n); node.className = [...classes].join(' '); },
        contains(n) { return classes.has(n); },
        toggle(n, force) {
          const next = force === undefined ? !classes.has(n) : Boolean(force);
          if (next) classes.add(n); else classes.delete(n);
          node.className = [...classes].join(' ');
          return next;
        },
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') { node.id = String(v); byId.set(node.id, node); }
        if (k === 'class') {
          classes.clear();
          for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
          node.className = String(v);
        }
      },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      removeAttribute(k) { attrMap.delete(k); },
      appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        child.parentElement = node;
        child.parentNode = node;
        node.children.push(child);
        if (child.id) byId.set(child.id, node.children.at(-1));
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentElement) child.parentElement.removeChild(child);
        const idx = ref ? node.children.indexOf(ref) : -1;
        child.parentElement = node;
        child.parentNode = node;
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      insertAdjacentElement(pos, el) {
        if (pos === 'afterend' && node.parentElement) {
          const next = node.nextElementSibling;
          node.parentElement.insertBefore(el, next);
        }
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentElement = null;
        child.parentNode = null;
        if (child.id && byId.get(child.id) === child) byId.delete(child.id);
        return child;
      },
      remove() { if (node.parentElement) node.parentElement.removeChild(node); },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === node) return true; cur = cur.parentElement; }
        return false;
      },
      getBoundingClientRect() { return { left: 100, top: 10, right: 1500, bottom: 900, width: 1400, height: 890 }; },
      querySelector(sel) {
        const mAttr = /\[([a-z0-9-]+)="?([^"\]]+)"?\]/i.exec(sel);
        const find = (el) => {
          for (const c of el.children) {
            if (mAttr && c.getAttribute(mAttr[1]) === mAttr[2]) return c;
            const hit = find(c);
            if (hit) return hit;
          }
          return null;
        };
        return find(node);
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn, capture) {
        const map = capture ? captureListeners : listeners;
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      removeEventListener(type, fn, capture) {
        const map = capture ? captureListeners : listeners;
        const arr = map.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatch(type, extra = {}) {
        const ev = { type, target: node, clientX: 40, clientY: 80, preventDefault() {}, stopPropagation() {}, ...extra };
        const chain = [];
        let cur = node;
        while (cur) { chain.unshift(cur); cur = cur.parentElement; }
        for (const anc of chain) {
          for (const fn of (anc._captureListeners.get(type) || []).slice()) fn(ev);
        }
        for (const fn of (listeners.get(type) || []).slice()) fn(ev);
      },
      _captureListeners: captureListeners,
    };
    if (attrs.id) byId.set(attrs.id, node);
    return node;
  }

  const doc = {
    readyState: 'complete',
    title: 'Antigravity',
    head: makeNode('head'),
    body: makeNode('body'),
    documentElement: makeNode('html'),
    listeners: new Map(),
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => {
      const n = byId.get(id);
      return n && n.isConnected ? n : null;
    },
    contains: (el) => Boolean(el && el.isConnected),
    querySelector(sel) {
      return doc.body.querySelector(sel) || doc.head.querySelector(sel);
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, []);
      doc.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = doc.listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatch(type, extra = {}) {
      const ev = { type, target: extra.target || doc.body, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of (doc.listeners.get(type) || []).slice()) fn(ev);
    },
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  // Build sidebar, split main & titlebar matching live Antigravity layout
  const split = makeNode('div', { 'data-testid': 'sidebar-split' });
  const sidebarWrap = makeNode('div');
  const sidebarNav = makeNode('div', { 'data-testid': 'sidebar-navigation-items' });
  const mgmt = makeNode('a', { 'data-testid': 'agy-management-trigger' });
  sidebarNav.appendChild(mgmt);
  sidebarWrap.appendChild(sidebarNav);
  const divider = makeNode('div');
  const mainPane = makeNode('main');
  split.appendChild(sidebarWrap);
  split.appendChild(divider);
  split.appendChild(mainPane);
  doc.body.appendChild(split);

  const titlebar = makeNode('div');
  if (hasPowertools) {
    const ptWrap = makeNode('span');
    const ptBtn = makeNode('button', { 'data-testid': 'agy-titlebar-quick-trigger' });
    ptWrap.appendChild(ptBtn);
    titlebar.appendChild(ptWrap);
  }
  const moreBtn = makeNode('button', { 'data-testid': 'titlebar-more-actions' });
  titlebar.appendChild(moreBtn);
  doc.body.appendChild(titlebar);

  const timers = [];
  const win = {
    innerWidth: 1600,
    innerHeight: 900,
    history: { pushState() {}, replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
    performance: { now: () => 10 },
    __dshNativePanelsReport(raw) { reports.push(JSON.parse(raw)); },
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    history: win.history,
    performance: win.performance,
    getComputedStyle: () => ({ display: 'flex' }),
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    WeakMap,
    Map,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    encodeURIComponent,
  });

  const panelList = panels === null
    ? [{ id: 'pilot', title: 'Agy-DSH通信', icon: 'data:image/svg+xml;base64,PHN2Zy8+' }]
    : panels;

  const script = buildRendererBootstrapScript({
    version: '1.1.0',
    httpOrigin: 'http://127.0.0.1:43210',
    pageToken: 'a'.repeat(32),
    showReloadButton,
    forceReset: true,
    panels: panelList,
  });
  vm.runInContext(script, ctx);

  return { doc, win, makeNode, titlebar, sidebarNav, reports, timers, api: win.__dshNativePanels };
}

test('CSS 满足 TCB_Style_S1 零禁令且包含 -webkit-app-region:no-drag 与设置目录样式', () => {
  const css = rendererCss();
  assert.ok(css.includes('.dsnp-reload-btn'));
  assert.ok(css.includes('-webkit-app-region:no-drag'));
  assert.ok(css.includes('.dsnp-reload-menu'));
  assert.ok(css.includes('.dsnp-settings-section'));
  assert.ok(css.includes('margin-bottom:16px'), '原生设置分组底部须保留留白以与提供反馈区分');
  assert.ok(css.includes('.dsnp-settings-pane'));
  assert.ok(css.includes('z-index:15'));
  assert.ok(!css.includes('.dsnp-reload-sep'), '移除隐藏项后不应保留多余分隔线样式');
  assert.ok(css.includes('prefers-reduced-motion:reduce'));
  assert.doesNotMatch(css, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(css, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(css, /ease-in\b/i);
});

test('标题栏按钮插入在 Powertools 包装节点之前，右键仅保留 3 项重载操作，侧栏无右键隐藏菜单', () => {
  const h = makeDomHarness({ showReloadButton: true, hasPowertools: true });
  const health = h.api.health();
  assert.equal(health.reloadButtonEnabled, true);
  assert.equal(health.reloadButtonAttached, true);
  assert.equal(health.sidebarSettingsAttached, true);

  // Titlebar order: [reloadBtn, ptWrap, moreBtn]
  assert.equal(h.titlebar.children.length, 3);
  assert.equal(h.titlebar.children[0].id, RELOAD_BTN_ID);
  assert.ok(h.titlebar.children[1].querySelector('[data-testid="agy-titlebar-quick-trigger"]'));
  assert.equal(h.titlebar.children[2].getAttribute('data-testid'), 'titlebar-more-actions');

  const btn = h.doc.getElementById(RELOAD_BTN_ID);
  assert.ok(btn);

  // 左键直接上报 reload-request (plugins)
  btn.dispatch('click');
  assert.deepEqual(h.reports.at(-1), { type: 'reload-request', mode: 'plugins' });
  assert.equal(btn.classList.contains('is-busy'), true);
  h.api.reloadStatus({ ok: true, mode: 'plugins', message: '完成' });
  assert.equal(btn.classList.contains('is-busy'), false);

  // 右键打开 3 项菜单（无隐藏按钮项、无分隔线），重启 Antigravity 须二次点击才发送
  btn.dispatch('contextmenu');
  const menu = h.doc.getElementById(RELOAD_MENU_ID);
  assert.ok(menu);
  assert.equal(menu.children.length, 3);
  assert.deepEqual(menu.children.map((c) => c.getAttribute('data-dsnp-reload-mode')), ['plugins', 'page', 'app']);
  assert.ok(!menu.children.some((c) => c.textContent.includes('隐藏')));

  const appItem = menu.children[2];
  const beforeAppCount = h.reports.length;
  appItem.dispatch('click');
  assert.equal(h.reports.length, beforeAppCount, '首次点击只进入确认态');
  assert.equal(appItem.classList.contains('is-armed'), true);
  appItem.dispatch('click');
  assert.deepEqual(h.reports.at(-1), { type: 'reload-request', mode: 'app' });

  // 侧栏右键不再弹出任何隐藏/显示菜单
  const navGroup = h.doc.getElementById(NAV_CONTAINER_ID);
  navGroup.dispatch('contextmenu');
  assert.equal(h.doc.getElementById(RELOAD_MENU_ID), null);

  // 通过宿主 API 仍可切换按钮显隐
  assert.equal(h.api.setReloadButtonVisible(false), false);
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
  assert.equal(h.api.setReloadButtonVisible(true), true);
  assert.ok(h.doc.getElementById(RELOAD_BTN_ID));

  // dispose 清理全部注入 DOM
  h.api.dispose();
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
  assert.equal(h.doc.getElementById(RELOAD_MENU_ID), null);
  assert.equal(h.doc.getElementById(NAV_CONTAINER_ID), null);
});

test('点击小江挂件、挂件菜单、忽略标记节点或重载菜单时不误关当前打开的面板', () => {
  const h = makeDomHarness({ showReloadButton: true, hasPowertools: true });
  h.api.open(HOST_SETTINGS_PANEL_ID);
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);
  assert.equal(h.api.health().visible, true);

  // .dshwv-root 内点击
  const whaleRoot = h.makeNode('div', { class: 'dshwv-root' });
  const whaleImg = h.makeNode('img', { class: 'dshwv-img' });
  whaleRoot.appendChild(whaleImg);
  h.doc.body.appendChild(whaleRoot);
  h.doc.dispatch('pointerdown', { target: whaleImg });
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);

  // .dshwv-menu 内点击
  const whaleMenu = h.makeNode('div', { class: 'dshwv-menu' });
  const whaleMenuItem = h.makeNode('button');
  whaleMenu.appendChild(whaleMenuItem);
  h.doc.body.appendChild(whaleMenu);
  h.doc.dispatch('pointerdown', { target: whaleMenuItem });
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);

  // window.__dshWhaleBodyNodes 内点击（即使无 dshwv-* 类）
  const extraWhale = h.makeNode('div');
  const extraChild = h.makeNode('span');
  extraWhale.appendChild(extraChild);
  h.doc.body.appendChild(extraWhale);
  h.win.__dshWhaleBodyNodes = [extraWhale];
  h.doc.dispatch('pointerdown', { target: extraChild });
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);

  // data-dsnp-ignore-outside="true" 节点点击
  const ignoredWrap = h.makeNode('div', { 'data-dsnp-ignore-outside': 'true' });
  const ignoredBtn = h.makeNode('button');
  ignoredWrap.appendChild(ignoredBtn);
  h.doc.body.appendChild(ignoredWrap);
  h.doc.dispatch('pointerdown', { target: ignoredBtn });
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);

  // #dsh-native-reload-menu 内点击
  const reloadBtn = h.doc.getElementById(RELOAD_BTN_ID);
  reloadBtn.dispatch('contextmenu');
  const reloadMenu = h.doc.getElementById(RELOAD_MENU_ID);
  assert.ok(reloadMenu);
  h.doc.dispatch('pointerdown', { target: reloadMenu.children[0] });
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);

  // 右键菜单打开时首次点击外部只关闭菜单并保留当前面板，第二次点击外部才关闭面板
  const outsideNode = h.makeNode('div', { class: 'host-area' });
  h.doc.body.appendChild(outsideNode);
  h.doc.dispatch('pointerdown', { target: outsideNode });
  assert.equal(h.doc.getElementById(RELOAD_MENU_ID), null);
  assert.equal(h.api.health().active, HOST_SETTINGS_PANEL_ID);
  h.doc.dispatch('pointerdown', { target: outsideNode });
  assert.equal(h.api.health().active, null);
  assert.equal(h.api.health().visible, false);
  assert.equal(h.api.health().lastHideReason, 'outside-pointer');
});

test('showReloadButton=false 且 panels=[] 时仍注入左侧栏「面板设置」并可打开 /host/settings', () => {
  const h = makeDomHarness({ showReloadButton: false, hasPowertools: true, panels: [] });
  const health = h.api.health();
  assert.equal(health.reloadButtonEnabled, false);
  assert.equal(health.reloadButtonAttached, false);
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
  assert.equal(health.navAttached, true);
  assert.equal(health.sidebarSettingsAttached, true);
  assert.equal(health.buttons.length, 1);
  assert.equal(health.buttons[0].id, HOST_SETTINGS_PANEL_ID);
  assert.equal(health.buttons[0].title, HOST_SETTINGS_TITLE);

  const settingsBtn = h.doc.getElementById(SIDEBAR_SETTINGS_BTN_ID);
  assert.ok(settingsBtn);
  settingsBtn.dispatch('click');
  const after = h.api.health();
  assert.equal(after.active, HOST_SETTINGS_PANEL_ID);
  assert.equal(after.visible, true);
  assert.equal(after.iframeCount, 1);

  const frame = h.doc.querySelector('[data-dsnp-frame="' + HOST_SETTINGS_PANEL_ID + '"]');
  assert.ok(frame);
  assert.ok(frame.src.startsWith('http://127.0.0.1:43210/host/settings?token='));
});

test('原生设置窗口注入独立目录「原生面板 -> 面板设置」，支持与原生项无缝切换并无损 updatePanels', () => {
  const h = makeDomHarness({ showReloadButton: true, hasPowertools: true });

  // 模拟 Antigravity 原生设置弹窗 DOM
  const settingsSidebar = h.makeNode('div', { 'data-testid': 'settings-sidebar' });
  const scrollList = h.makeNode('div', { class: 'flex-1 overflow-y-auto' });
  const generalBtn = h.makeNode('button', { 'data-testid': 'settings-nav-item-General' });
  const spacer = h.makeNode('div', { class: 'flex-1' });
  const feedbackBtn = h.makeNode('button', { 'data-testid': 'settings-nav-item-Provide Feedback' });
  scrollList.appendChild(generalBtn);
  scrollList.appendChild(spacer);
  scrollList.appendChild(feedbackBtn);
  settingsSidebar.appendChild(scrollList);

  const paneWrap = h.makeNode('div', { class: 'relative w-full h-full flex flex-col' });
  const scroller = h.makeNode('div', { 'data-testid': 'settings-main-scroller' });
  paneWrap.appendChild(scroller);

  h.doc.body.appendChild(settingsSidebar);
  h.doc.body.appendChild(paneWrap);

  const synced = h.api.sync();
  assert.equal(synced.nativeSettingsAttached, true);
  assert.equal(synced.nativeSettingsActive, false);

  const section = h.doc.getElementById(SETTINGS_SECTION_ID);
  assert.ok(section);
  assert.equal(section.parentElement, scrollList);
  assert.equal(section.nextElementSibling, spacer, '应插入在 flex-1 占位 div 之前');
  assert.equal(section.children[0].textContent, HOST_SETTINGS_SECTION_TITLE);

  // 点击独立目录按钮：激活嵌入窗格
  const navBtn = h.doc.getElementById(SETTINGS_NAV_ITEM_ID);
  assert.ok(navBtn);
  navBtn.dispatch('click');
  assert.equal(h.api.health().nativeSettingsActive, true);
  assert.equal(settingsSidebar.getAttribute('data-dsnp-settings-active'), 'true');
  assert.equal(navBtn.classList.contains('is-active'), true);
  assert.equal(navBtn.getAttribute('aria-current'), 'page');

  const pane = h.doc.getElementById(SETTINGS_PANE_ID);
  assert.ok(pane);
  assert.equal(pane.parentElement, paneWrap);
  assert.equal(pane.style.display, 'block');
  assert.ok(pane.children[0].src.includes('/host/settings?token='));
  assert.ok(pane.children[0].src.includes('&embed=settings'));

  // 无损 updatePanels 变更外部面板列表：不销毁已打开的设置窗格或主 overlay 设置页
  h.api.open(HOST_SETTINGS_PANEL_ID);
  const afterUpdate = h.api.updatePanels([
    { id: 'pilot', title: 'Agy-DSH通信', icon: 'data:image/svg+xml;base64,PHN2Zy8+' },
    { id: 'memory', title: '记忆库', icon: 'data:image/svg+xml;base64,PHN2Zy8+' },
  ], false);
  assert.equal(afterUpdate.active, HOST_SETTINGS_PANEL_ID);
  assert.equal(afterUpdate.nativeSettingsActive, true);
  assert.equal(afterUpdate.reloadButtonEnabled, false);
  assert.equal(afterUpdate.buttons.length, 3); // pilot + memory + __host_settings__

  // 点击原生设置项 General：立即隐藏窗格并清除选中标记
  generalBtn.dispatch('click');
  assert.equal(h.api.health().nativeSettingsActive, false);
  assert.equal(settingsSidebar.getAttribute('data-dsnp-settings-active'), null);
  assert.equal(navBtn.classList.contains('is-active'), false);
  assert.equal(pane.style.display, 'none');

  // 再次打开并在搜索框输入文字：自动隐藏窗格
  navBtn.dispatch('click');
  assert.equal(h.api.health().nativeSettingsActive, true);
  const searchInput = h.makeNode('input');
  settingsSidebar.appendChild(searchInput);
  searchInput.dispatch('input');
  assert.equal(h.api.health().nativeSettingsActive, false);

  // 关闭设置窗口后 sync 清理窗格
  navBtn.dispatch('click');
  assert.equal(h.api.health().nativeSettingsActive, true);
  settingsSidebar.remove();
  paneWrap.remove();
  const afterClose = h.api.sync();
  assert.equal(afterClose.nativeSettingsAttached, false);
  assert.equal(afterClose.nativeSettingsActive, false);
  assert.equal(h.doc.getElementById(SETTINGS_PANE_ID), null);

  // 回归断言：含空格选择器加引号、updatePanels/populateNavContainer 清理 hoverTimers、菜单外部点击不误关面板
  const script = buildRendererBootstrapScript({
    httpOrigin: 'http://127.0.0.1:43210',
    pageToken: '0123456789abcdef',
    panels: [],
  });
  assert.ok(script.includes('node.querySelector("[data-testid=\\"settings-nav-item-Provide Feedback\\"]")'));
  assert.equal(script.includes('[data-testid=settings-nav-item-Provide Feedback]'), false);
  assert.ok(script.includes('function populateNavContainer(host) {\n    hoverTimers.forEach(function(t){ clearTimeout(t); });\n    hoverTimers.clear();'));
  assert.ok(script.includes('buttons.has(item.id) && !entries.has(item.id)'));
  assert.ok(script.includes('if (reloadMenu) { closeReloadMenu(); return; }'));
});

test('discoverSidecarLeaderPids 过滤自身/死亡/过期 PID 并去重', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-reload-pids-'));
  try {
    const now = 1_700_000_000_000;
    const mk = (dir, file, data) => {
      const p = path.join(root, dir);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, file), JSON.stringify(data), 'utf8');
    };
    mk('dsh2agy-native-panels', 'leader.json', { pid: 1111, updatedAt: now, ttlMs: 10000 });
    mk('dsh2agy-whale-widget', 'overlay-leader.json', { pid: 2222, updatedAtMs: now - 1000, ttlMs: 10000 });
    mk('dsh2agy-zeta', 'leader.json', { pid: 2222, updatedAt: now, ttlMs: 10000 }); // duplicate PID
    mk('dsh2agy-dead', 'leader.json', { pid: 3333, updatedAt: now, ttlMs: 10000 });
    mk('dsh2agy-stale', 'leader.json', { pid: 4444, updatedAt: now - 120000, ttlMs: 10000 });
    mk('unrelated-plugin', 'leader.json', { pid: 5555, updatedAt: now, ttlMs: 10000 });
    mk('dsh2agy-self', 'leader.json', { pid: process.pid, updatedAt: now, ttlMs: 10000 });

    const aliveSet = new Set([1111, 2222, 4444, 5555, process.pid]);
    const list = discoverSidecarLeaderPids({
      pluginDataRoot: root,
      nowMs: now,
      isPidAlive: (pid) => aliveSet.has(pid),
    });
    assert.deepEqual(list, [{ pluginId: 'dsh2agy-whale-widget', pid: 2222, file: 'overlay-leader.json' }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createReloadController 覆盖 plugins/page/app/非法模式与节流', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-ctrl-'));
  const dataDir = path.join(root, 'dsh2agy-native-panels');
  const whaleDir = path.join(root, 'dsh2agy-whale-widget');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(whaleDir, { recursive: true });
  const now = 1_700_000_000_000;
  fs.writeFileSync(path.join(whaleDir, 'overlay-leader.json'), JSON.stringify({ pid: 9001, updatedAtMs: now, ttlMs: 10000 }));

  const events = [];
  let clock = now;
  const ctrl = createReloadController({
    dataDir,
    pluginDataRoot: root,
    now: () => clock,
    throttleMs: 3000,
    selfExitDelayMs: 5,
    isPidAlive: (pid) => pid === 9001,
    killImpl: (pid, sig) => events.push({ type: 'kill', pid, sig }),
    onRescan: async () => events.push({ type: 'rescan' }),
    onSelfExit: (reason) => events.push({ type: 'exit', reason }),
    httpHost: { clearHtmlCache: () => events.push({ type: 'clearCache' }) },
    panelHost: {
      renderer: {
        closePanels: async () => events.push({ type: 'closePanels' }),
        evaluate: async (expr) => events.push({ type: 'eval', expr }),
      },
    },
    execPath: 'C:\\Fake\\Antigravity.exe',
    existsSync: (p) => p === 'C:\\Fake\\Antigravity.exe',
    resolveNode: () => 'node',
    platform: 'win32',
    env: {
      PATH: 'C:\\Windows\\System32',
      USERPROFILE: 'C:\\Users\\demo',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--inspect',
      ANTIGRAVITY_SIDECAR_FOO: 'bar',
      AGY_RELAUNCH_DETACH_SELF: '1',
    },
    spawnImpl: (cmd, args, opts) => {
      events.push({ type: 'spawn', cmd, args, opts });
      return { unref: () => events.push({ type: 'unref' }) };
    },
  });

  try {
    assert.equal((await ctrl.execute('bogus')).error, 'invalid_mode');

    const clean = scrubElectronEnv({
      PATH: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\demo',
      ELECTRON_RUN_AS_NODE: '1',
      node_options: '--max-old-space-size=1024',
      ANTIGRAVITY_SIDECAR_TOKEN: 'secret',
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
      AGY_UPDATE_STAGE: '1',
      AGY_ONBOARDING_SKIP: '1',
      AGY_RELAUNCH_FROM_CMD: '1',
      AGY_POWERTOOLS_VERSION: '1.0',
    });
    assert.deepEqual(clean, { PATH: 'C:\\Windows', USERPROFILE: 'C:\\Users\\demo' });

    const pRes = await ctrl.execute('plugins');
    assert.equal(pRes.ok, true);
    assert.equal(pRes.restartedSidecars.length, 1);
    assert.equal(pRes.restartedSidecars[0].pid, 9001);
    assert.equal(pRes.selfRestartScheduled, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(events.some((e) => e.type === 'rescan'));
    assert.ok(events.some((e) => e.type === 'clearCache'));
    assert.ok(events.some((e) => e.type === 'kill' && e.pid === 9001 && e.sig === 'SIGTERM'));
    assert.ok(events.some((e) => e.type === 'exit' && e.reason === 'reload-plugins'));

    // Throttled inside 3s
    assert.equal((await ctrl.execute('page')).error, 'throttled');

    clock += 4000;
    const pgRes = await ctrl.execute('page');
    assert.equal(pgRes.ok, true);
    assert.ok(events.some((e) => e.type === 'closePanels'));
    assert.ok(events.some((e) => e.type === 'eval' && e.expr.includes('location.reload()')));

    clock += 4000;
    const appRes = await ctrl.execute('app');
    assert.equal(appRes.ok, true);
    assert.equal(appRes.launchMethod, 'spawn-detached');
    const sp = events.find((e) => e.type === 'spawn');
    assert.ok(sp);
    assert.equal(sp.opts.detached, true);
    assert.equal(sp.opts.windowsHide, true);
    assert.equal(sp.args[0], path.join(dataDir, 'restart-helper.cjs'));
    assert.equal(sp.opts.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(sp.opts.env.NODE_OPTIONS, undefined);
    assert.equal(sp.opts.env.ANTIGRAVITY_SIDECAR_FOO, undefined);
    assert.equal(sp.opts.env.PATH, 'C:\\Windows\\System32');
    const helperContent = fs.readFileSync(sp.args[0], 'utf8');
    assert.ok(helperContent.includes('ELECTRON_RUN_AS_NODE'));
    assert.ok(helperContent.includes('--remote-debugging-port=0'));
    assert.ok(helperContent.includes('launch-windows.mjs'));
    assert.ok(helperContent.includes('last-restart.json'));
    assert.doesNotThrow(() => new Function(helperContent));
    assert.ok(events.some((e) => e.type === 'unref'));

    // 验证 Windows WMI 路径成功与失败回退 spawn
    const wmiCalls = [];
    const ctrlWmiOk = createReloadController({
      dataDir,
      platform: 'win32',
      execPath: 'C:\\Fake\\Antigravity.exe',
      existsSync: (p) => p === 'C:\\Fake\\Antigravity.exe',
      resolveNode: () => 'C:\\Program Files\\nodejs\\node.exe',
      wmiLaunch: (cmd) => { wmiCalls.push(cmd); return { ok: true, pid: 43210 }; },
      spawnImpl: () => { throw new Error('WMI 成功时不应回退 spawn'); },
    });
    const wmiRes = await ctrlWmiOk.execute('app');
    assert.equal(wmiRes.ok, true);
    assert.equal(wmiRes.launchMethod, 'wmi-detached');
    assert.equal(wmiRes.pid, 43210);
    assert.ok(wmiCalls[0].includes('restart-helper.cjs'));

    const ctrlWmiFail = createReloadController({
      dataDir,
      platform: 'win32',
      execPath: 'C:\\Fake\\Antigravity.exe',
      existsSync: (p) => p === 'C:\\Fake\\Antigravity.exe',
      resolveNode: () => 'C:\\Program Files\\nodejs\\node.exe',
      wmiLaunch: () => ({ ok: false, error: 'denied' }),
      spawnImpl: (cmd, args, opts) => { events.push({ type: 'wmi-fallback', cmd, args, opts }); return { unref() {} }; },
    });
    const fbRes = await ctrlWmiFail.execute('app');
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.launchMethod, 'spawn-detached');
    assert.ok(events.some((e) => e.type === 'wmi-fallback'));

    const unixHelper = buildRestartHelperScript({ executable: '/usr/bin/antigravity', platform: 'linux' });
    assert.ok(unixHelper.includes('--remote-debugging-port=0'));
    assert.ok(unixHelper.includes('ELECTRON_RUN_AS_NODE'));
    assert.doesNotThrow(() => new Function(unixHelper));

    assert.equal(resolveAntigravityExecutable({ execPath: 'C:\\Fake\\Antigravity.exe', existsSync: (p) => p === 'C:\\Fake\\Antigravity.exe' }), 'C:\\Fake\\Antigravity.exe');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('POST /api/reload 与 GET/PUT /api/config 鉴权及 titlebarReload 持久化', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-http-cfg-'));
  const fakePool = { panels: [], statusAll: () => [], status: () => null, openPanelData: () => null };
  const reloads = [];
  const host = new LocalPanelHttpHost({
    pool: fakePool,
    onReload: async (mode) => { reloads.push(mode); return { ok: true, mode }; },
    onGetConfig: () => readConfig({ dataDir: dir }),
    onUpdateConfig: async (patch) => writeConfig({ ...readConfig({ dataDir: dir }), ...patch }, { dataDir: dir }),
  });
  t.after(async () => { await host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  await host.start();

  assert.equal(defaultConfig().titlebarReload, true);
  assert.equal(normalizeConfig({ titlebarReload: false }).titlebarReload, false);
  assert.equal(normalizeConfig({}).titlebarReload, true);

  // 未授权统一 401
  assert.equal((await fetch(host.origin + '/api/reload', { method: 'POST' })).status, 401);
  assert.equal((await fetch(host.origin + '/api/config')).status, 401);

  const auth = '?token=' + encodeURIComponent(host.token);
  assert.equal((await fetch(host.origin + '/api/reload' + auth, { method: 'GET' })).status, 405);
  assert.equal((await fetch(host.origin + '/api/reload' + auth, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'bad' }),
  })).status, 400);

  const okReload = await (await fetch(host.origin + '/api/reload' + auth, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'plugins' }),
  })).json();
  assert.equal(okReload.ok, true);
  assert.deepEqual(reloads, ['plugins']);

  const cfg1 = await (await fetch(host.origin + '/api/config' + auth)).json();
  assert.equal(cfg1.config.titlebarReload, true);

  const cfg2 = await (await fetch(host.origin + '/api/config' + auth, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ titlebarReload: false }),
  })).json();
  assert.equal(cfg2.config.titlebarReload, false);
  assert.equal(readConfig({ dataDir: dir }).titlebarReload, false);
});
