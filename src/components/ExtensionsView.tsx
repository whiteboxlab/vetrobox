import { useEffect, useMemo, useState } from "react";
import {
  Blocks,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  AiClientStatus,
  AiIntegrationStatus,
  ModuleNotifyLevel,
  ModuleRecord,
} from "../lib/types";
import { Tooltip } from "./Tooltip";

export type ExtensionsSubTab = "modules" | "ai";

interface ExtensionsViewProps {
  initialSubTab?: ExtensionsSubTab;
  modules: ModuleRecord[];
  aiStatus: AiIntegrationStatus | null;
  aiInstalling: boolean;
  onLinkModule: (manifestPath: string) => Promise<void>;
  onToggleModule: (
    moduleId: string,
    enabled: boolean,
    notifyLevel?: ModuleNotifyLevel,
  ) => Promise<void>;
  onRemoveModule: (moduleId: string) => Promise<void>;
  onOpenModule: (moduleId: string) => void;
  onSendTestSignal: () => Promise<void>;
  onInstallAiTargets: (targets: string[]) => Promise<void>;
  onUninstallAiClient: (targetId: string) => Promise<void>;
  onSyncAiSkills: () => Promise<void>;
  onAddCustomAiDir: (dirPath: string) => Promise<void>;
  onRemoveCustomAiDir: (dirPath: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

const CLI_EXAMPLE = `vb signal push --module my-app --kind decision --severity warn --route-hint pet --title "构建完成，请确认发布" --action "查看详情|open_module"`;

const AGENTS_RULE_SNIPPET = `## VetroBox 协作规则（强烈推荐）
- 需要我人工确认/拍板、或耗时较长的后台任务结束时，立刻发非阻塞提醒：\`vb --agent <tool> notify "<简短说明>" --title "<简短标题>" --level warn --json\`（发完立即返回，不阻塞）。
- 产生需要我线下或切浏览器处理的事项时，主动用 \`vb --agent <tool> add\` 记入 VetroBox（有截止时间填 \`--due\`；无截止按短期/长期选 \`--kind untimed --effort short|long\`）。
- 修改任务、增删步骤、记录灵感、改设置、查审计与复盘直接用 \`vb edit / step / idea / config / audit / review\` 全权限完成。`;

const AI_BOOTSTRAP_PROMPT =
  "请先执行 `vb mod spec` 查看 VetroBox 子工作台接入规范，帮我生成一个带 module.json 的本地子工作台并用 `vb mod link` 挂载。";

function kindBadgeLabel(kind?: string): string {
  if (kind === "bundle") return "透明面板";
  if (kind === "local_app") return "本地服务";
  return "无头推送";
}

function categoryBadgeLabel(cat?: string): string {
  if (cat === "universal") return "通用标准";
  if (cat === "domestic") return "国内主流";
  if (cat === "global") return "海外主流";
  if (cat === "custom") return "自定义";
  return "客户端";
}

export function ExtensionsView({
  initialSubTab = "modules",
  modules,
  aiStatus,
  aiInstalling,
  onLinkModule,
  onToggleModule,
  onRemoveModule,
  onOpenModule,
  onSendTestSignal,
  onInstallAiTargets,
  onUninstallAiClient,
  onSyncAiSkills,
  onAddCustomAiDir,
  onRemoveCustomAiDir,
  onNotify,
}: ExtensionsViewProps) {
  const [subTab, setSubTab] = useState<ExtensionsSubTab>(initialSubTab);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [customDirDraft, setCustomDirDraft] = useState("");
  const [showAllClients, setShowAllClients] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (!connectModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConnectModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connectModalOpen]);

  const clients = aiStatus?.clients ?? [];
  const connectedClients = useMemo(() => clients.filter((c) => c.installed), [clients]);
  const primaryClients = useMemo(
    () => clients.filter((c) => c.detected || c.installed || c.custom || c.category === "universal"),
    [clients],
  );
  const otherDomestic = useMemo(
    () =>
      clients.filter(
        (c) => c.category === "domestic" && !c.detected && !c.installed && !c.custom,
      ),
    [clients],
  );
  const otherGlobal = useMemo(
    () =>
      clients.filter(
        (c) => c.category === "global" && !c.detected && !c.installed && !c.custom,
      ),
    [clients],
  );
  const uninstalledDetected = useMemo(
    () => clients.filter((c) => c.detected && !c.installed),
    [clients],
  );

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(`已复制${label}`);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      onNotify("复制失败，请手动选中");
    }
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onLinkModule(trimmed);
      setPathDraft("");
      setConnectModalOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustomDir = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customDirDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onAddCustomAiDir(trimmed);
      setCustomDirDraft("");
    } finally {
      setBusy(false);
    }
  };

  const renderClientCard = (c: AiClientStatus) => {
    const isBusyThis = aiInstalling || busyClientId === c.id;
    const statusDot = c.installed
      ? c.up_to_date
        ? "var(--ok)"
        : "var(--warn)"
      : c.detected
        ? "var(--text-secondary)"
        : "var(--hairline-strong)";
    const statusText = c.installed
      ? c.up_to_date
        ? "已同步"
        : "待更新"
      : c.detected
        ? "已检测到"
        : "未检测";

    return (
      <div
        key={c.id}
        className="lg-sub rounded-2xl px-3.5 py-3 flex items-center justify-between gap-3 min-w-0"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: statusDot }}
            />
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {c.name}
            </span>
            <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
              {categoryBadgeLabel(c.category)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)] min-w-0">
            <span className="shrink-0">{statusText}</span>
            <span className="opacity-40 shrink-0">·</span>
            <span className="font-mono truncate">{c.skill_path}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!c.installed || !c.up_to_date ? (
            <button
              type="button"
              disabled={isBusyThis}
              onClick={async () => {
                setBusyClientId(c.id);
                try {
                  await onInstallAiTargets([c.id]);
                } finally {
                  setBusyClientId(null);
                }
              }}
              className="h-7 px-3 rounded-xl text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {c.installed ? "同步" : "接入"}
            </button>
          ) : (
            <span className="h-7 px-2.5 rounded-xl text-[11.5px] font-medium bg-[var(--ok-soft)] text-[var(--ok)] inline-flex items-center gap-1 whitespace-nowrap">
              <Check className="w-3 h-3 stroke-[2.5]" /> 已接入
            </span>
          )}

          {(c.installed || c.custom) && (
            <Tooltip label={c.custom ? "移除自定义目录" : "断开技能文件"} side="top">
              <button
                type="button"
                aria-label={`移除 ${c.name}`}
                disabled={isBusyThis}
                onClick={async () => {
                  setBusyClientId(c.id);
                  try {
                    if (c.custom) {
                      await onRemoveCustomAiDir(c.id.replace(/^custom:/, ""));
                    } else {
                      await onUninstallAiClient(c.id);
                    }
                  } finally {
                    setBusyClientId(null);
                  }
                }}
                className="h-7 w-7 rounded-xl text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      data-glass-region="extensions"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-4 overflow-y-auto glass-scroll flex flex-col gap-4"
    >
      {/* Top Header (Matches Today / Plan / Stats full-stage architecture) */}
      <div className="relative z-10 pb-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <Blocks className="w-4.5 h-4.5 text-[var(--accent)]" />
            扩展
          </h1>

          <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <button
              type="button"
              onClick={() => setSubTab("modules")}
              className={`h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                subTab === "modules"
                  ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              子工作台 ({modules.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("ai")}
              className={`h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                subTab === "ai"
                  ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              AI 助手 ({connectedClients.length}/{clients.length})
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {subTab === "modules" ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onSendTestSignal();
                  } finally {
                    setBusy(false);
                  }
                }}
                className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Radio className="w-3.5 h-3.5 text-[var(--ok)]" />
                发送示例提醒
              </button>
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                接入子工作台
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={aiInstalling}
                onClick={() => void onSyncAiSkills()}
                className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                同步已接入
              </button>
              {uninstalledDetected.length > 0 && (
                <button
                  type="button"
                  disabled={aiInstalling}
                  onClick={() =>
                    void onInstallAiTargets(uninstalledDetected.map((c) => c.id))
                  }
                  className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  一键接入本机 ({uninstalledDetected.length})
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* TAB 1: Sub-Workbenches Hub */}
      {subTab === "modules" ? (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col gap-3">
          {modules.length === 0 ? (
            <div className="lg-card rounded-[18px] flex-1 min-h-[260px] flex flex-col items-center justify-center text-center p-8 gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] flex items-center justify-center text-[var(--text-secondary)]">
                <Blocks className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                  还没有接入子工作台
                </div>
                <div className="mt-1 text-[12px] text-[var(--text-muted)]">
                  挂载本地工具、脚本或页面后，状态与提醒会自动汇入首页，AI 命令也会同步更新
                </div>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => setConnectModalOpen(true)}
                  className="h-8 px-4 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  接入子工作台
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onSendTestSignal();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="h-8 px-3.5 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  发送示例提醒体验
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {modules.map((m) => {
                const hasUi = m.manifest.kind !== "headless";
                return (
                  <div
                    key={m.id}
                    className="lg-card rounded-[18px] p-4 flex flex-col justify-between gap-3 min-w-0"
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{
                                background: m.enabled ? "var(--ok)" : "var(--hairline-strong)",
                              }}
                            />
                            <span className="text-[14px] font-semibold text-[var(--text-primary)] truncate">
                              {m.manifest.name}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span className="font-mono">{m.id}</span>
                            <span className="opacity-40">·</span>
                            <span>{kindBadgeLabel(m.manifest.kind)}</span>
                            <span className="opacity-40">·</span>
                            <span>v{m.manifest.version}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void onToggleModule(m.id, !m.enabled)}
                          className={`h-6.5 px-2.5 rounded-full text-[11px] font-medium border cursor-pointer shrink-0 transition-colors ${
                            m.enabled
                              ? "bg-[var(--ok-soft)] border-[var(--ok)]/30 text-[var(--ok)]"
                              : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-muted)]"
                          }`}
                        >
                          {m.enabled ? "已启用" : "已停用"}
                        </button>
                      </div>

                      {m.manifest.description && (
                        <p className="m-0 text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                          {m.manifest.description}
                        </p>
                      )}

                      {(m.manifest.ai_commands ?? []).length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          {(m.manifest.ai_commands ?? []).slice(0, 4).map((cmd) => (
                            <span
                              key={cmd.name}
                              className="px-2 py-0.5 rounded-lg text-[11px] font-mono bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]"
                            >
                              {cmd.name}
                            </span>
                          ))}
                          {(m.manifest.ai_commands ?? []).length > 4 && (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              +{(m.manifest.ai_commands ?? []).length - 4}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-[var(--hairline)] flex items-center justify-between gap-2 flex-wrap">
                      <div className="inline-flex rounded-lg p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                        {(
                          [
                            { k: "pet", label: "桌宠" },
                            { k: "queue", label: "列表" },
                            { k: "bento", label: "仅卡片" },
                          ] as const
                        ).map((lvl) => (
                          <button
                            key={lvl.k}
                            type="button"
                            onClick={() => void onToggleModule(m.id, m.enabled, lvl.k)}
                            className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer transition-colors ${
                              m.notify_level === lvl.k
                                ? "bg-[var(--glass-active-pill)] text-[var(--text-primary)] font-medium"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {lvl.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {hasUi && m.enabled && (
                          <button
                            type="button"
                            onClick={() => onOpenModule(m.id)}
                            className="h-7 px-2.5 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            打开 <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                        <Tooltip label="移除子工作台" side="top">
                          <button
                            type="button"
                            aria-label={`移除 ${m.manifest.name}`}
                            onClick={() => void onRemoveModule(m.id)}
                            className="h-7 w-7 rounded-xl text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: 2026 Domestic & Global AI Assistants Hub */
        <div className="relative z-10 flex flex-col gap-4">
          {/* CLI status compact strip */}
          <div className="lg-card rounded-[18px] px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{
                  background: aiStatus?.cli_installed ? "var(--ok)" : "var(--warn)",
                }}
              />
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                命令行工具 vetrobox / vb
              </span>
              <span className="text-[12px] text-[var(--text-muted)] font-mono truncate">
                {aiStatus?.cli_installed
                  ? aiStatus.cli_in_path
                    ? "已就绪并加入 PATH"
                    : `已安装 (${aiStatus.cli_bin_dir})`
                  : "接入任意 AI 时将自动部署"}
              </span>
            </div>
            <span className="text-[11.5px] text-[var(--text-muted)]">
              新增或移除子工作台时，已接入的 AI 技能文件会自动热更新
            </span>
          </div>

          {/* Primary section: Detected / Installed / Universal / Custom */}
          <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                本机已检测与已接入
              </span>
              <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                {primaryClients.length} 项
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              {primaryClients.map(renderClientCard)}
            </div>
          </div>

          {/* Collapsible full 2026 ecosystem catalog (Domestic + Global) */}
          {(otherDomestic.length > 0 || otherGlobal.length > 0) && (
            <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
              <button
                type="button"
                onClick={() => setShowAllClients((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    全部支持的 2026 主流 Agent 工具
                  </span>
                  <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                    国内 {otherDomestic.length} · 海外 {otherGlobal.length}
                  </span>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${
                    showAllClients ? "rotate-180" : ""
                  }`}
                />
              </button>

              {showAllClients && (
                <div className="flex flex-col gap-3 pt-1">
                  {otherDomestic.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                        国内主流工具
                      </span>
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                        {otherDomestic.map(renderClientCard)}
                      </div>
                    </div>
                  )}
                  {otherGlobal.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                        海外主流工具
                      </span>
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                        {otherGlobal.map(renderClientCard)}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Strongly recommended global AGENTS.md reminder snippet + non-commercial pack note */}
          <div className="lg-card rounded-[18px] p-4 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[var(--warn)] shrink-0" />
                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  追加到全局 AGENTS.md / CLAUDE.md
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--warn-soft)] text-[var(--warn)]">
                  强烈推荐
                </span>
              </div>
              <button
                type="button"
                onClick={() => void copyText("agents-rule", AGENTS_RULE_SNIPPET, "全局协作规则")}
                className="h-7 px-3 rounded-xl text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                {copiedKey === "agents-rule" ? (
                  <Check className="w-3 h-3 stroke-[2.5]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                复制规则
              </button>
            </div>
            <p className="m-0 text-[12px] leading-relaxed text-[var(--text-muted)]">
              Skill 未主动触发时，模型只能看到简短描述。把下面规则写入全局 AGENTS.md / CLAUDE.md，AI 才会在需要你确认或长任务结束时稳定主动调用非阻塞提醒。
            </p>
            <pre className="m-0 p-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11.5px] font-mono leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words select-text">
              {AGENTS_RULE_SNIPPET}
            </pre>
            <div className="text-[11.5px] text-[var(--text-muted)]">
              如需桌宠与 2K 动态壁纸扩展包，可在「设置 → 获取扩展形象包」按需下载（遵循 CC BY-NC-SA 4.0，仅限个人自用，禁止商用）。
            </div>
          </div>

          {/* Future-proof custom Skills directory registration */}
          <form
            onSubmit={handleAddCustomDir}
            className="lg-card rounded-[18px] p-4 flex flex-col gap-2.5"
          >
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
              <FolderPlus className="w-4 h-4 text-[var(--text-secondary)]" />
              自定义 Skills 目录
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={customDirDraft}
                onChange={(e) => setCustomDirDraft(e.target.value)}
                placeholder="输入任意工具的 Skills 目录，例如 ~/.my-agent/skills 或 D:\tools\skills"
                className="flex-1 min-w-0 h-9 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[12.5px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
              />
              <button
                type="submit"
                disabled={busy || !customDirDraft.trim()}
                className="h-9 px-4 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                添加并同步
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Centered Modal: Connect New Sub-Workbench (keeps main page spotless) */}
      {connectModalOpen && (
        <div
          className="fixed inset-0 z-[900] flex items-center justify-center p-4 bg-black/50"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConnectModalOpen(false);
          }}
        >
          <div className="lg-popover anim-fade-up w-full max-w-[540px] rounded-[24px] p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[16px] font-semibold text-[var(--text-primary)] m-0">
                接入子工作台
              </h2>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setConnectModalOpen(false)}
                className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleLinkSubmit} className="flex flex-col gap-2">
              <label className="text-[12px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                <FolderGit2 className="w-3.5 h-3.5" />
                本地 module.json / .zip 包或本机服务地址
              </label>
              <div className="flex items-center gap-2">
                <input
                  autoFocus
                  type="text"
                  value={pathDraft}
                  onChange={(e) => setPathDraft(e.target.value)}
                  placeholder="D:\my-tool\module.json 或 http://127.0.0.1:3841"
                  className="flex-1 min-w-0 h-9 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[12.5px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
                />
                <button
                  type="submit"
                  disabled={busy || !pathDraft.trim()}
                  className="h-9 px-4 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                >
                  挂载
                </button>
              </div>
            </form>

            <div className="rounded-2xl p-3.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  让 AI 直接帮你生成一个子工作台
                </span>
                <button
                  type="button"
                  onClick={() => void copyText("prompt", AI_BOOTSTRAP_PROMPT, "AI 提示词")}
                  className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === "prompt" ? (
                    <Check className="w-3 h-3 text-[var(--ok)]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  复制
                </button>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-muted)] select-text">
                {AI_BOOTSTRAP_PROMPT}
              </p>
            </div>

            <div className="rounded-2xl p-3.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  任意脚本一行命令推送状态或提醒
                </span>
                <button
                  type="button"
                  onClick={() => void copyText("cli", CLI_EXAMPLE, "推送命令")}
                  className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === "cli" ? (
                    <Check className="w-3 h-3 text-[var(--ok)]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  复制
                </button>
              </div>
              <code className="block text-[11.5px] font-mono leading-relaxed text-[var(--text-secondary)] break-all select-text">
                {CLI_EXAMPLE}
              </code>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
