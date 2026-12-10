/**
 * VetroBox 工作台所有「复制给 AI / 复制命令 / 复制摘要」文案的唯一数据源。
 *
 * 约定：
 * - 所有面向 AI 的提示词都写成完整、细致的中文白话指令，不省字，不写模糊口号。
 * - 每个复制按钮同时配好 COPY_BUTTON_META（按钮标题、复制内容说明、复制成功提示），
 *   界面层直接引用，确保每处复制按钮都让用户一眼看清点下去会复制什么。
 */

import type { AnalyticsReport, Item } from "./types";

export interface CopyButtonMeta {
  /** 按钮上显示的短文字 */
  label: string;
  /** 按钮旁或悬浮提示里的一句话说明：点下去具体复制了什么 */
  description: string;
  /** 复制成功后弹出的 toast 文案 */
  toast: string;
}

export const COPY_BUTTON_META = {
  installAgentsRule: {
    label: "复制给 AI 帮我写进 AGENTS.md",
    description:
      "复制一段带操作步骤的指令，发给你的 AI 后它会自动找到全局规则文件并无损合并，写完再回读确认",
    toast: "已复制「让 AI 写入全局规则」指令，直接发给你的 AI 即可",
  },
  manualAgentsRule: {
    label: "手动复制规则正文",
    description:
      "只复制 VetroBox 协作规则正文，适合自己打开全局 AGENTS.md / CLAUDE.md / GEMINI.md 粘贴",
    toast: "已复制 VetroBox 全局协作规则正文",
  },
  subWorkbenchBootstrap: {
    label: "复制生成提示词",
    description:
      "复制子工作台开发指令，发给 AI 后它会先读 vb mod spec，再帮你生成 module.json 并完成校验与挂载",
    toast: "已复制子工作台生成提示词",
  },
  subWorkbenchCliPush: {
    label: "复制推送命令",
    description:
      "复制一行 vb signal push 示例，可直接放进本地脚本、CI 或定时任务，把状态和提醒推到桌宠",
    toast: "已复制命令行推送示例",
  },
  moduleStartHint: {
    label: "复制启动命令",
    description: "复制这个子工作台的本地启动命令，贴到终端运行后再点「重试连接」",
    toast: "已复制子工作台启动命令",
  },
  taskHandoff: {
    label: "复制给 AI 继续跟进",
    description:
      "复制这条任务的 ID、板块、截止时间、步骤进度、相关链接和你的最新备注，贴给任意 AI 会话接着处理",
    toast: "已复制任务跟进上下文，直接粘贴给 AI 即可",
  },
  taskSnippet: {
    label: "复制片段",
    description: "复制这条任务附带的命令、回填模板或表单内容",
    toast: "已复制任务片段",
  },
  analyticsSummary: {
    label: "复制统计摘要",
    description:
      "复制当前周期的任务与计时数据 JSON，附带复盘提问指令，直接发给 AI 做复盘和下周排期调整",
    toast: "已复制统计摘要与复盘提示词",
  },
  aiAutoInstall: {
    label: "复制 AI 代装指令",
    description:
      "复制自动安装指令，发给 AI 助手就能按 docs/ai-install.md 完成桌面端、vb CLI 和 Skill 配置",
    toast: "已复制 AI 代装指令",
  },
  createCustomPack: {
    label: "复制给 AI 帮我做角色",
    description:
      "复制角色包制作提示词，发给任意已接入 VetroBox Skill 的 AI 即可自动读取制作教程、生成素材与全套台词并热加载进工作台",
    toast: "已复制「让 AI 制作专属角色」提示词，直接发给你的 AI 即可",
  },
} as const satisfies Record<string, CopyButtonMeta>;

/**
 * 规范 `--agent` 枚举表文本（与 VetroBox 内置 Agent 注册表保持一致）。
 * 提醒 AI：填的是当前运行的客户端/工具（harness）规范 slug，绝不是模型名。
 */
export const AGENT_SLUG_TABLE_MD = [
  "- 优先以本机 `vb agents --json` 返回的规范 `slug` 为准；只能填你当前所在的客户端/工具（harness 或 ADE）名，**绝不要填模型名**（不要传 `claude-3.7`、`gpt-5`、`gemini-2.5-pro`、`deepseek-r1`、`qwen-max` 这类模型名）。",
  "- 海外主流编码 Agent（24 个）：",
  "  - 共享 `~/.agents/skills/`（19 个）：`antigravity`（Antigravity / `agy` CLI）、`codex`（Codex 桌面/CLI/IDE）、`grok-build`（Grok Build，原 Cursor）、`devin`（Devin 桌面/CLI，原 Windsurf）、`github-copilot`（GitHub Copilot）、`gemini-cli`（Gemini CLI 企业版）、`opencode`（OpenCode）、`openclaw`（OpenClaw）、`pi`（Pi）、`zed`（Zed）、`cline`（Cline）、`kilo-code`（Kilo Code）、`goose`（Goose）、`crush`（Crush）、`droid`（Factory Droid）、`amp`（Amp）、`warp`（Warp）、`augment`（Augment Code）、`junie`（JetBrains Junie）",
  "  - 独立目录（5 个）：`claude-code`（Claude Code）、`kiro`（Kiro）、`hermes`（Hermes Agent）、`openhands`（OpenHands）、`continue`（Continue）",
  "- 国内主流编码与桌面 Agent（14 个）：",
  "  - 共享 `~/.agents/skills/`（9 个）：`dsh`（DeepSeek Harness）、`kimi-code`（Kimi Code）、`minimax-code`（MiniMax Code / `mcode`）、`zcode`（ZCode）、`doubao`（豆包任务模式/CLI）、`qwen-code`（Qwen Code）、`qoder`（Qoder）、`qoder-cn`（Qoder CN，原通义灵码）、`comate`（文心快码 Comate）",
  "  - 独立目录（5 个）：`trae`（TRAE）、`trae-cn`（TRAE CN）、`codebuddy`（CodeBuddy / 腾讯云代码助手）、`workbuddy`（WorkBuddy）、`codearts-agent`（华为云码道 CodeArts）",
  "- 多 Agent 编排底座 ADE（6 个，复用底层 Agent 的 Skill，发任务时可独立填自己以显示对应图标）：",
  "  - `orca`（Orca）、`t3-code`（T3 Code）、`mira`（Mira）、`conductor`（Conductor）、`paradev`（Paradev，原 Superset）、`vibe-kanban`（Vibe Kanban）",
  "- 如果你当前运行的工具不在注册表内，传该工具简短的小写英文短名即可，依然不要填模型名。",
].join("\n");

/**
 * (b) AGENTS.md / CLAUDE.md / GEMINI.md 全局协作规则正文。
 * 写得足够具体可执行，不省字，不写空泛套话。
 */
export const AGENTS_RULE_SNIPPET = `## VetroBox 协作规则

我本机装着桌面日程与任务工作台 VetroBox，你拥有命令行 \`vetrobox\`（短别名 \`vb\`）的完整读写权限。数据全部存在本地 SQLite，每次写入都会记入审计日志，改错了随时可以 \`vb undo\` 撤回。平时帮我记事项、查进度、改排期、拆步骤、管提醒，直接调 \`vb\` 命令处理，不要让我切回界面手动填。

### 1. 三个板块怎么选（加上灵感）
把事情写进 VetroBox 前，先按下面标准归类，别乱放：
- **待办（\`todo\`）**：只要有明确截止时间（\`--due\`），一律放待办。开始时间（\`--start\`）默认就是现在，现在就能动手的事不用额外填 \`--start\`；只有会议、面试、预约、定时提交，或者必须等某个时间点才能开始的事，才传未来的 \`--start\`。
- **每日任务（\`--daily\`）**：每天或按固定星期重复的习惯或例行动作（比如英语听力、健身、定时巡检），按工作台配置的跨日切点（默认凌晨 03:00）自动刷新，昨天漏打的不会静默消失。有固定时间段的补 \`--start HH:MM\`（会排在前面），全天随时可做的不填 \`--start\`，工作日可加 \`--weekdays weekdays\`。
- **不限时任务（\`--kind untimed\`）**：没有硬截止时间的事，必须明确选 \`--effort short\` 或 \`--effort long\`：
  - \`--effort short\`（短期不限时）：一次坐下来就能做完的小事（几分钟到半小时，比如买日用品、看一篇文章、回一封邮件、清理几个旧文件），不需要跨天跟进。
  - \`--effort long\`（长期不限时）：要跨好几天推进、拆成多个里程碑，或者中途要等外部审核/物流/对方回复的事（比如办证件、等平台过审、跨周代码重构）。这类任务尽量用多个 \`--step\` 拆出推进步骤。
- **灵感（\`vb idea\`）**：还算不上正式任务的想法、点子、待验证念头，先记进灵感里，等确定要做了再用 \`vb idea promote\` 转成待办或不限时任务。

### 2. 写入前先查重，读状态别靠猜
- 新建或修改任务前，先跑 \`vb today --json --compact\`（或 \`vb list --search "<关键词>" --json --compact\`）扫一遍当前列表，确认没有重复项再写；已有同类任务就直接 \`vb edit\` / \`vb step add\` 更新，不要建两条一样的。
- 列表查询一律带 \`--json --compact\`，减少无效输出。
- 想知道我有没有办完某件事、或者办完后留了什么单号和结论，直接跑 \`vb show <id> --json\` 读取 \`completion_note\` 字段，不要靠猜，也不要让我把已经填进工作台的结果再复述一遍。

### 3. 复杂任务顺手拆清楚
- 超过两步的事情，或者需要我切浏览器/去线下办理的事情，建单时用多个 \`--step\` 拆出清晰清单，顺手把能帮我省事的上下文一起带上：\`--detail\` 写背景说明，\`--link "标题|https://..."\` 附直达链接，\`--path\` 附本地路径，\`--snippet "标签|内容"\` 附可直接复制的命令或表单文本，\`--cost\` 记费用，\`--material\` 记所需材料。

### 4. 需要我拍板或长任务结束时，必须发非阻塞提醒
- 下面两种情况，**立刻**调用 \`vb notify\` 让桌宠弹气泡叫我回来：
  1. 你跑完了一个耗时超过 1 分钟的后台任务（构建、全量测试、打包、批量处理、长调研等），结果好了需要我看；
  2. 你中途卡在需要我拍板、二选一、输入验证码/授权，或者需要我确认是否推送、发布、删除的节点。
- 调用方式：
  \`\`\`bash
  vb --agent <规范slug> notify "<说清出了什么结果、需要我做什么>" --title "<简短标题>" --level warn --json
  \`\`\`
- 普通完成用 \`--level info\`，需要决策确认用 \`--level warn\`，出错卡死用 \`--level critical\`。
- \`vb notify\` 是纯非阻塞通知，不写任务库，执行完瞬间返回，**发完就继续往下干或者直接结束本轮，不要阻塞干等**。

### 5. \`--agent\` 只能填注册表规范 slug，不要填模型名
- 所有写入、提醒和信号命令都带上 \`--agent <slug>\`（若环境变量 \`VETROBOX_AGENT\` 已配好可省）。
${AGENT_SLUG_TABLE_MD}

### 6. 全权限命令速查
\`\`\`bash
# 查看与检索（优先带 --json --compact）
vb today --json --compact
vb week --json --compact
vb untimed --effort long --json --compact
vb daily --json
vb overdue --json
vb list --bucket todo --search "关键词" --json --compact
vb show <id前缀或完整id> --json
vb agents --json
vb agents --resolve "<原始名称>" --json

# 新建三板块任务
vb --agent <slug> add "任务标题" --due "tomorrow 20:00" --priority high --step "第一步" --link "文档|https://example.com" --json
vb --agent <slug> add "产品评审会" --start "tomorrow 10:00" --due "tomorrow 11:00" --json
vb --agent <slug> add "每日英语听力 30 分钟" --daily --start "08:00" --minutes 30 --json
vb --agent <slug> add "整理报销发票" --kind untimed --effort short --json
vb --agent <slug> add "办理海外开户与审核跟进" --kind untimed --effort long --step "提交材料" --step "等审核邮件" --json

# 编辑、步骤、完成、顺延与撤回
vb edit <id> --title "新标题" --due "+48h" --priority high --json
vb edit <id> --kind untimed --effort long --clear-due --json
vb step add <id> "补齐验收用例" --json
vb step done <id> 1 --json
vb step undone <id> 1 --json
vb step rm <id> 2 --json
vb done <id> --note "已办完，结果已存档" --json
vb skip <id> --reason "临时改期" --json
vb defer <id> --due "tomorrow 18:00" --json
vb reopen <id> --json
vb rm <id> --json
vb undo --json

# 灵感记录与转任务
vb --agent <slug> idea add "周末给桌宠补一组夜间台词" --tag ux --json
vb idea list --json
vb idea edit <id> --content "更新后的想法" --pin true --json
vb idea promote <id> --due "+24h" --json
vb idea rm <id> --json

# 并行专注计时（支持多任务同时计时与跨重启暂停）
vb focus start <id> --json
vb focus pause <session_or_item_id> --json
vb focus resume <session_or_item_id> --json
vb focus stop <session_or_item_id> --completed --note "已收尾" --json
vb focus list --json

# 桌宠非阻塞提醒、随手说话与提醒引擎 / 语句库管理
vb --agent <slug> notify "全量构建和测试都绿了，回来确认要不要打 tag" --title "等你拍板" --level warn --json
vb pet say "这段代码跑通啦，记得起身活动一下" --mood idle --json
vb pet random --category idle_chatter --json
vb reminder list --json
vb reminder set before_due --enabled true --json
vb reminder test before_due --json
vb phrase list --persona <pack_id> --json
vb phrase add --category idle_chatter --persona <pack_id> --mood idle "今天进度挺顺的，喝口水歇一分钟" --json
vb phrase edit <phrase_id> "修改后的台词" --mood remind --json
vb phrase rm <phrase_id> --json
vb phrase reset --persona <pack_id> --category idle_chatter --json
vb pack list --json
vb pack validate ./my-pack --strict --json
vb pack install ./my-pack --activate --json

# 设置、统计、复盘、审计与子工作台
vb config get --json
vb config set --rollover-hour 4 --theme obsidian --json
vb stats --range 7 --json
vb review --range 7 --json
vb audit --limit 20 --json
vb mod list --json
vb mod <id> help --json
\`\`\`
`;

/**
 * (a) 「复制给 AI 让它写进 AGENTS.md」完整指令。
 * 让对方 AI 自动判断本机全局规则文件位置、无损合并、写完回读确认。
 */
export const INSTALL_AGENTS_RULE_PROMPT = `请帮我把下面这套「VetroBox 协作规则」写进你当前使用的全局规则文件里，以后每次新开会话都能直接生效。请严格按下面 4 步执行，不要跳过回读检查：

1. **先自己判断全局规则文件路径**：
   - 先检查你当前运行的 AI 工具实际读取哪份全局规则文件（不要瞎猜，优先检查本机已经存在的路径）：
     - Antigravity / Gemini CLI：\`~/.gemini/GEMINI.md\` 或 \`~/.gemini/AGENTS.md\`（如果你的全局记忆有独立源文件和自动生成的只读 \`AGENTS.md\` 快照，请改源文件，不要直接改只读快照）
     - Claude Code：\`~/.claude/CLAUDE.md\`
     - Codex：\`~/.codex/AGENTS.md\`
     - OpenCode：\`~/.config/opencode/AGENTS.md\`
     - DeepSeek Harness（\`dsh\`）：\`~/.dsh/AGENTS.md\` 或 \`~/.agents/AGENTS.md\`
     - Amp：\`~/.config/amp/AGENTS.md\`
     - Zed：Windows \`%APPDATA%\\Zed\\AGENTS.md\`，macOS/Linux \`~/.config/zed/AGENTS.md\`
     - Junie：\`~/.junie/AGENTS.md\`
     - 其他支持全局规则的工具：检查 \`~/.agents/AGENTS.md\`、\`~/AGENTS.md\` 或你当前宿主工具官方文档指定的全局规则路径。
   - 如果你当前运行的工具只支持项目级规则文件、没有全局规则文件，先停下来告诉我，让我确认写到哪个文件。

2. **无损合并，绝不能覆盖我原来的规则**：
   - 动笔前先完整读取目标文件。
   - 如果文件里已经有 \`## VetroBox 协作规则\` 这一节，只替换这一节的内容，文件里其余所有段落一字不动。
   - 如果文件里还没有这一节，把下面整段规则追加到文件末尾（前面留一行空行）；如果文件本身还不存在，新建后写入。

3. **写完必须回读核对**：
   - 写入后重新读取整个文件（或核对 diff），确认我原来的规则一条没丢、VetroBox 规则完整无截断、格式没有错乱。

4. **汇报结果**：
   - 告诉我你具体修改了哪个绝对路径，是新增还是更新了原有段落，并顺手跑一次 \`vb --version\` 确认命令行可用。

下面是需要写入的完整规则正文（请原样写入，不要擅自删减命令和约束）：

\`\`\`markdown
${AGENTS_RULE_SNIPPET.trim()}
\`\`\`
`;

/**
 * 扩展页「接入子工作台」弹窗：让 AI 直接生成并挂载一个子工作台。
 */
export const SUB_WORKBENCH_BOOTSTRAP_PROMPT = `请先运行 \`vb mod spec --json\` 读取 VetroBox 子工作台接入规范，然后帮我建一个本地子工作台并挂载到 VetroBox：
1. 先问清楚我想接入什么工具或数据，再从三种形态里选最合适的一种：\`headless\`（纯命令行推送状态卡片和桌宠信号）、\`local_app\`（嵌入一个已在本地端口跑起来的 Web 界面）、\`bundle\`（纯静态透明液态玻璃小面板，直接通过 \`vetromod://\` 沙箱加载）。
2. 用 \`vb mod init\` 生成标准骨架，补全 \`module.json\` 和对应脚本或界面。
3. 跑 \`vb mod validate <路径>\` 确认零报错后，用 \`vb mod link <路径>\` 挂载，最后发一条测试状态卡或测试信号让我直接在 VetroBox 首页看到效果。`;

/**
 * 扩展页「接入子工作台」弹窗：通用 CLI 推送示例。
 */
export const SUB_WORKBENCH_CLI_EXAMPLE = `vb signal push --module my-app --kind decision --severity warn --route-hint pet --title "构建完成，请确认发布" --action "查看详情|open_module"`;

/**
 * 子工作台舞台：无头模块的命令行推送示例。
 */
export function buildModuleSignalExample(moduleId: string): string {
  const safeId = moduleId.trim() || "my-app";
  return `vb signal push --module ${safeId} --kind decision --severity warn --route-hint pet --title "新事项待确认" --action "查看详情|open_module"`;
}

/**
 * 子工作台舞台：本地服务的启动命令。
 */
export function buildModuleStartHint(moduleId: string, startHint?: string | null): string {
  const custom = startHint?.trim();
  if (custom) return custom;
  const safeId = moduleId.trim() || "my-app";
  return `vb mod ${safeId} help --json`;
}

/**
 * README / docs/ai-install.md 同步使用的 AI 自动代装指令。
 */
export const AI_AUTO_INSTALL_PROMPT =
  "请阅读 GitHub 仓库 whiteboxlab/vetrobox 里的 docs/ai-install.md，帮我自动安装 VetroBox 桌面端、`vb` CLI 和当前 AI 工具的 SKILL.md；装完后明确询问我两件事：1）是否把 VetroBox 协作规则无损写入我的全局 AGENTS.md / CLAUDE.md / GEMINI.md（强烈推荐）；2）是否按需下载社区桌宠与 2K 动态壁纸扩展包（CC BY-NC-SA 4.0，仅限个人自用禁止商用）。";

function formatTimestampCompact(ms?: number | null): string | null {
  if (!ms) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function describeBucket(item: Item): string {
  if (item.is_daily) return "每日任务";
  if (item.time_kind === "todo") return "待办";
  return item.effort === "long" ? "不限时任务（长期）" : "不限时任务（短期）";
}

/**
 * 任务详情抽屉：「复制给 AI 继续跟进」的完整上下文。
 */
export function buildTaskHandoffPrompt(item: Item, latestNote?: string): string {
  const shortId = item.id.slice(0, 8);
  const lines: string[] = [
    "请结合我在 VetroBox 里的这条任务继续跟进处理：",
    `- 任务：#${shortId}「${item.title}」`,
    `- 板块与状态：${describeBucket(item)} / ${item.status}（优先级：${item.priority}）`,
  ];

  const startStr = formatTimestampCompact(item.start_at);
  const dueStr = formatTimestampCompact(item.due_at);
  if (startStr || dueStr) {
    lines.push(
      `- 时间：${startStr ? `开始 ${startStr}` : "随时开始"}${dueStr ? `，截止 ${dueStr}` : ""}`,
    );
  }

  if (item.source?.agent && item.source.agent !== "manual") {
    const sid = item.source.session_id ? `（原会话 ${item.source.session_id}）` : "";
    lines.push(`- 原创建来源：${item.source.agent}${sid}`);
  }

  const noteText = (latestNote ?? item.completion_note ?? "").trim();
  if (noteText) {
    lines.push(`- 我的最新进度 / 备注：${noteText}`);
  }

  const pb = item.playbook;
  if (pb) {
    const summary = pb.summary_md?.trim();
    if (summary) {
      lines.push(`- 背景说明：${summary}`);
    }
    if (pb.steps.length > 0) {
      const doneCount = pb.steps.filter((s) => s.done).length;
      lines.push(`- 步骤清单（已完成 ${doneCount}/${pb.steps.length}）：`);
      for (const st of pb.steps) {
        lines.push(`  - [${st.done ? "x" : " "}] ${st.text}`);
      }
    }
    if (pb.links.length > 0) {
      lines.push(
        `- 相关链接：${pb.links.map((l) => `${l.label} (${l.url})`).join("；")}`,
      );
    }
    if (pb.local_paths.length > 0) {
      lines.push(`- 本地路径：${pb.local_paths.join("；")}`);
    }
    if (pb.cost_note?.trim()) {
      lines.push(`- 费用备注：${pb.cost_note.trim()}`);
    }
  }

  lines.push("");
  lines.push(
    `提示：如需读取完整字段，可直接执行 \`vb show ${shortId} --json\`；推进完成后请顺手用 \`vb step done\` / \`vb done\` / \`vb edit\` 同步更新这条任务。`,
  );

  return lines.join("\n");
}

/**
 * 统计页：「复制统计摘要」（数据 JSON + 清晰的复盘指令）。
 */
export function buildAnalyticsSummaryPrompt(
  analytics: AnalyticsReport,
  rangeDays: number,
): string {
  const summary = {
    range_days: rangeDays,
    logical_today: analytics.logical_today,
    completed_items: analytics.completed_items,
    total_items: analytics.total_items,
    overdue_items: analytics.overdue_items,
    ongoing_items: analytics.ongoing_items,
    daily_completion_rate_pct: analytics.daily_completion_rate,
    best_active_streak: analytics.best_active_streak,
    total_focus_min: analytics.total_focus_min,
    avg_planned_min: analytics.avg_planned_min,
    avg_actual_min: analytics.avg_actual_min,
    avg_procrastination_min: analytics.avg_procrastination_min,
    by_agent: analytics.by_agent,
    by_weekday: analytics.by_weekday,
    by_hour: analytics.by_hour,
    skip_reasons: analytics.skip_reasons,
  };

  return [
    `这是我过去 ${rangeDays} 天在 VetroBox 里的真实任务与计时统计。请帮我做一次简短直接的复盘，别写客套话和鸡汤，重点看 4 件事：`,
    "1. 哪些任务经常拖延、逾期或被跳过，背后的共性原因是什么？",
    "2. 预估耗时和实际耗时偏差大不大，下周估算时间该怎么校准？",
    "3. 从 24 小时和星期分布看，我的高产出时段和低谷时段分别在哪？",
    "4. 给出 3 条下周立刻能照做的排期或习惯调整建议（如果我同意，你可以直接用 `vb` 帮我改）。",
    "",
    "```json",
    JSON.stringify(summary, null, 2),
    "```",
  ].join("\n");
}

/**
 * 外观与桌宠页：「复制给 AI 帮我做角色」提示词（全 AI 化角色包制作工作流）。
 */
export function buildCreateCustomPackPrompt(packsDir: string): string {
  const safeDir = packsDir?.trim() || "本机 VetroBox 角色包目录（用 vb pack path --json 查询）";
  return [
    "请帮我为 VetroBox 制作一个全新的专属桌宠角色包（VetroPack v2），包括形象素材、自定义动作状态和全套人设台词，并校验安装到本机 VetroBox 里直接生效。",
    "",
    "请严格按下面步骤推进：",
    "1. 先读取你已安装的 `vetrobox` Skill 目录下的 `references/pack-authoring.md` 和 `references/pack-schema.json`，完整掌握 VetroPack v2 规范（开放 `states` 字典、自定义状态与 `fallback` 降级链、`event_moods` 映射、19 类 `phrases.json` 变量契约）。",
    "2. 执行 `vb pack list --json` 看看我本机现在装了哪些角色包；如果已经装了官方示例包，用 `vb pack show <pack_id> --json` 读它的 `pack.json` 和 `phrases.json` 打个样；如果还没装，问问我要不要先从社区仓库 `whiteboxlab/vetrobox-packs` 下一个示例包参考（不要未经同意静默下载）。",
    "3. 先简短问我几个问题定调：角色叫什么名字、是什么性格、我手头有没有现成图片（或者要不要你直接生图）、只要极速 1 张图起步还是做多套动作（比如除了待机/专注/提醒/傲娇/休息，要不要加「撒花庆祝」「端咖啡」这类自定义状态）、要不要配壁纸。",
    `4. 确认需求后，用 \`vb pack init <id> --name "<角色名>" --dir <临时工作目录> --json\` 生成标准骨架，补齐素材、\`pack.json\` 和去 AI 味的全套人设 \`phrases.json\`（本机角色包安装目录：\`${safeDir}\`）。`,
    "5. 反复运行 `vb pack validate <工作目录> --strict --json`，把所有错误和警告修到 `ok: true`。",
    "6. 运行 `vb pack install <工作目录> --activate --json` 原子安装并立即热重载生效，再跑一条 `vb pet say \"新角色报到！\" --mood idle --json` 让我当场验收效果。",
  ].join("\n");
}
