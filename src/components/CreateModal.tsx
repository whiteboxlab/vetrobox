import { useEffect, useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight, Flag, Plus, Repeat, Sparkles, X } from "lucide-react";
import type { CreateItemInput, Priority, ReminderTier, TaskEffort } from "../lib/types";
import { deriveCreateInput, type CreateBucket } from "../lib/workbenchLogic";
import { defaultTodayDueMs, toLocalDateTimeInput } from "../lib/dateUtils";
import { CustomSelect } from "./CustomSelect";
import { GlassDateTimePicker, GlassDurationInput, GlassTimePicker } from "./GlassPickers";
import { Tooltip } from "./Tooltip";

interface CreateModalProps {
  open: boolean;
  defaultStartMs?: number | null;
  defaultEndMs?: number | null;
  defaultDaily?: boolean;
  defaultOngoing?: boolean;
  aiConnected?: boolean;
  onOpenAiSettings?: () => void;
  onClose: () => void;
  onSubmit: (input: CreateItemInput) => void;
}

export function CreateModal({
  open,
  defaultStartMs,
  defaultEndMs,
  defaultDaily = false,
  defaultOngoing = false,
  aiConnected = false,
  onOpenAiSettings,
  onClose,
  onSubmit,
}: CreateModalProps) {
  const [title, setTitle] = useState("");
  const [bucket, setBucket] = useState<CreateBucket>("todo");
  const [customStart, setCustomStart] = useState(false);
  const [startStr, setStartStr] = useState("");
  const [dueStr, setDueStr] = useState("");
  const [dailyHhmm, setDailyHhmm] = useState("");
  const [dailyMin, setDailyMin] = useState("");
  const [effort, setEffort] = useState<TaskEffort>("short");

  const [priority, setPriority] = useState<Priority>("normal");
  const [remind, setRemind] = useState<ReminderTier>("bubble");
  const [tagsStr, setTagsStr] = useState("");
  const [showDetail, setShowDetail] = useState(false);
  const [summaryMd, setSummaryMd] = useState("");
  const [stepsText, setStepsText] = useState("");
  const [linkText, setLinkText] = useState("");
  const [costNote, setCostNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setPriority("normal");
    setRemind("bubble");
    setTagsStr("");
    setShowDetail(false);
    setSummaryMd("");
    setStepsText("");
    setLinkText("");
    setCostNote("");
    setFormError(null);

    const now = Date.now();
    if (defaultDaily) {
      setBucket("daily");
      setDailyHhmm("");
      setDailyMin("");
      setCustomStart(false);
      setStartStr("");
      setDueStr("");
    } else if (defaultOngoing) {
      setBucket("untimed");
      setEffort("long");
      setDailyHhmm("");
      setDailyMin("");
      setCustomStart(false);
      setStartStr("");
      setDueStr("");
    } else {
      setBucket("todo");
      setEffort("short");
      setDailyHhmm("");
      setDailyMin("");
      const isFuture = defaultStartMs != null && defaultStartMs > now + 10 * 60_000;
      setCustomStart(isFuture);
      setStartStr(defaultStartMs ? toLocalDateTimeInput(defaultStartMs) : toLocalDateTimeInput(now + 3_600_000));
      setDueStr(
        defaultEndMs
          ? toLocalDateTimeInput(defaultEndMs)
          : defaultStartMs
            ? toLocalDateTimeInput(defaultStartMs + 60 * 60_000)
            : toLocalDateTimeInput(defaultTodayDueMs(now)),
      );
    }
  }, [open, defaultStartMs, defaultEndMs, defaultDaily, defaultOngoing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const applyQuickDueOffset = (hours: number) => {
    const base = customStart && startStr ? new Date(startStr).getTime() : Date.now();
    const safe = Number.isFinite(base) ? base : Date.now();
    setDueStr(toLocalDateTimeInput(safe + hours * 3_600_000));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = deriveCreateInput(
      {
        title,
        bucket,
        customStart,
        startStr,
        dueStr,
        dailyHhmm,
        dailyMin,
        effort,
        priority,
        remind,
        tagsStr,
        summaryMd,
        stepsText,
        linkText,
        costNote,
      },
      Date.now(),
    );
    if (!res.ok) {
      setFormError(res.error);
      return;
    }
    setFormError(null);
    onSubmit(res.input);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[900] flex items-center justify-center p-4 bg-black/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="lg-popover anim-fade-up w-full max-w-[520px] max-h-[88vh] rounded-[24px] p-5 flex flex-col gap-3.5 overflow-y-auto glass-scroll"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold m-0 text-[var(--text-primary)]">
            {bucket === "daily" ? "新建每日任务" : bucket === "untimed" ? "新建不限时任务" : "新建待办任务"}
          </h2>
          <Tooltip label="关闭 (Esc)" side="left">
            <button
              type="button"
              aria-label="关闭弹窗"
              onClick={onClose}
              className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        <input
          autoFocus
          required
          type="text"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (formError) setFormError(null);
          }}
          placeholder="任务名称"
          className="h-11 px-3.5 rounded-2xl text-[14px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--rim-bright)] focus:outline-none"
        />

        {formError && (
          <div className="px-3 py-1.5 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/40 text-[12px] text-[var(--text-primary)]">
            {formError}
          </div>
        )}

        {/* 3 Clean Workspace Buckets */}
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { k: "todo", label: "待办任务", sub: "有截止时间", icon: CalendarClock },
              { k: "daily", label: "每日任务", sub: "每日重置", icon: Repeat },
              { k: "untimed", label: "不限时任务", sub: "无截止限制", icon: Flag },
            ] as const
          ).map(({ k, label, sub, icon: Icon }) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setBucket(k);
                setFormError(null);
              }}
              className={`rounded-xl px-3 py-2 text-left border transition-colors cursor-pointer flex items-center gap-2 ${
                bucket === k
                  ? "bg-[var(--accent-soft)] border-[var(--text-primary)] text-[var(--text-primary)]"
                  : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <div className="min-w-0">
                <div className="text-[12px] font-semibold">{label}</div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">{sub}</div>
              </div>
            </button>
          ))}
        </div>

        {/* Dynamic Fields per Bucket */}
        {bucket === "todo" ? (
          <div className="flex flex-col gap-2.5 p-3 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-sub-bg)] border border-[var(--hairline)]">
                <button
                  type="button"
                  onClick={() => setCustomStart(false)}
                  className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer ${
                    !customStart
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  从现在开始
                </button>
                <button
                  type="button"
                  onClick={() => setCustomStart(true)}
                  className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer ${
                    customStart
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  指定未来开始
                </button>
              </div>
              <div className="flex items-center gap-1">
                {[
                  { h: 2, label: "+2h" },
                  { h: 24, label: "+1天" },
                  { h: 72, label: "+3天" },
                ].map((opt) => (
                  <button
                    key={opt.h}
                    type="button"
                    onClick={() => applyQuickDueOffset(opt.h)}
                    className="h-6 px-2 rounded-lg text-[11px] font-mono bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={`grid gap-2.5 ${customStart ? "grid-cols-2" : "grid-cols-1"}`}>
              {customStart && (
                <div className="flex flex-col gap-1 text-[12px]">
                  <span className="text-[var(--text-muted)]">开始时间</span>
                  <GlassDateTimePicker
                    ariaLabel="开始时间"
                    value={startStr}
                    onChange={(nextStart) => {
                      setStartStr(nextStart);
                      if (formError) setFormError(null);
                      const sMs = nextStart ? new Date(nextStart).getTime() : NaN;
                      const dMs = dueStr ? new Date(dueStr).getTime() : NaN;
                      if (Number.isFinite(sMs) && (!Number.isFinite(dMs) || dMs <= sMs)) {
                        setDueStr(toLocalDateTimeInput(sMs + 60 * 60_000));
                      }
                    }}
                  />
                </div>
              )}
              <div className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-muted)]">截止时间</span>
                <GlassDateTimePicker
                  ariaLabel="截止时间"
                  value={dueStr}
                  onChange={(nextDue) => {
                    setDueStr(nextDue);
                    if (formError) setFormError(null);
                  }}
                />
              </div>
            </div>
          </div>
        ) : bucket === "daily" ? (
          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">开始时间（可留空）</span>
              <GlassTimePicker
                ariaLabel="每日开始时间"
                value={dailyHhmm}
                onChange={setDailyHhmm}
                clearable
                placeholder="不限时间"
                clearLabel="不限时间"
              />
            </div>
            <div className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">预计用时（可留空）</span>
              <GlassDurationInput
                ariaLabel="预计用时"
                value={dailyMin}
                onChange={setDailyMin}
                clearable
                placeholder="不设时长"
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { k: "short", title: "短期任务", sub: "随手一次办完" },
                { k: "long", title: "长期任务", sub: "多步骤跨天推进" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.k}
                type="button"
                onClick={() => setEffort(opt.k)}
                className={`rounded-xl px-3 py-2 text-left border transition-colors cursor-pointer ${
                  effort === opt.k
                    ? "bg-[var(--accent-soft)] border-[var(--text-primary)] text-[var(--text-primary)]"
                    : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <div className="text-[12px] font-semibold">{opt.title}</div>
                <div className="text-[11px] text-[var(--text-muted)]">{opt.sub}</div>
              </button>
            ))}
          </div>
        )}

        {/* Priority & Reminder */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="text-[var(--text-muted)]">优先级</span>
            <CustomSelect
              ariaLabel="优先级"
              compact
              value={priority}
              onChange={setPriority}
              options={[
                { value: "low", label: "低优", dot: "#8E94A0" },
                { value: "normal", label: "常规", dot: "#7B95B2" },
                { value: "high", label: "高优", dot: "#F5B951" },
                { value: "critical", label: "紧急", dot: "#FF6B57" },
              ]}
            />
          </div>
          {bucket !== "untimed" && (
            <div className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">提醒方式</span>
              <CustomSelect
                ariaLabel="提醒方式"
                compact
                value={remind}
                onChange={setRemind}
                options={[
                  { value: "bubble", label: "桌宠气泡" },
                  { value: "portrait_card", label: "强弹窗提醒" },
                  { value: "none", label: "静默" },
                ]}
              />
            </div>
          )}
        </div>

        <input
          type="text"
          value={tagsStr}
          onChange={(e) => setTagsStr(e.target.value)}
          placeholder="标签（可选）"
          className="h-9 px-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
        />

        {/* Collapsible Playbook */}
        <button
          type="button"
          onClick={() => setShowDetail((v) => !v)}
          className="self-start inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${showDetail ? "rotate-180" : ""}`}
          />
          <span>{showDetail ? "收起详情" : "补充说明、步骤或链接"}</span>
        </button>

        {showDetail && (
          <div className="flex flex-col gap-2.5 p-3 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <textarea
              rows={2}
              value={summaryMd}
              onChange={(e) => setSummaryMd(e.target.value)}
              placeholder="执行说明（支持 Markdown）"
              className="resize-none rounded-xl p-2.5 text-[12px] bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
            />
            <textarea
              rows={2}
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              placeholder="分步清单（每行一步）"
              className="resize-none rounded-xl p-2.5 text-[12px] bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                placeholder="链接：名称|https://..."
                className="h-8.5 px-2.5 rounded-xl text-[12px] bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <input
                type="text"
                value={costNote}
                onChange={(e) => setCostNote(e.target.value)}
                placeholder="费用备注（可选）"
                className="h-8.5 px-2.5 rounded-xl text-[12px] bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
            </div>
          </div>
        )}

        {onOpenAiSettings && (
          <div
            data-testid="create-ai-hint"
            className="flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]"
          >
            <div className="flex items-center gap-2 min-w-0 text-[12px] text-[var(--text-secondary)]">
              <Sparkles className="w-3.5 h-3.5 shrink-0 text-[var(--text-primary)] opacity-80" />
              <span className="truncate">
                {aiConnected
                  ? "手动建任务太麻烦？已接入 AI，下次直接让它帮你建"
                  : "手动建任务太麻烦？接入 AI，下次直接让它帮你建"}
              </span>
            </div>
            <button
              type="button"
              data-testid="create-ai-hint-action"
              onClick={() => {
                onClose();
                onOpenAiSettings();
              }}
              className="shrink-0 inline-flex items-center gap-0.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-[var(--text-primary)] bg-[var(--accent-soft)] border border-[var(--hairline-strong)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{aiConnected ? "管理接入" : "去设置接入"}</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-full text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-9 px-5 rounded-full text-[12.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> 创建
          </button>
        </div>
      </form>
    </div>
  );
}
