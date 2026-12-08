import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  AiIntegrationStatus,
  ModuleNotifyLevel,
  ModuleRecord,
} from "../lib/types";
import { Tooltip } from "./Tooltip";

interface ModuleConnectDrawerProps {
  open: boolean;
  modules: ModuleRecord[];
  aiStatus: AiIntegrationStatus | null;
  aiInstalling: boolean;
  onClose: () => void;
  onLinkModule: (manifestPath: string) => Promise<void>;
  onToggleModule: (moduleId: string, enabled: boolean, notifyLevel?: ModuleNotifyLevel) => Promise<void>;
  onRemoveModule: (moduleId: string) => Promise<void>;
  onOpenModule: (moduleId: string) => void;
  onSendTestSignal: () => Promise<void>;
  onInstallAi: () => Promise<void>;
  onSyncAiSkills: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type DrawerTab = "signal" | "modules" | "ai";

const CLI_EXAMPLE = `vb signal push --module my-app --kind decision --severity warn --route-hint pet --title "构建完成，请确认发布" --action "转为任务|promote_to_item"`;

const AI_BOOTSTRAP_PROMPT =
  "请先执行 `vb mod spec` 查看 VetroBox 子工作台接入规范，帮我生成一个带 module.json 的本地子工作台并用 `vb mod link` 挂载。";

export function ModuleConnectDrawer({
  open,
  modules,
  aiStatus,
  aiInstalling,
  onClose,
  onLinkModule,
  onToggleModule,
  onRemoveModule,
  onOpenModule,
  onSendTestSignal,
  onInstallAi,
  onSyncAiSkills,
  onNotify,
}: ModuleConnectDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>("signal");
  const [pathDraft, setPathDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [testSent, setTestSent] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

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
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async () => {
    setBusy(true);
    try {
      await onSendTestSignal();
      setTestSent(true);
      window.setTimeout(() => setTestSent(false), 3000);
    } finally {
      setBusy(false);
    }
  };

  const clients = aiStatus?.clients ?? [];
  const connectedCount = clients.filter((c) => c.installed).length;

  return (
    <aside
      data-glass-region="module-drawer"
      className="lg-drawer lg-sheen anim-drawer w-[396px] max-w-[92vw] shrink-0 rounded-[22px] p-4 flex flex-col gap-3.5 min-h-0 overflow-hidden z-20"
    >
      {/* Header */}
      <div className="relative z-10 flex items-start justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)] m-0">
            子工作台与外部通知
          </h2>
          <p className="text-[11.5px] text-[var(--text-muted)] m-0 mt-0.5">
            把你自己的工具、脚本或本机 AI 助手接入主界面
          </p>
        </div>
        <Tooltip label="关闭 (Esc)" side="left">
          <button
            type="button"
            aria-label="关闭接入抽屉"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {/* 3-Tab Switcher */}
      <div className="relative z-10 grid grid-cols-3 gap-1 p-0.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] shrink-0">
        {(
          [
            { k: "signal", label: "发送测试" },
            { k: "modules", label: `已挂载 (${modules.length})` },
            { k: "ai", label: "本机 AI" },
          ] as const
        ).map((opt) => (
          <button
            key={opt.k}
            type="button"
            onClick={() => setTab(opt.k)}
            className={`h-7 rounded-full text-[12px] font-medium cursor-pointer transition-colors ${
              tab === opt.k
                ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-3.5 pr-0.5">
        {tab === "signal" && (
          <>
            <div className="lg-card rounded-2xl p-3.5 flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-[var(--ok)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  现场体验主屏与桌宠联动
                </span>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                点下面按钮后，主界面顶部会立刻出现一张「示例连接」状态卡，今天要做清单会出现待确认条目，桌宠也会同步提醒。
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleSendTest}
                className="h-9 px-4 rounded-xl text-[12.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {testSent ? (
                  <>
                    <Check className="w-4 h-4 stroke-[2.5]" /> 已发送，看看主界面变化
                  </>
                ) : (
                  <>
                    <Radio className="w-3.5 h-3.5" /> 发送一条测试信号
                  </>
                )}
              </button>
            </div>

            <div className="lg-sub rounded-2xl p-3.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Terminal className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  命令行推送示例
                </span>
                <button
                  type="button"
                  onClick={() => copyText("cli", CLI_EXAMPLE, "命令行示例")}
                  className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedKey === "cli" ? (
                    <>
                      <Check className="w-3 h-3" /> 已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" /> 复制
                    </>
                  )}
                </button>
              </div>
              <code className="block text-[11.5px] font-mono leading-relaxed text-[var(--text-secondary)] break-all select-text">
                {CLI_EXAMPLE}
              </code>
              <p className="m-0 text-[11.5px] text-[var(--text-muted)]">
                任何 Python、Node 脚本或本地服务都能用这一行命令把动态推到 VetroBox，即使主窗口没开也不会丢。
              </p>
            </div>

            <div className="lg-sub rounded-2xl p-3.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  让 AI 帮你现写一个子工作台
                </span>
                <button
                  type="button"
                  onClick={() => copyText("prompt", AI_BOOTSTRAP_PROMPT, "提示词")}
                  className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedKey === "prompt" ? (
                    <>
                      <Check className="w-3 h-3" /> 已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" /> 复制
                    </>
                  )}
                </button>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-secondary)] select-text">
                {AI_BOOTSTRAP_PROMPT}
              </p>
            </div>
          </>
        )}

        {tab === "modules" && (
          <>
            <form onSubmit={handleLinkSubmit} className="flex flex-col gap-2">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                挂载本地 module.json 路径或本机端口地址
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={pathDraft}
                  onChange={(e) => setPathDraft(e.target.value)}
                  placeholder="./examples/hello-module/module.json"
                  className="flex-1 min-w-0 h-9 px-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
                />
                <button
                  type="submit"
                  disabled={busy || !pathDraft.trim()}
                  className="h-9 px-3.5 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" /> 挂载
                </button>
              </div>
            </form>

            {modules.length === 0 ? (
              <div className="lg-sub rounded-2xl p-6 text-center flex flex-col items-center gap-1.5">
                <FolderGit2 className="w-5 h-5 text-[var(--text-muted)]" />
                <div className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                  还没有挂载子工作台
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  填入本机 module.json 路径，或在「发送测试」页体验联动效果
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {modules.map((m) => {
                  const hasCanvas =
                    m.manifest.kind === "local_app" || m.manifest.kind === "bundle";
                  return (
                    <div
                      key={m.id}
                      className="lg-card rounded-2xl p-3 flex flex-col gap-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background: m.enabled ? "var(--ok)" : "var(--text-muted)",
                              }}
                            />
                            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                              {m.manifest.name}
                            </span>
                            <span className="text-[11px] font-mono text-[var(--text-muted)]">
                              v{m.manifest.version}
                            </span>
                          </div>
                          {m.manifest.description && (
                            <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)] line-clamp-2">
                              {m.manifest.description}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {hasCanvas && m.enabled && (
                            <Tooltip label="打开工作台" side="top">
                              <button
                                type="button"
                                aria-label={`打开 ${m.manifest.name}`}
                                onClick={() => {
                                  onOpenModule(m.id);
                                  onClose();
                                }}
                                className="h-7 w-7 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center justify-center cursor-pointer"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip label="移除" side="top">
                            <button
                              type="button"
                              aria-label={`移除 ${m.manifest.name}`}
                              onClick={() => void onRemoveModule(m.id)}
                              className="h-7 w-7 rounded-lg text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] inline-flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </Tooltip>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--hairline)] flex-wrap">
                        <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                          {(
                            [
                              { k: "bento", label: "仅状态卡" },
                              { k: "queue", label: "进列表" },
                              { k: "pet", label: "允许桌宠" },
                            ] as const
                          ).map((lvl) => (
                            <button
                              key={lvl.k}
                              type="button"
                              onClick={() => void onToggleModule(m.id, m.enabled, lvl.k)}
                              className={`h-6 px-2 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                                m.notify_level === lvl.k
                                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>

                        <button
                          type="button"
                          onClick={() => void onToggleModule(m.id, !m.enabled)}
                          className="text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {m.enabled ? "停用" : "启用"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "ai" && (
          <>
            <div className="lg-card rounded-2xl p-3.5 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  本机 AI 助手接入
                </span>
                <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                  已接入 {connectedCount}/{clients.length}
                </span>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                一键安装后，Claude Code、Codex、Antigravity 等助手都能直接读写你的日程。以后增删子工作台时，新命令也会自动同步给这些助手。
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={aiInstalling}
                  onClick={() => void onInstallAi()}
                  className="flex-1 h-9 px-3.5 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {aiInstalling ? "正在接入…" : "一键接入已检测 AI"}
                </button>
                {connectedCount > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onSyncAiSkills();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="h-9 px-3 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    同步命令
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              {clients.map((c) => (
                <div
                  key={c.id}
                  className="lg-sub rounded-xl px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                      {c.name}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                      {c.skill_path}
                    </div>
                  </div>
                  <span className="text-[11.5px] font-medium shrink-0 text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        background: c.installed
                          ? "var(--ok)"
                          : c.detected
                            ? "var(--warn)"
                            : "var(--text-muted)",
                      }}
                    />
                    {c.installed ? "已接入" : c.detected ? "未接入" : "未检测到"}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
