<div align="center">
  <img src="docs/assets/vetrobox-icon.png" alt="VetroBox Icon" width="84" height="84" />
  <h1>VetroBox</h1>
  <p>
    <strong>面向多 AI 会话协作的 Windows 本地液态玻璃日程与任务锚点工作台</strong><br />
    A local-first Windows liquid-glass schedule &amp; human-action anchor workbench for multi-agent workflows.
  </p>
  <p>
    <a href="README.en.md">English</a> ·
    <a href="#安装与一键接入-ai">快速安装</a> ·
    <a href="#核心功能">核心功能</a> ·
    <a href="#开放形象包协议-vetropack">形象包协议</a> ·
    <a href="#从源码构建">从源码构建</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-111827?style=flat-square" alt="Windows 10/11" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20SQLite%20WAL-1F2937?style=flat-square" alt="Tauri 2 + Rust + SQLite WAL" />
    <img src="https://img.shields.io/badge/Graphics-WebGL2%20Dual%20Kawase-374151?style=flat-square" alt="WebGL2 Dual Kawase" />
    <img src="https://img.shields.io/badge/License-MIT-0F766E?style=flat-square" alt="MIT License" />
  </p>
</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/01-workbench-dafeiyu.jpg" alt="VetroBox 深空黑曜液态玻璃主工作台（搭载大肥鱼 2K 动态壁纸扩展包）" width="100%" />
</p>
<p align="center">
  <sub>演示图均搭载独立社区扩展形象包 <a href="https://github.com/whiteboxlab/vetrobox-packs">whiteboxlab/vetrobox-packs</a>（CC BY-NC-SA 4.0，原设 ZipZipPipe）拍摄。主程序与安装包遵循纯 MIT 协议，不含任何第三方二创素材；安装后可在「外观与设置 → 获取扩展形象包」一键拉取。</sub>
</p>

---

## 为什么做 VetroBox

同时开着 Claude Code、Codex、Antigravity、Cursor 跑好几条线时，每个 AI 会话总会派给你一堆必须人亲自跑腿的事：去后台申请一个沙箱密钥、给域名续个费、预约办证件、手工复核某个接口。聊着聊着窗口关了，这些事就埋在旧对话里找不到了。

VetroBox 把所有 AI 会话派给人的任务收进同一个本地桌面工作台。数据只存在本机 SQLite WAL，不用注册账号，不用折腾 OAuth；每个任务都能顺手记下处理结果，下次你开一个全新的 AI 会话，它直接就能读到上次办到哪一步了。

---

## 安装与一键接入 AI

### 方式一：下载安装包（推荐）

1. 前往 [Releases](https://github.com/whiteboxlab/vetrobox/releases) 下载 `VetroBox_*_x64-setup.exe` 安装运行。
2. 打开左侧 **设置 → AI 助手**，点击 **一键自动配置**。
3. 程序会自动扫描本机已装的 **Antigravity、Claude Code、Codex、Grok Build、Devin Desktop、OpenCode、TRAE、Qoder、WorkBuddy、CodeBuddy、ZCode、Kimi Code、MiniMax Code、DeepSeek Harness** 等 30+ 主流 AI 工具（含通用 `~/.agents/skills/` 标准），写入 `SKILL.md`，并把随包自带的 `vetrobox` 命令行（短别名 `vb`）注册进用户 `PATH`。
4. **强烈推荐**：在同一页面点 **「复制给 AI 帮我写进 AGENTS.md」**，发给你的 AI 助手让它自动找到全局规则文件并无损合并，这样每次长任务跑完或需要你拍板时，AI 都会稳定主动调用非阻塞 `vb notify` 弹桌宠提醒；不走 Skill 的工具也可以点 **「复制给其他 AI」** 直接上手。

配完之后不需要背任何命令行参数，平时直接对 AI 说「帮我记到 VetroBox 里」或「看看今天 VetroBox 还有什么没办」就行。

### 方式二：直接让你的 AI 助手代装

直接把下面这句话发给 Claude Code / Codex / Antigravity / Grok Build / TRAE / WorkBuddy / ZCode（详细步骤见 [docs/ai-install.md](docs/ai-install.md)）：

```text
请阅读 GitHub 仓库 whiteboxlab/vetrobox 里的 docs/ai-install.md，帮我自动安装 VetroBox 桌面端、`vb` CLI 和当前 AI 工具的 SKILL.md；装完后明确询问我两件事：1）是否把 VetroBox 协作规则无损写入我的全局 AGENTS.md / CLAUDE.md / GEMINI.md（强烈推荐）；2）是否按需下载社区桌宠与 2K 动态壁纸扩展包（CC BY-NC-SA 4.0，仅限个人自用禁止商用）。
```

---

## 核心功能

### 跨会话人机任务锚点

平时列表只展示标题、截止时间和来源 AI，保持界面清爽。点开任意一条任务，右侧会展开完整的执行卡片：来源模型和会话 ID、Markdown 说明、可勾选子步骤、外链、费用与材料清单，以及最底部的**完成备注**。办完事填一句结果，点一下「复制给 AI 继续跟进」或者让下一个会话直接读库，就能顺着往下干，不用翻旧聊天记录。

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/02-anchor-hajimi.jpg" alt="跨会话人机任务锚点详情抽屉（哈基米雨夜摩天窗 2K 动态壁纸）" width="100%" />
</p>

### 四态时间模型与 03:00 非破坏结算

现实里的日程本来就不全是「几点到几点」，所以 VetroBox 拆成了四种状态：

- **精确时段 `[start, end)`**：固定时间块，支持拖拽排程和拉边调时长，15 分钟对齐。
- **当日开放 `[start, done)`**：只定几点开始，做到完成为止，完成时自动记下真实耗时。
- **跨天长期 `[start, ∞)`**：挂在左侧「长期」栏目里跟踪多天推进的事项。
- **待办收集箱 / DDL**：支持按 AI 来源筛选，随手拖进课表就能排期。

每天默认在 `03:00`（可在设置里调整）做一次逻辑日刷新。昨天的每日习惯没打卡、或者截止时间过了，系统都不会静默删掉，而是汇总进顶部的「待处理」胶囊里，由你决定补卡、顺延还是记个跳过原因。所有操作都会进入本地事件账本，写错了随时撤回。

### WebGL2 液态玻璃、连续模糊调节与双主题

桌面背景与毛玻璃由手写零依赖的 **WebGL2 Dual Kawase Blur + SDF 圆角矩形合成引擎** 渲染（支持 Canvas2D 自动回退），内置「深空黑曜」和「日光通透」两套纯中性视觉主题：

- 连续调节毛玻璃模糊度（`0–24 px`）和面板通透度，从直见壁纸细节的晶莹透视到专注阅读的浓郁磨砂随手拖拽实时生效，支持 2K 24fps 动态壁纸无缝循环。
- 顶部提供一键 **纯享壁纸** 视图（`Esc` 或双击恢复）与 **收起为桌宠** 悬浮窗。
- 左侧快捷栏自带一键正向计时器，支持暂停与继续，精确扣除暂停时长写入统计。

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/07-blur-clear.jpg" alt="模糊度 0 px 清晰透视效果" /><br /><sub>模糊度 0 px（关闭）· 直见 2K 动态壁纸细节</sub></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/08-blur-frosted.jpg" alt="模糊度 24 px 浓郁磨砂效果" /><br /><sub>模糊度 24 px（重磨砂）· 专注阅读零干扰</sub></td>
  </tr>
</table>

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/03-daylight-daxiaojie.jpg" alt="日光通透主题（大小姐日暮书院回廊 2K 动态壁纸）" width="100%" /><br />
  <sub>日光通透主题（Daylight Glass · 大小姐日暮书院回廊）</sub>
</p>

### 本地统计与周报复盘

所有完成记录、计时时长和打卡连胜都在本地实时计算：91 天 1:1 方形热力图（超宽默认定位最新日期）、习惯打卡率、预计 vs 实际耗时、按时偏移、AI 来源占比、一周分布、24 小时节律以及跳过原因统计。右上角一键复制紧凑摘要，方便直接交给 AI 帮你做周复盘。

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/04-analytics-xiaobailong.jpg" alt="本地多维统计与 91 天热力图（小白龙晨雾玻璃花房 2K 动态壁纸）" width="100%" />
</p>

### 五态透明桌宠、磨砂气泡与 AI 一键接入

收起窗口后会停靠为透明桌面桌宠（记忆上次多屏拖动位置，默认停靠真右下角任务栏上方），支持待机 / 计时 / 提醒 / 傲娇 / 夜间五态动作；右键直接戳一戳（连戳 3 下触发傲娇彩蛋），提醒与逾期气泡支持直接点「已完成」「推迟 15m」「马上处理」或「先哄哄」。

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/06-pet-bubbles.jpg" alt="四角色透明悬浮桌宠与暗/亮双主题磨砂交互气泡" width="100%" />
</p>

在 **设置** 中可以分别进入 **外观与形象**（切换角色包、动态/静态壁纸、模糊度与通透度滑块、预览桌宠气泡）、**提醒中心**（调节提醒强度、勿扰时段、逐条规则和桌宠语句库）以及 **AI 助手**（一键接入 30+ 主流客户端、复制 `AGENTS.md` 写入指令与 `.ics` 日历导出）：

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/05-studio-packs.jpg" alt="外观与设置：四套角色扩展包、桌宠五态实时预览与 AI 一键接入" width="100%" />
</p>

---

## 开放形象包协议（VetroPack）

主仓库默认只内置原创几何主题 **光学棱镜（MIT）**，不包含任何第三方二创素材。

如果你想要自定义角色桌宠或 2K 动态壁纸，有两种方式：

1. **应用内通过开放协议一键安装**：在「外观与设置 → 获取扩展形象包」中，默认对接独立社区包仓库 [whiteboxlab/vetrobox-packs](https://github.com/whiteboxlab/vetrobox-packs)（`CC BY-NC-SA 4.0`，仅限个人非商用自用），也支持填写任意自定义 `registry.json` 地址或导入本地 `.zip`。下载过程强制校验 SHA-256，并在解压层拦截路径穿越与解压炸弹。
2. **手工放置本地目录**：直接把自制形象包放到 `%LOCALAPPDATA%\whiteboxlab\VetroBox\data\packs\<pack-id>\`，放入 `pack.json` 即可热加载。支持静态 PNG / WebP、透明 VP9 `.webm`（`yuva420p` + `alpha_mode=1`）以及 MP4 动态壁纸：

```json
{
  "id": "my-companion",
  "name": "My Companion",
  "subtitle": "Custom local pack",
  "accent": "#9AA1AE",
  "renderer": "video",
  "credit": "Artist Name",
  "license": "CC BY-NC-SA 4.0",
  "avatar": "avatar.png",
  "chibi": "chibi.png",
  "chibi_focus": "chibi_focus.png",
  "chibi_remind": "chibi_remind.png",
  "chibi_sleep": "chibi_sleep.png",
  "chibi_pout": "chibi_pout.png",
  "chibi_video": "chibi_idle.webm",
  "chibi_focus_video": "chibi_focus.webm",
  "chibi_remind_video": "chibi_remind.webm",
  "chibi_sleep_video": "chibi_sleep.webm",
  "chibi_pout_video": "chibi_pout.webm",
  "backgrounds": [
    {
      "id": "main",
      "label": "Default Scene",
      "file": "bg.webp",
      "video": "bg_loop.mp4",
      "object_position": "50% center"
    }
  ]
}
```

---

## 从源码构建

环境要求：Windows 10/11（内置 WebView2）、Node.js 22+、`pnpm`、Rust 1.85+（MSVC 工具链）。

```powershell
# 安装前端依赖并构建
pnpm install
pnpm build

# 运行 Rust 核心、CLI 与安全边界测试
cargo test --workspace

# 开发模式启动桌面端
pnpm tauri dev

# 构建干净的 MIT 发布版 NSIS 安装包（自动编译并内置 vetrobox.exe）
.\scripts\build-release.ps1
```

---

## 技术架构简览

- **桌面壳与核心**：Tauri 2 + Rust Workspace（`crates/vetrobox-core` 负责 SQLite WAL 账本、逻辑日结算、ICS 导入导出与本地 loopback IPC；`crates/vetrobox-cli` 与 GUI 共享同一份核心库）。
- **前端界面**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + 手写 WebGL2 Dual Kawase Blur 渲染管线。
- **异步本地协议**：`vetropack://` 走 Tauri 异步 URI 协议（独立线程读盘 + `ETag` 校验），配合内存 Blob URL 缓存与双缓冲原子切换，2K 动态壁纸切页不卡 UI 线程。

---

## 开源协议

主仓库全部代码与内置「光学棱镜」视觉资源采用 [MIT License](LICENSE)。
社区扩展形象包独立托管并遵循各自标注的授权协议（如 `CC BY-NC-SA 4.0`），与主仓库协议相互独立。
