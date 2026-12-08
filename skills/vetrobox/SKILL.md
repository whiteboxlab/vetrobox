---
name: vetrobox
description: Read and manage the user's unified local VetroBox schedule, 4-state timetable, daily recurring routines, and cross-session human-action anchors via the `vetrobox` CLI (zero OAuth, local SQLite WAL, instant desktop pet notification).
---

# VetroBox CLI Skill

Use `vetrobox` (short alias `vb`) whenever a conversation hands off a **real-world human action** (e.g. applying for an API key, paying a fee, booking a passport, manually verifying a feature) OR needs to read/update the user's daily schedule, deadlines, or completion feedback from earlier AI sessions.

## Rules for Agents
1. **Always pass `--json --compact`** when listing (`today`, `week`, `inbox`, `list`) to keep context token usage tiny.
2. **Pass `--agent <your-model>`** (e.g. `claude`, `gemini`, `deepseek`, `gpt`, `codex`) and optional `--session <id>` so the user immediately sees which session anchored the task.
3. **Include actionable details when handing off a human task** (`--detail`, `--step`, `--link "Label|https://..."`, `--path`, `--snippet "Label|cmd"`, `--cost`, `--material`) so the user can finish without reopening this chat.
4. **Never invent completed status** — only call `done` when the user confirms it. Before asking the user to redo a task, run `vetrobox show <id> --json` to read their `completion_note`.
5. **Every mutation is reversible** via `vetrobox undo`.

## Quick Reference
```bash
# Today's snapshot (auto-runs 03:00 rollover)
vetrobox today --json --compact

# Unscheduled inbox & overdue review
vetrobox inbox --json --compact
vetrobox overdue --json

# Check full playbook + human completion_note of a task (8-char prefix works)
vetrobox show <id-prefix> --json

# Hand off a human action anchor with steps, link & fee
vetrobox --agent claude add "开通云服务 OAuth2 测试应用" \
  --kind inbox --priority high --due "tomorrow 20:00" \
  --remind portrait_card --cost "免费（开发者沙箱）" \
  --step "登录开发者后台创建 OAuth2 测试应用" \
  --step "配置本地回调地址并生成 Client ID" \
  --link "OAuth2 Docs|https://oauth.net/2/" \
  --detail "用于联调同步服务，完成后把配置文件路径回填到备注。" --json

# Schedule a fixed block [start, end)
vetrobox --agent gemini add "架构评审" --kind fixed --start "14:00" --end "15:30" --json

# Schedule a same-day open-ended block [start, done)
vetrobox --agent deepseek add "编写核心账本测试" --kind open_day --start "19:00" --json

# Track a cross-day ongoing item [start, ∞)
vetrobox --agent gpt add "等待护照出入境审核" --kind ongoing --tag life --json

# Create a daily routine (refreshes at 03:00, non-destructive history)
vetrobox add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json

# Record completion with callback note
vetrobox done <id-prefix> --note "已注册完成，ID 已写入 .env" --json

# Weekly coaching summary (ultra-compact JSON)
vetrobox review --range 7
```
