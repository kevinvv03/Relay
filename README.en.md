<p align="center">
  <img src=".github/assets/relay.png" width="96" height="96" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Different Agents. One Continuous Workflow.</strong><br>
  A desktop AI group-chat workspace for developers: connect local Coding Agents or LLM APIs, collaborate via <code>@</code> mentions, autonomous review handoffs, and team pipelines, with end-to-end encrypted mobile remote control.
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.2.0"><img src="https://img.shields.io/badge/release-v0.2.0-6549e9" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Android%20%7C%20iOS%20%7C%20PWA-1f2937" alt="Platform">
  <img src="https://img.shields.io/badge/runtime-Electron%20%2B%20Node.js%2024%20%7C%20Expo-339933" alt="Runtime">
</p>

<p align="center">
  <a href="README.md">中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#supported-agents">Supported Agents</a> ·
  <a href="#download--install">Download &amp; Install</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#architecture-overview">Architecture Overview</a> ·
  <a href="#build-from-source">Build from Source</a>
</p>

---

## Screenshots

![Relay three-pane group chat workspace (light mode)](.github/assets/group-chat.png)

<p align="center">
  <img src=".github/assets/group-chat-dark.png" width="49%" alt="Dark mode group chat workspace">
  <img src=".github/assets/settings.png" width="49%" alt="Settings center and local Agent auto-detection">
</p>

<p align="center">
  <img src=".github/assets/remote-control.png" width="70%" alt="Mobile remote control settings (disabled by default)">
</p>

## Features

- **Three-pane AI group & direct chats** — Pin and search conversations (`⌘ K`), collapse left or right panels (`⌘ B` / `⌘ \`), quote-reply, `@`-mention teammates, and spin up standalone 1v1 chats.
- **Multimodal composer & model switcher** — Attach, paste, or drag-and-drop images, switch models right from the composer with provider icons, and preview long Markdown or `git diff` artifacts in the right-hand drawer.
- **Roles & prompt library** — Six built-in engineering roles plus custom roles, with **Default / Append / Override** prompt modes configurable per group.
- **Repair & review loop** — Automatically captures workspace diffs and hands them to a fresh, history-free read-only reviewer; blocking items feed back for rework until you approve.
- **Team collaboration mode** — A Leader breaks down work and dispatches isolated subtasks to specialists, receiving only final results for synthesis—ideal for docs, specs, and research.
- **Multi-provider & ACP support** — Presets for DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter, Ollama, and custom relays, plus generic ACP agent support with encrypted API keys.
- **Global E2EE mobile control** — Disabled by default. Scan a QR code to connect over a zero-knowledge Cloudflare relay from anywhere without same Wi-Fi; remote code edits remain off by default, and desktop API keys never leave your machine.

## Supported Agents

| Agent | Form | Session Reuse | Streaming | Status |
| :--- | :--- | :---: | :---: | :---: |
| **Codex** | Desktop App / CLI | ✅ | ✅ | Tested |
| **Antigravity** | Desktop App | ✅ | — | Pending |
| **Antigravity CLI (`agy`)** | CLI | — | ✅ | Experimental |
| **ZCode** | Desktop App / CLI | ✅ | ✅ | Pending |
| **DeepSeek Harness** | Desktop App / CLI | ✅ | ✅ | Pending |
| **ACP Agents** | Standard protocol (`acp_stdio`) | Negotiated | ✅ | Pending |
| **OpenAI / Anthropic-compatible API** | HTTP / SSE | — | ✅ | Tested |

> **Antigravity Desktop note**: Upstream does not yet accept a workspace flag for new sessions. Cross-directory read-only analysis works out of the box; for cross-directory edits, bind a `Session ID` opened in the target workspace or switch that role to **Codex**.

## Download & Install

Download the latest release from [Releases (v0.2.0)](https://github.com/kevinvv03/Relay/releases/tag/v0.2.0) (corresponding `.sha256` checksum files are attached on the release page):

| Platform | File | Size | Notes |
| :--- | :--- | :--- | :--- |
| macOS (Apple Silicon) | [Relay-0.2.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg) | 127 MB | Recommended; drag into Applications |
| macOS (Apple Silicon) | [Relay-0.2.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip) | 116 MB | Standalone zipped app bundle |
| Android | [Relay-Mobile-v0.2.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk) | 143 MB | CI debug-signed APK (`app-debug.apk`) for sideloading |
| iOS | — | — | Signed `.ipa` / TestFlight requires a paid Apple Developer account; as a free option, host `relay-mobile-pwa-web` from Actions and use Safari **Add to Home Screen** |

> macOS builds currently use ad-hoc signing (not notarized). If macOS warns that the developer cannot be verified on first launch, run:
> ```sh
> xattr -dr com.apple.quarantine /Applications/Relay.app
> ```

## Quick Start

1. Open **Settings → Agent Connections → Local Detection** to connect installed agents, or add an API provider manually.
2. Click `+` next to **Groups** or **Direct Chats** in the sidebar to create a thread and assign roles.
3. Type `@` to mention a teammate, or switch the composer mode to **Repair & Review** / **Team** for autonomous collaboration.
4. *(Optional)* Open **Settings → Mobile Remote Control**, click **Add**, and scan the QR code from your phone for end-to-end encrypted pairing.

## Architecture Overview

### Orchestration & Context Engineering

![Relay orchestration and context engineering diagram](.github/assets/collaboration-context.svg)

<details>
<summary>Expand to view per-phase context isolation rules</summary>

| Session / Phase | Lifecycle | What Is Passed | When Cleared / Isolated |
| :--- | :--- | :--- | :--- |
| **Developer session** | Reused | Original request initially; original request + blocking items on rework | Cleared on expiry, workspace switch, or member reset |
| **Independent read-only review** | Fresh per round | Original request + `git diff` / artifact summary + JSON verdict contract | Always runs history-free with before/after workspace checks |
| **Team collaboration** | Isolated runs | Leader plan → specialist subtasks → results-only summary | Every subtask and summary runs history-free to prevent noise |
| **1v1 Direct chat** | Per thread | Role prompt + recent messages + image attachments | Fully isolated from group chats |
| **Group chat** | Continuous | Mentioned role prompt + current message + optional images | Cleared on workspace switch, reset, or expiry |

</details>

### Runtime Layers

![Relay architecture diagram](.github/assets/engine.svg)

- **Desktop & daemon**: Built with Electron, React, and TypeScript; the background service reuses Electron's bundled Node.js 24 and SQLite with no external Python runtime required.
- **Mobile app**: `apps/mobile/` is a standalone Expo (React Native) project targeting Android, iOS, and Web PWA, keeping keys in OS secure storage.
- **Zero-knowledge relay**: `services/cloud-relay/` uses Cloudflare Workers + Durable Objects to forward end-to-end encrypted ciphertext without storing or decrypting payloads. See [`services/cloud-relay/README.md`](services/cloud-relay/README.md) to self-host.

## Build from Source

Requirements: Apple Silicon Mac, Xcode Command Line Tools, Node.js 24.x, pnpm, and uv.

```sh
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

## Contributing & Feedback

Report issues in [Issues](https://github.com/kevinvv03/Relay/issues) with your OS version, reproduction steps, and redacted logs. Run `make check` before opening a pull request.

## License

Copyright (C) 2026 kevinvv03

Licensed under **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [LICENSE](LICENSE). Any derivative works or modified network services (including `services/cloud-relay/`) must be open-sourced under AGPL-3.0.
