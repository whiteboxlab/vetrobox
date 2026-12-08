import { memo } from "react";
import { History, RotateCcw, Terminal } from "lucide-react";
import type { AuditEntry } from "../lib/types";
import { formatDateShort, getAgentStyle } from "../lib/agentMeta";

interface AuditViewProps {
  entries: AuditEntry[];
  onUndo: (txId?: string) => void;
  onSelectItem: (id: string) => void;
  embedded?: boolean;
}

export const AuditView = memo(function AuditView({
  entries,
  onUndo,
  onSelectItem,
  embedded = false,
}: AuditViewProps) {
  const latestActive = entries.find((e) => !e.undone);

  const inner = (
    <>
      <div className="relative z-10 flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          {!embedded ? (
            <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2">
              <History className="w-4.5 h-4.5 text-[var(--accent)]" />
              操作记录
            </h1>
          ) : (
            <h2 className="text-[14px] font-semibold tracking-tight m-0 text-[var(--text-primary)]">
              本地事件账本与单步撤回
            </h2>
          )}
          <p className="text-[12px] text-[var(--text-muted)] m-0 mt-1">
            记录桌面端与命令行产生的所有改动，支持单步撤回
          </p>
        </div>

        <button
          type="button"
          disabled={!latestActive}
          onClick={() => onUndo(undefined)}
          className="h-8.5 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--text-primary)] hover:brightness-110 disabled:opacity-40 cursor-pointer whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5" /> 撤回上一步
        </button>
      </div>

      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-2 pr-0.5">
        {entries.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">
            暂无操作记录
          </div>
        ) : (
          entries.map((e) => {
            const ag = getAgentStyle(e.actor);
            return (
              <div
                key={`${e.tx_id}-${e.seq}`}
                className={`rounded-2xl px-4 py-3 border flex items-center justify-between gap-3 flex-wrap transition-colors ${
                  e.undone
                    ? "bg-[var(--glass-surface-soft)]/50 border-[var(--hairline)] opacity-55"
                    : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:border-[var(--rim-mid)]"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ background: ag.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-md bg-[var(--glass-surface-hover)] text-[var(--text-secondary)]">
                        {ag.short}
                      </span>
                      {e.session_id && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)]">
                          <Terminal className="w-3 h-3" /> {e.session_id}
                        </span>
                      )}
                      <span className="tabular text-[11px] text-[var(--text-muted)]">
                        {formatDateShort(e.created_at)}
                      </span>
                      {e.undone && (
                        <span className="text-[11px] px-1.5 py-0.2 rounded bg-[var(--danger-soft)] text-[var(--danger)]">
                          已撤回
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (e.entity_type === "item" && e.entity_id) onSelectItem(e.entity_id);
                      }}
                      className={`mt-1 text-left text-[13px] font-medium block truncate cursor-pointer hover:text-[var(--accent)] ${
                        e.undone ? "line-through text-[var(--text-muted)]" : "text-[var(--text-primary)]"
                      }`}
                    >
                      {e.summary}
                    </button>
                  </div>
                </div>

                {!e.undone && (
                  <button
                    type="button"
                    onClick={() => onUndo(e.tx_id)}
                    className="h-7 px-3 rounded-lg text-[12px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" /> 撤回
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </>
  );

  if (embedded) {
    return <div className="relative z-10 flex-1 min-h-0 flex flex-col gap-3">{inner}</div>;
  }

  return (
    <section
      data-glass-region="audit"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 flex flex-col gap-4 overflow-hidden"
    >
      {inner}
    </section>
  );
});
