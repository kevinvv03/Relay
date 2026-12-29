import { validProviderUrl } from "../../relayd/providerPresets";
import { useRef, useState } from "react";
import { AntigravityAction, connectionHint, useAntigravityAction } from "./AntigravityAction";
import {
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  Plus,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  agentKindLabels,
  agentStatusLabels,
  type AgentConnection,
  type AgentKind,
  type ApiProtocol,
  type DetectedAgent,
  type ProviderPreset,
} from "./model";
import { ProviderBrandAvatar, resolveProviderBrand } from "./providerIcons";

const FALLBACK_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai_chat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModels: ["deepseek-chat", "deepseek-reasoner"],
    requiresKey: true,
    hint: "官方 DeepSeek API",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai_chat",
    baseUrl: "https://api.openai.com/v1",
    defaultModels: ["gpt-4.1", "gpt-4.1-mini"],
    requiresKey: true,
    hint: "官方 OpenAI API",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic_messages",
    baseUrl: "https://api.anthropic.com",
    defaultModels: ["claude-sonnet-4-20250514", "claude-3-5-haiku-20241022"],
    requiresKey: true,
    hint: "官方 Claude API",
  },
  {
    id: "gemini",
    label: "Gemini",
    protocol: "openai_chat",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
    requiresKey: true,
    hint: "Gemini OpenAI 兼容入口",
  },
  {
    id: "moonshot",
    label: "Kimi",
    protocol: "openai_chat",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModels: ["moonshot-v1-8k", "moonshot-v1-32k"],
    requiresKey: true,
    hint: "Moonshot Kimi",
  },
  {
    id: "qwen",
    label: "通义千问",
    protocol: "openai_chat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModels: ["qwen-plus", "qwen-max"],
    requiresKey: true,
    hint: "阿里云 DashScope",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai_chat",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModels: ["openai/gpt-4.1-mini", "deepseek/deepseek-chat"],
    requiresKey: true,
    hint: "多模型聚合网关",
  },
  {
    id: "ollama",
    label: "Ollama",
    protocol: "openai_chat",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModels: ["qwen2.5:7b", "llama3.1:8b"],
    requiresKey: false,
    hint: "本机 Ollama",
  },
  {
    id: "custom",
    label: "自定义 API",
    protocol: "openai_chat",
    baseUrl: "https://",
    defaultModels: [],
    requiresKey: true,
    hint: "New API / One API / 自建服务",
  },
];

function previewRequestUrl(raw: string, protocol: ApiProtocol): string {
  const trimmed = raw.trim();
  const locked = trimmed.endsWith("#");
  const clean = (locked ? trimmed.slice(0, -1) : trimmed).trim().replace(/\/+$/, "");
  if (!clean || !/^https?:\/\//i.test(clean)) return "";
  const hasVersion = /\/v\d+(?:alpha|beta)?(?:\.\d+)?(?:\/|$)/i.test(clean);
  if (protocol === "anthropic_messages") {
    if (/\/messages$/i.test(clean)) return clean;
    return hasVersion || locked ? `${clean}/messages` : `${clean}/v1/messages`;
  }
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return hasVersion || locked ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`;
}

export function AgentStatusBadge({
  status,
}: {
  status: AgentConnection["status"];
}) {
  return (
    <span className={"agent-status " + status}>
      {status === "available" ? (
        <CheckCircle2 size={12} />
      ) : status === "needs_login" || status === "unverified" ? (
        <ShieldAlert size={12} />
      ) : (
        <XCircle size={12} />
      )}
      {agentStatusLabels[status] || status}
    </span>
  );
}

function AgentIcon({
  kind,
  iconDataUrl,
  name,
  endpoint,
}: {
  kind: AgentKind;
  iconDataUrl?: string;
  name: string;
  endpoint?: string;
}) {
  if (iconDataUrl) {
    return (
      <img className="agent-icon-img" src={iconDataUrl} alt={name} />
    );
  }
  if (kind === "openai_compat" && resolveProviderBrand(endpoint, name) !== null) {
    return <ProviderBrandAvatar endpoint={endpoint} name={name} size={34} />;
  }
  return (
    <span className="agent-icon-fallback">
      {kind === "openai_compat" ? (
        <Globe size={16} />
      ) : kind === "codex_cli" || kind === "claude_cli" ||
        kind === "antigravity_cli" ||
        kind === "zcode_cli" ||
        kind === "deepseek_cli" ? (
        <Terminal size={16} />
      ) : (
        <Cpu size={16} />
      )}
    </span>
  );
}

function cleanAgentName(name: string): string {
  return name.replace(/\s*原生应用\s*$/, "").trim() || name;
}

function formatDetectDetail(detail: string): string {
  const raw = detail.trim();
  if (!raw) return "";
  if (raw.startsWith("未在 PATH 找到 ")) {
    return `未安装 ${raw.slice("未在 PATH 找到 ".length).trim()}`;
  }
  const verMatch = raw.match(/\b(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)\b/);
  const version = verMatch?.[1] ?? "";
  if (/Logged in using ChatGPT/i.test(raw)) {
    return version ? `${version} · 已登录 ChatGPT` : "已登录 ChatGPT";
  }
  if (/官方托管 App Server 已连接/.test(raw)) {
    return version ? `${version} · 运行中` : "运行中";
  }
  if (raw.includes("Sidecar")) return raw;
  return version || raw.replace(/[()（）]/g, " ").replace(/\s+/g, " ").trim();
}

export function AgentsPanel({
  entry,
  agents,
  detected,
  presets = FALLBACK_PRESETS,
  busy,
  detecting,
  onDetect,
  onStartCodexDaemon,
  onSave,
  onTest,
  onRemove,
  onFetchModels,
}: {
  entry?: "detect" | "api";
  agents: AgentConnection[];
  detected: DetectedAgent[];
  presets?: ProviderPreset[];
  busy: boolean;
  detecting?: boolean;
  onDetect: () => Promise<void>;
  onStartCodexDaemon?: () => Promise<void>;
  onSave: (params: {
    id?: string;
    name: string;
    kind: AgentKind;
    endpoint: string;
    model?: string;
    protocol?: ApiProtocol;
    models?: string[];
    apiKey?: string;
  }) => Promise<boolean | void>;
  onTest: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onFetchModels?: (params: {
    endpoint: string;
    protocol: ApiProtocol;
    apiKey?: string;
  }) => Promise<{ ok: boolean; models: string[]; error: string }>;
}) {
  const [tab, setTab] = useState<"connected" | "detect">(entry === "detect" ? "detect" : "connected");
  const [kind, setKind] = useState<AgentKind>("openai_compat");
  const [protocol, setProtocol] = useState<ApiProtocol>("openai_chat");
  const [activePresetId, setActivePresetId] = useState("deepseek");
  const [name, setName] = useState("DeepSeek");
  const [endpoint, setEndpoint] = useState("https://api.deepseek.com/v1");
  const [modelInput, setModelInput] = useState("");
  const [models, setModels] = useState<string[]>([
    "deepseek-chat",
    "deepseek-reasoner",
  ]);
  const [apiKey, setApiKey] = useState("");
  const [adding, setAdding] = useState(entry === "api");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchHint, setFetchHint] = useState("");

  const revision = useRef(0);
  const resetProvider = () => {
    revision.current++;
    setApiKey("");
    setModelInput("");
    setModels([]);
    setFetchHint("");
    setFetchingModels(false);
  };
  const cancel = () => {
    resetProvider();
    setAdding(false);
  };
  const applyPreset = (preset: ProviderPreset) => {
    resetProvider();
    setActivePresetId(preset.id);
    setKind("openai_compat");
    setProtocol(preset.protocol);
    setName(preset.id === "custom" ? "" : preset.label);
    setEndpoint(preset.baseUrl);
    setModels([...preset.defaultModels]);
    setFetchHint("");
  };

  const addModelToken = () => {
    const token = modelInput.trim();
    if (!token) return;
    if (!models.includes(token)) setModels((prev) => [...prev, token]);
    setModelInput("");
  };

  const handleFetchModels = async () => {
    if (!onFetchModels || fetchingModels) return;
    const request = revision.current;
    setFetchingModels(true);
    setFetchHint("");
    try {
      const res = await onFetchModels({
        endpoint: endpoint.trim(),
        protocol,
        apiKey: apiKey.trim() || undefined,
      });
      if (request !== revision.current) return;
      if (res.ok && res.models.length > 0) {
        setModels((prev) => Array.from(new Set([...prev, ...res.models])));
        setFetchHint(`已拉取 ${res.models.length} 个模型`);
      } else {
        setFetchHint(res.error || "未获取到模型，可手动输入添加");
      }
    } catch (e) {
      if (request !== revision.current) return;
      setFetchHint(String(e).replace(/^.*Error: /, ""));
    } finally {
      if (request === revision.current) setFetchingModels(false);
    }
  };

  const submit = async () => {
    const request = revision.current;
    const finalModels = Array.from(
      new Set([
        ...models,
        ...(modelInput.trim() ? [modelInput.trim()] : []),
      ]),
    );
    if (invalidAddress) return;
    const saved = await onSave({
      name:
        name.trim() ||
        (kind === "openai_compat"
          ? `${finalModels[0] || "API"}`
          : agentKindLabels[kind]),
      kind,
      protocol: kind === "openai_compat" ? protocol : undefined,
      endpoint: endpoint.trim(),
      model: kind === "openai_compat" ? finalModels[0] || "" : "",
      models: kind === "openai_compat" ? finalModels : undefined,
      apiKey: kind === "openai_compat" ? apiKey.trim() || undefined : undefined,
    });
    if (revision.current !== request || saved === false) return;
    cancel();
    setTab("connected");
  };

  const host = detected.find(item => item.kind === "antigravity_desktop");

  const [scan, setScan] = useState(0);
  const savedHost = agents.find(agent => agent.kind === "antigravity_desktop");
  const connection = useAntigravityAction(host, savedHost?.id, scan);
  const connecting = Boolean(connection.working);
  const openDetect = () => {
    setScan(value => value + 1);
    cancel();
    setTab("detect");
    void onDetect();
  };

  const invalidAddress = kind === "openai_compat" && !validProviderUrl(endpoint);
  const urlPreview =
    kind === "openai_compat" ? previewRequestUrl(endpoint, protocol) : "";

  return (
    <div className="agents-panel">
      <div className="seg-row">
        <div className="seg-tabs">
          <button
            type="button"
            className={tab === "connected" ? "on" : ""}
            onClick={() => setTab("connected")}
          >
            已添加 <em>{agents.length}</em> · 测试通过 {agents.filter(a => a.kind === "openai_compat" && a.status === "available").length} 个 API
          </button>
          <button
            type="button"
            className={tab === "detect" ? "on" : ""}
            disabled={connecting} onClick={openDetect}
          >
            本机检测 <em>{detected.length}</em>
          </button>
        </div>
        <div className="actions">
          {tab === "detect" ? (
            <button disabled={busy || detecting || connecting} onClick={openDetect}>
              <RefreshCw size={14} className={detecting ? "spin" : undefined} />
              {detecting ? "检测中…" : "重新检测"}
            </button>
          ) : (
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                if (adding) cancel();
                else {
                  applyPreset(presets[0]!);
                  setAdding(true);
                }
              }}
            >
              {adding ? <X size={14} /> : <Plus size={14} />}
              {adding ? "收起表单" : "添加连接"}
            </button>
          )}
        </div>
      </div>

      {tab === "connected" && adding && (
        <div className="agent-form">
          <div className="actions">
            <button type="button" onClick={openDetect}>检测本机应用与 CLI</button>
            <button type="button" onClick={() => applyPreset(presets[0]!)}>配置 API</button>
          </div>
          {kind === "openai_compat" && (
            <div className="preset-grid" role="group" aria-label="服务商预设">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`preset-chip ${activePresetId === p.id ? "active" : ""}`.trim()}
                  title={p.hint}
                  onClick={() => applyPreset(p)}
                >
                  {p.id !== "custom" && (
                    <ProviderBrandAvatar endpoint={p.baseUrl} name={p.label} size={16} />
                  )}
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          )}

          <div className="form-grid-2">
            <label>
              类型
              <select
                aria-label="连接类型"
                value={kind}
                onChange={(e) => {
                  const next = e.target.value as AgentKind;
                  resetProvider();
                  if (next === "openai_compat") return applyPreset(presets[0]!);
                  setName("");
                  setKind(next);
                  if (next === "codex_desktop")
                    setEndpoint(
                      "~/.codex/app-server-control/app-server-control.sock",
                    );
                  else if (next === "codex_cli") setEndpoint("codex");
                  else if (next === "claude_cli" || next === "claude_desktop") setEndpoint("claude");
                  else if (next === "antigravity_desktop")
                    setEndpoint("/Applications/Antigravity.app");
                  else if (next === "antigravity_cli") setEndpoint("agy");
                  else if (next === "zcode_desktop")
                    setEndpoint("/Applications/ZCode.app");
                  else if (next === "zcode_cli") setEndpoint("zcode");
                  else if (next === "deepseek_desktop")
                    setEndpoint("/Applications/DeepSeek Harness.app");
                  else if (next === "deepseek_cli") setEndpoint("dsh");
                  else setEndpoint("https://api.deepseek.com/v1");
                }}
              >
                <option value="openai_compat">API Key / 自定义 API</option>
                <option value="codex_desktop">Codex</option>
                <option value="codex_cli">Codex CLI</option>
                <option value="claude_desktop">{agentKindLabels.claude_desktop}</option>
                <option value="claude_cli">{agentKindLabels.claude_cli}</option>
                <option value="antigravity_desktop">Antigravity</option>
                <option value="antigravity_cli">Antigravity CLI</option>
                <option value="zcode_desktop">ZCode</option>
                <option value="zcode_cli">ZCode CLI</option>
                <option value="deepseek_desktop">DeepSeek Harness</option>
                <option value="deepseek_cli">DeepSeek Harness CLI</option>
              </select>
            </label>

            {kind === "openai_compat" ? (
              <label>
                接口协议
                <select
                  aria-label="接口协议"
                  value={protocol}
                  onChange={(e) => { resetProvider(); setProtocol(e.target.value as ApiProtocol); }}
                >
                  <option value="openai_chat">OpenAI 兼容（/chat/completions）</option>
                  <option value="anthropic_messages">Anthropic 兼容（/v1/messages）</option>
                </select>
              </label>
            ) : (
              <label>
                名称
                <input
                  aria-label="连接名称"
                  value={name}
                  placeholder="连接名称"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
          </div>

          {kind === "openai_compat" && (
            <label>
              名称
              <input
                aria-label="连接名称"
                value={name}
                placeholder="例如：DeepSeek 官方 / 我的 API"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}

          <label>
            {kind === "openai_compat"
              ? "Base URL（末尾加 # 可禁止自动补 /v1）"
              : kind === "codex_desktop"
                ? "Socket 路径"
                : kind === "antigravity_desktop" ||
                    kind === "zcode_desktop" ||
                    kind === "deepseek_desktop"
                  ? "应用路径"
                  : "CLI 路径"}
            <input
              aria-label="连接地址"
              aria-invalid={invalidAddress}
              aria-describedby={invalidAddress ? "provider-address-hint" : undefined}
              value={endpoint}
              placeholder={kind.startsWith("claude_") ? "claude" : "https://api.deepseek.com/v1"}
              onChange={(e) => { resetProvider(); setEndpoint(e.target.value); }}
            />
            {kind.startsWith("claude_") && <small>
              使用已登录的 Claude Code。只读角色仅查看消息和提供的差异，写角色限用项目文件工具。
              {kind === "claude_desktop" && "需安装 Claude.app。普通对话可转至桌面 Code 标签页继续。"}
            </small>}
            {invalidAddress && <small id="provider-address-hint" role="alert">
              请输入完整地址，例如 https://example.com/v1 或 http://localhost:11434
            </small>}
            {!invalidAddress && urlPreview && (
              <small className="url-preview">实际请求：{urlPreview}</small>
            )}
          </label>

          {kind === "openai_compat" && (
            <>
              <label>
                API Key（使用系统密钥服务加密保存）
                <input
                  aria-label="API Key"
                  type="password"
                  value={apiKey}
                  placeholder="sk-..."
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </label>

              <div className="models-editor">
                <div className="row">
                  <label>模型列表</label>
                  {onFetchModels && (
                    <button
                      type="button"
                      className="link mini"
                      disabled={fetchingModels || invalidAddress || !endpoint.trim()}
                      onClick={() => void handleFetchModels()}
                    >
                      <Download size={12} />
                      {fetchingModels ? "拉取中…" : "拉取模型"}
                    </button>
                  )}
                </div>
                <div className="inline-input">
                  <input
                    aria-label="添加模型"
                    value={modelInput}
                    placeholder="输入模型 ID 回车添加，例如 deepseek-chat"
                    onChange={(e) => setModelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addModelToken();
                      }
                    }}
                  />
                  <button type="button" onClick={addModelToken}>
                    添加
                  </button>
                </div>
                {fetchHint && (fetchHint.startsWith("已拉取") ?
                  <small role="status">{fetchHint}</small> :
                  <div role="alert" className="fetch-hint">
                    无法拉取模型，请检查地址、服务和密钥后重试，也可手动添加模型。
                    <details><summary>技术详情</summary>{fetchHint}</details>
                  </div>)}
                {models.length > 0 && (
                  <div className="model-chips">
                    {models.map((m) => (
                      <span key={m} className="model-chip">
                        {m}
                        <button
                          type="button"
                          aria-label={`移除模型 ${m}`}
                          onClick={() =>
                            setModels((prev) => prev.filter((item) => item !== m))
                          }
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          <div className="actions">
            <button onClick={cancel}>取消</button>
            <button
              className="primary"
              disabled={
                busy || invalidAddress ||
                !endpoint.trim() ||
                (kind === "openai_compat" &&
                  models.length === 0 &&
                  !modelInput.trim())
              }
              onClick={() => void submit()}
            >
              保存
            </button>
          </div>
        </div>
      )}

      {tab === "connected" && (
        <div className="agent-list">
          {agents.length === 0 ? (
            <div className="empty-box">
              <small>暂无已添加的连接</small>
              <button disabled={busy} onClick={openDetect}>
                去检测本机应用
              </button>
            </div>
          ) : (
            agents.map((agent) => {
              const needsSetup = agent.status === "error" && (
                (agent.kind.startsWith("zcode_") && /模型设置|未选模型|\/model/.test(agent.detail)) ||
                (agent.kind.startsWith("deepseek_") && /模型凭据|登录或检查模型授权/.test(agent.detail))
              );
              const canManage = agent.kind === "antigravity_desktop" && (!host?.diagnostics?.lsAddressPresent || connection.automatic);
              const detail = agent.kind === "antigravity_desktop" ? connectionHint(agent.detail) : agent.detail;
              const displayName = cleanAgentName(agent.name);
              const modelCount = agent.models?.length ?? (agent.model ? 1 : 0);
              const isApi = agent.kind === "openai_compat";
              const isAvailable = agent.status === "available";
              const responseTest = agent.kind.startsWith("claude_") || ["zcode_cli", "zcode_desktop", "deepseek_cli", "deepseek_desktop"].includes(agent.kind);
              const statusText =
                needsSetup ? "待配置" :
                canManage && agent.status === "unverified" ? "待连接" :
                agent.status === "detected" ? "已检测到" :
                agent.status === "available"
                  ? isApi ? "测试通过" : responseTest ? "已响应" : agent.kind === "antigravity_cli" ? "已检测到" :
                    agent.kind === "codex_cli" ? "已登录" : "已连通"
                  : agent.status === "needs_login"
                    ? "需登录"
                    : (agent.status === "unavailable" || agent.status === "error")
                      ? "连接失败"
                      : "未测试";
              const summary = isApi
                ? [
                    agent.protocol === "anthropic_messages"
                      ? "Anthropic 兼容"
                      : "OpenAI 兼容",
                    modelCount > 0
                      ? `${agent.model || agent.models?.[0]}${modelCount > 1 ? ` 等 ${modelCount} 个模型` : ""}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "";
              return (
                <div
                  className="detect-row"
                  key={agent.id}
                  title={canManage ? undefined : agent.endpoint}
                >
                  <div className="detect-col-main">
                    <AgentIcon
                      kind={agent.kind}
                      iconDataUrl={agent.iconDataUrl}
                      name={displayName}
                      endpoint={agent.endpoint}
                    />
                    <div className="detect-info">
                      <b>{displayName}</b>
                      {summary && <small>{summary}</small>}
                      {agent.kind === "antigravity_desktop" && !needsSetup && (
                        <select aria-label="Antigravity 模型" value={agent.model || ""} disabled={busy || connecting}
                          onChange={event => void onSave({id:agent.id,kind:agent.kind,name:agent.name,
                            endpoint:agent.endpoint,model:event.target.value})}>
                          <option value="">跟随 Antigravity</option>
                          <option value="flash_lite">Flash Lite</option>
                          <option value="flash">Flash</option>
                          <option value="pro">Pro</option>
                        </select>
                      )}
                      {agent.checkedAt && <small>上次检查 {new Date(agent.checkedAt).toLocaleString()}</small>}
                      {(agent.kind === "antigravity_desktop" || responseTest) && !needsSetup &&
                        <small title={detail}>{detail}</small>}
                    </div>
                  </div>
                  <div className="detect-col-status">
                    <span className={`detect-dot ${isAvailable ? "ok" : "off"}`} />
                    <span>{statusText}</span>
                  </div>
                  <div className="detect-col-action">
                    <button disabled={busy || (canManage && connecting)} onClick={() => {
                      if (canManage) setScan(value => value + 1);
                      void onTest(agent.id);
                    }}
                      title={responseTest ? "发送一条无项目内容的测试消息，会使用模型额度" : undefined}>
                      {responseTest ? "验证对话" : "测试"}
                    </button>
                    <button
                      className="icon-trash-subtle"
                      aria-label={`移除 ${displayName}`}
                      title={`移除 ${displayName}`}
                      disabled={busy || (canManage && connecting)}
                      onClick={() => void onRemove(agent.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {canManage && <AntigravityAction
                    key={scan} action={connection} busy={busy} saved
                    onAction={disconnect => void connection.run(disconnect, undefined, () => onTest(agent.id))}
                    onRefresh={() => onTest(agent.id)}
                  />}
                  {needsSetup && (
                    <div className="host-setup connection-help">
                      {agent.kind === "deepseek_desktop"
                        ? "请在 DeepSeek Harness 中确认登录和模型可用，然后重新验证对话。"
                        : agent.detail}{" "}
                      <a target="_blank" rel="noreferrer" href={
                        agent.kind === "zcode_desktop" ? "https://zcode.z.ai/en/docs/configuration" :
                        agent.kind === "zcode_cli" ? "https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/03-config.md" :
                        agent.kind === "deepseek_desktop" ? "https://github.com/deepseek-ai/deepseek-harness" :
                        "https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md"
                      }>官方配置说明 ↗</a>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === "detect" && (() => {
        const joinedItems = detected.filter((item) =>
          agents.some((a) => a.kind === item.kind),
        );
        const canConfigure = (item: DetectedAgent) =>
          item.kind === "antigravity_desktop" && item.found && !item.diagnostics?.lsAddressPresent;
        const canAdd = (item: DetectedAgent) =>
          item.status === "available" || item.status === "detected";
        const readyItems = detected.filter(
          (item) =>
            !agents.some((a) => a.kind === item.kind) &&
            (canAdd(item) || canConfigure(item)),
        );
        const missingItems = detected.filter(
          (item) =>
            !agents.some((a) => a.kind === item.kind) &&
            !canAdd(item) && !canConfigure(item),
        );

        const renderDetectRow = (item: DetectedAgent) => {
          const exists = agents.some((a) => a.kind === item.kind);
          const displayName = cleanAgentName(item.name);
          const shortDetail = formatDetectDetail(item.detail);
          const isAvailable = canAdd(item);
          const unverified = item.status === "detected";
          const setupStatus = item.diagnostics?.daemonStatus === "waiting" ? "等待响应"
            : item.diagnostics?.daemonStatus === "unknown" ? "待核对" : "待启用";
          return (
            <div
              className={`detect-row ${!isAvailable && !exists && !canConfigure(item) ? "is-missing" : ""}`.trim()}
              key={item.kind}
            >
              <div className="detect-col-main">
                <AgentIcon
                  kind={item.kind}
                  iconDataUrl={item.iconDataUrl}
                  name={displayName}
                  endpoint={item.endpoint}
                />
                <div className="detect-info">
                  <b>{displayName}</b>
                  {shortDetail && <small>{item.kind === "antigravity_desktop" ? connectionHint(item.detail) :
                    item.kind.startsWith("claude_") ? item.detail : unverified ? "已找到程序，添加后可验证对话" : shortDetail}</small>}
                </div>
              </div>
              <div className="detect-col-status">
                <span className={`detect-dot ${isAvailable && !unverified ? "ok" : "off"}`} />
                <span>{isAvailable ? unverified ? "已检测到" : "可用" : canConfigure(item) ? setupStatus : item.found ? "未就绪" : "未安装"}</span>
              </div>
              <div className="detect-col-action">
                {item.kind === "codex_desktop" &&
                  !isAvailable &&
                  item.diagnostics?.canStartDaemon &&
                  onStartCodexDaemon && (
                    <button
                      className="detect-btn pending"
                      disabled={busy}
                      onClick={() => void onStartCodexDaemon()}
                    >
                      启动
                    </button>
                  )}
                {!canConfigure(item) && <button
                  className={
                    exists
                      ? "detect-btn joined"
                      : isAvailable
                        ? "detect-btn ready"
                        : "detect-btn pending"
                  }
                  disabled={busy || !isAvailable || exists}
                  onClick={() =>
                    void onSave({
                      name: displayName,
                      kind: item.kind,
                      endpoint: item.endpoint,
                    })
                  }
                >
                  {exists ? "已接入" : isAvailable ? "接入" : "未就绪"}
                </button>}
              </div>
              {canConfigure(item) && <AntigravityAction
                key={scan} action={connection} busy={busy || Boolean(detecting)} saved={exists}
                onAction={disconnect => void connection.run(disconnect, () => onSave({
                  name: displayName, kind: item.kind, endpoint: item.endpoint,
                }), onTest, onDetect)}
                onRefresh={onDetect}
              />}
            </div>
          );
        };

        return (
          <div className="detected-list">
            {detected.length === 0 ? (
              <div className="empty-box">
                <small>点击「重新检测」扫描本机</small>
              </div>
            ) : (
              <>
                {joinedItems.length > 0 && (
                  <div className="detect-group">
                    <div className="detect-group-label">已接入 · {joinedItems.length}</div>
                    {joinedItems.map(renderDetectRow)}
                  </div>
                )}
                {readyItems.length > 0 && (
                  <div className="detect-group">
                    <div className="detect-group-label">{readyItems.some((item) => item.status !== "available") ? "本机已安装" : "可接入"} · {readyItems.length}</div>
                    {readyItems.map(renderDetectRow)}
                  </div>
                )}
                {missingItems.length > 0 && (
                  <details className="detect-group-collapse">
                    <summary className="detect-group-label">
                      未检测到 · {missingItems.length}
                    </summary>
                    <div className="detect-group">
                      {missingItems.map(renderDetectRow)}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
}
