import { version } from "../../../package.json";
import { Fragment } from "react";
import { shortcuts } from "./shortcuts";
import type { Group } from "./model";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  Info,
  GitBranch,
  Monitor,
  Moon,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sun,
  Upload,
  UserCircle2,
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
import { WorktreeManager } from "./WorktreeManager";
import { RolesPanel } from "./RolesPanel";
import {
  AVATAR_PRESETS,
  compressAvatarFile,
  DEFAULT_USER_PROFILE,
  sanitizeDisplayName,
  type UserProfile,
} from "./userProfile";

export type SettingsTab =
  | "agents"
  | "roles"
  | "worktrees"
  | "profile"
  | "remote"
  | "appearance"
  | "about";

const NAV_ITEMS: {
  id: SettingsTab;
  label: string;
  icon: typeof Zap;
}[] = [
  { id: "profile", label: "个人资料", icon: UserCircle2 },
  { id: "agents", label: "Agent 连接", icon: Zap },
  { id: "roles", label: "角色与提示词", icon: ShieldCheck },
  { id: "worktrees", label: "任务与工作树", icon: GitBranch },
  { id: "remote", label: "手机远程控制", icon: Smartphone },
  { id: "appearance", label: "外观与主题", icon: Sun },
  { id: "about", label: "关于与快捷键", icon: Info },
];

export function SettingsModal({
  entry, feedback, groups,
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
  userProfile = DEFAULT_USER_PROFILE,
  onUpdateUserProfile,
  onNotify,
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
  groups: Group[];
  entry?: "detect" | "api";
  feedback: string;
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
  userProfile?: UserProfile;
  onUpdateUserProfile?: (next: UserProfile) => void;
  onNotify?: (msg: string) => void;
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
  }) => Promise<boolean | void>;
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
    id?: string;
    name: string;
    description: string;
    accessMode: RoleAccessMode;
    promptText: string;
    structuredVerdict: boolean;
  }) => Promise<void | boolean>;
  onRemoveCustomRole: (id: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [avatarError, setAvatarError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [nameDraft, setNameDraft] = useState(userProfile.displayName);
  const [editingName, setEditingName] = useState(false);

  useEffect(() => {
    setNameDraft(userProfile.displayName);
  }, [userProfile.displayName]);

  useEffect(() => {
    if (editingName) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }
  }, [editingName]);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    d.showModal();
    if (entry === "detect") void onDetect();
    return () => d.close();
  }, []);

  const currentMeta =
    NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[0]!;

  const commitDisplayName = () => {
    setEditingName(false);
    if (!onUpdateUserProfile) return;
    const clean = sanitizeDisplayName(nameDraft);
    if (!clean) {
      setNameDraft(userProfile.displayName);
      onNotify?.("昵称不能为空（且不能仅含冒号）");
      return;
    }
    setNameDraft(clean);
    if (clean !== userProfile.displayName) {
      onUpdateUserProfile({ ...userProfile, displayName: clean });
      onNotify?.("已保存昵称");
    }
  };

  const cancelEditName = () => {
    setNameDraft(userProfile.displayName);
    setEditingName(false);
  };

  const handleAvatarUpload = async (file?: File) => {
    if (!file || !onUpdateUserProfile) return;
    setAvatarError("");
    try {
      const dataUrl = await compressAvatarFile(file);
      onUpdateUserProfile({ ...userProfile, avatarUrl: dataUrl });
      onNotify?.("已更新头像");
    } catch (e) {
      setAvatarError(String(e).replace(/^.*Error: /, ""));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      onCancel={(e) => {
        // Native <input type="file"> dispatches a bubbling `cancel` event when
        // the user cancels the OS file picker; ignore it so the modal stays open.
        if (e.target !== e.currentTarget) {
          e.stopPropagation();
          return;
        }
        onClose();
      }}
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
                aria-current={activeTab === item.id ? "page" : undefined}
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
                entry={entry}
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
                groups={groups}
                roles={roles}
                busy={busy}
                onConfigure={onConfigureRole}
                onReset={onResetRole}
                onCreateCustom={onCreateCustomRole}
                onRemoveCustom={onRemoveCustomRole}
              />
            )}

            {activeTab === "profile" && avatarError && <p role="alert">{avatarError}</p>}
            {activeTab === "profile" && (
              <div className="settings-section">
                <div className="settings-card column">
                  <div className="profile-header-row">
                    <img
                      className="profile-preview-avatar"
                      src={userProfile.avatarUrl}
                      alt={userProfile.displayName}
                    />
                    <div className="profile-header-meta">
                      {editingName ? (
                        <input
                          ref={nameInputRef}
                          className="profile-name-input"
                          aria-label="本地用户昵称"
                          value={nameDraft}
                          maxLength={32}
                          placeholder="输入你的昵称"
                          onChange={(e) => setNameDraft(e.target.value)}
                          onBlur={commitDisplayName}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitDisplayName();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEditName();
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="profile-name-display"
                          aria-label="点击编辑昵称"
                          title="点击编辑昵称"
                          onClick={() => {
                            setNameDraft(userProfile.displayName);
                            setEditingName(true);
                          }}
                        >
                          <span>{userProfile.displayName}</span>
                          <Pencil size={13} className="profile-name-pencil" />
                        </button>
                      )}
                      <div className="profile-upload-actions">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          hidden
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            void handleAvatarUpload(f);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload size={13} />
                          上传头像
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateUserProfile?.(DEFAULT_USER_PROFILE);
                            setNameDraft(DEFAULT_USER_PROFILE.displayName);
                            setEditingName(false);
                            onNotify?.("已恢复默认个人资料");
                          }}
                        >
                          <RotateCcw size={13} />
                          恢复默认
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="settings-card column">
                  <b>预设头像</b>
                  <div className="avatar-preset-grid" role="group" aria-label="预设头像">
                    {AVATAR_PRESETS.map((src, idx) => {
                      const active = userProfile.avatarUrl === src;
                      return (
                        <button
                          key={src}
                          type="button"
                          className={`avatar-preset-btn ${active ? "active" : ""}`.trim()}
                          aria-label={`选择预设头像 ${idx + 1}`}
                          aria-pressed={active}
                          onClick={() => {
                            onUpdateUserProfile?.({ ...userProfile, avatarUrl: src });
                          }}
                        >
                          <img src={src} alt={`预设头像 ${idx + 1}`} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "worktrees" && <WorktreeManager />}
            {activeTab === "remote" && <RemoteControlPanel onNotify={onNotify} />}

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
                  <b>Relay · 桌面版 {version}</b>
                  <small>先添加连接，再发起私聊或创建群聊。群内用 @ 指定回复的成员。</small>
                  <small>会话和设置保存在本机应用数据目录，项目文件保留在工作目录。</small>
                  <details>
                    <summary>诊断信息</summary>
                  <small>
                    运行环境：Node.js {runtime.replace(/^node-/, "") || "—"} ·
                    SQLite（WAL）· 私有 Unix Domain Socket
                  </small>
                  </details>
                  <small>
                    支持检测并接入本机 Codex、Antigravity 与 OpenAI 兼容 API，
                    密钥经系统安全存储加密保存并按群成员最小范围传递。
                  </small>
                </div>
                <div className="settings-card column">
                  <b>快捷键</b>
                  <div className="shortcut-grid">
                    {Object.entries(shortcuts).map(([id, shortcut]) => (
                      <Fragment key={id}>
                        <span>{shortcut.detail}</span>
                        <kbd>{shortcut.label}</kbd>
                      </Fragment>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {feedback && <div role="status" className="toast">{feedback}</div>}
    </dialog>
  );
}
