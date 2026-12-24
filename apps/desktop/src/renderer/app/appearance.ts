export type ThemeMode = "system" | "light" | "dark";

export type AccentColor =
  | "violet"
  | "blue"
  | "emerald"
  | "amber"
  | "rose"
  | "slate";

export interface AppearanceSettings {
  theme: ThemeMode;
  accent: AccentColor;
}

export interface AccentOption {
  id: AccentColor;
  label: string;
  swatch: string;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: "system",
  accent: "violet",
};

export const THEME_OPTIONS: Array<{ id: ThemeMode; label: string }> = [
  { id: "system", label: "跟随系统" },
  { id: "light", label: "浅色" },
  { id: "dark", label: "深色" },
];

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: "violet", label: "Relay 紫", swatch: "#6549e9" },
  { id: "blue", label: "天空蓝", swatch: "#2563eb" },
  { id: "emerald", label: "翡翠绿", swatch: "#059669" },
  { id: "amber", label: "琥珀橙", swatch: "#d97706" },
  { id: "rose", label: "玫瑰红", swatch: "#e11d48" },
  { id: "slate", label: "石墨灰", swatch: "#475569" },
];

const STORAGE_KEY = "relay.appearance.v1";

const VALID_THEMES = new Set<ThemeMode>(["system", "light", "dark"]);
const VALID_ACCENTS = new Set<AccentColor>(ACCENT_OPTIONS.map((a) => a.id));

export function normalizeAppearance(raw: unknown): AppearanceSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_APPEARANCE;
  const obj = raw as Record<string, unknown>;
  const theme = VALID_THEMES.has(obj.theme as ThemeMode)
    ? (obj.theme as ThemeMode)
    : DEFAULT_APPEARANCE.theme;
  const accent = VALID_ACCENTS.has(obj.accent as AccentColor)
    ? (obj.accent as AccentColor)
    : DEFAULT_APPEARANCE.accent;
  return { theme, accent };
}

export function resolveEffectiveTheme(
  mode: ThemeMode,
  prefersDark: boolean,
): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  return prefersDark ? "dark" : "light";
}

export function loadAppearance(): AppearanceSettings {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_APPEARANCE;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    return normalizeAppearance(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearance(settings: AppearanceSettings): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    }
  } catch {
    /* ignore storage quota errors */
  }
}

export function applyAppearance(settings: AppearanceSettings): void {
  if (typeof document === "undefined") return;
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const effective = resolveEffectiveTheme(settings.theme, prefersDark);
  const root = document.documentElement;
  root.dataset.theme = effective;
  root.dataset.themeMode = settings.theme;
  root.dataset.accent = settings.accent;
}
