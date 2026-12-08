import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  CalendarDays,
  Check,
  CheckSquare,
  History,
  Moon,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Timer,
} from "lucide-react";
import type { ActiveTab, AppSettings, PetPack } from "../lib/types";
import { Tooltip } from "./Tooltip";

interface SideDockProps {
  activeTab: ActiveTab;
  onTabChange: (t: ActiveTab) => void;
  settings: AppSettings;
  onPatchSettings: (p: Partial<AppSettings>) => void;
  packs: PetPack[];
  activePack: PetPack;
  onOpenCreate: () => void;
  onToggleFocus: () => void;
  focusRunning: boolean;
  unsettledBadge: number;
}

const TABS: Array<{ id: ActiveTab; label: string; icon: typeof CalendarDays }> = [
  { id: "timetable", label: "日程", icon: CalendarDays },
  { id: "daily", label: "每日习惯", icon: CheckSquare },
  { id: "analytics", label: "统计", icon: BarChart3 },
  { id: "audit", label: "操作记录", icon: History },
  { id: "studio", label: "外观与设置", icon: Sparkles },
];

/**
 * Ergonomic eye-level left vertical dock (Arc / Linear / Notion Calendar style).
 * Keeps navigation, creation, quick search, focus, and appearance settings within
 * effortless horizontal reach — eliminating top-ceiling craning and cluttered icon strips.
 */
export function SideDock({
  activeTab,
  onTabChange,
  settings,
  onPatchSettings,
  packs,
  activePack,
  onOpenCreate,
  onToggleFocus,
  focusRunning,
  unsettledBadge,
}: SideDockProps) {
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; bottom: number } | null>(null);
  const appearBtnRef = useRef<HTMLButtonElement>(null);
  const appearPopRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!appearanceOpen) return;
    const sync = () => {
      const r = appearBtnRef.current?.getBoundingClientRect();
      if (!r) return;
      setPopPos({
        left: Math.round(r.right + 12),
        bottom: Math.max(16, Math.round(window.innerHeight - r.bottom)),
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [appearanceOpen]);

  useEffect(() => {
    if (!appearanceOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!appearBtnRef.current?.contains(t) && !appearPopRef.current?.contains(t)) {
        setAppearanceOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAppearanceOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [appearanceOpen]);

  const liveBgOn = settings.breath_mode !== "off";

  return (
    <nav
      aria-label="主导航与快捷操作"
      data-glass-region="dock"
      className="lg-panel lg-sheen w-[54px] shrink-0 rounded-[20px] py-2.5 flex flex-col items-center justify-between gap-2 select-none z-20"
    >
      {/* Top: Primary Navigation + Quick Actions at natural eye level */}
      <div className="relative z-10 flex flex-col items-center gap-1.5">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          const tipLabel =
            id === "daily" && unsettledBadge > 0
              ? `${label}（昨日 ${unsettledBadge} 项待确认）`
              : label;
          return (
            <Tooltip key={id} label={tipLabel} side="right">
              <button
                type="button"
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={() => onTabChange(id)}
                className={`relative w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <Icon className="w-[17px] h-[17px]" />
              </button>
            </Tooltip>
          );
        })}

        <span className="w-5 h-px bg-[var(--hairline-strong)] my-1" />

        <Tooltip label="新建任务" shortcut="N" side="right">
          <button
            type="button"
            aria-label="新建任务"
            onClick={onOpenCreate}
            className="w-9 h-9 rounded-xl inline-flex items-center justify-center bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 active:scale-[0.96] transition-[opacity,transform] cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
          </button>
        </Tooltip>

        <Tooltip label={focusRunning ? "结束并保存本次用时" : "开始计时"} side="right">
          <button
            type="button"
            aria-label={focusRunning ? "结束并保存本次用时" : "开始计时"}
            onClick={onToggleFocus}
            className={`relative w-9 h-9 rounded-xl inline-flex items-center justify-center transition-colors cursor-pointer ${
              focusRunning
                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <Timer className="w-4 h-4" />
            {focusRunning && (
              <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--ok)] open-pulse" />
            )}
          </button>
        </Tooltip>
      </div>

      {/* Bottom: Quiet 1-click theme toggle + consolidated Appearance popover */}
      <div className="relative z-10 flex flex-col items-center gap-1.5">
        <Tooltip
          label={settings.theme === "obsidian" ? "切换浅色模式" : "切换深色模式"}
          side="right"
        >
          <button
            type="button"
            aria-label="切换明暗主题"
            onClick={() =>
              onPatchSettings({
                theme: settings.theme === "obsidian" ? "daylight" : "obsidian",
              })
            }
            className="w-9 h-9 rounded-xl inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer"
          >
            {settings.theme === "obsidian" ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>
        </Tooltip>

        <Tooltip label="外观与壁纸" side="right" disabled={appearanceOpen}>
          <button
            ref={appearBtnRef}
            type="button"
            aria-label="外观设置"
            aria-expanded={appearanceOpen}
            onClick={() => setAppearanceOpen((v) => !v)}
            className={`w-9 h-9 rounded-xl inline-flex items-center justify-center transition-colors cursor-pointer ${
              appearanceOpen
                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {appearanceOpen &&
        popPos &&
        createPortal(
          <div
            ref={appearPopRef}
            data-popover="appearance"
            className="lg-popover anim-fade-up fixed w-[276px] rounded-2xl p-3.5 flex flex-col gap-3.5 z-[1500]"
            style={{ left: popPos.left, bottom: popPos.bottom }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                外观与壁纸
              </span>
              <button
                type="button"
                onClick={() => {
                  setAppearanceOpen(false);
                  onTabChange("studio");
                }}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                更多设置
              </button>
            </div>

            {/* Continuous optical blur & panel translucency sliders */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                  <span>模糊度</span>
                  <span className="tabular font-mono text-[var(--text-primary)]">
                    {Math.round(settings.glass_blur ?? 9) === 0
                      ? "0 px · 关闭"
                      : `${Math.round(settings.glass_blur ?? 9)} px`}
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="模糊度"
                  min={0}
                  max={24}
                  step={0.5}
                  value={settings.glass_blur ?? 9}
                  onChange={(e) => onPatchSettings({ glass_blur: Number(e.target.value) })}
                  className="w-full accent-[var(--accent)] h-6 cursor-pointer"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                  <span>面板通透度</span>
                  <span className="tabular font-mono text-[var(--text-primary)]">
                    {Math.round(settings.bg_opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="面板通透度"
                  min={0.18}
                  max={0.96}
                  step={0.02}
                  value={settings.bg_opacity}
                  onChange={(e) => onPatchSettings({ bg_opacity: Number(e.target.value) })}
                  className="w-full accent-[var(--accent)] h-6 cursor-pointer"
                />
              </div>
            </div>

            {/* Background pack quick picker */}
            {packs.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">壁纸主题</span>
                <div className="flex flex-col gap-1 max-h-[160px] overflow-y-auto glass-scroll">
                  {packs.map((p) => {
                    const selected = p.id === activePack.id && !settings.pure_mode;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          onPatchSettings({
                            active_pack_id: p.id,
                            active_bg_id: p.backgrounds[0]?.id ?? null,
                            pure_mode: false,
                          })
                        }
                        className={`h-8 px-2.5 rounded-xl flex items-center justify-between gap-2 text-[12px] cursor-pointer transition-colors ${
                          selected
                            ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)] font-medium"
                            : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span className="truncate">{p.name}</span>
                        {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Clean boolean toggles (zero parallax!) */}
            <div className="flex flex-col gap-1.5 pt-2 border-t border-[var(--hairline)]">
              <button
                type="button"
                onClick={() =>
                  onPatchSettings({ breath_mode: liveBgOn ? "off" : "gentle" })
                }
                className="flex items-center justify-between py-1 px-1 rounded-lg hover:bg-[var(--glass-surface-hover)] cursor-pointer text-left"
              >
                <span className="text-[12px] text-[var(--text-secondary)]">动态壁纸</span>
                <span
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors ${
                    liveBgOn ? "bg-[var(--ok)]" : "bg-[var(--hairline-strong)]"
                  }`}
                >
                  <span
                    className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                      liveBgOn ? "translate-x-3.5" : "translate-x-0"
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                onClick={() => onPatchSettings({ pure_mode: !settings.pure_mode })}
                className="flex items-center justify-between py-1 px-1 rounded-lg hover:bg-[var(--glass-surface-hover)] cursor-pointer text-left"
              >
                <span className="text-[12px] text-[var(--text-secondary)]">
                  隐藏背景
                </span>
                <span
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors ${
                    settings.pure_mode ? "bg-[var(--ok)]" : "bg-[var(--hairline-strong)]"
                  }`}
                >
                  <span
                    className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                      settings.pure_mode ? "translate-x-3.5" : "translate-x-0"
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </nav>
  );
}
