<p align="center">
  <img src=".github/assets/relay.png" width="96" height="96" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Different Agents. One Continuous Workflow.</strong><br>
  面向研发者的桌面端 AI 群聊协作工作台：连接本机 Coding Agent 或大模型 API，通过 <code>@</code> 点名、自主审查交接与团队协作完成复杂任务，并支持手机端端到端加密远程控制。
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

- **三栏式 AI 群聊与私聊** — 支持群聊置顶、搜索（`⌘ K`）、侧栏与右栏独立折叠（`⌘ B` / `⌘ \`）、引用回复与 `@` 点名，内置 1v1 独立私聊。
- **多模态输入与便捷模型切换** — 支持选择、粘贴或拖拽图片对话，输入框内置带供应商图标的模型选择器，长篇文档与 `git diff` 自动汇总至右侧群文件抽屉。
- **灵活的角色与提示词库** — 内置 6 个研发角色并支持自定义角色，提示词支持「默认 / 增量补充 / 覆盖」三种模式，可按群聊单独覆写。
- **修复并审查闭环** — 开发者完成修改后自动捕获改动差异，在无历史只读线程中独立复核；发现阻塞项自动携带反馈返修，最终由人工验收。
- **团队协作模式** — 由 Leader 拆解任务并派发给隔离上下文的各成员并行处理，汇总阶段仅回传各成员最终结果，适合文档、方案与调研等多角色任务。
- **多服务商与标准协议接入** — 内置 DeepSeek、OpenAI、Anthropic、Gemini、Kimi、通义千问、OpenRouter、Ollama 与自定义中转预设，兼容 ACP 标准协议 Agent，支持加密保存 API Key。
- **全球端到端加密手机遥控** — 桌面端扫码配对（默认关闭），通过 Cloudflare 零知识中继传输加密消息，无需同一 Wi-Fi 即可远程查看与控制群聊；远程写代码默认关闭，API Key 永不离开桌面端。

## 支持的 Agent

| Agent | 形态 | 会话复用 | 流式输出 | 状态 |
| :--- | :--- | :---: | :---: | :---: |
| **Codex** | 桌面应用 / CLI | ✅ | ✅ | 已实测 |
| **Antigravity** | 桌面应用 | ✅ | — | 待实测 |
| **Antigravity CLI (`agy`)** | CLI | — | ✅ | 实验性 |
| **ZCode** | 桌面应用 / CLI | ✅ | ✅ | 待实测 |
| **DeepSeek Harness** | 桌面应用 / CLI | ✅ | ✅ | 待实测 |
| **ACP 标准 Agent** | 标准协议（`acp_stdio`） | 握手协商 | ✅ | 待实测 |
| **OpenAI / Anthropic 兼容 API** | HTTP / SSE | — | ✅ | 已实测 |

> **Antigravity 桌面端说明**：上游暂不支持新建会话时指定工作目录，跨目录只读分析可正常使用；如需跨目录写代码，请先在目标目录打开会话并绑定其 `Session ID`，或切换为 **Codex**。

## 下载与安装

前往 [Releases（v0.2.0）](https://github.com/kevinvv03/Relay/releases/tag/v0.2.0) 下载最新安装包（校验值文件 `.sha256` 同步附在 Release 页面）：

| 平台 | 文件 | 大小 | 说明 |
| :--- | :--- | :--- | :--- |
| macOS (Apple Silicon) | [Relay-0.2.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg) | 127 MB | 推荐，拖入「应用程序」即可使用 |
| macOS (Apple Silicon) | [Relay-0.2.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip) | 116 MB | 免镜像解压版 |
| Android | [Relay-Mobile-v0.2.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk) | 143 MB | CI 构建的测试签名包（`app-debug.apk`），支持侧载安装 |
| iOS | — | — | 签名 `.ipa` / TestFlight 需付费 Apple Developer 账号；免费方案可将 Actions 中的 `relay-mobile-pwa-web` 托管至静态站点并通过 Safari「添加到主屏幕」使用 |

> macOS 安装包目前使用临时 ad-hoc 签名（未公证）。若首次打开提示“无法验证开发者”，请在终端执行：
> ```sh
> xattr -dr com.apple.quarantine /Applications/Relay.app
> ```

## 快速上手

1. 打开 **设置 → Agent 连接 → 本机检测**，一键接入已安装的 Agent，或手动添加 API 服务商。
2. 点击左侧「群聊」或「私聊」旁的 `+` 创建会话，为成员分配角色。
3. 输入 `@` 选择成员发起对话，或在输入框模式菜单中切换 **修复并审查 / 团队协作** 启动自动协作。
4. （可选）打开 **设置 → 手机远程控制**，点击 **添加** 用手机扫码即可建立端到端加密连接。

## 架构概览

### 协同编排与上下文工程

![Relay 协同编排与上下文工程架构图](.github/assets/collaboration-context.svg)

<details>
<summary>展开查看各阶段上下文隔离策略</summary>

| 会话 / 阶段 | 生命周期 | 传递内容 | 清空 / 隔离时机 |
| :--- | :--- | :--- | :--- |
| **开发者主会话** | 保留会话 | 首轮传原始需求；返修轮仅传原始需求与阻塞清单 | 会话失效、切换工作区或重置成员时清空 |
| **独立只读审查** | 每轮新建 | 原始需求 + `git diff`/产物摘要 + 审查 JSON 约束 | 每次复审强制新建无历史线程，前后校验工作区防越界 |
| **团队协作** | 隔离执行 | Leader 规划拆解 → 专员隔离执行 → 汇总仅传最终结果 | 每个子任务与汇总均使用无历史线程，避免日志污染 |
| **1v1 私聊** | 按线程持久化 | 角色提示词 + 最近上下文 + 图片附件 | 与群聊完全隔离 |
| **群聊普通对话** | 连续会话 | 命中成员的角色提示词 + 当前消息 + 可选图片 | 切换工作区、重置成员或会话失效时清空 |

</details>

### 运行时分层

![Relay 基础架构图](.github/assets/engine.svg)

- **桌面端与后台服务**：基于 Electron + React + TypeScript，后台复用内置 Node.js 24 与 SQLite，无需额外安装 Python 运行时。
- **移动端**：`apps/mobile/` 为独立 Expo（React Native）工程，支持 Android、iOS 与 Web PWA，密钥仅保存在系统安全存储中。
- **零知识云中继**：`services/cloud-relay/` 基于 Cloudflare Workers + Durable Objects 转发端到端加密密文，不存储也不解密业务内容，自建部署见 [`services/cloud-relay/README.md`](services/cloud-relay/README.md)。

## 从源码构建

环境要求：Apple Silicon Mac、Xcode Command Line Tools、Node.js 24.x、pnpm、uv。

```sh
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

## 反馈与贡献

提交问题请前往 [Issues](https://github.com/kevinvv03/Relay/issues)，并附上系统版本、复现步骤与脱敏日志。提交 PR 前请确保通过 `make check`。

## 许可证与版权

Copyright (C) 2026 kevinvv03

本项目采用 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 许可，完整条款见 [LICENSE](LICENSE)。任何衍生作品或修改后的网络服务（包括 `services/cloud-relay/`）均须在 AGPL-3.0 下开源。
