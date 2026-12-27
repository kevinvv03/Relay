<p align="center">
  <img src="assets/relay.png" alt="Relay" width="88">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>让多个 Agent 分头思考、独立审查，在同一份代码上核对结果。</strong>
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0"><img alt="Relay v0.4.0" src="https://img.shields.io/badge/Relay-v0.4.0-6045d6"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/check.yml"><img alt="Offline checks" src="https://github.com/kevinvv03/Relay/actions/workflows/check.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml"><img alt="Build Mobile Android APK" src="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml"><img alt="Verify release downloads" src="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml/badge.svg"></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-34628a" alt="AGPL-3.0-only"></a>
</p>

<p align="center">
  <strong>中文</strong> · <a href="../README.en.md">English</a> ·
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0">版本说明</a> ·
  <a href="../CHANGELOG.md">更新记录</a>
</p>

Relay 是一款本地运行的 AI 协作工作区。把 Codex、Antigravity 或模型 API 加入同一个群聊，给每个成员分配角色和权限。你可以只让大家讨论方案，也可以让开发者在独立 Git 工作树里改代码，再请另一位成员审查。

![团队协作中，三位成员分别讨论如何防止导出文件时覆盖原件](assets/group-chat.png)

## 下载 v0.4.0

| 平台 | 下载与校验 | 安装方式 |
| --- | --- | --- |
| macOS · Apple Silicon | [Relay-0.4.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg.sha256) | 退出旧版，打开磁盘映像，把 Relay.app 拖入「应用程序」并替换旧版。 |
| macOS · 同一应用 | [Relay-0.4.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip.sha256) | 解压后安装，与 DMG 二选一。 |
| Android · API 24 及以上 | [Relay-Mobile-v0.4.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk.sha256) | 独立预览包，内置应用代码，无需电脑运行 Metro。 |
| Web · 自行部署 | [Relay-Web-v0.4.0.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip.sha256) | 解压并将包含 `index.html` 的目录作为 HTTPS 站点根目录。局域网扫码无需下载此包。 |

**分发状态**　macOS 预览包使用本机临时签名，未经 Apple 公证。Android 使用测试签名。本版未提供 iOS 安装包，可用手机浏览器连接电脑。移动截图和浏览器检查均来自 Web 版，未做手机实机验收。

把安装包和对应的 `.sha256` 放在同一目录。以 Mac 磁盘映像为例，校验结果应为 `OK`。

```sh
shasum -a 256 -c Relay-0.4.0-arm64.dmg.sha256
```

## 第一次使用

1. 在首页点「管理连接」，或进入「设置 → Agent 连接」。检测本机工具，或添加模型 API。连接显示已检测到时，按提示验证一次对话。
2. 新建私聊即可单独提问。新建群聊时为成员选择连接和角色。要修改项目，选择有提交记录的 Git 仓库根目录，配置有写入权限的开发者和独立审查者。
3. 在消息框下方选择模式。想先听意见，可以切到「团队协作」，输入 **你们谈谈对导出文件时保护原文件的看法**，核对参与者后发送。

| 目的 | 模式 | 发送后会发生什么 |
| --- | --- | --- |
| 问一位成员 | 对话 | 用 `@成员` 指定回复者。引用和代码块里的点名不会派发任务。 |
| 请团队给建议 | 团队协作 | 集体征询意见可免 @。用 `/讨论` 明确要求逐一发言，点名可限定范围。用 `/分工` 让负责人拆解任务并汇总。 |
| 检查已有改动 | 仅审查 | 预览并确认当前差异后，只读审查这份快照。 |
| 开发并独立复核 | 修复与复审 | 在隔离工作树交付，逐项核实阻塞意见，返修后另开只读会话复审。 |

<p align="center">
  <img width="49%" src="assets/workspace.png" alt="首页可以新建群聊、私聊或管理连接">
  <img width="49%" src="assets/group-chat-dark.png" alt="深色主题中的四种协作模式">
</p>

点击左栏 Relay 或按 **⌘⇧H** 返回首页，按 **⌘K** 搜索。右键群聊或私聊可以重命名、置顶、归档或删除。归档可恢复。默认只更改 Relay，只有 Relay 新建、独占且空闲的受支持 Codex 桌面会话可以勾选同步操作。私聊指令也在列表菜单中，本地保留历史，发送给模型的内容受请求容量限制。

## 审查与验收

已有 Codex 会话时，可以按 [MCP 接入说明](../integrations/codex/SETUP.md) 调用 `request_review`。在桌面核对需求和允许分享的差异片段。批准后才会发起审查，报告返回原会话。中断后用同一请求标识和原文重试。

![修复与复审的交付、阻塞核实、复审和验收流程](assets/collaboration-context.svg)

- **选择基线**　修复任务从 Git `HEAD` 开始，原目录未提交的修改不会带入。只想检查这些修改时，请选「仅审查」。
- **处理分歧**　开发者逐条给出证据和方案，审查者独立确认或撤回误报。开发者不能自行核销阻塞。证据不足或两轮后仍有分歧会暂停。新任务默认最多自动返修两次。
- **确认版本**　修复任务需审查通过，并登记同一版本的测试通过记录或免测理由。环境故障、未执行都不算通过。文件变化后需重新核验，验收后由你自行集成工作树。

## 可以连接哪些 Agent

下表列出[兼容性记录](../config/agent-compatibility.json)中的验证范围。其他版本以本机检测和实际连接结果为准。各接入方式的能力见[适配器声明](../apps/desktop/src/relayd/adapters/manifests.ts)。

| 连接 | 已有证据与使用条件 |
| --- | --- |
| Codex 桌面端 0.180.0 | App Server 握手和真实对话已验证。 |
| Codex CLI 0.179.0 | 已验证修改、测试、只读审查交接和验收。 |
| Antigravity 桌面端 2.43.1 | 已验证群聊续聊、私聊、隔离工作树开发和 Codex 独审。新项目或工作树可能需要在 Automations 单独启用，[查看接入步骤](../integrations/antigravity/README.md)。 |
| ZCode 桌面端 4.1.2 / CLI 0.18.3、DeepSeek Harness 0.3.0-rc.3 | 已检测到工具或核对命令参数。模型、登录和实际对话需要在设备上单独验证。 |
| Antigravity CLI、ACP、兼容 API | 提供适配器。ACP 通过握手协商能力，API 支持 OpenAI Chat Completions 和 Anthropic Messages。 |

[桌面连接预设](../apps/desktop/src/renderer/app/AgentsPanel.tsx)包含 DeepSeek、OpenAI、Anthropic、Gemini、Kimi、通义千问、OpenRouter 和本机 Ollama，也可以填写自定义地址。在「角色与提示词」中可新建角色、设置读写权限和指令。私聊支持切换模型、粘贴或拖入图片，图片能否发送取决于连接能力。

<p align="center">
  <img width="49%" src="assets/settings.png" alt="设置中的角色与提示词">
  <img width="49%" src="assets/remote-control.png" alt="手机远程控制和写入权限均默认关闭">
</p>

## 在手机上使用

**直接聊天**　打开「与模型对话 → 添加模型连接」，确认服务地址、模型和自己的 API 密钥。请求从手机发给所选服务商，无需扫码或电脑在线。原生应用用 SecureStore 保存密钥，HTTPS 网页只在内存中保留到刷新，服务商须允许浏览器跨域访问。

**控制电脑**　在 Mac「设置 → 手机远程控制」选择「局域网 → 浏览器扫码」，用系统相机打开链接。电脑须保持在线。局域网使用明文 HTTP，仅限同一可信 Wi-Fi。邀请五分钟内限用一次，网页授权最长八小时，可随时撤销。Android 在局域网也请使用浏览器扫码。

发起「修复与复审」和「团队协作」须在桌面额外允许修改本地代码。跨网络使用[加密连接](../services/cloud-relay/README.md)时须配置可用服务，配对链接不要分享。跨网浏览器扫码还需配置受信任的 HTTPS 网页，本版 Mac 包未内置该地址。

<p align="center">
  <img width="30%" src="assets/mobile-start.png" alt="手机网页首页的两个入口">
  <img width="30%" src="assets/mobile-model.png" alt="独立聊天的模型连接设置">
  <img width="30%" src="assets/mobile-desktop.png" alt="通过加密配对链接连接电脑">
</p>

<sub>桌面图来自 v0.4.0 安装版和隔离的示例对话。手机图来自本版 Web 发布包在 Chrome 手机视口中的实际页面。</sub>

## 架构与构建

![桌面工作区、手机远控和独立聊天的数据路径](assets/engine.svg)

[桌面主进程](../apps/desktop/src/main/index.cts)通过本机 Unix 套接字调用 [relayd](../apps/desktop/src/relayd)。Node.js 24 进程管理任务和 SQLite 数据库。手机远控只开放[指定操作](../apps/desktop/src/relayd/remoteRpcPolicy.ts)，独立聊天则由[移动客户端](../apps/mobile/src/services/providerChat.ts)直接请求服务商。

在 macOS 或 Linux 上准备 Node.js 24、pnpm 10.34.5、Python 3.12 和 uv 0.12.7。在仓库根目录运行以下命令。

```sh
make bootstrap
make check
```

在 Apple Silicon Mac 上可继续执行 `make package-macos` 和 `make test-desktop`。移动端在 `apps/mobile` 下运行 `npm install`、`npm run typecheck` 和 `npm run export:web`。[Android 构建流程](workflows/mobile-android.yml)使用 JDK 17。

## 反馈与许可

请在 [Issues](https://github.com/kevinvv03/Relay/issues) 提供版本、系统、复现步骤和脱敏日志，移除密钥与配对链接。提交 PR 前运行 `make check`。

Copyright © 2026 kevinvv03 · [AGPL-3.0-only](../LICENSE)
