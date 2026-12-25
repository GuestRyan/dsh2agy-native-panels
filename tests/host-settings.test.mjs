import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOST_SETTINGS_PANEL_ID,
  HOST_SETTINGS_TITLE,
  HOST_SETTINGS_SECTION_TITLE,
  HOST_SETTINGS_ICON_DATA_URI,
  renderHostSettingsHtml,
} from '../lib/host-settings-page.mjs';
import { LocalPanelHttpHost } from '../lib/local-http-host.mjs';
import { HOST_INTERFACES, PLUGIN_VERSION } from '../lib/panel-registry.mjs';

test('renderHostSettingsHtml 内嵌离线 Google Sans Flex 且符合 TCB_Style_S1 零禁令', () => {
  const html = renderHostSettingsHtml({ version: PLUGIN_VERSION });
  assert.equal(HOST_SETTINGS_PANEL_ID, '__host_settings__');
  assert.equal(HOST_SETTINGS_TITLE, '面板设置');
  assert.equal(HOST_SETTINGS_SECTION_TITLE, '原生面板');
  assert.ok(HOST_SETTINGS_ICON_DATA_URI.startsWith('data:image/svg+xml;base64,'));
  assert.ok(html.includes('@font-face{font-family:"Google Sans Flex"'));
  assert.ok(html.includes('data:font/woff2;base64,'));
  assert.ok(html.includes('toggle-titlebar-reload'));
  assert.ok(html.includes('btn-reload-plugins'));
  assert.ok(html.includes('btn-reload-page'));
  assert.ok(html.includes('btn-reload-app'));
  assert.ok(html.includes('btn-rescan'));
  assert.ok(html.includes('panel-list'));
  assert.ok(html.includes('插件管理'));
  assert.ok(html.includes('data-panel-settings'));
  assert.ok(html.includes('hs-right-col'));
  assert.ok(html.includes('hs-plugin-frame'));
  assert.ok(html.includes('ui/initialize'));
  assert.ok(html.includes('hsPluginSwap'));
  assert.ok(html.includes('animateLeftFlip'));
  assert.ok(html.includes('closeClearTimer'));
  assert.ok(!html.includes('.hs-right-col{display:none'), '右栏须常驻 DOM 以支持平滑进退场动画');
  assert.ok(html.includes('hs-aurora'));
  assert.ok(html.includes('hsOrbDrift0'));
  assert.ok(html.includes('renderPluginAurora'));
  assert.ok(html.includes('.hs-btn::after'));
  assert.ok(html.includes('hs-ripple'));
  assert.ok(html.includes('hsBtnRipple'));
  assert.ok(html.includes('SPRING_STIFFNESS = 260'));
  assert.ok(html.includes('SPRING_DAMPING = 20'));
  assert.ok(html.includes('dsnpAuroraDrift'));
  assert.ok(html.includes('dsnpCardEnter'));
  assert.ok(html.includes('--ease-spring'));
  assert.ok(html.includes('prefers-reduced-motion:reduce'));
  assert.ok(html.includes('html[data-embed="settings"] .hs-topbar{padding-right:56px;}'));

  // 只检查 <style> 内容避免误匹配 JS 字符串
  const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(html);
  assert.ok(styleMatch, '必须包含内联 <style>');
  const css = styleMatch[1];
  assert.doesNotMatch(css, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(css, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(css, /ease-in\b/i);
  assert.match(css, /\.hs-card\{[^}]*\}/);
  assert.match(css, /\.dsnp-card,[^{]*\{[^}]*backdrop-filter:none!important/);
});

test('GET /api/panels/:id/snapshot 鉴权、状态校验与快照返回', async (t) => {
  const fakePool = {
    panels: [
      { id: 'pilot', title: 'Agy-DSH通信', enabled: true, mood: 'indigo', manifestSource: 'builtin' },
      { id: 'off', title: '已停用面板', enabled: false, mood: 'slate', manifestSource: 'manifest' },
    ],
    statusAll: () => [],
    status: () => ({ phase: 'ready' }),
    openPanelData: (id) => (id === 'pilot' ? { initSnapshot: { structuredContent: { ok: true } }, snapshotAt: 12345 } : null),
    prewarm: async () => null,
  };
  const host = new LocalPanelHttpHost({ pool: fakePool, panelWaitMs: 0 });
  t.after(async () => { await host.stop(); });
  await host.start();

  assert.ok(HOST_INTERFACES.endpoints.some((e) => e.method === 'GET' && e.path === '/api/panels/:id/snapshot'));
  assert.equal((await fetch(host.origin + '/api/panels/pilot/snapshot')).status, 401);

  const auth = '?token=' + encodeURIComponent(host.token);
  assert.equal((await fetch(host.origin + '/api/panels/pilot/snapshot' + auth, { method: 'POST' })).status, 405);
  assert.equal((await fetch(host.origin + '/api/panels/unknown/snapshot' + auth)).status, 404);
  assert.equal((await fetch(host.origin + '/api/panels/off/snapshot' + auth)).status, 409);

  const res = await fetch(host.origin + '/api/panels/pilot/snapshot' + auth);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.panelId, 'pilot');
  assert.equal(json.mood, 'indigo');
  assert.equal(json.snapshotAt, 12345);
  assert.deepEqual(json.snapshot, { structuredContent: { ok: true } });
});

test('GET /host/settings 鉴权、方法校验、无明文 token 且 /api/panels 包含 mood', async (t) => {
  const fakePool = {
    panels: [
      { id: 'pilot', title: 'Agy-DSH通信', enabled: true, mood: 'indigo', manifestSource: 'builtin' },
    ],
    statusAll: () => [],
    status: (id) => (id === 'pilot' ? { phase: 'ready' } : null),
    openPanelData: () => null,
  };
  const host = new LocalPanelHttpHost({ pool: fakePool });
  t.after(async () => { await host.stop(); });
  await host.start();

  assert.ok(HOST_INTERFACES.endpoints.some((e) => e.method === 'GET' && e.path === '/host/settings'));
  assert.ok(host.hostSettingsUrl().includes('/host/settings?token='));
  assert.ok(host.hostSettingsUrl('settings').includes('&embed=settings'));

  // 未授权统一 401
  const unauth = await fetch(host.origin + '/host/settings');
  assert.equal(unauth.status, 401);

  const auth = '?token=' + encodeURIComponent(host.token);
  const wrongMethod = await fetch(host.origin + '/host/settings' + auth, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET');

  const okRes = await fetch(host.origin + '/host/settings' + auth);
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get('content-type') || '', /text\/html/i);
  const body = await okRes.text();
  assert.ok(body.includes('原生面板设置'));
  assert.ok(!body.includes(host.token), 'HTML 模板不得嵌入会话 token');

  const panelsRes = await (await fetch(host.origin + '/api/panels' + auth)).json();
  assert.equal(panelsRes.ok, true);
  assert.equal(panelsRes.panels[0].mood, 'indigo');
  assert.equal(panelsRes.panels[0].manifestSource, 'builtin');
});
