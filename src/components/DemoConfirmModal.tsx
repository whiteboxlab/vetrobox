import { useEffect } from "react";
import { ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import type { DemoPreviewSummary } from "../lib/types";

export interface DemoConfirmModalProps {
  mode: "seed" | "clear" | null;
  preview: DemoPreviewSummary | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Liquid-glass confirmation modal for Demo Data isolation (Task E):
 * - mode="seed": explains internal `is_demo` isolation when real user data already exists.
 * - mode="clear": two-column breakdown of exact demo items to remove vs real items preserved 100%.
 */
export function DemoConfirmModal({
  mode,
  preview,
  busy = false,
  onCancel,
  onConfirm,
}: DemoConfirmModalProps) {
  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, busy, onCancel]);

  if (!mode || !preview) return null;

  const isClear = mode === "clear";
  const totalDemo =
    preview.demo_items +
    preview.demo_dailies +
    preview.demo_ideas +
    preview.demo_focus_sessions;

  return (
    <div
      className="fixed inset-0 z-[940] flex items-center justify-center p-4 bg-black/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isClear ? "确认清空示例数据" : "确认载入示例数据"}
        className="lg-popover anim-fade-up w-full max-w-[540px] rounded-[24px] p-5 flex flex-col gap-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 border ${
                isClear
                  ? "bg-[var(--danger-soft)] border-[var(--danger)]/35 text-[var(--danger)]"
                  : "bg-[var(--accent-soft)] border-[var(--hairline-strong)] text-[var(--text-primary)]"
              }`}
            >
              {isClear ? <Trash2 className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
            </span>
            <div className="min-w-0">
              <h2 className="m-0 text-[16px] font-semibold text-[var(--text-primary)]">
                {isClear ? "核对即将清空的示例数据" : "载入示例数据（与真实数据严格隔离）"}
              </h2>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--text-muted)]">
                {isClear
                  ? "只删除带内部示例标记的记录，绝不碰你的真实任务和灵感"
                  : "示例数据带独立内部标记，与现有真实数据严格隔离，随时可只清示例不动真实数据"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="关闭确认框"
            onClick={onCancel}
            className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0 disabled:opacity-45"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isClear ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Left column: Will be deleted */}
            <div className="rounded-2xl p-3.5 bg-[var(--danger-soft)]/70 border border-[var(--danger)]/30 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--danger)]">
                  将被清空
                </span>
                <span className="text-[11px] font-mono tabular text-[var(--danger)]">
                  共 {totalDemo} 项
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[12px] text-[var(--text-primary)] tabular">
                <div>示例任务：{preview.demo_items} 条</div>
                <div>示例每日：{preview.demo_dailies} 条</div>
                <div>示例灵感：{preview.demo_ideas} 条</div>
                <div>示例计时：{preview.demo_focus_sessions} 条</div>
              </div>
              {preview.sample_demo_titles.length > 0 && (
                <div className="pt-1.5 border-t border-[var(--danger)]/20 flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-muted)]">样例标题</span>
                  {preview.sample_demo_titles.slice(0, 4).map((title) => (
                    <div
                      key={title}
                      className="text-[11.5px] text-[var(--text-secondary)] truncate"
                    >
                      · {title}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right column: Completely preserved */}
            <div className="rounded-2xl p-3.5 bg-[var(--ok-soft)]/70 border border-[var(--ok)]/30 flex flex-col justify-between gap-2">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--ok)] inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" /> 完整保留
                  </span>
                  <span className="text-[11px] font-mono tabular text-[var(--ok)]">
                    0 条受影响
                  </span>
                </div>
                <div className="flex flex-col gap-1 text-[12px] text-[var(--text-primary)] tabular">
                  <div>真实任务：{preview.real_items} 条</div>
                  <div>真实灵感：{preview.real_ideas} 条</div>
                </div>
              </div>
              <p className="m-0 pt-1.5 border-t border-[var(--ok)]/20 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                即使你自己创建的真实任务带了 #demo 标签，也绝对不会被删除。
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl p-3.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="w-4 h-4 text-[var(--ok)] shrink-0" />
              <span>当前已有真实数据将被完整保留</span>
            </div>
            <div className="flex items-center gap-4 text-[12px] text-[var(--text-secondary)] tabular">
              <span>真实任务：{preview.real_items} 条</span>
              <span>真实灵感：{preview.real_ideas} 条</span>
            </div>
            <p className="m-0 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
              载入后示例卡片会显示轻量的「示例」标记，方便和你的真实安排区分；之后在设置里随时点「清空示例数据」就能一键清净。
            </p>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-9 px-4 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`h-9 px-4 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 ${
              isClear
                ? "bg-[#c8231a] text-white hover:bg-[#b01d15]"
                : "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
            }`}
          >
            {isClear ? "确认清空示例" : "继续载入示例"}
          </button>
        </div>
      </div>
    </div>
  );
}
