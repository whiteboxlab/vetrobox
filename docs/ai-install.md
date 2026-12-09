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
   - 将 `vetrobox.exe` 复制到用户可执行目录（默认 `%LOCALAPPDATA%\whiteboxlab\VetroBox\bin\`，macOS/Linux 可放 `~/.local/bin/`），同目录放一份 `vb.exe`（或同名包装脚本），写入用户级 `PATH`。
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
- 也可以由你直接把仓库里的 `skills/vetrobox/SKILL.md` 复制到用户当前工具的全局技能目录（`~` 在 Windows 对应 `%USERPROFILE%`）：
  - **跨工具通用标准目录**（Antigravity、Codex、Grok Build、Gemini CLI、OpenCode、Devin Desktop、GitHub Copilot、Goose、Warp、Zed、ZCode、Qwen Code、Kimi Code、DeepSeek Harness 等均兼读）：`~/.agents/skills/vetrobox/SKILL.md`
  - **常见工具专属全局目录**：
    - Antigravity：`~/.gemini/config/skills/vetrobox/SKILL.md`
    - Claude Code：`~/.claude/skills/vetrobox/SKILL.md`
    - Codex：`~/.codex/skills/vetrobox/SKILL.md`
    - Grok Build（原 Cursor）：桌面 `~/.cursor/skills/vetrobox/SKILL.md`、TUI `~/.grok/skills/vetrobox/SKILL.md`
    - Devin Desktop（原 Windsurf）：`~/.config/devin/skills/vetrobox/SKILL.md`
    - OpenCode：`~/.config/opencode/skills/vetrobox/SKILL.md`
    - GitHub Copilot：`~/.copilot/skills/vetrobox/SKILL.md`
    - DeepSeek Harness（`dsh`）：`~/.dsh/skills/vetrobox/SKILL.md`
    - TRAE / TRAE CN：`~/.trae/skills/vetrobox/SKILL.md` / `~/.trae-cn/skills/vetrobox/SKILL.md`
    - Qoder / Qoder CN（原通义灵码）/ QoderWork：`~/.qoder/skills/`、`~/.qoder-cn/skills/`、`~/.qoderwork/skills/`（国内版 `~/.qoderworkcn/skills/`）
    - WorkBuddy / CodeBuddy / ZCode：`~/.workbuddy/skills/`、`~/.codebuddy/skills/`、`~/.zcode/skills/`
    - Qwen Code / Kimi Code / MiniMax Code：`~/.qwen/skills/`、`~/.kimi-code/skills/`、`~/.minimax/skills/`
    - 文心快码 Comate / Step Code / 华为云码道 CodeArts：`~/.comate/skills/`、`~/.stepcode/agent/skills/`、`~/.codeartsdoer/skills/`
  - 注：`Orca`（`orca`）和 `T3 Code`（`t3-code`）属于多 Agent 编排界面，没有独立的全局 `skills` 目录，它们会沿用底层 Agent 的 `~/.agents/skills/` 或 `~/.claude/skills/`；命令行里依然可以直接用 `--agent orca` / `--agent t3-code` 标识来源。
  - 写入时保留 `SKILL.md` frontmatter 里用双引号包住的 `description: "..."`，防止部分工具的 YAML 解析器遇到冒号报错。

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

我本机装着桌面日程与任务工作台 VetroBox，你拥有命令行 `vetrobox`（短别名 `vb`）的完整读写权限。数据全在本地 SQLite，每次改动会自动记入审计日志，写错了随时可以 `vb undo` 撤回。帮我记事项、查进度、改排期、拆步骤、管提醒时直接调 `vb`，不要让我切去界面手动填。

1. **三板块分类（加灵感）**：
   - **待办（`todo`）**：有明确截止时间（`--due`）一律放待办。`--start` 默认就是现在，现在能做的不用填；会议、面试、预约或必须等某时刻开始的事才填未来 `--start`。
   - **每日任务（`--daily`）**：每天或按固定星期重复的习惯，默认凌晨 03:00 刷新，不静默丢记录。固定时段补 `--start HH:MM`，随时可做不填。
   - **不限时任务（`--kind untimed`）**：无截止时间，必须选 `--effort short`（一次坐下来就能做完的小事）或 `--effort long`（跨多天推进、拆多步或等外部审核/回复的事，尽量用多个 `--step` 拆步骤）。
   - **灵感（`vb idea`）**：还算不上正式任务的想法先记灵感，决定要做再 `vb idea promote`。
2. **先查重再写，读状态别靠猜**：写之前先跑 `vb today --json --compact`（或 `vb list --search "<关键词>" --json --compact`）防重复建单；查用户完成结果跑 `vb show <id> --json` 读 `completion_note`。
3. **复杂事项拆步骤**：超过两步或要切浏览器/线下办理的事，建单时补上多个 `--step` 及 `--detail` / `--link` / `--path` / `--snippet` / `--cost` / `--material`。
4. **需要拍板或长任务结束，立刻发非阻塞提醒**：耗时超过 1 分钟的任务跑完、或中途卡在需要我拍板/确认/授权的节点，立刻跑 `vb --agent <规范slug> notify "<说清结果和要我做什么>" --title "<简短标题>" --level warn --json`（普通完成用 `info`，紧急报错用 `critical`）。不写库、瞬间返回，发完继续或结束本轮，不要干等。
5. **`--agent` 只能填工具规范 slug，不要填模型名**：以本机 `vb agents --json` 为准（如 `antigravity`、`claude-code`、`codex`、`grok-build`、`gemini-cli`、`opencode`、`devin`、`github-copilot`、`kiro`、`cline`、`roo-code`、`openclaw`、`droid`、`amp`、`goose`、`warp`、`zed`、`augment`、`crush`、`junie`、`orca`、`t3-code`、`trae`、`trae-cn`、`qoder`、`qoder-cn`、`qoderwork`、`workbuddy`、`codebuddy`、`zcode`、`qwen-code`、`kimi-code`、`minimax-code`、`dsh`、`comate`、`step-code`、`codearts-agent`），不要填 `claude-3.7`、`gpt-5`、`deepseek-r1` 这类模型名。
6. **常用全权限命令**：查（`today`/`week`/`untimed`/`daily`/`overdue`/`list`/`show`/`agents`）、改（`add`/`edit`/`step add|done|undone|rm`/`done`/`skip`/`defer`/`reopen`/`rm`/`undo`）、灵感（`idea add|list|edit|rm|promote`）、并行计时（`focus start|pause|resume|stop|list`）、桌宠与提醒（`notify`/`pet say|random`/`reminder list|set|test`/`phrase list|add|edit|rm|reset`）、配置与统计（`config get|set`/`stats`/`review`/`audit`/`mod list|help`）。
```

---

### 询问 2（可选，仅限个人使用禁止商用）：要不要下载社区桌宠与 2K 动态壁纸扩展包？

- VetroBox 主程序与安装包采用纯 **MIT 协议**，默认只内置原创几何主题「光学棱镜」，不含任何二创素材。
- 如果用户想要 4 套社区角色动态桌宠和 2K 动态壁纸，可以从公开扩展包仓库 `whiteboxlab/vetrobox-packs` 下载，或者直接在 VetroBox 桌面端 **「设置 → 外观与形象」** 在线安装。
- **使用边界必须说清楚**：社区桌宠与壁纸扩展包遵循 **CC BY-NC-SA 4.0** 协议，**仅限个人非商用自用，严禁用于商业用途或二次售卖**。
