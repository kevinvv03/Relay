# Relay Cloud Relay (Zero-Knowledge E2EE)

Lightweight **Cloudflare Workers + SQLite Durable Objects** WebSocket relay enabling global out-of-the-box remote control between Relay Desktop and Relay Mobile—with zero plaintext storage and zero secrets in code.

## Deploy (Once per Operator)

Uses Cloudflare's Free Plan (SQLite-backed Durable Objects, 100k req/day).

```sh
cd services/cloud-relay
npx wrangler login
npx wrangler deploy
```

After deployment you will receive a global URL such as:
`wss://relay-cloud-relay.<your-subdomain>.workers.dev`

## Security Model
- Relays opaque **AES-256-GCM** ciphertext frames only.
- Room encryption keys are generated randomly on the desktop and shared strictly via the pairing URI / QR code (`relay://pair?...`). They are never sent to this Worker.
- Hosts only receive `client` frames; clients only receive `host` frames (`client -> client` broadcast is forbidden).
- Enforces `roomId` regex, `256 KiB` frame size limit, and max `7` clients per room.
