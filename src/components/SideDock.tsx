import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  BarChart3,
  Blocks,
  CalendarDays,
  Check,
  Code2,
  Database,
  Feather,
  Globe,
  Layers,
  LayoutGrid,
  ListChecks,
  Moon,
  Plus,
  Radio,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";
import type {
  ActiveTab,
  AppSettings,
  ModuleRecord,
  PetPack,
  PulseWidget,
  SignalRecord,
} from "../lib/types";
import { Tooltip } from "./Tooltip";

interface SideDockProps {
  activeTab: ActiveTab;
  activeModuleId: string | null;
  onTabChange: (t: ActiveTab) => void;
  onSelectModule: (moduleId: string) => void;
  onOpenModuleDrawer: () => void;
  modules: ModuleRecord[];
  pulseWidgets: PulseWidget[];
  signals: SignalRecord[];
  settings: AppSettings;
  onPatchSettings: (p: Partial<AppSettings>) => void;
  packs: PetPack[];
  activePack: PetPack;
  onOpenCreate: () => void;
  unsettledBadge: number;
}

const CORE_TABS: Array<{
  id: ActiveTab;
  label: string;
  shortcut: string;
  icon: typeof CalendarDays;
}> = [
  { id: "timetable", label: "今天", shortcut: "Ctrl+1", icon: CalendarDays },
  { id: "plan", label: "计划", shortcut: "Ctrl+2", icon: ListChecks },
  { id: "analytics", label: "统计", shortcut: "Ctrl+3", icon: BarChart3 },
];

function renderModuleIcon(icon?: string | null, shortLabel?: string | null) {
  const cls = "w-[16px] h-[16px]";
  switch ((icon || "").toLowerCase()) {
    case "feather":
      return <Feather className={cls} />;
    case "activity":
      return <Activity className={cls} />;
    case "globe":
      return <Globe className={cls} />;
    case "terminal":
      return <Terminal className={cls} />;
    case "radio":
      return <Radio className={cls} />;
    case "code":
      return <Code2 className={cls} />;
    case "database":
      return <Database className={cls} />;
    case "sparkles":
      return <Sparkles className={cls} />;
    case "layers":
      return <Layers className={cls} />;
    default:
      return (
        <span className="text-[11.5px] font-bold tracking-tight">
          {(shortLabel || "M").slice(0, 2)}
        </span>
      );
  }
}

export function SideDock({
  activeTab,
  activeModuleId,
  onTabChange,
  onSelectModule,
  onOpenModuleDrawer,
  modules,
  pulseWidgets,
  signals,
  settings,
  onPatchSettings,
  packs,
  activePack,
  onOpenCreate,
  unsettledBadge,
}: SideDockProps) {
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [allModulesOpen, setAllModulesOpen] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; bottom: number } | null>(null);
  const [modPopPos, setModPopPos] = useState<{ left: number; top: number } | null>(null);
  const appearBtnRef = useRef<HTMLButtonElement>(null);
  const appearPopRef = useRef<HTMLDivElement>(null);
  const allModBtnRef = useRef<HTMLButtonElement>(null);
  const allModPopRef = useRef<HTMLDivElement>(null);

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

  useLayoutEffect(() => {
    if (!allModulesOpen) return;
    const sync = () => {
      const r = allModBtnRef.current?.getBoundingClientRect();
      if (!r) return;
      setModPopPos({
        left: Math.round(r.right + 12),
        top: Math.max(56, Math.min(window.innerHeight - 280, Math.round(r.top - 40))),
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [allModulesOpen]);

  useEffect(() => {
    if (!appearanceOpen && !allModulesOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        appearanceOpen &&
        !appearBtnRef.current?.contains(t) &&
        !appearPopRef.current?.contains(t)
      ) {
        setAppearanceOpen(false);
      }
      if (
        allModulesOpen &&
        !allModBtnRef.current?.contains(t) &&
        !allModPopRef.current?.contains(t)
      ) {
        setAllModulesOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAppearanceOpen(false);
        setAllModulesOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [appearanceOpen, allModulesOpen]);

  const liveBgOn = settings.breath_mode !== "off";

  // Enabled sub-workbenches shown in Zone 2
  const navModules = modules
    .filter((m) => m.enabled && m.manifest.nav?.enabled !== false)
    .sort((a, b) => a.nav_order - b.nav_order);

  const pinnedModules = navModules.length > 5 ? navModules.slice(0, 5) : navModules;
  const hasOverflowModules = navModules.length > 5;

  // Determine 2px quiet status dot ONLY when warn/critical signal or pulse status exists
  const getModuleAlertTone = (modId: string): "critical" | "warn" | null => {
    const activeSigs = signals.filter(
      (s) => s.module_id === modId && (s.status === "unread" || s.status === "acked"),
    );
    if (activeSigs.some((s) => s.severity === "critical")) return "critical";
    const w = pulseWidgets.find((x) => x.module_id === modId);
    if (w?.status === "critical") return "critical";
    if (activeSigs.some((s) => s.severity === "warn") || w?.status === "warn") return "warn";
    return null;
  };

  return (
    <nav
      aria-label="主导航与子工作台"
      data-glass-region="dock"
      className="lg-panel lg-sheen w-[56px] shrink-0 rounded-[20px] py-2.5 flex flex-col items-center justify-between gap-2 select-none z-20"
    >
      {/* ZONE 1: Host Core (locked at 3 items) + Fixed Create Action */}
      <div className="relative z-10 flex flex-col items-center gap-1.5 shrink-0">
        {CORE_TABS.map(({ id, label, shortcut, icon: Icon }) => {
          const active = !activeModuleId && activeTab === id;
          const tipLabel =
            id === "plan" && unsettledBadge > 0
              ? `${label}（昨晚 ${unsettledBadge} 项未打卡）`
              : label;
          return (
            <Tooltip key={id} label={tipLabel} shortcut={shortcut} side="right">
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
                {id === "plan" && unsettledBadge > 0 && !active && (
                  <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--warn)]" />
                )}
              </button>
            </Tooltip>
          );
        })}

        <span className="w-5 h-px bg-[var(--hairline-strong)] my-0.5" />

        <Tooltip label="新建事项" shortcut="N" side="right">
          <button
            type="button"
            aria-label="新建事项"
            onClick={onOpenCreate}
            className="w-9 h-9 rounded-xl inline-flex items-center justify-center bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 active:scale-[0.96] transition-[opacity,transform] cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
          </button>
        </Tooltip>

        <span className="w-5 h-px bg-[var(--hairline-strong)] my-0.5" />
      </div>

      {/* ZONE 2: Sub-Workbenches Rail (0 -> 1-5 -> 6+ scalable, scrollable middle slot) */}
      <div className="relative z-10 flex-1 min-h-0 w-full flex flex-col items-center gap-1.5 overflow-y-auto glass-scroll py-0.5">
        {pinnedModules.map((m, idx) => {
          const active = activeModuleId === m.id;
          const alertTone = getModuleAlertTone(m.id);
          const label = m.manifest.nav?.label || m.manifest.name;
          return (
            <Tooltip
              key={m.id}
              label={label}
              shortcut={idx < 5 ? `Ctrl+${idx + 4}` : undefined}
              side="right"
            >
              <button
                type="button"
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectModule(m.id)}
                className={`relative w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  active
                    ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                    : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                {renderModuleIcon(m.manifest.icon, m.manifest.short_label || label)}
                {alertTone && (
                  <span
                    className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full"
                    style={{
                      background: alertTone === "critical" ? "var(--danger)" : "var(--warn)",
                    }}
                  />
                )}
              </button>
            </Tooltip>
          );
        })}

        {hasOverflowModules && (
          <Tooltip label={`全部工作台 (${navModules.length})`} side="right" disabled={allModulesOpen}>
            <button
              ref={allModBtnRef}
              type="button"
              aria-label="全部工作台"
              onClick={() => setAllModulesOpen((v) => !v)}
              className={`w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                allModulesOpen
                  ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
          </Tooltip>
        )}

        {/* Full-stage Extensions Hub button (Sub-workbenches + 2026 AI Assistants) */}
        <Tooltip label="扩展与 AI 助手" side="right">
          <button
            type="button"
            aria-label="扩展与 AI 助手"
            aria-current={!activeModuleId && activeTab === "extensions" ? "page" : undefined}
            onClick={onOpenModuleDrawer}
            className={`w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              !activeModuleId && activeTab === "extensions"
                ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                : "border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <Blocks className="w-[16px] h-[16px]" />
          </button>
        </Tooltip>
      </div>

      {/* ZONE 3: Bottom Host Chrome (Theme, Appearance Sliders, Settings) */}
      <div className="relative z-10 flex flex-col items-center gap-1.5 shrink-0 pt-1 border-t border-[var(--hairline)]">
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

        <Tooltip label="设置" side="right">
          <button
            type="button"
            aria-label="设置"
            aria-current={!activeModuleId && activeTab === "studio" ? "page" : undefined}
            onClick={() => onTabChange("studio")}
            className={`w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer ${
              !activeModuleId && activeTab === "studio"
                ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {/* All Sub-Workbenches Overflow Popover (6+ modules) */}
      {allModulesOpen &&
        modPopPos &&
        createPortal(
          <div
            ref={allModPopRef}
            className="lg-popover anim-fade-up fixed w-[240px] rounded-2xl p-2.5 flex flex-col gap-1.5 z-[1500]"
            style={{ left: modPopPos.left, top: modPopPos.top }}
          >
            <div className="px-2 py-1 flex items-center justify-between border-b border-[var(--hairline)]">
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                全部子工作台
              </span>
              <button
                type="button"
                onClick={() => {
                  setAllModulesOpen(false);
                  onOpenModuleDrawer();
                }}
                className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                管理
              </button>
            </div>
            <div className="flex flex-col gap-1 max-h-[260px] overflow-y-auto glass-scroll">
              {navModules.map((m) => {
                const active = activeModuleId === m.id;
                const tone = getModuleAlertTone(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setAllModulesOpen(false);
                      onSelectModule(m.id);
                    }}
                    className={`h-8.5 px-2.5 rounded-xl flex items-center justify-between gap-2 text-[12px] cursor-pointer transition-colors ${
                      active
                        ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)] font-semibold"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0 truncate">
                      {renderModuleIcon(m.manifest.icon, m.manifest.short_label || m.manifest.name)}
                      <span className="truncate">{m.manifest.nav?.label || m.manifest.name}</span>
                    </span>
                    {tone && (
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ background: tone === "critical" ? "var(--danger)" : "var(--warn)" }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}

      {/* Appearance & Wallpaper Quick Popover */}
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
                <span className="text-[12px] text-[var(--text-secondary)]">隐藏背景</span>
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
