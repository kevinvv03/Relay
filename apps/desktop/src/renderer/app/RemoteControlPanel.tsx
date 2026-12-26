import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  Lock,
  RefreshCw,
  Smartphone,
  Wifi,
  X,
} from "lucide-react";
import type { RemoteBridgeStatus } from "./model";
import { QrCodeSvg } from "./QrCodeSvg";

const FALLBACK_RELAY_URL = "wss://relay-cloud-relay.yb0119yb.workers.dev";

function formatLastSeen(iso: string): string {
  if (!iso) return "尚未连接";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return "刚刚连接";
  if (diffMin < 60) return `上次连接时间 ${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `上次连接时间 ${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `上次连接时间 ${diffDay} 天前`;
}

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
  const [qrOpen, setQrOpen] = useState(false);
  const [pairError, setPairError] = useState("");
  const pairDialog = useRef<HTMLDialogElement>(null);
  const temporary = useRef(false);
  const mounted = useRef(false);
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
    if (!status?.enabled && !qrOpen) return;
    const poll = setInterval(() => {
      void refresh();
      setNowMs(Date.now());
    }, 2500);
    return () => clearInterval(poll);
  }, [status?.enabled, qrOpen, refresh]);

  useEffect(() => {
    if (qrOpen) pairDialog.current?.showModal();
  }, [qrOpen]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (temporary.current) {
        temporary.current = false;
        void window.relay.remoteStop().catch(() => undefined);
      }
    };
  }, []);

  const closePair = async (keep = false) => {
    if (busy) return;
    setPairError("");
    if (temporary.current && !keep) {
      setBusy(true);
      try {
        setStatus(await window.relay.remoteStop());
      } catch (error) {
        setPairError("连接未关闭，请重试。" + String(error));
        return;
      } finally {
        setBusy(false);
      }
    }
    temporary.current = false;
    pairDialog.current?.close();
    setQrOpen(false);
  };

  const startBridge = async (
    mode: "cloud" | "lan",
    writeAllowed: boolean,
    customRelay = relayUrl,
  ): Promise<RemoteBridgeStatus> => {
    const next = await window.relay.remoteStart(
      mode === "cloud"
        ? {
            allowLan: false,
            allowRemoteWrite: writeAllowed,
            useCloudTunnel: true,
            relayUrl:
              customRelay.trim() ||
              status?.defaultRelayUrl ||
              FALLBACK_RELAY_URL,
          }
        : {
            allowLan: true,
            allowRemoteWrite: writeAllowed,
            useCloudTunnel: false,
          },
    );
    setStatus(next);
    return next;
  };

  const toggleEnabled = async (nextEnabled: boolean) => {
    if (busy || !status) return;
    setBusy(true);
    try {
      if (nextEnabled) {
        await startBridge(connMode, allowRemoteWrite);
        onNotify?.("已开启手机远程控制");
      } else {
        setQrOpen(false);
        const next = await window.relay.remoteStop();
        setStatus(next);
        onNotify?.("已关闭手机远程控制");
      }
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const toggleRemoteWrite = async (checked: boolean) => {
    if (!status?.enabled) {
      setAllowRemoteWrite(checked);
      return;
    }
    if (busy) return;
    const prev = allowRemoteWrite;
    setBusy(true);
    try {
      await window.relay.remoteStop();
      await startBridge(connMode, checked);
      setAllowRemoteWrite(checked);
      onNotify?.(checked ? "已允许手机端修改本地代码" : "已切换为仅查看与对话");
    } catch (e) {
      setAllowRemoteWrite(prev);
      void refresh();
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const switchMode = async (nextMode: "cloud" | "lan") => {
    if (nextMode === connMode) return;
    if (!status?.enabled) {
      setConnMode(nextMode);
      return;
    }
    if (busy) return;
    const prev = connMode;
    setBusy(true);
    try {
      await window.relay.remoteStop();
      await startBridge(nextMode, allowRemoteWrite);
      setConnMode(nextMode);
    } catch (e) {
      setConnMode(prev);
      void refresh();
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const openPairModal = async () => {
    if (busy || !status) return;
    setBusy(true);
    setPairError("");
    try {
      let current = await window.relay.remoteStatus();
      if (!mounted.current) return;
      setStatus(current);
      if (!current.enabled) {
        temporary.current = true;
        current = await startBridge(connMode, allowRemoteWrite);
        if (!temporary.current) return;
      }
      if (!current.tunnel) {
        await window.relay.remoteCreatePairCode();
        await refresh();
        setNowMs(Date.now());
      }
      setQrOpen(true);
    } catch (e) {
      if (temporary.current) {
        try {
          setStatus(await window.relay.remoteStop());
          temporary.current = false;
        } catch {
          setQrOpen(true);
        }
      }
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const regenerateQr = async () => {
    if (busy || !status) return;
    setBusy(true);
    setPairError("");
    try {
      if (connMode === "cloud") {
        await window.relay.remoteStop();
        if (!mounted.current) return;
        await startBridge("cloud", allowRemoteWrite, status.tunnel?.relayUrl || relayUrl);
      } else {
        await window.relay.remoteCreatePairCode();
        await refresh();
        setNowMs(Date.now());
      }
      setNowMs(Date.now());
    } catch (e) {
      await refresh();
      setPairError("无法刷新配对，请检查中继地址并重试。" + String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const copyPayload = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUri(true);
      onNotify?.("已复制配对链接");
      setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      onNotify?.("复制失败，请重试");
    }
  };

  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await window.relay.remoteRevokeDevice(id);
      await refresh();
      onNotify?.("已撤销访问权限");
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
  const localOnly = /^(?:wss?|https?):\/\/(?:localhost|127\.[\d.]+|\[::1\])(?::|\/|$)/i.test(status?.tunnel?.relayUrl || relayUrl);
  const qrValue = !status?.enabled || busy ? "" : status.tunnel
    ? tunnelStatus === "connected" && !localOnly ? status.tunnel.pairUri : ""
    : pairRemainingSec > 0 ? status.pendingPair?.qrPayload ?? "" : "";
  const connectionHint = localOnly && connMode === "cloud"
    ? "回环地址仅本机可用，请更换中继地址。"
    : tunnelStatus === "connecting" ? "正在连接中继…"
    : connMode === "cloud" ? "中继未连接，请检查地址和网络后重试。" : "配对码已失效，请重试。";

  return (
    <div className="remote-panel">
      <section className="remote-section">
        <div className="remote-section-head">
          <h4>可控制这台 Mac 的设备</h4>
          <div className="remote-section-actions">
            <button
              type="button"
              className="icon-btn-subtle"
              aria-label="刷新设备状态"
              title="刷新"
              disabled={busy}
              onClick={() => void refresh()}
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              className="remote-btn-dark"
              disabled={busy || !status}
              onClick={() => void openPairModal()}
            >
              {status?.enabled ? "添加设备" : "开启连接并配对"}
            </button>
          </div>
        </div>

        {!status?.enabled && <small>配对时临时开启连接，取消或关闭配对窗口后自动关闭。可选择保持连接。</small>}
        <div className="remote-row">
          <div className="remote-row-copy">
            <b>允许连接</b>
            {status?.enabled && status.tunnel && (
              <small className={tunnelStatus === "connected" ? "remote-inline-status" : ""}>
                {tunnelStatus === "connected" && <Lock size={11} />}
                {tunnelStatus === "connected"
                  ? "端到端加密已连接"
                  : tunnelStatus === "connecting"
                    ? "正在连接中继…"
                    : "重连中…"}
              </small>
            )}
            {status?.enabled && !status.tunnel && (
              <small>局域网直连 · {status.url}</small>
            )}
          </div>
          <label className="toggle-switch">
            <input
              type="checkbox"
              aria-label="允许连接"
              checked={Boolean(status?.enabled)}
              disabled={busy || !status}
              onChange={(e) => void toggleEnabled(e.target.checked)}
            />
            <span className="toggle-track" />
          </label>
        </div>

        {status?.devices && status.devices.length > 0 && (
          <div className="remote-device-list">
            {status.devices.map((d) => (
              <div className="remote-row" key={d.id}>
                <div className="remote-device-main">
                  <Smartphone size={16} className="remote-device-icon" />
                  <div className="remote-row-copy">
                    <b>{d.name}</b>
                    <small>{formatLastSeen(d.lastSeenAt)}</small>
                  </div>
                </div>
                <button
                  type="button"
                  className="remote-btn-soft"
                  disabled={busy}
                  onClick={() => void revoke(d.id)}
                >
                  撤销访问权限
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="remote-section">
        <div className="remote-section-head">
          <h4>其他设置</h4>
        </div>

        <div className="remote-row">
          <div className="remote-row-copy">
            <b>允许修改本地代码</b>
            <small>开启后手机端可发起修复与团队任务</small>
          </div>
          <label className="toggle-switch">
            <input
              type="checkbox"
              aria-label="允许修改本地代码"
              checked={allowRemoteWrite}
              disabled={busy}
              onChange={(e) => void toggleRemoteWrite(e.target.checked)}
            />
            <span className="toggle-track" />
          </label>
        </div>

        <div className="remote-row">
          <div className="remote-row-copy">
            <b>连接方式</b>
            <small>
              {connMode === "cloud"
                ? "全球端到端加密，无需同一 Wi-Fi"
                : "未加密连接，仅建议在可信 Wi-Fi 下使用"}
            </small>
          </div>
          <div className="theme-segmented" role="radiogroup" aria-label="连接方式">
            <button
              type="button"
              role="radio"
              aria-checked={connMode === "cloud"}
              className={connMode === "cloud" ? "active" : ""}
              onClick={() => void switchMode("cloud")}
            >
              <Globe size={13} />
              全球连接
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={connMode === "lan"}
              className={connMode === "lan" ? "active" : ""}
              onClick={() => void switchMode("lan")}
            >
              <Wifi size={13} />
              局域网
            </button>
          </div>
        </div>

        {connMode === "cloud" && (
          <details className="detect-group-collapse">
            <summary className="detect-group-label">自定义中继地址</summary>
            <div className="remote-relay-override">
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
      </section>

      {qrOpen && (
        <dialog
          ref={pairDialog}
          className="remote-qr-overlay"
          onCancel={e => { e.preventDefault(); void closePair(); }}
          aria-modal="true"
          aria-label="扫码连接这台 Mac"
          onClick={() => void closePair()}
        >
          <div
            className="remote-qr-card"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="remote-qr-close icon-btn-subtle"
              aria-label="关闭扫码弹窗"
              disabled={busy}
              onClick={() => void closePair()}
            >
              <X size={16} />
            </button>
            <h4>在手机上扫码连接这台 Mac</h4>
            <small className="remote-qr-sub">
              {!qrValue ? connectionHint : status?.tunnel
                ? "中继已连接，可扫码配对"
                : "局域网直连 · 仅限可信 Wi-Fi"}
            </small>
            {pairError && <small role="alert">{pairError}</small>}
            <div className="remote-qr-frame">
              {qrValue ? (
                <QrCodeSvg value={qrValue} size={196} />
              ) : (
                <div className="remote-qr-loading">{busy ? "正在刷新…" : "暂不可配对"}</div>
              )}
            </div>
            {!status?.tunnel && status?.pendingPair && pairRemainingSec > 0 && (
              <div className="remote-qr-code">
                配对码 <strong>{status.pendingPair.code}</strong> · {pairRemainingSec}s
              </div>
            )}
            <div className="remote-qr-actions">
              <button
                type="button"
                className="icon-btn-subtle"
                aria-label="复制配对链接"
                title="复制配对链接"
                disabled={!qrValue}
                onClick={() => void copyPayload(qrValue)}
              >
                {copiedUri ? <Check size={15} /> : <Copy size={15} />}
              </button>
              <button
                type="button"
                className={qrValue ? "icon-btn-subtle" : "remote-btn-soft"}
                aria-label={qrValue ? "刷新二维码" : "重试连接"}
                title={qrValue ? "刷新二维码" : "重试连接"}
                disabled={busy}
                onClick={() => void regenerateQr()}
              >
                <RefreshCw size={15} />
                {!qrValue && "重试"}
              </button>
            </div>
            {temporary.current && <div className="actions">
              <button disabled={busy} onClick={() => void closePair()}>取消并关闭连接</button>
              <button disabled={!qrValue} onClick={() => void closePair(true)}>保持连接</button>
            </div>}
          </div>
        </dialog>
      )}
    </div>
  );
}
