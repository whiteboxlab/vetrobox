import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauri } from "./lib/api";
import { DEFAULT_PRISM_PACK } from "./lib/demoSeed";
import { syncLiquidGlassFilters } from "./lib/liquidGlass";
import { formatOverdueAgo, getCharacterVoice } from "./lib/petDialogue";
import {
  createCoalescedSyncRunner,
  createLatestWinsGate,
  hasPetPackChanged,
  resolveActivePackSafely,
  resolveReminderMood,
} from "./lib/petPackSync";
import { reminderApi, type PhraseEntry } from "./lib/reminderApi";
import { resolvePackMediaForMood } from "./lib/reminderLogic";
import { isNightSleepHour, PetSignalRouter } from "./lib/signalRouter";
import {
  PetNotificationArbiter,
  type ArbiterPriority,
} from "./lib/petArbiter";
import type {
  PetMood,
  PetPack,
  PetSyncState,
  ReminderPayload,
  SignalRecord,
  TransientNotice,
} from "./lib/types";
import { getAgentStyle } from "./lib/agentMeta";
import { PetMedia } from "./components/PetMedia";
import {
  PetSpeechBubble,
  type BubblePlacement,
  type PetBubbleState,
  type PetDigestEntry,
} from "./components/PetSpeechBubble";

const DRAG_THRESHOLD_PX = 5;
const EXPAND_COOLDOWN_MS = 400;
const POLL_OUTSIDE_MS = 180;
const POLL_INSIDE_MS = 70;
const RESAMPLE_STILL_MS = 260;
const SOOTHE_COOLDOWN_MS = 30 * 60_000; // 30 minutes of calm after user clicks「先哄哄」

function nextBubbleId(): string {
  return `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function resolveEffectivePetTheme(rawTheme: string | null | undefined): "obsidian" | "daylight" {
  const override = new URLSearchParams(window.location.search).get("theme");
  if (override === "daylight" || override === "obsidian") return override;
  if (rawTheme === "daylight") return "daylight";
  if (rawTheme === "system") {
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "daylight" : "obsidian";
  }
  return "obsidian";
}

export default function PetApp() {
  const [pack, setPack] = useState<PetPack>(DEFAULT_PRISM_PACK);
  const [bubble, setBubble] = useState<PetBubbleState | null>(null);
  const [bubblePlacement, setBubblePlacement] = useState<BubblePlacement>(() => {
    if (typeof window !== "undefined") {
      const qSide = new URLSearchParams(window.location.search).get("side");
      if (qSide === "left") return "top-right";
    }
    return "top-left";
  });
  const [baseMood, setBaseMood] = useState<PetMood>(() => (isNightSleepHour() ? "sleep" : "idle"));
  const [overrideMood, setOverrideMood] = useState<PetMood | null>(null);
  const [bouncing, setBouncing] = useState(false);
  // Default hidden in Tauri until proven visible so hidden window burns zero CPU/GPU
  const [petVisible, setPetVisible] = useState<boolean>(() => !isTauri());
  const [docHidden, setDocHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );

  const bubbleTimer = useRef<number | null>(null);
  const promoteTimerRef = useRef<number | null>(null);
  const bubbleHoveredRef = useRef(false);
  const pendingHideMsRef = useRef<number | null>(null);
  const bounceTimer = useRef<number | null>(null);
  const lastPassthrough = useRef<boolean | null>(null);
  const draggingRef = useRef(false);
  const petVisibleRef = useRef(petVisible);
  petVisibleRef.current = petVisible;
  const packRef = useRef<PetPack>(DEFAULT_PRISM_PACK);
  packRef.current = pack;
  const packPhrasesRef = useRef<PhraseEntry[]>([]);
  const phrasesDirtyRef = useRef(false);
  const phraseGateRef = useRef(createLatestWinsGate());
  const syncGateRef = useRef(createLatestWinsGate());
  const petStateRef = useRef<PetSyncState | null>(null);
  const previewSignalsRef = useRef<SignalRecord[]>([]);

  const refreshPackPhrases = useCallback((packId: string) => {
    const seq = phraseGateRef.current.begin();
    reminderApi
      .listPetPhrases(packId, null)
      .then((res) => {
        if (phraseGateRef.current.isLatest(seq)) {
          packPhrasesRef.current = res.phrases;
        }
      })
      .catch(() => {
        // Keep last valid phrase list on transient IPC error instead of wiping voice
      });
  }, []);

  useEffect(() => {
    refreshPackPhrases(pack.id);
  }, [pack.id, refreshPackPhrases]);

  const bubbleStateRef = useRef<PetBubbleState | null>(null);
  bubbleStateRef.current = bubble;
  const dirtyRef = useRef(false);
  const lastExpandAtRef = useRef(0);
  const soothedUntilRef = useRef(0);
  const showcaseActiveRef = useRef(false);
  const pokeTimesRef = useRef<number[]>([]);
  const pokeIndexRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const videoSrcRef = useRef<string | undefined>(undefined);

  // Unified 5-tier notification arbiter + 4-gate signal router + burst timer
  const arbiterRef = useRef(
    new PetNotificationArbiter<{
      bubble: Omit<PetBubbleState, "id">;
      moodOverride?: PetMood | null;
      bounce?: boolean;
    }>(),
  );
  const signalRouterRef = useRef(new PetSignalRouter());
  const burstTimerRef = useRef<number | null>(null);
  const unhoverFlushTimerRef = useRef<number | null>(null);
  const recentSignalsRef = useRef<Map<string, SignalRecord>>(new Map());

  const isShieldedNow = useCallback(
    () =>
      Boolean(petStateRef.current?.has_active_focus) ||
      isNightSleepHour() ||
      showcaseActiveRef.current,
    [],
  );

  const refreshBubblePlacement = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const { getCurrentWindow, currentMonitor } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const [pos, size, mon] = await Promise.all([
        win.outerPosition(),
        win.outerSize(),
        currentMonitor(),
      ]);
      if (!mon) return;
      const wa = mon.workArea;
      const centerX = pos.x + size.width * 0.5;
      const relX = (centerX - wa.position.x) / Math.max(1, wa.size.width);
      // Pet on left 38% of monitor -> flip bubble to upper-right so it never clips left edge
      setBubblePlacement(relX < 0.38 ? "top-right" : "top-left");
    } catch {
      // keep current placement
    }
  }, []);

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

  const clearBubbleTimers = useCallback(() => {
    if (bubbleTimer.current !== null) {
      window.clearTimeout(bubbleTimer.current);
      bubbleTimer.current = null;
    }
    if (promoteTimerRef.current !== null) {
      window.clearTimeout(promoteTimerRef.current);
      promoteTimerRef.current = null;
    }
    if (unhoverFlushTimerRef.current !== null) {
      window.clearTimeout(unhoverFlushTimerRef.current);
      unhoverFlushTimerRef.current = null;
    }
  }, []);

  const applyArbiterPayloadRef = useRef<
    (payload: {
      bubble: Omit<PetBubbleState, "id">;
      moodOverride?: PetMood | null;
      bounce?: boolean;
    }) => void
  >(() => {});

  const dismissBubble = useCallback(
    (manual = false, allowPromote = true) => {
      clearBubbleTimers();
      pendingHideMsRef.current = null;
      const cur = bubbleStateRef.current;
      if (manual && cur) {
        const key = cur.dedupKey || cur.signalId || cur.itemId;
        arbiterRef.current.recordManualDismiss(key);
      }
      setBubble(null);
      setOverrideMood(null);
      lastSampleRef.current = null;

      // Promote next queued high-priority item ONLY while pet window is actually visible
      const next = arbiterRef.current.completeActive({ shielded: isShieldedNow() });
      if (allowPromote && petVisibleRef.current && next) {
        promoteTimerRef.current = window.setTimeout(() => {
          promoteTimerRef.current = null;
          if (petVisibleRef.current && !bubbleStateRef.current) {
            applyArbiterPayloadRef.current(next.payload);
          }
        }, 260);
      }
    },
    [clearBubbleTimers, isShieldedNow],
  );

  const armAutoDismiss = useCallback(
    (ms?: number) => {
      if (bubbleTimer.current !== null) {
        window.clearTimeout(bubbleTimer.current);
        bubbleTimer.current = null;
      }
      pendingHideMsRef.current = ms ?? null;
      if (!ms || ms <= 0) return;
      if (bubbleHoveredRef.current) return;
      bubbleTimer.current = window.setTimeout(() => {
        bubbleTimer.current = null;
        pendingHideMsRef.current = null;
        dismissBubble(false, true);
      }, ms);
    },
    [dismissBubble],
  );

  const presentBubble = useCallback(
    (next: Omit<PetBubbleState, "id">, moodOverride?: PetMood | null) => {
      if (promoteTimerRef.current !== null) {
        window.clearTimeout(promoteTimerRef.current);
        promoteTimerRef.current = null;
      }
      if (unhoverFlushTimerRef.current !== null) {
        window.clearTimeout(unhoverFlushTimerRef.current);
        unhoverFlushTimerRef.current = null;
      }
      const state: PetBubbleState = { id: nextBubbleId(), ...next };
      setBubble(state);
      // Always update moodOverride explicitly so a previous `pout` mood never leaks onto a neutral bubble
      setOverrideMood(moodOverride ?? null);
      lastSampleRef.current = null;
      armAutoDismiss(state.autoHideMs);
    },
    [armAutoDismiss],
  );

  const triggerBounce = useCallback(() => {
    setBouncing(true);
    if (bounceTimer.current) window.clearTimeout(bounceTimer.current);
    bounceTimer.current = window.setTimeout(() => {
      bounceTimer.current = null;
      setBouncing(false);
    }, 430);
  }, []);

  const submitArbiterBubble = useCallback(
    (
      priority: ArbiterPriority,
      next: Omit<PetBubbleState, "id">,
      opts?: {
        moodOverride?: PetMood | null;
        dedupKey?: string;
        passiveCollapse?: boolean;
        bounce?: boolean;
      },
    ): boolean => {
      const id = nextBubbleId();
      const decision = arbiterRef.current.submit(
        {
          id,
          dedupKey: opts?.dedupKey || next.dedupKey || next.signalId || next.itemId,
          priority,
          passiveCollapse: opts?.passiveCollapse,
          payload: { bubble: next, moodOverride: opts?.moodOverride, bounce: opts?.bounce },
        },
        { shielded: isShieldedNow() },
      );
      if (decision.action !== "show") return false;
      if (opts?.bounce) {
        triggerBounce();
      }
      presentBubble(decision.candidate.payload.bubble, decision.candidate.payload.moodOverride);
      return true;
    },
    [isShieldedNow, presentBubble, triggerBounce],
  );

  applyArbiterPayloadRef.current = (payload) => {
    if (payload.bounce) {
      triggerBounce();
    }
    presentBubble(payload.bubble, payload.moodOverride);
  };

  const handleBubbleHover = useCallback(
    (hovered: boolean) => {
      bubbleHoveredRef.current = hovered;
      arbiterRef.current.setHovered(hovered);
      if (unhoverFlushTimerRef.current !== null) {
        window.clearTimeout(unhoverFlushTimerRef.current);
        unhoverFlushTimerRef.current = null;
      }
      if (hovered) {
        if (bubbleTimer.current !== null) {
          window.clearTimeout(bubbleTimer.current);
          bubbleTimer.current = null;
        }
      } else {
        // If a higher-priority P1/P2 queued while hovering, promote smoothly after 300ms
        unhoverFlushTimerRef.current = window.setTimeout(() => {
          unhoverFlushTimerRef.current = null;
          if (bubbleHoveredRef.current || !petVisibleRef.current) return;
          const promoted = arbiterRef.current.flushHigherAfterUnhover({
            shielded: isShieldedNow(),
          });
          if (promoted) {
            applyArbiterPayloadRef.current(promoted.payload);
            return;
          }
          if (pendingHideMsRef.current) {
            armAutoDismiss(Math.min(pendingHideMsRef.current, 2400));
          }
        }, 300);
      }
    },
    [armAutoDismiss, isShieldedNow],
  );

  const flushBurstSignals = useCallback(() => {
    burstTimerRef.current = null;
    const cur = bubbleStateRef.current;
    const decision = signalRouterRef.current.flushBurst({
      petVisible: petVisibleRef.current,
      focusActive: Boolean(petStateRef.current?.has_active_focus),
      showcaseActive: showcaseActiveRef.current,
      activeBubbleKind: cur?.kind ?? null,
    });
    if (decision.action === "none") return;

    const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);

    if (decision.action === "show_single") {
      const sig = decision.signal;
      const modLabel = sig.module_label || sig.module_id;
      const primaryAct = sig.actions[0];
      const secondaryAct = sig.actions[1];
      if (sig.kind === "milestone" || sig.severity === "info") {
        submitArbiterBubble(
          3,
          {
            kind: "chat",
            message: voice.celebrateLead(modLabel),
            title: sig.title,
            moduleId: sig.module_id,
            moduleLabel: modLabel,
            signalId: sig.id,
            dedupKey: decision.dedupKey,
            tone: "ok",
            metricValue: sig.metric?.value,
            metricDelta: sig.metric?.delta ?? undefined,
            autoHideMs: 5800,
          },
          { moodOverride: "idle", dedupKey: decision.dedupKey, bounce: true },
        );
      } else {
        submitArbiterBubble(
          3,
          {
            kind: "remind",
            title: sig.title,
            subtitle: sig.summary || voice.signalRemindLead(modLabel),
            message: voice.signalRemindLead(modLabel),
            signalId: sig.id,
            dedupKey: decision.dedupKey,
            moduleId: sig.module_id,
            moduleLabel: modLabel,
            tone: "warn",
            hitCount: sig.hit_count,
            primaryLabel: primaryAct?.label || "去处理",
            secondaryLabel: secondaryAct?.label || "15m",
            primaryActionType: primaryAct?.type,
            secondaryActionType: secondaryAct?.type,
            autoHideMs: 14000,
          },
          { moodOverride: "remind", dedupKey: decision.dedupKey, bounce: true },
        );
      }
      return;
    }

    const digestItems: PetDigestEntry[] = decision.signals.map((s) => ({
      id: s.id,
      moduleLabel: s.module_label || s.module_id,
      title: s.title,
      severity: s.severity,
    }));
    submitArbiterBubble(
      3,
      {
        kind: "digest",
        message: voice.digestLead(digestItems.length),
        digestItems,
        autoHideMs: 10500,
      },
      { moodOverride: "remind", bounce: true },
    );
  }, [submitArbiterBubble]);

  /**
   * 4-Gate Signal Router for Desktop Pet (delegated to pure testable PetSignalRouter).
   */
  const routeIncomingSignal = useCallback(
    (sig: SignalRecord) => {
      if (!sig) return;
      recentSignalsRef.current.set(sig.id, sig);
      if (!petVisibleRef.current) {
        dirtyRef.current = true;
        return;
      }

      const mod = petStateRef.current?.modules?.find((m) => m.id === sig.module_id);
      const cur = bubbleStateRef.current;
      const decision = signalRouterRef.current.evaluateIncoming(sig, {
        petVisible: petVisibleRef.current,
        focusActive: Boolean(petStateRef.current?.has_active_focus),
        showcaseActive: showcaseActiveRef.current,
        moduleNotifyLevel: mod?.notify_level ?? "pet",
        activeBubbleKind: cur?.kind ?? null,
        activeAlertModuleId: cur?.moduleId ?? null,
        activeAlertSignalId: cur?.signalId ?? null,
        activeAlertTitle: cur?.title ?? null,
      });

      if (decision.action === "drop") return;

      if (decision.action === "update_active_alert") {
        setBubble((prev) =>
          prev
            ? {
                ...prev,
                hitCount: sig.hit_count,
                subtitle: sig.summary || prev.subtitle,
                metricValue: sig.metric?.value || prev.metricValue,
              }
            : prev,
        );
        return;
      }

      if (decision.action === "show_alert") {
        const modLabel = sig.module_label || mod?.manifest.name || sig.module_id;
        const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);
        const primaryAct = sig.actions[0];
        submitArbiterBubble(
          1,
          {
            kind: "alert",
            title: sig.title,
            subtitle: sig.summary || undefined,
            message: voice.alertLead(modLabel),
            signalId: sig.id,
            dedupKey: decision.dedupKey,
            moduleId: sig.module_id,
            moduleLabel: modLabel,
            tone: "critical",
            metricValue: sig.metric?.value,
            metricDelta: sig.metric?.delta ?? undefined,
            hitCount: sig.hit_count,
            primaryLabel: primaryAct?.label || "立即排查",
            secondaryLabel: sig.actions[1]?.label || "静音 30m",
            primaryActionType: primaryAct?.type,
            secondaryActionType: sig.actions[1]?.type ?? "snooze",
            autoHideMs: undefined, // sticky until user acts, mutes, or closes
          },
          { moodOverride: "remind", dedupKey: decision.dedupKey, bounce: true },
        );
        return;
      }

      if (decision.action === "enqueue_burst" && burstTimerRef.current === null) {
        burstTimerRef.current = window.setTimeout(flushBurstSignals, decision.waitMs);
      }
    },
    [flushBurstSignals, submitArbiterBubble],
  );

  const performSyncPackRef = useRef<() => Promise<void>>(async () => {});
  const syncRunnerRef = useRef(
    createCoalescedSyncRunner(() => performSyncPackRef.current()),
  );

  performSyncPackRef.current = async () => {
    const seq = syncGateRef.current.begin();
    dirtyRef.current = false;
    try {
      const [petState, packs] = await Promise.all([api.getPetSyncState(), api.listPacks()]);
      if (!syncGateRef.current.isLatest(seq)) return;

      petStateRef.current = petState;
      const prevPack = packRef.current;
      const active = resolveActivePackSafely(
        packs,
        petState.settings.active_pack_id,
        prevPack,
      );
      const packChanged = hasPetPackChanged(prevPack, active);
      const packIdChanged = active.id !== prevPack.id;
      packRef.current = active;
      if (packChanged) {
        setPack(active);
      }
      if (phrasesDirtyRef.current) {
        phrasesDirtyRef.current = false;
        // When pack.id changed, the [pack.id] effect refreshes phrases once; only fetch directly
        // when the SAME pack's phrases/manifest were hot-updated in Phrase Studio or via `vb pack install`.
        if (!packIdChanged) {
          refreshPackPhrases(active.id);
        }
      }

      document.documentElement.dataset.theme = resolveEffectivePetTheme(petState.settings.theme);
      syncLiquidGlassFilters(petState.settings.glass_intensity);

      const calmingDown = Date.now() < soothedUntilRef.current;
      if (petState.has_active_focus) {
        setBaseMood("focus");
      } else if (petState.has_overdue && !calmingDown) {
        // Keep visual pout expression when overdue items exist, while letting Rust's
        // authoritative `reminder.rs` scheduler be the single source of overdue alerts.
        setBaseMood("pout");
      } else if (isNightSleepHour()) {
        setBaseMood("sleep");
      } else {
        setBaseMood("idle");
      }

      // Browser preview query hooks (`?mood=remind|pout|chat|alert|digest`) for instant visual inspection
      if (!isTauri()) {
        const boot = await api.getBootstrap();
        if (!syncGateRef.current.isLatest(seq)) return;
        previewSignalsRef.current = boot.signals ?? [];
        const params = new URLSearchParams(window.location.search);
        const qMood = params.get("mood");
        const voice = getCharacterVoice(active.id, packPhrasesRef.current);
        if (qMood === "remind") {
          submitArbiterBubble(
            0,
            {
              kind: "remind",
              title: "复核 Webhook 异步队列",
              subtitle: "15 分钟后开始 · 包含 3 个检查步骤",
              message: voice.remindLead,
              itemId: boot.items[0]?.id ?? "demo-1",
              agent: "claude",
            },
            { moodOverride: "remind" },
          );
        } else if (qMood === "pout") {
          const ov = boot.items.find((i) => i.status === "overdue") ?? boot.items[0];
          submitArbiterBubble(
            0,
            {
              kind: "pout",
              title: ov?.title ?? "检查测试环境 TLS 证书自动续期",
              message: voice.overdue("5小时"),
              itemId: ov?.id ?? "demo-overdue",
              agent: ov?.source.agent ?? "deepseek",
              overdueLabel: "5小时",
            },
            { moodOverride: "pout" },
          );
        } else if (qMood === "alert") {
          submitArbiterBubble(
            0,
            {
              kind: "alert",
              title: "Webhook 回调失败率飙升",
              subtitle: "最近 5 分钟 47 次请求返回 502",
              message: voice.alertLead("应用监控"),
              signalId: "preview-alert-1",
              moduleId: "service-monitor",
              moduleLabel: "应用监控",
              tone: "critical",
              metricValue: "18.4%",
              hitCount: 47,
              primaryLabel: "立即排查",
              secondaryLabel: "静音 30m",
            },
            { moodOverride: "remind" },
          );
        } else if (qMood === "digest") {
          submitArbiterBubble(
            0,
            {
              kind: "digest",
              message: voice.digestLead(3),
              digestItems: [
                { id: "d1", moduleLabel: "内容运营", title: "20:00 终稿待确认", severity: "warn" },
                { id: "d2", moduleLabel: "应用监控", title: "服务状态已恢复正常", severity: "info" },
                { id: "d3", moduleLabel: "Claude", title: "续费个人域名核对清单", severity: "warn" },
              ],
            },
            { moodOverride: "remind" },
          );
        } else if (qMood === "chat") {
          submitArbiterBubble(0, { kind: "chat", message: voice.pokes[0] }, { moodOverride: "idle" });
        }
      }
    } catch {
      // Keep previous valid pack on transient IPC error and mark dirty for automatic retry
      dirtyRef.current = true;
    }
  };

  const syncPack = useCallback(() => syncRunnerRef.current.trigger(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = "obsidian";
    syncLiquidGlassFilters("subtle");
    void syncPack();

    const onVis = () => {
      const hidden = document.hidden;
      setDocHidden(hidden);
      if (!hidden && dirtyRef.current) {
        void syncPack();
      }
    };
    document.addEventListener("visibilitychange", onVis);

    const onPreviewSignal = (ev: Event) => {
      const detail = (ev as CustomEvent<SignalRecord>).detail;
      if (detail) routeIncomingSignal(detail);
    };
    window.addEventListener("vetrobox:preview-signal", onPreviewSignal);

    if (!isTauri()) {
      return () => {
        document.removeEventListener("visibilitychange", onVis);
        window.removeEventListener("vetrobox:preview-signal", onPreviewSignal);
        if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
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
          if (vis && (dirtyRef.current || packRef.current.id === DEFAULT_PRISM_PACK.id)) {
            void syncPack();
          }
        }
      } catch {
        // stay false until vetrobox://pet-visible arrives
      }
    });

    import("@tauri-apps/api/event").then(async ({ listen }) => {
      const register = (unsub: () => void) => {
        if (!alive) {
          unsub();
        } else {
          unsubs.push(unsub);
        }
      };
      // Always sync pack & theme metadata on settings/packs changes even while hidden:
      // PetMedia keeps video paused when `active={false}` (zero GPU work), while ensuring
      // the pet is already switched to the new character before `collapse_to_pet` maps the window.
      register(
        await listen("vetrobox://settings-changed", () => {
          phrasesDirtyRef.current = true;
          void syncPack();
        }),
      );
      register(
        await listen("vetrobox://packs-changed", () => {
          phrasesDirtyRef.current = true;
          void syncPack();
        }),
      );
      register(
        await listen<boolean>("vetrobox://showcase-changed", (ev) => {
          showcaseActiveRef.current = Boolean(ev.payload);
        }),
      );
      register(
        await listen<SignalRecord>("vetrobox://signal-arrived", (ev) => {
          if (ev.payload) {
            routeIncomingSignal(ev.payload);
          }
        }),
      );
      register(
        await listen<{ actor?: string; message?: string }>("vetrobox://db-changed", (ev) => {
          if (!petVisibleRef.current) {
            dirtyRef.current = true;
            return;
          }
          void syncPack();
          const msg = ev.payload?.message?.trim();
          if (msg) {
            if (msg.includes("跳过")) {
              const titleMatch = msg.match(/「(.+?)」/);
              const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);
              submitArbiterBubble(
                4,
                {
                  kind: "pout",
                  message: titleMatch ? voice.skipped(titleMatch[1]) : msg,
                  autoHideMs: 6500,
                },
                { moodOverride: "pout" },
              );
            } else if (ev.payload?.actor !== "manual") {
              submitArbiterBubble(4, { kind: "chat", message: msg, autoHideMs: 5200 });
            }
          }
        }),
      );
      register(
        await listen<TransientNotice>("vetrobox://pet-notice", (ev) => {
          const n = ev.payload;
          if (!petVisibleRef.current || !n?.message) return;
          const ag = getAgentStyle(n.agent);
          const tone =
            n.level === "critical" ? "critical" : n.level === "warn" ? "warn" : "ok";
          const prio: ArbiterPriority = n.level === "critical" ? 1 : 2;
          const resolvedMood = resolveReminderMood(n.mood, false, "remind");
          submitArbiterBubble(
            prio,
            {
              kind: resolvedMood === "pout" ? "pout" : "chat",
              moduleLabel: n.agent && n.agent !== "manual" ? ag.label : undefined,
              title: n.title || undefined,
              message: n.message,
              tone,
              autoHideMs: n.level === "critical" ? 12000 : 7500,
            },
            { moodOverride: resolvedMood, bounce: true },
          );
        }),
      );
      register(
        await listen<ReminderPayload>("vetrobox://reminder", (ev) => {
          const payload = ev.payload;
          if (!payload) return;
          if (!petVisibleRef.current && !payload.is_test) {
            dirtyRef.current = true;
            return;
          }
          const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);
          const resolvedMood: PetMood = resolveReminderMood(
            payload.mood,
            payload.is_overdue,
            "remind",
          );

          // Test pops from Phrase Studio / Reminder Center render immediately through P0
          if (payload.is_test) {
            submitArbiterBubble(
              0,
              {
                kind:
                  resolvedMood === "pout"
                    ? "pout"
                    : payload.item_id
                      ? "remind"
                      : "chat",
                title: payload.item_id ? payload.title : undefined,
                subtitle: payload.item_id ? payload.subtitle : undefined,
                message: payload.subtitle || payload.title || voice.remindLead,
                itemId: payload.item_id || undefined,
                agent: payload.agent || undefined,
                autoHideMs: 8500,
              },
              { moodOverride: resolvedMood, bounce: true },
            );
            return;
          }

          if (payload.is_overdue) {
            const ago = formatOverdueAgo(payload.due_or_start);
            submitArbiterBubble(
              2,
              {
                kind: "pout",
                title: payload.title,
                message: payload.subtitle || voice.overdue(ago),
                itemId: payload.item_id || undefined,
                agent: payload.agent,
                overdueLabel: ago,
                autoHideMs: 15000,
              },
              {
                moodOverride: resolvedMood,
                dedupKey: payload.dedup_key || `item:${payload.item_id}`,
                bounce: true,
              },
            );
          } else {
            submitArbiterBubble(
              2,
              {
                kind: payload.item_id ? "remind" : "chat",
                title: payload.title || undefined,
                subtitle: payload.subtitle || undefined,
                message: payload.subtitle || voice.remindLead,
                itemId: payload.item_id || undefined,
                agent: payload.agent,
                autoHideMs: 14000,
              },
              {
                moodOverride: resolvedMood,
                dedupKey: payload.dedup_key || `item:${payload.item_id}`,
                bounce: true,
              },
            );
          }
        }),
      );
      register(
        await listen<boolean>("vetrobox://pet-visible", (ev) => {
          const visible = Boolean(ev.payload);
          petVisibleRef.current = visible;
          setPetVisible(visible);
          if (!visible) {
            // Never schedule queued bubble promotion while pet is hidden
            dismissBubble(false, false);
            return;
          }
          setDocHidden(false);
          lastSampleRef.current = null;
          arbiterRef.current.markCollapsedToPet();
          void refreshBubblePlacement();
          triggerBounce();
          void syncPack();
        }),
      );
    });

    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("vetrobox:preview-signal", onPreviewSignal);
      clearBubbleTimers();
      if (bounceTimer.current) window.clearTimeout(bounceTimer.current);
      if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
      dragCleanupRef.current?.();
      unsubs.forEach((f) => f());
    };
  }, [
    syncPack,
    dismissBubble,
    triggerBounce,
    clearBubbleTimers,
    routeIncomingSignal,
    submitArbiterBubble,
    refreshBubblePlacement,
  ]);

  const setPass = useCallback((ignore: boolean) => {
    if (!isTauri() || lastPassthrough.current === ignore) return;
    lastPassthrough.current = ignore;
    api.setPetPassthrough(ignore).catch(() => {});
  }, []);

  const mood: PetMood = overrideMood ?? baseMood;
  const { imageUrl: imgSrc, videoUrl: videoSrc } = resolvePackMediaForMood(pack, mood);
  videoSrcRef.current = videoSrc;

  // In Tauri, trust authoritative Rust window visibility
  const isActive = isTauri() ? petVisible : !docHidden;

  // Compute whether local logical point (x, y) hits an opaque pet pixel or active UI overlay
  const pointHitsOpaque = useCallback((x: number, y: number): boolean => {
    const inRect = (el: HTMLElement | null) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        x >= r.left &&
        x <= r.right &&
        y >= r.top &&
        y <= r.bottom
      );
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

  // Adaptive OS cursor polling — runs ONLY while pet window is visible (never thrashes on mood switches)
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
          const curSrc = videoSrcRef.current;
          const prev = lastSampleRef.current;
          if (
            prev &&
            prev.x === rx &&
            prev.y === ry &&
            prev.src === curSrc &&
            now - prev.ts < RESAMPLE_STILL_MS
          ) {
            setPass(!prev.hit);
            schedule(POLL_INSIDE_MS);
            return;
          }
          const hit = pointHitsOpaque(pos.x, pos.y);
          lastSampleRef.current = { x: rx, y: ry, ts: now, hit, src: curSrc };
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
  }, [isActive, pointHitsOpaque, setPass]);

  const handleExpand = useCallback(
    async (itemId?: string, moduleNav?: { moduleId: string; route?: string | null; signalId?: string }) => {
      const now = performance.now();
      if (now - lastExpandAtRef.current < EXPAND_COOLDOWN_MS) return;
      lastExpandAtRef.current = now;
      if (isTauri()) {
        await api.expandFromPet(itemId);
        if (moduleNav?.moduleId && !itemId) {
          import("@tauri-apps/api/event")
            .then(({ emit }) => emit("vetrobox://focus-module", moduleNav))
            .catch(() => {});
        }
      } else {
        const q = new URLSearchParams();
        if (itemId) q.set("open", itemId);
        if (moduleNav?.moduleId && !itemId) {
          q.set("module", moduleNav.moduleId);
          if (moduleNav.route) q.set("route", moduleNav.route);
        }
        const qs = q.toString();
        window.location.href = qs ? `/index.html?${qs}` : "/index.html";
      }
    },
    [],
  );

  const handleSignalPrimary = useCallback(
    async (b: PetBubbleState) => {
      if (!b.signalId) {
        await handleExpand(
          b.itemId,
          b.moduleId ? { moduleId: b.moduleId, signalId: b.signalId } : undefined,
        );
        return;
      }
      const sig =
        recentSignalsRef.current.get(b.signalId) ??
        previewSignalsRef.current.find((s) => s.id === b.signalId);
      const act = sig?.actions?.[0];
      let targetItemId = b.itemId;
      let moduleNav: { moduleId: string; route?: string | null; signalId?: string } | undefined =
        b.moduleId ? { moduleId: b.moduleId, signalId: b.signalId } : undefined;
      try {
        if (act) {
          const res = await api.actSignal(b.signalId, act.type, act.id, act.payload ?? null);
          if (res.promoted_item?.id) {
            targetItemId = res.promoted_item.id;
          }
          if (res.navigate_module_id) {
            moduleNav = {
              moduleId: res.navigate_module_id,
              route: res.navigate_route ?? act.target ?? null,
              signalId: b.signalId,
            };
          }
          // Quiet Pet-only resume: enqueue / ack / dismiss / webhook decisions NEVER hijack focus by expanding the main window!
          if (
            act.type === "enqueue" ||
            act.type === "dismiss" ||
            act.type === "webhook"
          ) {
            arbiterRef.current.clearBackoff(b.dedupKey || b.signalId);
            submitArbiterBubble(
              0,
              {
                kind: "chat",
                message:
                  act.type === "dismiss"
                    ? `已反馈「${act.label || "暂不执行"}」`
                    : `已确认「${act.label || "放行"}」，后台将继续执行~`,
                autoHideMs: 2800,
              },
              { moodOverride: "idle", bounce: true },
            );
            void syncPack();
            return;
          }
        }
      } catch {
        // fallback to opening main window
      }
      dismissBubble(false, false);
      await handleExpand(targetItemId, moduleNav);
    },
    [dismissBubble, handleExpand, submitArbiterBubble, syncPack],
  );

  const handleSignalMute = useCallback(
    async (b: PetBubbleState, minutes: number) => {
      const sig = b.signalId
        ? recentSignalsRef.current.get(b.signalId) ??
          previewSignalsRef.current.find((s) => s.id === b.signalId)
        : undefined;
      const act2 = sig?.actions?.[1];

      // If the signal declares an explicit 2nd action (e.g. "暂不执行|dismiss"), execute it faithfully so waiting Agents wake immediately!
      if (b.signalId && act2 && act2.type !== "snooze") {
        try {
          await api.actSignal(b.signalId, act2.type, act2.id, act2.payload ?? null);
        } catch {
          // still provide local confirmation
        }
        arbiterRef.current.clearBackoff(b.dedupKey || b.signalId);
        submitArbiterBubble(
          0,
          {
            kind: "chat",
            message: `已反馈「${act2.label || "已处理"}」`,
            autoHideMs: 2600,
          },
          { moodOverride: "idle", bounce: true },
        );
        void syncPack();
        return;
      }

      const effMin = act2?.minutes ?? minutes;
      const key =
        b.dedupKey || `${b.moduleId || "global"}:${b.signalId || b.title || "alert"}`;
      signalRouterRef.current.muteKey(key, effMin, Date.now());
      if (b.signalId) {
        try {
          await api.actSignal(b.signalId, "snooze", act2?.id ?? null, { minutes: effMin });
        } catch {
          // still mute locally even if preview/store lacks signal id
        }
      }
      submitArbiterBubble(
        0,
        {
          kind: "chat",
          message: `已静音 ${effMin} 分钟，期间不会再打扰你。`,
          autoHideMs: 3200,
        },
        { moodOverride: "idle", bounce: true },
      );
    },
    [submitArbiterBubble, syncPack],
  );

  const handleBubbleComplete = useCallback(
    async (itemId: string) => {
      try {
        await api.completeItem(itemId);
        arbiterRef.current.clearBackoff(`item:${itemId}`);
        soothedUntilRef.current = Date.now() + 60_000;
        submitArbiterBubble(
          0,
          { kind: "chat", message: "已标记完成，继续保持节奏~", autoHideMs: 3600 },
          { moodOverride: "idle", bounce: true },
        );
        void syncPack();
      } catch {
        submitArbiterBubble(
          0,
          {
            kind: "chat",
            message: "标记完成失败，请点我进主界面处理",
            autoHideMs: 4200,
          },
          { moodOverride: "idle" },
        );
      }
    },
    [submitArbiterBubble, syncPack],
  );

  const handleBubbleSnooze = useCallback(
    async (itemId: string, minutes: number) => {
      try {
        const targetMs = Date.now() + minutes * 60_000;
        // Always delegate to Rust `defer_item`, which safely clamps `start_at < due_at`,
        // handles Untimed/Daily via reminder snooze window, and suppresses immediate `before_due` re-fire.
        await api.deferItem(itemId, null, targetMs);
        arbiterRef.current.clearBackoff(`item:${itemId}`);
        soothedUntilRef.current = Date.now() + minutes * 60_000;
        const spanText =
          minutes >= 24 * 60
            ? "明天"
            : minutes >= 60
              ? `${Math.round(minutes / 60)} 小时`
              : `${minutes} 分钟`;
        submitArbiterBubble(
          0,
          {
            kind: "chat",
            message: `好吧，帮你往后延 ${spanText}，到时候再叫你~`,
            autoHideMs: 4000,
          },
          { moodOverride: "idle", bounce: true },
        );
        void syncPack();
      } catch {
        submitArbiterBubble(
          0,
          {
            kind: "chat",
            message: "顺延失败，点我打开主界面调整",
            autoHideMs: 4200,
          },
          { moodOverride: "idle" },
        );
      }
    },
    [submitArbiterBubble, syncPack],
  );

  const handleSoothe = useCallback(() => {
    soothedUntilRef.current = Date.now() + SOOTHE_COOLDOWN_MS;
    setBaseMood(isNightSleepHour() ? "sleep" : "idle");
    const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);
    submitArbiterBubble(
      0,
      { kind: "chat", message: voice.sootheReply, autoHideMs: 4600 },
      { moodOverride: "idle", bounce: true },
    );
  }, [submitArbiterBubble]);

  const handlePoke = useCallback(() => {
    const now = Date.now();
    pokeTimesRef.current = [...pokeTimesRef.current.filter((t) => now - t < 10_000), now];
    const voice = getCharacterVoice(packRef.current.id, packPhrasesRef.current);
    if (pokeTimesRef.current.length >= 3) {
      pokeTimesRef.current = [];
      submitArbiterBubble(
        0,
        {
          kind: "pout",
          message: voice.pokedTooMuch,
          autoHideMs: 7000,
        },
        { moodOverride: "pout", bounce: true },
      );
      return;
    }
    const line = voice.pokes[pokeIndexRef.current % voice.pokes.length];
    pokeIndexRef.current += 1;
    submitArbiterBubble(
      0,
      { kind: "chat", message: line, autoHideMs: 4600 },
      { moodOverride: null, bounce: true },
    );
  }, [submitArbiterBubble]);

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
              await refreshBubblePlacement();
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

  const isLeftEdge = bubblePlacement === "top-right";

  return (
    <div
      className={`w-full h-full flex flex-col justify-end pb-1.5 px-2 relative overflow-hidden ${
        isLeftEdge ? "items-start" : "items-end"
      }`}
    >
      {/* Liquid-Glass Speech Bubble: emerges diagonally upper-left with clean breathing room from chibi silhouette */}
      {bubble && (
        <div
          ref={bubbleRef}
          className={`z-20 flex w-full -mb-2 ${
            isLeftEdge ? "justify-start pl-[88px] pr-1" : "justify-end pl-1 pr-[88px]"
          }`}
        >
          <PetSpeechBubble
            bubble={bubble}
            pack={pack}
            placement={bubblePlacement}
            onClose={() => dismissBubble(true)}
            onClickBody={() => void handleExpand(bubble.itemId)}
            onComplete={(id) => void handleBubbleComplete(id)}
            onSnooze={(id, mins) => void handleBubbleSnooze(id, mins)}
            onOpenDetail={(id) => void handleExpand(id)}
            onSoothe={bubble.kind === "pout" ? handleSoothe : undefined}
            onSignalPrimary={(b) => void handleSignalPrimary(b)}
            onSignalMute={(b, mins) => void handleSignalMute(b, mins)}
            onHoverChange={handleBubbleHover}
          />
        </div>
      )}

      {/* Interactive Chibi Character Body anchored cleanly in bottom-right (or bottom-left when mirrored) */}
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
