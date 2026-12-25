import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.resolve(MODULE_DIR, '..', 'assets', 'fonts');

export const PANEL_STYLE_SPEC_VERSION = 'tcb-style-s1/1';
export const SUPPORTED_PANEL_MOODS = Object.freeze(['blue', 'indigo', 'emerald', 'rose', 'amber', 'slate']);
export const DEFAULT_PANEL_MOODS = Object.freeze({
  pilot: 'indigo',
  memory: 'emerald',
  whale: 'blue',
  workbuddy: 'amber',
});

export const FONT_FAMILY_SANS = '"Google Sans Flex", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif';
export const FONT_FAMILY_MONO = '"Google Sans Flex", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const LATIN_RANGE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT_RANGE = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF';

export const MOOD_PALETTES = Object.freeze({
  blue: Object.freeze({
    accentDark: '#60a5fa',
    accentLight: '#2563eb',
    btnBgDark: 'linear-gradient(180deg, #3b82f6, #2563eb)',
    btnBgLight: 'linear-gradient(180deg, #3b82f6, #2563eb)',
    softDark: 'rgba(96, 165, 250, 0.16)',
    softLight: 'rgba(37, 99, 235, 0.12)',
    glowDark: '0 6px 20px rgba(59, 130, 246, 0.32)',
    glowLight: '0 6px 18px rgba(37, 99, 235, 0.24)',
    orb1: 'rgba(59, 130, 246, 0.20)',
    orb2: 'rgba(56, 189, 248, 0.14)',
  }),
  indigo: Object.freeze({
    accentDark: '#4a82ff',
    accentLight: '#023591',
    btnBgDark: 'linear-gradient(180deg, #0345bd, #023591)',
    btnBgLight: 'linear-gradient(180deg, #0345bd, #023591)',
    softDark: 'rgba(74, 130, 255, 0.16)',
    softLight: 'rgba(2, 53, 145, 0.11)',
    glowDark: '0 6px 20px rgba(74, 130, 255, 0.34)',
    glowLight: '0 6px 18px rgba(2, 53, 145, 0.22)',
    orb1: 'rgba(74, 130, 255, 0.20)',
    orb2: 'rgba(99, 102, 241, 0.15)',
  }),
  emerald: Object.freeze({
    accentDark: '#57B87A',
    accentLight: '#1f7340',
    btnBgDark: 'linear-gradient(180deg, #57B87A, #349158)',
    btnBgLight: 'linear-gradient(180deg, #349158, #1f7340)',
    softDark: 'rgba(87, 184, 122, 0.16)',
    softLight: 'rgba(31, 115, 64, 0.12)',
    glowDark: '0 6px 20px rgba(87, 184, 122, 0.30)',
    glowLight: '0 6px 18px rgba(31, 115, 64, 0.20)',
    orb1: 'rgba(87, 184, 122, 0.19)',
    orb2: 'rgba(45, 212, 191, 0.13)',
  }),
  rose: Object.freeze({
    accentDark: '#ff859d',
    accentLight: '#be123c',
    btnBgDark: 'linear-gradient(180deg, #e11d48, #be123c)',
    btnBgLight: 'linear-gradient(180deg, #e11d48, #be123c)',
    softDark: 'rgba(255, 133, 157, 0.16)',
    softLight: 'rgba(190, 18, 60, 0.11)',
    glowDark: '0 6px 20px rgba(225, 29, 72, 0.32)',
    glowLight: '0 6px 18px rgba(190, 18, 60, 0.22)',
    orb1: 'rgba(244, 63, 94, 0.18)',
    orb2: 'rgba(251, 113, 133, 0.13)',
  }),
  amber: Object.freeze({
    accentDark: '#fb923c',
    accentLight: '#b84705',
    btnBgDark: 'linear-gradient(180deg, #f97316, #ea580c)',
    btnBgLight: 'linear-gradient(180deg, #f97316, #ea580c)',
    softDark: 'rgba(251, 146, 60, 0.16)',
    softLight: 'rgba(184, 71, 5, 0.11)',
    glowDark: '0 6px 20px rgba(249, 115, 22, 0.32)',
    glowLight: '0 6px 18px rgba(184, 71, 5, 0.22)',
    orb1: 'rgba(249, 115, 22, 0.19)',
    orb2: 'rgba(251, 191, 36, 0.13)',
  }),
  slate: Object.freeze({
    accentDark: '#cbd5e1',
    accentLight: '#475569',
    btnBgDark: 'linear-gradient(180deg, #475569, #334155)',
    btnBgLight: 'linear-gradient(180deg, #475569, #334155)',
    softDark: 'rgba(203, 213, 225, 0.14)',
    softLight: 'rgba(71, 85, 105, 0.11)',
    glowDark: '0 6px 18px rgba(148, 163, 184, 0.20)',
    glowLight: '0 6px 16px rgba(71, 85, 105, 0.18)',
    orb1: 'rgba(148, 163, 184, 0.16)',
    orb2: 'rgba(100, 116, 139, 0.12)',
  }),
});

let cachedFontFaceCss = null;

export function buildFontFaceCss() {
  if (cachedFontFaceCss !== null) return cachedFontFaceCss;
  const files = [
    { file: 'google-sans-flex-latin-ext-wght-normal.woff2', range: LATIN_EXT_RANGE },
    { file: 'google-sans-flex-latin-wght-normal.woff2', range: LATIN_RANGE },
  ];
  const rules = [];
  for (const item of files) {
    const fullPath = path.join(FONTS_DIR, item.file);
    let dataUri = '';
    try {
      const buf = fs.readFileSync(fullPath);
      if (buf && buf.length > 0) {
        dataUri = 'data:font/woff2;base64,' + buf.toString('base64');
      }
    } catch {
      continue;
    }
    if (!dataUri) continue;
    rules.push(
      `@font-face{font-family:"Google Sans Flex";font-style:normal;font-display:swap;font-weight:1 1000;src:url("${dataUri}") format("woff2-variations");unicode-range:${item.range};}`,
    );
  }
  cachedFontFaceCss = rules.join('');
  return cachedFontFaceCss;
}

export function resolvePanelMood(panelId, explicitMood) {
  if (typeof explicitMood === 'string') {
    const normalized = explicitMood.trim().toLowerCase();
    if (SUPPORTED_PANEL_MOODS.includes(normalized)) return normalized;
  }
  if (typeof panelId === 'string') {
    const byId = DEFAULT_PANEL_MOODS[panelId.trim().toLowerCase()];
    if (byId) return byId;
  }
  return 'blue';
}

function moodVariablesFor(theme, mood) {
  const palette = MOOD_PALETTES[resolvePanelMood(null, mood)];
  const light = theme === 'light';
  return {
    '--mood-accent': light ? palette.accentLight : palette.accentDark,
    '--mood-accent-soft': light ? palette.softLight : palette.softDark,
    '--mood-btn-bg': light ? palette.btnBgLight : palette.btnBgDark,
    '--mood-glow': light ? palette.glowLight : palette.glowDark,
    '--mood-orb-1': palette.orb1,
    '--mood-orb-2': palette.orb2,
  };
}

export function buildMcpThemeVariables(theme = 'dark', mood = 'blue') {
  const isLight = theme === 'light';
  const moodVars = moodVariablesFor(isLight ? 'light' : 'dark', mood);
  const accent = moodVars['--mood-accent'];
  const bg = isLight ? '#f1f5fb' : '#0b0f17';
  const bgSecondary = isLight ? '#e8eef8' : '#111622';
  const bgTertiary = isLight ? '#ffffff' : '#161d29';
  const text = isLight ? '#161c26' : '#e6edf3';
  const muted = isLight ? '#61728a' : '#8b95a5';
  const tertiaryText = isLight ? '#738297' : '#738096';
  const cardBorder = isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)';
  const railBorder = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.10)';
  const ok = isLight ? '#1f7340' : '#3fb950';
  const warn = isLight ? '#b84705' : '#f59e0b';
  const danger = isLight ? '#be123c' : '#f85149';

  // Only emit official @modelcontextprotocol/ext-apps style variable keys so strict Zod checks pass.
  return {
    '--color-background-primary': bg,
    '--color-background-secondary': bgSecondary,
    '--color-background-tertiary': bgTertiary,
    '--color-background-inverse': isLight ? '#0b0f17' : '#e6edf3',
    '--color-background-ghost': 'transparent',
    '--color-text-primary': text,
    '--color-text-secondary': muted,
    '--color-text-tertiary': tertiaryText,
    '--color-text-inverse': bg,
    '--color-text-ghost': tertiaryText,
    '--color-text-danger': danger,
    '--color-text-success': ok,
    '--color-text-warning': warn,
    '--color-text-info': accent,
    '--color-border-primary': cardBorder,
    '--color-border-secondary': railBorder,
    '--color-border-tertiary': isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.06)',
    '--color-ring-primary': accent,
    '--font-sans': FONT_FAMILY_SANS,
    '--font-mono': FONT_FAMILY_MONO,
    '--border-radius-sm': '6px',
    '--border-radius-md': '8px',
    '--border-radius-lg': '12px',
    '--border-radius-xl': '16px',
    '--border-radius-full': '9999px',
    '--shadow-hairline': isLight ? '0 1px 0 rgba(15, 23, 42, 0.06)' : '0 1px 0 rgba(255, 255, 255, 0.08)',
    '--shadow-sm': isLight ? '0 2px 8px rgba(15, 23, 42, 0.06)' : '0 4px 12px rgba(0, 0, 0, 0.32)',
    '--shadow-md': isLight ? '0 6px 20px rgba(15, 23, 42, 0.08)' : '0 8px 24px rgba(0, 0, 0, 0.42)',
    '--shadow-lg': isLight ? '0 16px 40px rgba(15, 23, 42, 0.16)' : '0 18px 48px rgba(0, 0, 0, 0.65)',
  };
}

export function buildTcbThemeVariables(theme = 'dark', mood = 'blue') {
  const isLight = theme === 'light';
  const moodVars = moodVariablesFor(isLight ? 'light' : 'dark', mood);
  const accent = moodVars['--mood-accent'];
  const bg = isLight ? '#f1f5fb' : '#0b0f17';
  const bgSecondary = isLight ? '#e8eef8' : '#111622';
  const text = isLight ? '#161c26' : '#e6edf3';
  const muted = isLight ? '#61728a' : '#8b95a5';
  const rim = isLight ? 'rgba(255, 255, 255, 0.84)' : 'rgba(255, 255, 255, 0.14)';
  const rail = isLight ? 'rgba(255, 255, 255, 0.74)' : 'rgba(17, 24, 39, 0.72)';
  const railBorder = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.10)';
  const railShadow = isLight
    ? '0 12px 32px rgba(15, 23, 42, 0.10), inset 0 1px 0 ' + rim
    : '0 12px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 ' + rim;
  const card = isLight
    ? 'linear-gradient(180deg, rgba(255, 255, 255, 0.94), rgba(246, 249, 255, 0.88))'
    : 'linear-gradient(180deg, rgba(22, 29, 41, 0.90), rgba(14, 19, 28, 0.93))';
  const cardBorder = isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)';
  const cardShadow = isLight
    ? '0 6px 20px rgba(15, 23, 42, 0.07), inset 0 1px 0 ' + rim
    : '0 6px 24px rgba(0, 0, 0, 0.38), inset 0 1px 0 ' + rim;
  const popover = isLight ? 'rgba(255, 255, 255, 0.86)' : 'rgba(20, 26, 36, 0.84)';
  const popoverBorder = isLight ? 'rgba(15, 23, 42, 0.11)' : 'rgba(255, 255, 255, 0.12)';
  const popoverShadow = isLight
    ? '0 16px 40px rgba(15, 23, 42, 0.16), inset 0 1px 0 ' + rim
    : '0 18px 48px rgba(0, 0, 0, 0.65), inset 0 1px 0 ' + rim;
  const inputBg = isLight ? 'rgba(255, 255, 255, 0.86)' : 'rgba(12, 16, 24, 0.74)';
  const inputBorder = isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.10)';
  const ok = isLight ? '#1f7340' : '#3fb950';
  const warn = isLight ? '#b84705' : '#f59e0b';
  const danger = isLight ? '#be123c' : '#f85149';

  return {
    // TCB_Style_S1 core tokens
    '--ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)',
    '--ease-fluid': 'cubic-bezier(0.22, 1, 0.36, 1)',
    '--ease-drawer': 'cubic-bezier(0.32, 0.72, 0, 1)',
    '--ease-spring': 'cubic-bezier(0.34, 1.56, 0.64, 1)',
    '--x-bg': bg,
    '--text': text,
    '--muted': muted,
    '--mood-rim': rim,
    '--glass-rail': rail,
    '--glass-rail-border': railBorder,
    '--glass-rail-shadow': railShadow,
    '--glass-card': card,
    '--glass-card-border': cardBorder,
    '--glass-card-shadow': cardShadow,
    '--glass-popover': popover,
    '--glass-popover-border': popoverBorder,
    '--glass-popover-shadow': popoverShadow,
    '--input-bg': inputBg,
    '--input-border': inputBorder,
    '--ok': ok,
    '--warn': warn,
    '--danger': danger,
    ...moodVars,

    // Official MCP Apps standard variables
    ...buildMcpThemeVariables(isLight ? 'light' : 'dark', mood),

    // Compatibility aliases for legacy --pt-* panels
    '--pt-bg': bg,
    '--pt-fg': text,
    '--pt-card': bgSecondary,
    '--pt-secondary': isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.06)',
    '--pt-secondary-fg': isLight ? '#334155' : '#cbd5e1',
    '--pt-muted': muted,
    '--pt-border': cardBorder,
    '--pt-primary': accent,
    '--pt-success': ok,
    '--pt-warning': warn,
    '--pt-error': danger,
    '--pt-font-sans': FONT_FAMILY_SANS,
    '--pt-font-mono': FONT_FAMILY_MONO,
  };
}

function serializeVars(vars) {
  return Object.keys(vars)
    .map((key) => key + ':' + String(vars[key]).replace(/[;{}]/g, '') + ';')
    .join('');
}

function buildMoodRulesCss() {
  const parts = [];
  for (const mood of SUPPORTED_PANEL_MOODS) {
    const darkVars = serializeVars(moodVariablesFor('dark', mood));
    const lightVars = serializeVars(moodVariablesFor('light', mood));
    parts.push(`html[data-mood="${mood}"]{${darkVars}}`);
    parts.push(`html[data-theme="light"][data-mood="${mood}"]{${lightVars}}`);
  }
  return parts.join('');
}

export function buildTcbPanelStylesheet(hostContext = null, options = {}) {
  const mood = resolvePanelMood(options.panelId || hostContext?.panelId, options.mood || hostContext?.mood);
  const darkVars = {
    ...buildTcbThemeVariables('dark', mood),
    ...(hostContext?.theme !== 'light' && hostContext?.styles?.variables ? hostContext.styles.variables : {}),
  };
  const lightVars = buildTcbThemeVariables('light', mood);
  const fontFaceCss = buildFontFaceCss();
  const moodCss = buildMoodRulesCss();
  const baseRules = [
    ':root{color-scheme:dark;' + serializeVars(darkVars) + '}',
    'html[data-theme="light"]{color-scheme:light;' + serializeVars(lightVars) + '}',
    moodCss,
    'html,body{background-color:var(--x-bg);color:var(--text);font-family:var(--font-sans);font-synthesis:none;position:relative;}',
    '@keyframes dsnpAuroraDrift{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(1.8%,1.4%,0) scale(1.04)}100%{transform:translate3d(-1.4%,-1%,0) scale(0.99)}}',
    '@keyframes dsnpCardEnter{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}',
    'body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;background:radial-gradient(640px circle at 12% -6%,var(--mood-orb-1),transparent 62%),radial-gradient(560px circle at 92% 4%,var(--mood-orb-2),transparent 60%),radial-gradient(520px circle at 50% 108%,var(--mood-orb-1),transparent 66%);will-change:transform;animation:dsnpAuroraDrift 24s cubic-bezier(0.77,0,0.175,1) infinite alternate;transition:opacity 600ms var(--ease-fluid);}',
    'body>*{position:relative;z-index:1;}',
    'button,input,select,textarea{font-family:var(--font-sans);font-synthesis:none;}',
    'code,pre,.mono{font-family:var(--font-mono);font-variant-numeric:tabular-nums;}',
    'input[type="checkbox"],input[type="radio"]{accent-color:var(--mood-accent);}',
    'button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:none;border-color:var(--mood-accent);box-shadow:0 0 0 2px var(--mood-accent-soft);}',
    '*{scrollbar-width:thin;scrollbar-color:rgba(148,163,184,0.28) transparent;}',
    '*::-webkit-scrollbar{width:6px;height:6px;}',
    '*::-webkit-scrollbar-track{background:transparent;}',
    '*::-webkit-scrollbar-thumb{background:rgba(148,163,184,0.28);border-radius:9999px;}',
    '*::-webkit-scrollbar-thumb:hover{background:rgba(148,163,184,0.48);}',
    '.dsnp-topbar,.agy-toolbar,.topbar{background:var(--glass-rail)!important;border-bottom:1px solid var(--glass-rail-border)!important;box-shadow:var(--glass-rail-shadow)!important;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);}',
    '.dsnp-card,.agy-settings-panel,.agy-pricing-card,.agy-guide,.panel,.stat-card,.item-card,.split-left,.split-right{background:var(--glass-card)!important;border:1px solid var(--glass-card-border)!important;border-radius:12px!important;box-shadow:var(--glass-card-shadow)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;animation:dsnpCardEnter 260ms var(--ease-out) both;transition:transform 180ms var(--ease-out),border-color 180ms var(--ease-out),box-shadow 180ms var(--ease-out);}',
    '.dsnp-popover{background:var(--glass-popover);border:1px solid var(--glass-popover-border);border-radius:12px;box-shadow:var(--glass-popover-shadow);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);}',
    '.dsnp-btn,.agy-btn,.btn,.btn-xs{position:relative;overflow:hidden;border-radius:8px;box-shadow:inset 0 1px 0 rgba(255,255,255,0.12);transition:transform 180ms var(--ease-spring),background-color 140ms var(--ease-out),border-color 160ms var(--ease-out),box-shadow 180ms var(--ease-out),color 140ms var(--ease-out),filter 140ms var(--ease-out);}',
    '@media (hover:hover) and (pointer:fine){.dsnp-card:hover{transform:translateY(-2.5px);border-color:color-mix(in srgb,var(--mood-accent) 36%,var(--glass-card-border))!important;box-shadow:0 12px 30px rgba(0,0,0,0.46),inset 0 1px 0 var(--mood-rim)!important;}.dsnp-btn:hover:not(:disabled),.agy-btn:hover:not(:disabled),.btn:hover:not(:disabled),.btn-xs:hover:not(:disabled){transform:translateY(-2.5px);filter:brightness(1.10);box-shadow:0 8px 20px rgba(0,0,0,0.42),inset 0 1px 0 rgba(255,255,255,0.22);}}',
    '.dsnp-btn:active:not(:disabled),.agy-btn:active:not(:disabled),.btn:active:not(:disabled),.btn-xs:active:not(:disabled){transform:scale(0.95);}',
    '.dsnp-btn-primary,.agy-btn-primary,.btn.primary,.btn-xs.primary,button.primary{background:var(--mood-btn-bg)!important;border-color:color-mix(in srgb,var(--mood-accent) 68%,transparent)!important;color:#ffffff!important;box-shadow:inset 0 1px 0 rgba(255,255,255,0.22);}',
    '.dsnp-btn-primary:hover:not(:disabled),.agy-btn-primary:hover:not(:disabled),.btn.primary:hover:not(:disabled),.btn-xs.primary:hover:not(:disabled),button.primary:hover:not(:disabled){box-shadow:var(--mood-glow),inset 0 1px 0 rgba(255,255,255,0.28)!important;}',
    '.dsnp-tabs,.tabs,.agy-skin-tabs{background:var(--input-bg)!important;border:1px solid var(--input-border)!important;border-radius:9999px!important;padding:2px!important;}',
    '.dsnp-tab,.tab,.agy-skin-tab{border-radius:9999px!important;transition:background-color 140ms var(--ease-out),color 140ms var(--ease-out),box-shadow 140ms var(--ease-out),transform 120ms var(--ease-out);}',
    '.dsnp-tab.active,.tab.active,.agy-skin-tab[aria-pressed="true"]{background:var(--mood-accent-soft)!important;color:var(--text)!important;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--mood-accent) 45%,transparent),inset 0 1px 0 var(--mood-rim)!important;}',
    '.dsnp-input,.input,.select,.textarea{background:var(--input-bg)!important;border-color:var(--input-border)!important;border-radius:8px!important;}',
    '.dsnp-badge{border-radius:9999px;font-variant-numeric:tabular-nums;}',
    '.agy-shell,.shell{background:transparent!important;}',
    '.agy-stage,.content{background:transparent!important;}',
    '@media (prefers-reduced-motion: reduce){body::before,.dsnp-card,.dsnp-btn,.agy-btn,.btn,.btn-xs,.dsnp-tab,.tab,.agy-skin-tab{animation:none!important;transition:none!important;}.dsnp-card:hover,.dsnp-btn:hover,.agy-btn:hover,.btn:hover,.btn-xs:hover,.dsnp-btn:active,.agy-btn:active,.btn:active,.btn-xs:active{transform:none!important;filter:none!important;}}',
  ].join('');
  return fontFaceCss + baseRules;
}
