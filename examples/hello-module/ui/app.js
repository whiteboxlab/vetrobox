(function () {
  var logEl = document.getElementById("rpc-log");
  var themeEl = document.getElementById("m-theme");
  var statusText = document.getElementById("bridge-text");
  var passEl = document.getElementById("m-pass");
  var prsEl = document.getElementById("m-prs");

  function writeLog(msg) {
    var ts = new Date().toTimeString().slice(0, 8);
    if (logEl) logEl.textContent = "[" + ts + "] " + msg;
  }

  function syncThemeLabel(t) {
    var theme = t === "daylight" ? "daylight" : "obsidian";
    document.documentElement.dataset.theme = theme;
    if (themeEl) themeEl.textContent = theme;
  }

  try {
    var q = new URLSearchParams(window.location.search);
    var qt = q.get("vb_theme") || q.get("theme");
    if (qt === "daylight" || qt === "obsidian") syncThemeLabel(qt);
    if (q.get("vb_embed") !== "1") {
      document.documentElement.dataset.standalone = "1";
    }
  } catch (_) {}

  var bridge = window.__vetroboxBridge;
  if (bridge) {
    if (statusText) statusText.textContent = "已接入宿主桥接（vb:rpc v" + bridge.version + "）";
    bridge.on("theme", function (msg) {
      if (msg && msg.theme) syncThemeLabel(msg.theme);
    });
  } else if (statusText) {
    statusText.textContent = "独立页面预览模式";
  }

  async function callRpc(method, params, fallbackMsg) {
    if (!bridge) {
      writeLog("独立预览态未挂载在 VetroBox 内：" + fallbackMsg);
      return;
    }
    try {
      var res = await bridge.rpc(method, params);
      writeLog(method + " 成功 -> " + JSON.stringify(res));
      return res;
    } catch (err) {
      writeLog(method + " 失败 -> " + String(err && err.message ? err.message : err));
    }
  }

  var btnPulse = document.getElementById("btn-pulse");
  if (btnPulse) {
    btnPulse.addEventListener("click", function () {
      if (passEl) passEl.textContent = "99.8%";
      callRpc(
        "widget.update",
        {
          label: "构建状态",
          value: "99.8%",
          delta: "+0.4%",
          delta_tone: "ok",
          status: "ok",
          footer_text: "最近构建与单测全部通过",
        },
        "将刷新首页构建状态卡片至 99.8%",
      );
    });
  }

  var btnSignal = document.getElementById("btn-signal");
  if (btnSignal) {
    btnSignal.addEventListener("click", function () {
      if (prsEl) prsEl.textContent = "3";
      callRpc(
        "signal.push",
        {
          dedup_key: "hello-ui-pr",
          kind: "decision",
          severity: "warn",
          route_hint: "pet",
          title: "示例监控：有 1 个待合并构建单",
          summary: "来自透明玻璃子工作台一键推送，可直接转为任务。",
          actions: [
            { id: "to-task", label: "转为任务", style: "primary", type: "promote_to_item" },
            { id: "ok", label: "知道了", style: "subtle", type: "dismiss" },
          ],
        },
        "将向首页与桌宠推送待合并构建单提醒",
      );
    });
  }

  var btnItem = document.getElementById("btn-item");
  if (btnItem) {
    btnItem.addEventListener("click", function () {
      callRpc(
        "item.create",
        {
          title: "复核本周示例发布检查项",
          time_kind: "inbox",
          priority: "normal",
        },
        "将在主工作台新建任务「复核本周示例发布检查项」",
      );
    });
  }
})();
