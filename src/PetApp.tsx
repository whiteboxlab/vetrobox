import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauri } from "./lib/api";
import { DEFAULT_PRISM_PACK } from "./lib/demoSeed";
import { syncLiquidGlassFilters } from "./lib/liquidGlass";
import { formatOverdueAgo, getCharacterVoice } from "./lib/petDialogue";
import type { BootstrapPayload, PetMood, PetPack, ReminderPayload } from "./lib/types";
import { PetMedia } from "./components/PetMedia";
import { PetSpeechBubble, type PetBubbleState } from "./components/PetSpeechBubble";

function isNightSleepHour(): boolean {
  const h = new Date().getHours();
  return h >= 1 && h < 6;
}

const DRAG_THRESHOLD_PX = 5;
const EXPAND_COOLDOWN_MS = 400;
const POLL_OUTSIDE_MS = 180;
const POLL_INSIDE_MS = 70;
const RESAMPLE_STILL_MS = 260;
const SOOTHE_COOLDOWN_MS = 30 * 60_000; // 30 minutes of calm after user clicks「先哄哄」

function nextBubbleId(): string {
  return `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export default function PetApp() {
  const [pack, setPack] = useState<PetPack>(DEFAULT_PRISM_PACK);
  const [bubble, setBubble] = useState<PetBubbleState | null>(null);
  const [baseMood, setBaseMood] = useState<PetMood>(() => (isNightSleepHour() ? "sleep" : "idle"));
  const [overrideMood, setOverrideMood] = useState<PetMood | null>(null);
  const [bouncing, setBouncing] = useState(false);
  // Default hidden in Tauri until proven visible so hidden window burns zero CPU/GPU
  const [petVisible, setPetVisible] = useState<boolean>(() => !isTauri());
  const [docHidden, setDocHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );

  const bubbleTimer = useRef<number | null>(null);
  const bubbleHoveredRef = useRef(false);
  const pendingHideMsRef = useRef<number | null>(null);
  const bounceTimer = useRef<number | null>(null);
  const lastPassthrough = useRef<boolean | null>(null);
  const draggingRef = useRef(false);
  const petVisibleRef = useRef(petVisible);
  petVisibleRef.current = petVisible;
  const packRef = useRef<PetPack>(DEFAULT_PRISM_PACK);
  packRef.current = pack;
  const bootRef = useRef<BootstrapPayload | null>(null);
  const dirtyRef = useRef(false);
  const lastExpandAtRef = useRef(0);
  const soothedUntilRef = useRef(0);
  const pokeTimesRef = useRef<number[]>([]);
  const pokeIndexRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastSampleRef = useRef<{
    x: number;
    y: number;
    ts: number;
    hit: boolean;
    src: string | undefined;
  } | null>(null);

  const bubbleRef = useRef<HTMLDivElement>(null);
  const mediaBoxRef = useRef<HTMLDivElement>(null);
  const petCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const clearBubbleTimer = useCallback(() => {
    if (bubbleTimer.current !== null) {
      window.clearTimeout(bubbleTimer.current);
      bubbleTimer.current = null;
    }
  }, []);

  const dismissBubble = useCallback(() => {
    clearBubbleTimer();
    pendingHideMsRef.current = null;
    setBubble(null);
    setOverrideMood(null);
    lastSampleRef.current = null;
  }, [clearBubbleTimer]);

  const armAutoDismiss = useCallback(
    (ms?: number) => {
      clearBubbleTimer();
      pendingHideMsRef.current = ms ?? null;
      if (!ms || ms <= 0) return;
      if (bubbleHoveredRef.current) return;
      bubbleTimer.current = window.setTimeout(() => {
        bubbleTimer.current = null;
        pendingHideMsRef.current = null;
        setBubble(null);
        setOverrideMood(null);
        lastSampleRef.current = null;
      }, ms);
    },
    [clearBubbleTimer],
  );

  const presentBubble = useCallback(
    (next: Omit<PetBubbleState, "id">, moodOverride?: PetMood | null) => {
      const state: PetBubbleState = { id: nextBubbleId(), ...next };
      setBubble(state);
      if (moodOverride !== undefined) {
        setOverrideMood(moodOverride);
      }
      lastSampleRef.current = null;
      armAutoDismiss(state.autoHideMs);
    },
    [armAutoDismiss],
  );

  const handleBubbleHover = useCallback(
    (hovered: boolean) => {
      bubbleHoveredRef.current = hovered;
      if (hovered) {
        clearBubbleTimer();
      } else if (pendingHideMsRef.current) {
        // Give user a smooth 2.4s grace window after moving mouse away
        armAutoDismiss(Math.min(pendingHideMsRef.current, 2400));
      }
    },
    [clearBubbleTimer, armAutoDismiss],
  );

  const triggerBounce = useCallback(() => {
    setBouncing(true);
    if (bounceTimer.current) window.clearTimeout(bounceTimer.current);
    bounceTimer.current = window.setTimeout(() => {
      bounceTimer.current = null;
      setBouncing(false);
    }, 430);
  }, []);

  const surfaceOverduePoutIfAny = useCallback(
    (boot: BootstrapPayload, activePack: PetPack, forceAnnounce = false) => {
      if (Date.now() < soothedUntilRef.current) return false;
      const overdueItems = boot.items.filter((i) => i.status === "overdue");
      if (overdueItems.length === 0) return false;
      const top = overdueItems[0];
      const voice = getCharacterVoice(activePack.id);
      const ago = formatOverdueAgo(top.due_at);
      if (forceAnnounce) {
        presentBubble(
          {
            kind: "pout",
            title: top.title,
            message: voice.overdue(ago),
            itemId: top.id,
            agent: top.source.agent,
            overdueLabel: ago,
            autoHideMs: 12000,
          },
          "pout",
        );
      }
      return true;
    },
    [presentBubble],
  );

  const syncPack = useCallback(
    async (announceOverdue = false) => {
      dirtyRef.current = false;
      try {
        const [boot, packs] = await Promise.all([api.getBootstrap(), api.listPacks()]);
        bootRef.current = boot;
        const active =
          packs.find((p) => p.id === boot.settings.active_pack_id) ??
          packs[0] ??
          DEFAULT_PRISM_PACK;
        setPack(active);
        packRef.current = active;
        const themeOverride = new URLSearchParams(window.location.search).get("theme");
        document.documentElement.dataset.theme =
          themeOverride === "daylight" || themeOverride === "obsidian"
            ? themeOverride
            : boot.settings.theme || "obsidian";
        syncLiquidGlassFilters(boot.settings.glass_intensity);

        const hasOverdue = boot.items.some((i) => i.status === "overdue");
        const calmingDown = Date.now() < soothedUntilRef.current;
        if (boot.active_focus) {
          setBaseMood("focus");
        } else if (hasOverdue && !calmingDown) {
          setBaseMood("pout");
          if (announceOverdue) {
            surfaceOverduePoutIfAny(boot, active, true);
          }
        } else if (isNightSleepHour()) {
          setBaseMood("sleep");
        } else {
          setBaseMood("idle");
        }

        // Browser preview query hooks (`?mood=remind|pout|chat`) for instant visual inspection
        if (!isTauri()) {
          const params = new URLSearchParams(window.location.search);
          const qMood = params.get("mood");
          const voice = getCharacterVoice(active.id);
          if (qMood === "remind") {
            presentBubble(
              {
                kind: "remind",
                title: "Webhook 异步队列代码复核",
                subtitle: "15 分钟后开始 · 包含 3 个检查步骤",
                message: voice.remindLead,
                itemId: boot.items[0]?.id ?? "demo-1",
                agent: "claude",
              },
              "remind",
            );
          } else if (qMood === "pout") {
            const ov = boot.items.find((i) => i.status === "overdue") ?? boot.items[0];
            presentBubble(
              {
                kind: "pout",
                title: ov?.title ?? "检查测试环境 TLS 证书自动续期",
                message: voice.overdue("5小时"),
                itemId: ov?.id ?? "demo-overdue",
                agent: ov?.source.agent ?? "deepseek",
                overdueLabel: "5小时",
              },
              "pout",
            );
          } else if (qMood === "chat") {
            presentBubble({ kind: "chat", message: voice.pokes[0] }, "idle");
          }
        }
      } catch {
        // keep previous pack on transient IPC error
      }
    },
    [presentBubble, surfaceOverduePoutIfAny],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = "obsidian";
    syncLiquidGlassFilters("subtle");
    void syncPack(false);

    const onVis = () => setDocHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);

    if (!isTauri()) {
      return () => {
        document.removeEventListener("visibilitychange", onVis);
      };
    }

    let alive = true;
    const unsubs: Array<() => void> = [];

    import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      try {
        const vis = await getCurrentWindow().isVisible();
        if (alive) {
          petVisibleRef.current = vis;
          setPetVisible(vis);
          if (vis && dirtyRef.current) void syncPack(true);
        }
      } catch {
        // stay false until vetrobox://pet-visible arrives
      }
    });

    import("@tauri-apps/api/event").then(async ({ listen }) => {
      unsubs.push(
        await listen("vetrobox://settings-changed", () => {
          if (!petVisibleRef.current) {
            dirtyRef.current = true;
            return;
          }
          void syncPack(false);
        }),
      );
      unsubs.push(
        await listen<{ actor?: string; message?: string }>("vetrobox://db-changed", (ev) => {
          if (!petVisibleRef.current) {
            dirtyRef.current = true;
            return;
          }
          void syncPack(false);
          const msg = ev.payload?.message?.trim();
          if (msg) {
            // Skipping an item triggers a quick tsundere pout!
            if (msg.includes("跳过")) {
              const titleMatch = msg.match(/「(.+?)」/);
              const voice = getCharacterVoice(packRef.current.id);
              presentBubble(
                {
                  kind: "pout",
                  message: titleMatch ? voice.skipped(titleMatch[1]) : msg,
                  autoHideMs: 6500,
                },
                "pout",
              );
            } else if (ev.payload?.actor !== "manual") {
              presentBubble({ kind: "chat", message: msg, autoHideMs: 5200 });
            }
          }
        }),
      );
      unsubs.push(
        await listen<{ message: string }>("vetrobox://pet-bubble", (ev) => {
          if (petVisibleRef.current && ev.payload?.message) {
            presentBubble({ kind: "chat", message: ev.payload.message, autoHideMs: 5600 });
          }
        }),
      );
      unsubs.push(
        await listen<ReminderPayload>("vetrobox://reminder", (ev) => {
          if (!petVisibleRef.current) {
            dirtyRef.current = true;
            return;
          }
          const payload = ev.payload;
          const voice = getCharacterVoice(packRef.current.id);
          triggerBounce();
          if (payload.is_overdue) {
            const ago = formatOverdueAgo(payload.due_or_start);
            presentBubble(
              {
                kind: "pout",
                title: payload.title,
                message: voice.overdue(ago),
                itemId: payload.item_id,
                agent: payload.agent,
                overdueLabel: ago,
                autoHideMs: 15000,
              },
              "pout",
            );
          } else {
            presentBubble(
              {
                kind: "remind",
                title: payload.title,
                subtitle: payload.subtitle,
                message: voice.remindLead,
                itemId: payload.item_id,
                agent: payload.agent,
                autoHideMs: 14000,
              },
              "remind",
            );
          }
        }),
      );
      unsubs.push(
        await listen<boolean>("vetrobox://pet-visible", (ev) => {
          const visible = Boolean(ev.payload);
          petVisibleRef.current = visible;
          setPetVisible(visible);
          if (!visible) {
            dismissBubble();
            return;
          }
          setDocHidden(false);
          lastSampleRef.current = null;
          triggerBounce();
          // Refresh & surface overdue tsundere pout gently when collapsing to desktop pet
          void syncPack(true);
        }),
      );
    });

    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      clearBubbleTimer();
      if (bounceTimer.current) window.clearTimeout(bounceTimer.current);
      dragCleanupRef.current?.();
      unsubs.forEach((f) => f());
    };
  }, [syncPack, presentBubble, dismissBubble, triggerBounce, clearBubbleTimer]);

  const setPass = useCallback((ignore: boolean) => {
    if (!isTauri() || lastPassthrough.current === ignore) return;
    lastPassthrough.current = ignore;
    api.setPetPassthrough(ignore).catch(() => {});
  }, []);

  const mood: PetMood = overrideMood ?? baseMood;

  const imgSrc =
    mood === "focus"
      ? pack.chibiFocusUrl ?? pack.chibiUrl
      : mood === "remind"
        ? pack.chibiRemindUrl ?? pack.chibiUrl
        : mood === "sleep"
          ? pack.chibiSleepUrl ?? pack.chibiUrl
          : mood === "pout"
            ? pack.chibiPoutUrl ?? pack.chibiUrl
            : pack.chibiUrl;

  const videoSrc =
    mood === "focus"
      ? pack.chibiFocusVideoUrl ?? (pack.chibiFocusUrl ? undefined : pack.chibiVideoUrl)
      : mood === "remind"
        ? pack.chibiRemindVideoUrl ?? (pack.chibiRemindUrl ? undefined : pack.chibiVideoUrl)
        : mood === "sleep"
          ? pack.chibiSleepVideoUrl ?? (pack.chibiSleepUrl ? undefined : pack.chibiVideoUrl)
          : mood === "pout"
            ? pack.chibiPoutVideoUrl ?? (pack.chibiPoutUrl ? undefined : pack.chibiVideoUrl)
            : pack.chibiVideoUrl;

  // In Tauri, trust authoritative Rust window visibility
  const isActive = isTauri() ? petVisible : !docHidden;

  // Compute whether local logical point (x, y) hits an opaque pet pixel or active UI overlay
  const pointHitsOpaque = useCallback((x: number, y: number): boolean => {
    const inRect = (el: HTMLElement | null) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    if (inRect(bubbleRef.current)) return true;

    const box = mediaBoxRef.current;
    if (!inRect(box)) return false;

    const cvs = petCanvasRef.current;
    const img = box?.querySelector("img") ?? null;
    const source: HTMLCanvasElement | HTMLImageElement | null =
      cvs && cvs.width > 0 && cvs.height > 0
        ? cvs
        : img && img.complete && img.naturalWidth > 0
          ? img
          : null;

    if (!source) {
      const r = box!.getBoundingClientRect();
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const rad = Math.min(r.width, r.height) * 0.48;
      return Math.hypot(x - cx, y - cy) <= rad;
    }

    const r = (source as HTMLElement).getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || x < r.left || x > r.right || y < r.top || y > r.bottom) {
      return false;
    }

    const sw = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const sh = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const scale = Math.min(r.width / sw, r.height / sh);
    const drawW = sw * scale;
    const drawH = sh * scale;
    const offX = r.left + (r.width - drawW) * 0.5;
    const offY = r.top + (r.height - drawH) * 0.5;
    const u = (x - offX) / drawW;
    const v = (y - offY) / drawH;
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;

    try {
      let canvas = hitCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        hitCanvasRef.current = canvas;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return true;
      const sx = Math.max(0, Math.min(sw - 1, Math.floor(u * sw)));
      const sy = Math.max(0, Math.min(sh - 1, Math.floor(v * sh)));
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(source, Math.max(0, sx - 1), Math.max(0, sy - 1), 3, 3, 0, 0, 1, 1);
      const alpha = ctx.getImageData(0, 0, 1, 1).data[3];
      return alpha >= 18;
    } catch {
      return true;
    }
  }, []);

  // Adaptive OS cursor polling — runs ONLY while pet window is visible
  useEffect(() => {
    if (!isTauri() || !isActive) return;
    let alive = true;
    let timerId: number | null = null;

    const schedule = (ms: number) => {
      if (!alive) return;
      timerId = window.setTimeout(tick, ms);
    };

    const tick = () => {
      if (!alive) return;
      if (draggingRef.current) {
        schedule(POLL_INSIDE_MS);
        return;
      }
      api
        .getPetCursorLocal()
        .then((pos) => {
          if (!alive || !pos) return;
          if (!pos.inside) {
            lastSampleRef.current = null;
            setPass(true);
            schedule(POLL_OUTSIDE_MS);
            return;
          }
          const rx = Math.round(pos.x);
          const ry = Math.round(pos.y);
          const now = performance.now();
          const prev = lastSampleRef.current;
          if (
            prev &&
            prev.x === rx &&
            prev.y === ry &&
            prev.src === videoSrc &&
            now - prev.ts < RESAMPLE_STILL_MS
          ) {
            setPass(!prev.hit);
            schedule(POLL_INSIDE_MS);
            return;
          }
          const hit = pointHitsOpaque(pos.x, pos.y);
          lastSampleRef.current = { x: rx, y: ry, ts: now, hit, src: videoSrc };
          setPass(!hit);
          schedule(POLL_INSIDE_MS);
        })
        .catch(() => {
          schedule(POLL_OUTSIDE_MS);
        });
    };

    schedule(30);
    return () => {
      alive = false;
      if (timerId !== null) window.clearTimeout(timerId);
      lastSampleRef.current = null;
      setPass(false);
    };
  }, [isActive, videoSrc, pointHitsOpaque, setPass]);

  const handleExpand = useCallback(async (itemId?: string) => {
    const now = performance.now();
    if (now - lastExpandAtRef.current < EXPAND_COOLDOWN_MS) return;
    lastExpandAtRef.current = now;
    if (isTauri()) {
      await api.expandFromPet(itemId);
    } else {
      window.location.href = "/index.html";
    }
  }, []);

  const handleBubbleComplete = useCallback(
    async (itemId: string) => {
      try {
        await api.completeItem(itemId);
        soothedUntilRef.current = Date.now() + 60_000;
        triggerBounce();
        presentBubble({ kind: "chat", message: "已标记完成，继续保持节奏~", autoHideMs: 3600 }, "idle");
        void syncPack(false);
      } catch {
        presentBubble({ kind: "chat", message: "标记完成失败，请点我进主界面处理", autoHideMs: 4200 });
      }
    },
    [presentBubble, syncPack, triggerBounce],
  );

  const handleBubbleSnooze = useCallback(
    async (itemId: string, minutes: number) => {
      try {
        const targetMs = Date.now() + minutes * 60_000;
        const item = bootRef.current?.items.find((i) => i.id === itemId);
        if (item?.start_at) {
          const dur = item.end_at ? Math.max(15 * 60_000, item.end_at - item.start_at) : null;
          await api.updateItem(itemId, {
            start_at: targetMs,
            end_at: dur ? targetMs + dur : undefined,
            due_at: item.due_at ? targetMs : undefined,
            status: "pending",
          });
        } else {
          await api.updateItem(itemId, { due_at: targetMs, status: "pending" });
        }
        soothedUntilRef.current = Date.now() + minutes * 60_000;
        triggerBounce();
        presentBubble(
          { kind: "chat", message: `好吧，帮你往后延 ${minutes} 分钟，到时候再叫你~`, autoHideMs: 4000 },
          "idle",
        );
        void syncPack(false);
      } catch {
        presentBubble({ kind: "chat", message: "顺延失败，点我打开主界面调整", autoHideMs: 4200 });
      }
    },
    [presentBubble, syncPack, triggerBounce],
  );

  const handleSoothe = useCallback(() => {
    soothedUntilRef.current = Date.now() + SOOTHE_COOLDOWN_MS;
    setBaseMood(isNightSleepHour() ? "sleep" : "idle");
    triggerBounce();
    const voice = getCharacterVoice(packRef.current.id);
    presentBubble({ kind: "chat", message: voice.sootheReply, autoHideMs: 4600 }, "idle");
  }, [presentBubble, triggerBounce]);

  const handlePoke = useCallback(() => {
    triggerBounce();
    const now = Date.now();
    pokeTimesRef.current = [...pokeTimesRef.current.filter((t) => now - t < 10_000), now];
    const voice = getCharacterVoice(packRef.current.id);
    if (pokeTimesRef.current.length >= 3) {
      pokeTimesRef.current = [];
      presentBubble(
        {
          kind: "pout",
          message: voice.pokedTooMuch,
          autoHideMs: 7000,
        },
        "pout",
      );
      return;
    }
    const line = voice.pokes[pokeIndexRef.current % voice.pokes.length];
    pokeIndexRef.current += 1;
    presentBubble({ kind: "chat", message: line, autoHideMs: 4600 });
  }, [presentBubble, triggerBounce]);

  // Differentiate clean left-click (expand) from drag (>= 5px threshold)
  const handlePointerDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragCleanupRef.current?.();

    const sx = e.screenX;
    const sy = e.screenY;
    let moved = false;

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onMove = (mv: MouseEvent) => {
      if (moved) return;
      if (Math.hypot(mv.screenX - sx, mv.screenY - sy) >= DRAG_THRESHOLD_PX) {
        moved = true;
        cleanup();
        if (isTauri()) {
          draggingRef.current = true;
          setPass(false);
          import("@tauri-apps/api/window")
            .then(async ({ getCurrentWindow }) => {
              await getCurrentWindow().startDragging();
              await api.savePetPosition();
            })
            .catch(() => {})
            .finally(() => {
              draggingRef.current = false;
              lastSampleRef.current = null;
            });
        }
      }
    };

    const onUp = () => {
      cleanup();
      if (!moved) {
        void handleExpand();
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", cleanup);
  };

  return (
    <div className="w-full h-full flex flex-col items-center justify-end pb-2 px-3 relative overflow-hidden">
      {/* Liquid-Glass Speech Bubble anchored right above the companion's head */}
      {bubble && (
        <div ref={bubbleRef} className="z-20 flex justify-center w-full">
          <PetSpeechBubble
            bubble={bubble}
            pack={pack}
            onClose={dismissBubble}
            onClickBody={() => void handleExpand(bubble.itemId)}
            onComplete={(id) => void handleBubbleComplete(id)}
            onSnooze={(id, mins) => void handleBubbleSnooze(id, mins)}
            onOpenDetail={(id) => void handleExpand(id)}
            onSoothe={bubble.kind === "pout" ? handleSoothe : undefined}
            onHoverChange={handleBubbleHover}
          />
        </div>
      )}

      {/* Interactive Chibi Character Body: left-click expands, drag moves, right-click pokes directly! */}
      <div
        ref={mediaBoxRef}
        onMouseDown={handlePointerDown}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          handlePoke();
        }}
        className={`relative flex flex-col items-center cursor-pointer active:cursor-grabbing ${
          bouncing ? "pet-bounce" : videoSrc ? "" : "pet-idle-bob"
        }`}
      >
        <PetMedia
          videoUrl={videoSrc}
          imageUrl={imgSrc}
          alt={pack.name}
          active={isActive}
          width={148}
          height={160}
          orbSize={98}
          canvasRefOut={petCanvasRef}
          className="relative z-10"
        />
      </div>
    </div>
  );
}
