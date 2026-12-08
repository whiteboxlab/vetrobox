import { useEffect, useState } from "react";
import { CalendarClock, Check, ChevronDown, Flag, Plus, Repeat, X } from "lucide-react";
import type { CreateItemInput, Priority, ReminderTier } from "../lib/types";
import { deriveCreateInput } from "../lib/workbenchLogic";
import { CustomSelect } from "./CustomSelect";
import { Tooltip } from "./Tooltip";

interface CreateModalProps {
  open: boolean;
  defaultStartMs?: number | null;
  defaultEndMs?: number | null;
  defaultDaily?: boolean;
  defaultOngoing?: boolean;
  onClose: () => void;
  onSubmit: (input: CreateItemInput) => void;
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CreateModal({
  open,
  defaultStartMs,
  defaultEndMs,
  defaultDaily = false,
  defaultOngoing = false,
  onClose,
  onSubmit,
}: CreateModalProps) {
  const [title, setTitle] = useState("");
  // 3 clear human switches (replaces confusing 4-state enum wall & conflicting checkbox)
  const [hasTime, setHasTime] = useState(false);
  const [openEnded, setOpenEnded] = useState(false);
  const [isDaily, setIsDaily] = useState(false);
  const [isOngoing, setIsOngoing] = useState(false);
  const [putInToday, setPutInToday] = useState(true);

  const [priority, setPriority] = useState<Priority>("normal");
  const [remind, setRemind] = useState<ReminderTier>("bubble");
  const [startStr, setStartStr] = useState("");
  const [endStr, setEndStr] = useState("");
  const [dueStr, setDueStr] = useState("");
  const [dailyHhmm, setDailyHhmm] = useState("08:00");
  const [dailyMin, setDailyMin] = useState("30");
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
    setDueStr("");
    setPutInToday(true);
    setFormError(null);

    const nextHour = new Date();
    nextHour.setMinutes(0, 0, 0);
    nextHour.setHours(nextHour.getHours() + 1);

    if (defaultDaily) {
      setIsDaily(true);
      setIsOngoing(false);
      setHasTime(false);
      setOpenEnded(false);
      setStartStr("");
      setEndStr("");
    } else if (defaultOngoing) {
      setIsDaily(false);
      setIsOngoing(true);
      setHasTime(false);
      setOpenEnded(false);
      setStartStr(toLocalInput(Date.now()));
      setEndStr("");
    } else if (defaultStartMs) {
      setIsDaily(false);
      setIsOngoing(false);
      setHasTime(true);
      setOpenEnded(!defaultEndMs);
      setStartStr(toLocalInput(defaultStartMs));
      setEndStr(defaultEndMs ? toLocalInput(defaultEndMs) : "");
    } else {
      setIsDaily(false);
      setIsOngoing(false);
      setHasTime(false);
      setOpenEnded(false);
      setStartStr(toLocalInput(nextHour.getTime()));
      setEndStr(toLocalInput(nextHour.getTime() + 60 * 60_000));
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

  const toggleHasTime = () => {
    const next = !hasTime;
    setHasTime(next);
    if (next) {
      setIsDaily(false);
      setIsOngoing(false);
      if (!startStr) {
        const d = new Date();
        d.setMinutes(0, 0, 0);
        d.setHours(d.getHours() + 1);
        setStartStr(toLocalInput(d.getTime()));
        if (!openEnded) setEndStr(toLocalInput(d.getTime() + 60 * 60_000));
      }
    }
  };

  const toggleDaily = () => {
    const next = !isDaily;
    setIsDaily(next);
    if (next) {
      setHasTime(false);
      setIsOngoing(false);
    }
  };

  const toggleOngoing = () => {
    const next = !isOngoing;
    setIsOngoing(next);
    if (next) {
      setHasTime(false);
      setIsDaily(false);
      if (!startStr) setStartStr(toLocalInput(Date.now()));
    }
  };

  const applyQuickDuration = (mins: number) => {
    setOpenEnded(false);
    const baseMs = startStr ? new Date(startStr).getTime() : Date.now();
    const safeStart = Number.isFinite(baseMs) ? baseMs : Date.now();
    if (!startStr) setStartStr(toLocalInput(safeStart));
    setEndStr(toLocalInput(safeStart + mins * 60_000));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = deriveCreateInput(
      {
        title,
        hasTime,
        openEnded,
        isDaily,
        isOngoing,
        putInToday,
        priority,
        remind,
        startStr,
        endStr,
        dueStr,
        dailyHhmm,
        dailyMin,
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
            {isDaily ? "新建每日习惯" : isOngoing ? "新建长期事项" : "新建事项"}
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
          placeholder="想做什么？例如：下午评审、办理护照、英语精听"
          className="h-11 px-3.5 rounded-2xl text-[14px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--rim-bright)] focus:outline-none"
        />

        {formError && (
          <div className="px-3 py-1.5 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/40 text-[12px] text-[var(--text-primary)]">
            {formError}
          </div>
        )}

        {/* 3 Clear Natural Intent Switches */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={toggleHasTime}
            className={`rounded-xl px-3 py-2 text-left border transition-colors cursor-pointer flex items-center gap-2 ${
              hasTime
                ? "bg-[var(--accent-soft)] border-[var(--text-primary)] text-[var(--text-primary)]"
                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5 shrink-0" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold">安排时间</div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">定开始或起止</div>
            </div>
          </button>

          <button
            type="button"
            onClick={toggleDaily}
            className={`rounded-xl px-3 py-2 text-left border transition-colors cursor-pointer flex items-center gap-2 ${
              isDaily
                ? "bg-[var(--accent-soft)] border-[var(--text-primary)] text-[var(--text-primary)]"
                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <Repeat className="w-3.5 h-3.5 shrink-0" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold">每日重复</div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">每天自动重置</div>
            </div>
          </button>

          <button
            type="button"
            onClick={toggleOngoing}
            className={`rounded-xl px-3 py-2 text-left border transition-colors cursor-pointer flex items-center gap-2 ${
              isOngoing
                ? "bg-[var(--accent-soft)] border-[var(--text-primary)] text-[var(--text-primary)]"
                : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            <Flag className="w-3.5 h-3.5 shrink-0" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold">长期事项</div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">跨天持续跟进</div>
            </div>
          </button>
        </div>

        {/* Dynamic Fields Based on the 3 Switches */}
        {isDaily ? (
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">日常提醒时间</span>
              <input
                type="time"
                value={dailyHhmm}
                onChange={(e) => setDailyHhmm(e.target.value)}
                className="tabular h-9 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">预计用时（分钟）</span>
              <input
                type="number"
                min={5}
                max={480}
                value={dailyMin}
                onChange={(e) => setDailyMin(e.target.value)}
                className="tabular h-9 px-3 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)]"
              />
            </label>
          </div>
        ) : hasTime ? (
          <div className="flex flex-col gap-2.5 p-3 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex rounded-full p-0.5 bg-[var(--glass-sub-bg)] border border-[var(--hairline)]">
                <button
                  type="button"
                  onClick={() => setOpenEnded(false)}
                  className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer ${
                    !openEnded
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  固定起止
                </button>
                <button
                  type="button"
                  onClick={() => setOpenEnded(true)}
                  className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer ${
                    openEnded
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  只定开始 · 不限时长
                </button>
              </div>
              {!openEnded && (
                <div className="flex items-center gap-1">
                  {[30, 60, 120].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => applyQuickDuration(m)}
                      className="h-6 px-2 rounded-lg text-[11px] font-mono bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {m >= 60 ? `${m / 60}h` : `${m}m`}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className={`grid gap-2.5 ${openEnded ? "grid-cols-1" : "grid-cols-2"}`}>
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-muted)]">开始时间</span>
                <input
                  type="datetime-local"
                  value={startStr}
                  onChange={(e) => setStartStr(e.target.value)}
                  required
                  className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
                />
              </label>
              {!openEnded && (
                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="text-[var(--text-muted)]">结束时间</span>
                  <input
                    type="datetime-local"
                    value={endStr}
                    onChange={(e) => setEndStr(e.target.value)}
                    required
                    className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
                  />
                </label>
              )}
            </div>
          </div>
        ) : isOngoing ? (
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">开始日期</span>
              <input
                type="datetime-local"
                value={startStr}
                onChange={(e) => setStartStr(e.target.value)}
                className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">目标截止（可选）</span>
              <input
                type="datetime-local"
                value={dueStr}
                onChange={(e) => setDueStr(e.target.value)}
                className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
              />
            </label>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <label className="flex-1 min-w-[200px] flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">截止时间（可选）</span>
              <input
                type="datetime-local"
                value={dueStr}
                onChange={(e) => setDueStr(e.target.value)}
                className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
              />
            </label>
            <button
              type="button"
              role="checkbox"
              aria-checked={putInToday}
              onClick={() => setPutInToday((v) => !v)}
              className={`mt-4 h-9 px-3 rounded-xl border inline-flex items-center gap-2 text-[12px] font-medium cursor-pointer select-none transition-colors ${
                putInToday
                  ? "bg-[var(--glass-active-pill)] border-[var(--hairline-strong)] text-[var(--text-primary)]"
                  : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
              }`}
            >
              <span
                className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                  putInToday
                    ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--text-on-accent)]"
                    : "border-[var(--text-muted)] bg-transparent"
                }`}
              >
                {putInToday && <Check className="w-3 h-3 stroke-[3]" />}
              </span>
              <span>放进「今天要做」</span>
            </button>
          </div>
        )}

        {/* Metadata Dropdowns (zero native <select>) */}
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
                { value: "none", label: "静默不提醒" },
              ]}
            />
          </div>
        </div>

        <input
          type="text"
          value={tagsStr}
          onChange={(e) => setTagsStr(e.target.value)}
          placeholder="标签（可选，空格或逗号分隔，如 dev life）"
          className="h-9 px-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
        />

        {/* Collapsible Optional Playbook */}
        <button
          type="button"
          onClick={() => setShowDetail((v) => !v)}
          className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <span>添加说明、步骤或链接（可选）</span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${showDetail ? "rotate-180" : ""}`}
          />
        </button>

        {showDetail && (
          <div className="anim-fade-up flex flex-col gap-2.5 p-3 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
            <textarea
              rows={2}
              value={summaryMd}
              onChange={(e) => setSummaryMd(e.target.value)}
              placeholder="背景说明：为什么做、注意点…"
              className="w-full p-2.5 rounded-xl text-[12px] bg-[var(--glass-surface)] border border-[var(--hairline)] text-[var(--text-primary)]"
            />
            <textarea
              rows={3}
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              placeholder={"子步骤（每行一步）：\n打开官网注册\n确认收款方式"}
              className="w-full p-2.5 rounded-xl text-[12px] bg-[var(--glass-surface)] border border-[var(--hairline)] text-[var(--text-primary)]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={costNote}
                onChange={(e) => setCostNote(e.target.value)}
                placeholder="费用备注（如 ¥120 / $19）"
                className="h-8 px-2.5 rounded-xl text-[12px] bg-[var(--glass-surface)] border border-[var(--hairline)] text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                placeholder="链接（标题|https://...）"
                className="h-8 px-2.5 rounded-xl text-[12px] bg-[var(--glass-surface)] border border-[var(--hairline)] text-[var(--text-primary)]"
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-full text-[13px] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-9 px-5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 transition-opacity"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" /> 保存
          </button>
        </div>
      </form>
    </div>
  );
}
