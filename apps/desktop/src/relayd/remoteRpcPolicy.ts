import { basename } from "node:path";
import type { Data } from "./db.js";

/**
 * Strictly allowlisted RPC methods exposed to paired mobile devices.
 * Credentials, agent management, filesystem ops and remote.* admin RPCs are
 * intentionally excluded so desktop API keys can never leave the host.
 */
export const REMOTE_RPC_ALLOWLIST = new Set([
  "system.status",
  "group.list",
  "group.get",
  "chat.state",
  "chat.send",
  "chat.stop",
  "chat.pause",
  "chat.resume",
  "chat.accept",
  "chat.preview",
  "chat.reviewControl",
]);

const WITH_DIRECT_HISTORY = new Set([...REMOTE_RPC_ALLOWLIST, "direct.history"]);

export function remoteMethods(allowDirectHistory: boolean) {
  return allowDirectHistory ? WITH_DIRECT_HISTORY : REMOTE_RPC_ALLOWLIST;
}

export const ALLOWED_REMOTE_MODES = new Set([
  "chat",
  "review_once",
  "repair_review",
  "team",
]);

export const REMOTE_WRITE_MODES = new Set(["repair_review", "team"]);

export const DEFAULT_CHAT_LIMIT = 100;

export function isPlainObject(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Strip all underscore-prefixed internal keys (e.g. _secret, _secrets)
 * so remote callers can never inject or override internal credential params.
 */
export function stripInternalParams(raw: Data): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_")) continue;
    out[k] = v;
  }
  return out;
}

export function validateRemoteChatSendMode(
  params: Data,
  allowRemoteWrite: boolean,
): { ok: true; mode: string } | { ok: false; status: 400 | 403; error: string } {
  const rawMode = params.mode;
  const mode = rawMode === undefined ? "chat" : rawMode;
  if (typeof mode !== "string" || !ALLOWED_REMOTE_MODES.has(mode)) {
    return { ok: false, status: 400, error: "不支持的协作模式" };
  }
  if (REMOTE_WRITE_MODES.has(mode) && !allowRemoteWrite) {
    return {
      ok: false,
      status: 403,
      error: "桌面端未开启远程写代码权限，请使用普通对话或只读模式",
    };
  }
  return { ok: true, mode };
}

export function remoteParams(raw:Data, method:string, write:boolean):Data {
  const params = stripInternalParams(raw);
  if (method.startsWith("chat.")) params._remoteWrite = write;
  return params;
}

export function publicText(value:unknown) {
  return typeof value === "string" ? value.replace(/(?:\/Users\/|\/home\/|\/private\/|[A-Z]:\\)[^\s]+/g,"[本机路径]") : value;
}

export function sanitizeRemoteGroup(group: Data): Data {
  const members = Array.isArray(group.members)
    ? group.members.map((raw) => {
        const m = isPlainObject(raw) ? raw : {};
        return {
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          roleName: m.roleName,
          agentName: m.agentName,
          agentKind: m.agentKind,
          agentStatus: m.agentStatus,
        };
      })
    : [];
  const rawWs = typeof group.workspacePath === "string" ? group.workspacePath : "";
  return {
    id: group.id,
    name: group.name,
    workspacePath: rawWs ? basename(rawWs) : "",
    description: group.description,
    pinned: Boolean(group.pinned),
    revision: group.revision,
    scopeRevision:group.scopeRevision,
    members,
  };
}

// Keep the evidence record and workspace details on the desktop.
function publicReportOutcome(run: Data) {
  const outcome = run.reportOutcome;
  if (run.mode === "repair_review" && (outcome === "investigation" || outcome === "no_change_needed" ||
      outcome === "repair_incomplete" || outcome === "needs_info")) return outcome;
}

function publicTasks(raw: unknown) {
  if (!isPlainObject(raw) || raw.version !== 1 || !Array.isArray(raw.rows) || !isPlainObject(raw.counts)) return;
  const {check, pending, active, closed} = raw.counts;
  if (![check, pending, active, closed].every(Number.isSafeInteger)) return;
  const rows = raw.rows.slice(0, 20).filter(isPlainObject).flatMap(({number, mode, state, lane, round}) => {
    if (!Number.isSafeInteger(number) || !Number.isSafeInteger(round) ||
        typeof mode !== "string" || !["team", "repair_review", "review_once"].includes(mode) ||
        typeof state !== "string" || !["running", "paused", "failed", "stopped", "awaiting_accept", "accepted"].includes(state) ||
        typeof lane !== "string" || !["check", "pending", "active", "closed"].includes(lane)) return [];
    return [{number, mode, state, lane, round}];
  });
  return {version: 1, counts: {check, pending, active, closed}, rows};
}

export function sanitizeRemoteChatState(state: Data, limit: number): Data {
  const rawMessages = Array.isArray(state.messages) ? state.messages : [];
  const sliced = rawMessages.slice(-limit).map((raw) => {
    const m = isPlainObject(raw) ? raw : {};
    return {
      id: m.id,
      senderKind: m.senderKind,
      memberId: m.memberId,
      memberName: m.memberName,
      role: m.role,
      content: publicText(m.content),
      cursor: m.cursor,
      verdict:m.verdict,
      status: m.status,
      error: publicText(m.error),
      createdAt: m.createdAt,
    };
  });
  const activeRun = isPlainObject(state.activeRun)
    ? {
        id: state.activeRun.id,
        state: state.activeRun.state,
        round: state.activeRun.round,
        maxRounds: state.activeRun.maxRounds,
        requirement: publicText(state.activeRun.requirement),
        mode: state.activeRun.mode,
        latestVerdict: state.activeRun.latestVerdict,
        reportOutcome: publicReportOutcome(state.activeRun),
        version:state.activeRun.version,
        controlEpoch:state.activeRun.controlEpoch,
        takeover:state.activeRun.takeover,
        desktopResume:state.activeRun.desktopResume === true,
        partial:state.activeRun.partial === true,
        testStatus:isPlainObject(state.activeRun.test) ? state.activeRun.test.status : undefined,
        blockingCount:Array.isArray(state.activeRun.blocking) ? state.activeRun.blocking.length : 0,
        steps:Array.isArray(state.activeRun.steps) ? state.activeRun.steps.filter(isPlainObject).map(
          s => ({kind:s.kind,status:s.status,memberName:s.memberName})) : [],
        activeMemberId: state.activeRun.activeMemberId,
      }
    : null;
  return { messages: sliced, activeRun, hasOlder:state.hasOlder,
    ...(typeof state.receipt === "boolean" ? {receipt:state.receipt} : {}),
    ...(isPlainObject(state.group) ? {members:sanitizeRemoteGroup(state.group).members,scopeRevision:state.group.scopeRevision} : {}),
    ...(Number.isSafeInteger(state.historyRevision) ? {historyRevision:state.historyRevision} : {}) };
}

export function sanitizeRemoteResponse(
  method: string,
  params: Data,
  result: Data,
  securityMeta: {
    transport: "http" | "e2ee-wss";
    encrypted: boolean;
    allowRemoteWrite: boolean;
    recommendedTunnel?: string;
  },
): Data {
  if (method === "group.list" && Array.isArray(result.groups)) {
    return { groups: result.groups.map((g) => sanitizeRemoteGroup(g as Data)) };
  }
  if (method === "group.get" && isPlainObject(result.group)) {
    return { group: sanitizeRemoteGroup(result.group) };
  }
  if (method === "chat.state") {
    const rawLimit = typeof params.limit === "number" ? params.limit : DEFAULT_CHAT_LIMIT;
    const limit = Math.max(1, Math.min(200, Math.floor(rawLimit)));
    const summary = params.taskSummary === 1 ? publicTasks(result.taskSummary) : undefined;
    return {...(summary ? {taskSummary: summary} : {}), ...sanitizeRemoteChatState(result, limit + (Array.isArray(params.refresh) ? Math.min(10,params.refresh.length) : 0)),allowRemoteWrite:securityMeta.allowRemoteWrite};
  }
  if (method === "chat.preview") {
    const basic = {digest:result.digest, size:String(result.diff ?? "").length};
    if (!params.choices || !Array.isArray(result.sections) || result.sections.length>200) return basic;
    // Only a basename, hunk number and size travel to the companion. The
    // desktop retains file contents, paths, diff headers and the original scope.
    const choices = result.sections.map((section,index)=>{
      const text = String(section);
      const header = text.trimStart().split("\n",1)[0];
      const path = header.match(/^diff --git a\/.* b\/(.+)$/u)?.[1] ??
        header.match(/^# untracked: "([^"]+)"$/u)?.[1];
      return {index,label:path ? String(publicText(basename(path))).slice(0,90) : "片段",
        size:text.length,disabled:Array.isArray(result.oversized) && result.oversized.includes(index)};
    });
    return {...basic,choices};
  }
  if (method.startsWith("chat.")) {
    return {run:isPlainObject(result.run) ? {id:result.run.id,state:result.run.state} : null};
  }
  if (method === "system.status") {
    return {
      ...result,
      remoteSecurity: securityMeta,
    };
  }
  return result;
}
