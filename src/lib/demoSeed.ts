import type {
  AnalyticsReport,
  AppSettings,
  AuditEntry,
  BootstrapPayload,
  DailyItemView,
  DailyOccurrence,
  Item,
  ModuleRecord,
  PetPack,
  PulseWidget,
  SignalRecord,
} from "./types";

export const DEFAULT_PRISM_PACK: PetPack = {
  id: "default-prism",
  name: "光学棱镜",
  subtitle: "内置默认主题",
  accent: "#9AA1AE",
  accentSecondary: "#6B7280",
  renderer: "prism",
  credit: "WhiteBox Original",
  license: "MIT",
  backgrounds: [],
  isBuiltin: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  rollover_hour: 3,
  rollover_minute: 0,
  theme: "obsidian",
  glass_intensity: "subtle",
  glass_blur: 9,
  breath_mode: "gentle",
  bg_opacity: 0.78,
  pure_mode: false,
  show_portrait: false,
  active_pack_id: "default-prism",
  active_bg_id: null,
  autostart: false,
  start_minimized_to_pet: false,
  quick_hotkey: "Alt+Space",
  pet_x: -1,
  pet_y: -1,
  pet_scale: 1.0,
  evening_checkin_hhmm: "22:00",
};

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getMondayOfCurrentWeek(): Date {
  const now = new Date();
  const day = now.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  mon.setHours(0, 0, 0, 0);
  return mon;
}

function slot(dayOffsetFromMon: number, h: number, m = 0): number {
  const d = getMondayOfCurrentWeek();
  d.setDate(d.getDate() + dayOffsetFromMon);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

export function createBrowserDemoBootstrap(): BootstrapPayload {
  const now = Date.now();
  const today = new Date();
  const todayStr = fmtDate(today);
  const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const yestStr = fmtDate(yest);
  const todayIdx = today.getDay() === 0 ? 6 : today.getDay() - 1;
  const clampDay = (offset: number) => Math.max(0, Math.min(6, todayIdx + offset));

  const items: Item[] = [
    // Cross-day ongoing [start, ∞) ribbons
    {
      id: "019af001-0001-7000-8000-000000000001",
      title: "护照办理与出入境预约跟进",
      time_kind: "ongoing",
      status: "in_progress",
      priority: "high",
      color_tag: "violet",
      tags: ["life", "travel"],
      start_at: now - 3 * 86_400_000,
      end_at: null,
      due_at: now + 10 * 86_400_000,
      planned_min: null,
      actual_start_at: now - 3 * 86_400_000,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 30,
      source: {
        agent: "gemini",
        session_id: "travel-prep-09",
        workspace: "personal-docs",
        project: "个人证件",
      },
      has_detail: true,
      playbook: {
        summary_md: "提前在政务小程序预约工作日早间号源，现场拍照并采集指纹，约 20 分钟可完成办理。",
        steps: [
          { id: "st-1", text: "准备有效期 6 个月以上身份证原件", done: true },
          { id: "st-2", text: "移民局 12367 小程序预约出入境大厅时段", done: true },
          { id: "st-3", text: "现场办理并缴费，选择 EMS 邮寄到家", done: false },
          { id: "st-4", text: "拿到受理单号后回填到下方备注给 AI", done: false },
        ],
        links: [{ label: "国家移民管理局政务平台", url: "https://s.nia.gov.cn" }],
        local_paths: [],
        copy_snippets: [{ label: "回填模板", content: "已预约 XX大厅 12-10 09:30，受理单号：" }],
        cost_note: "¥120 护照工本费 + ¥18 邮寄",
        materials: ["身份证原件", "深色有领上衣"],
      },
      version: 2,
      device_id: "local-preview",
      created_at: now - 3 * 86_400_000,
      updated_at: now - 2 * 3_600_000,
    },
    {
      id: "019af001-0002-7000-8000-000000000002",
      title: "云服务 OAuth2 沙箱密钥审核",
      time_kind: "ongoing",
      status: "pending",
      priority: "normal",
      color_tag: "amber",
      tags: ["backend", "oauth"],
      start_at: now - 1 * 86_400_000,
      end_at: null,
      due_at: null,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: {
        agent: "claude",
        session_id: "api-sprint1-44",
        workspace: "sync-service",
        project: "SyncService",
      },
      has_detail: true,
      playbook: {
        summary_md: "申请免费开发者沙箱拿到 OAuth2 Client ID/Secret，写入本地 `.env` 供联调测试使用。",
        steps: [
          { id: "q1", text: "登录开发者控制台创建 OAuth2 测试应用", done: true },
          { id: "q2", text: "填写回调 URI 并勾选只读与同步权限范围", done: false },
          { id: "q3", text: "记录密钥文件路径并回填给 AI（勿贴明文）", done: false },
        ],
        links: [{ label: "OAuth2 开发者文档", url: "https://oauth.net/2/" }],
        local_paths: [],
        copy_snippets: [{ label: "本地联调回调", content: "http://127.0.0.1:3000/api/oauth/callback" }],
        cost_note: "免费（开发者沙箱）",
        materials: ["开发者邮箱"],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 86_400_000,
      updated_at: now - 3_600_000,
    },
    // Fixed timetable blocks (no duplicate with 08:00 daily habit!)
    {
      id: "019af002-0002-7000-8000-000000000012",
      title: "核对核心数据库并发测试",
      time_kind: "fixed",
      status: "completed",
      priority: "high",
      color_tag: "sapphire",
      tags: ["rust", "vetrobox"],
      start_at: slot(todayIdx, 10, 0),
      end_at: slot(todayIdx, 12, 0),
      planned_min: 120,
      actual_start_at: slot(todayIdx, 10, 5),
      actual_end_at: slot(todayIdx, 11, 52),
      completed_at: slot(todayIdx, 11, 52),
      completion_note: "SQLite WAL 6 线程并发写 + 03:00 边界 + Undo 全绿。",
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "deepseek", session_id: "ds-core-02", project: "VetroBox" },
      has_detail: true,
      playbook: {
        summary_md: "验证 02:59:59 与 03:00:00 逻辑日切换、幂等打卡、前缀通配符注入拦截以及多线程 WAL 写入零丢失。",
        steps: [
          { id: "c1", text: "运行 cargo test -p vetrobox-core", done: true },
          { id: "c2", text: "检查 ICS 折叠与反转义中文标题", done: true },
        ],
        links: [],
        local_paths: [],
        copy_snippets: [{ label: "运行单测", content: "cargo test --workspace" }],
        materials: [],
      },
      version: 3,
      device_id: "local-preview",
      created_at: now - 8 * 3_600_000,
      updated_at: slot(todayIdx, 11, 52),
    },
    {
      id: "019af002-0003-7000-8000-000000000013",
      title: "Webhook 异步队列代码复核",
      time_kind: "fixed",
      status: "pending",
      priority: "high",
      color_tag: "amber",
      tags: ["backend", "queue"],
      start_at: slot(todayIdx, 14, 0),
      end_at: slot(todayIdx, 15, 30),
      planned_min: 90,
      is_daily: false,
      reminder_tier: "portrait_card",
      remind_before_min: 15,
      source: { agent: "claude", session_id: "api-review-18", project: "SyncService" },
      has_detail: true,
      playbook: {
        summary_md: "重点抽查 FIFO 幂等锁与 40 秒超时兜底逻辑，确认推远端前无残留 debug 日志。",
        steps: [
          { id: "w1", text: "核对 HMAC 验签失败返回 401", done: true },
          { id: "w2", text: "压测 500 并发重放幂等键", done: false },
          { id: "w3", text: "确认 git push origin main", done: false },
        ],
        links: [],
        local_paths: [],
        copy_snippets: [{ label: "查看待推送提交", content: "git log origin/main..HEAD --oneline" }],
        materials: [],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 4 * 3_600_000,
      updated_at: now - 4 * 3_600_000,
    },
    // Same-day open-ended [start, done) — signature fade-bottom glass block!
    {
      id: "019af002-0004-7000-8000-000000000014",
      title: "优化桌面端界面细节与动效",
      time_kind: "open_day",
      status: "in_progress",
      priority: "high",
      color_tag: "sapphire",
      tags: ["ui", "vetrobox"],
      start_at: slot(todayIdx, 16, 30),
      end_at: null,
      planned_min: 150,
      actual_start_at: slot(todayIdx, 16, 30),
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gemini", session_id: "vb-ui-01", project: "VetroBox" },
      has_detail: true,
      playbook: {
        summary_md: "设定开始时间，不限结束时刻；做到 2x 截图目检满意后标记完成，系统自动记录实际用时。",
        steps: [
          { id: "u1", text: "深空黑曜 + 日光通透双主题切换", done: true },
          { id: "u2", text: "连续模糊度（0–24 px）与面板通透度调节", done: true },
          { id: "u3", text: "2x 局部特写截图目检边缘高光与对比度", done: false },
        ],
        links: [],
        local_paths: [],
        copy_snippets: [],
        materials: [],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 2 * 3_600_000,
      updated_at: now - 1_800_000,
    },
    // Neighboring days so Week Timetable looks rich & realistic
    {
      id: "019af003-0001-7000-8000-000000000021",
      title: "架构设计评审 & 技术债清点",
      time_kind: "fixed",
      status: "completed",
      priority: "normal",
      color_tag: "amethyst",
      tags: ["arch"],
      start_at: slot(clampDay(-2), 10, 0),
      end_at: slot(clampDay(-2), 11, 30),
      planned_min: 90,
      actual_start_at: slot(clampDay(-2), 10, 0),
      actual_end_at: slot(clampDay(-2), 11, 20),
      completed_at: slot(clampDay(-2), 11, 20),
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gpt", project: "架构" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 3 * 86_400_000,
      updated_at: now - 2 * 86_400_000,
    },
    {
      id: "019af003-0002-7000-8000-000000000022",
      title: "力量训练 · 上肢推拉",
      time_kind: "fixed",
      status: "completed",
      priority: "normal",
      color_tag: "glacier",
      tags: ["health"],
      start_at: slot(clampDay(-1), 18, 0),
      end_at: slot(clampDay(-1), 19, 15),
      planned_min: 75,
      completed_at: slot(clampDay(-1), 19, 15),
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 20,
      source: { agent: "manual" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 2 * 86_400_000,
      updated_at: now - 86_400_000,
    },
    {
      id: "019af003-0003-7000-8000-000000000023",
      title: "录制 VetroBox 开源演示短片脚本",
      time_kind: "fixed",
      status: "pending",
      priority: "normal",
      color_tag: "violet",
      tags: ["whitebox", "video"],
      start_at: slot(todayIdx === 6 ? 1 : clampDay(1), 13, 30),
      end_at: slot(todayIdx === 6 ? 1 : clampDay(1), 15, 0),
      planned_min: 90,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gemini", project: "WhiteBox" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 3_600_000,
      updated_at: now - 3_600_000,
    },
    {
      id: "019af003-0004-7000-8000-000000000024",
      title: "周度技术复盘与下周排期",
      time_kind: "open_day",
      status: "pending",
      priority: "normal",
      color_tag: "amethyst",
      tags: ["review"],
      start_at: slot(todayIdx === 6 ? 2 : clampDay(2), 19, 30),
      end_at: null,
      planned_min: 60,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gpt", project: "复盘" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 3_600_000,
      updated_at: now - 3_600_000,
    },
    {
      id: "019af003-0005-7000-8000-000000000025",
      title: "Pond v0.2 性能回归核验",
      time_kind: "fixed",
      status: "completed",
      priority: "normal",
      color_tag: "sapphire",
      tags: ["pond"],
      start_at: slot(todayIdx === 0 ? 3 : 0, 15, 0),
      end_at: slot(todayIdx === 0 ? 3 : 0, 16, 30),
      planned_min: 90,
      completed_at: slot(todayIdx === 0 ? 3 : 0, 16, 20),
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "deepseek", project: "Pond" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 5 * 86_400_000,
      updated_at: now - 4 * 86_400_000,
    },
    {
      id: "019af003-0006-7000-8000-000000000026",
      title: "整理 MySQL 8 联调环境与 Seed",
      time_kind: "fixed",
      status: "completed",
      priority: "normal",
      color_tag: "amber",
      tags: ["mysql"],
      start_at: slot(todayIdx === 3 ? 4 : 3, 11, 0),
      end_at: slot(todayIdx === 3 ? 4 : 3, 12, 30),
      planned_min: 90,
      completed_at: slot(todayIdx === 3 ? 4 : 3, 12, 30),
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "claude", project: "SyncService" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 3 * 86_400_000,
      updated_at: now - 2 * 86_400_000,
    },
    // Unscheduled Inbox / DDL items (including 1 overdue to showcase non-destructive catch-up pill!)
    {
      id: "019af004-0001-7000-8000-000000000031",
      title: "续费个人域名与 DNS 解析核对",
      time_kind: "inbox",
      status: "pending",
      priority: "critical",
      color_tag: "amber",
      tags: ["infra", "dns"],
      due_at: now + 20 * 3_600_000,
      planned_min: 20,
      is_daily: false,
      reminder_tier: "portrait_card",
      remind_before_min: 60,
      source: {
        agent: "claude",
        session_id: "infra-ops-04",
        workspace: "web-infra",
        project: "基础设施",
      },
      has_detail: true,
      playbook: {
        summary_md: "主域名即将到期，登录注册商完成 1 年续费并确认 Cloudflare HTTPS 证书自动签发正常。",
        steps: [
          { id: "sp1", text: "登录域名注册商检查到期时间", done: false },
          { id: "sp2", text: "完成年度续费并关闭多余增值项", done: false },
          { id: "sp3", text: "确认 A / CNAME 解析与 TLS 证书有效", done: false },
        ],
        links: [{ label: "Cloudflare Dashboard", url: "https://dash.cloudflare.com" }],
        local_paths: [],
        copy_snippets: [],
        cost_note: "约 $10 / 年",
        materials: ["注册商账号", "两步验证器"],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 6 * 3_600_000,
      updated_at: now - 6 * 3_600_000,
    },
    {
      id: "019af004-0002-7000-8000-000000000032",
      title: "检查测试环境 TLS 证书自动续期",
      time_kind: "inbox",
      status: "overdue",
      priority: "high",
      color_tag: "sapphire",
      tags: ["infra", "security"],
      due_at: now - 5 * 3_600_000,
      planned_min: 10,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 30,
      source: {
        agent: "deepseek",
        session_id: "ops-cert-11",
        project: "运维巡检",
      },
      has_detail: true,
      playbook: {
        summary_md: "确认 Caddy / Certbot 定时续期任务正常触发，避免测试站点证书过期导致回调失败。",
        steps: [
          { id: "sl1", text: "核对证书剩余天数 >= 30 天", done: false },
          { id: "sl2", text: "检查 443 端口与自动跳转规则", done: true },
        ],
        links: [],
        local_paths: [],
        copy_snippets: [],
        cost_note: "免费（Let's Encrypt）",
        materials: [],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 28 * 3_600_000,
      updated_at: now - 5 * 3_600_000,
    },
    {
      id: "019af004-0003-7000-8000-000000000033",
      title: "给开源仓库补齐英文 README 截图",
      time_kind: "inbox",
      status: "pending",
      priority: "normal",
      color_tag: "amethyst",
      tags: ["docs", "whitebox"],
      due_at: now + 3 * 86_400_000,
      planned_min: 30,
      is_daily: false,
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gpt", session_id: "docs-en-07", project: "VetroBox" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 1 * 3_600_000,
      updated_at: now - 1 * 3_600_000,
    },
    {
      id: "019af004-0004-7000-8000-000000000034",
      title: "买人体工学椅腰靠垫",
      time_kind: "inbox",
      status: "pending",
      priority: "low",
      color_tag: "glacier",
      tags: ["life"],
      planned_min: 10,
      is_daily: false,
      reminder_tier: "none",
      remind_before_min: 0,
      source: { agent: "manual" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 12 * 3_600_000,
      updated_at: now - 12 * 3_600_000,
    },
    // Daily recurring items (refresh at 03:00!)
    {
      id: "019af005-0001-7000-8000-000000000041",
      title: "英语听力冲刺 30 分钟",
      time_kind: "fixed",
      status: "pending",
      priority: "high",
      color_tag: "sapphire",
      tags: ["english", "daily"],
      planned_min: 30,
      is_daily: true,
      recurrence: { weekday_mask: 127, start_hhmm: "08:00", duration_min: 30 },
      reminder_tier: "bubble",
      remind_before_min: 10,
      source: { agent: "manual" },
      has_detail: true,
      playbook: {
        summary_md: "选一集美剧或播客先无字幕盲听一遍，再精听跟读连读难句，生词顺手记进卡片复习。",
        steps: [
          { id: "e1", text: "盲听 15 分钟记关键词", done: false },
          { id: "e2", text: "跟读连读弱读段落 15 分钟", done: false },
        ],
        links: [],
        local_paths: [],
        copy_snippets: [],
        materials: [],
      },
      version: 1,
      device_id: "local-preview",
      created_at: now - 20 * 86_400_000,
      updated_at: now,
    },
    {
      id: "019af005-0002-7000-8000-000000000042",
      title: "整理当日未完成待办",
      time_kind: "open_day",
      status: "pending",
      priority: "normal",
      color_tag: "violet",
      tags: ["workflow", "daily"],
      planned_min: 15,
      is_daily: true,
      recurrence: { weekday_mask: 127, start_hhmm: "21:30", duration_min: 15 },
      reminder_tier: "bubble",
      remind_before_min: 15,
      source: { agent: "gemini" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 14 * 86_400_000,
      updated_at: now,
    },
    {
      id: "019af005-0003-7000-8000-000000000043",
      title: "颈椎拉伸与饮水 2L 打卡",
      time_kind: "inbox",
      status: "pending",
      priority: "normal",
      color_tag: "glacier",
      tags: ["health", "daily"],
      planned_min: 10,
      is_daily: true,
      recurrence: { weekday_mask: 127, start_hhmm: "17:30", duration_min: 10 },
      reminder_tier: "bubble",
      remind_before_min: 0,
      source: { agent: "manual" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 30 * 86_400_000,
      updated_at: now,
    },
    {
      id: "019af005-0004-7000-8000-000000000044",
      title: "GitHub / AI 行业动态速览",
      time_kind: "fixed",
      status: "pending",
      priority: "low",
      color_tag: "amber",
      tags: ["reading", "daily"],
      planned_min: 20,
      is_daily: true,
      recurrence: { weekday_mask: 0b001_1111, start_hhmm: "12:30", duration_min: 20 },
      reminder_tier: "none",
      remind_before_min: 0,
      source: { agent: "claude" },
      has_detail: false,
      version: 1,
      device_id: "local-preview",
      created_at: now - 16 * 86_400_000,
      updated_at: now,
    },
  ];

  // Tag every demo item with "demo" so clearDemoData() removes only demo entries
  for (const it of items) {
    if (!it.tags.includes("demo")) {
      it.tags.unshift("demo");
    }
  }

  // Build 14 days of realistic daily occurrences
  const dailyItems = items.filter((i) => i.is_daily);
  const occurrences: DailyOccurrence[] = [];
  for (let dOff = 13; dOff >= 0; dOff--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - dOff);
    const ds = fmtDate(d);
    dailyItems.forEach((di, idx) => {
      let st: DailyOccurrence["status"] = "completed";
      let skip_reason: string | null = null;
      if (dOff === 0) {
        st = idx === 0 ? "completed" : "pending";
      } else if (dOff === 1 && idx === 2) {
        st = "unsettled"; // Showcase yesterday unsettled catch-up pill!
      } else if ((dOff + idx * 3) % 7 === 0) {
        st = "skipped";
        skip_reason = idx === 1 ? "临时加班" : "外出聚餐";
      } else if (dOff === 9 && idx === 3) {
        st = "missed";
      }
      occurrences.push({
        id: `occ-${di.id.slice(-4)}-${ds}`,
        item_id: di.id,
        logical_date: ds,
        status: st,
        completed_at: st === "completed" ? d.getTime() + 10 * 3_600_000 : null,
        skip_reason,
        settled_at: st === "pending" || st === "unsettled" ? null : d.getTime() + 22 * 3_600_000,
        version: 1,
        updated_at: d.getTime(),
      });
    });
  }

  const dailies: DailyItemView[] = dailyItems.map((it, idx) => {
    const occ = occurrences.find((o) => o.item_id === it.id && o.logical_date === todayStr)!;
    return {
      item: it,
      occurrence: occ,
      current_streak: [12, 6, 4, 8][idx] ?? 3,
      best_streak: [18, 11, 14, 10][idx] ?? 5,
    };
  });

  const unsettledOcc = occurrences.find((o) => o.status === "unsettled")!;
  const audit: AuditEntry[] = [
    {
      tx_id: "tx-a001",
      seq: 5,
      actor: "claude",
      session_id: "infra-ops-04",
      action: "create",
      entity_type: "item",
      entity_id: "019af004-0001-7000-8000-000000000031",
      summary: "创建「续费个人域名与 DNS 解析核对」",
      undone: false,
      created_at: now - 42 * 60_000,
    },
    {
      tx_id: "tx-a002",
      seq: 4,
      actor: "gemini",
      session_id: "vb-ui-01",
      action: "create",
      entity_type: "item",
      entity_id: "019af002-0004-7000-8000-000000000014",
      summary: "创建「优化桌面端界面细节与动效」",
      undone: false,
      created_at: now - 110 * 60_000,
    },
    {
      tx_id: "tx-a003",
      seq: 3,
      actor: "deepseek",
      session_id: "ds-core-02",
      action: "update",
      entity_type: "item",
      entity_id: "019af002-0002-7000-8000-000000000012",
      summary: "完成「核对核心数据库并发测试」",
      undone: false,
      created_at: now - 190 * 60_000,
    },
    {
      tx_id: "tx-a004",
      seq: 2,
      actor: "gpt",
      session_id: "docs-en-07",
      action: "create",
      entity_type: "item",
      entity_id: "019af004-0003-7000-8000-000000000033",
      summary: "创建「给开源仓库补齐英文 README 截图」",
      undone: false,
      created_at: now - 260 * 60_000,
    },
    {
      tx_id: "tx-a005",
      seq: 1,
      actor: "gemini",
      session_id: "travel-prep-09",
      action: "create",
      entity_type: "item",
      entity_id: "019af001-0001-7000-8000-000000000001",
      summary: "创建「护照办理与出入境预约跟进」",
      undone: false,
      created_at: now - 3 * 86_400_000,
    },
  ];

  // 90-day deterministic luminous heatmap
  const heatmap = Array.from({ length: 91 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (90 - i));
    const seed = (d.getDate() * 7 + d.getMonth() * 13 + i * 3) % 11;
    return {
      date: fmtDate(d),
      completed: seed === 0 ? 0 : Math.min(7, (seed % 6) + 1),
      missed: seed === 4 ? 1 : 0,
      skipped: seed === 8 ? 1 : 0,
      focus_min: seed === 0 ? 0 : 25 + seed * 18,
    };
  });

  const analytics: AnalyticsReport = {
    range_days: 7,
    generated_at: now,
    logical_today: todayStr,
    total_items: 18,
    completed_items: 13,
    overdue_items: 1,
    ongoing_items: 2,
    daily_completion_rate: 85.7,
    total_focus_min: 645,
    avg_planned_min: 78.5,
    avg_actual_min: 71.2,
    avg_procrastination_min: -14.5,
    best_active_streak: 12,
    heatmap,
    by_agent: [
      { key: "claude", count: 5, completed: 3, minutes: 210 },
      { key: "deepseek", count: 4, completed: 3, minutes: 185 },
      { key: "gemini", count: 4, completed: 2, minutes: 150 },
      { key: "gpt", count: 2, completed: 2, minutes: 120 },
      { key: "manual", count: 5, completed: 4, minutes: 165 },
    ],
    by_tag: [
      { key: "vetrobox", count: 4, completed: 3, minutes: 270 },
      { key: "backend", count: 4, completed: 2, minutes: 190 },
      { key: "english", count: 7, completed: 6, minutes: 210 },
      { key: "life", count: 3, completed: 1, minutes: 45 },
    ],
    by_weekday: [
      { key: "周一", count: 5, completed: 5, minutes: 140 },
      { key: "周二", count: 4, completed: 4, minutes: 110 },
      { key: "周三", count: 6, completed: 5, minutes: 165 },
      { key: "周四", count: 4, completed: 3, minutes: 95 },
      { key: "周五", count: 5, completed: 4, minutes: 130 },
      { key: "周六", count: 3, completed: 3, minutes: 85 },
      { key: "周日", count: 4, completed: 3, minutes: 120 },
    ],
    by_hour: Array.from({ length: 24 }, (_, h) => ({
      key: `${String(h).padStart(2, "0")}:00`,
      count: [0, 0, 0, 0, 0, 0, 0, 1, 3, 4, 5, 4, 2, 2, 4, 5, 4, 3, 2, 3, 4, 3, 1, 0][h],
      completed: [0, 0, 0, 0, 0, 0, 0, 1, 3, 4, 5, 4, 2, 2, 3, 4, 3, 3, 2, 3, 4, 2, 1, 0][h],
      minutes: [0, 0, 0, 0, 0, 0, 0, 20, 45, 70, 95, 80, 30, 35, 80, 90, 75, 40, 35, 60, 75, 45, 20, 0][h],
    })),
    skip_reasons: [
      { key: "临时加班", count: 3, completed: 0, minutes: 0 },
      { key: "外出聚餐", count: 2, completed: 0, minutes: 0 },
      { key: "优先级调整", count: 1, completed: 0, minutes: 0 },
    ],
  };

  return {
    settings: { ...DEFAULT_SETTINGS },
    rollover: {
      logical_today: todayStr,
      spawned_count: 4,
      newly_unsettled_count: 1,
      newly_overdue_count: 1,
      unsettled_occurrences: [
        {
          occurrence: { ...unsettledOcc, logical_date: yestStr },
          item_title: "颈椎拉伸与饮水 2L 打卡",
          color_tag: "glacier",
          source_agent: "manual",
        },
      ],
      overdue_items: items.filter((i) => i.status === "overdue"),
    },
    items,
    dailies,
    occurrences,
    active_focus: null,
    audit,
    analytics,
    packs_dir: "%LOCALAPPDATA%\\whiteboxlab\\VetroBox\\data\\packs",
    data_dir: "%LOCALAPPDATA%\\whiteboxlab\\VetroBox\\data",
    modules: [],
    pulse_widgets: [],
    signals: [],
  };
}

/**
 * Clean MIT-safe demo sub-workbenches for browser preview & 1-click simulation.
 * Zero private paths, zero personal secrets.
 */
export function createDemoSubWorkbenches(): {
  modules: ModuleRecord[];
  pulse_widgets: PulseWidget[];
  signals: SignalRecord[];
} {
  const now = Date.now();
  const modules: ModuleRecord[] = [
    {
      id: "content-ops",
      source: "local_link",
      manifest_path: "./examples/content-ops/module.json",
      manifest: {
        schema_version: 1,
        id: "content-ops",
        name: "内容运营",
        short_label: "内容",
        version: "0.1.0",
        description: "追踪阅读增长、发文时间窗与终稿确认",
        category: "ops",
        icon: "feather",
        kind: "local_app",
        nav: { enabled: true, label: "内容运营", order: 10 },
        pulse: { default_pinned: true, label: "内容运营" },
        surface: {
          type: "local_app",
          url: "http://127.0.0.1:3841",
          health_url: "http://127.0.0.1:3841/api/health",
          transparent: true,
          start_hint: "pnpm --dir ./examples/content-ops dev",
        },
        permissions: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      },
      enabled: true,
      nav_order: 10,
      notify_level: "pet",
      granted_perms: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      installed_at: now - 86_400_000,
      updated_at: now - 120_000,
    },
    {
      id: "service-monitor",
      source: "local_link",
      manifest_path: "./examples/service-monitor/module.json",
      manifest: {
        schema_version: 1,
        id: "service-monitor",
        name: "应用监控",
        short_label: "监控",
        version: "0.1.0",
        description: "追踪月度收入、同步健康度与高优工单",
        category: "dev",
        icon: "activity",
        kind: "headless",
        nav: { enabled: true, label: "应用监控", order: 20 },
        pulse: { default_pinned: true, label: "应用监控" },
        permissions: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      },
      enabled: true,
      nav_order: 20,
      notify_level: "pet",
      granted_perms: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      installed_at: now - 86_400_000,
      updated_at: now - 60_000,
    },
  ];

  const pulse_widgets: PulseWidget[] = [
    {
      module_id: "content-ops",
      label: "内容运营",
      value: "504",
      delta: "+28",
      delta_tone: "ok",
      status: "ok",
      footer_text: "20:00 发文窗口 · 1 篇待确认",
      pending_count: 1,
      target_route: "/drafts",
      updated_at: now - 120_000,
    },
    {
      module_id: "service-monitor",
      label: "应用监控",
      value: "$1,280",
      delta: "+$79",
      delta_tone: "ok",
      status: "warn",
      footer_text: "1 条高优工单待回复",
      pending_count: 1,
      target_route: "/tickets/418",
      updated_at: now - 60_000,
    },
  ];

  const signals: SignalRecord[] = [
    {
      id: "sig-demo-001",
      module_id: "service-monitor",
      module_label: "应用监控",
      dedup_key: "ticket:418",
      hit_count: 1,
      kind: "decision",
      severity: "warn",
      route_hint: "queue",
      title: "回复客户工单 #418（退款单重复入账核对）",
      summary: "AI 已比对差异记录并备好回复草稿，建议 2 小时内确认发出",
      metric: { value: "剩 2h", delta: null, tone: "warn" },
      actions: [
        { id: "promote", label: "转为任务", style: "primary", type: "promote_to_item" },
        { id: "done", label: "已处理", style: "subtle", type: "dismiss" },
      ],
      linked_item_id: null,
      status: "unread",
      expires_at: null,
      created_at: now - 18 * 60_000,
      updated_at: now - 18 * 60_000,
    },
    {
      id: "sig-demo-002",
      module_id: "content-ops",
      module_label: "内容运营",
      dedup_key: "draft:2000",
      hit_count: 1,
      kind: "window",
      severity: "warn",
      route_hint: "pet",
      title: "20:00 确认长文终稿并安排发布",
      summary: "正文与配图已核对完，距离上次发布已满 3 小时",
      metric: { value: "20:00", delta: null, tone: "ok" },
      actions: [
        { id: "approve", label: "确认排期", style: "primary", type: "enqueue" },
        { id: "skip", label: "今晚跳过", style: "subtle", type: "dismiss" },
      ],
      linked_item_id: null,
      status: "unread",
      expires_at: now + 6 * 3_600_000,
      created_at: now - 8 * 60_000,
      updated_at: now - 8 * 60_000,
    },
  ];

  return { modules, pulse_widgets, signals };
}

export function createTestSignalBundle(): {
  module: ModuleRecord;
  widget: PulseWidget;
  signal: SignalRecord;
} {
  const now = Date.now();
  const module: ModuleRecord = {
    id: "demo-feed",
    source: "local_link",
    manifest_path: "./examples/hello-module/module.json",
    manifest: {
      schema_version: 1,
      id: "demo-feed",
      name: "示例连接",
      short_label: "示例",
      version: "0.1.0",
      description: "用于验证主屏状态卡、任务列表与桌宠气泡联动的测试源",
      category: "dev",
      icon: "radio",
      kind: "headless",
      nav: { enabled: false, label: "示例连接", order: 90 },
      pulse: { default_pinned: true, label: "示例连接" },
      permissions: { signals: true, pulse: true, items_write: true, pet_bubble: true },
    },
    enabled: true,
    nav_order: 90,
    notify_level: "pet",
    granted_perms: { signals: true, pulse: true, items_write: true, pet_bubble: true },
    installed_at: now,
    updated_at: now,
  };
  const widget: PulseWidget = {
    module_id: "demo-feed",
    label: "示例连接",
    value: "正常",
    delta: "42ms",
    delta_tone: "ok",
    status: "ok",
    footer_text: "测试链路已连通 · 1 条待确认",
    pending_count: 1,
    updated_at: now,
  };
  const signal: SignalRecord = {
    id: `sig-test-${now}`,
    module_id: "demo-feed",
    module_label: "示例连接",
    dedup_key: "demo:hello-signal",
    hit_count: 1,
    kind: "decision",
    severity: "warn",
    route_hint: "pet",
    title: "测试信号已送达：确认外部通知联动",
    summary: "点击「确认收到」将自动清理此条测试记录，或点「转为任务」生成一条正式任务",
    metric: { value: "42ms", delta: null, tone: "ok" },
    actions: [
      { id: "ack", label: "确认收到", style: "primary", type: "dismiss" },
      { id: "todo", label: "转为任务", style: "subtle", type: "promote_to_item" },
    ],
    linked_item_id: null,
    status: "unread",
    expires_at: now + 3_600_000,
    created_at: now,
    updated_at: now,
  };
  return { module, widget, signal };
}
