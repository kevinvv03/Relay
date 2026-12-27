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
  const [allowDirectHistory, setAllowDirectHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [client,setClient] = useState<"app"|"browser">("app");
  const [network,setNetwork] = useState("");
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
        setAllowDirectHistory(Boolean(st.allowDirectHistory));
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
    if (!temporary.current && !keep && status?.pendingPair?.client==="browser") {
      setBusy(true);
      try {
        setStatus(await window.relay.remoteCancelPairCode(status.pendingPair.code));
      } catch {
        setPairError("未能取消本次配对，请重试或关闭连接。");
        return;
      } finally {
        setBusy(false);
      }
    }
    if (temporary.current && !keep) {
      setBusy(true);
      try {
        setStatus(await window.relay.remoteStop());
        setAllowDirectHistory(false);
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
    directAllowed = allowDirectHistory,
  ): Promise<RemoteBridgeStatus> => {
    const next = await window.relay.remoteStart(
      mode === "cloud"
        ? {
            allowLan: false,
            allowRemoteWrite: writeAllowed,
            allowDirectHistory: directAllowed,
            useCloudTunnel: true,
            relayUrl:
              customRelay.trim() ||
              status?.defaultRelayUrl ||
              FALLBACK_RELAY_URL,
          }
        : {
            allowLan: true,
            allowRemoteWrite: writeAllowed,
            allowDirectHistory: directAllowed,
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
        setAllowDirectHistory(false);
        onNotify?.("已关闭手机远程控制");
      }
    } catch (e) {
      onNotify?.(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const togglePermission = async (permission: "write" | "history", checked: boolean) => {
    const setPermission = permission === "write" ? setAllowRemoteWrite : setAllowDirectHistory;
    if (!status?.enabled) {
      setPermission(checked);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await window.relay.remoteStop();
      await startBridge(connMode, permission === "write" ? checked : allowRemoteWrite,
        status.tunnel?.relayUrl || relayUrl, permission === "history" ? checked : allowDirectHistory);
      setPermission(checked);
      onNotify?.(permission === "history"
        ? checked ? "请重新扫码查看桌面私聊" : "已停止共享桌面私聊"
        : checked ? "已允许手机端修改本地代码" : "已切换为仅查看与对话");
    } catch (e) {
      setAllowDirectHistory(false);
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

  const openPairModal = async (target:"app"|"browser"="app") => {
    if (busy || !status) return;
    setBusy(true);
    setPairError("");
    try {
      setClient(target);
      setNetwork("");
      let current = await window.relay.remoteStatus();
      if (!mounted.current) return;
      setStatus(current);
      if (!current.enabled) {
        temporary.current = true;
        const mode = target==="browser" ? "lan" : connMode;
        setConnMode(mode);
        current = await startBridge(mode, allowRemoteWrite);
        if (!temporary.current) return;
      }
      if (!current.tunnel) {
        await window.relay.remoteCreatePairCode(target);
        await refresh();
        setNowMs(Date.now());
      }
      setQrOpen(true);
    } catch (e) {
      if (temporary.current) {
        try {
          setStatus(await window.relay.remoteStop());
          setAllowDirectHistory(false);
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

  const regenerateQr = async (target=client) => {
    if (busy || !status) return;
    setBusy(true);
    setPairError("");
    setClient(target);
    try {
      if (status.tunnel) {
        await window.relay.remoteStop();
        if (!mounted.current) return;
        await startBridge("cloud", allowRemoteWrite, status.tunnel?.relayUrl || relayUrl);
      } else {
        await window.relay.remoteCreatePairCode(target);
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
  const browser = client==="browser";
  const canBrowser = Boolean(status?.tunnel ? status.tunnel.browserUrl : status?.browserAvailable);
  const paired = !status?.tunnel && status?.devices.some(d=>d.id===status.pairedId);
  const pending = status?.pendingPair;
  const ip = status?.lanIps.includes(network) ? network : status?.lanIp;
  const lanUrl = ip ? "http://"+ip+":"+status?.port : "";
  const lanQr = !pending || pending.client!==client || !lanUrl ? "" :
    browser ? lanUrl+"/connect#relay-lan="+pending.code : JSON.stringify({url:lanUrl,code:pending.code});
  const qrValue = !status?.enabled || busy ? "" : status.tunnel
    ? tunnelStatus === "connected" && !localOnly ? (browser ? status.tunnel.browserUrl || "" : status.tunnel.pairUri) : ""
    : pairRemainingSec > 0 ? lanQr : "";
  const connectionHint = localOnly && connMode === "cloud"
    ? "回环地址仅本机可用，请更换中继地址。"
    : tunnelStatus === "connecting" ? "正在连接中继…"
    : connMode === "cloud" ? "中继未连接，请检查地址和网络后重试。"
    : !ip ? "未检测到可访问的局域网地址，请连接 Wi-Fi 后重新开启。" : "配对码已失效，请重试。";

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

        <div className="remote-row remote-browser">
          <div className="remote-row-copy">
            <b>用手机浏览器连接</b>
            <small>{status?.tunnel
              ? canBrowser ? "用系统相机扫码，通过受信任的 HTTPS 网页连接。" : "此版本未配置受信任的 HTTPS 网页。可切换至局域网，或使用应用扫码。"
              : canBrowser ? "无需安装应用。开启后使用未加密的局域网，仅限同一可信 Wi-Fi。" : "请使用附带网页客户端的桌面安装包。"}</small>
          </div>
          <button type="button" className="remote-btn-soft" disabled={busy || !canBrowser}
            onClick={()=>void openPairModal("browser")}>浏览器扫码</button>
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
            <b>允许查看桌面私聊</b>
            <small>本次新配对的设备可只读查看所有未归档私聊的标题和文本。局域网传输未加密。切换后请重新扫码。</small>
          </div>
          <label className="toggle-switch">
            <input
              type="checkbox"
              aria-label="允许查看桌面私聊"
              checked={allowDirectHistory}
              disabled={busy}
              onChange={(e) => void togglePermission("history", e.target.checked)}
            />
            <span className="toggle-track" />
          </label>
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
              onChange={(e) => void togglePermission("write", e.target.checked)}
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
            <h4>{paired ? "设备已连接" : "扫码连接这台 Mac"}</h4>
            {!paired && <div className="theme-segmented" role="radiogroup" aria-label="扫码方式">
              {(["browser","app"] as const).map(target=>
                <button key={target} type="button" role="radio" aria-checked={client===target}
                  className={client===target ? "active" : ""}
                  disabled={busy || (target==="browser" && !canBrowser)}
                  onClick={()=>{
                    if (target===client) return;
                    if (status?.tunnel) setClient(target);
                    else void regenerateQr(target);
                  }}>{target==="browser" ? "浏览器扫码" : "应用扫码"}</button>)}
            </div>}
            <small className="remote-qr-sub" role="status">
              {paired ? "可在设备列表中随时撤销访问。" : !qrValue ? connectionHint : browser
                ? status?.tunnel ? "用系统相机扫码，在受信任的网页中确认加密连接。"
                  : "用系统相机扫码，在浏览器中打开。仅限可信 Wi-Fi，网页授权最长 8 小时。"
                : status?.tunnel ? "用 Relay 应用扫码，建立加密连接。"  : "用 Relay 应用扫码。Android 请切换到「浏览器扫码」。"}
            </small>
            {!paired && !status?.tunnel && status && status.lanIps.length>1 &&
              <select aria-label="手机可访问的本机地址" value={ip} onChange={e=>setNetwork(e.target.value)}>
                {status.lanIps.map(value=><option key={value}>{value}</option>)}
              </select>}
            {status?.allowDirectHistory && <small>本次配对允许查看所有未归档的桌面私聊。</small>}
            {pairError && <small role="alert">{pairError}</small>}
            <div className="remote-qr-frame">
              {paired ? <Check size={68} color="#008459" aria-label="已配对" /> : qrValue ? (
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
            {!paired && <div className="remote-qr-actions">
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
            </div>}
            {!paired && !temporary.current && browser && !status?.tunnel &&
              <button disabled={busy} onClick={()=>void closePair()}>取消本次配对</button>}
            {paired && !temporary.current && <button className="primary" onClick={()=>void closePair(true)}>完成</button>}
            {temporary.current && <div className="actions">
              <button disabled={busy} onClick={() => void closePair()}>取消并关闭连接</button>
              <button className="primary" disabled={!qrValue && !paired} onClick={() => void closePair(true)}>保持连接</button>
            </div>}
          </div>
        </dialog>
      )}
    </div>
  );
}
