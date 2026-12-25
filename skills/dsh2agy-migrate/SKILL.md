---
name: dsh2agy-migrate
description: 将 DeepSeek Harness (DSH) 插件规范化迁移至 Antigravity (AGY) 并接入 dsh2agy-native-panels 的四阶段标准工作流：查重与先例评估 → 可行性与硬约束校验 → 最小适配层迁移 → 对接原生面板并激活验收。
---

# DSH → Antigravity 插件迁移规范（dsh2agy-migrate）

本技能定义从 DSH（`~/.dsh/profiles/desktop`）向 Antigravity（`~/.gemini/config/plugins/`）迁移插件的标准闭环流程，并与 `dsh2agy-native-panels`（v1.1.0）的清单发现、共享桥与热重载接口直接对接。

## 四阶段标准流程

### 阶段一：查重与先例评估（类似 `lyco`）
在编写任何适配代码之前，先完成复用与先例审计：
1. **本地已安装检查**：检查 `~/.gemini/config/plugins/` 与 `<工作区>` 中是否已有同类插件、同名 `dsh2agy-*` 或已覆盖相同能力的 MCP Server。
2. **社区与上游检索**：用 `gh search repos` 或检索确认是否已有维护活跃的 AGY/MCP 移植版（例如参考 `modelcontextprotocol/ext-apps` 或同类 MIT 开源实现）。
3. **判定阈值**：
   - 现有方案契合度 **≥80%**：优先直接复用或提交增量配置，不重复造轮子。
   - 存在明确硬约束差异（如需要本机回环 HTTP iframe、私有数据隔离、Windows 隐藏子进程、DSH 专有 API 屏蔽）：记录差异点后进入阶段二。

### 阶段二：可行性与硬约束校验
逐项检查上游 DSH 插件包，形成“可直接迁 / 需适配层 / 暂不建议迁”的结论：
1. **入口与依赖审查**：读取上游 `package.json` 与 `dist/`，识别：
   - Node.js 版本要求（宿主基线 `>=20`）。
   - DSH 或 Electron 专有运行时导入（典型案例：`dsh-prime-memory@0.36.2+` 经传递依赖导入 `@deepseek-ai/dsh-llm`）。
   - 原生模块（`.node`）、系统权限、子进程常驻需求或外部二进制依赖。
2. **MCP App 资源契约**：确认是否能暴露符合 `ui://<id>/app.html` 的单页 HTML 资源及无副作用（或幂等）的初始化工具（`initTool`）。
   - 未安装 `dsh2agy-native-panels` 时，插件**不得**在工具 `_meta` 声明 `com.google.antigravity/ui.entrypoints`，也不得在常驻 `sidecar.json` 启用 `has_web_ui: true` 或 `ui_config`。
   - 面板视觉与动效须符合 `docs/PANEL_STYLE_SPEC.md`（`TCB_Style_S1` 液态玻璃规范、离线 Google Sans Flex 字体、`panel.mood` 声明与零 `transition: all` / `scale(0)` / `ease-in`）。
3. **数据与安全边界**：明确持久化目录（优先隔离至 `~/.gemini/antigravity/plugin_data/<plugin-id>/`），确认不写入 DSH 生产配置、不回显凭据令牌、不绑定非回环地址。
4. **集成模式选型**：在 `SUPPORTED_INTEGRATION_MODES` 中选定一种：
   - `hybrid`（默认推荐）：优先连接上游共享 HTTP 桥（`native-bridge.json`），失败时回退私有 stdio。
   - `shared-http`：仅连接上游已常驻的共享 HTTP MCP 桥。
   - `stdio`：仅由宿主按需拉起私有 stdio 子进程（自动注入 `AGY_NATIVE_PANELS_STDIO_CHILD=1`）。
   - `widget-overlay`：内嵌挂件类插件（如小江挂件，需传入防重复全局悬浮环境变量，如 `WHALE_NO_OVERLAY=1`）。
   - `mcp-only`：无可视化面板，仅作为 MCP 工具插件安装，不写入 `native-panel.json`。

### 阶段三：最小适配层迁移
坚持最小改动原则，保留上游业务源码不动，仅在外层建立薄适配层：
1. **备份与目录搭建**：升级现有插件前先备份至 `<备份目录>/<plugin>-<version>/`；在目标目录准备 `plugin.json`、`mcp_config.json`、`assets/` 与 `dist/mcp-server.mjs`（或 `src/mcp-server.mjs`）。
2. **DSH 专有导入屏蔽**：遇到 DSH 专有包（如 `@deepseek-ai/dsh-llm`）时，在适配层 `lib/runtime.mjs` 中注入零依赖 ESM resolve stub hook（参考 `dsh2agy-prime-memory` 的 `ensureDshLlmStub`），确保模块图可在纯 Node 环境完整加载。
3. **语法与导出冒烟**：
   - 运行 `node --check <entry>` 检查入口语法。
   - 执行模块加载自检（验证关键导出无缺失、无未捕获异常）。
   - 保持零多余第三方运行时依赖。

### 阶段四：对接 `native-panels` 并激活验收
完成插件到原生面板宿主的正式注册、热加载与实测验收：
1. **编写 `native-panel.json`（schemaVersion: 1）**：
   ```json
   {
     "schemaVersion": 1,
     "id": "example",
     "title": "示例面板",
     "order": 40,
     "icon": "assets/logo.svg",
     "capabilities": ["mcp-app", "shared-bridge"],
     "integration": {
       "dshPlugin": "dsh-example",
       "mode": "hybrid",
       "minNode": ">=20",
       "dataDir": "~/.gemini/antigravity/plugin_data/dsh2agy-example",
       "reservedHooks": ["onSessionStart", "onThemeChange"]
     },
     "mcp": {
       "command": "node",
       "args": ["dist/mcp-server.mjs"],
       "env": {}
     },
     "panel": {
       "resourceUri": "ui://example/app.html",
       "resourceUriFallback": null,
       "initTool": "example_open_ui",
       "initArgs": {},
       "mood": "blue",
       "styleSpec": "tcb-style-s1",
       "bridgeFile": "~/.gemini/antigravity/plugin_data/dsh2agy-example/native-bridge.json"
     }
   }
   ```
2. **启用与热重载**：
   - 确认 `~/.gemini/config/config.json` 中对应插件未禁用。
   - 确认宿主数据目录 `~/.gemini/antigravity/plugin_data/dsh2agy-native-panels/config.json` 中 `enabled[id]` 未设为 `false`。
   - 调用宿主接口 `POST /api/registry/rescan?token=<token>` 立即重扫（或等待 10 秒自动扫描 / 重启后台服务）。
3. **验收清单**：
   - `GET /healthz?token=<token>` 返回 `ok: true` 且版本匹配。
   - `GET /api/panels?token=<token>` 列表中包含新面板且无敏感字段泄露（无 `command`、`args`、`env`、`token`）。
   - `GET /api/interfaces?token=<token>` 可查询当前宿主支持的模式与预留钩子。
   - Antigravity 主窗口侧栏显示图标与标题，点击可正常渲染回环 iframe。

## 现有 DSH 插件迁移参考表

| DSH 插件 | 当前状态 / 定位 | 推荐集成模式 | 建议预留钩子 |
| --- | --- | --- | --- |
| `agy-dsh-pilot` | 已接入（内建 `pilot`） | `hybrid` | `onSessionStart`, `onThemeChange` |
| `dsh-prime-memory` | 已接入（内建 `memory`，含 DSH stub hook） | `hybrid` | `onContextChange`, `onSessionStart` |
| `dsh-whale-widget` | 已接入（内建 `whale`，`WHALE_NO_OVERLAY=1`） | `widget-overlay` | `onThemeChange`, `onQuotaReset` |
| `@changfenhuang/dsh-genui` | 已迁移 `dsh2agy-genui` | `mcp-only` / `stdio` | `onThemeChange` |
| `dsh-ops` | 已迁移 `dsh2agy-ops` | `mcp-only` | `onSessionStart` |
| `dsh-context` | 候选迁移（上下文监控） | `hybrid` | `onContextChange`, `onSessionStart` |
| `dsh-cost-meter` | 候选迁移（用量/成本统计） | `stdio` | `onCostTick`, `onQuotaReset` |
| `dsh-better-sidebar` | 候选迁移（侧栏组织增强） | `mcp-only`（与宿主分工） | `onThemeChange` |
| `dsh-rewind-plugin` | 候选迁移（会话回溯） | `hybrid` | `onSessionStart`, `onBranchChange` |
| `@linxin666/dsh-client-ui-git-graph` | 候选迁移（Git 图谱面板） | `stdio` / `hybrid` | `onBranchChange`, `onThemeChange` |
| `dsh-free-search` | 候选迁移（联网检索工具） | `mcp-only` | — |
| `dsh-session-recycle-bin` | 候选迁移（回收站管理） | `stdio` | `onSessionStart` |

## 宿主预留接口说明（v1.1.0）
- `GET /api/interfaces`（已启用）：返回宿主版本、活动端点、集成模式及预留钩子清单。
- `POST /api/registry/rescan`（已启用）：立即重扫插件目录并同步进程池与 CDP 注入。
- `POST /api/events/:hook`（预留）：供后续对接上下文变更（`onContextChange`）、配额重置（`onQuotaReset`）、会话启动（`onSessionStart`）、主题切换（`onThemeChange`）、成本心跳（`onCostTick`）、分支变化（`onBranchChange`）事件广播。
