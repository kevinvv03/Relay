import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AntigravityConnection } from "./model";

type Scope = AntigravityConnection & { workspace: string };

// Only an explicit setup request discovers candidates. Polling can update the
// selected connection's state but must never create or select a connection.
export function watchAntigravity(
  focus: EventTarget,
  check: () => Promise<AntigravityConnection>,
  report: (result: AntigravityConnection) => void,
  timeout: () => void,
) {
  let closed = false;
  let checking = false;
  let next: ReturnType<typeof setTimeout>;
  const stop = () => {
    closed = true;
    clearTimeout(next);
    clearTimeout(deadline);
    focus.removeEventListener("focus", probe);
  };
  const probe = async () => {
    if (closed || checking) return;
    clearTimeout(next);
    checking = true;
    try {
      const result = await check();
      if (closed) return;
      if (result.ready || !result.name) stop();
      report(result);
    } catch {
      // A transient host or IPC error is retried within the same deadline.
    } finally {
      checking = false;
      if (!closed) next = setTimeout(probe, 2000);
    }
  };
  const deadline = setTimeout(() => {
    stop();
    timeout();
  }, 120_000);
  next = setTimeout(probe, 1500);
  focus.addEventListener("focus", probe);
  return stop;
}

export function antigravityDetail(detail: string) {
  return detail.replace(/\brelay-[a-f0-9]{16}-[a-f0-9]{16}\b/gi, "该连接");
}

// Older manifests only show the scope suffix, shared by every profile
// for that directory. Match the short profile code used by new host labels.
function profileLabel(id: string, name: string, installed?: boolean) {
  const kind = installed === undefined ? "配置" : installed ? "标准安装版" : "其他配置";
  const short = /^relay-([a-f0-9]{8})[a-f0-9]{8}-[a-f0-9]{16}$/i.exec(id)?.[1];
  return short && !name.includes(short) ? kind + " · " + short : kind;
}

export function ConnectionOptions({
  scope,
  disabled,
  timedOut,
  choose,
  retry,
}: {
  scope: Scope;
  disabled: boolean;
  timedOut: boolean;
  choose: (id: string) => void;
  retry: () => void;
}) {
  const { workspace, name, selected, ready, detail } = scope;
  const options = scope.choices?.filter((item) => item.id !== selected) ?? [];
  const needsChoice = !name && !ready;
  const alternatives = (
    <>
      <p>未启用的连接仍需在 Antigravity 的 Automations 中确认。</p>
      {options.map((item) => {
        const profile = profileLabel(item.id, item.name, item.installed);
        return (
          <div key={item.id} className="ag-option">
            <div>
              <strong>{item.name}</strong>
              <p>
                {profile} · {item.ready ? "已就绪" : "尚未连接"}
              </p>
            </div>
            <button
              type="button"
              disabled={disabled}
              aria-label={"复用 " + item.name + " · " + profile}
              onClick={() => choose(item.id)}
            >
              复用
            </button>
          </div>
        );
      })}
    </>
  );
  const description = antigravityDetail(detail);
  const current = scope.choices?.find((item) => item.id === selected);
  const profile = selected ? profileLabel(selected, name ?? "", current?.installed) : "";
  const label = selected ? "已选择复用 · " + profile : "独立连接";
  return (
    <div className="ag-scope">
      <div role="status" aria-label={selected ? [name, profile].filter(Boolean).join(" · ") : undefined}>
        <strong>{workspace ? "项目 · " + workspace : "私聊"}</strong>
        {name ? (
          <p>
            {label} · {name}
          </p>
        ) : (
          selected && <p>原连接 · {profile}</p>
        )}
        {timedOut ? (
          <p>检查超时。请核对 Automations 中对应的名称和授权。</p>
        ) : (
          <p>{name ? description.replace("「" + name + "」", "此连接") : description}</p>
        )}
      </div>
      {options.length > 0 &&
        (needsChoice ? (
          alternatives
        ) : (
          <details>
            <summary>其他可复用连接（{options.length}）</summary>
            {alternatives}
          </details>
        ))}
      {(selected || (needsChoice && options.length > 0) || timedOut) && (
        <div className="actions">
          {timedOut && (
            <button type="button" disabled={disabled} onClick={retry}>
              重新检查
            </button>
          )}
          {(selected || (needsChoice && options.length > 0)) && (
            <button type="button" disabled={disabled} onClick={() => choose("own")}>
              {selected ? "切回独立连接" : "创建独立连接"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function AntigravitySetup({
  busy,
  directConnected,
  onRefresh,
}: {
  busy: boolean;
  directConnected?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [scope, setScope] = useState<Scope>();
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [timedOut, setTimedOut] = useState(false);
  const request = useRef(0);
  const [generation, setGeneration] = useState(0);
  const refresh = useEffectEvent(onRefresh);
  const workspace = scope?.workspace;
  const waiting = Boolean(scope?.name && !scope.ready && !timedOut && !preparing);

  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useEffect(() => {
    if (!waiting || workspace === undefined) return;
    const token = request.current;
    return watchAntigravity(
      window,
      () => window.relay.prepareAntigravity(workspace, true),
      (result) => {
        if (token !== request.current) return;
        setScope((current) => ({ ...result, workspace, choices: current?.choices }));
        if (result.ready) void refresh();
      },
      () => {
        if (token === request.current) setTimedOut(true);
      },
    );
  }, [workspace, waiting, generation]);

  const setup = async (project: boolean, selection?: string) => {
    if (preparing || busy) return;
    const token = ++request.current;
    setPreparing(true);
    setError("");
    try {
      const path = selection ? scope!.workspace : project ? await window.relay.pickWorkspace() : "";
      if (token !== request.current || (project && !path)) return;
      const result = await window.relay.prepareAntigravity(path, false, selection);
      if (token !== request.current) return;
      setTimedOut(false);
      setScope({
        ...result,
        workspace: path,
        choices: result.choices ?? (selection ? scope?.choices : undefined),
      });
      if (result.ready || selection) void onRefresh();
    } catch (reason) {
      if (token !== request.current) return;
      if (!selection) setScope(undefined);
      setError(antigravityDetail(String(reason).replace(/^.*Error: /, "")));
    } finally {
      if (token === request.current) {
        setGeneration(token);
        setPreparing(false);
      }
    }
  };

  return (
    <div className="host-setup ag-setup">
      <p>私聊不关联项目。项目连接只适用于所选目录。</p>
      <div className="actions">
        <button type="button" disabled={busy || preparing} onClick={() => void setup(true)}>
          设置项目连接
        </button>
        <button type="button" disabled={busy || preparing} onClick={() => void setup(false)}>
          {(workspace === "" ? scope?.ready : directConnected) ? "管理私聊连接" : "设置私聊连接"}
        </button>
      </div>
      {preparing && <p role="status">正在检查连接…</p>}
      {error && <p role="alert">{error}</p>}
      {scope && !preparing && (
        <ConnectionOptions
          scope={scope}
          disabled={busy}
          timedOut={timedOut}
          choose={(id) => void setup(Boolean(scope.workspace), id)}
          retry={() => setTimedOut(false)}
        />
      )}
    </div>
  );
}
