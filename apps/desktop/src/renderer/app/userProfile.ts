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
const ALLOWED_UPLOAD_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_STORED_AVATAR_LEN = 256 * 1024;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function sanitizeDisplayName(raw: string): string {
  // Strip colons so user nicknames never break the `> @Name：...` reply quote parser.
  return raw.replace(/[:：]/g, "").trim().slice(0, 32);
}

export function isValidAvatarUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_STORED_AVATAR_LEN) return false;
  if ((AVATAR_PRESETS as readonly string[]).includes(trimmed)) return true;
  return SAFE_DATA_IMAGE_RE.test(trimmed);
}

export function loadUserProfile(): UserProfile {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_USER_PROFILE;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_USER_PROFILE;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    const cleanName =
      typeof parsed.displayName === "string"
        ? sanitizeDisplayName(parsed.displayName)
        : "";
    return {
      displayName: cleanName || DEFAULT_USER_PROFILE.displayName,
      avatarUrl: isValidAvatarUrl(parsed.avatarUrl)
        ? parsed.avatarUrl
        : DEFAULT_USER_PROFILE.avatarUrl,
    };
  } catch {
    return DEFAULT_USER_PROFILE;
  }
}

export function saveUserProfile(profile: UserProfile): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return false;
    }
    const safe: UserProfile = {
      displayName:
        sanitizeDisplayName(profile.displayName) ||
        DEFAULT_USER_PROFILE.displayName,
      avatarUrl: isValidAvatarUrl(profile.avatarUrl)
        ? profile.avatarUrl
        : DEFAULT_USER_PROFILE.avatarUrl,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}

/**
 * Downscale a validated raster image file to a crisp 160x160 WebP (or PNG fallback)
 * data URL so transparency is preserved and storage stays compact.
 */
export async function compressAvatarFile(file: File): Promise<string> {
  if (!ALLOWED_UPLOAD_TYPES.has(file.type.toLowerCase())) {
    throw new Error("仅支持 PNG、JPG、WebP 或 GIF 格式的图片");
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new Error("图片大小须在 5 MB 以内");
  }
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
  if (img.width <= 0 || img.height <= 0) {
    throw new Error("无效的图片尺寸");
  }
  const canvas = document.createElement("canvas");
  const size = 160;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("当前环境无法处理图片缩放");
  }
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  let encoded = canvas.toDataURL("image/webp", 0.85);
  if (!SAFE_DATA_IMAGE_RE.test(encoded)) {
    encoded = canvas.toDataURL("image/png");
  }
  if (!isValidAvatarUrl(encoded)) {
    throw new Error("压缩后的头像超出存储限制，请换一张更小的图片");
  }
  return encoded;
}
