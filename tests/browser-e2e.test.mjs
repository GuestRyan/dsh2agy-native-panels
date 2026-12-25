import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { startNativePanelsHost } from '../sidecars/native-panels/main.mjs';
import { CdpConnection, parseDevToolsActivePort } from '../lib/cdp-client.mjs';
import { NodeLoopbackWebSocket } from '../lib/loopback-websocket.mjs';

// 可选的真实浏览器验收：只连接临时 headless Chromium 中的回环测试页，不接触正在运行的 Antigravity。
function findBrowser() {
  if (process.env.AGY_E2E_BROWSER && fs.existsSync(process.env.AGY_E2E_BROWSER)) return process.env.AGY_E2E_BROWSER;
  const candidates = [];
  if (process.platform === 'win32') {
    for (const root of [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  }
  return candidates.find((file) => fs.existsSync(file)) || null;
}

const browserPath = findBrowser();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(probe, label, timeout = 12000, interval = 50) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last; } catch (err) { last = err; }
    await sleep(interval);
  }
  throw new Error('Timed out waiting for ' + label + ': ' + (last instanceof Error ? last.message : JSON.stringify(last)));
}

const fixtureHtml = [
  '<!doctype html><html><head><meta charset="utf-8"><title>主对话 - Code - Antigravity</title>',
  '<style>',
  ':root{--sidebar-muted:rgb(255 255 255 / 0.048);--primary:#2F71E3;--background:#070708;color-scheme:dark}',
  'html,body,#root{margin:0;width:100%;height:100%;overflow:hidden;background:#070708;color:#bcbdc6;font-family:system-ui}',
  '#split{display:flex;width:100vw;height:100vh}',
  '#sidebar{width:256px;height:100%;flex:0 0 256px;box-sizing:border-box;background:#0b0d12}',
  '#divider{width:1px;height:100%;flex:0 0 1px;background:#222}',
  '#main{flex:1 1 auto;min-width:0;height:100%;background:#101218;position:relative}',
  '[data-testid=sidebar-navigation-items]{display:flex;flex-direction:column;gap:4px;width:100%;box-sizing:border-box;padding:8px}',
  '[data-testid=sidebar-navigation-items] .item{display:flex;align-items:center;height:32px;min-width:0;gap:8px;padding:4px 8px 4px 10px;border-radius:8px;box-sizing:border-box;font-size:14px}',
  '[data-testid=gy-management-trigger]{display:flex;width:100%;height:32px;align-items:center;padding-left:10px;box-sizing:border-box;color:#bcbdc6}',
  '[data-testid=plugin-nav-items]{display:contents}',
  '</style></head><body><div id="root"><div id="split" data-testid="sidebar-split">',
  '<div id="sidebar"><div data-testid="sidebar-navigation-items">',
  '<a class="item" data-testid="new-conversation-button">新建会话</a>',
  '<button class="item" data-testid="automations-button" style="border:0;background:transparent;color:inherit;text-align:left">自动化</button>',
  '<div class="item">插件</div>',
  '<span style="display:block;width:100%"><a class="item" data-testid="agy-management-trigger">Powertools</a></span>',
  '<div data-testid="plugin-nav-items" class="contents"><div class="item" data-testid="plugin-sidebar-sortable-item">Agy-DSH通信</div><div class="item" data-testid="plugin-sidebar-sortable-item">记忆库</div><div class="item" data-testid="plugin-sidebar-sortable-item">小江挂件</div></div>',
  '</div></div><div id="divider"></div><main id="main"><div class="fake-chat" style="padding:64px 24px">Roaming fixture conversation</div></main>',
  '</div></div><script>',
  'window.__fixture={pluginHtml:document.querySelector("[data-testid=plugin-nav-items]").innerHTML,navigations:0};',
  'window.addEventListener("dsh-native-panels-test",function(){window.__fixture.navigations+=1;});',
  '</script></body></html>',
].join('');

test('真实 Chromium：本地 iframe、导航插入、鼠标切换、保活与布局跟随', { skip: browserPath ? false : '未找到 Edge/Chrome；可用 AGY_E2E_BROWSER 指定可执行文件' }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-native-browser-'));
  const profile = path.join(temp, 'browser-profile');
  fs.mkdirSync(profile, { recursive: true });
  const logs = [];
  let runtime = null;
  let diagnose = null;
  let browser = null;
  let browserPort = 0;
  let fixture = null;
  try {
    fixture = http.createServer((req, res) => {
      if (req.url && req.url.startsWith('/c/') || req.url === '/favicon.ico') {
        if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(fixtureHtml);
      } else { res.writeHead(404); res.end('not found'); }
    });
    await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
    const fixtureUrl = 'http://127.0.0.1:' + fixture.address().port + '/c/browser-smoke?project=fixture';
    browser = spawn(browserPath, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync', '--no-proxy-server',
      '--force-device-scale-factor=1', '--window-size=1280,900', '--remote-debugging-port=0', '--user-data-dir=' + profile, fixtureUrl,
    ], { windowsHide: true, stdio: 'ignore', env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' } });
    const portFile = path.join(profile, 'DevToolsActivePort');
    browserPort = await waitFor(() => { try { return parseDevToolsActivePort(fs.readFileSync(portFile, 'utf8')); } catch { return 0; } }, 'DevToolsActivePort', 20000, 100);
    await waitFor(async () => {
      const targets = await (await fetch('http://127.0.0.1:' + browserPort + '/json/list')).json();
      return targets.some((target) => target.type === 'page' && target.url.startsWith(fixtureUrl.split('?')[0]));
    }, 'fixture page target', 15000, 100);
    fs.mkdirSync(path.join(temp, 'plugins-empty'), { recursive: true });
    const env = {
      ...process.env, NODE_USE_ENV_PROXY: '0', AGY_NATIVE_PANELS_DATA_DIR: path.join(temp, 'data'), AGY_NATIVE_PANELS_NODE: process.execPath,
      AGY_NATIVE_PANELS_PLUGINS_DIR: path.join(temp, 'plugins-empty'), AGY_NATIVE_PANELS_FORCE_STDIO: '1',
      ANTIGRAVITY_CDP_PORT_FILE: portFile, AGY_BROWSER_ACTIVE_PORT_FILE: portFile,
      AGY_WHALE_DATA_DIR: path.join(temp, 'whale'), AGY_DSH_PILOT_HOME: path.join(temp, 'pilot'),
      PRIME_MEMORY_DATA_DIR: path.join(temp, 'memory'), DSH_MEMORY_DATA_DIR: path.join(temp, 'memory'),
      PRIME_MEMORY_DISABLE_EMBED: '1', PRIME_MEMORY_ALLOW_WRITE: '0',
    };
    const wsFallback = process.env.AGY_E2E_WS_FALLBACK === '1';
    const wsOverride = wsFallback ? { WebSocketImpl: NodeLoopbackWebSocket } : {};
    runtime = await startNativePanelsHost({ env, log: (line) => logs.push(line), watchConfig: false, hostOptions: { verifyTimeoutMs: 4000, reconnectBaseMs: 120, reconnectMaxMs: 800, ...wsOverride } });
    const host = runtime.panelHost;
    await runtime.warmPromise;
    await waitFor(() => host.attached && host.renderer, 'CDP attach', 10000, 80);
    const renderer = () => host.renderer;
    const getHealth = async () => { const value = await renderer().getHealth(); assert.ok(value, 'renderer health is available'); return value; };
    diagnose = async () => {
      const h = host.health(); const rh = await getHealth().catch((err) => ({ error: err.message })); const safe = JSON.stringify({ health: h, renderer: rh }).split(runtime.httpHost.token).join('[redacted]');
      return safe + '\nLOGS ' + logs.join('\n').split(runtime.httpHost.token).join('[redacted]');
    };
    const pause = (predicate, label, timeout = 20000) => waitFor(async () => { const ok = await predicate(); return ok || null; }, label, timeout, 80);
    const bridgeOf = (id) => host.health().bridges.find((item) => item.panelId === id);
    const mouse = async (type, x, y, extra = {}) => renderer().cdp.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
    const clickAt = async (x, y) => {
      await mouse('mouseMoved', x, y);
      await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
      await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
    };
    const center = (rect) => ({ x: rect[0] + rect[2] / 2, y: rect[1] + rect[3] / 2 });
    const dialogCalls = [];
    runtime.pool.on('snapshot', (event) => { if (event.reason === 'tool') dialogCalls.push(event.panelId + ':' + event.name); });

    const initial = await getHealth();
    assert.equal(initial.ok, true, 'injected host is healthy');
    assert.equal(initial.version, '1.1.0');
    assert.equal(initial.protocolVersion, '2026-01-26');
    assert.equal(initial.forceReset, true);
    assert.equal(initial.mounted, true);
    assert.equal(initial.navAttached, true);
    assert.equal(initial.styleApplied, true);
    assert.equal(initial.overlayConnected, true);
    assert.equal(initial.visible, false);
    assert.equal(initial.iframeCount, 0, '首次点击前不创建 iframe');
    assert.deepEqual(initial.navOrder, ['[new-conversation-button]', '[automations-button]', 'div', '[native-panels]', 'span', '[plugin-nav-items]']);
    assert.deepEqual(initial.buttons.map((b) => [b.id, b.title, b.connected]), [['pilot', 'Agy-DSH通信', true], ['memory', '记忆库', true], ['whale', '小江挂件', true], ['__host_settings__', '面板设置', true]]);
    assert.equal(initial.sidebarSettingsAttached, true);
    for (const button of initial.buttons) {
      assert.equal(button.height, '32px'); assert.equal(button.fontSize, '14px'); assert.equal(button.gap, '8px');
      assert.equal(button.paddingLeft, '10px'); assert.equal(button.borderRadius, '8px');
      assert.equal(button.color, 'rgb(188, 189, 198)'); assert.equal(button.background, 'rgba(0, 0, 0, 0)');
      assert.equal(button.rect[3], 32); assert.equal(button.active, false);
    }
    const dom = await renderer().evaluate(`(function(){
      var nav=document.querySelector('[data-testid=sidebar-navigation-items]'); var host=document.getElementById('dsh-native-panels-nav');
      var plugins=document.querySelector('[data-testid=plugin-nav-items]'); var main=document.getElementById('main');
      var mr=main.getBoundingClientRect(); var b=document.querySelector('[data-dsnp-panel=pilot]');
      return { parent:host.parentElement===nav, beforeManagement:host.nextElementSibling.contains(document.querySelector('[data-testid=agy-management-trigger]')), beforePlugins:host.nextElementSibling.nextElementSibling===plugins, pluginItems:plugins.children.length, pluginHtmlUnchanged:plugins.innerHTML===window.__fixture.pluginHtml, labels:Array.from(host.querySelectorAll('.dsnp-nav-label')).map(function(e){return e.textContent;}), icons:Array.from(host.querySelectorAll('.dsnp-nav-icon')).map(function(e){return {complete:e.complete,width:e.naturalWidth,src:e.src.slice(0,30)};}), mainRect:{left:Math.round(mr.left),top:Math.round(mr.top),width:Math.round(mr.width),height:Math.round(mr.height)}, buttonTag:b.tagName, buttonType:b.type };
    })()`);
    assert.equal(dom.parent, true); assert.equal(dom.beforeManagement, true); assert.equal(dom.beforePlugins, true);
    assert.equal(dom.pluginItems, 3); assert.equal(dom.pluginHtmlUnchanged, true, '不改动 React 管理的插件导航子树');
    assert.deepEqual(dom.labels, ['Agy-DSH通信', '记忆库', '小江挂件', '面板设置']); assert.equal(dom.buttonTag, 'BUTTON'); assert.equal(dom.buttonType, 'button');
    assert.ok(dom.icons.every((icon) => icon.complete && icon.width > 0 && icon.src.startsWith('data:image/')), '全部侧栏图标均在真实浏览器解码成功');
    assert.deepEqual(initial.layout.rawRect, dom.mainRect);
    assert.equal(initial.layout.left, dom.mainRect.left);
    assert.equal(initial.layout.top, dom.mainRect.top + 44);
    assert.equal(initial.layout.width, dom.mainRect.width);
    assert.equal(initial.layout.height, dom.mainRect.height - 44);

    // 真实鼠标悬停 → hover 背景变化；真实点击 → 创建 pilot iframe 并完成 MCP Apps 握手。
    const pilotCenter = center(initial.buttons[0].rect);
    await mouse('mouseMoved', pilotCenter.x, pilotCenter.y);
    const hovered = await pause(async () => { const h = await getHealth(); return h.buttons[0].background !== 'rgba(0, 0, 0, 0)' ? h : null; }, 'pilot hover style', 3000);
    await sleep(180); // 等 120ms 背景过渡结束再采样最终悬停色。
    const settledHover = await getHealth();
    assert.equal(settledHover.buttons[0].active, false);
    await mouse('mousePressed', pilotCenter.x, pilotCenter.y, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseReleased', pilotCenter.x, pilotCenter.y, { button: 'left', buttons: 0, clickCount: 1 });
    await pause(() => bridgeOf('pilot') && bridgeOf('pilot').connected && bridgeOf('pilot').initialized, 'pilot MCP Apps handshake');
    await pause(async () => { const h = await getHealth(); return h.active === 'pilot' && h.visible && h.activeLoaded && h.delivered >= 1 && h.appMessages >= 2 && (bridgeOf('pilot')?.handled || 0) >= 2 ? h : null; }, 'pilot iframe load and tool-result delivery');
    const opened = await getHealth();
    assert.equal(opened.iframeCount, 1); assert.equal(opened.lastOpen.panelId, 'pilot'); assert.equal(opened.lastOpen.created, true); assert.equal(opened.lastOpen.mode, 'create');
    assert.equal(opened.buttons[0].active, true); assert.equal(opened.buttons[0].background, settledHover.buttons[0].background);
    assert.notEqual(opened.buttons[0].color, 'rgb(188, 189, 198)', '激活按钮使用主题强调色');
    assert.notEqual(opened.buttons[0].borderRadius, null); assert.ok(opened.appMessages >= 2, 'iframe 与父页面已发生双向消息');
    const pilotBridge = bridgeOf('pilot'); assert.equal(pilotBridge.hasToolResult, true); assert.ok(pilotBridge.handled >= 2);
    const frame = await renderer().evaluate(`(function(){
      var overlay=document.getElementById('dsh-native-panels-overlay'); var iframe=document.querySelector('[data-dsnp-frame=pilot]'); var os=getComputedStyle(overlay); var r=overlay.getBoundingClientRect(); var fr=iframe.getBoundingClientRect();
      return { position:os.position,zIndex:os.zIndex,display:os.display,overlay:{left:Math.round(r.left),top:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)},iframe:{left:Math.round(fr.left),top:Math.round(fr.top),width:Math.round(fr.width),height:Math.round(fr.height)},frameDisplay:getComputedStyle(iframe).display,aria:overlay.getAttribute('aria-hidden'),activePanel:overlay.getAttribute('data-active-panel') };
    })()`);
    assert.equal(frame.position, 'fixed'); assert.equal(frame.zIndex, '20'); assert.equal(frame.display, 'block'); assert.equal(frame.frameDisplay, 'block');
    assert.deepEqual(frame.overlay, { left: opened.layout.left, top: opened.layout.top, width: opened.layout.width, height: opened.layout.height });
    assert.deepEqual(frame.iframe, frame.overlay, 'iframe 精确覆盖主视区容器'); assert.equal(frame.aria, 'false'); assert.equal(frame.activePanel, 'pilot');

    // 依次用真实鼠标打开 memory、whale：各自完成握手，前一个只隐藏并保活。
    for (const id of ['memory', 'whale']) {
      const current = await getHealth(); const target = current.buttons.find((button) => button.id === id); const point = center(target.rect);
      await clickAt(point.x, point.y);
      await pause(() => { const b = bridgeOf(id); return b && b.connected && b.initialized ? b : null; }, id + ' MCP Apps handshake');
      await pause(async () => { const h = await getHealth(); return h.active === id && h.visible && h.activeLoaded && h.delivered >= 2 ? h : null; }, id + ' iframe load and refresh delivery');
      const h = await getHealth();
      assert.equal(h.iframeCount, id === 'memory' ? 2 : 3); assert.equal(h.lastOpen.created, true); assert.equal(h.lastOpen.mode, 'create');
      assert.equal(bridgeOf(id).hasToolResult, true); assert.equal(h.buttons.find((button) => button.id === id).active, true);
    }
    const allBridges = host.health().bridges;
    assert.deepEqual(allBridges.map((b) => b.panelId).sort(), ['memory', 'pilot', 'whale']);
    assert.ok(allBridges.every((b) => b.connected && b.initialized && b.hasToolResult && b.handled >= 2), '三款真实前端全部完成初始化');
    const hidden = await renderer().evaluate(`['pilot','memory','whale'].map(function(id){var f=document.querySelector('[data-dsnp-frame='+id+']');return {id:id,display:getComputedStyle(f).display,aria:f.getAttribute('aria-hidden'),connected:f.isConnected};})`);
    assert.deepEqual(hidden, [{ id: 'pilot', display: 'none', aria: 'true', connected: true }, { id: 'memory', display: 'none', aria: 'true', connected: true }, { id: 'whale', display: 'block', aria: 'false', connected: true }]);
    const report = { target: host.target.url, transport: host.WebSocketImpl === NodeLoopbackWebSocket ? 'loopback-fallback' : 'native', attachCount: host.attachCount, panels: allBridges.map((b) => ({ panelId: b.panelId, appName: b.appName, handled: b.handled })), frontendSnapshots: dialogCalls.slice(), durations: {} };

    // 切回已加载的 pilot：只改变 display，无新建 iframe；记录真实同步耗时。
    let current = await getHealth(); const pilotAgain = center(current.buttons[0].rect);
    await clickAt(pilotAgain.x, pilotAgain.y);
    const switched = await pause(async () => { const h = await getHealth(); return h.active === 'pilot' && h.visible && h.lastOpen.panelId === 'pilot' && h.lastOpen.mode === 'switch' && h.buttons[0].active ? h : null; }, 'cached pilot direct switch', 3000);
    assert.equal(switched.iframeCount, 3); assert.equal(switched.lastOpen.created, false); assert.equal(switched.delivered >= 3, true); report.durations.switchBackMs = switched.lastOpen.ms;
    assert.ok(switched.lastOpen.ms < 10, '切回已加载 iframe 的同步耗时应低于 10ms，实测 ' + switched.lastOpen.ms);
    assert.deepEqual((await renderer().evaluate(`['pilot','memory','whale'].map(function(id){return getComputedStyle(document.querySelector('[data-dsnp-frame='+id+']')).display;})`)), ['block', 'none', 'none']);

    // 主区域重排由 ResizeObserver 跟随，不需要重新打开面板。
    await renderer().evaluate(`(function(){var s=document.getElementById('sidebar');s.style.width='300px';s.style.flexBasis='300px';})()`);
    const resized = await pause(async () => { const h = await getHealth(); return h.layout.rawRect.left === 301 ? h : null; }, 'ResizeObserver layout follow');
    assert.equal(resized.layout.width, resized.layout.rawRect.width); assert.equal(resized.visible, true);
    assert.equal((await renderer().evaluate(`Math.round(document.getElementById('dsh-native-panels-overlay').getBoundingClientRect().left)`)), 301);
    await renderer().evaluate(`(function(){var s=document.getElementById('sidebar');s.style.width='256px';s.style.flexBasis='256px';})()`);
    await pause(async () => { const h = await getHealth(); return h.layout.rawRect.left === 257 ? h : null; }, 'restore layout');

    // 点击宿主之外的侧栏项：隐藏所有面板并取消高亮，iframe 保留。
    current = await getHealth(); const outside = center(current.buttons[0].rect); const doc = await renderer().evaluate(`(function(){var r=document.querySelector('[data-testid=automations-button]').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
    await clickAt(doc.x, doc.y);
    const afterOutside = await pause(async () => { const h = await getHealth(); return h.active === null && h.visible === false ? h : null; }, 'outside pointer hide', 3000);
    assert.equal(afterOutside.lastHideReason, 'outside-pointer'); assert.equal(afterOutside.iframeCount, 3); assert.ok(afterOutside.buttons.every((b) => !b.active));
    const afterSettled = await pause(async () => { const h = await getHealth(); return h.buttons.every((b) => b.background === 'rgba(0, 0, 0, 0)') ? h : null; }, 'active background fade out', 3000);
    assert.ok(afterSettled.buttons.every((b) => !b.active));
    assert.equal(await renderer().evaluate(`getComputedStyle(document.getElementById('dsh-native-panels-overlay')).display`), 'none');

    // 缓存再次打开仍不重建 iframe；之后 history.pushState 自动隐藏。
    await clickAt(outside.x, outside.y);
    const reopened = await pause(async () => { const h = await getHealth(); return h.active === 'pilot' && h.visible && h.lastOpen.created === false && h.lastOpen.mode === 'switch-back' && h.openCount === afterOutside.openCount + 1 ? h : null; }, 'cached reopen after outside click', 3000);
    report.durations.reopenMs = reopened.lastOpen.ms; assert.equal(reopened.iframeCount, 3);
    await renderer().evaluate(`history.pushState({route:'another'}, '', '/c/another-conversation?project=fixture')`);
    const navigated = await pause(async () => { const h = await getHealth(); return h.active === null && h.visible === false && h.lastHideReason === 'navigation' ? h : null; }, 'history navigation hide', 3000);
    assert.equal(navigated.iframeCount, 3); assert.equal(navigated.title, '主对话 - Code - Antigravity');
    assert.ok(navigated.buttons.every((b) => !b.active));

    // 连续两次强制重置注入后，应完整清理旧闭合并保持侧栏稳定、无重复监听与重复 iframe。
    assert.equal(await host.refreshInjection(), true);
    assert.equal(await host.refreshInjection(), true);
    const afterReinject = await getHealth();
    assert.equal(afterReinject.ok, true);
    assert.equal(afterReinject.navAttached, true);
    assert.equal(afterReinject.iframeCount, 0);
    assert.ok(afterReinject.navReattachCount <= 2, '强制重置后不应触发 ping-pong 重挂，实测 ' + afterReinject.navReattachCount);
    assert.equal(await renderer().evaluate('(window.__dshNativePanelsHistoryListeners || []).length'), 1, 'history 监听列表只保留当前实例');
    const pilotAfterReinject = center(afterReinject.buttons[0].rect);
    await clickAt(pilotAfterReinject.x, pilotAfterReinject.y);
    const reopenedAfterReinject = await pause(async () => { const h = await getHealth(); return h.active === 'pilot' && h.visible && h.iframeCount === 1 ? h : null; }, 'pilot reopen after forceReset', 3000);
    assert.equal(reopenedAfterReinject.openCount, 1);
    await clickAt(doc.x, doc.y);
    const hiddenAfterReinject = await pause(async () => { const h = await getHealth(); return h.active === null && h.visible === false && h.lastHideReason === 'outside-pointer' ? h : null; }, 'outside pointer hide after forceReset', 3000);
    assert.equal(hiddenAfterReinject.iframeCount, 1);

    // 真实鼠标打开左侧栏「面板设置」，验证 /host/settings 加载并切换 titlebarReload 不关闭当前设置页。
    const settingsBtnRect = (await getHealth()).buttons.find((b) => b.id === '__host_settings__').rect;
    const settingsCenter = center(settingsBtnRect);
    await clickAt(settingsCenter.x, settingsCenter.y);
    const settingsOpened = await pause(async () => {
      const h = await getHealth();
      return h.active === '__host_settings__' && h.visible && h.activeLoaded ? h : null;
    }, 'host settings iframe loaded', 6000);
    assert.equal(settingsOpened.active, '__host_settings__');
    const settingsFrameSrc = await renderer().evaluate(`(function(){
      var f = document.querySelector('[data-dsnp-frame="__host_settings__"]');
      return f ? f.src : '';
    })()`);
    assert.ok(settingsFrameSrc.startsWith(runtime.httpHost.origin + '/host/settings?token='));
    // 跨域 iframe 受同源策略隔离；通过宿主 PUT /api/config 验证切换 titlebarReload 实时生效且不关闭当前打开的设置页。
    const cfgUpdateRes = await fetch(runtime.httpHost.origin + '/api/config?token=' + encodeURIComponent(runtime.httpHost.token), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ titlebarReload: false }),
    });
    assert.equal(cfgUpdateRes.status, 200);
    const cfgUpdateJson = await cfgUpdateRes.json();
    assert.equal(cfgUpdateJson.config.titlebarReload, false);
    const afterToggle = await pause(async () => {
      const h = await getHealth();
      return h.active === '__host_settings__' && h.visible && h.reloadButtonEnabled === false ? h : null;
    }, 'titlebarReload false propagated without closing settings', 4000);
    assert.equal(afterToggle.reloadButtonAttached, false);

    // 验证原生设置窗口出现后自动注入独立目录「原生面板 -> 面板设置」并支持与原生项切换。
    await renderer().evaluate(`(function(){
      var modal = document.createElement('div');
      modal.id = 'mock-settings-modal';
      modal.style.cssText = 'position:fixed;inset:40px;z-index:5000;display:flex;background:#0b0f17;';
      var sb = document.createElement('div');
      sb.setAttribute('data-testid', 'settings-sidebar');
      var scroll = document.createElement('div');
      scroll.className = 'flex-1 overflow-y-auto';
      var gen = document.createElement('button');
      gen.setAttribute('data-testid', 'settings-nav-item-General');
      gen.textContent = 'General';
      var spacer = document.createElement('div');
      spacer.className = 'flex-1';
      scroll.appendChild(gen);
      scroll.appendChild(spacer);
      sb.appendChild(scroll);
      var paneWrap = document.createElement('div');
      paneWrap.style.cssText = 'position:relative;flex:1;min-width:0;min-height:0;';
      var scroller = document.createElement('div');
      scroller.setAttribute('data-testid', 'settings-main-scroller');
      paneWrap.appendChild(scroller);
      modal.appendChild(sb);
      modal.appendChild(paneWrap);
      document.body.appendChild(modal);
    })()`);
    const nativeInjected = await pause(async () => {
      const h = await getHealth();
      return h.nativeSettingsAttached ? h : null;
    }, 'native settings sidebar entry auto-injected', 3000);
    assert.equal(nativeInjected.nativeSettingsAttached, true);
    const nativeBtnRect = await renderer().evaluate(`(function(){
      var r = document.getElementById('dsh-native-settings-nav-item').getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
    })()`);
    await clickAt(nativeBtnRect[0] + nativeBtnRect[2] / 2, nativeBtnRect[1] + nativeBtnRect[3] / 2);
    await pause(async () => {
      const h = await getHealth();
      return h.nativeSettingsActive ? h : null;
    }, 'native settings pane activated', 3000);
    const genBtnRect = await renderer().evaluate(`(function(){
      var r = document.querySelector('[data-testid="settings-nav-item-General"]').getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
    })()`);
    await clickAt(genBtnRect[0] + genBtnRect[2] / 2, genBtnRect[1] + genBtnRect[3] / 2);
    await pause(async () => {
      const h = await getHealth();
      return !h.nativeSettingsActive ? h : null;
    }, 'native settings pane deactivated on native item click', 3000);

    assert.ok(!logs.some((line) => line.includes(runtime.httpHost.token)), '日志不回显 session token');
    assert.equal(host.health().lastRendererError, null);
    report.totalServed = await renderer().evaluate('performance.getEntriesByType("resource").length');
    console.log('[browser-e2e] ' + JSON.stringify(report));
  } catch (err) {
    if (diagnose) { try { console.error('[browser-e2e-diagnostics] ' + await diagnose()); } catch (debugErr) { console.error('diagnostics failed: ' + debugErr.message); } }
    throw err;
  } finally {
    if (runtime) { try { await runtime.stop(); } catch { /* 继续清理浏览器 */ } }
    if (browser && browser.exitCode === null) {
      try {
        if (browserPort) {
          const version = await (await fetch('http://127.0.0.1:' + browserPort + '/json/version')).json();
          const conn = new CdpConnection(version.webSocketDebuggerUrl, { requestTimeoutMs: 2000 });
          await conn.connect();
          conn.send('Browser.close', {}, { timeoutMs: 1500 }).catch(() => {});
          await Promise.race([new Promise((resolve) => browser.once('exit', resolve)), sleep(1500)]);
          try { conn.close(); } catch { /* ignore */ }
        }
      } catch { /* 强制清理分支 */ }
      if (browser.exitCode === null) {
        try { browser.kill(); } catch { /* ignore */ }
        if (process.platform === 'win32' && browser.pid) { try { spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 4000 }); } catch { /* ignore */ } }
      }
    }
    // Windows 上 Chromium 的 crashpad、GPU 与实用进程可能比主进程存活更久。按本次唯一 profile 路径清理整棵进程树，避免遗留后台进程占用临时目录。
    if (process.platform === 'win32' && browser) {
      const sweep = "$needle=$env:DSH_NATIVE_E2E_PROFILE_DIR; $targets=Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(msedge|chrome)\\.exe$' -and $_.CommandLine -and $_.CommandLine.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0 }; foreach ($p in $targets) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }";
      try { spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', sweep], { env: { ...process.env, DSH_NATIVE_E2E_PROFILE_DIR: profile }, stdio: 'ignore', windowsHide: true, timeout: 12000 }); } catch { /* 主进程 taskkill 已执行 */ }
      await sleep(300);
    }
    if (fixture) { await new Promise((resolve) => { try { fixture.close(resolve); } catch { resolve(); } }); if (typeof fixture.closeAllConnections === 'function') fixture.closeAllConnections(); }
    await sleep(150);
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* 极端情况下系统仍短暂占用 profile 文件 */ }
  }
});
