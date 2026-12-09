import { memo, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Clock, Flame, History, Sparkles, Target, TrendingDown } from "lucide-react";
import type { AnalyticsReport, AuditEntry } from "../lib/types";
import { getAgentStyle } from "../lib/agentMeta";
import { COPY_BUTTON_META, buildAnalyticsSummaryPrompt } from "../lib/aiPrompts";
import { AuditView } from "./AuditView";
import { AgentIcon } from "./AgentIcon";
import { Tooltip } from "./Tooltip";
import { CopyPromptButton } from "./CopyPromptButton";

interface AnalyticsViewProps {
  report: AnalyticsReport;
  auditEntries: AuditEntry[];
  rangeDays: number;
  onChangeRange: (days: number) => void;
  onCopyReviewPrompt?: () => void;
  onNotify?: (msg: string) => void;
  onError?: (msg: string) => void;
  onUndo: (txId?: string) => void;
  onSelectItem: (id: string) => void;
}

export const AnalyticsView = memo(function AnalyticsView({
  report,
  auditEntries,
  rangeDays,
  onChangeRange,
  onNotify,
  onError,
  onUndo,
  onSelectItem,
}: AnalyticsViewProps) {
  const [subTab, setSubTab] = useState<"overview" | "audit">("overview");
  const heatmapBoxRef = useRef<HTMLDivElement>(null);
  const [heatmapWidth, setHeatmapWidth] = useState(0);

  // Track heatmap container width via ResizeObserver so cells & visible weeks fill the card cleanly
  useEffect(() => {
    const el = heatmapBoxRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 0) setHeatmapWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [subTab]);

  const heatmapLayout = useMemo(() => {
    const isoWeekday = (dateStr?: string): number => {
      if (!dateStr) return 0;
      const [y, m, d] = dateStr.split("-").map(Number);
      if (!y || !m || !d) return 0;
      return (new Date(y, m - 1, d).getDay() + 6) % 7; // 0=Mon..6=Sun
    };

    const all = report.heatmap;
    const width = heatmapWidth > 0 ? heatmapWidth : 480;
    const gap = width < 360 ? 4 : width < 520 ? 5 : 6;
    const minCell = 14;
    const maxCell = 28;

    const fullLeading = all.length > 0 ? isoWeekday(all[0].date) : 0;
    const totalCols = Math.max(1, Math.ceil((fullLeading + all.length) / 7));
    const maxFitCols = Math.max(1, Math.floor((width + gap) / (minCell + gap)));

    let visible = all;
    if (all.length > 0 && totalCols > maxFitCols) {
      const lastDow = isoWeekday(all[all.length - 1].date);
      const keepDays = Math.min(all.length, (maxFitCols - 1) * 7 + (lastDow + 1));
      visible = all.slice(all.length - keepDays);
    }

    const leadingEmptyDays = visible.length > 0 ? isoWeekday(visible[0].date) : 0;
    const colCount = Math.max(1, Math.ceil((leadingEmptyDays + visible.length) / 7));
    const rawCellW = (width - Math.max(0, colCount - 1) * gap) / colCount;
    const cellHeight = Math.round(Math.min(maxCell, Math.max(minCell, rawCellW)));

    return {
      visible,
      leadingEmptyDays,
      colCount,
      gap,
      cellHeight,
      startLabel: visible[0]?.date?.slice(5) ?? "",
      endLabel: visible[visible.length - 1]?.date?.slice(5) ?? "",
    };
  }, [report.heatmap, heatmapWidth]);

  const completionPct =
    report.total_items > 0
      ? Math.round((report.completed_items / report.total_items) * 100)
      : 0;
  const maxWd = Math.max(1, ...report.by_weekday.map((b) => b.count));
  const maxHr = Math.max(1, ...report.by_hour.map((b) => b.minutes));
  const totalAgentItems = Math.max(
    1,
    report.by_agent.reduce((s, b) => s + b.count, 0),
  );

  // Build SVG donut arcs for AI sources
  const R = 48;
  const C = 2 * Math.PI * R;
  let offsetAcc = 0;
  const agentArcs = report.by_agent.map((b) => {
    const frac = b.count / totalAgentItems;
    const len = frac * C;
    const arc = {
      key: b.key,
      label: getAgentStyle(b.key).short,
      color: getAgentStyle(b.key).color,
      count: b.count,
      minutes: b.minutes,
      len,
      offset: -offsetAcc,
    };
    offsetAcc += len;
    return arc;
  });

  // Hourly rhythm SVG polyline
  const hrPts = report.by_hour
    .map((b, i) => {
      const x = (i / 23) * 460;
      const y = 96 - (b.minutes / maxHr) * 82;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const hrArea = `0,96 ${hrPts} 460,96`;

  const procEarly = report.avg_procrastination_min <= 0;

  const visibleTags = report.by_tag.filter((t) => t.key.toLowerCase() !== "demo");
  const tagRows = (visibleTags.length > 0 ? visibleTags : report.by_tag)
    .slice()
    .sort((a, b) => b.minutes - a.minutes || b.count - a.count)
    .slice(0, 5);

  return (
    <section
      data-glass-region="analytics"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 overflow-y-auto glass-scroll flex flex-col gap-3.5"
    >
      {/* Header bar (zero nested blur inside outer .lg-panel) */}
      <div className="relative z-10 pb-3 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2">
            <BarChart3 className="w-4.5 h-4.5 text-[var(--accent)]" />
            统计
          </h1>
          <p className="text-[12px] text-[var(--text-muted)] m-0 mt-0.5">
            近 {rangeDays} 天的任务完成情况与用时概览
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <button
              type="button"
              onClick={() => setSubTab("overview")}
              className={`h-7 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                subTab === "overview"
                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" /> 数据概览
            </button>
            <button
              type="button"
              onClick={() => setSubTab("audit")}
              className={`h-7 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                subTab === "audit"
                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <History className="w-3.5 h-3.5" /> 操作记录
            </button>
          </div>

          {subTab === "overview" && (
            <>
              <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                {[7, 30, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => onChangeRange(d)}
                    className={`tabular h-7 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-colors ${
                      rangeDays === d
                        ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    近 {d} 天
                  </button>
                ))}
              </div>
              <CopyPromptButton
                text={buildAnalyticsSummaryPrompt(report, rangeDays)}
                label={COPY_BUTTON_META.analyticsSummary.label}
                summary={COPY_BUTTON_META.analyticsSummary.description}
                variant="subtle"
                className="!rounded-full !bg-[var(--accent-soft)] !border-[var(--accent)]/40 !text-[var(--text-primary)] !font-semibold hover:brightness-110"
                side="bottom"
                onCopied={() => onNotify?.(COPY_BUTTON_META.analyticsSummary.toast)}
                onError={(m) => onError?.(m)}
              />
            </>
          )}
        </div>
      </div>

      {subTab === "audit" ? (
        <AuditView
          embedded
          entries={auditEntries}
          onUndo={onUndo}
          onSelectItem={onSelectItem}
        />
      ) : (
        <>

      {/* KPI Row */}
      <div className="relative z-10 grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        {[
          {
            icon: Target,
            label: "任务完成率",
            value: `${completionPct}%`,
            sub: `${report.completed_items} / ${report.total_items} 项 · 长期 ${report.ongoing_items} 项`,
            accent: "var(--accent)",
          },
          {
            icon: Flame,
            label: "习惯打卡率",
            value: `${report.daily_completion_rate.toFixed(1)}%`,
            sub: `当前最长连续 ${report.best_active_streak} 天`,
            accent: "var(--ok)",
          },
          {
            icon: Clock,
            label: "累计用时",
            value: `${(report.total_focus_min / 60).toFixed(1)}h`,
            sub: `预计均值 ${report.avg_planned_min}m · 实际 ${report.avg_actual_min}m`,
            accent: "var(--accent-2)",
          },
          {
            icon: TrendingDown,
            label: "按时完成情况",
            value: `${report.avg_procrastination_min > 0 ? "+" : ""}${report.avg_procrastination_min}m`,
            sub: procEarly ? "平均早于截止时间完成" : "平均晚于截止时间完成",
            accent: procEarly ? "var(--ok)" : "var(--warn)",
          },
        ].map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="lg-card rounded-[18px] p-4">
              <div className="relative z-10 flex items-center justify-between text-[12px] text-[var(--text-muted)]">
                <span>{k.label}</span>
                <Icon className="w-4 h-4" style={{ color: k.accent }} />
              </div>
              <div
                className="relative z-10 tabular text-[28px] font-bold tracking-tight mt-1.5 leading-none"
                style={{ color: "var(--text-primary)" }}
              >
                {k.value}
              </div>
              <div className="relative z-10 tabular text-[11px] text-[var(--text-muted)] mt-2">
                {k.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* 90-Day Square Heatmap + Tag Time Budget */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-3.5 shrink-0">
        <div className="lg:col-span-6 lg-card rounded-[18px] p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[13px] font-semibold whitespace-nowrap">
                近 {heatmapLayout.visible.length} 天活跃度
              </span>
              {heatmapLayout.startLabel && heatmapLayout.endLabel && (
                <span className="tabular font-mono text-[11px] text-[var(--text-muted)] truncate">
                  {heatmapLayout.startLabel} – {heatmapLayout.endLabel}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] shrink-0">
              <span>少</span>
              {[0, 0.28, 0.52, 0.76, 1].map((op, i) => (
                <span
                  key={i}
                  className="w-3 h-3 rounded-[3px] border border-[var(--hairline)]"
                  style={{
                    background:
                      op === 0
                        ? "var(--glass-surface-soft)"
                        : `color-mix(in srgb, var(--accent) ${Math.round(op * 100)}%, transparent)`,
                  }}
                />
              ))}
              <span>多</span>
            </div>
          </div>
          <div className="relative z-10 flex items-start gap-2 w-full min-w-0">
            <div
              className="grid text-[11px] text-[var(--text-muted)] pr-0.5 shrink-0"
              style={{
                gridTemplateRows: `repeat(7, ${heatmapLayout.cellHeight}px)`,
                gap: `${heatmapLayout.gap}px`,
              }}
            >
              {["一", "", "三", "", "五", "", "日"].map((l, i) => (
                <span key={i} className="h-full flex items-center leading-none">
                  {l}
                </span>
              ))}
            </div>
            <div ref={heatmapBoxRef} className="flex-1 min-w-0">
              <div
                style={{
                  display: "grid",
                  gridAutoFlow: "column",
                  gridTemplateRows: `repeat(7, ${heatmapLayout.cellHeight}px)`,
                  gridTemplateColumns: `repeat(${heatmapLayout.colCount}, minmax(0, 1fr))`,
                  gap: `${heatmapLayout.gap}px`,
                  width: "100%",
                }}
              >
                {Array.from({ length: heatmapLayout.leadingEmptyDays }).map((_, i) => (
                  <div key={`pad-${i}`} className="w-full h-full" aria-hidden="true" />
                ))}
                {heatmapLayout.visible.map((h) => {
                  const level =
                    h.completed === 0
                      ? 0
                      : h.completed <= 1
                        ? 1
                        : h.completed <= 3
                          ? 2
                          : h.completed <= 5
                            ? 3
                            : 4;
                  const bg =
                    level === 0
                      ? "var(--glass-surface-soft)"
                      : level === 1
                        ? "color-mix(in srgb, var(--accent) 26%, transparent)"
                        : level === 2
                          ? "color-mix(in srgb, var(--accent) 50%, transparent)"
                          : level === 3
                            ? "color-mix(in srgb, var(--accent) 75%, transparent)"
                            : "var(--accent)";
                  return (
                    <div
                      key={h.date}
                      className="w-full h-full min-w-0 min-h-0 flex [&>span]:w-full [&>span]:h-full"
                    >
                      <Tooltip
                        side="top"
                        label={`${h.date} · 完成 ${h.completed} 项 · 用时 ${h.focus_min}m${h.missed ? ` · 未完成 ${h.missed}` : ""}${h.skipped ? ` · 跳过 ${h.skipped}` : ""}`}
                      >
                        <div
                          className="w-full h-full rounded-[5px] border border-[var(--hairline)] transition-transform hover:scale-105"
                          style={{ background: bg }}
                        />
                      </Tooltip>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 lg-card rounded-[18px] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold">标签用时</span>
            <span className="text-[11px] text-[var(--text-muted)]">累计统计</span>
          </div>
          <div className="flex-1 flex flex-col justify-center gap-3">
            {tagRows.length === 0 ? (
              <div className="text-[12px] text-[var(--text-muted)]">给任务加上 #标签 后自动汇总</div>
            ) : (
              (() => {
                const maxMin = Math.max(1, ...tagRows.map((t) => t.minutes));
                return tagRows.map((t) => {
                  const pct = Math.max(8, Math.round((t.minutes / maxMin) * 100));
                  return (
                    <div key={t.key} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium text-[var(--text-primary)]">#{t.key}</span>
                        <span className="tabular text-[var(--text-secondary)]">
                          {(t.minutes / 60).toFixed(1)}h · {t.completed}/{t.count} 项
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--glass-surface-soft)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--text-secondary)]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                });
              })()
            )}
          </div>
        </div>
      </div>

      {/* Bottom Charts Grid */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-3 gap-3.5 pb-1">
        {/* AI Source Donut */}
        <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
          <div className="relative z-10 text-[13px] font-semibold flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            任务来源
          </div>
          <div className="relative z-10 flex items-center gap-4">
            <svg width="124" height="124" viewBox="0 0 124 124" className="shrink-0 -rotate-90">
              <circle
                cx="62"
                cy="62"
                r={R}
                fill="none"
                stroke="var(--hairline)"
                strokeWidth="12"
              />
              {agentArcs.map((a) => (
                <circle
                  key={a.key}
                  cx="62"
                  cy="62"
                  r={R}
                  fill="none"
                  stroke={a.color}
                  strokeWidth="12"
                  strokeLinecap="butt"
                  strokeDasharray={`${a.len} ${C}`}
                  strokeDashoffset={a.offset}
                />
              ))}
            </svg>
            <div className="flex-1 min-w-0 flex flex-col gap-1.5 text-[12px]">
              {agentArcs.map((a) => (
                <div key={a.key} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: a.color }} />
                    {a.key !== "manual" && <AgentIcon raw={a.key} size={13} />}
                    <span className="truncate text-[var(--text-secondary)]">{a.label}</span>
                  </span>
                  <span className="tabular font-semibold text-[var(--text-primary)] shrink-0">
                    {a.count} 条
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Weekday Distribution */}
        <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
          <div className="text-[13px] font-semibold">每周分布</div>
          <div className="flex-1 flex items-end justify-between gap-2 h-[126px] pt-3">
            {report.by_weekday.map((b) => {
              const hTotal = Math.max(8, (b.count / maxWd) * 92);
              const hDone = Math.max(0, (b.completed / maxWd) * 92);
              return (
                <div key={b.key} className="flex-1 flex flex-col items-center gap-1.5">
                  <span className="tabular text-[11px] text-[var(--text-muted)]">
                    {b.completed}
                  </span>
                  <div
                    className="w-full max-w-[26px] rounded-t-lg bg-[var(--glass-surface-soft)] border border-[var(--hairline)] relative overflow-hidden"
                    style={{ height: hTotal }}
                  >
                    <div
                      className="absolute inset-x-0 bottom-0 rounded-t-md bg-[var(--text-primary)]/80"
                      style={{ height: hDone }}
                    />
                  </div>
                  <span className="text-[11px] text-[var(--text-secondary)]">{b.key.slice(1)}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Hourly Peak Rhythm + Skip Reasons */}
        <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
          <div className="relative z-10 text-[13px] font-semibold">时段分布</div>
          <svg viewBox="0 0 460 104" className="relative z-10 w-full h-[86px] overflow-visible">
            <defs>
              <linearGradient id="vbHrGrad" x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.48" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <polygon points={hrArea} fill="url(#vbHrGrad)" />
            <polyline
              points={hrPts}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>
          {report.skip_reasons.length > 0 && (
            <div className="relative z-10 flex items-center gap-1.5 flex-wrap pt-1 border-t border-[var(--hairline)]">
              <span className="text-[11px] text-[var(--text-muted)]">跳过原因：</span>
              {report.skip_reasons.map((r) => (
                <span
                  key={r.key}
                  className="tabular text-[11px] px-2 py-0.5 rounded-full bg-[var(--glass-surface-soft)] text-[var(--text-secondary)]"
                >
                  {r.key} ×{r.count}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
        </>
      )}
    </section>
  );
});
