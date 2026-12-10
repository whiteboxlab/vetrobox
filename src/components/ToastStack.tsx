import { AlertCircle, CheckCircle2, Info, RotateCcw, X } from "lucide-react";

export interface ToastAction {
  label: string;
  primary?: boolean;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info";
  title?: string;
  message: string;
  onUndo?: () => void;
  actions?: ToastAction[];
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;
  return (
    <div
      className="fixed bottom-5 right-5 z-[1100] flex flex-col gap-2 max-w-[392px] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="lg-popover anim-fade-up pointer-events-auto flex flex-col gap-2 px-3.5 py-2.5 rounded-2xl text-[13px] text-[var(--text-primary)]"
        >
          <div className="flex items-start gap-2.5">
            {t.kind === "success" && (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[var(--ok)]" />
            )}
            {t.kind === "error" && (
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--danger)]" />
            )}
            {t.kind === "info" && (
              <Info className="w-4 h-4 mt-0.5 shrink-0 text-[var(--accent)]" />
            )}
            <div className="flex-1 min-w-0">
              {t.title && (
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug truncate">
                  {t.title}
                </div>
              )}
              <div
                className={`leading-relaxed ${
                  t.title ? "text-[12px] text-[var(--text-secondary)] mt-0.5" : ""
                }`}
              >
                {t.message}
              </div>
            </div>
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
              className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {t.actions && t.actions.length > 0 && (
            <div className="flex items-center justify-end gap-1.5 pl-6">
              {t.actions.map((act, idx) => (
                <button
                  key={`${t.id}-act-${idx}`}
                  type="button"
                  onClick={() => {
                    act.onClick();
                    onDismiss(t.id);
                  }}
                  className={`h-7 px-3 rounded-xl text-[11.5px] font-semibold cursor-pointer whitespace-nowrap transition-opacity ${
                    act.primary
                      ? "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                      : "bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
