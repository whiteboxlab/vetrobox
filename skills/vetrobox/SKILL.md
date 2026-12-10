---
name: vetrobox
description: "Full-permission VetroBox local workbench CLI (`vetrobox` / `vb`) for time-bounded todos, daily recurring tasks, untimed short/long tasks, fleeting ideas, parallel focus timers, pet reminders/phrases, workspace config/audit/review, linked sub-workbenches, and instant non-blocking user reminders (`vb notify` whenever a long run finishes or user confirmation is needed)."
---

<!-- vetrobox:core:start v=3 -->
# VetroBox 全权限本地工作台指南（`vetrobox` / `vb`）

你拥有用户本机 VetroBox 桌面日程工作台命令行 `vetrobox`（短别名 `vb`）的完整读写、编辑、计时、配置、审计与提醒权限。数据全部存在本机 SQLite WAL，不走云端，每次写入都会记入审计日志，改错了随时能 `vb undo` 撤回。凡是能用 `vb` 做完的事（建任务、改标题和截止时间、增删子步骤、记灵感、开关提醒、改配置、查统计和复盘），一律直接调用命令完成，不要让用户切回窗口自己手动点。

---

## 一、三板块分类标准（外加灵感）

写任务前先按下面标准归类，别把不同性质的事塞进同一个地方：

1. **待办（`todo`）**：只要有明确截止时间（`--due`），就放待办。
   - 开始时间（`--start`）默认就是**现在**；现在就能动手的事直接填 `--due`，不用额外传 `--start`。
   - 只有会议、面试、预约、定时提交，或者必须等未来某个时间点才能开始的事，才传未来的 `--start`。
2. **每日任务（`--daily`）**：每天或按固定星期重复的习惯和例行事项，按用户设置的跨日切点（默认凌晨 `03:00`）自动刷新，昨天漏打的记录会留着等用户补卡或跳过，不会静默清零。
   - 有固定时间段的补 `--start HH:MM`（在界面里会排在全天随时可做的项目前面）；
   - 不限时间点就不填 `--start`；仅工作日重复传 `--weekdays weekdays`（也支持 `mon,wed,fri` 或 `everyday`）。
3. **不限时任务（`--kind untimed`）**：没有硬截止时间的事，必须明确区分 `--effort short` 和 `--effort long`：
   - **`--effort short`（短期不限时）**：一次坐下来就能做完的小事（几分钟到半小时，比如买日用品、回条消息、看一篇文章、清理几个旧文件），不需要跨天拆里程碑。
   - **`--effort long`（长期不限时）**：要跨多天推进、分阶段完成，或者中途需要等待外部审核、物流、别人回复的事（比如办证件、等沙箱过审、跨周代码重构）。这类任务尽量用多个 `--step` 拆出推进步骤。
4. **灵感（`vb idea`）**：还算不上任务的想法、点子、待验证念头，先记进灵感里，等确定要落地了再用 `vb idea promote` 转成待办或不限时任务。

---

## 二、执行铁律

1. **写前先查重，查询必带 `--json --compact`**：
   - 新建或调整任务前，先跑 `vb today --json --compact` 或 `vb list --search "<关键词>" --json --compact` 扫一眼现有记录。已有同类任务就直接 `vb edit` / `vb step add` 更新，避免重复建两条一样的。
2. **绝不猜测用户是否办完**：
   - 想知道用户有没有完成某件事、或者办完后留了什么单号、密码、结论，先跑 `vb show <id> --json` 读取 `completion_note` 字段，不要靠猜，也不要让用户把已经填进工作台的结果再打一遍。
3. **多步骤与线下办理顺手拆清楚**：
   - 事情超过两步，或者需要用户切浏览器、切手机、去线下跑腿，建单时直接用多个 `--step` 拆清清单，顺手补齐 `--detail`（Markdown 说明）、`--link "标题|https://..."`、`--path`（本地目录或文件）、`--snippet "标签|内容"`（可一键复制的命令或表单模板）、`--cost`（费用备注）和 `--material`（材料标签）。
4. **需要用户拍板或长任务跑完，立刻发 `vb notify`（非阻塞）**：
   - 遇到耗时较长的构建、全量测试、打包、批量处理刚跑完，或者中途卡在需要用户拍板、做选择、给授权、确认推送/发布的节点，**立刻**执行：
     ```bash
     vb --agent <规范slug> notify "<说清出了什么结果、要用户做什么>" --title "<简短标题>" --level warn --json
     ```
   - 普通完成用 `--level info`，需要决策确认用 `--level warn`，出错卡死用 `--level critical`。
   - `vb notify` 只发内存气泡，不写任务库，执行完瞬间返回。**发完立刻继续往下干或者结束本轮，不要阻塞干等。**
5. **随时可以随手给桌宠发一句台词或改提醒规则**：
   - 想单纯让桌宠在桌面说一句话（比如阶段性鼓励或提醒喝水）用 `vb pet say`；管理提醒引擎和桌宠语句库用 `vb reminder` 与 `vb phrase`。

---

## 三、`--agent` 规范枚举表（只能填工具名，不能填模型名）

所有写入、提醒和信号命令都应带上 `--agent <slug>`（若环境变量 `VETROBOX_AGENT` 已设可省）。**必须填你当前运行的客户端/工具（harness 或 ADE）规范 slug，绝不要填模型名**（不要传 `claude-3.7`、`gpt-5`、`gemini-2.5-pro`、`deepseek-r1`、`qwen-max` 等模型名）。需要核对本机最新名单时直接跑 `vb agents --json`。

- **海外主流编码 Agent（24 个）**：
  - 共享 `~/.agents/skills/`（19 个）：`antigravity`（Antigravity / `agy` CLI）、`codex`（Codex 桌面/CLI/IDE）、`grok-build`（Grok Build，原 Cursor）、`devin`（Devin 桌面/CLI，原 Windsurf）、`github-copilot`（GitHub Copilot）、`gemini-cli`（Gemini CLI 企业版）、`opencode`（OpenCode）、`openclaw`（OpenClaw）、`pi`（Pi）、`zed`（Zed）、`cline`（Cline）、`kilo-code`（Kilo Code）、`goose`（Goose）、`crush`（Crush）、`droid`（Factory Droid）、`amp`（Amp）、`warp`（Warp）、`augment`（Augment Code）、`junie`（JetBrains Junie）
  - 独立目录（5 个）：`claude-code`（Claude Code）、`kiro`（Kiro）、`hermes`（Hermes Agent）、`openhands`（OpenHands）、`continue`（Continue）
- **国内主流编码与桌面 Agent（14 个）**：
  - 共享 `~/.agents/skills/`（9 个）：`dsh`（DeepSeek Harness）、`kimi-code`（Kimi Code）、`minimax-code`（MiniMax Code / `mcode`）、`zcode`（ZCode）、`doubao`（豆包任务模式/CLI）、`qwen-code`（Qwen Code）、`qoder`（Qoder）、`qoder-cn`（Qoder CN，原通义灵码）、`comate`（文心快码 Comate）
  - 独立目录（5 个）：`trae`（TRAE）、`trae-cn`（TRAE CN）、`codebuddy`（CodeBuddy / 腾讯云代码助手）、`workbuddy`（WorkBuddy）、`codearts-agent`（华为云码道 CodeArts）
- **多 Agent 编排底座 ADE（6 个，复用底层 Agent 的 Skill，发任务时可独立填自己以显示对应图标）**：
  - `orca`（Orca）、`t3-code`（T3 Code）、`mira`（Mira）、`conductor`（Conductor）、`paradev`（Paradev，原 Superset）、`vibe-kanban`（Vibe Kanban）

如果当前宿主工具不在上表，传该工具简短的小写英文短名即可，后端会自动清洗保留，同样不要填模型名。

---

## 四、子工作台发现与调用规则

1. 调用任何子工作台命令（`vb mod <id> <cmd>`）前，先执行 **`vb mod <id> help --json`** 核对实时子命令与参数。
2. 如果用户在本会话里新装、启停或移除了子工作台，以 **`vb mod list --json`** 的实时返回为准。
3. 新建并挂载子工作台的标准流程：`vb mod spec --json` → `vb mod init` → `vb mod validate` → `vb mod link`。

---

## 五、帮用户代装或首次配置时的两项必问

如果用户让你代装 VetroBox 或检查本地配置，未经同意**不要**直接改动用户的全局规则文件，也**不要**静默下载第三方角色扩展包。装完后向用户明确确认两件事：
1. **（强烈推荐）是否将 VetroBox 协作规则无损写入全局 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md`**：Skill 未触发时模型只能看到简短描述，写进全局规则后 AI 才会在长任务结束或需要拍板时稳定发 `vb notify`。写入前先读全文、只增补或替换 VetroBox 段落、写完回读确认。
2. **（可选）是否下载社区桌宠与 2K 动态壁纸扩展包**：VetroBox 主程序为 MIT 协议、自带几何「光学棱镜」；社区 4 套角色包托管在 `whiteboxlab/vetrobox-packs`（也可在桌面端「设置 → 外观与形象」下载），遵循 **CC BY-NC-SA 4.0，仅限个人非商用自用，严禁商用或二次售卖**。

---

## 六、全权限命令速查

```bash
# 1. 查看、搜索与注册表校验
vb today --json --compact
vb week --json --compact
vb untimed --effort long --json --compact
vb daily --json
vb daily --unsettled --json
vb overdue --json
vb list --bucket todo --search "OAuth" --json --compact
vb show <id前缀或完整id> --json
vb agents --json
vb agents --resolve "cursor" --json

# 2. 在三个板块创建任务
vb --agent claude-code add "审核并部署 OAuth2 沙箱" --due "tomorrow 20:00" --priority high --step "创建应用" --step "配置回调地址" --link "Docs|https://oauth.net/2/" --json
vb --agent codex add "后端评审会" --start "tomorrow 10:00" --due "tomorrow 11:00" --json
vb --agent antigravity add "办理出入境证件与取件跟进" --kind untimed --effort long --step "线上预约" --step "现场采集" --cost "¥120 工本费" --json
vb --agent zcode add "看那篇 SQLite WAL 源码剖析" --kind untimed --effort short --json
vb --agent dsh add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json

# 3. 修改任务、管理步骤、完成、跳过、顺延、重开、删除与撤回
vb edit <id> --title "新标题" --due "+48h" --priority high --json
vb edit <id> --kind untimed --effort long --clear-due --json
vb edit <id> --daily-start "21:30" --weekdays "weekdays" --json
vb step add <id> "补齐回归用例" --json
vb step done <id> 1 --json
vb step undone <id> 1 --json
vb step rm <id> 2 --json
vb done <id> --note "已完成，凭据已保存" --json
vb skip <id> --reason "临时改期" --json
vb defer <id> --due "tomorrow 18:00" --json
vb reopen <id> --json
vb rm <id> --json
vb undo --json

# 4. 灵感捕获、编辑与转任务
vb --agent claude-code idea add "周末给桌宠补一组深夜彩蛋台词" --tag ux --json
vb idea list --json
vb idea edit <id> --content "更新后的想法" --pin true --json
vb idea promote <id> --due "+24h" --json
vb idea promote <id> --kind untimed --effort long --json
vb idea rm <id> --json

# 5. 并行专注计时（支持多任务并行与跨重启暂停状态）
vb focus start <id> --json
vb focus pause <session_or_item_id> --json
vb focus resume <session_or_item_id> --json
vb focus stop <session_or_item_id> --completed --note "这段已收尾" --json
vb focus list --json

# 6. 非阻塞提醒、桌宠随手说话、提醒引擎与语句库
vb --agent claude-code notify "全量测试已跑完，请回终端确认是否推送远端" --title "需要你确认" --level warn --json
vb pet say "这段重构全绿啦，喝口水歇一分钟" --mood idle --json
vb pet random --category idle_chatter --json
vb reminder list --json
vb reminder set before_due --enabled true --json
vb reminder test before_due --json
vb phrase list --persona dafeiyu --category idle_chatter --json
vb phrase add --category idle_chatter --persona dafeiyu "今天节奏挺稳的，继续保持" --json
vb phrase edit <phrase_id> "修改后的台词" --json
vb phrase rm <phrase_id> --json
vb phrase reset --persona dafeiyu --category idle_chatter --json

# 7. 工作台配置、统计、复盘、审计与子工作台
vb config get --json
vb config set --rollover-hour 4 --theme obsidian --json
vb stats --range 7 --json
vb review --range 7 --json
vb audit --limit 20 --json
vb mod list --json
vb mod <id> help --json
vb mod <id> <cmd> --json
```
<!-- vetrobox:core:end -->

<!-- vetrobox:modules:start hash=00000000 -->
## Linked Sub-Workbenches (Auto-Synced — Do Not Edit Inside Markers)
No sub-workbenches linked yet. Run `vb mod spec` to build or link one.
<!-- vetrobox:modules:end -->
