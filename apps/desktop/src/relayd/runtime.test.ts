import { resolveGroupSecrets } from "./server.js";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureWorkspaceDiff,
  chatDispatch,
  ensureChatTables,
  parseMentions,
  parseReviewVerdict,
  recoverStaleRuns,
} from "./chat.js";
import { nowIso, withTx } from "./db.js";
import {
  clearCancelMarker,
  countCompleteLines,
  readTranscriptSteps,
  setCancelMarker,
} from "./nativeAntigravity.js";
import {
  encodeWsFrame,
  extractLastAssistantText,
  findBinary,
  inspectSocketState,
} from "./nativeCodex.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-ts-runtime-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("relayd runtime helpers", () => {
  it("parses @mentions longest-first without duplicates", () => {
    const members = [
      { id: "1", displayName: "Dev" },
      { id: "2", displayName: "Dev Senior" },
      { id: "3", displayName: "Reviewer" },
    ];
    const matched = parseMentions("@Dev Senior 请修复，顺便问 @Reviewer 和 @Dev Senior", members);
    expect(parseMentions("> @Dev Senior\n@Dev @Reviewer\n~~~js\n@Dev Senior", members)
      .map(m => m.id)).toEqual(["1","3"]);
    expect(matched.map((m) => m.id)).toEqual(["2", "3"]);
  });

  it("strictly parses review verdict JSON and rejects contradictory approved", () => {
    const ok = parseReviewVerdict('looks good\n```json\n{"verdict":"approved","blocking":[],"summary":"all clear"}\n```');
    expect(ok).toEqual({ verdict: "approved", blocking: [], summary: "all clear" });

    const contradictory = parseReviewVerdict(
      '```json\n{"verdict":"approved","blocking":["missing test"],"summary":"bad"}\n```',
    );
    expect(contradictory.verdict).toBe("changes_required");
    expect(contradictory.blocking).toEqual(["missing test"]);

    expect(parseReviewVerdict('{"verdict":"approved","summary":"ok"}').verdict).toBe("");
    expect(parseReviewVerdict('{"verdict":"approved","blocking":[1],"summary":"ok"}').verdict).toBe("");
    expect(parseReviewVerdict('{"verdict":"approved","blocking":[],"summary":"ok"}',["open"]).verdict).toBe("needs_info");
    const proseOnly = parseReviewVerdict("approved! looks great!");
    expect(proseOnly.verdict).toBe("");
  });

  it("captures git diff and untracked files", () => {
    const repo = makeTempDir();
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "hello\n");
    execFileSync("git", ["add", "a.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "hello world\n");
    writeFileSync(join(repo, "b.txt"), "new file\n");

    const diff = captureWorkspaceDiff(repo);
    expect(diff).toContain("hello world");
    expect(diff).toContain("# untracked: b.txt");
    expect(diff).toContain("new file");
  });

  it("recovers stale running runs and messages on startup", () => {
    const dir = makeTempDir();
    const now = nowIso();
    withTx(dir, (db) => {
      ensureChatTables(db);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
          active_member_id, latest_diff, latest_verdict, created_at, updated_at)
         VALUES ('r1', 'g1', 1, 'running', 'repair_review', 'fix bug', 1, 2, 'm1', '', '', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO group_messages
         (id, group_id, sender_kind, member_id, member_name, role, content, status,
          run_id, mode, verdict, diff_text, error, created_at, updated_at)
         VALUES ('msg1', 'g1', 'agent', 'm1', 'Dev', 'developer', 'running...', 'running',
                 'r1', 'repair_review', '', '', '', ?, ?)`,
      ).run(now, now);
    });
    const result = recoverStaleRuns(dir);
    expect(result.runsRecovered).toBe(1);
    expect(result.messagesRecovered).toBe(1);
  });

  it("supports chat.pause and chat.resume state transitions", async () => {
    const dir = makeTempDir();
    const now = nowIso();
    withTx(dir, (db) => {
      db.prepare(
        `INSERT INTO agent_connections
         (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
         VALUES ('a1', 'Test', 'openai_compat', 'http://127.0.0.1:9', 'm', 0, 'available', '', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
         VALUES ('g1', 'Demo', '', '', 1, ?)`,
      ).run(now);
      db.prepare(
        `INSERT INTO group_members
         (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
         VALUES ('m1', 'g1', 'Dev', 'developer', 'a1', '', '', '', 0, ?)`,
      ).run(now);
      ensureChatTables(db);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
          active_member_id, latest_diff, latest_verdict, created_at, updated_at)
         VALUES ('r1', 'g1', 1, 'running', 'repair_review', 'test', 0, 2, 'm1', '', '', ?, ?)`,
      ).run(now, now);
    });

    const original = process.send;
    try {
      process.send = ((message: {request:string;ids:string[]}) => {
        expect(message.ids).toEqual(["a1"]);
        process.emit("message", {request:message.request,secrets:{a1:"fixture",other:"ignored"}}, undefined);
        return true;
      }) as typeof process.send;
      expect(await resolveGroupSecrets(dir,"chat.resume",{runId:"r1",groupId:"spoof"}))
        .toEqual({a1:"fixture"});
      process.send = ((message: {request:string}) => {
        process.emit("message", {request:message.request,unavailable:true}, undefined);
        return true;
      }) as typeof process.send;
      await expect(resolveGroupSecrets(dir,"chat.resume",{runId:"r1"})).rejects.toThrow("系统安全存储不可用");
    } finally {
      process.send = original;
    }
    const paused = chatDispatch(dir, "chat.pause", { runId: "r1" });
    expect((paused.run as { state: string }).state).toBe("paused");

    expect(chatDispatch(dir, "chat.owner", { runId: "r1" })).toEqual({ groupId: "g1" });
    expect(() => chatDispatch(dir, "chat.resume", {runId:"r1"})).toThrow("恢复记录");
    expect(() => chatDispatch(dir, "chat.send", {groupId:"g1",content:"@Dev hello"})).toThrow("运行中");
    expect(chatDispatch(dir, "chat.state", {groupId:"g1"}).messages).toHaveLength(0);
    const stopped = chatDispatch(dir, "chat.stop", { runId: "r1" });
    expect((stopped.run as { state: string }).state).toBe("stopped");
    expect(() => chatDispatch(dir, "chat.stop", {runId:"r1"})).toThrow("结束");
    const params = { groupId:"g1", content:"> @Dev hello", commandId:"same" };
    const first = chatDispatch(dir,"chat.send",params);
    expect(first.run).toBeNull();
    expect(chatDispatch(dir,"chat.send",params)).toEqual(first);
    expect(() => chatDispatch(dir,"chat.send",{...params,content:"changed"})).toThrow("标识");
    expect(chatDispatch(dir,"chat.send",{...params,commandId:"next"})).not.toEqual(first);
    expect(() => chatDispatch(dir,"chat.send",{...params,_remoteWrite:false,mode:"team"})).toThrow("写入");
    expect(() => chatDispatch(dir,"chat.accept",{runId:"r1",_remoteWrite:false})).toThrow("授权");
    expect(() => chatDispatch(dir,"chat.pause",{runId:"r1",epoch:0,_remoteWrite:true})).toThrow("刷新");
    const latest = chatDispatch(dir,"chat.state",{groupId:"g1",limit:1});
    const [row] = latest.messages as {cursor:number;id:string}[];
    expect(latest.hasOlder).toBe(true);
    expect(chatDispatch(dir,"chat.state",{groupId:"g1",before:row.cursor}).messages).toHaveLength(2);
    expect(chatDispatch(dir,"chat.state",{groupId:"g1",after:row.cursor}).messages).toHaveLength(0);
    withTx(dir,db=>db.prepare("UPDATE group_messages SET content='completed' WHERE id=?").run(row.id));
    expect(chatDispatch(dir,"chat.state",{groupId:"g1",after:row.cursor,refresh:[row.id]}).messages)
      .toMatchObject([{content:"completed",id:row.id}]);
  });

  it("encodes websocket frames, extracts assistant text, and inspects socket states", () => {
    const frame = encodeWsFrame(Buffer.from("hi"));
    expect(frame[0]).toBe(0x81);
    expect(frame[1]).toBe(0x82); // masked + len 2
    expect(frame.length).toBe(2 + 4 + 2);

    const text = extractLastAssistantText({
      turns: [
        {
          items: [
            { type: "userMessage", content: [{ text: "hello" }] },
            { type: "agentMessage", text: "RELAY_NATIVE_E2E_OK" },
          ],
        },
      ],
    });
    expect(text).toBe("RELAY_NATIVE_E2E_OK");

    const missing = inspectSocketState(join(makeTempDir(), "nope.sock"));
    expect(missing).toBe("missing");
  });

  it("resolves absolute binary paths and falls back to basename search", () => {
    const binDir = makeTempDir();
    const fakeBin = join(binDir, "my-test-codex");
    writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeBin, 0o755);

    expect(findBinary(fakeBin)).toBe(fakeBin);
    expect(findBinary("/nonexistent/user/my-test-codex", [binDir])).toBe(fakeBin);
  });

  it("handles antigravity transcript cursor and cancel marker registry", () => {
    const dir = makeTempDir();
    const transcript = join(dir, "transcript.jsonl");
    writeFileSync(
      transcript,
      '{"step":1,"role":"user"}\n{"step":2,"role":"assistant","text":"done"}\n{"partial',
    );
    expect(countCompleteLines(transcript)).toBe(2);
    const steps = readTranscriptSteps(transcript, 1);
    expect(steps).toHaveLength(1);
    expect(steps[0].text).toBe("done");

    setCancelMarker(dir, "sid-123", "run-1", "stop", "prompt");
    clearCancelMarker(dir, "sid-123");
  });

  it("runs a full multi-round repair_review rework loop via real HTTP", {timeout:30000}, async () => {
    const dir = makeTempDir();
    const repo = makeTempDir();
    execFileSync("git", ["init", "-q",repo]);
    execFileSync("git", ["-C",repo,"-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qm","init","--allow-empty"]);
    let devCalls = 0;
    let revCalls = 0;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as {
          messages?: Array<{ role: string; content: string }>;
          cwd?: string;
          sandbox?: string;
        };
        const sys = parsed.messages?.[0]?.content ?? "";
        let reply: string;
        if (sys.startsWith("阻塞项核验")) {
          const raw = parsed.messages?.at(-1)?.content ?? "";
          const version = JSON.parse(raw.split("只输出 JSON，结构为 ").at(-1)!).version;
          const developer = sys.includes("你是开发者");
          reply = JSON.stringify({version,items:[{id:"B1",decision:developer?"repair":"accept",
            evidence:"result.txt line 1 lacks a zero check",...(developer?{plan:"add a zero check"}:{})}]});
        } else if (sys.includes("代码评审者")) {
          revCalls += 1;
          reply =
            revCalls === 1
              ? '发现遗漏边界条件\n```json\n{"verdict":"changes_required","blocking":["补充除零测试"],"summary":"缺少除零保护"}\n```'
              : revCalls > 2 ? '{"verdict":"approved","blocking":[],"resolved":[],"summary":"Rechecked current scope"}'
              : '已核对修复与测试\n```json\n{"verdict":"approved","blocking":[],"resolved":[{"id":"B1","evidence":"result.txt line 1"}],"summary":"全部阻塞项已解决"}\n```';
        } else {
          devCalls += 1;
          const active = chatDispatch(dir,"chat.state",{groupId:"g1"}).activeRun as {workspace:string};
          expect(parsed.sandbox).toBe("workspace-write");
          expect(parsed.cwd).toBe(active.workspace);
          writeFileSync(join(active.workspace,"result.txt"),"run"+devCalls);
          reply =
            devCalls === 1
              ? "第 1 轮已提交初稿"
              : "第 2 轮已补充除零保护与测试";
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const writer = join(dir, "test-codex");
    writeFileSync(writer, `#!/usr/bin/env node
const args = process.argv.slice(2);
const body = JSON.stringify({messages:[{role:"system",content:args.at(-1)}],
  cwd:args[args.indexOf("-C")+1], sandbox:args[args.indexOf("--sandbox")+1]});
fetch("http://127.0.0.1:${port}", {method:"POST",body}).then(r=>r.json()).then(data=>
  require("node:fs").writeFileSync(args[args.indexOf("-o")+1],data.choices[0].message.content));
`, {mode:0o755});

    try {
      const now = nowIso();
      withTx(dir, (db) => {
        db.prepare(
          `INSERT INTO agent_connections
           (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
           VALUES ('a1', 'MockOAI', 'openai_compat', ?, 'test-model', 0, 'available', '', ?, ?)`,
        ).run(`http://127.0.0.1:${port}`, now, now);
        db.prepare(
          `INSERT INTO agent_connections
           (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
           VALUES ('writer', 'File tools', 'codex_cli', ?, '', 0, 'available', '', ?, ?)`,
        ).run(writer, now, now);
        db.prepare(
          `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
           VALUES ('g1', 'Rework Crew', ?, '', 1, ?)`,
        ).run(repo,now);
        db.prepare(
          `INSERT INTO group_members
           (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
           VALUES ('m1', 'g1', '开发', 'developer', 'writer', '', '', '', 0, ?),
                  ('m2', 'g1', '审查', 'code_reviewer', 'a1', '', '', '', 1, ?)`,
        ).run(now, now);
      });

      const sent = chatDispatch(dir, "chat.send", {
        groupId: "g1",
        mode: "repair_review",
        content: "@开发 实现安全除法",
      });
      const runId = (sent.run as { id: string }).id;

      chatDispatch(dir, "chat.pause", {runId});
      await expect.poll(() => {
        const active = chatDispatch(dir,"chat.state",{groupId:"g1"}).activeRun as {steps:{status:string}[]};
        return active.steps[0]?.status;
      }, {timeout:10000}).toBe("succeeded");
      expect(revCalls).toBe(0);
      expect(recoverStaleRuns(dir).runsRecovered).toBe(0);
      chatDispatch(dir, "chat.resume", {runId});
      let state = "running";
      let round = 0;
      let verdict = "";
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const st = chatDispatch(dir, "chat.state", { groupId: "g1" });
        const run = st.activeRun as { state: string; round: number; latestVerdict: string };
        state = run.state;
        round = run.round;
        verdict = run.latestVerdict;
        if (state !== "running") break;
      }

      expect(devCalls).toBe(2);
      expect(revCalls).toBe(2);
      expect(round).toBe(2);
      expect(verdict).toBe("approved");
      expect(state).toBe("awaiting_accept");

      const {version,workspace,controlEpoch} = chatDispatch(dir,"chat.state",{groupId:"g1"}).activeRun as
        {version:string;workspace:string;controlEpoch:number};
      expect(() => chatDispatch(dir,"chat.accept",{runId,force:true,version})).toThrow("测试");
      chatDispatch(dir,"chat.reviewControl",{runId,version,action:"test",status:"passed",detail:"verified run2",epoch:controlEpoch});
      writeFileSync(join(workspace,"result.txt"),"run3");
      expect(() => chatDispatch(dir,"chat.accept",{runId,version,force:true})).toThrow("版本");
      writeFileSync(join(workspace,"result.txt"),"run2");
      const accepted = chatDispatch(dir, "chat.accept", { runId, version });
      expect((accepted.run as { state: string }).state).toBe("accepted");
      writeFileSync(join(repo,"scope.txt"),"alpha");
      const preview = chatDispatch(dir,"chat.preview",{groupId:"g1"});
      const review = {mode:"review_once",groupId:"g1",content:"check"};
      expect(() => chatDispatch(dir,"chat.send",review)).toThrow("确认");
      const single = chatDispatch(dir,"chat.send",{...review,version:preview.digest}).run as {id:string};
      const latest = () => chatDispatch(dir,"chat.state",{groupId:"g1"}).activeRun as
        {state:string;version:string;controlEpoch:number};
      await expect.poll(() => latest().state,{timeout:10000}).toBe("awaiting_accept");
      const cmd = {runId:single.id,epoch:latest().controlEpoch,action:"takeover"};
      chatDispatch(dir,"chat.reviewControl",cmd);
      expect(() => chatDispatch(dir,"chat.resume",{runId:single.id})).toThrow("交还");
      expect(() => chatDispatch(dir,"chat.reviewControl",cmd)).toThrow("刷新");
      writeFileSync(join(repo,"scope.txt"),"bravo");
      const handback = {...cmd,epoch:latest().controlEpoch,action:"handback"};
      expect(() => chatDispatch(dir,"chat.reviewControl",handback)).toThrow("审查范围");
      const changed = chatDispatch(dir,"chat.preview",{groupId:"g1"});
      chatDispatch(dir,"chat.reviewControl",{...handback,version:changed.digest,sections:[0]});
      await expect.poll(() => latest().state,{timeout:10000}).toBe("awaiting_accept");
      expect(latest().version).not.toBe(preview.digest);
      expect(devCalls).toBe(2);
      expect(revCalls).toBe(4);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

it("batches independent claims and resumes with the accepted work", async () => {
  const dir = makeTempDir();
  let count = 0;
  let pending = 0;
  let peak = 0;
  const server = createServer((req, res) => {
    req.resume();
    const call = ++count;
    peak = Math.max(peak, ++pending);
    const content = call === 1 ? JSON.stringify({
      summary: "check",
      delegations: ["A","B"].map(task => ({memberId:"m2",task})),
    }) : JSON.stringify(call <= 3 ? {claimed:true,reason:"I can do this"} : call === 6 ? {
      decision:"approve", summary:"Reviewed", revisions:[],
      checks:[{task:1,version:1,status:"pass",evidence:"A checked"},{task:2,version:1,status:"pass",evidence:"B checked"}],
    } : {claimed:true, result:"ok"});
    setTimeout(() => {
      pending--;
      res.writeHead(200, { "Content-Type":"application/json" });
      res.end(JSON.stringify({choices:[{message:{content}}]}));
    }, call === 2 || call === 3 ? 160 : 5);
  });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const now = nowIso();
      withTx(dir, (db) => {
        db.prepare(
          `INSERT INTO agent_connections
           (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
           VALUES ('a1', 'MockOAI', 'openai_compat', ?, 'test-model', 0, 'available', '', ?, ?)`,
        ).run(`http://127.0.0.1:${port}`, now, now);
        db.prepare(
          `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
           VALUES ('g1', 'Rework Crew', '', '', 1, ?)`,
        ).run(now);
        db.prepare(
          `INSERT INTO group_members
           (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
           VALUES ('m1', 'g1', '开发', 'general', 'a1', '', '', '', 0, ?),
                  ('m2', 'g1', '审查', 'code_reviewer', 'a1', '', '', '', 1, ?)`,
        ).run(now, now);
      });

      const req = {groupId:"g1", mode:"team", content:"@开发 test", commandId:"job"};
      const sent = chatDispatch(dir,"chat.send",req);
      const runId = (sent.run as {id:string}).id;
      expect(chatDispatch(dir,"chat.send",req)).toEqual(sent);
      await expect.poll(() => count).toBe(3);
      chatDispatch(dir,"chat.pause",{runId});
      await expect.poll(() => pending).toBe(0);
      expect(peak).toBe(2);
      await new Promise(r => setTimeout(r, 50));
      chatDispatch(dir,"chat.resume",{runId});
      await expect.poll(() => (chatDispatch(dir,"chat.state",{groupId:"g1"}).activeRun as {state:string}).state).toBe("awaiting_accept");
      expect(count).toBe(6);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});
