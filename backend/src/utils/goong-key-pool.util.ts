const KEY_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes cooldown for 429/401/403 keys
const keyCooldownUntil = new Map<string, number>();

function collectEnvKeys(prefixes: string[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];

  for (const prefix of prefixes) {
    const candidates = [
      process.env[prefix],
      process.env[`${prefix}_1`],
      process.env[`${prefix}_2`],
      process.env[`${prefix}_3`],
    ];
    for (const raw of candidates) {
      const val = raw?.trim();
      if (val && !seen.has(val)) {
        seen.add(val);
        keys.push(val);
      }
    }
  }
  return keys;
}

/**
 * Returns configured Goong REST API keys (GOONG_API_KEY, GOONG_API_KEY_1, GOONG_API_KEY_2, ...).
 */
export function getGoongApiKeys(): string[] {
  return collectEnvKeys(['GOONG_API_KEY']);
}

/**
 * Returns configured Goong Maptiles keys (MAP_API_KEY, MAP_API_KEY_1, MAP_API_KEY_2, ...).
 */
export function getGoongMapKeys(): string[] {
  return collectEnvKeys(['MAP_API_KEY']);
}

function getOrderedActiveKeys(keys: string[]): { key: string; slot: number }[] {
  const now = Date.now();
  const indexed = keys.map((key, idx) => ({ key, slot: idx + 1 }));
  const active = indexed.filter((item) => (keyCooldownUntil.get(item.key) ?? 0) <= now);
  return active.length > 0 ? active : indexed;
}

export interface GoongFetchResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

/**
 * Calls a Goong REST endpoint using configured API keys in order, automatically rotating
 * to fallback keys on HTTP 429/401/403, OVER_QUERY_LIMIT/REQUEST_DENIED, or network errors.
 * Never logs actual key strings.
 */
export async function fetchGoongJson<T = any>(
  buildUrl: (apiKey: string) => string,
  options?: { timeoutMs?: number; overrideApiKey?: string }
): Promise<GoongFetchResult<T>> {
  const keys = options?.overrideApiKey
    ? [options.overrideApiKey.trim()].filter(Boolean)
    : getGoongApiKeys();

  if (keys.length === 0) {
    return { ok: false, status: 0, error: 'NO_GOONG_API_KEY' };
  }

  const ordered = getOrderedActiveKeys(keys);
  const timeoutMs = options?.timeoutMs ?? 5000;
  let lastStatus = 0;
  let lastError = 'Unknown Goong error';

  for (const { key, slot } of ordered) {
    try {
      const res = await fetch(buildUrl(key), {
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;

      if (res.status === 429 || res.status === 401 || res.status === 403) {
        keyCooldownUntil.set(key, Date.now() + KEY_COOLDOWN_MS);
        lastError = `HTTP ${res.status}`;
        console.warn(`⚠️ Goong API key #${slot} trả HTTP ${res.status}, chuyển sang key dự phòng...`);
        continue;
      }

      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }

      const data = (await res.json()) as any;
      const apiStatus = String(data?.status || '').toUpperCase();
      if (apiStatus === 'OVER_QUERY_LIMIT' || apiStatus === 'REQUEST_DENIED') {
        keyCooldownUntil.set(key, Date.now() + KEY_COOLDOWN_MS);
        lastError = apiStatus;
        console.warn(`⚠️ Goong API key #${slot} báo ${apiStatus}, chuyển sang key dự phòng...`);
        continue;
      }

      return { ok: true, status: res.status, data };
    } catch (err: any) {
      lastError = err?.message || 'Network error';
      console.warn(`⚠️ Goong API key #${slot} lỗi kết nối (${lastError}), thử key tiếp theo...`);
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}
