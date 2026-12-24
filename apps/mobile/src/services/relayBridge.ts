import type {
  PairedHostConfig,
  RemoteGroupSummary,
  RemoteMessage,
  RemoteRun,
} from "../types";

export async function pairWithDesktop(opts: {
  url: string;
  code: string;
  deviceName: string;
}): Promise<PairedHostConfig> {
  const cleanUrl = opts.url.trim().replace(/\/+$/, "");
  const res = await fetch(`${cleanUrl}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: opts.code.trim(),
      deviceName: opts.deviceName.trim() || "Relay Mobile",
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    deviceId?: string;
    token?: string;
    error?: string;
  };
  if (!res.ok || !data.token || !data.deviceId) {
    throw new Error(data.error || `配对失败（HTTP ${res.status}）`);
  }
  return {
    url: cleanUrl,
    token: data.token,
    deviceId: data.deviceId,
    deviceName: opts.deviceName.trim() || "Relay Mobile",
  };
}

async function callRemoteRpc<T>(
  host: PairedHostConfig,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(`${host.url}/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${host.token}`,
    },
    body: JSON.stringify({ method, params }),
  });
  const data = (await res.json()) as { ok?: boolean; result?: T; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `远程请求失败（HTTP ${res.status}）`);
  }
  return data.result as T;
}

export async function fetchRemoteGroups(
  host: PairedHostConfig,
): Promise<RemoteGroupSummary[]> {
  const res = await callRemoteRpc<{ groups: RemoteGroupSummary[] }>(
    host,
    "group.list",
  );
  return res.groups ?? [];
}

export async function fetchRemoteChatState(
  host: PairedHostConfig,
  groupId: string,
): Promise<{ messages: RemoteMessage[]; activeRun: RemoteRun | null }> {
  return callRemoteRpc(host, "chat.state", { groupId });
}

export async function sendRemoteGroupMessage(
  host: PairedHostConfig,
  groupId: string,
  content: string,
  mode: "chat" | "repair_review" | "review_once" = "repair_review",
): Promise<unknown> {
  return callRemoteRpc(host, "chat.send", { groupId, content, mode });
}

export async function controlRemoteRun(
  host: PairedHostConfig,
  action: "stop" | "pause" | "resume" | "accept",
  runId: string,
): Promise<unknown> {
  return callRemoteRpc(host, `chat.${action}`, { runId });
}
