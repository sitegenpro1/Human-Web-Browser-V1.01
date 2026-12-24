import AsyncStorage from "@react-native-async-storage/async-storage";

const memoryFallback: Record<string, string> = {};

export async function safeGet<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return fallback;
    return parsed as T;
  } catch {
    const mem = memoryFallback[key];
    if (mem) {
      try {
        return JSON.parse(mem);
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

export type StorageRead<T> =
  | { status: "ok"; value: T }
  | { status: "missing"; value: null }
  | { status: "error"; value: null };

/**
 * Like [safeGet], but tells "nothing stored" apart from "could not read it".
 *
 * Consent uses this because the two are not interchangeable: a missing decision
 * falls back to the region default, while an unreadable one might be an explicit
 * opt-out and must fail closed. A corrupt value counts as unreadable.
 */
export async function safeGetChecked<T>(key: string): Promise<StorageRead<T>> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw === null) return { status: "missing", value: null };
    const parsed = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return { status: "missing", value: null };
    return { status: "ok", value: parsed as T };
  } catch {
    const mem = memoryFallback[key];
    if (mem) {
      try {
        return { status: "ok", value: JSON.parse(mem) as T };
      } catch {
        return { status: "error", value: null };
      }
    }
    return { status: "error", value: null };
  }
}

export async function safeSet<T>(key: string, value: T): Promise<void> {
  const json = JSON.stringify(value);
  try {
    await AsyncStorage.setItem(key, json);
  } catch {
    memoryFallback[key] = json;
  }
}

export async function safeRemove(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    /* nothing to undo; the memory fallback is dropped either way */
  }
  delete memoryFallback[key];
}
