# Relay Mobile

Companion mobile app (Android, iOS, and Web PWA) for **Relay**.

## Features

1. **Remote Group Control**: Pair with your desktop Relay host using a single-use 6-digit pairing code (`Settings → 手机远程控制` on desktop). View group chats, send messages / `@mentions`, and pause, resume, stop, or accept runs. Desktop API keys are never exposed over the Remote Bridge.
2. **Direct BYOK Chat**: Save your own API keys (DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter, or custom relay) inside device secure storage (`expo-secure-store` on iOS/Android) and chat directly without a desktop host.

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
