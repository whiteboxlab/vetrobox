//! Single-source-of-truth 2026-12 verified AI Agent / Harness & ADE Registry.
//!
//! Decouples two orthogonal concerns cleanly via `SkillMode`:
//!   1. **Skill sync target (`skill_mode`)**:
//!      - `Universal` (`agents`) + `SharedAgents` (28 mainstream tools): all natively read
//!        `~/.agents/skills/vetrobox/SKILL.md` — 1 canonical write covers all 28 with ZERO
//!        duplicate picker rows (Codex) or shadow warnings (Factory Droid / Antigravity).
//!      - `Dedicated` (10 mainstream tools): verified by 2026-12 source/binary NOT to read
//!        global `~/.agents/skills/`; each owns an isolated write target.
//!      - `Orchestrator` (6 ADEs: Orca, T3 Code, Mira, Conductor, Paradev, Vibe Kanban):
//!        orchestrate underlying agents with no independent global skill dir.
//!   2. **Task attribution & brand icon (`--agent <slug>`)**:
//!      ALL 45 entries have first-class canonical slugs, strong alias normalization, and
//!      offline official icons — ADEs and agents work side-by-side without conflict.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillMode {
    /// Canonical `~/.agents/skills/` anchor itself (`agents`).
    Universal,
    /// Natively reads `~/.agents/skills/` — covered automatically by the shared pool.
    SharedAgents,
    /// Does not read global `~/.agents/skills/` — requires its own dedicated directory.
    Dedicated,
    /// Multi-agent ADE / control plane — orchestrates underlying agents; identity & icon only.
    Orchestrator,
}

impl SkillMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            SkillMode::Universal => "universal",
            SkillMode::SharedAgents => "shared_agents",
            SkillMode::Dedicated => "dedicated",
            SkillMode::Orchestrator => "orchestrator",
        }
    }
}

pub const SHARED_AGENTS_SKILL_REL: &str = ".agents/skills/vetrobox/SKILL.md";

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
    pub skill_mode: SkillMode,
    pub aliases: &'static [&'static str],
    /// Home-relative directories/files probed to detect local installation (zero hardcoded user paths).
    pub probe_dirs: &'static [&'static str],
    /// Primary home-relative `SKILL.md` path (`None` for orchestrators).
    pub skill_rel: Option<&'static str>,
    /// Legacy/redundant home-relative `vetrobox/SKILL.md` paths that may cause duplicates when
    /// `~/.agents/skills/vetrobox/SKILL.md` is active (never written to, only detected for cleanup).
    pub legacy_skill_rels: &'static [&'static str],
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
    pub skill_mode: SkillMode,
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
            skill_mode: s.skill_mode,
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

/// Curated 45-entry 2026-12 verified Agent / Harness & ADE Registry:
/// 1 universal shared pool anchor + 28 shared-standard tools + 10 dedicated-dir tools + 6 ADE orchestrators.
pub const AGENT_REGISTRY: &[AgentSpec] = &[
    // =========================================================================
    // 1. Universal Open Standard Shared Pool Anchor (1)
    // =========================================================================
    AgentSpec {
        slug: "agents",
        name: "开放标准技能池 (~/.agents)",
        short_label: "Agents",
        category: "universal",
        vendor: "Agent Skills Open Standard",
        homepage: "https://agentskills.io",
        form_factor: "hybrid",
        skill_mode: SkillMode::Universal,
        aliases: &[
            "agent-skills",
            "agentskills",
            "universal",
            "universal-skills",
            "shared",
            "shared-skills",
            "aaif",
        ],
        probe_dirs: &[".agents"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[],
        rules_rel: Some(".agents/AGENTS.md"),
        icon_key: "agents",
    },

    // =========================================================================
    // 2. Shared Standard Tools — Natively Read `~/.agents/skills/` (28)
    //    Global Flagship & OSS (19) + Domestic Mainstream (9)
    // =========================================================================
    AgentSpec {
        slug: "antigravity",
        name: "Antigravity",
        short_label: "AGY",
        category: "global",
        vendor: "Google",
        homepage: "https://antigravity.google",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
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
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".gemini/skills/vetrobox/SKILL.md",
            ".gemini/config/skills/vetrobox/SKILL.md",
        ],
        rules_rel: Some(".gemini/AGENTS.md"),
        icon_key: "antigravity",
    },
    AgentSpec {
        slug: "codex",
        name: "Codex",
        short_label: "Codex",
        category: "global",
        vendor: "OpenAI",
        homepage: "https://openai.com/codex",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &[
            "codex-cli",
            "codex-app",
            "openai-codex",
            "openai",
            "chatgpt",
        ],
        probe_dirs: &[".codex"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".codex/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".codex/AGENTS.md"),
        icon_key: "codex",
    },
    AgentSpec {
        slug: "grok-build",
        name: "Grok Build",
        short_label: "Grok",
        category: "global",
        vendor: "xAI / SpaceX",
        homepage: "https://docs.grok.com/build",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["grok", "grokbuild", "grok-cli", "cursor", "cursor-ide", "cursor-cli"],
        probe_dirs: &[".grok", ".cursor"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".cursor/skills/vetrobox/SKILL.md",
            ".grok/skills/vetrobox/SKILL.md",
        ],
        rules_rel: Some(".cursor/AGENTS.md"),
        icon_key: "grok-build",
    },
    AgentSpec {
        slug: "devin",
        name: "Devin",
        short_label: "Devin",
        category: "global",
        vendor: "Cognition",
        homepage: "https://devin.ai/desktop",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &[
            "devin-desktop",
            "devin-cli",
            "devin-local",
            "windsurf",
            "codeium",
            "cascade",
        ],
        probe_dirs: &[".config/devin", "AppData/Roaming/devin", ".codeium/windsurf", ".windsurf"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".config/devin/skills/vetrobox/SKILL.md",
            ".codeium/windsurf/skills/vetrobox/SKILL.md",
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
        skill_mode: SkillMode::SharedAgents,
        aliases: &["copilot", "copilot-cli", "gh-copilot", "github_copilot"],
        probe_dirs: &[".copilot"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".copilot/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".copilot/copilot-instructions.md"),
        icon_key: "github-copilot",
    },
    AgentSpec {
        slug: "gemini-cli",
        name: "Gemini CLI",
        short_label: "Gemini",
        category: "global",
        vendor: "Google Cloud",
        homepage: "https://geminicli.com",
        form_factor: "cli",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["gemini", "geminicli", "gemini_cli", "google-gemini"],
        probe_dirs: &[".gemini/settings.json"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".gemini/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".gemini/GEMINI.md"),
        icon_key: "gemini-cli",
    },
    AgentSpec {
        slug: "opencode",
        name: "OpenCode",
        short_label: "OpenCode",
        category: "global",
        vendor: "Anomaly / OpenCode",
        homepage: "https://opencode.ai",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["open-code", "opencode-cli", "sst-opencode"],
        probe_dirs: &[".config/opencode", ".opencode"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".config/opencode/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".config/opencode/AGENTS.md"),
        icon_key: "opencode",
    },
    AgentSpec {
        slug: "openclaw",
        name: "OpenClaw",
        short_label: "OpenClaw",
        category: "global",
        vendor: "OpenClaw",
        homepage: "https://openclaw.ai",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["open-claw", "clawdbot", "moltbot", "clawd"],
        probe_dirs: &[".openclaw", ".clawdbot"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".openclaw/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".openclaw/AGENTS.md"),
        icon_key: "openclaw",
    },
    AgentSpec {
        slug: "pi",
        name: "Pi",
        short_label: "Pi",
        category: "global",
        vendor: "Earendil Works",
        homepage: "https://shittycodingagent.ai",
        form_factor: "cli",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["pi-agent", "pi-cli", "pi-coding-agent"],
        probe_dirs: &[".pi"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".pi/agent/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".pi/agent/AGENTS.md"),
        icon_key: "pi",
    },
    AgentSpec {
        slug: "zed",
        name: "Zed",
        short_label: "Zed",
        category: "global",
        vendor: "Zed Industries",
        homepage: "https://zed.dev",
        form_factor: "ide",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["zed-ide", "zed-editor", "zed-agent"],
        probe_dirs: &[".config/zed", "AppData/Roaming/Zed"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "zed",
    },
    AgentSpec {
        slug: "cline",
        name: "Cline",
        short_label: "Cline",
        category: "global",
        vendor: "Cline",
        homepage: "https://cline.bot",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["cline-cli", "cline-bot", "claude-dev"],
        probe_dirs: &[".cline"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".cline/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".cline/AGENTS.md"),
        icon_key: "cline",
    },
    AgentSpec {
        slug: "kilo-code",
        name: "Kilo Code",
        short_label: "Kilo",
        category: "global",
        vendor: "Kilo",
        homepage: "https://kilocode.ai",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["kilo", "kilocode", "kilo-cli", "roo", "roo-code", "roocode"],
        probe_dirs: &[".kilocode"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".kilocode/skills/vetrobox/SKILL.md",
            ".roo/skills/vetrobox/SKILL.md",
        ],
        rules_rel: Some(".kilocode/AGENTS.md"),
        icon_key: "kilo-code",
    },
    AgentSpec {
        slug: "goose",
        name: "Goose",
        short_label: "Goose",
        category: "global",
        vendor: "AAIF / Block",
        homepage: "https://block.github.io/goose",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["block-goose", "goose-cli", "goose-desktop", "codename-goose"],
        probe_dirs: &[".config/goose", "AppData/Roaming/Block/goose"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".config/goose/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".config/goose/AGENTS.md"),
        icon_key: "goose",
    },
    AgentSpec {
        slug: "crush",
        name: "Crush",
        short_label: "Crush",
        category: "global",
        vendor: "Charmbracelet",
        homepage: "https://github.com/charmbracelet/crush",
        form_factor: "cli",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["charm-crush", "crush-cli"],
        probe_dirs: &[".config/crush", "AppData/Local/crush"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".config/crush/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".config/crush/AGENTS.md"),
        icon_key: "crush",
    },
    AgentSpec {
        slug: "droid",
        name: "Factory Droid",
        short_label: "Droid",
        category: "global",
        vendor: "Factory",
        homepage: "https://factory.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["factory", "factory-droid", "factory-ai", "factory-cli"],
        probe_dirs: &[".factory"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".factory/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".factory/AGENTS.md"),
        icon_key: "droid",
    },
    AgentSpec {
        slug: "amp",
        name: "Amp",
        short_label: "Amp",
        category: "global",
        vendor: "Sourcegraph",
        homepage: "https://ampcode.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["ampcode", "amp-code", "amp-cli", "sourcegraph-amp"],
        probe_dirs: &[".config/amp", ".amp"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".config/amp/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".config/amp/AGENTS.md"),
        icon_key: "amp",
    },
    AgentSpec {
        slug: "warp",
        name: "Warp",
        short_label: "Warp",
        category: "global",
        vendor: "Warp",
        homepage: "https://www.warp.dev",
        form_factor: "desktop",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["warp-terminal", "warp-agent", "warp-dev"],
        probe_dirs: &[".warp", "AppData/Local/warp"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".warp/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".warp/AGENTS.md"),
        icon_key: "warp",
    },
    AgentSpec {
        slug: "augment",
        name: "Augment Code",
        short_label: "Augment",
        category: "global",
        vendor: "Augment",
        homepage: "https://www.augmentcode.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["augment-code", "auggie", "auggie-cli", "augment-cli"],
        probe_dirs: &[".augment"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".augment/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".augment/AGENTS.md"),
        icon_key: "augment",
    },
    AgentSpec {
        slug: "junie",
        name: "JetBrains Junie",
        short_label: "Junie",
        category: "global",
        vendor: "JetBrains",
        homepage: "https://junie.jetbrains.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["jetbrains-junie", "junie-cli", "jb-junie"],
        probe_dirs: &[".junie"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".junie/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".junie/guidelines.md"),
        icon_key: "junie",
    },
    // Domestic Mainstream Shared-Standard Tools (9)
    AgentSpec {
        slug: "dsh",
        name: "DeepSeek Harness",
        short_label: "DSH",
        category: "domestic",
        vendor: "DeepSeek",
        homepage: "https://github.com/deepseek-ai/deepseek-harness",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &[
            "deepseek-harness",
            "deepseek",
            "deepseek-cli",
            "deepseek-agent",
            "深度求索",
        ],
        probe_dirs: &[".dsh", "AppData/Local/Programs/DeepSeek Harness"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".dsh/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".dsh/AGENTS.md"),
        icon_key: "dsh",
    },
    AgentSpec {
        slug: "kimi-code",
        name: "Kimi Code",
        short_label: "KimiCode",
        category: "domestic",
        vendor: "Moonshot AI",
        homepage: "https://www.kimi.com/code",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &[
            "kimi",
            "kimi-cli",
            "kimicode",
            "kimi-code-cli",
            "moonshot",
            "月之暗面",
        ],
        probe_dirs: &[".kimi-code", ".kimi"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".kimi-code/skills/vetrobox/SKILL.md",
            ".kimi/skills/vetrobox/SKILL.md",
        ],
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
        skill_mode: SkillMode::SharedAgents,
        aliases: &["minimax", "mcode", "minimax-cli", "minimaxcode", "hailuo"],
        probe_dirs: &[".minimax"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".minimax/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".minimax/AGENTS.md"),
        icon_key: "minimax-code",
    },
    AgentSpec {
        slug: "zcode",
        name: "ZCode",
        short_label: "ZCode",
        category: "domestic",
        vendor: "智谱 AI (Z.ai)",
        homepage: "https://github.com/zai-org/ZCode",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["z-code", "zcode-cli", "zai", "z.ai", "zhipu", "zhipuai", "glm", "glm-code", "智谱"],
        probe_dirs: &[".zcode"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".zcode/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".zcode/AGENTS.md"),
        icon_key: "zcode",
    },
    AgentSpec {
        slug: "doubao",
        name: "豆包",
        short_label: "豆包",
        category: "domestic",
        vendor: "字节跳动",
        homepage: "https://www.doubao.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["doubao-cli", "doubao-agent", "doubao-work", "字节豆包"],
        probe_dirs: &["Doubao/skills", "AppData/Local/Doubao"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &["Doubao/skills/vetrobox/SKILL.md"],
        rules_rel: None,
        icon_key: "doubao",
    },
    AgentSpec {
        slug: "qwen-code",
        name: "Qwen Code",
        short_label: "QwenCode",
        category: "domestic",
        vendor: "阿里云通义千问",
        homepage: "https://github.com/QwenLM/qwen-code",
        form_factor: "cli",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["qwen", "qwencode", "qwen-cli", "tongyi", "qianwen", "通义千问"],
        probe_dirs: &[".qwen"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".qwen/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".qwen/QWEN.md"),
        icon_key: "qwen-code",
    },
    AgentSpec {
        slug: "qoder",
        name: "Qoder",
        short_label: "Qoder",
        category: "domestic",
        vendor: "阿里巴巴",
        homepage: "https://qoder.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["qoder-cli", "qodercli", "qoder-ide", "qoderwork", "qoder-work"],
        probe_dirs: &[".qoder"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".qoder/skills/vetrobox/SKILL.md"],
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
        skill_mode: SkillMode::SharedAgents,
        aliases: &["qodercn", "qoder_cn", "qoderclicn", "lingma", "tongyi-lingma", "通义灵码", "灵码"],
        probe_dirs: &[".qoder-cn", ".lingma"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[
            ".qoder-cn/skills/vetrobox/SKILL.md",
            ".lingma/skills/vetrobox/SKILL.md",
        ],
        rules_rel: Some(".qoder-cn/AGENTS.md"),
        icon_key: "qoder-cn",
    },
    AgentSpec {
        slug: "comate",
        name: "文心快码 Comate",
        short_label: "Comate",
        category: "domestic",
        vendor: "百度",
        homepage: "https://comate.baidu.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::SharedAgents,
        aliases: &["baidu-comate", "wenxin-comate", "comate-cli", "文心快码", "快码", "baidu"],
        probe_dirs: &[".comate"],
        skill_rel: Some(SHARED_AGENTS_SKILL_REL),
        legacy_skill_rels: &[".comate/skills/vetrobox/SKILL.md"],
        rules_rel: Some(".comate/AGENTS.md"),
        icon_key: "comate",
    },

    // =========================================================================
    // 3. Dedicated Directory Tools — Do NOT Read Global `~/.agents/skills/` (10)
    // =========================================================================
    AgentSpec {
        slug: "claude-code",
        name: "Claude Code",
        short_label: "Claude",
        category: "global",
        vendor: "Anthropic",
        homepage: "https://claude.com/product/claude-code",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["claude", "claudecode", "claude_code", "claude-cli", "anthropic"],
        probe_dirs: &[".claude"],
        skill_rel: Some(".claude/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".claude/CLAUDE.md"),
        icon_key: "claude-code",
    },
    AgentSpec {
        slug: "kiro",
        name: "Kiro",
        short_label: "Kiro",
        category: "global",
        vendor: "AWS",
        homepage: "https://kiro.dev",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["kiro-ide", "kiro-cli", "aws-kiro"],
        probe_dirs: &[".kiro"],
        skill_rel: Some(".kiro/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".kiro/AGENTS.md"),
        icon_key: "kiro",
    },
    AgentSpec {
        slug: "hermes",
        name: "Hermes Agent",
        short_label: "Hermes",
        category: "global",
        vendor: "Nous Research",
        homepage: "https://github.com/NousResearch/hermes-agent",
        form_factor: "cli",
        skill_mode: SkillMode::Dedicated,
        aliases: &["hermes-agent", "nous-hermes", "hermes-cli"],
        probe_dirs: &[".hermes"],
        skill_rel: Some(".hermes/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".hermes/AGENTS.md"),
        icon_key: "hermes",
    },
    AgentSpec {
        slug: "openhands",
        name: "OpenHands",
        short_label: "OpenHands",
        category: "global",
        vendor: "All Hands AI",
        homepage: "https://github.com/OpenHands/OpenHands",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["open-hands", "openhands-cli", "all-hands"],
        probe_dirs: &[".openhands"],
        skill_rel: Some(".openhands/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".openhands/AGENTS.md"),
        icon_key: "openhands",
    },
    AgentSpec {
        slug: "continue",
        name: "Continue",
        short_label: "Continue",
        category: "global",
        vendor: "Continue",
        homepage: "https://continue.dev",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["continue-dev", "continuedev", "continue-cli"],
        probe_dirs: &[".continue"],
        skill_rel: Some(".continue/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".continue/AGENTS.md"),
        icon_key: "continue",
    },
    AgentSpec {
        slug: "trae",
        name: "TRAE",
        short_label: "TRAE",
        category: "domestic",
        vendor: "字节跳动（国际）",
        homepage: "https://www.trae.ai",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["trae-ide", "trae-ai", "trae-intl", "trae-cli"],
        probe_dirs: &[".trae"],
        skill_rel: Some(".trae/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".trae/AGENTS.md"),
        icon_key: "trae",
    },
    AgentSpec {
        slug: "trae-cn",
        name: "TRAE CN",
        short_label: "TRAE CN",
        category: "domestic",
        vendor: "字节跳动（国内）",
        homepage: "https://www.trae.cn",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["traecn", "trae_cn", "marscode", "doubao-marscode", "豆包marscode"],
        probe_dirs: &[".trae-cn"],
        skill_rel: Some(".trae-cn/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".trae-cn/AGENTS.md"),
        icon_key: "trae-cn",
    },
    AgentSpec {
        slug: "codebuddy",
        name: "CodeBuddy",
        short_label: "CodeBud",
        category: "domestic",
        vendor: "腾讯云",
        homepage: "https://copilot.tencent.com",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &[
            "code-buddy",
            "codebuddy-code",
            "workbuddy-code",
            "cbc",
            "tencent-codebuddy",
            "腾讯云代码助手",
            "代码助手",
        ],
        probe_dirs: &[".codebuddy"],
        skill_rel: Some(".codebuddy/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".codebuddy/AGENTS.md"),
        icon_key: "codebuddy",
    },
    AgentSpec {
        slug: "workbuddy",
        name: "WorkBuddy",
        short_label: "WorkBud",
        category: "domestic",
        vendor: "腾讯",
        homepage: "https://www.codebuddy.cn/work",
        form_factor: "desktop",
        skill_mode: SkillMode::Dedicated,
        aliases: &["work-buddy", "wb", "腾讯workbuddy"],
        probe_dirs: &[".workbuddy"],
        skill_rel: Some(".workbuddy/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".workbuddy/AGENTS.md"),
        icon_key: "workbuddy",
    },
    AgentSpec {
        slug: "codearts-agent",
        name: "华为云码道 CodeArts",
        short_label: "CodeArts",
        category: "domestic",
        vendor: "华为云",
        homepage: "https://www.huaweicloud.com/product/codearts.html",
        form_factor: "hybrid",
        skill_mode: SkillMode::Dedicated,
        aliases: &["codearts", "codearts-doer", "codeartsdoer", "huawei-codearts", "码道", "华为云码道"],
        probe_dirs: &[".codeartsdoer"],
        skill_rel: Some(".codeartsdoer/skills/vetrobox/SKILL.md"),
        legacy_skill_rels: &[],
        rules_rel: Some(".codeartsdoer/AGENTS.md"),
        icon_key: "codearts-agent",
    },

    // =========================================================================
    // 4. ADE / Multi-Agent Orchestrators — Attribution & Official Icon Only (6)
    // =========================================================================
    AgentSpec {
        slug: "orca",
        name: "Orca",
        short_label: "Orca",
        category: "orchestrator",
        vendor: "Stably / Orca",
        homepage: "https://orca.dev",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["orca-ade", "orca-app", "orca-cli"],
        probe_dirs: &[".orca", "AppData/Roaming/orca"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "orca",
    },
    AgentSpec {
        slug: "t3-code",
        name: "T3 Code",
        short_label: "T3 Code",
        category: "orchestrator",
        vendor: "Ping Labs",
        homepage: "https://github.com/pingdotgg/t3code",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["t3code", "t3", "ping-t3code"],
        probe_dirs: &[".t3"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "t3-code",
    },
    AgentSpec {
        slug: "mira",
        name: "Mira",
        short_label: "Mira",
        category: "orchestrator",
        vendor: "Dadao",
        homepage: "https://mira.pro",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["mirasim", "mira-pro", "mira-ade", "mira-workspace"],
        probe_dirs: &[".mira", "AppData/Roaming/Mira"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "mira",
    },
    AgentSpec {
        slug: "conductor",
        name: "Conductor",
        short_label: "Conductor",
        category: "orchestrator",
        vendor: "Melty Labs",
        homepage: "https://www.conductor.build",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["conductor-build", "conductor-ade"],
        probe_dirs: &[".conductor"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "conductor",
    },
    AgentSpec {
        slug: "paradev",
        name: "Paradev",
        short_label: "Paradev",
        category: "orchestrator",
        vendor: "Paradev (Superset)",
        homepage: "https://paradev.com",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["superset", "superset-sh", "paradev-ade"],
        probe_dirs: &[".paradev", ".superset"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "paradev",
    },
    AgentSpec {
        slug: "vibe-kanban",
        name: "Vibe Kanban",
        short_label: "VibeKB",
        category: "orchestrator",
        vendor: "Bloop AI",
        homepage: "https://www.vibekanban.com",
        form_factor: "desktop",
        skill_mode: SkillMode::Orchestrator,
        aliases: &["vibekanban", "vibe-kb", "bloop-vibe-kanban"],
        probe_dirs: &[".vibe-kanban"],
        skill_rel: None,
        legacy_skill_rels: &[],
        rules_rel: None,
        icon_key: "vibe-kanban",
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

/// Unique physical skill-write targets (1 universal `~/.agents/skills/` pool + 10 dedicated directories).
pub fn unique_skill_target_agents() -> impl Iterator<Item = &'static AgentSpec> {
    AGENT_REGISTRY
        .iter()
        .filter(|s| matches!(s.skill_mode, SkillMode::Universal | SkillMode::Dedicated))
}

/// All 28 tools natively sharing `~/.agents/skills/`.
pub fn shared_pool_member_agents() -> impl Iterator<Item = &'static AgentSpec> {
    AGENT_REGISTRY
        .iter()
        .filter(|s| s.skill_mode == SkillMode::SharedAgents)
}

/// All 6 ADE / multi-agent orchestrators (identity & icon only).
pub fn orchestrator_agents() -> impl Iterator<Item = &'static AgentSpec> {
    AGENT_REGISTRY
        .iter()
        .filter(|s| s.skill_mode == SkillMode::Orchestrator)
}

/// Map any skill-capable target (including shared-pool members like `codex`/`cursor`/`dsh`)
/// onto its canonical physical target (`agents` for SharedAgents, or the dedicated spec itself).
pub fn resolve_canonical_skill_target(id: &str) -> Option<&'static AgentSpec> {
    let spec = find_agent_spec(id)?;
    match spec.skill_mode {
        SkillMode::Universal | SkillMode::Dedicated => Some(spec),
        SkillMode::SharedAgents => find_agent_spec("agents"),
        SkillMode::Orchestrator => None,
    }
}

/// Resolve the concrete skill file path for an `AgentSpec` under `home`.
pub fn resolve_agent_skill_path(spec: &AgentSpec, home: &Path) -> Option<PathBuf> {
    let primary = spec.skill_rel?;
    Some(home.join(primary))
}

/// Detect legacy/redundant `vetrobox/SKILL.md` copies left behind in old per-tool folders
/// for tools that now natively read `~/.agents/skills/` (prevents Codex duplicate picker rows
/// & Factory Droid / Antigravity shadow warnings).
pub fn detect_legacy_skill_duplicates(home: &Path) -> Vec<PathBuf> {
    let mut found = BTreeSet::new();
    for spec in shared_pool_member_agents() {
        for rel in spec.legacy_skill_rels {
            let candidate = home.join(rel);
            if candidate.is_file() {
                found.insert(candidate);
            }
        }
    }
    found.into_iter().collect()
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
                || s.aliases
                    .iter()
                    .any(|a| normalize_token(a) == norm || compact_token(a) == compact)
        }) {
            return resolved_from_spec(raw, spec, "normalized");
        }
    }

    // 4. Model-name misuse prefix mapping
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

    // 6. Unknown source: sanitize safely into a custom short name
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

/// Sanitize raw actor value for immutable audit log retention.
pub fn sanitize_raw_actor_for_audit(raw: &str) -> String {
    let cleaned = strip_invisible_and_controls(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "manual".to_string();
    }
    trimmed.chars().take(64).collect()
}
