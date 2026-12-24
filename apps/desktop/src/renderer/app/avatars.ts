import avatar0 from "../assets/avatars/avatar-0.jpg";
import avatar1 from "../assets/avatars/avatar-1.jpg";
import avatar2 from "../assets/avatars/avatar-2.jpg";
import avatar3 from "../assets/avatars/avatar-3.jpg";
import avatar4 from "../assets/avatars/avatar-4.jpg";
import avatar5 from "../assets/avatars/avatar-5.jpg";
import { hashString } from "./chatUtils";

export const USER_AVATAR_URL = avatar0;

export const MEMBER_AVATARS = [
  avatar1,
  avatar2,
  avatar3,
  avatar4,
  avatar5,
] as const;

const AVATAR_BG_PALETTE = [
  "#ede4ff",
  "#ffe8d6",
  "#d8ecff",
  "#d6f5e3",
  "#ffe3ee",
];

/**
 * Resolve a deterministic local 3D character avatar bound to memberId
 * (with role-friendly slot hints only when memberId is missing).
 * Supports future user-provided customAvatarUrl override.
 */
export function resolveMemberAvatar(
  memberId?: string,
  role?: string,
  customAvatarUrl?: string,
): { src: string; bg: string } {
  if (customAvatarUrl) {
    return { src: customAvatarUrl, bg: "#f0edff" };
  }
  const key = memberId || role || "default";
  let index: number;
  if (memberId) {
    index = hashString(memberId) % MEMBER_AVATARS.length;
  } else if (role === "architect") {
    index = 0;
  } else if (role === "design_reviewer" || role === "code_reviewer" || role === "reviewer") {
    index = 1;
  } else if (role === "developer") {
    index = 2;
  } else if (role === "tester") {
    index = 3;
  } else {
    index = hashString(key) % MEMBER_AVATARS.length;
  }
  return {
    src: MEMBER_AVATARS[index] ?? avatar1,
    bg: AVATAR_BG_PALETTE[index] ?? "#ede4ff",
  };
}

export type GroupAvatarTheme = {
  bg: string;
  fg: string;
  icon: "users" | "code" | "bug" | "palette" | "layers" | "terminal";
};

const GROUP_AVATAR_THEMES: GroupAvatarTheme[] = [
  { bg: "#e9e3ff", fg: "#6c4ef2", icon: "users" },
  { bg: "#dff0ff", fg: "#2563eb", icon: "code" },
  { bg: "#ffe4e6", fg: "#e11d48", icon: "bug" },
  { bg: "#dcf7e8", fg: "#0d9488", icon: "palette" },
  { bg: "#ffedd5", fg: "#ea580c", icon: "layers" },
  { bg: "#f3e8ff", fg: "#9333ea", icon: "terminal" },
];

export function resolveGroupAvatarTheme(groupId: string): GroupAvatarTheme {
  const idx = hashString(groupId || "group") % GROUP_AVATAR_THEMES.length;
  return GROUP_AVATAR_THEMES[idx] ?? GROUP_AVATAR_THEMES[0]!;
}
