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
  rendererCss,
  buildRendererBootstrapScript,
} from '../lib/renderer-client.mjs';
import {
  discoverSidecarLeaderPids,
  resolveAntigravityExecutable,
  createReloadController,
} from '../lib/reload-controller.mjs';
import { defaultConfig, normalizeConfig, readConfig, writeConfig } from '../lib/panel-registry.mjs';
import { LocalPanelHttpHost } from '../lib/local-http-host.mjs';

function makeDomHarness({ showReloadButton = true, hasPowertools = true } = {}) {
  const reports = [];
  const byId = new Map();

  function makeNode(tag, attrs = {}) {
    const listeners = new Map();
    const attrMap = new Map(Object.entries(attrs));
    const classes = new Set();
    const node = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id: attrs.id || '',
      className: '',
      textContent: '',
      innerHTML: '',
      style: { cssText: '', setProperty(k, v) { this[k] = v; } },
      children: [],
      parentElement: null,
      parentNode: null,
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
        add(...ns) { for (const n of ns) classes.add(n); },
        remove(...ns) { for (const n of ns) classes.delete(n); },
        contains(n) { return classes.has(n); },
        toggle(n, force) {
          const next = force === undefined ? !classes.has(n) : Boolean(force);
          if (next) classes.add(n); else classes.delete(n);
          return next;
        },
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') { node.id = String(v); byId.set(node.id, node); }
      },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      removeAttribute(k) { attrMap.delete(k); },
      appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        child.parentElement = node;
        child.parentNode = node;
        node.children.push(child);
        if (child.id) byId.set(child.id, child);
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
      getBoundingClientRect() { return { left: 100, top: 10, right: 1500, bottom: 38, width: 28, height: 28 }; },
      querySelector(sel) {
        const mTid = /data-testid="?([^"\]]+)"?/.exec(sel);
        const find = (el) => {
          for (const c of el.children) {
            if (mTid && c.getAttribute('data-testid') === mTid[1]) return c;
            const hit = find(c);
            if (hit) return hit;
          }
          return null;
        };
        return find(node);
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatch(type, extra = {}) {
        const ev = { type, target: node, clientX: 40, clientY: 80, preventDefault() {}, stopPropagation() {}, ...extra };
        for (const fn of (listeners.get(type) || []).slice()) fn(ev);
      },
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
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  // Build sidebar & titlebar matching live Antigravity layout
  const sidebarNav = makeNode('div', { 'data-testid': 'sidebar-navigation-items' });
  const mgmt = makeNode('a', { 'data-testid': 'agy-management-trigger' });
  sidebarNav.appendChild(mgmt);
  doc.body.appendChild(sidebarNav);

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

  const script = buildRendererBootstrapScript({
    version: '1.1.0',
    httpOrigin: 'http://127.0.0.1:43210',
    pageToken: 'a'.repeat(32),
    showReloadButton,
    forceReset: true,
    panels: [{ id: 'pilot', title: 'Agy-DSH通信', icon: 'data:image/svg+xml;base64,PHN2Zy8+' }],
  });
  vm.runInContext(script, ctx);

  return { doc, win, titlebar, sidebarNav, reports, timers, api: win.__dshNativePanels };
}

test('CSS 满足 TCB_Style_S1 零禁令并包含 -webkit-app-region:no-drag', () => {
  const css = rendererCss();
  assert.ok(css.includes('.dsnp-reload-btn'));
  assert.ok(css.includes('-webkit-app-region:no-drag'));
  assert.ok(css.includes('.dsnp-reload-menu'));
  assert.ok(css.includes('prefers-reduced-motion:reduce'));
  assert.doesNotMatch(css, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(css, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(css, /ease-in\b/i);
});

test('标题栏按钮插入在 Powertools 包装节点之前，左键/右键/二次确认/隐藏与侧栏重开均正常', () => {
  const h = makeDomHarness({ showReloadButton: true, hasPowertools: true });
  const health = h.api.health();
  assert.equal(health.reloadButtonEnabled, true);
  assert.equal(health.reloadButtonAttached, true);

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

  // 右键打开 4 项菜单，重启 Antigravity 须二次点击才发送
  btn.dispatch('contextmenu');
  const menu = h.doc.getElementById(RELOAD_MENU_ID);
  assert.ok(menu);
  assert.equal(menu.children.length, 5); // 3 items + sep + hide item
  const appItem = menu.children[2];
  assert.equal(appItem.getAttribute('data-dsnp-reload-mode'), 'app');
  const beforeAppCount = h.reports.length;
  appItem.dispatch('click');
  assert.equal(h.reports.length, beforeAppCount, '首次点击只进入确认态');
  assert.equal(appItem.classList.contains('is-armed'), true);
  appItem.dispatch('click');
  assert.deepEqual(h.reports.at(-1), { type: 'reload-request', mode: 'app' });

  // 右键菜单隐藏按钮
  btn.dispatch('contextmenu');
  const menu2 = h.doc.getElementById(RELOAD_MENU_ID);
  const hideItem = menu2.children[4];
  assert.equal(hideItem.getAttribute('data-dsnp-reload-action'), 'hide-reload');
  hideItem.dispatch('click');
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
  assert.deepEqual(h.reports.at(-1), { type: 'config-toggle', key: 'titlebarReload', value: false });

  // 侧栏右键重新开启
  const navGroup = h.doc.getElementById(NAV_CONTAINER_ID);
  navGroup.dispatch('contextmenu');
  const sbMenu = h.doc.getElementById(RELOAD_MENU_ID);
  assert.ok(sbMenu);
  assert.equal(sbMenu.children[0].textContent, '显示右上角重载按钮');
  sbMenu.children[0].dispatch('click');
  assert.ok(h.doc.getElementById(RELOAD_BTN_ID));
  assert.deepEqual(h.reports.at(-1), { type: 'config-toggle', key: 'titlebarReload', value: true });

  // dispose 清理全部注入 DOM
  h.api.dispose();
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
  assert.equal(h.doc.getElementById(RELOAD_MENU_ID), null);
  assert.equal(h.doc.getElementById(NAV_CONTAINER_ID), null);
});

test('showReloadButton=false 时默认不渲染按钮', () => {
  const h = makeDomHarness({ showReloadButton: false, hasPowertools: true });
  assert.equal(h.api.health().reloadButtonEnabled, false);
  assert.equal(h.api.health().reloadButtonAttached, false);
  assert.equal(h.doc.getElementById(RELOAD_BTN_ID), null);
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
    spawnImpl: (cmd, args, opts) => {
      events.push({ type: 'spawn', cmd, opts, script: args[1] });
      return { unref: () => events.push({ type: 'unref' }) };
    },
  });

  try {
    assert.equal((await ctrl.execute('bogus')).error, 'invalid_mode');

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
    const sp = events.find((e) => e.type === 'spawn');
    assert.ok(sp);
    assert.equal(sp.opts.detached, true);
    assert.equal(sp.opts.windowsHide, true);
    assert.ok(events.some((e) => e.type === 'unref'));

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
