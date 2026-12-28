# Cache Hit Monitor for Antigravity

简体中文 | [English](./README.en.md)

这是一个**简单、克制的小工具**，挂载在 **Google Antigravity** 右侧边栏，一眼看清真实 **上下文水位**、**本轮未缓存消耗与骤降步骤**，并**原生适配编排模式（规划 / 执行多模型）**与**压缩（`CHECKPOINT`）状态**。

- **纯本地、无数据泄漏风险**：代码里**零网络请求**、无遥测上报、无需 API Key，只读本机 Antigravity 日志，绝不上传对话或往模型上下文塞消息。
- **轻量、克制、敢装**：运行时仅依赖 1 个包（`@modelcontextprotocol/sdk`），核心代码简短可读，几分钟就能通读。
- **对 macOS 友好**：在 **macOS** 原生开发并实测通过，开箱即用（Linux 同理；Windows 需确保 `python3` 在 `PATH` 中）。
- **实用的插件范例**：完整演示了 Antigravity `aux_pane` 右侧边栏 MCP App + `app-only` 轮询工具 + 静默 `PostInvocation` Hook 的组合实现。

<!-- 可选：后续可补充右侧面板截图，例如 ![Cache Monitor](./assets/screenshot.png) -->

## 核心特性

- **零上下文侵入、低开销轮询**：通过模型不可见的 `app-only` 工具轮询，后台静默 `PostInvocation` Hook 仅记录当前活跃会话路径并恒返回 `{}`；服务端按文件 `mtimeMs`/`size` 缓存解析结果，前端数据未变时跳过重绘，不打断悬停提示。
- **原生适配编排模式（多模型视角）**：自动识别 Antigravity `Plan ↔ Execute` 交接，在上下文卡片内提供可点击的行为链切换器；大进度条严格展示所选模型自身真实实测（不混拼异模型分子与分母），默认跟随最新调用，执行期常驻一行主力模型（如 `512k`）预计水位。
- **本轮统一口径与逐步骤降定位**：缓存命中卡片展示本轮命中率、累计未缓存输入、请求次数与阶段拆分；展开明细按模型/阶段分组，结合跌幅、未缓存体量与真实前缀缩水定位骤降（过滤冷启、大输入稀释与首次交接冷启，支持 `共 N 次骤降` / `↘×N` 及跨阶段 `同模型` 对比）。
- **100% 真实日志与压缩校准**：直读 `transcript_full.jsonl` 服务端字段，不做字符估算；显式 `CHECKPOINT` / `/compact` 标为 `✂️ 已压缩` 并回填真实 `压缩前 → 压缩后`（回填前标 `待更新`），无标记的同模型大幅下降标为 `↓ 输入缩减`，跨模型切换不误判。
- **近期会话切换与紧凑时间线**：默认`自动跟随`当前活跃会话，也可随时下拉固定查看最近 8 个历史对话（无需发新消息）；下方展示最近 10 轮，点击按需展开逐步详情。

## 模型适配说明

- **Gemini 4 / Helium（已完整适配）**：内置官方上限（`Neon` `512k`，`Carbon / Argon / Hydrogen / Helium` `1M`），展示进度条、百分比与 `75%` 高水位提示。
- **Claude 及其他模型**：可正常开箱查看缓存命中率、未缓存输入、骤降步骤与真实绝对 token 数（实测 Antigravity 日志已统一 `input_tokens` 与 `cache_read_tokens` 互斥口径）；由于 Antigravity 中 Claude 的可用窗口上限（`200k` / `1M`）随版本与档位变化且未公开固定值，面板**不猜测分母**，仅展示绝对值。如果你明确自己当前档位的上限，可在 [`config.json`](./config.json) 中自行补充前缀条目。

## 环境要求

- [Google Antigravity](https://antigravity.google)（支持 MCP App 侧边栏的桌面端 / IDE）
- Node.js 18+
- Python 3（供静默 `PostInvocation` Hook 使用）

## 安装方法

1. 将仓库克隆到 Antigravity 的全局插件目录：

```bash
git clone https://github.com/BotChixiaoye/antigravity-cache-monitor.git ~/.gemini/config/plugins/cache-hit-monitor
cd ~/.gemini/config/plugins/cache-hit-monitor
```

2. 安装运行时依赖（仅 `@modelcontextprotocol/sdk` 一个依赖）：

```bash
npm install --omit=dev
```

*（仓库已内置预构建的 `ui/app.html`。如果你修改了 `ui-src/`，可执行 `npm install && npm run build:ui` 重新构建。）*

3. 在 Antigravity 中重载插件（或重启 Antigravity）。
4. 点击右侧边栏 `+` -> **Cache Monitor** 即可打开；面板每 2.5 秒自动轮询本地日志。

## 自定义配置

编辑 [`config.json`](./config.json) 即可修改模型上下文上限或提醒阈值：

```json
{
  "geminiContextWindows": [
    { "prefix": "gemini-4-neon", "limit": 512000 },
    { "prefix": "gemini-neon", "limit": 512000 },
    { "prefix": "gemini-4-carbon", "limit": 1000000 },
    { "prefix": "gemini-carbon", "limit": 1000000 },
    { "prefix": "gemini-4-argon", "limit": 1000000 },
    { "prefix": "gemini-argon", "limit": 1000000 },
    { "prefix": "gemini-4-hydrogen", "limit": 1000000 },
    { "prefix": "gemini-hydrogen", "limit": 1000000 },
    { "prefix": "gemini-4-helium", "limit": 1000000 },
    { "prefix": "gemini-helium", "limit": 1000000 }
  ],
  "cacheDropThreshold": 0.5,
  "cacheExpiryGapSeconds": 300,
  "contextWarnRatio": 0.75
}
```

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `geminiContextWindows` | 模型前缀匹配与上下文上限（tokens），可按需追加 | 见上表 |
| `cacheDropThreshold` | 单轮缓存命中率低于该阈值时，展示客观降级事实标签 | `0.5` |
| `cacheExpiryGapSeconds` | 缓存骤降时，若距上次调用间隔超过该秒数则标注间隔时长 | `300` |
| `contextWarnRatio` | 上下文水位警戒比例，达到后提示运行 `/compact` | `0.75` |

## 工作原理

```text
Antigravity ──(PostInvocation hook)──▶ scripts/track_active.py ──▶ ${PLUGIN_DATA}/active.json
                                                                           │
Antigravity 右侧边栏 (ui/app.html) ◀──(app-only MCP 轮询)──▶ server/index.mjs ──▶ transcript_full.jsonl
```

- **纯本地运行**：无联网请求、无遥测上报、无需任何 API Key。
- **兼容性说明**：本插件依赖当前版本 Antigravity 的本地 `transcript_full.jsonl` 日志结构（`USER_INPUT`、`PLANNER_RESPONSE`、`CHECKPOINT`）。若后续官方调整本地日志字段格式，需同步适配 `server/index.mjs`。

## 本地开发与构建

```bash
npm install
npm run build:ui
```

修改 `server/index.mjs` 或重新构建 `ui/app.html` 后，在 Antigravity 中重载该 MCP 服务并重新打开 **Cache Monitor** 面板即可生效。

## 开源协议

[MIT](./LICENSE)
