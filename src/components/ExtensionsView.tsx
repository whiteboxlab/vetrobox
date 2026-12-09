import { useEffect, useState } from "react";
import {
  Blocks,
  ExternalLink,
  FolderGit2,
  Plus,
  Radio,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { ModuleNotifyLevel, ModuleRecord } from "../lib/types";
import { Tooltip } from "./Tooltip";
import { CopyPromptButton } from "./CopyPromptButton";
import {
  COPY_BUTTON_META,
  SUB_WORKBENCH_BOOTSTRAP_PROMPT,
  SUB_WORKBENCH_CLI_EXAMPLE,
} from "../lib/aiPrompts";

export type ExtensionsSubTab = "modules";

interface ExtensionsViewProps {
  modules: ModuleRecord[];
  onLinkModule: (manifestPath: string) => Promise<void>;
  onToggleModule: (
    moduleId: string,
    enabled: boolean,
    notifyLevel?: ModuleNotifyLevel,
  ) => Promise<void>;
  onRemoveModule: (moduleId: string) => Promise<void>;
  onOpenModule: (moduleId: string) => void;
  onSendTestSignal: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError?: (msg: string) => void;
  /** Prompt overrides populated from src/lib/aiPrompts.ts */
  bootstrapPromptText?: string;
  cliSignalExampleText?: string;
}

function kindBadgeLabel(kind?: string): string {
  if (kind === "bundle") return "透明面板";
  if (kind === "local_app") return "本地服务";
  return "无头推送";
}

export function ExtensionsView({
  modules,
  onLinkModule,
  onToggleModule,
  onRemoveModule,
  onOpenModule,
  onSendTestSignal,
  onNotify,
  onError,
  bootstrapPromptText,
  cliSignalExampleText,
}: ExtensionsViewProps) {
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const bootstrapPrompt = bootstrapPromptText || SUB_WORKBENCH_BOOTSTRAP_PROMPT;
  const cliExample = cliSignalExampleText || SUB_WORKBENCH_CLI_EXAMPLE;

  useEffect(() => {
    if (!connectModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConnectModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connectModalOpen]);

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

  return (
    <section
      data-glass-region="extensions"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-4 overflow-y-auto glass-scroll flex flex-col gap-4"
    >
      {/* Top Header — Extensions only manages Sub-Workbenches (AI Integration lives in Settings) */}
      <div className="relative z-10 pb-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-[17px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <Blocks className="w-4.5 h-4.5 text-[var(--accent)]" />
            扩展
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular">
            已挂载 {modules.length} 个子工作台
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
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
        </div>
      </div>

      {/* Sub-Workbenches Hub */}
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
                挂载本地工具、脚本或页面后，状态与提醒会自动汇入首页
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

      {/* Centered Modal: Connect New Sub-Workbench */}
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
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  让 AI 直接帮你生成一个子工作台
                </span>
                <CopyPromptButton
                  text={bootstrapPrompt}
                  label={COPY_BUTTON_META.subWorkbenchBootstrap.label}
                  summary={COPY_BUTTON_META.subWorkbenchBootstrap.description}
                  variant="ghost"
                  onCopied={() => onNotify(COPY_BUTTON_META.subWorkbenchBootstrap.toast)}
                  onError={onError ?? onNotify}
                />
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-muted)] select-text">
                {bootstrapPrompt}
              </p>
            </div>

            <div className="rounded-2xl p-3.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  任意脚本一行命令推送状态或提醒
                </span>
                <CopyPromptButton
                  text={cliExample}
                  label={COPY_BUTTON_META.subWorkbenchCliPush.label}
                  summary={COPY_BUTTON_META.subWorkbenchCliPush.description}
                  variant="ghost"
                  onCopied={() => onNotify(COPY_BUTTON_META.subWorkbenchCliPush.toast)}
                  onError={onError ?? onNotify}
                />
              </div>
              <code className="block text-[11.5px] font-mono leading-relaxed text-[var(--text-secondary)] break-all select-text">
                {cliExample}
              </code>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
