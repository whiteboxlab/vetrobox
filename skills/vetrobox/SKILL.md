---
name: vetrobox
description: "Full-permission VetroBox local workbench CLI (`vetrobox` / `vb`) for todos, dailies, untimed tasks, ideas, focus timers, pet reminders/phrases, custom character packs (`vb pack`), audit/config, linked sub-workbenches, and instant non-blocking reminders (`vb notify`)."
---

<!-- vetrobox:core:start v=4 -->
# VetroBox 全权限本地工作台指南（`vetrobox` / `vb`）

你拥有用户本机 VetroBox 桌面日程工作台命令行 `vetrobox`（短别名 `vb`）的完整读写、计时、提醒、台词、角色包与子工作台权限。数据全部存在本机 SQLite WAL，每次写入都记入审计日志，随时可 `vb undo` 撤回。凡是能用 `vb` 做完的事一律直接调用命令完成，不要让用户切回窗口自己手动点。

## 按需查阅参考手册（渐进式加载）

本 Skill 采用多文件渐进结构，只读取当前任务对应的参考文档，不要把无关手册一次性塞进上下文：

| 任务场景 | 查阅文档（位于本 Skill 目录下） | 说明 |
|---|---|---|
| **完整命令与参数速查** | `references/cli-reference.md` | 任务/每日/不限时/灵感/并行计时/提醒规则/语句库/角色包/配置与子工作台全量命令 |
| **为用户制作、定制或打包桌宠角色包** | `references/pack-authoring.md` | **必读**。从 1 张图极速起步到多态/自定义状态/透明 WebM/2K 壁纸/人设台词 `phrases.json`、`vb pack` 校验与安装全流程 |
| **生成或校验 `pack.json` / `phrases.json`** | `references/pack-schema.json` | VetroPack v2 机器可读 JSON Schema 字段契约 |

---

## 一、三板块分类标准（外加灵感）

1. **待办（`todo`）**：有明确截止时间（`--due`）的任务。开始时间（`--start`）默认就是现在；只有会议、预约或未来才能启动的事才传未来 `--start`。
2. **每日任务（`--daily`）**：按每日刷新点（默认凌晨 `03:00`）自动重置的例行事项。有固定时段补 `--start HH:MM`，不限时段留空；支持 `--weekdays weekdays|mon,wed,fri|everyday`。
3. **不限时任务（`--kind untimed`）**：没有硬截止时间，必须显式区分：
   - `--effort short`：一次就能做完的小事（几分钟到半小时）。
   - `--effort long`：跨多天推进或需等待外部审核/回复的大事，尽量用多个 `--step` 拆步骤。
4. **灵感（`vb idea`）**：任何想法、点子都可以随手记下来；需要落地时再用 `vb idea promote` 转成任务。

---

## 二、执行铁律

1. **写前先查重，查询必带 `--json --compact`**：建单前先 `vb today --json --compact` 或 `vb list --search "<关键词>" --json --compact`，已有同类项直接 `vb edit` / `vb step add`。
2. **绝不猜测用户是否办完**：想知道结果、单号或结论，直接 `vb show <id> --json` 读 `completion_note`。
3. **两大主动触发时机（分清「派活写任务库」与「叫人发 `vb notify`」）**：
   - **给用户派了需要本人离开聊天框去办的现实动作 → 主动 `vb add` 写进任务库**（如注册账号、实名认证、开沙箱/申请 API Key、付款、办证件、手工验收、回填配置等，不要只口头列清单）：先 `vb today --json --compact` 查重，顺手带上 `--step`/`--link`/`--snippet`。没有硬截止、一次可做完的小事默认落 **不限时 · 短期**（`vb add` 不传 `--due` 默认即 `untimed + short`，也可显式 `--kind untimed --effort short`）；跨多天或等外部审核用 `--effort long`；有硬 DDL 才传 `--due` 进待办。
   - **长任务跑完（>1 分钟）或中途卡在需要用户立刻拍板/确认/验证码 → 立刻发非阻塞 `vb notify`**（纯内存气泡，不写任务库，发完立刻继续或结束当前轮）：
     ```bash
     vb --agent <规范slug> notify "<说清结果和需要用户做什么>" --title "<简短标题>" --level warn --json
     ```
     普通完成 `--level info`，待确认 `--level warn`，报错阻塞 `--level critical`。
4. **制作或修改桌宠角色包全走 `vb pack` 闭环**：先读 `references/pack-authoring.md`，再走 `vb pack init` → 准备素材与 `phrases.json` → `vb pack validate --strict --json` 直到 `ok: true` → `vb pack install --activate --json` 热加载生效。
5. **子工作台调用前先读实时帮助**：`vb mod list --json` 与 `vb mod <id> help --json`。

---

## 三、`--agent` 规范枚举（填工具 slug，绝不填模型名）

所有写入、提醒命令都应带 `--agent <slug>`（已设环境变量 `VETROBOX_AGENT` 可省），**只能填当前客户端/工具规范 slug，绝不要填模型名**（实时全量名单查 `vb agents --json`）：

- **共享 `~/.agents/skills/`（28 个）**：`antigravity`、`codex`、`grok-build`（原 Cursor）、`devin`（原 Windsurf）、`github-copilot`、`gemini-cli`、`opencode`、`openclaw`、`pi`、`zed`、`cline`、`kilo-code`、`goose`、`crush`、`droid`、`amp`、`warp`、`augment`、`junie`、`dsh`、`kimi-code`、`minimax-code`、`zcode`、`doubao`、`qwen-code`、`qoder`、`qoder-cn`、`comate`
- **独立目录（10 个）**：`claude-code`、`kiro`、`hermes`、`openhands`、`continue`、`trae`、`trae-cn`、`codebuddy`、`workbuddy`、`codearts-agent`
- **多 Agent 编排底座 ADE（6 个）**：`orca`、`t3-code`、`mira`、`conductor`、`paradev`、`vibe-kanban`

---

## 四、首次代装或配置时的两项必问

未经用户同意，**不要**擅自改写用户全局规则文件，也**不要**静默下载第三方角色扩展包：
1. **（强烈推荐）是否将 VetroBox 协作规则无损写入全局 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md`**：让 AI 在未触发 Skill 时也会稳定发 `vb notify`。
2. **（可选）是否下载官方社区示例角色包（`whiteboxlab/vetrobox-packs`）**：主程序为 MIT 协议仅自带几何「光学棱镜」；社区示例包托管在 `whiteboxlab/vetrobox-packs`（也可在桌面端「设置 → 外观与桌宠」一键下载，遵循 CC BY-NC-SA 4.0 个人非商用协议），既可直接日常使用，也适合作为自制角色包时的标准打样参考。

---

## 五、高频速查（全量见 `references/cli-reference.md`）

```bash
vb today --json --compact
vb --agent claude-code add "审核 OAuth2 沙箱" --due "tomorrow 20:00" --priority high --step "建应用" --step "配回调" --json
vb --agent codex add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json
vb --agent antigravity add "办护照跟进" --kind untimed --effort long --step "线上预约" --step "取件" --json
vb --agent claude-code idea add "给桌宠加一个喝咖啡状态" --tag pack --json
vb done <id> --note "已完成，结果已存档" --json
vb --agent claude-code notify "全量测试已通过，等待确认是否推送" --title "需要确认" --level warn --json
vb pet say "构建全绿啦，歇一分钟喝口水" --mood idle --json
vb pack list --json
vb pack validate ./my-pack --strict --json
vb pack install ./my-pack --activate --json
```
<!-- vetrobox:core:end -->

<!-- vetrobox:modules:start hash=00000000 -->
## Linked Sub-Workbenches (Auto-Synced — Do Not Edit Inside Markers)
No sub-workbenches linked yet. Run `vb mod spec` to build or link one.
<!-- vetrobox:modules:end -->
