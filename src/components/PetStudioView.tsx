import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Bot,
  Calendar,
  Check,
  ChevronRight,
  Database,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  Palette,
  Power,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  AiIntegrationStatus,
  AppSettings,
  PetMood,
  PetPack,
  RegistryManifest,
} from "../lib/types";
import { CustomSelect } from "./CustomSelect";
import { PrismCompanionOrb } from "./PrismOrb";
import { PetMedia } from "./PetMedia";
import { PetSpeechBubble, type PetBubbleState } from "./PetSpeechBubble";
import { AiIntegrationSubView } from "./AiIntegrationSubView";
import { ReminderCenterView } from "./ReminderCenterView";
import { Tooltip } from "./Tooltip";
import { CopyPromptButton } from "./CopyPromptButton";
import { buildCreateCustomPackPrompt, COPY_BUTTON_META } from "../lib/aiPrompts";
import { getCharacterVoice } from "../lib/petDialogue";
import { groupAiClients } from "../lib/aiClientSort";
import { reminderApi, type PhraseEntry } from "../lib/reminderApi";
import { getPackStateOptions, resolvePackMediaForMood } from "../lib/reminderLogic";
import { api } from "../lib/api";

export type SettingsSubPage = "home" | "appearance" | "ai" | "reminders";

interface PetStudioViewProps {
  active: boolean;
  subPage: SettingsSubPage;
  onSubPageChange: (next: SettingsSubPage) => void;
  packs: PetPack[];
  activePack: PetPack;
  settings: AppSettings;
  packsDir: string;
  aiStatus: AiIntegrationStatus | null;
  aiInstalling: boolean;
  hasDemoItems: boolean;
  demoBusy?: boolean;
  onPatchSettings: (p: Partial<AppSettings>) => void;
  onReloadPacks: () => Promise<void>;
  onInstallAiTargets: (targets: string[]) => Promise<void>;
  onUninstallAiClient: (targetId: string) => Promise<void>;
  onSyncAiSkills: () => Promise<void>;
  onCleanupLegacyDuplicates?: () => Promise<void>;
  onAddCustomAiDir: (dirPath: string) => Promise<void>;
  onRemoveCustomAiDir: (dirPath: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  onTestReminderCard: () => void;
  onCollapseToPet: () => void;
  onSeedDemo: () => void;
  onClearDemo: () => void;
}

const ROLLOVER_HOURS = Array.from({ length: 13 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, "0")}:00`,
}));

const DEFAULT_REGISTRY_HINT =
  "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json";

export const PetStudioView = memo(function PetStudioView({
  active,
  subPage,
  onSubPageChange,
  packs,
  activePack,
  settings,
  packsDir,
  aiStatus,
  aiInstalling,
  hasDemoItems,
  demoBusy,
  onPatchSettings,
  onReloadPacks,
  onInstallAiTargets,
  onUninstallAiClient,
  onSyncAiSkills,
  onCleanupLegacyDuplicates,
  onAddCustomAiDir,
  onRemoveCustomAiDir,
  onNotify,
  onError,
  onTestReminderCard,
  onCollapseToPet,
  onSeedDemo,
  onClearDemo,
}: PetStudioViewProps) {
  const [petMood, setPetMood] = useState<PetMood>("idle");
  const [bouncing, setBouncing] = useState(false);
  const [studioBubbleNote, setStudioBubbleNote] = useState<{
    kind: "chat" | "pout";
    message: string;
  } | null>(null);
  const [studioPhrases, setStudioPhrases] = useState<PhraseEntry[]>([]);
  const studioPokeTimesRef = useRef<number[]>([]);
  const studioPokeIdxRef = useRef(0);

  useEffect(() => {
    let alive = true;
    setPetMood("idle");
    setStudioBubbleNote(null);
    reminderApi
      .listPetPhrases(activePack.id, null)
      .then((res) => {
        if (alive) setStudioPhrases(res.phrases);
      })
      .catch(() => {
        if (alive) setStudioPhrases([]);
      });
    return () => {
      alive = false;
    };
  }, [activePack.id]);

  const activePackStateOptions = useMemo(() => getPackStateOptions(activePack), [activePack]);
  const createPackPrompt = useMemo(() => buildCreateCustomPackPrompt(packsDir), [packsDir]);

  // Open VetroPack Registry state (used in Appearance subpage)
  const [registryOpen, setRegistryOpen] = useState(false);
  const [registryUrl, setRegistryUrl] = useState(DEFAULT_REGISTRY_HINT);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registry, setRegistry] = useState<RegistryManifest | null>(null);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [installingPackId, setInstallingPackId] = useState<string | null>(null);

  const handleFetchRegistry = async (urlOverride?: string) => {
    setRegistryOpen(true);
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const manifest = await api.fetchPackRegistry(urlOverride ?? registryUrl);
      setRegistry(manifest);
    } catch (err) {
      setRegistryError(String(err));
    } finally {
      setRegistryLoading(false);
    }
  };

  const handleInstallRemotePack = async (
    packId: string,
    downloadUrl: string,
    sha256: string,
  ) => {
    setInstallingPackId(packId);
    try {
      await api.installPackFromUrl(packId, downloadUrl, sha256);
      await onReloadPacks();
      if (registry) {
        setRegistry({
          ...registry,
          packs: registry.packs.map((p) => (p.id === packId ? { ...p, installed: true } : p)),
        });
      }
      onNotify("形象包下载并安装完成，已立即可用");
    } catch (err) {
      onError(`安装形象包失败：${String(err)}`);
    } finally {
      setInstallingPackId(null);
    }
  };

  const handleRemovePack = async (packId: string, packName: string) => {
    setInstallingPackId(packId);
    try {
      await api.removeLocalPack(packId);
      await onReloadPacks();
      if (registry) {
        setRegistry({
          ...registry,
          packs: registry.packs.map((p) => (p.id === packId ? { ...p, installed: false } : p)),
        });
      }
      onNotify(`已卸载形象包「${packName}」`);
    } catch (err) {
      onError(String(err));
    } finally {
      setInstallingPackId(null);
    }
  };

  const exportIcs = async () => {
    try {
      const text = await api.exportIcs();
      const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `vetrobox-${new Date().toISOString().slice(0, 10)}.ics`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify("已导出标准 .ics 日历文件");
    } catch (err) {
      onError(`导出日历失败：${String(err)}`);
    }
  };

  const triggerBounce = () => {
    setBouncing(false);
    window.requestAnimationFrame(() => setBouncing(true));
    window.setTimeout(() => setBouncing(false), 480);
  };

  // ==================== SUBPAGE: AI INTEGRATION ====================
  if (subPage === "ai") {
    return (
      <AiIntegrationSubView
        aiStatus={aiStatus}
        aiInstalling={aiInstalling}
        onBack={() => onSubPageChange("home")}
        onInstallAiTargets={onInstallAiTargets}
        onUninstallAiClient={onUninstallAiClient}
        onSyncAiSkills={onSyncAiSkills}
        onCleanupLegacyDuplicates={onCleanupLegacyDuplicates}
        onAddCustomAiDir={onAddCustomAiDir}
        onRemoveCustomAiDir={onRemoveCustomAiDir}
        onNotify={onNotify}
        onError={onError}
      />
    );
  }

  // ==================== SUBPAGE: REMINDER CENTER ====================
  if (subPage === "reminders") {
    return (
      <ReminderCenterView
        packs={packs}
        activePack={activePack}
        onBack={() => onSubPageChange("home")}
        onCollapseToPet={onCollapseToPet}
        onNotify={onNotify}
        onError={onError}
      />
    );
  }

  // ==================== SUBPAGE: APPEARANCE & PET STUDIO ====================
  if (subPage === "appearance") {
    const { imageUrl: previewImg, videoUrl: previewVideo } = resolvePackMediaForMood(
      activePack,
      petMood,
    );

    const previewVoice = getCharacterVoice(activePack.id, studioPhrases);
    const handleStudioPoke = () => {
      triggerBounce();
      const now = Date.now();
      studioPokeTimesRef.current = [
        ...studioPokeTimesRef.current.filter((t) => now - t < 10_000),
        now,
      ];
      if (studioPokeTimesRef.current.length >= 3) {
        studioPokeTimesRef.current = [];
        setPetMood("pout");
        setStudioBubbleNote({ kind: "pout", message: previewVoice.pokedTooMuch });
        return;
      }
      const line = previewVoice.pokes[studioPokeIdxRef.current % previewVoice.pokes.length];
      studioPokeIdxRef.current += 1;
      setStudioBubbleNote({ kind: "chat", message: line });
    };

    const previewBubble: PetBubbleState =
      studioBubbleNote !== null
        ? {
            id: `studio-note-${studioBubbleNote.message.slice(0, 8)}`,
            kind: studioBubbleNote.kind,
            message: studioBubbleNote.message,
          }
        : petMood === "remind"
          ? {
              id: `studio-remind-${activePack.id}`,
              kind: "remind",
              title: "Webhook 异步队列代码复核",
              subtitle: "15 分钟后开始 · 包含 3 个检查步骤",
              message: previewVoice.remindLead,
              itemId: "preview-remind",
              agent: "claude-code",
            }
          : petMood === "pout"
            ? {
                id: `studio-pout-${activePack.id}`,
                kind: "pout",
                title: "检查测试环境 TLS 证书自动续期",
                message: previewVoice.overdue("2小时"),
                itemId: "preview-pout",
                agent: "dsh",
                overdueLabel: "2小时",
              }
            : petMood === "focus"
              ? {
                  id: `studio-focus-${activePack.id}`,
                  kind: "chat",
                  message: previewVoice.focusLine,
                }
              : petMood === "sleep"
                ? {
                    id: `studio-sleep-${activePack.id}`,
                    kind: "chat",
                    message: previewVoice.sleepLine,
                  }
                : {
                    id: `studio-idle-${activePack.id}`,
                    kind: "chat",
                    message: previewVoice.idleHint,
                  };
    const activeBgId = settings.active_bg_id ?? activePack.backgrounds[0]?.id ?? null;

    return (
      <section className="flex-1 min-w-0 min-h-0 flex flex-col gap-3.5 overflow-hidden">
        {/* Appearance Subpage Header Bar */}
        <div
          data-glass-region="studio-header"
          className="lg-panel lg-sheen rounded-[20px] px-4 py-3 flex items-center justify-between gap-3 flex-wrap shrink-0"
        >
          <div className="relative z-10 flex items-center gap-2.5 min-w-0">
            <Tooltip label="返回设置" side="bottom">
              <button
                type="button"
                aria-label="返回设置"
                onClick={() => onSubPageChange("home")}
                className="w-8 h-8 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer transition-colors shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            </Tooltip>
            <div className="min-w-0">
              <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
                <Palette className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
                外观与桌宠
              </h1>
              <p className="text-[11.5px] text-[var(--text-muted)] m-0 mt-0.5">
                切换桌宠形象、动态壁纸与玻璃通透度，支持安装社区扩展包
              </p>
            </div>
          </div>

          <div className="relative z-10 flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                registryOpen ? setRegistryOpen(false) : void handleFetchRegistry()
              }
              className="h-8 px-3 rounded-full bg-[var(--glass-active-pill)] border border-[var(--hairline-strong)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:brightness-110 cursor-pointer whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5" />
              {registryOpen ? "收起扩展包源" : "获取扩展形象包"}
            </button>
            <button
              type="button"
              onClick={() => api.openExternal(packsDir)}
              className="h-8 px-3 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[12px] inline-flex items-center gap-1.5 hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5" /> 素材目录
            </button>
          </div>
        </div>

        {/* Main 2-Column Appearance Stage */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3.5 overflow-hidden">
          {/* Left 7 cols: Packs, Registry, Wallpapers, Glass & Theme */}
          <div
            data-glass-region="studio-left"
            className="lg:col-span-7 lg-panel lg-sheen rounded-[22px] p-5 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-5"
          >
            {/* Open VetroPack Registry Drawer */}
            {registryOpen && (
              <div className="relative z-10 lg-card rounded-2xl p-3.5 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                    社区扩展形象包源（VetroPack 开放协议）
                  </span>
                  <button
                    type="button"
                    disabled={registryLoading}
                    onClick={() => void handleFetchRegistry()}
                    className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${registryLoading ? "animate-spin" : ""}`}
                    />
                    刷新清单
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={registryUrl}
                    onChange={(e) => setRegistryUrl(e.target.value)}
                    placeholder="输入任意兼容的 registry.json 地址…"
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-xl text-[11.5px] font-mono bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--rim-bright)]"
                  />
                  <button
                    type="button"
                    disabled={registryLoading}
                    onClick={() => void handleFetchRegistry(registryUrl)}
                    className="h-8 px-3 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:brightness-110 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    加载
                  </button>
                </div>

                {registry?.license_notice && (
                  <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                    {registry.license_notice}
                  </div>
                )}

                {registryLoading ? (
                  <div className="py-4 text-center text-[12px] text-[var(--text-muted)] inline-flex items-center justify-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在获取扩展包清单…
                  </div>
                ) : registryError ? (
                  <div className="p-2.5 rounded-xl bg-[var(--danger-soft)] text-[11.5px] text-[var(--danger)] leading-relaxed">
                    拉取清单失败：{registryError}
                    （也可以直接把解压好的角色包放进「素材目录」立即生效）
                  </div>
                ) : registry && registry.packs.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {registry.packs.map((rp) => {
                      const busy = installingPackId === rp.id;
                      return (
                        <div
                          key={rp.id}
                          className="p-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-semibold truncate">{rp.name}</div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate">
                              {rp.subtitle || rp.credit}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                              {rp.size_mb > 0 ? `${rp.size_mb.toFixed(1)} MB · ` : ""}
                              {rp.license || "Community"}
                            </div>
                          </div>
                          {rp.installed ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRemovePack(rp.id, rp.name)}
                              className="h-7 px-2.5 rounded-lg text-[11px] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--danger)] cursor-pointer shrink-0"
                            >
                              已安装 · 卸载
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleInstallRemotePack(
                                  rp.id,
                                  rp.download_url,
                                  rp.sha256,
                                )
                              }
                              className="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer shrink-0 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Download className="w-3 h-3" />
                              )}
                              {busy ? "安装中" : "安装"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-2 text-[11.5px] text-[var(--text-muted)]">
                    当前清单暂无可下载包，或你已通过本地目录安装全部角色。
                  </div>
                )}
              </div>
            )}

            {/* Installed Packs Grid */}
            <div className="relative z-10 flex flex-col gap-3">
              <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                形象与主题包
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {packs.map((p) => {
                  const isSelected = p.id === activePack.id;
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
                      className={`text-left rounded-2xl p-3 border transition-all cursor-pointer flex items-center gap-3 ${
                        isSelected
                          ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)]"
                          : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:border-[var(--hairline-strong)] hover:bg-[var(--glass-surface-hover)]"
                      }`}
                    >
                      <div className="w-16 h-16 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-center overflow-hidden shrink-0">
                        {p.chibiUrl ? (
                          <img
                            src={p.chibiUrl}
                            alt={p.name}
                            decoding="async"
                            className="w-full h-full object-contain p-1"
                          />
                        ) : (
                          <PrismCompanionOrb size={46} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[14px] font-semibold truncate">{p.name}</span>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-[var(--text-primary)] ml-auto shrink-0" />
                          )}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                          {p.subtitle}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] truncate mt-1">
                          {p.backgrounds.length > 0
                            ? `${p.backgrounds.length} 张壁纸${p.backgrounds.some((b) => b.videoUrl) ? " · 动态" : ""}`
                            : "纯桌宠"}
                          {p.states && Object.keys(p.states).length > 5
                            ? ` · ${Object.keys(p.states).length} 态含自定义`
                            : p.chibiVideoUrl
                              ? " · 动态桌宠"
                              : ""}
                          {p.has_phrases && (p.phrase_count ?? 0) > 0
                            ? ` · ${p.phrase_count} 句台词`
                            : ""}{" "}
                          · {p.isBuiltin ? "内置" : "扩展包"}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {activePack.backgrounds.length > 0 && (
                <div className="mt-2 pt-3.5 border-t border-[var(--hairline)]">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                      {activePack.name} · 壁纸
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      关闭动态壁纸即可显示静态图
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {activePack.backgrounds.map((bg) => {
                      const selected = !settings.pure_mode && bg.id === activeBgId;
                      return (
                        <button
                          key={bg.id}
                          type="button"
                          onClick={() =>
                            onPatchSettings({ active_bg_id: bg.id, pure_mode: false })
                          }
                          className={`group relative rounded-xl overflow-hidden border text-left cursor-pointer transition-all ${
                            selected
                              ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/60"
                              : "border-[var(--hairline)] hover:border-[var(--rim-bright)]"
                          }`}
                        >
                          <div className="aspect-[16/9] bg-black/30 relative overflow-hidden">
                            {bg.url && (
                              <img
                                src={bg.url}
                                alt={bg.label}
                                decoding="async"
                                className="w-full h-full object-cover"
                                style={{ objectPosition: bg.objectPosition || "72% center" }}
                              />
                            )}
                            {bg.videoUrl && (
                              <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded text-[11px] leading-none font-mono font-bold tracking-wide bg-[#101216] text-white border border-white/20">
                                LIVE
                              </span>
                            )}
                          </div>
                          <div className="px-2 py-1.5 bg-[var(--glass-surface-soft)] text-[11px] font-medium truncate flex items-center justify-between gap-1">
                            <span className="truncate">{bg.label}</span>
                            {selected && (
                              <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {activePack.credit && (
                <div className="text-[11px] text-[var(--text-muted)] px-1">
                  当前署名：{activePack.credit}（{activePack.license}）
                </div>
              )}
            </div>

            {/* Glass, Theme & Wallpaper Preferences */}
            <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[14px] font-bold">玻璃材质与主题</span>
                <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                  {(
                    [
                      { k: "obsidian", label: "深色" },
                      { k: "daylight", label: "浅色" },
                      { k: "system", label: "跟随系统" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.k}
                      type="button"
                      onClick={() => onPatchSettings({ theme: opt.k })}
                      className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer transition-colors ${
                        settings.theme === opt.k
                          ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-[13px]">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)]">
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
                    className="w-full accent-[var(--accent)] h-9 cursor-pointer"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)]">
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
                    className="w-full accent-[var(--accent)] h-9 cursor-pointer"
                  />
                </div>

                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-[var(--text-muted)]">动态壁纸</span>
                  <CustomSelect
                    ariaLabel="动态壁纸"
                    value={settings.breath_mode === "off" ? "off" : "gentle"}
                    onChange={(v) => onPatchSettings({ breath_mode: v })}
                    options={[
                      { value: "off", label: "关闭（静态壁纸）" },
                      { value: "gentle", label: "开启（循环播放）" },
                    ]}
                  />
                </label>

                <button
                  type="button"
                  onClick={() => onPatchSettings({ pure_mode: !settings.pure_mode })}
                  className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl border text-left cursor-pointer transition-colors self-end ${
                    settings.pure_mode
                      ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)]"
                      : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold">隐藏背景</div>
                    <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      关闭壁纸，纯色界面
                    </div>
                  </div>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      settings.pure_mode ? "bg-[var(--ok)]" : "bg-[var(--hairline-strong)]"
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        settings.pure_mode ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Right 5 cols: Pet & Bubble Preview (Side-positioned matching real desktop PetApp) */}
          <div
            data-glass-region="studio-right"
            className="lg:col-span-5 lg-panel lg-sheen rounded-[22px] p-5 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-4"
          >
            <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-3">
              <div className="w-full flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[13.5px] font-bold">桌宠与气泡预览</span>
                <div className="inline-flex flex-wrap gap-0.5 rounded-2xl p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11px]">
                  {activePackStateOptions.map((st) => (
                    <button
                      key={st.value}
                      type="button"
                      onClick={() => {
                        setStudioBubbleNote(null);
                        setPetMood(st.value);
                      }}
                      className={`px-2 py-0.5 rounded-full cursor-pointer whitespace-nowrap ${
                        petMood === st.value
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Side-positioned bubble matching real desktop PetApp: pet anchored lower-right, bubble upper-left with clean breathing gap */}
              <div
                onClick={triggerBounce}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleStudioPoke();
                }}
                className="relative z-10 w-full min-h-[324px] py-5 px-6 rounded-2xl border border-dashed border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] flex flex-col items-end justify-end cursor-pointer overflow-hidden"
              >
                <div className="w-full flex justify-end pr-[112px] mb-2">
                  <PetSpeechBubble
                    bubble={previewBubble}
                    pack={activePack}
                    compact
                    placement="top-left"
                    onComplete={() => {
                      triggerBounce();
                      onNotify("预览演示：真实提醒下点「已完成」可直接完结任务");
                    }}
                    onSnooze={(_, mins) => {
                      triggerBounce();
                      onNotify(`预览演示：将顺延 ${mins} 分钟后再次提醒`);
                    }}
                    onOpenDetail={() => {
                      onNotify("预览演示：点击将展开主界面并定位该任务详情");
                    }}
                    onSoothe={
                      petMood === "pout" && studioBubbleNote?.kind !== "chat"
                        ? () => {
                            triggerBounce();
                            setPetMood("idle");
                            setStudioBubbleNote({
                              kind: "chat",
                              message: previewVoice.sootheReply,
                            });
                          }
                        : undefined
                    }
                  />
                </div>
                <div className={`flex flex-col items-center mr-3 ${bouncing ? "pet-bounce" : ""}`}>
                  <PetMedia
                    videoUrl={previewVideo}
                    imageUrl={previewImg}
                    alt={activePack.name}
                    active={active && subPage === "appearance"}
                    width={142}
                    height={142}
                    orbSize={96}
                  />
                </div>
              </div>

              <div className="text-[11px] text-[var(--text-muted)] px-0.5">
                左键轻点弹跳，右键戳一戳可试看连戳反应
              </div>

              <div className="relative z-10 w-full flex items-center gap-2">
                <button
                  type="button"
                  onClick={onCollapseToPet}
                  className="flex-1 h-9 rounded-xl text-[12px] font-semibold bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--text-primary)] hover:brightness-110 cursor-pointer"
                >
                  收起为桌宠
                </button>
                <button
                  type="button"
                  onClick={onTestReminderCard}
                  className="flex-1 h-9 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  预览提醒弹窗
                </button>
              </div>
            </div>

            {/* AI-First Custom Character Pack Card (replaces manual multi-form wizard) */}
            <div
              data-testid="ai-create-pack-card"
              className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  让 AI 制作你的专属角色
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                  VetroPack v2
                </span>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                不用手写配置。复制下方提示词发给已接入 VetroBox 的 AI，最少 1 张图即可起步，支持自定义任意动作状态与专属台词包，校验通过后自动热加载生效。
              </p>
              <div className="flex items-center gap-2 flex-wrap pt-0.5">
                <CopyPromptButton
                  text={createPackPrompt}
                  label={COPY_BUTTON_META.createCustomPack.label}
                  summary={COPY_BUTTON_META.createCustomPack.description}
                  variant="primary"
                  side="top"
                  onCopied={() => onNotify(COPY_BUTTON_META.createCustomPack.toast)}
                  onError={onError}
                />
                <button
                  type="button"
                  onClick={() => void onReloadPacks()}
                  className="h-8 px-3 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重新扫描
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  // ==================== SETTINGS HOME HUB ====================
  const { connected, detected } = groupAiClients(aiStatus?.clients ?? []);
  const themeLabel =
    settings.theme === "daylight"
      ? "浅色"
      : settings.theme === "obsidian"
        ? "深色"
        : "跟随系统";

  return (
    <section
      data-glass-region="settings-home"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 overflow-y-auto glass-scroll flex flex-col gap-5"
    >
      {/* Header */}
      <div className="relative z-10 pb-3 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <Settings className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
            设置
          </h1>
          <p className="text-[12px] text-[var(--text-muted)] m-0 mt-0.5">
            外观壁纸、AI 助手接入、提醒中心与系统偏好
          </p>
        </div>
      </div>

      {/* Top 3 Entry Cards: 外观与桌宠 / AI 助手接入 / 提醒中心 */}
      <div className="relative z-10 grid grid-cols-1 md:grid-cols-3 gap-3.5 shrink-0">
        {/* Card 1: 外观与桌宠 */}
        <button
          type="button"
          onClick={() => onSubPageChange("appearance")}
          className="group lg-card rounded-[20px] p-4 text-left hover:bg-[var(--glass-surface-hover)] hover:border-[var(--rim-bright)] transition-colors cursor-pointer flex flex-col justify-between gap-3.5 min-w-0"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-center overflow-hidden shrink-0">
              {activePack.chibiUrl ? (
                <img
                  src={activePack.chibiUrl}
                  alt={activePack.name}
                  decoding="async"
                  className="w-full h-full object-contain p-1"
                />
              ) : (
                <PrismCompanionOrb size={34} />
              )}
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors shrink-0 mt-1" />
          </div>

          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-[var(--text-primary)]">
              外观与桌宠
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] truncate">
              {activePack.name} · {themeLabel}
            </div>
            <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--text-muted)] tabular">
              <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                模糊 {Math.round(settings.glass_blur ?? 9)}px
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                通透 {Math.round(settings.bg_opacity * 100)}%
              </span>
              {settings.pure_mode && (
                <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                  纯色模式
                </span>
              )}
            </div>
          </div>
        </button>

        {/* Card 2: AI 助手接入 */}
        <button
          type="button"
          onClick={() => onSubPageChange("ai")}
          className="group lg-card rounded-[20px] p-4 text-left hover:bg-[var(--glass-surface-hover)] hover:border-[var(--rim-bright)] transition-colors cursor-pointer flex flex-col justify-between gap-3.5 min-w-0"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
              <Bot className="w-5.5 h-5.5" />
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors shrink-0 mt-1" />
          </div>

          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-[var(--text-primary)]">
              AI 助手接入
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] truncate">
              {connected.length > 0
                ? `已接入 ${connected.length} 个助手`
                : "连接本机 AI 工具与全局规则"}
            </div>
            <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[11px] tabular">
              {detected.length > 0 ? (
                <span className="px-2 py-0.5 rounded-md bg-[var(--warn-soft)] border border-[var(--warn)]/35 text-[var(--warn)] font-medium">
                  检测到 {detected.length} 个可接入
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                  命令行 {aiStatus?.cli_installed ? "已就绪" : "待配置"}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                AGENTS.md 规则
              </span>
            </div>
          </div>
        </button>

        {/* Card 3: 提醒中心与语句工坊 */}
        <button
          type="button"
          onClick={() => onSubPageChange("reminders")}
          className="group lg-card rounded-[20px] p-4 text-left hover:bg-[var(--glass-surface-hover)] hover:border-[var(--rim-bright)] transition-colors cursor-pointer flex flex-col justify-between gap-3.5 min-w-0"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
              <Bell className="w-5.5 h-5.5" />
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors shrink-0 mt-1" />
          </div>

          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-[var(--text-primary)]">
              提醒中心与语句工坊
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] truncate">
              强度档、勿扰时段、规则阈值与桌宠台词
            </div>
            <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--text-muted)]">
              <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                规则调度
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                台词自定义与试弹
              </span>
            </div>
          </div>
        </button>
      </div>

      {/* Bottom 2-Column Section: System Preferences + Calendar & Demo Data */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        {/* Left 7 cols: 日常与系统 */}
        <div className="lg:col-span-7 lg-card rounded-[20px] p-4 flex flex-col gap-4">
          <div className="text-[14px] font-bold text-[var(--text-primary)]">日常与系统</div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-[13px]">
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] text-[var(--text-muted)]">每日重置时间</span>
              <CustomSelect
                ariaLabel="每日重置时间"
                value={String(settings.rollover_hour)}
                onChange={(v) => onPatchSettings({ rollover_hour: Number(v) })}
                options={ROLLOVER_HOURS}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] text-[var(--text-muted)]">关闭主窗口时</span>
              <CustomSelect
                ariaLabel="关闭主窗口时"
                value={settings.close_action ?? "ask"}
                onChange={(v) =>
                  onPatchSettings({
                    close_action: v as AppSettings["close_action"],
                  })
                }
                options={[
                  { value: "ask", label: "每次询问" },
                  { value: "pet", label: "收起为桌宠（推荐）" },
                  { value: "tray", label: "最小化到托盘（静默）" },
                  { value: "quit", label: "直接退出" },
                ]}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            {[
              {
                key: "autostart" as const,
                title: "开机自动启动",
                desc: "随系统启动，可随时关闭",
                icon: Power,
              },
              {
                key: "start_minimized_to_pet" as const,
                title: "启动时收起为桌宠",
                desc: "直接停靠桌面，不弹主窗口",
                icon: Sparkles,
              },
            ].map(({ key, title, desc, icon: Icon }) => {
              const on = settings[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onPatchSettings({ [key]: !on })}
                  className={`flex items-center justify-between gap-3 p-3 rounded-2xl border text-left cursor-pointer transition-colors ${
                    on
                      ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)]"
                      : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold flex items-center gap-1.5">
                      <Icon className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      {title}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{desc}</div>
                  </div>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      on ? "bg-[var(--ok)]" : "bg-[var(--hairline-strong)]"
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        on ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right 5 cols: 日历导出 & 示例数据（硬隔离） */}
        <div className="lg:col-span-5 flex flex-col gap-3.5">
          <div className="lg-card rounded-[20px] p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13.5px] font-bold flex items-center gap-2 text-[var(--text-primary)]">
                <Calendar className="w-4 h-4 text-[var(--accent)] shrink-0" />
                日历导出
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)] mt-1">
                导出标准 .ics 文件到苹果或谷歌日历
              </div>
            </div>
            <button
              type="button"
              onClick={() => void exportIcs()}
              className="h-8.5 px-3 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" /> 导出 .ics
            </button>
          </div>

          <div className="lg-card rounded-[20px] p-4 flex flex-col gap-2.5 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[13.5px] font-bold text-[var(--text-primary)]">
                <Database className="w-4 h-4 text-[var(--accent)]" />
                示例数据
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">独立隔离标记</span>
            </div>
            <p className="text-[11.5px] text-[var(--text-muted)] m-0 leading-relaxed">
              写入一组示例日程、每日任务与灵感方便体验。示例带独立内部标记，清空前可预览明细，绝不影响真实数据。
            </p>
            <div className="flex items-center gap-2 pt-1 mt-auto">
              <button
                type="button"
                disabled={demoBusy}
                onClick={onSeedDemo}
                className="flex-1 h-9 rounded-xl text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--text-primary)] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {hasDemoItems ? "重置示例数据" : "载入示例数据"}
              </button>
              <button
                type="button"
                disabled={demoBusy || !hasDemoItems}
                onClick={onClearDemo}
                className="flex-1 h-9 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--danger)] hover:border-[var(--danger)]/40 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清空示例数据
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
