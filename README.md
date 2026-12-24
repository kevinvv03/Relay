<p align="center">
  <img src=".github/assets/relay.png" width="96" height="96" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Different Agents. One Continuous Workflow.</strong><br>
  面向研发者的桌面端 AI 群聊协作工作台：连接本机 Coding Agent 或大模型 API，为成员分配角色，通过 <code>@</code> 点名、流式对话与自主审查交接完成复杂研发任务。
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.1.0-preview"><img src="https://img.shields.io/badge/release-v0.1.0--preview-6549e9" alt="Release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20arm64-1f2937" alt="Platform">
  <img src="https://img.shields.io/badge/runtime-Electron%20%2B%20Node.js%2024-339933" alt="Runtime">
</p>

<p align="center">
  <a href="#界面预览">界面预览</a> ·
  <a href="#功能特性">功能特性</a> ·
  <a href="#支持的-agent">支持的 Agent</a> ·
  <a href="#下载与安装">下载与安装</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#架构概览">架构概览</a> ·
  <a href="#从源码构建">从源码构建</a>
</p>

---

## 界面预览

![Relay 三栏群聊协作界面（浅色模式）](.github/assets/group-chat.png)

<p align="center">
  <img src=".github/assets/group-chat-dark.png" width="49%" alt="深色模式群聊界面">
  <img src=".github/assets/settings.png" width="49%" alt="设置中心">
</p>

## 功能特性

- **三栏式团队群聊体验** — 左侧会话列表（独立彩色群头像、最新摘要与时间、`⌘ K` 搜索）、中间开放式消息流（无外层大卡片、连续发言自动合并头像、引用跳转、`@` 紫标高亮）、右侧可收起群成员与群文件面板（窗口较小时自动收起）。
- **本地 3D 角色头像与状态感知** — 每位成员按 `memberId` 确定性绑定独立本地 3D 卡通头像与真实状态圆点（可用 / 执行中 / 等待 / 异常 / 离线），告别重复模型图标。
- **交付物抽屉与审查卡片** — 长篇 Markdown 文档与 `git diff` 自动整理为可下载附件卡片并同步至右栏「群文件」，点击在右侧抽屉预览；内部审查 JSON 解析为 `ReviewCard` 并默认折叠原始输出。
- **Codex 式设置中心与多主题** — Agent 连接、角色与提示词、外观与主题（跟随系统 / 浅色 / 深色）与通用说明统一收敛至底部设置入口。
- **多 Agent 群聊协作** — 在同一个群聊内接入多个真实 Agent，绑定项目 Git 目录，通过 `@` 补全候选浮层精确指派成员。
- **内置与自定义角色库** — 内置 6 个基础角色（方案设计者、方案评审者、开发者、代码评审者、测试工程师、通用成员），支持自定义角色；提示词支持**默认 / 增量补充 / 覆盖**三种模式，并可按群聊单独覆写。
- **自主交接与只读审查** — `repair_review` 模式下，开发者完成后自动捕获真实 `git diff` 交由独立只读无历史审查线程复核；支持多轮退回返修、暂停、恢复、终止与人工验收。
- **会话复用与流式渲染** — 同一群聊 `@` 同一 Codex 成员自动复用持久化会话（失效自动回退新会话）；支持 180 秒空闲超时 + 15 分钟总上限；流式输出配零依赖 XSS 安全 Markdown 渲染（标题、表格、引用、带复制按钮的代码块）。
- **原生应用自动检测与安全存储** — 自动发现本机原生桌面应用与 CLI，提取对应图标并显示版本兼容等级；API Key 通过 Electron `safeStorage` 加密存储，仅按目标群成员最小范围解密传递。
- **轻量、开箱即用** — 直接复用 Electron 内置 Node.js 24（`node:sqlite` + 私有 `0600` Unix Domain Socket），不捆绑独立 Python 运行时。

## 支持的 Agent

| 类型 | 接入方式 | 会话复用 | 流式输出 | 说明 |
| :--- | :--- | :---: | :---: | :--- |
| **Codex 原生应用** | App Server JSON-RPC（Unix Socket） | ✅ | ✅ | 自动复用托管 Daemon 登录状态与配置 |
| **Codex CLI** | `codex exec --json` / `resume` | ✅ | ✅ | 隔离沙箱支持 `workspace-write` 与 `read-only` |
| **Antigravity 原生应用** | Sidecar `agentapi` + 取消 Hook | ✅ | — | 需在注入 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN` 的 Sidecar 环境运行 |
| **Antigravity CLI (`agy`)** | CLI stdio | — | ✅ | 自动扫描 `PATH` 与常见安装目录 |
| **OpenAI / Anthropic 兼容 API** | HTTP + SSE（自动回退 JSON） | — | ✅ | 内置 DeepSeek、OpenAI、Anthropic、Gemini、Kimi、通义千问、OpenRouter、Ollama 与自定义中转预设，支持拉取模型与加密 API Key |

> **已知能力缺口：Antigravity 原生应用工作目录限制**  
> 上游 `agentapi new-conversation` 目前仅支持 `--model`、`--title`、`--profile`，**不支持传入 `--workspace` / `--cwd`**，因此自动新建会话会默认继承启动 Relay 时的 Antigravity 宿主窗口目录。
> - **只读 / 普通对话场景**：Relay 会放行会话复用，并在提示词中显式传入目标项目绝对路径，确保可以跨目录阅读与分析。
> - **可写场景（如开发者 `repair_review`）**：Relay 会严格校验目录匹配（并在新建会话返回后立即检查、拒绝落盘错配 `session_id`），防止误改到宿主仓库。如需跨目录写代码，请在目标项目窗口打开 Antigravity 会话并绑定其 `Session ID`，或将该角色切换为 **Codex 原生应用 / Codex CLI**（支持按群聊显式传入工作目录）。

## 下载与安装

### macOS（Apple Silicon，M 系列芯片）

| 文件 | 大小 | SHA-256 |
| :--- | :--- | :--- |
| [Relay-0.1.0-arm64.dmg][dmg] | 127 MB | `927c8adcd73918ce789f832fe6ea8f2a25885ae865662ff6fca3c17fdfb8e557` |
| [Relay-0.1.0-arm64.dmg.sha256][sha] | — | 校验文件 |

[dmg]: https://github.com/kevinvv03/Relay/releases/download/v0.1.0-preview/Relay-0.1.0-arm64.dmg
[sha]: https://github.com/kevinvv03/Relay/releases/download/v0.1.0-preview/Relay-0.1.0-arm64.dmg.sha256

> 当前预览包使用临时 ad-hoc 签名，未经 Apple Developer ID 公证。若首次打开提示“无法验证开发者”，请在终端执行：
> ```sh
> xattr -dr com.apple.quarantine /Applications/Relay.app
> ```

Intel Mac、Windows 与 Linux 目前仅提供源码查阅，暂未发布预编译安装包。

## 快速上手

1. 点击左下角 **设置 → Agent 连接 → 本机检测**，接入本机已安装的原生应用 / CLI，或手动添加 OpenAI 兼容 API。
2. （可选）在 **设置 → 角色与提示词** 中调整内置角色提示词模式或创建自定义角色；在 **外观与主题** 中切换浅色 / 深色 / 跟随系统。
3. 点击左侧 `+` 或新建图标创建群聊，选择项目目录并在弹窗内直接添加 AI 成员、绑定 Agent 与分配角色。
4. 在输入框输入 `@` 选择成员发送消息；通过输入框工具栏的模式下拉菜单切换到 **修复并审查**，即可体验开发 → 自动捕获差异 → 独立只读审查 → 人工验收闭环。

## 架构概览

![Relay 架构图](.github/assets/engine.svg)

- **桌面端**：Electron + React + TypeScript（`apps/desktop/src/renderer/`），三栏式群聊布局与可收起群成员/群文件面板，统一 CSS Design Tokens（`tokens.css`）。
- **后台服务 (`relayd`)**：运行在 Electron 内置 Node.js 24（`ELECTRON_RUN_AS_NODE=1`），经私有 Unix Domain Socket 提供 JSON-RPC 2.0 服务，退出时自动终止活跃子进程，重启时自动收敛遗留任务。
- **存储与安全**：`node:sqlite`（WAL 模式）保存群聊、消息、角色与执行状态；密钥独立存储于系统安全存储（`safeStorage`）；本机请求自动注入 `NO_PROXY=127.0.0.1,localhost`。
- **协议与适配器层**：`apps/desktop/src/relayd/transports/`（JSON-RPC、HTTP+SSE、ACP）与 `adapters/`（能力清单、Codex CLI JSONL 解析器、标准 `-c mcp_servers.*` 参数工具及脱敏 Fixture 回放测试）。
- **兼容矩阵**：`config/agent-compatibility.json` 记录各 Agent 版本的验证等级（`verified` / `observed` / `unverified`）。

## 从源码构建

环境要求：Apple Silicon Mac、Xcode Command Line Tools、Node.js 24.x、pnpm 10.34.5、uv 0.12.7（仅用于离线契约检查与构建脚本，不打包进安装包）。

```sh
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

执行本机 Agent 健康检查（构建后可用）：

```sh
node scripts/agent-health-check.mjs
```

生成分发归档并运行桌面端回归测试：

```sh
make archive-macos
```

## 反馈与贡献

提交问题请前往 [Issues](https://github.com/kevinvv03/Relay/issues)，并附上 macOS 版本、芯片类型、复现步骤及脱敏日志。提交 PR 前请确保通过 `make check`，并在描述中说明改动范围与验证结果。
