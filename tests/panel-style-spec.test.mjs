import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import {
  PANEL_STYLE_SPEC_VERSION,
  SUPPORTED_PANEL_MOODS,
  buildFontFaceCss,
  resolvePanelMood,
  buildTcbThemeVariables,
  buildTcbPanelStylesheet,
} from '../lib/panel-style-spec.mjs';
import { buildHostContext, injectHostIntoHtml } from '../lib/ui-protocol.mjs';
import { rendererCss } from '../lib/renderer-client.mjs';
import { McpStdioPool } from '../lib/mcp-stdio-pool.mjs';
import { LocalPanelHttpHost } from '../lib/local-http-host.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureSource = path.join(here, 'fixtures', 'fake-mcp-server.mjs');

test('Google Sans Flex 离线字体内联与 Mood 解析正常', () => {
  const fontCss = buildFontFaceCss();
  assert.ok(fontCss.includes('@font-face'));
  assert.ok(fontCss.includes('font-family:"Google Sans Flex"'));
  assert.equal(fontCss.split('@font-face').length - 1, 2);
  assert.ok(fontCss.includes('data:font/woff2;base64,'));
  assert.ok(fontCss.includes('woff2-variations'));

  assert.equal(PANEL_STYLE_SPEC_VERSION, 'tcb-style-s1/1');
  assert.deepEqual([...SUPPORTED_PANEL_MOODS], ['blue', 'indigo', 'emerald', 'rose', 'amber', 'slate']);
  assert.equal(resolvePanelMood('pilot'), 'indigo');
  assert.equal(resolvePanelMood('memory'), 'emerald');
  assert.equal(resolvePanelMood('whale'), 'blue');
  assert.equal(resolvePanelMood('workbuddy'), 'amber');
  assert.equal(resolvePanelMood('whale', 'rose'), 'rose');
  assert.equal(resolvePanelMood('unknown', 'invalid'), 'blue');
});

test('TCB_Style_S1 双主题变量与样式表遵守零禁令规则', () => {
  const darkVars = buildTcbThemeVariables('dark', 'indigo');
  const lightVars = buildTcbThemeVariables('light', 'amber');
  assert.equal(darkVars['--x-bg'], '#0b0f17');
  assert.equal(darkVars['--mood-accent'], '#4a82ff');
  assert.equal(lightVars['--x-bg'], '#f1f5fb');
  assert.equal(lightVars['--mood-accent'], '#b84705');
  assert.ok(darkVars['--font-sans'].includes('Google Sans Flex'));
  assert.ok(darkVars['--color-background-primary'] === '#0b0f17');
  assert.ok(darkVars['--pt-bg'] === '#0b0f17');

  const ctx = buildHostContext({ panelId: 'memory', mood: 'emerald' });
  assert.equal(ctx.mood, 'emerald');
  assert.equal(ctx.styleSpec, PANEL_STYLE_SPEC_VERSION);
  assert.equal(ctx.styles.variables['--color-ring-primary'], '#57B87A');
  assert.equal(ctx.styles.variables['--x-bg'], undefined);
  assert.equal(ctx.styles.variables['--glass-card'], undefined);
  assert.equal(ctx.styles.variables['--pt-bg'], undefined);

  const css = buildTcbPanelStylesheet(ctx, { panelId: 'memory', mood: 'emerald' });
  assert.ok(css.includes('--x-bg:#0b0f17'));
  assert.ok(css.includes('--glass-card:'));
  assert.ok(css.includes('--pt-bg:#0b0f17'));
  assert.ok(css.includes('--mood-accent:#57B87A'));
  assert.ok(css.includes('--ease-spring:'));
  assert.ok(css.includes('@keyframes dsnpAuroraDrift'));
  assert.ok(css.includes('@keyframes dsnpCardEnter'));
  assert.ok(css.includes('data:font/woff2;base64,'));
  assert.ok(css.includes('html[data-theme="light"]'));
  assert.ok(css.includes('prefers-reduced-motion: reduce'));
  assert.ok(css.includes('font-synthesis:none'));
  assert.doesNotMatch(css, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(css, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(css, /ease-in\b/i);

  const navCss = rendererCss();
  assert.doesNotMatch(navCss, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(navCss, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(navCss, /ease-in\b/i);
  assert.ok(navCss.includes('Google Sans Flex'));

  const html = injectHostIntoHtml('<!doctype html><html><head><title>x</title></head><body>hi</body></html>', { panelId: 'workbuddy', mood: 'amber' });
  assert.ok(html.includes('data-style-spec'));
  assert.ok(html.includes('amber'));
  assert.ok(html.includes('data:font/woff2;base64,'));
  assert.doesNotMatch(html, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(html, /ease-in\b/i);
});

test('local-http-host 注入 panel mood 与离线字体且不泄露 token', async (context) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh2agy-style-http-'));
  const serverFile = path.join(temp, 'fake-mcp-server.mjs');
  const htmlFile = path.join(temp, 'app.html');
  fs.copyFileSync(fixtureSource, serverFile);
  fs.writeFileSync(htmlFile, '<!doctype html><html><head><title>mood-test</title></head><body>ok</body></html>');
  const panel = {
    id: 'whale',
    title: '小江挂件',
    mood: 'amber',
    enabled: true,
    command: process.execPath,
    args: [serverFile, htmlFile],
    env: {},
    resourceUri: 'ui://fake/app.html',
    initTool: 'init_panel',
    initArgs: {},
  };
  const pool = new McpStdioPool({ panels: [panel], env: {}, spawnImpl: (cmd, args, opts) => nodeSpawn(cmd, args, opts) });
  const httpHost = new LocalPanelHttpHost({ pool, panelWaitMs: 2000 });
  context.after(async () => { await httpHost.stop(); await pool.close({ timeoutMs: 1000 }); fs.rmSync(temp, { recursive: true, force: true }); });
  await httpHost.start();
  await pool.prewarm('whale');
  const res = await fetch(httpHost.panelUrl('whale'));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('data:font/woff2;base64,'));
  assert.ok(text.includes('#fb923c'));
  assert.equal(text.includes(httpHost.token), false);
});

test('开发者规范文档与 panel-starter 参考模板符合 TCB_Style_S1 约束', () => {
  const root = path.resolve(here, '..');
  const readNoBom = (rel) => {
    const buf = fs.readFileSync(path.join(root, rel));
    assert.equal(
      buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
      false,
      rel + ' must be UTF-8 without BOM',
    );
    return buf.toString('utf8');
  };

  const spec = readNoBom('docs/PANEL_STYLE_SPEC.md');
  assert.ok(spec.includes('tcb-style-s1/1'));
  assert.ok(spec.includes('font-family: "Google Sans Flex"'));
  assert.ok(spec.includes('window.__DSH_NATIVE_PANELS_HOST__'));
  assert.ok(spec.includes('com.google.antigravity/ui.entrypoints'));
  assert.ok(spec.includes('examples/panel-starter/'));
  assert.equal(spec.includes('Google Sans Flex Variable'), false, 'spec should match actual injected @font-face family name');

  const manifest = JSON.parse(readNoBom('examples/panel-starter/native-panel.json'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.panel.styleSpec, 'tcb-style-s1');
  assert.ok(SUPPORTED_PANEL_MOODS.includes(manifest.panel.mood));

  const starterHtml = readNoBom('examples/panel-starter/app.html');
  assert.doesNotMatch(starterHtml, /fonts\.googleapis\.com|fonts\.gstatic\.com/i);
  assert.doesNotMatch(starterHtml, /transition\s*:\s*all\b/i);
  assert.doesNotMatch(starterHtml, /scale\(\s*0\s*\)/i);
  assert.doesNotMatch(starterHtml, /ease-in\b/i);
  for (const cls of ['dsnp-topbar', 'dsnp-tabs', 'dsnp-tab', 'dsnp-card', 'dsnp-btn', 'dsnp-btn-primary', 'dsnp-input', 'dsnp-badge']) {
    assert.match(starterHtml, new RegExp('\\b' + cls + '\\b'), 'missing semantic class: ' + cls);
  }
  const injected = injectHostIntoHtml(starterHtml, { panelId: manifest.id, mood: manifest.panel.mood });
  assert.ok(injected.includes('data-style-spec="tcb-style-s1"'));
  assert.ok(injected.includes('data:font/woff2;base64,'));
});
