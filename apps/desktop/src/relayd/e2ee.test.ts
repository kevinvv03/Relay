import { describe, expect, it } from "vitest";
import {
  buildTunnelPairUri,
  decryptEnvelope,
  encryptEnvelope,
  generateRoomId,
  generateRoomKey,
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
    expect(() => decryptEnvelope(key, { ...env, ct: `${env.ct.slice(0, -1)}A` })).toThrow();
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
});
