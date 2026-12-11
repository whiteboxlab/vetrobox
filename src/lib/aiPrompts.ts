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
 * (b) AGENTS.md / CLAUDE.md / GEMINI.md 全局协作规则正文。
 * 故意保持极简高信噪比：只保留每轮会话都必须常驻的基础行为约定，
 * 完整命令、参数、角色包制作与子工作台细节全部按需查阅 `vetrobox` Skill。
 */
export const AGENTS_RULE_SNIPPET = `## VetroBox 协作规则

本机装着桌面日程与任务工作台 VetroBox，命令行 \`vetrobox\`（短别名 \`vb\`）。此处只保留每轮必须常驻的**主动触发时机**，不常用命令与完整参数一律翻 \`vetrobox\` Skill：

1. **给我派了需要我本人去办的活 → 主动写进任务库，别只在聊天里口头交代**：
   - **什么时候必须执行**：凡是要我离开聊天框去做的现实动作（注册、实名认证、开沙箱/申请 Key、付款、办证件、装软件、手工验收、回填配置/单号等），先 \`vb today --json --compact\` 查重，无重复则立刻 \`vb add\` 建单，并附关键 \`--step\` / \`--link\` / \`--snippet\`。
   - **怎么归类**：无硬截止且一次能做完的小事 → **不限时 · 短期**（\`vb add\` 不传 \`--due\` 默认即落此，也可显式 \`--kind untimed --effort short\`）；跨多天或等外部审核 → \`--effort long\`；有硬死线 → 传 \`--due\` 进待办；重复例行 → \`--daily\`；随手点子 → \`vb idea add\`。
   - 示例：\`vb --agent <工具slug> add "开通沙箱并回填密钥" --kind untimed --effort short --step "注册账号" --step "创建沙箱" --json\`
2. **长任务跑完或卡在等你拍板 → 立刻发 \`vb notify\` 叫人（不写任务库）**：
   - **什么时候必须执行**：① 耗时 >1 分钟的构建/测试/打包/调研跑完需要我看；② 卡在二选一、验证码或确认 push/发版/删除。
   - 命令：\`vb --agent <工具slug> notify "<结果与需要我做什么>" --title "<短标题>" --level warn --json\`（普通完成 \`info\`，待确认 \`warn\`，阻塞报错 \`critical\`；发完继续干或结束本轮，绝不干等）。
3. **跟进我办完的事 → 主动查库别靠猜**：跑 \`vb show <id> --json\` 读 \`completion_note\` 拿单号和结论。
4. **身份与进阶操作**：\`--agent\` 只填工具名（如 \`claude-code\` / \`codex\` / \`antigravity\` / \`opencode\` / \`dsh\` / \`trae\` / \`orca\`），绝不填模型名；改排期、计时、提醒、台词、做角色包（\`vb pack\`）和子工作台（\`vb mod\`）一律先翻 \`vetrobox\` Skill，不靠记忆猜参数。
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
export const SUB_WORKBENCH_CLI_EXAMPLE = `vb signal push --module my-app --kind decision --severity warn --route-hint pet --title "构建完成，请确认发布" --action "查看详情|navigate_module"`;

/**
 * 子工作台舞台：无头模块的命令行推送示例。
 */
export function buildModuleSignalExample(moduleId: string): string {
  const safeId = moduleId.trim() || "my-app";
  return `vb signal push --module ${safeId} --kind decision --severity warn --route-hint pet --title "新事项待确认" --action "查看详情|navigate_module"`;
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
