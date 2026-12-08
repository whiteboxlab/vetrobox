import { memo, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Play,
  Plus,
} from "lucide-react";
import type { ActionPlaybook, Item } from "../lib/types";
import {
  formatHM,
  getAgentStyle,
  getEventPaletteSlot,
  isAiAgent,
} from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface TimetableViewProps {
  items: Item[];
  selectedId: string | null;
  activeFocusItemId?: string | null;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onUpdatePlaybook: (id: string, pb: ActionPlaybook) => void;
  onScheduleDrop: (itemId: string, startMs: number, endMs: number | null) => void;
  onResizeItem: (itemId: string, newEndMs: number) => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
  onStartFocus: (itemId: string) => void;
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

function nextDropTimestamp(day: Date, now: Date): number {
  if (sameDay(day, now)) {
    const mins = now.getHours() * 60 + now.getMinutes();
    const rounded = Math.ceil((mins + 15) / 30) * 30;
    const clamped = Math.min(22 * 60, Math.max(8 * 60, rounded));
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(clamped / 60), clamped % 60);
    return d.getTime();
  }
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 30).getTime();
}

export const TimetableView = memo(function TimetableView({
  items,
  selectedId,
  activeFocusItemId,
  onSelectItem,
  onCompleteItem,
  onUpdatePlaybook,
  onScheduleDrop,
  onCreateAtSlot,
  onStartFocus,
}: TimetableViewProps) {
  const [mode, setMode] = useState<ScheduleMode>("day");
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfDay(new Date()));
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  const [dragDayIdx, setDragDayIdx] = useState<number | null>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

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
    if (activeFocusItemId === it.id || it.status === "in_progress") return true;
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

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const wdFirst = WD_NAMES[(firstDay.getDay() + 6) % 7];
  const headerTitle =
    mode === "day"
      ? `${firstDay.getMonth() + 1}月${firstDay.getDate()}日 · ${wdFirst}`
      : `${firstDay.getFullYear()}年 ${firstDay.getMonth() + 1}月`;
  const headerSub =
    mode === "day"
      ? sameDay(firstDay, nowTick)
        ? "今日叙事流"
        : `${firstDay.getFullYear()}年`
      : `${firstDay.getMonth() + 1}/${firstDay.getDate()} – ${lastDay.getMonth() + 1}/${lastDay.getDate()}`;

  const nowMs = nowTick.getTime();
  const isDayFocus = mode === "day";

  return (
    <section
      data-glass-region="timetable"
      className={`lg-panel lg-sheen min-w-0 min-h-0 rounded-[22px] flex flex-col overflow-hidden ${
        isDayFocus ? "w-[508px] max-w-full flex-none" : "flex-1"
      }`}
    >
      {/* Header Bar */}
      <div className="relative z-10 px-4 py-3 border-b border-[var(--hairline)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <h2 className="text-[15px] font-bold tracking-tight text-[var(--text-primary)] m-0 whitespace-nowrap">
            {headerTitle}
          </h2>
          <span className="text-[11.5px] text-[var(--text-muted)] tabular whitespace-nowrap hidden sm:inline">
            {headerSub}
          </span>
          <div className="inline-flex items-center rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] p-0.5 ml-0.5">
            <button
              type="button"
              aria-label="上一周期"
              onClick={() => shiftAnchor(-1)}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(startOfDay(new Date()))}
              className="px-2 h-6 rounded-full text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
            >
              今天
            </button>
            <button
              type="button"
              aria-label="下一周期"
              onClick={() => shiftAnchor(1)}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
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
                className={`h-6 px-2.5 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  mode === opt.k
                    ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <Tooltip label="添加时段日程" side="bottom">
            <button
              type="button"
              aria-label="添加时段日程"
              onClick={() => handleQuickCreateForDay(firstDay)}
              className="w-7 h-7 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Mode 1: Single-Day Narrative Agenda Stream (Content-Driven, Zero Empty Grid!) */}
      {isDayFocus ? (
        (() => {
          const { day, done, active } = dayGroups[0];
          const isToday = sameDay(day, nowTick);

          // Determine where the live "此刻 HH:MM" divider belongs in the active list
          let nowInsertIndex = -1;
          if (isToday) {
            nowInsertIndex = active.findIndex((it) => (it.start_at ?? 0) > nowMs);
            if (nowInsertIndex === -1) {
              // If all active items already started or list is empty, place before first live item or at top
              const firstLive = active.findIndex((it) => isLiveItem(it, nowMs));
              nowInsertIndex = firstLive >= 0 ? firstLive : 0;
            }
          }

          return (
            <div
              className={`relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll px-4 py-3.5 flex flex-col gap-3 transition-colors ${
                dragDayIdx === 0 ? "bg-[var(--glass-surface-soft)]" : ""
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
              {/* Compact Completed Strip — collapses finished morning blocks cleanly */}
              {done.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-muted)] px-0.5 flex items-center justify-between">
                    <span>已完成 · {done.length}</span>
                  </div>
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
                          className={`inline-flex items-center gap-1.5 max-w-full px-2.5 py-1.5 rounded-xl text-[12px] border transition-colors cursor-pointer text-left ${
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
                </div>
              )}

              {/* Active / Upcoming Chronological Narrative Stream */}
              {active.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-6 gap-2.5">
                  {isToday && (
                    <div className="inline-flex items-center gap-2 text-[11.5px] font-mono font-semibold text-[var(--now-line)] mb-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--now-line)]" />
                      此刻 {formatHM(nowMs)}
                    </div>
                  )}
                  <div className="text-[13px] font-medium text-[var(--text-secondary)]">
                    {done.length > 0 ? "今日排定日程已全部完成" : "这一天还没有排定时段"}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-muted)] max-w-[280px]">
                    把左侧待办拖到这里即可排进时间流，或点击下方按钮新建时段
                  </div>
                  <button
                    type="button"
                    onClick={() => handleQuickCreateForDay(day)}
                    className="mt-1 h-8 px-3.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> 添加日程
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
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
                      <div key={it.id} className="flex flex-col gap-2.5">
                        {showNowHere && (
                          <div className="flex items-center gap-2 py-0.5 select-none">
                            <span className="w-[68px] text-right tabular font-mono text-[11px] font-semibold text-[var(--now-line)] shrink-0">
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
                              style={{ background: "var(--now-line)", opacity: 0.42 }}
                            />
                          </div>
                        )}

                        {!showNowHere && gapMin >= 45 && (
                          <div className="grid grid-cols-[68px_1fr] gap-3 items-center select-none py-0.5">
                            <span className="text-right text-[11px] text-[var(--text-muted)] tabular">
                              {formatGapLabel(gapMin)}
                            </span>
                            <span className="border-t border-dashed border-[var(--hairline-strong)]" />
                          </div>
                        )}

                        <div className="grid grid-cols-[68px_1fr] gap-3 items-start">
                          {/* Left Chronological Time Gutter */}
                          <div className="pt-2.5 text-right select-none shrink-0">
                            <div className="tabular font-mono text-[13px] font-semibold text-[var(--text-primary)] leading-tight">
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

                          {/* Right Content-Driven B1 Smoked Glass Card (Zero Left Rail, Zero Empty Void!) */}
                          <div
                            data-block="true"
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData("text/vetrobox-item", it.id);
                              e.dataTransfer.effectAllowed = "move";
                            }}
                            onClick={() => onSelectItem(it.id)}
                            className={`group rounded-2xl px-3.5 py-2.5 cursor-pointer transition-[box-shadow,background-color] duration-150 select-none ${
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
                                    className="text-[13.5px] font-semibold leading-[1.38] break-words"
                                    style={{ color: `var(--ev-${slotIdx}-fg)` }}
                                  >
                                    {it.title}
                                  </div>
                                  <div
                                    className="mt-1 flex items-center gap-2 flex-wrap text-[11px]"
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
                                        {formatDurationBadge(it.start_at!, it.end_at ?? null, it.planned_min)}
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

                            {/* Inline Interactive Checklist inside card — rich, useful, zero dead space */}
                            {steps.length > 0 && (
                              <div
                                className="mt-2.5 pt-2 border-t flex flex-col gap-1.5"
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
                                    className="flex items-center gap-2 text-left text-[12px] leading-snug cursor-pointer hover:opacity-100 transition-opacity"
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
                                {steps.length > 3 && (
                                  <div
                                    className="text-[11px] pl-5.5"
                                    style={{ color: `var(--ev-${slotIdx}-sub)` }}
                                  >
                                    还有 {steps.length - 3} 个子步骤…
                                  </div>
                                )}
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
          );
        })()
      ) : (
        /* Mode 2 & 3: 3-Day / Week Content-Driven Narrative Columns (Zero Empty Hour Boxes!) */
        <div
          className={`relative z-10 flex-1 min-h-0 overflow-x-auto glass-scroll grid gap-2.5 p-3 ${
            mode === "three_day" ? "grid-cols-3" : "grid-cols-7 min-w-[760px]"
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
                className={`rounded-2xl p-2.5 flex flex-col gap-2 min-h-0 border transition-colors ${
                  isOver
                    ? "bg-[var(--glass-surface-hover)] border-[var(--rim-bright)]"
                    : "bg-[var(--glass-surface-soft)] border-[var(--hairline)]"
                }`}
              >
                {/* Day Column Header */}
                <div className="flex items-center justify-between gap-1 px-0.5 pb-1.5 border-b border-[var(--hairline)] shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorDate(day);
                      setMode("day");
                    }}
                    className="inline-flex items-center gap-1.5 cursor-pointer hover:opacity-85"
                  >
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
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

                {/* Column Stream */}
                <div className="flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-2 pr-0.5">
                  {done.length > 0 && (
                    <div className="flex flex-col gap-1">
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
                    </div>
                  )}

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
                        className={`group rounded-xl px-2.5 py-2 cursor-pointer transition-[box-shadow,background-color] duration-150 select-none ${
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
                    <div className="flex-1 flex items-center justify-center text-center px-2 py-8 text-[11px] text-[var(--text-muted)]">
                      拖入待办排期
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
