import { useEffect, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import type { CreateItemInput, Priority, ReminderTier, TimeKind } from "../lib/types";
import { CustomSelect } from "./CustomSelect";
import { Tooltip } from "./Tooltip";

interface CreateModalProps {
  open: boolean;
  defaultStartMs?: number | null;
  defaultEndMs?: number | null;
  defaultDaily?: boolean;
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
  onClose,
  onSubmit,
}: CreateModalProps) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<TimeKind>("fixed");
  const [priority, setPriority] = useState<Priority>("normal");
  const [agent, setAgent] = useState("manual");
  const [remind, setRemind] = useState<ReminderTier>("bubble");
  const [isDaily, setIsDaily] = useState(false);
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

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setPriority("normal");
    setAgent("manual");
    setRemind("bubble");
    setIsDaily(defaultDaily);
    setTagsStr("");
    setShowDetail(false);
    setSummaryMd("");
    setStepsText("");
    setLinkText("");
    setCostNote("");
    if (defaultStartMs) {
      setKind(defaultEndMs ? "fixed" : "open_day");
      setStartStr(toLocalInput(defaultStartMs));
      setEndStr(defaultEndMs ? toLocalInput(defaultEndMs) : "");
    } else if (defaultDaily) {
      setKind("fixed");
      setStartStr("");
      setEndStr("");
    } else {
      const now = new Date();
      now.setMinutes(0, 0, 0);
      now.setHours(now.getHours() + 1);
      setKind("fixed");
      setStartStr(toLocalInput(now.getTime()));
      setEndStr(toLocalInput(now.getTime() + 60 * 60_000));
    }
    setDueStr("");
  }, [open, defaultStartMs, defaultEndMs, defaultDaily]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const startMs = startStr ? new Date(startStr).getTime() : null;
    const endMs = endStr ? new Date(endStr).getTime() : null;
    const dueMs = dueStr ? new Date(dueStr).getTime() : null;
    const steps = stepsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text, i) => ({ id: `st-${Date.now()}-${i}`, text, done: false }));
    const links = linkText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const [label, url] = line.includes("|") ? line.split("|", 2) : [line, line];
        return { label: label.trim(), url: url.trim() };
      });
    const hasPb = Boolean(summaryMd.trim() || steps.length || links.length || costNote.trim());
    onSubmit({
      title: title.trim(),
      time_kind: kind,
      priority,
      tags: tagsStr
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean),
      start_at: isDaily ? null : kind === "ongoing" ? startMs ?? Date.now() : kind === "inbox" ? null : startMs,
      end_at: isDaily ? null : kind === "fixed" ? endMs : null,
      due_at: dueMs,
      planned_min: isDaily ? Math.max(5, Number(dailyMin) || 30) : undefined,
      is_daily: isDaily,
      recurrence: isDaily
        ? {
            weekday_mask: 127,
            start_hhmm: dailyHhmm || null,
            duration_min: Math.max(5, Number(dailyMin) || 30),
          }
        : null,
      reminder_tier: remind,
      source: { agent },
      playbook: hasPb
        ? {
            summary_md: summaryMd.trim(),
            steps,
            links,
            local_paths: [],
            copy_snippets: [],
            cost_note: costNote.trim() || null,
            materials: [],
          }
        : null,
    });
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
        className="lg-popover anim-fade-up w-full max-w-[540px] max-h-[88vh] rounded-[24px] p-5 flex flex-col gap-3.5 overflow-y-auto glass-scroll"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold m-0">
            {isDaily ? "新建每日习惯" : "新建任务"}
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
          onChange={(e) => setTitle(e.target.value)}
          placeholder="任务名称，例如：办理护照、下午评审、缴费"
          className="h-11 px-3.5 rounded-2xl text-[14px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />

        {/* 4-State Time Selector */}
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { k: "fixed", t: "固定时段", s: "起止时间" },
              { k: "open_day", t: "当天开始", s: "不限结束" },
              { k: "ongoing", t: "长期跟进", s: "持续多天" },
              { k: "inbox", t: "待办清单", s: "暂不排期" },
            ] as const
          ).map((o) => (
            <button
              key={o.k}
              type="button"
              onClick={() => setKind(o.k)}
              className={`rounded-xl px-2 py-2 text-center border transition-all cursor-pointer ${
                kind === o.k
                  ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                  : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
              }`}
            >
              <div className="text-[12px] font-semibold">{o.t}</div>
              <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{o.s}</div>
            </button>
          ))}
        </div>

        {/* Daily toggle */}
        <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isDaily}
            onChange={(e) => setIsDaily(e.target.checked)}
            className="accent-[var(--accent)] w-4 h-4 rounded"
          />
          <span>设为每日习惯（每天固定时间重置，未完成会保留待确认）</span>
        </label>

        {/* Time Fields */}
        {isDaily ? (
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-muted)]">提醒时间</span>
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
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            {kind !== "inbox" && (
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-muted)]">开始时间</span>
                <input
                  type="datetime-local"
                  value={startStr}
                  onChange={(e) => setStartStr(e.target.value)}
                  required={kind === "fixed" || kind === "open_day"}
                  className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
                />
              </label>
            )}
            {kind === "fixed" && (
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-muted)]">结束时间</span>
                <input
                  type="datetime-local"
                  value={endStr}
                  onChange={(e) => setEndStr(e.target.value)}
                  required
                  className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
                />
              </label>
            )}
            <label className={`flex flex-col gap-1 text-[12px] ${kind === "inbox" ? "col-span-2" : ""}`}>
              <span className="text-[var(--text-muted)]">截止时间（可选）</span>
              <input
                type="datetime-local"
                value={dueStr}
                onChange={(e) => setDueStr(e.target.value)}
                className="tabular h-9 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] text-[12px]"
              />
            </label>
          </div>
        )}

        {/* Metadata Dropdowns (zero native <select>!) */}
        <div className="grid grid-cols-3 gap-2">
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
                { value: "high", label: "高优", dot: "#C7A26B" },
                { value: "critical", label: "紧急", dot: "#CC767E" },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="text-[var(--text-muted)]">来源</span>
            <CustomSelect
              ariaLabel="来源"
              compact
              value={agent}
              onChange={setAgent}
              options={[
                { value: "manual", label: "手动", dot: "#8E94A0" },
                { value: "claude", label: "Claude", dot: "#B89B72" },
                { value: "deepseek", label: "DeepSeek", dot: "#7B95B2" },
                { value: "gemini", label: "Gemini", dot: "#968DB0" },
                { value: "gpt", label: "GPT", dot: "#7CA193" },
                { value: "codex", label: "Codex", dot: "#7CA193" },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="text-[var(--text-muted)]">提醒级别</span>
            <CustomSelect
              ariaLabel="提醒级别"
              compact
              value={remind}
              onChange={setRemind}
              options={[
                { value: "bubble", label: "桌宠气泡" },
                { value: "portrait_card", label: "弹窗提醒" },
                { value: "none", label: "不提醒" },
              ]}
            />
          </div>
        </div>

        <input
          type="text"
          value={tagsStr}
          onChange={(e) => setTagsStr(e.target.value)}
          placeholder="标签（可选，空格或逗号分隔，如 dev finance life）"
          className="h-9 px-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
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
              placeholder={"子步骤（每行一步）：\n打开官网注册\n绑定收款方式"}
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
