<p align="center">
  <img src=".github/assets/relay.png" width="96" height="96" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Different Agents. One Continuous Workflow.</strong><br>
  A desktop AI group-chat workspace for developers: connect local Coding Agents or LLM APIs, assign roles to AI teammates, collaborate via <code>@</code> mentions, streaming conversations, and autonomous review handoffs, and stay connected with mobile remote control and direct chat.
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
  <a href="#mobile-app">Mobile App</a> ·
  <a href="#download--install">Download &amp; Install</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#architecture-overview">Architecture Overview</a> ·
  <a href="#build-from-source">Build from Source</a> ·
  <a href="#license">License</a>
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

- **Three-pane team group chat** — Left sidebar with a larger Relay icon, bold **Groups / Direct Chats** sections with `+` buttons, distinct colored group avatars, session pinning, latest message previews and timestamps, `⌘ K` search, and Codex-style `⌘ B` collapse/expand; open message stream in the center (no heavy outer cards, grouped consecutive avatars, quote-reply jumping, purple `@` mention highlights); horizontally collapsible right panel (`⌘ \`) for group members (collapsible with a triangle toggle) and shared group files.
- **Multimodal composer & model switcher** — Attach, paste, or drag-and-drop images into group and direct chats (thumbnail previews, lightbox zoom, OpenAI `image_url` and Anthropic `base64` payloads); upward-opening model picker in the composer toolbar with provider icons, search, and dark mode support.
- **Built-in provider icons & local profile** — API members automatically display local bundled SVG brand icons (DeepSeek / OpenAI / Anthropic / Gemini / Kimi / Qwen / OpenRouter / Ollama) with zero external CDN dependencies; native desktop apps extract their built-in `.app` icons; customize your local nickname and avatar (presets or compressed local uploads) in **Settings → Profile**.
- **Direct 1v1 chat & multi-provider API support** — Create standalone 1v1 threads compatible with OpenAI (`/chat/completions`, including DeepSeek `reasoning_content` display) and Anthropic (`/v1/messages`) APIs, with official and custom relay presets, one-click model fetching, and layered connectivity diagnostics.
- **Artifact drawer & review cards** — Long Markdown outputs and `git diff` patches are organized into downloadable attachment cards synced to the **Group Files** sidebar and previewable in a slide-over drawer; structured review JSON renders as `ReviewCard` with raw output collapsed by default.
- **Codex-style settings & themes** — Profile (top item), Agent Connections (local detection grouped into **Connected / Available / Not detected** with grid alignment), Roles & Prompts, Mobile Remote Control, Appearance & Theme (System / Light / Dark), and About are unified in one settings modal.
- **Multi-agent collaboration & ACP adapter** — Connect multiple real agents in the same group chat, including a generic `acp_stdio` adapter for Agent Client Protocol hosts that negotiates capabilities via `initialize`, handles `session/request_permission`, and tracks unknown event drift.
- **Built-in & custom role library** — Six built-in roles (Architect, Plan Reviewer, Developer, Code Reviewer, Test Engineer, General Member) plus custom roles, with **Default / Append / Override** prompt modes that can also be overridden per group.
- **Autonomous handoffs & team collaboration (`GoalPipeline` / `TeamPipeline`)** — Inspired by AgentScope 2.x:
  - **Repair & Review (`GoalPipeline`)**: Passes `git diff`, workspace files, and execution summaries through a unified `PipelineArtifact`, wraps blocking items with `[system-reminder]` for rework, and re-reviews in an `ephemeral: true` history-free read-only thread; all steps and artifacts persist in `run_steps`; `git status --porcelain` snapshots guard against read-only drift (and ACP automatically denies write permission requests).
  - **Team Mode (`TeamPipeline`)**: Switch to **Team** in the composer mode menu so a Leader decomposes work and delegates (up to 6 dispatches) to isolated specialist contexts, then receives **results-only** summaries and artifacts for final synthesis—ideal for slide decks, docs, and research tasks.
- **Mobile remote control (disabled by default)** — Codex-style minimal connection page with a locally generated offline QR pairing modal (`QrCodeSvg`): supports **Cloud End-to-End Encrypted Tunnel** (default, relays opaque **AES-256-GCM** ciphertext through a Cloudflare zero-knowledge WebSocket relay; scan with `expo-camera` or paste `relay://pair?...`, with optional custom relay URL) and **LAN Direct** (6-digit single-use pairing code). Strictly restricted to an RPC allowlist (viewing chats, sending messages, pause/resume/stop/accept) so desktop API keys never leave the host; write-capable tasks (`repair_review` and `team` modes) are disabled by default and require explicit opt-in on desktop.
- **Lightweight & self-contained** — Reuses Electron's bundled Node.js 24 (`node:sqlite` + private `0600` Unix Domain Socket) without shipping a separate Python runtime.

## Supported Agents

| Type | Transport | Session Reuse | Streaming | Compat Level | Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Codex Desktop** | App Server JSON-RPC (Unix Socket) | ✅ | ✅ | `verified` | Reuses managed daemon sign-in state and config |
| **Codex CLI** | `codex exec --json` / `resume` | ✅ | ✅ | `verified` | Isolated sandbox supporting `workspace-write` and `read-only` |
| **Antigravity Desktop** | Sidecar `agentapi` + cancel hook | ✅ | — | `observed` | Requires a Sidecar environment with `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` |
| **Antigravity CLI (`agy`)** | CLI stdio | — | ✅ | `unverified` | Auto-scans `PATH` and common install locations |
| **ZCode Desktop** | Bundled `glm/zcode.cjs` | ✅ | ✅ | `observed` | Extracts `.app` icon; read-only maps to `--mode plan`, write maps to `--mode edit` |
| **ZCode CLI (`zcode`)** | CLI stdio (`-p` / `--cwd`) | ✅ | ✅ | `observed` | Auto-scans `PATH` and `.app`-bundled CLI |
| **DeepSeek Harness Desktop** | Bundled `runtime/cli/bin/dsh` | ✅ | ✅ | `observed` | Extracts `.app` icon; passes prompts via `dsh headless -` stdin |
| **DeepSeek Harness CLI (`dsh`)** | CLI stdio (`headless`) | ✅ | ✅ | `observed` | Auto-scans `PATH` and `.app`-bundled CLI |
| **ACP Agent (`acp_stdio`)** | ACP JSON-RPC stdio (`initialize` / `session/*`) | Negotiated | ✅ | `observed` | Works with any ACP-compatible host; denies write permissions in read-only mode and tracks unknown event drift |
| **OpenAI / Anthropic-compatible API** | HTTP + SSE (JSON fallback) | — | ✅ | — | Presets for DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter, Ollama, and custom relays; supports image inputs, model listing, and encrypted API keys |

> **Known limitation: Antigravity Desktop workspace directory**<br>
> Upstream `agentapi new-conversation` currently accepts only `--model`, `--title`, and `--profile` (no `--workspace` / `--cwd`), so newly created sessions inherit the Antigravity window directory that launched Relay.
> - **Read-only / normal chat**: Relay allows session reuse and passes the target project's absolute path in the prompt for cross-directory reading and analysis.
> - **Write-capable tasks (e.g., Developer in `repair_review`)**: Relay strictly enforces directory matching (and refuses to persist mismatched `session_id`s returned by new conversations) to avoid modifying the host repo by mistake. For cross-directory coding, bind an Antigravity `Session ID` opened in the target workspace, or switch that role to **Codex Desktop / Codex CLI**.

## Mobile App

`apps/mobile/` is a standalone **Expo + React Native + TypeScript** companion app:

- **Remote group control**: Supports two pairing modes — **Cloud E2EE** (recommended: scan the desktop QR code via native `expo-camera`, or paste the `relay://pair?...` URI to connect globally over **WSS + AES-256-GCM** without same Wi-Fi or VPN; Web PWA keeps the paste-link fallback) and **LAN Direct** (QR or 6-digit single-use pairing code). View redacted group chats, send messages or `@` commands, and pause / resume / stop / accept runs. Defaults to read-only/chat; `repair_review` and `team` modes require explicit opt-in on desktop.
- **Direct BYOK chat**: Stores personal API keys in `expo-secure-store` on iOS/Android; on Web PWA, keys remain in memory for the current session only (never written to `localStorage`) and clear on reload.
- **Transport security**: LAN Direct uses plaintext HTTP (no TLS). Android disables cleartext traffic globally (`usesCleartextTraffic: false`) by default—use trusted Wi-Fi or a VPN/tunnel such as Tailscale, WireGuard, or SSH. For cross-network access, use the desktop's Cloud E2EE mode.

## Download & Install

Download the latest prebuilt binaries directly from [Releases (v0.2.0)](https://github.com/kevinvv03/Relay/releases/tag/v0.2.0).

### macOS (Apple Silicon)

| File | Size | SHA-256 |
| :--- | :--- | :--- |
| [Relay-0.2.0-arm64.dmg][dmg] | 127 MB | `7d5a164862bea3bf5e02a47d5514f4eae5e027347b40ca5f6ca2506d5a8a1751` |
| [Relay-0.2.0-arm64.dmg.sha256][dmg-sha] | — | DMG checksum file |
| [Relay-0.2.0-arm64.zip][zip] | 116 MB | `4f9e7deb2ea7185879c1a13ecb793358af594deeec6f80fd11dd97cf6a9360d8` |
| [Relay-0.2.0-arm64.zip.sha256][zip-sha] | — | ZIP checksum file |

[dmg]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg
[dmg-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.dmg.sha256
[zip]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip
[zip-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-0.2.0-arm64.zip.sha256

> The current build uses ad-hoc signing and is not notarized with an Apple Developer ID. If macOS warns that the developer cannot be verified on first launch, run:
> ```sh
> xattr -dr com.apple.quarantine /Applications/Relay.app
> ```

### Android (APK)

| File | Size | SHA-256 |
| :--- | :--- | :--- |
| [Relay-Mobile-v0.2.0.apk][apk] | 143 MB | `88a08a3453acf7fa2d2df86d9081c5911ad5d5144aaa4c2d81ad238e93dde875` |
| [Relay-Mobile-v0.2.0.apk.sha256][apk-sha] | — | APK checksum file |

[apk]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk
[apk-sha]: https://github.com/kevinvv03/Relay/releases/download/v0.2.0/Relay-Mobile-v0.2.0.apk.sha256

> Note: This APK is built by GitHub Actions `.github/workflows/mobile-android.yml` (`app-debug.apk` with debug signing; not published on Google Play). For newer development builds, download `relay-mobile-android-debug-apk` and `relay-mobile-pwa-web` from the Actions page.

### iOS (TestFlight / EAS / PWA)

- Signed `.ipa` builds and TestFlight distribution require a paid Apple Developer account and macOS / EAS build runner: run `eas init` inside `apps/mobile/` to bind your `projectId`, then run `npx eas build --platform ios --profile preview`.
- Without paid signing, host the `relay-mobile-pwa-web` static bundle on Cloudflare Pages (or any static host) and use Safari's **Add to Home Screen** on iOS.

## Quick Start

1. Open **Settings → Agent Connections → Local Detection** to connect installed Codex / Antigravity / ZCode / DeepSeek Harness desktop apps and CLIs, or add an API provider manually.
2. *(Optional)* Click to edit your nickname or change your avatar in **Settings → Profile**; customize role prompts in **Roles & Prompts**; switch themes in **Appearance & Theme**; in **Mobile Remote Control**, click **Add** and scan the QR code with your phone for global end-to-end encrypted pairing.
3. Click `+` next to **Groups** or **Direct Chats** in the left sidebar to create a conversation; hover to pin, or press `⌘ B` (or click the top-left sidebar toggle) to collapse/expand the sidebar.
4. Type `@` in the composer to mention a member, or switch the mode dropdown to **Repair & Review** to run the full implement → auto-diff → independent read-only review → manual accept loop.

## Architecture Overview

### Orchestration & Context Engineering

![Relay orchestration and context engineering diagram](.github/assets/collaboration-context.svg)

| Session / Phase | Lifecycle | What Is Passed | When Cleared / Isolated |
| :--- | :--- | :--- | :--- |
| **Developer session** (`ephemeral: false`) | Keeps `sessionId` | Round 1: `systemPrompt` + original request; rework rounds: original request + prior `blocking[]` items (no full review prose) | Cleared and reopened on `session.fallback` when host session expires, workspace switches, or member resets |
| **Independent read-only review** (`ephemeral: true`) | New history-free thread per round | Original request + `PipelineArtifact` (`git diff` / output files / truncated summary) + strict JSON `verdict` contract | **Cleared on every `review_once` or `repair_review` re-review**; never reads/writes `member.sessionId`; compares `git status --porcelain` before/after |
| **Team collaboration** (`TeamPipeline`) | Leader plan → isolated specialist runs → Leader summary | Planning: request + member list; execution: request + subtask; summary: **results-only** (≤1500 chars per member final output + artifacts) | Every subtask and summary runs in an `ephemeral: true` thread so verbose logs never pollute the Leader |
| **1v1 Direct chat** (`direct.ts`) | Persisted per thread | `systemPrompt` + latest `context_limit` messages + optional image attachments | Isolated per thread; never touches group `sessionId` |
| **Group chat** (`chat`) | Continuous member session | `@`-mentioned member's `roleSpec` + current message + optional images | Cleared only on workspace switch, member reset, or session fallback |

### Runtime Layers

![Relay architecture diagram](.github/assets/engine.svg)

- **Desktop client**: Electron + React + TypeScript (`apps/desktop/src/renderer/`), three-pane chat layout with collapsible member/files drawer and shared CSS design tokens (`tokens.css`).
- **Background service (`relayd`)**: Runs on Electron's bundled Node.js 24 (`ELECTRON_RUN_AS_NODE=1`) over a private Unix Domain Socket using JSON-RPC 2.0; terminates active child processes on exit and reconciles stale runs on restart.
- **Remote bridge & E2EE tunnel (`remoteBridge.ts` / `relayTunnelClient.ts` / `e2ee.ts`)**: Disabled by default. LAN mode exchanges a single-use pairing code for a SHA-256-hashed device Bearer Token; Cloud mode connects outbound over WebSocket using **AES-256-GCM** encryption (room key shared via `relay://pair?...`). Both modes enforce the strict `REMOTE_RPC_ALLOWLIST` and `allowRemoteWrite` gate.
- **Zero-knowledge cloud relay (`services/cloud-relay/`)**: Lightweight Cloudflare Workers + SQLite Durable Objects WebSocket relay forwarding opaque ciphertext frames strictly between `host` and `client` (no `client → client` fanout). Enforces room ID format, `256 KiB` frame cap, and max `7` clients per room without decrypting, storing, or logging payloads. See [`services/cloud-relay/README.md`](services/cloud-relay/README.md) for self-hosting.
- **Mobile app (`apps/mobile/`)**: Standalone Expo + React Native + TypeScript project (isolated from root `pnpm-workspace.yaml`) targeting Android, iOS, and Web PWA.
- **Storage & security**: `node:sqlite` (WAL mode) stores groups, direct threads, messages, roles, run states, and paired devices; secrets live in OS secure storage (Electron `safeStorage` / Expo `SecureStore`).
- **Compatibility matrix**: `config/agent-compatibility.json` records verification tiers (`verified` / `observed` / `unverified`) per agent version.

## Build from Source

Requirements: Apple Silicon Mac, Xcode Command Line Tools, Node.js 24.x, pnpm 10.34.5, and uv 0.12.7 (used only for offline contract checks and build scripts; never bundled into the app).

```sh
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

Run the local agent health check after building:

```sh
node scripts/agent-health-check.mjs
```

Build the distribution archive and run desktop regression tests:

```sh
make archive-macos
```

## Contributing & Feedback

Report issues in [Issues](https://github.com/kevinvv03/Relay/issues) with your OS version, hardware/device info, reproduction steps, and redacted logs. Before opening a PR, run `make check` and describe the scope and validation results.

## License

Copyright (C) 2026 kevinvv03

This project is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**. See [LICENSE](LICENSE) for full terms.

- You may use, study, modify, and distribute this software provided that you **preserve the original copyright and license notices**.
- Derivative works, as well as **providing modified versions as a network service (including modified deployments of `services/cloud-relay/`)**, must make the corresponding complete source code available under AGPL-3.0.
- This software is provided "AS IS" without warranty of any kind.
- Third-party dependencies (Electron, React, Expo, etc.) and external Agent / model services remain subject to their respective licenses and terms.
