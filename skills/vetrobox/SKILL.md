---
name: vetrobox
description: Manage VetroBox local schedule, human tasks, notifications, and linked sub-workbenches via `vetrobox` (`vb`) CLI. Use for daily tasks, status updates, sub-workbench commands, or building/linking a new VetroBox module.
---

<!-- vetrobox:core:start v=2 -->
# VetroBox CLI Skill

Use `vetrobox` (short alias `vb`) whenever a conversation hands off a **real-world human task**, reads or updates the user's schedule, pushes a status card or notification to VetroBox, or runs commands exposed by a linked sub-workbench.

## Core Rules
1. **Always pass `--json --compact`** when listing (`today`, `week`, `inbox`, `list`) to keep context token usage small.
2. **Pass `--agent <your-tool-or-model>`** (any identifier is accepted, e.g. `claude-code`, `grok-build`, `codex`, `trae`, `qoder`, `workbuddy`, `openclaw`, `zcode`, `kimi`, `qwen`, `gemini`, `deepseek`) so the user sees which tool created the item.
3. **Schedule directly when time is known** — whenever a task has a concrete slot or deadline, pass `--kind fixed --start ... --end ...`, `--kind open_day --start ...`, or `--due "..."` so it lands directly on Today's timeline instead of piling up in backlog. Use `--kind inbox` strictly for undated backlog items.
4. **Include actionable details** (`--detail`, `--step`, `--link "Label|https://..."`, `--path`, `--snippet "Label|cmd"`, `--cost`) so the user can act without reopening this chat.
5. **Never invent completed status** — run `vb show <id> --json` to read the user's `completion_note` before asking them to redo anything.
6. **Every task mutation is reversible** via `vb undo`.

## Sub-Workbench Discovery Rules
1. Before calling any module-specific command (`vb mod <id> <cmd>`), run **`vb mod <id> help --json`** to fetch exact flags and types.
2. If the user mentions a sub-workbench not shown in the table below, or says they just added/updated one in this session, run **`vb mod list --json`** first — always treat CLI output as live truth over cached text.
3. If the user asks you to **build or connect a new sub-workbench** to VetroBox, run **`vb mod spec`** first, scaffold with **`vb mod init`**, verify with **`vb mod validate`**, and connect with **`vb mod link`**.

## Quick Reference
```bash
# Today's tasks, overdue review & task details
vb today --json --compact
vb overdue --json
vb show <id-prefix> --json

# Hand off a human task or schedule a block
vb --agent claude add "审核并部署 OAuth2 沙箱配置" --kind inbox --priority high --due "tomorrow 20:00" --step "创建应用" --link "Docs|https://oauth.net/2/" --json
vb --agent gemini add "架构评审" --kind fixed --start "14:00" --end "15:30" --json
vb --agent gpt add "护照与银行卡办理" --kind ongoing --tag life --json
vb add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json
vb done <id-prefix> --note "已完成，凭据已保存" --json

# Push a live status card or notification from any sub-workbench / script
vb widget update --module <id> --data '{"label":"状态","value":"128","delta":"+12","delta_tone":"ok","status":"ok"}' --json
vb signal push --module <id> --kind decision --severity warn --route-hint queue --dedup "draft-1" --title "草稿待确认" --action "打开|open_url:https://example.com"

# Human-in-the-loop gate: pop Desktop Pet bubble & auto-resume as soon as human clicks (async-safe, zero module.json needed!)
vb --agent claude signal ask --title "准备推送生产变更，是否放行？" --summary "已通过全部单测" --timeout 300 --json
vb signal wait <signal-id-prefix> --timeout 300 --json

# Inspect, link, and call sub-workbenches
vb mod list --json
vb mod <id> help --json
vb mod <id> <cmd> --json
vb mod poll <id> --ack --json
vb mod spec
```
<!-- vetrobox:core:end -->

<!-- vetrobox:modules:start hash=00000000 -->
## Linked Sub-Workbenches (Auto-Synced — Do Not Edit Inside Markers)
No sub-workbenches linked yet. Run `vb mod spec` to build or link one.
<!-- vetrobox:modules:end -->
