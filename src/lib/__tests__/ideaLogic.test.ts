import { describe, expect, it } from "vitest";
import type { Idea } from "../types";
import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_IDEA,
  addTagsToList,
  collectTagFacets,
  extractInlineTags,
  filterIdeas,
  normalizeTag,
  parseTagsInput,
  removeTagFromList,
  sortIdeas,
} from "../ideaLogic";

function makeIdea(overrides: Partial<Idea> & { id: string }): Idea {
  return {
    id: overrides.id,
    content: overrides.content ?? "默认灵感内容",
    tags: overrides.tags ?? [],
    source_agent: overrides.source_agent ?? "manual",
    pinned: overrides.pinned ?? false,
    created_at: overrides.created_at ?? 1_700_000_000_000,
    updated_at: overrides.updated_at ?? overrides.created_at ?? 1_700_000_000_000,
    deleted_at: overrides.deleted_at ?? null,
  };
}

describe("ideaLogic — normalizeTag & parseTagsInput", () => {
  it("rejects empty, whitespace, full-width space, zero-width, control chars, and bare #", () => {
    expect(normalizeTag("")).toBeNull();
    expect(normalizeTag("   \t\n\u3000  ")).toBeNull();
    expect(normalizeTag("###")).toBeNull();
    expect(normalizeTag("＃＃  ")).toBeNull();
    expect(normalizeTag("\u200b\u200d\ufeff\u0000\u001f")).toBeNull();
  });

  it("strips leading # / ＃ prefixes and collapses internal whitespace", () => {
    expect(normalizeTag("#前端")).toBe("前端");
    expect(normalizeTag("##  Product   Idea  ")).toBe("Product Idea");
    expect(normalizeTag("＃设计")).toBe("设计");
    expect(normalizeTag("  \u3000#AI\u200b工具\u3000 ")).toBe("AI工具");
  });

  it("truncates over-length tags safely without splitting emoji surrogate pairs", () => {
    const longAscii = "a".repeat(MAX_TAG_LENGTH + 15);
    expect(normalizeTag(longAscii)).toHaveLength(MAX_TAG_LENGTH);

    const longEmoji = "🔥".repeat(MAX_TAG_LENGTH + 5);
    const norm = normalizeTag(longEmoji);
    expect(norm).not.toBeNull();
    expect(Array.from(norm!)).toHaveLength(MAX_TAG_LENGTH);
    // Ensure no lone surrogate code units
    expect(norm!).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it("parses mixed delimiters, strips # prefixes, deduplicates case-insensitively, and enforces max count", () => {
    expect(parseTagsInput("#React, react，REACT; #设计；  #前端\n后端")).toEqual([
      "React",
      "设计",
      "前端",
      "后端",
    ]);

    const many = Array.from({ length: MAX_TAGS_PER_IDEA + 8 }, (_, i) => `#tag${i}`).join(" ");
    expect(parseTagsInput(many)).toHaveLength(MAX_TAGS_PER_IDEA);
  });

  it("adds and removes tags case-insensitively while preserving first-seen casing", () => {
    const merged = addTagsToList(["Design", "#Rust"], "design, #RUST, UI,  ");
    expect(merged).toEqual(["Design", "Rust", "UI"]);

    expect(removeTagFromList(["Design", "Rust", "UI"], "#design")).toEqual(["Rust", "UI"]);
    expect(removeTagFromList(["Design", "Rust"], "   ")).toEqual(["Design", "Rust"]);
  });
});

describe("ideaLogic — extractInlineTags", () => {
  it("extracts leading/trailing/inline #tags without breaking URL fragments or C#", () => {
    const res = extractInlineTags("#工作 看一下 https://example.com/doc#section 和 C# 语法 #笔记");
    expect(res.content).toBe("看一下 https://example.com/doc#section 和 C# 语法");
    expect(res.tags).toEqual(["工作", "笔记"]);
  });

  it("keeps original content if input consists solely of #tags", () => {
    const res = extractInlineTags("#灵感 #待整理");
    expect(res.content).toBe("#灵感 #待整理");
    expect(res.tags).toEqual(["灵感", "待整理"]);
  });

  it("handles blank input cleanly", () => {
    expect(extractInlineTags("   \t ")).toEqual({ content: "", tags: [] });
  });
});

describe("ideaLogic — sortIdeas stability", () => {
  it("orders pinned first, then created_at desc, updated_at desc, id asc, without mutating input", () => {
    const raw: Idea[] = [
      makeIdea({ id: "b", pinned: false, created_at: 200, updated_at: 200 }),
      makeIdea({ id: "a", pinned: false, created_at: 200, updated_at: 200 }),
      makeIdea({ id: "c", pinned: false, created_at: 200, updated_at: 300 }),
      makeIdea({ id: "d", pinned: true, created_at: 100, updated_at: 100 }),
      makeIdea({ id: "e", pinned: true, created_at: 150, updated_at: 150 }),
      makeIdea({ id: "f", pinned: false, created_at: 500, updated_at: 500 }),
    ];
    const snapshot = raw.map((x) => x.id);

    const sorted = sortIdeas(raw);
    expect(sorted.map((x) => x.id)).toEqual(["e", "d", "f", "c", "a", "b"]);
    // Input must not be mutated
    expect(raw.map((x) => x.id)).toEqual(snapshot);
  });
});

describe("ideaLogic — collectTagFacets", () => {
  it("merges tags case-insensitively, ignores deleted ideas, and never double-counts duplicates inside one idea", () => {
    const ideas: Idea[] = [
      makeIdea({ id: "1", tags: ["React", "#react", "UI"] }),
      makeIdea({ id: "2", tags: ["REACT", "前端"] }),
      makeIdea({ id: "3", tags: ["前端"], deleted_at: 1_700_000_001_000 }),
      makeIdea({ id: "4", tags: ["", "###", "UI"] }),
    ];

    const facets = collectTagFacets(ideas);
    expect(facets).toEqual([
      { tag: "React", count: 2 },
      { tag: "UI", count: 2 },
      { tag: "前端", count: 1 },
    ]);
  });
});

describe("ideaLogic — filterIdeas", () => {
  const dataset: Idea[] = [
    makeIdea({
      id: "1",
      content: "排查 regex 特殊字符 [a-z]+ (foo|bar) $100 ^start \\path?",
      tags: ["Debug", "前端"],
      pinned: false,
      created_at: 300,
    }),
    makeIdea({
      id: "2",
      content: "整理 2026 产品路线图",
      tags: ["Product", "复盘"],
      pinned: true,
      created_at: 100,
    }),
    makeIdea({
      id: "3",
      content: "写一个 C++ / Rust 对比草稿",
      tags: ["Rust", "写作"],
      pinned: false,
      created_at: 400,
    }),
    makeIdea({
      id: "4",
      content: "已删除的灵感不应该出现",
      tags: ["Product"],
      pinned: true,
      created_at: 900,
      deleted_at: 999,
    }),
  ];

  it("excludes soft-deleted ideas and keeps pinned first", () => {
    const result = filterIdeas(dataset);
    expect(result.map((i) => i.id)).toEqual(["2", "3", "1"]);
  });

  it("matches regex metacharacters and special symbols literally without throwing", () => {
    expect(filterIdeas(dataset, { query: "[a-z]+" }).map((i) => i.id)).toEqual(["1"]);
    expect(filterIdeas(dataset, { query: "(foo|bar) $100" }).map((i) => i.id)).toEqual(["1"]);
    expect(filterIdeas(dataset, { query: "^start \\path?" }).map((i) => i.id)).toEqual(["1"]);
    expect(filterIdeas(dataset, { query: "C++" }).map((i) => i.id)).toEqual(["3"]);
    expect(filterIdeas(dataset, { query: "[[[***???" })).toEqual([]);
  });

  it("supports case-insensitive tag filter with or without # prefix and multi-token AND search", () => {
    expect(filterIdeas(dataset, { activeTag: "#product" }).map((i) => i.id)).toEqual(["2"]);
    expect(filterIdeas(dataset, { activeTag: "RUST" }).map((i) => i.id)).toEqual(["3"]);
    expect(filterIdeas(dataset, { query: "#debug 排查" }).map((i) => i.id)).toEqual(["1"]);
    expect(filterIdeas(dataset, { query: "rust 2026" })).toEqual([]);
    expect(filterIdeas(dataset, { query: "   \u3000  " }).map((i) => i.id)).toEqual([
      "2",
      "3",
      "1",
    ]);
  });
});
