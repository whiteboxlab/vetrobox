import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  CalendarClock,
  Check,
  Lightbulb,
  Pin,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Idea, TaskEffort, TimeKind } from "../lib/types";
import { getAgentStyle, isAiAgent } from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface IdeaDrawerProps {
  open: boolean;
  ideas: Idea[];
  onClose: () => void;
  onCreateIdea: (content: string) => Promise<void>;
  onUpdateIdea: (id: string, patch: { content?: string; pinned?: boolean }) => Promise<void>;
  onDeleteIdea: (id: string) => Promise<void>;
  onPromoteIdea: (
    id: string,
    targetKind: TimeKind,
    effort?: TaskEffort,
    dueAt?: number | null,
  ) => Promise<void>;
}

function formatIdeaAgo(tsMs: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (sec < 60) return "刚刚";
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m 前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h 前`;
  return `${Math.floor(h / 24)}天前`;
}

export function IdeaDrawer({
  open,
  ideas,
  onClose,
  onCreateIdea,
  onUpdateIdea,
  onDeleteIdea,
  onPromoteIdea,
}: IdeaDrawerProps) {
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setEditingId(null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = [...ideas].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at,
    );
    if (!q) return list;
    return list.filter(
      (i) =>
        i.content.toLowerCase().includes(q) ||
        i.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [ideas, search]);

  if (!open) return null;

  const submitDraft = async () => {
    const clean = draft.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onCreateIdea(clean);
      setDraft("");
    } finally {
      setBusy(false);
    }
  };

  const commitEdit = async (id: string) => {
    const clean = editText.trim();
    if (!clean) {
      setEditingId(null);
      return;
    }
    await onUpdateIdea(id, { content: clean });
    setEditingId(null);
  };

  const endOfTodayMs = () => {
    const d = new Date();
    d.setHours(23, 59, 0, 0);
    const ms = d.getTime();
    return ms > Date.now() + 15 * 60_000 ? ms : Date.now() + 4 * 3_600_000;
  };

  return (
    <div
      className="fixed inset-0 z-[880] flex items-center justify-center p-4 bg-black/45"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lg-popover anim-fade-up w-full max-w-[580px] max-h-[82vh] rounded-[24px] p-5 flex flex-col gap-3.5 overflow-hidden">
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Lightbulb className="w-4 h-4 text-[var(--warn)]" />
            <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)] m-0">
              灵感
            </h2>
            <span className="text-[12px] text-[var(--text-muted)] tabular">
              {ideas.length}
            </span>
          </div>
          <Tooltip label="关闭 (Esc)" side="left">
            <button
              type="button"
              aria-label="关闭灵感"
              onClick={onClose}
              className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        {/* Fast capture */}
        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitDraft();
              }
            }}
            placeholder="记一条灵感，回车保存…"
            className="flex-1 min-w-0 h-10 px-3.5 rounded-2xl text-[13px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
          />
          <button
            type="button"
            disabled={busy || !draft.trim()}
            onClick={() => void submitDraft()}
            className="h-10 px-4 rounded-2xl text-[12.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer whitespace-nowrap"
          >
            记下
          </button>
        </div>

        {ideas.length > 4 && (
          <div className="relative shrink-0">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索灵感…"
              className="w-full h-8.5 pl-8.5 pr-3 rounded-xl text-[12px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
            />
          </div>
        )}

        <div className="flex-1 min-h-[160px] overflow-y-auto glass-scroll flex flex-col gap-2 pr-0.5">
          {filtered.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-10 text-[12.5px] text-[var(--text-muted)]">
              {search.trim() ? "没有匹配的灵感" : "还没有灵感，随时敲一行记下来"}
            </div>
          ) : (
            filtered.map((idea) => {
              const isEditing = editingId === idea.id;
              const showAg = isAiAgent(idea.source_agent);
              const ag = showAg ? getAgentStyle(idea.source_agent) : null;
              return (
                <div
                  key={idea.id}
                  className="group rounded-2xl px-3.5 py-2.5 bg-[var(--glass-sub-bg)] border border-[var(--hairline-strong)] flex items-start justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          autoFocus
                          type="text"
                          value={editText}
                          onChange={(e) => setEditText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void commitEdit(idea.id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          className="flex-1 min-w-0 h-8 px-2.5 rounded-lg text-[12.5px] bg-[var(--glass-surface)] border border-[var(--rim-bright)] text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void commitEdit(idea.id)}
                          className="h-8 px-2.5 rounded-lg text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] cursor-pointer inline-flex items-center gap-1"
                        >
                          <Check className="w-3 h-3" /> 保存
                        </button>
                      </div>
                    ) : (
                      <div
                        onClick={() => {
                          setEditingId(idea.id);
                          setEditText(idea.content);
                        }}
                        className="text-[13px] leading-[1.48] text-[var(--text-primary)] break-words cursor-text"
                      >
                        {idea.content}
                      </div>
                    )}
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)] tabular">
                      <span>{formatIdeaAgo(idea.created_at)}</span>
                      {ag && <span className="font-mono">{ag.short}</span>}
                      {idea.pinned && <span className="text-[var(--warn)]">置顶</span>}
                    </div>
                  </div>

                  {!isEditing && (
                    <div className="flex items-center gap-1 shrink-0 opacity-75 group-hover:opacity-100 transition-opacity">
                      <Tooltip label={idea.pinned ? "取消置顶" : "置顶"} side="top">
                        <button
                          type="button"
                          aria-label={idea.pinned ? "取消置顶" : "置顶"}
                          onClick={() => void onUpdateIdea(idea.id, { pinned: !idea.pinned })}
                          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center cursor-pointer transition-colors ${
                            idea.pinned
                              ? "text-[var(--warn)] bg-[var(--warn-soft)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                          }`}
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                      <Tooltip label="转为不限时短任务" side="top">
                        <button
                          type="button"
                          aria-label="转为不限时短任务"
                          onClick={() => void onPromoteIdea(idea.id, "untimed", "short", null)}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                      <Tooltip label="转为今日待办" side="top">
                        <button
                          type="button"
                          aria-label="转为今日待办"
                          onClick={() => void onPromoteIdea(idea.id, "todo", "short", endOfTodayMs())}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                        >
                          <CalendarClock className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                      <Tooltip label="删除" side="top">
                        <button
                          type="button"
                          aria-label="删除灵感"
                          onClick={() => void onDeleteIdea(idea.id)}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
