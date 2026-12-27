import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AntigravitySetup } from "./AntigravitySetup";
import type { AntigravityStatus, DetectedAgent } from "./model";

export function connectionHint(detail: string) {
  if (/sidecar|automations|agentapi|relay-[a-f0-9]{8}|socket|[\\/]|清单|握手|环境变量|配置文件|\b(?:id|ipc|rpc|eacces|enoent)\b/i.test(detail))
    return "请确认 Antigravity 已安装并登录，然后重试。";
  return detail;
}

type Save = () => Promise<boolean | void>;
type Refresh = (id: string) => Promise<void>;

// Only button actions enter this path. A successful handshake must also
// create the first connection, even when saving changes the visible tab.
export async function changeAntigravity(disconnect: boolean, saved: string | undefined, save: Save | undefined, refresh: Refresh) {
  const result = disconnect ? await window.relay.disconnectAntigravity() : await window.relay.connectAntigravity();
  if (saved) await refresh(saved);
  else if (!disconnect && result.ready && (!save || await save() === false))
    return {...result, error: "已连接，但保存失败。请重新连接以保存。"};
  const failed = disconnect ? result.automatic : !result.ready;
  return {...result, error: failed ? connectionHint(result.detail) || "操作未完成，请重试。" : ""};
}

export function useAntigravityAction(host: DetectedAgent | undefined, saved: string | undefined, scan: number) {
  const [state, setState] = useState<AntigravityStatus>();
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const request = useRef(0);
  const active = useRef(false);

  const check = useEffectEvent(async () => {
    if (active.current || (!saved && !host?.found)) return;
    const token = ++request.current;
    try {
      const result = await window.relay.prepareAntigravity("", true);
      if (request.current === token) setState({...result, automatic:result.automatic ?? Boolean(host?.diagnostics?.automatic)});
    } catch {
      // An interrupted read must not report an implicit disconnection.
    }
  });
  useEffect(() => {
    void check();
    const focus = () => void check();
    window.addEventListener("focus", focus);
    return () => { request.current++; window.removeEventListener("focus", focus); };
  }, [host, saved, scan]);

  const run = async (disconnect: boolean, save: Save | undefined, refresh: Refresh, detect?: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    request.current++;
    setWorking(disconnect ? "正在断开…" : "正在连接…");
    setError("");
    try {
      const result = await changeAntigravity(disconnect, saved, save, refresh);
      setState(result);
      setError(result.error);
    } catch (reason) {
      setError(connectionHint(String(reason).replace(/^.*Error: /, "")) || "操作未完成，请重试。");
    } finally {
      active.current = false;
      setWorking("");
      if (detect) void detect();
    }
  };
  return {
    run, working, error,
    ready: state?.ready ?? Boolean(host?.diagnostics?.directConnected),
    automatic: state?.automatic ?? Boolean(host?.diagnostics?.automatic),
  };
}

export function AntigravityAction({action, busy, saved, onAction, onRefresh}: {
  action: ReturnType<typeof useAntigravityAction>;
  busy: boolean;
  saved: boolean;
  onAction: (disconnect: boolean) => void;
  onRefresh: () => Promise<void>;
}) {
  const [advanced, setAdvanced] = useState(false);
  const {working, error, ready, automatic} = action;
  const needsConnect = !automatic || !ready || !saved;
  return <div className="host-setup ag-setup">
    <p>{needsConnect ? "连接后可私聊。使用此成员时，Relay 会按需授权群内所选项目和隔离的修复工作树。可随时断开自动管理。" :
      "已开启自动管理。重新连接后，可按需恢复已撤销的项目授权。断开不会影响手动启用的连接。"}</p>
    <div className="actions">
      <button type="button" className={needsConnect ? "primary" : undefined} disabled={busy || !!working}
        onClick={() => onAction(false)}>{needsConnect ? "连接 Antigravity" : "重新连接"}</button>
      {automatic && <button type="button" disabled={busy || !!working}
        onClick={() => onAction(true)}>断开自动管理</button>}
      {!automatic && (saved || ready || error) && <button type="button" className="link"
        disabled={busy || !!working} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>高级设置</button>}
    </div>
    {working && <p role="status">{working}</p>}
    {error && <p role="alert">{error}</p>}
    {advanced && !automatic && !working &&
      <AntigravitySetup busy={busy} directConnected={ready} onRefresh={onRefresh} />}
  </div>;
}
