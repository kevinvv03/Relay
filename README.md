<p align="center">
  <img src=".github/assets/relay.png" width="96" height="96" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Different Agents. One Continuous Workflow.</strong><br>
  面向研发者的桌面端 AI 群聊协作工作台：连接本机 Coding Agent 或大模型 API，为成员分配角色，通过 <code>@</code> 点名、流式对话与自主审查交接完成复杂研发任务，并支持手机端远程控制与直连私聊。
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.2.0"><img src="https://img.shields.io/badge/release-v0.2.0-6549e9" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Android%20%7C%20iOS%20%7C%20PWA-1f2937" alt="Platform">
  <img src="https://img.shields.io/badge/runtime-Electron%20%2B%20Node.js%2024%20%7C%20Expo-339933" alt="Runtime">
</p>

<p align="center">
  <strong>中文</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="#界面预览">界面预览</a> ·
  <a href="#功能特性">功能特性</a> ·
  <a href="#支持的-agent">支持的 Agent</a> ·
  <a href="#移动端">移动端</a> ·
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
  <img src=".github/assets/settings.png" width="49%" alt="设置中心与本机 Agent 自动检测">
</p>

<p align="center">
  <img src=".github/assets/remote-control.png" width="70%" alt="手机远程控制设置（默认关闭）">
</p>

## 功能特性

- **三栏式团队群聊体验** — 左侧会话列表（放大版 Relay 图标、清晰加粗的「群聊 / 私聊」分组与 `+` 按钮、独立彩色群头像、会话置顶、最新摘要与时间、`⌘ K` 搜索、Codex 式 `⌘ B` 隐藏/展开侧栏）、中间开放式消息流（无外层大卡片、连续发言自动合并头像、引用跳转、`@` 紫标高亮）、右侧可水平折叠的群成员列表（`⌘ \` 一键收起/展开整栏，成员区支持小三角折叠）与群文件面板。
- **输入框多模态与模型切换** — 支持选择、粘贴或拖拽图片进入群聊与私聊（缩略图预览、灯箱放大、OpenAI `image_url` 与 Anthropic `base64` 协议透传）；输入框工具栏内置向上弹出的模型选择器（含供应商图标、搜索与深色模式适配）。
- **服务商图标与本地用户资料** — API 服务商成员自动匹配内置本地 SVG 品牌图标（DeepSeek / OpenAI / Anthropic / Gemini / Kimi / 通义千问 / OpenRouter / Ollama），无外部 CDN 依赖；桌面原生应用自动提取 `.app` 内置图标；支持在「设置 → 个人资料」自定义本地用户昵称与头像（预设或本地上传压缩保存）。
- **独立私聊与多服务商 API 直连** — 支持创建独立 1v1 私聊，兼容 OpenAI（`/chat/completions`，支持 DeepSeek `reasoning_content` 思考过程展示）和 Anthropic（`/v1/messages`）协议，内置官方与自定义中转预设、一键拉取模型与分层连通性诊断。
- **交付物抽屉与审查卡片** — 长篇 Markdown 文档与 `git diff` 自动整理为可下载附件卡片并同步至右栏「群文件」，点击在右侧抽屉预览；内部审查 JSON 解析为 `ReviewCard` 并默认折叠原始输出。
- **Codex 式设置中心与多主题** — 个人资料（置顶）、Agent 连接（本机检测按「已接入 / 可接入 / 未检测到」分组并支持网格对齐）、角色与提示词、手机远程控制、外观与主题（跟随系统 / 浅色 / 深色）与通用说明统一收敛至底部设置入口。
- **多 Agent 群聊协作与 ACP 标准适配器** — 在同一个群聊内接入多个真实 Agent（含通用 `acp_stdio` 标准协议适配器，通过 `initialize` 握手协商能力、响应 `session/request_permission` 并追踪未知事件漂移，降低宿主升级带来的脆性）。
- **内置与自定义角色库** — 内置 6 个基础角色（方案设计者、方案评审者、开发者、代码评审者、测试工程师、通用成员），支持自定义角色；提示词支持**默认 / 增量补充 / 覆盖**三种模式，并可按群聊单独覆写。
- **自主交接与团队协作（GoalPipeline / TeamPipeline）** — 参考 AgentScope 2.x 协作设计：
  - **修复并审查（`GoalPipeline`）**：通过统一 `PipelineArtifact` 传递 `git diff`、工作区文件与执行摘要，使用 `[system-reminder]` 包装阻塞项返修，并在 `ephemeral: true` 无历史只读线程中复核；所有步骤与产物持久化至 `run_steps` 表；只读回合前后校验 `git status --porcelain` 快照防越界（ACP 同时自动拒绝写权限请求）。
  - **团队协作（`TeamPipeline`）**：在模式菜单切换「团队协作」，由 Leader 拆解任务并按白名单派发（上限 6 次）给群成员在隔离上下文执行，最后仅把各成员最终结果与产物（**results-only**）交回 Leader 汇总，适合 PPT/文档/调研等多角色任务。
- **手机远程控制（默认关闭）** — 采用 Codex 风格极简连接页与居中本地离线二维码弹窗（`QrCodeSvg`）：支持**云端端到端加密隧道**（默认，经 Cloudflare 零知识 WebSocket 中继转发 **AES-256-GCM** 密文，手机端通过 `expo-camera` 扫码或粘贴 `relay://pair?...` 一键配对；支持自定义中继地址）与**局域网直连**（6 位一次性配对码）两种模式。严格限制在白名单 RPC（群聊查看、发送与暂停/恢复/终止/验收），桌面端 API Key 永不泄露；远程写代码任务（`repair_review` 与 `team` 模式）默认关闭，需桌面端显式开启。
- **轻量、开箱即用** — 桌面端直接复用 Electron 内置 Node.js 24（`node:sqlite` + 私有 `0600` Unix Domain Socket），不捆绑独立 Python 运行时。

## 支持的 Agent

| 类型 | 接入方式 | 会话复用 | 流式输出 | 兼容等级 | 说明 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Codex 原生应用** | App Server JSON-RPC（Unix Socket） | ✅ | ✅ | `verified` | 自动复用托管 Daemon 登录状态与配置 |
| **Codex CLI** | `codex exec --json` / `resume` | ✅ | ✅ | `verified` | 隔离沙箱支持 `workspace-write` 与 `read-only` |
| **Antigravity 原生应用** | Sidecar `agentapi` + 取消 Hook | ✅ | — | `observed` | 需在注入 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN` 的 Sidecar 环境运行 |
| **Antigravity CLI (`agy`)** | CLI stdio | — | ✅ | `unverified` | 自动扫描 `PATH` 与常见安装目录 |
| **ZCode 原生应用** | 内置 `glm/zcode.cjs` | ✅ | ✅ | `observed` | 自动提取 `.app` 图标；只读审查映射 `--mode plan`，写任务映射 `--mode edit` |
| **ZCode CLI (`zcode`)** | CLI stdio（`-p` / `--cwd`） | ✅ | ✅ | `observed` | 自动扫描 `PATH` 与 `.app` 内置 CLI |
| **DeepSeek Harness 原生应用** | 内置 `runtime/cli/bin/dsh` | ✅ | ✅ | `observed` | 自动提取 `.app` 图标；经 `dsh headless -` stdin 传递提示词 |
| **DeepSeek Harness CLI (`dsh`)** | CLI stdio（`headless`） | ✅ | ✅ | `observed` | 自动扫描 `PATH` 与 `.app` 内置 CLI |
| **ACP 标准 Agent (`acp_stdio`)** | ACP JSON-RPC stdio（`initialize` / `session/*`） | 握手协商 | ✅ | `observed` | 支持任意兼容 Agent Client Protocol 的宿主；只读模式自动拒绝写权限请求并追踪未知事件漂移 |
| **OpenAI / Anthropic 兼容 API** | HTTP + SSE（自动回退 JSON） | — | ✅ | — | 内置 DeepSeek、OpenAI、Anthropic、Gemini、Kimi、通义千问、OpenRouter、Ollama 与自定义中转预设，支持图片多模态、拉取模型与加密 API Key |

> **已知能力缺口：Antigravity 原生应用工作目录限制**  
> 上游 `agentapi new-conversation` 目前仅支持 `--model`、`--title`、`--profile`，**不支持传入 `--workspace` / `--cwd`**，因此自动新建会话会默认继承启动 Relay 时的 Antigravity 宿主窗口目录。
> - **只读 / 普通对话场景**：Relay 会放行会话复用，并在提示词中显式传入目标项目绝对路径，确保可以跨目录阅读与分析。
> - **可写场景（如开发者 `repair_review`）**：Relay 会严格校验目录匹配（并在新建会话返回后立即检查、拒绝落盘错配 `session_id`），防止误改到宿主仓库。如需跨目录写代码，请在目标项目窗口打开 Antigravity 会话并绑定其 `Session ID`，或将该角色切换为 **Codex 原生应用 / Codex CLI**（支持按群聊显式传入工作目录）。

## 移动端

`apps/mobile/` 提供基于 **Expo + React Native + TypeScript** 的独立移动端应用：

- **远程群聊控制**：支持两种配对方式——**全球加密连接**（推荐：使用 `expo-camera` 原生相机直接扫描桌面端二维码，或粘贴 `relay://pair?...` 链接，经 **WSS + AES-256-GCM** 零知识云中继全球直连，无需同一 Wi-Fi 或 VPN；Web PWA 保留粘贴链接入口）与**局域网直连**（扫码或输入 6 位一次性配对码）。配对后可查看已脱敏的群聊消息、发送普通对话或 `@` 指令并执行暂停 / 恢复 / 终止 / 验收。默认仅允许只读/对话，`repair_review` 与 `team` 模式需桌面端显式开启。
- **直连 API Key 私聊**：原生端（iOS / Android）通过 `expo-secure-store` 分条加密保存个人 API Key；Web PWA 版仅保留在当前会话内存中（不写入 `localStorage`），刷新后清除。
- **传输安全提示**：局域网直连模式使用明文 HTTP（无 TLS），Android 默认禁用全局明文流量（`usesCleartextTraffic: false`），建议仅在可信 Wi-Fi 或配合 Tailscale、WireGuard、SSH 隧道使用；跨网络访问建议使用桌面端云端端到端加密模式。

## 下载与安装

最新正式预构建版本可前往 [Releases（v0.2.0）](https://github.com/kevinvv03/Relay/releases/tag/v0.2.0) 直接下载。

### macOS（Apple Silicon，M 系列芯片）

| 文件 | 大小 | SHA-256 |
| :--- | :--- | :--- |
| [Relay-0.2.0-arm64.dmg][dmg] | 127 MB | `7d5a164862bea3bf5e02a47d5514f4eae5e027347b40ca5f6ca2506d5a8a1751` |
| [Relay-0.2.0-arm64.dmg.sha256][dmg-sha] | — | DMG 校验文件 |
| [Relay-0.2.0-arm64.zip][zip] | 116 MB | `4f9e7deb2ea7185879c1a13ecb793358af594deeec6f80fd11dd97cf6a9360d8` |
| [Relay-0.2.0-arm64.zip.sha256][zip-sha] | — | ZIP 校验文件 |

[dmg]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg
[dmg-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg.sha256
[zip]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip
[zip-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip.sha256

> 当前安装包使用临时 ad-hoc 签名，未经 Apple Developer ID 公证。若首次打开提示“无法验证开发者”，请在终端执行：
> ```sh
> xattr -dr com.apple.quarantine /Applications/Relay.app
> ```

### Android（APK）

| 文件 | 大小 | SHA-256 |
| :--- | :--- | :--- |
| [Relay-Mobile-v0.2.0.apk][apk] | 143 MB | `88a08a3453acf7fa2d2df86d9081c5911ad5d5144aaa4c2d81ad238e93dde875` |
| [Relay-Mobile-v0.2.0.apk.sha256][apk-sha] | — | APK 校验文件 |

[apk]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk
[apk-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk.sha256

> 说明：该 APK 由 GitHub Actions `.github/workflows/mobile-android.yml` 构建（`app-debug.apk` 测试签名包，暂未上架 Google Play）。如需最新开发构建，也可在 Actions 页面下载 `relay-mobile-android-debug-apk` 与 `relay-mobile-pwa-web` 产物。

### iOS（TestFlight / EAS / PWA）

- 签名 `.ipa` 安装包或 TestFlight 分发需要付费 Apple Developer 账号与 macOS / EAS 构建环境：先在 `apps/mobile/` 下执行 `eas init` 绑定 `projectId`，再运行 `npx eas build --platform ios --profile preview`。
- 无需付费签名时，可将 `relay-mobile-pwa-web` 静态包部署到 Cloudflare Pages 等静态托管服务，再通过 iOS Safari「添加到主屏幕」作为 PWA 使用。

## 快速上手

1. 点击左下角 **设置 → Agent 连接 → 本机检测**，接入本机已安装的 Codex / Antigravity / ZCode / DeepSeek Harness 原生应用与 CLI，或手动添加 API 服务商。
2. （可选）在 **设置 → 个人资料** 中点击编辑昵称或更换头像；在 **角色与提示词** 中调整角色提示词；在 **外观与主题** 中切换浅色 / 深色 / 跟随系统；在 **手机远程控制** 中点击 **添加**，用手机扫码即可建立全球端到端加密连接。
3. 点击左侧「群聊」或「私聊」旁的 `+` 按钮创建会话；悬停会话项可置顶，按 `⌘ B` 或点击左上角侧栏图标可收起/展开侧边栏。
4. 在输入框输入 `@` 选择成员发送消息；通过输入框工具栏的模式下拉菜单切换到 **修复并审查**，即可体验开发 → 自动捕获差异 → 独立只读审查 → 人工验收闭环。

## 架构概览

### 协同编排与上下文工程

![Relay 协同编排与上下文工程架构图](.github/assets/collaboration-context.svg)

| 会话 / 阶段 | 生命周期 | 传递什么内容 | 什么时候清空 / 隔离 |
| :--- | :--- | :--- | :--- |
| **开发者主会话**（`ephemeral: false`） | 保留 `sessionId` | 首轮：`systemPrompt` + 原始需求；返修轮：原始需求 + 上轮 `blocking[]` 阻塞清单（不塞整段审查正文） | 宿主会话失效触发 `session.fallback` 时自动清空并重开；切换工作区或重置成员时清空 |
| **独立只读审查**（`ephemeral: true`） | 每轮新建无历史线程 | 用户原始需求 + `PipelineArtifact`（`git diff` / 产出文件 / 截断摘要）+ 强制 JSON `verdict` 约束 | **每次 `review_once` 或 `repair_review` 复审强制清空历史**，不读/不写 `member.sessionId`；前后对比 `git status --porcelain` 检测越界修改 |
| **团队协作**（`TeamPipeline`） | Leader 规划 → 专员隔离执行 → Leader 汇总 | 规划阶段传需求与成员清单；执行阶段传原始需求与子任务；汇总阶段执行 **results-only**（仅传各成员 ≤1500 字最终结果与产物） | 每个子任务与汇总均为 `ephemeral: true` 无历史线程，彻底避免专员过程日志污染 Leader |
| **1v1 私聊**（`direct.ts`） | 按线程独立持久化 | `systemPrompt` + 最近 `context_limit` 条消息 + 图片多模态内容 | 新建线程时独立隔离，不污染群聊 `sessionId` |
| **群聊普通对话**（`chat`） | 成员连续会话 | `@` 命中成员的 `roleSpec` + 本条消息 + 可选图片 | 仅在切换工作区 / 重置成员或会话失效时清空 |

### 运行时分层

![Relay 基础架构图](.github/assets/engine.svg)

- **桌面端**：Electron + React + TypeScript（`apps/desktop/src/renderer/`），三栏式群聊布局与可收起群成员/群文件面板，统一 CSS Design Tokens（`tokens.css`）。
- **后台服务 (`relayd`)**：运行在 Electron 内置 Node.js 24（`ELECTRON_RUN_AS_NODE=1`），经私有 Unix Domain Socket 提供 JSON-RPC 2.0 服务，退出时自动终止活跃子进程，重启时自动收敛遗留任务。
- **远程桥接与端到端加密隧道 (`remoteBridge.ts` / `relayTunnelClient.ts` / `e2ee.ts`)**：默认关闭；局域网模式通过一次性配对码换取 SHA-256 哈希存储的设备 Bearer Token，云端模式由桌面端出站连接 WebSocket 中继并使用 **AES-256-GCM** 端到端加密传输（`relay://pair?...` 配对链接分发房间密钥）；两种模式共用严格的 `REMOTE_RPC_ALLOWLIST` 与 `allowRemoteWrite` 门控。
- **零知识云中继 (`services/cloud-relay/`)**：基于 Cloudflare Workers + SQLite Durable Objects 的轻量 WebSocket 中继服务，仅在 `host` 与 `client` 间转发不透明密文帧（禁止 `client → client` 广播），强制校验房间 ID、256 KiB 帧上限与单房最大 7 个客户端，不解密、不存储、不记录业务内容；自建部署说明见 [`services/cloud-relay/README.md`](services/cloud-relay/README.md)。
- **移动端 (`apps/mobile/`)**：独立 Expo + React Native + TypeScript 工程（已从根 `pnpm-workspace.yaml` 隔离），支持 Android / iOS / Web PWA。
- **存储与安全**：`node:sqlite`（WAL 模式）保存群聊、私聊、消息、角色、执行状态与已配对设备；密钥独立存储于系统安全存储（Electron `safeStorage` / Expo `SecureStore`）。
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

提交问题请前往 [Issues](https://github.com/kevinvv03/Relay/issues)，并附上系统版本、芯片/设备类型、复现步骤及脱敏日志。提交 PR 前请确保通过 `make check`，并在描述中说明改动范围与验证结果。

## 许可证与版权

Copyright (C) 2026 kevinvv03

本项目采用 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 开源许可证，完整条款见 [LICENSE](LICENSE)。

- 你可以自由使用、研究、修改和分发本软件，但**必须保留原始版权与许可证声明**。
- 任何基于本项目的衍生作品，或**通过网络向用户提供服务（包括修改并部署 `services/cloud-relay/`）**，均须在 AGPL-3.0 协议下公开对应的完整源代码。
- 本软件按“现状”（AS IS）提供，不附带任何明示或暗示的担保。
- 第三方依赖（Electron、React、Expo 等）与用户接入的外部 Agent / 模型服务仍受其各自许可证与服务条款约束。
