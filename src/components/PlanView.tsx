import { memo, useMemo, useState } from "react";
import {
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Flag,
  ListChecks,
  Plus,
  Repeat,
  Sun,
} from "lucide-react";
import type { DailyItemView, DailyOccurrence, Item, ItemStatus } from "../lib/types";
import {
  daysElapsed,
  formatDueRelative,
  formatHM,
  getAgentStyle,
  getEventPaletteSlot,
  isAiAgent,
} from "../lib/agentMeta";
import { DailyMatrixView } from "./DailyMatrixView";
import { Tooltip } from "./Tooltip";

export type PlanSubTab = "habits" | "backlog" | "week";

interface PlanViewProps {
  subTab: PlanSubTab;
  onSubTabChange: (t: PlanSubTab) => void;
  items: Item[];
  dailies: DailyItemView[];
  occurrences: DailyOccurrence[];
  logicalToday: string;
  rolloverHhmm: string;
  selectedId: string | null;
  onSettleDaily: (
    itemId: string,
    logicalDate: string,
    status: ItemStatus,
    skipReason?: string,
  ) => void;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onAddToToday: (item: Item) => void;
  onQuickAddBacklog: (title: string) => void;
  onOpenCreateDaily: () => void;
  onOpenCreateOngoing: () => void;
  onCreateAtSlot: (startMs: number, endMs: number) => void;
}

const WD_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function startOfWeekMon(base: Date): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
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

export const PlanView = memo(function PlanView({
  subTab,
  onSubTabChange,
  items,
  dailies,
  occurrences,
  logicalToday,
  rolloverHhmm,
  selectedId,
  onSettleDaily,
  onSelectItem,
  onCompleteItem,
  onAddToToday,
  onQuickAddBacklog,
  onOpenCreateDaily,
  onOpenCreateOngoing,
  onCreateAtSlot,
}: PlanViewProps) {
  const [backlogFilter, setBacklogFilter] = useState<"all" | "inbox" | "ongoing" | "done">("all");
  const [draft, setDraft] = useState("");
  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfWeekMon(new Date()));

  const backlogItems = useMemo(() => {
    const active = items.filter((i) => !i.deleted_at && !i.is_daily && i.status !== "archived");
    return active
      .filter((i) => {
        if (backlogFilter === "inbox") return i.time_kind === "inbox" && i.status !== "completed";
        if (backlogFilter === "ongoing")
          return i.time_kind === "ongoing" && i.status !== "completed";
        if (backlogFilter === "done") return i.status === "completed";
        return (
          (i.time_kind === "inbox" || i.time_kind === "ongoing") && i.status !== "completed"
        );
      })
      .sort((a, b) => {
        if (a.time_kind === "ongoing" && b.time_kind !== "ongoing") return -1;
        if (b.time_kind === "ongoing" && a.time_kind !== "ongoing") return 1;
        return (a.due_at ?? Number.MAX_SAFE_INTEGER) - (b.due_at ?? Number.MAX_SAFE_INTEGER);
      });
  }, [items, backlogFilter]);

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekAnchor);
      d.setDate(d.getDate() + i);
      return d;
    });
  }, [weekAnchor]);

  const scheduled = useMemo(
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

  const submitDraft = () => {
    const t = draft.trim();
    if (!t) return;
    onQuickAddBacklog(t);
    setDraft("");
  };

  const todayDate = new Date();

  return (
    <section
      data-glass-region="plan"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 flex flex-col gap-4 overflow-hidden"
    >
      {/* Unified Header with Clean 3-Subtab Switcher */}
      <div className="relative z-10 pb-3 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-[18px] font-bold tracking-tight m-0 text-[var(--text-primary)]">
            计划
          </h1>
          <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            {(
              [
                { k: "habits", label: "每日习惯", icon: Repeat },
                { k: "backlog", label: "全部待办与长期", icon: ListChecks },
                { k: "week", label: "本周排期", icon: CalendarRange },
              ] as const
            ).map(({ k, label, icon: Icon }) => (
              <button
                key={k}
                type="button"
                onClick={() => onSubTabChange(k)}
                className={`h-7 px-3 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                  subTab === k
                    ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {subTab === "backlog" && (
          <button
            type="button"
            onClick={onOpenCreateOngoing}
            className="h-8 px-3.5 rounded-full bg-[var(--accent)] text-[var(--text-on-accent)] text-[12px] font-semibold inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> 新建长期事项
          </button>
        )}

        {subTab === "week" && (
          <div className="inline-flex items-center rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] p-0.5">
            <button
              type="button"
              aria-label="上一周"
              onClick={() => {
                const n = new Date(weekAnchor);
                n.setDate(n.getDate() - 7);
                setWeekAnchor(n);
              }}
              className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setWeekAnchor(startOfWeekMon(new Date()))}
              className="px-2.5 h-6.5 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
            >
              本周
            </button>
            <button
              type="button"
              aria-label="下一周"
              onClick={() => {
                const n = new Date(weekAnchor);
                n.setDate(n.getDate() + 7);
                setWeekAnchor(n);
              }}
              className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Sub-tab 1: 14-day Daily Habit Matrix */}
      {subTab === "habits" && (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col">
          <DailyMatrixView
            embedded
            dailies={dailies}
            occurrences={occurrences}
            logicalToday={logicalToday}
            rolloverHhmm={rolloverHhmm}
            onSettle={onSettleDaily}
            onSelectItem={onSelectItem}
            onOpenCreateDaily={onOpenCreateDaily}
          />
        </div>
      )}

      {/* Sub-tab 2: Full Backlog & Long-term Items */}
      {subTab === "backlog" && (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
              {(
                [
                  { k: "all", label: "进行中" },
                  { k: "inbox", label: "未排期" },
                  { k: "ongoing", label: "长期事项" },
                  { k: "done", label: "已完成" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.k}
                  type="button"
                  onClick={() => setBacklogFilter(opt.k)}
                  className={`h-6.5 px-3 rounded-full text-[11.5px] font-medium cursor-pointer transition-colors ${
                    backlogFilter === opt.k
                      ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 h-8.5 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] w-full sm:w-[300px]">
              <Plus className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) submitDraft();
                }}
                placeholder="记一条备忘事项，回车保存…"
                className="flex-1 min-w-0 bg-transparent border-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-2 pr-1">
            {backlogItems.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--text-muted)] py-12">
                当前分类下没有事项
              </div>
            ) : (
              backlogItems.map((it) => {
                const isSel = selectedId === it.id;
                const isOngoing = it.time_kind === "ongoing";
                const isDone = it.status === "completed";
                const due = it.due_at ? formatDueRelative(it.due_at) : null;
                const steps = it.playbook?.steps ?? [];
                const doneSteps = steps.filter((s) => s.done).length;
                const ag = getAgentStyle(it.source.agent);
                const showAg = isAiAgent(it.source.agent);
                const inToday = it.tags.includes("today");

                return (
                  <div
                    key={it.id}
                    onClick={() => onSelectItem(it.id)}
                    className={`rounded-2xl px-4 py-3 border transition-colors cursor-pointer flex items-center justify-between gap-3 flex-wrap ${
                      isSel
                        ? "bg-[var(--glass-active-pill)] border-[var(--text-primary)]"
                        : "lg-card hover:bg-[var(--glass-surface-hover)]"
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <Tooltip label={isDone ? "已完成" : "标记完成"} side="top">
                        <button
                          type="button"
                          aria-label={`完成 ${it.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isDone) onCompleteItem(it.id);
                          }}
                          className={`mt-[2px] w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                            isDone
                              ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--text-on-accent)]"
                              : "border-[var(--text-muted)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)]"
                          }`}
                        >
                          {isDone && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </button>
                      </Tooltip>

                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13.5px] font-semibold leading-snug break-words ${
                            isDone
                              ? "line-through text-[var(--text-muted)]"
                              : "text-[var(--text-primary)]"
                          }`}
                        >
                          {it.title}
                        </div>
                        <div className="mt-1 flex items-center gap-2 flex-wrap text-[11.5px] text-[var(--text-muted)]">
                          {isOngoing && (
                            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                              <Flag className="w-3 h-3" />
                              长期 · 已进行 {it.start_at ? daysElapsed(it.start_at) : 1} 天
                            </span>
                          )}
                          {due && <span className="tabular">{due.text}截止</span>}
                          {steps.length > 0 && (
                            <span className="tabular font-mono">
                              {doneSteps}/{steps.length} 步
                            </span>
                          )}
                          {showAg && <span className="font-mono">{ag.short}</span>}
                          {inToday && !isDone && !isOngoing && (
                            <span className="text-[var(--text-secondary)]">· 已在今天要做</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {!isDone && !isOngoing && !inToday && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddToToday(it);
                        }}
                        className="h-7 px-3 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Sun className="w-3 h-3" /> 加入今天
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Sub-tab 3: Weekly Schedule Grid */}
      {subTab === "week" && (
        <div className="relative z-10 flex-1 min-h-0 overflow-x-auto glass-scroll grid grid-cols-7 min-w-[780px] gap-2.5">
          {weekDays.map((day) => {
            const isToday = sameDay(day, todayDate);
            const wd = WD_NAMES[(day.getDay() + 6) % 7];
            const list = scheduled
              .filter((i) => sameDay(new Date(i.start_at!), day))
              .sort((a, b) => (a.start_at ?? 0) - (b.start_at ?? 0));

            return (
              <div
                key={day.toISOString()}
                className="lg-card rounded-[16px] p-2.5 flex flex-col gap-2 min-h-0 overflow-y-auto glass-scroll"
              >
                <div className="flex items-center justify-between pb-1.5 border-b border-[var(--hairline)] shrink-0">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                      {wd}
                    </span>
                    <span
                      className={`tabular w-5.5 h-5.5 rounded-full inline-flex items-center justify-center text-[11.5px] font-bold ${
                        isToday
                          ? "bg-[var(--accent)] text-[var(--text-on-accent)]"
                          : "text-[var(--text-primary)]"
                      }`}
                    >
                      {day.getDate()}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={`在 ${day.getMonth() + 1}月${day.getDate()}日 添加安排`}
                    onClick={() => {
                      const st = new Date(
                        day.getFullYear(),
                        day.getMonth(),
                        day.getDate(),
                        10,
                        0,
                      ).getTime();
                      onCreateAtSlot(st, st + 60 * 60_000);
                    }}
                    className="w-5.5 h-5.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>

                <div className="flex-1 flex flex-col gap-1.5">
                  {list.length === 0 ? (
                    <div className="py-6 text-center text-[11.5px] text-[var(--text-muted)]">
                      空闲
                    </div>
                  ) : (
                    list.map((it) => {
                      const slotIdx = getEventPaletteSlot(it.id);
                      const isDone = it.status === "completed";
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => onSelectItem(it.id)}
                          className={`w-full rounded-xl px-2.5 py-2 text-left border transition-colors cursor-pointer ${
                            isDone ? "line-through opacity-75" : ""
                          }`}
                          style={{
                            background: isDone
                              ? "var(--event-surface-done)"
                              : `var(--ev-${slotIdx}-bg)`,
                            color: isDone ? "var(--text-secondary)" : `var(--ev-${slotIdx}-fg)`,
                            borderColor: isDone ? "var(--hairline)" : `var(--ev-${slotIdx}-bdr)`,
                          }}
                        >
                          <div className="text-[11px] font-mono tabular opacity-85">
                            {formatHM(it.start_at!)}
                            {it.time_kind === "open_day" ? " 起" : ""}
                          </div>
                          <div className="mt-0.5 text-[12px] font-semibold leading-snug line-clamp-2">
                            {it.title}
                          </div>
                        </button>
                      );
                    })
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
