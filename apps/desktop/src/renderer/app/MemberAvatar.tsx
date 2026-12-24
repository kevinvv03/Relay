import { resolveMemberAvatar, USER_AVATAR_URL } from "./avatars";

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
  memberId,
  name,
  role,
  isUser = false,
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
  customAvatarUrl?: string;
  size?: number;
  presence?: PresenceState;
  showPresence?: boolean;
  className?: string;
}) {
  const resolved = isUser
    ? { src: customAvatarUrl || USER_AVATAR_URL, bg: "#e8e3ff" }
    : resolveMemberAvatar(memberId, role, customAvatarUrl);

  const dotSize = Math.max(8, Math.round(size * 0.25));

  return (
    <span
      className={`char-avatar ${className}`.trim()}
      style={{
        width: size,
        height: size,
        backgroundColor: resolved.bg,
      }}
      title={name}
    >
      <img src={resolved.src} alt={name} />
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
