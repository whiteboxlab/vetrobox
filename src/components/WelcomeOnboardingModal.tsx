import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { api, buildPackStreamUrl, isTauri } from "../lib/api";
import { COPY_BUTTON_META, INSTALL_AGENTS_RULE_PROMPT } from "../lib/aiPrompts";
import { summarizeOnboardingAi } from "../lib/onboardingLogic";
import { createSeedRegistryManifest } from "../lib/packPreviewUrl";
import type {
  AiIntegrationStatus,
  PetPack,
  RegistryManifest,
  RegistryPackEntry,
} from "../lib/types";
import { AgentIcon } from "./AgentIcon";
import { CopyPromptButton } from "./CopyPromptButton";
import { PackPreviewImage } from "./PackPreviewImage";
import { PrismMark } from "./PrismOrb";

export interface WelcomeOnboardingModalProps {
  open: boolean;
  packs: PetPack[];
  activePackId: string;
  aiStatus: AiIntegrationStatus | null;
  aiInstalling: boolean;
  onInstallAndActivatePack: (entry: RegistryPackEntry) => Promise<void>;
  onSelectInstalledPack: (packId: string) => void;
  onInstallAiTargets: (targets: string[]) => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  onComplete: () => void;
}

function injectPackCdnPreconnect() {
  if (typeof document === "undefined" || !document.head) return;
  if (document.head.querySelector("link[data-vetrobox-pack-preconnect]")) return;
  const links: Array<{ rel: string; href: string; crossOrigin?: string }> = [
    { rel: "preconnect", href: "https://raw.githubusercontent.com", crossOrigin: "anonymous" },
    { rel: "preconnect", href: "https://fastly.jsdelivr.net", crossOrigin: "anonymous" },
  ];
  for (const cfg of links) {
    const el = document.createElement("link");
    el.rel = cfg.rel;
    el.href = cfg.href;
    if (cfg.crossOrigin) el.crossOrigin = cfg.crossOrigin;
    el.dataset.vetroboxPackPreconnect = "1";
    document.head.appendChild(el);
  }
}

export function WelcomeOnboardingModal({
  open,
  packs,
  activePackId,
  aiStatus,
  aiInstalling,
  onInstallAndActivatePack,
  onSelectInstalledPack,
  onInstallAiTargets,
  onNotify,
  onError,
  onComplete,
}: WelcomeOnboardingModalProps) {
  const installedIds = useMemo(() => new Set(packs.map((p) => p.id)), [packs]);
  const [registry, setRegistry] = useState<RegistryManifest | null>(() =>
    isTauri() ? createSeedRegistryManifest(installedIds) : null,
  );
  const [loadingReg, setLoadingReg] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const attemptedAutoSyncRef = useRef(false);
  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [cachedPreviewIds, setCachedPreviewIds] = useState<ReadonlySet<string>>(() => new Set());

  const loadRegistry = useCallback(async () => {
    setLoadingReg(true);
    setRegError(null);
    try {
      const m = await api.fetchPackRegistry();
      setRegistry(m);
    } catch (err) {
      setRegError(String(err));
    } finally {
      setLoadingReg(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (isTauri()) {
      injectPackCdnPreconnect();
    }
    if (!attemptedAutoSyncRef.current) {
      attemptedAutoSyncRef.current = true;
      void loadRegistry();
    }
  }, [open, loadRegistry]);

  // Query already-cached disk previews & subscribe to real-time Rust prefetch completions
  useEffect(() => {
    if (!open || !isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;

    void api.listCachedPreviews().then((ids) => {
      if (!alive || ids.length === 0) return;
      setCachedPreviewIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.add(id);
        return next;
      });
    });

    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ id?: string }>("vetrobox://preview-cached", (ev) => {
          const id = ev.payload?.id;
          if (!alive || !id) return;
          setCachedPreviewIds((prev) => {
            if (prev.has(id)) return prev;
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }),
      )
      .then((fn) => {
        if (!alive) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onComplete();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onComplete]);

  const aiSummary = useMemo(() => summarizeOnboardingAi(aiStatus), [aiStatus]);

  if (!open) return null;

  const handlePickPack = async (entry: RegistryPackEntry) => {
    if (installedIds.has(entry.id)) {
      onSelectInstalledPack(entry.id);
      return;
    }
    setBusyPackId(entry.id);
    try {
      await onInstallAndActivatePack(entry);
    } catch (err) {
      onError(`安装「${entry.name}」失败：${String(err)}`);
    } finally {
      setBusyPackId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="欢迎使用 VetroBox"
      onClick={onComplete}
      className="fixed inset-0 z-[1100] flex items-center justify-center p-5 bg-black/48 backdrop-blur-[6px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="lg-popover anim-fade-up relative w-full max-w-[740px] max-h-[calc(100vh-40px)] rounded-[24px] overflow-hidden text-[var(--text-primary)] flex flex-col"
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-3.5 border-b border-[var(--hairline)] flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
              <PrismMark size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="m-0 text-[16.5px] font-bold tracking-tight text-[var(--text-primary)]">
                欢迎使用 VetroBox
              </h2>
              <p className="m-0 mt-0.5 text-[12.5px] text-[var(--text-secondary)]">
                选一个喜欢的社区桌宠和 2K 动态壁纸，顺手连上本机 AI 助手就能开工
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭欢迎引导"
            onClick={onComplete}
            className="w-8 h-8 rounded-full inline-flex items-center justify-center bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-4 overflow-y-auto glass-scroll flex flex-col gap-4 min-h-0">
          {/* Block 1: Community Character Packs */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  社区角色与 2K 动态壁纸包
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                  可选 · CC BY-NC-SA 4.0 个人非商用
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {regError && registry && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    远端暂不可达，已显示内置目录
                  </span>
                )}
                <button
                  type="button"
                  disabled={loadingReg}
                  onClick={() => void loadRegistry()}
                  className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingReg ? "animate-spin" : ""}`} />
                  刷新清单
                </button>
              </div>
            </div>

            {loadingReg && !registry ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-[156px] rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] animate-pulse"
                  />
                ))}
              </div>
            ) : regError && !registry ? (
              <div className="rounded-2xl p-4 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap">
                <div className="text-[12.5px] text-[var(--text-secondary)]">
                  暂时连不上 GitHub 社区清单（不影响主程序使用，稍后可在「设置 → 外观与桌宠」随时下载）。
                </div>
                <button
                  type="button"
                  onClick={() => void loadRegistry()}
                  className="h-8 px-3 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                >
                  重试连接
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(registry?.packs ?? []).map((rp) => {
                  const isInstalled = installedIds.has(rp.id) || rp.installed;
                  const isActive = activePackId === rp.id;
                  const isBusy = busyPackId === rp.id;

                  return (
                    <div
                      key={rp.id}
                      className={`rounded-2xl overflow-hidden border transition-colors flex flex-col ${
                        isActive
                          ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)]"
                          : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:border-[var(--hairline-strong)]"
                      }`}
                    >
                      <div className="relative aspect-[16/9] w-full overflow-hidden">
                        <PackPreviewImage
                          packId={rp.id}
                          name={rp.name}
                          previewUrl={rp.preview_url}
                          cachedLocalUrl={
                            cachedPreviewIds.has(rp.id)
                              ? buildPackStreamUrl("_preview_cache", `${rp.id}.webp`)
                              : null
                          }
                        />
                        <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
                          {rp.size_mb > 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-mono tabular bg-[#0e1015]/82 text-white border border-white/18">
                              {rp.size_mb.toFixed(1)} MB
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                            {rp.name}
                          </div>
                          <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                            {rp.subtitle || "2K 动态壁纸 · 5 态桌宠 · 专属台词"}
                          </div>
                        </div>

                        {isActive ? (
                          <span className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-semibold bg-[var(--ok-soft)] border border-[var(--ok)]/35 text-[var(--ok)] inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                            <Check className="w-3.5 h-3.5 stroke-[2.4]" />
                            已启用
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyPackId !== null}
                            onClick={() => void handlePickPack(rp)}
                            className={`h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap disabled:opacity-50 transition-opacity ${
                              isInstalled
                                ? "bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-primary)]"
                                : "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isInstalled ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            {isBusy ? "安装中" : isInstalled ? "立即启用" : "下载并启用"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Block 2: Local AI Quick Connect */}
          <div className="rounded-2xl px-4 py-3 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-9 h-9 rounded-xl bg-[var(--glass-sub-bg)] border border-[var(--hairline-strong)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
                <Bot className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    连接本机 AI 助手
                  </span>
                  {aiSummary.connectedCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--ok-soft)] text-[var(--ok)] border border-[var(--ok)]/30">
                      已接入 {aiSummary.connectedCount} 处
                    </span>
                  )}
                </div>
                {aiSummary.detectedLabels.length > 0 ? (
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11.5px] text-[var(--text-muted)]">已检测到：</span>
                    {aiSummary.detectedLabels.slice(0, 5).map((item) => (
                      <span
                        key={item.key}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-secondary)]"
                      >
                        <AgentIcon slug={item.key} size={12} />
                        {item.name}
                      </span>
                    ))}
                    {aiSummary.detectedLabels.length > 5 && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        等 {aiSummary.detectedLabels.length} 款
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="m-0 mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                    自动部署 vb 命令行与共享技能池，让 AI 给你建任务、发桌宠提醒
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {aiSummary.connectedCount > 0 && aiSummary.detectedPendingTargets.length === 0 ? (
                <CopyPromptButton
                  text={INSTALL_AGENTS_RULE_PROMPT}
                  label="复制写入 AGENTS.md"
                  summary={COPY_BUTTON_META.installAgentsRule.description}
                  variant="subtle"
                  side="top"
                  onCopied={() => onNotify(COPY_BUTTON_META.installAgentsRule.toast)}
                  onError={onError}
                />
              ) : (
                <button
                  type="button"
                  disabled={aiInstalling}
                  onClick={() => void onInstallAiTargets(aiSummary.detectedPendingTargets)}
                  className="h-8 px-3.5 rounded-xl text-[12px] font-semibold bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-active-pill)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {aiInstalling ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {aiInstalling ? "接入中…" : "一键接入 AI"}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-[var(--hairline)] bg-[var(--glass-surface-soft)] flex items-center justify-between gap-3 flex-wrap shrink-0">
          <span className="text-[11.5px] text-[var(--text-muted)]">
            主程序纯 MIT 开源 · 社区角色包原设 ZipZipPipe（胖次狐），仅限个人非商用
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onComplete}
              className="h-8.5 px-3.5 rounded-xl text-[12.5px] font-medium bg-[var(--glass-sub-bg)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
            >
              先用默认光学棱镜
            </button>
            <button
              type="button"
              onClick={onComplete}
              className="h-8.5 px-4 rounded-xl text-[12.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
            >
              进入工作台
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
