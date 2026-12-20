import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { McpStdioPool, RpcError, computeRestartDelay } from '../lib/mcp-stdio-pool.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureSource = path.join(here, 'fixtures', 'fake-mcp-server.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs = 4000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(15);
  }
  throw new Error('Timed out waiting for ' + label);
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

test('假面板池：windowsHide 启动、缓存水合、毫秒转发、mtime 失效、异常退出自动恢复', async (context) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh2agy-fake-pool-'));
  const serverFile = path.join(temp, 'fake-mcp-server.mjs');
  const htmlFile = path.join(temp, 'app.html');
  fs.copyFileSync(fixtureSource, serverFile);
  fs.writeFileSync(htmlFile, '<!doctype html><html><head></head><body><p>fake v1</p></body></html>');
  const panel = {
    id: 'alpha', title: '假面板', enabled: true, command: process.execPath, args: [serverFile, htmlFile],
    env: { FAKE_MARKER: 'native-panels-test', FAKE_DELAY_MS: '0' }, resourceUri: 'ui://fake/app.html', initTool: 'init_panel', initArgs: { seed: 7 },
  };
  const spawnCalls = [];
  const snapshots = [];
  const invalidation = [];
  const pool = new McpStdioPool({
    panels: [panel], env: { PATH: process.env.PATH }, spawnImpl: (command, args, options) => { spawnCalls.push({ command, args, options, at: Date.now() }); return nodeSpawn(command, args, options); }, restartBaseMs: 80, restartMaxMs: 1200, requestTimeoutMs: 5000, snapshotTtlMs: 45,
  });
  pool.on('snapshot', (event) => snapshots.push(event));
  pool.on('invalidated', (event) => invalidation.push(event));
  context.after(async () => { await pool.close({ timeoutMs: 1000 }); fs.rmSync(temp, { recursive: true, force: true }); });
  assert.equal(pool.openPanelData('alpha'), null);
  const warmStarted = performance.now();
  const warmed = await pool.prewarm('alpha');
  const warmMs = performance.now() - warmStarted;
  assert.equal(warmed.ready, true);
  assert.equal(warmed.phase, 'ready');
  assert.equal(warmed.spawnCount, 1);
  assert.equal(warmed.failures, 0);
  assert.ok(warmMs < 3000);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, process.execPath);
  assert.deepEqual(spawnCalls[0].args, [serverFile, htmlFile]);
  assert.equal(spawnCalls[0].options.windowsHide, true);
  assert.equal(spawnCalls[0].options.shell, false);
  assert.deepEqual(spawnCalls[0].options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(spawnCalls[0].options.env.FAKE_MARKER, 'native-panels-test');
  assert.equal(spawnCalls[0].options.env.PATH, process.env.PATH);
  const firstPid = warmed.pid;
  assert.ok(alive(firstPid));
  const cached = pool.openPanelData('alpha');
  assert.ok(cached.html.includes('fake v1'));
  assert.equal(cached.resourceUri, 'ui://fake/app.html');
  assert.equal(cached.snapshot.structuredContent.name, 'init_panel');
  assert.deepEqual(cached.snapshot.structuredContent.args, { seed: 7 });
  assert.deepEqual(cached.initSnapshot, cached.snapshot);
  assert.equal(cached.stale, false);
  assert.equal(pool.openPanelData('alpha').phase, 'ready');
  assert.equal(pool.isHtmlStale('alpha'), false);

  const latencies = [];
  for (let i = 0; i < 8; i += 1) {
    const started = performance.now();
    const result = await pool.callTool('alpha', 'echo', { index: i, text: '小江' });
    latencies.push(performance.now() - started);
    assert.equal(result.structuredContent.pid, firstPid);
    assert.deepEqual(result.structuredContent.args, { index: i, text: '小江' });
  }
  const averageMs = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  context.diagnostic('fake tool forwarding avg=' + averageMs.toFixed(3) + 'ms max=' + Math.max(...latencies).toFixed(3) + 'ms');
  assert.ok(averageMs < 50, 'average forwarding latency ' + averageMs);
  assert.equal(spawnCalls.length, 1);
  assert.equal(snapshots.filter((e) => e.reason === 'tool').length, 8);
  const afterEcho = pool.openPanelData('alpha');
  assert.equal(afterEcho.snapshot.structuredContent.name, 'echo');
  assert.deepEqual(afterEcho.snapshot.structuredContent.args, { index: 7, text: '小江' });
  assert.equal(afterEcho.initSnapshot.structuredContent.name, 'init_panel');
  assert.deepEqual(afterEcho.snapshot.structuredContent.args.index, 7);
  assert.ok(afterEcho.html.includes('fake v1'));
  await sleep(70);
  assert.equal(pool.isSnapshotStale('alpha'), true);
  assert.equal(pool.openPanelData('alpha').stale, true);

  const refreshed = await pool.refreshPanel('alpha');
  assert.equal(refreshed.htmlChanged, false);
  assert.equal(refreshed.panelId, 'alpha');
  assert.equal(refreshed.snapshot.structuredContent.name, 'init_panel');
  assert.equal(refreshed.snapshot.structuredContent.pid, firstPid);
  assert.equal(spawnCalls.length, 1);
  assert.equal(pool.openPanelData('alpha').initSnapshot.structuredContent.name, 'init_panel');
  assert.equal(pool.isSnapshotStale('alpha'), false);

  await assert.rejects(() => pool.callTool('alpha', 'not_a_tool', {}), (err) => err instanceof RpcError && err.code === -32601);
  assert.equal(spawnCalls.length, 1);
  assert.equal(pool.status('alpha').pid, firstPid);
  await assert.rejects(() => pool.callRaw('alpha', 'resources/unknown', {}), (err) => err instanceof RpcError && err.code === -32601);
  assert.equal(spawnCalls.length, 1);

  fs.writeFileSync(htmlFile, '<!doctype html><html><head></head><body><p>fake v2</p></body></html>');
  const future = new Date(Date.now() + 1500);
  fs.utimesSync(serverFile, future, future);
  assert.equal(pool.isHtmlStale('alpha'), true);
  const mtimeStart = performance.now();
  const changed = await pool.refreshPanel('alpha');
  const mtimeMs = performance.now() - mtimeStart;
  context.diagnostic('mtime invalidation refresh=' + mtimeMs.toFixed(1) + 'ms');
  assert.equal(changed.htmlChanged, true);
  assert.equal(changed.phase, 'ready');
  assert.ok(changed.snapshot.structuredContent.pid !== firstPid);
  assert.equal(spawnCalls.length, 2);
  assert.ok(pool.openPanelData('alpha').html.includes('fake v2'));
  assert.equal(pool.isHtmlStale('alpha'), false);
  assert.equal(pool.status('alpha').spawnCount, 2);
  assert.equal(pool.status('alpha').restarts, 1);
  assert.equal(pool.status('alpha').failures, 0);
  assert.equal(invalidation.some((e) => /mtime/i.test(e.reason)), true);
  const oldPidGone = await waitFor(() => !alive(firstPid), 2500, 'old pid exit');
  assert.equal(oldPidGone, true);
  const refreshedPid = changed.snapshot.structuredContent.pid;

  const crashStart = performance.now();
  const crashed = await pool.callTool('alpha', 'crash', {});
  assert.equal(crashed.structuredContent.ok, true);
  const recovered = await waitFor(() => { const s = pool.status('alpha'); return s.ready && s.spawnCount >= 3 ? s : null; }, 4000, 'automatic restart');
  context.diagnostic('crash recovery restart=' + (performance.now() - crashStart).toFixed(1) + 'ms');
  assert.ok(recovered.pid !== refreshedPid);
  assert.equal(recovered.failures, 0);
  assert.equal(recovered.restarts, 2);
  assert.ok(spawnCalls.length >= 3);
  const postCrash = await pool.callTool('alpha', 'echo', { recovered: true });
  assert.equal(postCrash.structuredContent.pid, recovered.pid);
  assert.deepEqual(postCrash.structuredContent.args, { recovered: true });
  const recoveredPid = recovered.pid;
  await pool.close({ timeoutMs: 1500 });
  assert.equal(alive(recoveredPid), false);
  const spawnsAtClose = spawnCalls.length;
  await sleep(130);
  assert.equal(spawnCalls.length, spawnsAtClose);
  await pool.close();
  await assert.rejects(() => pool.callTool('alpha', 'echo', {}), /closed/i);
  assert.equal(pool.openPanelData('alpha'), null);
});

test('退避公式按失败次数指数增长，达到最大间隔后封顶', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((failures) => computeRestartDelay(failures, 60, 1000)), [60, 120, 240, 480, 960, 1000]);
  assert.deepEqual([1, 2, 3, 4].map((failures) => computeRestartDelay(failures)), [100, 200, 400, 800], '默认基数 100ms');
  assert.equal(computeRestartDelay(30), 30000, '默认上限 30s');
  assert.equal(computeRestartDelay(1, 60, 40), 40, '基数高于上限时仍受上限约束');
});

test('持续启动失败自动重试至封顶间隔，关闭后停止重试', async (context) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh2agy-fake-backoff-'));
  const missingScript = path.join(temp, 'missing.mjs');
  const panel = { id: 'broken', title: '坏面板', enabled: true, command: process.execPath, args: [missingScript], env: {}, resourceUri: 'ui://fake/broken.html', initTool: 'init_panel', initArgs: {} };
  const starts = [];
  const pool = new McpStdioPool({
    panels: [panel], env: {}, restartBaseMs: 60, restartMaxMs: 1000, requestTimeoutMs: 2000,
    spawnImpl: (command, args, options) => { starts.push(Date.now()); return nodeSpawn(command, args, options); },
  });
  context.after(async () => { await pool.close({ timeoutMs: 1000 }); fs.rmSync(temp, { recursive: true, force: true }); });
  await pool.prewarm('broken');
  const failed = pool.status('broken');
  assert.equal(failed.ready, false);
  assert.equal(failed.phase, 'error');
  assert.ok(failed.failures >= 1);
  assert.ok(failed.lastError);
  await waitFor(() => starts.length >= 5, 6000, 'five spawn attempts');
  const gaps = starts.slice(1, 5).map((t, i) => t - starts[i]);
  context.diagnostic('backoff gaps ms=' + JSON.stringify(gaps));
  // 实际等待包含进程启动与系统调度抖动；延迟数值本身由上面的确定性测试验证。
  assert.ok(gaps.every((gap) => gap >= 45), '每个重试间隔至少达到首次退避基数 ' + gaps);
  const status = pool.status('broken');
  assert.equal(status.spawnCount, starts.length);
  assert.ok(status.restarts >= 4);
  assert.ok(status.nextRestartAt === 0 || status.nextRestartAt - Date.now() <= 1000);
  assert.equal(pool.openPanelData('broken'), null);
  await pool.close({ timeoutMs: 1000 });
  const stoppedAt = starts.length;
  await sleep(1400);
  assert.equal(starts.length, stoppedAt);
  await pool.close();
});
