import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { MobileProviderConfig, PairedHostConfig } from "./types";

const HOST_KEY = "relay.mobile.host.v1";
const PROVIDER_KEY = "relay.mobile.providers.v1";

async function readSecret(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    try {
      return typeof globalThis.localStorage !== "undefined"
        ? globalThis.localStorage.getItem(key)
        : null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function writeSecret(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      /* ignore quota errors */
    }
    return;
  }
  await SecureStore.setItemAsync(key, value, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function deleteSecret(key: string): Promise<void> {
  if (Platform.OS === "web") {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      /* ignore */
    }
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

export async function loadProviders(): Promise<MobileProviderConfig[]> {
  const raw = await readSecret(PROVIDER_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as MobileProviderConfig[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveProviders(list: MobileProviderConfig[]): Promise<void> {
  await writeSecret(PROVIDER_KEY, JSON.stringify(list));
}
