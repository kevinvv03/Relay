import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inputRecorder, readAgentInput, type InputRecorder } from "./agentInput.js";
import { conversationDispatch } from "./conversations.js";
import { closeDatabase, openDatabase } from "./db.js";
import { clearDirectThread, regenerateDirectMessage } from "./direct.js";

let dir: string;
const db = () => openDatabase(dir);
const group = {kind:"group", ownerId:"one", messageId:"reply"} as const;
const direct = {...group, kind:"direct"} as const;
const prompt = (content:string) => ({messages:[{role:"user" as const, content}]});
const record = (kind:"group" | "direct", id = "reply") => inputRecorder(dir, kind, id, "codex_desktop");
const count = () => db().prepare("SELECT COUNT(*) AS n FROM agent_inputs").get()?.n;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-agent-input-"));
  db().exec(`
    INSERT INTO groups (id, name, created_at) VALUES ('one','same',''), ('other','same','');
    INSERT INTO direct_threads (id, title, agent_id, created_at, updated_at)
      VALUES ('one','same','unbound','',''), ('other','same','unbound','','');
    INSERT INTO group_messages (id, group_id, sender_kind, content, status, created_at, updated_at)
      VALUES ('reply','one','agent','','running','1',''), ('old','one','agent','','succeeded','1',''),
             ('user','one','user','','sent','1',''), ('system','one','system','','sent','1','');
    INSERT INTO direct_messages (id, thread_id, role, content, created_at, updated_at)
      VALUES ('reply','one','assistant','','1',''), ('user','one','user','','0','');
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
  closeDatabase(dir);
  rmSync(dir, {recursive:true, force:true});
});

it("isolates simultaneous calls by kind and owner, including while running and after restart", () => {
  const saveGroup = record("group");
  const saveDirect = record("direct");
  const long = "Basic usage\n" + "行\t".repeat(40000) + "\nend";
  const messages = (["system","developer","user","assistant","schema"] as const)
    .map((role, i) => ({role, content:i === 2 ? long : role, imageCount:i === 2 ? 2 : 0}));
  saveDirect(prompt("first attempt"));
  saveGroup({model:"m", resumed:true, messages});
  saveDirect(prompt("retry"));
  const expected = {agentKind:"codex_desktop", model:"m", resumed:true, redacted:false, messages};
  expect(readAgentInput(dir, group).input).toEqual(expected);
  expect(readAgentInput(dir, {...group, ownerId:"other"}).input).toBeNull();
  expect(readAgentInput(dir, {...direct, ownerId:"other"}).input).toBeNull();
  expect(readAgentInput(dir, direct).input).toEqual({
    agentKind:"codex_desktop", model:"", resumed:false, redacted:false,
    messages:[{role:"user", content:"retry", imageCount:0}],
  });
  closeDatabase(dir);
  expect(readAgentInput(dir, group).input).toEqual(expected);
  expect(count()).toBe(2);
});

it("does not invent inputs for old messages, non-Agent senders or missing messages", () => {
  expect(readAgentInput(dir, {...group, messageId:"old"}).input).toBeNull();
  for (const owner of [group, direct]) {
    for (const messageId of ["system","user","missing"]) {
      record(owner.kind, messageId)(prompt("not from a call"));
      expect(readAgentInput(dir, {...owner, messageId}).input).toBeNull();
    }
  }
  expect(count()).toBe(0);
  record("group")(prompt("private"));
  db().exec("UPDATE group_messages SET sender_kind='user' WHERE id='reply'");
  expect(readAgentInput(dir, group).input).toBeNull();
});

it("stores only the allowed fields, masking credentials and inline images before SQLite", () => {
  const key = "RSA PRIVATE KEY";
  const content = [
    "start Bearer sample-token", "sk-sample-key ghp_sample_pat github_pat_sample_more",
    "-----BEGIN " + key + "-----\nsamplepem\n-----END " + key + "-----",
    'OPENAI_API_KEY=sample-key', 'export GITHUB_TOKEN="sample secret"', "password='sample password'",
    '{"accessToken":"sampleaccess","client_secret":"sampleclient","refresh_token":"samplerefresh"}',
    JSON.stringify({text:JSON.stringify({token:"sample embedded"})}),
    'curl -H "Authorization: Basic sampleinline" https://example.invalid',
    "Authorization: Basic samplebase64", "Cookie: session=samplecookie; other=sampleother",
    "https://user:samplepw@example.invalid/path?key=sampleurl&token=samplequery",
    "data:image/png;base64,c2FtcGxl", "end",
  ].join("\n");
  const raw = {model:"sk-sample-model", sessionId:"sample-thread", apiKey:"sample-transport", thinking:"sample-thought",
    messages:[{role:"user" as const, content, imageCount:1, images:["sample-image"], bytes:Buffer.from("sample")}]};
  record("direct")(raw);
  const saved = String(db().prepare("SELECT payload FROM agent_inputs").get()?.payload);
  expect(saved).not.toMatch(/sample|c2FtcGxl|PRIVATE KEY|images|bytes|sessionId|apiKey|thinking/i);
  expect(saved).toContain("[REDACTED]");
  const input = readAgentInput(dir, direct).input;
  expect(input).toEqual(JSON.parse(saved));
  expect(input).toMatchObject({redacted:true, messages:[{role:"user", imageCount:1}]});
  expect(input?.messages[0].content).toMatch(/^start [\s\S]+\nend$/);
  expect(raw.messages[0].content).toBe(content);
});

it("discards the old input on regenerate and clear, even if a previous call reports late", () => {
  const late = record("direct");
  late(prompt("previous"));
  // The fixture has no Agent binding. Regeneration only exercises the local lifecycle.
  const next = regenerateDirectMessage(dir, {threadId:direct.ownerId});
  late(prompt("late"));
  expect(count()).toBe(0);
  expect(readAgentInput(dir, {...direct, messageId:next.messageId}).input).toBeNull();
  record("direct", String(next.messageId))(prompt("replacement"));
  expect(count()).toBe(1);
  clearDirectThread(dir, {id:direct.ownerId});
  expect(count()).toBe(0);
});

it("filters unexpected stored fields and treats malformed records as missing", () => {
  record("group")(prompt("original"));
  const update = db().prepare("UPDATE agent_inputs SET payload=?");
  update.run(JSON.stringify({agentKind:"example", model:"sk-sample-model", nativeId:"hidden",
    messages:[{role:"user", content:"text", reasoning:"private"}]}));
  expect(readAgentInput(dir, group).input).toEqual({
    agentKind:"example", model:"[REDACTED]", resumed:false, redacted:true,
    messages:[{role:"user", content:"text", imageCount:0}],
  });
  update.run("{");
  expect(readAgentInput(dir, group).input).toBeNull();
});

it.each([group, direct])("cleans up a $kind conversation on deletion but preserves its archive", async request => {
  const {kind, ownerId:id} = request;
  const change = async (action:string) => {
    const params = {kind, id, action};
    const {version} = await conversationDispatch(dir, "conversation.preview", params);
    await conversationDispatch(dir, "conversation.change", {...params, version});
  };
  const other = kind === "group" ? direct : group;
  record(kind)(prompt("archived"));
  record(other.kind)(prompt("retained"));
  await change("archive");
  expect(() => readAgentInput(dir, request)).toThrow("归档");
  await change("restore");
  expect(readAgentInput(dir, request).input?.messages[0].content).toBe("archived");
  await change("delete");
  expect(count()).toBe(1);
  expect(readAgentInput(dir, other).input?.messages[0].content).toBe("retained");
});

it("checks the original sender and creation time before retrying a deleted message ID", () => {
  const late = record("group");
  late(prompt("one"));
  db().exec(`DELETE FROM group_messages WHERE id='reply';
    INSERT INTO group_messages (id, group_id, sender_kind, content, created_at, updated_at)
      VALUES ('reply','other','agent','','1','')`);
  late(prompt("wrong owner"));
  db().exec("UPDATE group_messages SET group_id='one', created_at='2' WHERE id='reply'");
  late(prompt("wrong message"));
  expect(count()).toBe(0);
  record("group")(prompt("new"));
  record("direct")(prompt("other"));
  expect(count()).toBe(2);
  db().exec("DELETE FROM groups; DELETE FROM direct_threads");
  expect(count()).toBe(0);
});

it("never lets invalid payloads, lookup or storage failures interfere with a turn", () => {
  const save = record("group");
  const invalid = {messages:[{role:"tool", content:"private"}]} as unknown as Parameters<InputRecorder>[0];
  expect(() => save(invalid)).not.toThrow();
  expect(count()).toBe(0);
  db().exec("DROP TABLE agent_inputs");
  expect(() => save(prompt("private"))).not.toThrow();
  vi.spyOn(db(), "prepare").mockImplementation(() => { throw Error("unavailable"); });
  expect(() => record("direct")(prompt("private"))).not.toThrow();
  expect(existsSync(join(dir, "logs"))).toBe(false);
});
