import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { pluginDataDir, leaderFilePath, PLUGIN_VERSION } from './panel-registry.mjs';
import { atomicWriteJsonSync, ensureDir } from './fs-util.mjs';
import { discoverTargetInfo, CdpConnection } from './cdp-client.mjs';
import { RendererClient, DEFAULT_TOP_INSET, HOST_SETTINGS_PANEL_ID } from './renderer-client.mjs';
import { UiHostBridge } from './ui-protocol.mjs';
import { NodeLoopbackWebSocket } from './loopback-websocket.mjs';

export const DEFAULT_LEADER_TTL_MS = 10000;
export const DEFAULT_WATCH_INTERVAL_MS = 1000;
export const DEFAULT_VERIFY_INTERVAL_MS = 3000;

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return Boolean(err && err.code === 'EPERM'); }
}

// 单控 leader 锁：只用 O_EXCL 创建文件，持有者每 watchInterval 更新 updatedAt；PID 已退出或超过 TTL 即视为陈旧。
export class LeaderLock {
  constructor(options = {}) {
    const env = options.env || process.env;
    const dataDir = options.dataDir || pluginDataDir(env);
    this.file = options.filePath || leaderFilePath(dataDir);
    this.ttlMs = options.ttlMs || DEFAULT_LEADER_TTL_MS;
    this.pid = options.pid || process.pid;
    this.hostname = options.hostname || os.hostname();
    this.now = options.now || (() => Date.now());
    this.isPidAlive = options.isPidAlive || isPidAlive;
    this.log = options.log || (() => {});
    this.owner = crypto.randomBytes(16).toString('hex');
    this.isLeader = false;
    this.record = null;
    this.heldBy = null;
    this.lastTouch = 0;
  }

  _readRaw() {
    let raw;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (err) {
      if (err && err.code === 'ENOENT') return { exists: false, raw: '', record: null, parseError: null };
      return { exists: false, raw: '', record: null, parseError: String(err && err.message || err) };
    }
    try {
      const record = JSON.parse(raw);
      if (!record || typeof record !== 'object' || Array.isArray(record)) return { exists: true, raw, record: null, parseError: 'not an object' };
      return { exists: true, raw, record, parseError: null };
    } catch (err) {
      return { exists: true, raw, record: null, parseError: err.message };
    }
  }

  _isStale(record, now) {
    if (!record || typeof record !== 'object') return true;
    const updatedAt = Number(record.updatedAt || record.refreshedAt || record.heartbeatAt || record.acquiredAt || 0);
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) return true;
    if (now - updatedAt > this.ttlMs) return true;
    if (record.hostname && record.hostname !== this.hostname) return false;
    if (!Number.isInteger(record.pid) || record.pid <= 0) return true;
    return !this.isPidAlive(record.pid);
  }

  acquire() {
    ensureDir(path.dirname(this.file));
    const now = this.now();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const current = this._readRaw();
      if (current.exists) {
        if (current.record && !this._isStale(current.record, now)) {
          this.isLeader = false;
          this.heldBy = current.record;
          this.record = null;
          return false;
        }
        const again = this._readRaw();
        if (again.exists && again.raw === current.raw) {
          try { fs.unlinkSync(this.file); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
        }
        continue;
      }
      const record = { pid: this.pid, hostname: this.hostname, startedAt: now, updatedAt: now, ttlMs: this.ttlMs, owner: this.owner };
      try {
        const fd = fs.openSync(this.file, 'wx');
        try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        this.record = record;
        this.isLeader = true;
        this.heldBy = null;
        this.lastTouch = now;
        return true;
      } catch (err) {
        if (err && err.code === 'EEXIST') continue;
        throw err;
      }
    }
    this.isLeader = false;
    return false;
  }

  touch() {
    if (!this.isLeader) return false;
    const now = this.now();
    const interval = Math.min(3000, Math.max(1, Math.floor(this.ttlMs / 3)));
    if (this.lastTouch && now - this.lastTouch < interval) return true;
    const current = this._readRaw();
    if (!current.record || current.record.owner !== this.owner || current.record.pid !== this.pid) {
      this.isLeader = false;
      this.heldBy = current.record;
      return false;
    }
    const record = { ...current.record, updatedAt: now, ttlMs: this.ttlMs };
    try { atomicWriteJsonSync(this.file, record); } catch (err) { this.log('leader lock heartbeat failed: ' + String(err && err.message || err)); return false; }
    this.record = record;
    this.lastTouch = now;
    return true;
  }

  release() {
    if (this.isLeader) {
      try {
        const current = this._readRaw();
        if (current.record && current.record.owner === this.owner && current.record.pid === this.pid) fs.unlinkSync(this.file);
      } catch (err) { if (!err || err.code !== 'ENOENT') this.log('leader lock release failed: ' + String(err && err.message || err)); }
    }
    const was = this.isLeader;
    this.isLeader = false;
    this.record = null;
    return was;
  }

  status() {
    const now = this.now();
    const current = this._readRaw();
    return {
      file: this.file, pid: this.pid, ttlMs: this.ttlMs, isLeader: this.isLeader,
      holder: current.record ? { pid: current.record.pid, hostname: current.record.hostname || null, updatedAt: current.record.updatedAt || null, ageMs: current.record.updatedAt ? now - current.record.updatedAt : null } : null,
      holderStale: current.exists && (!current.record || this._isStale(current.record, now)),
      corrupt: current.exists && !current.record,
    };
  }
}

function errorMessage(err) { return String(err && err.message || err); }

// 主窗口面板宿主：leader 选举 -> 发现 Antigravity 主窗口 -> 注入 UI -> 桥接 iframe 的 MCP Apps 消息。
export class CdpPanelHost extends EventEmitter {
  constructor(options = {}) {
    super();
    if (!options.pool) throw new Error('CdpPanelHost requires an McpStdioPool');
    if (!options.httpHost) throw new Error('CdpPanelHost requires a LocalPanelHttpHost');
    this.pool = options.pool;
    this.httpHost = options.httpHost;
    this.env = options.env || process.env;
    this.dataDir = options.dataDir || pluginDataDir(this.env);
    this.log = options.log || (() => {});
    this.leaderTtlMs = options.leaderTtlMs || DEFAULT_LEADER_TTL_MS;
    this.watchIntervalMs = options.watchIntervalMs || DEFAULT_WATCH_INTERVAL_MS;
    this.verifyIntervalMs = options.verifyIntervalMs === undefined ? DEFAULT_VERIFY_INTERVAL_MS : options.verifyIntervalMs;
    this.idleVerifyIntervalMs = options.idleVerifyIntervalMs === undefined
      ? Math.max(this.verifyIntervalMs, this.verifyIntervalMs >= 1000 ? 10000 : this.verifyIntervalMs)
      : options.idleVerifyIntervalMs;
    this.verifyTimeoutMs = options.verifyTimeoutMs === undefined ? 5000 : options.verifyTimeoutMs;
    this.backgroundRefreshMinIntervalMs = options.backgroundRefreshMinIntervalMs === undefined ? 5000 : Math.max(0, Number(options.backgroundRefreshMinIntervalMs) || 0);
    this.reconnectBaseMs = options.reconnectBaseMs === undefined ? 500 : options.reconnectBaseMs;
    this.reconnectMaxMs = options.reconnectMaxMs === undefined ? 10000 : options.reconnectMaxMs;
    this.topInset = options.topInset || DEFAULT_TOP_INSET;
    this.getShowReloadButton = typeof options.getShowReloadButton === 'function' ? options.getShowReloadButton : () => true;
    this.onReloadRequest = typeof options.onReloadRequest === 'function' ? options.onReloadRequest : null;
    this.preload = ['none', 'hover', 'idle'].includes(options.preload)
      ? options.preload
      : (['none', 'hover', 'idle'].includes(this.env.AGY_NATIVE_PANELS_PRELOAD) ? this.env.AGY_NATIVE_PANELS_PRELOAD : 'none');
    this.createConnection = options.createConnection || this._createDefaultConnection.bind(this);
    this.WebSocketImpl = options.WebSocketImpl || (typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : NodeLoopbackWebSocket);
    this.cdpRequestTimeoutMs = options.cdpRequestTimeoutMs || 15000;
    this.lock = options.leaderLock || new LeaderLock({ dataDir: this.dataDir, env: this.env, ttlMs: this.leaderTtlMs, pid: options.pid, isPidAlive: options.isPidAlive, now: options.now, hostname: options.hostname, log: this.log });
    this.tickTimer = null;
    this.reconnectTimer = null;
    this.navigationTimer = null;
    this.conn = null;
    this.renderer = null;
    this.target = null;
    this.mainFrameId = null;
    this.stopped = true;
    this.attached = false;
    this.role = 'idle';
    this.state = 'idle';
    this.connecting = null;
    this.reconnectAttempts = 0;
    this.reconnectAt = 0;
    this.attachCount = 0;
    this.reconnectCount = 0;
    this.lastAttachAt = 0;
    this.lastAttachMs = 0;
    this.lastHealthyAt = 0;
    this.lastVerifyAt = 0;
    this.lastHealth = null;
    this.lastError = null;
    this.lastErrorAt = 0;
    this.lastRefresh = null;
    this.lastRendererReport = null;
    this.lastRendererError = null;
    this.refreshedCount = 0;
    this.bridges = new Map();
    this._refreshing = new Set();
    this._lastBackgroundRefreshAt = new Map();
    this._reinjecting = false;
    this._navPending = false;
    this._onPoolSnapshot = this._handlePoolSnapshot.bind(this);
    this._onPoolReady = this._handlePoolReady.bind(this);
    this.pool.on('snapshot', this._onPoolSnapshot);
    this.pool.on('ready', this._onPoolReady);
  }

  async _createDefaultConnection() {
    const info = await discoverTargetInfo({ env: this.env, timeoutMs: Math.min(4000, this.cdpRequestTimeoutMs) });
    const connection = new CdpConnection(info.target.webSocketDebuggerUrl, { WebSocketImpl: this.WebSocketImpl, log: this.log, requestTimeoutMs: this.cdpRequestTimeoutMs });
    await connection.connect();
    return { connection, target: info.target, port: info.port };
  }

  async start() {
    if (!this.stopped) return this;
    this.stopped = false;
    let acquired = false;
    try { acquired = this.lock.acquire(); } catch (err) { this.lastError = 'leader lock acquire failed: ' + errorMessage(err); this.log(this.lastError); acquired = false; }
    if (acquired) {
      this.role = 'leader';
      await this._connectOnce();
    } else {
      this.role = 'standby';
      this.state = 'standby';
      const holder = this.lock.heldBy ? ' PID ' + this.lock.heldBy.pid : '';
      this.log('another native-panels sidecar holds the leader lock' + holder + '; this instance stays as a warm standby');
    }
    this.tickTimer = setInterval(() => { this.tick().catch((err) => this.log('leader tick failed: ' + errorMessage(err))); }, this.watchIntervalMs);
    if (typeof this.tickTimer.unref === 'function') this.tickTimer.unref();
    return this;
  }

  async tick() {
    if (this.stopped) return;
    if (!this.lock.isLeader) {
      if (this.attached || this.conn) this._dropConnection('lost-leadership');
      let acquired = false;
      try { acquired = this.lock.acquire(); } catch (err) { this.lastError = 'leader lock acquire failed: ' + errorMessage(err); return; }
      if (acquired) {
        this.role = 'leader';
        this.emit('leader', { pid: process.pid });
        await this._connectOnce();
      } else { this.role = 'standby'; this.state = 'standby'; }
      return;
    }
    if (!this.lock.touch()) {
      this.role = 'standby';
      this.log('leader lock was lost; stepping down');
      this._dropConnection('lock-lost');
      this.state = 'standby';
      this.emit('leader-lost', { reason: 'lock-lost' });
      return;
    }
    const activeVerifyInterval = (this.lastHealth && this.lastHealth.visible) ? this.verifyIntervalMs : this.idleVerifyIntervalMs;
    if (this.attached && this.conn && this.renderer && activeVerifyInterval > 0 && Date.now() - this.lastVerifyAt >= activeVerifyInterval) {
      this.lastVerifyAt = Date.now();
      try {
        const health = await this.renderer.getHealth();
        if (health && health.ok) { this.lastHealth = health; this.lastHealthyAt = Date.now(); }
        else if (health && health.mounted && health.overlayConnected && health.styleApplied && !health.navAttached) {
          // 侧栏可能暂时被 React 折叠或切换视图，不清空已保活的 iframe，只更新状态并尝试同步。
          this.lastHealth = health;
        }
        else { this.lastRendererError = 'periodic health check returned not ok'; this._dropConnection('health-check-failed'); this._scheduleReconnect('health-check-failed'); }
      } catch (err) {
        this.lastRendererError = 'periodic health check failed: ' + errorMessage(err);
        this._dropConnection('health-check-error');
        this._scheduleReconnect('health-check-error');
      }
    }
  }

  _dropConnection(reason) {
    if (this.navigationTimer) { clearTimeout(this.navigationTimer); this.navigationTimer = null; }
    const conn = this.conn;
    this.conn = null;
    this.renderer = null;
    this.target = null;
    this.mainFrameId = null;
    this.attached = false;
    this.bridges.clear();
    if (conn) { try { conn.close(); } catch { /* ignore */ } }
    if (!this.stopped && reason) { this.state = 'disconnected'; this.lastError = String(reason); this.lastErrorAt = Date.now(); }
  }

  _scheduleReconnect(reason) {
    if (this.stopped || !this.lock.isLeader || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const exponent = Math.max(0, Math.min(12, this.reconnectAttempts - 1));
    const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, exponent));
    this.reconnectAt = Date.now() + delay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAt = 0;
      if (this.stopped || !this.lock.isLeader) return;
      this._connectOnce().catch((err) => this.log('reconnect attempt failed: ' + errorMessage(err)));
    }, delay);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
    if (reason) this.log('reconnect scheduled in ' + delay + 'ms: ' + reason);
  }

  _connectOnce() {
    if (this.connecting) return this.connecting;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; this.reconnectAt = 0; }
    this.connecting = (async () => {
      const startedAt = Date.now();
      this.state = 'connecting';
      let handle = null;
      try {
        handle = await this.createConnection();
        const conn = handle && handle.connection ? handle.connection : handle;
        const target = handle && handle.target || null;
        if (!conn || typeof conn.send !== 'function' || typeof conn.on !== 'function') throw new Error('CDP connection factory returned an invalid connection');
        if (this.stopped || !this.lock.isLeader) { try { conn.close?.(); } catch { /* ignore */ } return false; }
        if (this.conn && this.conn !== conn) this._dropConnection('replaced');
        this.conn = conn;
        this.renderer = new RendererClient(conn, { log: this.log });
        this.target = target;
        this.bridges.clear();
        this._wireConnection(conn);
        await this._prepareConnection(conn);
        if (this.conn !== conn) return false;
        this.attached = true;
        this.state = 'attached';
        this.attachCount += 1;
        if (this.attachCount > 1) this.reconnectCount += 1;
        this.reconnectAttempts = 0;
        this.lastAttachAt = Date.now();
        this.lastAttachMs = Date.now() - startedAt;
        this.lastError = null;
        this.lastVerifyAt = Date.now();
        this.emit('attached', { targetId: target && target.id || null, ms: this.lastAttachMs, health: this.lastHealth });
        return true;
      } catch (err) {
        const msg = errorMessage(err);
        this.lastError = msg;
        this.lastErrorAt = Date.now();
        this.state = 'waiting-target';
        const conn = this.conn;
        this.conn = null;
        this.renderer = null;
        this.attached = false;
        this.bridges.clear();
        if (conn) { try { conn.close(); } catch { /* ignore */ } }
        this.emit('attach-failed', { error: msg });
        if (!this.stopped && this.lock.isLeader) this._scheduleReconnect(msg);
        return false;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  _wireConnection(conn) {
    conn.on('event', (message) => { if (this.conn === conn) this._handleCdpEvent(message); });
    conn.on('disconnected', (info) => {
      if (this.conn !== conn) return;
      const reason = 'CDP disconnected (code=' + (info && info.code) + (info && info.reason ? ', reason=' + info.reason : '') + ')';
      this.conn = null;
      this.renderer = null;
      this.target = null;
      this.mainFrameId = null;
      this.attached = false;
      this.bridges.clear();
      this.state = 'disconnected';
      this.lastError = reason;
      this.lastErrorAt = Date.now();
      this.emit('detached', { reason });
      if (!this.stopped && this.lock.isLeader) this._scheduleReconnect(reason);
    });
    conn.on('socket-error', () => { /* disconnected 事件负责重连 */ });
  }

  async _prepareConnection(conn) {
    await conn.send('Runtime.enable');
    await conn.send('Page.enable');
    try {
      const tree = await conn.send('Page.getFrameTree');
      this.mainFrameId = tree && tree.frameTree && tree.frameTree.frame ? tree.frameTree.frame.id : null;
    } catch { this.mainFrameId = null; }
    try { await conn.send('Runtime.addBinding', { name: '__dshNativePanelsReport' }); }
    catch (err) { if (!/already exists/i.test(errorMessage(err))) throw err; }
    this.lastHealth = null;
    await this._injectAndVerify({ forceReset: true });
  }

  _enabledPanelDefs() {
    return this.pool.panels.filter((panel) => panel.enabled).map((panel) => ({ id: panel.id, title: panel.title, icon: panel.icon }));
  }

  async _injectAndVerify(options = {}) {
    if (!this.renderer) throw new Error('Renderer client is not connected');
    if (!this.httpHost.origin) throw new Error('Local HTTP host is not started');
    await this.renderer.injectPanelHost({
      panels: this._enabledPanelDefs(),
      httpOrigin: this.httpHost.origin,
      pageToken: this.httpHost.token,
      topInset: this.topInset,
      preload: this.preload,
      showReloadButton: Boolean(this.getShowReloadButton()),
      forceReset: options.forceReset === true,
    });
    const deadline = Date.now() + this.verifyTimeoutMs;
    let last = null;
    let lastError = null;
    while (Date.now() <= deadline) {
      try { last = await this.renderer.getHealth(); lastError = null; } catch (err) { last = null; lastError = err; }
      if (last && last.ok) { this.lastHealth = last; this.lastHealthyAt = Date.now(); return last; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const detail = last ? JSON.stringify({ navAttached: last.navAttached, styleApplied: last.styleApplied, overlayConnected: last.overlayConnected, navOrder: last.navOrder }) : errorMessage(lastError);
    throw new Error('Renderer health verification timed out: ' + detail);
  }

  _scheduleNavigationReinject() {
    if (this.stopped || !this.attached) return;
    if (this.navigationTimer) clearTimeout(this.navigationTimer);
    this.navigationTimer = setTimeout(() => {
      this.navigationTimer = null;
      this._reinjectAfterNavigation().catch((err) => this.log('navigation reinject failed: ' + errorMessage(err)));
    }, 350);
    if (typeof this.navigationTimer.unref === 'function') this.navigationTimer.unref();
  }

  async _reinjectAfterNavigation() {
    if (this.stopped || !this.attached || !this.conn || !this.renderer) return;
    if (this._reinjecting) { this._navPending = true; return; }
    this._reinjecting = true;
    try {
      this.bridges.clear();
      this.lastHealth = null;
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (this.stopped || !this.attached || !this.conn) return;
      await this._injectAndVerify({ forceReset: true });
      this.emit('reinjected', { ms: this.lastAttachMs, health: this.lastHealth });
    } catch (err) {
      const msg = 'reinject after navigation failed: ' + errorMessage(err);
      this.lastError = msg;
      this.lastErrorAt = Date.now();
      this._dropConnection(msg);
      this._scheduleReconnect(msg);
    } finally {
      this._reinjecting = false;
      if (this._navPending) { this._navPending = false; this._scheduleNavigationReinject(); }
    }
  }

  _handleCdpEvent(message) {
    if (!message || !message.method) return;
    if (message.method === 'Runtime.bindingCalled') {
      if (message.params && message.params.name === '__dshNativePanelsReport') {
        let payload;
        try { payload = JSON.parse(message.params.payload || 'null'); } catch { return; }
        this._handleRendererReport(payload).catch((err) => this.log('renderer report handling failed: ' + errorMessage(err)));
      }
      return;
    }
    if (!this.attached) return;
    if (message.method === 'Page.frameNavigated') {
      const frame = message.params && message.params.frame;
      if (!frame || frame.parentId) return;
      if (this.mainFrameId && frame.id !== this.mainFrameId) return;
      this._scheduleNavigationReinject();
      return;
    }
    if (message.method === 'Inspector.targetCrashed') {
      this._dropConnection('target crashed');
      this._scheduleReconnect('target crashed');
    }
  }

  _ensureBridge(panelId) {
    const existing = this.bridges.get(panelId);
    if (existing) return existing;
    const panel = this.pool.panels.find((item) => item.id === panelId && item.enabled);
    if (!panel) return null;
    const bridge = new UiHostBridge({
      panel,
      requestTool: (name, args) => this.pool.callTool(panelId, name, args),
      rawForwarder: (method, params) => this.pool.callRaw(panelId, method, params),
      postToApp: (message) => this._deliver(panelId, message),
      openExternal: (url) => this._openExternal(url),
      log: (line) => this.log('UI[' + panelId + '] ' + line),
    });
    const data = this.pool.openPanelData(panelId);
    if (data && data.initSnapshot) bridge.lastToolResult = data.initSnapshot;
    this.bridges.set(panelId, bridge);
    return bridge;
  }

  async _deliver(panelId, message) {
    if (!this.conn || !this.renderer || !this.attached) return false;
    try { return Boolean(await this.renderer.deliverToPanel(panelId, message)); } catch (err) { this.log('deliver to iframe ' + panelId + ' failed: ' + errorMessage(err)); return false; }
  }

  async _openExternal(url) {
    if (!/^https?:\/\//i.test(String(url || ''))) return false;
    if (!this.renderer || !this.attached) return false;
    return Boolean(await this.renderer.openExternal(url));
  }

  async _handleRendererReport(payload) {
    if (!payload || typeof payload !== 'object') return;
    const type = payload.type;
    const reportPanelId = typeof payload.panelId === 'string' ? payload.panelId : (typeof payload.id === 'string' ? payload.id : null);
    this.lastRendererReport = { type, panelId: reportPanelId, at: Date.now() };
    if (type === 'app-message') {
      await this._handleAppMessage(reportPanelId, payload.message);
      return;
    }
    if (type === 'open-new' || type === 'open-cached' || type === 'switch') {
      if (!reportPanelId || reportPanelId === HOST_SETTINGS_PANEL_ID) return;
      if (!this._ensureBridge(reportPanelId)) return;
      if (type !== 'open-new' && this.backgroundRefreshMinIntervalMs > 0) {
        const lastAt = this._lastBackgroundRefreshAt.get(reportPanelId) || 0;
        if (lastAt && Date.now() - lastAt < this.backgroundRefreshMinIntervalMs) return;
      }
      this._lastBackgroundRefreshAt.set(reportPanelId, Date.now());
      await this._refreshInBackground(reportPanelId, payload.type);
      return;
    }
    if (type === 'reload-request') {
      const mode = typeof payload.mode === 'string' ? payload.mode : 'plugins';
      let result = { ok: false, mode, message: '未配置重载控制器' };
      if (this.onReloadRequest) {
        try { result = await this.onReloadRequest(mode); } catch (err) { result = { ok: false, mode, message: String(err && err.message || err) }; }
      }
      if (this.renderer && this.attached) {
        try {
          await this.renderer.evaluate(
            '(function(){ var a = window.__dshNativePanels; if (a && typeof a.reloadStatus === "function") a.reloadStatus(' + JSON.stringify(result) + '); })()',
            { awaitPromise: false },
          );
        } catch { /* ignore if page already reloading */ }
      }
      return;
    }
    if (type === 'error') {
      this.lastRendererError = String(payload.message || 'renderer error');
      this.log('renderer error: ' + this.lastRendererError);
    }
  }

  async _handleAppMessage(panelId, message) {
    if (typeof panelId !== 'string' || !message || typeof message !== 'object') return;
    const bridge = this._ensureBridge(panelId);
    if (!bridge) return;
    try {
      const response = await bridge.handleMessage(message);
      if (response) {
        const delivered = await this._deliver(panelId, response);
        if (!delivered) this.log('could not deliver response to ' + panelId + ' (iframe not ready)');
      }
    } catch (err) { this.log('app message handling failed for ' + panelId + ': ' + errorMessage(err)); }
  }

  async _refreshInBackground(panelId, reason) {
    if (this._refreshing.has(panelId)) return;
    const panel = this.pool.panels.find((item) => item.id === panelId && item.enabled);
    if (!panel) return;
    this._refreshing.add(panelId);
    const startedAt = Date.now();
    try {
      const result = await this.pool.refreshPanel(panelId);
      if (result.htmlChanged) {
        this.bridges.delete(panelId);
        const bridge = this._ensureBridge(panelId);
        if (bridge && this.pool.openPanelData(panelId)) bridge.lastToolResult = this.pool.openPanelData(panelId).initSnapshot;
        if (this.attached && this.renderer) await this.renderer.reloadPanel(panelId);
      }
      this.lastRefresh = { panelId, reason: reason || 'manual', ms: Date.now() - startedAt, at: Date.now(), ok: true, htmlChanged: Boolean(result.htmlChanged) };
      this.refreshedCount += 1;
      this.emit('refreshed', this.lastRefresh);
    } catch (err) {
      const msg = errorMessage(err);
      this.lastRefresh = { panelId, reason: reason || 'manual', ms: Date.now() - startedAt, at: Date.now(), ok: false, error: msg };
      this.emit('refresh-error', this.lastRefresh);
      this.log('background refresh failed for ' + panelId + ': ' + msg);
    } finally {
      this._refreshing.delete(panelId);
    }
  }

  async refreshPanel(panelId, reason = 'manual') {
    await this._refreshInBackground(panelId, reason);
    return this.lastRefresh;
  }

  _handlePoolSnapshot(event) {
    const bridge = this.bridges.get(event.panelId);
    if (!bridge) return;
    if (event.reason === 'refresh') bridge.notifyToolResult(event.result);
    else bridge.lastToolResult = event.result;
  }

  _handlePoolReady(event) {
    const bridge = this.bridges.get(event.panelId);
    if (!bridge) return;
    const data = this.pool.openPanelData(event.panelId);
    if (data && data.initSnapshot) bridge.notifyToolResult(data.initSnapshot);
  }

  async setReloadButtonVisible(on) {
    if (this.stopped || !this.attached || !this.renderer) return false;
    try {
      return Boolean(await this.renderer.setReloadButtonVisible(Boolean(on)));
    } catch (err) {
      this.log('setReloadButtonVisible failed: ' + errorMessage(err));
      return false;
    }
  }

  // 无损更新侧栏面板列表与重载按钮可见性，不销毁已打开的面板设置界面。
  async syncPanels() {
    if (this.stopped || !this.attached || !this.renderer) return false;
    try {
      const enabledIds = new Set(this.pool.panels.filter((panel) => panel.enabled).map((panel) => panel.id));
      for (const id of [...this.bridges.keys()]) {
        if (!enabledIds.has(id)) this.bridges.delete(id);
      }
      const nextHealth = await this.renderer.updatePanels(this._enabledPanelDefs(), Boolean(this.getShowReloadButton()));
      if (nextHealth && nextHealth.ok) {
        this.lastHealth = nextHealth;
        this.lastHealthyAt = Date.now();
        this.emit('reinjected', { reason: 'sync-panels', health: nextHealth });
        return true;
      }
    } catch (err) {
      this.log('in-place panel sync failed, falling back to full reinject: ' + errorMessage(err));
    }
    return this.refreshInjection();
  }

  // 配置启停或面板定义变化后重新注入按钮与 iframe 列表。
  async refreshInjection() {
    if (this.stopped || !this.attached || !this.renderer) return false;
    try {
      this.bridges.clear();
      await this._injectAndVerify({ forceReset: true });
      this.emit('reinjected', { reason: 'config', health: this.lastHealth });
      return true;
    } catch (err) {
      const msg = 'config reinjection failed: ' + errorMessage(err);
      this.lastError = msg;
      this.lastErrorAt = Date.now();
      this._dropConnection(msg);
      this._scheduleReconnect(msg);
      return false;
    }
  }

  health() {
    const lockStatus = this.lock ? this.lock.status() : null;
    return {
      ok: Boolean(this.role === 'leader' && this.attached && this.conn && this.lastHealth && this.lastHealth.ok),
      version: PLUGIN_VERSION,
      pid: process.pid,
      role: this.role,
      state: this.state,
      leader: lockStatus,
      attached: this.attached,
      target: this.target ? { id: this.target.id || null, title: this.target.title || null, url: this.target.url || null } : null,
      attachCount: this.attachCount,
      reconnectCount: this.reconnectCount,
      reconnectAttempts: this.reconnectAttempts,
      reconnectAt: this.reconnectAt || 0,
      lastAttachAt: this.lastAttachAt,
      lastAttachMs: this.lastAttachMs,
      lastHealthyAt: this.lastHealthyAt,
      renderer: this.lastHealth || null,
      lastRefresh: this.lastRefresh,
      refreshedCount: this.refreshedCount,
      bridges: [...this.bridges.entries()].map(([id, bridge]) => ({ panelId: id, ...bridge.snapshot() })),
      lastRendererReport: this.lastRendererReport,
      lastRendererError: this.lastRendererError,
      lastError: this.lastError ? { message: this.lastError, at: this.lastErrorAt } : null,
      panels: this.pool.statusAll(),
    };
  }

  async close() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; this.reconnectAt = 0; }
    if (this.navigationTimer) { clearTimeout(this.navigationTimer); this.navigationTimer = null; }
    this._dropConnection(null);
    this.role = 'closed';
    this.state = 'closed';
    this.attached = false;
    this.bridges.clear();
    this.pool.removeListener('snapshot', this._onPoolSnapshot);
    this.pool.removeListener('ready', this._onPoolReady);
    try { this.lock.release(); } catch (err) { this.log('leader lock release failed: ' + errorMessage(err)); }
    this.emit('closed');
  }
}
