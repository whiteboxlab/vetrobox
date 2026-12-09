import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  Power,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  AiIntegrationStatus,
  AppSettings,
  PetPack,
  RegistryManifest,
} from "../lib/types";
import { CustomSelect } from "./CustomSelect";
import { PrismCompanionOrb } from "./PrismOrb";
import { PetMedia } from "./PetMedia";
import { PetSpeechBubble, type PetBubbleState } from "./PetSpeechBubble";
import { getCharacterVoice } from "../lib/petDialogue";
import type { PetMood } from "../lib/types";
import { api } from "../lib/api";

interface PetStudioViewProps {
  active: boolean;
  packs: PetPack[];
  activePack: PetPack;
  settings: AppSettings;
  packsDir: string;
  hasDemoItems: boolean;
  demoBusy?: boolean;
  onPatchSettings: (p: Partial<AppSettings>) => void;
  onReloadPacks: () => Promise<void>;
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
  packs,
  activePack,
  settings,
  packsDir,
  hasDemoItems,
  demoBusy,
  onPatchSettings,
  onReloadPacks,
  onNotify,
  onError,
  onTestReminderCard,
  onCollapseToPet,
  onSeedDemo,
  onClearDemo,
}: PetStudioViewProps) {
  const [petMood, setPetMood] = useState<PetMood>("idle");
  const [bouncing, setBouncing] = useState(false);
  const [studioBubbleNote, setStudioBubbleNote] = useState<{ kind: "chat" | "pout"; message: string } | null>(null);
  const studioPokeTimesRef = useRef<number[]>([]);
  const studioPokeIdxRef = useRef(0);

  // One-click AI integration state
  const [aiStatus, setAiStatus] = useState<AiIntegrationStatus | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  // Open VetroPack Registry state
  const [registryOpen, setRegistryOpen] = useState(false);
  const [registryUrl, setRegistryUrl] = useState(DEFAULT_REGISTRY_HINT);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registry, setRegistry] = useState<RegistryManifest | null>(null);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [installingPackId, setInstallingPackId] = useState<string | null>(null);

  const loadAiStatus = useCallback(async () => {
    try {
      const st = await api.getAiIntegrationStatus();
      setAiStatus(st);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    if (active) {
      void loadAiStatus();
    }
  }, [active, loadAiStatus]);

  const handleInstallAllAi = async () => {
    setAiBusy(true);
    try {
      const res = await api.installAiIntegration([]);
      setAiStatus(res.status);
      const count = res.installed_clients.length;
      const tail = res.path_updated ? "，已写入用户 PATH（新开终端生效）" : "";
      onNotify(`已完成 AI 自动接入（${count} 个助手就绪${tail}）`);
      if (res.notes.length > 0) {
        onNotify(res.notes[0]);
      }
    } catch (err) {
      onError(`AI 自动接入失败：${String(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const handleToggleAiClient = async (clientId: string, currentlyInstalled: boolean) => {
    setAiBusy(true);
    try {
      if (currentlyInstalled) {
        const next = await api.uninstallAiSkill(clientId);
        setAiStatus(next);
        onNotify("已移除该 AI 客户端的 VetroBox 技能");
      } else {
        const res = await api.installAiIntegration([clientId]);
        setAiStatus(res.status);
        onNotify("已为该 AI 客户端接入 VetroBox 技能");
      }
    } catch (err) {
      onError(String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const copyNaturalAiGuide = async () => {
    const text = [
      "我的电脑上装了 VetroBox 桌面日程工作台，支持通过本机 vetrobox（或短名 vb）工具读写我的任务和每日习惯。",
      "请直接通过它帮我查询今日待办、拆分需要我亲自处理的现实动作并写入 VetroBox，办完后你也可以随时读取我回填的完成备注。",
    ].join("\n");
    await navigator.clipboard.writeText(text);
    onNotify("已复制接入说明，直接发送给任意 AI 即可");
  };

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

  const previewImg =
    petMood === "focus"
      ? activePack.chibiFocusUrl ?? activePack.chibiUrl
      : petMood === "remind"
        ? activePack.chibiRemindUrl ?? activePack.chibiUrl
        : petMood === "sleep"
          ? activePack.chibiSleepUrl ?? activePack.chibiUrl
          : petMood === "pout"
            ? activePack.chibiPoutUrl ?? activePack.chibiUrl
            : activePack.chibiUrl;

  const previewVideo =
    petMood === "focus"
      ? activePack.chibiFocusVideoUrl ??
        (activePack.chibiFocusUrl ? undefined : activePack.chibiVideoUrl)
      : petMood === "remind"
        ? activePack.chibiRemindVideoUrl ??
          (activePack.chibiRemindUrl ? undefined : activePack.chibiVideoUrl)
        : petMood === "sleep"
          ? activePack.chibiSleepVideoUrl ??
            (activePack.chibiSleepUrl ? undefined : activePack.chibiVideoUrl)
          : petMood === "pout"
            ? activePack.chibiPoutVideoUrl ??
              (activePack.chibiPoutUrl ? undefined : activePack.chibiVideoUrl)
            : activePack.chibiVideoUrl;

  const previewVoice = getCharacterVoice(activePack.id);
  const handleStudioPoke = () => {
    triggerBounce();
    const now = Date.now();
    studioPokeTimesRef.current = [...studioPokeTimesRef.current.filter((t) => now - t < 10_000), now];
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
            agent: "claude",
          }
        : petMood === "pout"
          ? {
              id: `studio-pout-${activePack.id}`,
              kind: "pout",
              title: "检查测试环境 TLS 证书自动续期",
              message: previewVoice.overdue("2小时"),
              itemId: "preview-pout",
              agent: "deepseek",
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

  const exportIcs = async () => {
    const text = await api.exportIcs();
    const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vetrobox-${new Date().toISOString().slice(0, 10)}.ics`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出标准 .ics 日历文件");
  };

  const triggerBounce = () => {
    setBouncing(false);
    window.requestAnimationFrame(() => setBouncing(true));
    window.setTimeout(() => setBouncing(false), 480);
  };

  const installedClientsCount = aiStatus?.clients.filter((c) => c.installed).length ?? 0;

  return (
    <section className="flex-1 min-w-0 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3.5 overflow-hidden">
      {/* Left 7 cols: Appearance, Packs, Community Registry, System Settings */}
      <div
        data-glass-region="studio-left"
        className="lg:col-span-7 lg-panel lg-sheen rounded-[22px] p-5 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-5"
      >
        <div className="relative z-10">
          <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
            <div className="min-w-0">
              <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2">
                <Sparkles className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
                外观与设置
              </h1>
              <p className="text-[12px] text-[var(--text-muted)] m-0 mt-1">
                切换桌宠形象和动态壁纸，支持通过开放协议一键安装社区扩展包
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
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

          {/* Open VetroPack Registry Drawer */}
          {registryOpen && (
            <div className="mb-4 lg-card rounded-2xl p-3.5 flex flex-col gap-3">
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
                  <RefreshCw className={`w-3 h-3 ${registryLoading ? "animate-spin" : ""}`} />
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
                  拉取清单失败：{registryError}（也可以直接把解压好的角色包放进「素材目录」立即生效）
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
                              void handleInstallRemotePack(rp.id, rp.download_url, rp.sha256)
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
          <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                  <div className="w-16 h-16 rounded-xl bg-[var(--glass-surface)] border border-[var(--hairline)] flex items-center justify-center overflow-hidden shrink-0">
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
                        ? `${p.backgrounds.length} 张壁纸${p.backgrounds.some((b) => b.videoUrl) ? " · 支持动态" : ""}`
                        : "纯色背景"}
                      {p.chibiVideoUrl ? " · 动态桌宠" : ""} · {p.isBuiltin ? "内置" : "扩展包"}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {activePack.backgrounds.length > 0 && (
            <div className="relative z-10 mt-4 pt-3.5 border-t border-[var(--hairline)]">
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
                      onClick={() => onPatchSettings({ active_bg_id: bg.id, pure_mode: false })}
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
                        {selected && <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activePack.credit && (
            <div className="relative z-10 mt-3 text-[11px] text-[var(--text-muted)] px-1">
              当前署名：{activePack.credit}（{activePack.license}）
            </div>
          )}
        </div>

        {/* Interface & System Preferences */}
        <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-4">
          <div className="text-[14px] font-bold">界面与系统</div>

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

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] text-[var(--text-muted)]">每日重置时间</span>
              <CustomSelect
                ariaLabel="每日重置时间"
                value={String(settings.rollover_hour)}
                onChange={(v) => onPatchSettings({ rollover_hour: Number(v) })}
                options={ROLLOVER_HOURS}
              />
            </label>

            <label className="flex flex-col gap-1.5 sm:col-span-2">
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

          <div className="relative z-10 grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
            {[
              {
                key: "autostart" as const,
                title: "开机自动启动",
                desc: "随 Windows 启动，可随时关闭",
                icon: Power,
              },
              {
                key: "start_minimized_to_pet" as const,
                title: "启动时收起为桌宠",
                desc: "直接停靠桌面，不弹主窗口",
                icon: Sparkles,
              },
              {
                key: "pure_mode" as const,
                title: "隐藏背景",
                desc: "关闭壁纸，保持纯色简洁界面",
                icon: Check,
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
      </div>

      {/* Right 5 cols: Pet Preview + One-Click AI Integration + Data */}
      <div
        data-glass-region="studio-right"
        className="lg:col-span-5 lg-panel lg-sheen rounded-[22px] p-5 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-4"
      >
        {/* Pet Preview */}
        <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col items-center gap-3">
          <div className="w-full flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[13px] font-bold">桌宠与气泡预览</span>
            <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11px]">
              {(["idle", "focus", "remind", "pout", "sleep"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setStudioBubbleNote(null);
                    setPetMood(m);
                  }}
                  className={`px-2 py-0.5 rounded-full cursor-pointer whitespace-nowrap ${
                    petMood === m
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                >
                  {m === "idle"
                    ? "待机"
                    : m === "focus"
                      ? "计时"
                      : m === "remind"
                        ? "提醒"
                        : m === "pout"
                          ? "傲娇"
                          : "夜间"}
                </button>
              ))}
            </div>
          </div>

          <div
            onClick={triggerBounce}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleStudioPoke();
            }}
            className="relative z-10 w-full min-h-[308px] py-3 px-3 rounded-2xl border border-dashed border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] flex flex-col items-center justify-end cursor-pointer overflow-hidden"
          >
            <div className="w-full flex justify-center">
              <PetSpeechBubble
                bubble={previewBubble}
                pack={activePack}
                compact
                placement="top-center"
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
                        setStudioBubbleNote({ kind: "chat", message: previewVoice.sootheReply });
                      }
                    : undefined
                }
              />
            </div>
            <div className={`flex flex-col items-center ${bouncing ? "pet-bounce" : ""}`}>
              <PetMedia
                videoUrl={previewVideo}
                imageUrl={previewImg}
                alt={activePack.name}
                active={active}
                width={142}
                height={142}
                orbSize={96}
              />
            </div>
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

        {/* One-Click AI Assistant Auto Integration (Zero manual CLI commands!) */}
        <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-bold">
              <Bot className="w-4 h-4 text-[var(--accent)]" />
              AI 助手一键接入
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">
              {installedClientsCount > 0 ? `已接入 ${installedClientsCount} 个助手` : "免敲命令"}
            </span>
          </div>
          <p className="text-[11.5px] text-[var(--text-muted)] m-0 leading-relaxed">
            自动探测本机 AI 工具并写入技能与本机连接器。配好后直接对 AI 说「帮我记到 VetroBox」即可，无需记忆任何命令。
          </p>

          {aiStatus && (
            <div className="grid grid-cols-2 gap-1.5">
              {aiStatus.clients.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void handleToggleAiClient(c.id, c.installed)}
                  className={`px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer flex items-center justify-between gap-1.5 disabled:opacity-50 ${
                    c.installed
                      ? "bg-[var(--ok-soft)] border-[var(--ok)]/35 text-[var(--text-primary)]"
                      : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[11.5px] font-medium truncate">{c.name}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {c.installed ? "已接入 · 点击移除" : c.detected ? "已检测到 · 点击接入" : "未检测到 · 可预装"}
                    </div>
                  </div>
                  {c.installed && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={aiBusy}
              onClick={() => void handleInstallAllAi()}
              className="flex-1 h-9 rounded-xl text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer disabled:opacity-50"
            >
              {aiBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              一键自动配置
            </button>
            <button
              type="button"
              onClick={() => void copyNaturalAiGuide()}
              className="h-9 px-3 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5" /> 复制给其他 AI
            </button>
          </div>

          <div className="pt-2 border-t border-[var(--hairline)] flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--text-muted)]">
              导出标准日历文件到苹果 / 谷歌日历
            </span>
            <button
              type="button"
              onClick={exportIcs}
              className="h-7 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
            >
              <Download className="w-3 h-3" /> 导出 .ics
            </button>
          </div>
        </div>

        {/* Demo Data */}
        <div className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[13px] font-bold">
              <Database className="w-4 h-4 text-[var(--accent)]" />
              示例数据
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">带 #demo 标签</span>
          </div>
          <p className="text-[11px] text-[var(--text-muted)] m-0 leading-relaxed">
            写入一组示例日程、习惯打卡和计时记录，方便体验；清空时只移除示例条目，不影响你的真实任务。
          </p>
          <div className="flex items-center gap-2 pt-0.5">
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
    </section>
  );
});
