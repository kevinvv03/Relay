import type {
  PairedHostConfig,
  RemoteConversations, RemoteGroupSummary, RemoteReviewScope,
  RemoteDirectMessage,
  RemoteMessage,
  RemoteMode,
  RemoteRun, RemoteTaskSummary,
} from "../types";
import { parseTunnelPairUri } from "./pairUri";
import { mobileTunnel } from "./tunnelClient";

const REMOTE_TIMEOUT_MS = 10_000;

export class UnauthorizedError extends Error {
  constructor(message = "未授权设备或令牌已撤销") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

function normalizeHostUrl(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, "");
  const parsed = new URL(cleaned);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("桌面端地址必须以 http:// 或 https:// 开头");
  }
  return `${parsed.protocol}//${parsed.host}`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
): Promise<{ status: number; data: T | null; rawText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, redirect:"error",
      credentials:"omit",referrerPolicy:"no-referrer" });
    const rawText = await res.text();
    let data: T | null = null;
    try {
      data = rawText ? (JSON.parse(rawText) as T) : null;
    } catch {
      data = null;
    }
    return { status: res.status, data, rawText };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error("连接桌面端超时");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairWithDesktop(opts: {
  url: string;
  code: string;
  deviceName: string;
}): Promise<PairedHostConfig> {
  const cleanUrl = normalizeHostUrl(opts.url);
  const { status, data, rawText } = await fetchJsonWithTimeout<{
    ok?: boolean;
    deviceId?: string;
    token?: string;
    error?: string;
  }>(`${cleanUrl}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: opts.code.trim(),
      deviceName: opts.deviceName.trim() || "Relay Mobile",
    }),
  });
  if (status < 200 || status >= 300 || !data?.token || !data?.deviceId) {
    throw new Error(data?.error || rawText.slice(0, 120) || `配对失败（HTTP ${status}）`);
  }
  return {
    url: cleanUrl,
    token: data.token,
    deviceId: data.deviceId,
    deviceName: opts.deviceName.trim() || "Relay Mobile",
  };
}

export function pairWithTunnelUri(opts: {
  uri: string;
  deviceName: string;
}): PairedHostConfig {
  const tunnel = parseTunnelPairUri(opts.uri);
  return {
    url: tunnel.relayUrl,
    token: "",
    deviceId: `tunnel_${Date.now()}`,
    deviceName: opts.deviceName.trim() || "Relay Mobile",
    tunnel,
  };
}

export function disconnectRemoteTunnel(): void {
  mobileTunnel.disconnect();
}

async function callRemoteRpc<T>(
  host: PairedHostConfig,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  if (host.tunnel) {
    return mobileTunnel.call<T>(host.tunnel, method, params);
  }
  const { status, data, rawText } = await fetchJsonWithTimeout<{
    ok?: boolean;
    result?: T;
    error?: string;
  }>(`${host.url}/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${host.token}`,
    },
    body: JSON.stringify({ method, params }),
  });
  if (status === 401) {
    throw new UnauthorizedError(data?.error || "设备授权已失效，请重新配对");
  }
  if (status < 200 || status >= 300 || !data?.ok) {
    throw new Error(data?.error || rawText.slice(0, 120) || `远程请求失败（HTTP ${status}）`);
  }
  return data.result as T;
}

export async function fetchRemoteConversations(
  host: PairedHostConfig,
): Promise<RemoteConversations> {
  return callRemoteRpc(host, "group.list", {includeDirect: true});
}

export async function fetchDirectHistory(
  host: PairedHostConfig,
  threadId: string,
  before?: number,
): Promise<{messages: RemoteDirectMessage[]; hasOlder: boolean}> {
  return callRemoteRpc(host, "direct.history", {threadId, before});
}

export async function fetchRemoteChatState(
  host: PairedHostConfig,
  groupId: string,
  page: {before?:number;after?:number;refresh?:string[];historyRevision?:number;receiptId?:string} = {},
): Promise<{ taskSummary?:RemoteTaskSummary; scopeRevision?:number; members?: RemoteGroupSummary["members"]; receipt?:boolean; messages: RemoteMessage[]; activeRun: RemoteRun | null; hasOlder:boolean;allowRemoteWrite:boolean;historyRevision?:number }> {
  return callRemoteRpc(host, "chat.state", { groupId, limit: 60, taskSummary: 1, ...page });
}

export async function remoteReviewScope(host:PairedHostConfig, groupId:string) {
  return callRemoteRpc<RemoteReviewScope>(host,"chat.preview",{groupId,choices:true});
}

export async function sendRemoteGroupMessage(
  host: PairedHostConfig,
  groupId: string,
  content: string,
  mode: RemoteMode,
  commandId: string,
  mentionIds: string[],
  expectedScope?:number,
  version?: string,
  sections?:number[],
): Promise<{run:{id:string;state:string}|null}> {
  return callRemoteRpc(host, "chat.send", { groupId, content, mode, commandId, mentionIds, expectedScope, version, sections });
}

export async function controlRemoteRun(
  host: PairedHostConfig,
  action: "stop" | "pause" | "resume" | "accept" | "return" | "takeover" | "handback",
  run: RemoteRun,
  detail?:string,
): Promise<unknown> {
  const method = ["return","takeover","handback"].includes(action) ? "chat.reviewControl" : "chat."+action;
  return callRemoteRpc(host, method, {runId:run.id, action, version:run.version, epoch:run.controlEpoch,detail});
}
