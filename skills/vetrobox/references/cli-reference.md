# VetroBox 全权限 CLI 命令参考（`vetrobox` / `vb`）

所有命令均支持全局参数：`--json`（机器可读 JSON 输出）、`--compact`（精简列表省 token）、`--agent <slug>`、`--session <id>`、`--data-dir <path>`。

## 1. 查看、搜索与 Agent 注册表

```bash
vb today --json --compact
vb week --json --compact
vb week --from 2026-12-14 --json --compact
vb untimed --effort long --json --compact
vb untimed --effort short --json --compact
vb daily --json
vb daily --unsettled --json
vb overdue --json
vb list --bucket todo --search "OAuth" --json --compact
vb show <id前缀、后缀或完整id> --json
vb agents --json
vb agents --resolve "cursor" --json
```

## 2. 在三个板块创建任务

```bash
# 待办（有截止时间，开始时间默认现在）
vb --agent claude-code add "审核并部署 OAuth2 沙箱" \
  --due "tomorrow 20:00" --priority high \
  --step "创建应用" --step "配置回调地址" \
  --link "Docs|https://oauth.net/2/" \
  --detail "核对回调白名单与密钥轮换" --json

# 未来开始的待办（会议、面试、预约）
vb --agent codex add "后端评审会" --start "tomorrow 10:00" --due "tomorrow 11:00" --json

# 长期不限时任务（跨天多步骤）
vb --agent antigravity add "办理出入境证件与取件跟进" \
  --kind untimed --effort long \
  --step "线上预约" --step "现场采集" --cost "¥120 工本费" --json

# 短期不限时任务（随手小事）
vb --agent zcode add "看那篇 SQLite WAL 源码剖析" --kind untimed --effort short --json

# 每日任务（可指定固定时间或留空随时打卡）
vb --agent dsh add "英语听力 30 分钟" --daily --start "08:00" --minutes 30 --weekdays everyday --json
vb --agent dsh add "背 20 个单词" --daily --json
```

## 3. 修改任务、步骤、完成、跳过、顺延与撤回

```bash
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
```

## 4. 灵感捕获、编辑与转任务

```bash
vb --agent claude-code idea add "给角色补一个喝咖啡动作" --tag pack --json
vb idea list --json
vb idea edit <id> --content "更新后的想法" --pin true --json
vb idea promote <id> --due "+24h" --json
vb idea promote <id> --kind untimed --effort long --json
vb idea rm <id> --json
```

## 5. 并行专注计时

```bash
vb focus start <id> --json
vb focus pause <session_or_item_id> --json
vb focus resume <session_or_item_id> --json
vb focus stop <session_or_item_id> --completed --note "这段已收尾" --json
vb focus list --json
```

## 6. 非阻塞提醒、桌宠对话、提醒引擎与三层台词库

`--mood` 支持 5 个核心状态（`idle`/`focus`/`remind`/`pout`/`sleep`）及角色包定义的**任意自定义状态**（如 `celebrate`、`coffee`、`sigh`），若当前角色未提供该状态素材，桌面端会自动沿 `fallback` 回退到 `idle`。

```bash
vb --agent claude-code notify "全量测试已跑完，请回终端确认是否推送远端" --title "需要你确认" --level warn --json
vb pet say "这段重构全绿啦，喝口水歇一分钟" --mood celebrate --json
vb pet random --category idle_chatter --json

vb reminder list --json
vb reminder set before_due --enabled true --json
vb reminder test before_due --json

# 语句库（系统兜底 → 角色包 phrases.json → 用户本地改写）
vb phrase list --persona <pack_id> --category idle_chatter --json
vb phrase add --persona <pack_id> --category idle_chatter --mood coffee "去倒杯美式再写下一段代码" --json
vb phrase edit <phrase_id> "修改后的台词" --mood remind --json
vb phrase rm <phrase_id> --json
vb phrase reset --persona <pack_id> --category idle_chatter --json
```

## 7. 角色包全生命周期（VetroPack v2）

```bash
# 查看本机角色包安装目录
vb pack path --json

# 列出已安装角色包（含状态清单、自定义状态数、台词条数与当前启用态）
vb pack list --json

# 查看某个已安装角色包的完整元数据、状态映射与台词覆盖率（适合看官方示例包打样）
vb pack show <pack_id> --json

# 生成标准 VetroPack v2 骨架（含 pack.json 与全 19 类可编辑 phrases.json）
vb pack init my-cat --name "橘总" --subtitle "毒舌护短的橘猫架构师" --accent "#F59E0B" --dir ./my-cat --json

# 严格校验目录或 .zip（检查安全路径、素材存在、fallback 环路、台词占位符与状态引用）
vb pack validate ./my-cat --strict --json
vb pack validate ./my-cat-v2.0.0.zip --strict --json

# 原子安装目录或 .zip，并通过 IPC 通知正在运行的 VetroBox 立即热重载（加 --activate 顺手切换生效）
vb pack install ./my-cat --activate --json

# 切换当前启用的角色包
vb pack use my-cat --json

# 导出任意已安装角色包为可分享的干净 .zip（自动打包 pack.json、phrases.json 与全部引用素材）
vb pack export my-cat --out ./my-cat-v2.0.0.zip --json

# 卸载指定本地角色包（不能卸载内置 default-prism）
vb pack rm my-cat --json
```

## 8. 工作台配置、统计、复盘、审计与子工作台

```bash
vb config get --json
vb config set --rollover-hour 4 --theme obsidian --json
vb stats --range 7 --json
vb review --range 7 --json
vb audit --limit 20 --json
vb mod list --json
vb mod spec --json
vb mod <id> help --json
vb mod <id> <cmd> --json
```
