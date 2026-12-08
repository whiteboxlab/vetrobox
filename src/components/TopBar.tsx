import type { ReactNode } from "react";
import { Eye, Minimize2, X } from "lucide-react";
import { PrismMark } from "./PrismOrb";
import { Tooltip } from "./Tooltip";
import { isTauri } from "../lib/api";

interface TopBarProps {
  onCollapseToPet: () => void;
  onEnterShowcase: () => void;
  leftExtra?: ReactNode;
}

/**
 * Ultra-airy minimal window chrome: generous top whitespace, wide unobstructed
 * drag sky over the 1080p/2K wallpaper, and clean right-aligned window controls.
 */
export function TopBar({ onCollapseToPet, onEnterShowcase, leftExtra }: TopBarProps) {
  const handleClose = async () => {
    if (isTauri()) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    }
  };

  return (
    <header className="tauri-drag shrink-0 px-5 pt-4 pb-2.5 flex items-center justify-between gap-3 z-30">
      <div className="tauri-no-drag flex items-center gap-2.5 shrink-0">
        <div
          data-glass-region="brand-pill"
          className="lg-bar rounded-full h-9 px-3.5 flex items-center gap-2 text-[var(--text-primary)]"
        >
          <PrismMark size={18} />
          <span className="text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap">
            VetroBox
          </span>
        </div>
        {leftExtra}
      </div>

      {/* Pure wallpaper showcase + window collapse to pet / close */}
      <div
        data-glass-region="win-pill"
        className="tauri-no-drag lg-bar rounded-full h-9 px-1.5 flex items-center gap-0.5 shrink-0"
      >
        <Tooltip label="隐藏面板，纯享动态壁纸（Esc 退出）" side="bottom">
          <button
            type="button"
            aria-label="纯享壁纸"
            onClick={onEnterShowcase}
            className="h-7 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap transition-colors"
          >
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span>纯享壁纸</span>
          </button>
        </Tooltip>
        <span className="w-px h-3.5 bg-[var(--hairline-strong)] mx-0.5" />
        <Tooltip label="收起为桌宠" side="bottom">
          <button
            type="button"
            aria-label="收起为桌宠"
            onClick={onCollapseToPet}
            className="h-7 w-7 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        {isTauri() && (
          <Tooltip label="关闭窗口" side="bottom">
            <button
              type="button"
              aria-label="关闭窗口"
              onClick={handleClose}
              className="h-7 w-7 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
