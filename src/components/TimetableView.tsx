import { memo, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Flame,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Timer,
  X,
} from "lucide-react";
import type {
  ActionPlaybook,
  AiIntegrationStatus,
  DailyItemView,
  FocusSession,
  Item,
  ItemStatus,
  ModuleRecord,
  PulseWidget,
  RolloverSummary,
  SignalAction,
  SignalRecord,
} from "../lib/types";
import {
  daysElapsed,
  formatDueRelative,
  formatHM,
  getAgentStyle,
  getEventPaletteSlot,
  isAiAgent,
} from "../lib/agentMeta";
import {
  buildNowCandidates,
  buildUnifiedTodayFeed,
  formatSignalActionLabel,
  getFlexibleDotTone,
  isLiveScheduledItem,
  pickNowCandidate,
  sameLocalDay,
  selectHomePulseTiles,
} from "../lib/workbenchLogic";
import { Tooltip } from "./Tooltip";

export interface TimetableViewProps {
  items: Item[];
  dailies: DailyItemView[];
  rollover: RolloverSummary;
  modules: ModuleRecord[];
  pulseWidgets: PulseWidget[];
  signals: SignalRecord[];
  aiStatus: AiIntegrationStatus | null;
  aiInstalling?: boolean;
  todayFocusMin: number;
  selectedId: string | null;
  activeFocus: FocusSession | null;
  focusPaused: boolean;
  focusPausedTotalMs: number;
  focusPausedAtMs: number | null;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onDeferTomorrow: (id: string) => void;
  onUpdatePlaybook: (id: string, pb: ActionPlaybook) => void;
  onToggleDaily: (itemId: string, done: boolean) => void;
  onSettleYesterdayDaily: (
    itemId: string,
    logicalDate: string,
    status: ItemStatus,
    skipReason?: string,
  ) => void;
  onQuickAddToday: (title: string) => void;
  onScheduleDrop: (itemId: string, startMs: number, endMs: number | null) => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
  onStartFocus: (itemId: string | null) => void;
  onToggleFocusPause: () => void;
  onStopFocus: (completed: boolean) => void;
  onOpenPlanHabits: () => void;
  onOpenPlanBacklog: () => void;
  onOpenModuleDrawer: () => void;
  onQuickInstallAi: () => void;
  onOpenModule: (moduleId: string, route?: string | null) => void;
  onActSignal: (signalId: string, action: SignalAction) => void;
}

type ScheduleMode = "day" | "three_day" | "week";

const WD_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function startOfDay(base: Date): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate());
}

function startOfWeekMon(base: Date): Date {
  const d = startOfDay(base);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function sameDay(a: Date, b: Date): boolean {
  return sameLocalDay(a, b);
}

function formatDurationBadge(
  startMs: number,
  endMs: number | null,
  plannedMin?: number | null,
): string {
  const mins =
    endMs != null
      ? Math.max(15, Math.round((endMs - startMs) / 60_000))
      : plannedMin && plannedMin > 0
        ? plannedMin
        : 60;
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  if (mins > 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h${m}m`;
  }
  return `${mins}m`;
}

function formatFocusMinutes(totalMin: number): string {
  const m = Math.max(0, Math.round(totalMin));
  if (m === 0) return "0 分钟";
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

function formatStopwatch(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatRelativeAgo(tsMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m 前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h 前`;
  return `${Math.floor(hrs / 24)}天前`;
}

function statusDotColor(status: PulseWidget["status"]): string {
  switch (status) {
    case "critical":
      return "var(--danger)";
    case "warn":
      return "var(--warn)";
    case "ok":
      return "var(--ok)";
    default:
      return "var(--text-muted)";
  }
}

export const TimetableView = memo(function TimetableView({
  items,
  dailies,
  rollover,
  modules,
  pulseWidgets,
  signals,
  aiStatus,
  aiInstalling = false,
  todayFocusMin,
  selectedId,
  activeFocus,
  focusPaused,
  focusPausedTotalMs,
  focusPausedAtMs,
  onSelectItem,
  onCompleteItem,
  onDeferTomorrow,
  onUpdatePlaybook,
  onToggleDaily,
  onSettleYesterdayDaily,
  onQuickAddToday,
  onScheduleDrop,
  onCreateAtSlot,
  onStartFocus,
  onToggleFocusPause,
  onStopFocus,
  onOpenPlanHabits,
  onOpenPlanBacklog,
  onOpenModuleDrawer,
  onQuickInstallAi,
  onOpenModule,
  onActSignal,
}: TimetableViewProps) {
  const [mode, setMode] = useState<ScheduleMode>("day");
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfDay(new Date()));
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  const [draft, setDraft] = useState("");
  const [dragDayIdx, setDragDayIdx] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [focusCursor, setFocusCursor] = useState(0);
  const [doneExpanded, setDoneExpanded] = useState(false);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!activeFocus) {
      setElapsedSec(0);
      return;
    }
    const sync = () => {
      const refNow = focusPaused && focusPausedAtMs !== null ? focusPausedAtMs : Date.now();
      setElapsedSec(
        Math.max(0, Math.floor((refNow - activeFocus.started_at - focusPausedTotalMs) / 1000)),
      );
    };
    sync();
    if (focusPaused) return;
    const t = window.setInterval(sync, 1000);
    return () => window.clearInterval(t);
  }, [activeFocus, focusPaused, focusPausedTotalMs, focusPausedAtMs]);

  const nowMs = nowTick.getTime();

  const days = useMemo(() => {
    const out: Date[] = [];
    if (mode === "day") {
      out.push(anchorDate);
    } else if (mode === "three_day") {
      for (let i = 0; i < 3; i++) {
        const d = new Date(anchorDate);
        d.setDate(d.getDate() + i);
        out.push(d);
      }
    } else {
      const mon = startOfWeekMon(anchorDate);
      for (let i = 0; i < 7; i++) {
        const d = new Date(mon);
        d.setDate(d.getDate() + i);
        out.push(d);
      }
    }
    return out;
  }, [mode, anchorDate]);

  const scheduledItems = useMemo(
    () =>
      items.filter(
        (i) =>
          !i.deleted_at &&
          !i.is_daily &&
          (i.time_kind === "fixed" || i.time_kind === "open_day") &&
          i.start_at != null &&
          i.status !== "archived",
      ),
    [items],
  );

  // Unified Today feed via single tested pure logic source (filters expired & snoozed signals)
  const todayFeed = useMemo(
    () =>
      buildUnifiedTodayFeed({
        items,
        modules,
        signals,
        anchorDate: days[0],
        nowMs,
      }),
    [items, modules, signals, days, nowMs],
  );

  const overdueItems = todayFeed.overdueItems;
  const actionableSignals = todayFeed.actionableSignals;
  const todayFlexibleItems = todayFeed.flexibleItems;
  const hiddenBacklogCount = todayFeed.hiddenBacklogCount;
  const ongoingItems = todayFeed.ongoingItems;

  // Row 1 Right: Up to 3 native monochrome Pulse tiles (with critical auto-bubble)
  const activePulseTiles = useMemo(
    () => selectHomePulseTiles(modules, pulseWidgets, 3),
    [modules, pulseWidgets],
  );

  const dayGroups = useMemo(() => {
    return days.map((day) => {
      const list = scheduledItems
        .filter((i) => sameDay(new Date(i.start_at!), day))
        .sort((a, b) => (a.start_at ?? 0) - (b.start_at ?? 0));
      const done = list.filter((i) => i.status === "completed");
      const active = list.filter((i) => i.status !== "completed");
      return { day, all: list, done, active };
    });
  }, [days, scheduledItems]);

  const isLiveItem = (it: Item, refMs: number): boolean =>
    isLiveScheduledItem(it, refMs, activeFocus?.item_id);

  const todayGroup = dayGroups[0];
  const todayDoneList = todayFeed.completedToday;
  const todayOpenActionCount = todayFeed.openActionCount;
  const todayTotalCount = todayFeed.totalActionCount;
  const todayPct = todayFeed.completionPct;
  const doneDailyCount = dailies.filter((d) => d.occurrence.status === "completed").length;

  // Build deterministic focus candidates for "现在做" (including timed daily habits in [-15m, +30m])
  const focusCandidates = useMemo(
    () =>
      buildNowCandidates({
        activeFocus: null,
        items,
        dailies,
        feed: todayFeed,
        anchorDate: todayGroup.day,
        nowMs,
      }),
    [items, dailies, todayFeed, todayGroup.day, nowMs],
  );

  const currentCandidate = pickNowCandidate(focusCandidates, focusCursor);

  const activeFocusItem = activeFocus?.item_id
    ? items.find((i) => i.id === activeFocus.item_id) ?? null
    : null;

  const heroItemId = activeFocus
    ? activeFocusItem?.id ?? null
    : currentCandidate?.kind === "item"
      ? currentCandidate.item.id
      : null;

  // AI client connection status for conditional 1-line bar on 0-plugin home
  const connectedAiClients = useMemo(
    () => (aiStatus?.clients ?? []).filter((c) => c.installed),
    [aiStatus],
  );
  const detectedAiClients = useMemo(
    () => (aiStatus?.clients ?? []).filter((c) => c.detected && !c.installed),
    [aiStatus],
  );
  const showConditionalAiBar =
    connectedAiClients.length === 0 && detectedAiClients.length > 0;

  const shiftAnchor = (delta: number) => {
    const next = new Date(anchorDate);
    const step = mode === "day" ? 1 : mode === "three_day" ? 3 : 7;
    next.setDate(next.getDate() + delta * step);
    setAnchorDate(next);
  };

  const handleToggleStep = (it: Item, stepId: string) => {
    if (!it.playbook) return;
    const nextSteps = it.playbook.steps.map((s) =>
      s.id === stepId ? { ...s, done: !s.done } : s,
    );
    onUpdatePlaybook(it.id, { ...it.playbook, steps: nextSteps });
  };

  const nextDropTimestamp = (day: Date, now: Date): number => {
    if (sameDay(day, now)) {
      const mins = now.getHours() * 60 + now.getMinutes();
      const rounded = Math.ceil((mins + 15) / 30) * 30;
      const clamped = Math.min(22 * 60, Math.max(8 * 60, rounded));
      return new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        Math.floor(clamped / 60),
        clamped % 60,
      ).getTime();
    }
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 30).getTime();
  };

  const handleDropOnDay = (day: Date, e: React.DragEvent) => {
    e.preventDefault();
    setDragDayIdx(null);
    const id = e.dataTransfer.getData("text/vetrobox-item");
    if (!id) return;
    const dragged = items.find((x) => x.id === id);
    const targetStart = nextDropTimestamp(day, nowTick);
    const durMs =
      dragged?.start_at != null && dragged?.end_at != null
        ? Math.max(30 * 60_000, dragged.end_at - dragged.start_at)
        : (dragged?.planned_min ?? 60) * 60_000;
    const nextEnd = dragged?.time_kind === "open_day" ? null : targetStart + durMs;
    onScheduleDrop(id, targetStart, nextEnd);
  };

  const handleQuickCreateForDay = (day: Date) => {
    const st = nextDropTimestamp(day, nowTick);
    onCreateAtSlot(st, st + 60 * 60_000);
  };

  const submitDraft = () => {
    const t = draft.trim();
    if (!t) return;
    onQuickAddToday(t);
    setDraft("");
  };

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const wdFirst = WD_NAMES[(firstDay.getDay() + 6) % 7];
  const hasPlugins = activePulseTiles.length > 0;
  const firstUnsettled = rollover.unsettled_occurrences[0] ?? null;

  return (
    <section
      data-glass-region="timetable"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-4 overflow-y-auto glass-scroll flex flex-col gap-3"
    >
      {/* Compact Header */}
      <div className="relative z-10 pb-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-baseline gap-2.5 flex-wrap">
          <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <CalendarDays className="w-4.5 h-4.5 text-[var(--accent)]" />
            {mode === "day"
              ? `${firstDay.getMonth() + 1}月${firstDay.getDate()}日 · ${wdFirst}`
              : `${firstDay.getFullYear()}年 ${firstDay.getMonth() + 1}月`}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular">
            {mode === "day"
              ? todayOpenActionCount > 0
                ? `今天还剩 ${todayOpenActionCount} 件事`
                : "今天的事情已经全部做完"
              : `${firstDay.getMonth() + 1}/${firstDay.getDate()} – ${lastDay.getMonth() + 1}/${lastDay.getDate()}`}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {mode !== "day" && (
            <div className="inline-flex items-center rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] p-0.5">
              <button
                type="button"
                aria-label="上一周期"
                onClick={() => shiftAnchor(-1)}
                className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(startOfDay(new Date()))}
                className="px-2.5 h-6.5 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
              >
                今天
              </button>
              <button
                type="button"
                aria-label="下一周期"
                onClick={() => shiftAnchor(1)}
                className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            {(
              [
                { k: "day", label: "今天" },
                { k: "three_day", label: "近3天" },
                { k: "week", label: "本周" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.k}
                type="button"
                onClick={() => setMode(opt.k)}
                className={`h-7 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  mode === opt.k
                    ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => handleQuickCreateForDay(firstDay)}
            className="h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> 新建
          </button>
        </div>
      </div>

      {/* ==================== DEFAULT MODE: CLEAN 2-ROW BENTO HOME ==================== */}
      {mode === "day" ? (
        (() => {
          const { day } = todayGroup;
          const active = todayFeed.scheduledActive;
          const isToday = sameDay(day, nowTick);
          let nowInsertIndex = -1;
          if (isToday && active.length > 0) {
            const firstAfterNow = active.findIndex((it) => (it.start_at ?? 0) > nowMs);
            nowInsertIndex = firstAfterNow >= 0 ? firstAfterNow : active.length;
          }

          type TimelineEntry =
            | { kind: "overdue"; key: string; item: Item }
            | { kind: "signal"; key: string; signal: SignalRecord }
            | { kind: "now"; key: string }
            | { kind: "scheduled"; key: string; item: Item }
            | { kind: "flexible"; key: string; item: Item }
            | { kind: "done"; key: string };

          const timelineEntries: TimelineEntry[] = [];
          for (const it of overdueItems) {
            timelineEntries.push({ kind: "overdue", key: `ov-${it.id}`, item: it });
          }
          for (const sig of actionableSignals) {
            timelineEntries.push({ kind: "signal", key: `sig-${sig.id}`, signal: sig });
          }
          active.forEach((it, idx) => {
            if (isToday && idx === nowInsertIndex) {
              timelineEntries.push({ kind: "now", key: "now-marker" });
            }
            timelineEntries.push({ kind: "scheduled", key: `sch-${it.id}`, item: it });
          });
          if (isToday && active.length > 0 && nowInsertIndex === active.length) {
            timelineEntries.push({ kind: "now", key: "now-marker" });
          }
          for (const it of todayFlexibleItems) {
            timelineEntries.push({ kind: "flexible", key: `flex-${it.id}`, item: it });
          }
          if (todayDoneList.length > 0) {
            timelineEntries.push({ kind: "done", key: "done-summary" });
          }

          return (
            <div className="relative z-10 flex-1 min-h-0 flex flex-col gap-3">
              {/* ROW 1: "现在做" + "今日进度" (0 plugins) OR up to 3 native monochrome status tiles */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 shrink-0">
                {/* Left: 现在做 */}
                <div
                  className={`${
                    hasPlugins ? "lg:col-span-5" : "lg:col-span-7"
                  } lg-card rounded-[18px] px-4 py-3.5 flex flex-col justify-between gap-2.5 min-w-0`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          activeFocus && !focusPaused ? "open-pulse" : ""
                        }`}
                        style={{
                          background: activeFocus
                            ? "var(--ok)"
                            : currentCandidate?.kind === "item" && currentCandidate.urgent
                              ? "var(--danger)"
                              : currentCandidate?.kind === "signal" &&
                                  currentCandidate.signal.severity === "critical"
                                ? "var(--danger)"
                                : "var(--text-secondary)",
                        }}
                      />
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                        现在做
                      </span>
                      {!activeFocus && currentCandidate && (
                        <span className="text-[11.5px] text-[var(--text-muted)] truncate">
                          · {currentCandidate.reason}
                        </span>
                      )}
                      {activeFocus && (
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                          · {focusPaused ? "已暂停" : "专注计时中"}
                        </span>
                      )}
                    </div>

                    {!activeFocus && focusCandidates.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setFocusCursor((c) => c + 1)}
                        className="h-6.5 px-2.5 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw className="w-3 h-3" /> 换一件
                      </button>
                    )}
                  </div>

                  {/* Hero focus body */}
                  {activeFocus ? (
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2.5 flex-wrap">
                          <span className="tabular font-mono text-[22px] font-bold tracking-tight text-[var(--text-primary)] leading-none">
                            {formatStopwatch(elapsedSec)}
                          </span>
                          <button
                            type="button"
                            onClick={() => activeFocusItem && onSelectItem(activeFocusItem.id)}
                            className="text-[14px] font-semibold text-[var(--text-primary)] hover:opacity-85 truncate text-left cursor-pointer"
                          >
                            {activeFocusItem?.title || "自由计时"}
                          </button>
                        </div>
                        {activeFocusItem?.playbook?.steps.some((s) => !s.done) && (
                          <div className="mt-1 text-[12px] text-[var(--text-muted)] truncate">
                            下一步：{activeFocusItem.playbook.steps.find((s) => !s.done)?.text}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={onToggleFocusPause}
                          className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          {focusPaused ? (
                            <>
                              <Play className="w-3 h-3" /> 继续
                            </>
                          ) : (
                            <>
                              <Pause className="w-3 h-3" /> 暂停
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onStopFocus(true);
                            if (activeFocusItem) {
                              if (activeFocusItem.is_daily) {
                                // Safely settle today's occurrence without corrupting the daily template Item!
                                onToggleDaily(activeFocusItem.id, true);
                              } else if (activeFocusItem.status !== "completed") {
                                onCompleteItem(activeFocusItem.id);
                              }
                            }
                          }}
                          className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" />{" "}
                          {activeFocusItem?.is_daily ? "完成打卡" : "完成"}
                        </button>
                        <Tooltip label="仅结束计时，不标记完成" side="top">
                          <button
                            type="button"
                            aria-label="结束计时"
                            onClick={() => onStopFocus(true)}
                            className="h-8 w-8 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Square className="w-3 h-3 fill-current" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  ) : currentCandidate?.kind === "item" ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-3 flex-wrap">
                        <button
                          type="button"
                          onClick={() => onSelectItem(currentCandidate.item.id)}
                          className="text-[15.5px] font-semibold text-[var(--text-primary)] hover:opacity-85 truncate text-left cursor-pointer min-w-0 flex-1"
                        >
                          {currentCandidate.item.title}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onStartFocus(currentCandidate.item.id)}
                            className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3 fill-current" /> 开始计时
                          </button>
                          <button
                            type="button"
                            onClick={() => onCompleteItem(currentCandidate.item.id)}
                            className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" /> 已完成
                          </button>
                        </div>
                      </div>

                      {currentCandidate.item.playbook &&
                        currentCandidate.item.playbook.steps.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {currentCandidate.item.playbook.steps
                              .slice(0, hasPlugins ? 2 : 3)
                              .map((st) => (
                                <button
                                  key={st.id}
                                  type="button"
                                  onClick={() => handleToggleStep(currentCandidate.item, st.id)}
                                  className={`h-6.5 px-2.5 rounded-lg text-[11.5px] border inline-flex items-center gap-1.5 max-w-[220px] cursor-pointer transition-colors ${
                                    st.done
                                      ? "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-muted)] line-through"
                                      : "bg-[var(--glass-sub-bg)] border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  <span
                                    className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                      st.done
                                        ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--text-on-accent)]"
                                        : "border-[var(--text-muted)]"
                                    }`}
                                  >
                                    {st.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                                  </span>
                                  <span className="truncate">{st.text}</span>
                                </button>
                              ))}
                          </div>
                        )}
                    </div>
                  ) : currentCandidate?.kind === "daily" ? (
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0 flex-1">
                        <div className="text-[15.5px] font-semibold text-[var(--text-primary)] truncate">
                          {currentCandidate.daily.item.title}
                        </div>
                        <div className="mt-0.5 text-[12px] text-[var(--text-muted)] tabular">
                          已连续 {currentCandidate.daily.current_streak} 天 · 预计{" "}
                          {currentCandidate.daily.item.recurrence?.duration_min ?? 30} 分钟
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleDaily(currentCandidate.daily.item.id, true)}
                          className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> 完成打卡
                        </button>
                        <button
                          type="button"
                          onClick={() => onStartFocus(currentCandidate.daily.item.id)}
                          className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Play className="w-3 h-3" /> 计时
                        </button>
                      </div>
                    </div>
                  ) : currentCandidate?.kind === "signal" ? (
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold text-[var(--text-primary)] truncate">
                          {currentCandidate.signal.title}
                        </div>
                        {currentCandidate.signal.summary && (
                          <div className="mt-0.5 text-[12px] text-[var(--text-muted)] truncate">
                            {currentCandidate.signal.summary}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {currentCandidate.signal.actions.slice(0, 2).map((act, idx) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => onActSignal(currentCandidate.signal.id, act)}
                            className={`h-8 px-3 rounded-full text-[12px] font-semibold cursor-pointer whitespace-nowrap transition-opacity ${
                              idx === 0 || act.style === "primary"
                                ? "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                                : "bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            {formatSignalActionLabel(act)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          手头暂时没有待办
                        </div>
                        <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                          可以休息一下，或者直接开始一段自由专注
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onStartFocus(null)}
                        className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Timer className="w-3.5 h-3.5" /> 自由计时
                      </button>
                    </div>
                  )}
                </div>

                {/* Right: 0 plugins -> 今日进度 (5 col); 1+ plugins -> up to 3 native monochrome status tiles (7 col) */}
                {!hasPlugins ? (
                  <div className="lg:col-span-5 lg-card rounded-[18px] px-4 py-3.5 flex flex-col justify-between gap-2 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                        今日进度
                      </span>
                      <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                        已专注 {formatFocusMinutes(todayFocusMin)}
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-2">
                        <span className="tabular font-mono text-[24px] font-bold tracking-tight text-[var(--text-primary)] leading-none">
                          {todayDoneList.length} / {todayTotalCount}
                        </span>
                        <span className="text-[12px] text-[var(--text-muted)]">项已完成</span>
                      </div>
                      <span className="tabular font-mono text-[13px] font-semibold text-[var(--text-secondary)]">
                        {todayPct}%
                      </span>
                    </div>

                    <div className="h-1.5 rounded-full bg-[var(--glass-surface-soft)] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300 bg-[var(--text-primary)]"
                        style={{
                          width: `${Math.max(todayPct, todayDoneList.length > 0 ? 6 : 0)}%`,
                          opacity: 0.82,
                        }}
                      />
                    </div>

                    {/* Conditional 1-line AI integration bar (only when 0 AI clients connected) */}
                    {showConditionalAiBar ? (
                      <div className="pt-1.5 border-t border-[var(--hairline)] flex items-center justify-between gap-2">
                        <span className="text-[11.5px] text-[var(--text-secondary)] truncate inline-flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          检测到本机{" "}
                          {detectedAiClients
                            .slice(0, 2)
                            .map((c) => c.name.split(" /")[0])
                            .join("、")}
                        </span>
                        <button
                          type="button"
                          disabled={aiInstalling}
                          onClick={onQuickInstallAi}
                          className="h-6.5 px-2.5 rounded-full text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {aiInstalling ? "接入中…" : "一键接入"}
                        </button>
                      </div>
                    ) : (
                      <div className="pt-1 border-t border-[var(--hairline)] flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                        <span className="truncate">
                          习惯 {doneDailyCount}/{dailies.length}
                          {connectedAiClients.length > 0
                            ? ` · 已接入 ${connectedAiClients.length} 个 AI 助手`
                            : ""}
                        </span>
                        <button
                          type="button"
                          onClick={onOpenModuleDrawer}
                          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap shrink-0"
                        >
                          接入子工作台 →
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    className={`lg:col-span-7 grid gap-2.5 ${
                      activePulseTiles.length === 1
                        ? "grid-cols-1 sm:grid-cols-2"
                        : "grid-cols-1 sm:grid-cols-3"
                    }`}
                  >
                    {activePulseTiles.map((tile) => {
                      return (
                        <button
                          key={tile.module_id}
                          type="button"
                          onClick={() => onOpenModule(tile.module_id, tile.target_route)}
                          className="lg-card rounded-[18px] px-3.5 py-3 text-left flex flex-col justify-between gap-1.5 hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer min-w-0"
                        >
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ background: statusDotColor(tile.status) }}
                              />
                              <span className="text-[12px] font-semibold text-[var(--text-secondary)] truncate">
                                {tile.label}
                              </span>
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)] tabular shrink-0">
                              {formatRelativeAgo(tile.updated_at, nowMs)}
                            </span>
                          </div>

                          <div className="flex items-baseline gap-1.5 min-w-0">
                            <span className="tabular font-mono text-[22px] font-bold tracking-tight text-[var(--text-primary)] leading-none truncate">
                              {tile.value}
                            </span>
                            {tile.delta && (
                              <span className="tabular text-[11.5px] font-semibold text-[var(--text-secondary)] truncate">
                                {tile.delta}
                              </span>
                            )}
                          </div>

                          <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                            {tile.pending_count && tile.pending_count > 0
                              ? `${tile.pending_count} 项待确认 →`
                              : tile.footer_text || "运行正常"}
                          </div>
                        </button>
                      );
                    })}

                    {/* When fewer than 3 external tiles, fill last slot with compact built-in "今天" summary */}
                    {activePulseTiles.length < 3 && (
                      <div className="lg-card rounded-[18px] px-3.5 py-3 flex flex-col justify-between gap-1.5 min-w-0">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-secondary)] shrink-0" />
                            <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                              今天
                            </span>
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)] tabular">
                            {todayPct}%
                          </span>
                        </div>
                        <div className="flex items-baseline gap-1.5">
                          <span className="tabular font-mono text-[22px] font-bold tracking-tight text-[var(--text-primary)] leading-none">
                            {todayDoneList.length}/{todayTotalCount}
                          </span>
                          <span className="text-[11.5px] text-[var(--text-muted)]">已完成</span>
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)] truncate tabular">
                          专注 {formatFocusMinutes(todayFocusMin)} · 习惯 {doneDailyCount}/
                          {dailies.length}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* ROW 2: Left 7 col (Unified "今天要做") + Right 5 col (Stacked "每日习惯" + "长期事项") */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 flex-1 min-h-0 items-stretch">
                {/* LEFT 7 COL: The ONLY "今天要做" actionable list */}
                <div
                  className={`lg:col-span-7 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2 min-h-0 transition-colors ${
                    dragDayIdx === 0 ? "ring-1 ring-[var(--rim-bright)]" : ""
                  }`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("text/vetrobox-item")) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragDayIdx !== 0) setDragDayIdx(0);
                    }
                  }}
                  onDragLeave={() => setDragDayIdx(null)}
                  onDrop={(e) => handleDropOnDay(day, e)}
                >
                  <div className="flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        今天要做
                      </span>
                      <span className="tabular text-[11.5px] text-[var(--text-muted)]">
                        {todayOpenActionCount} 项
                      </span>
                    </div>
                    {hiddenBacklogCount > 0 && (
                      <button
                        type="button"
                        onClick={onOpenPlanBacklog}
                        className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        全部待办 ({todayFeed.allUnscheduledInboxCount})
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Unified continuous vertical timeline: EVERY row shares [64px time/status | 18px centered rail+node | 1fr aligned card], ZERO left vertical bars */}
                  <div className="flex-1 min-h-[200px] overflow-y-auto glass-scroll pr-0.5 flex flex-col">
                    {timelineEntries.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center py-8 gap-1.5">
                        <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          今天还没有安排事项
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)]">
                          在下方直接输入回车，或点右上角「新建」安排时间
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col">
                        {todayOpenActionCount === 0 && todayDoneList.length > 0 && (
                          <div className="mb-3 rounded-2xl px-4 py-4 text-center bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                              今天的安排已全部完成
                            </div>
                            <div className="mt-1 text-[12px] text-[var(--text-muted)]">
                              在下方直接输入回车，或点右上角「新建」继续安排
                            </div>
                          </div>
                        )}

                        {timelineEntries.map((entry, rowIdx) => {
                          const isFirst = rowIdx === 0;
                          const isLast = rowIdx === timelineEntries.length - 1;
                          const topRailClass = isFirst
                            ? "bg-transparent"
                            : "bg-[var(--hairline-strong)]";
                          const bottomRailClass = isLast
                            ? "bg-transparent"
                            : "bg-[var(--hairline-strong)]";

                          if (entry.kind === "now") {
                            return (
                              <div
                                key={entry.key}
                                className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch select-none"
                              >
                                <div className="text-right pr-0.5 pt-[3px]">
                                  <span className="tabular font-mono text-[11px] font-semibold text-[var(--now-line)] leading-tight">
                                    {formatHM(nowMs)}
                                  </span>
                                </div>
                                <div className="flex flex-col items-center">
                                  <span
                                    aria-hidden="true"
                                    className={`w-px h-[4px] shrink-0 ${topRailClass}`}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className="my-[3px] w-2 h-2 rounded-full shrink-0"
                                    style={{
                                      background: "var(--now-line)",
                                      boxShadow:
                                        "0 0 0 3px color-mix(in srgb, var(--now-line) 18%, transparent)",
                                    }}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={`w-px flex-1 min-h-[4px] ${bottomRailClass}`}
                                  />
                                </div>
                                <div
                                  className={`flex items-center gap-2 pt-[2px] ${
                                    isLast ? "" : "pb-1.5"
                                  }`}
                                >
                                  <span className="text-[11px] font-semibold text-[var(--now-line)] shrink-0">
                                    现在
                                  </span>
                                  <span
                                    className="flex-1 h-px"
                                    style={{
                                      background:
                                        "linear-gradient(90deg, var(--now-line) 0%, transparent 100%)",
                                      opacity: 0.42,
                                    }}
                                  />
                                </div>
                              </div>
                            );
                          }

                          if (entry.kind === "overdue") {
                            const it = entry.item;
                            const due = it.due_at ? formatDueRelative(it.due_at) : null;
                            const isSel = selectedId === it.id;
                            const isHeroNow = it.id === heroItemId;
                            const ag = getAgentStyle(it.source.agent);
                            const showAg = isAiAgent(it.source.agent);
                            return (
                              <div
                                key={entry.key}
                                className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch"
                              >
                                <div className="text-right select-none pr-0.5 pt-[8px] min-w-0">
                                  <div className="text-[11.5px] font-semibold text-[var(--danger)] leading-tight tabular whitespace-nowrap">
                                    {due ? due.text : "已逾期"}
                                  </div>
                                </div>
                                <div className="flex flex-col items-center">
                                  <span
                                    aria-hidden="true"
                                    className={`w-px h-[9px] shrink-0 ${topRailClass}`}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className="my-[3px] w-2 h-2 rounded-full shrink-0 bg-[var(--danger)]"
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={`w-px flex-1 min-h-[6px] ${bottomRailClass}`}
                                  />
                                </div>
                                <div className={`min-w-0 ${isLast ? "" : "pb-1.5"}`}>
                                  <div
                                    onClick={() => onSelectItem(it.id)}
                                    className={`rounded-2xl px-3.5 py-[7px] border transition-colors cursor-pointer flex items-center justify-between gap-2.5 flex-wrap min-w-0 ${
                                      isSel
                                        ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                                        : "lg-sub hover:bg-[var(--glass-surface-hover)]"
                                    }`}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="text-[13px] font-semibold leading-[1.38] text-[var(--text-primary)] truncate">
                                        {it.title}
                                      </div>
                                      {showAg && (
                                        <div className="mt-0.5 text-[11px] font-mono text-[var(--text-muted)]">
                                          {ag.short}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {isHeroNow ? (
                                        <span className="h-7 px-2.5 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] inline-flex items-center whitespace-nowrap">
                                          当前焦点
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onCompleteItem(it.id);
                                          }}
                                          className="h-7 px-2.5 rounded-xl text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                                        >
                                          已完成
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onDeferTomorrow(it.id);
                                        }}
                                        className="h-7 px-2.5 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                                      >
                                        顺延明天
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          if (entry.kind === "signal") {
                            const sig = entry.signal;
                            const isCrit = sig.severity === "critical";
                            const dotColor = isCrit
                              ? "var(--danger)"
                              : sig.severity === "warn"
                                ? "var(--warn)"
                                : "var(--ok)";
                            const hasDismiss = sig.actions.some((a) => a.type === "dismiss");
                            const leftTag = sig.metric?.value || (isCrit ? "紧急" : "提醒");
                            return (
                              <div
                                key={entry.key}
                                className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch"
                              >
                                <div className="text-right select-none pr-0.5 pt-[8px] min-w-0">
                                  <div
                                    className="text-[11.5px] font-mono font-semibold leading-tight truncate tabular"
                                    style={{
                                      color: isCrit ? "var(--danger)" : "var(--text-secondary)",
                                    }}
                                  >
                                    {leftTag}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                                    {sig.module_label || sig.module_id}
                                  </div>
                                </div>
                                <div className="flex flex-col items-center">
                                  <span
                                    aria-hidden="true"
                                    className={`w-px h-[9px] shrink-0 ${topRailClass}`}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className="my-[3px] w-2 h-2 rounded-full shrink-0"
                                    style={{ background: dotColor }}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={`w-px flex-1 min-h-[6px] ${bottomRailClass}`}
                                  />
                                </div>
                                <div className={`min-w-0 ${isLast ? "" : "pb-1.5"}`}>
                                  <div className="lg-sub rounded-2xl px-3.5 py-[7px] flex items-center justify-between gap-2.5 flex-wrap min-w-0">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-[13px] font-semibold leading-[1.38] text-[var(--text-primary)] truncate">
                                          {sig.title}
                                        </span>
                                        {sig.hit_count > 1 && (
                                          <span className="font-mono tabular text-[11px] text-[var(--text-secondary)] shrink-0">
                                            ×{sig.hit_count}
                                          </span>
                                        )}
                                      </div>
                                      {sig.summary && (
                                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)] leading-snug truncate">
                                          {sig.summary}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {sig.actions.slice(0, 2).map((act, idx) => (
                                        <button
                                          key={act.id}
                                          type="button"
                                          onClick={() => onActSignal(sig.id, act)}
                                          className={`h-7 px-2.5 rounded-xl text-[11.5px] font-semibold cursor-pointer whitespace-nowrap transition-opacity ${
                                            idx === 0 || act.style === "primary"
                                              ? "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                                              : "bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                          }`}
                                        >
                                          {formatSignalActionLabel(act)}
                                        </button>
                                      ))}
                                      {!hasDismiss && (
                                        <Tooltip label="先放一边" side="top">
                                          <button
                                            type="button"
                                            aria-label={`忽略 ${sig.title}`}
                                            onClick={() =>
                                              onActSignal(sig.id, {
                                                id: "dismiss",
                                                label: "忽略",
                                                type: "dismiss",
                                              })
                                            }
                                            className="h-7 w-7 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                          </button>
                                        </Tooltip>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          if (entry.kind === "scheduled") {
                            const it = entry.item;
                            const isOpen = it.time_kind === "open_day";
                            const slotIdx = getEventPaletteSlot(it.id);
                            const ag = getAgentStyle(it.source.agent);
                            const showAg = isAiAgent(it.source.agent);
                            const isSel = selectedId === it.id;
                            const liveNow = isLiveItem(it, nowMs);
                            const steps = it.playbook?.steps ?? [];
                            const doneSteps = steps.filter((s) => s.done).length;
                            const expandInlineSteps =
                              steps.length > 0 &&
                              it.id !== heroItemId &&
                              todayOpenActionCount < 5;

                            return (
                              <div
                                key={entry.key}
                                className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch"
                              >
                                <div className="text-right select-none pr-0.5 pt-[8px] min-w-0">
                                  <div className="tabular font-mono text-[12px] font-semibold text-[var(--text-primary)] leading-tight">
                                    {formatHM(it.start_at!)}
                                  </div>
                                  {isOpen ? (
                                    <div className="mt-0.5 text-[11px] font-medium text-[var(--text-muted)] whitespace-nowrap">
                                      不限时长
                                    </div>
                                  ) : (
                                    <div className="mt-0.5 tabular font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                                      至{" "}
                                      {formatHM(
                                        it.end_at ??
                                          it.start_at! + (it.planned_min ?? 60) * 60_000,
                                      )}
                                    </div>
                                  )}
                                </div>

                                <div className="flex flex-col items-center">
                                  <span
                                    aria-hidden="true"
                                    className={`w-px h-[9px] shrink-0 ${topRailClass}`}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={`my-[3px] w-2 h-2 rounded-full shrink-0 ${
                                      liveNow ? "open-pulse" : ""
                                    }`}
                                    style={{
                                      background: liveNow ? "var(--ok)" : "var(--text-secondary)",
                                    }}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={`w-px flex-1 min-h-[6px] ${bottomRailClass}`}
                                  />
                                </div>

                                <div className={`min-w-0 ${isLast ? "" : "pb-1.5"}`}>
                                  <div
                                    data-block="true"
                                    draggable
                                    onDragStart={(e) => {
                                      e.dataTransfer.setData("text/vetrobox-item", it.id);
                                      e.dataTransfer.effectAllowed = "move";
                                    }}
                                    onClick={() => onSelectItem(it.id)}
                                    className={`group rounded-2xl px-3.5 py-[7px] cursor-pointer transition-[box-shadow,background-color] duration-150 select-none min-w-0 ${
                                      isOpen ? "rounded-b-[10px]" : ""
                                    }`}
                                    style={{
                                      background: isSel
                                        ? `var(--ev-${slotIdx}-hover)`
                                        : `var(--ev-${slotIdx}-bg)`,
                                      color: `var(--ev-${slotIdx}-fg)`,
                                      borderTop: `1px solid var(--ev-${slotIdx}-bdr)`,
                                      borderRight: `1px solid var(--ev-${slotIdx}-bdr)`,
                                      borderLeft: `1px solid var(--ev-${slotIdx}-bdr)`,
                                      borderBottom: isOpen
                                        ? `1px dashed var(--ev-${slotIdx}-bdr)`
                                        : `1px solid var(--ev-${slotIdx}-bdr)`,
                                      boxShadow: isSel
                                        ? "0 0 0 1.5px var(--text-primary)"
                                        : "var(--shadow-card)",
                                    }}
                                  >
                                    <div className="flex items-start justify-between gap-2 min-w-0">
                                      <div className="flex items-start gap-2 min-w-0 flex-1">
                                        <Tooltip label="标记完成" side="top">
                                          <button
                                            type="button"
                                            aria-label={`完成 ${it.title}`}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onCompleteItem(it.id);
                                            }}
                                            className="group/ck mt-[2px] w-4 h-4 rounded-full border border-current/45 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                                          >
                                            <Check className="w-2.5 h-2.5 opacity-0 group-hover/ck:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                                          </button>
                                        </Tooltip>

                                        <div className="min-w-0 flex-1">
                                          <div
                                            className="text-[13px] font-semibold leading-[1.38] truncate"
                                            style={{ color: `var(--ev-${slotIdx}-fg)` }}
                                          >
                                            {it.title}
                                          </div>
                                          <div
                                            className="mt-0.5 flex items-center gap-2 flex-wrap text-[11.5px]"
                                            style={{ color: `var(--ev-${slotIdx}-sub)` }}
                                          >
                                            {liveNow && (
                                              <span className="inline-flex items-center gap-1.5 font-medium">
                                                <span
                                                  aria-label="进行中"
                                                  className="open-pulse w-1.5 h-1.5 rounded-full inline-block shrink-0"
                                                  style={{ background: "var(--ok)" }}
                                                />
                                                进行中
                                              </span>
                                            )}
                                            <span className="tabular font-mono">
                                              {isOpen
                                                ? "不限时长"
                                                : formatDurationBadge(
                                                    it.start_at!,
                                                    it.end_at ?? null,
                                                    it.planned_min,
                                                  )}
                                            </span>
                                            {steps.length > 0 && !expandInlineSteps && (
                                              <span className="tabular font-mono">
                                                · {doneSteps}/{steps.length} 步
                                              </span>
                                            )}
                                            {showAg && (
                                              <span className="font-mono">{ag.short}</span>
                                            )}
                                            {it.has_detail && steps.length === 0 && (
                                              <FileText className="w-3 h-3 shrink-0" />
                                            )}
                                          </div>
                                        </div>
                                      </div>

                                      <Tooltip label="开始计时" side="top">
                                        <button
                                          type="button"
                                          aria-label={`开始计时 ${it.title}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onStartFocus(it.id);
                                          }}
                                          className="opacity-0 group-hover:opacity-100 w-6.5 h-6.5 rounded-full bg-[var(--glass-popover)] border border-[var(--hairline-strong)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                                        >
                                          <Play className="w-3 h-3 ml-0.5 text-[var(--text-primary)]" />
                                        </button>
                                      </Tooltip>
                                    </div>

                                    {expandInlineSteps && (
                                      <div
                                        className="mt-1.5 pt-1.5 border-t flex flex-col gap-1"
                                        style={{ borderColor: `var(--ev-${slotIdx}-bdr)` }}
                                      >
                                        {steps.slice(0, 3).map((st) => (
                                          <button
                                            key={st.id}
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleToggleStep(it, st.id);
                                            }}
                                            className="flex items-center gap-2 text-left text-[12px] leading-snug cursor-pointer"
                                            style={{
                                              color: st.done
                                                ? `var(--ev-${slotIdx}-sub)`
                                                : `var(--ev-${slotIdx}-fg)`,
                                            }}
                                          >
                                            <span
                                              className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                                st.done
                                                  ? "border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]"
                                                  : "border-current/45"
                                              }`}
                                            >
                                              {st.done && (
                                                <Check className="w-2.5 h-2.5 stroke-[2.5]" />
                                              )}
                                            </span>
                                            <span
                                              className={`truncate ${
                                                st.done ? "line-through" : ""
                                              }`}
                                            >
                                              {st.text}
                                            </span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          if (entry.kind === "flexible") {
                            const it = entry.item;
                            const ag = getAgentStyle(it.source.agent);
                            const showAg = isAiAgent(it.source.agent);
                            const due = it.due_at ? formatDueRelative(it.due_at) : null;
                            const steps = it.playbook?.steps ?? [];
                            const doneSteps = steps.filter((s) => s.done).length;
                            const isSel = selectedId === it.id;
                            const dotTone = getFlexibleDotTone(it, due?.state);

                            return (
                              <div
                                key={entry.key}
                                className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch"
                              >
                                <div className="text-right select-none pr-0.5 pt-[8px] min-w-0">
                                  <div
                                    className="text-[11.5px] leading-tight truncate tabular whitespace-nowrap"
                                    style={{
                                      color:
                                        dotTone === "danger"
                                          ? "var(--danger)"
                                          : dotTone === "warn"
                                            ? "var(--warn)"
                                            : "var(--text-muted)",
                                      fontWeight: dotTone ? 600 : 500,
                                    }}
                                  >
                                    {due ? due.text : "今天内"}
                                  </div>
                                  {due && (
                                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                      截止
                                    </div>
                                  )}
                                </div>

                                <div className="flex flex-col items-center">
                                  <span
                                    aria-hidden="true"
                                    className={`w-px h-[9px] shrink-0 ${topRailClass}`}
                                  />
                                  {dotTone ? (
                                    <span
                                      aria-hidden="true"
                                      className="my-[3px] w-2 h-2 rounded-full shrink-0"
                                      style={{
                                        background:
                                          dotTone === "danger" ? "var(--danger)" : "var(--warn)",
                                      }}
                                    />
                                  ) : (
                                    <span
                                      aria-hidden="true"
                                      className="my-[3px] w-2 h-2 rounded-full shrink-0 border-[1.5px] border-[var(--text-muted)] bg-transparent"
                                    />
                                  )}
                                  <span
                                    aria-hidden="true"
                                    className={`w-px flex-1 min-h-[6px] ${bottomRailClass}`}
                                  />
                                </div>

                                <div className={`min-w-0 ${isLast ? "" : "pb-1.5"}`}>
                                  <div
                                    draggable
                                    onDragStart={(e) => {
                                      e.dataTransfer.setData("text/vetrobox-item", it.id);
                                      e.dataTransfer.effectAllowed = "move";
                                    }}
                                    onClick={() => onSelectItem(it.id)}
                                    className={`group rounded-2xl px-3.5 py-[7px] border transition-colors cursor-pointer select-none flex items-center justify-between gap-2.5 min-w-0 ${
                                      isSel
                                        ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                                        : "lg-sub hover:bg-[var(--glass-surface-hover)]"
                                    }`}
                                  >
                                    <div className="flex items-start gap-2 min-w-0 flex-1">
                                      <Tooltip label="标记完成" side="top">
                                        <button
                                          type="button"
                                          aria-label={`完成 ${it.title}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onCompleteItem(it.id);
                                          }}
                                          className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--text-muted)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                                        >
                                          <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                                        </button>
                                      </Tooltip>

                                      <div className="min-w-0 flex-1">
                                        <div className="text-[13px] font-medium leading-[1.38] text-[var(--text-primary)] truncate">
                                          {it.title}
                                        </div>
                                        {(steps.length > 0 || showAg) && (
                                          <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                                            {steps.length > 0 && (
                                              <span className="tabular">
                                                {doneSteps}/{steps.length} 步
                                              </span>
                                            )}
                                            {showAg && (
                                              <span className="font-mono">{ag.short}</span>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>

                                    <Tooltip label="开始计时" side="top">
                                      <button
                                        type="button"
                                        aria-label={`开始计时 ${it.title}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onStartFocus(it.id);
                                        }}
                                        className="opacity-0 group-hover:opacity-100 w-6.5 h-6.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                                      >
                                        <Play className="w-3 h-3 ml-0.5 text-[var(--text-primary)]" />
                                      </button>
                                    </Tooltip>
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          // Collapsible completed summary row
                          return (
                            <div
                              key={entry.key}
                              className="shrink-0 grid grid-cols-[64px_18px_1fr] gap-x-1.5 items-stretch"
                            >
                              <div className="text-right text-[11px] text-[var(--text-muted)] pt-[6px] pr-0.5 select-none whitespace-nowrap">
                                已完成
                              </div>
                              <div className="flex flex-col items-center">
                                <span
                                  aria-hidden="true"
                                  className={`w-px h-[7px] shrink-0 ${topRailClass}`}
                                />
                                <span
                                  aria-hidden="true"
                                  className="my-[3px] w-2 h-2 rounded-full shrink-0 bg-[var(--ok)]"
                                />
                                <span
                                  aria-hidden="true"
                                  className={`w-px flex-1 min-h-[4px] ${bottomRailClass}`}
                                />
                              </div>
                              <div className="min-w-0 pb-1">
                                <button
                                  type="button"
                                  onClick={() => setDoneExpanded((v) => !v)}
                                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  <Check className="w-3 h-3 text-[var(--ok)] stroke-[2.5]" />
                                  <span>已完成 {todayDoneList.length} 项</span>
                                  <ChevronDown
                                    className={`w-3 h-3 transition-transform ${
                                      doneExpanded ? "rotate-180" : ""
                                    }`}
                                  />
                                </button>

                                {doneExpanded && (
                                  <div className="mt-1.5 flex flex-col gap-1">
                                    {todayDoneList.map((it) => (
                                      <button
                                        key={it.id}
                                        type="button"
                                        onClick={() => onSelectItem(it.id)}
                                        className="w-full rounded-xl px-3 py-1.5 text-left bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] flex items-center gap-2 cursor-pointer"
                                      >
                                        <Check className="w-3.5 h-3.5 text-[var(--ok)] shrink-0 stroke-[2.5]" />
                                        {it.start_at && (
                                          <span className="tabular font-mono text-[11.5px] text-[var(--text-muted)] shrink-0">
                                            {formatHM(it.start_at)}
                                          </span>
                                        )}
                                        <span className="text-[12.5px] text-[var(--text-secondary)] line-through truncate">
                                          {it.title}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* 6. Bottom single-line quick add */}
                  <div className="pt-2 border-t border-[var(--hairline)] shrink-0">
                    <div className="flex items-center gap-2 h-9 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] focus-within:border-[var(--rim-bright)] transition-colors">
                      <Plus className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) submitDraft();
                        }}
                        placeholder="输入后按回车，快速记一条今天要做的事…"
                        className="flex-1 min-w-0 bg-transparent border-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* RIGHT 5 COL: Stacked "每日习惯" (Top) + "长期事项" (Bottom, auto-collapses when empty) */}
                <div className="lg:col-span-5 flex flex-col gap-3 min-h-0">
                  {/* Top: 每日习惯 */}
                  <div className="lg-card rounded-[18px] px-4 py-3.5 flex flex-col gap-2.5 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          每日习惯
                        </span>
                        <span className="tabular font-mono text-[11.5px] text-[var(--text-muted)]">
                          {doneDailyCount} / {dailies.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={onOpenPlanHabits}
                        className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        全部习惯 <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Natural inline yesterday unsettled prompt (disappears immediately once settled) */}
                    {firstUnsettled && (
                      <div className="lg-sub rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)] shrink-0" />
                          <span className="text-[12px] text-[var(--text-primary)] truncate">
                            昨晚「{firstUnsettled.item_title}」未打卡
                            {rollover.unsettled_occurrences.length > 1
                              ? ` 等 ${rollover.unsettled_occurrences.length} 项`
                              : ""}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              onSettleYesterdayDaily(
                                firstUnsettled.occurrence.item_id,
                                firstUnsettled.occurrence.logical_date,
                                "completed",
                              )
                            }
                            className="h-6.5 px-2.5 rounded-lg text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                          >
                            补卡
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onSettleYesterdayDaily(
                                firstUnsettled.occurrence.item_id,
                                firstUnsettled.occurrence.logical_date,
                                "skipped",
                                "优先级调整",
                              )
                            }
                            className="h-6.5 px-2 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                          >
                            跳过
                          </button>
                        </div>
                      </div>
                    )}

                    {dailies.length === 0 ? (
                      <div className="py-3 flex items-center justify-between text-[12px] text-[var(--text-muted)]">
                        <span>还没有每日习惯</span>
                        <button
                          type="button"
                          onClick={onOpenPlanHabits}
                          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
                        >
                          + 添加习惯
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {dailies.map((dv) => {
                          const isDone = dv.occurrence.status === "completed";
                          return (
                            <button
                              key={dv.item.id}
                              type="button"
                              onClick={() => onToggleDaily(dv.item.id, !isDone)}
                              className={`rounded-xl px-3 py-2.5 border text-left transition-colors cursor-pointer flex items-start gap-2.5 min-w-0 ${
                                isDone
                                  ? "bg-[var(--ok-soft)] border-[var(--ok)]/40"
                                  : "bg-[var(--glass-sub-bg)] border-[var(--hairline-strong)] hover:bg-[var(--glass-surface-hover)]"
                              }`}
                            >
                              <span
                                className={`mt-[2px] w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                  isDone
                                    ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--text-on-accent)]"
                                    : "border-[var(--text-muted)]"
                                }`}
                              >
                                {isDone && <Check className="w-3 h-3 stroke-[3]" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div
                                  className={`text-[12.5px] font-medium truncate ${
                                    isDone
                                      ? "line-through text-[var(--text-secondary)]"
                                      : "text-[var(--text-primary)]"
                                  }`}
                                >
                                  {dv.item.title}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] tabular">
                                  <span>{dv.item.recurrence?.start_hhmm ?? "全天"}</span>
                                  {dv.current_streak > 0 && (
                                    <span className="inline-flex items-center gap-0.5 text-[var(--text-secondary)]">
                                      <Flame className="w-3 h-3 text-[var(--warn)]" />
                                      连续 {dv.current_streak} 天
                                    </span>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Bottom: 长期事项 (auto-collapses when empty so no empty box wastes space) */}
                  {ongoingItems.length > 0 && (
                    <div className="lg-card rounded-[18px] px-4 py-3.5 flex-1 min-h-0 flex flex-col gap-2.5">
                      <div className="flex items-center justify-between gap-2 shrink-0">
                        <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          长期事项
                        </span>
                        <span className="tabular text-[11.5px] text-[var(--text-muted)]">
                          {ongoingItems.length} 项跟进中
                        </span>
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-2 pr-0.5">
                        {ongoingItems.slice(0, 4).map((it) => {
                          const isSel = selectedId === it.id;
                          const dNum = it.start_at ? daysElapsed(it.start_at) : 1;
                          const steps = it.playbook?.steps ?? [];
                          const doneSteps = steps.filter((s) => s.done).length;
                          const nextStep = steps.find((s) => !s.done);
                          const pct =
                            steps.length > 0 ? Math.round((doneSteps / steps.length) * 100) : 0;

                          return (
                            <div
                              key={it.id}
                              onClick={() => onSelectItem(it.id)}
                              className={`rounded-xl p-3 border transition-colors cursor-pointer select-none flex flex-col gap-2 ${
                                isSel
                                  ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                                  : "bg-[var(--glass-sub-bg)] border-[var(--hairline-strong)] hover:bg-[var(--glass-surface-hover)]"
                              }`}
                            >
                              <div className="flex items-start gap-2.5">
                                <Tooltip label="完结此长期事项" side="top">
                                  <button
                                    type="button"
                                    aria-label={`完结长期事项 ${it.title}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onCompleteItem(it.id);
                                    }}
                                    className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--text-muted)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                                  >
                                    <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                                  </button>
                                </Tooltip>
                                <div className="min-w-0 flex-1">
                                  <div className="text-[13px] font-semibold leading-snug text-[var(--text-primary)] line-clamp-2">
                                    {it.title}
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                                    <span className="tabular">已进行 {dNum} 天</span>
                                    {steps.length > 0 && (
                                      <span className="tabular font-mono">
                                        · {doneSteps}/{steps.length} 步
                                      </span>
                                    )}
                                  </div>
                                  {nextStep && (
                                    <div className="mt-1 text-[11.5px] text-[var(--text-secondary)] truncate">
                                      下一步：{nextStep.text}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {steps.length > 0 && (
                                <div className="h-1.5 rounded-full bg-[var(--glass-surface-soft)] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[var(--text-primary)]"
                                    style={{ width: `${Math.max(pct, 8)}%`, opacity: 0.78 }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()
      ) : (
        /* ==================== 3-DAY & WEEK CONTENT-DRIVEN FLOW COLUMNS ==================== */
        <div
          className={`relative z-10 flex-1 min-h-0 overflow-x-auto glass-scroll grid gap-3 ${
            mode === "three_day" ? "grid-cols-1 md:grid-cols-3" : "grid-cols-7 min-w-[780px]"
          }`}
        >
          {dayGroups.map(({ day, done, active }, dIdx) => {
            const isToday = sameDay(day, nowTick);
            const wd = WD_NAMES[(day.getDay() + 6) % 7];
            const isOver = dragDayIdx === dIdx;

            return (
              <div
                key={day.toISOString()}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes("text/vetrobox-item")) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragDayIdx !== dIdx) setDragDayIdx(dIdx);
                  }
                }}
                onDragLeave={() => setDragDayIdx(null)}
                onDrop={(e) => handleDropOnDay(day, e)}
                className={`lg-card rounded-[18px] p-3 flex flex-col gap-2.5 min-h-[260px] transition-colors ${
                  isOver ? "ring-1 ring-[var(--rim-bright)]" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1 px-0.5 pb-2 border-b border-[var(--hairline)] shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorDate(day);
                      setMode("day");
                    }}
                    className="inline-flex items-center gap-1.5 cursor-pointer hover:opacity-85"
                  >
                    <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">
                      {wd}
                    </span>
                    <span
                      className={`tabular w-6 h-6 rounded-full inline-flex items-center justify-center text-[11.5px] font-bold ${
                        isToday
                          ? "bg-[var(--accent)] text-[var(--text-on-accent)]"
                          : "text-[var(--text-primary)]"
                      }`}
                    >
                      {day.getDate()}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`在 ${day.getMonth() + 1}月${day.getDate()}日 添加日程`}
                    onClick={() => handleQuickCreateForDay(day)}
                    className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 flex flex-col gap-2">
                  {done.map((it) => {
                    const isSel = selectedId === it.id;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onSelectItem(it.id)}
                        className={`w-full rounded-xl px-2.5 py-1.5 text-left border transition-colors cursor-pointer flex items-center gap-1.5 ${
                          isSel
                            ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                            : "bg-[var(--event-surface-done)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                        }`}
                      >
                        <Check className="w-3 h-3 text-[var(--ok)] shrink-0 stroke-[2.5]" />
                        <span className="tabular font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                          {formatHM(it.start_at!)}
                        </span>
                        <span className="text-[11.5px] text-[var(--text-secondary)] line-through truncate">
                          {it.title}
                        </span>
                      </button>
                    );
                  })}

                  {active.map((it) => {
                    const isOpen = it.time_kind === "open_day";
                    const slotIdx = getEventPaletteSlot(it.id);
                    const ag = getAgentStyle(it.source.agent);
                    const showAg = isAiAgent(it.source.agent);
                    const isSel = selectedId === it.id;
                    const liveNow = isLiveItem(it, nowMs);
                    const steps = it.playbook?.steps ?? [];
                    const doneSteps = steps.filter((s) => s.done).length;

                    return (
                      <div
                        key={it.id}
                        data-block="true"
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/vetrobox-item", it.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onClick={() => onSelectItem(it.id)}
                        className={`group rounded-xl px-3 py-2 cursor-pointer transition-[box-shadow,background-color] duration-150 select-none ${
                          isOpen ? "rounded-b-[6px]" : ""
                        }`}
                        style={{
                          background: isSel
                            ? `var(--ev-${slotIdx}-hover)`
                            : `var(--ev-${slotIdx}-bg)`,
                          color: `var(--ev-${slotIdx}-fg)`,
                          borderTop: `1px solid var(--ev-${slotIdx}-bdr)`,
                          borderRight: `1px solid var(--ev-${slotIdx}-bdr)`,
                          borderLeft: `1px solid var(--ev-${slotIdx}-bdr)`,
                          borderBottom: isOpen
                            ? `1px dashed var(--ev-${slotIdx}-bdr)`
                            : `1px solid var(--ev-${slotIdx}-bdr)`,
                          boxShadow: isSel
                            ? "0 0 0 1.5px var(--text-primary)"
                            : "var(--shadow-card)",
                        }}
                      >
                        <div className="flex items-start justify-between gap-1.5 min-w-0">
                          <div
                            className="text-[12.5px] font-semibold leading-[1.35] line-clamp-2"
                            style={{ color: `var(--ev-${slotIdx}-fg)` }}
                          >
                            {it.title}
                          </div>
                          <Tooltip label="开始计时" side="top">
                            <button
                              type="button"
                              aria-label={`开始计时 ${it.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onStartFocus(it.id);
                              }}
                              className="opacity-0 group-hover:opacity-100 w-5.5 h-5.5 rounded-full bg-[var(--glass-popover)] border border-[var(--hairline-strong)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                            >
                              <Play className="w-2.5 h-2.5 ml-0.5 text-[var(--text-primary)]" />
                            </button>
                          </Tooltip>
                        </div>

                        <div
                          className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px]"
                          style={{ color: `var(--ev-${slotIdx}-sub)` }}
                        >
                          <span className="tabular font-mono inline-flex items-center gap-1">
                            {liveNow && (
                              <span
                                aria-label="进行中"
                                className="open-pulse w-1.5 h-1.5 rounded-full inline-block shrink-0"
                                style={{ background: "var(--ok)" }}
                              />
                            )}
                            {isOpen
                              ? `${formatHM(it.start_at!)} 起`
                              : `${formatHM(it.start_at!)}–${formatHM(
                                  it.end_at ?? it.start_at! + (it.planned_min ?? 60) * 60_000,
                                )}`}
                          </span>
                          {steps.length > 0 && (
                            <span className="tabular">
                              {doneSteps}/{steps.length}步
                            </span>
                          )}
                          {showAg && mode === "three_day" && (
                            <span className="font-mono">{ag.short}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {done.length === 0 && active.length === 0 && (
                    <div className="flex-1 flex items-center justify-center text-center px-2 py-8 text-[11.5px] text-[var(--text-muted)]">
                      暂无排期
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});
