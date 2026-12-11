import { useEffect, useMemo, useState } from "react";
import { buildPreviewCandidateUrls } from "../lib/packPreviewUrl";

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
  className?: string;
  /** Advance to the next CDN mirror if the current one stalls without firing onError. */
  stallTimeoutMs?: number;
}

export function PackPreviewImage({
  packId,
  name,
  previewUrl,
  className = "",
  stallTimeoutMs = 4500,
}: PackPreviewImageProps) {
  const candidates = useMemo(() => buildPreviewCandidateUrls(previewUrl), [previewUrl]);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setCandidateIndex(0);
    setLoaded(false);
  }, [previewUrl]);

  const currentSrc = candidates[candidateIndex] ?? null;
  const hasMoreMirrors = candidateIndex + 1 < candidates.length;

  useEffect(() => {
    if (!currentSrc || loaded || !hasMoreMirrors || stallTimeoutMs <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      setCandidateIndex((prev) => (prev + 1 < candidates.length ? prev + 1 : prev));
    }, stallTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [currentSrc, loaded, hasMoreMirrors, stallTimeoutMs, candidates.length]);

  const fallbackBg =
    FALLBACK_GRADIENTS[packId] ??
    "linear-gradient(135deg, rgba(30,36,48,0.92), rgba(14,16,22,0.96))";

  return (
    <div
      className={`relative w-full h-full overflow-hidden flex items-center justify-center ${className}`}
      style={{ background: fallbackBg }}
    >
      {/* Ambient placeholder title while loading or if completely offline */}
      <div
        className={`pointer-events-none select-none flex flex-col items-center gap-1.5 transition-opacity duration-200 ${
          loaded ? "opacity-0" : "opacity-100"
        }`}
      >
        <span className="text-[17px] font-bold tracking-wide text-white/82">{name}</span>
        {currentSrc && (
          <span className="text-[10.5px] tracking-wider text-white/48 animate-pulse">
            预览加载中…
          </span>
        )}
      </div>

      {currentSrc && (
        <img
          key={currentSrc}
          src={currentSrc}
          alt={name}
          loading="eager"
          decoding="async"
          fetchPriority="high"
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            setCandidateIndex((prev) => prev + 1);
          }}
          className={`absolute inset-0 w-full h-full object-cover transition-all duration-200 ease-out ${
            loaded ? "opacity-100 scale-100" : "opacity-0 scale-[1.015]"
          }`}
        />
      )}
    </div>
  );
}
