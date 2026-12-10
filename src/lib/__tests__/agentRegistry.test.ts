/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from "vitest";
import { getAgentStyle, isAiAgent } from "../agentMeta";
import {
  aiClientIconKey,
  AVAILABLE_AGENT_ICON_KEYS,
  BUILTIN_AGENT_REGISTRY,
  getAgentIconAppearance,
  getAgentIconUrl,
  getAgentRegistry,
  hasAgentIcon,
  mergeBackendAgentRegistry,
  resetAgentRegistryCache,
  resolveAgent,
  sanitizeUnknownAgentName,
  type AgentSpec,
} from "../agentRegistry";

const RAW_SVG_ICONS = import.meta.glob<string>("../../assets/agents/*.svg", {
  eager: true,
  query: "?raw",
  import: "default",
});

const PNG_ICON_URLS = import.meta.glob<string>("../../assets/agents/*.png", {
  eager: true,
  query: "?url",
  import: "default",
});

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("Unified Agent Registry integrity & offline icons", () => {
  afterEach(() => {
    resetAgentRegistryCache();
  });

  it("contains all 45 verified 2026-12 harnesses & ADEs with unique slugs, short_label <= 9, and bundled icons", () => {
    expect(BUILTIN_AGENT_REGISTRY).toHaveLength(45);
    const seen = new Set<string>();
    for (const spec of BUILTIN_AGENT_REGISTRY) {
      expect(seen.has(spec.slug)).toBe(false);
      seen.add(spec.slug);
      expect(Array.from(spec.short_label).length).toBeLessThanOrEqual(9);
      expect(spec.icon_key).toBe(spec.slug);
      expect(hasAgentIcon(spec.icon_key)).toBe(true);
      expect(getAgentIconUrl(spec.icon_key)).toBeTruthy();
    }
    expect(AVAILABLE_AGENT_ICON_KEYS.length).toBeGreaterThanOrEqual(45);
  });

  it("enforces key brand display & short-label conventions (Codex, DSH, AGY, orchestrators)", () => {
    expect(resolveAgent("codex")).toMatchObject({
      slug: "codex",
      label: "Codex",
      short: "Codex",
      iconKey: "codex",
      known: true,
    });
    expect(resolveAgent("dsh")).toMatchObject({
      slug: "dsh",
      label: "DeepSeek Harness",
      short: "DSH",
      iconKey: "dsh",
      known: true,
    });
    expect(resolveAgent("antigravity")).toMatchObject({
      slug: "antigravity",
      label: "Antigravity",
      short: "AGY",
      iconKey: "antigravity",
      known: true,
    });
    const orca = BUILTIN_AGENT_REGISTRY.find((s) => s.slug === "orca");
    const t3 = BUILTIN_AGENT_REGISTRY.find((s) => s.slug === "t3-code");
    const mira = BUILTIN_AGENT_REGISTRY.find((s) => s.slug === "mira");
    expect(orca?.supports_skill).toBe(false);
    expect(t3?.supports_skill).toBe(false);
    expect(mira?.supports_skill).toBe(false);
    expect(resolveAgent("orca")).toMatchObject({ slug: "orca", iconKey: "orca", known: true });
    expect(resolveAgent("t3-code")).toMatchObject({
      slug: "t3-code",
      iconKey: "t3-code",
      known: true,
    });
    expect(resolveAgent("mirasim")).toMatchObject({ slug: "mira", iconKey: "mira", known: true });
  });

  it("verifies every bundled SVG icon is valid XML/SVG with outer viewBox and zero <script> or HTML, and all PNGs load", () => {
    const svgEntries = Object.entries(RAW_SVG_ICONS);
    const pngEntries = Object.entries(PNG_ICON_URLS);
    expect(svgEntries.length + pngEntries.length).toBeGreaterThanOrEqual(38);
    expect(svgEntries.length).toBeGreaterThanOrEqual(30);
    expect(pngEntries.length).toBeGreaterThanOrEqual(5);

    for (const [path, text] of svgEntries) {
      const file = path.split("/").pop() ?? path;
      expect(text.trimStart(), `${file} must start with <svg`).toMatch(/^(<\?xml[^>]*>\s*)?<svg\b/i);
      expect(text, `${file} must not be HTML`).not.toMatch(/<!doctype\s+html|<html\b|<body\b/i);
      expect(text, `${file} must not contain script/handlers`).not.toMatch(
        /<script\b|javascript:|\bon[a-z]+\s*=/i,
      );
      const outerTag = text.match(/<svg[^>]*>/i)?.[0] ?? "";
      expect(outerTag, `${file} missing outer viewBox`).toMatch(/viewBox\s*=/i);
    }

    for (const [path, url] of pngEntries) {
      const file = path.split("/").pop() ?? path;
      expect(typeof url, `${file} URL must be a non-empty string`).toBe("string");
      expect(url.length, `${file} URL empty`).toBeGreaterThan(0);
    }
  });

  it("classifies dark-theme-sensitive monochrome and dual-tone icons for contrast adaptation", () => {
    expect(getAgentIconAppearance("codex")).toBe("monochrome");
    expect(getAgentIconAppearance("grok-build")).toBe("monochrome");
    expect(getAgentIconAppearance("github-copilot")).toBe("monochrome");
    expect(getAgentIconAppearance("agents")).toBe("monochrome");
    expect(getAgentIconAppearance("augment")).toBe("monochrome");
    expect(getAgentIconAppearance("kimi-code")).toBe("light-plate");
    expect(getAgentIconAppearance("qoder")).toBe("light-plate");
    expect(getAgentIconAppearance("qwen-code")).toBe("light-plate");
    expect(getAgentIconAppearance("zed")).toBe("light-plate");
    expect(getAgentIconAppearance("opencode")).toBe("dark-tile");
    expect(getAgentIconAppearance("droid")).toBe("dark-tile");
    expect(getAgentIconAppearance("claude-code")).toBe("color");
  });
});

describe("resolveAgent normalization: case, whitespace, separators, aliases & model misuse", () => {
  it("normalizes case, surrounding/internal whitespace, underscores, hyphens, and compact forms", () => {
    for (const variant of [
      "claude-code",
      "CLAUDE-CODE",
      "Claude_Code",
      "  Claude   Code  ",
      "ClaudeCode",
      "claude",
      "ANTHROPIC",
      "cli:claude-code",
    ]) {
      const res = resolveAgent(variant);
      expect(res.slug, variant).toBe("claude-code");
      expect(res.short).toBe("Claude");
      expect(res.iconKey).toBe("claude-code");
      expect(res.known).toBe(true);
    }

    expect(resolveAgent("CURSOR").slug).toBe("grok-build");
    expect(resolveAgent("Cursor_IDE").slug).toBe("grok-build");
    expect(resolveAgent("Grok   Build").slug).toBe("grok-build");

    expect(resolveAgent("Windsurf").slug).toBe("devin");
    expect(resolveAgent("devin_cli").slug).toBe("devin");
    expect(resolveAgent("CASCADE").slug).toBe("devin");

    expect(resolveAgent("sst/opencode").slug).toBe("opencode");
    expect(resolveAgent("Open_Code").slug).toBe("opencode");
    expect(resolveAgent("ROO_CODE").slug).toBe("kilo-code");
    expect(resolveAgent("kilocode").slug).toBe("kilo-code");
    expect(resolveAgent("gh-copilot").slug).toBe("github-copilot");
    expect(resolveAgent("claude-dev").slug).toBe("cline");
    expect(resolveAgent("auggie-cli").slug).toBe("augment");
    expect(resolveAgent("clawdbot").slug).toBe("openclaw");
  });

  it("normalizes domestic tools, historical rebrands, and CJK aliases", () => {
    expect(resolveAgent("通义灵码").slug).toBe("qoder-cn");
    expect(resolveAgent("lingma").slug).toBe("qoder-cn");
    expect(resolveAgent("Qoder_CN").slug).toBe("qoder-cn");
    expect(resolveAgent("marscode").slug).toBe("trae-cn");
    expect(resolveAgent("doubao-marscode").slug).toBe("trae-cn");
    expect(resolveAgent("TRAE_CN").slug).toBe("trae-cn");
    expect(resolveAgent("腾讯云代码助手").slug).toBe("codebuddy");
    expect(resolveAgent("cbc").slug).toBe("codebuddy");
    expect(resolveAgent("文心快码").slug).toBe("comate");
    expect(resolveAgent("华为云码道").slug).toBe("codearts-agent");
    expect(resolveAgent("codeartsdoer").slug).toBe("codearts-agent");
    expect(resolveAgent("mcode").slug).toBe("minimax-code");
    expect(resolveAgent("@minimax-ai/code").slug).toBe("minimax-code");
    expect(resolveAgent("kimi-cli").slug).toBe("kimi-code");
    expect(resolveAgent("月之暗面").slug).toBe("kimi-code");
    expect(resolveAgent("深度求索").slug).toBe("dsh");
    expect(resolveAgent("z.ai").slug).toBe("zcode");
    expect(resolveAgent("doubao").slug).toBe("doubao");
    expect(resolveAgent("qoderwork").slug).toBe("qoder");
    expect(resolveAgent("superset").slug).toBe("paradev");
    expect(resolveAgent("Conductor").slug).toBe("conductor");
    expect(resolveAgent("Vibe Kanban").slug).toBe("vibe-kanban");
    expect(resolveAgent("hermes-agent").slug).toBe("hermes");
  });

  it("maps misused model names and versioned agent identifiers to canonical harnesses", () => {
    const cases: Array<[string, string]> = [
      ["claude-3.5", "claude-code"],
      ["claude-3.5-sonnet", "claude-code"],
      ["claude-3-7-sonnet-20250219", "claude-code"],
      ["claude-opus-4-5", "claude-code"],
      ["anthropic/claude-3.5-sonnet", "claude-code"],
      ["sonnet-4.6", "claude-code"],
      ["opus-4", "claude-code"],
      ["haiku-3.5", "claude-code"],
      ["claude-code@1.2.3", "claude-code"],
      ["gpt-5", "codex"],
      ["gpt-5.2-codex", "codex"],
      ["gpt-4o-mini", "codex"],
      ["openai/gpt-5", "codex"],
      ["o3-mini", "codex"],
      ["o4-mini", "codex"],
      ["codex@0.9.1", "codex"],
      ["gemini-2.5-pro", "gemini-cli"],
      ["gemini-2.5-flash-preview-05-20", "gemini-cli"],
      ["gemini-4-neon-xhigh", "gemini-cli"],
      ["google/gemini-2.5-pro", "gemini-cli"],
      ["grok-4.2", "grok-build"],
      ["grok-3-mini", "grok-build"],
      ["cursor-v0.49", "grok-build"],
      ["deepseek-r1-0528", "dsh"],
      ["deepseek-v3.2", "dsh"],
      ["dsh v0.2.1", "dsh"],
      ["qwen3-coder-plus", "qwen-code"],
      ["qwen2.5-coder-32b", "qwen-code"],
      ["@qwen-code/qwen-code@0.29.8", "qwen-code"],
      ["kimi-k2.5", "kimi-code"],
      ["minimax-m2.1", "minimax-code"],
      ["glm-4.5", "zcode"],
      ["glm-4.7-air", "zcode"],
      ["ernie-4.5", "comate"],
      ["cline-3.18.0", "cline"],
      ["opencode v1.4.2", "opencode"],
    ];

    for (const [input, expectedSlug] of cases) {
      const res = resolveAgent(input);
      expect(res.slug, `input=${input}`).toBe(expectedSlug);
      expect(res.known, `input=${input}`).toBe(true);
      expect(res.iconKey, `input=${input}`).toBe(expectedSlug);
    }
  });

  it("does NOT falsely match rejected tools or ambiguous substrings", () => {
    for (const unknownInput of [
      "aider",
      "iflow",
      "ozone",
      "stephen",
      "orbital",
      "t3st",
      "workbench",
      "future-model-2027",
      "mod:demo-feed",
    ]) {
      const res = resolveAgent(unknownInput);
      expect(res.known, `should be unknown: ${unknownInput}`).toBe(false);
      expect(res.iconKey, `should have null iconKey: ${unknownInput}`).toBeNull();
      expect(res.isManual, `should not be manual: ${unknownInput}`).toBe(false);
    }
  });
});

describe("resolveAgent adversarial security & sanitization tests", () => {
  it("treats null, undefined, empty, whitespace, invisible-only, and manual tokens as manual", () => {
    for (const val of [
      null,
      undefined,
      "",
      "   ",
      "\t\r\n",
      "\u200B\u200C\u200D\uFEFF\u202E",
      "manual",
      "MANUAL",
      "  Manual  ",
      "human",
      "user",
      "none",
      "unknown",
      "null",
      "undefined",
      "手动",
      "人工",
    ]) {
      const res = resolveAgent(val);
      expect(res.isManual, `val=${String(val)}`).toBe(true);
      expect(res.slug).toBe("manual");
      expect(res.label).toBe("手动");
      expect(res.short).toBe("手动");
      expect(res.iconKey).toBeNull();
      expect(res.known).toBe(false);
    }
  });

  it("neutralizes XSS / HTML / script injections and prevents known-agent spoofing", () => {
    const payloads = [
      "<script>alert(1)</script>",
      "<script>claude</script>",
      "<img src=x onerror=alert(1)>codex",
      '"><svg onload=alert(1)>',
      "<SCRIPT SRC=https://evil.test/x.js></SCRIPT>",
    ];

    for (const payload of payloads) {
      const res = resolveAgent(payload);
      expect(res.known, payload).toBe(false);
      expect(res.iconKey, payload).toBeNull();
      for (const field of [res.slug, res.label, res.short]) {
        expect(field).not.toMatch(/[<>`]/);
        expect(field.toLowerCase()).not.toContain("<script");
        expect(field.toLowerCase()).not.toContain("onerror=");
        expect(field.toLowerCase()).not.toContain("onload=");
      }
    }
    expect(resolveAgent("<script>alert(1)</script>").label).toBe("未知来源");
  });

  it("strips path traversal, absolute OS paths, extensions, URLs, and version suffixes from unknown sources", () => {
    for (const traversal of [
      "../../../etc/passwd",
      "..\\..\\Windows\\System32\\cmd.exe",
      "../../claude",
      "../.ssh/id_rsa",
    ]) {
      const res = resolveAgent(traversal);
      expect(res.known, traversal).toBe(false);
      expect(res.iconKey, traversal).toBeNull();
      for (const field of [res.slug, res.label, res.short]) {
        expect(field).not.toContain("..");
        expect(field).not.toContain("/");
        expect(field).not.toContain("\\");
      }
    }
    expect(resolveAgent("../../../etc/passwd").label).toBe("未知来源");

    const posixPath = resolveAgent("/usr/local/bin/my-bot-v2.3.1");
    expect(posixPath.known).toBe(false);
    expect(posixPath.label).toBe("my-bot");
    expect(posixPath.short).toBe("my-bot");

    const winPath = resolveAgent("C:\\Users\\dev\\tools\\custom_agent_v1.0.4.exe");
    expect(winPath.known).toBe(false);
    expect(winPath.label).toBe("custom_agent");
    expect(winPath.label).not.toContain("C:");
    expect(winPath.label).not.toContain(".exe");

    for (const url of [
      "https://evil.example.com/claude?token=secret",
      "http://127.0.0.1:8080/agent",
      "javascript:alert(1)",
      "file:///etc/passwd",
    ]) {
      const res = resolveAgent(url);
      expect(res.known, url).toBe(false);
      expect(res.iconKey, url).toBeNull();
      expect(res.label).not.toMatch(/https?:|javascript:|file:|evil\.example/i);
      expect(res.short).not.toMatch(/https?:|javascript:|file:|evil\.example/i);
    }
  });

  it("strips control, zero-width, and bidi override chars while preserving valid resolution", () => {
    const obfuscatedClaude = resolveAgent("cl\u200Baude\uFEFF-co\u202Ede\u0000");
    expect(obfuscatedClaude.slug).toBe("claude-code");
    expect(obfuscatedClaude.known).toBe(true);

    const dirtyUnknown = resolveAgent("my\u200B-\u202Ebot\u0007\u001F\uFEFF-v3.2.0");
    expect(dirtyUnknown.known).toBe(false);
    expect(dirtyUnknown.label).toBe("my-bot");
    expect(dirtyUnknown.short).toBe("my-bot");
    expect(dirtyUnknown.label).not.toMatch(/[\u0000-\u001F\u200B-\u200F\u202A-\u202E\uFEFF]/);
  });

  it("enforces Unicode-safe length bounds on overlong ASCII, CJK, and multi-byte emoji inputs", () => {
    const longAscii = resolveAgent("supercalifragilisticexpialidocious".repeat(10));
    expect(longAscii.known).toBe(false);
    expect(Array.from(longAscii.short).length).toBeLessThanOrEqual(8);
    expect(Array.from(longAscii.label).length).toBeLessThanOrEqual(24);
    expect(longAscii.slug.length).toBeLessThanOrEqual(32);

    const longCjk = resolveAgent("本地超级自研全自动多智能体助手引擎系统");
    expect(Array.from(longCjk.short).length).toBeLessThanOrEqual(8);
    expect(longCjk.short.endsWith("…")).toBe(true);

    const emojiFlood = resolveAgent("🚀🤖🔥🎉✨🌟💫⚡🎯🧩🛠️📦");
    expect(emojiFlood.known).toBe(false);
    expect(Array.from(emojiFlood.short).length).toBeLessThanOrEqual(8);
    expect(hasLoneSurrogate(emojiFlood.short)).toBe(false);
    expect(hasLoneSurrogate(emojiFlood.label)).toBe(false);

    const emptySanitized = sanitizeUnknownAgentName("   ");
    expect(emptySanitized.slug).toBe("custom");
    expect(emptySanitized.short).toBe("未知来源");
  });
});

describe("aiClientIconKey, backend registry merge & agentMeta integration", () => {
  afterEach(() => {
    resetAgentRegistryCache();
  });

  it("resolves icons for every legacy api.ts preview client ID and all 38 canonical slugs", () => {
    const legacyPreviewClientIds = [
      "antigravity",
      "claude",
      "codex",
      "grok-build",
      "windsurf",
      "copilot",
      "gemini-cli",
      "kiro",
      "opencode",
      "openclaw",
      "trae",
      "qoder",
      "workbuddy",
      "codebuddy",
      "zcode",
      "qwen",
      "kimi",
    ];
    for (const id of legacyPreviewClientIds) {
      const key = aiClientIconKey(id);
      expect(key, `legacy client id=${id}`).toBeTruthy();
      expect(hasAgentIcon(key), `missing icon asset for ${id} -> ${key}`).toBe(true);
    }

    for (const spec of BUILTIN_AGENT_REGISTRY) {
      const key = aiClientIconKey(spec.slug);
      expect(key, `canonical slug=${spec.slug}`).toBe(spec.icon_key);
      expect(hasAgentIcon(key)).toBe(true);
    }

    expect(aiClientIconKey("custom:/Users/dev/.my-skills")).toBeNull();
    expect(aiClientIconKey("custom:C:\\claude\\skills")).toBeNull();
    expect(aiClientIconKey("")).toBeNull();
    expect(aiClientIconKey(null)).toBeNull();
  });

  it("merges authoritative Tauri backend specs and preserves icon fallback", () => {
    const customSpecs: AgentSpec[] = [
      {
        slug: "codex",
        name: "Codex Desktop",
        short_label: "Codex",
        category: "global",
        vendor: "OpenAI",
        homepage: "https://openai.com/codex",
        form_factor: "hybrid",
        aliases: ["codex-new-alias"],
        probe_dirs: [".codex"],
        skill_rel: ".codex/skills/vetrobox/SKILL.md",
        rules_rel: ".codex/AGENTS.md",
        supports_skill: true,
        icon_key: "", // empty backend icon_key falls back to built-in "codex"
      },
      {
        slug: "future-harness",
        name: "Future Harness 2027",
        short_label: "Future",
        category: "global",
        vendor: "Future Lab",
        homepage: "https://example.invalid",
        form_factor: "cli",
        aliases: ["fh-cli"],
        probe_dirs: [".fh"],
        skill_rel: ".fh/skills/vetrobox/SKILL.md",
        rules_rel: null,
        supports_skill: true,
        icon_key: "future-harness",
      },
    ];

    mergeBackendAgentRegistry(customSpecs);
    expect(getAgentRegistry()).toHaveLength(2);

    const codex = resolveAgent("codex-new-alias");
    expect(codex.known).toBe(true);
    expect(codex.label).toBe("Codex Desktop");
    expect(codex.iconKey).toBe("codex");

    const future = resolveAgent("fh-cli");
    expect(future.known).toBe(true);
    expect(future.slug).toBe("future-harness");
    expect(future.short).toBe("Future");
    expect(future.iconKey).toBeNull(); // no bundled icon -> AgentIcon falls back to Bot

    resetAgentRegistryCache();
    expect(getAgentRegistry()).toHaveLength(45);
    expect(resolveAgent("fh-cli").known).toBe(false);
  });

  it("enhances agentMeta getAgentStyle/isAiAgent with unified registry without breaking legacy exports", () => {
    expect(getAgentStyle("dsh")).toMatchObject({
      label: "DeepSeek Harness",
      short: "DSH",
    });
    expect(getAgentStyle("claude-3.5-sonnet")).toMatchObject({
      label: "Claude Code",
      short: "Claude",
    });
    expect(getAgentStyle("通义灵码")).toMatchObject({
      label: "Qoder CN（原通义灵码）",
      short: "Qoder CN",
    });
    expect(getAgentStyle("t3-code")).toMatchObject({
      label: "T3 Code",
      short: "T3 Code",
    });
    expect(isAiAgent("dsh")).toBe(true);
    expect(isAiAgent("claude-3.5")).toBe(true);
    expect(isAiAgent("\u200B\uFEFF")).toBe(false);
    expect(isAiAgent("手动")).toBe(false);
  });
});
