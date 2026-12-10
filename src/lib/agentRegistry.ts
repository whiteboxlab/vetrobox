/// <reference types="vite/client" />
import { isTauri } from "./api";

export type AgentCategory = "universal" | "global" | "domestic" | "orchestrator";

/**
 * Matches `@core` `AgentSpecDto` in `api-contract.md` (§3.1).
 */
export type SkillMode = "universal" | "shared_agents" | "dedicated" | "orchestrator";

export interface AgentSpec {
  slug: string;
  name: string;
  short_label: string;
  category: AgentCategory;
  vendor: string;
  homepage: string;
  form_factor: string;
  skill_mode?: SkillMode;
  aliases: string[];
  probe_dirs: string[];
  skill_rel: string | null;
  rules_rel: string | null;
  supports_skill: boolean;
  icon_key: string;
}

/**
 * Matches `@core` `ResolvedAgent` in `api-contract.md` (§3.1).
 */
export interface BackendResolvedAgent {
  raw: string;
  slug: string;
  name: string;
  short_label: string;
  known: boolean;
  matched_by:
    | "manual"
    | "exact"
    | "alias"
    | "normalized"
    | "prefix"
    | "model_map"
    | "custom";
}

export interface ResolvedAgentInfo {
  slug: string;
  label: string;
  short: string;
  iconKey: string | null;
  known: boolean;
  isManual: boolean;
  raw: string;
  category?: AgentCategory;
}

export type AgentIconAppearance =
  | "monochrome"
  | "light-plate"
  | "dark-tile"
  | "rounded-tile"
  | "color";

// Offline-bundled official agent icons via Vite static glob (SVG preferred over PNG per slug).
const ICON_GLOB = import.meta.glob<string>("../assets/agents/*.{svg,png}", {
  eager: true,
  query: "?url",
  import: "default",
});

const ICON_URL_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const entries = Object.entries(ICON_GLOB).sort(([a], [b]) => {
    // Process .png first so .svg wins if both exist for the same key.
    const aSvg = a.toLowerCase().endsWith(".svg") ? 1 : 0;
    const bSvg = b.toLowerCase().endsWith(".svg") ? 1 : 0;
    return aSvg - bSvg || a.localeCompare(b);
  });
  for (const [path, url] of entries) {
    const file = path.split("/").pop() ?? "";
    const key = file.replace(/\.(svg|png)$/i, "").toLowerCase();
    if (key && typeof url === "string" && url.length > 0) {
      map.set(key, url);
    }
  }
  return map;
})();

export const AVAILABLE_AGENT_ICON_KEYS: readonly string[] = Object.freeze(
  Array.from(ICON_URL_MAP.keys()).sort(),
);

// Pure black-on-transparent icons: inverted to crisp white in dark obsidian theme, native black in daylight.
const MONOCHROME_ICON_KEYS = new Set<string>([
  "agents",
  "augment",
  "cline",
  "codex",
  "cursor",
  "github-copilot",
  "goose",
  "grok-build",
  "hermes",
  "kilo-code",
  "kiro",
  "openhands",
  "windsurf",
]);

// Dual-tone (black + brand color) or deep dark-blue icons: subtle frosted light backing in dark obsidian theme.
const LIGHT_PLATE_ICON_KEYS = new Set<string>([
  "kimi-code",
  "qoder",
  "qoder-cn",
  "qwen-code",
  "zed",
]);

// Full-bleed dark square tiles with white marks: subtle hairline ring so edge stays crisp on obsidian glass.
const DARK_TILE_ICON_KEYS = new Set<string>(["droid", "opencode", "orca", "t3-code"]);

// Square solid-color PNG tiles that benefit from rounded clipping.
const ROUNDED_TILE_ICON_KEYS = new Set<string>([
  "conductor",
  "continue",
  "crush",
  "paradev",
  "pi",
  "vibe-kanban",
]);

export function getAgentIconUrl(iconKey?: string | null): string | null {
  if (!iconKey) return null;
  const key = iconKey.trim().toLowerCase();
  return ICON_URL_MAP.get(key) ?? null;
}

export function hasAgentIcon(iconKey?: string | null): boolean {
  return getAgentIconUrl(iconKey) !== null;
}

export function getAgentIconAppearance(iconKey?: string | null): AgentIconAppearance {
  if (!iconKey) return "color";
  const key = iconKey.trim().toLowerCase();
  if (MONOCHROME_ICON_KEYS.has(key)) return "monochrome";
  if (LIGHT_PLATE_ICON_KEYS.has(key)) return "light-plate";
  if (DARK_TILE_ICON_KEYS.has(key)) return "dark-tile";
  if (ROUNDED_TILE_ICON_KEYS.has(key)) return "rounded-tile";
  return "color";
}

/**
 * Built-in fallback registry grounded in 2026-12 verified international & domestic audits
 * (38 canonical entries: 1 universal + 20 global + 2 orchestrators + 15 domestic).
 * In Tauri desktop runtime, `syncAgentRegistryFromBackend()` merges authoritative backend data.
 */
export const BUILTIN_AGENT_REGISTRY: readonly AgentSpec[] = Object.freeze([
  {
    "slug": "agents",
    "name": "开放标准技能池 (~/.agents)",
    "short_label": "Agents",
    "category": "universal",
    "vendor": "Agent Skills Open Standard",
    "homepage": "https://agentskills.io",
    "form_factor": "hybrid",
    "skill_mode": "universal",
    "aliases": [
      "agent-skills",
      "agentskills",
      "universal",
      "universal-skills",
      "shared",
      "shared-skills",
      "aaif"
    ],
    "probe_dirs": [
      ".agents"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".agents/AGENTS.md",
    "supports_skill": true,
    "icon_key": "agents"
  },
  {
    "slug": "antigravity",
    "name": "Antigravity",
    "short_label": "AGY",
    "category": "global",
    "vendor": "Google",
    "homepage": "https://antigravity.google",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "agy",
      "agy-cli",
      "google-antigravity",
      "antigravity-ide",
      "antigravity-cli"
    ],
    "probe_dirs": [
      ".gemini/config",
      ".gemini/antigravity-cli",
      "AppData/Local/Programs/antigravity"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".gemini/AGENTS.md",
    "supports_skill": true,
    "icon_key": "antigravity"
  },
  {
    "slug": "codex",
    "name": "Codex",
    "short_label": "Codex",
    "category": "global",
    "vendor": "OpenAI",
    "homepage": "https://openai.com/codex",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "codex-cli",
      "codex-app",
      "openai-codex",
      "openai",
      "chatgpt"
    ],
    "probe_dirs": [
      ".codex"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".codex/AGENTS.md",
    "supports_skill": true,
    "icon_key": "codex"
  },
  {
    "slug": "grok-build",
    "name": "Grok Build",
    "short_label": "Grok",
    "category": "global",
    "vendor": "xAI / SpaceX",
    "homepage": "https://docs.grok.com/build",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "grok",
      "grokbuild",
      "grok-cli",
      "cursor",
      "cursor-ide",
      "cursor-cli"
    ],
    "probe_dirs": [
      ".grok",
      ".cursor"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".cursor/AGENTS.md",
    "supports_skill": true,
    "icon_key": "grok-build"
  },
  {
    "slug": "devin",
    "name": "Devin",
    "short_label": "Devin",
    "category": "global",
    "vendor": "Cognition",
    "homepage": "https://devin.ai/desktop",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "devin-desktop",
      "devin-cli",
      "devin-local",
      "windsurf",
      "codeium",
      "cascade"
    ],
    "probe_dirs": [
      ".config/devin",
      "AppData/Roaming/devin",
      ".codeium/windsurf",
      ".windsurf"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".config/devin/AGENTS.md",
    "supports_skill": true,
    "icon_key": "devin"
  },
  {
    "slug": "github-copilot",
    "name": "GitHub Copilot",
    "short_label": "Copilot",
    "category": "global",
    "vendor": "GitHub",
    "homepage": "https://github.com/features/copilot",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "copilot",
      "copilot-cli",
      "gh-copilot",
      "github_copilot"
    ],
    "probe_dirs": [
      ".copilot"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".copilot/copilot-instructions.md",
    "supports_skill": true,
    "icon_key": "github-copilot"
  },
  {
    "slug": "gemini-cli",
    "name": "Gemini CLI",
    "short_label": "Gemini",
    "category": "global",
    "vendor": "Google Cloud",
    "homepage": "https://geminicli.com",
    "form_factor": "cli",
    "skill_mode": "shared_agents",
    "aliases": [
      "gemini",
      "geminicli",
      "gemini_cli",
      "google-gemini"
    ],
    "probe_dirs": [
      ".gemini/settings.json"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".gemini/GEMINI.md",
    "supports_skill": true,
    "icon_key": "gemini-cli"
  },
  {
    "slug": "opencode",
    "name": "OpenCode",
    "short_label": "OpenCode",
    "category": "global",
    "vendor": "Anomaly / OpenCode",
    "homepage": "https://opencode.ai",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "open-code",
      "opencode-cli",
      "sst-opencode"
    ],
    "probe_dirs": [
      ".config/opencode",
      ".opencode"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".config/opencode/AGENTS.md",
    "supports_skill": true,
    "icon_key": "opencode"
  },
  {
    "slug": "openclaw",
    "name": "OpenClaw",
    "short_label": "OpenClaw",
    "category": "global",
    "vendor": "OpenClaw",
    "homepage": "https://openclaw.ai",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "open-claw",
      "clawdbot",
      "moltbot",
      "clawd"
    ],
    "probe_dirs": [
      ".openclaw",
      ".clawdbot"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".openclaw/AGENTS.md",
    "supports_skill": true,
    "icon_key": "openclaw"
  },
  {
    "slug": "pi",
    "name": "Pi",
    "short_label": "Pi",
    "category": "global",
    "vendor": "Earendil Works",
    "homepage": "https://shittycodingagent.ai",
    "form_factor": "cli",
    "skill_mode": "shared_agents",
    "aliases": [
      "pi-agent",
      "pi-cli",
      "pi-coding-agent"
    ],
    "probe_dirs": [
      ".pi"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".pi/agent/AGENTS.md",
    "supports_skill": true,
    "icon_key": "pi"
  },
  {
    "slug": "zed",
    "name": "Zed",
    "short_label": "Zed",
    "category": "global",
    "vendor": "Zed Industries",
    "homepage": "https://zed.dev",
    "form_factor": "ide",
    "skill_mode": "shared_agents",
    "aliases": [
      "zed-ide",
      "zed-editor",
      "zed-agent"
    ],
    "probe_dirs": [
      ".config/zed",
      "AppData/Roaming/Zed"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": null,
    "supports_skill": true,
    "icon_key": "zed"
  },
  {
    "slug": "cline",
    "name": "Cline",
    "short_label": "Cline",
    "category": "global",
    "vendor": "Cline",
    "homepage": "https://cline.bot",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "cline-cli",
      "cline-bot",
      "claude-dev"
    ],
    "probe_dirs": [
      ".cline"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".cline/AGENTS.md",
    "supports_skill": true,
    "icon_key": "cline"
  },
  {
    "slug": "kilo-code",
    "name": "Kilo Code",
    "short_label": "Kilo",
    "category": "global",
    "vendor": "Kilo",
    "homepage": "https://kilocode.ai",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "kilo",
      "kilocode",
      "kilo-cli",
      "roo",
      "roo-code",
      "roocode"
    ],
    "probe_dirs": [
      ".kilocode"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".kilocode/AGENTS.md",
    "supports_skill": true,
    "icon_key": "kilo-code"
  },
  {
    "slug": "goose",
    "name": "Goose",
    "short_label": "Goose",
    "category": "global",
    "vendor": "AAIF / Block",
    "homepage": "https://block.github.io/goose",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "block-goose",
      "goose-cli",
      "goose-desktop",
      "codename-goose"
    ],
    "probe_dirs": [
      ".config/goose",
      "AppData/Roaming/Block/goose"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".config/goose/AGENTS.md",
    "supports_skill": true,
    "icon_key": "goose"
  },
  {
    "slug": "crush",
    "name": "Crush",
    "short_label": "Crush",
    "category": "global",
    "vendor": "Charmbracelet",
    "homepage": "https://github.com/charmbracelet/crush",
    "form_factor": "cli",
    "skill_mode": "shared_agents",
    "aliases": [
      "charm-crush",
      "crush-cli"
    ],
    "probe_dirs": [
      ".config/crush",
      "AppData/Local/crush"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".config/crush/AGENTS.md",
    "supports_skill": true,
    "icon_key": "crush"
  },
  {
    "slug": "droid",
    "name": "Factory Droid",
    "short_label": "Droid",
    "category": "global",
    "vendor": "Factory",
    "homepage": "https://factory.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "factory",
      "factory-droid",
      "factory-ai",
      "factory-cli"
    ],
    "probe_dirs": [
      ".factory"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".factory/AGENTS.md",
    "supports_skill": true,
    "icon_key": "droid"
  },
  {
    "slug": "amp",
    "name": "Amp",
    "short_label": "Amp",
    "category": "global",
    "vendor": "Sourcegraph",
    "homepage": "https://ampcode.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "ampcode",
      "amp-code",
      "amp-cli",
      "sourcegraph-amp"
    ],
    "probe_dirs": [
      ".config/amp",
      ".amp"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".config/amp/AGENTS.md",
    "supports_skill": true,
    "icon_key": "amp"
  },
  {
    "slug": "warp",
    "name": "Warp",
    "short_label": "Warp",
    "category": "global",
    "vendor": "Warp",
    "homepage": "https://www.warp.dev",
    "form_factor": "desktop",
    "skill_mode": "shared_agents",
    "aliases": [
      "warp-terminal",
      "warp-agent",
      "warp-dev"
    ],
    "probe_dirs": [
      ".warp",
      "AppData/Local/warp"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".warp/AGENTS.md",
    "supports_skill": true,
    "icon_key": "warp"
  },
  {
    "slug": "augment",
    "name": "Augment Code",
    "short_label": "Augment",
    "category": "global",
    "vendor": "Augment",
    "homepage": "https://www.augmentcode.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "augment-code",
      "auggie",
      "auggie-cli",
      "augment-cli"
    ],
    "probe_dirs": [
      ".augment"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".augment/AGENTS.md",
    "supports_skill": true,
    "icon_key": "augment"
  },
  {
    "slug": "junie",
    "name": "JetBrains Junie",
    "short_label": "Junie",
    "category": "global",
    "vendor": "JetBrains",
    "homepage": "https://junie.jetbrains.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "jetbrains-junie",
      "junie-cli",
      "jb-junie"
    ],
    "probe_dirs": [
      ".junie"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".junie/guidelines.md",
    "supports_skill": true,
    "icon_key": "junie"
  },
  {
    "slug": "dsh",
    "name": "DeepSeek Harness",
    "short_label": "DSH",
    "category": "domestic",
    "vendor": "DeepSeek",
    "homepage": "https://github.com/deepseek-ai/deepseek-harness",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "deepseek-harness",
      "deepseek",
      "deepseek-cli",
      "deepseek-agent",
      "深度求索"
    ],
    "probe_dirs": [
      ".dsh",
      "AppData/Local/Programs/DeepSeek Harness"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".dsh/AGENTS.md",
    "supports_skill": true,
    "icon_key": "dsh"
  },
  {
    "slug": "kimi-code",
    "name": "Kimi Code",
    "short_label": "KimiCode",
    "category": "domestic",
    "vendor": "Moonshot AI",
    "homepage": "https://www.kimi.com/code",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "kimi",
      "kimi-cli",
      "kimicode",
      "kimi-code-cli",
      "moonshot",
      "月之暗面"
    ],
    "probe_dirs": [
      ".kimi-code",
      ".kimi"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".kimi-code/AGENTS.md",
    "supports_skill": true,
    "icon_key": "kimi-code"
  },
  {
    "slug": "minimax-code",
    "name": "MiniMax Code",
    "short_label": "MiniMax",
    "category": "domestic",
    "vendor": "MiniMax",
    "homepage": "https://code.minimax.cn",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "minimax",
      "mcode",
      "minimax-cli",
      "minimaxcode",
      "hailuo"
    ],
    "probe_dirs": [
      ".minimax"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".minimax/AGENTS.md",
    "supports_skill": true,
    "icon_key": "minimax-code"
  },
  {
    "slug": "zcode",
    "name": "ZCode",
    "short_label": "ZCode",
    "category": "domestic",
    "vendor": "智谱 AI (Z.ai)",
    "homepage": "https://github.com/zai-org/ZCode",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "z-code",
      "zcode-cli",
      "zai",
      "z.ai",
      "zhipu",
      "zhipuai",
      "glm",
      "glm-code",
      "智谱"
    ],
    "probe_dirs": [
      ".zcode"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".zcode/AGENTS.md",
    "supports_skill": true,
    "icon_key": "zcode"
  },
  {
    "slug": "doubao",
    "name": "豆包",
    "short_label": "豆包",
    "category": "domestic",
    "vendor": "字节跳动",
    "homepage": "https://www.doubao.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "doubao-cli",
      "doubao-agent",
      "doubao-work",
      "字节豆包"
    ],
    "probe_dirs": [
      "Doubao/skills",
      "AppData/Local/Doubao"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": null,
    "supports_skill": true,
    "icon_key": "doubao"
  },
  {
    "slug": "qwen-code",
    "name": "Qwen Code",
    "short_label": "QwenCode",
    "category": "domestic",
    "vendor": "阿里云通义千问",
    "homepage": "https://github.com/QwenLM/qwen-code",
    "form_factor": "cli",
    "skill_mode": "shared_agents",
    "aliases": [
      "qwen",
      "qwencode",
      "qwen-cli",
      "tongyi",
      "qianwen",
      "通义千问"
    ],
    "probe_dirs": [
      ".qwen"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".qwen/QWEN.md",
    "supports_skill": true,
    "icon_key": "qwen-code"
  },
  {
    "slug": "qoder",
    "name": "Qoder",
    "short_label": "Qoder",
    "category": "domestic",
    "vendor": "阿里巴巴",
    "homepage": "https://qoder.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "qoder-cli",
      "qodercli",
      "qoder-ide",
      "qoderwork",
      "qoder-work"
    ],
    "probe_dirs": [
      ".qoder"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".qoder/AGENTS.md",
    "supports_skill": true,
    "icon_key": "qoder"
  },
  {
    "slug": "qoder-cn",
    "name": "Qoder CN（原通义灵码）",
    "short_label": "Qoder CN",
    "category": "domestic",
    "vendor": "阿里云",
    "homepage": "https://qoder.cn",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "qodercn",
      "qoder_cn",
      "qoderclicn",
      "lingma",
      "tongyi-lingma",
      "通义灵码",
      "灵码"
    ],
    "probe_dirs": [
      ".qoder-cn",
      ".lingma"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".qoder-cn/AGENTS.md",
    "supports_skill": true,
    "icon_key": "qoder-cn"
  },
  {
    "slug": "comate",
    "name": "文心快码 Comate",
    "short_label": "Comate",
    "category": "domestic",
    "vendor": "百度",
    "homepage": "https://comate.baidu.com",
    "form_factor": "hybrid",
    "skill_mode": "shared_agents",
    "aliases": [
      "baidu-comate",
      "wenxin-comate",
      "comate-cli",
      "文心快码",
      "快码",
      "baidu"
    ],
    "probe_dirs": [
      ".comate"
    ],
    "skill_rel": ".agents/skills/vetrobox/SKILL.md",
    "rules_rel": ".comate/AGENTS.md",
    "supports_skill": true,
    "icon_key": "comate"
  },
  {
    "slug": "claude-code",
    "name": "Claude Code",
    "short_label": "Claude",
    "category": "global",
    "vendor": "Anthropic",
    "homepage": "https://claude.com/product/claude-code",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "claude",
      "claudecode",
      "claude_code",
      "claude-cli",
      "anthropic"
    ],
    "probe_dirs": [
      ".claude"
    ],
    "skill_rel": ".claude/skills/vetrobox/SKILL.md",
    "rules_rel": ".claude/CLAUDE.md",
    "supports_skill": true,
    "icon_key": "claude-code"
  },
  {
    "slug": "kiro",
    "name": "Kiro",
    "short_label": "Kiro",
    "category": "global",
    "vendor": "AWS",
    "homepage": "https://kiro.dev",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "kiro-ide",
      "kiro-cli",
      "aws-kiro"
    ],
    "probe_dirs": [
      ".kiro"
    ],
    "skill_rel": ".kiro/skills/vetrobox/SKILL.md",
    "rules_rel": ".kiro/AGENTS.md",
    "supports_skill": true,
    "icon_key": "kiro"
  },
  {
    "slug": "hermes",
    "name": "Hermes Agent",
    "short_label": "Hermes",
    "category": "global",
    "vendor": "Nous Research",
    "homepage": "https://github.com/NousResearch/hermes-agent",
    "form_factor": "cli",
    "skill_mode": "dedicated",
    "aliases": [
      "hermes-agent",
      "nous-hermes",
      "hermes-cli"
    ],
    "probe_dirs": [
      ".hermes"
    ],
    "skill_rel": ".hermes/skills/vetrobox/SKILL.md",
    "rules_rel": ".hermes/AGENTS.md",
    "supports_skill": true,
    "icon_key": "hermes"
  },
  {
    "slug": "openhands",
    "name": "OpenHands",
    "short_label": "OpenHands",
    "category": "global",
    "vendor": "All Hands AI",
    "homepage": "https://github.com/OpenHands/OpenHands",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "open-hands",
      "openhands-cli",
      "all-hands"
    ],
    "probe_dirs": [
      ".openhands"
    ],
    "skill_rel": ".openhands/skills/vetrobox/SKILL.md",
    "rules_rel": ".openhands/AGENTS.md",
    "supports_skill": true,
    "icon_key": "openhands"
  },
  {
    "slug": "continue",
    "name": "Continue",
    "short_label": "Continue",
    "category": "global",
    "vendor": "Continue",
    "homepage": "https://continue.dev",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "continue-dev",
      "continuedev",
      "continue-cli"
    ],
    "probe_dirs": [
      ".continue"
    ],
    "skill_rel": ".continue/skills/vetrobox/SKILL.md",
    "rules_rel": ".continue/AGENTS.md",
    "supports_skill": true,
    "icon_key": "continue"
  },
  {
    "slug": "trae",
    "name": "TRAE",
    "short_label": "TRAE",
    "category": "domestic",
    "vendor": "字节跳动（国际）",
    "homepage": "https://www.trae.ai",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "trae-ide",
      "trae-ai",
      "trae-intl",
      "trae-cli"
    ],
    "probe_dirs": [
      ".trae"
    ],
    "skill_rel": ".trae/skills/vetrobox/SKILL.md",
    "rules_rel": ".trae/AGENTS.md",
    "supports_skill": true,
    "icon_key": "trae"
  },
  {
    "slug": "trae-cn",
    "name": "TRAE CN",
    "short_label": "TRAE CN",
    "category": "domestic",
    "vendor": "字节跳动（国内）",
    "homepage": "https://www.trae.cn",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "traecn",
      "trae_cn",
      "marscode",
      "doubao-marscode",
      "豆包marscode"
    ],
    "probe_dirs": [
      ".trae-cn"
    ],
    "skill_rel": ".trae-cn/skills/vetrobox/SKILL.md",
    "rules_rel": ".trae-cn/AGENTS.md",
    "supports_skill": true,
    "icon_key": "trae-cn"
  },
  {
    "slug": "codebuddy",
    "name": "CodeBuddy",
    "short_label": "CodeBud",
    "category": "domestic",
    "vendor": "腾讯云",
    "homepage": "https://copilot.tencent.com",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "code-buddy",
      "codebuddy-code",
      "workbuddy-code",
      "cbc",
      "tencent-codebuddy",
      "腾讯云代码助手",
      "代码助手"
    ],
    "probe_dirs": [
      ".codebuddy"
    ],
    "skill_rel": ".codebuddy/skills/vetrobox/SKILL.md",
    "rules_rel": ".codebuddy/AGENTS.md",
    "supports_skill": true,
    "icon_key": "codebuddy"
  },
  {
    "slug": "workbuddy",
    "name": "WorkBuddy",
    "short_label": "WorkBud",
    "category": "domestic",
    "vendor": "腾讯",
    "homepage": "https://www.codebuddy.cn/work",
    "form_factor": "desktop",
    "skill_mode": "dedicated",
    "aliases": [
      "work-buddy",
      "wb",
      "腾讯workbuddy"
    ],
    "probe_dirs": [
      ".workbuddy"
    ],
    "skill_rel": ".workbuddy/skills/vetrobox/SKILL.md",
    "rules_rel": ".workbuddy/AGENTS.md",
    "supports_skill": true,
    "icon_key": "workbuddy"
  },
  {
    "slug": "codearts-agent",
    "name": "华为云码道 CodeArts",
    "short_label": "CodeArts",
    "category": "domestic",
    "vendor": "华为云",
    "homepage": "https://www.huaweicloud.com/product/codearts.html",
    "form_factor": "hybrid",
    "skill_mode": "dedicated",
    "aliases": [
      "codearts",
      "codearts-doer",
      "codeartsdoer",
      "huawei-codearts",
      "码道",
      "华为云码道"
    ],
    "probe_dirs": [
      ".codeartsdoer"
    ],
    "skill_rel": ".codeartsdoer/skills/vetrobox/SKILL.md",
    "rules_rel": ".codeartsdoer/AGENTS.md",
    "supports_skill": true,
    "icon_key": "codearts-agent"
  },
  {
    "slug": "orca",
    "name": "Orca",
    "short_label": "Orca",
    "category": "orchestrator",
    "vendor": "Stably / Orca",
    "homepage": "https://orca.dev",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "orca-ade",
      "orca-app",
      "orca-cli"
    ],
    "probe_dirs": [
      ".orca",
      "AppData/Roaming/orca"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "orca"
  },
  {
    "slug": "t3-code",
    "name": "T3 Code",
    "short_label": "T3 Code",
    "category": "orchestrator",
    "vendor": "Ping Labs",
    "homepage": "https://github.com/pingdotgg/t3code",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "t3code",
      "t3",
      "ping-t3code"
    ],
    "probe_dirs": [
      ".t3"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "t3-code"
  },
  {
    "slug": "mira",
    "name": "Mira",
    "short_label": "Mira",
    "category": "orchestrator",
    "vendor": "Dadao",
    "homepage": "https://mira.pro",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "mirasim",
      "mira-pro",
      "mira-ade",
      "mira-workspace"
    ],
    "probe_dirs": [
      ".mira",
      "AppData/Roaming/Mira"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "mira"
  },
  {
    "slug": "conductor",
    "name": "Conductor",
    "short_label": "Conductor",
    "category": "orchestrator",
    "vendor": "Melty Labs",
    "homepage": "https://www.conductor.build",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "conductor-build",
      "conductor-ade"
    ],
    "probe_dirs": [
      ".conductor"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "conductor"
  },
  {
    "slug": "paradev",
    "name": "Paradev",
    "short_label": "Paradev",
    "category": "orchestrator",
    "vendor": "Paradev (Superset)",
    "homepage": "https://paradev.com",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "superset",
      "superset-sh",
      "paradev-ade"
    ],
    "probe_dirs": [
      ".paradev",
      ".superset"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "paradev"
  },
  {
    "slug": "vibe-kanban",
    "name": "Vibe Kanban",
    "short_label": "VibeKB",
    "category": "orchestrator",
    "vendor": "Bloop AI",
    "homepage": "https://www.vibekanban.com",
    "form_factor": "desktop",
    "skill_mode": "orchestrator",
    "aliases": [
      "vibekanban",
      "vibe-kb",
      "bloop-vibe-kanban"
    ],
    "probe_dirs": [
      ".vibe-kanban"
    ],
    "skill_rel": null,
    "rules_rel": null,
    "supports_skill": false,
    "icon_key": "vibe-kanban"
  }
] as AgentSpec[]);

// ============================================================================
// Runtime Registry State (Backend-authoritative in Tauri, Built-in in Browser)
// ============================================================================

interface RegistryIndex {
  specs: readonly AgentSpec[];
  bySlug: Map<string, AgentSpec>;
  byExact: Map<string, AgentSpec>;
  bySepNorm: Map<string, AgentSpec>;
  byCompact: Map<string, AgentSpec>;
}

const BUILTIN_BY_SLUG = new Map<string, AgentSpec>(
  BUILTIN_AGENT_REGISTRY.map((s) => [s.slug.toLowerCase(), s]),
);

function normalizeSeparators(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function normalizeCompact(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, "");
}

function buildIndex(specs: readonly AgentSpec[]): RegistryIndex {
  const bySlug = new Map<string, AgentSpec>();
  const byExact = new Map<string, AgentSpec>();
  const bySepNorm = new Map<string, AgentSpec>();
  const byCompact = new Map<string, AgentSpec>();

  const registerKey = (rawKey: string, spec: AgentSpec, override: boolean) => {
    const exact = rawKey.trim().toLowerCase();
    if (!exact) return;
    if (override || !byExact.has(exact)) byExact.set(exact, spec);

    const sep = normalizeSeparators(exact);
    if (sep && (override || !bySepNorm.has(sep))) bySepNorm.set(sep, spec);

    const compact = normalizeCompact(exact);
    if (compact && (override || !byCompact.has(compact))) byCompact.set(compact, spec);
  };

  // Pass 1: register canonical slugs first so they always take priority.
  for (const spec of specs) {
    const slug = spec.slug.trim().toLowerCase();
    if (!slug) continue;
    bySlug.set(slug, spec);
    registerKey(slug, spec, true);
  }

  // Pass 2: register display names and aliases without clobbering canonical slugs.
  for (const spec of specs) {
    registerKey(spec.name, spec, false);
    for (const alias of spec.aliases) {
      registerKey(alias, spec, false);
    }
  }

  return { specs, bySlug, byExact, bySepNorm, byCompact };
}

let activeIndex: RegistryIndex = buildIndex(BUILTIN_AGENT_REGISTRY);
let registryVersion = 0;
let backendSyncPromise: Promise<readonly AgentSpec[]> | null = null;
const registryListeners = new Set<() => void>();

function notifyRegistryListeners(): void {
  registryVersion += 1;
  for (const fn of registryListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeAgentRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

export function getAgentRegistryVersion(): number {
  return registryVersion;
}

export function getAgentRegistry(): readonly AgentSpec[] {
  return activeIndex.specs;
}

export function getAgentSpec(slug: string): AgentSpec | undefined {
  return activeIndex.bySlug.get(slug.trim().toLowerCase());
}

/**
 * Merges authoritative backend registry entries (`list_agent_registry` result).
 * Backend entries take precedence; missing `icon_key` or empty `short_label` fall back to built-in.
 */
export function mergeBackendAgentRegistry(backendSpecs: readonly AgentSpec[]): readonly AgentSpec[] {
  if (!Array.isArray(backendSpecs) || backendSpecs.length === 0) {
    return activeIndex.specs;
  }
  const merged: AgentSpec[] = [];
  const seen = new Set<string>();
  for (const raw of backendSpecs) {
    if (!raw || typeof raw.slug !== "string") continue;
    const slug = raw.slug.trim().toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const fallback = BUILTIN_BY_SLUG.get(slug);
    const mergedAliases = Array.from(
      new Set([
        ...(Array.isArray(raw.aliases) ? raw.aliases : []),
        ...(fallback?.aliases ?? []),
      ]),
    );
    const shortLabel = (raw.short_label || fallback?.short_label || slug).trim();
    const iconKey = (raw.icon_key || fallback?.icon_key || slug).trim().toLowerCase();
    merged.push({
      ...raw,
      slug,
      name: (raw.name || fallback?.name || slug).trim(),
      short_label: truncateCodepoints(shortLabel, 8),
      aliases: mergedAliases,
      probe_dirs: Array.isArray(raw.probe_dirs) ? raw.probe_dirs : fallback?.probe_dirs ?? [],
      icon_key: iconKey,
    });
  }
  if (merged.length === 0) return activeIndex.specs;
  activeIndex = buildIndex(Object.freeze(merged));
  notifyRegistryListeners();
  return activeIndex.specs;
}

export function resetAgentRegistryCache(): void {
  activeIndex = buildIndex(BUILTIN_AGENT_REGISTRY);
  backendSyncPromise = null;
  notifyRegistryListeners();
}

/**
 * Synchronizes the unified registry from Tauri backend (`list_agent_registry`).
 * In browser preview or if the backend command is unavailable, returns the built-in registry.
 */
export async function syncAgentRegistryFromBackend(force = false): Promise<readonly AgentSpec[]> {
  if (!isTauri()) return activeIndex.specs;
  if (backendSyncPromise && !force) return backendSyncPromise;

  backendSyncPromise = (async () => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const specs = await invoke<AgentSpec[]>("list_agent_registry");
      return mergeBackendAgentRegistry(specs);
    } catch {
      return activeIndex.specs;
    }
  })();

  return backendSyncPromise;
}

// Lazy non-blocking hydration when running inside Tauri desktop shell.
if (isTauri()) {
  void syncAgentRegistryFromBackend();
}

// ============================================================================
// Multi-Stage Resolution & Adversarial Sanitization
// ============================================================================

const MANUAL_TOKENS = new Set<string>([
  "",
  "manual",
  "human",
  "user",
  "none",
  "unknown",
  "null",
  "undefined",
  "n/a",
  "-",
  "手动",
  "人工",
]);

// Known AI vendor / package prefixes when callers pass `vendor/model` or `@scope/pkg`.
const KNOWN_VENDOR_PREFIXES = new Set<string>([
  "anthropic",
  "@anthropic-ai",
  "openai",
  "@openai",
  "google",
  "@google",
  "google-gemini",
  "xai",
  "spacex",
  "deepseek",
  "deepseek-ai",
  "@deepseek-ai",
  "moonshot",
  "moonshotai",
  "minimax",
  "@minimax-ai",
  "minimax-ai",
  "qwen",
  "qwenlm",
  "@qwen-code",
  "zhipu",
  "zhipuai",
  "zai",
  "zai-org",
  "stepfun",
  "stepfun-ai",
  "baidu",
  "alibaba",
  "tencent",
  "@tencent-ai",
  "bytedance",
  "huawei",
  "huaweicloud",
  "github",
  "aws",
  "jetbrains",
  "cognition",
  "factory",
  "sourcegraph",
  "block",
  "sst",
  "charmbracelet",
  "pingdotgg",
  "augmentcode",
  "@augmentcode",
  "@qoder-ai",
]);

// Ordered model-family prefix patterns (longer / more specific first).
const MODEL_FAMILY_RULES: ReadonlyArray<{ pattern: RegExp; slug: string }> = [
  { pattern: /^claude(?:[-_.\s]|$)/i, slug: "claude-code" },
  { pattern: /^(?:sonnet|opus|haiku)(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "claude-code" },
  { pattern: /^gpt(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "codex" },
  { pattern: /^chatgpt(?:[-_.\s]|$)/i, slug: "codex" },
  { pattern: /^codex(?:[-_.\s]|$)/i, slug: "codex" },
  { pattern: /^o[134](?:[-_.\s](?:mini|pro|preview|high|medium|low)|[-_.\s]?\d|$)/i, slug: "codex" },
  { pattern: /^gemini(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "gemini-cli" },
  { pattern: /^grok(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "grok-build" },
  { pattern: /^cursor(?:[-_.\s]|\d|$)/i, slug: "grok-build" },
  { pattern: /^deepseek(?:[-_.\s]|$)/i, slug: "dsh" },
  { pattern: /^qwen(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "qwen-code" },
  { pattern: /^kimi(?:[-_.\s]|$)/i, slug: "kimi-code" },
  { pattern: /^minimax(?:[-_.\s]|$)/i, slug: "minimax-code" },
  { pattern: /^glm(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "zcode" },
  { pattern: /^ernie(?:[-_.\s]?\d|[-_.\s]|$)/i, slug: "comate" },
  { pattern: /^trae[-_.\s]cn(?:[-_.\s]|$)/i, slug: "trae-cn" },
  { pattern: /^qoder[-_.\s]cn(?:[-_.\s]|$)/i, slug: "qoder-cn" },
  { pattern: /^qoder[-_.\s]?work(?:[-_.\s]|$)/i, slug: "qoder" },
  { pattern: /^devin(?:[-_.\s]|$)/i, slug: "devin" },
  { pattern: /^windsurf(?:[-_.\s]|$)/i, slug: "devin" },
  { pattern: /^antigravity(?:[-_.\s]|$)/i, slug: "antigravity" },
  { pattern: /^copilot(?:[-_.\s]|$)/i, slug: "github-copilot" },
];

// Invisible control, zero-width, bidi override, soft hyphen, BOM characters.
const CONTROL_AND_INVISIBLE_RE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/g;

// Full URLs or dangerous URI schemes.
const URL_RE = /\b(?:https?|ftp|ftps|file|ws|wss):\/\/\S+/gi;
const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript|data):[^\s]*/gi;

// Hostile path traversal, Windows drive paths, absolute POSIX paths, or HTML injection markers.
const HOSTILE_OR_PATH_RE =
  /(?:https?|ftp|file|javascript|vbscript|data):|\/\/|\.\.[\\/]|[\\/]\.\.|^[\\/]|^~[\\/]|^[a-zA-Z]:[\\/]|\\|<[^>]*>/i;

const KNOWN_SCRIPT_EXT_RE = /\.(?:exe|cmd|bat|ps1|sh|zsh|bash|py|js|mjs|cjs|ts|bin|app)$/i;

const VERSION_SUFFIX_PATTERNS: readonly RegExp[] = [
  /@[^\s@]+$/,
  /[\s_-]+v\d+(?:\.\d+){0,3}(?:[-_.](?:alpha|beta|rc|preview|dev|nightly|canary|latest|final)\d*)?$/i,
  /[\s_-]+\d+(?:\.\d+){1,3}(?:[-_.](?:alpha|beta|rc|preview|dev|nightly|canary|latest|final)\d*)?$/i,
  /[\s_-]+(?:20\d{2}[-_]?\d{2}[-_]?\d{2}|\d{8})$/,
  /\s+v?\d+(?:\.\d+)*$/i,
];

function stripInvisible(input: string): string {
  return input.replace(CONTROL_AND_INVISIBLE_RE, "");
}

function truncateCodepoints(input: string, maxLen: number): string {
  const chars = Array.from(input);
  if (chars.length <= maxLen) return input;
  if (maxLen <= 1) return chars.slice(0, maxLen).join("");
  return `${chars.slice(0, maxLen - 1).join("")}…`;
}

function stripVersionSuffixes(input: string): string {
  let cur = input.trim();
  for (let pass = 0; pass < 3; pass++) {
    let next = cur;
    for (const re of VERSION_SUFFIX_PATTERNS) {
      next = next.replace(re, "").trim();
    }
    if (next === cur || !next) break;
    cur = next;
  }
  return cur;
}

function lookupSpec(candidate: string): AgentSpec | undefined {
  const lower = candidate.trim().toLowerCase();
  if (!lower) return undefined;
  const exact = activeIndex.byExact.get(lower);
  if (exact) return exact;
  const sep = normalizeSeparators(lower);
  if (sep) {
    const bySep = activeIndex.bySepNorm.get(sep);
    if (bySep) return bySep;
  }
  const compact = normalizeCompact(lower);
  if (compact) {
    const byComp = activeIndex.byCompact.get(compact);
    if (byComp) return byComp;
  }
  return undefined;
}

function matchModelFamily(candidate: string): AgentSpec | undefined {
  const sep = normalizeSeparators(candidate);
  if (!sep) return undefined;
  for (const rule of MODEL_FAMILY_RULES) {
    if (rule.pattern.test(sep)) {
      const spec = activeIndex.bySlug.get(rule.slug);
      if (spec) return spec;
    }
  }
  return undefined;
}

function makeKnownResult(spec: AgentSpec, raw: string): ResolvedAgentInfo {
  const iconKey = hasAgentIcon(spec.icon_key)
    ? spec.icon_key
    : hasAgentIcon(spec.slug)
      ? spec.slug
      : null;
  return {
    slug: spec.slug,
    label: spec.name,
    short: truncateCodepoints(spec.short_label, 8),
    iconKey,
    known: true,
    isManual: false,
    raw,
    category: spec.category,
  };
}

function makeManualResult(raw: string): ResolvedAgentInfo {
  return {
    slug: "manual",
    label: "手动",
    short: "手动",
    iconKey: null,
    known: false,
    isManual: true,
    raw,
  };
}

/**
 * Sanitizes an untrusted/unknown agent identifier:
 * strips HTML/script blocks, URLs, filesystem paths & traversal, version suffixes,
 * control/zero-width/bidi characters, and enforces Unicode-safe length bounds.
 */
export function sanitizeUnknownAgentName(rawInput: string): {
  slug: string;
  label: string;
  short: string;
} {
  let s = stripInvisible(rawInput);

  // 1. Strip script/style blocks completely, then any remaining HTML tags & angle brackets.
  s = s
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ");

  // 2. Strip URLs and dangerous schemes.
  s = s.replace(URL_RE, " ").replace(DANGEROUS_SCHEME_RE, " ");

  // 3. Strip common internal namespace prefix (e.g. "mod:demo-feed" -> "demo-feed").
  s = s.trim().replace(/^(?:mod|agent|tool|cli|custom):/i, "").trim();

  // 4. Strip Windows drive letters, path traversal, and directory components.
  s = s.replace(/^[a-zA-Z]:[\\/]+/, "");
  if (s.includes("/") || s.includes("\\")) {
    const hasTraversal = s.includes("..");
    const segments = s
      .split(/[\\/]+/)
      .map((seg) => seg.trim())
      .filter((seg) => seg.length > 0 && seg !== "." && seg !== ".." && !/^\.+$/.test(seg));
    if (hasTraversal && segments.length > 0) {
      // Reject classic traversal targets (e.g. "../../etc/passwd") rather than echoing sensitive OS paths.
      const last = segments[segments.length - 1];
      const joinedLower = segments.join("/").toLowerCase();
      if (
        /(?:^|\/)(?:etc\/passwd|etc\/shadow|windows\/system32|win\.ini|boot\.ini)/.test(
          joinedLower,
        )
      ) {
        s = "";
      } else {
        s = last;
      }
    } else {
      s = segments.length > 0 ? segments[segments.length - 1] : "";
    }
  }

  // 5. Strip residual traversal dots, unsafe chars, executable extensions, and version suffixes.
  s = s
    .replace(/\.{2,}/g, " ")
    .replace(/[<>`"'\\/|;{}\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  s = s.replace(KNOWN_SCRIPT_EXT_RE, "").trim();
  s = stripVersionSuffixes(s);
  s = s.replace(/^[-_.:~]+|[-_.:~]+$/g, "").trim();

  if (!s) {
    return { slug: "custom", label: "未知来源", short: "未知来源" };
  }

  const label = truncateCodepoints(s, 24);
  const short = truncateCodepoints(s, 8);
  const rawSlug = s
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const slug = truncateCodepoints(rawSlug || "custom", 32);

  return { slug, label, short };
}

/**
 * Resolves any raw agent/model/source string into a canonical `ResolvedAgentInfo`.
 *
 * Resolution pipeline:
 * 0. Strip invisible/control chars; detect empty or manual keywords -> `manual`.
 * 1. Guard against URL / filesystem path / HTML injection -> skip known matching, go straight to sanitization.
 * 2. Exact / separator-normalized / compact alias match (plus known `vendor/model` or `@scope/pkg` stripping).
 * 3. Version-suffix stripping + alias match.
 * 4. Model-family prefix map (e.g. `claude-3.5-sonnet`, `gpt-5.2-codex`, `gemini-2.5-pro`, `deepseek-r1`).
 * 5. Unknown source sanitization (`known: false`, `iconKey: null`).
 */
export function resolveAgent(raw: string | null | undefined): ResolvedAgentInfo {
  const original = raw == null ? "" : String(raw);
  const stripped = stripInvisible(original).replace(/\s+/g, " ").trim();

  if (!stripped || MANUAL_TOKENS.has(stripped.toLowerCase())) {
    return makeManualResult(stripped);
  }

  // Do not let URLs, path traversals, filesystem paths, or HTML injections spoof known agents.
  if (!HOSTILE_OR_PATH_RE.test(stripped)) {
    // Strip harmless `agent:` / `cli:` / `tool:` prefix (preserve `mod:` as custom module source).
    const unprefixed = stripped.replace(/^(?:agent|cli|tool):/i, "").trim();
    const isModSource = /^mod:/i.test(stripped);

    if (!isModSource && unprefixed) {
      // Stage 1: Exact / alias / separator-normalized / compact match.
      const direct = lookupSpec(unprefixed);
      if (direct) return makeKnownResult(direct, stripped);

      // Stage 1b: Handle legitimate `vendor/agent-or-model` or `@scope/pkg` forms (single slash).
      const slashParts = unprefixed.split("/");
      let candidate = unprefixed;
      if (slashParts.length === 2) {
        const [scope, sub] = slashParts;
        if (KNOWN_VENDOR_PREFIXES.has(scope.toLowerCase()) && sub.trim()) {
          candidate = sub.trim();
          const scopedDirect = lookupSpec(candidate);
          if (scopedDirect) return makeKnownResult(scopedDirect, stripped);
          // Special npm package case: `@minimax-ai/code` -> minimax-code
          if (scope.toLowerCase() === "@minimax-ai" && candidate.toLowerCase() === "code") {
            const mm = activeIndex.bySlug.get("minimax-code");
            if (mm) return makeKnownResult(mm, stripped);
          }
        }
      }

      // Stage 2: Version-suffix stripped match (e.g. `claude-code@1.2.3`, `opencode v1.4`, `cline-3.18.0`).
      const versionStripped = stripVersionSuffixes(candidate);
      if (versionStripped && versionStripped !== candidate) {
        const byNoVer = lookupSpec(versionStripped);
        if (byNoVer) return makeKnownResult(byNoVer, stripped);
      }

      // Stage 3: Model-family & multi-token prefix mapping (e.g. `claude-3.5-sonnet`, `gpt-5`, `gemini-2.5-pro`).
      const byFamily =
        matchModelFamily(candidate) ??
        (versionStripped ? matchModelFamily(versionStripped) : undefined);
      if (byFamily) return makeKnownResult(byFamily, stripped);

      // Stage 4: Check leading token against canonical registry slugs / unambiguous aliases (length >= 4).
      const firstToken = normalizeSeparators(versionStripped || candidate).split("-")[0];
      if (firstToken && firstToken.length >= 4) {
        const byFirst = activeIndex.bySlug.get(firstToken) ?? activeIndex.byExact.get(firstToken);
        if (byFirst) return makeKnownResult(byFirst, stripped);
      }
    }
  }

  // Stage 5: Sanitized unknown source.
  const sanitized = sanitizeUnknownAgentName(original);
  return {
    slug: sanitized.slug,
    label: sanitized.label,
    short: sanitized.short,
    iconKey: null,
    known: false,
    isManual: false,
    raw: stripped,
  };
}

/**
 * Resolves an AI Integration client ID (`AiClientStatus.id`) to an offline icon key.
 * Returns `null` for user custom directories (`custom:...`) or unrecognized clients (fallback to generic Bot).
 */
export function aiClientIconKey(clientId: string | null | undefined): string | null {
  if (!clientId) return null;
  const trimmed = stripInvisible(String(clientId)).trim();
  if (!trimmed) return null;
  if (/^custom:/i.test(trimmed)) return null;

  const resolved = resolveAgent(trimmed);
  if (resolved.known && resolved.iconKey && hasAgentIcon(resolved.iconKey)) {
    return resolved.iconKey;
  }

  const normalized = normalizeSeparators(trimmed);
  if (hasAgentIcon(normalized)) return normalized;
  return null;
}

/**
 * Async helper that queries `@core` `resolve_agent_source` in Tauri runtime, falling back to local `resolveAgent`.
 */
export async function resolveAgentViaBackend(
  raw: string | null | undefined,
): Promise<ResolvedAgentInfo> {
  const local = resolveAgent(raw);
  if (!isTauri() || !raw) return local;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const res = await invoke<BackendResolvedAgent>("resolve_agent_source", { raw });
    if (res.matched_by === "manual") return makeManualResult(res.raw || "");
    if (res.known) {
      const spec = activeIndex.bySlug.get(res.slug.toLowerCase());
      const iconKey = spec
        ? hasAgentIcon(spec.icon_key)
          ? spec.icon_key
          : hasAgentIcon(spec.slug)
            ? spec.slug
            : null
        : hasAgentIcon(res.slug)
          ? res.slug
          : null;
      return {
        slug: res.slug,
        label: res.name || local.label,
        short: truncateCodepoints(res.short_label || local.short, 8),
        iconKey,
        known: true,
        isManual: false,
        raw: res.raw,
        category: spec?.category,
      };
    }
    return {
      slug: res.slug || local.slug,
      label: res.name || local.label,
      short: truncateCodepoints(res.short_label || local.short, 8),
      iconKey: null,
      known: false,
      isManual: false,
      raw: res.raw,
    };
  } catch {
    return local;
  }
}
