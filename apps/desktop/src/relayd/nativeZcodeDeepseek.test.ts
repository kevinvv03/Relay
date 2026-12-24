import { describe, expect, it } from "vitest";
import { getAgentManifest } from "./adapters/manifests.js";
import { iconForKind, detectLocalAgents } from "./agents.js";
import { checkAgentCompatibility } from "./compatibility.js";
import { buildDeepseekHeadlessArgs } from "./nativeDeepseek.js";
import { buildZcodeCommandArgs } from "./nativeZcode.js";

describe("ZCode and DeepSeek Harness adapters", () => {
  it("declares honest manifests and compatibility reports", () => {
    expect(getAgentManifest("zcode_desktop").capabilities.readOnlySandbox).toBe(true);
    expect(getAgentManifest("zcode_cli").capabilities.resume).toBe(true);
    expect(getAgentManifest("deepseek_desktop").capabilities.streaming).toBe(true);
    expect(getAgentManifest("deepseek_cli").capabilities.readOnlySandbox).toBe(false);

    expect(checkAgentCompatibility("zcode_desktop", "ZCode.app 4.1.2").level).toBe("observed");
    expect(checkAgentCompatibility("zcode_cli", "zcode 0.18.3").level).toBe("observed");
    expect(
      checkAgentCompatibility("deepseek_desktop", "DeepSeek Harness 0.3.0-rc.3").level,
    ).toBe("observed");
    expect(checkAgentCompatibility("deepseek_cli", "dsh 0.3.0-rc.3").level).toBe("observed");
  });

  it("builds safe command arguments for read-only and resume modes", () => {
    expect(
      buildZcodeCommandArgs({
        prompt: "Review diff",
        cwd: "/tmp/repo",
        readOnly: true,
        sessionId: "sess_abc123",
      }),
    ).toEqual([
      "-p",
      "Review diff",
      "--no-color",
      "--surface",
      "desktop",
      "--mode",
      "plan",
      "--cwd",
      "/tmp/repo",
      "--resume",
      "sess_abc123",
    ]);

    expect(
      buildZcodeCommandArgs({
        prompt: "Edit code",
        readOnly: false,
      }),
    ).toContain("edit");

    expect(
      buildDeepseekHeadlessArgs({
        sessionId: "session-xyz",
        useStdin: true,
      }),
    ).toEqual(["headless", "--session-id", "session-xyz", "-"]);
  });

  it("detects installed local ZCode and DeepSeek Harness apps with icons", async () => {
    const detected = await detectLocalAgents();
    const kinds = detected.map((d) => d.kind);
    expect(kinds).toContain("zcode_desktop");
    expect(kinds).toContain("zcode_cli");
    expect(kinds).toContain("deepseek_desktop");
    expect(kinds).toContain("deepseek_cli");

    const zcodeApp = detected.find((d) => d.kind === "zcode_desktop");
    const dshApp = detected.find((d) => d.kind === "deepseek_desktop");
    if (zcodeApp?.found) {
      expect(zcodeApp.status).toBe("available");
      expect(iconForKind("zcode_desktop")).toMatch(/^data:image\/png;base64,/);
    }
    if (dshApp?.found) {
      expect(dshApp.status).toBe("available");
      expect(iconForKind("deepseek_desktop")).toMatch(/^data:image\/png;base64,/);
    }
  });
});
