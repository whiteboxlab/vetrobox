import { memo, useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Flame,
  Pause,
  Play,
  Plus,
  Square,
  Timer,
} from "lucide-react";
import type { ActionPlaybook, DailyItemView, FocusSession, Item } from "../lib/types";
import {
  daysElapsed,
  formatDueRelative,
  formatHM,
  getAgentStyle,
  getEventPaletteSlot,
  isAiAgent,
} from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface TimetableViewProps {
  items: Item[];
  dailies: DailyItemView[];
  selectedId: string | null;
  activeFocus: FocusSession | null;
  focusPaused: boolean;
  focusPausedTotalMs: number;
  focusPausedAtMs: number | null;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onUpdatePlaybook: (id: string, pb: ActionPlaybook) => void;
  onToggleDaily: (itemId: string, done: boolean) => void;
  onQuickAddInbox: (title: string) => void;
  onScheduleDrop: (itemId: string, startMs: number, endMs: number | null) => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
  onStartFocus: (itemId: string | null) => void;
  onToggleFocusPause: () => void;
  onStopFocus: (completed: boolean) => void;
}

type ScheduleMode = "day" | "three_day" | "week";
type InboxFilter = "all" | "ai" | "priority";

const WD_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const RUNWAY_START_HR = 8;
const RUNWAY_END_HR = 22;
const RUNWAY_SPAN_MIN = (RUNWAY_END_HR - RUNWAY_START_HR) * 60;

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
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatDurationBadge(startMs: number, endMs: number | null, plannedMin?: number | null): string {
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

function formatGapLabel(gapMin: number): string {
  if (gapMin >= 60) {
    const h = Math.floor(gapMin / 60);
    const m = gapMin % 60;
    return m >= 15 ? `空闲 ${h}h ${m}m` : `空闲 ${h}h`;
  }
  return `空闲 ${gapMin}m`;
}

function formatStopwatch(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function nextDropTimestamp(day: Date, now: Date): number {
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
}

export const TimetableView = memo(function TimetableView({
  items,
  dailies,
  selectedId,
  activeFocus,
  focusPaused,
  focusPausedTotalMs,
  focusPausedAtMs,
  onSelectItem,
  onCompleteItem,
  onUpdatePlaybook,
  onToggleDaily,
  onQuickAddInbox,
  onScheduleDrop,
  onCreateAtSlot,
  onStartFocus,
  onToggleFocusPause,
  onStopFocus,
}: TimetableViewProps) {
  const [mode, setMode] = useState<ScheduleMode>("day");
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfDay(new Date()));
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>("all");
  const [draft, setDraft] = useState("");
  const [dragDayIdx, setDragDayIdx] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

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
      setElapsedSec(Math.max(0, Math.floor((refNow - activeFocus.started_at - focusPausedTotalMs) / 1000)));
    };
    sync();
    if (focusPaused) return;
    const t = window.setInterval(sync, 1000);
    return () => window.clearInterval(t);
  }, [activeFocus, focusPaused, focusPausedTotalMs, focusPausedAtMs]);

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
          (i.time_kind === "fixed" || i.time_kind === "open_day") &&
          i.start_at != null &&
          i.status !== "archived",
      ),
    [items],
  );

  const inboxItems = useMemo(
    () =>
      items
        .filter(
          (i) =>
            i.time_kind === "inbox" &&
            !i.is_daily &&
            i.status !== "completed" &&
            i.status !== "archived" &&
            i.status !== "skipped",
        )
        .sort((a, b) => {
          if (a.status === "overdue" && b.status !== "overdue") return -1;
          if (b.status === "overdue" && a.status !== "overdue") return 1;
          return (a.due_at ?? Number.MAX_SAFE_INTEGER) - (b.due_at ?? Number.MAX_SAFE_INTEGER);
        }),
    [items],
  );

  const visibleInbox = useMemo(
    () =>
      inboxItems.filter((i) => {
        if (inboxFilter === "ai") return isAiAgent(i.source.agent);
        if (inboxFilter === "priority") {
          return i.status === "overdue" || i.priority === "critical" || i.priority === "high";
        }
        return true;
      }),
    [inboxItems, inboxFilter],
  );

  const ongoingItems = useMemo(
    () =>
      items
        .filter(
          (i) =>
            i.time_kind === "ongoing" &&
            i.status !== "completed" &&
            i.status !== "archived" &&
            i.status !== "skipped",
        )
        .sort((a, b) => (a.start_at ?? a.created_at) - (b.start_at ?? b.created_at)),
    [items],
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

  const shiftAnchor = (delta: number) => {
    const next = new Date(anchorDate);
    const step = mode === "day" ? 1 : mode === "three_day" ? 3 : 7;
    next.setDate(next.getDate() + delta * step);
    setAnchorDate(next);
  };

  const isLiveItem = (it: Item, nowMs: number): boolean => {
    if (it.status === "completed") return false;
    if (activeFocus?.item_id === it.id || it.status === "in_progress") return true;
    if (it.start_at == null) return false;
    const isOpen = it.time_kind === "open_day";
    if (nowMs < it.start_at) return false;
    if (isOpen) return sameDay(new Date(it.start_at), nowTick);
    const endMs = it.end_at ?? it.start_at + (it.planned_min ?? 60) * 60_000;
    return nowMs < endMs;
  };

  const handleToggleStep = (it: Item, stepId: string) => {
    if (!it.playbook) return;
    const nextSteps = it.playbook.steps.map((s) =>
      s.id === stepId ? { ...s, done: !s.done } : s,
    );
    onUpdatePlaybook(it.id, { ...it.playbook, steps: nextSteps });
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
    onQuickAddInbox(t);
    setDraft("");
  };

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const wdFirst = WD_NAMES[(firstDay.getDay() + 6) % 7];
  const doneDailyCount = dailies.filter((d) => d.occurrence.status === "completed").length;
  const nowMs = nowTick.getTime();
  const focusItemTitle = activeFocus?.item_id
    ? items.find((i) => i.id === activeFocus.item_id)?.title
    : null;

  const todayGroup = dayGroups[0];
  const todayTotal = todayGroup.all.length;
  const todayDoneCount = todayGroup.done.length;
  const todayPct = todayTotal > 0 ? Math.round((todayDoneCount / todayTotal) * 100) : 0;

  return (
    <section
      data-glass-region="timetable"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-4 overflow-y-auto glass-scroll flex flex-col gap-2.5"
    >
      {/* Unified Header — mirrors AnalyticsView visual DNA 1:1 */}
      <div className="relative z-10 pb-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <CalendarDays className="w-4.5 h-4.5 text-[var(--accent)]" />
            {mode === "day"
              ? `${firstDay.getMonth() + 1}月${firstDay.getDate()}日 · ${wdFirst}`
              : `${firstDay.getFullYear()}年 ${firstDay.getMonth() + 1}月`}
          </h1>
          <p className="text-[12px] text-[var(--text-muted)] m-0 mt-0.5 tabular">
            {mode === "day"
              ? `日程 ${todayDoneCount}/${todayTotal} · 待办 ${inboxItems.length} · 长期 ${ongoingItems.length} · 习惯 ${doneDailyCount}/${dailies.length}`
              : `${firstDay.getMonth() + 1}/${firstDay.getDate()} – ${lastDay.getMonth() + 1}/${lastDay.getDate()} · 共 ${dayGroups.reduce((s, g) => s + g.all.length, 0)} 项排期`}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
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

          <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            {(
              [
                { k: "day", label: "今日" },
                { k: "three_day", label: "3日" },
                { k: "week", label: "周" },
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
            className="h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--text-primary)] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> 新建日程
          </button>
        </div>
      </div>

      {/* ==================== DEFAULT MODE: FULL-STAGE ASYMMETRIC BENTO COCKPIT ==================== */}
      {mode === "day" ? (
        (() => {
          const { day, all, done, active } = todayGroup;
          const isToday = sameDay(day, nowTick);
          const nowMinOfDay = nowTick.getHours() * 60 + nowTick.getMinutes();
          const nowRunwayPct =
            ((nowMinOfDay - RUNWAY_START_HR * 60) / RUNWAY_SPAN_MIN) * 100;
          const showRunwayPlayhead = isToday && nowRunwayPct >= 0 && nowRunwayPct <= 100;

          let nowInsertIndex = -1;
          if (isToday) {
            nowInsertIndex = active.findIndex((it) => (it.start_at ?? 0) > nowMs);
            if (nowInsertIndex === -1) {
              const firstLive = active.findIndex((it) => isLiveItem(it, nowMs));
              nowInsertIndex = firstLive >= 0 ? firstLive : 0;
            }
          }

          return (
            <div className="relative z-10 flex flex-col gap-2.5 shrink-0">
              {/* ROW 1: 8:4 Asymmetric Top — Horizontal Horizon Runway + Focus & Daily Pace */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
                {/* 8 cols: Horizontal Time Runway */}
                <div className="lg:col-span-8 lg-card rounded-[18px] px-4 py-3 flex flex-col justify-between gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        今日时间跑道
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        08:00 – 22:00 · 开放时段向右渐隐
                      </span>
                    </div>
                    {isToday && (
                      <span className="tabular font-mono text-[11.5px] font-semibold text-[var(--now-line)] inline-flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--now-line)]" />
                        此刻 {formatHM(nowMs)}
                      </span>
                    )}
                  </div>

                  {/* Tick ruler */}
                  <div>
                    <div className="flex justify-between text-[11px] font-mono tabular text-[var(--text-muted)] mb-1 px-0.5">
                      {[8, 10, 12, 14, 16, 18, 20, 22].map((h) => (
                        <span key={h}>{String(h).padStart(2, "0")}:00</span>
                      ))}
                    </div>
                    <div className="relative h-9 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] overflow-hidden">
                      {/* Subtle hour dividers */}
                      {[1, 2, 3, 4, 5, 6].map((idx) => (
                        <span
                          key={idx}
                          aria-hidden="true"
                          className="absolute top-0 bottom-0 w-px bg-[var(--grid-line)] pointer-events-none"
                          style={{ left: `${(idx / 7) * 100}%` }}
                        />
                      ))}

                      {all.map((it) => {
                        const st = new Date(it.start_at!);
                        const startMin = st.getHours() * 60 + st.getMinutes();
                        const isOpen = it.time_kind === "open_day";
                        const endMs =
                          it.end_at ?? it.start_at! + (it.planned_min ?? 90) * 60_000;
                        const durMin = isOpen
                          ? 180
                          : Math.max(30, Math.round((endMs - it.start_at!) / 60_000));
                        const leftPct = Math.max(
                          0,
                          Math.min(94, ((startMin - RUNWAY_START_HR * 60) / RUNWAY_SPAN_MIN) * 100),
                        );
                        const widthPct = Math.max(
                          6,
                          Math.min(100 - leftPct, (durMin / RUNWAY_SPAN_MIN) * 100),
                        );
                        const slotIdx = getEventPaletteSlot(it.id);
                        const isDone = it.status === "completed";
                        const isSel = selectedId === it.id;

                        return (
                          <Tooltip
                            key={it.id}
                            label={`${formatHM(it.start_at!)}${isOpen ? " 起 · 开放" : `–${formatHM(endMs)}`} ${it.title}`}
                            side="top"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectItem(it.id)}
                              className={`absolute top-1.5 bottom-1.5 rounded-lg px-2 text-left text-[11px] font-medium truncate cursor-pointer transition-all flex items-center gap-1 ${
                                isDone ? "line-through" : ""
                              }`}
                              style={{
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                background: isDone
                                  ? "var(--event-surface-done)"
                                  : isOpen
                                    ? `linear-gradient(90deg, var(--ev-${slotIdx}-bg) 0%, var(--ev-${slotIdx}-bg) 56%, transparent 100%)`
                                    : `var(--ev-${slotIdx}-bg)`,
                                color: isDone ? "var(--text-secondary)" : `var(--ev-${slotIdx}-fg)`,
                                border: isDone
                                  ? "1px solid var(--hairline)"
                                  : isOpen
                                    ? "none"
                                    : `1px solid var(--ev-${slotIdx}-bdr)`,
                                borderLeft: isOpen ? "2px solid var(--ok)" : undefined,
                                boxShadow: isSel ? "0 0 0 1.5px var(--text-primary)" : undefined,
                              }}
                            >
                              <span className="truncate">{it.title}</span>
                            </button>
                          </Tooltip>
                        );
                      })}

                      {showRunwayPlayhead && (
                        <span
                          aria-hidden="true"
                          className="absolute top-0 bottom-0 w-[2px] z-20 pointer-events-none"
                          style={{
                            left: `${nowRunwayPct}%`,
                            background: "var(--now-line)",
                            boxShadow: "0 0 8px var(--now-line)",
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>

                {/* 4 cols: Focus Stopwatch & Daily Pace Card */}
                <div className="lg:col-span-4 lg-card rounded-[18px] px-4 py-3 flex flex-col justify-between gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[var(--text-muted)] inline-flex items-center gap-1.5">
                      <Timer className="w-3.5 h-3.5 text-[var(--ok)]" />
                      {activeFocus ? (focusPaused ? "计时已暂停" : "专注计时中") : "今日推进节拍"}
                    </span>
                    {activeFocus ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={onToggleFocusPause}
                          className="h-6.5 px-2.5 rounded-full text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer"
                        >
                          {focusPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                          {focusPaused ? "继续" : "暂停"}
                        </button>
                        <button
                          type="button"
                          onClick={() => onStopFocus(true)}
                          className="h-6.5 px-2.5 rounded-full text-[11px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Square className="w-2.5 h-2.5 fill-current" /> 结束
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onStartFocus(selectedId ?? active[0]?.id ?? null)}
                        className="h-6.5 px-3 rounded-full text-[11px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-3 h-3 fill-current" /> 开始计时
                      </button>
                    )}
                  </div>

                  <div className="flex items-baseline justify-between gap-2">
                    <div className="tabular font-mono text-[24px] font-bold tracking-tight text-[var(--text-primary)] leading-none">
                      {activeFocus ? formatStopwatch(elapsedSec) : `${todayPct}%`}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)] truncate max-w-[165px]">
                      {activeFocus
                        ? focusItemTitle || "自由专注"
                        : `日程 ${todayDoneCount}/${todayTotal} · 习惯 ${doneDailyCount}/${dailies.length}`}
                    </div>
                  </div>

                  <div className="h-1.5 rounded-full bg-[var(--glass-surface-soft)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${activeFocus ? 100 : Math.max(todayPct, todayTotal > 0 ? 6 : 0)}%`,
                        background: activeFocus ? "var(--ok)" : "var(--text-primary)",
                        opacity: activeFocus ? 0.9 : 0.78,
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* ROW 2: 7:5 Asymmetric Core — Narrative Agenda Stream + Inbox AI Anchors */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-stretch">
                {/* 7 cols: Narrative Agenda Stream (Content-Driven, Zero Empty Grid!) */}
                <div
                  className={`lg:col-span-7 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2 transition-colors ${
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
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      今日叙事流
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      可从右侧拖入待办直接排期
                    </span>
                  </div>

                  {done.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {done.map((it) => {
                        const isSel = selectedId === it.id;
                        const ag = getAgentStyle(it.source.agent);
                        const showAg = isAiAgent(it.source.agent);
                        return (
                          <button
                            key={it.id}
                            type="button"
                            onClick={() => onSelectItem(it.id)}
                            className={`inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-xl text-[11.5px] border transition-colors cursor-pointer text-left ${
                              isSel
                                ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)] text-[var(--text-primary)]"
                                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <Check className="w-3 h-3 text-[var(--ok)] shrink-0 stroke-[2.5]" />
                            <span className="tabular font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                              {formatHM(it.start_at!)}
                            </span>
                            <span className="line-through truncate">{it.title}</span>
                            {showAg && (
                              <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                                {ag.short}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {active.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center py-8 gap-2">
                      <div className="text-[13px] font-medium text-[var(--text-secondary)]">
                        {done.length > 0 ? "今日排定日程已全部完成" : "今日暂无排定时段"}
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        将右侧待办拖入此卡片即可自动安排到下一空闲时段
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {active.map((it, idx) => {
                        const isOpen = it.time_kind === "open_day";
                        const slotIdx = getEventPaletteSlot(it.id);
                        const ag = getAgentStyle(it.source.agent);
                        const showAg = isAiAgent(it.source.agent);
                        const isSel = selectedId === it.id;
                        const liveNow = isLiveItem(it, nowMs);
                        const steps = it.playbook?.steps ?? [];
                        const prev = idx > 0 ? active[idx - 1] : null;
                        const prevEndMs =
                          prev && prev.time_kind === "fixed"
                            ? prev.end_at ?? prev.start_at! + (prev.planned_min ?? 60) * 60_000
                            : null;
                        const gapMin =
                          prevEndMs != null && it.start_at != null
                            ? Math.round((it.start_at - prevEndMs) / 60_000)
                            : 0;
                        const showNowHere = isToday && idx === nowInsertIndex;

                        return (
                          <div key={it.id} className="flex flex-col gap-2">
                            {showNowHere && (
                              <div className="flex items-center gap-2 py-0.5 select-none">
                                <span className="w-[62px] text-right tabular font-mono text-[11px] font-semibold text-[var(--now-line)] shrink-0">
                                  {formatHM(nowMs)}
                                </span>
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{
                                    background: "var(--now-line)",
                                    boxShadow: "0 0 6px var(--now-line)",
                                  }}
                                />
                                <span className="text-[11px] font-semibold text-[var(--now-line)] shrink-0">
                                  此刻
                                </span>
                                <span
                                  className="flex-1 h-[1px]"
                                  style={{ background: "var(--now-line)", opacity: 0.4 }}
                                />
                              </div>
                            )}

                            {!showNowHere && gapMin >= 45 && (
                              <div className="grid grid-cols-[62px_1fr] gap-2.5 items-center select-none">
                                <span className="text-right text-[11px] text-[var(--text-muted)] tabular">
                                  {formatGapLabel(gapMin)}
                                </span>
                                <span className="border-t border-dashed border-[var(--hairline-strong)]" />
                              </div>
                            )}

                            <div className="grid grid-cols-[62px_1fr] gap-2.5 items-start">
                              <div className="pt-2 text-right select-none shrink-0">
                                <div className="tabular font-mono text-[12.5px] font-semibold text-[var(--text-primary)] leading-tight">
                                  {formatHM(it.start_at!)}
                                </div>
                                {isOpen ? (
                                  <div className="mt-0.5 text-[11px] font-medium text-[var(--ok)]">
                                    起 · 开放
                                  </div>
                                ) : (
                                  <div className="mt-0.5 tabular font-mono text-[11px] text-[var(--text-muted)]">
                                    至{" "}
                                    {formatHM(
                                      it.end_at ?? it.start_at! + (it.planned_min ?? 60) * 60_000,
                                    )}
                                  </div>
                                )}
                              </div>

                              <div
                                data-block="true"
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.setData("text/vetrobox-item", it.id);
                                  e.dataTransfer.effectAllowed = "move";
                                }}
                                onClick={() => onSelectItem(it.id)}
                                className={`group rounded-2xl px-3.5 py-2 cursor-pointer transition-[box-shadow,background-color] duration-150 select-none ${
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
                                        className="group/ck mt-[2px] w-4 h-4 rounded-full border border-current/35 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                                      >
                                        <Check className="w-2.5 h-2.5 opacity-0 group-hover/ck:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                                      </button>
                                    </Tooltip>

                                    <div className="min-w-0 flex-1">
                                      <div
                                        className="text-[13px] font-semibold leading-[1.38] break-words"
                                        style={{ color: `var(--ev-${slotIdx}-fg)` }}
                                      >
                                        {it.title}
                                      </div>
                                      <div
                                        className="mt-0.5 flex items-center gap-2 flex-wrap text-[11px]"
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
                                        {isOpen ? (
                                          <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--ok-soft)] text-[var(--ok)]">
                                            不限时长
                                          </span>
                                        ) : (
                                          <span className="tabular font-mono">
                                            {formatDurationBadge(
                                              it.start_at!,
                                              it.end_at ?? null,
                                              it.planned_min,
                                            )}
                                          </span>
                                        )}
                                        {showAg && <span className="font-mono">{ag.short}</span>}
                                        {it.has_detail && steps.length === 0 && (
                                          <FileText className="w-3 h-3 shrink-0 opacity-80" />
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
                                      className="opacity-0 group-hover:opacity-100 w-6 h-6 rounded-full bg-[var(--glass-popover)] border border-[var(--hairline-strong)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                                    >
                                      <Play className="w-3 h-3 ml-0.5 text-[var(--text-primary)]" />
                                    </button>
                                  </Tooltip>
                                </div>

                                {steps.length > 0 && (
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
                                              : "border-current/40"
                                          }`}
                                        >
                                          {st.done && <Check className="w-2.5 h-2.5 stroke-[2.5]" />}
                                        </span>
                                        <span className={`truncate ${st.done ? "line-through" : ""}`}>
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
                      })}
                    </div>
                  )}
                </div>

                {/* 5 cols: Inbox & AI-Assigned Human Action Anchors */}
                <div className="lg:col-span-5 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        待办收集箱
                      </span>
                      <span className="tabular text-[11px] text-[var(--text-muted)]">
                        {inboxItems.length}
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-0.5 rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                      {(
                        [
                          { k: "all", label: "全部" },
                          { k: "ai", label: "AI" },
                          { k: "priority", label: "优先" },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.k}
                          type="button"
                          onClick={() => setInboxFilter(f.k)}
                          className={`h-6 px-2 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                            inboxFilter === f.k
                              ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col gap-1 min-h-[160px]">
                    {visibleInbox.length === 0 ? (
                      <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--text-muted)] py-6">
                        暂无待办事项
                      </div>
                    ) : (
                      visibleInbox.map((it) => {
                        const ag = getAgentStyle(it.source.agent);
                        const showAg = isAiAgent(it.source.agent);
                        const due = it.due_at ? formatDueRelative(it.due_at) : null;
                        const steps = it.playbook?.steps ?? [];
                        const doneSteps = steps.filter((s) => s.done).length;
                        const isSel = selectedId === it.id;
                        const urgentPriority =
                          it.status === "overdue" ||
                          it.priority === "critical" ||
                          it.priority === "high";

                        return (
                          <div
                            key={it.id}
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData("text/vetrobox-item", it.id);
                              e.dataTransfer.effectAllowed = "move";
                            }}
                            onClick={() => onSelectItem(it.id)}
                            className={`rounded-xl px-2.5 py-2 border transition-colors cursor-pointer select-none flex items-start gap-2.5 ${
                              isSel
                                ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)]"
                                : "border-transparent hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <Tooltip label="标记完成" side="top">
                              <button
                                type="button"
                                aria-label={`完成 ${it.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCompleteItem(it.id);
                                }}
                                className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--text-muted)]/45 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                              >
                                <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                              </button>
                            </Tooltip>

                            <div className="flex-1 min-w-0">
                              <div className="text-[12.5px] font-medium leading-[1.4] text-[var(--text-primary)] line-clamp-2">
                                {it.title}
                              </div>
                              <div className="mt-0.5 flex items-center gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                                {urgentPriority && (
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{
                                      background:
                                        it.status === "overdue" || due?.state === "overdue"
                                          ? "var(--danger)"
                                          : "var(--warn)",
                                    }}
                                  />
                                )}
                                {due && (
                                  <span
                                    className={`tabular ${
                                      due.state === "overdue"
                                        ? "text-[var(--danger)] font-medium"
                                        : due.state === "soon" || urgentPriority
                                          ? "text-[var(--warn)] font-medium"
                                          : ""
                                    }`}
                                  >
                                    {due.text}
                                  </span>
                                )}
                                {steps.length > 0 && (
                                  <span className="tabular">
                                    {doneSteps}/{steps.length} 步
                                  </span>
                                )}
                                {showAg && <span className="font-mono">{ag.short}</span>}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Quick-add input docked cleanly at bottom of Inbox Bento card */}
                  <div className="pt-2 border-t border-[var(--hairline)]">
                    <div className="flex items-center gap-2 h-8.5 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] focus-within:border-[var(--hairline-strong)] transition-colors">
                      <Plus className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) submitDraft();
                        }}
                        placeholder="添加待办，回车保存…"
                        className="flex-1 min-w-0 bg-transparent border-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* ROW 3: 7:5 Asymmetric Footer — Multi-Day Ongoing Projects + Today's Daily Quick-Check */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-stretch">
                {/* 7 cols: Cross-Day Ongoing Projects */}
                <div className="lg:col-span-7 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      跨天长期推进
                    </span>
                    <span className="tabular text-[11px] text-[var(--text-muted)]">
                      {ongoingItems.length} 项进行中
                    </span>
                  </div>

                  {ongoingItems.length === 0 ? (
                    <div className="py-5 text-center text-[12px] text-[var(--text-muted)]">
                      暂无跨天长期事项
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {ongoingItems.map((it) => {
                        const ag = getAgentStyle(it.source.agent);
                        const showAg = isAiAgent(it.source.agent);
                        const isSel = selectedId === it.id;
                        const dNum = it.start_at ? daysElapsed(it.start_at) : 1;
                        const steps = it.playbook?.steps ?? [];
                        const doneSteps = steps.filter((s) => s.done).length;
                        const pct =
                          steps.length > 0 ? Math.round((doneSteps / steps.length) * 100) : 0;

                        return (
                          <div
                            key={it.id}
                            onClick={() => onSelectItem(it.id)}
                            className={`rounded-xl p-3 border transition-colors cursor-pointer select-none flex flex-col justify-between gap-2 ${
                              isSel
                                ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <div className="flex items-start gap-2">
                              <Tooltip label="完结此长期项" side="top">
                                <button
                                  type="button"
                                  aria-label={`完结长期项 ${it.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onCompleteItem(it.id);
                                  }}
                                  className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--text-muted)]/45 hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                                >
                                  <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                                </button>
                              </Tooltip>
                              <div className="min-w-0 flex-1">
                                <div className="text-[12.5px] font-medium leading-[1.35] text-[var(--text-primary)] line-clamp-2">
                                  {it.title}
                                </div>
                                <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                                  <span className="tabular">进行第 {dNum} 天</span>
                                  {showAg && <span className="font-mono">{ag.short}</span>}
                                </div>
                              </div>
                            </div>

                            {steps.length > 0 && (
                              <div className="flex items-center gap-2">
                                <div className="flex-1 h-1.5 rounded-full bg-[var(--glass-surface-hover)] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[var(--text-primary)]/75"
                                    style={{ width: `${Math.max(pct, 8)}%` }}
                                  />
                                </div>
                                <span className="tabular font-mono text-[11px] text-[var(--text-muted)]">
                                  {doneSteps}/{steps.length}
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 5 cols: Today's Daily Habit 2x2 Quick-Check */}
                <div className="lg:col-span-5 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      今日习惯速打
                    </span>
                    <span className="tabular font-mono text-[11px] text-[var(--text-muted)]">
                      {doneDailyCount}/{dailies.length} 已打卡
                    </span>
                  </div>

                  {dailies.length === 0 ? (
                    <div className="py-5 text-center text-[12px] text-[var(--text-muted)]">
                      暂无每日习惯
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {dailies.map((dv) => {
                        const isDone = dv.occurrence.status === "completed";
                        return (
                          <button
                            key={dv.item.id}
                            type="button"
                            onClick={() => onToggleDaily(dv.item.id, !isDone)}
                            className={`rounded-xl px-2.5 py-2 border text-left transition-colors cursor-pointer flex items-start gap-2 ${
                              isDone
                                ? "bg-[var(--ok-soft)] border-[var(--ok)]/35"
                                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                            }`}
                          >
                            <span
                              className={`mt-[1px] w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                isDone
                                  ? "bg-[var(--ok)] border-[var(--ok)] text-[var(--text-on-accent)]"
                                  : "border-[var(--text-muted)]/45"
                              }`}
                            >
                              {isDone && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div
                                className={`text-[12px] font-medium truncate ${
                                  isDone
                                    ? "line-through text-[var(--text-secondary)]"
                                    : "text-[var(--text-primary)]"
                                }`}
                              >
                                {dv.item.title}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular">
                                <span>{dv.item.recurrence?.start_hhmm ?? "全天"}</span>
                                {dv.current_streak > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-[var(--warn)]">
                                    <Flame className="w-3 h-3" />
                                    {dv.current_streak}d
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
                              className="opacity-0 group-hover:opacity-100 w-5 h-5 rounded-full bg-[var(--glass-popover)] border border-[var(--hairline-strong)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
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
                          {isOpen && (
                            <span className="px-1.5 rounded-full text-[11px] font-medium bg-[var(--ok-soft)] text-[var(--ok)]">
                              开放
                            </span>
                          )}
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
                      拖入日程排期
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
