# Relay Mobile

Companion mobile app (Android, iOS, and Web PWA) for **Relay**.

## Features

1. **Desktop conversations** — Pair from `Settings → 手机远程控制`. A browser invitation opens a searchable list, even with one group. Select a group to read messages, send `@mentions` and control runs. Tap **会话** to return. Desktop write permissions still apply.
2. **Desktop private history** — To read unarchived direct conversations, enable **允许查看桌面私聊** on the desktop and pair again. This optional grant covers titles and text for new connections during the current service session. It ends when the bridge stops. Existing device tokens do not inherit access. Replying to a private chat and viewing attachments still require the desktop. LAN transport is unencrypted. Only use a trusted network.
3. **Direct BYOK Chat** — Save your own API keys (DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter, or custom relay) inside device secure storage (`expo-secure-store` on iOS/Android) and chat directly without a desktop host.

## Development

```bash
cd apps/mobile
npm install
npm run typecheck
npm start
```

## Build & Install

### Android APK (GitHub Actions CI)
Push changes under `apps/mobile/**` or trigger **Build Mobile Android APK** (`.github/workflows/mobile-android.yml`) manually from GitHub Actions. Download the `relay-mobile-android-debug-apk` artifact and install it on your Android device.

### iOS (EAS / TestFlight)
Signed `.ipa` builds require an Apple Developer account and macOS / EAS build runner:

```bash
npx eas build --platform ios --profile preview
```

### PWA Fallback (Immediate on iOS Safari & Android Chrome)
Run `npx expo export --platform web --output-dir dist-web` (or download the `relay-mobile-pwa-web` CI artifact), host it over HTTPS (or localhost), and use **Add to Home Screen**.
