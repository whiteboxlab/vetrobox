import { AlertCircle, CheckCircle2, Info, RotateCcw, X } from "lucide-react";

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info";
  message: string;
  onUndo?: () => void;
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;
  return (
    <div
      className="fixed bottom-5 right-5 z-[1100] flex flex-col gap-2 max-w-[380px] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="lg-popover anim-fade-up pointer-events-auto flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-[13px] text-[var(--text-primary)]"
        >
          {t.kind === "success" && (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--ok)]" />
          )}
          {t.kind === "error" && (
            <AlertCircle className="w-4 h-4 shrink-0 text-[var(--danger)]" />
          )}
          {t.kind === "info" && (
            <Info className="w-4 h-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="flex-1 min-w-0 leading-snug">{t.message}</span>
          {t.onUndo && (
            <button
              type="button"
              onClick={() => {
                t.onUndo?.();
                onDismiss(t.id);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" />
              撤回
            </button>
          )}
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => onDismiss(t.id)}
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
