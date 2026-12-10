import { describe, expect, it } from "vitest";
import {
  RULE_LIMITS,
  buildLivePreviewBubble,
  getMoodDisplayLabel,
  getPackStateOptions,
  isCrossMidnightQuietHours,
  isInQuietHours,
  mergePhraseEntries,
  parseHhmmToMinutes,
  renderPhrasePreview,
  resolvePackMediaForMood,
  tokenizePhraseTemplate,
  validateGlobalConfig,
  validateHhmm,
  validateIntegerRange,
  validatePhraseTemplate,
  validateRulePatch,
} from "../reminderLogic";
import { buildCreateCustomPackPrompt } from "../aiPrompts";
import { getCharacterVoice } from "../petDialogue";
import type { PetPack } from "../types";
import {
  DEFAULT_REMINDER_GLOBAL,
  reminderApi,
  type PhraseEntry,
  type ReminderGlobalConfig,
} from "../reminderApi";

describe("validateHhmm & quiet hours (including cross-midnight)", () => {
  it("accepts valid 24h HH:MM boundaries and trims surrounding spaces", () => {
    expect(validateHhmm("00:00")).toEqual({ ok: true, normalized: "00:00" });
    expect(validateHhmm("23:59")).toEqual({ ok: true, normalized: "23:59" });
    expect(validateHhmm("  08:30  ")).toEqual({ ok: true, normalized: "08:30" });
    expect(parseHhmmToMinutes("00:30")).toBe(30);
    expect(parseHhmmToMinutes("23:59")).toBe(1439);
  });

  it("rejects malformed, out-of-range, and fullwidth HH:MM values", () => {
    const invalid = [
      "",
      "   ",
      "24:00",
      "23:60",
      "-1:00",
      "8:30",
      "08:5",
      "08:30:00",
      "08：30",
      "ab:cd",
      "99:99",
    ];
    for (const s of invalid) {
      expect(validateHhmm(s).ok, `expected "${s}" to be rejected`).toBe(false);
      expect(parseHhmmToMinutes(s)).toBeNull();
    }
  });

  it("evaluates same-day quiet hours with half-open [start, end) boundaries", () => {
    expect(isCrossMidnightQuietHours("00:30", "08:00")).toBe(false);
    expect(isInQuietHours(29, "00:30", "08:00")).toBe(false);
    expect(isInQuietHours(30, "00:30", "08:00")).toBe(true);
    expect(isInQuietHours(479, "00:30", "08:00")).toBe(true);
    expect(isInQuietHours(480, "00:30", "08:00")).toBe(false);
  });

  it("evaluates cross-midnight quiet hours accurately at 23:59 and 00:00", () => {
    expect(isCrossMidnightQuietHours("23:00", "07:30")).toBe(true);
    expect(isInQuietHours(22 * 60 + 59, "23:00", "07:30")).toBe(false);
    expect(isInQuietHours(23 * 60, "23:00", "07:30")).toBe(true);
    expect(isInQuietHours(23 * 60 + 59, "23:00", "07:30")).toBe(true);
    expect(isInQuietHours(0, "23:00", "07:30")).toBe(true);
    expect(isInQuietHours(7 * 60 + 29, "23:00", "07:30")).toBe(true);
    expect(isInQuietHours(7 * 60 + 30, "23:00", "07:30")).toBe(false);
  });

  it("handles degenerate equal window, wrap-around minutes, and non-finite inputs", () => {
    expect(isCrossMidnightQuietHours("08:00", "08:00")).toBe(false);
    expect(isInQuietHours(8 * 60, "08:00", "08:00")).toBe(false);
    expect(isInQuietHours(-1, "23:00", "07:30")).toBe(true); // wraps to 23:59
    expect(isInQuietHours(1440, "23:00", "07:30")).toBe(true); // wraps to 00:00
    expect(isInQuietHours(Number.NaN, "23:00", "07:30")).toBe(false);
    expect(isInQuietHours(Number.POSITIVE_INFINITY, "23:00", "07:30")).toBe(false);
    expect(isInQuietHours(60, "bad", "08:00")).toBe(false);
  });
});

describe("validateIntegerRange, validateRulePatch & validateGlobalConfig", () => {
  it("enforces exact integer bounds and rejects floats, scientific notation, and junk", () => {
    expect(validateIntegerRange(0, 0, 1440, "冷却")).toEqual({ ok: true, value: 0 });
    expect(validateIntegerRange("1440", 0, 1440, "冷却")).toEqual({ ok: true, value: 1440 });
    expect(validateIntegerRange(-1, 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange(1441, 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange("1.5", 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange("1e2", 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange("15min", 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange("+10", 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange("", 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange(Number.NaN, 0, 1440, "冷却").ok).toBe(false);
    expect(validateIntegerRange(Number.POSITIVE_INFINITY, 0, 1440, "冷却").ok).toBe(false);
  });

  it("rejects unsupported fields and out-of-range rule patches", () => {
    const beforeDueCaps = {
      supports_time: false,
      supports_threshold_min: true,
      supports_threshold_count: false,
      supports_threshold_days: false,
    };

    const bad = validateRulePatch(beforeDueCaps, {
      time_hhmm: "09:00",
      threshold_min: 0,
      threshold_count: 5,
      threshold_days: 3,
      cooldown_min: 1441,
      daily_cap: 0,
      priority: 5,
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors.time_hhmm).toBeTruthy();
    expect(bad.errors.threshold_min).toBeTruthy();
    expect(bad.errors.threshold_count).toBeTruthy();
    expect(bad.errors.threshold_days).toBeTruthy();
    expect(bad.errors.cooldown_min).toBeTruthy();
    expect(bad.errors.daily_cap).toBeTruthy();
    expect(bad.errors.priority).toBeTruthy();

    const good = validateRulePatch(beforeDueCaps, {
      threshold_min: 15,
      cooldown_min: 0,
      daily_cap: 100,
      priority: 1,
    });
    expect(good.ok).toBe(true);
    expect(good.errors).toEqual({});
  });

  it("validates global config fields strictly", () => {
    const valid: ReminderGlobalConfig = {
      intensity: "moderate",
      quiet_hours_enabled: true,
      quiet_hours_start: "00:30",
      quiet_hours_end: "08:00",
      quiet_hours_allow_critical: true,
      paused_all: false,
      focus_suppress_ambient: true,
      max_aggregate_items: 3,
    };
    expect(validateGlobalConfig(valid).ok).toBe(true);

    const invalid = validateGlobalConfig({
      ...valid,
      intensity: "turbo" as ReminderGlobalConfig["intensity"],
      quiet_hours_start: "25:00",
      quiet_hours_end: "8:00",
      max_aggregate_items: 21,
    });
    expect(invalid.ok).toBe(false);
    expect(Object.keys(invalid.errors)).toEqual(
      expect.arrayContaining([
        "intensity",
        "quiet_hours_start",
        "quiet_hours_end",
        "max_aggregate_items",
      ]),
    );
  });
});

describe("validatePhraseTemplate, tokenizePhraseTemplate & renderPhrasePreview", () => {
  it("validates required/allowed variables and rejects missing or unknown ones", () => {
    const okOnlyReq = validatePhraseTemplate("「{title}」马上到点了", ["title", "minutes"], [
      "title",
    ]);
    expect(okOnlyReq.ok).toBe(true);
    expect(okOnlyReq.foundVars).toEqual(["title"]);

    const okDup = validatePhraseTemplate(
      "「{title}」还有 {minutes} 分，别忘「{title}」",
      ["title", "minutes"],
      ["title"],
    );
    expect(okDup.ok).toBe(true);
    expect(okDup.foundVars).toEqual(["title", "minutes"]);

    const missingReq = validatePhraseTemplate(
      "还有 {minutes} 分钟截止",
      ["title", "minutes"],
      ["title"],
    );
    expect(missingReq.ok).toBe(false);
    expect(missingReq.missingRequiredVars).toEqual(["title"]);

    const unknownVar = validatePhraseTemplate(
      "「{title}」由 {owner} 负责",
      ["title", "minutes"],
      ["title"],
    );
    expect(unknownVar.ok).toBe(false);
    expect(unknownVar.unknownVars).toEqual(["owner"]);
  });

  it("rejects empty text, broken braces, nested braces, and >200 Unicode chars", () => {
    expect(validatePhraseTemplate("   ", [], []).ok).toBe(false);
    expect(validatePhraseTemplate("「{title 忘了闭合", ["title"], ["title"]).ok).toBe(false);
    expect(validatePhraseTemplate("孤立闭合 } 括号", [], []).ok).toBe(false);
    expect(validatePhraseTemplate("嵌套 {{title}}", ["title"], ["title"]).ok).toBe(false);
    expect(validatePhraseTemplate("空变量 {}", ["title"], []).ok).toBe(false);
    expect(validatePhraseTemplate("带空格 { title }", ["title"], ["title"]).ok).toBe(false);
    expect(validatePhraseTemplate("大写 {TITLE}", ["title"], ["title"]).ok).toBe(false);

    // Emoji surrogate pair boundary: 200 emoji = 400 UTF-16 units, must pass; 201 must fail
    const exact200Emoji = "✨".repeat(RULE_LIMITS.phrase_max_chars);
    const over201Emoji = "✨".repeat(RULE_LIMITS.phrase_max_chars + 1);
    expect(validatePhraseTemplate(exact200Emoji, [], []).ok).toBe(true);
    expect(validatePhraseTemplate(over201Emoji, [], []).ok).toBe(false);
  });

  it("tokenizes valid vars, invalid vars, and stray braces losslessly", () => {
    const src = "「{title}」剩余 {bad} 和 { 尾巴}";
    const tokens = tokenizePhraseTemplate(src, ["title"]);
    expect(tokens.map((t) => t.value).join("")).toBe(src);
    expect(tokens.filter((t) => t.kind === "var").map((t) => t.varName)).toEqual(["title"]);
    expect(tokens.filter((t) => t.kind === "invalid").length).toBeGreaterThanOrEqual(2);
  });

  it("renders sample variables and preserves unknown tokens", () => {
    const rendered = renderPhrasePreview("「{title}」还有 {minutes} 分 ({unknown})", {
      title: "发布脚本",
    });
    expect(rendered).toBe("「发布脚本」还有 15 分 ({unknown})");
  });
});

describe("mergePhraseEntries (default + custom override merge)", () => {
  const condDefault: PhraseEntry = {
    id: "demo-cat:before_due:1",
    persona_id: "demo-cat",
    category_id: "before_due",
    text: "「{title}」还有 {minutes} 分钟截止",
    default_text: "「{title}」还有 {minutes} 分钟截止",
    is_custom: false,
    is_modified: false,
    allow_add_delete: false,
    vars: ["title", "minutes"],
    required_vars: ["title"],
  };

  const genDefault: PhraseEntry = {
    id: "demo-cat:poke:1",
    persona_id: "demo-cat",
    category_id: "poke",
    text: "别戳我啦",
    default_text: "别戳我啦",
    is_custom: false,
    is_modified: false,
    allow_add_delete: true,
    vars: [],
    required_vars: [],
  };

  const meta = {
    before_due: { allow_add_delete: false, vars: ["title", "minutes"], required_vars: ["title"] },
    poke: { allow_add_delete: true, vars: [], required_vars: [] },
  };

  it("tracks is_modified accurately and blocks illegal conditional add/delete overrides", () => {
    const merged = mergePhraseEntries(
      [condDefault, genDefault],
      [
        // Attempt to delete conditional default — must be ignored!
        {
          id: condDefault.id,
          persona_id: "demo-cat",
          category_id: "before_due",
          text: "「{title}」快到点啦",
          is_custom: false,
          deleted: true,
        },
        // Legitimate delete of general default
        {
          id: genDefault.id,
          persona_id: "demo-cat",
          category_id: "poke",
          text: genDefault.text,
          is_custom: false,
          deleted: true,
        },
        // Attempt to inject custom phrase into conditional category — must be ignored!
        {
          id: "demo-cat:before_due:custom-1",
          persona_id: "demo-cat",
          category_id: "before_due",
          text: "「{title}」非法新增",
          is_custom: true,
        },
        // Legitimate custom phrase in general category
        {
          id: "demo-cat:poke:custom-1",
          persona_id: "demo-cat",
          category_id: "poke",
          text: "哼，今天状态不错",
          is_custom: true,
        },
      ],
      meta,
    );

    expect(merged).toHaveLength(2);
    expect(merged[0].id).toBe(condDefault.id);
    expect(merged[0].text).toBe("「{title}」快到点啦");
    expect(merged[0].is_modified).toBe(true);

    expect(merged[1].id).toBe("demo-cat:poke:custom-1");
    expect(merged[1].is_custom).toBe(true);
    expect(merged[1].allow_add_delete).toBe(true);
  });

  it("clears is_modified when override matches default_text again", () => {
    const merged = mergePhraseEntries(
      [condDefault],
      [
        {
          id: condDefault.id,
          persona_id: "demo-cat",
          category_id: "before_due",
          text: `  ${condDefault.text}  `,
          is_custom: false,
        },
      ],
      meta,
    );
    expect(merged[0].is_modified).toBe(false);
    expect(merged[0].text).toBe(condDefault.text);
  });
});

describe("reminderApi browser preview fallback adversarial checks", () => {
  it("enforces validation and conditional add/delete locks in preview mode", async () => {
    const initial = await reminderApi.resetReminderSettings();
    expect(initial.rules.length).toBe(14);
    expect(initial.global.intensity).toBe("moderate");

    await expect(
      reminderApi.updateReminderGlobal({
        ...DEFAULT_REMINDER_GLOBAL,
        quiet_hours_start: "25:00",
      }),
    ).rejects.toThrow();

    await expect(
      reminderApi.updateReminderRule("before_due", { cooldown_min: 9999 }),
    ).rejects.toThrow();

    const updatedRule = await reminderApi.updateReminderRule("before_due", {
      threshold_min: 25,
      cooldown_min: 15,
    });
    expect(updatedRule.threshold_min).toBe(25);
    expect(updatedRule.cooldown_min).toBe(15);

    const catalog = await reminderApi.listPetPhrases("default-prism", null);
    expect(catalog.categories.length).toBe(19);

    // Conditional category must reject add & delete
    await expect(
      reminderApi.addPetPhrase("default-prism", "before_due", "「{title}」非法新增"),
    ).rejects.toThrow();
    await expect(
      reminderApi.deletePetPhrase("default-prism:before_due:1"),
    ).rejects.toThrow();

    // Conditional category edit rejecting broken required var
    await expect(
      reminderApi.updatePetPhrase("default-prism:before_due:1", "缺少标题变量"),
    ).rejects.toThrow();

    // General category supports full add -> edit -> test -> delete -> reset flow
    const created = await reminderApi.addPetPhrase("default-prism", "poke", "自定义戳一戳回复");
    expect(created.is_custom).toBe(true);
    const edited = await reminderApi.updatePetPhrase(created.id, "改过的戳一戳回复");
    expect(edited.text).toBe("改过的戳一戳回复");
    const testRes = await reminderApi.testPetPhrase({ phraseId: created.id });
    expect(testRes.subtitle).toBe("改过的戳一戳回复");
    const deleted = await reminderApi.deletePetPhrase(created.id);
    expect(deleted).toBe(true);

    const resetCount = await reminderApi.resetPetPhrases({
      personaId: "default-prism",
      categoryId: "poke",
    });
    expect(resetCount).toBeGreaterThanOrEqual(0);

    const ruleTest = await reminderApi.testReminderRule("before_due", "default-prism");
    expect(ruleTest.is_test).toBe(true);
    expect(ruleTest.mood).toBe("remind");
    expect(ruleTest.rule_id).toBe("before_due");
  });
});

describe("buildLivePreviewBubble & resolvePackMediaForMood (workbench live pet stage)", () => {
  const samplePack: PetPack = {
    id: "feibi",
    name: "菲比",
    subtitle: "测试形象包",
    accent: "#5eead4",
    accentSecondary: "#94a3b8",
    renderer: "video",
    credit: "test",
    license: "MIT",
    backgrounds: [],
    chibiUrl: "/idle.png",
    chibiFocusUrl: "/focus.png",
    chibiRemindUrl: "/remind.png",
    chibiPoutUrl: "/pout.png",
    chibiSleepUrl: "/sleep.png",
    chibiVideoUrl: "/idle.webm",
    chibiPoutVideoUrl: "/pout.webm",
  };

  it("maps all 5 moods to matching pack media with safe idle fallback", () => {
    expect(resolvePackMediaForMood(samplePack, "idle").videoUrl).toBe("/idle.webm");
    expect(resolvePackMediaForMood(samplePack, "pout").videoUrl).toBe("/pout.webm");
    expect(resolvePackMediaForMood(samplePack, "focus").imageUrl).toBe("/focus.png");
    expect(resolvePackMediaForMood(samplePack, "remind").imageUrl).toBe("/remind.png");
    expect(resolvePackMediaForMood(samplePack, "sleep").imageUrl).toBe("/sleep.png");
  });

  it("resolves VetroPack v2 custom states, multi-hop fallbacks, and breaks fallback cycles safely", () => {
    const v2Pack: PetPack = {
      ...samplePack,
      schema_version: 2,
      states: {
        idle: { key: "idle", label: "待机", imageUrl: "/v2-idle.png", videoUrl: "/v2-idle.webm" },
        remind: { key: "remind", label: "摇铃", imageUrl: "/v2-remind.png", fallback: "idle" },
        coffee: { key: "coffee", label: "端咖啡", imageUrl: "/v2-coffee.png", fallback: "idle" },
        celebrate: { key: "celebrate", label: "撒花庆祝", fallback: "remind" },
        loop_a: { key: "loop_a", label: "环A", fallback: "loop_b" },
        loop_b: { key: "loop_b", label: "环B", fallback: "loop_a" },
      },
    };
    expect(resolvePackMediaForMood(v2Pack, "coffee").imageUrl).toBe("/v2-coffee.png");
    expect(resolvePackMediaForMood(v2Pack, "celebrate").imageUrl).toBe("/v2-remind.png");
    expect(resolvePackMediaForMood(v2Pack, "loop_a").imageUrl).toBe("/v2-idle.png");

    const opts = getPackStateOptions(v2Pack);
    expect(opts.slice(0, 5).map((o) => o.value)).toEqual([
      "idle",
      "focus",
      "remind",
      "pout",
      "sleep",
    ]);
    expect(opts.filter((o) => o.isCustom).map((o) => o.value)).toEqual([
      "celebrate",
      "coffee",
      "loop_a",
      "loop_b",
    ]);
    expect(getMoodDisplayLabel(v2Pack, "coffee")).toBe("端咖啡");
    expect(getMoodDisplayLabel(v2Pack, "remind")).toBe("摇铃");
  });

  it("overlays live backend phrases in getCharacterVoice and formats AI pack creation prompt", () => {
    const liveVoice = getCharacterVoice("orange-cat", [
      {
        id: "orange-cat:poke:1",
        persona_id: "orange-cat",
        category_id: "poke",
        text: "别戳橘猫肚子！",
        default_text: "别戳橘猫肚子！",
        is_custom: false,
        is_modified: false,
        allow_add_delete: true,
        vars: [],
        required_vars: [],
      },
      {
        id: "orange-cat:soothe:1",
        persona_id: "orange-cat",
        category_id: "soothe",
        text: "看在小鱼干份上原谅你。",
        default_text: "看在小鱼干份上原谅你。",
        is_custom: false,
        is_modified: false,
        allow_add_delete: true,
        vars: [],
        required_vars: [],
      },
    ]);
    expect(liveVoice.pokes).toEqual(["别戳橘猫肚子！"]);
    expect(liveVoice.sootheReply).toBe("看在小鱼干份上原谅你。");

    const prompt = buildCreateCustomPackPrompt("C:/packs");
    expect(prompt).toContain("references/pack-authoring.md");
    expect(prompt).toContain("vb pack init");
    expect(prompt).toContain("vb pack validate");
    expect(prompt).toContain("vb pack install");
    expect(prompt).toContain("whiteboxlab/vetrobox-packs");
  });

  it("maps before_due to remind bubble, overdue/pout to pout bubble, and ambient phrases to chat bubble", () => {
    const beforeDue = buildLivePreviewBubble(
      {
        item_id: "",
        title: "截止前提醒",
        subtitle: "「接口回归验收」还有 15 分钟截止",
        tier: "bubble",
        agent: "vetrobox",
        has_detail: false,
        rule_id: "before_due",
        mood: "remind",
        is_test: true,
      },
      samplePack,
      "remind",
      "prev-1",
    );
    expect(beforeDue.mood).toBe("remind");
    expect(beforeDue.bubble.kind).toBe("remind");
    expect(beforeDue.bubble.title).toBe("截止前提醒");

    const overdue = buildLivePreviewBubble(
      {
        item_id: "",
        title: "到期与逾期提醒",
        subtitle: "「接口回归验收」已经逾期啦",
        tier: "bubble",
        agent: "vetrobox",
        has_detail: false,
        is_overdue: true,
        rule_id: "due_or_overdue",
        mood: "pout",
        is_test: true,
      },
      samplePack,
      "pout",
      "prev-2",
    );
    expect(overdue.mood).toBe("pout");
    expect(overdue.bubble.kind).toBe("pout");
    expect(overdue.bubble.overdueLabel).toBe("15分钟");

    const poke = buildLivePreviewBubble(
      {
        item_id: "",
        title: "轻戳互动",
        subtitle: "别戳啦，正在认真干活呢",
        tier: "bubble",
        agent: "vetrobox",
        has_detail: false,
        rule_id: "poke",
        mood: "idle",
        is_test: true,
      },
      samplePack,
      "idle",
      "prev-3",
    );
    expect(poke.mood).toBe("idle");
    expect(poke.bubble.kind).toBe("chat");
    expect(poke.bubble.moduleLabel).toBe("菲比 · 轻戳互动");
  });
});
