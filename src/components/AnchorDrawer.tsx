import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  FastForward,
  FolderOpen,
  Link2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import type { ActionPlaybook, FocusSession, Item } from "../lib/types";
import {
  formatDateShort,
  isAiAgent,
  kindLabel,
  priorityLabel,
  statusLabel,
} from "../lib/agentMeta";
import { AgentBadge } from "./AgentBadge";
import { COPY_BUTTON_META, buildTaskHandoffPrompt } from "../lib/aiPrompts";
import {
  computeSessionElapsedSec,
  formatStopwatch,
  isSessionPaused,
} from "../lib/timerLogic";
import { api } from "../lib/api";
import { Tooltip } from "./Tooltip";
import { CopyPromptButton } from "./CopyPromptButton";

interface AnchorDrawerProps {
  item: Item | null;
  activeFocusSession?: FocusSession | null;
  onClose: () => void;
  onUpdatePlaybook: (id: string, playbook: ActionPlaybook) => void;
  onComplete: (id: string, note?: string) => void;
  onReopen: (id: string) => void;
  onSkip: (id: string, reason: string) => void;
  onDelete: (id: string) => void;
  onSaveNote: (id: string, note: string) => void;
  onStartFocus: (id: string) => void;
  onPauseFocus?: (sessionId: string) => void;
  onResumeFocus?: (sessionId: string) => void;
  onStopFocus?: (sessionId: string, completed: boolean) => void;
  onToggleEffort?: (id: string, nextEffort: "short" | "long") => void;
  onCopySuccess: (msg: string) => void;
  onCopyError?: (msg: string) => void;
}

function emptyPlaybook(): ActionPlaybook {
  return {
    summary_md: "",
    steps: [],
    links: [],
    local_paths: [],
    copy_snippets: [],
    cost_note: "",
    materials: [],
  };
}

export function AnchorDrawer({
  item,
  activeFocusSession = null,
  onClose,
  onUpdatePlaybook,
  onComplete,
  onReopen,
  onSkip,
  onDelete,
  onSaveNote,
  onStartFocus,
  onPauseFocus,
  onResumeFocus,
  onStopFocus,
  onToggleEffort,
  onCopySuccess,
  onCopyError,
}: AnchorDrawerProps) {
  const [note, setNote] = useState("");
  const [newStep, setNewStep] = useState("");
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNote(item?.completion_note ?? "");
    setSummaryDraft(item?.playbook?.summary_md ?? "");
    setEditingSummary(false);
    setNewStep("");
  }, [item?.id, item?.completion_note, item?.playbook?.summary_md]);

  const isTimingRunning = Boolean(activeFocusSession && !isSessionPaused(activeFocusSession));
  useEffect(() => {
    setNowMs(Date.now());
    if (!isTimingRunning) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [isTimingRunning, activeFocusSession?.id]);

  if (!item) return null;

  const pb = item.playbook ?? emptyPlaybook();
  const isDone = item.status === "completed";
  const isTimingThis = Boolean(activeFocusSession && activeFocusSession.item_id === item.id);
  const focusPaused = activeFocusSession ? isSessionPaused(activeFocusSession) : false;
  const elapsedSec = activeFocusSession ? computeSessionElapsedSec(activeFocusSession, nowMs) : 0;
  const doneSteps = pb.steps.filter((s) => s.done).length;
  const pct = pb.steps.length > 0 ? Math.round((doneSteps / pb.steps.length) * 100) : 0;

  const toggleStep = (sid: string) => {
    const next: ActionPlaybook = {
      ...pb,
      steps: pb.steps.map((s) => (s.id === sid ? { ...s, done: !s.done } : s)),
    };
    onUpdatePlaybook(item.id, next);
  };

  const addStep = () => {
    const t = newStep.trim();
    if (!t) return;
    const next: ActionPlaybook = {
      ...pb,
      steps: [...pb.steps, { id: `st-${Date.now()}`, text: t, done: false }],
    };
    onUpdatePlaybook(item.id, next);
    setNewStep("");
  };

  const saveSummary = () => {
    onUpdatePlaybook(item.id, { ...pb, summary_md: summaryDraft });
    setEditingSummary(false);
  };

  const handoffPrompt = buildTaskHandoffPrompt(item, note);
  const hasTimeOrCost = Boolean(
    item.start_at || item.due_at || item.planned_min || pb.cost_note || pb.materials.length > 0,
  );

  return (
    <aside
      data-glass-region="drawer"
      className="lg-drawer lg-sheen anim-drawer w-[372px] max-w-[92vw] shrink-0 rounded-[22px] p-4 flex flex-col gap-3.5 min-h-0 overflow-hidden z-20"
    >
      {/* Header — quiet monochrome typography, zero stacked colored badge clutter */}
      <div className="relative z-10 flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] mb-1.5 flex-wrap">
            {isAiAgent(item.source.agent) && (
              <>
                <AgentBadge agent={item.source.agent} size="sm" tooltipSide="bottom" />
                <span className="opacity-40">/</span>
              </>
            )}
            <span>{kindLabel(item.time_kind, item.effort, item.is_daily)}</span>
            {!item.is_daily && item.time_kind === "untimed" && onToggleEffort && (
              <button
                type="button"
                onClick={() =>
                  onToggleEffort(item.id, item.effort === "long" ? "short" : "long")
                }
                className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                转为{item.effort === "long" ? "短期" : "长期"}
              </button>
            )}
            <span className="opacity-40">/</span>
            <span className={item.status === "overdue" ? "text-[var(--danger)] font-medium" : ""}>
              {statusLabel(item.status)}
            </span>
            {item.priority !== "normal" && (
              <>
                <span className="opacity-40">/</span>
                <span>{priorityLabel(item.priority)}</span>
              </>
            )}
            {item.is_demo && (
              <>
                <span className="opacity-40">/</span>
                <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                  示例
                </span>
              </>
            )}
          </div>
          <h2 className="text-[16px] font-semibold leading-snug text-[var(--text-primary)] m-0 select-text">
            {item.title}
          </h2>
          {(item.source.project || item.source.workspace) && (
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] truncate">
              {item.source.project && <span className="truncate">{item.source.project}</span>}
              {item.source.project && item.source.workspace && (
                <span className="opacity-45 shrink-0">/</span>
              )}
              {item.source.workspace && (
                <span className="font-mono truncate select-text">{item.source.workspace}</span>
              )}
            </div>
          )}
        </div>
        <Tooltip label="关闭" side="left">
          <button
            type="button"
            aria-label="关闭详情"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {/* Cohesive Monochrome Action Bar */}
      <div className="relative z-10 flex items-center gap-1.5 shrink-0 flex-wrap">
        {isDone ? (
          <button
            type="button"
            onClick={() => onReopen(item.id)}
            className="h-8 px-3 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" /> 重新打开
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onComplete(item.id, note)}
            className="h-8 px-3.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Check className="w-3.5 h-3.5 stroke-[2.5]" /> 标记完成
          </button>
        )}
        {!isDone &&
          (isTimingThis && activeFocusSession ? (
            <div className="inline-flex items-center gap-1 h-8 pl-2.5 pr-1 rounded-xl bg-[var(--ok-soft)] border border-[var(--ok)]/40 text-[var(--text-primary)]">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  focusPaused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
                }`}
              />
              <span className="font-mono tabular text-[12px] font-semibold pr-1">
                {formatStopwatch(elapsedSec)}
              </span>
              <Tooltip label={focusPaused ? "继续计时" : "暂停计时"} side="top">
                <button
                  type="button"
                  aria-label={focusPaused ? "继续计时" : "暂停计时"}
                  onClick={() =>
                    focusPaused
                      ? onResumeFocus?.(activeFocusSession.id)
                      : onPauseFocus?.(activeFocusSession.id)
                  }
                  className="h-6 px-2 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                >
                  {focusPaused ? (
                    <>
                      <Play className="w-3 h-3" /> 继续
                    </>
                  ) : (
                    <>
                      <Pause className="w-3 h-3" /> 暂停
                    </>
                  )}
                </button>
              </Tooltip>
              <Tooltip label="结束并保存计时" side="top">
                <button
                  type="button"
                  aria-label="结束计时"
                  onClick={() => onStopFocus?.(activeFocusSession.id, true)}
                  className="h-6 px-2 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-2.5 h-2.5 fill-current" /> 结束
                </button>
              </Tooltip>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onStartFocus(item.id)}
              className="h-8 px-3 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 border bg-[var(--glass-surface-soft)] border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap transition-colors"
            >
              <Play className="w-3 h-3" /> 开始计时
            </button>
          ))}
        {!isDone && (
          <button
            type="button"
            onClick={() => onSkip(item.id, "主动跳过")}
            className="h-8 px-2.5 rounded-xl text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <FastForward className="w-3 h-3" /> 跳过
          </button>
        )}
        <Tooltip label="删除此条目" side="top">
          <button
            type="button"
            aria-label="删除条目"
            onClick={() => onDelete(item.id)}
            className="ml-auto h-8 w-8 rounded-xl text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] inline-flex items-center justify-center cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      </div>

      {/* Scrollable Inspector Body — sleek hairline dividers instead of heavy nested boxes */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll flex flex-col gap-4 pr-0.5">
        {/* Time, Cost & Materials Grid */}
        {hasTimeOrCost && (
          <div className="pt-3 border-t border-[var(--hairline)] grid grid-cols-2 gap-x-3 gap-y-2.5 text-[12px]">
            {item.start_at && (
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">开始时间</div>
                <div className="tabular font-medium text-[var(--text-primary)] mt-0.5">
                  {formatDateShort(item.start_at)}
                </div>
              </div>
            )}
            {item.end_at ? (
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">结束时间</div>
                <div className="tabular font-medium text-[var(--text-primary)] mt-0.5">
                  {formatDateShort(item.end_at)}
                </div>
              </div>
            ) : item.time_kind === "untimed" ? (
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">时间限制</div>
                <div className="font-medium text-[var(--text-secondary)] mt-0.5">
                  不限时
                </div>
              </div>
            ) : null}
            {item.due_at && (
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">截止时间</div>
                <div className="tabular font-medium text-[var(--text-primary)] mt-0.5">
                  {formatDateShort(item.due_at)}
                </div>
              </div>
            )}
            {item.planned_min && (
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">预计耗时</div>
                <div className="tabular font-medium text-[var(--text-primary)] mt-0.5">
                  {item.planned_min} 分钟
                </div>
              </div>
            )}
            {pb.cost_note && (
              <div className="col-span-2">
                <div className="text-[11px] text-[var(--text-muted)]">费用 / 准备</div>
                <div className="mt-0.5 inline-flex items-center gap-1.5 tabular text-[12px] text-[var(--text-primary)] select-text">
                  <Wallet className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span>{pb.cost_note}</span>
                </div>
              </div>
            )}
            {pb.materials.length > 0 && (
              <div className="col-span-2 flex items-center gap-1.5 flex-wrap">
                {pb.materials.map((m) => (
                  <span
                    key={m}
                    className="px-2 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]"
                  >
                    需带：{m}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Remarks Section */}
        <div className="pt-3 border-t border-[var(--hairline)]">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[12px] font-medium text-[var(--text-muted)]">备注说明</span>
            {!editingSummary ? (
              <button
                type="button"
                onClick={() => setEditingSummary(true)}
                className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {pb.summary_md ? "编辑" : "添加说明"}
              </button>
            ) : (
              <button
                type="button"
                onClick={saveSummary}
                className="text-[11px] font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
              >
                保存
              </button>
            )}
          </div>
          {editingSummary ? (
            <textarea
              rows={4}
              value={summaryDraft}
              onChange={(e) => setSummaryDraft(e.target.value)}
              placeholder="写下背景、注意点或补充信息…"
              className="w-full rounded-xl p-2.5 text-[13px] leading-relaxed bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] focus:border-[var(--rim-bright)] focus:outline-none"
            />
          ) : pb.summary_md ? (
            <p className="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words select-text">
              {pb.summary_md}
            </p>
          ) : (
            <p className="m-0 text-[12px] text-[var(--text-muted)]">暂无说明</p>
          )}
        </div>

        {/* Substeps Checklist — monochrome refined progress bar & checkmarks */}
        <div className="pt-3 border-t border-[var(--hairline)]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[12px] font-medium text-[var(--text-muted)]">子步骤</span>
            {pb.steps.length > 0 && (
              <span className="tabular text-[11px] font-mono text-[var(--text-secondary)]">
                {doneSteps}/{pb.steps.length} ({pct}%)
              </span>
            )}
          </div>
          {pb.steps.length > 0 && (
            <div className="h-1 rounded-full bg-[var(--hairline-strong)] overflow-hidden mb-2.5">
              <div
                className="h-full rounded-full transition-all duration-300 bg-[var(--text-primary)]/75"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
          <div className="flex flex-col gap-0.5">
            {pb.steps.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => toggleStep(st.id)}
                className="w-full flex items-start gap-2.5 text-left px-1.5 py-1.5 rounded-xl hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors"
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                    st.done
                      ? "bg-[var(--text-primary)] border-[var(--text-primary)] text-[var(--text-on-accent)]"
                      : "border-[var(--rim-bright)]"
                  }`}
                >
                  {st.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </span>
                <span
                  className={`text-[13px] leading-snug ${
                    st.done
                      ? "line-through text-[var(--text-muted)]"
                      : "text-[var(--text-primary)]"
                  }`}
                >
                  {st.text}
                </span>
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <input
              type="text"
              value={newStep}
              onChange={(e) => setNewStep(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) addStep();
              }}
              placeholder="添加一步…"
              className="flex-1 min-w-0 h-8 px-2.5 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--hairline-strong)]"
            />
            <Tooltip label="添加步骤" side="top">
              <button
                type="button"
                aria-label="添加步骤"
                onClick={addStep}
                className="h-8 w-8 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Reference Links & Local Paths */}
        {(pb.links.length > 0 || pb.local_paths.length > 0) && (
          <div className="pt-3 border-t border-[var(--hairline)] flex flex-col gap-1.5">
            {pb.links.map((l) => (
              <button
                key={l.url}
                type="button"
                onClick={() => api.openExternal(l.url)}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] text-left text-[12px] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0 truncate text-[var(--text-primary)]">
                  <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span className="truncate">{l.label}</span>
                </span>
                <ExternalLink className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </button>
            ))}
            {pb.local_paths.map((lp) => (
              <button
                key={lp}
                type="button"
                onClick={() => api.openExternal(lp)}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:bg-[var(--glass-surface-hover)] text-left text-[12px] font-mono cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0 truncate text-[var(--text-secondary)]">
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span className="truncate">{lp}</span>
                </span>
                <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              </button>
            ))}
          </div>
        )}

        {/* Copyable Command / Form Snippets */}
        {pb.copy_snippets.length > 0 && (
          <div className="pt-3 border-t border-[var(--hairline)] flex flex-col gap-1.5">
            {pb.copy_snippets.map((sn, i) => (
              <div
                key={`${sn.label}-${i}`}
                className="rounded-xl p-2.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)]"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <Terminal className="w-3 h-3" /> {sn.label}
                  </span>
                  <CopyPromptButton
                    text={sn.content}
                    label={COPY_BUTTON_META.taskSnippet.label}
                    summary={`${sn.label}（${COPY_BUTTON_META.taskSnippet.description}）`}
                    variant="ghost"
                    className="!h-6 !px-2 !text-[11px]"
                    onCopied={() => onCopySuccess(`已复制「${sn.label}」`)}
                    onError={onCopyError ?? onCopySuccess}
                  />
                </div>
                <code className="block text-[11px] font-mono text-[var(--text-primary)] break-all">
                  {sn.content}
                </code>
              </div>
            ))}
          </div>
        )}

        {/* Completion Note */}
        <div className="pt-3 border-t border-[var(--hairline)]">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[12px] font-medium text-[var(--text-muted)]">完成备注</span>
            <button
              type="button"
              onClick={() => onSaveNote(item.id, note)}
              className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              保存
            </button>
          </div>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记录完成结果、单号或后续说明…"
            className="w-full rounded-xl p-2.5 text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)] transition-colors"
          />
          <div className="mt-2">
            <CopyPromptButton
              text={handoffPrompt}
              label={COPY_BUTTON_META.taskHandoff.label}
              summary={COPY_BUTTON_META.taskHandoff.description}
              variant="subtle"
              icon={<Sparkles className="w-3.5 h-3.5 shrink-0" />}
              className="w-full"
              onCopied={() => onCopySuccess(COPY_BUTTON_META.taskHandoff.toast)}
              onError={onCopyError ?? onCopySuccess}
            />
          </div>
        </div>
      </div>
    </aside>
  );
}
