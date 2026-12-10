# VetroPack v2 角色包制作与安装指南（AI 全自动工作流）

当用户让你为 VetroBox 制作、定制、修改、校验、安装或导出一个桌面角色包（桌宠 + 专属台词 + 可选壁纸）时，**完整按本手册执行**。整个流程完全通过文件与 `vb pack` 命令行完成，不需要用户手写任何 JSON 或在界面里逐项填表。

---

## 一、核心理念：系统与角色彻底解耦

1. **角色包（VetroPack v2）= 外观 + 动作状态 + 专属人设台词（`phrases.json`）+ 事件动作映射（`event_moods`）+ 可选壁纸**，打包在一起安装和分享。
2. **三层台词合并机制（升级包不丢用户手改）**：
   - 第 0 层：系统内置中性兜底词（`default-prism`）；
   - 第 1 层：角色包自带的 `phrases.json` 与 `pack.json#event_moods`；
   - 第 2 层：用户在语句工坊或 CLI 手动改写/新增的 SQLite 覆盖层。
   - 因此，角色包作者只需写自己想表达的分类，未写的分类会自动回退系统兜底词，绝不留空。
3. **开放状态系统（核心 5 槽 + 无限自定义状态）**：
   - 系统默认指向 5 个标准槽位：`idle`（待机，**唯一必填**）、`focus`（专注）、`remind`（提醒）、`pout`（催促/傲娇）、`sleep`（休息/打盹）。
   - **最低门槛只需 1 张 `idle` 透明图就能跑通**！缺少其他状态时系统自动回退到 `idle`，绝不裂图。
   - 可以自由新增**任意多个自定义状态**（如 `celebrate` 撒花庆祝、`coffee` 摸鱼喝咖啡、`sigh` 无奈叹气、`coding` 狂敲代码），每个状态声明 `fallback`（默认指向 `"idle"`，不可成环）。
   - 通过 `pack.json` 的 `event_moods` 可以把任意系统提醒事件映射到自定义状态（例如温柔角色把 `due_or_overdue` 映射到 `sigh` 而不是 `pout`，把 `all_clear_celebrate` 映射到 `celebrate`）；更可以在 `phrases.json` 里给**每一句台词单独指定 `mood`**（例如低频闲聊里一句配 `coffee`，一句配 `idle`）。

---

## 二、先看官方示例包打样（强烈推荐）

在从零开始之前，建议先看看已经调校好的官方社区示例包结构：

1. 先执行 `vb pack list --json` 检查本机是否已安装官方示例包。
2. 如果本机已有任一示例包，直接运行 `vb pack show <pack_id> --json` 并读取其 `root_dir` 下的 `pack.json` 与 `phrases.json`，你会立刻看到完整的 v2 结构、5 态动静图配置、2K 壁纸参数和 19 类台词样例。
3. 如果本机还没有任何示例包（只有内置 `default-prism`）：
   - **向用户推荐**下载官方社区示例包打个样（托管在 `whiteboxlab/vetrobox-packs`，在桌面端「设置 → 外观与桌宠 → 下载扩展包」即可一键安装；注意该示例包为 **CC BY-NC-SA 4.0 个人非商用协议**，未经用户确认不要静默下载）。
   - 即便不下载示例包，按本手册和 `references/pack-schema.json` 也完全可以直接制作出 100% 合规的 VetroPack v2。

---

## 三、三档制作规格（按用户诉求和现有素材自动选择）

制作前先和用户确认一轮简短需求（名字、性格、要不要自定义状态、用用户现成图片还是现场生图、要不要壁纸），按需选档：

| 档位 | 适用场景 | 必备文件 | 制作耗时 |
|---|---|---|---|
| **档位 1 · 极速单图版** | 用户随手丢来 1 张透明图 / 头像，或想 1 分钟先跑起来 | `pack.json` + `chibi_idle.png`（透明 PNG/WebP）+ `phrases.json` | ~30 秒 |
| **档位 2 · 多态/自定义动作静态版** | 想要鲜活情绪反馈（待机/专注/提醒/催促/休息 + 自定义如庆祝/喝咖啡） | 上述 + 各状态透明 PNG（`512×512`）+ 可选 `avatar.png`（`256×256`）+ 可选静态壁纸 | ~2–5 分钟 |
| **档位 3 · 满配动态版** | 对标官方社区包品质（透明动态桌宠 + 2K 动态壁纸） | 512×512 透明 PNG 首帧 + 透明 VP9 `.webm`（`yuva420p`、`24fps`）+ 1080p/2K 循环 `.mp4` 壁纸与首帧 `.webp` | ~10 分钟 |

### 素材工程规格（避免踩坑）

1. **桌宠透明静态图（PNG/WebP）**：
   - 推荐画布 **`512×512` RGBA 透明底**，人物居中且所有状态保持**一致的头围比例与脚底基线**（例如脚底对齐 `y ≈ 468`），避免切状态时角色忽大忽小或上下跳动。
   - 如果调用生图工具生成多态角色图：**不要**让模型直接生成“透明底”（大多数生图模型会把灰白棋盘格画死在像素里），正确做法是要求 **纯绿幕 `#00FF00` 无阴影背景 + 清晰封闭深色外轮廓**，再用脚本做色键抠图去绿边；多态生成时务必以待机图为参考图锁死角色长相与头身比。
2. **桌宠透明动态视频（`.webm`，可选）**：
   - 必须使用带 Alpha 通道的 VP9 编码，参考 FFmpeg 参数：
     ```bash
     ffmpeg -y -framerate 24 -i frame_%04d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 1200k -auto-alt-ref 0 -metadata:s:v:0 alpha_mode="1" chibi_idle.webm
     ```
   - 同时保留对应状态的静态 PNG 填在 `image` 字段作为瞬间首帧占位，避免切态时闪烁。
3. **头像（`avatar.png`，可选）**：
   - `256×256` 居中裁切人物面部（眼线约在 `50%` 处），用于在提醒气泡与设置面板中展示。缺省时前端自动复用待机图。
4. **壁纸（`backgrounds`，可选，允许空数组 `[]` 做纯桌宠包）**：
   - 静态壁纸推荐 16:9 `.webp` 或 `.jpg`（如 `1920×1080` 或 `2560×1440`），设置合适的 `object_position`（如 `"68% center"` 让人物避开左侧工作台文字区）。
   - 动态壁纸 `.mp4` 推荐 `H.264 yuv420p bt709 +faststart`，首尾平滑循环。

---

## 四、`pack.json` v2 标准结构

完整字段契约见同目录 `references/pack-schema.json`。最小与进阶示例如下：

```json
{
  "schema_version": 2,
  "id": "orange-cat",
  "name": "橘总",
  "subtitle": "毒舌但护短的橘猫架构师",
  "accent": "#F59E0B",
  "accent_secondary": "#FBBF24",
  "renderer": "image",
  "credit": "User Custom Pack",
  "license": "Personal Use",
  "avatar": "avatar.png",
  "states": {
    "idle":      { "label": "待机", "image": "chibi_idle.png" },
    "focus":     { "label": "专注", "image": "chibi_focus.png", "fallback": "idle" },
    "remind":    { "label": "提醒", "image": "chibi_remind.png", "fallback": "idle" },
    "pout":      { "label": "炸毛", "image": "chibi_pout.png", "fallback": "idle" },
    "sleep":     { "label": "蜷睡", "image": "chibi_sleep.png", "fallback": "idle" },
    "celebrate": { "label": "撒花庆祝", "image": "chibi_celebrate.png", "fallback": "remind" },
    "coffee":    { "label": "端咖啡", "image": "chibi_coffee.png", "fallback": "idle" }
  },
  "event_moods": {
    "all_clear_celebrate": "celebrate",
    "focus_too_long": "coffee"
  },
  "phrases_file": "phrases.json",
  "backgrounds": []
}
```

规则要点：
- `id`：1–48 位小写字母、数字、`-`、`_`，必须以字母或数字开头，禁止叫 `default-prism`。
- `states` 键名：1–32 位小写字母、数字、`-`、`_`；必须包含 `idle` 且其 `image` 或 `video` 文件真实存在。
- 所有素材路径必须为包内安全相对路径（禁止 `..`、盘符或绝对路径）。

---

## 五、`phrases.json` 19 类台词与变量契约

`phrases.json` 结构：

```json
{
  "schema_version": 2,
  "categories": {
    "before_due": [
      { "id": "1", "text": "喵，「{title}」只剩 {minutes} 分钟了，抓紧收尾。", "mood": "remind" }
    ],
    "idle_chatter": [
      { "id": "1", "text": "去倒杯美式再写下一段，别盯着屏幕发呆了。", "mood": "coffee" },
      "我趴在右下角替你盯着待办呢，有事直接叫我。"
    ]
  }
}
```

每条台词支持对象 `{ "id", "text", "mood" }` 或纯字符串；长度 `1–200` 字，禁止换行符与控制字符，且花括号 `{var}` 必须严格匹配下表（否则 `vb pack validate` 会报错）：

### 条件触发类（13 类，与系统状态机绑定）

| `category_id` | 中文名 | 默认 `mood` | 允许变量 `vars` | 必填变量 `required_vars` |
|---|---|---|---|---|
| `before_due` | 截止前提醒 | `remind` | `title`, `minutes` | `title` |
| `due_or_overdue` | 到期与逾期提醒 | `pout` | `title`, `ago`, `count` | 无 |
| `untimed_backlog` | 不限时短任务积压 | `remind` | `count`, `title` | `count` |
| `long_task_stale` | 长期任务久未推进 | `pout` | `title`, `days`, `count` | `title` |
| `daily_evening_wrap` | 每日任务晚间收尾 | `remind` | `count`, `title` | `count` |
| `bedtime_gentle` | 睡前轻催 | `sleep` | `time`, `count` | 无 |
| `bedtime_firm` | 睡前强催 | `pout` | `time` | 无 |
| `morning_briefing` | 逻辑日首次简报 | `idle` | `todo_count`, `daily_count`, `overdue_count` | 无 |
| `focus_too_long` | 连续计时过久 | `remind` | `title`, `minutes` | `minutes` |
| `all_clear_celebrate` | 全部清空庆祝 | `idle` | `count` | 无 |
| `module_signal` | 子工作台信号 | `remind` | `module`, `title`, `count` | `module` |
| `external_notify` | 外部 AI 通知 | `remind` | `agent`, `title`, `message` | 无 |
| `sleep_wake_digest` | 唤醒错峰摘要 | `remind` | `count`, `summary` | `count` |

### 日常互动类（6 类，可写任意多条并分别绑定不同动作）

| `category_id` | 中文名 | 默认 `mood` | 允许变量 `vars` |
|---|---|---|---|
| `idle_chatter` | 低频闲聊 | `idle` | 无 |
| `poke` | 戳一戳互动 | `idle` | 无 |
| `poke_annoyed` | 连戳生气 | `pout` | 无 |
| `easter_egg` | 深夜/整点彩蛋 | `idle` | `hour` |
| `soothe` | 哄一哄回应 | `idle` | 无 |
| `pet_say_reply` | 随口搭话 | `idle` | 无 |

写台词质量要求：
- 每个分类建议写 **3–4 句**不重样的台词，严格贴合角色性格口吻，用自然短句，**不要写「赋能/闭环/高效推进」这类机械 AI 腔**；
- 善用自定义状态：例如在 `idle_chatter`、`all_clear_celebrate`、`focus_too_long` 里给不同句子绑定角色独有的自定义 `mood`。

---

## 六、标准 AI 执行闭环（做完即验即装）

每次帮用户新建或修改角色包，严格按以下 6 步收口：

```bash
# 1. 确认本机角色包安装目录，必要时查看现有示例包打样
vb pack path --json
vb pack list --json

# 2. 在临时工作目录初始化标准 VetroPack v2 骨架
vb pack init <pack_id> --name "<角色名>" --subtitle "<一句话定位>" --accent "#60A5FA" --dir "<工作目录>" --json

# 3. 放入准备好的图片/视频素材，编辑 pack.json（states / event_moods / backgrounds）与人设化 phrases.json

# 4. 严格校验，直到 ok === true（有报错或告警就当场修完重跑）
vb pack validate "<工作目录>" --strict --json

# 5. 原子安装并立即激活（正在运行的 VetroBox 会收到 IPC 事件实时热重载，无需重启！）
vb pack install "<工作目录>" --activate --json

# 6. （用户想分享或备份时）打包为干净 .zip 并再次校验压缩包
vb pack export <pack_id> --out "<输出路径>/<pack_id>-v2.0.0.zip" --json
vb pack validate "<输出路径>/<pack_id>-v2.0.0.zip" --strict --json
```

安装完成后，还可以跑一条 `vb pet say "新角色报到！" --mood <任意状态> --json` 在用户桌面实时亮相验证。
