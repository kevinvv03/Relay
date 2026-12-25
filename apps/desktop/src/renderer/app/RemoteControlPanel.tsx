import { useCallback, useEffect, useState } from "react";
import { KeyRound, Power, Shield, Smartphone, Trash2 } from "lucide-react";
import type { RemoteBridgeStatus } from "./model";

export function RemoteControlPanel({
  onNotify,
}: {
  onNotify?: (msg: string) => void;
}) {
  const [status, setStatus] = useState<RemoteBridgeStatus | null>(null);
  const [allowLan, setAllowLan] = useState(false);
  const [allowRemoteWrite, setAllowRemoteWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    try {
      const st = await window.relay.remoteStatus();
      setStatus(st);
      if (st.enabled) {
        setAllowLan(st.host === "0.0.0.0");
        setAllowRemoteWrite(st.allowRemoteWrite);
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
        : await window.relay.remoteStart({ allowLan, allowRemoteWrite });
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
      onNotify?.("已生成一次性配对码（5 分钟内有效，最多尝试 5 次）");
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

  const pairRemainingSec = status?.pendingPair
    ? Math.max(0, Math.floor((Date.parse(status.pendingPair.expiresAt) - nowMs) / 1000))
    : 0;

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

      <div className="warning-banner" style={{ width: "100%" }}>
        当前远程接口使用明文 HTTP（无 TLS）。仅建议在可信局域网内临时使用；
        公网或共享 Wi-Fi 请优先配合 Tailscale、WireGuard 或 SSH 隧道访问。
      </div>

      {!status?.enabled && (
        <>
          <div className="settings-card">
            <div className="settings-card-copy">
              <b>允许局域网设备访问</b>
              <small>
                关闭时仅监听 127.0.0.1（推荐配合 SSH 隧道 / Tailscale）；开启后手机可在同一局域网连接
                {status?.lanIps?.length ? `（${status.lanIps.join(" / ")}）` : ""}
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

          <div className="settings-card">
            <div className="settings-card-copy">
              <b>允许手机端发起写代码任务（默认关闭）</b>
              <small>
                关闭时手机端仅可发送普通对话或只读审查；开启后允许触发 <code>repair_review</code> 修改本地工作区。
              </small>
            </div>
            <input
              type="checkbox"
              aria-label="允许手机端发起写代码任务"
              checked={allowRemoteWrite}
              onChange={(e) => setAllowRemoteWrite(e.target.checked)}
              style={{ width: 18, height: 18 }}
            />
          </div>
        </>
      )}

      {status?.enabled && (
        <>
          <div className="settings-card column">
            <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
              <b>连接地址（{status.allowRemoteWrite ? "已允许写任务" : "仅只读/对话"}）</b>
              <small style={{ fontFamily: "var(--font-mono)" }}>{status.url}</small>
            </div>
            {status.host === "0.0.0.0" && status.lanIps.length > 1 && (
              <small>本机可用地址：{status.lanIps.map((ip) => `http://${ip}:${status.port}`).join(" · ")}</small>
            )}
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
            {status.pendingPair && pairRemainingSec > 0 && (
              <div className="warning-banner" style={{ width: "100%" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Shield size={16} />
                  <span>
                    配对码（手动输入）：
                    <strong style={{ fontSize: 18, letterSpacing: 3 }}>
                      {status.pendingPair.code}
                    </strong>
                    {" · "}剩余 {pairRemainingSec}s · 剩余尝试 {status.pendingPair.attemptsLeft} 次
                  </span>
                </div>
                <small style={{ display: "block", marginTop: 4, wordBreak: "break-all" }}>
                  连接信息：{status.pendingPair.qrPayload}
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
