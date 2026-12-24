import { useEffect, useRef } from "react";
import {
  Check,
  Info,
  Monitor,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  X,
  Zap,
} from "lucide-react";
import {
  ACCENT_OPTIONS,
  THEME_OPTIONS,
  type AppearanceSettings,
} from "./appearance";
import { AgentsPanel } from "./AgentsPanel";
import type {
  AgentConnection,
  AgentKind,
  ApiProtocol,
  DetectedAgent,
  PromptMode,
  ProviderPreset,
  RoleAccessMode,
  RoleSpec,
} from "./model";
import { RemoteControlPanel } from "./RemoteControlPanel";
import { RolesPanel } from "./RolesPanel";

export type SettingsTab = "agents" | "roles" | "remote" | "appearance" | "about";

const NAV_ITEMS: {
  id: SettingsTab;
  label: string;
  icon: typeof Zap;
}[] = [
  { id: "agents", label: "Agent 连接", icon: Zap },
  { id: "roles", label: "角色与提示词", icon: ShieldCheck },
  { id: "remote", label: "手机远程控制", icon: Smartphone },
  { id: "appearance", label: "外观与主题", icon: Sun },
  { id: "about", label: "通用与说明", icon: Info },
];

export function SettingsModal({
  activeTab,
  onTabChange,
  onClose,
  runtime,
  agents,
  detected,
  presets,
  roles,
  busy,
  detecting,
  appearance,
  onUpdateAppearance,
  onDetect,
  onStartCodexDaemon,
  onSaveAgent,
  onTestAgent,
  onRemoveAgent,
  onFetchModels,
  onConfigureRole,
  onResetRole,
  onCreateCustomRole,
  onRemoveCustomRole,
}: {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  runtime: string;
  agents: AgentConnection[];
  detected: DetectedAgent[];
  presets?: ProviderPreset[];
  roles: RoleSpec[];
  busy: boolean;
  detecting: boolean;
  appearance: AppearanceSettings;
  onUpdateAppearance: (patch: Partial<AppearanceSettings>) => void;
  onDetect: () => Promise<void>;
  onStartCodexDaemon: () => Promise<void>;
  onSaveAgent: (params: {
    name: string;
    kind: AgentKind;
    endpoint: string;
    model?: string;
    protocol?: ApiProtocol;
    models?: string[];
    apiKey?: string;
  }) => Promise<void>;
  onTestAgent: (id: string) => Promise<void>;
  onRemoveAgent: (id: string) => Promise<void>;
  onFetchModels?: (params: {
    endpoint: string;
    protocol: ApiProtocol;
    apiKey?: string;
  }) => Promise<{ ok: boolean; models: string[]; error: string }>;
  onConfigureRole: (params: {
    id: string;
    promptMode: PromptMode;
    promptText: string;
  }) => Promise<void>;
  onResetRole: (id: string) => Promise<void>;
  onCreateCustomRole: (params: {
    name: string;
    description: string;
    accessMode: RoleAccessMode;
    promptText: string;
    structuredVerdict: boolean;
  }) => Promise<void>;
  onRemoveCustomRole: (id: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    d.showModal();
    return () => d.close();
  }, []);

  const currentMeta =
    NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[0]!;

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      onCancel={onClose}
      aria-label="Relay 设置"
    >
      <div className="settings-shell">
        <nav className="settings-nav" aria-label="设置分类">
          <div className="settings-nav-title">设置</div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item ${activeTab === item.id ? "active" : ""}`.trim()}
                onClick={() => onTabChange(item.id)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="settings-content">
          <div className="settings-content-head">
            <h3>{currentMeta.label}</h3>
            <button
              type="button"
              className="icon-btn-subtle"
              aria-label="关闭设置"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>

          <div className="settings-content-body scroll">
            {activeTab === "agents" && (
              <AgentsPanel
                agents={agents}
                detected={detected}
                presets={presets}
                busy={busy}
                detecting={detecting}
                onDetect={onDetect}
                onStartCodexDaemon={onStartCodexDaemon}
                onSave={onSaveAgent}
                onTest={onTestAgent}
                onRemove={onRemoveAgent}
                onFetchModels={onFetchModels}
              />
            )}

            {activeTab === "roles" && (
              <RolesPanel
                roles={roles}
                busy={busy}
                onConfigure={onConfigureRole}
                onReset={onResetRole}
                onCreateCustom={onCreateCustomRole}
                onRemoveCustom={onRemoveCustomRole}
              />
            )}

            {activeTab === "remote" && <RemoteControlPanel />}

            {activeTab === "appearance" && (
              <div className="settings-section">
                <div className="settings-card">
                  <div className="settings-card-copy">
                    <b>外观主题</b>
                    <small>选择界面配色方案，支持跟随 macOS 系统外观</small>
                  </div>
                  <div className="theme-segmented" role="radiogroup" aria-label="外观主题">
                    {THEME_OPTIONS.map((opt) => {
                      const Icon =
                        opt.id === "light"
                          ? Sun
                          : opt.id === "dark"
                            ? Moon
                            : Monitor;
                      return (
                        <button
                          type="button"
                          key={opt.id}
                          role="radio"
                          aria-checked={appearance.theme === opt.id}
                          className={appearance.theme === opt.id ? "active" : ""}
                          onClick={() => onUpdateAppearance({ theme: opt.id })}
                        >
                          <Icon size={14} />
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="settings-card">
                  <div className="settings-card-copy">
                    <b>强调色</b>
                    <small>应用于主按钮、选中状态与输入框焦点</small>
                  </div>
                  <div className="accent-swatches" role="group" aria-label="强调色">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        className={
                          "accent-swatch" +
                          (appearance.accent === opt.id ? " active" : "")
                        }
                        style={{ backgroundColor: opt.swatch }}
                        title={opt.label}
                        aria-label={opt.label}
                        aria-pressed={appearance.accent === opt.id}
                        onClick={() => onUpdateAppearance({ accent: opt.id })}
                      >
                        {appearance.accent === opt.id && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "about" && (
              <div className="settings-section">
                <div className="settings-card column">
                  <b>Relay · 桌面版 0.1.0</b>
                  <small>
                    运行环境：Node.js {runtime.replace(/^node-/, "") || "—"} ·
                    SQLite（WAL）· 私有 Unix Domain Socket
                  </small>
                  <small>
                    支持检测并接入本机 Codex、Antigravity 与 OpenAI 兼容 API，
                    密钥经系统安全存储加密保存并按群成员最小范围传递。
                  </small>
                </div>
                <div className="settings-card column">
                  <b>快捷键</b>
                  <div className="shortcut-grid">
                    <span>搜索群聊与成员</span>
                    <kbd>⌘ K</kbd>
                    <span>发送消息</span>
                    <kbd>Enter</kbd>
                    <span>消息换行</span>
                    <kbd>Shift + Enter</kbd>
                    <span>关闭弹窗 / 菜单</span>
                    <kbd>Esc</kbd>
                    <span>退出应用</span>
                    <kbd>⌘ Q</kbd>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
