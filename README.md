# dsh2agy-native-panels

> 版本 `1.1.0` | Node.js `>=20` | 零第三方依赖

Antigravity 原生面板宿主：把本机 MCP App（如 Agy-DSH通信、记忆库、小江挂件）从远程沙箱迁移到本机回环 HTTP iframe，通过本地 sidecar 预热 MCP 服务，并经 CDP 在主窗口注入原生侧栏入口。

## 主要功能

- **声明式面板发现**：扫描 `~/.gemini/config/plugins/*/native-panel.json` 动态加载面板，未提供清单时保留三款内建兼容定义（`pilot`、`memory`、`whale`）。
- **统一视觉规范（`TCB_Style_S1`）与离线字体**：内置 `assets/fonts/` Google Sans Flex 可变字体并通过 `lib/panel-style-spec.mjs` 注入 Base64 `@font-face`、深空/瓷白双主题、三层液态玻璃与 6 色 Mood 色盘（详见 [docs/PANEL_STYLE_SPEC.md](docs/PANEL_STYLE_SPEC.md)）。
- **右上角热重载按钮（可开关，`titlebarReload`）**：默认在 Antigravity 标题栏 Powertools 图标左侧注入 28×28 热重载按钮。左键不断对话热重载全部 `dsh2agy-*` 侧车与面板；右键菜单仅提供「热重载插件侧车与面板 / 刷新当前界面 / 重启 Antigravity（二次点击确认）」，不包含隐藏按钮选项。按钮显隐与其他宿主开关统一在「面板设置」中管理（也可通过 `GET/PUT /api/config` 读写 `titlebarReload`）。
- **内建宿主设置双入口（`GET /host/settings`）**：内置遵循 `TCB_Style_S1` 与离线 Google Sans Flex 的宿主设置页，同时在左侧栏原生面板组底部与 Antigravity 原生设置窗口目录（「原生面板 → 面板设置」）中注入独立入口，集中提供 `titlebarReload` 开关、三种重载动作、已托管面板启停开关与插件目录重扫。切换开关时原地热更新，不关闭当前打开的设置页。
- **侧栏隔离约束**：各 `dsh2agy-*` 插件在未安装 `dsh2agy-native-panels` 时不暴露独立侧边栏设置入口，统一由本宿主接管。
- **双模传输**：优先连接上游插件的共享 HTTP 桥（`native-bridge.json`），中断或未就绪时自动回退私有 stdio 子进程，恢复后自动切回。
- **内置迁移 Skill**：`skills/dsh2agy-migrate/SKILL.md` 提供标准化四阶段迁移流程（查重 → 校验可行性 → 最小适配层迁移 → 对接面板并激活验收），附带 DSH 插件迁移参考表。
- **可扩展接口**：支持 `capabilities` 与 `integration` 清单扩展字段，提供热重扫与接口查询 HTTP 端点。

## 目录结构

```text
plugin.json                       插件清单
package.json                      包定义（npm test）
sidecars/native-panels/           常驻侧车入口与配置
lib/                              注册表、进程池、回环 HTTP、CDP 注入与协议桥
docs/PANEL_STYLE_SPEC.md          TCB_Style_S1 面板视觉、变量与侧栏隔离规范
examples/panel-starter/           零依赖参考面板模板（native-panel.json + app.html）
skills/dsh2agy-migrate/SKILL.md   DSH → AGY 四阶段迁移 Skill
assets/                           插件与后备面板图标
tests/                            单元、集成与 Chromium E2E 测试
```

## 常用 HTTP 接口（仅监听 `127.0.0.1`，需 `?token=`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/healthz` | 宿主与进程池健康状态 |
| `GET` | `/api/panels` | 列出已发现面板及公开状态 |
| `GET` | `/api/panels/:id/status` | 查询单个面板状态 |
| `POST` | `/api/panels/:id/refresh` | 刷新面板快照 / HTML |
| `POST` | `/api/bridge` | 转发 MCP App JSON-RPC 调用 |
| `GET` | `/panel/:id` | 返回注入宿主桥脚本的回环 HTML iframe |
| `GET` | `/api/interfaces` | 查询宿主版本、接口、模式与预留钩子 |
| `POST` | `/api/registry/rescan` | 立即重扫插件目录并热更新 |
| `POST` | `/api/reload` | 触发热重载（`mode`: `plugins` / `page` / `app`） |
| `GET` / `PUT` | `/api/config` | 读取或更新宿主配置（含 `titlebarReload` 开关） |
| `GET` | `/host/settings` | 宿主内建原生面板设置界面（`TCB_Style_S1`） |

预留事件端点：`POST /api/events/:hook`（`onContextChange`、`onQuotaReset`、`onSessionStart`、`onThemeChange`、`onCostTick`、`onBranchChange`）。

## 面板清单示例（`native-panel.json`）

```json
{
  "schemaVersion": 1,
  "id": "demo",
  "title": "示例面板",
  "order": 40,
  "icon": "assets/logo.svg",
  "capabilities": ["mcp-app", "shared-bridge"],
  "integration": {
    "dshPlugin": "dsh-demo",
    "mode": "hybrid",
    "minNode": ">=20",
    "dataDir": "~/.gemini/antigravity/plugin_data/dsh2agy-demo",
    "reservedHooks": ["onSessionStart", "onThemeChange"]
  },
  "mcp": {
    "command": "node",
    "args": ["dist/mcp-server.mjs"],
    "env": {}
  },
  "panel": {
    "resourceUri": "ui://demo/app.html",
    "resourceUriFallback": null,
    "initTool": "demo_open_ui",
    "initArgs": {},
    "mood": "blue",
    "styleSpec": "tcb-style-s1",
    "bridgeFile": "~/.gemini/antigravity/plugin_data/dsh2agy-demo/native-bridge.json"
  }
}
```

## 第三方开发者样式对接

无需独立安装样式包。直接复制 `examples/panel-starter/` 下的 `native-panel.json` 与 `app.html` 到你的插件目录，并对照 [docs/PANEL_STYLE_SPEC.md](docs/PANEL_STYLE_SPEC.md) 配置 `mood`、使用 `.dsnp-*` 语义类与 CSS 变量即可获得统一的离线字体、深浅主题与三层玻璃材质。

## 测试与部署

```bash
npm test
```

将插件目录（排除 `.git`、`node_modules`、`tests`）同步到 `~/.gemini/config/plugins/dsh2agy-native-panels` 即可加载。
