import { buildTcbPanelStylesheet, buildMcpThemeVariables, MOOD_PALETTES, resolvePanelMood, PANEL_STYLE_SPEC_VERSION } from './panel-style-spec.mjs';
import { PLUGIN_ID, PLUGIN_VERSION } from './panel-registry.mjs';

export const HOST_SETTINGS_PANEL_ID = '__host_settings__';
export const HOST_SETTINGS_TITLE = '面板设置';
export const HOST_SETTINGS_SECTION_TITLE = '原生面板';

const SETTINGS_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#93c5fd" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">'
  + '<line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/>'
  + '<circle cx="5.5" cy="4.5" r="1.6" fill="#0b0f17" stroke="#93c5fd" stroke-width="1.4"/>'
  + '<line x1="2.5" y1="8" x2="13.5" y2="8"/>'
  + '<circle cx="10.5" cy="8" r="1.6" fill="#0b0f17" stroke="#93c5fd" stroke-width="1.4"/>'
  + '<line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/>'
  + '<circle cx="6.5" cy="11.5" r="1.6" fill="#0b0f17" stroke="#93c5fd" stroke-width="1.4"/>'
  + '</svg>';

const GEAR_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="8" cy="8" r="2.2"/>'
  + '<path d="M13.2 9.9a1.2 1.2 0 0 0 .24 1.32l.04.04a1.45 1.45 0 1 1-2.05 2.05l-.04-.04a1.2 1.2 0 0 0-1.32-.24 1.2 1.2 0 0 0-.73 1.1v.12a1.45 1.45 0 1 1-2.9 0v-.06a1.2 1.2 0 0 0-.78-1.1 1.2 1.2 0 0 0-1.32.24l-.04.04a1.45 1.45 0 1 1-2.05-2.05l.04-.04a1.2 1.2 0 0 0 .24-1.32 1.2 1.2 0 0 0-1.1-.73h-.12a1.45 1.45 0 1 1 0-2.9h.06a1.2 1.2 0 0 0 1.1-.78 1.2 1.2 0 0 0-.24-1.32l-.04-.04a1.45 1.45 0 1 1 2.05-2.05l.04.04a1.2 1.2 0 0 0 1.32.24h.06a1.2 1.2 0 0 0 .72-1.1v-.12a1.45 1.45 0 1 1 2.9 0v.06a1.2 1.2 0 0 0 .73 1.1 1.2 1.2 0 0 0 1.32-.24l.04-.04a1.45 1.45 0 1 1 2.05 2.05l-.04.04a1.2 1.2 0 0 0-.24 1.32v.06a1.2 1.2 0 0 0 1.1.72h.12a1.45 1.45 0 1 1 0 2.9h-.06a1.2 1.2 0 0 0-1.1.73z"/>'
  + '</svg>';

const MOOD_RGB = Object.freeze({
  blue: '96,165,250',
  indigo: '74,130,255',
  emerald: '87,184,122',
  rose: '255,133,157',
  amber: '251,146,60',
  slate: '148,163,184',
});

export const HOST_SETTINGS_ICON_DATA_URI = 'data:image/svg+xml;base64,' + Buffer.from(SETTINGS_ICON_SVG, 'utf8').toString('base64');

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderHostSettingsHtml(options = {}) {
  const version = escapeHtml(options.version || PLUGIN_VERSION);
  const specVersion = escapeHtml(PANEL_STYLE_SPEC_VERSION);
  const baseCss = buildTcbPanelStylesheet(null, { panelId: HOST_SETTINGS_PANEL_ID, mood: 'blue' });
  const moodColors = {};
  const moodMcpVars = {};
  for (const [name, palette] of Object.entries(MOOD_PALETTES)) {
    moodColors[name] = palette.accentDark;
    moodMcpVars[name] = buildMcpThemeVariables('dark', name);
  }

  const pageCss = [
    '*,*::before,*::after{box-sizing:border-box;}',
    'html,body{margin:0;padding:0;height:100%;overflow:hidden;}',
    'body{display:flex;flex-direction:column;height:100vh;color:var(--text);font-size:13.5px;line-height:1.5;overflow:hidden;}',
    'body::before{display:none!important;}',
    '.hs-aurora{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden;contain:strict;}',
    '@keyframes hsOrbDrift0{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(7vw,5vh,0) scale(1.09)}100%{transform:translate3d(-4vw,3vh,0) scale(0.95)}}',
    '@keyframes hsOrbDrift1{0%{transform:translate3d(0,0,0) scale(1.03)}50%{transform:translate3d(-7vw,6vh,0) scale(0.94)}100%{transform:translate3d(3vw,-4vh,0) scale(1.08)}}',
    '@keyframes hsOrbDrift2{0%{transform:translate3d(0,0,0) scale(0.97)}50%{transform:translate3d(5vw,-6vh,0) scale(1.08)}100%{transform:translate3d(-6vw,-2vh,0) scale(0.96)}}',
    '@keyframes hsOrbDrift3{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(-5vw,-5vh,0) scale(1.07)}100%{transform:translate3d(6vw,4vh,0) scale(0.94)}}',
    '.hs-orb{position:absolute;border-radius:50%;pointer-events:none;opacity:0.78;will-change:transform,opacity;transition:opacity 500ms var(--ease-fluid);}',
    '.hs-orb.is-focused{opacity:1;}',
    '.hs-orb.is-dimmed{opacity:0.42;}',
    '.hs-topbar{position:sticky;top:0;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 20px;min-height:56px;flex:0 0 auto;}',
    'html[data-embed="settings"] .hs-topbar{padding-right:56px;}',
    '.hs-title-group{display:flex;align-items:center;gap:10px;min-width:0;}',
    '.hs-logo{width:20px;height:20px;flex:0 0 20px;display:block;}',
    '.hs-title{margin:0;font-size:15.5px;font-weight:600;letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.hs-ver-badge{display:inline-flex;align-items:center;padding:2px 8px;font-size:11.5px;font-weight:500;color:var(--mood-accent);background:var(--mood-accent-soft);border:1px solid color-mix(in srgb,var(--mood-accent) 32%,transparent);}',
    '.hs-topbar-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto;}',
    '.hs-btn{position:relative;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--glass-card-border);background:var(--input-bg);color:var(--text);font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;isolation:isolate;will-change:transform;box-shadow:inset 0 1px 0 rgba(255,255,255,0.12);}',
    '.hs-btn::after{content:"";position:absolute;inset:0;pointer-events:none;z-index:1;background:linear-gradient(110deg,transparent 18%,rgba(255,255,255,0.22) 50%,transparent 82%);transform:translateX(-140%);transition:transform 480ms var(--ease-out);}',
    '.hs-btn>*{position:relative;z-index:2;}',
    '.hs-btn.is-mag-ready{transition:background-color 140ms var(--ease-out),border-color 160ms var(--ease-out),box-shadow 180ms var(--ease-out),color 140ms var(--ease-out),filter 140ms var(--ease-out);}',
    '.hs-btn.is-mag-ready:hover:not(:disabled),.hs-btn.is-mag-ready:active:not(:disabled){transform:none;}',
    '@media (hover:hover) and (pointer:fine){.hs-btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--mood-accent) 48%,transparent);background:rgba(255,255,255,0.08);box-shadow:0 8px 22px rgba(0,0,0,0.44),inset 0 1px 0 rgba(255,255,255,0.24);}.hs-btn:hover:not(:disabled)::after{transform:translateX(140%);}.hs-btn-settings:hover:not(:disabled) svg{transform:rotate(55deg);}}',
    '.hs-btn-settings svg{transition:transform 320ms var(--ease-spring);}',
    '@keyframes hsBtnRipple{from{opacity:0.34;transform:translate(-50%,-50%) scale(0.2)}to{opacity:0;transform:translate(-50%,-50%) scale(2.5)}}',
    '.hs-ripple{position:absolute;width:64px;height:64px;border-radius:9999px;background:radial-gradient(circle,rgba(255,255,255,0.52),transparent 70%);pointer-events:none;z-index:0;animation:hsBtnRipple 440ms var(--ease-out) forwards;}',
    '.hs-btn:disabled{opacity:0.45;cursor:not-allowed;}',
    '.hs-btn-sm{height:26px;padding:0 9px;font-size:12px;gap:4px;}',
    '.hs-btn-settings.is-active{border-color:color-mix(in srgb,var(--mood-accent) 62%,transparent);background:var(--mood-accent-soft);color:var(--text);}',
    '.hs-btn-danger{color:#fca5a5;border-color:rgba(248,113,113,0.32);background:rgba(239,68,68,0.10);}',
    '.hs-btn-danger:hover:not(:disabled){border-color:rgba(248,113,113,0.58);background:rgba(239,68,68,0.18);color:#fecaca;}',
    '.hs-btn-danger.is-armed{border-color:rgba(248,113,113,0.85);background:rgba(239,68,68,0.28);color:#ffffff;}',
    '.hs-workspace{display:flex;justify-content:center;align-items:stretch;gap:0;width:100%;height:calc(100vh - 56px);padding:20px;overflow:hidden;flex:1 1 auto;min-height:0;transition:padding 300ms var(--ease-drawer),gap 300ms var(--ease-drawer);}',
    'body.is-split .hs-workspace{padding:14px 16px;gap:14px;}',
    '.hs-left-col{display:flex;flex-direction:column;gap:14px;flex:0 1 820px;width:100%;max-width:820px;min-width:0;min-height:0;overflow-y:auto;padding-right:2px;padding-bottom:12px;}',
    'body.is-split .hs-left-col{flex:0 0 clamp(290px,34%,390px);max-width:390px;}',
    '@keyframes hsPluginSwap{from{opacity:0;transform:translate3d(14px,0,0) scale(0.985)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}',
    '.hs-right-col{display:flex;flex:0 0 0%;width:0;min-width:0;min-height:0;flex-direction:column;overflow:hidden;border:0 solid var(--glass-card-border);border-radius:12px;background:#0b0f17;box-shadow:var(--glass-card-shadow);opacity:0;pointer-events:none;transform:translate3d(28px,0,0) scale(0.96);transform-origin:right center;will-change:transform,opacity;transition:transform 320ms var(--ease-drawer),opacity 220ms var(--ease-out),flex-basis 320ms var(--ease-drawer);}',
    'body.is-split .hs-right-col{flex:1 1 0%;width:auto;opacity:1;pointer-events:auto;border-width:1px;transform:translate3d(0,0,0) scale(1);}',
    '.hs-split-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;min-height:46px;flex:0 0 auto;}',
    '.hs-split-title-wrap{display:flex;align-items:center;gap:8px;min-width:0;}',
    '.hs-split-title{margin:0;font-size:13.5px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.hs-split-tag{padding:1px 7px;font-size:11px;color:var(--mood-accent);background:var(--mood-accent-soft);border:1px solid color-mix(in srgb,var(--mood-accent) 30%,transparent);}',
    '.hs-split-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto;}',
    '.hs-split-frame-wrap{position:relative;flex:1 1 auto;min-height:0;background:#0b0f17;}',
    '.hs-split-frame-wrap.is-swapping{animation:hsPluginSwap 260ms var(--ease-out) both;}',
    '.hs-split-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;color:var(--muted);background:#0b0f17;pointer-events:none;}',
    '.hs-split-loading.is-hidden{display:none;}',
    '.hs-plugin-frame{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:#0b0f17;color-scheme:dark;}',
    '.hs-card{padding:16px 18px;display:flex;flex-direction:column;gap:14px;}',
    '.hs-card:nth-child(1){animation-delay:0ms;}',
    '.hs-card:nth-child(2){animation-delay:50ms;}',
    '.hs-card:nth-child(3){animation-delay:100ms;}',
    '.hs-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;}',
    '.hs-card-title{margin:0;font-size:13.5px;font-weight:600;color:var(--text);letter-spacing:0.01em;}',
    '.hs-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:2px 0;}',
    '.hs-row-label{font-size:13.5px;font-weight:500;color:var(--text);}',
    '.hs-row-meta{display:flex;align-items:center;gap:10px;min-width:0;flex:1;}',
    '.hs-action-bar{display:flex;flex-wrap:wrap;gap:8px;padding-top:12px;border-top:1px solid var(--glass-card-border);}',
    '.hs-switch{position:relative;display:inline-flex;align-items:center;width:40px;height:22px;flex:0 0 40px;cursor:pointer;}',
    '.hs-switch input{position:absolute;opacity:0;width:0;height:0;pointer-events:none;}',
    '.hs-switch-track{position:relative;display:block;width:40px;height:22px;border-radius:9999px;background:rgba(148,163,184,0.24);border:1px solid rgba(255,255,255,0.12);transition:background-color 160ms var(--ease-out),border-color 160ms var(--ease-out);}',
    '.hs-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:9999px;background:#e6edf3;box-shadow:0 1px 4px rgba(0,0,0,0.45);transition:transform 220ms var(--ease-spring),background-color 160ms var(--ease-out);}',
    '.hs-switch input:checked + .hs-switch-track{background:var(--mood-accent);border-color:color-mix(in srgb,var(--mood-accent) 70%,#ffffff);}',
    '.hs-switch input:checked + .hs-switch-track .hs-switch-thumb{transform:translateX(18px);background:#ffffff;}',
    '.hs-switch input:focus-visible + .hs-switch-track{box-shadow:0 0 0 2px var(--mood-accent-soft);}',
    '.hs-switch input:disabled + .hs-switch-track{opacity:0.48;cursor:not-allowed;}',
    '.hs-panel-list{display:flex;flex-direction:column;gap:2px;}',
    '.hs-panel-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 6px;border-top:1px solid var(--glass-card-border);border-radius:8px;transition:background-color 150ms var(--ease-out),box-shadow 150ms var(--ease-out);}',
    '.hs-panel-row:first-child{border-top:0;}',
    '.hs-panel-row.is-selected{background:var(--mood-accent-soft);box-shadow:inset 2.5px 0 0 var(--mood-accent);border-top-color:transparent;}',
    '.hs-dot{width:9px;height:9px;border-radius:9999px;flex:0 0 9px;box-shadow:0 0 8px currentColor;}',
    '.hs-panel-text{display:flex;align-items:baseline;gap:7px;min-width:0;overflow:hidden;}',
    '.hs-panel-title{font-size:13.5px;font-weight:500;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.hs-panel-id{font-size:11.5px;color:var(--muted);font-family:var(--font-mono);white-space:nowrap;}',
    'body.is-split .hs-panel-id{display:none;}',
    '.hs-panel-right{display:flex;align-items:center;gap:8px;flex:0 0 auto;}',
    '.hs-status-badge{display:inline-flex;align-items:center;padding:2px 8px;font-size:11.5px;font-weight:500;border:1px solid transparent;white-space:nowrap;}',
    '.hs-status-ready{color:#4ade80;background:rgba(63,185,80,0.13);border-color:rgba(63,185,80,0.28);}',
    '.hs-status-warming{color:#fbbf24;background:rgba(245,158,11,0.13);border-color:rgba(245,158,11,0.28);}',
    '.hs-status-error{color:#f87171;background:rgba(248,81,73,0.13);border-color:rgba(248,81,73,0.30);}',
    '.hs-status-off{color:var(--muted);background:rgba(148,163,184,0.10);border-color:rgba(148,163,184,0.20);}',
    '.hs-empty{padding:12px 0;color:var(--muted);font-size:13px;}',
    '.hs-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;}',
    'body.is-split .hs-stats{grid-template-columns:repeat(2,minmax(0,1fr));}',
    '@media (max-width:720px){body.is-split .hs-workspace{flex-direction:column;}body.is-split .hs-left-col{flex:0 0 42%;max-width:none;}.hs-right-col{transform:translate3d(0,20px,0) scale(0.97);transform-origin:center bottom;}}',
    '@media (max-width:640px){.hs-stats{grid-template-columns:repeat(2,minmax(0,1fr));}}',
    '.hs-stat-box{padding:10px 12px;border-radius:9px;background:var(--input-bg);border:1px solid var(--input-border);display:flex;flex-direction:column;gap:2px;min-width:0;}',
    '.hs-stat-key{font-size:11.5px;color:var(--muted);}',
    '.hs-stat-val{font-size:13.5px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.hs-toast{position:fixed;right:18px;bottom:18px;z-index:30;max-width:320px;padding:8px 13px;font-size:12.5px;color:var(--text);pointer-events:none;opacity:0;transform:translateY(6px);transition:opacity 180ms var(--ease-out),transform 180ms var(--ease-out);}',
    '.hs-toast.is-visible{opacity:1;transform:translateY(0);}',
    '.hs-toast.is-error{border-color:rgba(248,113,113,0.48);color:#fecaca;}',
    '@media (prefers-reduced-motion:reduce){.hs-orb,.hs-ripple,.hs-split-frame-wrap.is-swapping{animation:none!important;}.hs-btn::after{display:none!important;}.hs-workspace,.hs-right-col,.hs-btn-settings svg,.hs-switch-track,.hs-switch-thumb,.hs-panel-row,.hs-toast{transition:none!important;}}',
  ].join('');

  const clientScript = `
(function () {
  var params = new URLSearchParams(window.location.search);
  var TOKEN = params.get('token') || '';
  var EMBED = params.get('embed') || '';
  if (EMBED === 'settings') document.documentElement.setAttribute('data-embed', 'settings');
  var MOOD_COLORS = ${JSON.stringify(moodColors)};
  var MOOD_RGB = ${JSON.stringify(MOOD_RGB)};
  var MOOD_MCP_VARS = ${JSON.stringify(moodMcpVars)};
  var SPEC_VERSION = ${JSON.stringify(specVersion)};
  var HOST_INFO = ${JSON.stringify({ name: PLUGIN_ID, version: options.version || PLUGIN_VERSION, title: '原生面板宿主' })};
  var HOST_VERSION = ${JSON.stringify(options.version || PLUGIN_VERSION)};
  var GEAR_SVG = ${JSON.stringify(GEAR_ICON_SVG)};
  var ORB_SLOTS = [
    { top: '-14%', left: '-6%', size: '48vw', dur: '19s', anim: 'hsOrbDrift0' },
    { top: '-10%', right: '-8%', size: '46vw', dur: '24s', anim: 'hsOrbDrift1' },
    { bottom: '-18%', left: '16%', size: '50vw', dur: '28s', anim: 'hsOrbDrift2' },
    { bottom: '-16%', right: '-6%', size: '44vw', dur: '22s', anim: 'hsOrbDrift3' },
    { top: '28%', left: '34%', size: '46vw', dur: '26s', anim: 'hsOrbDrift1' },
    { top: '34%', right: '18%', size: '52vw', dur: '21s', anim: 'hsOrbDrift2' },
  ];
  var state = {
    config: { titlebarReload: true, enabled: {} },
    panels: [],
    selectedPanelId: null,
    bridgeInitialized: false,
    busy: false,
    appArmed: false,
    appArmTimer: null,
    toastTimer: null,
    closeClearTimer: null,
    leftFlipTimer: null,
  };

  var auroraEl = document.getElementById('hs-aurora');
  var leftColEl = document.getElementById('hs-left-col');
  var splitFrameWrapEl = document.getElementById('hs-split-frame-wrap');
  var reloadToggle = document.getElementById('toggle-titlebar-reload');
  var panelListEl = document.getElementById('panel-list');
  var statVersionEl = document.getElementById('stat-version');
  var statCountEl = document.getElementById('stat-count');
  var statSpecEl = document.getElementById('stat-spec');
  var statOriginEl = document.getElementById('stat-origin');
  var btnRescan = document.getElementById('btn-rescan');
  var btnRefresh = document.getElementById('btn-refresh');
  var btnReloadPlugins = document.getElementById('btn-reload-plugins');
  var btnReloadPage = document.getElementById('btn-reload-page');
  var btnReloadApp = document.getElementById('btn-reload-app');
  var splitDotEl = document.getElementById('hs-split-dot');
  var splitTitleEl = document.getElementById('hs-split-title');
  var splitLoadingEl = document.getElementById('hs-split-loading');
  var pluginFrame = document.getElementById('hs-plugin-frame');
  var btnSplitRefresh = document.getElementById('btn-split-refresh');
  var btnSplitClose = document.getElementById('btn-split-close');
  var toastEl = document.getElementById('hs-toast');

  function apiUrl(pathname) {
    return pathname + '?token=' + encodeURIComponent(TOKEN);
  }

  function showToast(msg, isError) {
    if (!msg) return;
    if (state.toastTimer) { clearTimeout(state.toastTimer); state.toastTimer = null; }
    toastEl.textContent = String(msg);
    toastEl.classList.toggle('is-error', Boolean(isError));
    toastEl.classList.add('is-visible');
    state.toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
      state.toastTimer = null;
    }, 2600);
  }

  async function requestJson(pathname, options) {
    var opts = options || {};
    var res = await fetch(apiUrl(pathname), opts);
    var data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      var errMsg = (data && (data.message || data.error)) || ('HTTP ' + res.status);
      throw new Error(errMsg);
    }
    return data || {};
  }

  function statusMeta(panel) {
    if (!panel.enabled) return { text: '已停用', cls: 'hs-status-off' };
    var phase = String(panel.phase || '');
    if (phase === 'ready' || phase === 'connected' || phase === 'active') return { text: '就绪', cls: 'hs-status-ready' };
    if (phase === 'starting' || phase === 'warming' || phase === 'connecting') return { text: '预热中', cls: 'hs-status-warming' };
    if (phase === 'error' || phase === 'failed' || phase === 'crashed') return { text: '异常', cls: 'hs-status-error' };
    return { text: '已启用', cls: 'hs-status-ready' };
  }

  function syncAuroraFocus() {
    if (!auroraEl) return;
    var orbs = auroraEl.querySelectorAll('.hs-orb');
    for (var i = 0; i < orbs.length; i += 1) {
      var pid = orbs[i].getAttribute('data-orb-panel');
      var hasSel = Boolean(state.selectedPanelId);
      orbs[i].classList.toggle('is-focused', hasSel && pid === state.selectedPanelId);
      orbs[i].classList.toggle('is-dimmed', hasSel && pid !== state.selectedPanelId);
    }
  }

  function renderPluginAurora() {
    if (!auroraEl) return;
    while (auroraEl.firstChild) auroraEl.removeChild(auroraEl.firstChild);
    var enabledList = state.panels.filter(function (p) { return Boolean(p.enabled); });
    var source = enabledList.length ? enabledList : (state.panels.length ? state.panels : [
      { id: '_blue', mood: 'blue' },
      { id: '_indigo', mood: 'indigo' },
    ]);
    source.slice(0, ORB_SLOTS.length).forEach(function (panel, idx) {
      var slot = ORB_SLOTS[idx % ORB_SLOTS.length];
      var rgb = MOOD_RGB[panel.mood] || MOOD_RGB.blue;
      var orb = document.createElement('span');
      orb.className = 'hs-orb';
      orb.setAttribute('data-orb-panel', panel.id);
      orb.setAttribute('data-orb-mood', panel.mood || 'blue');
      orb.style.width = slot.size;
      orb.style.height = slot.size;
      orb.style.maxWidth = '540px';
      orb.style.maxHeight = '540px';
      if (slot.top) orb.style.top = slot.top;
      if (slot.bottom) orb.style.bottom = slot.bottom;
      if (slot.left) orb.style.left = slot.left;
      if (slot.right) orb.style.right = slot.right;
      orb.style.background = 'radial-gradient(circle, rgba(' + rgb + ', 0.115) 0%, rgba(' + rgb + ', 0.036) 42%, transparent 70%)';
      orb.style.animation = slot.anim + ' ' + slot.dur + ' cubic-bezier(0.77,0,0.175,1) infinite alternate';
      auroraEl.appendChild(orb);
    });
    syncAuroraFocus();
  }

  function renderStats() {
    var total = state.panels.length;
    var enabledCount = state.panels.filter(function (p) { return Boolean(p.enabled); }).length;
    statVersionEl.textContent = 'v' + HOST_VERSION;
    statCountEl.textContent = enabledCount + ' / ' + total;
    statSpecEl.textContent = SPEC_VERSION;
    statOriginEl.textContent = window.location.host || '127.0.0.1';
  }

  function findPanel(panelId) {
    for (var i = 0; i < state.panels.length; i += 1) {
      if (state.panels[i].id === panelId) return state.panels[i];
    }
    return null;
  }

  function syncSelectionVisuals() {
    var rows = panelListEl.querySelectorAll('.hs-panel-row');
    for (var i = 0; i < rows.length; i += 1) {
      var pid = rows[i].getAttribute('data-panel-id');
      var selected = Boolean(state.selectedPanelId && pid === state.selectedPanelId);
      rows[i].classList.toggle('is-selected', selected);
      var btn = rows[i].querySelector('[data-panel-settings]');
      if (btn) {
        btn.classList.toggle('is-active', selected);
        btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      }
    }
    syncAuroraFocus();
  }

  function isReducedMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function animateLeftFlip(mutateFn) {
    if (!leftColEl || isReducedMotion() || typeof leftColEl.getBoundingClientRect !== 'function') {
      mutateFn();
      return;
    }
    if (state.leftFlipTimer) { clearTimeout(state.leftFlipTimer); state.leftFlipTimer = null; }
    var before = leftColEl.getBoundingClientRect();
    mutateFn();
    var after = leftColEl.getBoundingClientRect();
    var dx = Math.round(before.left - after.left);
    if (!dx) return;
    leftColEl.style.transition = 'none';
    leftColEl.style.transform = 'translate3d(' + dx + 'px,0,0)';
    requestAnimationFrame(function () {
      if (!leftColEl) return;
      leftColEl.style.transition = 'transform 320ms cubic-bezier(0.32,0.72,0,1)';
      leftColEl.style.transform = 'translate3d(0,0,0)';
      state.leftFlipTimer = setTimeout(function () {
        state.leftFlipTimer = null;
        if (!leftColEl) return;
        leftColEl.style.transition = '';
        leftColEl.style.transform = '';
      }, 340);
    });
  }

  function triggerSwapAnim() {
    if (!splitFrameWrapEl || isReducedMotion()) return;
    splitFrameWrapEl.classList.remove('is-swapping');
    void splitFrameWrapEl.offsetWidth;
    splitFrameWrapEl.classList.add('is-swapping');
  }

  function closePluginSettings() {
    if (state.closeClearTimer) { clearTimeout(state.closeClearTimer); state.closeClearTimer = null; }
    state.selectedPanelId = null;
    state.bridgeInitialized = false;
    var wasSplit = document.body.classList.contains('is-split');
    if (wasSplit) {
      animateLeftFlip(function () { document.body.classList.remove('is-split'); });
    }
    document.documentElement.dataset.mood = 'blue';
    splitLoadingEl.classList.add('is-hidden');
    syncSelectionVisuals();
    state.closeClearTimer = setTimeout(function () {
      state.closeClearTimer = null;
      if (!state.selectedPanelId) pluginFrame.src = 'about:blank';
    }, isReducedMotion() ? 0 : 280);
  }

  function openPluginSettings(panel) {
    if (!panel || !panel.enabled) return;
    if (state.closeClearTimer) { clearTimeout(state.closeClearTimer); state.closeClearTimer = null; }
    var mood = MOOD_COLORS[panel.mood] ? panel.mood : 'blue';
    var color = MOOD_COLORS[mood];
    var wasSplit = document.body.classList.contains('is-split');
    state.selectedPanelId = panel.id;
    state.bridgeInitialized = false;
    document.documentElement.dataset.mood = mood;
    if (!wasSplit) {
      animateLeftFlip(function () { document.body.classList.add('is-split'); });
    }
    splitDotEl.style.backgroundColor = color;
    splitDotEl.style.color = color;
    splitTitleEl.textContent = panel.title || panel.id;
    splitLoadingEl.textContent = '正在加载 ' + (panel.title || panel.id) + ' 设置…';
    splitLoadingEl.classList.remove('is-hidden');
    triggerSwapAnim();
    pluginFrame.src = '/panel/' + encodeURIComponent(panel.id) + '?token=' + encodeURIComponent(TOKEN);
    syncSelectionVisuals();
  }

  function postToPlugin(message) {
    try {
      if (!pluginFrame.contentWindow) return;
      pluginFrame.contentWindow.postMessage(message, window.location.origin);
    } catch (_) {}
  }

  async function hydratePluginSnapshot(panelId) {
    try {
      var data = await requestJson('/api/panels/' + encodeURIComponent(panelId) + '/snapshot');
      if (state.selectedPanelId !== panelId || !data || !data.snapshot) return;
      postToPlugin({
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: data.snapshot,
      });
    } catch (_) {}
  }

  async function handlePluginMessage(event) {
    if (event.origin !== window.location.origin) return;
    if (!pluginFrame.contentWindow || event.source !== pluginFrame.contentWindow) return;
    var panelId = state.selectedPanelId;
    if (!panelId) return;
    var msg = event.data;
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return;
    var isReq = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined && msg.id !== null;
    var method = msg.method;
    var reqParams = (msg.params && typeof msg.params === 'object') ? msg.params : {};

    if (!isReq) {
      if (method === 'ui/notifications/initialized') {
        state.bridgeInitialized = true;
        await hydratePluginSnapshot(panelId);
      }
      return;
    }

    var id = msg.id;
    if (method === 'ui/initialize') {
      var panel = findPanel(panelId);
      var mood = (panel && MOOD_MCP_VARS[panel.mood]) ? panel.mood : 'blue';
      state.bridgeInitialized = true;
      postToPlugin({
        jsonrpc: '2.0',
        id: id,
        result: {
          protocolVersion: (typeof reqParams.protocolVersion === 'string' && reqParams.protocolVersion) || '2026-01-26',
          hostInfo: HOST_INFO,
          hostCapabilities: { openLinks: {}, serverTools: { listChanged: false }, serverResources: { listChanged: false } },
          hostContext: {
            theme: 'dark',
            mood: mood,
            styleSpec: SPEC_VERSION,
            panelId: panelId,
            platform: 'desktop',
            displayMode: 'inline',
            availableDisplayModes: ['inline'],
            styles: { variables: MOOD_MCP_VARS[mood] || MOOD_MCP_VARS.blue },
          },
        },
      });
      return;
    }
    if (method === 'ping') {
      postToPlugin({ jsonrpc: '2.0', id: id, result: {} });
      return;
    }
    if (method === 'ui/open-link') {
      var url = String(reqParams.url || '');
      if (!/^https?:\\/\\//i.test(url)) {
        postToPlugin({ jsonrpc: '2.0', id: id, error: { code: -32602, message: 'Only http(s) links are permitted' } });
        return;
      }
      try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (_) {}
      postToPlugin({ jsonrpc: '2.0', id: id, result: {} });
      return;
    }
    if (method === 'ui/request-display-mode') {
      postToPlugin({ jsonrpc: '2.0', id: id, result: { mode: 'inline' } });
      return;
    }
    if (method === 'ui/set-view-state' || method === 'ui/resource-teardown') {
      postToPlugin({ jsonrpc: '2.0', id: id, result: {} });
      return;
    }
    if (method === 'tools/call' || method === 'tools/list' || method === 'resources/read') {
      try {
        var bridgeRes = await requestJson('/api/bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ panelId: panelId, method: method, params: reqParams }),
        });
        postToPlugin({ jsonrpc: '2.0', id: id, result: bridgeRes.result });
      } catch (err) {
        var errText = String(err && err.message || err);
        if (method === 'tools/call') {
          postToPlugin({ jsonrpc: '2.0', id: id, result: { isError: true, content: [{ type: 'text', text: errText }] } });
        } else {
          postToPlugin({ jsonrpc: '2.0', id: id, error: { code: -32603, message: errText } });
        }
      }
      return;
    }
    postToPlugin({ jsonrpc: '2.0', id: id, error: { code: -32601, message: 'Method not found: ' + method } });
  }

  function renderPanels() {
    while (panelListEl.firstChild) panelListEl.removeChild(panelListEl.firstChild);
    if (!state.panels.length) {
      var empty = document.createElement('div');
      empty.className = 'hs-empty';
      empty.textContent = '暂未发现外部插件';
      panelListEl.appendChild(empty);
      renderStats();
      renderPluginAurora();
      return;
    }
    state.panels.forEach(function (panel) {
      var row = document.createElement('div');
      row.className = 'hs-panel-row';
      row.setAttribute('data-panel-id', panel.id);

      var left = document.createElement('div');
      left.className = 'hs-row-meta';
      var dot = document.createElement('span');
      dot.className = 'hs-dot';
      var color = MOOD_COLORS[panel.mood] || MOOD_COLORS.blue;
      dot.style.backgroundColor = color;
      dot.style.color = color;
      if (!panel.enabled) dot.style.opacity = '0.35';

      var textWrap = document.createElement('div');
      textWrap.className = 'hs-panel-text';
      var title = document.createElement('span');
      title.className = 'hs-panel-title';
      title.textContent = panel.title || panel.id;
      var pid = document.createElement('span');
      pid.className = 'hs-panel-id';
      pid.textContent = panel.id;
      textWrap.appendChild(title);
      textWrap.appendChild(pid);
      left.appendChild(dot);
      left.appendChild(textWrap);

      var right = document.createElement('div');
      right.className = 'hs-panel-right';
      var meta = statusMeta(panel);
      var badge = document.createElement('span');
      badge.className = 'dsnp-badge hs-status-badge ' + meta.cls;
      badge.textContent = meta.text;

      var settingsBtn = document.createElement('button');
      settingsBtn.type = 'button';
      settingsBtn.className = 'dsnp-btn hs-btn hs-btn-sm hs-btn-settings';
      settingsBtn.setAttribute('data-panel-settings', panel.id);
      settingsBtn.setAttribute('aria-label', '打开 ' + (panel.title || panel.id) + ' 设置');
      settingsBtn.setAttribute('aria-pressed', state.selectedPanelId === panel.id ? 'true' : 'false');
      settingsBtn.disabled = !panel.enabled;
      settingsBtn.innerHTML = GEAR_SVG + '<span>设置</span>';
      settingsBtn.addEventListener('click', function () { openPluginSettings(panel); });

      var sw = document.createElement('label');
      sw.className = 'hs-switch';
      sw.title = (panel.title || panel.id) + ' 开关';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(panel.enabled);
      cb.setAttribute('data-panel-toggle', panel.id);
      cb.setAttribute('aria-label', '启用 ' + (panel.title || panel.id));
      cb.addEventListener('change', function () {
        updatePanelEnabled(panel.id, cb.checked, cb);
      });
      var track = document.createElement('span');
      track.className = 'hs-switch-track';
      var thumb = document.createElement('span');
      thumb.className = 'hs-switch-thumb';
      track.appendChild(thumb);
      sw.appendChild(cb);
      sw.appendChild(track);

      right.appendChild(badge);
      right.appendChild(settingsBtn);
      right.appendChild(sw);
      row.appendChild(left);
      row.appendChild(right);
      panelListEl.appendChild(row);
    });
    syncSelectionVisuals();
    renderStats();
    renderPluginAurora();
    refreshMagneticButtons();
  }

  async function loadAll(showFeedback) {
    try {
      var results = await Promise.all([
        requestJson('/api/config'),
        requestJson('/api/panels'),
      ]);
      state.config = (results[0] && results[0].config) || { titlebarReload: true, enabled: {} };
      state.panels = (results[1] && Array.isArray(results[1].panels)) ? results[1].panels : [];
      reloadToggle.checked = state.config.titlebarReload !== false;
      if (state.selectedPanelId) {
        var activePanel = findPanel(state.selectedPanelId);
        if (!activePanel || !activePanel.enabled) closePluginSettings();
      }
      renderPanels();
      if (showFeedback) showToast('已刷新宿主状态', false);
    } catch (err) {
      showToast('读取失败：' + (err && err.message || err), true);
    }
  }

  async function updatePanelEnabled(panelId, enabled, checkbox) {
    checkbox.disabled = true;
    try {
      var patch = { enabled: {} };
      patch.enabled[panelId] = Boolean(enabled);
      var res = await requestJson('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      state.config = res.config || state.config;
      if (!enabled && state.selectedPanelId === panelId) closePluginSettings();
      await loadAll(false);
      showToast((enabled ? '已启用 ' : '已停用 ') + panelId, false);
    } catch (err) {
      checkbox.checked = !enabled;
      showToast('保存失败：' + (err && err.message || err), true);
    } finally {
      checkbox.disabled = false;
    }
  }

  async function triggerReload(mode) {
    if (state.busy) return;
    state.busy = true;
    btnReloadPlugins.disabled = true;
    btnReloadPage.disabled = true;
    btnReloadApp.disabled = true;
    try {
      var res = await requestJson('/api/reload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: mode }),
      });
      showToast((res && res.message) || '操作已执行', false);
    } catch (err) {
      showToast('执行失败：' + (err && err.message || err), true);
    } finally {
      setTimeout(function () {
        state.busy = false;
        btnReloadPlugins.disabled = false;
        btnReloadPage.disabled = false;
        btnReloadApp.disabled = false;
      }, 600);
    }
  }

  // TCB MagneticButton 阻尼弹簧物理引擎（stiffness: 260, damping: 20, mass: 0.5，静置自动休眠）
  var SPRING_STIFFNESS = 260;
  var SPRING_DAMPING = 20;
  var SPRING_MASS = 0.5;
  var magEntries = typeof WeakMap === 'function' ? new WeakMap() : null;
  var magList = [];
  var magRaf = 0;
  var magLastTs = 0;
  var magEnabled = (function () {
    if (typeof window.matchMedia !== 'function') return false;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    return true;
  })();

  function getMagEntry(btn) {
    if (!magEntries) return null;
    var existing = magEntries.get(btn);
    if (existing) return existing;
    var compact = btn.classList && btn.classList.contains('hs-btn-sm');
    var entry = {
      el: btn,
      x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0,
      s: 1, vs: 0, ts: 1,
      pad: compact ? 10 : 14,
      factor: compact ? 0.24 : 0.28,
      max: compact ? 5 : 8,
      engaged: false,
      hovered: false,
      pressed: false,
    };
    magEntries.set(btn, entry);
    magList.push(entry);
    btn.classList.add('is-mag-ready');
    return entry;
  }

  function refreshMagneticButtons() {
    if (!magEnabled) return;
    magList = magList.filter(function (entry) { return entry.el && entry.el.isConnected; });
    var btns = document.querySelectorAll('.hs-btn');
    for (var i = 0; i < btns.length; i += 1) {
      getMagEntry(btns[i]);
    }
  }

  function ensureMagLoop() {
    if (!magEnabled || magRaf) return;
    magLastTs = performance.now ? performance.now() : Date.now();
    magRaf = requestAnimationFrame(stepMagSprings);
  }

  function stepSpring(val, vel, target, dt) {
    var force = (target - val) * SPRING_STIFFNESS - vel * SPRING_DAMPING;
    var nextVel = vel + (force / SPRING_MASS) * dt;
    var nextVal = val + nextVel * dt;
    return [nextVal, nextVel];
  }

  function stepMagSprings(ts) {
    magRaf = 0;
    var dt = Math.min(0.032, Math.max(0.004, ((ts - magLastTs) || 16) / 1000));
    magLastTs = ts;
    var active = false;
    for (var i = 0; i < magList.length; i += 1) {
      var e = magList[i];
      if (!e.el || !e.el.isConnected) continue;
      if (e.el.disabled) { e.tx = 0; e.ty = 0; e.ts = 1; e.hovered = false; e.pressed = false; }
      var nx = stepSpring(e.x, e.vx, e.tx, dt);
      var ny = stepSpring(e.y, e.vy, e.ty, dt);
      var ns = stepSpring(e.s, e.vs, e.ts, dt);
      e.x = nx[0]; e.vx = nx[1];
      e.y = ny[0]; e.vy = ny[1];
      e.s = ns[0]; e.vs = ns[1];
      var moving =
        Math.abs(e.tx - e.x) > 0.03 || Math.abs(e.vx) > 0.05 ||
        Math.abs(e.ty - e.y) > 0.03 || Math.abs(e.vy) > 0.05 ||
        Math.abs(e.ts - e.s) > 0.002 || Math.abs(e.vs) > 0.01;
      if (moving) {
        active = true;
        e.el.style.transform = 'translate3d(' + e.x.toFixed(2) + 'px,' + e.y.toFixed(2) + 'px,0) scale(' + e.s.toFixed(4) + ')';
      } else {
        e.x = e.tx; e.vx = 0; e.y = e.ty; e.vy = 0; e.s = e.ts; e.vs = 0;
        if (e.tx === 0 && e.ty === 0 && e.ts === 1) {
          e.el.style.transform = '';
        } else {
          e.el.style.transform = 'translate3d(' + e.x.toFixed(2) + 'px,' + e.y.toFixed(2) + 'px,0) scale(' + e.s.toFixed(4) + ')';
        }
      }
    }
    if (active) magRaf = requestAnimationFrame(stepMagSprings);
  }

  function spawnRipple(btn, ev) {
    if (!magEnabled || !btn || btn.disabled) return;
    var r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
    if (!r || r.width <= 0 || r.height <= 0) return;
    var dot = document.createElement('span');
    dot.className = 'hs-ripple';
    dot.style.left = (ev.clientX - r.left) + 'px';
    dot.style.top = (ev.clientY - r.top) + 'px';
    btn.appendChild(dot);
    var cleaned = false;
    var cleanup = function () { if (!cleaned) { cleaned = true; if (dot.parentNode) dot.parentNode.removeChild(dot); } };
    dot.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, 520);
  }

  function bindMagneticListeners() {
    if (!magEnabled) return;
    window.addEventListener('pointermove', function (ev) {
      if (ev.pointerType && ev.pointerType !== 'mouse' && ev.pointerType !== 'pen') return;
      var woke = false;
      for (var i = 0; i < magList.length; i += 1) {
        var e = magList[i];
        if (!e.el || !e.el.isConnected || e.el.disabled) continue;
        var rect = e.el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        var inside =
          ev.clientX >= rect.left - e.pad &&
          ev.clientX <= rect.right + e.pad &&
          ev.clientY >= rect.top - e.pad &&
          ev.clientY <= rect.bottom + e.pad;
        var overSelf =
          ev.clientX >= rect.left &&
          ev.clientX <= rect.right &&
          ev.clientY >= rect.top &&
          ev.clientY <= rect.bottom;
        if (inside) {
          e.engaged = true;
          e.hovered = overSelf;
          var cx = rect.left + rect.width / 2;
          var cy = rect.top + rect.height / 2;
          var dx = (ev.clientX - cx) * e.factor;
          var dy = (ev.clientY - cy) * e.factor;
          e.tx = Math.max(-e.max, Math.min(e.max, dx));
          e.ty = Math.max(-e.max, Math.min(e.max, dy));
          e.ts = e.pressed ? 0.93 : (overSelf ? 1.03 : 1.015);
          woke = true;
        } else if (e.engaged) {
          e.engaged = false;
          e.hovered = false;
          e.pressed = false;
          e.tx = 0; e.ty = 0; e.ts = 1;
          woke = true;
        }
      }
      if (woke) ensureMagLoop();
    }, { passive: true });

    document.addEventListener('pointerdown', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('.hs-btn') : null;
      if (!target || target.disabled) return;
      var entry = getMagEntry(target);
      if (entry) { entry.pressed = true; entry.ts = 0.93; ensureMagLoop(); }
      spawnRipple(target, ev);
    }, { passive: true });

    var releaseAll = function () {
      var woke = false;
      for (var i = 0; i < magList.length; i += 1) {
        var e = magList[i];
        if (e.pressed) {
          e.pressed = false;
          e.ts = e.hovered ? 1.03 : 1;
          woke = true;
        }
      }
      if (woke) ensureMagLoop();
    };
    window.addEventListener('pointerup', releaseAll, { passive: true });
    window.addEventListener('pointercancel', releaseAll, { passive: true });
    document.addEventListener('pointerleave', function () {
      var woke = false;
      for (var i = 0; i < magList.length; i += 1) {
        var e = magList[i];
        if (e.engaged || e.pressed || e.hovered) {
          e.engaged = false; e.pressed = false; e.hovered = false;
          e.tx = 0; e.ty = 0; e.ts = 1;
          woke = true;
        }
      }
      if (woke) ensureMagLoop();
    }, { passive: true });
  }

  pluginFrame.addEventListener('load', function () {
    if (state.selectedPanelId) {
      splitLoadingEl.classList.add('is-hidden');
      triggerSwapAnim();
    }
  });
  window.addEventListener('message', handlePluginMessage);

  btnSplitClose.addEventListener('click', function () { closePluginSettings(); });
  btnSplitRefresh.addEventListener('click', function () {
    var panel = state.selectedPanelId ? findPanel(state.selectedPanelId) : null;
    if (!panel) return;
    state.bridgeInitialized = false;
    splitLoadingEl.textContent = '正在刷新 ' + (panel.title || panel.id) + ' …';
    splitLoadingEl.classList.remove('is-hidden');
    pluginFrame.src = '/panel/' + encodeURIComponent(panel.id) + '?token=' + encodeURIComponent(TOKEN) + '&_r=' + Date.now();
  });

  reloadToggle.addEventListener('change', async function () {
    var nextVal = Boolean(reloadToggle.checked);
    reloadToggle.disabled = true;
    try {
      var res = await requestJson('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titlebarReload: nextVal }),
      });
      state.config = res.config || state.config;
      reloadToggle.checked = state.config.titlebarReload !== false;
      showToast(nextVal ? '已显示右上角热重载按钮' : '已隐藏右上角热重载按钮', false);
    } catch (err) {
      reloadToggle.checked = !nextVal;
      showToast('保存失败：' + (err && err.message || err), true);
    } finally {
      reloadToggle.disabled = false;
    }
  });

  btnRescan.addEventListener('click', async function () {
    btnRescan.disabled = true;
    try {
      var res = await requestJson('/api/registry/rescan', { method: 'POST' });
      if (Array.isArray(res.panels)) state.panels = res.panels;
      if (state.selectedPanelId) {
        var cur = findPanel(state.selectedPanelId);
        if (!cur || !cur.enabled) closePluginSettings();
      }
      renderPanels();
      showToast('插件目录重扫完成', false);
    } catch (err) {
      showToast('重扫失败：' + (err && err.message || err), true);
    } finally {
      btnRescan.disabled = false;
    }
  });

  btnRefresh.addEventListener('click', function () { loadAll(true); });
  btnReloadPlugins.addEventListener('click', function () { triggerReload('plugins'); });
  btnReloadPage.addEventListener('click', function () { triggerReload('page'); });
  function setBtnLabel(btn, text) {
    var span = btn && btn.firstElementChild;
    if (span && span.tagName === 'SPAN') span.textContent = text;
    else if (btn) btn.textContent = text;
  }
  btnReloadApp.addEventListener('click', function () {
    if (!state.appArmed) {
      state.appArmed = true;
      btnReloadApp.classList.add('is-armed');
      setBtnLabel(btnReloadApp, '再次点击确认重启');
      if (state.appArmTimer) clearTimeout(state.appArmTimer);
      state.appArmTimer = setTimeout(function () {
        state.appArmed = false;
        btnReloadApp.classList.remove('is-armed');
        setBtnLabel(btnReloadApp, '重启 Antigravity');
        state.appArmTimer = null;
      }, 3500);
      return;
    }
    if (state.appArmTimer) { clearTimeout(state.appArmTimer); state.appArmTimer = null; }
    state.appArmed = false;
    btnReloadApp.classList.remove('is-armed');
    setBtnLabel(btnReloadApp, '重启 Antigravity');
    triggerReload('app');
  });

  renderStats();
  renderPluginAurora();
  refreshMagneticButtons();
  bindMagneticListeners();
  loadAll(false);
})();
`;

  return [
    '<!doctype html>',
    '<html lang="zh-CN" data-theme="dark" data-mood="' + resolvePanelMood(HOST_SETTINGS_PANEL_ID, 'blue') + '">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>原生面板设置</title>',
    '<style>' + baseCss + pageCss + '</style>',
    '</head>',
    '<body>',
    '<div id="hs-aurora" class="hs-aurora" aria-hidden="true"></div>',
    '<header class="dsnp-topbar hs-topbar">',
    '  <div class="hs-title-group">',
    '    <img class="hs-logo" src="' + HOST_SETTINGS_ICON_DATA_URI + '" alt="" aria-hidden="true">',
    '    <h1 class="hs-title">原生面板设置</h1>',
    '    <span class="dsnp-badge hs-ver-badge">v' + version + '</span>',
    '  </div>',
    '  <div class="hs-topbar-actions">',
    '    <button type="button" id="btn-rescan" class="dsnp-btn hs-btn"><span>重扫插件</span></button>',
    '    <button type="button" id="btn-refresh" class="dsnp-btn hs-btn"><span>刷新</span></button>',
    '  </div>',
    '</header>',
    '<main class="hs-workspace">',
    '  <div id="hs-left-col" class="hs-left-col">',
    '    <section class="dsnp-card hs-card" aria-label="标题栏与重载">',
    '      <div class="hs-card-head"><h2 class="hs-card-title">标题栏与重载</h2></div>',
    '      <div class="hs-row">',
    '        <label class="hs-row-label" for="toggle-titlebar-reload">右上角热重载按钮</label>',
    '        <label class="hs-switch">',
    '          <input type="checkbox" id="toggle-titlebar-reload" checked>',
    '          <span class="hs-switch-track"><span class="hs-switch-thumb"></span></span>',
    '        </label>',
    '      </div>',
    '      <div class="hs-action-bar">',
    '        <button type="button" id="btn-reload-plugins" class="dsnp-btn dsnp-btn-primary hs-btn"><span>热重载插件侧车与面板</span></button>',
    '        <button type="button" id="btn-reload-page" class="dsnp-btn hs-btn"><span>刷新当前界面</span></button>',
    '        <button type="button" id="btn-reload-app" class="dsnp-btn hs-btn hs-btn-danger"><span>重启 Antigravity</span></button>',
    '      </div>',
    '    </section>',
    '    <section class="dsnp-card hs-card" aria-label="插件管理">',
    '      <div class="hs-card-head"><h2 class="hs-card-title">插件管理</h2></div>',
    '      <div id="panel-list" class="hs-panel-list"></div>',
    '    </section>',
    '    <section class="dsnp-card hs-card" aria-label="宿主状态">',
    '      <div class="hs-card-head"><h2 class="hs-card-title">宿主状态</h2></div>',
    '      <div class="hs-stats">',
    '        <div class="hs-stat-box"><span class="hs-stat-key">版本</span><span class="hs-stat-val mono" id="stat-version">v' + version + '</span></div>',
    '        <div class="hs-stat-box"><span class="hs-stat-key">已启用插件</span><span class="hs-stat-val mono" id="stat-count">0 / 0</span></div>',
    '        <div class="hs-stat-box"><span class="hs-stat-key">样式规范</span><span class="hs-stat-val mono" id="stat-spec">' + specVersion + '</span></div>',
    '        <div class="hs-stat-box"><span class="hs-stat-key">回环地址</span><span class="hs-stat-val mono" id="stat-origin">127.0.0.1</span></div>',
    '      </div>',
    '    </section>',
    '  </div>',
    '  <aside class="hs-right-col" aria-label="插件设置分屏">',
    '    <div class="dsnp-topbar hs-split-head">',
    '      <div class="hs-split-title-wrap">',
    '        <span class="hs-dot" id="hs-split-dot"></span>',
    '        <h2 class="hs-split-title" id="hs-split-title">插件设置</h2>',
    '        <span class="dsnp-badge hs-split-tag">设置</span>',
    '      </div>',
    '      <div class="hs-split-actions">',
    '        <button type="button" id="btn-split-refresh" class="dsnp-btn hs-btn hs-btn-sm"><span>刷新</span></button>',
    '        <button type="button" id="btn-split-close" class="dsnp-btn hs-btn hs-btn-sm"><span>关闭分屏</span></button>',
    '      </div>',
    '    </div>',
    '    <div id="hs-split-frame-wrap" class="hs-split-frame-wrap">',
    '      <div id="hs-split-loading" class="hs-split-loading is-hidden">正在加载…</div>',
    '      <iframe id="hs-plugin-frame" class="hs-plugin-frame" title="插件设置" allow="clipboard-read; clipboard-write"></iframe>',
    '    </div>',
    '  </aside>',
    '</main>',
    '<div id="hs-toast" class="dsnp-popover hs-toast" role="status" aria-live="polite"></div>',
    '<script>' + clientScript + '</script>',
    '</body>',
    '</html>',
  ].join('\n');
}
