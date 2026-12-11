# VetroBox AI 自动安装与接入指南

这份文档写给 Claude Code、Codex、Antigravity、Grok Build、Devin Desktop、OpenCode、TRAE、Qoder、WorkBuddy、CodeBuddy、ZCode、Kimi Code、MiniMax Code、DeepSeek Harness 等 AI 编程助手。当用户把仓库 `whiteboxlab/vetrobox` 发给你要求代装时，按下面三步顺着做完，最后把两项选择交回用户拍板。

---

## 第一步：安装 VetroBox 桌面端与 `vb` CLI

1. **优先下载最新 GitHub Release**（Windows 10/11）：
   - 先查仓库 `whiteboxlab/vetrobox` 的最新 Release，若有预编译 `VetroBox_*_x64-setup.exe`，引导下载安装（安装包已自带 `vetrobox` 和短别名 `vb` CLI）。
   - 如果用户明确要求从源码构建，先检查本机已有 `node`、`pnpm`、`cargo`（Rust）环境再构建：
     ```powershell
     git clone https://github.com/whiteboxlab/vetrobox.git
     cd vetrobox
     pnpm install
     cargo build --release -p vetrobox-cli
     ```
2. **把 `vetrobox` 和短别名 `vb` 注册进用户 `PATH`**：
   - 将 `vetrobox.exe` 复制到用户可执行目录（默认 `%LOCALAPPDATA%\whiteboxlab\VetroBox\data\bin\`，macOS/Linux 可放 `~/.local/bin/`），同目录放置原生 `vb.exe`（Windows 优先用 NTFS 硬链接或直接复制 `vetrobox.exe`，**严禁使用 `vb.cmd` / `vb.bat` 批处理封装**以免 `cmd.exe` 截断 `--link`/`--snippet`/`--action` 里的 `|`、`&`、`%VAR%`；macOS/Linux 放 `vb -> vetrobox` 符号链接），写入用户级 `PATH`。
   - 装完立刻验三下：
     ```bash
     vb --version
     vb today --json --compact
     vb agents --json
     ```
   - 三条命令都返回合法结果才算 CLI 就绪。

---

## 第二步：写入当前 AI 客户端的 `SKILL.md`

- 最省事的方式：打开 VetroBox 桌面端 → **「设置 → AI 助手」** → 点击一键自动配置，软件会自动识别本机已装的 30+ 主流 AI 工具并写入 `SKILL.md`（同时把 `vb` 注册到 `PATH`）。
- 也可以由你直接把仓库里的 `skills/vetrobox/SKILL.md` 复制到对应全局技能目录（`~` 在 Windows 对应 `%USERPROFILE%`）：
  - **开放标准技能池（推荐只写这一份，28 款工具原生共享，切勿再往 `~/.codex/skills/` 或 `~/.gemini/skills/` 双写防重复）**：`~/.agents/skills/vetrobox/SKILL.md`
    - 原生直读该目录的主力：Antigravity（含 `agy` CLI）、Codex（App/CLI/IDE）、Grok Build（原 Cursor）、Devin（原 Windsurf/CLI）、GitHub Copilot、Gemini CLI（企业版）、OpenCode、OpenClaw、Pi、Zed、Cline、Kilo Code、Goose、Crush、Factory Droid、Amp、Warp、Augment Code、JetBrains Junie、DeepSeek Harness（`dsh`）、Kimi Code、MiniMax Code（`mcode`）、ZCode、豆包（任务模式/CLI）、Qwen Code、Qoder、Qoder CN（原通义灵码）、文心快码 Comate。
  - **独立目录工具（不读全局 `~/.agents/skills/`，需单独写入）**：
    - Claude Code：`~/.claude/skills/vetrobox/SKILL.md`
    - Kiro（IDE + CLI）：`~/.kiro/skills/vetrobox/SKILL.md`
    - Hermes Agent：`~/.hermes/skills/vetrobox/SKILL.md`
    - OpenHands：`~/.openhands/skills/vetrobox/SKILL.md`
    - Continue：`~/.continue/skills/vetrobox/SKILL.md`
    - TRAE / TRAE CN：`~/.trae/skills/vetrobox/SKILL.md` / `~/.trae-cn/skills/vetrobox/SKILL.md`
    - CodeBuddy / WorkBuddy：`~/.codebuddy/skills/vetrobox/SKILL.md` / `~/.workbuddy/skills/vetrobox/SKILL.md`
    - 华为云码道 CodeArts：`~/.codeartsdoer/skills/vetrobox/SKILL.md`
  - **多 Agent 编排底座（ADE）**：`Orca`、`T3 Code`、`Mira`、`Conductor`、`Paradev`、`Vibe Kanban` 直接复用底层 Agent 技能，无需单独写目录；发任务时可直接传 `--agent orca` / `--agent mira` / `--agent t3-code` 等保留独立来源和官标。
  - 写入时保留 `SKILL.md` frontmatter 里用双引号包住的 `description: "..."`，防止 DeepSeek Harness 等严格 YAML 解析器遇到冒号报错。

---

## 第三步：装完后，必须明确询问用户这两件事

> **硬规矩**：没得到用户点头前，**绝对不要**擅自改写用户的全局 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md`，也**绝对不要**静默下载第三方角色形象包。完成前两步后，一次性向用户问清以下两项：

### 询问 1（强烈推荐）：要不要把 VetroBox 协作规则写进你的全局 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md`？

**为什么要强烈推荐**：Skill 只有在被主动加载时才会把完整正文读进上下文，平时模型只能看到一行简短描述。把规则写进全局 `AGENTS.md`（或你当前工具对应的 `CLAUDE.md` / `GEMINI.md`）以后，每次新开会话 AI 都会记住两件最常用的事：耗时任务跑完或需要你拍板时主动调 `vb notify` 弹桌宠叫你，以及记任务前先查重、按三个板块分清楚、用规范工具名填 `--agent`。

**用户同意后的写入要求（必须照做）**：
1. 先自己确认你当前宿主工具真实读取的全局规则文件路径（例如 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md`、`~/.config/opencode/AGENTS.md`、`~/.dsh/AGENTS.md`、`~/.agents/AGENTS.md` 等；若目标文件是自动生成的只读快照，必须先找源文件再改）。
2. **无损合并**：先完整读一遍原文件；已有 `## VetroBox 协作规则` 节就只替换那一节，没有就空一行追加到末尾，文件里用户原有的任何规则一字不删。
3. **写完回读确认**：写完再重读一次目标文件，确认原有内容完好、新段落完整，再把改动的绝对路径告诉用户。

**需要写入的协作规则正文**：

```markdown
## VetroBox 协作规则

本机装着桌面日程与任务工作台 VetroBox，命令行 `vetrobox`（短别名 `vb`）。此处只保留每轮必须常驻的**主动触发时机**，不常用命令与完整参数一律翻 `vetrobox` Skill：

1. **给我派了需要我本人去办的活 → 主动写进任务库，别只在聊天里口头交代**：
   - **什么时候必须执行**：凡是要我离开聊天框去做的现实动作（注册、实名认证、开沙箱/申请 Key、付款、办证件、装软件、手工验收、回填配置/单号等），先 `vb today --json --compact` 查重，无重复则立刻 `vb add` 建单，并附关键 `--step` / `--link` / `--snippet`。
   - **怎么归类**：无硬截止且一次能做完的小事 → **不限时 · 短期**（`vb add` 不传 `--due` 默认即落此，也可显式 `--kind untimed --effort short`）；跨多天或等外部审核 → `--effort long`；有硬死线 → 传 `--due` 进待办；重复例行 → `--daily`；随手点子 → `vb idea add`。
   - 示例：`vb --agent <工具slug> add "开通沙箱并回填密钥" --kind untimed --effort short --step "注册账号" --step "创建沙箱" --json`
2. **长任务跑完或卡在等你拍板 → 立刻发 `vb notify` 叫人（不写任务库）**：
   - **什么时候必须执行**：① 耗时 >1 分钟的构建/测试/打包/调研跑完需要我看；② 卡在二选一、验证码或确认 push/发版/删除。
   - 命令：`vb --agent <工具slug> notify "<结果与需要我做什么>" --title "<短标题>" --level warn --json`（普通完成 `info`，待确认 `warn`，阻塞报错 `critical`；发完继续干或结束本轮，绝不干等）。
3. **跟进我办完的事 → 主动查库别靠猜**：跑 `vb show <id> --json` 读 `completion_note` 拿单号和结论。
4. **身份与进阶操作**：`--agent` 只填工具名（如 `claude-code` / `codex` / `antigravity` / `opencode` / `dsh` / `trae` / `orca`），绝不填模型名；改排期、计时、提醒、台词、做角色包（`vb pack`）和子工作台（`vb mod`）一律先翻 `vetrobox` Skill，不靠记忆猜参数。
```

---

### 询问 2（可选，仅限个人使用禁止商用）：要不要下载社区桌宠与 2K 动态壁纸扩展包？

- VetroBox 主程序与安装包采用纯 **MIT 协议**，默认只内置原创几何主题「光学棱镜」，不含任何二创素材。
- 如果用户想要 4 套社区角色动态桌宠和 2K 动态壁纸，可以从公开扩展包仓库 `whiteboxlab/vetrobox-packs` 下载，或者直接在 VetroBox 桌面端 **「设置 → 外观与形象」** 在线安装。
- **使用边界必须说清楚**：社区桌宠与壁纸扩展包遵循 **CC BY-NC-SA 4.0** 协议，**仅限个人非商用自用，严禁用于商业用途或二次售卖**。
