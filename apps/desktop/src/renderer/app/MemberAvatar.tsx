import { Cpu, Globe, Terminal } from "lucide-react";
import { USER_AVATAR_URL } from "./avatars";

export type PresenceState =
  | "online"
  | "running"
  | "waiting"
  | "error"
  | "offline";

export function mapAgentStatusToPresence(
  status?: string,
  isRunning = false,
): PresenceState {
  if (isRunning) return "running";
  if (status === "available") return "online";
  if (status === "needs_login" || status === "unverified") return "waiting";
  if (status === "error" || status === "unavailable") return "error";
  return "offline";
}

export function MemberAvatar({
  name,
  isUser = false,
  iconDataUrl,
  kind,
  customAvatarUrl,
  size = 38,
  presence,
  showPresence = false,
  className = "",
}: {
  memberId?: string;
  name: string;
  role?: string;
  isUser?: boolean;
  iconDataUrl?: string;
  kind?: string;
  customAvatarUrl?: string;
  size?: number;
  presence?: PresenceState;
  showPresence?: boolean;
  className?: string;
}) {
  const dotSize = Math.max(8, Math.round(size * 0.25));
  const iconSize = Math.max(14, Math.round(size * 0.48));

  return (
    <span
      className={`char-avatar ${isUser ? "is-user" : "is-agent"} ${className}`.trim()}
      style={{
        width: size,
        height: size,
      }}
      title={name}
    >
      {isUser ? (
        <img src={customAvatarUrl || USER_AVATAR_URL} alt={name} />
      ) : iconDataUrl ? (
        <img className="agent-avatar-img" src={iconDataUrl} alt={name} />
      ) : (
        <span className="agent-avatar-fallback" aria-hidden="true">
          {kind === "openai_compat" ? (
            <Globe size={iconSize} />
          ) : kind === "codex_cli" ||
            kind === "antigravity_cli" ||
            kind === "zcode_cli" ||
            kind === "deepseek_cli" ? (
            <Terminal size={iconSize} />
          ) : kind === "codex_desktop" ||
            kind === "antigravity_desktop" ||
            kind === "zcode_desktop" ||
            kind === "deepseek_desktop" ? (
            <Cpu size={iconSize} />
          ) : (
            name.slice(0, 1)
          )}
        </span>
      )}
      {showPresence && presence && (
        <span
          className={`presence-dot ${presence}`}
          style={{ width: dotSize, height: dotSize }}
          aria-hidden="true"
        />
      )}
    </span>
  );
}
