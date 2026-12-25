# DSH2AGY Panel UI 与侧栏隔离规范（`tcb-style-s1/1`）

本规范由 `dsh2agy-native-panels` 统一实施，约束所有接入原生面板宿主的 `dsh2agy-*` 插件，确保安装边界清晰、视觉风格统一、西文字体离线一致且滚动流畅。

## 1. 侧栏隔离规范

- 未安装 `dsh2agy-native-panels` 时，所有 `dsh2agy-*` 插件**不得**在 Antigravity 左侧栏或右侧辅助栏暴露独立设置入口。
- 禁止在工具 `_meta` 中声明 `com.google.antigravity/ui.entrypoints`（无论 `global` 还是 `aux_pane`）。
- 禁止在常驻 `sidecar.json` 中设置 `"has_web_ui": true` 或保留 `ui_config`；仅保留后台守护职责（如悬浮挂件、本地回环网关等）。
- 全部可视化面板仅通过 `native-panel.json` 声明给 `dsh2agy-native-panels` 托管，并保留 `ui://<id>/app.html` MCP App 资源供宿主读取。

## 2. 离线西文字体规范

- `dsh2agy-native-panels` 在 `assets/fonts/` 中随包内置离线可变字体：
  - `google-sans-flex-latin-wght-normal.woff2`
  - `google-sans-flex-latin-ext-wght-normal.woff2`
- 宿主在注入 `<style id="dsh-native-theme">` 时，通过 `data:font/woff2;base64,...` 内联硬编码 `@font-face`（`Google Sans Flex` 与 `Google Sans Flex Variable`），不依赖外网 CDN，也不拼接 URL 查询令牌。
- 统一字体栈：
  - `--font-sans`: `"Google Sans Flex Variable", "Google Sans Flex", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif`
  - `--font-mono`: `"Google Sans Flex Variable", "Google Sans Flex", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
- 全局启用 `font-synthesis: none`；所有数字、配额、时间戳、编号与计数启用 `font-variant-numeric: tabular-nums`。

## 3. 材质层深与 `backdrop-filter` 预算

遵循 `TCB_Style_S1` 三层液态玻璃材质模型（深色 `#0b0f17` 基线 + `html[data-theme="light"]` `#f1f5fb` 瓷白浅色覆写）：

| 层级 | 用途 | 材质令牌 | 是否允许 `backdrop-filter` |
| --- | --- | --- | --- |
| Tier 1 | 顶栏、侧栏、吸顶头部（`.dsnp-topbar` / `.agy-toolbar` / `.topbar`） | `--glass-rail` + `--glass-rail-border` + `--glass-rail-shadow` | 允许（`blur(16px)`） |
| Tier 2 | 内容卡片、设置块、表格容器（`.dsnp-card` / `.panel` / `.stat-card` / `.item-card`） | `--glass-card` 渐变 + `--glass-card-border` + 顶部 `inset 0 1px 0 var(--mood-rim)` | 禁止（保持高帧率滚动） |
| Tier 3 | 浮窗、气泡、Toast、对话框（`.dsnp-popover`） | `--glass-popover` + `--glass-popover-border` + `--glass-popover-shadow` | 允许（`blur(18px)`） |

同屏活体 `backdrop-filter` 层数不得超过 **2 层**；环境极光氛围通过固定 `body::before` 径向渐变实现（`pointer-events: none; z-index: 0`）。

## 4. Mood 情绪色盘与清单声明

各插件可在 `native-panel.json` 的 `panel` 对象中声明可选字段：

```json
"panel": {
  "resourceUri": "ui://example/app.html",
  "initTool": "example_open_ui",
  "mood": "blue",
  "styleSpec": "tcb-style-s1"
}
```

支持的 6 组 Mood 色盘（对应 `TCB_Style_S1`）：

- `blue`（暗 `#60a5fa` / 浅 `#2563eb`）：状态概览与悬浮挂件（默认：`whale`）
- `indigo`（暗 `#4a82ff` / 浅 `#023591`）：通信核心（默认：`pilot`）
- `emerald`（暗 `#57B87A` / 浅 `#1f7340`）：记忆与记录（默认：`memory`）
- `rose`（暗 `#ff859d` / 浅 `#be123c`）：媒体与校验
- `amber`（暗 `#fb923c` / 浅 `#b84705`）：网关与目录（默认：`workbuddy`）
- `slate`（暗 `#cbd5e1` / 浅 `#475569`）：中性设置

## 5. 控件、圆角与滚动条

- 内容卡片：`border-radius: 12px`
- 按钮与输入框：`border-radius: 8px`；主按钮采用 `--mood-btn-bg` 渐变与 `--mood-glow` 悬停光晕
- 分段标签与状态徽标：`border-radius: 9999px`；选中态使用 `--mood-accent-soft` 与顶部细高光
- 滚动条：6px 无箭头圆角细滚动条，透明轨道

## 6. 动效硬约束

- 统一使用 GPU 友好属性（`transform`、`opacity`、`background-color`、`border-color`、`box-shadow`）与 `--ease-out`（`cubic-bezier(0.23, 1, 0.32, 1)`）。
- 悬停轻微上浮 `translateY(-1px)`，按下反馈 `scale(0.98)`。
- 严禁使用 `transition: all`、`scale(0)` 入场或 `ease-in` 曲线。
- 必须响应 `@media (prefers-reduced-motion: reduce)`，关闭过渡与位移。
