/**
 * Bounded RAM-backed Blob URL media cache for local pack videos.
 *
 * Fetching a 3-5 MB local video once into an in-memory Blob URL eliminates:
 * - repeated Tauri custom-protocol (`vetropack://`) IPC & Range round-trips on loop wrap,
 * - Windows disk seeks every 8 seconds, and
 * - Chromium MultiBufferDataSource stall/blank frames when looping back to t=0.
 */

interface CacheEntry {
  blobUrl: string;
  refs: number;
  lastUsed: number;
}

const MAX_CACHED_BLOBS = 16;
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string>>();

function evictOverflow(excludeKey?: string): void {
  if (cache.size <= MAX_CACHED_BLOBS) return;
  const unreferenced = Array.from(cache.entries())
    .filter(([key, entry]) => key !== excludeKey && entry.refs <= 0)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  while (cache.size > MAX_CACHED_BLOBS && unreferenced.length > 0) {
    const [key, entry] = unreferenced.shift()!;
    cache.delete(key);
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // ignore revoke errors
    }
  }
}

export async function acquireMediaBlobUrl(sourceUrl: string): Promise<string> {
  if (sourceUrl.startsWith("blob:") || sourceUrl.startsWith("data:")) {
    return sourceUrl;
  }

  const existing = cache.get(sourceUrl);
  if (existing) {
    existing.refs += 1;
    existing.lastUsed = performance.now();
    return existing.blobUrl;
  }

  let promise = inflight.get(sourceUrl);
  if (!promise) {
    const reqPromise = (async () => {
      const resp = await fetch(sourceUrl, { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`Failed to fetch local media (${resp.status}): ${sourceUrl}`);
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const prev = cache.get(sourceUrl);
      if (prev && prev.blobUrl !== blobUrl) {
        try {
          URL.revokeObjectURL(prev.blobUrl);
        } catch {
          // ignore revoke errors
        }
      }
      cache.set(sourceUrl, {
        blobUrl,
        refs: 0,
        lastUsed: performance.now(),
      });
      evictOverflow(sourceUrl);
      return blobUrl;
    })();
    promise = reqPromise;
    inflight.set(sourceUrl, reqPromise);
    reqPromise.finally(() => {
      if (inflight.get(sourceUrl) === reqPromise) {
        inflight.delete(sourceUrl);
      }
    });
  }

  const blobUrl = await promise;
  const entry = cache.get(sourceUrl);
  if (entry && entry.blobUrl === blobUrl) {
    entry.refs += 1;
    entry.lastUsed = performance.now();
  }
  return blobUrl;
}

export function releaseMediaBlobUrl(sourceUrl: string): void {
  if (!sourceUrl || sourceUrl.startsWith("blob:") || sourceUrl.startsWith("data:")) return;
  const entry = cache.get(sourceUrl);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  entry.lastUsed = performance.now();
  evictOverflow();
}

/**
 * Evict and revoke a cached Blob URL immediately (e.g. if WebView2 reports a decode/network error
 * on a cached media slot), allowing the next acquire to self-heal with a fresh fetch.
 */
export function invalidateMediaBlobUrl(sourceUrl: string): void {
  if (!sourceUrl || sourceUrl.startsWith("blob:") || sourceUrl.startsWith("data:")) return;
  inflight.delete(sourceUrl);
  const entry = cache.get(sourceUrl);
  if (!entry) return;
  cache.delete(sourceUrl);
  try {
    URL.revokeObjectURL(entry.blobUrl);
  } catch {
    // ignore revoke errors
  }
}

/**
 * Quietly warm a local video Blob URL into RAM ahead of time so switching wallpapers
 * in Showcase mode or Appearance settings has zero disk/fetch latency.
 */
export async function prefetchMediaBlobUrl(sourceUrl: string): Promise<void> {
  if (!sourceUrl || sourceUrl.startsWith("blob:") || sourceUrl.startsWith("data:")) return;
  if (cache.has(sourceUrl) || inflight.has(sourceUrl)) return;
  try {
    await acquireMediaBlobUrl(sourceUrl);
    releaseMediaBlobUrl(sourceUrl);
  } catch {
    // non-fatal background warm-up
  }
}

export function getMediaCacheSnapshot(): Array<{ url: string; refs: number; blobUrl: string }> {
  return Array.from(cache.entries()).map(([url, e]) => ({
    url,
    refs: e.refs,
    blobUrl: e.blobUrl,
  }));
}

export function clearMediaCacheForTests(): void {
  for (const entry of cache.values()) {
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // ignore
    }
  }
  cache.clear();
  inflight.clear();
}
