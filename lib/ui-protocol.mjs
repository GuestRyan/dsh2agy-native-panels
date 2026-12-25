import { PLUGIN_VERSION, PLUGIN_ID } from './panel-registry.mjs';
import {
  PANEL_STYLE_SPEC_VERSION,
  buildMcpThemeVariables,
  buildTcbPanelStylesheet,
  resolvePanelMood,
} from './panel-style-spec.mjs';

export const APP_PROTOCOL_VERSION = '2026-01-26';
export const HOST_INFO = Object.freeze({ name: PLUGIN_ID, version: PLUGIN_VERSION, title: '原生面板宿主' });
export const HOST_CAPABILITIES = Object.freeze({
  openLinks: {},
  serverTools: { listChanged: false },
  serverResources: { listChanged: false },
});

// MCP Apps 标准主题变量集（dark），确保通过 @modelcontextprotocol/ext-apps 严格 Zod 枚举校验。
export const DARK_THEME_VARIABLES = Object.freeze(buildMcpThemeVariables('dark', 'blue'));

export function buildHostContext(overrides = {}) {
  const theme = overrides.theme === 'light' ? 'light' : 'dark';
  const panelId = typeof overrides.panelId === 'string' ? overrides.panelId : undefined;
  const mood = resolvePanelMood(panelId, overrides.mood);
  const baseVars = buildMcpThemeVariables(theme, mood);
  const customVars = overrides.styles && overrides.styles.variables && typeof overrides.styles.variables === 'object'
    ? overrides.styles.variables
    : {};
  return {
    theme,
    mood,
    styleSpec: PANEL_STYLE_SPEC_VERSION,
    ...(panelId ? { panelId } : {}),
    platform: 'desktop',
    displayMode: 'inline',
    availableDisplayModes: ['inline'],
    ...overrides,
    styles: {
      ...(overrides.styles || {}),
      variables: { ...baseVars, ...customVars },
    },
  };
}

export function isHttpUrl(value) {
  try {
    if (typeof value !== 'string' || value.length > 4096) return false;
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, String.fromCharCode(92) + 'u003c').replace(/\u2028/g, String.fromCharCode(92) + 'u2028').replace(/\u2029/g, String.fromCharCode(92) + 'u2029');
}

export function buildThemeCss(hostContext = buildHostContext(), options = {}) {
  return buildTcbPanelStylesheet(hostContext, options);
}

export function buildBootstrapScript(hostContext = buildHostContext()) {
  const lines = [
    '(function(){',
    '  try {',
    '    var context = ' + jsonForScript(hostContext) + ';',
    '    var callBridge = function(method, params){',
    '      var token = new URLSearchParams(window.location.search || "").get("token") || "";',
    '      var m = /^\\/panel\\/([^/?#]+)/.exec(window.location.pathname || "");',
    '      var panelId = m ? decodeURIComponent(m[1]) : "";',
    '      if (!token || !panelId) return Promise.reject(new Error("Direct bridge unavailable"));',
    '      return fetch("/api/bridge?token=" + encodeURIComponent(token), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ panelId: panelId, method: method, params: params || {} }) }).then(function(r){ return r.json().then(function(j){ if (!r.ok || !j || j.ok !== true) throw new Error((j && (j.message || j.error)) || ("HTTP " + r.status)); return j.result; }); });',
    '    };',
    '    window.__DSH_NATIVE_PANELS_HOST__ = Object.freeze({ name: ' + jsonForScript(HOST_INFO.name) + ', version: ' + jsonForScript(HOST_INFO.version) + ', context: context, callBridge: callBridge });',
    '    var syncDataset = function(ctx){ try { var ds = document.documentElement && document.documentElement.dataset; if (!ds) return; ds.styleSpec = "tcb-style-s1"; ds.theme = (ctx && ctx.theme === "light") ? "light" : "dark"; if (ctx && ctx.mood) ds.mood = String(ctx.mood); if (ctx && ctx.panelId) ds.panelId = String(ctx.panelId); } catch (_) {} };',
    '    var apply = function(next){ if (!next || !next.styles || !next.styles.variables) return; var rootStyle = document.documentElement && document.documentElement.style; if (!rootStyle) return; var vars = next.styles.variables; Object.keys(vars).forEach(function(k){ try { rootStyle.setProperty(k, String(vars[k])); } catch (_) {} }); syncDataset(next); window.__DSH_NATIVE_PANELS_HOST__ = Object.freeze({ name: ' + jsonForScript(HOST_INFO.name) + ', version: ' + jsonForScript(HOST_INFO.version) + ', context: next, callBridge: callBridge }); };',
    '    window.addEventListener("message", function(event){ if (event.source !== window.parent || !event.data || typeof event.data !== "object") return; if (event.data.type === "dsh-native-panels:host-context") { apply(event.data.hostContext); } }, false);',
    '    apply(context);',
    '  } catch (_) {}',
    '})();',
  ];
  return lines.join('\n');
}

// 在 </head> 之前插入 TCB_Style_S1 字体、主题 CSS 与父窗口消息兼容脚本；不改动原 HTML 的 body 与脚本。
export function injectHostIntoHtml(html, options = {}) {
  if (!html || typeof html !== 'string') return '';
  const marker = 'dsh-native-panel-host';
  if (html.includes(marker)) return html;
  const hostContext = buildHostContext({
    ...(options.panelId ? { panelId: options.panelId } : {}),
    ...(options.mood ? { mood: options.mood } : {}),
    ...(options.theme ? { theme: options.theme } : {}),
  });
  const snippet = '<meta name="' + marker + '" content="' + PLUGIN_ID + '/' + PLUGIN_VERSION + '">' +
    '<meta name="dsh-native-panel-style-spec" data-style-spec="tcb-style-s1" content="' + PANEL_STYLE_SPEC_VERSION + '">' +
    '<style id="dsh-native-theme">' + buildThemeCss(hostContext, options) + '</style>' +
    '<script id="dsh-native-host-bootstrap">' + buildBootstrapScript(hostContext) + '</script>';
  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose) return html.slice(0, headClose.index) + snippet + html.slice(headClose.index);
  const bodyOpen = /<body[\s>]/i.exec(html);
  if (bodyOpen) return html.slice(0, bodyOpen.index) + '<head>' + snippet + '</head>' + html.slice(bodyOpen.index);
  return snippet + html;
}

export function jsonRpcResult(id, result) { return { jsonrpc: '2.0', id, result }; }
export function jsonRpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

// MCP Apps Host 桥接：只处理来自已绑定 iframe 的消息；所有服务端调用经当前面板的常驻 MCP 子进程转发。
export class UiHostBridge {
  constructor(options = {}) {
    this.panel = options.panel || null;
    this.requestTool = options.requestTool || (() => Promise.reject(new Error('MCP tool bridge unavailable')));
    this.rawForwarder = options.rawForwarder || null;
    this.postToApp = options.postToApp || (() => {});
    this.openExternal = options.openExternal || null;
    this.onState = options.onState || (() => {});
    this.log = options.log || (() => {});
    this.connected = false;
    this.initialized = false;
    this.lastToolResult = null;
    this.appInfo = null;
    this.clientProtocolVersion = null;
    this.viewState = null;
    this.size = null;
    this.handled = 0;
  }

  buildInitResult(params = {}, id = null) {
    this.connected = true;
    this.initialized = true;
    this.appInfo = params.appInfo || null;
    this.clientProtocolVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
    const hostContext = buildHostContext({
      ...(this.panel?.id ? { panelId: this.panel.id } : {}),
      ...(this.panel?.mood ? { mood: this.panel.mood } : {}),
    });
    return jsonRpcResult(id, {
      protocolVersion: this.clientProtocolVersion || APP_PROTOCOL_VERSION,
      hostInfo: HOST_INFO,
      hostCapabilities: HOST_CAPABILITIES,
      hostContext,
    });
  }

  // 主动推送最新工具结果；前端尚未完成 ui/initialize 时只保存，待 ui/notifications/initialized 再发。
  notifyToolResult(result) {
    if (!result || typeof result !== 'object') return false;
    this.lastToolResult = result;
    if (!this.connected || !this.initialized) return false;
    this.postToApp({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
    return true;
  }

  async dispatchRequest(msg) {
    const method = msg.method;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const id = msg.id;
    if (method === 'ui/initialize') {
      return this.buildInitResult(params, id);
    }
    if (method === 'ping') return jsonRpcResult(id, {});
    if (method === 'tools/call') {
      if (!this.connected) return jsonRpcError(id, -32002, 'App is not initialized');
      const name = params.name;
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (typeof name !== 'string' || !name) return jsonRpcError(id, -32602, 'tools/call requires a tool name');
      try {
        const result = await this.requestTool(name, args);
        return jsonRpcResult(id, result);
      } catch (err) {
        // CallToolResult 形态的 isError 结果让前端展示错误，不需要破坏 JSON-RPC 帧。
        return jsonRpcResult(id, { isError: true, content: [{ type: 'text', text: String(err && err.message || err) }] });
      }
    }
    if (method === 'tools/list' || method === 'resources/list' || method === 'resources/templates/list' || method === 'resources/read') {
      if (!this.connected) return jsonRpcError(id, -32002, 'App is not initialized');
      try {
        const result = await this.requestRaw(method, params);
        return jsonRpcResult(id, result);
      } catch (err) {
        return jsonRpcError(id, -32603, String(err && err.message || err));
      }
    }
    if (method === 'ui/open-link') {
      const url = params.url;
      if (!isHttpUrl(url)) return jsonRpcError(id, -32602, 'Only http(s) links are permitted');
      try {
        if (typeof this.openExternal === 'function') await this.openExternal(url);
        return jsonRpcResult(id, {});
      } catch (err) {
        return jsonRpcError(id, -32603, String(err && err.message || err));
      }
    }
    if (method === 'ui/request-display-mode') {
      return jsonRpcResult(id, { mode: 'inline' });
    }
    if (method === 'ui/set-view-state') {
      this.viewState = params.state === undefined ? null : params.state;
      this.onState({ viewState: this.viewState });
      return jsonRpcResult(id, {});
    }
    if (method === 'ui/download-file') {
      return jsonRpcResult(id, { isError: true, content: [{ type: 'text', text: 'The native panel host does not support downloads.' }] });
    }
    if (method === 'ui/resource-teardown') {
      this.connected = false;
      return jsonRpcResult(id, {});
    }
    if (method === 'ui/message' || method === 'ui/update-model-context') {
      return jsonRpcError(id, -32601, 'Method not supported by the native panel host');
    }
    return jsonRpcError(id, -32601, 'Method not found: ' + String(method));
  }

  async requestRaw(method, params) {
    if (typeof this.rawForwarder === 'function') return this.rawForwarder(method, params);
    throw new Error('Raw MCP forwarding is not configured');
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
    const isRequest = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined && msg.id !== null;
    const method = msg.method;
    if (!isRequest) {
      if (method === 'ui/notifications/initialized') {
        this.handled += 1;
        this.initialized = true;
        if (this.lastToolResult) {
          this.postToApp({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: this.lastToolResult });
        }
      } else if (method === 'ui/notifications/size-changed' || method === 'ui/size-change') {
        const params = msg.params || {};
        this.size = { width: Number(params.width) || 0, height: Number(params.height) || 0 };
        this.handled += 1;
      } else if (method === 'ui/notifications/tool-input' || method === 'ui/notifications/tool-input-partial') {
        this.handled += 1;
      } else if (method === 'ui/notifications/request-teardown') {
        this.handled += 1;
      }
      return null;
    }
    this.handled += 1;
    try {
      return await this.dispatchRequest(msg);
    } catch (err) {
      this.log('ui bridge failure: ' + String(err && err.message || err));
      return jsonRpcError(msg.id, -32603, 'Host bridge error');
    }
  }

  snapshot() {
    return { connected: this.connected, initialized: this.initialized, hasToolResult: Boolean(this.lastToolResult), handled: this.handled, appName: this.appInfo && this.appInfo.name || null };
  }
}
