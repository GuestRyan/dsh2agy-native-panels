import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeJsonRpcFrame, JsonRpcFrameParser, RpcError, McpStdioPool, toolResultText,
} from '../lib/mcp-stdio-pool.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs = 3000, intervalMs = 20) { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { if (await predicate()) return true; await sleep(intervalMs); } return false; }

test('JSON-RPC 帧编码与 NDJSON/Content-Length 双格式解析', () => {
  assert.equal(encodeJsonRpcFrame({ jsonrpc: '2.0', id: 1, method: 'initialize' }), '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
  const body = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { ok: true } });
  const framed = 'Content-Length: ' + Buffer.byteLength(body) + '\r\nContent-Type: application/json\r\n\r\n' + body;
  assert.equal(encodeJsonRpcFrame({ jsonrpc: '2.0', id: 2, result: { ok: true } }, 'content-length'), 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  const parser = new JsonRpcFrameParser();
  const mixed = JSON.stringify({ jsonrpc: '2.0', id: 3, result: {} }) + '\n' + framed.slice(0, 20);
  const first = parser.feed(mixed);
  assert.deepEqual(first.map((m) => m.id), [3]);
  // 将剩余帧与第二帧拆成小块喂入，验证跨 chunk 组包。
  const rest = framed.slice(20) + 'Content-Length: 7\r\n\r\n' + 'NOTJSON' + JSON.stringify({ jsonrpc: '2.0', id: 4, result: { utf8: '小江' } }) + '\r\n';
  const got = [];
  for (const ch of rest.match(/[\s\S]{1,7}/g)) got.push(...parser.feed(ch));
  assert.deepEqual(got.map((m) => m.id), [2, 4]);
  assert.equal(got[0].result.ok, true);
  assert.equal(got[1].result.utf8, '小江');
  assert.ok(parser.errors.length >= 1);
  assert.equal(parser.buffer.length, 0);
  const partial = new JsonRpcFrameParser();
  assert.deepEqual(partial.feed('{"jsonrpc":"2.0","id":9'), []);
  assert.ok(partial.buffer.length > 0);
  assert.deepEqual(partial.feed(',"result":{"ok":true}}\n').map((m) => m.id), [9]);
  assert.equal(partial.buffer.length, 0);
});

test('toolResultText 提取文本结果', () => {
  assert.equal(toolResultText({ content: [{ type: 'text', text: 'hello' }, { type: 'image' }] }), 'hello');
  assert.equal(toolResultText({ structuredContent: { a: 1 } }), '{"a":1}');
  assert.equal(toolResultText({}), '');
});

test('真实拉起三个本地 MCP：预热、缓存、刷新、重连与清理', async (t) => {
  const { createRegistry, pluginDataDir } = await import('../lib/panel-registry.mjs');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-real-pool-'));
  t.after(() => { try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* 子进程已清理后重试 */ } });
  const dataDir = path.join(temp, 'data');
  const whaleData = path.join(temp, 'whale-data');
  const memoryData = path.join(temp, 'memory-data');
  const pilotHome = path.join(temp, 'pilot-home');
  for (const dir of [dataDir, whaleData, memoryData, pilotHome]) fs.mkdirSync(dir, { recursive: true });
  // 仅在测试内搭一个假 DevTools HTTP 端点，用来证明 whale 无悬浮模式没有去连 CDP。
  const hits = [];
  const fakeCdp = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]'); });
  await new Promise((resolve) => fakeCdp.listen(0, '127.0.0.1', resolve));
  const portFile = path.join(temp, 'DevToolsActivePort');
  fs.writeFileSync(portFile, String(fakeCdp.address().port) + '\n/ignored\n');
  t.after(() => new Promise((resolve) => { try { fakeCdp.close(resolve); } catch { resolve(); } }));
  const env = {
    ...process.env,
    NODE_USE_ENV_PROXY: '0',
    AGY_NATIVE_PANELS_DATA_DIR: dataDir,
    AGY_NATIVE_PANELS_NODE: process.execPath,
    AGY_NATIVE_PANELS_PLUGINS_DIR: path.join(temp, 'plugins-empty'),
    AGY_NATIVE_PANELS_FORCE_STDIO: '1',
    ANTIGRAVITY_CDP_PORT_FILE: portFile,
    AGY_BROWSER_ACTIVE_PORT_FILE: portFile,
    AGY_WHALE_DATA_DIR: whaleData,
    AGY_DSH_PILOT_HOME: pilotHome,
    PRIME_MEMORY_DATA_DIR: memoryData,
    DSH_MEMORY_DATA_DIR: memoryData,
    PRIME_MEMORY_DISABLE_EMBED: '1',
    PRIME_MEMORY_ALLOW_WRITE: '0',
  };
  const registry = createRegistry({ env, dataDir });
  const panels = registry.panels();
  const spawnRecords = [];
  const spawnImpl = (command, args, options) => {
    spawnRecords.push({ command, args, options });
    return spawn(command, args, options);
  };
  const readyEvents = [];
  const failures = [];
  const pool = new McpStdioPool({ panels, env, spawnImpl, log: (line) => { if (/error|failed|exited/i.test(line)) failures.push(line); }, restartBaseMs: 50, restartMaxMs: 200 });
  pool.on('ready', (event) => readyEvents.push(event));
  t.after(async () => { await pool.close({ timeoutMs: 2000 }); });

  await t.test('预热：initialize → notifications/initialized → resources/read → initTool', async () => {
    const started = Date.now();
    const timings = {};
    for (const id of ['pilot', 'memory', 'whale']) {
      const t0 = performance.now();
      const info = await pool.prewarm(id);
      timings[id] = { ms: Math.round((performance.now() - t0) * 10) / 10, phase: info.phase, enabled: info.enabled };
      assert.equal(info.phase, 'ready', id + ' 未就绪: ' + JSON.stringify(info));
      assert.equal(info.ready, true);
      assert.equal(info.failures, 0);
      assert.ok(info.htmlBytes > 100000, id + ' HTML 过小: ' + info.htmlBytes);
      assert.ok(info.snapshotAt > 0);
    }
    const totalMs = Date.now() - started;
    t.diagnostic('真实 MCP 预热耗时(ms): ' + JSON.stringify({ ...timings, totalMs }));
    assert.ok(totalMs < 20000, '三面板总预热过长: ' + totalMs + 'ms');
    assert.deepEqual(readyEvents.map((e) => e.panelId).sort(), ['memory', 'pilot', 'whale']);
    for (const event of readyEvents) { assert.equal(typeof event.ms, 'number'); assert.ok(event.ms >= 0); assert.equal(event.htmlBytes, pool.openPanelData(event.panelId).html.length); }
    // spawn 必须隐藏控制台窗口，且只有三只面板进程，没有额外拉起悬浮控制器。
    assert.equal(spawnRecords.length, 3);
    for (const record of spawnRecords) { assert.equal(record.options.windowsHide, true); assert.equal(record.options.shell, false); assert.deepEqual(record.options.stdio, ['pipe', 'pipe', 'pipe']); }
    const whaleSpawn = spawnRecords.find((record) => record.args[0].includes('dsh2agy-whale-widget'));
    assert.ok(whaleSpawn);
    assert.equal(whaleSpawn.options.env.WHALE_NO_OVERLAY, '1');
    assert.equal(whaleSpawn.options.env.AGY_WHALE_DATA_DIR, whaleData);
    const memorySpawn = spawnRecords.find((record) => record.args[0].includes('dsh2agy-prime-memory'));
    assert.equal(memorySpawn.options.env.PRIME_MEMORY_WAIT_VECTOR_MS, '0');
    assert.equal(memorySpawn.options.env.PRIME_MEMORY_DATA_DIR, memoryData);
    const pilotSpawn = spawnRecords.find((record) => record.args[0].includes('agy-dsh-pilot'));
    assert.equal(pilotSpawn.command, process.execPath);
    assert.equal(hits.length, 0, 'whale 无悬浮模式不应访问 CDP 端点: ' + hits.join(', '));
    assert.equal(readyEvents.find((e) => e.panelId === 'whale').htmlBytes > 600000, true);
  });

  await t.test('缓存立即返回，快照来自 initTool 且最新调用不污染初始水合数据', async () => {
    const t0 = performance.now();
    const data = pool.openPanelData('pilot');
    const syncMs = performance.now() - t0;
    assert.ok(data && data.html.length > 200000);
    assert.equal(data.stale, false);
    assert.ok(data.initSnapshot && data.snapshot);
    assert.ok(syncMs < 5, 'openPanelData 应为同步内存读取: ' + syncMs);
    for (const id of ['memory', 'whale']) {
      const d = pool.openPanelData(id);
      assert.ok(d && d.initSnapshot && d.snapshot);
      assert.notEqual(d.initSnapshot.isError, true);
      assert.ok(d.initSnapshot.structuredContent && typeof d.initSnapshot.structuredContent === 'object');
    }
    const beforePilot = pool.openPanelData('pilot');
    const started = performance.now();
    const result = await pool.callTool('pilot', 'pilot_open_ui', {});
    const forwardMs = performance.now() - started;
    t.diagnostic('已预热后 tools/call 转发耗时(ms): ' + Math.round(forwardMs * 100) / 100 + '，同步缓存读取(ms): ' + Math.round(syncMs * 1000) / 1000);
    assert.ok(result && !result.isError);
    assert.ok(forwardMs < 5000);
    const afterPilot = pool.openPanelData('pilot');
    assert.equal(afterPilot.html, beforePilot.html);
    assert.equal(afterPilot.initSnapshot.structuredContent !== undefined, true);
    assert.ok(afterPilot.stale === false);
    const whaleResult = await pool.callTool('whale', 'whale_open_widget', {});
    assert.ok(whaleResult && !whaleResult.isError);
    assert.equal(hits.length, 0, '调用 whale_open_widget 后仍不应访问 CDP 端点');
  });

  await t.test('callRaw 资源读取与未知工具错误语义', async () => {
    const resource = await pool.callRaw('memory', 'resources/read', { uri: 'ui://prime-memory/app.html' });
    assert.match(resource.contents[0].text, /<html/i);
    await assert.rejects(() => pool.callTool('pilot', 'definitely_not_a_tool', {}), (err) => err instanceof RpcError || (err && /error|unknown|not found|invalid/i.test(String(err.message))));
    assert.equal(pool.openPanelData('pilot').phase, 'ready');
  });

  await t.test('强制 HTML 重取会失效重连并保留可用快照', async () => {
    const before = pool.status('pilot');
    const result = await pool.refreshPanel('pilot', { forceHtml: true });
    assert.equal(result.htmlChanged, true);
    assert.equal(result.phase, 'ready');
    const after = pool.status('pilot');
    assert.equal(after.spawnCount, before.spawnCount + 1);
    assert.notEqual(after.pid, before.pid);
    assert.equal(after.failures, 0);
    assert.ok(after.htmlBytes > 200000);
    const echo = await pool.callTool('memory', 'memory_open_explorer', {});
    assert.equal(echo.isError, false);
    assert.ok(pool.openPanelData('memory').initSnapshot.structuredContent);
  });

  await t.test('宿主关闭后三只子进程与锁均退出', async () => {
    const pids = panels.map((p) => pool.status(p.id).pid).filter(Boolean);
    assert.equal(pids.length, 3);
    await pool.close({ timeoutMs: 2500 });
    for (const pid of pids) {
      const alive = await waitFor(() => { try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; } }, 1500, 30);
      assert.equal(alive, true, 'PID ' + pid + ' 仍在运行');
    }
    assert.equal(pool.openPanelData('pilot'), null);
    await pool.close();
  });
});
