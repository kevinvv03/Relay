import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withDb } from "./db.js";
import { memberPromptText, configureBuiltinRole, createCustomRole, resetBuiltinRole, resolveRole } from "./roles.js";
import { teamDelivery } from "./mentions.js";
import { dispatch, startUnixServer } from "./server.js";

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-node-core-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("TS relayd core", () => {
  it("lists 7 built-in roles, supports 3 prompt modes, legacy alias, and custom roles", async () => {
    const data = makeTmp();
    const rolesRes = (await dispatch(data, "role.list", {})) as {
      roles: Array<{ id: string; promptMode: string; effectivePrompt: string }>;
    };
    expect(rolesRes.roles.map((r) => r.id)).toEqual([
      "architect",
      "design_reviewer",
      "developer",
      "code_reviewer",
      "tester",
      "general",
      "leader",
    ]);

    const appended = (await dispatch(data, "role.configure", {
      id: "developer",
      promptMode: "append",
      promptText: "禁止跳过测试",
    })) as { role: { promptMode: string; effectivePrompt: string } };
    expect(appended.role.promptMode).toBe("append");
    expect(appended.role.effectivePrompt).toContain("禁止跳过测试");

    const custom = (await dispatch(data, "role.createCustom", {
      name: "安全审计员",
      description: "检查越权",
      accessMode: "read_only",
      promptText: "扫描敏感凭据",
      structuredVerdict: true,
    })) as { role: { id: string; name: string } };
    expect(custom.role.id.startsWith("custom_")).toBe(true);

    const updated = (await dispatch(data, "role.updateCustom", {
      id: custom.role.id,
      name: "安全专家",
      description: "更新描述",
      accessMode: "read_only",
      promptText: "检查注入与越权",
      structuredVerdict: true,
    })) as { role: { name: string } };
    expect(updated.role.name).toBe("安全专家");

    const reset = (await dispatch(data, "role.reset", { id: "developer" })) as {
      role: { promptMode: string };
    };
    expect(reset.role.promptMode).toBe("default");
  });

  it("distinguishes following the global role from extending its original rules", () => {
    const data = makeTmp();
    const base = {defaultPrompt:"built-in", effectivePrompt:"global"};
    expect(memberPromptText(base, "", "unused")).toBe("global");
    expect(memberPromptText(base, "append", "note")).toBe("built-in\n\n【补充规则与约束】\nnote");
    expect(memberPromptText(base, "inherit_append", "note")).toBe("global\n\n【补充规则与约束】\nnote");
    expect(memberPromptText(base, "override", "note")).toBe("note");
    expect(() => configureBuiltinRole(data, {id:"leader", promptMode:"inherit_append", promptText:"note"})).toThrow();
  });

  it("keeps the built-in Leader read-only and independent of existing custom roles", () => {
    const data = makeTmp();
    const custom = createCustomRole(data, {name: "Leader", promptText: "原有职责"});
    const base = resolveRole(data, "leader");
    expect(base).toMatchObject({name: "Leader", accessMode: "read_only", structuredVerdict: false});
    const appended = configureBuiltinRole(data, {id: "leader", promptMode: "append", promptText: "先查证据"});
    expect(appended.effectivePrompt).toContain(base.defaultPrompt);
    expect(appended.effectivePrompt).toContain("先查证据");
    const changed = configureBuiltinRole(data, {
      id: "leader", promptMode: "override", promptText: "按页复核", accessMode: "workspace_write",
    });
    expect(changed).toMatchObject({accessMode: "read_only", effectivePrompt: "按页复核"});
    expect(resetBuiltinRole(data, {id: "leader"})).toEqual(base);
    expect(resolveRole(data, custom.id)).toEqual(custom);
  });

  it("prefers explicit assignments, then the first Leader, preserving fallback and discussion", () => {
    const custom = {id: "c", displayName: "Leader", role: "custom_1"};
    const editor = {id: "e", displayName: "主编", role: "general"};
    const architect = {id: "a", displayName: "设计", role: "architect"};
    const leader = {id: "l", displayName: "协调员", role: "leader"};
    const backup = {id: "b", displayName: "副手", role: "leader"};
    const members = [custom, editor, architect, leader, backup];
    expect(teamDelivery("/分工 请 @主编 安排 @协调员 协作", members).targets).toEqual([editor]);
    expect(teamDelivery("@Leader 牵头", members).targets).toEqual([custom]);
    expect(teamDelivery("@未知 @协调员 牵头", members).error).toContain("未找到负责人");
    expect(teamDelivery("> @主编\n制作月报", members).targets).toEqual([leader]);
    expect(teamDelivery("/分工 做月报", members.slice(0, 3)).targets).toEqual([architect]);
    expect(teamDelivery("做月报", members.slice(0, 2)).targets).toEqual([editor]);
    expect(teamDelivery("做月报", [custom, {...editor, role: "tester"}]).targets).toEqual([custom]);
    expect(teamDelivery("/讨论 请发表看法", members)).toEqual({discussion: true, targets: members});
  });

  it("creates groups transactionally, keeps scoped prompts isolated, and removes orphans", async () => {
    const data = makeTmp();
    withDb(data, (db) => {
      db.prepare(
        `INSERT INTO agent_connections
         (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
         VALUES ('a1', 'Codex', 'codex_cli', 'codex', '', 0, 'available', 'ok', '2026-01-01', '2026-01-01')`,
      ).run();
    });

    const created = (await dispatch(data, "group.create", {
      name: "Repair Crew",
      members: [
        {
          displayName: "开发",
          role: "developer",
          agentId: "a1",
          promptMode: "override",
          promptText: "仅本群专属规则",
        },
        {
          displayName: "评审",
          role: "reviewer",
          agentId: "a1",
        },
      ],
    })) as {
      group: {
        id: string;
        members: Array<{
          role: string;
          roleName: string;
          promptMode: string;
          promptText: string;
        }>;
      };
    };
    expect(created.group.members[0]?.promptMode).toBe("override");
    expect(created.group.members[1]?.role).toBe("code_reviewer");
    expect(created.group.members[1]?.roleName).toBe("代码评审者");

    // Global developer stays default
    const roles = (await dispatch(data, "role.list", {})) as {
      roles: Array<{ id: string; promptMode: string }>;
    };
    expect(roles.roles.find((r) => r.id === "developer")?.promptMode).toBe(
      "default",
    );

    // Seed an orphan message & run and ensure group.remove cleans both
    withDb(data, (db) => {
      db.prepare(
        `INSERT INTO group_messages
         (id, group_id, sender_kind, content, created_at, updated_at)
         VALUES ('m1', ?, 'user', 'hi', '2026-01-01', '2026-01-01')`,
      ).run(created.group.id);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, state, mode, requirement, created_at, updated_at)
         VALUES ('r1', ?, 'stopped', 'chat', 'hi', '2026-01-01', '2026-01-01')`,
      ).run(created.group.id);
    });

    await expect(
      dispatch(data, "group.pin", { id: created.group.id, pinned: "false" }),
    ).rejects.toThrow(/布尔/);
    const pinned = (await dispatch(data, "group.pin", {
      id: created.group.id,
      pinned: true,
    })) as { group: { pinned: boolean } };
    expect(pinned.group.pinned).toBe(true);
    const second = (await dispatch(data, "group.create", {
      name: "Second group",
      workspacePath: data,
      description: "",
      members: [
        {
          displayName: "开发2",
          role: "developer",
          agentId: "a1",
        },
      ],
    })) as { group: { id: string } };
    const listedAfterPin = (await dispatch(data, "group.list", {})) as {
      groups: Array<{ id: string; pinned: boolean }>;
    };
    expect(listedAfterPin.groups[0]?.id).toBe(created.group.id);
    expect(listedAfterPin.groups[0]?.pinned).toBe(true);
    expect(listedAfterPin.groups[1]?.id).toBe(second.group.id);
    await dispatch(data, "group.remove", { id: second.group.id });

    await dispatch(data, "group.remove", { id: created.group.id });
    withDb(data, (db) => {
      const m = db
        .prepare("SELECT count(*) AS cnt FROM group_messages")
        .get() as { cnt: number };
      const r = db
        .prepare("SELECT count(*) AS cnt FROM group_runs")
        .get() as { cnt: number };
      expect(m.cnt).toBe(0);
      expect(r.cnt).toBe(0);
    });
  });

  it("supports local copy workflow and idempotent commandId", async () => {
    const data = makeTmp();
    const first = (await dispatch(data, "local.create", {
      commandId: "cmd-1",
      title: "Fix JSON",
      name: "settings.json",
      mode: "repair_review",
      requirement: "Normalize whitespace",
      source: '{"a": 1  }',
    })) as { id: string; revision: number; state: string; versions: string[]; current: { digest: string } };
    expect(first.versions.length).toBe(2);
    expect(first.state).toBe("pending");

    // Same commandId returns identical snapshot
    const replay = (await dispatch(data, "local.create", {
      commandId: "cmd-1",
      title: "Fix JSON",
      name: "settings.json",
      mode: "repair_review",
      requirement: "Normalize whitespace",
      source: '{"a": 1  }',
    })) as { id: string };
    expect(replay.id).toBe(first.id);

    const accepted = (await dispatch(data, "local.update", {
      commandId: "cmd-2",
      id: first.id,
      revision: first.revision,
      action: "accept",
      digest: first.current.digest,
    })) as { state: string };
    expect(accepted.state).toBe("accepted");
  });

  it("serves JSON-RPC 2.0 over a private Unix Domain Socket", async () => {
    const data = makeTmp();
    const srv = await startUnixServer(data);
    try {
      const response = await new Promise<{
        result?: { transport?: string; mode?: string };
      }>((resolve, reject) => {
        const client = createConnection(srv.socketPath);
        let buf = "";
        client.setEncoding("utf8");
        client.on("connect", () => {
          client.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "system.status",
              params: {},
            }) + "\n",
          );
        });
        client.on("data", (chunk: string) => {
          buf += chunk;
          if (buf.includes("\n")) {
            client.end();
            resolve(JSON.parse(buf.trim()));
          }
        });
        client.on("error", reject);
      });
      expect(response.result?.transport).toBe("unix-socket");
      expect(response.result?.mode).toBe("local");
    } finally {
      await srv.close();
    }
  });
});
