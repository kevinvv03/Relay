import { describe, expect, it } from "vitest";
import { buildCodexMcpConfigArgs, getAgentManifest } from "./manifests.js";

describe("adapter manifests & MCP config helper", () => {
  it("declares honest protocol capabilities for all 5 agent kinds", () => {
    const cxNative = getAgentManifest("codex_desktop");
    expect(cxNative.capabilities.resume).toBe(true);
    expect(cxNative.capabilities.streaming).toBe(true);
    expect(cxNative.capabilities.mcp).toBe(true);

    const cxCli = getAgentManifest("codex_cli");
    expect(cxCli.protocol).toBe("codex-exec-jsonl");
    expect(cxCli.capabilities.resume).toBe(true);

    const ag = getAgentManifest("antigravity_desktop");
    expect(ag.capabilities.streaming).toBe(false);
    expect(ag.capabilities.readOnlySandbox).toBe(false);
  });

  it("builds standard Codex -c mcp_servers.* arguments safely", () => {
    expect(buildCodexMcpConfigArgs()).toEqual(["-c", "mcp_servers={}"]);
    expect(
      buildCodexMcpConfigArgs([
        {
          name: "relay-state",
          command: "node",
          args: ["mcp.js"],
          env: [
            { name: "RELAY_TOKEN", value: "abc" },
            { name: "INVALID-KEY", value: "ignored" },
          ],
        },
      ]),
    ).toEqual([
      "-c",
      "mcp_servers={}",
      "-c",
      'mcp_servers.relay-state.command="node"',
      "-c",
      'mcp_servers.relay-state.args=["mcp.js"]',
      "-c",
      'mcp_servers.relay-state.env.RELAY_TOKEN="abc"',
    ]);
  });
});
