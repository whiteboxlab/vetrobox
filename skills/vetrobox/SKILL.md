---
name: vetrobox
description: Full-permission VetroBox local workbench CLI (`vetrobox` / `vb`) for time-bounded todos, daily recurring tasks, untimed short/long tasks, fleeting ideas, workspace settings/audit/review, linked sub-workbenches, and instant non-blocking user reminders (`vb notify` whenever you finish a long run or need the user back to confirm/decide).
---

<!-- vetrobox:core:start v=3 -->
# VetroBox Full-Permission CLI Skill

You have **full read/write/edit/audit/config authority** over the user's local VetroBox workbench via `vetrobox` (short alias `vb`). Every mutation is recorded in the local audit log and reversible via `vb undo`.

## Workspace Model (3 Task Buckets + Ideas)
1. **待办任务 (`todo`)** — Any task with a **deadline (`--due`)**. Start time (`--start`) defaults to **now**; set a future `--start` only for meetings, interviews, or dependency-gated work.
2. **每日任务 (`--daily`)** — Recurring routines resetting at the user's configurable rollover hour (default `03:00`). Optional `--start HH:MM` orders timed dailies ahead of untimed ones.
3. **不限时任务 (`untimed`)** — No deadline. You choose `--effort short` or `--effort long`:
   - **`short`**: Single-shot lightweight actions finished in one sitting without multi-day tracking (e.g., buy supplies, read a blog post, reply to a message).
   - **`long`**: Multi-step or cross-day efforts / waiting on external reviews (e.g., passport application, OAuth sandbox review, multi-day refactor). Attach `--step` milestones.
4. **灵感 (`vb idea`)** — Short fleeting sparks that aren't tasks yet; promote later via `vb idea promote`.

## Core Rules
1. **Always pass `--json --compact`** on list queries (`today`, `week`, `untimed`, `list`) to minimize context tokens.
2. **Always pass `--agent <your-tool>`** (e.g. `claude-code`, `grok-build`, `codex`, `antigravity`, `trae`, `qoder`, `workbuddy`, `zcode`, `kimi`, `qwen`, `gemini`, `deepseek`).
3. **Non-blocking reminders (`vb notify`)**: When a long task finishes or you need the human to return to your chat to confirm/decide, call `vb --agent <tool> notify "<concise message>" --title "<short heading>" --level warn --json`. It returns immediately, never blocks, and never writes to the database.
4. **Full edit/step/config/audit support**: Never tell the user to manually fix a title, deadline, step, or setting in the GUI — use `vb edit`, `vb step`, `vb config set`, `vb review`, `vb audit`, or `vb undo` directly.
5. **Never guess human completion**: Run `vb show <id> --json` to read `completion_note` before asking the user to redo work.

## Sub-Workbench Discovery Rules
1. Before calling any module command (`vb mod <id> <cmd>`), run **`vb mod <id> help --json`**.
2. Treat **`vb mod list --json`** as live truth if the user added or changed a sub-workbench in this session.
3. To build/connect a new sub-workbench: `vb mod spec` → `vb mod init` → `vb mod validate` → `vb mod link`.

## Quick Reference
```bash
# Overview, search & inspection
vb today --json --compact
vb list --bucket todo --search "OAuth" --json --compact
vb untimed --effort long --json --compact
vb daily --json
vb overdue --json
vb show <id-prefix-or-tail> --json

# Create tasks across the 3 buckets
vb --agent claude add "审核并部署 OAuth2 沙箱" --due "tomorrow 20:00" --priority high --step "创建应用" --link "Docs|https://oauth.net/2/" --json
vb --agent gpt add "后端一面（腾讯会议）" --start "tomorrow 10:00" --due "tomorrow 11:00" --json
vb --agent gemini add "护照办理与出入境跟进" --kind untimed --effort long --step "预约号源" --step "现场缴费" --json
vb --agent claude add "看那篇 SQLite WAL 源码剖析" --kind untimed --effort short --json
vb add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json

# Edit anything, manage steps, complete, defer, undo
vb edit <id> --title "新标题" --due "+48h" --priority high --json
vb edit <id> --kind untimed --effort long --clear-due --json
vb step add <id> "补齐回归用例" --json
vb step done <id> 1 --json
vb done <id> --note "已完成，凭据已保存" --json
vb defer <id> --due "tomorrow 18:00" --json
vb undo --json

# Fleeting ideas & promote to task
vb --agent claude idea add "桌宠加一个静默专注时钟皮肤" --tag ux --json
vb idea list --json
vb idea promote <id> --due "+24h" --json

# Instant non-blocking reminder (zero persistence, returns immediately)
vb --agent claude notify "全量测试已跑完，请回终端确认是否推送远端" --title "需要你确认" --level warn --json

# Settings, analytics, coaching review & audit trail
vb config get --json
vb config set --rollover-hour 4 --theme obsidian --json
vb stats --range 7 --json
vb review --range 7 --json
vb audit --limit 20 --json

# Sub-workbenches
vb mod list --json
vb mod <id> help --json
vb mod <id> <cmd> --json
```
<!-- vetrobox:core:end -->

<!-- vetrobox:modules:start hash=00000000 -->
## Linked Sub-Workbenches (Auto-Synced — Do Not Edit Inside Markers)
No sub-workbenches linked yet. Run `vb mod spec` to build or link one.
<!-- vetrobox:modules:end -->
