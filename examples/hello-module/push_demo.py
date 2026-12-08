#!/usr/bin/env python3
"""Minimal (<30 lines) VetroBox 2.0 sub-workbench push example (MIT).

Usage:
  1. vb mod link examples/hello-module/module.json
  2. python examples/hello-module/push_demo.py
"""
import json, os, subprocess, urllib.request
from pathlib import Path

def vetro_push(path: str, body: dict, cli_fallback: list[str] | None = None):
    base = Path(os.environ.get("VETROBOX_DATA_DIR") or Path(os.environ.get("LOCALAPPDATA", Path.home())) / "whiteboxlab/VetroBox/data")
    ipc = base / "ipc.json"
    if ipc.is_file():
        ep = json.loads(ipc.read_text("utf-8"))
        req = urllib.request.Request(
            f"{ep['base_url']}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Authorization": f"Bearer {ep['token']}", "Content-Type": "application/json"},
            method="PUT" if path.startswith("/v1/widgets/") else "POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=2) as r:
                return json.loads(r.read())
        except Exception:
            pass
    if cli_fallback:
        subprocess.run(["vetrobox", *cli_fallback], check=True)

if __name__ == "__main__":
    pulse = {"label": "构建状态", "value": "99.4%", "delta": "+0.2% 今日", "delta_tone": "ok", "status": "ok", "footer_text": "最近构建通过 · 1 项待确认"}
    vetro_push("/v1/widgets/hello-monitor/pulse", pulse, ["widget", "update", "--module", "hello-monitor", "--data", json.dumps(pulse)])
    sig = {
        "module_id": "hello-monitor", "dedup_key": "hello-demo-pr", "kind": "decision", "severity": "warn", "route_hint": "pet",
        "title": "示例仓库有 1 个待合并 PR", "summary": "测试已全部通过，确认后即可合并发布。",
        "actions": [{"id": "todo", "label": "转为任务", "style": "primary", "type": "promote_to_item"}, {"id": "ok", "label": "知道了", "style": "subtle", "type": "dismiss"}],
    }
    vetro_push("/v1/signals", sig, ["signal", "push", "--module", "hello-monitor", "--dedup", "hello-demo-pr", "--kind", "decision", "--severity", "warn", "--route-hint", "pet", "--title", sig["title"]])
    print("Pushed demo pulse + signal to VetroBox.")
