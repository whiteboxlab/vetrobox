import { memo, useEffect, useRef } from "react";
import {
  acquireMediaBlobUrl,
  invalidateMediaBlobUrl,
  releaseMediaBlobUrl,
} from "../lib/mediaCache";
import { PrismCompanionOrb } from "./PrismOrb";

interface PetMediaProps {
  videoUrl?: string;
  imageUrl?: string;
  alt: string;
  active: boolean;
  width: number;
  height: number;
  orbSize?: number;
  canvasRefOut?: React.MutableRefObject<HTMLCanvasElement | null>;
  className?: string;
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  src: HTMLImageElement | HTMLVideoElement,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): void {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return;
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (dstW - drawW) * 0.5;
  const dy = (dstH - drawH) * 0.5;
  ctx.clearRect(0, 0, dstW, dstH);
  ctx.drawImage(src, dx, dy, drawW, drawH);
}

/**
 * Zero-flicker transparent pet media renderer.
 *
 * Renders VP9-with-alpha `.webm` clips from a RAM Blob URL via an offscreen `<video>` into a
 * regular 2D `<canvas>` using a unified rAF pull-loop with auto-play self-healing and loop-seek
 * frame hold — eliminating Windows WebView2 square bounding-box flicker, loop scale jumps, and
 * detached-video `rvfc` stalls.
 */
export const PetMedia = memo(function PetMedia({
  videoUrl,
  imageUrl,
  alt,
  active,
  width,
  height,
  orbSize = 98,
  canvasRefOut,
  className = "",
}: PetMediaProps) {
  const localCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const posterRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasVideoFrameRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const dirtyRef = useRef(true);

  const setCanvasNode = (node: HTMLCanvasElement | null) => {
    localCanvasRef.current = node;
    if (canvasRefOut) canvasRefOut.current = node;
  };

  const paintNowRef = useRef<() => void>(() => {});
  paintNowRef.current = () => {
    const canvas = localCanvasRef.current;
    if (!canvas) return;
    const vid = videoRef.current;
    const validVideo =
      Boolean(vid) &&
      !vid!.seeking &&
      vid!.readyState >= 2 &&
      vid!.videoWidth > 0 &&
      vid!.videoHeight > 0;
    if (!validVideo) {
      // Hold last decoded video frame steady across loop seeks to avoid poster scale jumps
      if (hasVideoFrameRef.current) return;
      if (!posterRef.current || !posterRef.current.complete) return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.round(width * dpr);
    const th = Math.round(height * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: Boolean(canvasRefOut) });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (validVideo) {
      hasVideoFrameRef.current = true;
      drawContain(ctx, vid!, vid!.videoWidth, vid!.videoHeight, width, height);
    } else if (posterRef.current && posterRef.current.complete) {
      drawContain(
        ctx,
        posterRef.current,
        posterRef.current.naturalWidth,
        posterRef.current.naturalHeight,
        width,
        height,
      );
    }
  };

  // Preload static poster for instant first-paint before frame 0 decodes
  useEffect(() => {
    if (!videoUrl || !imageUrl) {
      posterRef.current = null;
      return;
    }
    let alive = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (!alive) return;
      posterRef.current = img;
      if (!hasVideoFrameRef.current) {
        paintNowRef.current();
      }
    };
    img.src = imageUrl;
    return () => {
      alive = false;
    };
  }, [videoUrl, imageUrl, width, height, canvasRefOut]);

  // Offscreen RAM-Blob VP9-alpha video loader with refcount safety & decode-error self-healing
  useEffect(() => {
    if (!videoUrl) {
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
        videoRef.current = null;
      }
      hasVideoFrameRef.current = false;
      lastVideoTimeRef.current = -1;
      return;
    }
    let alive = true;
    let acquired = false;
    let retriedDirect = false;
    const acquiredSrc = videoUrl;
    const vid = document.createElement("video");
    vid.muted = true;
    vid.defaultMuted = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.crossOrigin = "anonymous";
    videoRef.current = vid;
    hasVideoFrameRef.current = false;
    lastVideoTimeRef.current = -1;
    dirtyRef.current = true;

    const markReady = () => {
      if (!alive || videoRef.current !== vid) return;
      dirtyRef.current = true;
      paintNowRef.current();
    };
    const handleVideoError = () => {
      if (!alive || videoRef.current !== vid) return;
      if (!retriedDirect) {
        retriedDirect = true;
        if (acquired) {
          acquired = false;
          releaseMediaBlobUrl(acquiredSrc);
        }
        invalidateMediaBlobUrl(acquiredSrc);
        vid.src = acquiredSrc;
        vid.load();
        return;
      }
      // If video fails even after direct retry, fall back cleanly to static chibi poster on canvas
      hasVideoFrameRef.current = false;
      dirtyRef.current = true;
      paintNowRef.current();
    };
    vid.addEventListener("loadeddata", markReady);
    vid.addEventListener("canplay", markReady);
    vid.addEventListener("error", handleVideoError);

    acquireMediaBlobUrl(acquiredSrc)
      .then((blobUrl) => {
        if (!alive || videoRef.current !== vid) {
          releaseMediaBlobUrl(acquiredSrc);
          return;
        }
        acquired = true;
        vid.src = blobUrl;
        vid.load();
      })
      .catch(() => {
        if (!alive || videoRef.current !== vid) return;
        retriedDirect = true;
        vid.src = acquiredSrc;
        vid.load();
      });

    return () => {
      alive = false;
      vid.removeEventListener("loadeddata", markReady);
      vid.removeEventListener("canplay", markReady);
      vid.removeEventListener("error", handleVideoError);
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
      if (videoRef.current === vid) videoRef.current = null;
      hasVideoFrameRef.current = false;
      lastVideoTimeRef.current = -1;
      if (acquired) {
        acquired = false;
        releaseMediaBlobUrl(acquiredSrc);
      }
    };
  }, [videoUrl, width, height, canvasRefOut]);

  // Unified rAF pull-loop + self-healing playback when visible/active
  useEffect(() => {
    if (!videoUrl) return;
    if (!active) {
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
      return;
    }

    // Repaint immediately upon becoming visible so the very first frame reflects current mood/pack
    dirtyRef.current = true;
    paintNowRef.current();

    let alive = true;
    let loopRaf: number | null = null;
    let playInFlight = false;
    let lastPlayAttemptAt = 0;
    let lastPaintedAt = 0;

    const tick = (now: number) => {
      if (!alive) return;
      loopRaf = window.requestAnimationFrame(tick);
      if (document.hidden) return;

      const vid = videoRef.current;
      if (vid && vid.src) {
        if (vid.ended) {
          try {
            vid.currentTime = 0;
          } catch {
            // ignore seek error
          }
        }
        if (vid.paused && !playInFlight && now - lastPlayAttemptAt > 250) {
          playInFlight = true;
          lastPlayAttemptAt = now;
          const p = vid.play();
          if (p && typeof p.then === "function") {
            p.catch(() => {}).finally(() => {
              playInFlight = false;
            });
          } else {
            playInFlight = false;
          }
        }
        if (!vid.seeking && vid.readyState >= 2 && vid.videoWidth > 0) {
          const ct = vid.currentTime;
          const frameTick = now - lastPaintedAt >= 38 && Math.abs(ct - lastVideoTimeRef.current) > 0.005;
          if (dirtyRef.current || frameTick) {
            lastVideoTimeRef.current = ct;
            dirtyRef.current = false;
            lastPaintedAt = now;
            paintNowRef.current();
          }
        }
      }
    };

    loopRaf = window.requestAnimationFrame(tick);
    return () => {
      alive = false;
      if (loopRaf !== null) window.cancelAnimationFrame(loopRaf);
    };
  }, [active, videoUrl, width, height, canvasRefOut]);

  if (videoUrl) {
    return (
      <canvas
        ref={setCanvasNode}
        aria-label={alt}
        style={{ width, height }}
        className={`block pointer-events-none select-none ${className}`}
      />
    );
  }

  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={alt}
        crossOrigin="anonymous"
        draggable={false}
        style={{ width, height }}
        className={`object-contain pointer-events-none select-none ${className}`}
      />
    );
  }

  return (
    <div className={`pointer-events-none select-none flex items-center justify-center ${className}`}>
      <PrismCompanionOrb size={orbSize} />
    </div>
  );
});
