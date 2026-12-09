import { useEffect, useState } from "react";
import { Check, Minimize2, PanelBottomClose, Power, X } from "lucide-react";

export type CloseChoice = "pet" | "tray" | "quit";

interface CloseChoiceModalProps {
  open: boolean;
  onCancel: () => void;
  onChoose: (choice: CloseChoice, remember: boolean) => void;
}

export function CloseChoiceModal({ open, onCancel, onChoose }: CloseChoiceModalProps) {
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRemember(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[950] flex items-center justify-center p-4 bg-black/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-choice-title"
        className="lg-popover anim-fade-up w-full max-w-[420px] rounded-[24px] p-5 flex flex-col gap-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="close-choice-title"
              className="text-[16px] font-semibold text-[var(--text-primary)] m-0"
            >
              关闭主窗口
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] m-0 mt-1 leading-relaxed">
              最小化到托盘后保持静默、不发系统通知，下次打开主界面或桌宠即可查看全部待办与提醒。
            </p>
          </div>
          <button
            type="button"
            aria-label="取消关闭"
            onClick={onCancel}
            className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onChoose("pet", remember)}
            className="w-full rounded-2xl px-3.5 py-3 text-left bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-92 transition-opacity cursor-pointer flex items-center gap-3"
          >
            <span className="w-8 h-8 rounded-xl bg-black/10 flex items-center justify-center shrink-0">
              <Minimize2 className="w-4 h-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold leading-tight">收起为桌宠（推荐）</div>
              <div className="text-[11.5px] opacity-80 mt-0.5">
                留在桌面右下角，日程与 AI 确认通过玻璃气泡提醒
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onChoose("tray", remember)}
            className="w-full rounded-2xl px-3.5 py-3 text-left bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer flex items-center gap-3"
          >
            <span className="w-8 h-8 rounded-xl bg-[var(--glass-sub-bg)] border border-[var(--hairline)] flex items-center justify-center shrink-0 text-[var(--text-secondary)]">
              <PanelBottomClose className="w-4 h-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold leading-tight">最小化到托盘</div>
              <div className="text-[11.5px] text-[var(--text-muted)] mt-0.5">
                安静隐藏到系统托盘，零弹窗打扰，随时点击托盘图标恢复
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onChoose("quit", remember)}
            className="w-full rounded-2xl px-3.5 py-2.5 text-left bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer flex items-center gap-3"
          >
            <span className="w-8 h-8 rounded-xl bg-[var(--glass-sub-bg)] border border-[var(--hairline)] flex items-center justify-center shrink-0">
              <Power className="w-4 h-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium leading-tight">退出 VetroBox</div>
            </div>
          </button>
        </div>

        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          onClick={() => setRemember((v) => !v)}
          className="self-start inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer select-none"
        >
          <span
            className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors shrink-0 ${
              remember
                ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--text-on-accent)]"
                : "bg-[var(--glass-surface-soft)] border-[var(--hairline-strong)]"
            }`}
          >
            {remember && <Check className="w-3 h-3 stroke-[2.8]" />}
          </span>
          <span>记住本次选择</span>
        </button>
      </div>
    </div>
  );
}
