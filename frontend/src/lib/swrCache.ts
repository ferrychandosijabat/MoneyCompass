const PREFIX = "mc_swr_";
const memCache = new Map<string, unknown>();

export function readSwrCache<T>(key: string): T | null {
  if (memCache.has(key)) {
    return memCache.get(key) as T;
  }
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function writeSwrCache<T>(key: string, value: T): void {
  memCache.set(key, value);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSwrCache(subPrefix = ""): void {
  if (!subPrefix) {
    memCache.clear();
  } else {
    for (const k of Array.from(memCache.keys())) {
      if (k.startsWith(subPrefix)) memCache.delete(k);
    }
  }
  if (typeof window === "undefined") return;
  try {
    const fullPrefix = `${PREFIX}${subPrefix}`;
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(fullPrefix)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
