import { useEffect, useMemo, useRef, useState } from "react";
import { buildPreviewRaceWaves } from "../lib/packPreviewUrl";

const FALLBACK_GRADIENTS: Record<string, string> = {
  dafeiyu: "linear-gradient(135deg, rgba(24,52,82,0.92), rgba(14,28,48,0.96))",
  hajimi: "linear-gradient(135deg, rgba(54,36,84,0.92), rgba(24,20,44,0.96))",
  daxiaojie: "linear-gradient(135deg, rgba(78,48,26,0.92), rgba(36,22,16,0.96))",
  xiaobailong: "linear-gradient(135deg, rgba(48,44,86,0.92), rgba(20,22,40,0.96))",
};

export interface PackPreviewImageProps {
  packId: string;
  name: string;
  previewUrl?: string | null;
  /** Instant local disk-cached URL (e.g. `http://vetropack.localhost/_preview_cache/dafeiyu.webp`). */
  cachedLocalUrl?: string | null;
  className?: string;
  /** Max time to wait on a race wave before advancing to backup mirrors. */
  waveTimeoutMs?: number;
}

export function PackPreviewImage({
  packId,
  name,
  previewUrl,
  cachedLocalUrl,
  className = "",
  waveTimeoutMs = 4200,
}: PackPreviewImageProps) {
  const waves = useMemo(() => buildPreviewRaceWaves(previewUrl), [previewUrl]);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => cachedLocalUrl ?? null);
  const [loaded, setLoaded] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const resolvedRef = useRef<string | null>(resolvedSrc);
  resolvedRef.current = resolvedSrc;

  // If Rust cold-start prefetch finishes and emits `preview-cached` while remote race is still in
  // flight, immediately adopt the zero-latency local disk asset. If remote already won, never flicker.
  useEffect(() => {
    if (!cachedLocalUrl || resolvedRef.current) return;
    resolvedRef.current = cachedLocalUrl;
    setResolvedSrc(cachedLocalUrl);
    setExhausted(false);
  }, [cachedLocalUrl]);

  // Parallel wave race whenever no local cached URL has resolved yet
  useEffect(() => {
    if (resolvedRef.current) {
      return;
    }
    if (cachedLocalUrl) {
      resolvedRef.current = cachedLocalUrl;
      setResolvedSrc(cachedLocalUrl);
      setLoaded(false);
      setExhausted(false);
      return;
    }
    if (waves.length === 0) {
      setResolvedSrc(null);
      setLoaded(false);
      setExhausted(true);
      return;
    }
    if (waves.length === 1 && waves[0].length === 1) {
      resolvedRef.current = waves[0][0];
      setResolvedSrc(waves[0][0]);
      setLoaded(false);
      setExhausted(false);
      return;
    }

    let cancelled = false;
    setExhausted(false);

    const activeImgs: HTMLImageElement[] = [];
    const timers: number[] = [];

    const cleanupWave = () => {
      for (const id of timers) window.clearTimeout(id);
      timers.length = 0;
      for (const im of activeImgs) {
        im.onload = null;
        im.onerror = null;
        im.src = "";
      }
      activeImgs.length = 0;
    };

    const runWave = (waveIdx: number) => {
      if (cancelled || resolvedRef.current) return;
      if (waveIdx >= waves.length) {
        setExhausted(true);
        return;
      }
      const urls = waves[waveIdx];
      let settled = false;
      let failedCount = 0;

      const advance = () => {
        if (settled || cancelled || resolvedRef.current) return;
        settled = true;
        cleanupWave();
        runWave(waveIdx + 1);
      };

      const win = (winnerUrl: string) => {
        if (settled || cancelled || resolvedRef.current) return;
        settled = true;
        cleanupWave();
        resolvedRef.current = winnerUrl;
        setResolvedSrc(winnerUrl);
      };

      if (waveIdx + 1 < waves.length && waveTimeoutMs > 0) {
        timers.push(window.setTimeout(advance, waveTimeoutMs));
      }

      for (const url of urls) {
        const probe = new Image();
        probe.decoding = "async";
        probe.onload = () => win(url);
        probe.onerror = () => {
          failedCount += 1;
          if (failedCount >= urls.length) {
            advance();
          }
        };
        activeImgs.push(probe);
        probe.src = url;
      }
    };

    runWave(0);

    return () => {
      cancelled = true;
      cleanupWave();
    };
  }, [previewUrl, cachedLocalUrl, waves, waveTimeoutMs]);

  const fallbackBg =
    FALLBACK_GRADIENTS[packId] ??
    "linear-gradient(135deg, rgba(30,36,48,0.92), rgba(14,16,22,0.96))";

  return (
    <div
      className={`relative w-full h-full overflow-hidden flex items-center justify-center ${className}`}
      style={{ background: fallbackBg }}
    >
      <div
        className={`pointer-events-none select-none flex flex-col items-center gap-1.5 transition-opacity duration-200 ${
          loaded ? "opacity-0" : "opacity-100"
        }`}
      >
        <span className="text-[17px] font-bold tracking-wide text-white/82">{name}</span>
        {!exhausted && (
          <span className="text-[10.5px] tracking-wider text-white/48 animate-pulse">
            预览加载中…
          </span>
        )}
      </div>

      {resolvedSrc && (
        <img
          key={resolvedSrc}
          src={resolvedSrc}
          alt={name}
          loading="eager"
          decoding="async"
          fetchPriority="high"
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            if (resolvedSrc === cachedLocalUrl && waves[0]?.[0]) {
              resolvedRef.current = waves[0][0];
              setResolvedSrc(waves[0][0]);
            } else {
              setExhausted(true);
            }
          }}
          className={`absolute inset-0 w-full h-full object-cover transition-all duration-200 ease-out ${
            loaded ? "opacity-100 scale-100" : "opacity-0 scale-[1.015]"
          }`}
        />
      )}
    </div>
  );
}
