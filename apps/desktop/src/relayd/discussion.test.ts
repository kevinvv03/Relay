import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { teamDelivery } from "./mentions.js";
import { chatDispatch } from "./chat.js";
import { type Data, withDb } from "./db.js";
import { saveAgent } from "./agents.js";
import { createGroup } from "./groups.js";

const members = ["Dev", "Review", "Lead"].map((displayName, i) => ({
  id: String(i), displayName, role: ["developer", "code_reviewer", "general"][i],
}));

describe("team discussion", () => {
  it.each(["你们谈谈对这个方案的看法", "请大家分别说说意见", "各位怎么看？", "Everyone share your perspective", "/讨论 发布风险"])(
    "invites every participant once for %s", text => {
      expect(teamDelivery(text, members)).toEqual({discussion: true, targets: members});
    },
  );

  it.each(["不要请大家发表看法", "你们讨论一下然后合并", "大家给出修复补丁", "> 大家怎么看？",
    "`大家怎么看？`", "~~~txt\n/讨论 泄漏\n~~~", "/分工 大家怎么看？", "说明“大家怎么看”的用法"])(
    "leaves planning intact for %s", text => {
      expect(teamDelivery(text, members).discussion).toBe(false);
    },
  );

  it("respects explicit recipients, ignores quotes and prevents accidental broadcast", () => {
    expect(teamDelivery("> @Dev\n@Lead @Review @Lead 你们谈谈对 A 的看法", members).targets)
      .toEqual([members[2], members[1]]);
    expect(teamDelivery("/讨论 @Removed 风险", members).targets).toEqual([]);
  });

  it("records a failure, resumes without rerunning the first member, and isolates prompts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-discuss-"));
    const bodies: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const index = bodies.push(body);
      if (index === 1) await gate;
      res.writeHead(index === 2 ? 400 : 200, {"content-type":"application/json"});
      res.end(JSON.stringify(index === 2 ? {error:{message:"failed"}} :
        {choices:[{message:{content:"independent-" + index}}]}));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error("missing port");
      const agent = await saveAgent(dir, {kind:"openai_compat", name:"Local", model:"test",
        endpoint: "http://127.0.0.1:" + addr.port});
      const group = createGroup(dir, {name:"Discussion", workspacePath:"",
        members:members.map(({displayName,role})=>({displayName,role,agentId:agent.id}))});
      const req = {groupId:group.id, mode:"team", commandId:"discussion", content:"你们谈谈对发布的看法"};
      expect(chatDispatch(dir, "chat.send", {...req,commandId:"note",mode:"chat"}).run).toBeNull();
      const sent = chatDispatch(dir, "chat.send", req);
      expect(sent.targets).toEqual(["Dev","Review","Lead"]);
      expect(chatDispatch(dir,"chat.send",req)).toEqual(sent);
      const runId = (sent.run as Data).id;
      const messages = () => (chatDispatch(dir,"chat.state",{groupId: group.id}).messages as Data[])
        .filter(m => m.senderKind === "agent");
      await expect.poll(() => bodies.length).toBe(1);
      chatDispatch(dir,"chat.pause",{runId});
      release();
      await expect.poll(()=>messages()[0]?.status).toBe("succeeded");
      expect(bodies).toHaveLength(1);
      chatDispatch(dir,"chat.resume",{runId});
      await expect.poll(()=>messages().map(m=>m.status)).toEqual(["succeeded","failed","succeeded"]);
      expect(bodies).toHaveLength(3);
      expect(bodies.every(b => b.includes("仅讨论") && !b.includes("independent-"))).toBe(true);
      expect(withDb(dir, db=>db.prepare("SELECT state FROM group_runs WHERE id=?").get(String(runId))?.state)).toBe("failed");
    } finally {
      release();
      server.closeAllConnections();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      rmSync(dir,{recursive:true,force:true});
    }
  });
});
