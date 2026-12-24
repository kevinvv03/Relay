import { useCallback, useEffect, useState } from "react";
import { KeyRound, Power, Shield, Smartphone, Trash2 } from "lucide-react";

interface RemoteStatusState {
  enabled: boolean;
  host: string;
  port: number;
  lanIp: string;
  url: string;
  pendingPair: { code: string; expiresAt: string; qrPayload: string } | null;
  devices: Array<{ id: string; name: string; createdAt: string; lastSeenAt: string }>;
  allowlist: string[];
}

export function RemoteControlPanel({
  onNotify,
}: {
  onNotify?: (msg: string) => void;
}) {
  const [status, setStatus] = useState<RemoteStatusState | null>(null);
  const [allowLan, setAllowLan] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const st = await window.relay.remoteStatus();
      setStatus(st);
      if (st.enabled) setAllowLan(st.host === "0.0.0.0");
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    }
  }, [onNotify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggleBridge = async () => {
    if (busy || !status) return;
    setBusy(true);
    try {
      const next = status.enabled
        ? await window.relay.remoteStop()
        : await window.relay.remoteStart({ allowLan });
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
      onNotify?.("已生成一次性配对码（5 分钟内有效）");
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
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

  return (
    <div className="settings-section">
      <div className="settings-card">
        <div className="settings-card-copy">
          <b>手机远程控制（默认关闭）</b>
          <small>
            允许已配对的 Relay 手机端查看群聊并发送控制指令（暂停、终止、验收）。
            桌面端保存的 API Key 永不会通过远程接口泄露。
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
        <div className="settings-card">
          <div className="settings-card-copy">
            <b>允许局域网设备访问</b>
            <small>
              关闭时仅监听 127.0.0.1（适合配合 SSH 隧道 / Tailscale）；开启后手机可在同一 Wi-Fi 直连
              {status?.lanIp ? `（${status.lanIp}）` : ""}
            </small>
          </div>
          <input
            type="checkbox"
            aria-label="允许局域网设备访问"
            checked={allowLan}
            onChange={(e) => setAllowLan(e.target.checked)}
            style={{ width: 18, height: 18 }}
          />
        </div>
      )}

      {status?.enabled && (
        <>
          <div className="settings-card column">
            <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
              <b>连接地址</b>
              <small style={{ fontFamily: "var(--font-mono)" }}>{status.url}</small>
            </div>
            <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
              <small>仅允许白名单 RPC：{status.allowlist.join("、")}</small>
              <button
                type="button"
                disabled={busy}
                onClick={() => void generatePairCode()}
              >
                <KeyRound size={13} />
                生成一次性配对码
              </button>
            </div>
            {status.pendingPair && (
              <div className="warning-banner" style={{ width: "100%" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Shield size={16} />
                  <span>
                    配对码：<strong style={{ fontSize: 18, letterSpacing: 3 }}>{status.pendingPair.code}</strong>
                    {" · "}5 分钟内单次有效
                  </span>
                </div>
                <small style={{ display: "block", marginTop: 4, wordBreak: "break-all" }}>
                  手机端配对数据：{status.pendingPair.qrPayload}
                </small>
              </div>
            )}
          </div>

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
        </>
      )}
    </div>
  );
}
