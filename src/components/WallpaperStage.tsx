import { memo, useEffect, useRef } from "react";
import { acquireMediaBlobUrl, releaseMediaBlobUrl } from "../lib/mediaCache";
import { shouldMeasureGlassRegions } from "../lib/petPackSync";
import { WebGLWallpaperRenderer, type GlassRect } from "../lib/webglWallpaper";

interface WallpaperStageProps {
  imageUrl: string | null;
  videoUrl: string | null;
  objectPosition: string;
  pureMode: boolean;
  showcaseMode?: boolean;
  playVideo: boolean;
  windowVisible?: boolean;
  theme: "obsidian" | "daylight";
  glassBlurPx: number;
  expectingMedia?: boolean;
  onFirstFrameReady?: () => void;
}

interface VideoFrameMeta {
  presentedFrames?: number;
}

interface ActiveVideoSlot {
  vid: HTMLVideoElement;
  src: string;
}

function parseObjectPosition(pos: string): [number, number] {
  const tokens = (pos || "50% 50%").trim().toLowerCase().split(/\s+/);
  const parseAxis = (tok: string | undefined, fallback: number): number => {
    if (!tok) return fallback;
    if (tok === "left" || tok === "top") return 0;
    if (tok === "center") return 0.5;
    if (tok === "right" || tok === "bottom") return 1;
    if (tok.endsWith("%")) {
      const n = Number.parseFloat(tok);
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n / 100)) : fallback;
    }
    return fallback;
  };
  return [parseAxis(tokens[0], 0.5), parseAxis(tokens[1], 0.5)];
}

function disposeVideoSlot(slot: ActiveVideoSlot | null): void {
  if (!slot) return;
  try {
    slot.vid.pause();
    slot.vid.removeAttribute("src");
    slot.vid.load();
  } catch {
    // ignore teardown errors
  }
  releaseMediaBlobUrl(slot.src);
}

function drawCover2D(
  ctx: CanvasRenderingContext2D,
  src: HTMLImageElement | HTMLVideoElement,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  posX: number,
  posY: number,
): void {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return;
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  ctx.drawImage(src, (dstW - drawW) * posX, (dstH - drawH) * posY, drawW, drawH);
}

function drawPureBackdrop2D(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: "obsidian" | "daylight",
): void {
  const base = ctx.createLinearGradient(0, 0, w * 0.65, h);
  if (theme === "daylight") {
    base.addColorStop(0, "#f8f8fa");
    base.addColorStop(0.52, "#f1f2f5");
    base.addColorStop(1, "#eceef2");
  } else {
    base.addColorStop(0, "#121418");
    base.addColorStop(0.52, "#0d0e11");
    base.addColorStop(1, "#090a0c");
  }
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
}

function drawDirectionalVeil2D(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: "obsidian" | "daylight",
): void {
  const grad = ctx.createLinearGradient(0, 0, w * 0.72, h * 0.1);
  if (theme === "daylight") {
    grad.addColorStop(0, "rgba(246, 246, 249, 0.24)");
    grad.addColorStop(0.55, "rgba(246, 246, 249, 0.08)");
    grad.addColorStop(1, "rgba(246, 246, 249, 0)");
  } else {
    grad.addColorStop(0, "rgba(8, 9, 12, 0.24)");
    grad.addColorStop(0.55, "rgba(8, 9, 12, 0.08)");
    grad.addColorStop(1, "rgba(8, 9, 12, 0)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

/**
 * Single-Canvas WebGL2 Dual Kawase Blur + SDF Glass Wallpaper Engine (Double-Buffered v4).
 *
 * Guarantees:
 * 1. Primary WebGL2 GPU path (`preserveDrawingBuffer: true`, `texSubImage2D` in-place uploads,
 *    fixed viewport backing resolution) — zero 354MB/s VRAM churn and zero tab-switch white flashes.
 * 2. True double-buffered video swap: keeps the current 2K wallpaper animating smoothly while
 *    the next wallpaper loads & decodes frame 0 in the background, then swaps atomically with
 *    zero freeze frames and zero static-poster flashes.
 * 3. Same-frame `[data-glass-region]` measurement syncs SDF panel blur masks immediately on tab switch.
 */
export const WallpaperStage = memo(function WallpaperStage({
  imageUrl,
  videoUrl,
  objectPosition,
  pureMode,
  showcaseMode = false,
  playVideo,
  windowVisible = true,
  theme,
  glassBlurPx,
  expectingMedia = false,
  onFirstFrameReady,
}: WallpaperStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRendererRef = useRef<WebGLWallpaperRenderer | null>(null);
  const glInitTriedRef = useRef(false);
  const blurCanvas2DRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const activeSlotRef = useRef<ActiveVideoSlot | null>(null);
  const hasPaintedVideoRef = useRef(false);
  const firstFrameFiredRef = useRef(false);
  const dirtyRef = useRef(true);
  const regionsRef = useRef<GlassRect[]>([]);
  const singleRafRef = useRef<number | null>(null);

  const propsRef = useRef({
    objectPosition,
    pureMode,
    showcaseMode,
    playVideo,
    theme,
    glassBlurPx,
    expectingMedia,
    onFirstFrameReady,
  });
  propsRef.current = {
    objectPosition,
    pureMode,
    showcaseMode,
    playVideo,
    theme,
    glassBlurPx,
    expectingMedia,
    onFirstFrameReady,
  };

  const notifyFirstFrame = (hasVisualMedia: boolean) => {
    if (firstFrameFiredRef.current) return;
    const p = propsRef.current;
    if (hasVisualMedia || p.pureMode || !p.expectingMedia) {
      firstFrameFiredRef.current = true;
      p.onFirstFrameReady?.();
    }
  };

  // Lifecycle & context-loss recovery for the WebGL2 renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    glInitTriedRef.current = true;
    glRendererRef.current = WebGLWallpaperRenderer.tryCreate(canvas);
    canvas.dataset.renderer = glRendererRef.current ? "webgl2-kawase" : "canvas2d-fallback";

    const onLost = (e: Event) => {
      e.preventDefault();
      glRendererRef.current?.dispose();
      glRendererRef.current = null;
    };
    const onRestored = () => {
      glRendererRef.current = WebGLWallpaperRenderer.tryCreate(canvas);
      canvas.dataset.renderer = glRendererRef.current ? "webgl2-kawase" : "canvas2d-fallback";
      dirtyRef.current = true;
      renderNowRef.current();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      glRendererRef.current?.dispose();
      glRendererRef.current = null;
      glInitTriedRef.current = false;
      disposeVideoSlot(activeSlotRef.current);
      activeSlotRef.current = null;
    };
  }, []);

  const renderNowRef = useRef<() => boolean>(() => false);

  renderNowRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    if (cssW <= 0 || cssH <= 0) return false;

    const p = propsRef.current;
    const vid = activeSlotRef.current?.vid ?? null;
    const img = imgRef.current;

    const videoValid =
      !p.pureMode &&
      Boolean(vid) &&
      !vid!.seeking &&
      vid!.readyState >= 2 &&
      vid!.videoWidth > 0 &&
      vid!.videoHeight > 0;

    // Loop-seek guard: hold last decoded video frame cleanly instead of flashing static poster
    if (!p.pureMode && vid && hasPaintedVideoRef.current && !videoValid) {
      return false;
    }

    const imgValid =
      !p.pureMode &&
      Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);

    const src: HTMLVideoElement | HTMLImageElement | null = videoValid
      ? vid!
      : imgValid
        ? img!
        : null;
    const srcW = videoValid ? vid!.videoWidth : imgValid ? img!.naturalWidth : 0;
    const srcH = videoValid ? vid!.videoHeight : imgValid ? img!.naturalHeight : 0;
    const [posX, posY] = parseObjectPosition(p.objectPosition);

    if (!glInitTriedRef.current) {
      glInitTriedRef.current = true;
      glRendererRef.current = WebGLWallpaperRenderer.tryCreate(canvas);
      canvas.dataset.renderer = glRendererRef.current ? "webgl2-kawase" : "canvas2d-fallback";
    }
    const glr = glRendererRef.current;
    if (glr) {
      const ok = glr.render({
        source: src,
        srcW,
        srcH,
        cssW,
        cssH,
        posX,
        posY,
        pureMode: p.pureMode || !src,
        showcaseMode: p.showcaseMode,
        theme: p.theme,
        glassBlurPx: p.glassBlurPx,
        regions: regionsRef.current,
      });
      if (ok && videoValid) {
        hasPaintedVideoRef.current = true;
      }
      if (ok) {
        notifyFirstFrame(src !== null);
      }
      return ok;
    }

    // Fallback Path: Canvas 2D (only if WebGL2 unavailable)
    const targetScale = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(cssW * targetScale);
    const targetH = Math.round(cssH * targetScale);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return false;
    ctx.setTransform(targetScale, 0, 0, targetScale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    if (p.pureMode || !src) {
      drawPureBackdrop2D(ctx, cssW, cssH, p.theme);
      notifyFirstFrame(false);
      return true;
    }
    drawCover2D(ctx, src, srcW, srcH, cssW, cssH, posX, posY);
    if (videoValid) hasPaintedVideoRef.current = true;
    notifyFirstFrame(true);
    if (p.showcaseMode) return true;
    drawDirectionalVeil2D(ctx, cssW, cssH, p.theme);

    const regions = regionsRef.current;
    const blurPx = Math.max(0, Math.min(24, Number.isFinite(p.glassBlurPx) ? p.glassBlurPx : 9));
    if (regions.length === 0 || blurPx <= 0.25) return true;

    let blurCanvas = blurCanvas2DRef.current;
    if (!blurCanvas) {
      blurCanvas = document.createElement("canvas");
      blurCanvas2DRef.current = blurCanvas;
    }
    const bw = Math.max(240, Math.round(cssW / 3));
    const bh = Math.max(135, Math.round(cssH / 3));
    if (blurCanvas.width !== bw || blurCanvas.height !== bh) {
      blurCanvas.width = bw;
      blurCanvas.height = bh;
    }
    const bctx = blurCanvas.getContext("2d", { alpha: false });
    if (!bctx) return true;
    bctx.save();
    bctx.filter = "none";
    bctx.drawImage(canvas, 0, 0, targetW, targetH, 0, 0, bw, bh);
    bctx.filter = `blur(${(blurPx / 3).toFixed(2)}px) saturate(1.08)`;
    bctx.drawImage(canvas, 0, 0, targetW, targetH, 0, 0, bw, bh);
    bctx.restore();

    const sxK = bw / cssW;
    const syK = bh / cssH;
    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(reg.x, reg.y, reg.w, reg.h, reg.r);
      ctx.clip();
      ctx.drawImage(
        blurCanvas,
        reg.x * sxK,
        reg.y * syK,
        reg.w * sxK,
        reg.h * syK,
        reg.x,
        reg.y,
        reg.w,
        reg.h,
      );
      ctx.restore();
    }
    return true;
  };

  const requestPaint = () => {
    dirtyRef.current = true;
    if (singleRafRef.current !== null) return;
    singleRafRef.current = window.requestAnimationFrame(() => {
      singleRafRef.current = null;
      if (dirtyRef.current && renderNowRef.current()) {
        dirtyRef.current = false;
      }
    });
  };

  const measureNowRef = useRef<() => void>(() => {});

  // Same-frame `[data-glass-region]` measurement -> zero 1-frame mask lag when switching sidebar tabs!
  useEffect(() => {
    let measureRaf: number | null = null;
    const radiusCache = new WeakMap<HTMLElement, number>();

    const measureRegions = (forcePaint = false, allowWhileHidden = false) => {
      measureRaf = null;
      if (
        !shouldMeasureGlassRegions({
          docHidden: document.hidden,
          allowWhileHidden,
          viewportW: window.innerWidth,
          viewportH: window.innerHeight,
        })
      ) {
        return;
      }
      const nodes = document.querySelectorAll<HTMLElement>("[data-glass-region]");
      const next: GlassRect[] = [];
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        let rawR = radiusCache.get(el);
        if (rawR === undefined) {
          const style = window.getComputedStyle(el);
          if (style.visibility === "hidden") continue;
          rawR = Number.parseFloat(style.borderTopLeftRadius) || 0;
          radiusCache.set(el, rawR);
        }
        const r = Math.min(rawR, rect.width / 2, rect.height / 2);
        next.push({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          r: Math.round(r),
        });
      }
      const prev = regionsRef.current;
      let changed = prev.length !== next.length;
      if (!changed) {
        for (let i = 0; i < next.length; i++) {
          if (
            prev[i].x !== next[i].x ||
            prev[i].y !== next[i].y ||
            prev[i].w !== next[i].w ||
            prev[i].h !== next[i].h ||
            prev[i].r !== next[i].r
          ) {
            changed = true;
            break;
          }
        }
      }
      if (!changed && !forcePaint) return;
      regionsRef.current = next;
      if (renderNowRef.current()) {
        dirtyRef.current = false;
      } else {
        dirtyRef.current = true;
      }
    };

    measureNowRef.current = () => measureRegions(true, true);

    const queueMeasure = () => {
      if (document.hidden || measureRaf !== null) return;
      measureRaf = window.requestAnimationFrame(() => measureRegions(false));
    };

    const ro = new ResizeObserver(queueMeasure);
    ro.observe(document.body);
    const rootEl = document.getElementById("root") ?? document.body;
    const mo = new MutationObserver((records) => {
      if (document.hidden) return;
      // Ignore high-frequency leaf style/class updates (e.g. timer ticks, hover states) that
      // cannot change any glass region geometry.
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.type === "childList") {
          queueMeasure();
          return;
        }
        if (rec.type === "attributes" && rec.target instanceof HTMLElement) {
          if (
            rec.attributeName === "data-glass-region" ||
            rec.target.hasAttribute("data-glass-region") ||
            rec.target.classList.contains("tab-pane") ||
            rec.target.querySelector("[data-glass-region]") !== null
          ) {
            queueMeasure();
            return;
          }
        }
      }
    });
    mo.observe(rootEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "data-glass-region", "style"],
    });

    const onVisRestore = () => {
      if (!document.hidden) {
        measureRegions(true);
      }
    };

    window.addEventListener("resize", queueMeasure);
    document.addEventListener("visibilitychange", onVisRestore);
    measureRegions(false);

    return () => {
      if (measureRaf !== null) window.cancelAnimationFrame(measureRaf);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", queueMeasure);
      document.removeEventListener("visibilitychange", onVisRestore);
    };
  }, []);

  // Re-render immediately whenever visual settings change
  useEffect(() => {
    requestPaint();
  }, [objectPosition, pureMode, showcaseMode, theme, glassBlurPx]);

  // Pre-measure & pre-paint into the preserved WebGL2 framebuffer as soon as Rust signals
  // `vetrobox://main-visible: true` (even a frame before Win32 maps HWND / clears `document.hidden`),
  // covering BOTH animated video and static/pure-mode wallpapers!
  useEffect(() => {
    if (windowVisible) {
      measureNowRef.current();
    }
  }, [windowVisible]);

  // Preload static wallpaper image (decoded off-main-thread before paint; never flashes over live video!)
  useEffect(() => {
    if (!imageUrl || pureMode) {
      imgRef.current = null;
      requestPaint();
      return;
    }
    let alive = true;
    const img = new Image();
    img.decoding = "async";
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!alive) return;
      imgRef.current = img;
      if (!hasPaintedVideoRef.current || !propsRef.current.playVideo) {
        requestPaint();
      }
    };
    img.onerror = () => {
      if (!alive) return;
      imgRef.current = null;
      if (!hasPaintedVideoRef.current) requestPaint();
    };
    img.src = imageUrl;
    return () => {
      alive = false;
    };
  }, [imageUrl, pureMode]);

  // Double-Buffered RAM-Blob Video Loader:
  // Keeps current video animating smoothly until the incoming video has decoded frame 0, then swaps atomically!
  useEffect(() => {
    if (!videoUrl || pureMode) {
      disposeVideoSlot(activeSlotRef.current);
      activeSlotRef.current = null;
      hasPaintedVideoRef.current = false;
      requestPaint();
      return;
    }

    if (activeSlotRef.current?.src === videoUrl) {
      return;
    }

    let alive = true;
    let promoted = false;
    let acquired = false;
    const acquiredSrc = videoUrl;
    const standbyVid = document.createElement("video");
    standbyVid.muted = true;
    standbyVid.defaultMuted = true;
    standbyVid.loop = true;
    standbyVid.playsInline = true;
    standbyVid.preload = "auto";
    standbyVid.crossOrigin = "anonymous";

    const tryPromote = () => {
      if (!alive || promoted) return;
      if (standbyVid.readyState < 2 || standbyVid.videoWidth <= 0 || standbyVid.seeking) return;
      promoted = true;
      standbyVid.removeEventListener("loadeddata", tryPromote);
      standbyVid.removeEventListener("canplay", tryPromote);
      standbyVid.removeEventListener("playing", tryPromote);

      const prevSlot = activeSlotRef.current;
      activeSlotRef.current = { vid: standbyVid, src: acquiredSrc };
      dirtyRef.current = true;
      if (renderNowRef.current()) {
        dirtyRef.current = false;
      }
      if (prevSlot && prevSlot.vid !== standbyVid) {
        disposeVideoSlot(prevSlot);
      }
    };

    standbyVid.addEventListener("loadeddata", tryPromote);
    standbyVid.addEventListener("canplay", tryPromote);
    standbyVid.addEventListener("playing", tryPromote);

    acquireMediaBlobUrl(acquiredSrc)
      .then((blobUrl) => {
        if (!alive) {
          releaseMediaBlobUrl(acquiredSrc);
          return;
        }
        acquired = true;
        standbyVid.src = blobUrl;
        standbyVid.load();
        if (propsRef.current.playVideo && !document.hidden) {
          standbyVid.play().catch(() => {});
        }
      })
      .catch(() => {
        if (!alive) return;
        standbyVid.src = acquiredSrc;
        standbyVid.load();
        if (propsRef.current.playVideo && !document.hidden) {
          standbyVid.play().catch(() => {});
        }
      });

    return () => {
      alive = false;
      standbyVid.removeEventListener("loadeddata", tryPromote);
      standbyVid.removeEventListener("canplay", tryPromote);
      standbyVid.removeEventListener("playing", tryPromote);
      if (!promoted) {
        // Cancelled before promotion -> dispose standby cleanly without disturbing active video!
        try {
          standbyVid.pause();
          standbyVid.removeAttribute("src");
          standbyVid.load();
        } catch {
          // ignore
        }
        if (acquired) {
          acquired = false;
          releaseMediaBlobUrl(acquiredSrc);
        }
      }
    };
  }, [videoUrl, pureMode]);

  // Exact source-cadence frame pump: rvfc presentedFrames + totalVideoFrames + rAF watchdog
  useEffect(() => {
    if (!playVideo || pureMode || !videoUrl) {
      const curVid = activeSlotRef.current?.vid;
      if (curVid && !curVid.paused) {
        curVid.pause();
      }
      requestPaint();
      return;
    }

    // Immediate synchronous re-measure & repaint when main window resumes visibility from pet
    measureNowRef.current();

    let alive = true;
    let loopRaf: number | null = null;
    let playInFlight = false;
    let lastPlayAttemptAt = 0;

    let hookedVid: HTMLVideoElement | null = null;
    let rvfcId: number | null = null;
    let latestPresented = -1;
    let paintedPresented = -1;
    let lastRvfcAt = 0;
    let lastTotalFrames = -1;
    let lastPaintedAt = 0;

    const armRvfc = (vid: HTMLVideoElement) => {
      if (typeof vid.requestVideoFrameCallback !== "function") return;
      if (rvfcId !== null && hookedVid === vid) return;
      hookedVid = vid;
      const onFrame = (_now: number, meta?: VideoFrameMeta) => {
        rvfcId = null;
        if (!alive || activeSlotRef.current?.vid !== vid) return;
        lastRvfcAt = performance.now();
        latestPresented =
          typeof meta?.presentedFrames === "number"
            ? meta.presentedFrames
            : latestPresented + 1;
        rvfcId = vid.requestVideoFrameCallback(onFrame);
      };
      rvfcId = vid.requestVideoFrameCallback(onFrame);
    };

    const kickPlay = (vid: HTMLVideoElement, now: number) => {
      if (!vid.src || document.hidden) return;
      if (vid.ended) {
        try {
          vid.currentTime = 0;
        } catch {
          // ignore before metadata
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
    };

    const tick = (now: number) => {
      if (!alive) return;
      loopRaf = window.requestAnimationFrame(tick);
      if (document.hidden) return;

      const vid = activeSlotRef.current?.vid ?? null;
      if (vid && vid.src) {
        if (hookedVid !== vid) {
          if (
            hookedVid &&
            rvfcId !== null &&
            typeof hookedVid.cancelVideoFrameCallback === "function"
          ) {
            hookedVid.cancelVideoFrameCallback(rvfcId);
          }
          hookedVid = null;
          rvfcId = null;
          latestPresented = -1;
          paintedPresented = -1;
          lastRvfcAt = 0;
          lastTotalFrames = -1;
        }
        armRvfc(vid);
        kickPlay(vid, now);

        if (vid.readyState >= 2 && vid.videoWidth > 0 && !vid.seeking) {
          let hasNewFrame = false;
          if (latestPresented !== paintedPresented && latestPresented >= 0) {
            paintedPresented = latestPresented;
            hasNewFrame = true;
          } else if (now - lastRvfcAt > 120) {
            const total =
              typeof vid.getVideoPlaybackQuality === "function"
                ? vid.getVideoPlaybackQuality().totalVideoFrames
                : -1;
            if (total > 0 && total !== lastTotalFrames) {
              lastTotalFrames = total;
              hasNewFrame = true;
            } else if (!vid.paused && now - lastPaintedAt >= 40) {
              hasNewFrame = true;
            }
          }

          if (dirtyRef.current || hasNewFrame) {
            if (renderNowRef.current()) {
              dirtyRef.current = false;
              lastPaintedAt = now;
            }
          }
          return;
        }
      }

      if (dirtyRef.current && renderNowRef.current()) {
        dirtyRef.current = false;
        lastPaintedAt = now;
      }
    };

    const onVisChange = () => {
      if (!alive) return;
      const vid = activeSlotRef.current?.vid;
      if (document.hidden) {
        if (vid && !vid.paused) vid.pause();
      } else {
        dirtyRef.current = true;
        if (vid) {
          armRvfc(vid);
          kickPlay(vid, performance.now());
        }
      }
    };

    document.addEventListener("visibilitychange", onVisChange);
    loopRaf = window.requestAnimationFrame(tick);

    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisChange);
      if (loopRaf !== null) window.cancelAnimationFrame(loopRaf);
      if (
        hookedVid &&
        rvfcId !== null &&
        typeof hookedVid.cancelVideoFrameCallback === "function"
      ) {
        hookedVid.cancelVideoFrameCallback(rvfcId);
      }
    };
  }, [playVideo, pureMode, videoUrl]);

  useEffect(() => {
    return () => {
      if (singleRafRef.current !== null) window.cancelAnimationFrame(singleRafRef.current);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 z-0 w-full h-full block pointer-events-none select-none"
    />
  );
});
