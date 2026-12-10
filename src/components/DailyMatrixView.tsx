import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, FastForward, Flame, Minus, Plus, Repeat, RotateCcw, X } from "lucide-react";
import type { DailyItemView, DailyOccurrence, ItemStatus } from "../lib/types";
import { getAgentStyle, isAiAgent } from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface DailyMatrixViewProps {
  dailies: DailyItemView[];
  occurrences: DailyOccurrence[];
  logicalToday: string;
  rolloverHhmm: string;
  embedded?: boolean;
  onSettle: (itemId: string, logicalDate: string, status: ItemStatus, skipReason?: string) => void;
  onSelectItem: (id: string) => void;
  onOpenCreateDaily: () => void;
}

interface CellMenuState {
  itemId: string;
  title: string;
  date: string;
  isToday: boolean;
  status: ItemStatus;
  skipReason?: string | null;
  anchorEl: HTMLButtonElement;
}

const SKIP_REASONS = ["临时加班", "生病休息", "外出安排", "优先级调整"];

function buildLast14Dates(
  todayStr: string,
): Array<{ date: string; label: string; wd: string; isToday: boolean }> {
  const [y, m, d] = todayStr.split("-").map(Number);
  const base = new Date(y, (m || 1) - 1, d || 1);
  const wds = ["日", "一", "二", "三", "四", "五", "六"];
  return Array.from({ length: 14 }, (_, i) => {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() - (13 - i));
    const ds = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    return {
      date: ds,
      label: `${dt.getDate()}`,
      wd: wds[dt.getDay()],
      isToday: ds === todayStr,
    };
  });
}

function statusHumanLabel(st: ItemStatus): string {
  switch (st) {
    case "completed":
      return "已完成";
    case "skipped":
      return "已跳过";
    case "unsettled":
      return "待确认";
    case "missed":
      return "未完成";
    default:
      return "未打卡";
  }
}

export const DailyMatrixView = memo(function DailyMatrixView({
  dailies,
  occurrences,
  logicalToday,
  rolloverHhmm,
  embedded = false,
  onSettle,
  onSelectItem,
  onOpenCreateDaily,
}: DailyMatrixViewProps) {
  const [menu, setMenu] = useState<CellMenuState | null>(null);
  const [showSkipReasons, setShowSkipReasons] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const days = buildLast14Dates(logicalToday);
  const occMap = new Map<string, DailyOccurrence>();
  for (const o of occurrences) {
    occMap.set(`${o.item_id}:${o.logical_date}`, o);
  }

  const todayDone = dailies.filter((d) => d.occurrence.status === "completed").length;
  const maxStreak = dailies.reduce((m, d) => Math.max(m, d.current_streak), 0);

  useLayoutEffect(() => {
    if (!menu) {
      setMenuPos(null);
      return;
    }
    const sync = () => {
      const r = menu.anchorEl.getBoundingClientRect();
      const popW = 228;
      const popH = menuRef.current?.offsetHeight || 210;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = r.left + r.width / 2 - popW / 2;
      left = Math.max(12, Math.min(vw - popW - 12, left));
      let top = r.bottom + 8;
      if (top + popH > vh - 12) {
        top = Math.max(12, r.top - popH - 8);
      }
      setMenuPos({ left: Math.round(left), top: Math.round(top) });
    };
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
    };
  }, [menu, showSkipReasons]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !menu.anchorEl.contains(t)) {
        setMenu(null);
        setShowSkipReasons(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
        setShowSkipReasons(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openMenu = (
    dv: DailyItemView,
    d: { date: string; isToday: boolean },
    occ: DailyOccurrence | undefined,
    anchorEl: HTMLButtonElement,
  ) => {
    const st = occ?.status ?? "pending";
    if (menu && menu.itemId === dv.item.id && menu.date === d.date) {
      setMenu(null);
      setShowSkipReasons(false);
      return;
    }
    setShowSkipReasons(false);
    setMenu({
      itemId: dv.item.id,
      title: dv.item.title,
      date: d.date,
      isToday: d.isToday,
      status: st,
      skipReason: occ?.skip_reason,
      anchorEl,
    });
  };

  const applyStatus = (status: ItemStatus, skipReason?: string) => {
    if (!menu) return;
    onSettle(menu.itemId, menu.date, status, skipReason);
    setMenu(null);
    setShowSkipReasons(false);
  };

  return (
    <section
      data-glass-region={embedded ? undefined : "daily"}
      className={
        embedded
          ? "flex-1 min-w-0 min-h-0 flex flex-col gap-3.5 overflow-hidden"
          : "lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 flex flex-col gap-4 overflow-hidden"
      }
    >
      <div className="relative z-10 flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2">
            <Repeat className="w-4.5 h-4.5 text-[var(--accent)]" />
            每日任务
          </h1>
          <p className="text-[12px] text-[var(--text-muted)] m-0 mt-1 tabular">
            每天 <strong className="text-[var(--text-primary)]">{rolloverHhmm}</strong> 重置 · 今日点击直接打卡，历史日期点击可补打卡或修改
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="px-3 py-1.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[12px] tabular">
            今日 <strong className="text-[var(--ok)]">{todayDone}/{dailies.length}</strong>
          </div>
          <div className="px-3 py-1.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[12px] inline-flex items-center gap-1 tabular">
            <Flame className="w-3.5 h-3.5 text-[var(--warn)]" />
            最长连续 <strong>{maxStreak} 天</strong>
          </div>
          <button
            type="button"
            onClick={onOpenCreateDaily}
            className="h-8.5 px-3.5 rounded-full bg-[var(--accent)] text-[var(--text-on-accent)] text-[12px] font-semibold inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> 新建每日任务
          </button>
        </div>
      </div>

      {/* Matrix Table */}
      <div className="relative z-10 flex-1 min-h-0 overflow-auto glass-scroll rounded-2xl border border-[var(--hairline)] bg-[var(--glass-surface-soft)]">
        <table className="w-full border-collapse min-w-[780px]">
          <thead>
            <tr className="border-b border-[var(--hairline)]">
              <th className="text-left text-[12px] font-semibold text-[var(--text-muted)] px-4 py-3 w-[270px]">
                每日任务
              </th>
              <th className="text-center text-[11px] font-semibold text-[var(--text-muted)] px-2 py-3 w-[82px]">
                <Tooltip label="当前连续天数 / 历史最高天数" side="top">
                  <span className="cursor-default">连续</span>
                </Tooltip>
              </th>
              {days.map((d) => (
                <th
                  key={d.date}
                  className={`text-center px-1 py-2.5 text-[11px] font-medium ${
                    d.isToday ? "bg-[var(--accent-soft)]/50 text-[var(--accent)]" : "text-[var(--text-muted)]"
                  }`}
                >
                  <div>{d.wd}</div>
                  <div className="tabular text-[12px] font-bold text-[var(--text-primary)]">
                    {d.label}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dailies.length === 0 ? (
              <tr>
                <td colSpan={16} className="py-16 text-center px-6">
                  <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    还没有每日任务
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--text-muted)]">
                    每天会自动刷新并记录连续打卡，点击右上角「新建每日任务」添加第一条
                  </div>
                </td>
              </tr>
            ) : (
              dailies.map((dv) => {
                const color =
                  dv.occurrence.status === "completed"
                    ? "var(--ok)"
                    : dv.occurrence.status === "overdue" || dv.occurrence.status === "missed"
                      ? "var(--danger)"
                      : isAiAgent(dv.item.source.agent)
                        ? "var(--rail-ai)"
                        : "var(--rail-manual)";
                const ag = getAgentStyle(dv.item.source.agent);
                const bestDisplay = Math.max(dv.best_streak, dv.current_streak);
                return (
                  <tr
                    key={dv.item.id}
                    className="border-b last:border-b-0 border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]/45 transition-colors"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onSelectItem(dv.item.id)}
                        className="text-left group cursor-pointer block w-full"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ background: color }}
                          />
                          <span className="text-[13px] font-semibold text-[var(--text-primary)] group-hover:opacity-80 truncate">
                            {dv.item.title}
                          </span>
                        </div>
                        <div className="mt-0.5 pl-4 text-[11px] text-[var(--text-muted)] tabular flex items-center gap-2">
                          <span>
                            {dv.item.recurrence?.start_hhmm ?? "全天"}
                            {dv.item.recurrence?.duration_min
                              ? ` · ${dv.item.recurrence.duration_min}m`
                              : ""}
                          </span>
                          {dv.item.source.agent !== "manual" && (
                            <span className="font-mono">{ag.short}</span>
                          )}
                        </div>
                      </button>
                    </td>
                    <td className="text-center px-2 py-3 tabular">
                      <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[12px] font-bold bg-[var(--glass-surface)] border border-[var(--hairline)]">
                        {dv.current_streak}
                        <span className="text-[11px] font-normal text-[var(--text-muted)]">
                          /{bestDisplay}
                        </span>
                      </span>
                    </td>
                    {days.map((d) => {
                      const occ = occMap.get(`${dv.item.id}:${d.date}`);
                      const st = occ?.status ?? "pending";
                      const isMenuHere = menu?.itemId === dv.item.id && menu?.date === d.date;
                      const tip = d.isToday
                        ? st === "completed"
                          ? `${d.date} 已完成（点击取消 · 右键更多）`
                          : st === "skipped"
                            ? `${d.date} 已跳过${occ?.skip_reason ? `（${occ.skip_reason}）` : ""}（点击打卡 · 右键更多）`
                            : `${d.date} 点击打卡（右键更多）`
                        : st === "completed"
                          ? `${d.date} 已完成（点击修改）`
                          : st === "skipped"
                            ? `${d.date} 已跳过${occ?.skip_reason ? `（${occ.skip_reason}）` : ""}（点击修改）`
                            : st === "unsettled"
                              ? `${d.date} 待确认（点击补打卡或跳过）`
                              : st === "missed"
                                ? `${d.date} 未完成（点击修改）`
                                : `${d.date} 未打卡（点击补打卡）`;
                      return (
                        <td
                          key={d.date}
                          className={`text-center px-1 py-2.5 ${
                            d.isToday ? "bg-[var(--accent-soft)]/30" : ""
                          }`}
                        >
                          <Tooltip label={tip} side="top" disabled={isMenuHere}>
                            <button
                              type="button"
                              aria-label={`${dv.item.title} ${d.date} ${statusHumanLabel(st)}`}
                              aria-expanded={isMenuHere || undefined}
                              onClick={(e) => {
                                if (d.isToday) {
                                  setMenu(null);
                                  setShowSkipReasons(false);
                                  onSettle(
                                    dv.item.id,
                                    d.date,
                                    st === "completed" ? "pending" : "completed",
                                  );
                                } else {
                                  openMenu(dv, d, occ, e.currentTarget);
                                }
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                openMenu(dv, d, occ, e.currentTarget);
                              }}
                              className={`w-8 h-8 rounded-xl inline-flex items-center justify-center border transition-all cursor-pointer ${
                                isMenuHere ? "ring-2 ring-[var(--text-primary)]/50" : ""
                              } ${
                                st === "completed"
                                  ? "bg-[var(--ok-soft)] border-[var(--ok)]/45 text-[var(--ok)]"
                                  : st === "skipped"
                                    ? "bg-[var(--glass-surface-hover)] border-[var(--hairline-strong)] text-[var(--text-secondary)]"
                                    : st === "unsettled"
                                      ? "bg-[var(--warn-soft)] border-[var(--warn)]/45 text-[var(--warn)]"
                                      : st === "missed"
                                        ? "bg-[var(--danger-soft)] border-[var(--danger)]/40 text-[var(--danger)]"
                                        : "bg-[var(--glass-surface)] border-[var(--hairline)] text-[var(--text-muted)] hover:border-[var(--rim-bright)]"
                              }`}
                            >
                              {st === "completed" && <Check className="w-4 h-4 stroke-[2.5]" />}
                              {st === "skipped" && <FastForward className="w-3.5 h-3.5" />}
                              {st === "missed" && <X className="w-3.5 h-3.5" />}
                              {st === "unsettled" && <span className="text-[11px] font-bold">?</span>}
                              {(st === "pending" || st === "in_progress") && (
                                <Minus className="w-3 h-3 opacity-35" />
                              )}
                            </button>
                          </Tooltip>
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Legend */}
      <div className="relative z-10 flex items-center gap-4 text-[11px] text-[var(--text-muted)] flex-wrap shrink-0">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-[var(--ok-soft)] border border-[var(--ok)]/50" /> 已完成
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)]" /> 跳过（不中断连续）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-[var(--warn-soft)] border border-[var(--warn)]/50" /> 待确认
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-[var(--danger-soft)] border border-[var(--danger)]/45" /> 未完成
        </span>
      </div>

      {/* Explicit Status Action Popover (Portal) */}
      {menu &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="lg-popover anim-fade-up fixed w-[236px] rounded-2xl p-2.5 flex flex-col gap-1 z-[1600]"
            style={{ left: menuPos.left, top: menuPos.top }}
          >
            <div className="px-2.5 pt-1 pb-2 border-b border-[var(--hairline)]">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                {menu.title}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular mt-0.5">
                {menu.date} · {statusHumanLabel(menu.status)}
                {menu.status === "skipped" && menu.skipReason ? `（${menu.skipReason}）` : ""}
              </div>
            </div>

            <div className="flex flex-col gap-1 pt-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => applyStatus("completed")}
                className={`w-full h-8 px-2.5 rounded-xl text-[12px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  menu.status === "completed"
                    ? "bg-[var(--ok-soft)] text-[var(--ok)] font-medium"
                    : "text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <Check className="w-3.5 h-3.5 text-[var(--ok)] stroke-[2.5]" />
                  </span>
                  <span className="truncate">{menu.isToday ? "标记完成" : "补打卡"}</span>
                </span>
                {menu.status === "completed" && (
                  <span className="text-[11px] shrink-0">当前</span>
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => setShowSkipReasons((v) => !v)}
                className={`w-full h-8 px-2.5 rounded-xl text-[12px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  menu.status === "skipped"
                    ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <FastForward className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  </span>
                  <span className="truncate">跳过（不中断连续）</span>
                </span>
                {menu.status === "skipped" && (
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">当前</span>
                )}
              </button>

              {showSkipReasons && (
                <div className="mx-1 px-2 py-1.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex flex-wrap gap-1">
                  {SKIP_REASONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => applyStatus("skipped", r)}
                      className="px-2 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                    >
                      {r}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => applyStatus("skipped")}
                    className="px-2 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    直接跳过
                  </button>
                </div>
              )}

              <button
                type="button"
                role="menuitem"
                onClick={() => applyStatus("missed")}
                className={`w-full h-8 px-2.5 rounded-xl text-[12px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  menu.status === "missed"
                    ? "bg-[var(--danger-soft)] text-[var(--danger)] font-medium"
                    : "text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <X className="w-3.5 h-3.5 text-[var(--danger)]" />
                  </span>
                  <span className="truncate">记为未完成</span>
                </span>
                {menu.status === "missed" && (
                  <span className="text-[11px] shrink-0">当前</span>
                )}
              </button>
            </div>

            {menu.status !== "pending" && (
              <>
                <div className="mx-2 h-px bg-[var(--hairline)] my-0.5" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => applyStatus("pending")}
                  className="w-full h-8 px-2.5 rounded-xl text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] flex items-center gap-2.5 cursor-pointer transition-colors"
                >
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <RotateCcw className="w-3.5 h-3.5" />
                  </span>
                  <span>清除状态</span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </section>
  );
});
