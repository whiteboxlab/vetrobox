import { memo, useState } from "react";
import { Check, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import type { DailyItemView, Item } from "../lib/types";
import {
  daysElapsed,
  formatDueRelative,
  getAgentStyle,
  isAiAgent,
} from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface InboxRailProps {
  items: Item[];
  dailies: DailyItemView[];
  logicalToday: string;
  selectedId: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectItem: (id: string) => void;
  onCompleteItem: (id: string) => void;
  onToggleDaily: (itemId: string, logicalDate: string, currentlyDone: boolean) => void;
  onQuickAddInbox: (title: string) => void;
}

type RailTab = "tasks" | "ongoing" | "daily";
type TaskFilter = "all" | "ai" | "priority";

export const InboxRail = memo(function InboxRail({
  items,
  dailies,
  logicalToday,
  selectedId,
  collapsed,
  onToggleCollapse,
  onSelectItem,
  onCompleteItem,
  onToggleDaily,
  onQuickAddInbox,
}: InboxRailProps) {
  const [railTab, setRailTab] = useState<RailTab>("tasks");
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [draft, setDraft] = useState("");

  if (collapsed) {
    return (
      <aside className="shrink-0 flex flex-col items-center pt-1">
        <Tooltip label="展开任务清单" side="right">
          <button
            type="button"
            data-glass-region="rail-collapsed"
            aria-label="展开任务清单"
            onClick={onToggleCollapse}
            className="lg-panel w-10 h-10 rounded-2xl flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </Tooltip>
      </aside>
    );
  }

  const allInbox = items.filter(
    (i) =>
      !i.is_daily &&
      i.time_kind === "todo" &&
      i.status !== "completed" &&
      i.status !== "skipped" &&
      i.status !== "archived",
  );

  const ongoingItems = items.filter(
    (i) =>
      !i.is_daily &&
      i.time_kind === "untimed" &&
      i.effort === "long" &&
      i.status !== "completed" &&
      i.status !== "archived",
  );

  const visibleTasks = allInbox
    .filter((i) => {
      if (filter === "ai") return isAiAgent(i.source.agent);
      if (filter === "priority") {
        return i.status === "overdue" || i.priority === "critical" || i.priority === "high";
      }
      return true;
    })
    .sort((a, b) => {
      if (a.status === "overdue" && b.status !== "overdue") return -1;
      if (b.status === "overdue" && a.status !== "overdue") return 1;
      return (a.due_at ?? Number.MAX_SAFE_INTEGER) - (b.due_at ?? Number.MAX_SAFE_INTEGER);
    });

  const doneDailyCount = dailies.filter((d) => d.occurrence.status === "completed").length;

  const submitDraft = () => {
    const t = draft.trim();
    if (!t) return;
    onQuickAddInbox(t);
    setDraft("");
  };

  return (
    <aside
      data-glass-region="inbox-rail"
      className="lg-panel lg-sheen w-[288px] shrink-0 rounded-[22px] p-3.5 flex flex-col gap-3 min-h-0 overflow-hidden"
    >
      {/* Top Row: Unified 3-segment switch (待办 / 长期 / 每日) + Collapse */}
      <div className="relative z-10 flex items-center justify-between gap-2 shrink-0">
        <div className="flex-1 grid grid-cols-3 p-0.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
          <button
            type="button"
            onClick={() => setRailTab("tasks")}
            className={`h-7 rounded-[10px] text-[12px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              railTab === "tasks"
                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>待办</span>
            <span className="tabular text-[11px] text-[var(--text-muted)]">{allInbox.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setRailTab("ongoing")}
            className={`h-7 rounded-[10px] text-[12px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              railTab === "ongoing"
                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>长期</span>
            <span className="tabular text-[11px] text-[var(--text-muted)]">
              {ongoingItems.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setRailTab("daily")}
            className={`h-7 rounded-[10px] text-[12px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              railTab === "daily"
                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>每日</span>
            <span className="tabular text-[11px] text-[var(--text-muted)]">
              {doneDailyCount}/{dailies.length}
            </span>
          </button>
        </div>

        <Tooltip label="收起任务栏" side="bottom">
          <button
            type="button"
            aria-label="收起任务栏"
            onClick={onToggleCollapse}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      </div>

      {railTab === "tasks" ? (
        <>
          {/* Single-row restrained filter */}
          <div className="relative z-10 flex items-center gap-1 shrink-0">
            {(
              [
                { key: "all", label: "全部" },
                { key: "ai", label: "AI 创建" },
                { key: "priority", label: "优先" },
              ] as const
            ).map((f) => {
              const active = filter === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  className={`h-6.5 px-2.5 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--glass-surface-soft)]"
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          {/* Airy minimalist task list rows — checkbox hover strictly isolated via group/chk! */}
          <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-0.5 pr-0.5">
            {visibleTasks.length === 0 ? (
              <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">
                暂无待办事项
              </div>
            ) : (
              visibleTasks.map((it) => {
                const ag = getAgentStyle(it.source.agent);
                const showAgent = isAiAgent(it.source.agent);
                const due = it.due_at ? formatDueRelative(it.due_at) : null;
                const steps = it.playbook?.steps ?? [];
                const doneSteps = steps.filter((s) => s.done).length;
                const active = selectedId === it.id;
                const urgentPriority =
                  it.status === "overdue" || it.priority === "critical" || it.priority === "high";
                const hasMeta = Boolean(due || showAgent || it.has_detail || urgentPriority);

                return (
                  <div
                    key={it.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/vetrobox-item", it.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => onSelectItem(it.id)}
                    className={`relative rounded-xl px-2.5 py-2.5 border transition-colors cursor-pointer select-none ${
                      active
                        ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                        : "border-transparent hover:bg-[var(--glass-surface-hover)]"
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <Tooltip label="标记完成" side="right" delay={240}>
                        <button
                          type="button"
                          aria-label={`完成 ${it.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCompleteItem(it.id);
                          }}
                          className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--rim-bright)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                        >
                          <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                        </button>
                      </Tooltip>

                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-medium leading-[1.42] text-[var(--text-primary)] line-clamp-2">
                          {it.title}
                        </div>

                        {hasMeta && (
                          <div className="mt-1 flex items-center gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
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
                            {steps.length > 0 ? (
                              <span className="tabular">
                                {doneSteps}/{steps.length} 步
                              </span>
                            ) : it.has_detail ? (
                              <span>含说明</span>
                            ) : null}
                            {showAgent && (
                              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                {ag.short}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Docked whisper-minimal quick-add input */}
          <div className="relative z-10 pt-2.5 border-t border-[var(--hairline)] shrink-0">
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
        </>
      ) : railTab === "ongoing" ? (
        /* Dedicated Cross-Day Ongoing Projects Tab (cleanly relocated out of Timetable!) */
        <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-1 pr-0.5">
          {ongoingItems.length === 0 ? (
            <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">
              暂无长期跟进事项
            </div>
          ) : (
            ongoingItems.map((it) => {
              const ag = getAgentStyle(it.source.agent);
              const showAgent = isAiAgent(it.source.agent);
              const railColor =
                it.status === "overdue"
                  ? "var(--rail-overdue)"
                  : showAgent
                    ? "var(--rail-active)"
                    : "var(--rail-manual)";
              const active = selectedId === it.id;
              const dNum = it.start_at ? daysElapsed(it.start_at) : 1;
              const steps = it.playbook?.steps ?? [];
              const doneSteps = steps.filter((s) => s.done).length;
              return (
                <div
                  key={it.id}
                  onClick={() => onSelectItem(it.id)}
                  className={`relative rounded-xl px-2.5 py-2.5 border transition-colors cursor-pointer select-none ${
                    active
                      ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "border-transparent hover:bg-[var(--glass-surface-hover)]"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <Tooltip label="完结此长期项" side="right" delay={240}>
                      <button
                        type="button"
                        aria-label={`完结长期项 ${it.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCompleteItem(it.id);
                        }}
                        className="group/chk mt-[2px] w-4 h-4 rounded-full border border-[var(--rim-bright)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                      >
                        <Check className="w-2.5 h-2.5 opacity-0 group-hover/chk:opacity-100 text-[var(--ok)] stroke-[2.5] transition-opacity" />
                      </button>
                    </Tooltip>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] font-medium leading-[1.42] text-[var(--text-primary)] line-clamp-2">
                        {it.title}
                      </div>
                      <div className="mt-1 flex items-center gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: railColor }}
                        />
                        <span className="tabular">进行第 {dNum} 天</span>
                        {steps.length > 0 && (
                          <span className="tabular">
                            {doneSteps}/{steps.length} 步
                          </span>
                        )}
                        {showAgent && <span className="font-mono">{ag.short}</span>}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        /* Clean Daily Routine Checklist Tab */
        <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-0.5 pr-0.5">
          {dailies.length === 0 ? (
            <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">
              暂无每日习惯项
            </div>
          ) : (
            dailies.map((d) => {
              const done = d.occurrence.status === "completed";
              const active = selectedId === d.item.id;
              return (
                <div
                  key={d.item.id}
                  onClick={() => onSelectItem(d.item.id)}
                  className={`flex items-center gap-2.5 px-2.5 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)]"
                      : "border-transparent hover:bg-[var(--glass-surface-hover)]"
                  }`}
                >
                  <Tooltip label={done ? "取消今日打卡" : "今日打卡"} side="right" delay={240}>
                    <button
                      type="button"
                      aria-label={done ? `取消打卡 ${d.item.title}` : `打卡 ${d.item.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleDaily(d.item.id, logicalToday, done);
                      }}
                      className={`group/chk w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                        done
                          ? "bg-[var(--ok)] border-[var(--ok)] text-[#0c0d10]"
                          : "border-[var(--rim-bright)] hover:border-[var(--ok)] hover:bg-[var(--ok-soft)]"
                      }`}
                    >
                      <Check
                        className={`w-2.5 h-2.5 stroke-[3] transition-opacity ${
                          done ? "opacity-100" : "opacity-0 group-hover/chk:opacity-100 text-[var(--ok)]"
                        }`}
                      />
                    </button>
                  </Tooltip>
                  <div className="flex-1 min-w-0">
                    <div
                      className={`text-[13px] font-medium truncate ${
                        done
                          ? "line-through text-[var(--text-muted)]"
                          : "text-[var(--text-primary)]"
                      }`}
                    >
                      {d.item.title}
                    </div>
                    <div className="mt-0.5 text-[11px] tabular text-[var(--text-muted)] flex items-center gap-2">
                      <span>{d.item.recurrence?.start_hhmm ?? "全天"}</span>
                      <span>连续 {d.current_streak} 天</span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </aside>
  );
});
