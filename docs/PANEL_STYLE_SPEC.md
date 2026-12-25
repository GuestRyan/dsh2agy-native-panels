# DSH2AGY 面板视觉与接入规范（`tcb-style-s1/1`）

本规范由 `dsh2agy-native-panels` 统一定义与运行期注入，用于约束所有接入原生面板宿主的 `dsh2agy-*` 插件以及第三方开发者面板。保持同一套规范文档、离线字体、运行时样式表与参考模板同源，可确保插件之间风格一致、字体离线可用、滚动流畅且互不干扰。

## 1. 适用范围与侧栏隔离

- **仅由宿主托管入口**：未安装 `dsh2agy-native-panels` 时，插件不得在 Antigravity 左侧栏或右侧辅助栏暴露独立设置入口。
- **禁止独立声明**：
  - 禁止在工具 `_meta` 中声明 `com.google.antigravity/ui.entrypoints`（无论 `global` 或 `aux_pane`）。
  - 禁止在常驻 `sidecar.json` 中设置 `"has_web_ui": true` 或保留 `ui_config`；常驻后台服务仅负责后台守护职责（如悬浮挂件、本机回环网关）。
- **标准接入方式**：插件根目录提供 `native-panel.json` 声明面板元信息，并在 MCP 服务中提供 `ui://<id>/app.html` 资源供宿主读取与渲染。

## 2. 宿主注入机制与运行时协议

宿主在响应 `GET /panel/:id` 时，会自动在面板 HTML 的 `</head>` 之前插入以下节点（若缺少 `</head>` 则包入 `<head>` 或置于开头），不会改动原页面 `body` 与业务脚本：

1. `<meta name="dsh-native-panel-host" content="dsh2agy-native-panels/<version>">`
2. `<meta name="dsh-native-panel-style-spec" data-style-spec="tcb-style-s1" content="tcb-style-s1/1">`
3. `<style id="dsh-native-theme">`：包含离线 `@font-face`、深色/浅色 `TCB_Style_S1` 变量、6 组 Mood 覆写规则、滚动条与 `.dsnp-*` 语义类基础样式。
4. `<script id="dsh-native-host-bootstrap">`：执行以下初始化动作：
   - 同步 `document.documentElement.dataset` 字段：`styleSpec`（固定 `"tcb-style-s1"`）、`theme`（`"dark"` 或 `"light"`）、`mood`、`panelId`。
   - 挂载只读对象 `window.__DSH_NATIVE_PANELS_HOST__`，包含 `name`、`version`、`context` 与 `callBridge(method, params)`。
   - 监听父窗口 `message` 事件（`event.data.type === "dsh-native-panels:host-context"`），在宿主切换主题或上下文时自动更新根节点 CSS 变量与 `dataset`。

### `ui/initialize` 变量与注入样式的分工

- **MCP Apps 握手（`ui/initialize`）**：宿主仅通过 `hostContext.styles.variables` 下发官方 `@modelcontextprotocol/ext-apps` 白名单变量（如 `--color-*`、`--font-sans`、`--font-mono`、`--border-radius-*`、`--shadow-*`），保证通过严格的 Zod 枚举校验。
- **完整 `TCB_Style_S1` 扩展变量**：`--x-bg`、`--glass-*`、`--mood-*`、`--ease-*` 与旧版兼容变量 `--pt-*` 均由 `<style id="dsh-native-theme">` 直接注入，不写入 `ui/initialize` 握手参数。

### 通过宿主调用 MCP 工具

面板内部可直接调用 `window.__DSH_NATIVE_PANELS_HOST__.callBridge(method, params)` 转发至当前面板绑定的 MCP 服务（内部请求本机回环 `POST /api/bridge`），无需自行拼接令牌或地址：

```js
const host = window.__DSH_NATIVE_PANELS_HOST__;
const result = await host.callBridge('tools/call', {
  name: 'demo_get_status',
  arguments: {},
});
```

## 3. 离线西文字体规范

宿主在 `assets/fonts/` 中随包内置两份 Google Sans Flex 可变字体文件：

- `google-sans-flex-latin-wght-normal.woff2`（约 51 KB，基础拉丁字符与数字）
- `google-sans-flex-latin-ext-wght-normal.woff2`（约 26 KB，扩展拉丁字符）

宿主通过 `data:font/woff2;base64,...` 内联注入 **2 条** `@font-face` 规则（每份文件 1 条），统一声明：

- `font-family: "Google Sans Flex"`
- `font-style: normal`
- `font-display: swap`
- `font-weight: 1 1000`
- `format("woff2-variations")` 与对应 `unicode-range`

统一字体栈与排版约束：

- `--font-sans`：`"Google Sans Flex", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif`
- `--font-mono`：`"Google Sans Flex", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
- 禁止引用 Google Fonts 或任何外网字体 CDN，也禁止在字体 URL 中拼接查询令牌。
- 全局启用 `font-synthesis: none`；所有数字、配额、时间、编号与计数必须启用 `font-variant-numeric: tabular-nums`。

## 4. 完整 CSS 变量速查表

### 4.1 基础色板与语义状态

| 变量名 | 深色（默认） | 浅色（`html[data-theme="light"]`） | 说明 |
| --- | --- | --- | --- |
| `--x-bg` | `#0b0f17` | `#f1f5fb` | 页面底色（深空 / 瓷白） |
| `--text` | `#e6edf3` | `#161c26` | 主文本色 |
| `--muted` | `#8b95a5` | `#61728a` | 次要说明文本色 |
| `--mood-rim` | `rgba(255, 255, 255, 0.14)` | `rgba(255, 255, 255, 0.84)` | 玻璃顶部细高光描边色 |
| `--input-bg` | `rgba(12, 16, 24, 0.74)` | `rgba(255, 255, 255, 0.86)` | 输入框与分段标签底色 |
| `--input-border` | `rgba(255, 255, 255, 0.10)` | `rgba(15, 23, 42, 0.12)` | 输入框与分段标签边框 |
| `--ok` | `#3fb950` | `#1f7340` | 成功 / 健康 |
| `--warn` | `#f59e0b` | `#b84705` | 提醒 / 警告 |
| `--danger` | `#f85149` | `#be123c` | 错误 / 危险 |

### 4.2 三层液态玻璃材质变量

| 变量名 | 深色（默认） | 浅色 | 说明 |
| --- | --- | --- | --- |
| `--glass-rail` | `rgba(17, 24, 39, 0.72)` | `rgba(255, 255, 255, 0.74)` | Tier 1 顶栏 / 侧栏背景 |
| `--glass-rail-border` | `rgba(255, 255, 255, 0.10)` | `rgba(15, 23, 42, 0.08)` | Tier 1 边框 |
| `--glass-rail-shadow` | `0 12px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 var(--mood-rim)` | `0 12px 32px rgba(15, 23, 42, 0.10), inset 0 1px 0 var(--mood-rim)` | Tier 1 阴影与顶边高光 |
| `--glass-card` | `linear-gradient(180deg, rgba(22, 29, 41, 0.90), rgba(14, 19, 28, 0.93))` | `linear-gradient(180deg, rgba(255, 255, 255, 0.94), rgba(246, 249, 255, 0.88))` | Tier 2 内容卡片渐变 |
| `--glass-card-border` | `rgba(255, 255, 255, 0.09)` | `rgba(15, 23, 42, 0.09)` | Tier 2 边框 |
| `--glass-card-shadow` | `0 6px 24px rgba(0, 0, 0, 0.38), inset 0 1px 0 var(--mood-rim)` | `0 6px 20px rgba(15, 23, 42, 0.07), inset 0 1px 0 var(--mood-rim)` | Tier 2 阴影与顶边高光 |
| `--glass-popover` | `rgba(20, 26, 36, 0.84)` | `rgba(255, 255, 255, 0.86)` | Tier 3 浮窗 / 弹层背景 |
| `--glass-popover-border` | `rgba(255, 255, 255, 0.12)` | `rgba(15, 23, 42, 0.11)` | Tier 3 边框 |
| `--glass-popover-shadow` | `0 18px 48px rgba(0, 0, 0, 0.65), inset 0 1px 0 var(--mood-rim)` | `0 16px 40px rgba(15, 23, 42, 0.16), inset 0 1px 0 var(--mood-rim)` | Tier 3 阴影与顶边高光 |

### 4.3 Mood 动态色令牌与动效曲线

- Mood 令牌（随 `html[data-mood="<mood>"]` 与浅深主题自动切换）：
  - `--mood-accent`：当前面板主强调色
  - `--mood-accent-soft`：选中态胶囊与聚焦光晕浅底色
  - `--mood-btn-bg`：主按钮纵向渐变背景
  - `--mood-glow`：主按钮悬停投影光晕
  - `--mood-orb-1`、`--mood-orb-2`：背景固定极光渐变光斑色
- 动效曲线令牌：
  - `--ease-out`: `cubic-bezier(0.23, 1, 0.32, 1)`（常规交互与按钮反馈）
  - `--ease-fluid`: `cubic-bezier(0.22, 1, 0.36, 1)`（背景氛围与平滑过渡）
  - `--ease-drawer`: `cubic-bezier(0.32, 0.72, 0, 1)`（抽屉与侧栏展开）
  - `--ease-spring`: `cubic-bezier(0.34, 1.56, 0.64, 1)`（开关与胶囊弹性回弹）

### 4.4 官方 MCP Apps 标准变量与兼容变量

- 官方标准变量（同时通过 `ui/initialize` 下发）：
  - 背景：`--color-background-primary`、`--color-background-secondary`、`--color-background-tertiary`、`--color-background-inverse`、`--color-background-ghost`
  - 文本：`--color-text-primary`、`--color-text-secondary`、`--color-text-tertiary`、`--color-text-inverse`、`--color-text-ghost`、`--color-text-danger`、`--color-text-success`、`--color-text-warning`、`--color-text-info`
  - 边框与聚焦：`--color-border-primary`、`--color-border-secondary`、`--color-border-tertiary`、`--color-ring-primary`
  - 字体：`--font-sans`、`--font-mono`
  - 圆角：`--border-radius-sm`（`6px`）、`--border-radius-md`（`8px`）、`--border-radius-lg`（`12px`）、`--border-radius-xl`（`16px`）、`--border-radius-full`（`9999px`）
  - 阴影：`--shadow-hairline`、`--shadow-sm`、`--shadow-md`、`--shadow-lg`
- 旧版面板兼容变量（仅在 `<style id="dsh-native-theme">` 注入）：`--pt-bg`、`--pt-fg`、`--pt-card`、`--pt-secondary`、`--pt-secondary-fg`、`--pt-muted`、`--pt-border`、`--pt-primary`、`--pt-success`、`--pt-warning`、`--pt-error`、`--pt-font-sans`、`--pt-font-mono`。新开发面板建议直接使用 `TCB_Style_S1` 或 `--color-*` 变量。

## 5. 三层材质与 `backdrop-filter` 预算

| 层级 | 用途 | 材质令牌 | 是否允许 `backdrop-filter` |
| --- | --- | --- | --- |
| Tier 1 | 顶栏、侧栏、吸顶头部 | `--glass-rail` + `--glass-rail-border` + `--glass-rail-shadow` | 允许（`blur(16px)`） |
| Tier 2 | 内容卡片、设置块、表格容器 | `--glass-card` + `--glass-card-border` + `--glass-card-shadow` | 禁止（保障滚动帧率） |
| Tier 3 | 浮窗、气泡、Toast、对话框 | `--glass-popover` + `--glass-popover-border` + `--glass-popover-shadow` | 允许（`blur(18px)`） |

- 同屏处于渲染中的 `backdrop-filter` 层数不得超过 **2 层**。
- 环境极光氛围由宿主通过固定 `body::before` 径向渐变绘制（`pointer-events: none; z-index: 0`），面板页面不要再在主容器叠加全屏模糊层。

## 6. 6 组 Mood 情绪色盘与清单声明

在插件根目录 `native-panel.json` 的 `panel` 对象中声明可选 `mood` 与 `styleSpec`：

```json
"panel": {
  "resourceUri": "ui://example/app.html",
  "initTool": "example_open_ui",
  "mood": "blue",
  "styleSpec": "tcb-style-s1"
}
```

| `mood` | 深色主色 | 浅色主色 | 推荐场景（内置默认） |
| --- | --- | --- | --- |
| `blue` | `#60a5fa` | `#2563eb` | 状态概览与悬浮挂件（`whale`，也是未识别值时的默认色） |
| `indigo` | `#4a82ff` | `#023591` | 通信与会话编排（`pilot`） |
| `emerald` | `#57B87A` | `#1f7340` | 记忆、知识与记录（`memory`） |
| `rose` | `#ff859d` | `#be123c` | 媒体、审批与校验 |
| `amber` | `#fb923c` | `#b84705` | 网关、配额与目录（`workbuddy`） |
| `slate` | `#cbd5e1` | `#475569` | 中性工具与全局设置 |

## 7. 开箱即用 `.dsnp-*` 语义类名

宿主注入的样式表已为以下类名配置统一外观与交互，第三方开发者可直接复用，无需重复编写玻璃材质、圆角与悬停动画：

| 类名 | 作用 | 默认样式要点 |
| --- | --- | --- |
| `.dsnp-topbar` | 顶部吸顶栏（Tier 1） | `--glass-rail` 背景、`blur(16px)`、底部分割线与阴影 |
| `.dsnp-card` | 内容卡片（Tier 2） | `--glass-card` 渐变、`12px` 圆角、禁止 `backdrop-filter` |
| `.dsnp-popover` | 浮层、菜单、气泡（Tier 3） | `--glass-popover` 背景、`12px` 圆角、`blur(18px)` |
| `.dsnp-btn` | 通用按钮 | `8px` 圆角、悬停 `translateY(-1px)`、按下 `scale(0.98)` |
| `.dsnp-btn-primary` | 主操作按钮 | `--mood-btn-bg` 渐变、白字、悬停 `--mood-glow` |
| `.dsnp-tabs` | 分段标签容器 | `--input-bg` 胶囊底、`9999px` 圆角、`2px` 内边距 |
| `.dsnp-tab` | 分段标签项 | `9999px` 圆角；加 `.active` 启用 `--mood-accent-soft` 高亮与细内描边 |
| `.dsnp-input` | 输入框、下拉框、文本域 | `--input-bg` 背景、`--input-border` 边框、`8px` 圆角 |
| `.dsnp-badge` | 状态徽标 | `9999px` 圆角、数字自动 `tabular-nums` |

滚动条已由宿主统一设置为 6px 无箭头圆角细滚动条与透明轨道。

## 8. 动效硬约束与内置 TCB 特效

- **内置动效（宿主自动注入）**：
  - **动态极光慢速漂移**：固定 `body::before` 极光渐变执行 `dsnpAuroraDrift`（24s 循环 `transform` 缓动，零模糊开销）。
  - **卡片浮现与悬停浮起高光**：`.dsnp-card` 启用 `dsnpCardEnter`（`translateY(10px) + opacity: 0 → 1`）入场；鼠标细指针悬停时轻浮 `translateY(-2px)` 并点亮 `--mood-accent` 边缘高光（禁止对滚动卡片叠加 `backdrop-filter`）。
  - **按钮悬停上浮提亮与回弹按压**：`.dsnp-btn` 等通用按钮悬停上浮 `2px` 并微幅提亮，按下 `scale(0.97)`，主按钮悬停呈现 `--mood-glow` 投影。
  - **动态色温流转、分屏滑入与开关弹性**：切换面板或选中插件时更新 `data-mood` 平滑切换主题色；分屏右栏以 `translateX(14px) + opacity` 滑入，开关圆点使用 `--ease-spring` 回弹。
- **硬约束**：
  - 仅使用 GPU 友好属性：`transform`、`opacity`、`background-color`、`border-color`、`box-shadow`、`filter`。
  - 禁止添加全屏光标大光晕或随鼠标移动的模糊光斑。
  - 常规交互曲线统一使用 `--ease-out`（`cubic-bezier(0.23, 1, 0.32, 1)`）。
  - 严禁使用 `transition: all`、`scale(0)` 入场或 `ease-in` 曲线。
  - 必须响应 `@media (prefers-reduced-motion: reduce)`，在减弱动效模式下关闭动画、过渡与位移。

## 9. 第三方开发者快速起步与自检清单

1. 复制仓库中的 `examples/panel-starter/native-panel.json` 与 `examples/panel-starter/app.html` 到你的插件目录，替换 `id`、`title`、`resourceUri`、`initTool` 与 `mood`。
2. 保持 HTML、JSON 与脚本文件为 **UTF-8 无 BOM**。
3. 上线前逐项核对：
   - 未在 `_meta` 声明 `com.google.antigravity/ui.entrypoints`，未在 `sidecar.json` 设置 `"has_web_ui": true` 或 `ui_config`。
   - 未引用 Google Fonts 或其他外网字体 CDN，未在页面中硬编码密钥或本机绝对路径。
   - 未出现 `transition: all`、`scale(0)`、`ease-in`。
   - 同屏活体 `backdrop-filter` 层数不超过 2 层，`.dsnp-card` 等滚动卡片未叠加模糊。
   - 所有数值指标与时间列已设置 `font-variant-numeric: tabular-nums`。
   - 在 `dark` 与 `light` 两种主题下对比度清晰，并在 `prefers-reduced-motion: reduce` 下表现正常。
   - 对接 `dsh2agy-native-panels` 后，运行 `npm test` 验证规范测试通过。
