import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPairCode,
  getRemoteStatus,
  startRemoteBridge,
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
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await stopRemoteBridge(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Remote Bridge security and RPC allowlist", () => {
  it("defaults to disabled, enforces single-use pairing, allowlist, and revoke", async () => {
    const dataDir = makeTmp();
    expect(getRemoteStatus(dataDir).enabled).toBe(false);

    const started = await startRemoteBridge(dataDir, {
      allowLan: false,
      port: 0,
      dispatchFn: dispatch,
    });
    expect(started.enabled).toBe(true);
    const baseUrl = String(started.url);

    // Health check requires no auth
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);

    // Unauthenticated RPC is rejected
    const unauth = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "group.list", params: {} }),
    });
    expect(unauth.status).toBe(401);

    // Wrong pairing code is rejected
    const pairMeta = createPairCode(dataDir);
    const wrongPair = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "000000", deviceName: "Bad Phone" }),
    });
    expect(wrongPair.status).toBe(401);

    // Valid pairing succeeds once and issues bearer token
    const goodPair = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairMeta.code, deviceName: "Kevin iPhone" }),
    });
    expect(goodPair.status).toBe(200);
    const paired = (await goodPair.json()) as { deviceId: string; token: string };
    expect(paired.token.length).toBeGreaterThan(20);

    // Reusing the same code fails immediately
    const replayPair = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairMeta.code, deviceName: "Replay Phone" }),
    });
    expect(replayPair.status).toBe(401);

    // Allowlisted RPC succeeds
    const groupRes = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${paired.token}`,
      },
      body: JSON.stringify({ method: "group.list", params: {} }),
    });
    expect(groupRes.status).toBe(200);
    const groupJson = (await groupRes.json()) as { ok: boolean; result: { groups: unknown[] } };
    expect(groupJson.ok).toBe(true);
    expect(Array.isArray(groupJson.result.groups)).toBe(true);

    // Non-allowlisted RPCs (agent credentials / admin) are strictly blocked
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

    // Revoking device immediately invalidates token
    await dispatch(dataDir, "remote.revokeDevice", { id: paired.deviceId });
    const afterRevoke = await fetch(`${baseUrl}/rpc`, {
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
