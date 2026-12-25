import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPairCode,
  getRemoteStatus,
  startRemoteBridge,
  stopAllRemoteBridges,
  stopRemoteBridge,
} from "./remoteBridge.js";
import { dispatch } from "./server.js";

const dirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-remote-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await stopAllRemoteBridges();
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await stopRemoteBridge(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Remote Bridge security hardening", () => {
  it("enforces Content-Type, Origin/Host checks, lockout, allowlist, _* stripping, and revoke", async () => {
    const dataDir = makeTmp();
    expect(getRemoteStatus(dataDir).enabled).toBe(false);

    // Invalid port rejected
    await expect(
      startRemoteBridge(dataDir, { allowLan: false, port: 70000, dispatchFn: dispatch }),
    ).rejects.toThrow(/端口/);

    // Concurrent starts deduplicate safely
    const [s1, s2] = await Promise.all([
      startRemoteBridge(dataDir, { allowLan: false, port: 0, dispatchFn: dispatch }),
      startRemoteBridge(dataDir, { allowLan: false, port: 0, dispatchFn: dispatch }),
    ]);
    expect(s1.url).toBe(s2.url);
    expect(s1.allowRemoteWrite).toBe(false);
    const baseUrl = String(s1.url);

    // Health check requires no auth
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as Record<string, unknown>;
    expect(healthJson.transport).toBe("http");
    expect(healthJson.encrypted).toBe(false);
    expect(typeof healthJson.recommendedTunnel).toBe("string");

    // Cross-origin browser request blocked (DNS rebinding / CSRF defense)
    const badOrigin = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(badOrigin.status).toBe(403);

    // Wrong Content-Type rejected (blocks CORS simple requests)
    const wrongCt = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ code: "123456" }),
    });
    expect(wrongCt.status).toBe(415);

    // Non-object JSON body rejected
    const arrBody = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "[1,2,3]",
    });
    expect(arrBody.status).toBe(400);

    // Oversized body returns 413
    const hugeBody = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(270 * 1024) }),
    });
    expect(hugeBody.status).toBe(413);

    // Brute-force lockout: 5 failed attempts invalidate the pairing code
    const lockMeta = createPairCode(dataDir);
    for (let i = 0; i < 5; i += 1) {
      const fail = await fetch(`${baseUrl}/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "000000", deviceName: "Brute" }),
      });
      expect(fail.status).toBe(401);
    }
    const afterLock = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: lockMeta.code, deviceName: "After Lock" }),
    });
    expect(afterLock.status).toBe(401);

    // Fresh pairing succeeds once
    const pairMeta = createPairCode(dataDir);
    const goodPair = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairMeta.code, deviceName: "Kevin iPhone" }),
    });
    expect(goodPair.status).toBe(200);
    const paired = (await goodPair.json()) as { deviceId: string; token: string };

    // Replay fails
    const replay = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairMeta.code, deviceName: "Replay" }),
    });
    expect(replay.status).toBe(401);

    // Blocked RPCs return 403
    for (const blocked of ["agent.list", "agent.save", "remote.stop", "system.logs"]) {
      const res = await fetch(`${baseUrl}/rpc`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paired.token}`,
        },
        body: JSON.stringify({ method: blocked, params: {} }),
      });
      expect(res.status).toBe(403);
    }

    // Write mode (repair_review) blocked when allowRemoteWrite is false
    const writeBlocked = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${paired.token}`,
      },
      body: JSON.stringify({
        method: "chat.send",
        params: { groupId: "g1", content: "edit files", mode: "repair_review" },
      }),
    });
    expect(writeBlocked.status).toBe(403);

    // _secrets parameter is stripped before dispatch
    let seenParams: Record<string, unknown> = {};
    await stopRemoteBridge(dataDir);
    const spyStarted = await startRemoteBridge(dataDir, {
      allowLan: false,
      port: 0,
      dispatchFn: async (_d, _m, p) => {
        seenParams = p;
        return { groups: [{ id: "g1", name: "G", workspacePath: "/Users/secret/repo", members: [] }] };
      },
    });
    const spyUrl = String(spyStarted.url);
    const gRes = await fetch(`${spyUrl}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${paired.token}`,
      },
      body: JSON.stringify({
        method: "group.list",
        params: { _secrets: { a1: "leaked" }, _secret: "bad", okParam: 1 },
      }),
    });
    expect(gRes.status).toBe(200);
    expect(seenParams).toEqual({ okParam: 1 });
    const gJson = (await gRes.json()) as {
      result: { groups: Array<{ workspacePath: string }> };
    };
    expect(gJson.result.groups[0]?.workspacePath).toBe("repo");

    // Revoking device immediately invalidates token
    await dispatch(dataDir, "remote.revokeDevice", { id: paired.deviceId });
    const afterRevoke = await fetch(`${spyUrl}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${paired.token}`,
      },
      body: JSON.stringify({ method: "group.list", params: {} }),
    });
    expect(afterRevoke.status).toBe(401);
  });
});
