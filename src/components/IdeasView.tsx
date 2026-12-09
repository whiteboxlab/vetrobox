import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Clock,
  Layers,
  Lightbulb,
  Pin,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { Idea, TaskEffort, TimeKind, UpdateIdeaInput } from "../lib/types";
import { formatRelativeAgo } from "../lib/dateUtils";
import { AgentBadge } from "./AgentBadge";
import {
  MAX_TAGS_PER_IDEA,
  addTagsToList,
  collectTagFacets,
  extractInlineTags,
  filterIdeas,
  parseTagsInput,
  removeTagFromList,
} from "../lib/ideaLogic";
import { Tooltip } from "./Tooltip";

export interface IdeasViewProps {
  ideas: Idea[];
  onBack: () => void;
  onCreateIdea: (content: string, tags?: string[]) => Promise<void>;
  onUpdateIdea: (id: string, patch: UpdateIdeaInput) => Promise<void>;
  onDeleteIdea: (id: string) => Promise<void>;
  onPromoteIdea: (id: string, kind: TimeKind, effort?: TaskEffort) => Promise<void>;
  onError?: (msg: string) => void;
}

function toErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  return fallback;
}

export function IdeasView({
  ideas,
  onBack,
  onCreateIdea,
  onUpdateIdea,
  onDeleteIdea,
  onPromoteIdea,
  onError,
}: IdeasViewProps) {
  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [creating, setCreating] = useState(false);

  // Inline content editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const cancelEditRef = useRef(false);

  // Inline tag adding state per card
  const [addingTagId, setAddingTagId] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState("");
  const cancelTagRef = useRef(false);

  // Per-card busy state & visible error feedback
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const reportError = (err: unknown, fallback: string) => {
    const msg = toErrorMessage(err, fallback);
    setErrorMsg(msg);
    onError?.(msg);
  };

  const activeCount = useMemo(
    () => ideas.filter((i) => !i.deleted_at).length,
    [ideas],
  );

  const tagFacets = useMemo(() => collectTagFacets(ideas), [ideas]);

  // If the currently selected tag no longer exists on any idea, clear the filter gracefully
  const effectiveActiveTag = useMemo(() => {
    if (!activeTag) return null;
    const key = activeTag.toLowerCase();
    return tagFacets.some((f) => f.tag.toLowerCase() === key) ? activeTag : null;
  }, [activeTag, tagFacets]);

  const filteredIdeas = useMemo(
    () => filterIdeas(ideas, { query: search, activeTag: effectiveActiveTag }),
    [ideas, search, effectiveActiveTag],
  );

  const handleCreate = async () => {
    if (creating) return;
    const parsed = extractInlineTags(draft);
    const cleanContent = parsed.content.trim();
    if (!cleanContent) return;

    const mergedTags = addTagsToList(parsed.tags, parseTagsInput(draftTags));
    setCreating(true);
    setErrorMsg(null);
    try {
      await onCreateIdea(cleanContent, mergedTags.length > 0 ? mergedTags : undefined);
      setDraft("");
      setDraftTags("");
    } catch (err) {
      reportError(err, "新建灵感失败");
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (idea: Idea) => {
    cancelEditRef.current = false;
    setEditingId(idea.id);
    setEditText(idea.content);
  };

  const commitEdit = async (idea: Idea) => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingId(null);
      return;
    }
    const clean = editText.trim();
    setEditingId(null);
    if (!clean || clean === idea.content.trim()) return;

    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onUpdateIdea(idea.id, { content: clean });
    } catch (err) {
      reportError(err, "保存灵感内容失败");
    } finally {
      setBusyId(null);
    }
  };

  const commitAddTag = async (idea: Idea) => {
    if (cancelTagRef.current) {
      cancelTagRef.current = false;
      setAddingTagId(null);
      setTagInput("");
      return;
    }
    const raw = tagInput;
    setAddingTagId(null);
    setTagInput("");

    const nextTags = addTagsToList(idea.tags, raw);
    if (
      nextTags.length === idea.tags.length &&
      nextTags.every((t, idx) => t === idea.tags[idx])
    ) {
      return;
    }

    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onUpdateIdea(idea.id, { tags: nextTags });
    } catch (err) {
      reportError(err, "添加标签失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveTag = async (idea: Idea, targetTag: string) => {
    const nextTags = removeTagFromList(idea.tags, targetTag);
    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onUpdateIdea(idea.id, { tags: nextTags });
    } catch (err) {
      reportError(err, "删除标签失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (idea: Idea) => {
    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onUpdateIdea(idea.id, { pinned: !idea.pinned });
    } catch (err) {
      reportError(err, idea.pinned ? "取消置顶失败" : "置顶失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (idea: Idea) => {
    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onDeleteIdea(idea.id);
    } catch (err) {
      reportError(err, "删除灵感失败");
    } finally {
      setBusyId(null);
    }
  };

  const handlePromote = async (idea: Idea, kind: TimeKind, effort?: TaskEffort) => {
    setBusyId(idea.id);
    setErrorMsg(null);
    try {
      await onPromoteIdea(idea.id, kind, effort);
    } catch (err) {
      reportError(err, "转为任务失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      data-glass-region="ideas"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] p-5 flex flex-col gap-3.5 overflow-hidden"
    >
      {/* Top Header: Back + Title + Search */}
      <div className="relative z-10 pb-3 border-b border-[var(--hairline)] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Tooltip label="返回" side="bottom">
            <button
              type="button"
              aria-label="返回"
              onClick={onBack}
              className="w-8 h-8 rounded-xl inline-flex items-center justify-center bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          </Tooltip>
          <div className="min-w-0">
            <h1 className="text-[18px] font-bold tracking-tight m-0 flex items-center gap-2 text-[var(--text-primary)]">
              <Lightbulb className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
              <span>灵感</span>
              <span className="tabular text-[12px] font-medium px-2 py-0.5 rounded-full bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                {activeCount}
              </span>
            </h1>
          </div>
        </div>

        {/* Search input */}
        <div className="relative w-full sm:w-[260px] shrink-0">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索内容或标签…"
            aria-label="搜索灵感"
            className="w-full h-9 pl-8.5 pr-8 rounded-xl text-[12.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
          />
          {search && (
            <Tooltip label="清空搜索" side="bottom">
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearch("")}
                className="w-6 h-6 rounded-lg absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Quick Create Bar */}
      <div className="relative z-10 flex items-center gap-2 flex-wrap sm:flex-nowrap shrink-0">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleCreate();
            }
          }}
          placeholder="记一条灵感，支持 #标签，回车保存…"
          aria-label="新建灵感内容"
          className="flex-1 min-w-[200px] h-10 px-3.5 rounded-2xl text-[13px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
        />
        <div className="relative w-full sm:w-[170px] shrink-0">
          <Tag className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={draftTags}
            onChange={(e) => setDraftTags(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleCreate();
              }
            }}
            placeholder="标签（空格或逗号分隔）"
            aria-label="新建灵感标签"
            className="w-full h-10 pl-8.5 pr-3 rounded-2xl text-[12.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--rim-bright)]"
          />
        </div>
        <button
          type="button"
          disabled={creating || !draft.trim()}
          onClick={() => void handleCreate()}
          className="h-10 px-4 rounded-2xl text-[12.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          记下
        </button>
      </div>

      {/* Tag Filter Strip */}
      {tagFacets.length > 0 && (
        <div className="relative z-10 flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            onClick={() => setActiveTag(null)}
            className={`h-7 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
              effectiveActiveTag === null
                ? "bg-[var(--accent-soft)] text-[var(--text-primary)] border border-[var(--accent)]/40"
                : "bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] border border-[var(--hairline)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
            }`}
          >
            全部
          </button>
          {tagFacets.map((facet) => {
            const selected =
              effectiveActiveTag !== null &&
              effectiveActiveTag.toLowerCase() === facet.tag.toLowerCase();
            return (
              <button
                key={facet.tag.toLowerCase()}
                type="button"
                onClick={() => setActiveTag(selected ? null : facet.tag)}
                className={`h-7 px-2.5 rounded-full text-[12px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                  selected
                    ? "bg-[var(--accent-soft)] text-[var(--text-primary)] border border-[var(--accent)]/40"
                    : "bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] border border-[var(--hairline)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <span>#{facet.tag}</span>
                <span className="tabular text-[11px] text-[var(--text-muted)]">{facet.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Visible Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="relative z-10 shrink-0 rounded-xl px-3.5 py-2 bg-[var(--danger-soft,rgba(239,68,68,0.14))] border border-[var(--danger)]/40 text-[12.5px] text-[var(--text-primary)] flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-[var(--danger)] shrink-0" />
            <span className="truncate">{errorMsg}</span>
          </span>
          <Tooltip label="关闭提示" side="left">
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => setErrorMsg(null)}
              className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        </div>
      )}

      {/* Main Two-Column Card Stream */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll pr-0.5">
        {filteredIdeas.length === 0 ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center gap-2 text-center py-12">
            <Lightbulb className="w-7 h-7 text-[var(--text-muted)] opacity-60" />
            <p className="text-[13px] text-[var(--text-muted)] m-0">
              {search.trim() || effectiveActiveTag
                ? "没有符合条件的灵感"
                : "还没有灵感，想到什么先记下来"}
            </p>
            {(search.trim() || effectiveActiveTag) && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setActiveTag(null);
                }}
                className="mt-1 h-7 px-3 rounded-full text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                清除筛选
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start pb-1">
            {filteredIdeas.map((idea) => {
              const isEditing = editingId === idea.id;
              const isAddingTag = addingTagId === idea.id;
              const isBusy = busyId === idea.id;
              const canAddMoreTags = (idea.tags?.length ?? 0) < MAX_TAGS_PER_IDEA;

              return (
                <article
                  key={idea.id}
                  className={`group lg-card rounded-[18px] p-4 flex flex-col gap-3 transition-opacity ${
                    isBusy ? "opacity-65 pointer-events-none" : ""
                  }`}
                >
                  {/* Content (click to inline edit) */}
                  <div className="min-w-0">
                    {isEditing ? (
                      <textarea
                        autoFocus
                        rows={3}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        onBlur={() => void commitEdit(idea)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            cancelEditRef.current = true;
                            setEditingId(null);
                            return;
                          }
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void commitEdit(idea);
                          }
                        }}
                        aria-label="编辑灵感内容"
                        className="w-full resize-none rounded-xl px-3 py-2 text-[13.5px] leading-[1.55] bg-[var(--glass-surface-soft)] border border-[var(--rim-bright)] text-[var(--text-primary)] focus:outline-none"
                      />
                    ) : (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => startEdit(idea)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            startEdit(idea);
                          }
                        }}
                        className="text-[13.5px] leading-[1.55] text-[var(--text-primary)] whitespace-pre-wrap break-words cursor-text rounded-lg -mx-1 px-1 py-0.5 hover:bg-[var(--glass-surface-soft)] transition-colors"
                      >
                        {idea.content}
                      </div>
                    )}
                  </div>

                  {/* Tags row (inline add / remove / click-to-filter) */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {(idea.tags ?? []).map((tag) => {
                      const isFiltered =
                        effectiveActiveTag !== null &&
                        effectiveActiveTag.toLowerCase() === tag.toLowerCase();
                      return (
                        <span
                          key={tag}
                          className={`inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded-full text-[11.5px] border transition-colors ${
                            isFiltered
                              ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text-primary)]"
                              : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveTag(isFiltered ? null : tag)}
                            className="cursor-pointer hover:text-[var(--text-primary)] leading-none"
                          >
                            #{tag}
                          </button>
                          <Tooltip label="移除标签" side="top">
                            <button
                              type="button"
                              aria-label={`移除标签 ${tag}`}
                              onClick={() => void handleRemoveTag(idea, tag)}
                              className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </Tooltip>
                        </span>
                      );
                    })}

                    {isAddingTag ? (
                      <input
                        autoFocus
                        type="text"
                        value={tagInput}
                        onChange={(e) => setTagInput(e.target.value)}
                        onBlur={() => void commitAddTag(idea)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            cancelTagRef.current = true;
                            setAddingTagId(null);
                            setTagInput("");
                            return;
                          }
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void commitAddTag(idea);
                          }
                        }}
                        placeholder="输入标签…"
                        aria-label="添加标签"
                        className="h-6 w-[104px] px-2 rounded-full text-[11.5px] bg-[var(--glass-surface-soft)] border border-[var(--rim-bright)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                      />
                    ) : (
                      canAddMoreTags && (
                        <button
                          type="button"
                          onClick={() => {
                            cancelTagRef.current = false;
                            setAddingTagId(idea.id);
                            setTagInput("");
                          }}
                          className="h-6 px-2 rounded-full text-[11.5px] inline-flex items-center gap-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-transparent hover:bg-[var(--glass-surface-hover)] border border-dashed border-[var(--hairline)] cursor-pointer transition-colors"
                        >
                          <Plus className="w-3 h-3" />
                          标签
                        </button>
                      )
                    )}
                  </div>

                  {/* Footer: Meta + Actions */}
                  <div className="pt-2 border-t border-[var(--hairline)] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-muted)] tabular min-w-0">
                      <span>{formatRelativeAgo(idea.created_at)}</span>
                      <AgentBadge agent={idea.source_agent} size="xs" />
                      {idea.pinned && (
                        <span className="text-[var(--warn)] font-medium">已置顶</span>
                      )}
                      {idea.is_demo && (
                        <span className="px-1.5 py-[1px] rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                          示例
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <Tooltip label={idea.pinned ? "取消置顶" : "置顶"} side="top">
                        <button
                          type="button"
                          aria-label={idea.pinned ? "取消置顶" : "置顶"}
                          onClick={() => void handleTogglePin(idea)}
                          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center cursor-pointer transition-colors ${
                            idea.pinned
                              ? "text-[var(--warn)] bg-[var(--warn-soft)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                          }`}
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>

                      <Tooltip label="转为待办" side="top">
                        <button
                          type="button"
                          aria-label="转为待办"
                          onClick={() => void handlePromote(idea, "todo")}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors"
                        >
                          <CalendarClock className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>

                      <Tooltip label="转为不限时·短" side="top">
                        <button
                          type="button"
                          aria-label="转为不限时·短"
                          onClick={() => void handlePromote(idea, "untimed", "short")}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors"
                        >
                          <Clock className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>

                      <Tooltip label="转为不限时·长" side="top">
                        <button
                          type="button"
                          aria-label="转为不限时·长"
                          onClick={() => void handlePromote(idea, "untimed", "long")}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors"
                        >
                          <Layers className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>

                      <Tooltip label="删除" side="top">
                        <button
                          type="button"
                          aria-label="删除灵感"
                          onClick={() => void handleDelete(idea)}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
