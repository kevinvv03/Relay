import { MEMBER_AVATARS, USER_AVATAR_URL } from "./avatars";

export interface UserProfile {
  displayName: string;
  avatarUrl: string;
}

export const AVATAR_PRESETS = [
  USER_AVATAR_URL,
  ...MEMBER_AVATARS,
] as const;

export const DEFAULT_USER_PROFILE: UserProfile = {
  displayName: "本地用户",
  avatarUrl: USER_AVATAR_URL,
};

const STORAGE_KEY = "relay.user_profile.v1";

export function loadUserProfile(): UserProfile {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_USER_PROFILE;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_USER_PROFILE;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    return {
      displayName:
        typeof parsed.displayName === "string" && parsed.displayName.trim()
          ? parsed.displayName.trim().slice(0, 32)
          : DEFAULT_USER_PROFILE.displayName,
      avatarUrl:
        typeof parsed.avatarUrl === "string" && parsed.avatarUrl.trim()
          ? parsed.avatarUrl
          : DEFAULT_USER_PROFILE.avatarUrl,
    };
  } catch {
    return DEFAULT_USER_PROFILE;
  }
}

export function saveUserProfile(profile: UserProfile): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    }
  } catch {
    /* ignore storage quota errors */
  }
}

/**
 * Downscale a user-selected image file to a crisp 160x160 data URL
 * so it persists reliably in localStorage without bloating storage.
 */
export async function compressAvatarFile(file: File): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("无法解析图片"));
    el.src = rawDataUrl;
  });
  const canvas = document.createElement("canvas");
  const size = 160;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return rawDataUrl;
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", 0.85);
}
