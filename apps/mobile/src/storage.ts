import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { MobileProviderConfig, PairedHostConfig } from "./types";

const HOST_KEY = "relay.mobile.host.v1";
const PROVIDER_INDEX_KEY = "relay.mobile.provider_ids.v1";
const PROVIDER_ITEM_PREFIX = "relay.mobile.provider.v1.";

// Keep Web PWA secrets in session memory by default instead of plaintext localStorage.
let webHostMemory: string | null = null;
const webProviderMemory = new Map<string, string>();
let webProviderIds: string[] = [];

async function readSecret(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    if (key === HOST_KEY) return webHostMemory;
    if (key === PROVIDER_INDEX_KEY) return JSON.stringify(webProviderIds);
    return webProviderMemory.get(key) ?? null;
  }
  return SecureStore.getItemAsync(key);
}

async function writeSecret(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    if (key === HOST_KEY) {
      webHostMemory = value;
    } else if (key === PROVIDER_INDEX_KEY) {
      webProviderIds = JSON.parse(value) as string[];
    } else {
      webProviderMemory.set(key, value);
    }
    return;
  }
  await SecureStore.setItemAsync(key, value, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function deleteSecret(key: string): Promise<void> {
  if (Platform.OS === "web") {
    if (key === HOST_KEY) webHostMemory = null;
    else if (key === PROVIDER_INDEX_KEY) webProviderIds = [];
    else webProviderMemory.delete(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

export async function loadPairedHost(): Promise<PairedHostConfig | null> {
  const raw = await readSecret(HOST_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PairedHostConfig;
  } catch {
    return null;
  }
}

export async function savePairedHost(host: PairedHostConfig): Promise<void> {
  await writeSecret(HOST_KEY, JSON.stringify(host));
}

export async function clearPairedHost(): Promise<void> {
  await deleteSecret(HOST_KEY);
}

/**
 * Store each provider in its own SecureStore entry to avoid the ~2 KB single-key
 * ceiling on iOS Keychain / Android EncryptedSharedPreferences.
 */
export async function loadProviders(): Promise<MobileProviderConfig[]> {
  const rawIdx = await readSecret(PROVIDER_INDEX_KEY);
  if (!rawIdx) return [];
  let ids: string[] = [];
  try {
    const parsed = JSON.parse(rawIdx) as unknown;
    ids = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
  const out: MobileProviderConfig[] = [];
  for (const id of ids) {
    const raw = await readSecret(`${PROVIDER_ITEM_PREFIX}${id}`);
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as MobileProviderConfig);
    } catch {
      /* skip corrupt entry */
    }
  }
  return out;
}

export async function saveProvider(item: MobileProviderConfig): Promise<void> {
  const existing = await loadProviders();
  const ids = Array.from(new Set([...existing.map((p) => p.id), item.id]));
  await writeSecret(`${PROVIDER_ITEM_PREFIX}${item.id}`, JSON.stringify(item));
  await writeSecret(PROVIDER_INDEX_KEY, JSON.stringify(ids));
}

export async function deleteProvider(id: string): Promise<void> {
  const existing = await loadProviders();
  const nextIds = existing.filter((p) => p.id !== id).map((p) => p.id);
  await deleteSecret(`${PROVIDER_ITEM_PREFIX}${id}`);
  await writeSecret(PROVIDER_INDEX_KEY, JSON.stringify(nextIds));
}
