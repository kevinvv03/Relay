import { describe, expect, it } from "vitest";
import {
  buildTunnelPairUri,
  decryptEnvelope,
  decryptEnvelopeV2,
  deriveDeviceKey,
  encryptEnvelope,
  encryptEnvelopeV2,
  generateRoomId,
  generateRoomKey,
  ReplayGuard,
} from "./e2ee.js";
import {
  forwardCiphertextFrame,
  isValidRoomId,
  MAX_FRAME_BYTES,
  type RoomPeer,
} from "../../../../services/cloud-relay/src/index.js";

describe("E2EE envelope & zero-knowledge cloud relay routing", () => {
  it("encrypts and decrypts AES-256-GCM envelopes and rejects tampering or wrong keys", () => {
    const key = generateRoomKey();
    const otherKey = generateRoomKey();
    const roomId = generateRoomId();

    expect(isValidRoomId(roomId)).toBe(true);
    expect(isValidRoomId("short")).toBe(false);
    expect(isValidRoomId("bad/room/with/slashes!!")).toBe(false);

    const env = encryptEnvelope(key, JSON.stringify({ method: "group.list" }));
    expect(env.v).toBe(1);
    expect(decryptEnvelope(key, env)).toBe('{"method":"group.list"}');

    expect(() => decryptEnvelope(otherKey, env)).toThrow();
    const changed = Buffer.from(env.ct, "base64url");
    changed[0] = changed[0]! ^ 1;
    expect(() => decryptEnvelope(key, { ...env, ct: changed.toString("base64url") })).toThrow();
    expect(() => decryptEnvelope(key, { ...env, v: 2 })).toThrow();

    const uri = buildTunnelPairUri({
      relayUrl: "https://relay-cloud-relay.example.workers.dev/",
      roomId,
      key,
    });
    expect(uri.startsWith("relay://pair?")).toBe(true);
    const parsed = new URL(uri);
    expect(parsed.searchParams.get("room")).toBe(roomId);
    expect(parsed.searchParams.get("key")).toBe(key);
    expect(parsed.searchParams.get("relay")).toBe(
      "https://relay-cloud-relay.example.workers.dev",
    );
  });

  it("isolates host/client frames and rejects oversized payloads", () => {
    const sent: Record<string, string[]> = { host: [], c1: [], c2: [] };
    const mk = (name: string) => ({
      send: (d: string) => {
        sent[name]?.push(d);
      },
      close: () => undefined,
    });
    const host = mk("host");
    const c1 = mk("c1");
    const c2 = mk("c2");
    const peers: RoomPeer[] = [
      { socket: host, role: "host" },
      { socket: c1, role: "client" },
      { socket: c2, role: "client" },
    ];

    // Client -> host only (never broadcast to c2)
    expect(forwardCiphertextFrame(peers, c1, "client", '{"ct":"1"}')).toBe(1);
    expect(sent.host).toEqual(['{"ct":"1"}']);
    expect(sent.c2).toEqual([]);

    // Host -> all clients (never echoed back to host)
    expect(forwardCiphertextFrame(peers, host, "host", '{"ct":"2"}')).toBe(2);
    expect(sent.c1).toEqual(['{"ct":"2"}']);
    expect(sent.c2).toEqual(['{"ct":"2"}']);
    expect(sent.host).toEqual(['{"ct":"1"}']);

    // Oversized frame rejected
    expect(
      forwardCiphertextFrame(peers, c1, "client", "x".repeat(MAX_FRAME_BYTES + 1)),
    ).toBe(-1);
  });

  it("enforces AAD, direction binding, replay protection, and HKDF device keys in v2", () => {
    const master = generateRoomKey();
    const roomId = generateRoomId();
    const otherRoom = generateRoomId();
    const devA = deriveDeviceKey(master, "device_a");
    const devB = deriveDeviceKey(master, "device_b");
    expect(devA).not.toBe(devB);
    expect(devA).toBe(deriveDeviceKey(master, "device_a"));

    const guard = new ReplayGuard(60_000, 16);
    const now = Date.now();
    const env = encryptEnvelopeV2(devA, '{"id":"1","method":"group.list"}', {
      roomId,
      dir: "c2h",
      seq: 1,
      ts: now,
    });

    // Reject wrong room, wrong direction, wrong device key, and stale timestamp
    expect(() =>
      decryptEnvelopeV2(devA, env, { roomId: otherRoom, dir: "c2h" }),
    ).toThrow();
    expect(() =>
      decryptEnvelopeV2(devA, env, { roomId, dir: "h2c" }),
    ).toThrow();
    expect(() =>
      decryptEnvelopeV2(devB, env, { roomId, dir: "c2h" }),
    ).toThrow();

    const first = decryptEnvelopeV2(devA, env, {
      roomId,
      dir: "c2h",
      replayGuard: guard,
    });
    expect(first.plaintext).toBe('{"id":"1","method":"group.list"}');

    // Replay of identical envelope is rejected
    expect(() =>
      decryptEnvelopeV2(devA, env, { roomId, dir: "c2h", replayGuard: guard }),
    ).toThrow(/重放/);

    // Expired timestamp is rejected
    const expired = encryptEnvelopeV2(devA, "old", {
      roomId,
      dir: "c2h",
      seq: 2,
      ts: now - 300_000,
    });
    expect(() =>
      decryptEnvelopeV2(devA, expired, { roomId, dir: "c2h", replayGuard: guard }),
    ).toThrow(/过期/);
  });
});
