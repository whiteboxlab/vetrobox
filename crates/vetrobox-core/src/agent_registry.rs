//! Single-source-of-truth 2026-12 AI Agent / Harness Registry & Multi-Strength Resolver.
//!
//! Shared across:
//!   1. `skill_sync` & Tauri AI integration installer (global `SKILL.md` directory sync)
//!   2. CLI `--agent <slug>` & Store write-path normalization (items, ideas, signals, notify)
//!   3. Frontend task cards, detail drawers & `vb agents --json`

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy)]
pub struct AgentSpec {
    pub slug: &'static str,
    pub name: &'static str,
    pub short_label: &'static str,
    /// "universal" | "global" | "domestic" | "orchestrator"
    pub category: &'static str,
    pub vendor: &'static str,
    pub homepage: &'static str,
    pub form_factor: &'static str,
    pub aliases: &'static [&'static str],
    /// Home-relative directories/files probed to detect local installation (zero hardcoded user paths).
    pub probe_dirs: &'static [&'static str],
    /// Primary home-relative `SKILL.md` path (`None` for orchestrators without an independent global skill dir).
    pub skill_rel: Option<&'static str>,
    /// Optional legacy/regional fallback `(probe_dir, skill_rel)` used when primary probe dir is absent.
    pub alt_skill_rels: &'static [(&'static str, &'static str)],
    /// Home-relative global rules / `AGENTS.md` path (informational).
    pub rules_rel: Option<&'static str>,
    pub icon_key: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSpecDto {
    pub slug: String,
    pub name: String,
    pub short_label: String,
    pub category: String,
    pub vendor: String,
    pub homepage: String,
    pub form_factor: String,
    pub aliases: Vec<String>,
    pub probe_dirs: Vec<String>,
    pub skill_rel: Option<String>,
    pub rules_rel: Option<String>,
    pub supports_skill: bool,
    pub icon_key: String,
}

impl From<&AgentSpec> for AgentSpecDto {
    fn from(s: &AgentSpec) -> Self {
        Self {
            slug: s.slug.to_string(),
            name: s.name.to_string(),
            short_label: s.short_label.to_string(),
            category: s.category.to_string(),
            vendor: s.vendor.to_string(),
            homepage: s.homepage.to_string(),
            form_factor: s.form_factor.to_string(),
            aliases: s.aliases.iter().map(|a| (*a).to_string()).collect(),
            probe_dirs: s.probe_dirs.iter().map(|p| (*p).to_string()).collect(),
            skill_rel: s.skill_rel.map(str::to_string),
            rules_rel: s.rules_rel.map(str::to_string),
            supports_skill: s.skill_rel.is_some(),
            icon_key: s.icon_key.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedAgent {
    pub raw: String,
    pub slug: String,
    pub name: String,
    pub short_label: String,
    pub known: bool,
    /// "manual" | "exact" | "alias" | "normalized" | "prefix" | "model_map" | "custom"
    pub matched_by: String,
}

/// Canonical 38-entry 2026-12 verified Agent / Harness Registry (1 universal + 20 global + 2 orchestrators + 15 domestic).
pub const AGENT_REGISTRY: &[AgentSpec] = &[
    // ---- Universal Open Standard (1) ----
    AgentSpec {
        slug: "agents",
        name: "Agent Skills 通用",
        short_label: "Agents",
        category: "universal",
        vendor: "Agent Skills Open Standard",
        homepage: "https://agentskills.io",
        form_factor: "hybrid",
        aliases: &[
            "agent-skills",
            "agentskills",
            "universal",
            "universal-skills",
            "shared-skills",
            "aaif",
        ],
        probe_dirs: &[".agents"],
        skill_rel: Some(".agents/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".agents/AGENTS.md"),
        icon_key: "agents",
    },
    // ---- Global Agents / Harnesses (20) ----
    AgentSpec {
        slug: "antigravity",
        name: "Antigravity",
        short_label: "AGY",
        category: "global",
        vendor: "Google",
        homepage: "https://antigravity.google",
        form_factor: "hybrid",
        aliases: &[
            "agy",
            "agy-cli",
            "google-antigravity",
            "antigravity-ide",
            "antigravity-cli",
        ],
        probe_dirs: &[
            ".gemini/config",
            ".gemini/antigravity-cli",
            "AppData/Local/Programs/antigravity",
        ],
        skill_rel: Some(".gemini/config/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".gemini/AGENTS.md"),
        icon_key: "antigravity",
    },
    AgentSpec {
        slug: "claude-code",
        name: "Claude Code",
        short_label: "Claude",
        category: "global",
        vendor: "Anthropic",
        homepage: "https://claude.com/product/claude-code",
        form_factor: "hybrid",
        aliases: &[
            "claude",
            "claudecode",
            "claude_code",
            "claude-cli",
            "anthropic",
        ],
        probe_dirs: &[".claude"],
        skill_rel: Some(".claude/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".claude/CLAUDE.md"),
        icon_key: "claude-code",
    },
    AgentSpec {
        slug: "codex",
        name: "Codex",
        short_label: "Codex",
        category: "global",
        vendor: "OpenAI",
        homepage: "https://openai.com/codex",
        form_factor: "hybrid",
        aliases: &["codex-cli", "openai-codex", "codex-app", "openai"],
        probe_dirs: &[".codex"],
        skill_rel: Some(".codex/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".codex/AGENTS.md"),
        icon_key: "codex",
    },
    AgentSpec {
        slug: "grok-build",
        name: "Grok Build",
        short_label: "Grok",
        category: "global",
        vendor: "xAI / SpaceXSI",
        homepage: "https://cursor.com",
        form_factor: "hybrid",
        aliases: &[
            "cursor",
            "cursor-ide",
            "cursor-agent",
            "cursor-cli",
            "grok",
            "grokbuild",
            "grok_build",
            "grok-tui",
            "anysphere",
            "xai",
        ],
        probe_dirs: &[".cursor", ".grok"],
        skill_rel: Some(".cursor/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[(".grok", ".grok/skills/vetrobox/SKILL.md")],
        rules_rel: Some(".agents/AGENTS.md"),
        icon_key: "grok-build",
    },
    AgentSpec {
        slug: "gemini-cli",
        name: "Gemini CLI",
        short_label: "Gemini",
        category: "global",
        vendor: "Google",
        homepage: "https://geminicli.com",
        form_factor: "cli",
        aliases: &["gemini", "geminicli", "gemini_cli", "google-gemini"],
        probe_dirs: &[".gemini/skills", ".gemini/settings.json"],
        skill_rel: Some(".gemini/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".gemini/GEMINI.md"),
        icon_key: "gemini-cli",
    },
    AgentSpec {
        slug: "opencode",
        name: "OpenCode",
        short_label: "OpenCode",
        category: "global",
        vendor: "SST / Anomaly",
        homepage: "https://opencode.ai",
        form_factor: "hybrid",
        aliases: &["open-code", "open_code", "sst-opencode", "sst/opencode"],
        probe_dirs: &[".config/opencode", ".opencode"],
        skill_rel: Some(".config/opencode/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".config/opencode/AGENTS.md"),
        icon_key: "opencode",
    },
    AgentSpec {
        slug: "devin",
        name: "Devin Desktop",
        short_label: "Devin",
        category: "global",
        vendor: "Cognition AI",
        homepage: "https://devin.ai",
        form_factor: "hybrid",
        aliases: &[
            "windsurf",
            "devin-desktop",
            "devin-cli",
            "devin-local",
            "codeium",
            "cascade",
            "cognition",
        ],
        probe_dirs: &[
            ".config/devin",
            "AppData/Roaming/devin",
            ".codeium/windsurf",
            ".windsurf",
        ],
        skill_rel: Some(".config/devin/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[
            (".codeium/windsurf", ".codeium/windsurf/skills/vetrobox/SKILL.md"),
            ("AppData/Roaming/devin", "AppData/Roaming/devin/skills/vetrobox/SKILL.md"),
        ],
        rules_rel: Some(".config/devin/AGENTS.md"),
        icon_key: "devin",
    },
    AgentSpec {
        slug: "github-copilot",
        name: "GitHub Copilot",
        short_label: "Copilot",
        category: "global",
        vendor: "GitHub",
        homepage: "https://github.com/features/copilot",
        form_factor: "hybrid",
        aliases: &[
            "copilot",
            "copilot-cli",
            "gh-copilot",
            "github_copilot",
            "ghcopilot",
        ],
        probe_dirs: &[".copilot"],
        skill_rel: Some(".copilot/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".copilot/copilot-instructions.md"),
        icon_key: "github-copilot",
    },
    AgentSpec {
        slug: "kiro",
        name: "Kiro",
        short_label: "Kiro",
        category: "global",
        vendor: "AWS",
        homepage: "https://kiro.dev",
        form_factor: "hybrid",
        aliases: &["aws-kiro", "kiro-ide", "kiro-cli", "kiro.dev"],
        probe_dirs: &[".kiro"],
        skill_rel: Some(".kiro/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".kiro/steering"),
        icon_key: "kiro",
    },
    AgentSpec {
        slug: "cline",
        name: "Cline",
        short_label: "Cline",
        category: "global",
        vendor: "Cline Bot Inc.",
        homepage: "https://cline.bot",
        form_factor: "hybrid",
        aliases: &["cline-bot", "claude-dev", "cline-cli"],
        probe_dirs: &[".cline"],
        skill_rel: Some(".cline/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".agents/AGENTS.md"),
        icon_key: "cline",
    },
    AgentSpec {
        slug: "roo-code",
        name: "Roo Code",
        short_label: "Roo",
        category: "global",
        vendor: "Roo Code Inc.",
        homepage: "https://roocode.com",
        form_factor: "ide",
        aliases: &["roo", "roocode", "roo_code", "roo-cline", "roocline"],
        probe_dirs: &[".roo"],
        skill_rel: Some(".roo/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".roo/rules"),
        icon_key: "roo-code",
    },
    AgentSpec {
        slug: "openclaw",
        name: "OpenClaw",
        short_label: "OpenClaw",
        category: "global",
        vendor: "OpenClaw Community",
        homepage: "https://openclaw.ai",
        form_factor: "hybrid",
        aliases: &["open-claw", "clawdbot", "moltbot", "clawd"],
        probe_dirs: &[".openclaw"],
        skill_rel: Some(".openclaw/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".openclaw/AGENTS.md"),
        icon_key: "openclaw",
    },
    AgentSpec {
        slug: "droid",
        name: "Factory Droid",
        short_label: "Droid",
        category: "global",
        vendor: "Factory AI",
        homepage: "https://factory.com",
        form_factor: "hybrid",
        aliases: &["factory", "factory-droid", "factory-ai", "factory-cli"],
        probe_dirs: &[".factory"],
        skill_rel: Some(".factory/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".factory/AGENTS.md"),
        icon_key: "droid",
    },
    AgentSpec {
        slug: "amp",
        name: "Amp",
        short_label: "Amp",
        category: "global",
        vendor: "Sourcegraph / Amp",
        homepage: "https://ampcode.com",
        form_factor: "hybrid",
        aliases: &["ampcode", "amp-code", "amp-cli", "sourcegraph-amp"],
        probe_dirs: &[".config/amp", ".amp", ".config/agents"],
        skill_rel: Some(".config/agents/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".config/amp/AGENTS.md"),
        icon_key: "amp",
    },
    AgentSpec {
        slug: "goose",
        name: "Goose",
        short_label: "Goose",
        category: "global",
        vendor: "Block",
        homepage: "https://goose-docs.ai",
        form_factor: "hybrid",
        aliases: &[
            "block-goose",
            "goose-cli",
            "goose-desktop",
            "codename-goose",
        ],
        probe_dirs: &[".config/goose", ".goose", "AppData/Roaming/Block/goose"],
        skill_rel: Some(".config/goose/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".config/goose/AGENTS.md"),
        icon_key: "goose",
    },
    AgentSpec {
        slug: "warp",
        name: "Warp",
        short_label: "Warp",
        category: "global",
        vendor: "Warp",
        homepage: "https://www.warp.dev",
        form_factor: "desktop",
        aliases: &["warp-terminal", "warp-dev", "oz", "warp-oz"],
        probe_dirs: &[".warp"],
        skill_rel: Some(".agents/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".agents/AGENTS.md"),
        icon_key: "warp",
    },
    AgentSpec {
        slug: "zed",
        name: "Zed",
        short_label: "Zed",
        category: "global",
        vendor: "Zed Industries",
        homepage: "https://zed.dev",
        form_factor: "ide",
        aliases: &["zed-editor", "zed-agent", "zed-ai"],
        probe_dirs: &[".config/zed", "AppData/Roaming/Zed"],
        skill_rel: Some(".agents/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some("AppData/Roaming/Zed/AGENTS.md"),
        icon_key: "zed",
    },
    AgentSpec {
        slug: "augment",
        name: "Augment Code",
        short_label: "Augment",
        category: "global",
        vendor: "Augment Code",
        homepage: "https://www.augmentcode.com",
        form_factor: "hybrid",
        aliases: &["auggie", "auggie-cli", "augment-code", "augmentcode"],
        probe_dirs: &[".augment"],
        skill_rel: Some(".augment/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".augment/AGENTS.md"),
        icon_key: "augment",
    },
    AgentSpec {
        slug: "crush",
        name: "Crush",
        short_label: "Crush",
        category: "global",
        vendor: "Charmbracelet",
        homepage: "https://crush.charm.land",
        form_factor: "cli",
        aliases: &["charm-crush", "charmbracelet-crush"],
        probe_dirs: &[".config/crush", "AppData/Local/crush"],
        skill_rel: Some(".config/crush/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[("AppData/Local/crush", "AppData/Local/crush/skills/vetrobox/SKILL.md")],
        rules_rel: Some(".config/crush/AGENTS.md"),
        icon_key: "crush",
    },
    AgentSpec {
        slug: "junie",
        name: "Junie",
        short_label: "Junie",
        category: "global",
        vendor: "JetBrains",
        homepage: "https://www.jetbrains.com/junie",
        form_factor: "hybrid",
        aliases: &["jetbrains-junie", "junie-cli", "jb-junie"],
        probe_dirs: &[".junie"],
        skill_rel: Some(".junie/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".junie/AGENTS.md"),
        icon_key: "junie",
    },
    // ---- Orchestrators (2 — CLI/badge source only; no independent global SKILL.md dir) ----
    AgentSpec {
        slug: "orca",
        name: "Orca",
        short_label: "Orca",
        category: "orchestrator",
        vendor: "Stably AI",
        homepage: "https://orca.dev",
        form_factor: "desktop",
        aliases: &["orca-dev", "orca-ade", "stablyai-orca", "stably-orca"],
        probe_dirs: &[".orca"],
        skill_rel: None,
        alt_skill_rels: &[],
        rules_rel: None,
        icon_key: "orca",
    },
    AgentSpec {
        slug: "t3-code",
        name: "T3 Code",
        short_label: "T3 Code",
        category: "orchestrator",
        vendor: "Ping Labs",
        homepage: "https://t3.codes",
        form_factor: "desktop",
        aliases: &["t3code", "t3", "pingdotgg-t3code", "t3-cli"],
        probe_dirs: &[".t3"],
        skill_rel: None,
        alt_skill_rels: &[],
        rules_rel: None,
        icon_key: "t3-code",
    },
    // ---- Domestic Agents / Harnesses (15) ----
    AgentSpec {
        slug: "trae",
        name: "TRAE",
        short_label: "TRAE",
        category: "domestic",
        vendor: "ByteDance",
        homepage: "https://www.trae.ai",
        form_factor: "ide",
        aliases: &["trae-ide", "trae-ai", "trae-intl"],
        probe_dirs: &[".trae"],
        skill_rel: Some(".trae/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".trae/AGENTS.md"),
        icon_key: "trae",
    },
    AgentSpec {
        slug: "trae-cn",
        name: "TRAE CN",
        short_label: "TRAE CN",
        category: "domestic",
        vendor: "字节跳动",
        homepage: "https://www.trae.cn",
        form_factor: "ide",
        aliases: &[
            "traecn",
            "trae_cn",
            "marscode",
            "doubao-marscode",
            "doubao-code",
            "豆包marscode",
        ],
        probe_dirs: &[".trae-cn"],
        skill_rel: Some(".trae-cn/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".trae-cn/AGENTS.md"),
        icon_key: "trae-cn",
    },
    AgentSpec {
        slug: "qoder",
        name: "Qoder",
        short_label: "Qoder",
        category: "domestic",
        vendor: "Alibaba",
        homepage: "https://qoder.com",
        form_factor: "hybrid",
        aliases: &["qoder-cli", "qodercli", "qoder-ide"],
        probe_dirs: &[".qoder"],
        skill_rel: Some(".qoder/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".qoder/AGENTS.md"),
        icon_key: "qoder",
    },
    AgentSpec {
        slug: "qoder-cn",
        name: "Qoder CN（原通义灵码）",
        short_label: "Qoder CN",
        category: "domestic",
        vendor: "阿里云",
        homepage: "https://qoder.cn",
        form_factor: "hybrid",
        aliases: &[
            "qodercn",
            "qoder_cn",
            "lingma",
            "tongyi-lingma",
            "通义灵码",
            "灵码",
        ],
        probe_dirs: &[".qoder-cn", ".lingma"],
        skill_rel: Some(".qoder-cn/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[(".lingma", ".lingma/skills/vetrobox/SKILL.md")],
        rules_rel: Some(".qoder-cn/AGENTS.md"),
        icon_key: "qoder-cn",
    },
    AgentSpec {
        slug: "qoderwork",
        name: "QoderWork",
        short_label: "QoderW",
        category: "domestic",
        vendor: "阿里云",
        homepage: "https://qoder.com/qoderwork",
        form_factor: "desktop",
        aliases: &["qoder-work", "qoderwork-cn", "qoderworkcn"],
        probe_dirs: &[".qoderwork", ".qoderworkcn"],
        skill_rel: Some(".qoderwork/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[(".qoderworkcn", ".qoderworkcn/skills/vetrobox/SKILL.md")],
        rules_rel: Some(".qoderwork/AGENTS.md"),
        icon_key: "qoderwork",
    },
    AgentSpec {
        slug: "workbuddy",
        name: "WorkBuddy",
        short_label: "WorkBud",
        category: "domestic",
        vendor: "腾讯",
        homepage: "https://workbuddy.qq.com",
        form_factor: "desktop",
        aliases: &["work-buddy", "腾讯workbuddy"],
        probe_dirs: &[".workbuddy"],
        skill_rel: Some(".workbuddy/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".workbuddy/AGENTS.md"),
        icon_key: "workbuddy",
    },
    AgentSpec {
        slug: "codebuddy",
        name: "CodeBuddy",
        short_label: "CodeBud",
        category: "domestic",
        vendor: "腾讯云",
        homepage: "https://copilot.tencent.com",
        form_factor: "hybrid",
        aliases: &[
            "code-buddy",
            "codebuddy-code",
            "cbc",
            "tencent-codebuddy",
            "腾讯云代码助手",
            "代码助手",
        ],
        probe_dirs: &[".codebuddy"],
        skill_rel: Some(".codebuddy/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".codebuddy/AGENTS.md"),
        icon_key: "codebuddy",
    },
    AgentSpec {
        slug: "zcode",
        name: "ZCode",
        short_label: "ZCode",
        category: "domestic",
        vendor: "智谱 AI",
        homepage: "https://zcode.z.ai",
        form_factor: "hybrid",
        aliases: &[
            "z-code",
            "zcode-cli",
            "zai",
            "z.ai",
            "zhipu",
            "zhipuai",
            "glm-code",
            "智谱",
        ],
        probe_dirs: &[".zcode"],
        skill_rel: Some(".zcode/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".zcode/AGENTS.md"),
        icon_key: "zcode",
    },
    AgentSpec {
        slug: "qwen-code",
        name: "Qwen Code",
        short_label: "QwenCode",
        category: "domestic",
        vendor: "阿里通义千问",
        homepage: "https://github.com/QwenLM/qwen-code",
        form_factor: "cli",
        aliases: &[
            "qwen",
            "qwencode",
            "qwen-cli",
            "qwen_code",
            "tongyi",
            "qianwen",
            "通义千问",
        ],
        probe_dirs: &[".qwen"],
        skill_rel: Some(".qwen/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".qwen/AGENTS.md"),
        icon_key: "qwen-code",
    },
    AgentSpec {
        slug: "kimi-code",
        name: "Kimi Code CLI",
        short_label: "KimiCode",
        category: "domestic",
        vendor: "月之暗面 Moonshot",
        homepage: "https://www.kimi.com/code",
        form_factor: "cli",
        aliases: &[
            "kimi",
            "kimi-cli",
            "kimicode",
            "kimi-code-cli",
            "kimi_code",
            "moonshot",
            "月之暗面",
        ],
        probe_dirs: &[".kimi-code", ".kimi"],
        skill_rel: Some(".kimi-code/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".kimi-code/AGENTS.md"),
        icon_key: "kimi-code",
    },
    AgentSpec {
        slug: "minimax-code",
        name: "MiniMax Code",
        short_label: "MiniMax",
        category: "domestic",
        vendor: "MiniMax",
        homepage: "https://code.minimax.cn",
        form_factor: "hybrid",
        aliases: &[
            "minimax",
            "mcode",
            "minimax-cli",
            "minimaxcode",
            "minimax_code",
            "hailuo",
        ],
        probe_dirs: &[".minimax"],
        skill_rel: Some(".minimax/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".minimax/AGENTS.md"),
        icon_key: "minimax-code",
    },
    AgentSpec {
        slug: "dsh",
        name: "DeepSeek Harness",
        short_label: "DSH",
        category: "domestic",
        vendor: "DeepSeek",
        homepage: "https://github.com/deepseek-ai/deepseek-harness",
        form_factor: "hybrid",
        aliases: &[
            "deepseek",
            "deepseek-harness",
            "dsh-cli",
            "deepseek-cli",
            "deepseek-agent",
            "深度求索",
        ],
        probe_dirs: &[".dsh", "AppData/Local/Programs/DeepSeek Harness"],
        skill_rel: Some(".dsh/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".dsh/AGENTS.md"),
        icon_key: "dsh",
    },
    AgentSpec {
        slug: "comate",
        name: "文心快码 Comate",
        short_label: "Comate",
        category: "domestic",
        vendor: "百度",
        homepage: "https://comate.baidu.com",
        form_factor: "hybrid",
        aliases: &[
            "baidu-comate",
            "wenxin-comate",
            "文心快码",
            "快码",
            "baidu",
        ],
        probe_dirs: &[".comate"],
        skill_rel: Some(".comate/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".comate/AGENTS.md"),
        icon_key: "comate",
    },
    AgentSpec {
        slug: "step-code",
        name: "Step Code",
        short_label: "StepCode",
        category: "domestic",
        vendor: "阶跃星辰 StepFun",
        homepage: "https://www.stepfun.com",
        form_factor: "cli",
        aliases: &["stepcode", "step", "step-cli", "stepfun", "阶跃", "阶跃星辰"],
        probe_dirs: &[".stepcode"],
        skill_rel: Some(".stepcode/agent/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".stepcode/agent/AGENTS.md"),
        icon_key: "step-code",
    },
    AgentSpec {
        slug: "codearts-agent",
        name: "华为云码道 CodeArts",
        short_label: "CodeArts",
        category: "domestic",
        vendor: "华为云",
        homepage: "https://www.huaweicloud.com/product/codearts.html",
        form_factor: "ide",
        aliases: &[
            "codearts",
            "codearts-doer",
            "codeartsdoer",
            "huawei-codearts",
            "码道",
            "华为云码道",
        ],
        probe_dirs: &[".codeartsdoer"],
        skill_rel: Some(".codeartsdoer/skills/vetrobox/SKILL.md"),
        alt_skill_rels: &[],
        rules_rel: Some(".codeartsdoer/AGENTS.md"),
        icon_key: "codearts-agent",
    },
];

/// Model-name misuse prefixes mapped to the corresponding official harness slug.
const MODEL_PREFIX_MAP: &[(&str, &str)] = &[
    ("claude", "claude-code"),
    ("sonnet", "claude-code"),
    ("opus", "claude-code"),
    ("haiku", "claude-code"),
    ("gpt", "codex"),
    ("chatgpt", "codex"),
    ("o1", "codex"),
    ("o3", "codex"),
    ("o4", "codex"),
    ("gemini", "gemini-cli"),
    ("deepseek", "dsh"),
    ("qwen", "qwen-code"),
    ("kimi", "kimi-code"),
    ("minimax", "minimax-code"),
    ("glm", "zcode"),
    ("ernie", "comate"),
    ("grok", "grok-build"),
];

pub fn list_agent_registry_dtos() -> Vec<AgentSpecDto> {
    AGENT_REGISTRY.iter().map(AgentSpecDto::from).collect()
}

pub fn find_agent_spec(id: &str) -> Option<&'static AgentSpec> {
    let needle = id.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    AGENT_REGISTRY.iter().find(|s| {
        s.slug == needle || s.aliases.iter().any(|a| a.eq_ignore_ascii_case(&needle))
    })
}

/// Resolve the concrete skill file path for an `AgentSpec` under `home`, honoring regional/legacy fallbacks.
pub fn resolve_agent_skill_path(spec: &AgentSpec, home: &Path) -> Option<PathBuf> {
    let primary = spec.skill_rel?;
    let primary_probe = spec.probe_dirs.first().copied();
    let primary_exists = primary_probe.is_some_and(|p| home.join(p).exists());
    if !primary_exists {
        for (alt_probe, alt_skill) in spec.alt_skill_rels {
            if home.join(alt_probe).exists() {
                return Some(home.join(alt_skill));
            }
        }
    }
    Some(home.join(primary))
}

fn strip_invisible_and_controls(raw: &str) -> String {
    raw.chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(
                    c,
                    '\u{200B}'..='\u{200F}'
                        | '\u{202A}'..='\u{202E}'
                        | '\u{2066}'..='\u{2069}'
                        | '\u{FEFF}'
                )
        })
        .collect()
}

fn normalize_token(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut last_dash = true;
    for ch in s.trim().chars() {
        if ch.is_whitespace() || matches!(ch, '_' | '-' | '/' | '\\' | '.') {
            if !last_dash {
                out.push('-');
                last_dash = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            last_dash = false;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn compact_token(s: &str) -> String {
    normalize_token(s).replace('-', "")
}

fn has_prefix_boundary(haystack: &str, prefix: &str) -> bool {
    if haystack == prefix {
        return true;
    }
    if let Some(rest) = haystack.strip_prefix(prefix) {
        return rest.starts_with('-')
            || rest.starts_with('@')
            || rest.starts_with(':')
            || rest.chars().next().is_some_and(|c| c.is_ascii_digit());
    }
    false
}

fn strip_script_and_tags(input: &str) -> String {
    // Strip `<script ...>...</script>` blocks completely, then strip remaining `<...>` tags.
    let lower = input.to_ascii_lowercase();
    let mut cleaned = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if lower[i..].starts_with("<script") {
            if let Some(rel_end) = lower[i..].find("</script>") {
                i += rel_end + "</script>".len();
                continue;
            } else {
                break;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        cleaned.push(ch);
        i += ch.len_utf8();
    }
    let mut no_tags = String::with_capacity(cleaned.len());
    let mut in_tag = false;
    for ch in cleaned.chars() {
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            continue;
        }
        if !in_tag {
            no_tags.push(ch);
        }
    }
    no_tags
}

fn sanitize_custom_agent(raw: &str) -> Option<(String, String)> {
    let cleaned = strip_script_and_tags(&strip_invisible_and_controls(raw));

    // Strip URL schemes or path segments
    let trimmed = cleaned.trim();
    if trimmed.contains("..") {
        let safe_tail = trimmed
            .rsplit(['/', '\\'])
            .find(|seg| !seg.is_empty() && !seg.contains(".."))
            .unwrap_or("");
        if safe_tail.is_empty() {
            return None;
        }
    }
    let tail = if trimmed.contains("://") {
        trimmed
            .split("://")
            .nth(1)
            .and_then(|s| s.split('/').next())
            .unwrap_or("")
    } else if trimmed.contains('/') || trimmed.contains('\\') {
        trimmed
            .rsplit(['/', '\\'])
            .find(|seg| !seg.is_empty() && *seg != "." && !seg.contains(".."))
            .unwrap_or("")
    } else {
        trimmed
    };

    // Strip trailing `@version` or `:tag`
    let base = tail
        .split(['@', ':'])
        .next()
        .unwrap_or("")
        .trim_end_matches(".exe")
        .trim();

    let mut slug = String::new();
    let mut last_dash = true;
    for ch in base.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                slug.push(lc);
            }
            last_dash = false;
        } else if matches!(ch, '-' | '_' | ' ') && !last_dash {
            slug.push('-');
            last_dash = true;
        }
        if slug.chars().count() >= 24 {
            break;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        return None;
    }

    let short: String = slug.chars().take(8).collect();
    Some((slug, short))
}

fn resolved_from_spec(raw: &str, spec: &AgentSpec, matched_by: &str) -> ResolvedAgent {
    ResolvedAgent {
        raw: raw.to_string(),
        slug: spec.slug.to_string(),
        name: spec.name.to_string(),
        short_label: spec.short_label.to_string(),
        known: true,
        matched_by: matched_by.to_string(),
    }
}

/// Multi-stage deterministic agent source resolver:
///   manual -> exact slug -> alias -> case/sep normalize -> model misuse map -> version/tool prefix -> sanitized custom.
/// Never errors and never drops tasks on unknown input.
pub fn resolve_agent(raw: &str) -> ResolvedAgent {
    let cleaned = strip_invisible_and_controls(raw);
    let trimmed = cleaned.trim();
    let lower = trimmed.to_lowercase();

    if trimmed.is_empty()
        || matches!(lower.as_str(), "manual" | "human" | "user" | "手动" | "none")
    {
        return ResolvedAgent {
            raw: raw.to_string(),
            slug: "manual".to_string(),
            name: "手动".to_string(),
            short_label: "手动".to_string(),
            known: false,
            matched_by: "manual".to_string(),
        };
    }

    if matches!(lower.as_str(), "cli" | "vetrobox" | "vb" | "system") {
        let label = match lower.as_str() {
            "cli" => "CLI",
            "system" => "系统",
            _ => "VetroBox",
        };
        return ResolvedAgent {
            raw: raw.to_string(),
            slug: lower,
            name: label.to_string(),
            short_label: label.to_string(),
            known: false,
            matched_by: "custom".to_string(),
        };
    }

    // Preserve linked sub-workbench promoted origin `mod:<module_id>`
    if let Some(mod_tail) = lower.strip_prefix("mod:") {
        let clean_mod = normalize_token(mod_tail);
        if !clean_mod.is_empty() {
            let short: String = clean_mod.chars().take(8).collect();
            return ResolvedAgent {
                raw: raw.to_string(),
                slug: format!("mod:{clean_mod}"),
                name: clean_mod,
                short_label: short,
                known: false,
                matched_by: "custom".to_string(),
            };
        }
    }

    // 1. Exact canonical slug
    if let Some(spec) = AGENT_REGISTRY.iter().find(|s| s.slug == lower) {
        return resolved_from_spec(raw, spec, "exact");
    }

    // 2. Exact alias
    if let Some(spec) = AGENT_REGISTRY
        .iter()
        .find(|s| s.aliases.iter().any(|a| a.to_lowercase() == lower))
    {
        return resolved_from_spec(raw, spec, "alias");
    }

    // 3. Normalized separator / case / display-name match
    let norm = normalize_token(trimmed);
    let compact = compact_token(trimmed);
    if !norm.is_empty() {
        if let Some(spec) = AGENT_REGISTRY.iter().find(|s| {
            let ns = normalize_token(s.slug);
            let nn = normalize_token(s.name);
            ns == norm
                || compact_token(s.slug) == compact
                || nn == norm
                || compact_token(s.name) == compact
                || s.aliases.iter().any(|a| {
                    normalize_token(a) == norm || compact_token(a) == compact
                })
        }) {
            return resolved_from_spec(raw, spec, "normalized");
        }
    }

    // 4. Model-name misuse prefix mapping (e.g. `claude-3.7`, `gpt-5`, `deepseek-r1`, `gemini-2.5-pro`)
    if !norm.is_empty() {
        for (model_prefix, target_slug) in MODEL_PREFIX_MAP {
            if has_prefix_boundary(&norm, model_prefix) {
                if let Some(spec) = AGENT_REGISTRY.iter().find(|s| s.slug == *target_slug) {
                    return resolved_from_spec(raw, spec, "model_map");
                }
            }
        }
    }

    // 5. Version / tool suffix prefix match against known slugs & aliases (longest match first)
    if !norm.is_empty() {
        let mut best: Option<(usize, &AgentSpec)> = None;
        for spec in AGENT_REGISTRY {
            let candidates = std::iter::once(spec.slug).chain(spec.aliases.iter().copied());
            for cand in candidates {
                let nc = normalize_token(cand);
                if nc.len() >= 2
                    && has_prefix_boundary(&norm, &nc)
                    && best.is_none_or(|(len, _)| nc.len() > len)
                {
                    best = Some((nc.len(), spec));
                }
            }
        }
        if let Some((_, spec)) = best {
            return resolved_from_spec(raw, spec, "prefix");
        }
    }

    // 6. Unknown source: sanitize safely into a custom short name (never error, never drop)
    if let Some((slug, short_label)) = sanitize_custom_agent(trimmed) {
        return ResolvedAgent {
            raw: raw.to_string(),
            slug: slug.clone(),
            name: slug,
            short_label,
            known: false,
            matched_by: "custom".to_string(),
        };
    }

    ResolvedAgent {
        raw: raw.to_string(),
        slug: "manual".to_string(),
        name: "手动".to_string(),
        short_label: "手动".to_string(),
        known: false,
        matched_by: "manual".to_string(),
    }
}

/// Sanitize raw actor value for immutable audit log retention (preserves raw input safely).
pub fn sanitize_raw_actor_for_audit(raw: &str) -> String {
    let cleaned = strip_invisible_and_controls(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "manual".to_string();
    }
    trimmed.chars().take(64).collect()
}
