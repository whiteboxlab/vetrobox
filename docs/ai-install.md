# VetroBox AI 自动安装与接入指南

本文件面向 Claude Code、Codex、Antigravity、Grok Build、Trae、Qoder、WorkBuddy、ZCode 等 AI 编程助手。当用户把仓库 `whiteboxlab/vetrobox` 发给你要求代装时，请按以下顺序自动完成全部本地部署，并在收尾时向用户发出两项明确询问。

---

## 第一步：安装 VetroBox 桌面端与 `vb` CLI

1. **优先检查最新 GitHub Release**（Windows 10/11）：
   - 如有预编译 `VetroBox_*_x64-setup.exe`，引导下载安装（安装后桌面端会自动带 `vetrobox` / `vb` CLI）；
   - 如用户要求从源码构建，检查本机已有 `node` / `pnpm` / `cargo`（Rust）环境：
     ```powershell
     git clone https://github.com/whiteboxlab/vetrobox.git
     cd vetrobox
     pnpm install
     cargo build --release -p vetrobox-cli
     ```
2. **注册 `vetrobox` 与短别名 `vb` 到用户 PATH**：
   - 将编译好的 `vetrobox.exe` 复制到用户可执行目录（如 `%LOCALAPPDATA%\whiteboxlab\VetroBox\bin\`），同时复制一份 `vb.exe`（或同目录包装脚本），并写入用户级 `PATH`。
   - 验收：`vb --version` 与 `vb today --json --compact` 返回合法 JSON。

---

## 第二步：写入对应 AI 客户端的 `SKILL.md`

- 将仓库内 `skills/vetrobox/SKILL.md` 安装到用户正在使用的 AI 客户端技能目录（或优先使用通用 AAIF 标准目录 `~/.agents/skills/vetrobox/SKILL.md`，以及本机已存在的 `~/.claude/skills/vetrobox/SKILL.md`、`~/.codex/skills/vetrobox/SKILL.md`、`~/.cursor/skills/vetrobox/SKILL.md` 等）。
- 也可以直接启动 VetroBox 桌面端 → 左侧「扩展与 AI 助手」→「AI 助手」一键接入全部已检测客户端。

---

## 第三步：安装完成后，必须显式询问用户的两件事

> **注意**：未经用户明确同意，**严禁**擅自修改用户全局 `AGENTS.md` / `CLAUDE.md`，也**严禁**静默下载第三方二创形象包。请在完成前两步后，向用户一次性问清楚以下两项：

### 询问 1（强烈推荐）：是否将 VetroBox 主动协作规则写入全局 `AGENTS.md` / `CLAUDE.md`？

**为什么强烈推荐**：在当前 Skill 机制下，AI 未主动加载技能正文前只能看到简短描述；把下面 4 行规则写入全局 `AGENTS.md`（或 `CLAUDE.md`）后，AI 才能在每次需要你拍板、或长任务跑完时稳定主动调用 `vb notify` 提醒你（后续推出 MCP 后也会无缝兼容）：

```markdown
## VetroBox 协作规则（强烈推荐）
- 需要我人工确认/拍板、或耗时超过 1 分钟的后台任务执行完毕时，立刻调用非阻塞提醒：`vb --agent <tool> notify "<简短说明>" --title "<简短标题>" --level warn --json`（发完立即返回，不要阻塞等待）。
- 产生需要我线下或切浏览器亲自办理的事项时，主动用 `vb --agent <tool> add` 记入 VetroBox（有截止时间填 `--due`，无截止时间按短期/长期选 `--kind untimed --effort short|long`）。
- 遇到修改任务、增删步骤、记灵感、改工作台配置、查审计或复盘需求，直接通过 `vb` 全权限命令完成。
```

### 询问 2（可选）：是否下载社区桌宠与 2K 动态壁纸扩展包？

- VetroBox 主程序与安装包采用纯 **MIT 协议**，默认仅内置原创几何主题「光学棱镜」。
- 如需 4 套社区角色动态桌宠与 2K 动态壁纸，可从公开扩展包仓库 `whiteboxlab/vetrobox-packs` 一键拉取，或在 VetroBox「设置 → 形象与壁纸」中在线安装。
- **版权声明**：扩展形象包遵循 **CC BY-NC-SA 4.0** 协议，**仅限个人非商用自用，严禁商用或二次售卖**。
