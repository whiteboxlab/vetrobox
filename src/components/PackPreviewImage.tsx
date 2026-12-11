import { useEffect, useMemo, useRef, useState } from "react";
import { buildPreviewRaceWaves } from "../lib/packPreviewUrl";
import { PrismMark } from "./PrismOrb";

export interface PackPreviewImageProps {
  packId: string;
  name: string;
  previewUrl?: string | null;
  /** Instant local disk-cached URL (e.g. `http://vetropack.localhost/_preview_cache/dafeiyu.webp`). */
  cachedLocalUrl?: string | null;
  /** Optional size badge rendered in the top-right corner with theme-aware contrast before/after load. */
  sizeMb?: number;
  /** Visual audit hook (non-Tauri preview only): freeze in loading state for screenshot verification. */
  forceLoadingState?: boolean;
  className?: string;
  /** Max time to wait on a race wave before advancing to backup mirrors. */
  waveTimeoutMs?: number;
}

export function PackPreviewImage({
  name,
  previewUrl,
  cachedLocalUrl,
  sizeMb,
  forceLoadingState = false,
  className = "",
  waveTimeoutMs = 4200,
}: PackPreviewImageProps) {
  const waves = useMemo(() => buildPreviewRaceWaves(previewUrl), [previewUrl]);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() =>
    forceLoadingState ? null : cachedLocalUrl ?? null,
  );
  const [loaded, setLoaded] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const resolvedRef = useRef<string | null>(resolvedSrc);
  resolvedRef.current = resolvedSrc;

  // If Rust cold-start prefetch finishes and emits `preview-cached` while remote race is still in
  // flight, immediately adopt the zero-latency local disk asset. If remote already won, never flicker.
  useEffect(() => {
    if (forceLoadingState || !cachedLocalUrl || resolvedRef.current) return;
    resolvedRef.current = cachedLocalUrl;
    setResolvedSrc(cachedLocalUrl);
    setExhausted(false);
  }, [cachedLocalUrl, forceLoadingState]);

  // Parallel wave race whenever no local cached URL has resolved yet
  useEffect(() => {
    if (forceLoadingState) {
      resolvedRef.current = null;
      setResolvedSrc(null);
      setLoaded(false);
      setExhausted(false);
      return;
    }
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
  }, [previewUrl, cachedLocalUrl, waves, waveTimeoutMs, forceLoadingState]);

  return (
    <div
      className={`relative w-full h-full overflow-hidden flex items-center justify-center border-b border-[var(--hairline)] ${className}`}
      style={{ background: "var(--preview-skeleton-bg)" }}
    >
      {/* Subtle optical sweep while loading */}
      {!loaded && !exhausted && (
        <div
          aria-hidden="true"
          className="pack-preview-shimmer pointer-events-none absolute inset-0"
        />
      )}

      {/* Restrained neutral optical prism watermark (never repeats card title or muddy colors) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none select-none flex flex-col items-center gap-1.5 transition-opacity duration-200 ${
          loaded ? "opacity-0" : "opacity-100"
        }`}
      >
        <div
          className={`w-9 h-9 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-center text-[var(--text-primary)] ${
            exhausted ? "opacity-55" : "opacity-45"
          }`}
        >
          <PrismMark size={17} />
        </div>
        {exhausted && (
          <span className="text-[11px] font-medium text-[var(--text-muted)] opacity-80">
            暂无法预览
          </span>
        )}
      </div>

      {resolvedSrc && !forceLoadingState && (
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
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ease-out ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}

      {typeof sizeMb === "number" && sizeMb > 0 && (
        <div className="absolute top-2 right-2 z-10 pointer-events-none">
          <span
            className={`px-2 py-0.5 rounded-md text-[11px] font-mono tabular border transition-colors duration-200 ${
              loaded
                ? "bg-[#0e1015]/78 text-white border-white/16 backdrop-blur-sm"
                : "bg-[var(--glass-sub-bg)] text-[var(--text-muted)] border-[var(--hairline)]"
            }`}
          >
            {sizeMb.toFixed(1)} MB
          </span>
        </div>
      )}
    </div>
  );
}
