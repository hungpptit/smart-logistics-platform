const KEY_COOLDOWN_MS = 5 * 60 * 1000;
const keyCooldownUntil = new Map<string, number>();

export function getGoongApiKeys(): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const raw of [
    process.env.GOONG_API_KEY,
    process.env.GOONG_API_KEY_1,
    process.env.GOONG_API_KEY_2,
    process.env.GOONG_API_KEY_3,
  ]) {
    const val = raw?.trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      keys.push(val);
    }
  }
  return keys;
}

export async function fetchGoongJson<T = any>(
  buildUrl: (apiKey: string) => string,
  options?: { timeoutMs?: number }
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const keys = getGoongApiKeys();
  if (keys.length === 0) {
    return { ok: false, status: 0, error: 'NO_GOONG_API_KEY' };
  }

  const now = Date.now();
  const indexed = keys.map((key, idx) => ({ key, slot: idx + 1 }));
  const active = indexed.filter((item) => (keyCooldownUntil.get(item.key) ?? 0) <= now);
  const ordered = active.length > 0 ? active : indexed;
  const timeoutMs = options?.timeoutMs ?? 6000;

  let lastStatus = 0;
  let lastError = 'Unknown Goong error';

  for (const { key, slot } of ordered) {
    try {
      const res = await fetch(buildUrl(key), { signal: AbortSignal.timeout(timeoutMs) });
      lastStatus = res.status;

      if (res.status === 429 || res.status === 401 || res.status === 403) {
        keyCooldownUntil.set(key, Date.now() + KEY_COOLDOWN_MS);
        lastError = `HTTP ${res.status}`;
        console.warn(`⚠️ [AI Service] Goong key #${slot} HTTP ${res.status}, chuyển sang key dự phòng...`);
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
        console.warn(`⚠️ [AI Service] Goong key #${slot} ${apiStatus}, chuyển sang key dự phòng...`);
        continue;
      }

      return { ok: true, status: res.status, data };
    } catch (err: any) {
      lastError = err?.message || 'Network error';
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}
