import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  FolderPlus,
  Layers,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  AiClientStatus,
  AiIntegrationStatus,
  OrchestratorSummary,
  SharedPoolMember,
} from "../lib/types";
import { getAiClientTier, groupAiClients } from "../lib/aiClientSort";
import { aiClientIconKey, getAgentRegistry } from "../lib/agentRegistry";
import {
  AGENTS_RULE_SNIPPET,
  COPY_BUTTON_META,
  INSTALL_AGENTS_RULE_PROMPT,
} from "../lib/aiPrompts";
import { AgentIcon } from "./AgentIcon";
import { Tooltip } from "./Tooltip";
import { CopyPromptButton } from "./CopyPromptButton";

export interface AiIntegrationSubViewProps {
  aiStatus: AiIntegrationStatus | null;
  aiInstalling: boolean;
  onBack: () => void;
  onInstallAiTargets: (targets: string[]) => Promise<void>;
  onUninstallAiClient: (targetId: string) => Promise<void>;
  onSyncAiSkills: () => Promise<void>;
  onCleanupLegacyDuplicates?: () => Promise<void>;
  onAddCustomAiDir: (dirPath: string) => Promise<void>;
  onRemoveCustomAiDir: (dirPath: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

function categoryBadgeLabel(cat?: string): string {
  if (cat === "universal") return "开放标准";
  if (cat === "domestic") return "国内主流";
  if (cat === "global") return "海外主流";
  if (cat === "orchestrator") return "编排底座";
  if (cat === "custom") return "自定义";
  return "客户端";
}

export function AiIntegrationSubView({
  aiStatus,
  aiInstalling,
  onBack,
  onInstallAiTargets,
  onUninstallAiClient,
  onSyncAiSkills,
  onCleanupLegacyDuplicates,
  onAddCustomAiDir,
  onRemoveCustomAiDir,
  onNotify,
  onError,
}: AiIntegrationSubViewProps) {
  const [customDirDraft, setCustomDirDraft] = useState("");
  const [busyCustom, setBusyCustom] = useState(false);
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [showAllSharedMembers, setShowAllSharedMembers] = useState(false);
  const [ruleExpanded, setRuleExpanded] = useState(false);
  const agentsCardRef = useRef<HTMLDivElement>(null);

  const clients = aiStatus?.clients ?? [];

  // Derive shared pool & dedicated clients cleanly (works with both Tauri backend and legacy fallback)
  const sharedPoolClient = useMemo(
    () => clients.find((c) => c.id === "agents") ?? null,
    [clients],
  );
  const dedicatedClients = useMemo(
    () => clients.filter((c) => c.id !== "agents"),
    [clients],
  );
  const { connected, detected, undetected } = useMemo(
    () => groupAiClients(dedicatedClients),
    [dedicatedClients],
  );

  const sharedMembers: SharedPoolMember[] = useMemo(() => {
    if (aiStatus?.shared_pool?.members && aiStatus.shared_pool.members.length > 0) {
      return aiStatus.shared_pool.members;
    }
    return getAgentRegistry()
      .filter((a) => a.skill_mode === "shared_agents")
      .map((a) => ({
        slug: a.slug,
        name: a.name,
        short_label: a.short_label,
        icon_key: a.icon_key,
        category: a.category,
        vendor: a.vendor,
        detected: false,
      }));
  }, [aiStatus]);

  const orchestrators: OrchestratorSummary[] = useMemo(() => {
    if (aiStatus?.orchestrators && aiStatus.orchestrators.length > 0) {
      return aiStatus.orchestrators;
    }
    return getAgentRegistry()
      .filter((a) => a.skill_mode === "orchestrator")
      .map((a) => ({
        slug: a.slug,
        name: a.name,
        short_label: a.short_label,
        icon_key: a.icon_key,
        vendor: a.vendor,
        detected: false,
      }));
  }, [aiStatus]);

  const sharedInstalled = aiStatus?.shared_pool?.installed ?? sharedPoolClient?.installed ?? false;
  const sharedUpToDate = aiStatus?.shared_pool?.up_to_date ?? sharedPoolClient?.up_to_date ?? false;
  const sharedSkillPath =
    aiStatus?.shared_pool?.skill_path ??
    sharedPoolClient?.skill_path ??
    "~/.agents/skills/vetrobox/SKILL.md";
  const detectedSharedMembers = useMemo(
    () => sharedMembers.filter((m) => m.detected),
    [sharedMembers],
  );
  const undetectedSharedMembers = useMemo(
    () => sharedMembers.filter((m) => !m.detected),
    [sharedMembers],
  );
  const legacyDuplicates = aiStatus?.shared_pool?.legacy_duplicates ?? [];

  // Targets eligible for one-click install on this machine
  const oneClickTargets = useMemo(() => {
    const ids: string[] = [];
    if (!sharedInstalled && (detectedSharedMembers.length > 0 || sharedPoolClient?.detected)) {
      ids.push("agents");
    }
    for (const c of detected) {
      ids.push(c.id);
    }
    return ids;
  }, [sharedInstalled, detectedSharedMembers.length, sharedPoolClient, detected]);

  const totalConnectedCount = (sharedInstalled ? 1 : 0) + connected.length;
  const totalDetectedAgents = detectedSharedMembers.length + detected.length;

  const handleAddCustomDir = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customDirDraft.trim();
    if (!trimmed) return;
    setBusyCustom(true);
    try {
      await onAddCustomAiDir(trimmed);
      setCustomDirDraft("");
    } catch (err) {
      onError(`添加目录失败：${String(err)}`);
    } finally {
      setBusyCustom(false);
    }
  };

  const scrollToAgentsCard = () => {
    agentsCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const renderClientCard = (c: AiClientStatus) => {
    const tier = getAiClientTier(c);
    const isBusyThis = aiInstalling || busyClientId === c.id;
    const isConnected = tier === "connected";
    const isDetected = tier === "detected";
    const isUndetected = tier === "undetected";

    const cardToneClass = isConnected
      ? "bg-[var(--ok-soft)] border-[var(--ok)]/40"
      : isDetected
        ? "bg-[var(--warn-soft)] border-[var(--warn)]/45 shadow-[var(--shadow-card)]"
        : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] hover:border-[var(--hairline-strong)]";

    const statusDot = isConnected
      ? c.up_to_date
        ? "var(--ok)"
        : "var(--warn)"
      : isDetected
        ? "var(--warn)"
        : "var(--text-muted)";

    const statusText = isConnected
      ? c.up_to_date
        ? "已同步"
        : "待更新"
      : isDetected
        ? "本机已检测到 · 可立即接入"
        : "未检测到";

    return (
      <div
        key={c.id}
        data-ai-tier={tier}
        className={`rounded-2xl px-3.5 py-3 border transition-[background-color,border-color,opacity] flex items-center justify-between gap-3 min-w-0 ${cardToneClass}`}
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div
            className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 overflow-hidden bg-[var(--glass-surface-soft)] ${
              isUndetected
                ? "border-[var(--hairline)] opacity-65"
                : "border-[var(--hairline-strong)]"
            }`}
          >
            <AgentIcon
              slug={c.icon_key ?? aiClientIconKey(c.id)}
              raw={c.id}
              size={20}
              className={isUndetected ? "opacity-80" : ""}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: statusDot, opacity: isUndetected ? 0.5 : 1 }}
              />
              <span
                className={`text-[13px] truncate ${
                  isUndetected
                    ? "font-medium text-[var(--text-secondary)]"
                    : "font-semibold text-[var(--text-primary)]"
                }`}
              >
                {c.name}
              </span>
              <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                {categoryBadgeLabel(c.category)}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-[11px] min-w-0">
              <span
                className={`shrink-0 font-medium ${
                  isConnected
                    ? c.up_to_date
                      ? "text-[var(--ok)]"
                      : "text-[var(--warn)]"
                    : isDetected
                      ? "text-[var(--warn)]"
                      : "text-[var(--text-muted)]"
                }`}
              >
                {statusText}
              </span>
              <span className="opacity-35 shrink-0 text-[var(--text-muted)]">·</span>
              <span className="font-mono truncate text-[var(--text-muted)]">
                {c.skill_path}
              </span>
            </div>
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
              className={`h-7 px-3 rounded-xl text-[11.5px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50 transition-opacity ${
                isDetected || (c.installed && !c.up_to_date)
                  ? "bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
                  : "bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {c.installed ? "同步" : isDetected ? "接入" : "预装"}
            </button>
          ) : (
            <span className="h-7 px-2.5 rounded-xl text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--ok)]/35 text-[var(--ok)] inline-flex items-center gap-1 whitespace-nowrap">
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

  const sharedBusy = aiInstalling || busyClientId === "agents";

  return (
    <section
      data-glass-region="settings-ai"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 overflow-y-auto glass-scroll flex flex-col gap-4"
    >
      {/* Header */}
      <div className="relative z-10 pb-3 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Tooltip label="返回设置" side="bottom">
            <button
              type="button"
              aria-label="返回设置"
              onClick={onBack}
              className="w-8 h-8 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          </Tooltip>
          <div className="min-w-0">
            <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
              <Bot className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
              AI 助手接入
            </h1>
            <p className="m-0 mt-0.5 text-[12px] text-[var(--text-muted)] tabular">
              已同步 {totalConnectedCount} 处目录 · 本机检测到 {totalDetectedAgents} 款工具 · 覆盖{" "}
              {sharedMembers.length + dedicatedClients.filter((c) => !c.custom).length} 款 Agent 与{" "}
              {orchestrators.length} 款编排底座
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={aiInstalling}
            onClick={() => void onSyncAiSkills()}
            className="h-8 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${aiInstalling ? "animate-spin" : ""}`} />
            同步已接入
          </button>
          {oneClickTargets.length > 0 && (
            <button
              type="button"
              disabled={aiInstalling}
              onClick={() => void onInstallAiTargets(oneClickTargets)}
              className="h-8 px-3.5 rounded-full text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              一键接入本机 ({oneClickTargets.length})
            </button>
          )}
        </div>
      </div>

      {/* Top 1-line AGENTS.md recommendation banner */}
      <div className="relative z-10 rounded-2xl px-4 py-2.5 bg-[var(--warn-soft)] border border-[var(--warn)]/35 flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-primary)] min-w-0">
          <Sparkles className="w-4 h-4 text-[var(--warn)] shrink-0" />
          <span>
            建议把协作规则写入全局 AGENTS.md，AI 才会在长任务完成或需要拍板时稳定主动提醒你。
          </span>
        </div>
        <button
          type="button"
          onClick={scrollToAgentsCard}
          className="h-7 px-3 rounded-full text-[11.5px] font-semibold bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
        >
          去配置 AGENTS.md <ArrowDown className="w-3 h-3" />
        </button>
      </div>

      {/* CLI status compact strip */}
      <div className="relative z-10 lg-card rounded-[18px] px-4 py-3 flex items-center justify-between gap-3 flex-wrap shrink-0">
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
      </div>

      {/* Section 1: Master Shared Standard Pool (~/.agents/skills/) */}
      <div
        data-ai-tier={sharedInstalled ? "connected" : detectedSharedMembers.length > 0 ? "detected" : "undetected"}
        className={`relative z-10 rounded-[20px] p-4 border flex flex-col gap-3.5 ${
          sharedInstalled
            ? "bg-[var(--ok-soft)] border-[var(--ok)]/40"
            : detectedSharedMembers.length > 0
              ? "bg-[var(--warn-soft)] border-[var(--warn)]/45 shadow-[var(--shadow-card)]"
              : "lg-card border-[var(--hairline)]"
        }`}
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-xl border border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] flex items-center justify-center shrink-0">
              <AgentIcon slug="agents" size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[14.5px] font-bold text-[var(--text-primary)]">
                  开放标准技能池 (~/.agents/skills)
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                  一次写入 · {sharedMembers.length} 款工具原生共享
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[11.5px] flex-wrap">
                <span
                  className={`font-medium ${
                    sharedInstalled
                      ? sharedUpToDate
                        ? "text-[var(--ok)]"
                        : "text-[var(--warn)]"
                      : detectedSharedMembers.length > 0
                        ? "text-[var(--warn)]"
                        : "text-[var(--text-muted)]"
                  }`}
                >
                  {sharedInstalled
                    ? sharedUpToDate
                      ? "已同步生效"
                      : "有新版待同步"
                    : detectedSharedMembers.length > 0
                      ? `本机已检测到 ${detectedSharedMembers.length} 款共享工具`
                      : "未接入"}
                </span>
                <span className="opacity-35 text-[var(--text-muted)]">·</span>
                <span className="font-mono text-[var(--text-muted)] truncate">
                  {sharedSkillPath}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!sharedInstalled || !sharedUpToDate ? (
              <button
                type="button"
                disabled={sharedBusy}
                onClick={async () => {
                  setBusyClientId("agents");
                  try {
                    await onInstallAiTargets(["agents"]);
                  } finally {
                    setBusyClientId(null);
                  }
                }}
                className="h-8 px-3.5 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {sharedInstalled ? "立即同步" : "一键接入共享池"}
              </button>
            ) : (
              <span className="h-8 px-3 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--ok)]/35 text-[var(--ok)] inline-flex items-center gap-1 whitespace-nowrap">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" /> 已接入
              </span>
            )}

            {sharedInstalled && (
              <Tooltip label="移除共享池技能文件" side="top">
                <button
                  type="button"
                  aria-label="移除共享池技能文件"
                  disabled={sharedBusy}
                  onClick={async () => {
                    setBusyClientId("agents");
                    try {
                      await onUninstallAiClient("agents");
                    } finally {
                      setBusyClientId(null);
                    }
                  }}
                  className="h-8 w-8 rounded-xl text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Detected shared-pool tools (highlighted with genuine official icons) */}
        {detectedSharedMembers.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              本机已检测到（共用上方同一份技能，避免重复写入）：
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {detectedSharedMembers.map((m) => (
                <Tooltip key={m.slug} label={`${m.name} (${m.vendor}) · 原生读取 ~/.agents/skills/`} side="top">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)]">
                    <AgentIcon slug={m.icon_key} size={15} />
                    <span>{m.name}</span>
                  </span>
                </Tooltip>
              ))}
            </div>
          </div>
        )}

        {/* Expandable full 28-tool list */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowAllSharedMembers((v) => !v)}
            className="self-start text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
          >
            {showAllSharedMembers ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" /> 收起其余 {undetectedSharedMembers.length} 款支持工具
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" /> 查看其余 {undetectedSharedMembers.length} 款原生共享工具
              </>
            )}
          </button>

          {showAllSharedMembers && (
            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
              {undetectedSharedMembers.map((m) => (
                <Tooltip key={m.slug} label={`${m.name} (${m.vendor}) · 原生读取 ~/.agents/skills/`} side="top">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-[11.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                    <AgentIcon slug={m.icon_key} size={13} className="opacity-85" />
                    <span>{m.name}</span>
                  </span>
                </Tooltip>
              ))}
            </div>
          )}
        </div>

        {/* Legacy duplicate warning & 1-click cleaner */}
        {legacyDuplicates.length > 0 && (
          <div className="rounded-xl px-3 py-2 bg-[var(--warn-soft)] border border-[var(--warn)]/35 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-primary)] min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--warn)] shrink-0" />
              <span className="truncate">
                检测到 {legacyDuplicates.length} 份旧目录重复副本（可能导致 Codex 技能重复或 Droid 告警）
              </span>
            </div>
            {onCleanupLegacyDuplicates && (
              <button
                type="button"
                disabled={cleaningDups}
                onClick={async () => {
                  setCleaningDups(true);
                  try {
                    await onCleanupLegacyDuplicates();
                  } finally {
                    setCleaningDups(false);
                  }
                }}
                className="h-7 px-3 rounded-lg text-[11.5px] font-semibold bg-[var(--glass-surface-soft)] border border-[var(--warn)]/45 text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {cleaningDups ? "清理中…" : "一键清理旧副本"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Section 2: Dedicated Directory Tools (10 tools that do NOT scan global ~/.agents/skills/) */}
      <div className="relative z-10 flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">
            独立目录工具（不读全局 ~/.agents/skills，需单独写入）
          </span>
          <span className="text-[11.5px] text-[var(--text-muted)] tabular">
            共 {dedicatedClients.length} 项
          </span>
        </div>

        {connected.length > 0 && (
          <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--ok)]" />
                已接入
              </span>
              <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                {connected.length} 项
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              {connected.map(renderClientCard)}
            </div>
          </div>
        )}

        {detected.length > 0 && (
          <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--warn)]" />
                已检测到（点「接入」即可使用）
              </span>
              <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                {detected.length} 项
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              {detected.map(renderClientCard)}
            </div>
          </div>
        )}

        {undetected.length > 0 && (
          <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--text-secondary)] flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--text-muted)] opacity-50" />
                未检测到（支持预装）
              </span>
              <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                {undetected.length} 项
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              {undetected.map(renderClientCard)}
            </div>
          </div>
        )}
      </div>

      {/* Section 3: Compact ADE Orchestrators Strip (Identity & Icon Only, Reuses Underlying Agent Skills) */}
      <div className="relative z-10 lg-card rounded-[18px] px-4 py-3 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            多 Agent 编排底座（ADE）
          </span>
          <span className="text-[11.5px] text-[var(--text-muted)]">
            直接复用底层 Agent 技能，任务来源与独立图标已收录
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {orchestrators.map((o) => (
            <Tooltip
              key={o.slug}
              label={`${o.name} (${o.vendor}) · 派发任务可用 --agent ${o.slug}`}
              side="top"
            >
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[12px] border bg-[var(--glass-surface-soft)] ${
                  o.detected
                    ? "border-[var(--hairline-strong)] text-[var(--text-primary)] font-medium"
                    : "border-[var(--hairline)] text-[var(--text-secondary)]"
                }`}
              >
                <AgentIcon slug={o.icon_key} size={14} />
                <span>{o.name}</span>
                {o.detected && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                )}
              </span>
            </Tooltip>
          ))}
        </div>
      </div>

      {/* Section 4: Global AGENTS.md Rules Card */}
      <div
        ref={agentsCardRef}
        className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--warn)] shrink-0" />
            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              全局规则 AGENTS.md / CLAUDE.md
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--warn-soft)] text-[var(--warn)]">
              强烈推荐
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <CopyPromptButton
              text={INSTALL_AGENTS_RULE_PROMPT}
              label={COPY_BUTTON_META.installAgentsRule.label}
              summary={COPY_BUTTON_META.installAgentsRule.description}
              variant="primary"
              icon={<Sparkles className="w-3.5 h-3.5 shrink-0" />}
              onCopied={() => onNotify(COPY_BUTTON_META.installAgentsRule.toast)}
              onError={onError}
            />
            <CopyPromptButton
              text={AGENTS_RULE_SNIPPET}
              label={COPY_BUTTON_META.manualAgentsRule.label}
              summary={COPY_BUTTON_META.manualAgentsRule.description}
              variant="subtle"
              onCopied={() => onNotify(COPY_BUTTON_META.manualAgentsRule.toast)}
              onError={onError}
            />
          </div>
        </div>

        <p className="m-0 text-[12px] leading-relaxed text-[var(--text-muted)]">
          左边按钮复制带步骤的指令，直接发给 AI 就能自动定位并无损写入你的全局规则文件；右边按钮只复制纯规则正文，方便你手动粘贴。
        </p>

        <div className="relative">
          <pre
            className={`m-0 p-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11.5px] font-mono leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words select-text overflow-y-auto glass-scroll ${
              ruleExpanded ? "max-h-[420px]" : "max-h-[168px]"
            }`}
          >
            {AGENTS_RULE_SNIPPET}
          </pre>
          <button
            type="button"
            onClick={() => setRuleExpanded((v) => !v)}
            className="mt-2 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {ruleExpanded ? "收起规则全文" : "展开查看完整规则"}
          </button>
        </div>
      </div>

      {/* Section 5: Custom Skills Directory */}
      <form
        onSubmit={handleAddCustomDir}
        className="relative z-10 lg-card rounded-[18px] p-4 flex flex-col gap-2.5"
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
            disabled={busyCustom || !customDirDraft.trim()}
            className="h-9 px-4 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer whitespace-nowrap"
          >
            添加并同步
          </button>
        </div>
      </form>
    </section>
  );
}
