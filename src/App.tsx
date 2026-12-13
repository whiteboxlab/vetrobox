import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isTauri } from "./lib/api";
import { DEFAULT_PRISM_PACK, DEFAULT_SETTINGS } from "./lib/demoSeed";
import { syncLiquidGlassFilters } from "./lib/liquidGlass";
import { prefetchMediaBlobUrl } from "./lib/mediaCache";
import {
  createSettingsSyncGuard,
  isAppSettingsPayload,
  resolveActivePackSafely,
} from "./lib/petPackSync";
import { shouldShowWelcomeOnboarding } from "./lib/onboardingLogic";
import type {
  ActionPlaybook,
  ActiveTab,
  AiIntegrationStatus,
  AppSettings,
  BootstrapPayload,
  CreateItemInput,
  DemoPreviewSummary,
  FocusSession,
  Item,
  ItemStatus,
  ModuleNotifyLevel,
  PetPack,
  RegistryPackEntry,
  ReminderPayload,
  SignalAction,
  SignalActionType,
  SignalRecord,
  TaskEffort,
  TimeKind,
  TransientNotice,
  UpdateIdeaInput,
} from "./lib/types";
import { getAgentStyle } from "./lib/agentMeta";
import { hasConnectedAi } from "./lib/aiClientSort";
import { syncAgentRegistryFromBackend } from "./lib/agentRegistry";
import { defaultTodayDueMs } from "./lib/dateUtils";
import {
  computeSessionElapsedSec,
  findFocusSessionForItem,
  formatElapsedHuman,
  normalizeActiveFocuses,
} from "./lib/timerLogic";
import { TopBar } from "./components/TopBar";
import { SideDock } from "./components/SideDock";
import { TimetableView } from "./components/TimetableView";
import { PlanView, type PlanSubTab } from "./components/PlanView";
import { IdeasView } from "./components/IdeasView";
import { AnalyticsView } from "./components/AnalyticsView";
import { PetStudioView, type SettingsSubPage } from "./components/PetStudioView";
import { SubWorkbenchStage } from "./components/SubWorkbenchStage";
import { AnchorDrawer } from "./components/AnchorDrawer";
import { ExtensionsView } from "./components/ExtensionsView";
import { CreateModal } from "./components/CreateModal";
import { CloseChoiceModal, type CloseChoice } from "./components/CloseChoiceModal";
import { DemoConfirmModal } from "./components/DemoConfirmModal";
import { WelcomeOnboardingModal } from "./components/WelcomeOnboardingModal";
import { IdeaDrawer } from "./components/IdeaDrawer";
import { FocusWidget } from "./components/FocusWidget";
import { ReminderCard } from "./components/ReminderCard";
import { ToastStack, type ToastAction, type ToastItem } from "./components/ToastStack";
import { WallpaperStage } from "./components/WallpaperStage";
import { PetMedia } from "./components/PetMedia";
import { ChevronRight, Database, EyeOff, Plus, Radio, Sparkles } from "lucide-react";

interface CachedBootWallpaper {
  imageUrl: string | null;
  videoUrl: string | null;
  objectPosition: string;
  pureMode: boolean;
  theme: "obsidian" | "daylight";
}

const BOOT_WALLPAPER_CACHE_KEY = "vb_boot_wallpaper_v1";

function loadCachedBootWallpaper(): CachedBootWallpaper | null {
  try {
    const raw = window.localStorage.getItem(BOOT_WALLPAPER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedBootWallpaper>;
    return {
      imageUrl: typeof parsed.imageUrl === "string" ? parsed.imageUrl : null,
      videoUrl: typeof parsed.videoUrl === "string" ? parsed.videoUrl : null,
      objectPosition:
        typeof parsed.objectPosition === "string" && parsed.objectPosition
          ? parsed.objectPosition
          : "72% center",
      pureMode: Boolean(parsed.pureMode),
      theme: parsed.theme === "daylight" ? "daylight" : "obsidian",
    };
  } catch {
    return null;
  }
}

function parseInitialTab(): {
  tab: ActiveTab;
  planSub: PlanSubTab;
  settingsSub: SettingsSubPage;
} {
  const params = new URLSearchParams(window.location.search);
  const q = params.get("tab");
  const sub = params.get("sub");
  if (q === "daily") return { tab: "plan", planSub: "habits", settingsSub: "home" };
  if (q === "plan") {
    const pSub: PlanSubTab =
      sub === "backlog" || sub === "week" ? sub : "habits";
    return { tab: "plan", planSub: pSub, settingsSub: "home" };
  }
  if (q === "ideas") return { tab: "ideas", planSub: "habits", settingsSub: "home" };
  if (q === "extensions") {
    if (sub === "ai") return { tab: "studio", planSub: "habits", settingsSub: "ai" };
    return { tab: "extensions", planSub: "habits", settingsSub: "home" };
  }
  if (q === "studio" || q === "settings") {
    const sSub: SettingsSubPage =
      sub === "appearance" || sub === "ai" || sub === "reminders" ? sub : "home";
    return { tab: "studio", planSub: "habits", settingsSub: sSub };
  }
  if (q === "analytics" || q === "timetable") {
    return { tab: q, planSub: "habits", settingsSub: "home" };
  }
  return { tab: "timetable", planSub: "habits", settingsSub: "home" };
}

export default function App() {
  const initialRoute = useMemo(() => parseInitialTab(), []);
  const cachedBootWp = useMemo(() => loadCachedBootWallpaper(), []);
  const mainShownRef = useRef(false);
  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [packs, setPacks] = useState<PetPack[]>([DEFAULT_PRISM_PACK]);
  const [packsLoaded, setPacksLoaded] = useState(false);
  const [aiStatus, setAiStatus] = useState<AiIntegrationStatus | null>(null);
  const [aiInstalling, setAiInstalling] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>(initialRoute.tab);
  const [planSubTab, setPlanSubTab] = useState<PlanSubTab>(initialRoute.planSub);
  const [settingsSubPage, setSettingsSubPage] = useState<SettingsSubPage>(
    initialRoute.settingsSub,
  );
  const [visitedTabs, setVisitedTabs] = useState<Set<ActiveTab>>(
    () => new Set([initialRoute.tab]),
  );

  // Sub-workbench navigation state (independent from core tabs + bottom settings)
  const [activeModuleId, setActiveModuleId] = useState<string | null>(() => {
    const q = new URLSearchParams(window.location.search);
    return q.get("mod") || q.get("module");
  });
  const [activeModuleRoute, setActiveModuleRoute] = useState<string | null>(null);
  const [activeModuleSignalId, setActiveModuleSignalId] = useState<string | null>(null);

  const selectTab = useCallback((next: ActiveTab) => {
    setActiveModuleId(null);
    setActiveTab(next);
    setVisitedTabs((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);

  const openExtensions = useCallback(() => {
    setSelectedId(null);
    selectTab("extensions");
  }, [selectTab]);

  const openSettings = useCallback(
    (sub: SettingsSubPage = "home") => {
      setSelectedId(null);
      setSettingsSubPage(sub);
      selectTab("studio");
    },
    [selectTab],
  );

  const revealMainWindow = useCallback(() => {
    if (mainShownRef.current || !isTauri()) return;
    mainShownRef.current = true;
    void api.revealMainIfAllowed().catch(() => {});
  }, []);

  // Fast 380ms safety reveal so window never stays hidden on cold start even if a wallpaper asset is missing;
  // Rust's `allow_initial_reveal` flag guarantees `--minimized` / `start_minimized_to_pet` startups never pop open.
  useEffect(() => {
    if (!isTauri()) return;
    const t = window.setTimeout(() => {
      revealMainWindow();
    }, 380);
    return () => window.clearTimeout(t);
  }, [revealMainWindow]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const o = new URLSearchParams(window.location.search).get("open");
    return o && o !== "close" ? o : null;
  });
  const [closeModalOpen, setCloseModalOpen] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get("open") === "close",
  );
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get("open") === "ideas",
  );
  const [missedNotices, setMissedNotices] = useState<TransientNotice[]>([]);
  const activeTabRef = useRef<ActiveTab>(activeTab);
  activeTabRef.current = activeTab;
  const activeModuleIdRef = useRef<string | null>(activeModuleId);
  activeModuleIdRef.current = activeModuleId;
  const [createOpen, setCreateOpen] = useState(false);
  const [createSlot, setCreateSlot] = useState<{
    start?: number;
    end?: number;
    daily?: boolean;
    ongoing?: boolean;
  }>({});
  const [rangeDays, setRangeDays] = useState(7);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoConfirm, setDemoConfirm] = useState<{
    mode: "seed" | "clear";
    preview: DemoPreviewSummary;
  } | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [activeReminder, setActiveReminder] = useState<ReminderPayload | null>(null);
  const [previewPetMode, setPreviewPetMode] = useState(false);
  const [showcaseMode, setShowcaseMode] = useState(
    () => new URLSearchParams(window.location.search).get("showcase") === "1",
  );
  const [mainVisible, setMainVisible] = useState(() =>
    typeof document !== "undefined" ? !document.hidden : true,
  );
  const [selectedFocusSessionId, setSelectedFocusSessionId] = useState<string | null>(null);
  const activeFocusSessionsRef = useRef<FocusSession[]>([]);
  const pendingUrlThemeRef = useRef<"obsidian" | "daylight" | null>(
    (() => {
      const qt = new URLSearchParams(window.location.search).get("theme");
      return qt === "daylight" || qt === "obsidian" ? qt : null;
    })(),
  );
  const [sysWallpaper, setSysWallpaper] = useState<string | null>(null);
  const refreshInflightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const refreshDebounceRef = useRef<number | null>(null);
  const settingsSaveTimerRef = useRef<number | null>(null);
  const lastLocalMutationAtRef = useRef(0);
  const bootLoadedRef = useRef(false);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const settingsGuardRef = useRef(createSettingsSyncGuard());
  const activePackRef = useRef<PetPack>(DEFAULT_PRISM_PACK);
  const bootItemsRef = useRef<BootstrapPayload["items"]>([]);
  const bootModulesRef = useRef<BootstrapPayload["modules"]>([]);

  const pushToast = useCallback(
    (
      kind: ToastItem["kind"],
      message: string,
      onUndo?: () => void,
      extra?: { title?: string; actions?: ToastAction[]; durationMs?: number },
    ) => {
      const id = `t-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      setToasts((prev) => [
        ...prev.slice(-3),
        { id, kind, title: extra?.title, message, onUndo, actions: extra?.actions },
      ]);
      if (kind !== "error") {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((x) => x.id !== id));
        }, extra?.durationMs ?? 4200);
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
    const fetchStartEpoch = settingsGuardRef.current.epoch();
    try {
      const data = await api.getBootstrap();
      const mergedSettings = bootLoadedRef.current
        ? settingsGuardRef.current.mergeBootstrapSettings(
            settingsRef.current,
            data.settings,
            fetchStartEpoch,
          )
        : data.settings;
      bootLoadedRef.current = true;
      settingsRef.current = mergedSettings;
      setBoot({ ...data, settings: mergedSettings });
      if (Array.isArray(data.missed_notices) && data.missed_notices.length > 0) {
        setMissedNotices(data.missed_notices);
      }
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

  const refreshAiStatus = useCallback(async () => {
    try {
      const st = await api.getAiIntegrationStatus();
      setAiStatus(st);
    } catch {
      // non-fatal
    }
  }, []);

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
    void refreshAiStatus();
    void syncAgentRegistryFromBackend();
    api
      .listPacks()
      .then((list) => {
        setPacks(list);
        setPacksLoaded(true);
        const params = new URLSearchParams(window.location.search);
        const qPack = params.get("pack");
        const qTheme = params.get("theme");
        const qTab = params.get("tab");
        const qGlass = params.get("glass") as AppSettings["glass_intensity"] | null;
        const qBlur = params.get("blur");
        const qPure = params.get("pure");
        const qOpen = params.get("open");
        if (qTab === "daily") {
          setPlanSubTab("habits");
          selectTab("plan");
        } else if (qTab === "ideas") {
          selectTab("ideas");
        } else if (
          qTab === "timetable" ||
          qTab === "plan" ||
          qTab === "analytics" ||
          qTab === "extensions" ||
          qTab === "studio"
        ) {
          const qSub = params.get("sub");
          if (qTab === "extensions" && qSub === "ai") {
            setSettingsSubPage("ai");
            selectTab("studio");
          } else {
            if (qTab === "plan" && (qSub === "backlog" || qSub === "week")) {
              setPlanSubTab(qSub);
            }
            if (
              qTab === "studio" &&
              (qSub === "appearance" || qSub === "ai" || qSub === "reminders")
            ) {
              setSettingsSubPage(qSub);
            }
            selectTab(qTab);
          }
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
            api.updateSettings(next).then((saved) => {
              pendingUrlThemeRef.current = null;
              bootLoadedRef.current = true;
              settingsRef.current = saved;
              setBoot((prev) => (prev ? { ...prev, settings: saved } : prev));
            });
          });
        }
      })
      .catch(() => {
        setPacksLoaded(true);
      });
    if (isTauri()) {
      api.getWallpaper().then((wp) => {
        if (wp.data_url) setSysWallpaper(wp.data_url);
      });
    }
  }, [refresh, refreshAiStatus, selectTab]);

  // Notify pet window when pure wallpaper showcase mode toggles
  useEffect(() => {
    if (!isTauri()) return;
    import("@tauri-apps/api/event")
      .then(({ emit }) => emit("vetrobox://showcase-changed", showcaseMode))
      .catch(() => {});
  }, [showcaseMode]);

  const reloadPacks = useCallback(async () => {
    try {
      const list = await api.listPacks();
      setPacks(list);
    } catch {
      // keep existing packs on transient IPC error instead of wiping installed packs
    }
    await refresh();
  }, [refresh]);

  const handleOpenModule = useCallback(
    (moduleId: string, route?: string | null, signalId?: string | null) => {
      setSelectedId(null);
      setActiveModuleId(moduleId);
      setActiveModuleRoute(route ?? null);
      setActiveModuleSignalId(signalId ?? null);
    },
    [],
  );

  // Listen to real-time IPC events from Rust (CLI mutations, reminders, external signals)
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unsubs: Array<() => void> = [];
    const seenReminderKeys = new Map<string, number>();
    const register = (unsub: () => void) => {
      if (disposed) {
        unsub();
      } else {
        unsubs.push(unsub);
      }
    };
    import("@tauri-apps/api/event").then(async ({ listen }) => {
      register(
        await listen("vetrobox://packs-changed", () => {
          void reloadPacks();
        }),
      );
      register(
        await listen("vetrobox://settings-changed", (ev) => {
          if (isAppSettingsPayload(ev.payload)) {
            const incoming = bootLoadedRef.current
              ? settingsGuardRef.current.mergeSettingsEvent(settingsRef.current, ev.payload)
              : ev.payload;
            bootLoadedRef.current = true;
            settingsRef.current = incoming;
            setBoot((prev) => (prev ? { ...prev, settings: incoming } : prev));
          }
        }),
      );
      register(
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
      // ReminderCard overlay is strictly reserved for real user personal schedules (never test pops)
      register(
        await listen<ReminderPayload>("vetrobox://reminder", (ev) => {
          const payload = ev.payload;
          if (!payload || payload.is_test) return;
          const now = Date.now();
          const key = payload.dedup_key || `${payload.rule_id || ""}:${payload.item_id}:${payload.subtitle}`;
          const prevSeen = seenReminderKeys.get(key);
          if (prevSeen && now - prevSeen < 15_000) return;
          seenReminderKeys.set(key, now);
          if (seenReminderKeys.size > 64) {
            for (const [k, ts] of seenReminderKeys) {
              if (now - ts > 60_000) seenReminderKeys.delete(k);
            }
          }
          if (payload.tier === "portrait_card") {
            setActiveReminder(payload);
          } else {
            pushToast("info", payload.subtitle || payload.title, undefined, {
              title: payload.title || "日程提醒",
              durationMs: 7500,
            });
          }
        }),
      );
      // External module & AI confirmation signals NEVER trigger full-screen ReminderCard or OS notifications.
      // When user is viewing another tab inside VetroBox, surface our own sleek interactive glass Toast!
      register(
        await listen<SignalRecord>("vetrobox://signal-arrived", (ev) => {
          scheduleRemoteRefresh();
          const sig = ev.payload;
          if (!sig) return;
          const offHome =
            activeTabRef.current !== "timetable" || activeModuleIdRef.current !== null;
          if (sig.severity === "critical" || (offHome && sig.actions.length > 0)) {
            const toastActions: ToastAction[] = sig.actions.slice(0, 2).map((act, idx) => ({
              label: act.label || (idx === 0 ? "确认" : "取消"),
              primary: idx === 0 && act.type !== "dismiss",
              onClick: () => {
                void api
                  .actSignal(sig.id, act.type, act.id, act.payload ?? null)
                  .then(() => refresh())
                  .catch(() => {});
              },
            }));
            pushToast("info", sig.summary || sig.title, undefined, {
              title: `${sig.module_label || sig.module_id} · ${sig.title}`,
              actions: toastActions.length > 0 ? toastActions : undefined,
              durationMs: 10_000,
            });
          }
        }),
      );
      register(
        await listen<boolean>("vetrobox://main-visible", (ev) => {
          setMainVisible(Boolean(ev.payload));
        }),
      );
      register(
        await listen<TransientNotice>("vetrobox://in-app-notice", (ev) => {
          const n = ev.payload;
          if (!n?.message) return;
          const ag = getAgentStyle(n.agent);
          const heading = n.title ? `${ag.label} · ${n.title}` : ag.label;
          pushToast(
            n.level === "critical" ? "error" : "info",
            n.message,
            undefined,
            {
              title: heading,
              durationMs: n.level === "critical" ? 12000 : 7500,
            },
          );
        }),
      );
      register(
        await listen<number>("vetrobox://missed-notices-updated", () => {
          void refresh();
        }),
      );
      register(
        await listen<string>("vetrobox://focus-item", (ev) => {
          const id = String(ev.payload || "").trim();
          if (id) {
            setActiveModuleId(null);
            selectTab("timetable");
            setSelectedId(id);
          }
        }),
      );
      register(
        await listen<{
          moduleId?: string;
          route?: string | null;
          signalId?: string | null;
        }>("vetrobox://focus-module", (ev) => {
          const modId = String(ev.payload?.moduleId || "").trim();
          if (modId) {
            handleOpenModule(modId, ev.payload?.route ?? null, ev.payload?.signalId ?? null);
          }
        }),
      );
    });
    return () => {
      disposed = true;
      if (refreshDebounceRef.current !== null) window.clearTimeout(refreshDebounceRef.current);
      unsubs.forEach((fn) => fn());
    };
  }, [scheduleRemoteRefresh, pushToast, reloadPacks, selectTab, handleOpenModule]);

  const handleForwardHotkey = useCallback(
    (shortcut: string) => {
      const s = shortcut.toLowerCase();
      if (s === "escape") {
        if (showcaseMode) setShowcaseMode(false);
        else if (selectedId) setSelectedId(null);
        else if (activeModuleId) setActiveModuleId(null);
        return;
      }
      if (s === "ctrl+1") {
        selectTab("timetable");
      } else if (s === "ctrl+2") {
        selectTab("analytics");
      } else if (s.startsWith("ctrl+")) {
        const num = Number(s.slice(5));
        if (num >= 3 && num <= 8) {
          const navMods = bootModulesRef.current
            .filter((m) => m.enabled && m.manifest.nav?.enabled !== false)
            .sort((a, b) => a.nav_order - b.nav_order);
          const target = navMods[num - 3];
          if (target) handleOpenModule(target.id);
        }
      }
    },
    [showcaseMode, selectedId, activeModuleId, selectTab, handleOpenModule],
  );

  // Global keyboard shortcuts (Esc, N, Ctrl+1..8)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showcaseMode) {
          e.preventDefault();
          setShowcaseMode(false);
        } else if (selectedId) {
          e.preventDefault();
          setSelectedId(null);
        }
        return;
      }
      if (
        !showcaseMode &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "i"
      ) {
        e.preventDefault();
        setIdeasOpen((v) => !v);
        return;
      }
      if (
        !showcaseMode &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        /^[1-8]$/.test(e.key)
      ) {
        e.preventDefault();
        handleForwardHotkey(`ctrl+${e.key}`);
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
        setCreateSlot({});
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
  }, [showcaseMode, selectedId, handleForwardHotkey]);

  const settings = boot?.settings ?? DEFAULT_SETTINGS;
  settingsRef.current = settings;
  bootItemsRef.current = boot?.items ?? [];
  bootModulesRef.current = boot?.modules ?? [];

  const activeFocusSessions = useMemo(
    () => normalizeActiveFocuses(boot?.active_focus_sessions, boot?.active_focus),
    [boot?.active_focus_sessions, boot?.active_focus],
  );
  activeFocusSessionsRef.current = activeFocusSessions;

  useEffect(() => {
    setSelectedFocusSessionId((cur) => {
      if (cur && activeFocusSessions.some((s) => s.id === cur)) return cur;
      return activeFocusSessions.length > 0
        ? activeFocusSessions[activeFocusSessions.length - 1].id
        : null;
    });
  }, [activeFocusSessions]);

  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? Boolean(window.matchMedia?.("(prefers-color-scheme: light)").matches)
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (ev: MediaQueryListEvent) => setSystemPrefersLight(ev.matches);
    setSystemPrefersLight(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const effectiveTheme: "obsidian" | "daylight" = (() => {
    if (pendingUrlThemeRef.current) return pendingUrlThemeRef.current;
    if (!boot && cachedBootWp) return cachedBootWp.theme;
    return settings.theme === "system"
      ? systemPrefersLight
        ? "daylight"
        : "obsidian"
      : settings.theme;
  })();

  const activePack = useMemo(() => {
    const resolved = resolveActivePackSafely(
      packs,
      settings.active_pack_id,
      activePackRef.current,
    );
    activePackRef.current = resolved;
    return resolved;
  }, [packs, settings.active_pack_id]);

  // Sync resolved theme ("obsidian" | "daylight") to Win32 HWND + WebView2 DefaultBackgroundColor
  // and DWM dark mode so hide/show and pet->main expansion NEVER flash white or black.
  useEffect(() => {
    if (!isTauri()) return;
    void api.syncWindowTheme(effectiveTheme).catch(() => {});
  }, [effectiveTheme]);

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
    (patch: Partial<AppSettings>, immediate = false): Promise<void> => {
      // Never write DEFAULT_SETTINGS ("default-prism") to SQLite before initial bootstrap arrives
      if (!bootLoadedRef.current) {
        settingsGuardRef.current.markLocalPatch(patch, false);
        const writeEpoch = settingsGuardRef.current.beginWrite();
        return api
          .getBootstrap()
          .then((b) => {
            bootLoadedRef.current = true;
            const merged: AppSettings = { ...b.settings, ...patch };
            settingsRef.current = merged;
            setBoot({ ...b, settings: merged });
            return api.updateSettings(merged).then(() => undefined);
          })
          .catch((err) => {
            pushToast("error", `保存设置失败：${String(err)}`);
            void refresh();
          })
          .finally(() => {
            settingsGuardRef.current.endWrite(writeEpoch);
          });
      }

      const isSliderOnly =
        !immediate &&
        Object.keys(patch).every((k) => k === "glass_blur" || k === "bg_opacity");
      settingsGuardRef.current.markLocalPatch(patch, isSliderOnly);

      const next: AppSettings = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setBoot((prev) => (prev ? { ...prev, settings: next } : prev));

      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
      }

      const persist = async () => {
        const writeEpoch = settingsGuardRef.current.beginWrite();
        const latest = settingsRef.current;
        try {
          await api.updateSettings(latest);
          settingsGuardRef.current.endWrite(writeEpoch);
        } catch (err) {
          settingsGuardRef.current.endWrite(writeEpoch);
          pushToast("error", `保存设置失败：${String(err)}`);
          void refresh();
        }
      };

      if (isSliderOnly) {
        settingsSaveTimerRef.current = window.setTimeout(() => {
          settingsSaveTimerRef.current = null;
          void persist();
        }, 180);
        return Promise.resolve();
      }
      return persist();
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

  const handleDeferTomorrow = useCallback(
    async (id: string) => {
      try {
        markLocalMutation();
        await api.deferItem(id, null, Date.now() + 24 * 3_600_000);
        await refresh();
        pushToast("info", "已顺延截止时间至明天");
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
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
    async (itemId: string, startMs: number, dueMs: number | null) => {
      try {
        markLocalMutation();
        await api.updateItem(itemId, {
          time_kind: "todo",
          start_at: startMs,
          due_at: dueMs ?? startMs + 60 * 60_000,
        });
        await refresh();
        pushToast("success", "已更新任务时间", () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleStartEarlyItem = useCallback(
    async (id: string) => {
      try {
        markLocalMutation();
        await api.updateItem(id, { start_at: Date.now() });
        await refresh();
        pushToast("info", "已提前开始", () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handleToggleEffort = useCallback(
    async (id: string, nextEffort: TaskEffort) => {
      try {
        markLocalMutation();
        await api.updateItem(id, { effort: nextEffort });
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
        setSelectedFocusSessionId(session.id);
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

  const handlePauseFocus = useCallback(
    async (sessionId: string) => {
      try {
        markLocalMutation();
        await api.pauseFocus(sessionId);
        await refresh();
      } catch (err) {
        pushToast("error", `暂停计时失败：${String(err)}`);
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleResumeFocus = useCallback(
    async (sessionId: string) => {
      try {
        markLocalMutation();
        await api.resumeFocus(sessionId);
        setSelectedFocusSessionId(sessionId);
        await refresh();
      } catch (err) {
        pushToast("error", `继续计时失败：${String(err)}`);
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleStopFocus = useCallback(
    async (sessionId: string, completed: boolean) => {
      try {
        markLocalMutation();
        const target = activeFocusSessionsRef.current.find((s) => s.id === sessionId);
        const elapsedSec = target ? computeSessionElapsedSec(target, Date.now()) : null;
        const s = await api.stopFocus(completed, undefined, elapsedSec, sessionId);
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

  // Module & Signal Handlers
  const handleActSignalRaw = useCallback(
    async (
      signalId: string,
      actionType: SignalActionType,
      actionId?: string | null,
      payload?: Record<string, unknown> | null,
    ) => {
      try {
        markLocalMutation();
        const res = await api.actSignal(signalId, actionType, actionId, payload);
        await refresh();
        if (res.navigate_module_id) {
          handleOpenModule(res.navigate_module_id, res.navigate_route, signalId);
        } else if (res.message) {
          pushToast("success", res.message);
        }
      } catch (err) {
        pushToast("error", `操作失败：${String(err)}`);
      }
    },
    [markLocalMutation, refresh, handleOpenModule, pushToast],
  );

  const handleActSignalObj = useCallback(
    (signalId: string, action: SignalAction) => {
      const payload: Record<string, unknown> = { ...(action.payload ?? {}) };
      if (action.target) payload.target = action.target;
      if (action.minutes != null) payload.minutes = action.minutes;
      void handleActSignalRaw(signalId, action.type, action.id, payload);
    },
    [handleActSignalRaw],
  );

  const handleLinkModule = useCallback(
    async (manifestPath: string) => {
      try {
        markLocalMutation();
        const mod = await api.linkModule(manifestPath);
        await refresh();
        void refreshAiStatus();
        pushToast("success", `已挂载「${mod.manifest.name}」`);
      } catch (err) {
        pushToast("error", `挂载失败：${String(err)}`);
      }
    },
    [markLocalMutation, refresh, refreshAiStatus, pushToast],
  );

  const handleToggleModule = useCallback(
    async (moduleId: string, enabled: boolean, notifyLevel?: ModuleNotifyLevel) => {
      try {
        markLocalMutation();
        await api.setModuleEnabled(moduleId, enabled, notifyLevel);
        if (!enabled && activeModuleId === moduleId) setActiveModuleId(null);
        await refresh();
        void refreshAiStatus();
      } catch (err) {
        pushToast("error", `更新模块失败：${String(err)}`);
      }
    },
    [markLocalMutation, activeModuleId, refresh, refreshAiStatus, pushToast],
  );

  const handleRemoveModule = useCallback(
    async (moduleId: string) => {
      try {
        markLocalMutation();
        await api.removeModule(moduleId);
        if (activeModuleId === moduleId) setActiveModuleId(null);
        await refresh();
        void refreshAiStatus();
        pushToast("info", "已移除子工作台");
      } catch (err) {
        pushToast("error", `移除失败：${String(err)}`);
      }
    },
    [markLocalMutation, activeModuleId, refresh, refreshAiStatus, pushToast],
  );

  const handleSyncAiSkills = useCallback(async () => {
    try {
      const rep = await api.syncAiSkills();
      await refreshAiStatus();
      pushToast(
        "success",
        rep.synced_clients.length > 0
          ? `已同步子工作台命令到 ${rep.synced_clients.length} 处 AI 目录`
          : "当前没有已接入的 AI 目录需要同步",
      );
    } catch (err) {
      pushToast("error", `同步 AI 命令失败：${String(err)}`);
    }
  }, [refreshAiStatus, pushToast]);

  const handleCleanupLegacyDuplicates = useCallback(async () => {
    try {
      const res = await api.cleanupLegacySkillDuplicates();
      setAiStatus(res.status);
      pushToast(
        "success",
        res.removed > 0
          ? `已清理 ${res.removed} 份旧目录重复副本，共享池保留完好`
          : "未发现需要清理的旧副本",
      );
    } catch (err) {
      pushToast("error", `清理旧副本失败：${String(err)}`);
    }
  }, [pushToast]);

  const handleSendTestSignal = useCallback(async () => {
    try {
      markLocalMutation();
      await api.sendTestSignal();
      await refresh();
      pushToast("success", "测试信号已送达主屏与今天要做列表");
    } catch (err) {
      pushToast("error", `发送失败：${String(err)}`);
    }
  }, [markLocalMutation, refresh, pushToast]);

  const handleInstallAiTargets = useCallback(
    async (targets: string[] = []) => {
      setAiInstalling(true);
      try {
        const res = await api.installAiIntegration(targets);
        setAiStatus(res.status);
        pushToast(
          "success",
          res.installed_clients.length > 0
            ? `已接入 ${res.installed_clients.length} 个 AI 助手`
            : "AI 助手已是最新配置",
        );
      } catch (err) {
        pushToast("error", `接入 AI 失败：${String(err)}`);
      } finally {
        setAiInstalling(false);
      }
    },
    [pushToast],
  );

  const handleUninstallAiClient = useCallback(
    async (targetId: string) => {
      setAiInstalling(true);
      try {
        const st = await api.uninstallAiSkill(targetId);
        setAiStatus(st);
        pushToast("info", "已移除该客户端的 VetroBox 技能文件");
      } catch (err) {
        pushToast("error", `移除失败：${String(err)}`);
      } finally {
        setAiInstalling(false);
      }
    },
    [pushToast],
  );

  const handleAddCustomAiDir = useCallback(
    async (dirPath: string) => {
      setAiInstalling(true);
      try {
        const st = await api.addCustomAiSkillDir(dirPath);
        setAiStatus(st);
        pushToast("success", "已添加自定义 Skills 目录并完成同步");
      } catch (err) {
        pushToast("error", `添加目录失败：${String(err)}`);
      } finally {
        setAiInstalling(false);
      }
    },
    [pushToast],
  );

  const handleRemoveCustomAiDir = useCallback(
    async (dirPath: string) => {
      setAiInstalling(true);
      try {
        const st = await api.removeCustomAiSkillDir(dirPath);
        setAiStatus(st);
        pushToast("info", "已移除自定义 Skills 目录");
      } catch (err) {
        pushToast("error", `移除目录失败：${String(err)}`);
      } finally {
        setAiInstalling(false);
      }
    },
    [pushToast],
  );

  const handleQuickInstallAi = useCallback(async () => {
    await handleInstallAiTargets([]);
  }, [handleInstallAiTargets]);

  const handleInstallOnboardingPack = useCallback(
    async (entry: RegistryPackEntry) => {
      const installedId = await api.installPackFromUrl(
        entry.id,
        entry.download_url,
        entry.sha256,
      );
      let nextPacks = packs;
      try {
        nextPacks = await api.listPacks();
        setPacks(nextPacks);
      } catch {
        // fallback to refresh
      }
      const pk = nextPacks.find((p) => p.id === installedId);
      await patchSettings(
        {
          active_pack_id: installedId,
          active_bg_id: pk?.backgrounds[0]?.id ?? null,
          pure_mode: false,
        },
        true,
      );
      await refresh();
      pushToast("success", `已下载并启用「${entry.name}」`);
    },
    [packs, patchSettings, refresh, pushToast],
  );

  const handleSelectOnboardingPack = useCallback(
    (packId: string) => {
      const pk = packs.find((p) => p.id === packId);
      patchSettings(
        {
          active_pack_id: packId,
          active_bg_id: pk?.backgrounds[0]?.id ?? null,
          pure_mode: false,
        },
        true,
      );
      if (pk) pushToast("success", `已切换为「${pk.name}」`);
    },
    [packs, patchSettings, pushToast],
  );

  const handleCompleteOnboarding = useCallback(() => {
    setOnboardingDismissed(true);
    patchSettings({ onboarding_completed: true }, true);
  }, [patchSettings]);

  const welcomeOnboardingOpen = useMemo(() => {
    if (onboardingDismissed || !boot || !packsLoaded) return false;
    return shouldShowWelcomeOnboarding({
      settings: boot.settings,
      packs,
      isTauriRuntime: isTauri(),
      search: typeof window !== "undefined" ? window.location.search : "",
    });
  }, [onboardingDismissed, boot, packsLoaded, packs]);

  const executeSeedDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      markLocalMutation();
      const res = await api.seedDemoData();
      setDemoConfirm(null);
      await refresh();
      pushToast("success", `已载入 ${res.items_created} 条示例数据`);
    } catch (err) {
      pushToast("error", `载入示例数据失败：${String(err)}`);
    } finally {
      setDemoBusy(false);
    }
  }, [markLocalMutation, refresh, pushToast]);

  const executeClearDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      markLocalMutation();
      const res = await api.clearDemoDataDetailed();
      setDemoConfirm(null);
      setSelectedId((cur) => {
        if (!cur) return null;
        const found = bootItemsRef.current.find((i) => i.id === cur);
        return found?.is_demo ? null : cur;
      });
      await refresh();
      const removedTotal =
        res.removed_items + res.removed_dailies + res.removed_ideas + res.removed_focus_sessions;
      pushToast(
        "info",
        removedTotal > 0
          ? `已清空 ${removedTotal} 条示例记录，完整保留 ${res.preserved_real_items} 条真实任务 / ${res.preserved_real_ideas} 条真实灵感`
          : "当前没有示例数据，无需清理",
      );
    } catch (err) {
      pushToast("error", `清空示例数据失败：${String(err)}`);
    } finally {
      setDemoBusy(false);
    }
  }, [markLocalMutation, refresh, pushToast]);

  const handleSeedDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      const preview = await api.previewDemoData();
      if (preview.real_items > 0 || preview.real_ideas > 0) {
        setDemoConfirm({ mode: "seed", preview });
        setDemoBusy(false);
        return;
      }
    } catch (err) {
      setDemoBusy(false);
      pushToast("error", `检查示例数据状态失败：${String(err)}`);
      return;
    }
    await executeSeedDemo();
  }, [executeSeedDemo, pushToast]);

  const handleClearDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      const preview = await api.previewDemoData();
      const totalDemo =
        preview.demo_items +
        preview.demo_dailies +
        preview.demo_ideas +
        preview.demo_focus_sessions;
      if (totalDemo === 0) {
        pushToast("info", "当前没有示例数据，无需清理");
        return;
      }
      setDemoConfirm({ mode: "clear", preview });
    } catch (err) {
      pushToast("error", `预览待清理示例数据失败：${String(err)}`);
    } finally {
      setDemoBusy(false);
    }
  }, [pushToast]);

  const handleCollapseToPet = useCallback(async () => {
    if (isTauri()) {
      await api.collapseToPet();
    } else {
      setPreviewPetMode(true);
    }
  }, []);

  const executeCloseAction = useCallback(
    async (choice: CloseChoice) => {
      if (choice === "pet") {
        await handleCollapseToPet();
      } else if (choice === "tray") {
        await api.hideToTray();
      } else {
        await api.quitApp();
      }
    },
    [handleCollapseToPet],
  );

  const handleRequestClose = useCallback(() => {
    const pref = settingsRef.current.close_action ?? "ask";
    if (pref === "pet" || pref === "tray" || pref === "quit") {
      void executeCloseAction(pref);
      return;
    }
    setCloseModalOpen(true);
  }, [executeCloseAction]);

  const handleCloseChoice = useCallback(
    (choice: CloseChoice, remember: boolean) => {
      setCloseModalOpen(false);
      if (remember) {
        patchSettings({ close_action: choice }, true);
      }
      void executeCloseAction(choice);
    },
    [executeCloseAction, patchSettings],
  );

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

  const handleQuickAddTodo = useCallback(
    (title: string) => {
      const now = Date.now();
      void handleCreate({
        title,
        time_kind: "todo",
        start_at: now,
        due_at: defaultTodayDueMs(now),
        source: { agent: "manual" },
      });
    },
    [handleCreate],
  );

  const handleQuickAddUntimed = useCallback(
    (title: string) => {
      void handleCreate({
        title,
        time_kind: "untimed",
        effort: "short",
        reminder_tier: "none",
        source: { agent: "manual" },
      });
    },
    [handleCreate],
  );

  const handleQuickAddIdea = useCallback(
    async (content: string, tags?: string[]) => {
      try {
        markLocalMutation();
        await api.createIdea({ content, tags, source_agent: "manual" });
        await refresh();
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleUpdateIdea = useCallback(
    async (id: string, patch: UpdateIdeaInput) => {
      try {
        markLocalMutation();
        await api.updateIdea(id, patch);
        await refresh();
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleDeleteIdea = useCallback(
    async (id: string) => {
      try {
        markLocalMutation();
        await api.deleteIdea(id);
        await refresh();
        pushToast("info", "已删除灵感", () => void handleUndo());
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast, handleUndo],
  );

  const handlePromoteIdea = useCallback(
    async (
      id: string,
      targetKind: TimeKind,
      effort?: TaskEffort,
      dueAt?: number | null,
    ) => {
      try {
        markLocalMutation();
        const created = await api.promoteIdea(
          id,
          targetKind,
          effort ?? "short",
          targetKind === "todo" ? Date.now() : null,
          dueAt ?? null,
        );
        await refresh();
        pushToast(
          "success",
          targetKind === "todo"
            ? `已转为待办「${created.title}」`
            : `已转为不限时任务「${created.title}」`,
        );
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleClearMissedNotices = useCallback(async () => {
    setMissedNotices([]);
    try {
      await api.drainMissedNotices();
    } catch {
      // ignore
    }
  }, []);

  const handleAddToToday = useCallback(
    async (item: Item) => {
      try {
        markLocalMutation();
        const now = Date.now();
        await api.updateItem(item.id, {
          time_kind: "todo",
          start_at: now,
          due_at: defaultTodayDueMs(now),
        });
        await refresh();
        pushToast("success", `已转为今日待办「${item.title}」`);
      } catch (err) {
        pushToast("error", String(err));
      }
    },
    [markLocalMutation, refresh, pushToast],
  );

  const handleCreateAtSlot = useCallback((start: number, end: number) => {
    setCreateSlot({ start, end });
    setCreateOpen(true);
  }, []);

  const handleOpenCreateDaily = useCallback(() => {
    setCreateSlot({ daily: true });
    setCreateOpen(true);
  }, []);

  const handleOpenCreateOngoing = useCallback(() => {
    setCreateSlot({ ongoing: true });
    setCreateOpen(true);
  }, []);

  const handleStudioNotify = useCallback((m: string) => pushToast("success", m), [pushToast]);

  const handleTestReminderCard = useCallback(() => {
    setActiveReminder({
      item_id: bootItemsRef.current[0]?.id ?? "",
      title: "续费个人域名与 DNS 解析核对",
      subtitle: "个人日程强提醒演示 · 包含 3 个步骤和费用备注",
      tier: "portrait_card",
      agent: "claude",
      has_detail: true,
    });
  }, []);

  const selectedItem = useMemo(
    () => boot?.items.find((i) => i.id === selectedId) ?? null,
    [boot?.items, selectedId],
  );

  const activeModule = useMemo(
    () =>
      activeModuleId
        ? boot?.modules.find((m) => m.id === activeModuleId) ?? null
        : null,
    [boot?.modules, activeModuleId],
  );

  const hasDemoItems = useMemo(
    () =>
      Boolean(
        boot?.items.some((i) => i.is_demo) || boot?.ideas?.some((i) => i.is_demo),
      ),
    [boot?.items, boot?.ideas],
  );

  const todayFocusMin = useMemo(() => {
    if (!boot) return 0;
    if (typeof boot.today_focus_sec === "number" && Number.isFinite(boot.today_focus_sec)) {
      return Math.floor(boot.today_focus_sec / 60);
    }
    if (typeof boot.analytics.today_focus_min === "number") {
      return boot.analytics.today_focus_min;
    }
    const todayHeat = boot.analytics.heatmap.find(
      (h) => h.date === boot.rollover.logical_today,
    );
    return todayHeat?.focus_min ?? 0;
  }, [boot]);

  const activeBg = useMemo(() => {
    if (settings.pure_mode) return null;
    return (
      activePack.backgrounds.find((b) => b.id === settings.active_bg_id) ??
      activePack.backgrounds[0] ??
      null
    );
  }, [settings.pure_mode, settings.active_bg_id, activePack]);

  const usingBootCache = (!boot || !packsLoaded) && Boolean(cachedBootWp);
  const resolvedPureMode = usingBootCache ? Boolean(cachedBootWp?.pureMode) : settings.pure_mode;
  const activeBgUrl = useMemo(() => {
    if (resolvedPureMode) return null;
    if (usingBootCache) return cachedBootWp?.imageUrl ?? null;
    return activeBg?.url ?? sysWallpaper ?? null;
  }, [resolvedPureMode, usingBootCache, cachedBootWp, activeBg, sysWallpaper]);

  const activeBgVideoUrl = useMemo(() => {
    if (resolvedPureMode) return null;
    if (usingBootCache) return cachedBootWp?.videoUrl ?? null;
    if (settings.breath_mode === "off") return null;
    return activeBg?.videoUrl ?? null;
  }, [resolvedPureMode, usingBootCache, cachedBootWp, settings.breath_mode, activeBg]);

  const activeBgPosition = usingBootCache
    ? cachedBootWp?.objectPosition || "72% center"
    : activeBg?.objectPosition || "72% center";

  // Persist last active wallpaper metadata so cold start paints frame 0 immediately without waiting for boot IPC
  useEffect(() => {
    if (!boot || !packsLoaded) return;
    try {
      const payload: CachedBootWallpaper = {
        imageUrl: settings.pure_mode ? null : activeBg?.url ?? null,
        videoUrl:
          settings.pure_mode || settings.breath_mode === "off"
            ? null
            : activeBg?.videoUrl ?? null,
        objectPosition: activeBg?.objectPosition || "72% center",
        pureMode: settings.pure_mode,
        theme: effectiveTheme,
      };
      window.localStorage.setItem(BOOT_WALLPAPER_CACHE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [boot, packsLoaded, settings.pure_mode, settings.breath_mode, activeBg, effectiveTheme]);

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

  const allowBgVideoPlay =
    Boolean(activeBgVideoUrl) &&
    mainVisible &&
    !previewPetMode &&
    !settings.pure_mode &&
    settings.breath_mode !== "off";

  const rolloverHhmm = `${String(settings.rollover_hour).padStart(2, "0")}:${String(
    settings.rollover_minute,
  ).padStart(2, "0")}`;

  const isHome = !activeModuleId && activeTab === "timetable";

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
          pureMode={resolvedPureMode}
          showcaseMode={showcaseMode}
          playVideo={allowBgVideoPlay}
          windowVisible={mainVisible}
          theme={effectiveTheme}
          glassBlurPx={effectiveGlassBlur}
          expectingMedia={Boolean(activeBgUrl || activeBgVideoUrl)}
          onFirstFrameReady={() => {
            revealMainWindow();
          }}
        />
      </div>

      {showcaseMode ? (
        <>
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
          {/* LAYER 1: Minimal Window Header (breadcrumb on sub-workbench; off-home alert pill only) */}
          <TopBar
            onCollapseToPet={handleCollapseToPet}
            onEnterShowcase={handleEnterShowcase}
            onRequestClose={handleRequestClose}
            isHome={isHome}
            activeModule={activeModule}
            onGoHome={() => selectTab("timetable")}
            signals={boot?.signals ?? []}
            rollover={boot?.rollover ?? null}
            rolloverHhmm={rolloverHhmm}
            onActSignal={handleActSignalRaw}
            onRetroCheckin={(id, d) => handleSettleDaily(id, d, "completed")}
            onSkipDaily={(id, d, reason) => handleSettleDaily(id, d, "skipped", reason)}
            onMissDaily={(id, d) => handleSettleDaily(id, d, "missed")}
            onCompleteOverdue={(id) => handleComplete(id)}
            onDeferTomorrow={handleDeferTomorrow}
            onOpenItem={(id) => {
              setActiveModuleId(null);
              selectTab("timetable");
              setSelectedId(id);
            }}
            missedNotices={missedNotices}
            onClearMissedNotices={() => void handleClearMissedNotices()}
          />

          {/* Optional Empty-State Action Bar when ledger & signals are both empty */}
          {boot && boot.items.length === 0 && boot.signals.length === 0 && (
            <div className="relative z-20 px-4 pt-1 pb-0.5 flex items-center justify-center">
              <div
                data-glass-region="empty-pill"
                className="lg-pill anim-drawer rounded-full pl-4 pr-1.5 py-1.5 flex items-center gap-3 text-[12px] flex-wrap justify-center"
              >
                <span className="text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
                  还没有安排，可以载入示例看看效果，或直接记一条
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
                      setCreateSlot({});
                      setCreateOpen(true);
                    }}
                    className="h-7 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3 h-3" />
                    新建事项
                  </button>
                  <button
                    type="button"
                    onClick={openExtensions}
                    className="h-7 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Radio className="w-3 h-3" />
                    接入子工作台
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* LAYER 3: Main Workbench Workspace — 3-Zone Left Dock + Spacious Content */}
          <main className="relative z-10 flex-1 min-h-0 px-5 pt-0.5 pb-4 flex gap-3.5 overflow-hidden">
            <SideDock
              activeTab={activeTab}
              activeModuleId={activeModuleId}
              onTabChange={(next) => {
                if (next === "studio") setSettingsSubPage("home");
                selectTab(next);
              }}
              onSelectModule={(modId) => handleOpenModule(modId)}
              onOpenModuleDrawer={openExtensions}
              onOpenAppearance={() => openSettings("appearance")}
              modules={boot?.modules ?? []}
              pulseWidgets={boot?.pulse_widgets ?? []}
              signals={boot?.signals ?? []}
              settings={settings}
              onPatchSettings={patchSettings}
              packs={packs}
              activePack={activePack}
              onOpenCreate={() => {
                setCreateSlot({
                  daily: !activeModuleId && activeTab === "plan" && planSubTab === "habits",
                });
                setCreateOpen(true);
              }}
              unsettledBadge={boot?.rollover.unsettled_occurrences.length ?? 0}
            />

            {!boot ? (
              <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--text-muted)]">
                正在加载…
              </div>
            ) : (
              <>
                {/* Core Tab 1: 今天 (2-Row Bento Home) */}
                {visitedTabs.has("timetable") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "timetable"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex gap-3.5"
                        : "hidden"
                    }
                  >
                    <TimetableView
                      items={boot.items}
                      dailies={boot.dailies}
                      ideas={boot.ideas ?? []}
                      rollover={boot.rollover}
                      rolloverHour={settings.rollover_hour}
                      rolloverMinute={settings.rollover_minute}
                      modules={boot.modules}
                      pulseWidgets={boot.pulse_widgets}
                      signals={boot.signals}
                      aiStatus={aiStatus}
                      aiInstalling={aiInstalling}
                      todayFocusMin={todayFocusMin}
                      selectedId={selectedId}
                      activeFocusSessions={activeFocusSessions}
                      selectedFocusSessionId={selectedFocusSessionId}
                      onSelectFocusSession={setSelectedFocusSessionId}
                      onSelectItem={handleToggleSelectItem}
                      onCompleteItem={handleComplete}
                      onStartEarlyItem={handleStartEarlyItem}
                      onDeferTomorrow={handleDeferTomorrow}
                      onUpdatePlaybook={handleUpdatePlaybook}
                      onToggleDaily={(itemId, targetDone) =>
                        void handleSettleDaily(
                          itemId,
                          boot.rollover.logical_today,
                          targetDone ? "completed" : "pending",
                        )
                      }
                      onSettleYesterdayDaily={handleSettleDaily}
                      onQuickAddTodo={handleQuickAddTodo}
                      onQuickAddUntimed={handleQuickAddUntimed}
                      onQuickAddIdea={(c) => void handleQuickAddIdea(c)}
                      onOpenIdeasPage={() => selectTab("ideas")}
                      onScheduleDrop={handleScheduleDrop}
                      onCreateAtSlot={handleCreateAtSlot}
                      onStartFocus={handleStartFocus}
                      onPauseFocus={(sid) => void handlePauseFocus(sid)}
                      onResumeFocus={(sid) => void handleResumeFocus(sid)}
                      onStopFocus={(sid, completed) => void handleStopFocus(sid, completed)}
                      onOpenPlanHabits={() => {
                        setPlanSubTab("habits");
                        selectTab("plan");
                      }}
                      onOpenPlanBacklog={() => {
                        setPlanSubTab("backlog");
                        selectTab("plan");
                      }}
                      onOpenCreateDaily={handleOpenCreateDaily}
                      onOpenModuleDrawer={openExtensions}
                      onQuickInstallAi={() => void handleQuickInstallAi()}
                      onOpenModule={(modId, route) => handleOpenModule(modId, route)}
                      onActSignal={handleActSignalObj}
                    />
                  </div>
                )}

                {/* Dedicated Full Page: 灵感 (entered from Home Ideas card, not in SideDock) */}
                {visitedTabs.has("ideas") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "ideas"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                        : "hidden"
                    }
                  >
                    <IdeasView
                      ideas={boot.ideas ?? []}
                      onBack={() => selectTab("timetable")}
                      onCreateIdea={handleQuickAddIdea}
                      onUpdateIdea={handleUpdateIdea}
                      onDeleteIdea={handleDeleteIdea}
                      onPromoteIdea={(id, kind, effort) =>
                        handlePromoteIdea(
                          id,
                          kind,
                          effort,
                          kind === "todo" ? defaultTodayDueMs() : null,
                        )
                      }
                      onError={(msg) => pushToast("error", msg)}
                    />
                  </div>
                )}

                {/* Dedicated Full Page: 计划 (entered from Home 每日任务 / 不限时任务, not in SideDock) */}
                {visitedTabs.has("plan") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "plan"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                        : "hidden"
                    }
                  >
                    <PlanView
                      subTab={planSubTab}
                      onSubTabChange={setPlanSubTab}
                      items={boot.items}
                      dailies={boot.dailies}
                      occurrences={boot.occurrences}
                      logicalToday={boot.rollover.logical_today}
                      rolloverHhmm={rolloverHhmm}
                      selectedId={selectedId}
                      onSettleDaily={handleSettleDaily}
                      onSelectItem={handleSelectItemDirect}
                      onCompleteItem={handleComplete}
                      onAddToToday={handleAddToToday}
                      onQuickAddBacklog={handleQuickAddUntimed}
                      onOpenCreateDaily={handleOpenCreateDaily}
                      onOpenCreateOngoing={handleOpenCreateOngoing}
                      onCreateAtSlot={handleCreateAtSlot}
                      onBack={() => selectTab("timetable")}
                    />
                  </div>
                )}

                {/* Core Tab 2: 统计 */}
                {visitedTabs.has("analytics") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "analytics"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                        : "hidden"
                    }
                  >
                    <AnalyticsView
                      report={boot.analytics}
                      auditEntries={boot.audit}
                      rangeDays={rangeDays}
                      onChangeRange={handleRangeChange}
                      onNotify={(m) => pushToast("success", m)}
                      onError={(m) => pushToast("error", m)}
                      onUndo={handleUndo}
                      onSelectItem={handleSelectItemDirect}
                    />
                  </div>
                )}

                {/* Extensions: Sub-Workbenches ONLY */}
                {visitedTabs.has("extensions") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "extensions"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                        : "hidden"
                    }
                  >
                    <ExtensionsView
                      modules={boot.modules}
                      onLinkModule={handleLinkModule}
                      onToggleModule={handleToggleModule}
                      onRemoveModule={handleRemoveModule}
                      onOpenModule={(modId) => handleOpenModule(modId)}
                      onSendTestSignal={handleSendTestSignal}
                      onNotify={(msg) => pushToast("info", msg)}
                      onError={(msg) => pushToast("error", msg)}
                    />
                  </div>
                )}

                {/* Settings Hub + Subpages (外观与桌宠 / AI 助手接入 / 提醒中心) */}
                {visitedTabs.has("studio") && (
                  <div
                    className={
                      !activeModuleId && activeTab === "studio"
                        ? "tab-pane flex-1 min-w-0 min-h-0 flex"
                        : "hidden"
                    }
                  >
                    <PetStudioView
                      active={!activeModuleId && activeTab === "studio"}
                      subPage={settingsSubPage}
                      onSubPageChange={setSettingsSubPage}
                      packs={packs}
                      activePack={activePack}
                      settings={settings}
                      packsDir={boot.packs_dir}
                      aiStatus={aiStatus}
                      aiInstalling={aiInstalling}
                      hasDemoItems={hasDemoItems}
                      demoBusy={demoBusy}
                      onPatchSettings={patchSettings}
                      onReloadPacks={reloadPacks}
                      onInstallAiTargets={handleInstallAiTargets}
                      onUninstallAiClient={handleUninstallAiClient}
                      onSyncAiSkills={handleSyncAiSkills}
                      onCleanupLegacyDuplicates={handleCleanupLegacyDuplicates}
                      onAddCustomAiDir={handleAddCustomAiDir}
                      onRemoveCustomAiDir={handleRemoveCustomAiDir}
                      onNotify={handleStudioNotify}
                      onError={(m) => pushToast("error", m)}
                      onTestReminderCard={handleTestReminderCard}
                      onCollapseToPet={handleCollapseToPet}
                      onSeedDemo={() => void handleSeedDemo()}
                      onClearDemo={() => void handleClearDemo()}
                    />
                  </div>
                )}

                {/* Layer 3 Mounted Sub-Workbench Stage (LRU <= 3 Keep-Alive) */}
                <SubWorkbenchStage
                  activeModuleId={activeModuleId}
                  targetRoute={activeModuleRoute}
                  activeSignalId={activeModuleSignalId}
                  modules={boot.modules}
                  pulseWidgets={boot.pulse_widgets}
                  signals={boot.signals}
                  theme={effectiveTheme}
                  glassBlurPx={effectiveGlassBlur}
                  bgOpacity={settings.bg_opacity}
                  pureMode={settings.pure_mode}
                  onActSignal={handleActSignalRaw}
                  onDataChanged={() => void refresh()}
                  onForwardHotkey={handleForwardHotkey}
                  onNotify={(m) => pushToast("info", m)}
                  onError={(m) => pushToast("error", m)}
                />

                {/* Right Slide-in Item Detail Drawer */}
                <AnchorDrawer
                  item={selectedItem}
                  activeFocusSession={findFocusSessionForItem(
                    activeFocusSessions,
                    selectedItem?.id,
                  )}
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
                  onStartFocus={(id) => void handleStartFocus(id)}
                  onPauseFocus={(sid) => void handlePauseFocus(sid)}
                  onResumeFocus={(sid) => void handleResumeFocus(sid)}
                  onStopFocus={(sid, completed) => void handleStopFocus(sid, completed)}
                  onToggleEffort={(id, nextEff) => void handleToggleEffort(id, nextEff)}
                  onCopySuccess={(msg) => pushToast("info", msg)}
                  onCopyError={(msg) => pushToast("error", msg)}
                />
              </>
            )}
          </main>

          {/* Modals & Off-Home Floating Focus Widget (zero duplicate timer on Home!) */}
          <CreateModal
            open={createOpen}
            defaultStartMs={createSlot.start}
            defaultEndMs={createSlot.end}
            defaultDaily={createSlot.daily}
            defaultOngoing={createSlot.ongoing}
            aiConnected={hasConnectedAi(aiStatus)}
            onOpenAiSettings={() => openSettings("ai")}
            onClose={() => setCreateOpen(false)}
            onSubmit={handleCreate}
          />

          <IdeaDrawer
            open={ideasOpen}
            ideas={boot?.ideas ?? []}
            onClose={() => setIdeasOpen(false)}
            onCreateIdea={handleQuickAddIdea}
            onUpdateIdea={handleUpdateIdea}
            onDeleteIdea={handleDeleteIdea}
            onPromoteIdea={handlePromoteIdea}
          />

          {activeFocusSessions.length > 0 && !isHome && (
            <FocusWidget
              sessions={activeFocusSessions}
              items={boot?.items ?? []}
              selectedSessionId={selectedFocusSessionId}
              onSelectSession={setSelectedFocusSessionId}
              onPauseSession={(sid) => void handlePauseFocus(sid)}
              onResumeSession={(sid) => void handleResumeFocus(sid)}
              onStopSession={(sid, completed) => void handleStopFocus(sid, completed)}
            />
          )}

          <DemoConfirmModal
            mode={demoConfirm?.mode ?? null}
            preview={demoConfirm?.preview ?? null}
            busy={demoBusy}
            onCancel={() => setDemoConfirm(null)}
            onConfirm={() => {
              if (demoConfirm?.mode === "clear") {
                void executeClearDemo();
              } else if (demoConfirm?.mode === "seed") {
                void executeSeedDemo();
              }
            }}
          />

          <ReminderCard
            reminder={activeReminder}
            pack={activePack}
            onDismiss={() => setActiveReminder(null)}
            onComplete={(id) => {
              if (id) void handleComplete(id);
            }}
            onSnooze={async (id, mins) => {
              if (!id) {
                pushToast(
                  "info",
                  `演示推迟 ${mins >= 24 * 60 ? "到明天" : mins >= 60 ? `${mins / 60} 小时` : `${mins} 分钟`}`,
                );
                return;
              }
              try {
                markLocalMutation();
                await api.deferItem(id, null, Date.now() + mins * 60_000);
                await refresh();
                pushToast(
                  "info",
                  `已推迟提醒 ${mins >= 24 * 60 ? "到明天" : mins >= 60 ? `${mins / 60} 小时` : `${mins} 分钟`}`,
                );
              } catch (err) {
                pushToast("error", `顺延失败：${String(err)}`);
              }
            }}
            onOpenDetail={(id) => {
              if (!id) return;
              setActiveModuleId(null);
              selectTab("timetable");
              setSelectedId(id);
            }}
          />

          <CloseChoiceModal
            open={closeModalOpen}
            onCancel={() => setCloseModalOpen(false)}
            onChoose={handleCloseChoice}
          />

          <WelcomeOnboardingModal
            open={welcomeOnboardingOpen}
            packs={packs}
            activePackId={activePack.id}
            aiStatus={aiStatus}
            aiInstalling={aiInstalling}
            onInstallAndActivatePack={handleInstallOnboardingPack}
            onSelectInstalledPack={handleSelectOnboardingPack}
            onInstallAiTargets={handleInstallAiTargets}
            onNotify={(m) => pushToast("success", m)}
            onError={(m) => pushToast("error", m)}
            onComplete={handleCompleteOnboarding}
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
