import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PLUGIN_ID, PLUGIN_VERSION, HOST_INTERFACES } from './panel-registry.mjs';
import { injectHostIntoHtml } from './ui-protocol.mjs';
import { renderHostSettingsHtml } from './host-settings-page.mjs';

export const MAX_HTTP_BODY_BYTES = 1024 * 1024;
export const DEFAULT_PANEL_WAIT_MS = 15000;
const BRIDGE_METHODS = new Set(['tools/call', 'tools/list', 'resources/read', 'ping']);

export class HttpRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

export function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  return crypto.timingSafeEqual(digest(provided), digest(expected));
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function publicStatus(pool, panelId) {
  const status = pool.status(panelId);
  if (!status) return null;
  const safe = { ...status };
  delete safe.stderrTail;
  delete safe.lastError;
  return safe;
}

export class LocalPanelHttpHost extends EventEmitter {
  constructor(options = {}) {
    super();
    if (!options.pool) throw new Error('LocalPanelHttpHost requires an McpStdioPool');
    this.pool = options.pool;
    this.token = options.token || createSessionToken();
    if (typeof this.token !== 'string' || this.token.length < 32) throw new Error('Session token must be at least 32 characters');
    if (!/^[A-Za-z0-9_-]{32,200}$/.test(this.token)) throw new Error('Session token contains unsupported characters');
    this.log = options.log || (() => {});
    this.onRescan = typeof options.onRescan === 'function' ? options.onRescan : null;
    this.onReload = typeof options.onReload === 'function' ? options.onReload : null;
    this.onGetConfig = typeof options.onGetConfig === 'function' ? options.onGetConfig : null;
    this.onUpdateConfig = typeof options.onUpdateConfig === 'function' ? options.onUpdateConfig : null;
    this.maxBodyBytes = options.maxBodyBytes || MAX_HTTP_BODY_BYTES;
    this.panelWaitMs = options.panelWaitMs === undefined ? DEFAULT_PANEL_WAIT_MS : options.panelWaitMs;
    this._htmlCache = new Map();
    this._hostSettingsBuffer = null;
    this.server = null;
    this.port = 0;
    this.startedAt = 0;
  }

  get origin() { return this.port ? 'http://127.0.0.1:' + this.port : null; }

  clearHtmlCache() {
    this._htmlCache.clear();
  }

  panelUrl(panelId) {
    if (!this.port) throw new Error('HTTP host is not started');
    return this.origin + '/panel/' + encodeURIComponent(panelId) + '?token=' + encodeURIComponent(this.token);
  }

  hostSettingsUrl(embed) {
    if (!this.port) throw new Error('HTTP host is not started');
    const suffix = embed ? '&embed=' + encodeURIComponent(embed) : '';
    return this.origin + '/host/settings?token=' + encodeURIComponent(this.token) + suffix;
  }

  async start() {
    if (this.server) return this;
    if (!/^[A-Za-z0-9_-]{32,200}$/.test(this.token)) throw new Error('Session token contains unsupported characters');
    const server = http.createServer((req, res) => { this._handle(req, res).catch((err) => this._safeError(res, err)); });
    server.requestTimeout = 45000;
    server.headersTimeout = 15000;
    server.keepAliveTimeout = 5000;
    server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch { /* ignore */ } });
    await new Promise((resolve, reject) => {
      const onError = (err) => { server.removeListener('listening', onListening); reject(err); };
      const onListening = () => { server.removeListener('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') { try { server.close(); } catch { /* ignore */ } throw new Error('HTTP host must bind to 127.0.0.1'); }
    this.server = server;
    this.port = address.port;
    this.startedAt = Date.now();
    return this;
  }

  async stop() {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise((resolve) => {
      try { server.close(() => resolve()); } catch { resolve(); return; }
      if (typeof server.closeAllConnections === 'function') { setTimeout(() => { try { server.closeAllConnections(); } catch { /* ignore */ } }, 30).unref?.(); }
      setTimeout(resolve, 1000).unref?.();
    });
    this.port = 0;
    this._htmlCache.clear();
    this._hostSettingsBuffer = null;
  }

  _authorized(_req, url) {
    // 唯一凭据入口是 URL 的 token 查询参数；自定义请求头、Cookie 等均不参与认证。
    const query = url.searchParams.get('token');
    if (typeof query === 'string' && tokenMatches(query, this.token)) return true;
    return false;
  }

  _baseHeaders() {
    return {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      // iframe 嵌在 Antigravity 主窗口（另一个回环端口）中；只允许本机回环页面作为祖先。
      'Content-Security-Policy': "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*",
    };
  }

  _sendJson(res, status, body, extraHeaders = {}) {
    if (res.writableEnded) return;
    const payload = JSON.stringify(body);
    res.writeHead(status, { ...this._baseHeaders(), 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), ...extraHeaders });
    res.end(payload);
  }

  _sendHtml(res, status, html, extraHeaders = {}) {
    if (res.writableEnded) return;
    res.writeHead(status, { ...this._baseHeaders(), 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), ...extraHeaders });
    res.end(html);
  }

  _sendHtmlBuffer(res, status, buffer, extraHeaders = {}) {
    if (res.writableEnded) return;
    res.writeHead(status, { ...this._baseHeaders(), 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buffer.length, ...extraHeaders });
    res.end(buffer);
  }

  _getInjectedHtmlBuffer(panelId, rawHtml, mood) {
    const cacheMood = mood || '';
    const cached = this._htmlCache.get(panelId);
    if (cached && cached.rawHtml === rawHtml && cached.mood === cacheMood) return cached.buffer;
    const injected = injectHostIntoHtml(rawHtml, { panelId, mood: cacheMood || undefined });
    const buffer = Buffer.from(injected, 'utf8');
    this._htmlCache.set(panelId, { rawHtml, mood: cacheMood, buffer });
    return buffer;
  }

  _safeError(res, err) {
    if (res.writableEnded) return;
    if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
    if (err instanceof HttpRequestError) { this._sendJson(res, err.status, { ok: false, error: err.code, message: err.message }); return; }
    this.log('HTTP host internal error: ' + String(err && err.stack || err));
    this._sendJson(res, 500, { ok: false, error: 'internal_error' });
  }

  async _readJsonBody(req) {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(contentLength) && contentLength > this.maxBodyBytes) { req.resume(); throw new HttpRequestError(413, 'payload_too_large', 'Request body exceeds limit'); }
    const chunks = [];
    let total = 0;
    await new Promise((resolve, reject) => {
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > this.maxBodyBytes) { reject(new HttpRequestError(413, 'payload_too_large', 'Request body exceeds limit')); req.resume(); return; }
        chunks.push(chunk);
      });
      req.on('end', resolve);
      req.on('error', () => reject(new HttpRequestError(400, 'bad_request', 'Request stream error')));
      req.on('aborted', () => reject(new HttpRequestError(400, 'bad_request', 'Request aborted')));
    });
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) throw new Error('not object');
      return parsed;
    } catch { throw new HttpRequestError(400, 'invalid_json', 'Request body must be a JSON object'); }
  }

  async _handle(req, res) {
    res.on('error', () => {});
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { this._sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
    if (!this._authorized(req, url)) {
      // 未授权请求统一 401，不区分路由是否存在，也不回显提交的 token。
      this._sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;
    if (pathname === '/healthz') {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      this._sendJson(res, 200, { ok: true, service: PLUGIN_ID, version: PLUGIN_VERSION, uptimeMs: Date.now() - this.startedAt, panels: this.pool.statusAll().map((s) => { const copy = { ...s }; delete copy.lastError; return copy; }) });
      return;
    }
    if (pathname === '/api/interfaces') {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      this._sendJson(res, 200, { ok: true, service: PLUGIN_ID, version: PLUGIN_VERSION, interfaces: HOST_INTERFACES });
      return;
    }
    if (pathname === '/api/registry/rescan') {
      if (method !== 'POST') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
      if (!this.onRescan) { this._sendJson(res, 501, { ok: false, error: 'rescan_not_configured' }); return; }
      try {
        const panels = await this.onRescan();
        const list = Array.isArray(panels) ? panels : this.pool.panels;
        this._sendJson(res, 200, {
          ok: true,
          rescanPerformed: true,
          panels: list.map((panel) => ({ id: panel.id, title: panel.title, enabled: Boolean(panel.enabled), ...publicStatus(this.pool, panel.id) })),
        });
      } catch (err) {
        this.log('registry rescan failed: ' + String(err && err.message || err));
        this._sendJson(res, 500, { ok: false, error: 'rescan_failed', message: String(err && err.message || err) });
      }
      return;
    }
    if (pathname === '/api/config') {
      if (method === 'GET') {
        if (!this.onGetConfig) { this._sendJson(res, 501, { ok: false, error: 'config_not_configured' }); return; }
        this._sendJson(res, 200, { ok: true, config: this.onGetConfig() });
        return;
      }
      if (method === 'PUT' || method === 'POST') {
        if (!this.onUpdateConfig) { this._sendJson(res, 501, { ok: false, error: 'config_not_configured' }); return; }
        const body = await this._readJsonBody(req);
        try {
          const next = await this.onUpdateConfig(body);
          this._sendJson(res, 200, { ok: true, config: next });
        } catch (err) {
          this.log('config update failed: ' + String(err && err.message || err));
          this._sendJson(res, 400, { ok: false, error: 'invalid_config', message: String(err && err.message || err) });
        }
        return;
      }
      this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET, PUT, POST' });
      return;
    }
    if (pathname === '/api/reload') {
      if (method !== 'POST') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
      if (!this.onReload) { this._sendJson(res, 501, { ok: false, error: 'reload_not_configured' }); return; }
      let body;
      try { body = await this._readJsonBody(req); } catch (err) { if (err instanceof HttpRequestError) throw err; body = {}; }
      const mode = body.mode === undefined ? 'plugins' : (typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '');
      if (!['plugins', 'page', 'app'].includes(mode)) {
        this._sendJson(res, 400, { ok: false, error: 'invalid_mode', message: 'mode must be plugins, page, or app' });
        return;
      }
      try {
        const result = await this.onReload(mode);
        const status = result && result.ok === false ? (result.error === 'invalid_mode' ? 400 : 500) : 200;
        this._sendJson(res, status, result || { ok: false, error: 'empty_result' });
      } catch (err) {
        this.log('reload failed: ' + String(err && err.message || err));
        this._sendJson(res, 500, { ok: false, error: 'reload_failed', message: String(err && err.message || err) });
      }
      return;
    }
    if (pathname === '/host/settings') {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      if (!this._hostSettingsBuffer) this._hostSettingsBuffer = Buffer.from(renderHostSettingsHtml({ version: PLUGIN_VERSION }), 'utf8');
      this._sendHtmlBuffer(res, 200, this._hostSettingsBuffer);
      return;
    }
    if (pathname === '/api/panels') {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      this._sendJson(res, 200, { ok: true, panels: this.pool.panels.map((panel) => ({ id: panel.id, title: panel.title, enabled: Boolean(panel.enabled), mood: panel.mood || 'blue', manifestSource: panel.manifestSource || 'builtin', ...publicStatus(this.pool, panel.id) })) });
      return;
    }
    const panelMatch = /^\/panel\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (panelMatch) {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      const panelId = panelMatch[1];
      const panel = this.pool.panels.find((item) => item.id === panelId);
      if (!panel) { this._sendHtml(res, 404, '<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;background:#0b0f17;color:#8b95a5;padding:24px">未知面板。</body>'); return; }
      if (!panel.enabled) { this._sendHtml(res, 409, '<!doctype html><meta charset="utf-8"><title>Panel disabled</title><body style="font-family:system-ui;background:#0b0f17;color:#8b95a5;padding:24px">该面板已在宿主配置中停用。</body>'); return; }
      let data = this.pool.openPanelData(panelId);
      if (!data && this.panelWaitMs > 0) {
        await Promise.race([this.pool.prewarm(panelId), new Promise((resolve) => { const t = setTimeout(resolve, this.panelWaitMs); if (typeof t.unref === 'function') t.unref(); })]);
        data = this.pool.openPanelData(panelId);
      }
      if (!data) {
        this._sendHtml(res, 503, '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="1"><title>Starting</title><body style="font-family:system-ui;background:#0b0f17;color:#8b95a5;padding:24px">面板正在预热，即将自动重试。</body>', { 'Retry-After': '1' });
        return;
      }
      const htmlBuf = this._getInjectedHtmlBuffer(panelId, data.html, panel.mood);
      this._sendHtmlBuffer(res, 200, htmlBuf);
      this.emit('served', { panelId, bytes: htmlBuf.length, snapshotAt: data.snapshotAt });
      return;
    }
    const statusMatch = /^\/api\/panels\/([A-Za-z0-9_-]+)\/status$/.exec(pathname);
    if (statusMatch) {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      const panel = this.pool.panels.find((item) => item.id === statusMatch[1]);
      if (!panel) { this._sendJson(res, 404, { ok: false, error: 'unknown_panel' }); return; }
      this._sendJson(res, 200, { ok: true, panel: { id: panel.id, title: panel.title, enabled: Boolean(panel.enabled), ...publicStatus(this.pool, panel.id) } });
      return;
    }
    const snapshotMatch = /^\/api\/panels\/([A-Za-z0-9_-]+)\/snapshot$/.exec(pathname);
    if (snapshotMatch) {
      if (method !== 'GET') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
      const panel = this.pool.panels.find((item) => item.id === snapshotMatch[1]);
      if (!panel) { this._sendJson(res, 404, { ok: false, error: 'unknown_panel' }); return; }
      if (!panel.enabled) { this._sendJson(res, 409, { ok: false, error: 'panel_disabled' }); return; }
      let data = this.pool.openPanelData(panel.id);
      if (!data && this.panelWaitMs > 0) {
        await Promise.race([this.pool.prewarm(panel.id), new Promise((resolve) => { const t = setTimeout(resolve, Math.min(this.panelWaitMs, 6000)); if (typeof t.unref === 'function') t.unref(); })]);
        data = this.pool.openPanelData(panel.id);
      }
      this._sendJson(res, 200, {
        ok: true,
        panelId: panel.id,
        title: panel.title,
        mood: panel.mood || 'blue',
        snapshot: data ? (data.initSnapshot || null) : null,
        snapshotAt: data ? (data.snapshotAt || 0) : 0,
      });
      return;
    }
    const refreshMatch = /^\/api\/panels\/([A-Za-z0-9_-]+)\/refresh$/.exec(pathname);
    if (refreshMatch) {
      if (method !== 'POST') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
      const panel = this.pool.panels.find((item) => item.id === refreshMatch[1]);
      if (!panel) { this._sendJson(res, 404, { ok: false, error: 'unknown_panel' }); return; }
      if (!panel.enabled) { this._sendJson(res, 409, { ok: false, error: 'panel_disabled' }); return; }
      let body;
      try { body = await this._readJsonBody(req); } catch (err) { if (err instanceof HttpRequestError) throw err; body = {}; }
      try {
        const result = await this.pool.refreshPanel(panel.id, { forceHtml: body.forceHtml === true });
        this.emit('refreshed', { panelId: panel.id, htmlChanged: result.htmlChanged });
        this._sendJson(res, 200, { ok: true, panelId: panel.id, htmlChanged: result.htmlChanged, snapshotAt: result.snapshotAt, phase: result.phase });
      } catch (err) {
        this.log('refresh failed for ' + panel.id + ': ' + String(err && err.message || err));
        this._sendJson(res, 502, { ok: false, error: 'refresh_failed', message: String(err && err.message || err) });
      }
      return;
    }
    if (pathname === '/api/bridge') {
      if (method !== 'POST') { this._sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
      const body = await this._readJsonBody(req);
      const panelId = body.panelId;
      const rpcMethod = body.method;
      const params = isPlainObject(body.params) ? body.params : {};
      if (typeof panelId !== 'string' || !panelId) throw new HttpRequestError(400, 'invalid_panel', 'panelId is required');
      const panel = this.pool.panels.find((item) => item.id === panelId);
      if (!panel) { this._sendJson(res, 404, { ok: false, error: 'unknown_panel' }); return; }
      if (!panel.enabled) { this._sendJson(res, 409, { ok: false, error: 'panel_disabled' }); return; }
      if (typeof rpcMethod !== 'string' || !BRIDGE_METHODS.has(rpcMethod)) throw new HttpRequestError(400, 'unsupported_method', 'Unsupported bridge method');
      try {
        let result;
        if (rpcMethod === 'tools/call') {
          if (typeof params.name !== 'string' || !params.name) throw new HttpRequestError(400, 'invalid_params', 'tools/call requires params.name');
          const args = isPlainObject(params.arguments) ? params.arguments : {};
          result = await this.pool.callTool(panelId, params.name, args);
        } else if (rpcMethod === 'resources/read') {
          if (typeof params.uri !== 'string' || !params.uri) throw new HttpRequestError(400, 'invalid_params', 'resources/read requires params.uri');
          result = await this.pool.callRaw(panelId, rpcMethod, { uri: params.uri });
        } else {
          result = await this.pool.callRaw(panelId, rpcMethod, params);
        }
        this._sendJson(res, 200, { ok: true, panelId, method: rpcMethod, result });
      } catch (err) {
        if (err instanceof HttpRequestError) throw err;
        this.log('bridge call failed for ' + panelId + ' ' + rpcMethod + ': ' + String(err && err.message || err));
        this._sendJson(res, 502, { ok: false, error: 'mcp_call_failed', message: String(err && err.message || err) });
      }
      return;
    }
    this._sendJson(res, 404, { ok: false, error: 'not_found' });
  }
}
