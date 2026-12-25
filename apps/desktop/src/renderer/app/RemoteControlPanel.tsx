import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Lock,
  Power,
  Shield,
  Smartphone,
  Trash2,
  Wifi,
} from "lucide-react";
import type { RemoteBridgeStatus } from "./model";

const FALLBACK_RELAY_URL = "wss://relay-cloud-relay.yb0119yb.workers.dev";

export function RemoteControlPanel({
  onNotify,
}: {
  onNotify?: (msg: string) => void;
}) {
  const [status, setStatus] = useState<RemoteBridgeStatus | null>(null);
  const [connMode, setConnMode] = useState<"cloud" | "lan">("cloud");
  const [relayUrl, setRelayUrl] = useState("");
  const [allowRemoteWrite, setAllowRemoteWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    try {
      const st = await window.relay.remoteStatus();
      setStatus(st);
      if (st.enabled) {
        setAllowRemoteWrite(st.allowRemoteWrite);
        setConnMode(st.tunnel ? "cloud" : "lan");
      }
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    }
  }, [onNotify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!status?.enabled) return;
    const poll = setInterval(() => {
      void refresh();
      setNowMs(Date.now());
    }, 2500);
    return () => clearInterval(poll);
  }, [status?.enabled, refresh]);

  const toggleBridge = async () => {
    if (busy || !status) return;
    setBusy(true);
    try {
      const next = status.enabled
        ? await window.relay.remoteStop()
        : await window.relay.remoteStart(
            connMode === "cloud"
              ? {
                  allowLan: false,
                  allowRemoteWrite,
                  useCloudTunnel: true,
                  relayUrl:
                    relayUrl.trim() || status.defaultRelayUrl || FALLBACK_RELAY_URL,
                }
              : {
                  allowLan: true,
                  allowRemoteWrite,
                  useCloudTunnel: false,
                },
          );
      setStatus(next);
      onNotify?.(next.enabled ? "已开启手机远程控制" : "已关闭手机远程控制");
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const generatePairCode = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await window.relay.remoteCreatePairCode();
      await refresh();
      setNowMs(Date.now());
      onNotify?.("已生成配对码（5 分钟有效）");
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const copyPairUri = async (uri: string) => {
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedUri(true);
      onNotify?.("已复制加密配对链接");
      setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      onNotify?.("复制失败，请手动选择复制");
    }
  };

  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await window.relay.remoteRevokeDevice(id);
      await refresh();
      onNotify?.("已撤销该设备访问权限");
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const pairRemainingSec = status?.pendingPair
    ? Math.max(0, Math.floor((Date.parse(status.pendingPair.expiresAt) - nowMs) / 1000))
    : 0;
  const tunnelStatus = status?.tunnel?.status;

  return (
    <div className="settings-section">
      <div className="settings-card">
        <div className="settings-card-copy">
          <b>手机远程控制</b>
          <small>
            {status?.enabled && status.tunnel ? (
              <span className="remote-status-inline">
                <Lock size={12} />
                {tunnelStatus === "connected"
                  ? "端到端加密已连接"
                  : tunnelStatus === "connecting"
                    ? "正在建立加密通道…"
                    : "连接已断开，重连中…"}
              </span>
            ) : (
              "在手机上查看并控制当前群聊"
            )}
          </small>
        </div>
        <button
          type="button"
          className={status?.enabled ? "danger" : "primary"}
          disabled={busy || !status}
          onClick={() => void toggleBridge()}
        >
          <Power size={14} />
          {status?.enabled ? "停止服务" : "开启服务"}
        </button>
      </div>

      {!status?.enabled && (
        <>
          <div className="settings-card">
            <div className="settings-card-copy">
              <b>连接方式</b>
              <small>
                {connMode === "cloud"
                  ? "全球可用，端到端加密，无需同一 Wi-Fi"
                  : "未加密连接，仅建议在可信 Wi-Fi 下使用"}
              </small>
            </div>
            <div className="theme-segmented" role="radiogroup" aria-label="连接方式">
              <button
                type="button"
                role="radio"
                aria-checked={connMode === "cloud"}
                className={connMode === "cloud" ? "active" : ""}
                onClick={() => setConnMode("cloud")}
              >
                <Globe size={13} />
                全球连接
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={connMode === "lan"}
                className={connMode === "lan" ? "active" : ""}
                onClick={() => setConnMode("lan")}
              >
                <Wifi size={13} />
                局域网
              </button>
            </div>
          </div>

          <div className="settings-card">
            <div className="settings-card-copy">
              <b>允许修改本地代码</b>
              <small>开启后手机端可发起修复与团队任务</small>
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                aria-label="允许修改本地代码"
                checked={allowRemoteWrite}
                onChange={(e) => setAllowRemoteWrite(e.target.checked)}
              />
              <span className="toggle-track" />
            </label>
          </div>

          {connMode === "cloud" && (
            <details className="detect-group-collapse">
              <summary className="detect-group-label">高级 · 自定义中继地址</summary>
              <div className="settings-card column">
                <input
                  aria-label="自定义中继地址"
                  placeholder={status?.defaultRelayUrl || FALLBACK_RELAY_URL}
                  value={relayUrl}
                  onChange={(e) => setRelayUrl(e.target.value)}
                />
                <small>留空使用默认官方免费中继，仅转发加密密文。</small>
              </div>
            </details>
          )}
        </>
      )}

      {status?.enabled && status.tunnel && (
        <div className="settings-card column">
          <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
            <b>端到端加密配对链接</b>
            <button
              type="button"
              onClick={() => void copyPairUri(status.tunnel!.pairUri)}
            >
              {copiedUri ? <Check size={13} /> : <Copy size={13} />}
              {copiedUri ? "已复制" : "复制链接"}
            </button>
          </div>
          <small style={{ fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>
            {status.tunnel.pairUri}
          </small>
          <small>链接内含本次随机加密密钥，请仅发送给你自己的手机。</small>
        </div>
      )}

      {status?.enabled && !status.tunnel && (
        <>
          <div className="warning-banner" style={{ width: "100%" }}>
            当前为局域网未加密连接，仅建议在可信 Wi-Fi 下使用。
          </div>
          <div className="settings-card column">
            <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
              <b>连接地址（{status.allowRemoteWrite ? "允许改代码" : "仅查看与对话"}）</b>
              <small style={{ fontFamily: "var(--font-mono)" }}>{status.url}</small>
            </div>
            <div className="row" style={{ justifyContent: "flex-end", width: "100%" }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void generatePairCode()}
              >
                <KeyRound size={13} />
                生成配对码
              </button>
            </div>
            {status.pendingPair && pairRemainingSec > 0 && (
              <div className="warning-banner" style={{ width: "100%" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Shield size={16} />
                  <span>
                    配对码：
                    <strong style={{ fontSize: 18, letterSpacing: 3 }}>
                      {status.pendingPair.code}
                    </strong>
                    {" · "}剩余 {pairRemainingSec}s
                  </span>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {status?.enabled && (
        <div className="settings-card column">
          <b>已配对设备（{status.devices.length}）</b>
          {status.devices.length === 0 ? (
            <small>暂无已配对手机设备</small>
          ) : (
            status.devices.map((d) => (
              <div
                key={d.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  width: "100%",
                  gap: 8,
                  paddingTop: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Smartphone size={15} />
                  <div>
                    <b style={{ fontSize: 13 }}>{d.name}</b>
                    <small style={{ display: "block" }}>
                      最近活跃：{d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString() : "—"}
                    </small>
                  </div>
                </div>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => void revoke(d.id)}
                >
                  <Trash2 size={13} />
                  撤销
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
