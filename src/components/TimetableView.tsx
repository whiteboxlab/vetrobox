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
  Lightbulb,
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
  Idea,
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
  formatSmartTime,
  getEventPaletteSlot,
} from "../lib/agentMeta";
import { AgentBadge } from "./AgentBadge";
import {
  buildNowCandidates,
  buildUnifiedTodayFeed,
  formatSignalActionLabel,
  getFlexibleDotTone,
  getUntimedEmptyCopy,
  pickNowCandidate,
  resolveCalendarAnchorMs,
  sameLocalDay,
  selectHomePulseTiles,
  sortDailyViews,
} from "../lib/workbenchLogic";
import {
  WD_NAMES,
  formatRelativeAgo,
  startOfLocalDay,
  startOfWeekMon,
} from "../lib/dateUtils";
import {
  computeSessionElapsedSec,
  findFocusSessionForItem,
  formatStopwatch,
  isSessionPaused,
  pickPrimaryFocusSession,
} from "../lib/timerLogic";
import { Tooltip } from "./Tooltip";

export interface TimetableViewProps {
  items: Item[];
  dailies: DailyItemView[];
  ideas: Idea[];
  rollover: RolloverSummary;
  rolloverHour: number;
  rolloverMinute: number;
  modules: ModuleRecord[];
  pulseWidgets: PulseWidget[];
  signals: SignalRecord[];
  aiStatus: AiIntegrationStatus | null;
  aiInstalling?: boolean;
  todayFocusMin: number;
  selectedId: string | null;
  activeFocusSessions: FocusSession[];
  selectedFocusSessionId: string | null;
  onSelectFocusSession: (sessionId: string) => void;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onStartEarlyItem: (id: string) => void;
  onDeferTomorrow: (id: string) => void;
  onUpdatePlaybook: (id: string, pb: ActionPlaybook) => void;
  onToggleDaily: (itemId: string, done: boolean) => void;
  onSettleYesterdayDaily: (
    itemId: string,
    logicalDate: string,
    status: ItemStatus,
    skipReason?: string,
  ) => void;
  onQuickAddTodo: (title: string) => void;
  onQuickAddUntimed: (title: string) => void;
  onQuickAddIdea: (content: string) => void;
  onOpenIdeasPage: () => void;
  onScheduleDrop: (itemId: string, startMs: number, dueMs: number | null) => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
  onStartFocus: (itemId: string | null) => void;
  onPauseFocus: (sessionId: string) => void;
  onResumeFocus: (sessionId: string) => void;
  onStopFocus: (sessionId: string, completed: boolean) => void;
  onOpenPlanHabits: () => void;
  onOpenPlanBacklog: () => void;
  onOpenCreateDaily: () => void;
  onOpenModuleDrawer: () => void;
  onQuickInstallAi: () => void;
  onOpenModule: (moduleId: string, route?: string | null) => void;
  onActSignal: (signalId: string, action: SignalAction) => void;
}

type ScheduleMode = "day" | "three_day" | "week";
type UntimedFilter = "all" | "long" | "short";

function formatFocusMinutes(totalMin: number): string {
  const m = Math.max(0, Math.round(totalMin));
  if (m === 0) return "0m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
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
  ideas,
  rollover,
  rolloverHour,
  rolloverMinute,
  modules,
  pulseWidgets,
  signals,
  aiStatus,
  aiInstalling = false,
  todayFocusMin,
  selectedId,
  activeFocusSessions,
  selectedFocusSessionId,
  onSelectFocusSession,
  onSelectItem,
  onCompleteItem,
  onStartEarlyItem,
  onToggleDaily,
  onQuickAddTodo,
  onQuickAddUntimed,
  onQuickAddIdea,
  onOpenIdeasPage,
  onScheduleDrop,
  onCreateAtSlot,
  onStartFocus,
  onPauseFocus,
  onResumeFocus,
  onStopFocus,
  onOpenPlanHabits,
  onOpenPlanBacklog,
  onOpenCreateDaily,
  onQuickInstallAi,
  onOpenModule,
  onActSignal,
}: TimetableViewProps) {
  const [mode, setMode] = useState<ScheduleMode>("day");
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfLocalDay(new Date()));
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  const [timerNowMs, setTimerNowMs] = useState<number>(() => Date.now());
  const [todoDraft, setTodoDraft] = useState("");
  const [untimedDraft, setUntimedDraft] = useState("");
  const [ideaDraft, setIdeaDraft] = useState("");
  const [untimedFilter, setUntimedFilter] = useState<UntimedFilter>("all");
  const [dragDayIdx, setDragDayIdx] = useState<number | null>(null);
  const [focusCursor, setFocusCursor] = useState(0);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [farExpanded, setFarExpanded] = useState(false);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const hasRunningTimer = activeFocusSessions.some((s) => !isSessionPaused(s));
  useEffect(() => {
    setTimerNowMs(Date.now());
    if (!hasRunningTimer) return;
    const t = window.setInterval(() => setTimerNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hasRunningTimer, activeFocusSessions.length]);

  const primaryFocus = useMemo(
    () => pickPrimaryFocusSession(activeFocusSessions, selectedFocusSessionId),
    [activeFocusSessions, selectedFocusSessionId],
  );
  const primaryFocusPaused = primaryFocus ? isSessionPaused(primaryFocus) : false;
  const primaryElapsedSec = primaryFocus
    ? computeSessionElapsedSec(primaryFocus, timerNowMs)
    : 0;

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

  const sortedDailies = useMemo(
    () => sortDailyViews(dailies, rolloverHour, rolloverMinute),
    [dailies, rolloverHour, rolloverMinute],
  );

  const activePulseTiles = useMemo(
    () => selectHomePulseTiles(modules, pulseWidgets, 3),
    [modules, pulseWidgets],
  );

  // Calendar groups for 3-day / Week view (appointments anchor on start_at, deadline tasks anchor on due_at)
  const dayGroups = useMemo(() => {
    const calTodos = items.filter(
      (i) => !i.deleted_at && !i.is_daily && i.time_kind === "todo" && i.status !== "archived",
    );
    return days.map((day) => {
      const list = calTodos
        .filter((i) => {
          const anchor = resolveCalendarAnchorMs(i);
          return anchor != null && sameLocalDay(new Date(anchor), day);
        })
        .sort(
          (a, b) =>
            (resolveCalendarAnchorMs(a) ?? 0) - (resolveCalendarAnchorMs(b) ?? 0),
        );
      const done = list.filter((i) => i.status === "completed");
      const active = list.filter((i) => i.status !== "completed" && i.status !== "skipped");
      return { day, all: list, done, active };
    });
  }, [days, items]);

  const todayGroup = dayGroups[0];
  const todayDoneList = todayFeed.completedToday;
  const doneDailyCount = sortedDailies.filter((d) => d.occurrence.status === "completed").length;

  const focusCandidates = useMemo(
    () =>
      buildNowCandidates({
        activeFocus: null,
        items,
        dailies: sortedDailies,
        feed: todayFeed,
        anchorDate: todayGroup.day,
        nowMs,
      }),
    [items, sortedDailies, todayFeed, todayGroup.day, nowMs],
  );

  const currentCandidate = pickNowCandidate(focusCandidates, focusCursor);

  const activeFocusItem = primaryFocus?.item_id
    ? items.find((i) => i.id === primaryFocus.item_id) ?? null
    : null;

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

  const visibleUntimed = useMemo(() => {
    if (untimedFilter === "long") return todayFeed.untimedLong;
    if (untimedFilter === "short") return todayFeed.untimedShort;
    return todayFeed.untimedItems;
  }, [untimedFilter, todayFeed.untimedItems, todayFeed.untimedLong, todayFeed.untimedShort]);

  const sortedIdeas = useMemo(
    () =>
      [...ideas].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at,
      ),
    [ideas],
  );

  const shiftAnchor = (delta: number) => {
    const next = new Date(anchorDate);
    const step = mode === "day" ? 1 : mode === "three_day" ? 3 : 7;
    next.setDate(next.getDate() + delta * step);
    setAnchorDate(next);
  };

  const nextDropTimestamp = (day: Date, now: Date): number => {
    if (sameLocalDay(day, now)) {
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
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 18, 0).getTime();
  };

  const handleDropOnDay = (day: Date, e: React.DragEvent) => {
    e.preventDefault();
    setDragDayIdx(null);
    const id = e.dataTransfer.getData("text/vetrobox-item");
    if (!id) return;
    const dragged = items.find((x) => x.id === id);
    const targetStart = nextDropTimestamp(day, nowTick);
    const durMs =
      dragged?.start_at != null && dragged?.due_at != null && dragged.due_at > dragged.start_at
        ? Math.min(4 * 3_600_000, Math.max(30 * 60_000, dragged.due_at - dragged.start_at))
        : 60 * 60_000;
    onScheduleDrop(id, targetStart, targetStart + durMs);
  };

  const handleQuickCreateForDay = (day: Date) => {
    const st = nextDropTimestamp(day, nowTick);
    onCreateAtSlot(st, st + 60 * 60_000);
  };

  const submitTodoDraft = () => {
    const t = todoDraft.trim();
    if (!t) return;
    onQuickAddTodo(t);
    setTodoDraft("");
  };

  const submitUntimedDraft = () => {
    const t = untimedDraft.trim();
    if (!t) return;
    onQuickAddUntimed(t);
    setUntimedDraft("");
  };

  const submitIdeaDraft = () => {
    const t = ideaDraft.trim();
    if (!t) return;
    onQuickAddIdea(t);
    setIdeaDraft("");
  };

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const wdFirst = WD_NAMES[(firstDay.getDay() + 6) % 7];
  const hasPlugins = activePulseTiles.length > 0;
  const unsettledCount = rollover.unsettled_occurrences.length;

  const renderCardTimerControl = (it: Item) => {
    const sess = findFocusSessionForItem(activeFocusSessions, it.id);
    if (sess) {
      const paused = isSessionPaused(sess);
      const sec = computeSessionElapsedSec(sess, timerNowMs);
      return (
        <Tooltip label={paused ? "点击继续计时" : "点击暂停计时"} side="top">
          <button
            type="button"
            aria-label={paused ? `继续计时 ${it.title}` : `暂停计时 ${it.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelectFocusSession(sess.id);
              if (paused) onResumeFocus(sess.id);
              else onPauseFocus(sess.id);
            }}
            className={`h-6.5 px-2 rounded-full border inline-flex items-center gap-1.5 text-[11px] font-mono tabular font-semibold shrink-0 cursor-pointer transition-colors ${
              paused
                ? "bg-[var(--warn-soft)] border-[var(--warn)]/40 text-[var(--warn)]"
                : "bg-[var(--ok-soft)] border-[var(--ok)]/40 text-[var(--ok)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                paused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
              }`}
            />
            <span>{formatStopwatch(sec)}</span>
            {paused ? <Play className="w-2.5 h-2.5 shrink-0" /> : <Pause className="w-2.5 h-2.5 shrink-0" />}
          </button>
        </Tooltip>
      );
    }
    return (
      <Tooltip label="开始计时" side="top">
        <button
          type="button"
          aria-label={`开始计时 ${it.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onStartFocus(it.id);
          }}
          className="opacity-55 group-hover:opacity-100 w-7 h-7 rounded-full bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-active-pill)] border border-[var(--hairline-strong)] shadow-[inset_0_1px_0_var(--rim-top)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 transition-[opacity,background-color,color] cursor-pointer"
        >
          <Play className="w-3 h-3 ml-0.5" />
        </button>
      </Tooltip>
    );
  };

  const renderStartedTodoCard = (it: Item) => {
    const due = it.due_at ? formatDueRelative(it.due_at, nowMs) : null;
    const isOverdue = it.status === "overdue" || due?.state === "overdue";
    const steps = it.playbook?.steps ?? [];
    const doneSteps = steps.filter((s) => s.done).length;
    const isSel = selectedId === it.id;
    const isTimingThis = Boolean(findFocusSessionForItem(activeFocusSessions, it.id));
    const dotTone = getFlexibleDotTone(it, due?.state);
    const startText = it.start_at ? formatSmartTime(it.start_at, nowMs, false) : null;
    const dueText = it.due_at ? formatSmartTime(it.due_at, nowMs, true) : null;

    return (
      <div
        key={it.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/vetrobox-item", it.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => onSelectItem(it.id)}
        className={`group rounded-2xl px-3.5 py-[6px] border transition-colors cursor-pointer select-none flex items-center justify-between gap-2.5 min-w-0 ${
          isSel
            ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
            : isTimingThis
              ? "lg-sub border-[var(--ok)]/40 hover:bg-[var(--glass-surface-hover)]"
              : isOverdue
                ? "bg-[var(--danger-soft)] border-[var(--danger)]/35 hover:brightness-110"
                : "lg-sub hover:bg-[var(--glass-surface-hover)]"
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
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
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[13px] font-semibold leading-[1.38] text-[var(--text-primary)] truncate">
                {it.title}
              </span>
              {it.is_demo && (
                <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                  示例
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 flex-wrap text-[11.5px] text-[var(--text-muted)] tabular">
              {startText && dueText && (
                <span className="px-1.5 py-[1px] rounded-md font-mono text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                  {startText} → {dueText}
                </span>
              )}
              {steps.length > 0 && (
                <span className="font-mono">
                  {doneSteps}/{steps.length} 步
                </span>
              )}
              <AgentBadge agent={it.source.agent} size="xs" />
              {it.has_detail && steps.length === 0 && <FileText className="w-3 h-3 shrink-0" />}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {due && (
            <span
              className="text-[11.5px] tabular whitespace-nowrap"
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
              {due.text}
            </span>
          )}
          {renderCardTimerControl(it)}
        </div>
      </div>
    );
  };

  const renderUpcomingTodoCard = (it: Item) => {
    const steps = it.playbook?.steps ?? [];
    const doneSteps = steps.filter((s) => s.done).length;
    const isSel = selectedId === it.id;
    const sess = findFocusSessionForItem(activeFocusSessions, it.id);
    const startText = it.start_at ? formatSmartTime(it.start_at, nowMs, true) : null;

    return (
      <div
        key={it.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/vetrobox-item", it.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => onSelectItem(it.id)}
        className={`group rounded-2xl px-3.5 py-[6px] border transition-colors cursor-pointer select-none flex items-center justify-between gap-2.5 min-w-0 ${
          isSel
            ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
            : sess
              ? "bg-[var(--glass-surface-soft)] border-[var(--ok)]/40 hover:bg-[var(--glass-surface-hover)]"
              : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <Tooltip label="标记完成" side="top">
            <button
              type="button"
              aria-label={`完成 ${it.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onCompleteItem(it.id);
              }}
              className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--text-muted)]/75 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
            </button>
          </Tooltip>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[13px] font-medium leading-[1.38] text-[var(--text-primary)] truncate">
                {it.title}
              </span>
              {it.is_demo && (
                <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                  示例
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 flex-wrap text-[11.5px] text-[var(--text-muted)] tabular">
              {startText && (
                <span className="px-1.5 py-[1px] rounded-md font-mono text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                  {startText} 开始
                </span>
              )}
              {steps.length > 0 && (
                <span className="font-mono">
                  {doneSteps}/{steps.length} 步
                </span>
              )}
              <AgentBadge agent={it.source.agent} size="xs" />
            </div>
          </div>
        </div>

        {sess ? (
          renderCardTimerControl(it)
        ) : (
          <Tooltip label="提前开始" side="top">
            <button
              type="button"
              aria-label={`提前开始 ${it.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onStartEarlyItem(it.id);
              }}
              className="opacity-55 group-hover:opacity-100 w-7 h-7 rounded-full bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-active-pill)] border border-[var(--hairline-strong)] shadow-[inset_0_1px_0_var(--rim-top)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 transition-[opacity,background-color,color] cursor-pointer"
            >
              <Play className="w-3 h-3 ml-0.5" />
            </button>
          </Tooltip>
        )}
      </div>
    );
  };

  const heroOverdueBadge =
    !primaryFocus &&
    currentCandidate?.kind === "item" &&
    currentCandidate.urgent &&
    currentCandidate.item.due_at
      ? formatDueRelative(currentCandidate.item.due_at, nowMs).text
      : null;

  return (
    <section
      data-glass-region="timetable"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-4 overflow-hidden flex flex-col gap-3"
    >
      {/* Compact Header with inline Today Progress */}
      <div className="relative z-10 pb-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-baseline gap-3 flex-wrap min-w-0">
          <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)] whitespace-nowrap">
            <CalendarDays className="w-4.5 h-4.5 text-[var(--accent)]" />
            {mode === "day"
              ? `${firstDay.getMonth() + 1}月${firstDay.getDate()}日 · ${wdFirst}`
              : `${firstDay.getFullYear()}年 ${firstDay.getMonth() + 1}月`}
          </h1>
          <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)] tabular flex-wrap">
            {mode === "day" ? (
              <>
                <span>
                  已完成 {todayDoneList.length}/{todayFeed.totalTodayActionCount}
                </span>
                <span className="opacity-40">·</span>
                <span>
                  每日 {doneDailyCount}/{sortedDailies.length}
                </span>
                {todayFocusMin > 0 && (
                  <>
                    <span className="opacity-40">·</span>
                    <span>专注 {formatFocusMinutes(todayFocusMin)}</span>
                  </>
                )}
                {showConditionalAiBar && (
                  <button
                    type="button"
                    disabled={aiInstalling}
                    onClick={onQuickInstallAi}
                    className="ml-1 h-6 px-2.5 rounded-full text-[11px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Sparkles className="w-3 h-3" />
                    {aiInstalling ? "接入中…" : "一键接入 AI"}
                  </button>
                )}
              </>
            ) : (
              <span>
                {firstDay.getMonth() + 1}/{firstDay.getDate()} – {lastDay.getMonth() + 1}/
                {lastDay.getDate()}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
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
                onClick={() => setAnchorDate(startOfLocalDay(new Date()))}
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
                { k: "day", label: "工作台" },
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
            onClick={onOpenPlanHabits}
            className="h-8 px-3 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors whitespace-nowrap"
          >
            <CalendarDays className="w-3.5 h-3.5" /> 计划
          </button>

          <button
            type="button"
            onClick={() => handleQuickCreateForDay(firstDay)}
            className="h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> 新建
          </button>
        </div>
      </div>

      {/* ==================== DEFAULT MODE: 3-BUCKET WORKBENCH + IDEAS ==================== */}
      {mode === "day" ? (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
          {/* ROW 1: Left "现在做" + Right "灵感" (0 plugins) OR up to 3 sub-workbench status tiles */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 shrink-0">
            {/* Left: 现在做 */}
            <div
              className={`${
                hasPlugins ? "lg:col-span-5" : "lg:col-span-7"
              } lg-card rounded-[18px] px-4 py-3 flex flex-col justify-between gap-2 min-w-0`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      primaryFocus && !primaryFocusPaused ? "open-pulse" : ""
                    }`}
                    style={{
                      background: primaryFocus
                        ? primaryFocusPaused
                          ? "var(--warn)"
                          : "var(--ok)"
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
                  {heroOverdueBadge && (
                    <span className="text-[11.5px] font-semibold text-[var(--danger)] tabular whitespace-nowrap">
                      {heroOverdueBadge}
                    </span>
                  )}
                  {primaryFocus && activeFocusSessions.length === 1 && (
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      {primaryFocusPaused ? "已暂停" : "计时中"}
                    </span>
                  )}
                  {activeFocusSessions.length >= 2 && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular bg-[var(--ok-soft)] border border-[var(--ok)]/35 text-[var(--ok)] whitespace-nowrap">
                      {activeFocusSessions.length} 项计时中
                    </span>
                  )}
                </div>

                {!primaryFocus && focusCandidates.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setFocusCursor((c) => c + 1)}
                    className="h-6.5 px-2.5 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3 h-3" /> 换一件
                  </button>
                )}
              </div>

              {primaryFocus ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2.5 flex-wrap">
                        <span className="tabular font-mono text-[22px] font-bold tracking-tight text-[var(--text-primary)] leading-none">
                          {formatStopwatch(primaryElapsedSec)}
                        </span>
                        <button
                          type="button"
                          onClick={() => activeFocusItem && onSelectItem(activeFocusItem.id)}
                          className="text-[14px] font-semibold text-[var(--text-primary)] hover:opacity-85 truncate text-left cursor-pointer"
                        >
                          {activeFocusItem?.title || "自由计时"}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          primaryFocusPaused
                            ? onResumeFocus(primaryFocus.id)
                            : onPauseFocus(primaryFocus.id)
                        }
                        className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        {primaryFocusPaused ? (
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
                          if (activeFocusItem) {
                            if (activeFocusItem.is_daily) {
                              onStopFocus(primaryFocus.id, true);
                              onToggleDaily(activeFocusItem.id, true);
                            } else if (activeFocusItem.status !== "completed") {
                              onCompleteItem(activeFocusItem.id);
                            } else {
                              onStopFocus(primaryFocus.id, true);
                            }
                          } else {
                            onStopFocus(primaryFocus.id, true);
                          }
                        }}
                        className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        {activeFocusItem?.is_daily ? "完成打卡" : "完成"}
                      </button>
                      <Tooltip label="仅结束计时" side="top">
                        <button
                          type="button"
                          aria-label="结束计时"
                          onClick={() => onStopFocus(primaryFocus.id, true)}
                          className="h-8 w-8 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Square className="w-3 h-3 fill-current" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>

                  {/* Concurrent live timer switcher strip (only shown when 2+ timers run) */}
                  {activeFocusSessions.length >= 2 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto glass-scroll pt-1 border-t border-[var(--hairline)]">
                      {activeFocusSessions.map((sess) => {
                        const isSelected = sess.id === primaryFocus.id;
                        const paused = isSessionPaused(sess);
                        const sec = computeSessionElapsedSec(sess, timerNowMs);
                        const title = sess.item_id
                          ? items.find((i) => i.id === sess.item_id)?.title ?? "任务计时"
                          : "自由计时";
                        return (
                          <div
                            key={sess.id}
                            className={`h-7 pl-2.5 pr-1 rounded-full border inline-flex items-center gap-1.5 text-[11.5px] shrink-0 transition-colors ${
                              isSelected
                                ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)] text-[var(--text-primary)]"
                                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onSelectFocusSession(sess.id)}
                              className="inline-flex items-center gap-1.5 cursor-pointer bg-transparent border-none p-0 text-inherit min-w-0"
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  paused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
                                }`}
                              />
                              <span className="max-w-[112px] truncate font-medium">{title}</span>
                              <span className="font-mono tabular text-[11px] text-[var(--text-muted)]">
                                {formatStopwatch(sec)}
                              </span>
                            </button>
                            <Tooltip label={paused ? "继续" : "暂停"} side="top">
                              <button
                                type="button"
                                aria-label={paused ? `继续 ${title}` : `暂停 ${title}`}
                                onClick={() =>
                                  paused ? onResumeFocus(sess.id) : onPauseFocus(sess.id)
                                }
                                className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                              >
                                {paused ? (
                                  <Play className="w-2.5 h-2.5" />
                                ) : (
                                  <Pause className="w-2.5 h-2.5" />
                                )}
                              </button>
                            </Tooltip>
                            <Tooltip label="结束计时" side="top">
                              <button
                                type="button"
                                aria-label={`结束计时 ${title}`}
                                onClick={() => onStopFocus(sess.id, true)}
                                className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </Tooltip>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : currentCandidate?.kind === "item" ? (
                <div className="flex flex-col gap-1.5">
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
                      <button
                        type="button"
                        onClick={() => onSelectItem(currentCandidate.item.id)}
                        className="self-start text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer tabular transition-colors"
                      >
                        <span>
                          {currentCandidate.item.playbook.steps.filter((s) => s.done).length}/
                          {currentCandidate.item.playbook.steps.length} 步
                        </span>
                        <span className="opacity-45">·</span>
                        <span>查看详情</span>
                      </button>
                    )}
                </div>
              ) : currentCandidate?.kind === "daily" ? (
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="text-[15.5px] font-semibold text-[var(--text-primary)] truncate">
                      {currentCandidate.daily.item.title}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[var(--text-muted)] tabular">
                      连续 {currentCandidate.daily.current_streak} 天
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
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                      此刻没有紧迫任务
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)] truncate">
                      有快到期或正在进行的任务时，会自动推到这里方便专注
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartFocus(null)}
                    className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Timer className="w-3.5 h-3.5" /> 自由计时
                  </button>
                </div>
              )}
            </div>

            {/* Right: 0 plugins -> 灵感速记卡 (5 col, fixed max height + internal scroll); 1+ plugins -> status tiles (7 col) */}
            {!hasPlugins ? (
              <div className="lg:col-span-5 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2 min-w-0 max-h-[144px] overflow-hidden">
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <Lightbulb className="w-3.5 h-3.5 text-[var(--warn)] shrink-0" />
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                      灵感
                    </span>
                    {sortedIdeas.length > 0 && (
                      <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                        {sortedIdeas.length}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onOpenIdeasPage}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                  >
                    全部灵感 <ArrowRight className="w-3 h-3" />
                  </button>
                </div>

                <input
                  type="text"
                  value={ideaDraft}
                  onChange={(e) => setIdeaDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitIdeaDraft();
                    }
                  }}
                  placeholder="+ 记一条灵感…"
                  className="h-7.5 px-2.5 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)] shrink-0"
                />

                {sortedIdeas.length > 0 ? (
                  <div className="flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-1 pr-0.5">
                    {sortedIdeas.slice(0, 6).map((idea) => (
                      <button
                        key={idea.id}
                        type="button"
                        onClick={onOpenIdeasPage}
                        className="w-full px-2 py-1 rounded-lg bg-[var(--glass-surface-soft)]/70 hover:bg-[var(--glass-surface-hover)] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors min-w-0 shrink-0"
                      >
                        <span className="text-[12px] text-[var(--text-secondary)] truncate">
                          {idea.content}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] tabular shrink-0">
                          {formatRelativeAgo(idea.created_at, nowMs)}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="px-1 py-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    任何想法都能随手记下来，需要时也能转成任务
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
                {activePulseTiles.map((tile) => (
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
                        ? `${tile.pending_count} 项待处理`
                        : tile.footer_text || "正常"}
                    </div>
                  </button>
                ))}

                {activePulseTiles.length < 3 && (
                  <button
                    type="button"
                    onClick={onOpenIdeasPage}
                    className="lg-card rounded-[18px] px-3.5 py-3 text-left flex flex-col justify-between gap-1.5 hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer min-w-0"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1.5">
                        <Lightbulb className="w-3.5 h-3.5 text-[var(--warn)] shrink-0" />
                        <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                          灵感
                        </span>
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] tabular">Ctrl+I</span>
                    </div>
                    <div className="text-[12px] text-[var(--text-primary)] truncate">
                      {sortedIdeas[0]?.content || "随手记一条灵感"}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular">
                      {sortedIdeas.length} 条
                    </div>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ROW 2: Left 7 col (待办任务 · 无时间轴) + Right 5 col (上 每日任务 max-h 44% 内滚 + 下 不限时任务 flex-1 内滚) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 flex-1 min-h-0 overflow-hidden items-stretch">
            {/* LEFT 7 COL: 待办任务 (Time-bounded tasks: Started by due_at ASC + Upcoming by start_at ASC) */}
            <div
              className={`lg:col-span-7 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2 min-h-0 overflow-hidden transition-colors ${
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
              onDrop={(e) => handleDropOnDay(todayGroup.day, e)}
            >
              <div className="flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    待办任务
                  </span>
                  {todayFeed.openTodoCount > 0 && (
                    <span className="tabular text-[11.5px] text-[var(--text-muted)]">
                      {todayFeed.openTodoCount}
                    </span>
                  )}
                </div>
                {todayDoneList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDoneExpanded((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                  >
                    <Check className="w-3 h-3 text-[var(--ok)] stroke-[2.5]" />
                    <span className="tabular">已完成 {todayDoneList.length}</span>
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${doneExpanded ? "rotate-180" : ""}`}
                    />
                  </button>
                )}
              </div>

              {/* Independent scrollable list inside 待办任务 */}
              <div className="flex-1 min-h-0 overflow-y-auto glass-scroll pr-1 flex flex-col gap-1.5">
                {todayFeed.actionableSignals.length > 0 && (
                  <div className="flex flex-col gap-1.5 shrink-0">
                    {todayFeed.actionableSignals.map((sig) => {
                      const dotColor =
                        sig.severity === "critical"
                          ? "var(--danger)"
                          : sig.severity === "warn"
                            ? "var(--warn)"
                            : "var(--ok)";
                      const hasDismiss = sig.actions.some((a) => a.type === "dismiss");
                      return (
                        <div
                          key={`sig-${sig.id}`}
                          className="lg-sub rounded-2xl px-3.5 py-[8px] flex items-center justify-between gap-2.5 flex-wrap min-w-0"
                        >
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <span
                              aria-hidden="true"
                              className="mt-[6px] w-2 h-2 rounded-full shrink-0"
                              style={{ background: dotColor }}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                                  {sig.title}
                                </span>
                                <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                                  {sig.module_label || sig.module_id}
                                </span>
                              </div>
                              {sig.summary && (
                                <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)] truncate">
                                  {sig.summary}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {sig.actions.slice(0, 2).map((act, idx) => (
                              <button
                                key={act.id}
                                type="button"
                                onClick={() => onActSignal(sig.id, act)}
                                className={`h-7 px-2.5 rounded-xl text-[11.5px] font-semibold cursor-pointer whitespace-nowrap ${
                                  idx === 0 && act.type !== "promote_to_item"
                                    ? "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                                    : "bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {formatSignalActionLabel(act)}
                              </button>
                            ))}
                            {!hasDismiss && (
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
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {todayFeed.startedTodos.length === 0 && todayFeed.upcomingTodos.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-4 gap-1.5">
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {todayDoneList.length > 0 ? "今天的待办都清完了" : "暂无待办"}
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] max-w-[320px] leading-relaxed">
                      {todayDoneList.length > 0
                        ? "有新的截止任务，随时在下方回车补一条"
                        : "有明确截止时间的任务放这里，快到期会自动提醒"}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Section 1: Started todos (sorted by due_at ASC) */}
                    {todayFeed.startedTodos.length > 0 && (
                      <div className="flex flex-col gap-1.5 shrink-0">
                        <div className="flex items-center gap-2 px-1 select-none">
                          <span className="text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                            已开始
                          </span>
                          <span className="flex-1 h-px bg-[var(--hairline)]" />
                        </div>
                        {todayFeed.startedNearTodos.map(renderStartedTodoCard)}

                        {todayFeed.startedFarTodos.length > 0 && (
                          <div className="pt-0.5 flex flex-col gap-1.5">
                            <button
                              type="button"
                              onClick={() => setFarExpanded((v) => !v)}
                              className="self-start inline-flex items-center gap-1 px-1.5 py-0.5 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <span>7天后截止</span>
                              <ChevronDown
                                className={`w-3 h-3 transition-transform ${
                                  farExpanded ? "rotate-180" : ""
                                }`}
                              />
                            </button>
                            {farExpanded && todayFeed.startedFarTodos.map(renderStartedTodoCard)}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Section 2: Upcoming todos (sorted by start_at ASC, no right-hand deadline) */}
                    {todayFeed.upcomingTodos.length > 0 && (
                      <div className="flex flex-col gap-1.5 shrink-0">
                        <div className="flex items-center gap-2 px-1 pt-0.5 select-none">
                          <span className="text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                            未开始
                          </span>
                          <span className="flex-1 h-px bg-[var(--hairline)]" />
                        </div>
                        {todayFeed.upcomingTodos.map(renderUpcomingTodoCard)}
                      </div>
                    )}
                  </>
                )}

                {doneExpanded && todayDoneList.length > 0 && (
                  <div className="flex flex-col gap-1 pt-1 border-t border-[var(--hairline)] shrink-0">
                    {todayDoneList.map((it) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onSelectItem(it.id)}
                        className="w-full rounded-xl px-3 py-1.5 text-left bg-[var(--event-surface-done)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5 text-[var(--ok)] shrink-0 stroke-[2.5]" />
                        <span className="text-[12px] text-[var(--text-secondary)] line-through truncate flex-1">
                          {it.title}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Fixed bottom quick-add input for Todo */}
              <div className="shrink-0 pt-0.5">
                <input
                  type="text"
                  value={todoDraft}
                  onChange={(e) => setTodoDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitTodoDraft();
                    }
                  }}
                  placeholder="+ 记一条待办，默认今天截止，回车保存…"
                  className="w-full h-9 px-3.5 rounded-xl text-[12.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
                />
              </div>
            </div>

            {/* RIGHT 5 COL: Stacked 每日任务 (max 44% height + internal scroll) + 不限时任务 (flex-1 + internal scroll) */}
            <div className="lg:col-span-5 flex flex-col gap-3 min-h-0 overflow-hidden">
              {/* Top: 每日任务 (never crushes 不限时任务 below; scrolls internally when overflowing) */}
              <div className="lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2 max-h-[44%] min-h-0 shrink-0 overflow-hidden">
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      每日任务
                    </span>
                    <span className="tabular text-[11.5px] text-[var(--text-muted)]">
                      {doneDailyCount}/{sortedDailies.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenPlanHabits}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                  >
                    打卡记录 <ArrowRight className="w-3 h-3" />
                  </button>
                </div>

                {unsettledCount > 0 && (
                  <button
                    type="button"
                    onClick={onOpenPlanHabits}
                    className="w-full rounded-xl px-3 py-1.5 bg-[var(--warn-soft)] border border-[var(--warn)]/30 hover:brightness-110 flex items-center justify-between gap-2 text-left cursor-pointer shrink-0 transition-[filter]"
                  >
                    <span className="text-[11.5px] text-[var(--text-primary)] truncate">
                      昨日有 {unsettledCount} 项待确认
                    </span>
                    <span className="text-[11.5px] font-semibold text-[var(--warn)] inline-flex items-center gap-0.5 shrink-0">
                      去处理 <ArrowRight className="w-3 h-3" />
                    </span>
                  </button>
                )}

                {sortedDailies.length === 0 ? (
                  <div className="py-3.5 px-2 flex flex-col items-center justify-center text-center gap-2">
                    <div className="flex flex-col gap-1">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        还没有每日任务
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                        每天自动刷新并记录连续打卡，
                        <br />
                        适合背单词、喝水、运动这类天天要做的事
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="empty-add-daily"
                      onClick={onOpenCreateDaily}
                      className="h-7 px-3 rounded-full text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3 h-3" /> 添加每日任务
                    </button>
                  </div>
                ) : (
                  <div className="min-h-0 overflow-y-auto glass-scroll pr-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {sortedDailies.map((dv) => {
                      const isDone = dv.occurrence.status === "completed";
                      return (
                        <button
                          key={dv.item.id}
                          type="button"
                          onClick={() => onToggleDaily(dv.item.id, !isDone)}
                          className={`rounded-xl px-3 py-2 border text-left transition-colors cursor-pointer flex items-start gap-2.5 min-w-0 ${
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
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular">
                              <span>{dv.item.recurrence?.start_hhmm ?? "随时"}</span>
                              {dv.current_streak > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-[var(--text-secondary)]">
                                  <Flame className="w-3 h-3 text-[var(--warn)]" />
                                  {dv.current_streak}天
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

              {/* Bottom: 不限时任务 (replaces 长期事项; always guaranteed >= 54% height + own scrollbar) */}
              <div className="lg-card rounded-[18px] px-4 py-3 flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[13.5px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
                      不限时任务
                    </span>
                    <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                      {(
                        [
                          { k: "all", label: "全部" },
                          { k: "long", label: "长期" },
                          { k: "short", label: "短期" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.k}
                          type="button"
                          onClick={() => setUntimedFilter(opt.k)}
                          className={`h-5.5 px-2 rounded-full text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                            untimedFilter === opt.k
                              ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenPlanBacklog}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    管理全部 <ArrowRight className="w-3 h-3" />
                  </button>
                </div>

                {/* Fixed quick capture input for manual short untimed errands */}
                <input
                  type="text"
                  value={untimedDraft}
                  onChange={(e) => setUntimedDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitUntimedDraft();
                    }
                  }}
                  placeholder="+ 随手记一条不限时任务…"
                  className="h-8 px-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)] shrink-0"
                />

                {/* Independent scrollable untimed list (clean, restrained long vs crisp single-line short) */}
                <div className="flex-1 min-h-0 overflow-y-auto glass-scroll pr-1 flex flex-col gap-1.5">
                  {visibleUntimed.length === 0 ? (
                    (() => {
                      const emptyCopy = getUntimedEmptyCopy(untimedFilter);
                      return (
                        <div className="flex-1 flex flex-col items-center justify-center text-center py-6 px-4 gap-1">
                          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            {emptyCopy.title}
                          </div>
                          <div className="text-[11.5px] text-[var(--text-muted)] leading-relaxed max-w-[300px]">
                            {emptyCopy.hint}
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    visibleUntimed.map((it) => {
                      const isSel = selectedId === it.id;
                      const isLong = it.effort === "long";
                      const steps = it.playbook?.steps ?? [];
                      const doneSteps = steps.filter((s) => s.done).length;
                      const pct =
                        steps.length > 0 ? Math.round((doneSteps / steps.length) * 100) : 0;

                      if (isLong) {
                        const dNum = it.start_at ? daysElapsed(it.start_at) : 1;
                        const isTimingLong = Boolean(
                          findFocusSessionForItem(activeFocusSessions, it.id),
                        );
                        return (
                          <div
                            key={it.id}
                            onClick={() => onSelectItem(it.id)}
                            className={`group rounded-xl px-3 py-2 border transition-colors cursor-pointer select-none flex flex-col gap-1.5 shrink-0 ${
                              isSel
                                ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                                : isTimingLong
                                  ? "bg-[var(--glass-sub-bg)] border-[var(--ok)]/40 hover:bg-[var(--glass-surface-hover)]"
                                  : "bg-[var(--glass-sub-bg)] border-[var(--hairline-strong)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <Tooltip label="完成" side="top">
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
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[12.5px] font-semibold leading-snug text-[var(--text-primary)] truncate">
                                    {it.title}
                                  </span>
                                  {it.is_demo && (
                                    <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                                      示例
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                                  <span>第 {dNum} 天</span>
                                  {steps.length > 0 && (
                                    <>
                                      <span className="opacity-45">·</span>
                                      <span className="font-mono">
                                        {doneSteps}/{steps.length} 步
                                      </span>
                                    </>
                                  )}
                                  <AgentBadge agent={it.source.agent} size="xs" />
                                </div>
                              </div>
                              {renderCardTimerControl(it)}
                            </div>
                            {steps.length > 0 && (
                              <div className="h-[3px] rounded-full bg-[var(--glass-surface-soft)] overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-[var(--text-primary)]"
                                  style={{ width: `${Math.max(pct, 6)}%`, opacity: 0.72 }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      }

                      // Short untimed task: crisp single-line row
                      const isTimingShort = Boolean(
                        findFocusSessionForItem(activeFocusSessions, it.id),
                      );
                      return (
                        <div
                          key={it.id}
                          onClick={() => onSelectItem(it.id)}
                          className={`group rounded-xl px-3 py-1.5 border transition-colors cursor-pointer select-none flex items-center justify-between gap-2 min-w-0 shrink-0 ${
                            isSel
                              ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                              : isTimingShort
                                ? "bg-[var(--glass-surface-soft)]/75 border-[var(--ok)]/40 hover:bg-[var(--glass-surface-hover)]"
                                : "bg-[var(--glass-surface-soft)]/75 border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <Tooltip label="完成" side="top">
                              <button
                                type="button"
                                aria-label={`完成 ${it.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCompleteItem(it.id);
                                }}
                                className="group/chk w-4 h-4 rounded-full border border-[var(--text-muted)]/80 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                              >
                                <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                              </button>
                            </Tooltip>
                            <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                              {it.title}
                            </span>
                            {it.is_demo && (
                              <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                                示例
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <AgentBadge agent={it.source.agent} size="xs" />
                            {renderCardTimerControl(it)}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ==================== 3-DAY & WEEK VIEW ==================== */
        <div
          className={`relative z-10 flex-1 min-h-0 overflow-x-auto glass-scroll grid gap-3 ${
            mode === "three_day" ? "grid-cols-1 md:grid-cols-3" : "grid-cols-7 min-w-[780px]"
          }`}
        >
          {dayGroups.map(({ day, done, active }, dIdx) => {
            const isToday = sameLocalDay(day, nowTick);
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
                className={`lg-card rounded-[18px] p-3 flex flex-col gap-2.5 min-h-0 overflow-hidden transition-colors ${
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
                    aria-label={`在 ${day.getMonth() + 1}月${day.getDate()}日 添加待办`}
                    onClick={() => handleQuickCreateForDay(day)}
                    className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-2 pr-0.5">
                  {done.map((it) => {
                    const isSel = selectedId === it.id;
                    const anchor = resolveCalendarAnchorMs(it);
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onSelectItem(it.id)}
                        className={`w-full rounded-xl px-2.5 py-1.5 text-left border transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
                          isSel
                            ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                            : "bg-[var(--event-surface-done)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                        }`}
                      >
                        <Check className="w-3 h-3 text-[var(--ok)] shrink-0 stroke-[2.5]" />
                        {anchor && (
                          <span className="tabular font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                            {formatHM(anchor)}
                          </span>
                        )}
                        <span className="text-[11.5px] text-[var(--text-secondary)] line-through truncate">
                          {it.title}
                        </span>
                      </button>
                    );
                  })}

                  {active.map((it) => {
                    const slotIdx = getEventPaletteSlot(it.id);
                    const isSel = selectedId === it.id;
                    const isAppt =
                      it.start_at != null && it.start_at - it.created_at > 15 * 60_000;
                    const anchor = resolveCalendarAnchorMs(it);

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
                        className="group rounded-xl px-3 py-2 cursor-pointer transition-[box-shadow,background-color] duration-150 select-none shrink-0"
                        style={{
                          background: isSel
                            ? `var(--ev-${slotIdx}-hover)`
                            : `var(--ev-${slotIdx}-bg)`,
                          color: `var(--ev-${slotIdx}-fg)`,
                          border: `1px solid var(--ev-${slotIdx}-bdr)`,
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
                              className="opacity-55 group-hover:opacity-100 w-6 h-6 rounded-full bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-active-pill)] border border-[var(--hairline-strong)] shadow-[inset_0_1px_0_var(--rim-top)] flex items-center justify-center shrink-0 transition-[opacity,background-color] cursor-pointer"
                            >
                              <Play className="w-2.5 h-2.5 ml-0.5 text-[var(--text-primary)]" />
                            </button>
                          </Tooltip>
                        </div>

                        <div
                          className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px]"
                          style={{ color: `var(--ev-${slotIdx}-sub)` }}
                        >
                          {anchor && (
                            <span className="tabular font-mono">
                              {isAppt
                                ? `${formatHM(it.start_at!)} 开始`
                                : `${formatHM(anchor)} 截止`}
                            </span>
                          )}
                          {mode === "three_day" && (
                            <AgentBadge agent={it.source.agent} size="xs" />
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {done.length === 0 && active.length === 0 && (
                    <div className="flex-1 flex items-center justify-center text-center px-2 py-8 text-[11.5px] text-[var(--text-muted)]">
                      暂无安排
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
