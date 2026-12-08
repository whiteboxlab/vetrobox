# Hello Module — VetroBox 2.0 子工作台示范（MIT）

本目录同时示范两种零重编译接入方式：
1. **透明液态玻璃静态包界面（`ui/index.html`）**：通过 `vetromod://` 挂载进左侧导航栏，自动加载 `/_sdk/bridge.js`，复用 VetroBox 原生 CSS 变量自适应暗色黑曜 / 亮色白瓷双主题，并内置 `widget.update`、`signal.push`、`item.create` 三个受控 RPC 演示按钮。
2. **后台脚本推送（`push_demo.py`）**：不到 30 行 Python，在线直推本机 HTTP `/v1/*`，离线自动降级 CLI 直写 SQLite WAL。

```bash
# 1. 注册并自动同步到本机已接入的 AI 助手（Claude Code / Codex / Cursor / Antigravity）
vb mod link examples/hello-module/module.json

# 2. 推送状态卡与一条带操作按钮的通知
python examples/hello-module/push_demo.py
```

完成后：
- VetroBox 左侧栏会出现「示例监控」入口，点开即可看到与宿主浑然一体的透明液态玻璃子工作台；
- 本机 AI 客户端可直接运行 `vb mod hello-monitor help --json` 与 `vb mod hello-monitor ping-status --note "晚间巡检" --json`。
