import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Play,
} from "lucide-react";
import type { Item } from "../lib/types";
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
  onScheduleDrop: (itemId: string, startMs: number, endMs: number | null) => void;
  onResizeItem: (itemId: string, newEndMs: number) => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
  onStartFocus: (itemId: string) => void;
}

type ScheduleMode = "day" | "three_day" | "week";

const START_HOUR = 7;
const END_HOUR = 23;
const TOTAL_HOURS = END_HOUR - START_HOUR;
const ROW_H = 56;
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

interface PositionedBlock {
  item: Item;
  startMin: number;
  endMin: number;
  effEndMs: number;
  col: number;
  totalCols: number;
}

/**
 * Clean side-by-side column packing for overlapping events on the same day.
 */
function layoutDayBlocks(
  dayItems: Item[],
  resizing: { id: string; previewEndMs: number } | null,
): PositionedBlock[] {
  const raw = dayItems
    .map((item) => {
      const stDate = new Date(item.start_at!);
      const startMin = (stDate.getHours() - START_HOUR) * 60 + stDate.getMinutes();
      const effEndMs =
        resizing?.id === item.id
          ? resizing.previewEndMs
          : item.end_at ?? item.start_at! + (item.planned_min ?? 90) * 60_000;
      const durMin = Math.max(30, Math.round((effEndMs - item.start_at!) / 60_000));
      return {
        item,
        startMin: Math.max(0, startMin),
        endMin: Math.min(TOTAL_HOURS * 60, Math.max(0, startMin) + durMin),
        effEndMs,
        col: 0,
        totalCols: 1,
      };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  let i = 0;
  while (i < raw.length) {
    const cluster: PositionedBlock[] = [raw[i]];
    let clusterEnd = raw[i].endMin;
    let j = i + 1;
    while (j < raw.length && raw[j].startMin < clusterEnd) {
      cluster.push(raw[j]);
      clusterEnd = Math.max(clusterEnd, raw[j].endMin);
      j++;
    }
    const colEnds: number[] = [];
    for (const blk of cluster) {
      let placed = -1;
      for (let c = 0; c < colEnds.length; c++) {
        if (colEnds[c] <= blk.startMin) {
          placed = c;
          colEnds[c] = blk.endMin;
          break;
        }
      }
      if (placed === -1) {
        placed = colEnds.length;
        colEnds.push(blk.endMin);
      }
      blk.col = placed;
    }
    const totalCols = Math.max(1, colEnds.length);
    for (const blk of cluster) {
      blk.totalCols = totalCols;
    }
    i = j;
  }

  return raw;
}

export const TimetableView = memo(function TimetableView({
  items,
  selectedId,
  activeFocusItemId,
  onSelectItem,
  onScheduleDrop,
  onResizeItem,
  onCreateAtSlot,
  onStartFocus,
}: TimetableViewProps) {
  const [mode, setMode] = useState<ScheduleMode>("three_day");
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfDay(new Date()));
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  const [dropHint, setDropHint] = useState<{ dayIdx: number; topPx: number; label: string } | null>(
    null,
  );
  const [resizing, setResizing] = useState<{
    id: string;
    startMs: number;
    origEndMs: number;
    startY: number;
    previewEndMs: number;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = Math.max(0, (8 - START_HOUR) * ROW_H - 12);
    }
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: PointerEvent) => {
      const dy = e.clientY - resizing.startY;
      const deltaMin = Math.round(((dy / ROW_H) * 60) / 15) * 15;
      const nextEnd = Math.max(
        resizing.startMs + 15 * 60_000,
        resizing.origEndMs + deltaMin * 60_000,
      );
      setResizing((prev) => (prev ? { ...prev, previewEndMs: nextEnd } : null));
    };
    const onUp = () => {
      if (resizing.previewEndMs !== resizing.origEndMs) {
        onResizeItem(resizing.id, resizing.previewEndMs);
      }
      setResizing(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [resizing, onResizeItem]);

  const columns = useMemo(() => {
    const base = startOfDay(anchorDate);
    if (mode === "day") return [base];
    if (mode === "three_day") {
      return Array.from({ length: 3 }, (_, i) => {
        const d = new Date(base.getTime());
        d.setDate(base.getDate() + i);
        return d;
      });
    }
    const mon = startOfWeekMon(base);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(mon.getTime());
      d.setDate(mon.getDate() + i);
      return d;
    });
  }, [mode, anchorDate]);

  const scheduledItems = useMemo(
    () =>
      items.filter(
        (i) =>
          !i.is_daily &&
          (i.time_kind === "fixed" || i.time_kind === "open_day") &&
          i.start_at != null &&
          i.status !== "archived",
      ),
    [items],
  );

  const shiftAnchor = (dir: -1 | 1) => {
    const step = mode === "week" ? 7 : mode === "three_day" ? 3 : 1;
    const next = startOfDay(anchorDate);
    next.setDate(next.getDate() + dir * step);
    setAnchorDate(next);
  };

  const monthHeading = `${columns[0].getFullYear()}年 ${columns[0].getMonth() + 1}月`;
  const rangeSub =
    columns.length === 1
      ? `${columns[0].getMonth() + 1}月${columns[0].getDate()}日 · ${WD_NAMES[columns[0].getDay() === 0 ? 6 : columns[0].getDay() - 1]}`
      : `${columns[0].getMonth() + 1}/${columns[0].getDate()} – ${columns[columns.length - 1].getMonth() + 1}/${columns[columns.length - 1].getDate()}`;

  const nowMinutes = (nowTick.getHours() - START_HOUR) * 60 + nowTick.getMinutes();
  const nowTopPx = (nowMinutes / 60) * ROW_H;
  const showNowLine = nowMinutes >= 0 && nowMinutes <= TOTAL_HOURS * 60;
  const hasTodayCol = columns.some((c) => sameDay(c, nowTick));

  const snapFromY = (colDate: Date, clientY: number, colEl: HTMLElement) => {
    const rect = colEl.getBoundingClientRect();
    const relY = Math.max(0, Math.min(TOTAL_HOURS * ROW_H - 15, clientY - rect.top));
    const totalMin = Math.round(((relY / ROW_H) * 60) / 15) * 15;
    const h = START_HOUR + Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const d = new Date(colDate.getFullYear(), colDate.getMonth(), colDate.getDate(), h, m, 0, 0);
    return {
      ms: d.getTime(),
      topPx: (totalMin / 60) * ROW_H,
      label: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    };
  };

  return (
    <section
      data-glass-region="timetable"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] flex flex-col overflow-hidden"
    >
      {/* Calm Single-Row Control Header */}
      <div className="relative z-10 shrink-0 px-4 py-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] m-0 whitespace-nowrap">
            {monthHeading}
          </h1>
          <span className="tabular text-[12px] text-[var(--text-muted)] whitespace-nowrap">
            {rangeSub}
          </span>
          <div className="inline-flex items-center gap-0.5 rounded-lg p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <Tooltip label="上一周期" side="bottom">
              <button
                type="button"
                aria-label="上一周期"
                onClick={() => shiftAnchor(-1)}
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            <Tooltip label="回到今天" side="bottom">
              <button
                type="button"
                onClick={() => setAnchorDate(startOfDay(new Date()))}
                className="h-6.5 px-2.5 rounded-md text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
              >
                今天
              </button>
            </Tooltip>
            <Tooltip label="下一周期" side="bottom">
              <button
                type="button"
                aria-label="下一周期"
                onClick={() => shiftAnchor(1)}
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Clean 3-mode view switch: 今日 / 3日 (default) / 周 */}
        <div className="inline-flex rounded-lg p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] shrink-0">
          {(
            [
              { k: "day", label: "今日", tip: "单日视图" },
              { k: "three_day", label: "3日", tip: "三日视图" },
              { k: "week", label: "周", tip: "周视图" },
            ] as const
          ).map((m) => (
            <Tooltip key={m.k} label={m.tip} side="bottom">
              <button
                type="button"
                onClick={() => setMode(m.k)}
                className={`h-6.5 px-2.5 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  mode === m.k
                    ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {m.label}
              </button>
            </Tooltip>
          ))}
        </div>
      </div>

      {/* Column Day Headers — flows cleanly directly into the hourly canvas! */}
      <div className="relative z-10 shrink-0 flex border-b border-[var(--hairline)] pr-[5px]">
        <div className="w-14 shrink-0" />
        <div
          className="flex-1 grid min-w-0"
          style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
        >
          {columns.map((d) => {
            const isToday = sameDay(d, nowTick);
            const wd = WD_NAMES[d.getDay() === 0 ? 6 : d.getDay() - 1];
            return (
              <div
                key={d.toISOString()}
                className="py-2 px-3 flex items-center gap-2 border-l first:border-l-0 border-[var(--grid-col-line)]"
              >
                <span
                  className={`text-[11.5px] font-medium ${
                    isToday ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                  }`}
                >
                  {wd}
                </span>
                <span
                  className={`tabular text-[12.5px] font-semibold w-6 h-6 rounded-full inline-flex items-center justify-center ${
                    isToday
                      ? "bg-[var(--accent)] text-[var(--text-on-accent)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {d.getDate()}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Scrollable Hourly Canvas */}
      <div
        ref={scrollRef}
        className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex"
      >
        {/* Time Gutter */}
        <div
          className="w-14 shrink-0 relative select-none"
          style={{ height: TOTAL_HOURS * ROW_H }}
        >
          {Array.from({ length: TOTAL_HOURS }, (_, idx) => {
            const h = START_HOUR + idx;
            const labelTop = idx * ROW_H + (idx === 0 ? 10 : 0);
            // Hide integer hour tick when current-time indicator overlaps within ±16px (zero text-on-text collision!)
            const collidesWithNow =
              hasTodayCol && showNowLine && Math.abs(labelTop - nowTopPx) < 16;
            if (collidesWithNow) return null;
            return (
              <div
                key={h}
                className="tabular absolute right-2.5 -translate-y-1/2 text-[11px] font-mono text-[var(--text-secondary)]"
                style={{ top: labelTop }}
              >
                {String(h).padStart(2, "0")}:00
              </div>
            );
          })}

          {hasTodayCol && showNowLine && (
            <div
              className="tabular absolute right-2.5 -translate-y-1/2 text-[11px] font-mono font-semibold tracking-tight z-20 pointer-events-none"
              style={{ top: nowTopPx, color: "var(--now-line)" }}
            >
              {formatHM(nowTick.getTime())}
            </div>
          )}
        </div>

        {/* Day Columns */}
        <div
          className="flex-1 grid min-w-0 relative"
          style={{
            height: TOTAL_HOURS * ROW_H,
            gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
          }}
        >
          {columns.map((colDate, colIdx) => {
            const isToday = sameDay(colDate, nowTick);
            const dayItems = scheduledItems.filter(
              (i) => i.start_at != null && sameDay(new Date(i.start_at), colDate),
            );
            const blocks = layoutDayBlocks(dayItems, resizing);

            return (
              <div
                key={colDate.toISOString()}
                className="relative border-l border-[var(--grid-col-line)]"
                onDoubleClick={(e) => {
                  if ((e.target as HTMLElement).closest("[data-block]")) return;
                  const snap = snapFromY(colDate, e.clientY, e.currentTarget);
                  onCreateAtSlot(snap.ms, snap.ms + 60 * 60_000);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const snap = snapFromY(colDate, e.clientY, e.currentTarget);
                  setDropHint({ dayIdx: colIdx, topPx: snap.topPx, label: snap.label });
                }}
                onDragLeave={() => {
                  setDropHint((prev) => (prev?.dayIdx === colIdx ? null : prev));
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const itemId = e.dataTransfer.getData("text/vetrobox-item");
                  setDropHint(null);
                  if (!itemId) return;
                  const snap = snapFromY(colDate, e.clientY, e.currentTarget);
                  const existing = items.find((x) => x.id === itemId);
                  if (existing?.time_kind === "open_day") {
                    onScheduleDrop(itemId, snap.ms, null);
                  } else {
                    const durMs =
                      existing?.start_at && existing?.end_at && existing.end_at > existing.start_at
                        ? existing.end_at - existing.start_at
                        : (existing?.planned_min ?? 60) * 60_000;
                    onScheduleDrop(itemId, snap.ms, snap.ms + durMs);
                  }
                }}
              >
                {/* Delicate horizontal hour lines */}
                {Array.from({ length: TOTAL_HOURS }, (_, idx) => (
                  <div
                    key={idx}
                    className="absolute inset-x-0 border-t border-[var(--grid-line)] pointer-events-none"
                    style={{ top: idx * ROW_H }}
                  />
                ))}

                {/* Drag drop guide */}
                {dropHint?.dayIdx === colIdx && (
                  <div
                    className="absolute inset-x-1.5 h-12 rounded-xl border border-dashed border-[var(--rim-bright)] bg-[var(--glass-active-pill)] pointer-events-none z-20 flex items-start px-2.5 pt-1 text-[11px] font-mono text-[var(--text-primary)]"
                    style={{ top: dropHint.topPx }}
                  >
                    放置到 {dropHint.label}
                  </div>
                )}

                {/* Crisp architectural Now line — subpixel-aligned with gutter time label */}
                {isToday && showNowLine && (
                  <div
                    className="absolute inset-x-0 -translate-y-1/2 z-20 pointer-events-none flex items-center"
                    style={{ top: nowTopPx }}
                  >
                    <span
                      className="w-1.5 h-1.5 -ml-[3px] rounded-full shrink-0"
                      style={{
                        background: "var(--now-line)",
                        boxShadow: "0 0 6px var(--now-line)",
                      }}
                    />
                    <span
                      className="flex-1 h-[1.5px]"
                      style={{ background: "var(--now-line)", opacity: 0.9 }}
                    />
                  </div>
                )}

                {/* B1 Smoked Architectural Glass Schedule Blocks (zero left vertical rail) */}
                {blocks.map(({ item: it, startMin, endMin, effEndMs, col, totalCols }) => {
                  const isOpen = it.time_kind === "open_day";
                  const topPx = Math.max(2, (startMin / 60) * ROW_H + 1);
                  const heightPx = Math.max(
                    36,
                    Math.min(TOTAL_HOURS * ROW_H - topPx - 3, ((endMin - startMin) / 60) * ROW_H - 2),
                  );
                  const widthPct = 100 / totalCols;
                  const leftPct = col * widthPct;

                  const ag = getAgentStyle(it.source.agent);
                  const showAgent = isAiAgent(it.source.agent);
                  const done = it.status === "completed";
                  const active = selectedId === it.id;
                  const slotIdx = getEventPaletteSlot(it.id);
                  const nowMs = nowTick.getTime();
                  const inCurrentSlot =
                    !done &&
                    it.start_at != null &&
                    nowMs >= it.start_at &&
                    (isOpen ? sameDay(new Date(it.start_at), nowTick) : nowMs < effEndMs);
                  const isLiveNow =
                    !done &&
                    (activeFocusItemId === it.id || it.status === "in_progress" || inCurrentSlot);

                  return (
                    <div
                      key={it.id}
                      data-block="true"
                      draggable={!resizing}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/vetrobox-item", it.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => onSelectItem(it.id)}
                      className={`group absolute px-3 py-1.5 cursor-pointer transition-[box-shadow,background-color] duration-150 overflow-hidden select-none z-10 ${
                        isOpen ? "rounded-t-xl rounded-b-[6px]" : "rounded-xl"
                      }`}
                      style={{
                        top: topPx,
                        height: heightPx,
                        left: `calc(${leftPct}% + 5px)`,
                        width: `calc(${widthPct}% - 10px)`,
                        background: done
                          ? "var(--event-surface-done)"
                          : active
                            ? `var(--ev-${slotIdx}-hover)`
                            : `var(--ev-${slotIdx}-bg)`,
                        color: done ? "var(--text-secondary)" : `var(--ev-${slotIdx}-fg)`,
                        borderTop: done
                          ? "1px solid var(--hairline)"
                          : `1px solid var(--ev-${slotIdx}-bdr)`,
                        borderRight: done
                          ? "1px solid var(--hairline)"
                          : `1px solid var(--ev-${slotIdx}-bdr)`,
                        borderLeft: done
                          ? "1px solid var(--hairline)"
                          : `1px solid var(--ev-${slotIdx}-bdr)`,
                        borderBottom: isOpen
                          ? `1px dashed ${done ? "var(--hairline-strong)" : `var(--ev-${slotIdx}-bdr)`}`
                          : done
                            ? "1px solid var(--hairline)"
                            : `1px solid var(--ev-${slotIdx}-bdr)`,
                        boxShadow: active
                          ? "0 0 0 1.5px var(--text-primary)"
                          : done
                            ? "none"
                            : "var(--shadow-card)",
                      }}
                    >
                      <div className="flex items-start justify-between gap-1.5 min-w-0">
                        <div
                          className={`text-[12.5px] font-medium leading-[1.35] ${
                            heightPx < 54 ? "truncate" : "line-clamp-2"
                          } ${done ? "line-through" : ""}`}
                          style={{
                            color: done ? "var(--text-secondary)" : `var(--ev-${slotIdx}-fg)`,
                          }}
                        >
                          {it.title}
                        </div>

                        {!done && heightPx >= 42 && (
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
                        )}
                      </div>

                      {heightPx >= 46 && (
                        <div
                          className="mt-0.5 flex items-center gap-2 text-[11px] whitespace-nowrap overflow-hidden"
                          style={{
                            color: done ? "var(--text-muted)" : `var(--ev-${slotIdx}-sub)`,
                          }}
                        >
                          <span className="tabular font-mono inline-flex items-center gap-1.5">
                            {isLiveNow && (
                              <span
                                aria-label="进行中"
                                className="open-pulse w-1.5 h-1.5 rounded-full inline-block shrink-0"
                                style={{ background: "var(--ok)" }}
                              />
                            )}
                            {isOpen
                              ? `${formatHM(it.start_at!)} 起`
                              : `${formatHM(it.start_at!)} – ${formatHM(effEndMs)}`}
                          </span>
                          {heightPx >= 64 && showAgent && (
                            <span className="font-mono text-[11px]">{ag.short}</span>
                          )}
                          {heightPx >= 64 && it.has_detail && (
                            <FileText className="w-2.5 h-2.5 shrink-0" />
                          )}
                        </div>
                      )}

                      {!isOpen && !done && (
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            setResizing({
                              id: it.id,
                              startMs: it.start_at!,
                              origEndMs: effEndMs,
                              startY: e.clientY,
                              previewEndMs: effEndMs,
                            });
                          }}
                          className="absolute inset-x-3 bottom-0 h-2 cursor-ns-resize flex items-center justify-center opacity-0 group-hover:opacity-100"
                        >
                          <span className="w-7 h-0.5 rounded-full bg-[var(--rim-bright)]" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
});
