import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isTauri } from "./lib/api";
import { DEFAULT_PRISM_PACK, DEFAULT_SETTINGS } from "./lib/demoSeed";
import { syncLiquidGlassFilters } from "./lib/liquidGlass";
import { prefetchMediaBlobUrl } from "./lib/mediaCache";
import type {
  ActionPlaybook,
  ActiveTab,
  AppSettings,
  BootstrapPayload,
  CreateItemInput,
  ItemStatus,
  PetPack,
  ReminderPayload,
} from "./lib/types";
import { TopBar } from "./components/TopBar";
import { SideDock } from "./components/SideDock";
import { RolloverPill } from "./components/RolloverPill";
import { InboxRail } from "./components/InboxRail";
import { TimetableView } from "./components/TimetableView";
import { DailyMatrixView } from "./components/DailyMatrixView";
import { AnalyticsView } from "./components/AnalyticsView";
import { AuditView } from "./components/AuditView";
import { PetStudioView } from "./components/PetStudioView";
import { AnchorDrawer } from "./components/AnchorDrawer";
import { CreateModal } from "./components/CreateModal";
import { FocusWidget } from "./components/FocusWidget";
import { ReminderCard } from "./components/ReminderCard";
import { ToastStack, type ToastItem } from "./components/ToastStack";
import { WallpaperStage } from "./components/WallpaperStage";
import { PetMedia } from "./components/PetMedia";
import { ChevronRight, Database, EyeOff, Plus, Sparkles } from "lucide-react";

function formatElapsedHuman(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export default function App() {
  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [packs, setPacks] = useState<PetPack[]>([DEFAULT_PRISM_PACK]);
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    const q = new URLSearchParams(window.location.search).get("tab") as ActiveTab | null;
    return q && ["timetable", "daily", "analytics", "audit", "studio"].includes(q) ? q : "timetable";
  });
  const [visitedTabs, setVisitedTabs] = useState<Set<ActiveTab>>(() => {
    const q = new URLSearchParams(window.location.search).get("tab") as ActiveTab | null;
    const initial: ActiveTab =
      q && ["timetable", "daily", "analytics", "audit", "studio"].includes(q) ? q : "timetable";
    return new Set([initial]);
  });
  const selectTab = useCallback((next: ActiveTab) => {
    setActiveTab(next);
    setVisitedTabs((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("open"),
  );
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createSlot, setCreateSlot] = useState<{ start?: number; end?: number; daily?: boolean }>({});
  const [rangeDays, setRangeDays] = useState(7);
  const [demoBusy, setDemoBusy] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [activeReminder, setActiveReminder] = useState<ReminderPayload | null>(null);
  const [previewPetMode, setPreviewPetMode] = useState(false);
  const [showcaseMode, setShowcaseMode] = useState(
    () => new URLSearchParams(window.location.search).get("showcase") === "1",
  );
  const [mainVisible, setMainVisible] = useState(() =>
    typeof document !== "undefined" ? !document.hidden : true,
  );
  const [focusPause, setFocusPause] = useState<{
    sessionId: string | null;
    paused: boolean;
    pausedTotalMs: number;
    pausedAtMs: number | null;
  }>({ sessionId: null, paused: false, pausedTotalMs: 0, pausedAtMs: null });
  const focusPauseRef = useRef(focusPause);
  focusPauseRef.current = focusPause;
  const activeFocusRef = useRef<BootstrapPayload["active_focus"]>(null);
  const [sysWallpaper, setSysWallpaper] = useState<string | null>(null);
  const refreshInflightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const refreshDebounceRef = useRef<number | null>(null);
  const settingsSaveTimerRef = useRef<number | null>(null);
  const lastLocalMutationAtRef = useRef(0);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const bootItemsRef = useRef<BootstrapPayload["items"]>([]);

  const pushToast = useCallback(
    (kind: ToastItem["kind"], message: string, onUndo?: () => void) => {
      const id = `t-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message, onUndo }]);
      if (kind !== "error") {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((x) => x.id !== id));
        }, 4200);
      }
    },
    [],
  );

  const markLocalMutation = useCallback(() => {
    lastLocalMutationAtRef.current = performance.now();
  }, []);

  const refresh = useCallback(async () => {
    if (refreshInflightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshInflightRef.current = true;
    try {
      const data = await api.getBootstrap();
      setBoot(data);
    } catch (err) {
      pushToast("error", `加载数据失败：${String(err)}`);
    } finally {
      refreshInflightRef.current = false;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        window.setTimeout(() => {
          void refresh();
        }, 20);
      }
    }
  }, [pushToast]);

  const scheduleRemoteRefresh = useCallback(() => {
    if (refreshDebounceRef.current !== null) {
      window.clearTimeout(refreshDebounceRef.current);
    }
    refreshDebounceRef.current = window.setTimeout(() => {
      refreshDebounceRef.current = null;
      void refresh();
    }, 45);
  }, [refresh]);

  useEffect(() => {
    refresh();
    api.listPacks().then((list) => {
      setPacks(list);
      // In local preview or when user installed local packs, support ?pack=<id>&theme=<t>&tab=<tab>&glass=<g>
      const params = new URLSearchParams(window.location.search);
      const qPack = params.get("pack");
      const qTheme = params.get("theme");
      const qTab = params.get("tab") as ActiveTab | null;
      const qGlass = params.get("glass") as AppSettings["glass_intensity"] | null;
      const qBlur = params.get("blur");
      const qPure = params.get("pure");
      const qOpen = params.get("open");
      if (qTab && ["timetable", "daily", "analytics", "audit", "studio"].includes(qTab)) {
        selectTab(qTab);
      }
      if (qOpen) setSelectedId(qOpen);
      if (qPack || qTheme || qGlass || qBlur !== null || qPure) {
        api.getBootstrap().then((b) => {
          const next = { ...b.settings };
          if (qPack && list.some((x) => x.id === qPack)) {
            const pk = list.find((x) => x.id === qPack)!;
            next.active_pack_id = pk.id;
            next.active_bg_id = pk.backgrounds[0]?.id ?? null;
          }
          if (qTheme === "daylight" || qTheme === "obsidian") next.theme = qTheme;
          if (qGlass === "matte" || qGlass === "subtle" || qGlass === "liquid") {
            next.glass_intensity = qGlass;
            if (qBlur === null) {
              next.glass_blur = qGlass === "matte" ? 20 : qGlass === "liquid" ? 2 : 9;
            }
          }
          if (qBlur !== null) {
            const parsedBlur = Number.parseFloat(qBlur);
            if (Number.isFinite(parsedBlur)) {
              next.glass_blur = Math.max(0, Math.min(24, parsedBlur));
            }
          }
          if (qPure === "1") next.pure_mode = true;
          if (qPure === "0") next.pure_mode = false;
          api.updateSettings(next).then((saved) =>
            setBoot((prev) => (prev ? { ...prev, settings: saved } : prev)),
          );
        });
      }
    });
    if (isTauri()) {
      api.getWallpaper().then((wp) => {
        if (wp.data_url) setSysWallpaper(wp.data_url);
      });
    }
  }, [refresh, selectTab]);

  const reloadPacks = useCallback(async () => {
    const list = await api.listPacks();
    setPacks(list);
    await refresh();
  }, [refresh]);

  // Listen to real-time IPC events from Rust (CLI mutations, reminders, window visibility, pack changes)
  useEffect(() => {
    if (!isTauri()) return;
    const unsubs: Array<() => void> = [];
    import("@tauri-apps/api/event").then(async ({ listen }) => {
      unsubs.push(
        await listen("vetrobox://packs-changed", () => {
          void reloadPacks();
        }),
      );
      unsubs.push(
        await listen<{ actor?: string; message?: string }>("vetrobox://db-changed", (ev) => {
          const isRecentSelfEcho = performance.now() - lastLocalMutationAtRef.current < 650;
          if (!isRecentSelfEcho) {
            scheduleRemoteRefresh();
          }
          if (ev.payload?.message && ev.payload.actor !== "manual") {
            pushToast("info", ev.payload.message);
          }
        }),
      );
      unsubs.push(
        await listen<ReminderPayload>("vetrobox://reminder", (ev) => {
          if (ev.payload.tier === "portrait_card") {
            setActiveReminder(ev.payload);
          } else {
            pushToast("info", `提醒：${ev.payload.title} · ${ev.payload.subtitle}`);
          }
        }),
      );
      unsubs.push(
        await listen<boolean>("vetrobox://main-visible", (ev) => {
          setMainVisible(Boolean(ev.payload));
        }),
      );
      unsubs.push(
        await listen<string>("vetrobox://focus-item", (ev) => {
          const id = String(ev.payload || "").trim();
          if (id) {
            setActiveTab("timetable");
            setSelectedId(id);
          }
        }),
      );
    });
    return () => {
      if (refreshDebounceRef.current !== null) window.clearTimeout(refreshDebounceRef.current);
      unsubs.forEach((fn) => fn());
    };
  }, [scheduleRemoteRefresh, pushToast, reloadPacks]);

  // Global keyboard shortcuts (Esc exits Pure Wallpaper Showcase; N creates new task)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && showcaseMode) {
        e.preventDefault();
        setShowcaseMode(false);
        return;
      }
      if (
        !showcaseMode &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "n" &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        setCreateSlot({ daily: false });
        setCreateOpen(true);
      }
    };
    const onVis = () => setMainVisible(!document.hidden);
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [showcaseMode]);

  const settings = boot?.settings ?? DEFAULT_SETTINGS;
  settingsRef.current = settings;
  bootItemsRef.current = boot?.items ?? [];
  activeFocusRef.current = boot?.active_focus ?? null;

  // Keep pause tracking scoped cleanly to the active focus session id
  const activeFocusId = boot?.active_focus?.id ?? null;
  useEffect(() => {
    setFocusPause((prev) => {
      if (prev.sessionId === activeFocusId) return prev;
      return { sessionId: activeFocusId, paused: false, pausedTotalMs: 0, pausedAtMs: null };
    });
  }, [activeFocusId]);
  const effectiveTheme: "obsidian" | "daylight" = (() => {
    const qTheme = new URLSearchParams(window.location.search).get("theme");
    if (!boot && (qTheme === "daylight" || qTheme === "obsidian")) return qTheme;
    return settings.theme === "system"
      ? window.matchMedia?.("(prefers-color-scheme: light)").matches
        ? "daylight"
        : "obsidian"
      : settings.theme;
  })();

  const activePack = useMemo(
    () => packs.find((p) => p.id === settings.active_pack_id) ?? packs[0] ?? DEFAULT_PRISM_PACK,
    [packs, settings.active_pack_id],
  );

  // Sync architectural theme, continuous glass blur sheen, and panel translucency (bg_opacity)
  const effectiveGlassBlur = Math.max(
    0,
    Math.min(24, Number.isFinite(settings.glass_blur) ? settings.glass_blur : 9),
  );
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = effectiveTheme;
    syncLiquidGlassFilters();
    const t = Math.max(0.18, Math.min(0.96, settings.bg_opacity));
    const basePanel =
      effectiveTheme === "daylight" ? 0.94 - t * 0.30 : 0.91 - t * 0.41;
    const panelAlpha = Math.max(0.42, Math.min(0.90, basePanel));
    const drawerAlpha = Math.min(
      0.92,
      panelAlpha + (effectiveTheme === "daylight" ? 0.12 : 0.15),
    );
    const barAlpha = Math.min(0.92, panelAlpha + 0.11);
    // Subtle sheen responds smoothly to blur without shifting overall panel brightness
    const blurNorm = effectiveGlassBlur / 24;
    const sheenOpacity =
      effectiveTheme === "daylight"
        ? 0.32 - blurNorm * 0.24
        : 0.26 - blurNorm * 0.20;
    root.style.setProperty("--glass-panel-alpha", panelAlpha.toFixed(3));
    root.style.setProperty("--glass-drawer-alpha", drawerAlpha.toFixed(3));
    root.style.setProperty("--glass-bar-alpha", barAlpha.toFixed(3));
    root.style.setProperty("--sheen-opacity", sheenOpacity.toFixed(3));
  }, [effectiveTheme, effectiveGlassBlur, settings.bg_opacity]);

  const patchSettings = useCallback(
    (patch: Partial<AppSettings>, immediate = false) => {
      const next: AppSettings = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setBoot((prev) => (prev ? { ...prev, settings: next } : prev));

      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
      }

      const persist = async () => {
        const latest = settingsRef.current;
        try {
          await api.updateSettings(latest);
        } catch (err) {
          pushToast("error", `保存设置失败：${String(err)}`);
          void refresh();
        }
      };

      const isSliderOnly =
        !immediate &&
        Object.keys(patch).every((k) => k === "glass_blur" || k === "bg_opacity");
      if (isSliderOnly) {
        settingsSaveTimerRef.current = window.setTimeout(() => {
          settingsSaveTimerRef.current = null;
          void persist();
        }, 180);
      } else {
        void persist();
      }
    },
    [pushToast, refresh],
  );

  useEffect(() => {
    return () => {
      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
      }
    };
  }, []);

  const handleUndo = useCallback(
    async (txId?: string) => {
      try {
        markLocalMutation();
        const e = await api.undo(txId);
        await refresh();
        pushToast("info", `已撤回：${e.summary}`);
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleCreate = useCallback(
    async (input: CreateItemInput) => {
      try {
        markLocalMutation();
        const created = await api.createItem(input);
        await refresh();
        pushToast("success", `已创建「${created.title}」`, () => void handleUndo());
      } catch (err) {
        pushToast("error", `创建失败：${String(err)}`);
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleComplete = useCallback(
    async (id: string, note?: string) => {
      try {
        markLocalMutation();
        const done = await api.completeItem(id, note);
        await refresh();
        pushToast("success", `已完成「${done.title}」`, () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleSkip = useCallback(
    async (id: string, reason: string) => {
      try {
        markLocalMutation();
        const sk = await api.skipItem(id, reason);
        await refresh();
        pushToast("info", `已跳过「${sk.title}」（已保留记录）`, () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        markLocalMutation();
        const rm = await api.deleteItem(id);
        setSelectedId((cur) => (cur === id ? null : cur));
        await refresh();
        pushToast("info", `已删除「${rm.title}」`, () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleSettleDaily = useCallback(
    async (
      itemId: string,
      logicalDate: string,
      status: ItemStatus,
      skipReason?: string,
    ) => {
      try {
        markLocalMutation();
        await api.settleDaily(itemId, logicalDate, status, undefined, skipReason);
        await refresh();
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleUpdatePlaybook = useCallback(
    async (id: string, playbook: ActionPlaybook) => {
      try {
        markLocalMutation();
        await api.updateItem(id, { playbook });
        await refresh();
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleScheduleDrop = useCallback(
    async (itemId: string, startMs: number, endMs: number | null) => {
      try {
        markLocalMutation();
        await api.updateItem(itemId, {
          time_kind: endMs ? "fixed" : "open_day",
          start_at: startMs,
          end_at: endMs,
        });
        await refresh();
        pushToast("success", "已更新日程时间", () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleResizeItem = useCallback(
    async (itemId: string, newEndMs: number) => {
      try {
        markLocalMutation();
        await api.updateItem(itemId, { end_at: newEndMs });
        await refresh();
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleStartFocus = useCallback(
    async (itemId?: string | null) => {
      try {
        markLocalMutation();
        const session = await api.startFocus(itemId ?? null, "stopwatch", null);
        setFocusPause({
          sessionId: session.id,
          paused: false,
          pausedTotalMs: 0,
          pausedAtMs: null,
        });
        await refresh();
        const itemTitle = itemId
          ? bootItemsRef.current.find((i) => i.id === itemId)?.title
          : undefined;
        pushToast("info", itemTitle ? `已开始计时：${itemTitle}` : "已开始计时");
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleToggleFocusPause = useCallback(() => {
    const cur = activeFocusRef.current;
    if (!cur) return;
    const now = Date.now();
    setFocusPause((prev) => {
      if (prev.sessionId !== cur.id) {
        return { sessionId: cur.id, paused: true, pausedTotalMs: 0, pausedAtMs: now };
      }
      if (!prev.paused) {
        return { ...prev, paused: true, pausedAtMs: now };
      }
      const delta = prev.pausedAtMs !== null ? Math.max(0, now - prev.pausedAtMs) : 0;
      return {
        sessionId: cur.id,
        paused: false,
        pausedTotalMs: prev.pausedTotalMs + delta,
        pausedAtMs: null,
      };
    });
  }, []);

  const handleStopFocus = useCallback(
    async (completed: boolean) => {
      try {
        markLocalMutation();
        const cur = activeFocusRef.current;
        const fp = focusPauseRef.current;
        let elapsedSec: number | null = null;
        if (cur) {
          const now = Date.now();
          const pausedMs =
            fp.sessionId === cur.id
              ? fp.pausedTotalMs +
                (fp.paused && fp.pausedAtMs !== null ? Math.max(0, now - fp.pausedAtMs) : 0)
              : 0;
          elapsedSec = Math.max(0, Math.floor((now - cur.started_at - pausedMs) / 1000));
        }
        const s = await api.stopFocus(completed, undefined, elapsedSec);
        setFocusPause({ sessionId: null, paused: false, pausedTotalMs: 0, pausedAtMs: null });
        await refresh();
        if (s) {
          pushToast(
            completed ? "success" : "info",
            completed ? `已记录用时 ${formatElapsedHuman(s.elapsed_sec)}` : "已取消本次计时",
          );
        }
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleSeedDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      markLocalMutation();
      const res = await api.seedDemoData();
      await refresh();
      pushToast("success", `已载入 ${res.items_created} 条示例数据`);
    } catch (err) {
      pushToast("error", `载入示例数据失败：${String(err)}`);
    } finally {
      setDemoBusy(false);
    }
  }, [markLocalMutation, refresh, pushToast]);

  const handleClearDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      markLocalMutation();
      const removed = await api.clearDemoData();
      setSelectedId((cur) => {
        if (!cur) return null;
        const found = bootItemsRef.current.find((i) => i.id === cur);
        return found?.tags.some((t) => t.toLowerCase() === "demo") ? null : cur;
      });
      await refresh();
      pushToast(
        "info",
        removed > 0 ? `已清空 ${removed} 条示例数据` : "当前没有示例数据",
      );
    } catch (err) {
      pushToast("error", `清空示例数据失败：${String(err)}`);
    } finally {
      setDemoBusy(false);
    }
  }, [markLocalMutation, refresh, pushToast]);

  const handleCollapseToPet = useCallback(async () => {
    if (isTauri()) {
      await api.collapseToPet();
    } else {
      setPreviewPetMode(true);
    }
  }, []);

  const handleExpandPreview = useCallback(() => {
    setPreviewPetMode(false);
  }, []);

  const handleRangeChange = useCallback(
    async (days: number) => {
      setRangeDays(days);
      try {
        const rep = await api.getAnalytics(days);
        setBoot((prev) => (prev ? { ...prev, analytics: rep } : prev));
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [pushToast],
  );

  const handleToggleSelectItem = useCallback((id: string) => {
    setSelectedId((cur) => (cur === id ? null : id));
  }, []);

  const handleSelectItemDirect = useCallback((id: string) => {
    setSelectedId(id);
  }, []);

  const handleToggleRail = useCallback(() => {
    setRailCollapsed((v) => !v);
  }, []);

  const handleToggleDailySidebar = useCallback(
    (itemId: string, ld: string, done: boolean) => {
      void handleSettleDaily(itemId, ld, done ? "pending" : "completed");
    },
    [handleSettleDaily],
  );

  const handleQuickAddInbox = useCallback(
    (title: string) => {
      void handleCreate({ title, time_kind: "inbox", source: { agent: "manual" } });
    },
    [handleCreate],
  );

  const handleCreateAtSlot = useCallback((start: number, end: number) => {
    setCreateSlot({ start, end, daily: false });
    setCreateOpen(true);
  }, []);

  const handleOpenCreateDaily = useCallback(() => {
    setCreateSlot({ daily: true });
    setCreateOpen(true);
  }, []);

  const handleStudioNotify = useCallback(
    (m: string) => pushToast("success", m),
    [pushToast],
  );

  const handleTestReminderCard = useCallback(() => {
    setActiveReminder({
      item_id: bootItemsRef.current[0]?.id ?? "",
      title: "续费个人域名与 DNS 解析核对",
      subtitle: "演示提醒效果 · 包含 3 个步骤和费用备注",
      tier: "portrait_card",
      agent: "claude",
      has_detail: true,
    });
  }, []);

  const handleCopyReview = useCallback(async () => {
    if (!boot) return;
    const summary = {
      range_days: rangeDays,
      logical_today: boot.analytics.logical_today,
      completed_vs_total: [boot.analytics.completed_items, boot.analytics.total_items],
      daily_completion_rate_pct: boot.analytics.daily_completion_rate,
      best_active_streak: boot.analytics.best_active_streak,
      total_focus_min: boot.analytics.total_focus_min,
      avg_procrastination_min: boot.analytics.avg_procrastination_min,
      by_agent: boot.analytics.by_agent,
      skip_reasons: boot.analytics.skip_reasons,
    };
    const text = `以下是 VetroBox 近 ${rangeDays} 天的任务与用时统计：\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\``;
    await navigator.clipboard.writeText(text);
    pushToast("success", "已复制统计摘要");
  }, [boot, rangeDays, pushToast]);

  const selectedItem = useMemo(
    () => boot?.items.find((i) => i.id === selectedId) ?? null,
    [boot?.items, selectedId],
  );

  const hasDemoItems = useMemo(
    () => Boolean(boot?.items.some((i) => i.tags.some((t) => t.toLowerCase() === "demo"))),
    [boot?.items],
  );

  const activeBg = useMemo(() => {
    if (settings.pure_mode) return null;
    return (
      activePack.backgrounds.find((b) => b.id === settings.active_bg_id) ??
      activePack.backgrounds[0] ??
      null
    );
  }, [settings.pure_mode, settings.active_bg_id, activePack]);

  const activeBgUrl = useMemo(() => {
    if (settings.pure_mode) return null;
    return activeBg?.url ?? sysWallpaper ?? null;
  }, [settings.pure_mode, activeBg, sysWallpaper]);

  const activeBgVideoUrl = useMemo(() => {
    if (settings.pure_mode || settings.breath_mode === "off") return null;
    return activeBg?.videoUrl ?? null;
  }, [settings.pure_mode, settings.breath_mode, activeBg]);

  const activeBgPosition = activeBg?.objectPosition || "72% center";

  // Quietly warm other local packs' 2K video blobs into RAM after startup (0ms switch latency!)
  useEffect(() => {
    if (settings.pure_mode || settings.breath_mode === "off" || packs.length <= 1) return;
    let alive = true;
    const urls = packs
      .flatMap((p) => p.backgrounds.map((b) => b.videoUrl))
      .filter((u): u is string => Boolean(u) && u !== activeBgVideoUrl);
    if (urls.length === 0) return;

    const timer = window.setTimeout(async () => {
      for (const u of urls) {
        if (!alive) break;
        await prefetchMediaBlobUrl(u);
        await new Promise((r) => window.setTimeout(r, 900));
      }
    }, 2200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [packs, settings.pure_mode, settings.breath_mode, activeBgVideoUrl]);

  const wallpaperPacks = useMemo(
    () => packs.filter((p) => p.backgrounds.length > 0),
    [packs],
  );

  const handleEnterShowcase = useCallback(() => {
    if (settingsRef.current.pure_mode) {
      void patchSettings({ pure_mode: false });
    }
    setShowcaseMode(true);
  }, [patchSettings]);

  const handleCycleShowcasePack = useCallback(() => {
    if (wallpaperPacks.length <= 1) return;
    const idx = wallpaperPacks.findIndex((p) => p.id === activePack.id);
    const next = wallpaperPacks[(idx + 1) % wallpaperPacks.length];
    void patchSettings({
      active_pack_id: next.id,
      active_bg_id: next.backgrounds[0]?.id ?? null,
      pure_mode: false,
    });
  }, [wallpaperPacks, activePack.id, patchSettings]);

  // Keep live wallpaper playing smoothly while main window is visible; pause only when hidden/pet/off
  const allowBgVideoPlay =
    Boolean(activeBgVideoUrl) &&
    mainVisible &&
    !previewPetMode &&
    !settings.pure_mode &&
    settings.breath_mode !== "off";

  const rolloverHhmm = `${String(settings.rollover_hour).padStart(2, "0")}:${String(
    settings.rollover_minute,
  ).padStart(2, "0")}`;

  // Browser preview minimized desktop-pet simulation
  if (previewPetMode) {
    return (
      <div
        className="w-full h-full relative flex items-end justify-end p-10"
        style={{ background: "var(--bg-veil-pure)" }}
      >
        <div className="fixed top-6 left-1/2 -translate-x-1/2 lg-pill px-4 py-2 rounded-full text-[13px] text-[var(--text-secondary)]">
          已切至桌宠预览态 · 单击右下角角色切回工作台
        </div>
        <button
          type="button"
          onClick={handleExpandPreview}
          className="group relative flex flex-col items-center cursor-pointer bg-transparent border-none p-0"
        >
          <div className="lg-popover px-3 py-1.5 rounded-2xl text-[12px] text-[var(--text-primary)] mb-1.5 whitespace-nowrap">
            <Sparkles className="w-3 h-3 inline mr-1 text-[var(--accent)]" />
            切回 VetroBox
          </div>
          <div className="flex flex-col items-center transition-transform group-hover:scale-105">
            <div className={activePack.chibiVideoUrl ? "" : "pet-idle-bob"}>
              <PetMedia
                videoUrl={activePack.chibiVideoUrl}
                imageUrl={activePack.chibiUrl}
                alt={activePack.name}
                active={previewPetMode}
                width={144}
                height={156}
                orbSize={98}
              />
            </div>
            <div
              aria-hidden="true"
              className="w-[88px] h-[14px] -mt-2.5 pointer-events-none"
              style={{
                background:
                  "radial-gradient(ellipse at center, rgba(0,0,0,0.34) 0%, rgba(0,0,0,0) 70%)",
              }}
            />
          </div>
        </button>
      </div>
    );
  }

  return (
    <div
      className="window-shell relative w-full h-full flex flex-col overflow-hidden"
      style={{ background: "var(--bg-base)" }}
    >
      {/* LAYER 0: Single-Canvas Unified Wallpaper & Continuous Optical-Blur Engine */}
      <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none select-none">
        <WallpaperStage
          imageUrl={activeBgUrl}
          videoUrl={activeBgVideoUrl}
          objectPosition={activeBgPosition}
          pureMode={settings.pure_mode}
          showcaseMode={showcaseMode}
          playVideo={allowBgVideoPlay}
          theme={effectiveTheme}
          glassBlurPx={effectiveGlassBlur}
        />
      </div>

      {showcaseMode ? (
        <>
          {/* Full-bleed draggable backdrop — double-click or Esc restores workbench immediately */}
          <div
            className="tauri-drag absolute inset-0 z-10 cursor-default"
            onDoubleClick={() => setShowcaseMode(false)}
          />
          <div className="tauri-no-drag fixed top-4 right-5 z-30 flex items-center gap-1.5 opacity-80 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200">
            <div className="rounded-full h-9 px-1.5 flex items-center gap-1 bg-[#0e1015]/82 border border-white/18 shadow-[0_10px_28px_-10px_rgba(0,0,0,0.65)]">
              {wallpaperPacks.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handleCycleShowcasePack}
                    className="h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[12px] font-medium text-white/92 hover:text-white hover:bg-white/12 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <span>{activePack.name}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-white/75" />
                  </button>
                  <span className="w-px h-3.5 bg-white/20" />
                </>
              )}
              <button
                type="button"
                aria-label="退出纯享壁纸"
                onClick={() => setShowcaseMode(false)}
                className="h-7 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-white hover:bg-white/12 cursor-pointer whitespace-nowrap transition-colors"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>退出纯享</span>
                <span className="text-[11px] font-mono text-white/80">Esc</span>
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* LAYER 1: Airy Minimal Window Header */}
          <TopBar
            onCollapseToPet={handleCollapseToPet}
            onEnterShowcase={handleEnterShowcase}
            leftExtra={
              boot ? (
                <RolloverPill
                  rollover={boot.rollover}
                  rolloverHhmm={rolloverHhmm}
                  onRetroCheckin={(id, d) => handleSettleDaily(id, d, "completed")}
                  onSkipDaily={(id, d, reason) => handleSettleDaily(id, d, "skipped", reason)}
                  onMissDaily={(id, d) => handleSettleDaily(id, d, "missed")}
                  onCompleteOverdue={(id) => handleComplete(id)}
                  onDeferTomorrow={async (id) => {
                    markLocalMutation();
                    await api.deferItem(id, null, Date.now() + 24 * 3_600_000);
                    await refresh();
                    pushToast("info", "已顺延截止时间至明天");
                  }}
                  onOpenItem={(id) => {
                    setSelectedId(id);
                    selectTab("timetable");
                  }}
                />
              ) : null
            }
          />

      {/* Optional Empty-State Action Bar when ledger has zero items (never overwrites real tasks) */}
      {boot && boot.items.length === 0 && (
        <div className="relative z-20 px-4 pt-1 pb-0.5 flex items-center justify-center">
          <div
            data-glass-region="empty-pill"
            className="lg-pill anim-drawer rounded-full pl-4 pr-1.5 py-1.5 flex items-center gap-3 text-[12px] flex-wrap justify-center"
          >
            <span className="text-[var(--text-secondary)] flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
              还没有任务，可以载入示例数据看看效果，或直接新建一条
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={demoBusy}
                onClick={handleSeedDemo}
                className="h-7 px-3 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                载入示例数据
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreateSlot({ daily: activeTab === "daily" });
                  setCreateOpen(true);
                }}
                className="h-7 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                新建任务
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LAYER 3: Main Workbench Workspace — Left Vertical Dock + Spacious Content */}
      <main className="relative z-10 flex-1 min-h-0 px-5 pt-0.5 pb-4 flex gap-3.5 overflow-hidden">
        <SideDock
          activeTab={activeTab}
          onTabChange={selectTab}
          settings={settings}
          onPatchSettings={patchSettings}
          packs={packs}
          activePack={activePack}
          onOpenCreate={() => {
            setCreateSlot({ daily: activeTab === "daily" });
            setCreateOpen(true);
          }}
          onToggleFocus={() => {
            if (boot?.active_focus) handleStopFocus(true);
            else handleStartFocus(selectedId);
          }}
          focusRunning={Boolean(boot?.active_focus)}
          unsettledBadge={boot?.rollover.unsettled_occurrences.length ?? 0}
        />

        {!boot ? (
          <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--text-muted)]">
            正在加载…
          </div>
        ) : (
          <>
            {visitedTabs.has("timetable") && (
              <div
                className={
                  activeTab === "timetable"
                    ? "tab-pane flex-1 min-w-0 min-h-0 flex gap-3.5"
                    : "hidden"
                }
              >
                <InboxRail
                  items={boot.items}
                  dailies={boot.dailies}
                  logicalToday={boot.rollover.logical_today}
                  selectedId={selectedId}
                  collapsed={railCollapsed}
                  onToggleCollapse={handleToggleRail}
                  onSelectItem={handleToggleSelectItem}
                  onCompleteItem={handleComplete}
                  onToggleDaily={handleToggleDailySidebar}
                  onQuickAddInbox={handleQuickAddInbox}
                />
                <TimetableView
                  items={boot.items}
                  selectedId={selectedId}
                  activeFocusItemId={boot.active_focus?.item_id ?? null}
                  onSelectItem={handleToggleSelectItem}
                  onScheduleDrop={handleScheduleDrop}
                  onResizeItem={handleResizeItem}
                  onCreateAtSlot={handleCreateAtSlot}
                  onStartFocus={handleStartFocus}
                />
                {/* Modest right gallery peek on wide monitors — zero excessive empty void */}
                {!selectedItem && activeBgUrl && !settings.pure_mode && (
                  <div
                    aria-hidden="true"
                    className="hidden xl:block w-[72px] 2xl:w-[104px] shrink-0 pointer-events-none select-none"
                  />
                )}
              </div>
            )}

            {visitedTabs.has("daily") && (
              <div
                className={
                  activeTab === "daily"
                    ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                    : "hidden"
                }
              >
                <DailyMatrixView
                  dailies={boot.dailies}
                  occurrences={boot.occurrences}
                  logicalToday={boot.rollover.logical_today}
                  rolloverHhmm={rolloverHhmm}
                  onSettle={handleSettleDaily}
                  onSelectItem={handleSelectItemDirect}
                  onOpenCreateDaily={handleOpenCreateDaily}
                />
              </div>
            )}

            {visitedTabs.has("analytics") && (
              <div
                className={
                  activeTab === "analytics"
                    ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                    : "hidden"
                }
              >
                <AnalyticsView
                  report={boot.analytics}
                  rangeDays={rangeDays}
                  onChangeRange={handleRangeChange}
                  onCopyReviewPrompt={handleCopyReview}
                />
              </div>
            )}

            {visitedTabs.has("audit") && (
              <div
                className={
                  activeTab === "audit"
                    ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                    : "hidden"
                }
              >
                <AuditView
                  entries={boot.audit}
                  onUndo={handleUndo}
                  onSelectItem={handleSelectItemDirect}
                />
              </div>
            )}

            {visitedTabs.has("studio") && (
              <div
                className={
                  activeTab === "studio"
                    ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                    : "hidden"
                }
              >
                <PetStudioView
                  active={activeTab === "studio"}
                  packs={packs}
                  activePack={activePack}
                  settings={settings}
                  packsDir={boot.packs_dir}
                  hasDemoItems={hasDemoItems}
                  demoBusy={demoBusy}
                  onPatchSettings={patchSettings}
                  onReloadPacks={reloadPacks}
                  onNotify={handleStudioNotify}
                  onError={(m) => pushToast("error", m)}
                  onTestReminderCard={handleTestReminderCard}
                  onCollapseToPet={handleCollapseToPet}
                  onSeedDemo={handleSeedDemo}
                  onClearDemo={handleClearDemo}
                />
              </div>
            )}

            {/* Right Slide-in Optional Human Action Anchor Drawer */}
            <AnchorDrawer
              item={selectedItem}
              activeFocusItemId={boot.active_focus?.item_id ?? null}
              focusPaused={
                Boolean(boot.active_focus) &&
                focusPause.sessionId === boot.active_focus?.id &&
                focusPause.paused
              }
              onClose={() => setSelectedId(null)}
              onUpdatePlaybook={handleUpdatePlaybook}
              onComplete={handleComplete}
              onReopen={async (id) => {
                markLocalMutation();
                await api.updateItem(id, { status: "pending" });
                await refresh();
              }}
              onSkip={handleSkip}
              onDelete={handleDelete}
              onSaveNote={async (id, note) => {
                markLocalMutation();
                await api.updateItem(id, { completion_note: note });
                await refresh();
                pushToast("success", "已保存备注");
              }}
              onStartFocus={(id) => handleStartFocus(id)}
              onToggleFocusPause={handleToggleFocusPause}
              onCopySuccess={(msg) => pushToast("info", msg)}
            />
          </>
        )}
      </main>

      {/* Modals & Floating Widgets */}
      <CreateModal
        open={createOpen}
        defaultStartMs={createSlot.start}
        defaultEndMs={createSlot.end}
        defaultDaily={createSlot.daily}
        onClose={() => setCreateOpen(false)}
        onSubmit={handleCreate}
      />

      {boot?.active_focus && (
        <FocusWidget
          session={boot.active_focus}
          itemTitle={boot.items.find((i) => i.id === boot.active_focus?.item_id)?.title}
          paused={focusPause.sessionId === boot.active_focus.id && focusPause.paused}
          pausedTotalMs={
            focusPause.sessionId === boot.active_focus.id ? focusPause.pausedTotalMs : 0
          }
          pausedAtMs={
            focusPause.sessionId === boot.active_focus.id ? focusPause.pausedAtMs : null
          }
          onTogglePause={handleToggleFocusPause}
          onStop={handleStopFocus}
        />
      )}

      <ReminderCard
        reminder={activeReminder}
        pack={activePack}
        onDismiss={() => setActiveReminder(null)}
        onComplete={(id) => handleComplete(id)}
        onSnooze={async (id, mins) => {
          markLocalMutation();
          await api.deferItem(id, null, Date.now() + mins * 60_000);
          await refresh();
          pushToast("info", `已推迟提醒 ${mins >= 60 ? `${mins / 60} 小时` : `${mins} 分钟`}`);
        }}
        onOpenDetail={(id) => setSelectedId(id)}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
      />
        </>
      )}
    </div>
  );
}
