<p align="center">
  <img src=".github/assets/relay.png" alt="Relay" width="88">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Ask the team, inspect the diff, and accept the revision you tested.</strong>
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0"><img alt="Relay v0.4.0" src="https://img.shields.io/badge/Relay-v0.4.0-6045d6"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/check.yml"><img alt="Offline checks" src="https://github.com/kevinvv03/Relay/actions/workflows/check.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml"><img alt="Build Mobile Android APK" src="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml"><img alt="Verify release downloads" src="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml/badge.svg"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-34628a" alt="AGPL-3.0-only"></a>
</p>

<p align="center">
  <a href=".github/README.md">中文</a> · <strong>English</strong> ·
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0">Release notes</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Relay is a local workspace for coding agents and model APIs. Bring Codex, Antigravity and other connections into a group, give each member a role, and decide who can edit the project. Ask for opinions, request a review of existing changes or send a developer and an independent reviewer through a repair cycle.

![Three members discuss how to preserve the original file during export](.github/assets/group-chat.png)

## Download v0.4.0

| Platform | File and checksum | Installation |
| --- | --- | --- |
| macOS · Apple Silicon | [Relay-0.4.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg.sha256) | Quit Relay. Open the disk image and drag Relay.app to Applications, replacing the old copy. |
| macOS · same app | [Relay-0.4.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip.sha256) | Alternatively, extract the ZIP and move the app to Applications. |
| Android · API 24+ | [Relay-Mobile-v0.4.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk.sha256) | Standalone preview with the app bundle included. No Metro server required. |
| Web · self-hosted | [Relay-Web-v0.4.0.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip.sha256) | Serve the extracted directory containing `index.html` at the root of an HTTPS site. LAN pairing already includes the browser client. |

The macOS preview has an ad hoc signature and has not been notarized by Apple. The Android preview uses a test signing key. There is no iOS installer in this release. A mobile browser can control the desktop. Testing covered browser viewports, with physical phone validation still pending.

Save the file and its matching `.sha256` in the same directory. For the disk image, run the following command and check for `OK`.

```sh
shasum -a 256 -c Relay-0.4.0-arm64.dmg.sha256
```

## Start a conversation

1. Open **管理连接** on the home screen or go to **设置 → Agent 连接**. Detect a local tool or add a model API. Test a conversation to check that the connection works.
2. Start a direct chat or create a group and assign roles. For repairs, select a Git repository root with at least one commit, a developer with write access and a separate reviewer.
3. Choose a mode below the message box. In **团队协作**, try “Everyone, share your thoughts on protecting the original file during export.” Check the participant list before sending.

| Goal | Mode | What happens |
| --- | --- | --- |
| Ask a member | 对话 · Chat | Use `@name` to invite a response. Mentions in quotes and code blocks are ignored. |
| Hear different perspectives | 团队协作 · Team | A collective question can invite everyone. Use `/讨论` for individual replies and mentions to narrow the audience. Use `/分工` for delegation and a summary. |
| Check local changes | 仅审查 · Review | Preview and approve the current diff for a read-only review. |
| Implement and verify | 修复与复审 · Repair and review | Deliver in a separate worktree, resolve disputed findings and review each revision in a fresh read-only thread. |

<p align="center">
  <img width="49%" src=".github/assets/workspace.png" alt="Home screen with group and direct chat actions">
  <img width="49%" src=".github/assets/group-chat-dark.png" alt="Mode picker in dark appearance">
</p>

Click Relay in the sidebar or press **⌘⇧H** to return home. Use **⌘K** to search. Right-click a group or direct chat to rename, pin, archive or delete it. Archives can be restored. Changes apply to Relay alone by default. You can opt in to syncing supported actions for an idle Codex desktop thread created and used exclusively by Relay. The direct chat menu also contains conversation instructions. History stays local and each request includes as much history as its budget allows.

## Review and acceptance

From an existing Codex thread, follow the [MCP setup guide](integrations/codex/SETUP.md) to call `request_review`. Confirm the requirement and diff excerpts on the desktop before sharing them with the reviewer. The report returns to the originating thread. After a disconnect, retry with the original request ID and requirement.

![Repair workflow with the independent review loop and version checks](.github/assets/collaboration-context.en.svg)

- **Baseline** — Repairs start from Git `HEAD`. Uncommitted edits stay in the original directory. Choose review-only mode to inspect those edits.
- **Disagreement** — The developer supplies evidence and a plan for each finding. The reviewer confirms the plan or withdraws a false positive. The developer cannot close their own blockers. Missing evidence or two unresolved exchanges pause the task. The default automatic rework limit is two.
- **Acceptance** — A repair requires approval and a passing test record or an explicit exemption for the same revision. Environment errors and skipped runs cannot count as passes. Recheck changed files before acceptance. Integrate the worktree separately.

## Agent support

These are the versions covered by the [compatibility records](config/agent-compatibility.json). Check other versions locally. The [adapter manifests](apps/desktop/src/relayd/adapters/manifests.ts) list capabilities by connection type.

| Connection | Evidence and setup |
| --- | --- |
| Codex desktop 0.180.0 | App Server handshake and a live conversation verified. |
| Codex CLI 0.179.0 | Edits, tests, independent read-only handoff and acceptance verified. |
| Antigravity desktop 2.43.1 | Group resume, direct chat, isolated development and independent Codex review verified. New projects or worktrees may need separate approval in Automations. See the [setup guide](integrations/antigravity/README.md). |
| ZCode desktop 4.1.2 / CLI 0.18.3 and DeepSeek Harness 0.3.0-rc.3 | Tool discovery or command options checked. Verify login, model configuration and a live turn on your device. |
| Antigravity CLI, ACP and compatible APIs | Adapters available. ACP negotiates capabilities at startup. API connections support OpenAI Chat Completions and Anthropic Messages. |

[Desktop presets](apps/desktop/src/renderer/app/AgentsPanel.tsx) include DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter and local Ollama. Custom endpoints are supported. Under **角色与提示词**, create roles and set permissions and instructions. You can switch models in a direct chat and paste or drop images for connections that support them.

<p align="center">
  <img width="49%" src=".github/assets/settings.png" alt="Roles and instructions in Settings">
  <img width="49%" src=".github/assets/remote-control.png" alt="Remote control and write access turned off">
</p>

## Use a phone

**Chat directly.** Choose **与模型对话 → 添加模型连接**. Check the service URL, enter a model and supply your own API key. The device sends requests directly to the provider, with no desktop or pairing required. The native app stores keys in SecureStore. The HTTPS web app keeps keys in memory until reload and needs a provider that allows cross-origin requests.

**Control a computer.** On the Mac, go to **设置 → 手机远程控制 → 局域网 → 浏览器扫码**. Open the link with the phone camera and keep the desktop online. Use this route only on trusted Wi-Fi because LAN traffic uses plaintext HTTP. Each invitation works once within five minutes. Browser access lasts up to eight hours and can be revoked. On Android, use the browser option for LAN control.

Repair and team tasks require explicit desktop permission to write code. Across networks, use an available [encrypted connection service](services/cloud-relay/README.md) and keep the pairing link private. Cross-network browser scanning also requires a trusted HTTPS client URL. The Mac package ships without that URL configured.

<p align="center">
  <img width="30%" src=".github/assets/mobile-start.png" alt="Two entry points on mobile web">
  <img width="30%" src=".github/assets/mobile-model.png" alt="Direct provider setup">
  <img width="30%" src=".github/assets/mobile-desktop.png" alt="Encrypted desktop pairing link">
</p>

<sub>Desktop captures use the installed v0.4.0 app with isolated sample conversations. Mobile captures use the released web client in Chrome at a phone viewport.</sub>

## Architecture and builds

![Desktop, remote control and standalone model request paths](.github/assets/engine.en.svg)

The [Electron main process](apps/desktop/src/main/index.cts) connects to [relayd](apps/desktop/src/relayd) over a Unix domain socket. The Node.js 24 worker handles scheduling and SQLite storage. The desktop exposes only [selected operations](apps/desktop/src/relayd/remoteRpcPolicy.ts) to paired devices. The [mobile provider client](apps/mobile/src/services/providerChat.ts) can call a model directly.

Install Node.js 24, pnpm 10.34.5, Python 3.12 and uv 0.12.7 on macOS or Linux. From the repository root, run the following commands.

```sh
make bootstrap
make check
```

On an Apple Silicon Mac, run `make package-macos` followed by `make test-desktop`. For mobile development, run `npm install`, `npm run typecheck` and `npm run export:web` inside `apps/mobile`. The [Android workflow](.github/workflows/mobile-android.yml) uses JDK 17.

## Feedback and license

Open an [issue](https://github.com/kevinvv03/Relay/issues) with your version, OS, reproduction steps and redacted logs. Remove credentials and pairing links. Run `make check` before opening a PR.

Copyright © 2026 kevinvv03 · [AGPL-3.0-only](LICENSE)
