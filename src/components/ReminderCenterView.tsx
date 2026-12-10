import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  Clock,
  Loader2,
  MessageSquareText,
  Minimize2,
  Moon,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { PetMood, PetPack } from "../lib/types";
import { CustomSelect } from "./CustomSelect";
import { GlassTimePicker } from "./GlassPickers";
import { PetMedia } from "./PetMedia";
import { PetSpeechBubble, type PetBubbleState } from "./PetSpeechBubble";
import { Tooltip } from "./Tooltip";
import {
  reminderApi,
  type PhraseCatalogPayload,
  type PhraseCategoryMeta,
  type PhraseEntry,
  type ReminderGlobalConfig,
  type ReminderIntensity,
  type ReminderRuleConfig,
  type ReminderRulePatch,
} from "../lib/reminderApi";
import {
  RULE_LIMITS,
  buildLivePreviewBubble,
  getMoodDisplayLabel,
  getPackStateOptions,
  isCrossMidnightQuietHours,
  isInQuietHours,
  renderPhrasePreview,
  resolvePackMediaForMood,
  tokenizePhraseTemplate,
  validateGlobalConfig,
  validateHhmm,
  validateIntegerRange,
  validatePhraseTemplate,
  validateRulePatch,
} from "../lib/reminderLogic";

export interface ReminderCenterViewProps {
  packs: PetPack[];
  activePack: PetPack;
  onBack: () => void;
  onCollapseToPet?: () => Promise<void> | void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

interface LivePetPreview {
  id: string;
  pack: PetPack;
  mood: PetMood;
  bubble: PetBubbleState;
  replayOnDesktop: () => Promise<void>;
}

const INTENSITY_OPTIONS: Array<{
  value: ReminderIntensity;
  label: string;
  desc: string;
}> = [
  { value: "quiet", label: "安静", desc: "只报临近截止和重要催办" },
  { value: "moderate", label: "适中", desc: "日常节奏均衡，不打断专注" },
  { value: "lively", label: "活跃", desc: "更勤快地陪聊和催办" },
];

const PRIORITY_OPTIONS = [
  { value: "1", label: "高优" },
  { value: "2", label: "重要" },
  { value: "3", label: "常规" },
  { value: "4", label: "低频" },
];

interface RuleDraft {
  time_hhmm: string;
  threshold_min: string;
  threshold_count: string;
  threshold_days: string;
  cooldown_min: string;
  daily_cap: string;
}

function buildRuleDraft(rule: ReminderRuleConfig): RuleDraft {
  return {
    time_hhmm: rule.time_hhmm ?? "",
    threshold_min: rule.threshold_min != null ? String(rule.threshold_min) : "",
    threshold_count: rule.threshold_count != null ? String(rule.threshold_count) : "",
    threshold_days: rule.threshold_days != null ? String(rule.threshold_days) : "",
    cooldown_min: String(rule.cooldown_min),
    daily_cap: String(rule.daily_cap),
  };
}

function ToggleSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      className={`w-9 h-5 rounded-full p-0.5 transition-[background-color,opacity] duration-200 ease-out shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
        checked ? "bg-[var(--ok)]" : "bg-[var(--hairline-strong)]"
      }`}
    >
      <span
        className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform duration-200 ease-out will-change-transform ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function HighlightedPhraseText({
  text,
  allowedVars,
}: {
  text: string;
  allowedVars: string[];
}) {
  const tokens = useMemo(() => tokenizePhraseTemplate(text, allowedVars), [text, allowedVars]);
  return (
    <span className="leading-relaxed break-words">
      {tokens.map((tok, idx) => {
        if (tok.kind === "var") {
          return (
            <span
              key={idx}
              className="inline-flex items-center mx-0.5 px-1.5 py-0.5 rounded-md font-mono text-[11.5px] leading-none bg-[var(--accent-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)]"
            >
              {tok.value}
            </span>
          );
        }
        if (tok.kind === "invalid") {
          return (
            <span
              key={idx}
              className="inline-flex items-center mx-0.5 px-1.5 py-0.5 rounded-md font-mono text-[11.5px] leading-none bg-[var(--danger-soft)] border border-[var(--danger)]/40 text-[var(--danger)]"
            >
              {tok.value}
            </span>
          );
        }
        return <span key={idx}>{tok.value}</span>;
      })}
    </span>
  );
}

export function ReminderCenterView({
  packs,
  activePack,
  onBack,
  onCollapseToPet,
  onNotify,
  onError,
}: ReminderCenterViewProps) {
  const [loading, setLoading] = useState(true);
  const [globalCfg, setGlobalCfg] = useState<ReminderGlobalConfig | null>(null);
  const [rules, setRules] = useState<ReminderRuleConfig[]>([]);
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, RuleDraft>>({});
  const [ruleFieldErrors, setRuleFieldErrors] = useState<
    Record<string, Record<string, string>>
  >({});

  // Global form draft input for validated numeric field
  const [aggMaxDraft, setAggMaxDraft] = useState("3");
  const [globalErrors, setGlobalErrors] = useState<Record<string, string>>({});
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [confirmResetRules, setConfirmResetRules] = useState(false);
  const [ruleFilter, setRuleFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

  // Phrase Studio state
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>(activePack.id);
  const [catalog, setCatalog] = useState<PhraseCatalogPayload | null>(null);
  const [phraseLoading, setPhraseLoading] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("before_due");
  const [editingPhraseId, setEditingPhraseId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [editingMood, setEditingMood] = useState<PetMood>("idle");
  const [newPhraseText, setNewPhraseText] = useState("");
  const [newPhraseMood, setNewPhraseMood] = useState<PetMood>("idle");
  const [phraseBusyKey, setPhraseBusyKey] = useState<string | null>(null);
  const [confirmResetCat, setConfirmResetCat] = useState(false);

  // Floating Live Pet Preview Stage state (lets users audition rules & phrases directly inside Workbench)
  const [livePreview, setLivePreview] = useState<LivePetPreview | null>(null);
  const [previewHovered, setPreviewHovered] = useState(false);
  const [collapsingPreview, setCollapsingPreview] = useState(false);

  const editAreaRef = useRef<HTMLTextAreaElement>(null);
  const newAreaRef = useRef<HTMLTextAreaElement>(null);
  const globalSeqRef = useRef(0);
  const ruleSeqRef = useRef<Record<string, number>>({});
  const previewSeqRef = useRef(0);
  const prevActivePackIdRef = useRef(activePack.id);
  const activePackIdRef = useRef(activePack.id);
  activePackIdRef.current = activePack.id;

  // When user switches active pack via the left quick-appearance popover without leaving Reminder Center,
  // immediately follow the new active pack and clear any stale floating preview.
  useEffect(() => {
    if (prevActivePackIdRef.current !== activePack.id) {
      prevActivePackIdRef.current = activePack.id;
      setSelectedPersonaId(activePack.id);
      setLivePreview(null);
    }
  }, [activePack.id]);

  const syncRulesState = useCallback((nextRules: ReminderRuleConfig[]) => {
    setRules(nextRules);
    const drafts: Record<string, RuleDraft> = {};
    for (const r of nextRules) {
      drafts[r.rule_id] = buildRuleDraft(r);
    }
    setRuleDrafts(drafts);
    setRuleFieldErrors({});
  }, []);

  const syncGlobalState = useCallback((nextGlobal: ReminderGlobalConfig) => {
    setGlobalCfg(nextGlobal);
    setAggMaxDraft(String(nextGlobal.max_aggregate_items));
    setGlobalErrors({});
  }, []);

  const loadReminders = useCallback(async () => {
    try {
      const payload = await reminderApi.getReminderSettings();
      syncGlobalState(payload.global);
      syncRulesState(payload.rules);
    } catch (err) {
      onError(`读取提醒配置失败：${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [onError, syncGlobalState, syncRulesState]);

  const loadPhrases = useCallback(
    async (personaId: string) => {
      setPhraseLoading(true);
      try {
        const res = await reminderApi.listPetPhrases(personaId, null);
        setCatalog(res);
        setSelectedCategoryId((prev) =>
          res.categories.some((c) => c.id === prev) ? prev : res.categories[0]?.id ?? "before_due",
        );
      } catch (err) {
        onError(`读取桌宠语句库失败：${String(err)}`);
      } finally {
        setPhraseLoading(false);
      }
    },
    [onError],
  );

  useEffect(() => {
    void loadReminders();
  }, [loadReminders]);

  useEffect(() => {
    void loadPhrases(selectedPersonaId);
    setEditingPhraseId(null);
    setNewPhraseText("");
    setConfirmResetCat(false);
  }, [selectedPersonaId, loadPhrases]);

  useEffect(() => {
    if (!livePreview || previewHovered) return;
    const timer = window.setTimeout(() => {
      setLivePreview(null);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [livePreview, previewHovered]);

  const resolvePreviewPack = useCallback(
    (personaId: string): PetPack => packs.find((p) => p.id === personaId) ?? activePack,
    [packs, activePack],
  );

  const handleDesktopReplay = useCallback(async () => {
    if (!livePreview || !onCollapseToPet || collapsingPreview) return;
    const replay = livePreview.replayOnDesktop;
    setCollapsingPreview(true);
    setLivePreview(null);
    try {
      await onCollapseToPet();
      window.setTimeout(() => {
        void replay().catch(() => {});
      }, 420);
    } catch (err) {
      onError(`收起到桌面实弹失败：${String(err)}`);
    } finally {
      setCollapsingPreview(false);
    }
  }, [livePreview, onCollapseToPet, collapsingPreview, onError]);

  // -------------------------------------------------------------------------
  // Global controls handlers
  // -------------------------------------------------------------------------
  const commitGlobalConfig = async (next: ReminderGlobalConfig, successMsg?: string) => {
    const check = validateGlobalConfig(next);
    if (!check.ok) {
      setGlobalErrors(check.errors);
      const first = Object.values(check.errors)[0];
      if (first) onError(first);
      return;
    }
    const prev = globalCfg;
    const seq = ++globalSeqRef.current;
    // Optimistic instant update so toggling never flashes sibling controls or stalls 1-2 frames
    syncGlobalState(next);
    try {
      const saved = await reminderApi.updateReminderGlobal(next);
      if (globalSeqRef.current === seq) {
        syncGlobalState(saved);
      }
      if (successMsg) onNotify(successMsg);
    } catch (err) {
      if (globalSeqRef.current === seq && prev) {
        syncGlobalState(prev);
      }
      onError(`保存总控设置失败：${String(err)}`);
    }
  };

  const handleGlobalFieldBlur = async () => {
    if (!globalCfg) return;

    const aggCheck = validateIntegerRange(
      aggMaxDraft,
      RULE_LIMITS.max_aggregate_items.min,
      RULE_LIMITS.max_aggregate_items.max,
      "合并上限",
    );
    if (!aggCheck.ok || aggCheck.value === undefined) {
      setGlobalErrors((prev) => ({
        ...prev,
        max_aggregate_items: aggCheck.error ?? "合并上限不合法",
      }));
      onError(aggCheck.error ?? "合并上限不合法");
      return;
    }
    setGlobalErrors((prev) => {
      const next = { ...prev };
      delete next.max_aggregate_items;
      return next;
    });
    if (aggCheck.value === globalCfg.max_aggregate_items) return;
    await commitGlobalConfig({ ...globalCfg, max_aggregate_items: aggCheck.value }, "已更新合并上限");
  };

  const handleResetAllRules = async () => {
    setSavingGlobal(true);
    try {
      const fresh = await reminderApi.resetReminderSettings();
      syncGlobalState(fresh.global);
      syncRulesState(fresh.rules);
      setConfirmResetRules(false);
      onNotify("已恢复默认提醒设置");
    } catch (err) {
      onError(`恢复默认失败：${String(err)}`);
    } finally {
      setSavingGlobal(false);
    }
  };

  // -------------------------------------------------------------------------
  // Rule handlers
  // -------------------------------------------------------------------------
  const commitRulePatch = async (
    rule: ReminderRuleConfig,
    patch: ReminderRulePatch,
    successMsg?: string,
  ) => {
    const check = validateRulePatch(rule, patch);
    if (!check.ok) {
      setRuleFieldErrors((prev) => ({
        ...prev,
        [rule.rule_id]: { ...(prev[rule.rule_id] ?? {}), ...check.errors },
      }));
      const first = Object.values(check.errors)[0];
      if (first) onError(`${rule.label}：${first}`);
      return;
    }
    const seq = (ruleSeqRef.current[rule.rule_id] ?? 0) + 1;
    ruleSeqRef.current[rule.rule_id] = seq;
    const optimistic: ReminderRuleConfig = {
      ...rule,
      ...patch,
      priority: (patch.priority ?? rule.priority) as ReminderRuleConfig["priority"],
    };
    setRules((prev) => prev.map((r) => (r.rule_id === rule.rule_id ? optimistic : r)));
    setRuleDrafts((prev) => ({ ...prev, [rule.rule_id]: buildRuleDraft(optimistic) }));
    setRuleFieldErrors((prev) => {
      const next = { ...prev };
      delete next[rule.rule_id];
      return next;
    });
    try {
      const updated = await reminderApi.updateReminderRule(rule.rule_id, patch);
      if (ruleSeqRef.current[rule.rule_id] === seq) {
        setRules((prev) => prev.map((r) => (r.rule_id === rule.rule_id ? updated : r)));
        setRuleDrafts((prev) => ({ ...prev, [rule.rule_id]: buildRuleDraft(updated) }));
      }
      if (successMsg) onNotify(successMsg);
    } catch (err) {
      if (ruleSeqRef.current[rule.rule_id] === seq) {
        setRules((prev) => prev.map((r) => (r.rule_id === rule.rule_id ? rule : r)));
        setRuleDrafts((prev) => ({ ...prev, [rule.rule_id]: buildRuleDraft(rule) }));
      }
      onError(`更新「${rule.label}」失败：${String(err)}`);
    }
  };

  const handleRuleDraftChange = (ruleId: string, field: keyof RuleDraft, value: string) => {
    setRuleDrafts((prev) => ({
      ...prev,
      [ruleId]: {
        ...(prev[ruleId] ?? {
          time_hhmm: "",
          threshold_min: "",
          threshold_count: "",
          threshold_days: "",
          cooldown_min: "0",
          daily_cap: "1",
        }),
        [field]: value,
      },
    }));
    setRuleFieldErrors((prev) => {
      if (!prev[ruleId]?.[field]) return prev;
      const copy = { ...prev[ruleId] };
      delete copy[field];
      return { ...prev, [ruleId]: copy };
    });
  };

  const handleRuleFieldCommit = async (
    rule: ReminderRuleConfig,
    field: keyof RuleDraft,
  ) => {
    const draft = ruleDrafts[rule.rule_id];
    if (!draft) return;
    const raw = draft[field];

    if (field === "time_hhmm") {
      const t = validateHhmm(raw);
      if (!t.ok || !t.normalized) {
        setRuleFieldErrors((prev) => ({
          ...prev,
          [rule.rule_id]: { ...(prev[rule.rule_id] ?? {}), time_hhmm: t.error ?? "时间不合法" },
        }));
        onError(`${rule.label}：${t.error ?? "时间不合法"}`);
        return;
      }
      if (t.normalized === rule.time_hhmm) return;
      await commitRulePatch(rule, { time_hhmm: t.normalized }, `已更新「${rule.label}」时间`);
      return;
    }

    const specMap = {
      threshold_min: { ...RULE_LIMITS.threshold_min, label: "时长阈值" },
      threshold_count: { ...RULE_LIMITS.threshold_count, label: "数量阈值" },
      threshold_days: { ...RULE_LIMITS.threshold_days, label: "天数阈值" },
      cooldown_min: { ...RULE_LIMITS.cooldown_min, label: "冷却时间" },
      daily_cap: { ...RULE_LIMITS.daily_cap, label: "每日上限" },
    } as const;
    const spec = specMap[field];
    const check = validateIntegerRange(raw, spec.min, spec.max, spec.label);
    if (!check.ok || check.value === undefined) {
      setRuleFieldErrors((prev) => ({
        ...prev,
        [rule.rule_id]: {
          ...(prev[rule.rule_id] ?? {}),
          [field]: check.error ?? `${spec.label}不合法`,
        },
      }));
      onError(`${rule.label}：${check.error ?? `${spec.label}不合法`}`);
      return;
    }
    if (rule[field] === check.value) return;
    await commitRulePatch(rule, { [field]: check.value }, `已更新「${rule.label}」${spec.label}`);
  };

  const handleTestRule = async (rule: ReminderRuleConfig) => {
    setBusyRuleId(rule.rule_id);
    try {
      const targetPersona = activePack.id;
      const payload = await reminderApi.testReminderRule(rule.rule_id, targetPersona);
      const pack = resolvePreviewPack(targetPersona);
      const previewId = `rule-${rule.rule_id}-${++previewSeqRef.current}`;
      const { mood, bubble } = buildLivePreviewBubble(payload, pack, rule.mood, previewId);
      setLivePreview({
        id: previewId,
        pack,
        mood,
        bubble,
        replayOnDesktop: async () => {
          await reminderApi.testReminderRule(rule.rule_id, activePackIdRef.current);
        },
      });
    } catch (err) {
      onError(`试弹「${rule.label}」失败：${String(err)}`);
    } finally {
      setBusyRuleId(null);
    }
  };

  // -------------------------------------------------------------------------
  // Phrase Studio derived data & handlers
  // -------------------------------------------------------------------------
  const categories = catalog?.categories ?? [];
  const conditionalCategories = useMemo(
    () => categories.filter((c) => !c.allow_add_delete),
    [categories],
  );
  const generalCategories = useMemo(
    () => categories.filter((c) => c.allow_add_delete),
    [categories],
  );
  const activeCategory: PhraseCategoryMeta | null = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) ?? categories[0] ?? null,
    [categories, selectedCategoryId],
  );

  const phraseCountsByCat = useMemo(() => {
    const map: Record<string, { total: number; modified: number }> = {};
    for (const p of catalog?.phrases ?? []) {
      if (p.persona_id !== selectedPersonaId) continue;
      if (!map[p.category_id]) map[p.category_id] = { total: 0, modified: 0 };
      map[p.category_id].total += 1;
      if (p.is_modified || p.is_custom) map[p.category_id].modified += 1;
    }
    return map;
  }, [catalog, selectedPersonaId]);

  const currentPhrases = useMemo(
    () =>
      (catalog?.phrases ?? []).filter(
        (p) => p.persona_id === selectedPersonaId && p.category_id === activeCategory?.id,
      ),
    [catalog, selectedPersonaId, activeCategory],
  );

  const editValidation = useMemo(() => {
    if (!editingPhraseId || !activeCategory) return null;
    return validatePhraseTemplate(editingText, activeCategory.vars, activeCategory.required_vars);
  }, [editingPhraseId, editingText, activeCategory]);

  const newValidation = useMemo(() => {
    if (!activeCategory || !activeCategory.allow_add_delete || !newPhraseText.trim()) return null;
    return validatePhraseTemplate(newPhraseText, activeCategory.vars, activeCategory.required_vars);
  }, [activeCategory, newPhraseText]);

  const insertVarToken = (varName: string) => {
    const token = `{${varName}}`;
    if (editingPhraseId) {
      const el = editAreaRef.current;
      if (el) {
        const start = el.selectionStart ?? editingText.length;
        const end = el.selectionEnd ?? editingText.length;
        const next = editingText.slice(0, start) + token + editingText.slice(end);
        setEditingText(next);
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(start + token.length, start + token.length);
        });
      } else {
        setEditingText((prev) => prev + token);
      }
      return;
    }
    if (activeCategory?.allow_add_delete) {
      const el = newAreaRef.current;
      if (el) {
        const start = el.selectionStart ?? newPhraseText.length;
        const end = el.selectionEnd ?? newPhraseText.length;
        const next = newPhraseText.slice(0, start) + token + newPhraseText.slice(end);
        setNewPhraseText(next);
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(start + token.length, start + token.length);
        });
      } else {
        setNewPhraseText((prev) => prev + token);
      }
    }
  };

  const handleSavePhraseEdit = async (entry: PhraseEntry) => {
    const check = validatePhraseTemplate(editingText, entry.vars, entry.required_vars);
    if (!check.ok) {
      onError(check.errors[0] ?? "台词格式有误");
      return;
    }
    setPhraseBusyKey(entry.id);
    try {
      const updated = await reminderApi.updatePetPhrase(
        entry.id,
        editingText.trim(),
        editingMood,
      );
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              phrases: prev.phrases.map((p) => (p.id === updated.id ? updated : p)),
            }
          : prev,
      );
      setEditingPhraseId(null);
      onNotify("已保存台词修改");
    } catch (err) {
      onError(`保存台词失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  const handleAddPhrase = async () => {
    if (!activeCategory || !activeCategory.allow_add_delete) {
      onError("条件触发类规则只能修改，不能新增台词");
      return;
    }
    const check = validatePhraseTemplate(
      newPhraseText,
      activeCategory.vars,
      activeCategory.required_vars,
    );
    if (!check.ok) {
      onError(check.errors[0] ?? "台词格式有误");
      return;
    }
    setPhraseBusyKey("add");
    try {
      const created = await reminderApi.addPetPhrase(
        selectedPersonaId,
        activeCategory.id,
        newPhraseText.trim(),
        newPhraseMood,
      );
      setCatalog((prev) => (prev ? { ...prev, phrases: [...prev.phrases, created] } : prev));
      setNewPhraseText("");
      onNotify("已添加新台词");
    } catch (err) {
      onError(`新增台词失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  const handleDeletePhrase = async (entry: PhraseEntry) => {
    if (!entry.allow_add_delete) {
      onError("条件触发类规则不能删除台词");
      return;
    }
    setPhraseBusyKey(entry.id);
    try {
      await reminderApi.deletePetPhrase(entry.id);
      setCatalog((prev) =>
        prev
          ? { ...prev, phrases: prev.phrases.filter((p) => p.id !== entry.id) }
          : prev,
      );
      if (editingPhraseId === entry.id) setEditingPhraseId(null);
      onNotify("已删除该台词");
    } catch (err) {
      onError(`删除台词失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  const handleResetSinglePhrase = async (entry: PhraseEntry) => {
    setPhraseBusyKey(entry.id);
    try {
      await reminderApi.resetPetPhrases({
        personaId: entry.persona_id,
        categoryId: entry.category_id,
        phraseId: entry.id,
      });
      await loadPhrases(selectedPersonaId);
      if (editingPhraseId === entry.id) setEditingPhraseId(null);
      onNotify("已恢复该句默认台词");
    } catch (err) {
      onError(`恢复默认失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  const handleResetCategoryPhrases = async () => {
    if (!activeCategory) return;
    setPhraseBusyKey("reset-cat");
    try {
      const count = await reminderApi.resetPetPhrases({
        personaId: selectedPersonaId,
        categoryId: activeCategory.id,
      });
      await loadPhrases(selectedPersonaId);
      setEditingPhraseId(null);
      setConfirmResetCat(false);
      onNotify(count > 0 ? `已恢复 ${count} 条修改为默认` : "当前已是默认台词");
    } catch (err) {
      onError(`恢复本类默认失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  const handleTestPhrase = async (
    entry: PhraseEntry,
    overrideText?: string,
    overrideMood?: PetMood,
  ) => {
    const raw = overrideText ?? entry.text;
    const check = validatePhraseTemplate(raw, entry.vars, entry.required_vars);
    if (!check.ok) {
      onError(check.errors[0] ?? "台词变量有误，无法试弹");
      return;
    }
    setPhraseBusyKey(`test:${entry.id}`);
    try {
      const targetMood: PetMood = overrideMood ?? entry.mood ?? activeCategory?.mood ?? "remind";
      const payload = await reminderApi.testPetPhrase({
        phraseId: overrideText || overrideMood ? null : entry.id,
        text: raw,
        categoryId: entry.category_id,
        mood: targetMood,
      });
      const pack = resolvePreviewPack(entry.persona_id || selectedPersonaId);
      const previewId = `phrase-${entry.id}-${++previewSeqRef.current}`;
      const { mood, bubble } = buildLivePreviewBubble(payload, pack, targetMood, previewId);
      setLivePreview({
        id: previewId,
        pack,
        mood,
        bubble,
        replayOnDesktop: async () => {
          await reminderApi.testPetPhrase({
            phraseId: overrideText || overrideMood ? null : entry.id,
            text: raw,
            categoryId: entry.category_id,
            mood: targetMood,
          });
        },
      });
    } catch (err) {
      onError(`试弹失败：${String(err)}`);
    } finally {
      setPhraseBusyKey(null);
    }
  };

  // Status badges
  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  const inQuietNow =
    globalCfg?.quiet_hours_enabled &&
    isInQuietHours(nowMinutes, globalCfg.quiet_hours_start, globalCfg.quiet_hours_end);
  const crossMidnight =
    globalCfg != null &&
    isCrossMidnightQuietHours(globalCfg.quiet_hours_start, globalCfg.quiet_hours_end);

  const visibleRules = useMemo(() => {
    if (ruleFilter === "enabled") return rules.filter((r) => r.enabled);
    if (ruleFilter === "disabled") return rules.filter((r) => !r.enabled);
    return rules;
  }, [rules, ruleFilter]);

  const enabledRuleCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);

  // Persona switcher list combines installed packs with fallback metadata
  const personaList = useMemo(() => {
    const byId = new Map<string, PetPack>();
    for (const p of packs) byId.set(p.id, p);
    const orderedIds = Array.from(
      new Set([activePack.id, ...packs.map((p) => p.id), ...(catalog?.personas ?? [])]),
    );
    return orderedIds.map((id) => {
      const pack = byId.get(id);
      return {
        id,
        name: pack?.name ?? id,
        avatar: pack?.avatarUrl ?? pack?.chibiUrl,
        accent: pack?.accent ?? "var(--accent)",
      };
    });
  }, [packs, activePack.id, catalog?.personas]);

  const selectedPack = useMemo(
    () => packs.find((p) => p.id === selectedPersonaId) ?? activePack,
    [packs, selectedPersonaId, activePack],
  );
  const selectedPackStateOptions = useMemo(
    () => getPackStateOptions(selectedPack),
    [selectedPack],
  );

  useEffect(() => {
    setNewPhraseMood(activeCategory?.mood ?? "idle");
  }, [activeCategory?.id, activeCategory?.mood, selectedPersonaId]);

  const hasCurrentCatCustomOrMod = currentPhrases.some((p) => p.is_custom || p.is_modified);

  return (
    <section
      data-glass-region="reminders"
      className="lg-panel lg-sheen flex-1 min-w-0 min-h-0 rounded-[22px] flex flex-col overflow-hidden"
    >
      {/* Top Bar */}
      <header className="relative z-10 px-5 py-3.5 border-b border-[var(--hairline)] flex items-center justify-between gap-3 shrink-0 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <Tooltip label="返回设置">
            <button
              type="button"
              onClick={onBack}
              className="h-8 px-2.5 rounded-xl inline-flex items-center gap-1.5 text-[12.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回
            </button>
          </Tooltip>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="m-0 text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                提醒中心
              </h1>
              {globalCfg?.paused_all ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--warn-soft)] text-[var(--warn)] border border-[var(--warn)]/30">
                  <PauseCircle className="w-3 h-3" />
                  已全部暂停
                </span>
              ) : inQuietNow ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--glass-active-pill)] text-[var(--text-secondary)] border border-[var(--hairline-strong)]">
                  <Moon className="w-3 h-3" />
                  勿扰时段中
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--ok-soft)] text-[var(--ok)] border border-[var(--ok)]/30">
                  <Bell className="w-3 h-3" />
                  运行中 · {enabledRuleCount}/{rules.length} 条开启
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {confirmResetRules ? (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/35 text-[12px]">
              <span className="text-[var(--danger)] font-medium">确认重置全部规则？</span>
              <button
                type="button"
                disabled={savingGlobal}
                onClick={() => void handleResetAllRules()}
                className="px-2 py-0.5 rounded-lg bg-[var(--danger)] text-white font-medium cursor-pointer disabled:opacity-50"
              >
                确认
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetRules(false)}
                className="px-2 py-0.5 rounded-lg bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmResetRules(true)}
              className="h-8 px-3 rounded-xl inline-flex items-center gap-1.5 text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              恢复默认规则
            </button>
          )}
        </div>
      </header>

      {/* Main Scrollable Area */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll p-5 flex flex-col gap-5">
        {loading || !globalCfg ? (
          <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--text-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            正在读取提醒配置与语句库…
          </div>
        ) : (
          <>
            {/* Section 1: Global Controls */}
            <div className="lg-card rounded-[18px] p-4 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="m-0 text-[14px] font-bold text-[var(--text-primary)]">总控</h2>
                </div>
                <span className="text-[11.5px] text-[var(--text-muted)]">
                  决定桌宠整体出声频率、勿扰时段与静音策略
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
                {/* Intensity segmented control */}
                <div className="lg:col-span-5 lg-sub rounded-2xl p-3.5 border border-[var(--hairline)] flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      提醒强度
                    </span>
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      {INTENSITY_OPTIONS.find((o) => o.value === globalCfg.intensity)?.desc}
                    </span>
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="提醒强度"
                    className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]"
                  >
                    {INTENSITY_OPTIONS.map((opt) => {
                      const active = globalCfg.intensity === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() =>
                            void commitGlobalConfig(
                              { ...globalCfg, intensity: opt.value },
                              `已切换为「${opt.label}」提醒强度`,
                            )
                          }
                          className={`h-8 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quiet hours */}
                <div className="lg:col-span-4 lg-sub rounded-2xl p-3.5 border border-[var(--hairline)] flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Moon className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        勿扰时段
                      </span>
                      {crossMidnight && globalCfg.quiet_hours_enabled && (
                        <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-active-pill)] text-[var(--text-secondary)] whitespace-nowrap">
                          跨午夜
                        </span>
                      )}
                    </div>
                    <ToggleSwitch
                      checked={globalCfg.quiet_hours_enabled}
                      ariaLabel="启用勿扰时段"
                      onToggle={() =>
                        void commitGlobalConfig(
                          {
                            ...globalCfg,
                            quiet_hours_enabled: !globalCfg.quiet_hours_enabled,
                          },
                          !globalCfg.quiet_hours_enabled ? "已开启勿扰时段" : "已关闭勿扰时段",
                        )
                      }
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <GlassTimePicker
                        compact
                        ariaLabel="勿扰开始时间"
                        disabled={!globalCfg.quiet_hours_enabled}
                        value={globalCfg.quiet_hours_start}
                        invalid={Boolean(globalErrors.quiet_hours_start)}
                        presets={["22:30", "23:00", "23:30", "00:30"]}
                        onChange={(nextVal) => {
                          if (!nextVal || nextVal === globalCfg.quiet_hours_start) return;
                          void commitGlobalConfig(
                            { ...globalCfg, quiet_hours_start: nextVal },
                            "已更新勿扰时段",
                          );
                        }}
                      />
                    </div>
                    <span className="text-[12px] text-[var(--text-muted)] shrink-0">至</span>
                    <div className="flex-1 min-w-0">
                      <GlassTimePicker
                        compact
                        ariaLabel="勿扰结束时间"
                        disabled={!globalCfg.quiet_hours_enabled}
                        value={globalCfg.quiet_hours_end}
                        invalid={Boolean(globalErrors.quiet_hours_end)}
                        presets={["07:00", "07:30", "08:00", "09:00"]}
                        onChange={(nextVal) => {
                          if (!nextVal || nextVal === globalCfg.quiet_hours_end) return;
                          void commitGlobalConfig(
                            { ...globalCfg, quiet_hours_end: nextVal },
                            "已更新勿扰时段",
                          );
                        }}
                      />
                    </div>
                  </div>
                  {(globalErrors.quiet_hours_start || globalErrors.quiet_hours_end) && (
                    <div className="text-[11px] text-[var(--danger)]">
                      {globalErrors.quiet_hours_start ?? globalErrors.quiet_hours_end}
                    </div>
                  )}
                </div>

                {/* Pause all */}
                <div
                  className={`lg:col-span-3 rounded-2xl p-3.5 border flex flex-col justify-between gap-2.5 transition-colors ${
                    globalCfg.paused_all
                      ? "bg-[var(--warn-soft)] border-[var(--warn)]/40"
                      : "lg-sub border-[var(--hairline)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                      <BellOff className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      全部暂停
                    </span>
                    <ToggleSwitch
                      checked={globalCfg.paused_all}
                      ariaLabel="暂停全部提醒"
                      onToggle={() =>
                        void commitGlobalConfig(
                          { ...globalCfg, paused_all: !globalCfg.paused_all },
                          !globalCfg.paused_all ? "已暂停全部桌宠提醒" : "已恢复桌宠提醒",
                        )
                      }
                    />
                  </div>
                  <p className="m-0 text-[11.5px] text-[var(--text-muted)] leading-snug">
                    {globalCfg.paused_all
                      ? "所有自动提醒已暂停，手动「试一下」不受影响"
                      : "临时不想被打扰时一键静音"}
                  </p>
                </div>
              </div>

              {/* Compact Secondary Global Options */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      勿扰时放行紧急提醒
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      逾期和外部重要通知照常弹出
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={globalCfg.quiet_hours_allow_critical}
                    disabled={!globalCfg.quiet_hours_enabled}
                    ariaLabel="勿扰时放行紧急提醒"
                    onToggle={() =>
                      void commitGlobalConfig({
                        ...globalCfg,
                        quiet_hours_allow_critical: !globalCfg.quiet_hours_allow_critical,
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      专注时压低闲聊
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      计时期间只弹紧急催办
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={globalCfg.focus_suppress_ambient}
                    ariaLabel="专注时压低闲聊"
                    onToggle={() =>
                      void commitGlobalConfig({
                        ...globalCfg,
                        focus_suppress_ambient: !globalCfg.focus_suppress_ambient,
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)]">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      单次合并上限
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {globalErrors.max_aggregate_items ? (
                        <span className="text-[var(--danger)]">
                          {globalErrors.max_aggregate_items}
                        </span>
                      ) : (
                        "1–20 条合并为一条摘要"
                      )}
                    </div>
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="单次合并上限"
                    value={aggMaxDraft}
                    onChange={(e) => setAggMaxDraft(e.target.value)}
                    onBlur={() => void handleGlobalFieldBlur()}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") {
                        e.currentTarget.blur();
                      } else if (e.key === "Escape") {
                        setAggMaxDraft(String(globalCfg.max_aggregate_items));
                        setGlobalErrors((prev) => {
                          const next = { ...prev };
                          delete next.max_aggregate_items;
                          return next;
                        });
                      }
                    }}
                    className={`w-16 h-8 px-2 rounded-xl text-center font-mono tabular text-[12.5px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                      globalErrors.max_aggregate_items
                        ? "border-[var(--danger)]"
                        : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                    }`}
                  />
                </div>
              </div>
            </div>

            {/* Section 2: Rule List */}
            <div className="lg-card rounded-[18px] p-4 flex flex-col gap-3.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="m-0 text-[14px] font-bold text-[var(--text-primary)]">
                    提醒规则
                  </h2>
                  <span className="text-[11.5px] font-mono tabular text-[var(--text-muted)]">
                    {enabledRuleCount} / {rules.length}
                  </span>
                </div>

                <div className="inline-flex items-center rounded-xl p-0.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11.5px]">
                  {(
                    [
                      { id: "all", label: `全部 (${rules.length})` },
                      { id: "enabled", label: `已开 (${enabledRuleCount})` },
                      { id: "disabled", label: `已关 (${rules.length - enabledRuleCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setRuleFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer whitespace-nowrap transition-colors ${
                        ruleFilter === tab.id
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {visibleRules.length === 0 ? (
                <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                  当前筛选下没有规则
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
                  {visibleRules.map((rule) => {
                    const draft = ruleDrafts[rule.rule_id] ?? buildRuleDraft(rule);
                    const errs = ruleFieldErrors[rule.rule_id] ?? {};
                    const isBusy = busyRuleId === rule.rule_id;
                    const errMessages = Object.values(errs);

                    return (
                      <div
                        key={rule.rule_id}
                        className={`rounded-2xl p-3.5 border transition-colors flex flex-col gap-3 ${
                          rule.enabled
                            ? "lg-sub border-[var(--hairline-strong)]"
                            : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] opacity-75"
                        }`}
                      >
                        {/* Header Row */}
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                {rule.label}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                                {getMoodDisplayLabel(activePack, rule.mood)}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] text-[var(--text-muted)]">
                                {rule.kind === "conditional" ? "条件触发" : "日常闲聊"}
                              </span>
                            </div>
                            <p className="m-0 mt-1 text-[11.5px] text-[var(--text-muted)] leading-snug">
                              {rule.description}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <Tooltip label="立即让桌宠试弹一次这条规则">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTestRule(rule)}
                                className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-45 whitespace-nowrap"
                              >
                                <Play className="w-3 h-3" />
                                试一下
                              </button>
                            </Tooltip>
                            <ToggleSwitch
                              checked={rule.enabled}
                              ariaLabel={`开关规则 ${rule.label}`}
                              onToggle={() =>
                                void commitRulePatch(
                                  rule,
                                  { enabled: !rule.enabled },
                                  !rule.enabled
                                    ? `已开启「${rule.label}」`
                                    : `已关闭「${rule.label}」`,
                                )
                              }
                            />
                          </div>
                        </div>

                        {/* Parameter Controls Row */}
                        <div className="flex items-end gap-2 flex-wrap pt-1 border-t border-[var(--hairline)]">
                          {rule.supports_time && (
                            <div className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">触发时间</span>
                              <GlassTimePicker
                                compact
                                ariaLabel={`${rule.label}触发时间`}
                                value={rule.time_hhmm ?? ""}
                                invalid={Boolean(errs.time_hhmm)}
                                presets={
                                  rule.rule_id === "morning_briefing"
                                    ? ["07:30", "08:00", "08:30", "09:00"]
                                    : ["21:00", "21:30", "22:30", "23:30"]
                                }
                                onChange={(nextVal) => {
                                  if (!nextVal || nextVal === rule.time_hhmm) return;
                                  void commitRulePatch(
                                    rule,
                                    { time_hhmm: nextVal },
                                    `已更新「${rule.label}」时间`,
                                  );
                                }}
                                className="w-[96px]"
                              />
                            </div>
                          )}

                          {rule.supports_threshold_min && (
                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">
                                阈值 (分)
                              </span>
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`${rule.label}分钟阈值`}
                                value={draft.threshold_min}
                                onChange={(e) =>
                                  handleRuleDraftChange(
                                    rule.rule_id,
                                    "threshold_min",
                                    e.target.value,
                                  )
                                }
                                onBlur={() => void handleRuleFieldCommit(rule, "threshold_min")}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return;
                                  if (e.key === "Enter") e.currentTarget.blur();
                                  else if (e.key === "Escape") {
                                    handleRuleDraftChange(
                                      rule.rule_id,
                                      "threshold_min",
                                      rule.threshold_min != null ? String(rule.threshold_min) : "",
                                    );
                                  }
                                }}
                                className={`w-[68px] h-8 px-2 rounded-xl font-mono tabular text-[12px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                                  errs.threshold_min
                                    ? "border-[var(--danger)]"
                                    : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                                }`}
                              />
                            </label>
                          )}

                          {rule.supports_threshold_count && (
                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">
                                积压阈值 (条)
                              </span>
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`${rule.label}数量阈值`}
                                value={draft.threshold_count}
                                onChange={(e) =>
                                  handleRuleDraftChange(
                                    rule.rule_id,
                                    "threshold_count",
                                    e.target.value,
                                  )
                                }
                                onBlur={() => void handleRuleFieldCommit(rule, "threshold_count")}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return;
                                  if (e.key === "Enter") e.currentTarget.blur();
                                  else if (e.key === "Escape") {
                                    handleRuleDraftChange(
                                      rule.rule_id,
                                      "threshold_count",
                                      rule.threshold_count != null ? String(rule.threshold_count) : "",
                                    );
                                  }
                                }}
                                className={`w-[68px] h-8 px-2 rounded-xl font-mono tabular text-[12px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                                  errs.threshold_count
                                    ? "border-[var(--danger)]"
                                    : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                                }`}
                              />
                            </label>
                          )}

                          {rule.supports_threshold_days && (
                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-[var(--text-muted)]">
                                停滞阈值 (天)
                              </span>
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`${rule.label}天数阈值`}
                                value={draft.threshold_days}
                                onChange={(e) =>
                                  handleRuleDraftChange(
                                    rule.rule_id,
                                    "threshold_days",
                                    e.target.value,
                                  )
                                }
                                onBlur={() => void handleRuleFieldCommit(rule, "threshold_days")}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return;
                                  if (e.key === "Enter") e.currentTarget.blur();
                                  else if (e.key === "Escape") {
                                    handleRuleDraftChange(
                                      rule.rule_id,
                                      "threshold_days",
                                      rule.threshold_days != null ? String(rule.threshold_days) : "",
                                    );
                                  }
                                }}
                                className={`w-[68px] h-8 px-2 rounded-xl font-mono tabular text-[12px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                                  errs.threshold_days
                                    ? "border-[var(--danger)]"
                                    : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                                }`}
                              />
                            </label>
                          )}

                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-[var(--text-muted)]">冷却 (分)</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`${rule.label}冷却分钟`}
                              value={draft.cooldown_min}
                              onChange={(e) =>
                                handleRuleDraftChange(rule.rule_id, "cooldown_min", e.target.value)
                              }
                              onBlur={() => void handleRuleFieldCommit(rule, "cooldown_min")}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Enter") e.currentTarget.blur();
                                else if (e.key === "Escape") {
                                  handleRuleDraftChange(rule.rule_id, "cooldown_min", String(rule.cooldown_min));
                                }
                              }}
                              className={`w-[68px] h-8 px-2 rounded-xl font-mono tabular text-[12px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                                errs.cooldown_min
                                  ? "border-[var(--danger)]"
                                  : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                              }`}
                            />
                          </label>

                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-[var(--text-muted)]">每日上限</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`${rule.label}每日上限`}
                              value={draft.daily_cap}
                              onChange={(e) =>
                                handleRuleDraftChange(rule.rule_id, "daily_cap", e.target.value)
                              }
                              onBlur={() => void handleRuleFieldCommit(rule, "daily_cap")}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Enter") e.currentTarget.blur();
                                else if (e.key === "Escape") {
                                  handleRuleDraftChange(rule.rule_id, "daily_cap", String(rule.daily_cap));
                                }
                              }}
                              className={`w-[64px] h-8 px-2 rounded-xl font-mono tabular text-[12px] bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                                errs.daily_cap
                                  ? "border-[var(--danger)]"
                                  : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                              }`}
                            />
                          </label>

                          <div className="flex flex-col gap-1 ml-auto">
                            <span className="text-[11px] text-[var(--text-muted)]">优先级</span>
                            <CustomSelect
                              compact
                              ariaLabel={`${rule.label}优先级`}
                              value={String(rule.priority)}
                              options={PRIORITY_OPTIONS}
                              onChange={(v) =>
                                void commitRulePatch(
                                  rule,
                                  { priority: Number(v) },
                                  `已调整「${rule.label}」优先级`,
                                )
                              }
                            />
                          </div>
                        </div>

                        {errMessages.length > 0 && (
                          <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--danger)]">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{errMessages[0]}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Section 3: Phrase Studio */}
            <div className="lg-card rounded-[18px] p-4 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <MessageSquareText className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="m-0 text-[14px] font-bold text-[var(--text-primary)]">
                    语句工坊
                  </h2>
                </div>
                <span className="text-[11.5px] text-[var(--text-muted)]">
                  按形象与规则定制桌宠台词，点「试一下」立即在右下角实时试看桌宠效果
                </span>
              </div>

              {/* Persona Switcher Bar */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 glass-scroll">
                {personaList.map((persona) => {
                  const selected = persona.id === selectedPersonaId;
                  return (
                    <button
                      key={persona.id}
                      type="button"
                      onClick={() => setSelectedPersonaId(persona.id)}
                      className={`h-10 pl-1.5 pr-3 rounded-full border inline-flex items-center gap-2 shrink-0 cursor-pointer transition-colors ${
                        selected
                          ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)] text-[var(--text-primary)] font-semibold"
                          : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {persona.avatar ? (
                        <img
                          src={persona.avatar}
                          alt={persona.name}
                          className="w-7 h-7 rounded-full object-cover bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] shrink-0"
                        />
                      ) : (
                        <span
                          className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[11.5px] font-bold bg-[var(--accent-soft)] text-[var(--text-primary)] border border-[var(--hairline-strong)] shrink-0"
                        >
                          {persona.name.slice(0, 1)}
                        </span>
                      )}
                      <span className="text-[12.5px] whitespace-nowrap">{persona.name}</span>
                      {persona.id === activePack.id && (
                        <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-[var(--ok-soft)] text-[var(--ok)] leading-none">
                          当前
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Master-Detail: Categories (left) + Phrases (right) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 min-h-[420px]">
                {/* Left: Category List */}
                <div className="lg:col-span-4 lg-sub rounded-2xl p-2.5 border border-[var(--hairline)] flex flex-col gap-3 max-h-[540px] overflow-y-auto glass-scroll">
                  <div className="flex flex-col gap-1">
                    <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)] flex items-center justify-between">
                      <span>条件触发 · 仅可修改</span>
                      <span className="font-mono tabular">{conditionalCategories.length}</span>
                    </div>
                    {conditionalCategories.map((cat) => {
                      const active = activeCategory?.id === cat.id;
                      const stat = phraseCountsByCat[cat.id] ?? { total: 0, modified: 0 };
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => {
                            setSelectedCategoryId(cat.id);
                            setEditingPhraseId(null);
                            setNewPhraseText("");
                            setConfirmResetCat(false);
                          }}
                          className={`w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active
                              ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold"
                              : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span className="text-[12.5px] truncate">{cat.label}</span>
                          <span className="inline-flex items-center gap-1.5 shrink-0 font-mono tabular text-[11px] text-[var(--text-muted)]">
                            {stat.modified > 0 && (
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                            )}
                            {stat.total}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="border-t border-[var(--hairline)] pt-2 flex flex-col gap-1">
                    <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)] flex items-center justify-between">
                      <span>日常互动 · 可增删</span>
                      <span className="font-mono tabular">{generalCategories.length}</span>
                    </div>
                    {generalCategories.map((cat) => {
                      const active = activeCategory?.id === cat.id;
                      const stat = phraseCountsByCat[cat.id] ?? { total: 0, modified: 0 };
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => {
                            setSelectedCategoryId(cat.id);
                            setEditingPhraseId(null);
                            setNewPhraseText("");
                            setConfirmResetCat(false);
                          }}
                          className={`w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active
                              ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold"
                              : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span className="text-[12.5px] truncate">{cat.label}</span>
                          <span className="inline-flex items-center gap-1.5 shrink-0 font-mono tabular text-[11px] text-[var(--text-muted)]">
                            {stat.modified > 0 && (
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                            )}
                            {stat.total}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Right: Phrases Detail Editor */}
                <div className="lg:col-span-8 lg-sub rounded-2xl p-3.5 border border-[var(--hairline)] flex flex-col gap-3 min-w-0">
                  {phraseLoading || !activeCategory ? (
                    <div className="flex-1 flex items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)] py-12">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      正在加载该形象台词…
                    </div>
                  ) : (
                    <>
                      {/* Category header */}
                      <div className="flex items-start justify-between gap-2.5 flex-wrap pb-2.5 border-b border-[var(--hairline)]">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="m-0 text-[13.5px] font-bold text-[var(--text-primary)]">
                              {activeCategory.label}
                            </h3>
                            <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-muted)]">
                              {getMoodDisplayLabel(selectedPack, activeCategory.mood)}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {activeCategory.allow_add_delete
                                ? "支持新增、修改与删除"
                                : "条件触发规则，仅支持修改或恢复默认"}
                            </span>
                          </div>

                          {/* Allowed template variable chips */}
                          {activeCategory.vars.length > 0 && (
                            <div className="flex items-center gap-1.5 flex-wrap mt-2">
                              <span className="text-[11px] text-[var(--text-muted)]">
                                可用变量（点击插入）：
                              </span>
                              {activeCategory.vars.map((v) => {
                                const required = activeCategory.required_vars.includes(v);
                                return (
                                  <Tooltip
                                    key={v}
                                    label={
                                      required
                                        ? `必填变量，不能删掉（示例：${renderPhrasePreview(`{${v}}`)}）`
                                        : `可选变量（示例：${renderPhrasePreview(`{${v}}`)}）`
                                    }
                                  >
                                    <button
                                      type="button"
                                      onClick={() => insertVarToken(v)}
                                      className={`px-2 py-0.5 rounded-md font-mono text-[11px] border cursor-pointer transition-colors ${
                                        required
                                          ? "bg-[var(--accent-soft)] border-[var(--rim-bright)] text-[var(--text-primary)] font-semibold"
                                          : "bg-[var(--glass-surface-soft)] border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                      }`}
                                    >
                                      {`{${v}}`}
                                      {required ? " *" : ""}
                                    </button>
                                  </Tooltip>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div className="shrink-0">
                          {confirmResetCat ? (
                            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/35 text-[11.5px]">
                              <span className="text-[var(--danger)]">恢复本类默认？</span>
                              <button
                                type="button"
                                disabled={phraseBusyKey === "reset-cat"}
                                onClick={() => void handleResetCategoryPhrases()}
                                className="px-2 py-0.5 rounded-md bg-[var(--danger)] text-white cursor-pointer"
                              >
                                确认
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmResetCat(false)}
                                className="px-2 py-0.5 rounded-md bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={!hasCurrentCatCustomOrMod || phraseBusyKey === "reset-cat"}
                              onClick={() => setConfirmResetCat(true)}
                              className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-40 whitespace-nowrap"
                            >
                              <RotateCcw className="w-3 h-3" />
                              恢复本类默认
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Phrase Cards List */}
                      <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto glass-scroll pr-0.5">
                        {currentPhrases.length === 0 ? (
                          <div className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                            {activeCategory.allow_add_delete
                              ? "这一类还没有台词，下方可以直接添加一条"
                              : "当前形象在该规则下暂无独立台词，运行时会自动回退默认语句"}
                          </div>
                        ) : (
                          currentPhrases.map((entry) => {
                            const isEditing = editingPhraseId === entry.id;
                            const isBusy =
                              phraseBusyKey === entry.id || phraseBusyKey === `test:${entry.id}`;

                            if (isEditing) {
                              const charCount = [...editingText.trim()].length;
                              const canSave = Boolean(editValidation?.ok) && !isBusy;
                              return (
                                <div
                                  key={entry.id}
                                  className="rounded-xl p-3 bg-[var(--glass-surface-soft)] border border-[var(--rim-bright)] flex flex-col gap-2.5"
                                >
                                  <textarea
                                    ref={editAreaRef}
                                    rows={2}
                                    aria-label="编辑桌宠台词"
                                    value={editingText}
                                    onChange={(e) => setEditingText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing) return;
                                      if (e.key === "Escape") {
                                        setEditingPhraseId(null);
                                      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                        e.preventDefault();
                                        if (canSave) void handleSavePhraseEdit(entry);
                                      }
                                    }}
                                    className="w-full p-2.5 rounded-xl text-[13px] leading-relaxed bg-[var(--glass-sub-bg)] border border-[var(--hairline-strong)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] resize-none"
                                  />

                                  {/* Live highlighted preview + sample render */}
                                  <div className="rounded-xl px-2.5 py-2 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] flex flex-col gap-1 text-[11.5px]">
                                    <div className="text-[var(--text-muted)]">
                                      预览效果：
                                      <span className="text-[var(--text-primary)]">
                                        {renderPhrasePreview(editingText.trim() || "（空）")}
                                      </span>
                                    </div>
                                    {entry.vars.length > 0 && (
                                      <div className="text-[var(--text-muted)]">
                                        变量识别：
                                        <HighlightedPhraseText
                                          text={editingText}
                                          allowedVars={entry.vars}
                                        />
                                      </div>
                                    )}
                                  </div>

                                  {editValidation && !editValidation.ok && (
                                    <div className="flex flex-col gap-0.5 text-[11.5px] text-[var(--danger)]">
                                      {editValidation.errors.map((err, i) => (
                                        <div key={i} className="flex items-center gap-1.5">
                                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                          <span>{err}</span>
                                        </div>
                                      ))}
                                    </div>
                                  )}

                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-2.5 flex-wrap">
                                      <div className="inline-flex items-center gap-1.5">
                                        <span className="text-[11px] text-[var(--text-muted)]">动作</span>
                                        <div className="w-[116px]">
                                          <CustomSelect
                                            ariaLabel="选择台词动作状态"
                                            compact
                                            value={editingMood}
                                            onChange={setEditingMood}
                                            options={selectedPackStateOptions.map((o) => ({
                                              value: o.value,
                                              label: o.isCustom ? `${o.label} · 自定义` : o.label,
                                            }))}
                                          />
                                        </div>
                                      </div>
                                      <span
                                        className={`font-mono tabular text-[11px] ${
                                          charCount > RULE_LIMITS.phrase_max_chars
                                            ? "text-[var(--danger)]"
                                            : "text-[var(--text-muted)]"
                                        }`}
                                      >
                                        {charCount} / {RULE_LIMITS.phrase_max_chars}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={!editValidation?.ok || isBusy}
                                        onClick={() =>
                                          void handleTestPhrase(entry, editingText, editingMood)
                                        }
                                        className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                                      >
                                        <Play className="w-3 h-3" />
                                        试弹草稿
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingPhraseId(null)}
                                        className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px] bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                                      >
                                        <X className="w-3 h-3" />
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        disabled={!canSave}
                                        onClick={() => void handleSavePhraseEdit(entry)}
                                        className="h-7 px-3 rounded-lg inline-flex items-center gap-1 text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer disabled:opacity-40"
                                      >
                                        <Check className="w-3 h-3" />
                                        保存
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div
                                key={entry.id}
                                className="rounded-xl px-3 py-2.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] hover:border-[var(--hairline-strong)] transition-colors flex items-start justify-between gap-3"
                              >
                                <div className="min-w-0 flex-1 text-[13px] text-[var(--text-primary)]">
                                  <HighlightedPhraseText
                                    text={entry.text}
                                    allowedVars={entry.vars}
                                  />
                                  <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)] flex-wrap">
                                    {entry.is_custom ? (
                                      <span className="px-1.5 py-0.5 rounded bg-[var(--ok-soft)] text-[var(--ok)]">
                                        自定义
                                      </span>
                                    ) : entry.is_modified ? (
                                      <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--text-primary)]">
                                        已修改
                                      </span>
                                    ) : entry.source === "pack" ? (
                                      <span className="px-1.5 py-0.5 rounded bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                                        角色包原厂
                                      </span>
                                    ) : (
                                      <span>默认</span>
                                    )}
                                    <span className="px-1.5 py-0.5 rounded bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)]">
                                      动作：{getMoodDisplayLabel(selectedPack, entry.mood ?? activeCategory.mood)}
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  <Tooltip label="让桌宠直接弹出这句台词">
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleTestPhrase(entry)}
                                      className="h-7 px-2 rounded-lg inline-flex items-center gap-1 text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer disabled:opacity-45 whitespace-nowrap"
                                    >
                                      <Play className="w-3 h-3" />
                                      试一下
                                    </button>
                                  </Tooltip>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setEditingPhraseId(entry.id);
                                      setEditingText(entry.text);
                                      setEditingMood(entry.mood ?? activeCategory.mood);
                                    }}
                                    className="h-7 px-2 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                                  >
                                    修改
                                  </button>

                                  {entry.is_modified && !entry.is_custom && (
                                    <Tooltip label="恢复为默认台词">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleResetSinglePhrase(entry)}
                                        aria-label="恢复默认"
                                        className="h-7 w-7 rounded-lg inline-flex items-center justify-center bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                      </button>
                                    </Tooltip>
                                  )}

                                  {entry.allow_add_delete && (
                                    <Tooltip label="删除这句台词">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleDeletePhrase(entry)}
                                        aria-label="删除台词"
                                        className="h-7 w-7 rounded-lg inline-flex items-center justify-center bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--danger)] hover:border-[var(--danger)]/40 cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </Tooltip>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>

                      {/* Add New Phrase Box (only for allow_add_delete === true) */}
                      {activeCategory.allow_add_delete ? (
                        <div className="pt-2.5 border-t border-[var(--hairline)] flex flex-col gap-2">
                          <div className="flex items-start gap-2">
                            <textarea
                              ref={newAreaRef}
                              rows={2}
                              aria-label={`新增「${activeCategory.label}」台词`}
                              value={newPhraseText}
                              onChange={(e) => setNewPhraseText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                  e.preventDefault();
                                  void handleAddPhrase();
                                }
                              }}
                              placeholder={`为「${activeCategory.label}」写一句新台词…`}
                              className="flex-1 min-w-0 p-2.5 rounded-xl text-[12.5px] leading-relaxed bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] resize-none"
                            />
                            <div className="flex flex-col gap-1.5 shrink-0">
                              <div className="w-[116px]">
                                <CustomSelect
                                  ariaLabel="新台词动作状态"
                                  compact
                                  value={newPhraseMood}
                                  onChange={setNewPhraseMood}
                                  options={selectedPackStateOptions.map((o) => ({
                                    value: o.value,
                                    label: o.isCustom ? `${o.label} · 自定义` : o.label,
                                  }))}
                                />
                              </div>
                              <button
                                type="button"
                                disabled={
                                  !newPhraseText.trim() ||
                                  (newValidation != null && !newValidation.ok) ||
                                  phraseBusyKey === "add"
                                }
                                onClick={() => void handleAddPhrase()}
                                className="h-8.5 px-3.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                添加台词
                              </button>
                            </div>
                          </div>
                          {newValidation && !newValidation.ok && (
                            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--danger)]">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>{newValidation.errors[0]}</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="pt-2 border-t border-[var(--hairline)] flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                          <Sparkles className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            条件触发类规则绑定系统状态机，支持修改每句文案或恢复默认，不能新增或删除条目。
                          </span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Floating Live Pet Preview Stage — mirrors real desktop pet 1:1 right inside Workbench */}
      {livePreview && (() => {
        const media = resolvePackMediaForMood(livePreview.pack, livePreview.mood);
        return (
          <div
            data-live-pet-stage="true"
            onMouseEnter={() => setPreviewHovered(true)}
            onMouseLeave={() => setPreviewHovered(false)}
            className="fixed bottom-6 right-7 z-[960] pointer-events-none flex flex-col items-end"
          >
            <div className="pointer-events-auto mr-14 mb-1">
              <PetSpeechBubble
                bubble={livePreview.bubble}
                pack={livePreview.pack}
                placement="top-left"
                compact
                frosted
                onClose={() => setLivePreview(null)}
                onHoverChange={setPreviewHovered}
              />
            </div>

            <div className="pointer-events-auto flex flex-col items-center">
              <div
                key={livePreview.id}
                className="pet-bounce relative w-[140px] h-[140px] flex items-center justify-center"
              >
                <PetMedia
                  videoUrl={media.videoUrl}
                  imageUrl={media.imageUrl}
                  alt={livePreview.pack.name}
                  active={true}
                  width={140}
                  height={140}
                  orbSize={92}
                />
              </div>

              <div className="mt-1 lg-popover rounded-full pl-3 pr-1.5 py-1 flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                <span className="font-medium text-[var(--text-primary)] whitespace-nowrap">
                  {livePreview.pack.name} · {getMoodDisplayLabel(livePreview.pack, livePreview.mood)}
                </span>
                {onCollapseToPet && (
                  <Tooltip label="收起主界面，并在真实桌面桌宠上立即实弹一次" side="top">
                    <button
                      type="button"
                      disabled={collapsingPreview}
                      onClick={() => void handleDesktopReplay()}
                      className="h-6 px-2 rounded-full inline-flex items-center gap-1 text-[11px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <Minimize2 className="w-3 h-3" />
                      桌面实弹
                    </button>
                  </Tooltip>
                )}
                <button
                  type="button"
                  aria-label="关闭实时桌宠预览"
                  onClick={() => setLivePreview(null)}
                  className="w-6 h-6 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
}
