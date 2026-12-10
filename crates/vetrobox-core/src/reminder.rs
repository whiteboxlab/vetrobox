//! Unified Desktop Pet Reminder Engine & Arbitration Scheduler.
//!
//! Deterministic & clock-injectable in `vetrobox-core` so every rule, intensity preset,
//! cross-midnight quiet-hours window, focus suppression, logical-day dedup persistence,
//! rollover boundary, task aggregation, and sleep/wake coalescing can be tested cleanly.

use crate::models::{ItemStatus, ReminderTier, Result, TaskEffort, TimeKind, VetroError};
use crate::phrases::{
    find_category_meta, render_phrase_template, sample_vars_for_category, validate_phrase_template,
};
use crate::store::Store;
use crate::time_util::{
    day_range_ms, logical_date_for_ms, now_ms, parse_date, validate_hhmm, weekday_bit,
};
use chrono::{Local, Timelike};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const SLEEP_GAP_THRESHOLD_MS: i64 = 5 * 60_000;
const CLOCK_BACKWARD_JUMP_MS: i64 = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ReminderIntensity {
    Quiet,
    #[default]
    Moderate,
    Lively,
}

impl ReminderIntensity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Quiet => "quiet",
            Self::Moderate => "moderate",
            Self::Lively => "lively",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "quiet" | "low" | "silent" | "安静" => Ok(Self::Quiet),
            "moderate" | "normal" | "medium" | "适中" => Ok(Self::Moderate),
            "lively" | "high" | "active" | "活泼" => Ok(Self::Lively),
            other => Err(VetroError::Validation(format!(
                "invalid reminder intensity '{other}' (expected quiet|moderate|lively)"
            ))),
        }
    }
}

fn default_true() -> bool {
    true
}
fn default_quiet_start() -> String {
    "00:30".to_string()
}
fn default_quiet_end() -> String {
    "08:00".to_string()
}
fn default_max_aggregate() -> u32 {
    3
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderGlobalConfig {
    #[serde(default)]
    pub intensity: ReminderIntensity,
    #[serde(default = "default_true")]
    pub quiet_hours_enabled: bool,
    #[serde(default = "default_quiet_start")]
    pub quiet_hours_start: String,
    #[serde(default = "default_quiet_end")]
    pub quiet_hours_end: String,
    #[serde(default = "default_true")]
    pub quiet_hours_allow_critical: bool,
    #[serde(default)]
    pub paused_all: bool,
    #[serde(default = "default_true")]
    pub focus_suppress_ambient: bool,
    #[serde(default = "default_max_aggregate")]
    pub max_aggregate_items: u32,
}

impl Default for ReminderGlobalConfig {
    fn default() -> Self {
        Self {
            intensity: ReminderIntensity::Moderate,
            quiet_hours_enabled: true,
            quiet_hours_start: default_quiet_start(),
            quiet_hours_end: default_quiet_end(),
            quiet_hours_allow_critical: true,
            paused_all: false,
            focus_suppress_ambient: true,
            max_aggregate_items: default_max_aggregate(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderRuleConfig {
    pub rule_id: String,
    pub label: String,
    pub description: String,
    pub kind: String, // "conditional" | "general"
    pub enabled: bool,
    pub priority: u8, // 1..=4
    pub mood: String, // "idle" | "focus" | "remind" | "pout" | "sleep"
    pub time_hhmm: Option<String>,
    pub threshold_min: Option<i64>,
    pub threshold_count: Option<i64>,
    pub threshold_days: Option<i64>,
    pub cooldown_min: i64,
    pub daily_cap: i64,
    pub template_vars: Vec<String>,
    pub required_vars: Vec<String>,
    pub supports_time: bool,
    pub supports_threshold_min: bool,
    pub supports_threshold_count: bool,
    pub supports_threshold_days: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ReminderRulePatch {
    pub enabled: Option<bool>,
    pub priority: Option<u8>,
    pub time_hhmm: Option<Option<String>>,
    pub threshold_min: Option<Option<i64>>,
    pub threshold_count: Option<Option<i64>>,
    pub threshold_days: Option<Option<i64>>,
    pub cooldown_min: Option<i64>,
    pub daily_cap: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderSettingsPayload {
    pub global: ReminderGlobalConfig,
    pub rules: Vec<ReminderRuleConfig>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredRuleOverride {
    enabled: Option<bool>,
    priority: Option<u8>,
    time_hhmm: Option<Option<String>>,
    threshold_min: Option<Option<i64>>,
    threshold_count: Option<Option<i64>>,
    threshold_days: Option<Option<i64>>,
    cooldown_min: Option<i64>,
    daily_cap: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredReminderConfig {
    #[serde(default)]
    global: ReminderGlobalConfig,
    #[serde(default)]
    overrides: BTreeMap<String, StoredRuleOverride>,
}

/// Unified event payload emitted on `vetrobox://reminder` and returned by test commands.
/// Backwards-compatible with v2.1 fields while carrying v2.2 rule metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderPayload {
    pub item_id: String,
    pub title: String,
    pub subtitle: String,
    pub tier: ReminderTier,
    pub agent: String,
    pub due_or_start: Option<i64>,
    pub has_detail: bool,
    #[serde(default)]
    pub is_overdue: bool,
    #[serde(default)]
    pub rule_id: String,
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub priority: u8,
    #[serde(default)]
    pub count: Option<i64>,
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub dedup_key: Option<String>,
    #[serde(default)]
    pub is_test: bool,
}

pub fn default_reminder_rules() -> Vec<ReminderRuleConfig> {
    let make = |rule_id: &str,
                label: &str,
                description: &str,
                kind: &str,
                priority: u8,
                mood: &str,
                time_hhmm: Option<&str>,
                threshold_min: Option<i64>,
                threshold_count: Option<i64>,
                threshold_days: Option<i64>,
                cooldown_min: i64,
                daily_cap: i64,
                supports_time: bool,
                supports_min: bool,
                supports_cnt: bool,
                supports_days: bool| {
        let cat = find_category_meta(rule_id);
        ReminderRuleConfig {
            rule_id: rule_id.to_string(),
            label: label.to_string(),
            description: description.to_string(),
            kind: kind.to_string(),
            enabled: true,
            priority,
            mood: mood.to_string(),
            time_hhmm: time_hhmm.map(str::to_string),
            threshold_min,
            threshold_count,
            threshold_days,
            cooldown_min,
            daily_cap,
            template_vars: cat.map(|c| c.vars.clone()).unwrap_or_default(),
            required_vars: cat.map(|c| c.required_vars.clone()).unwrap_or_default(),
            supports_time,
            supports_threshold_min: supports_min,
            supports_threshold_count: supports_cnt,
            supports_threshold_days: supports_days,
        }
    };

    vec![
        make(
            "before_due",
            "截止前提醒",
            "待办临近截止时提前弹出提醒（单任务未单独设定时使用默认提前分钟）",
            "conditional",
            2,
            "remind",
            None,
            Some(15),
            None,
            None,
            5,
            20,
            false,
            true,
            false,
            false,
        ),
        make(
            "due_or_overdue",
            "到期与逾期提醒",
            "待办到达截止时间或已逾期时提醒，多条同时逾期会自动合并",
            "conditional",
            1,
            "pout",
            None,
            None,
            None,
            None,
            30,
            10,
            false,
            false,
            false,
            false,
        ),
        make(
            "untimed_backlog",
            "不限时短任务积压",
            "待处理的不限时短任务达到阈值时轻声提醒，专注计时期间自动压低",
            "conditional",
            3,
            "remind",
            None,
            None,
            Some(5),
            None,
            240,
            2,
            false,
            false,
            true,
            false,
        ),
        make(
            "long_task_stale",
            "长期任务久未推进",
            "长期不限时任务超过设定天数未更新或未计时时提醒推进",
            "conditional",
            3,
            "pout",
            None,
            None,
            None,
            Some(3),
            360,
            2,
            false,
            false,
            false,
            true,
        ),
        make(
            "daily_evening_wrap",
            "每日任务晚间收尾",
            "晚间固定时间点核对当日尚未打卡的每日任务",
            "conditional",
            2,
            "remind",
            Some("21:00"),
            None,
            None,
            None,
            120,
            1,
            true,
            false,
            false,
            false,
        ),
        make(
            "bedtime_gentle",
            "睡前轻催",
            "临近作息时间温柔提醒收尾，准备休息",
            "conditional",
            3,
            "sleep",
            Some("22:30"),
            None,
            None,
            None,
            180,
            1,
            true,
            false,
            false,
            false,
        ),
        make(
            "bedtime_firm",
            "睡前强催",
            "深夜督促立刻停下手头工作去休息，避免熬夜",
            "conditional",
            1,
            "pout",
            Some("23:30"),
            None,
            None,
            None,
            180,
            1,
            true,
            false,
            false,
            false,
        ),
        make(
            "morning_briefing",
            "逻辑日首次简报",
            "每个逻辑日到达设定时间后汇总一次今日待办、每日与逾期概览",
            "conditional",
            2,
            "idle",
            Some("08:30"),
            None,
            None,
            None,
            720,
            1,
            true,
            false,
            false,
            false,
        ),
        make(
            "focus_too_long",
            "连续计时过久",
            "单段专注连续不中断超过设定分钟后提醒起身喝水歇一下",
            "conditional",
            2,
            "remind",
            None,
            Some(50),
            None,
            None,
            45,
            4,
            false,
            true,
            false,
            false,
        ),
        make(
            "all_clear_celebrate",
            "全部清空庆祝",
            "当日到期与每日任务全部清空且至少完成 1 项时送上庆祝",
            "conditional",
            2,
            "idle",
            None,
            None,
            None,
            None,
            360,
            1,
            false,
            false,
            false,
            false,
        ),
        make(
            "idle_chatter",
            "低频闲聊",
            "空闲且无其他打扰时偶尔冒个泡刷存在感，专注与安静档自动静默",
            "general",
            4,
            "idle",
            None,
            None,
            None,
            None,
            90,
            5,
            false,
            false,
            false,
            false,
        ),
        make(
            "module_signal",
            "子工作台信号",
            "控制已接入子工作台推送信号的桌宠气泡开关与上限",
            "conditional",
            2,
            "remind",
            None,
            None,
            None,
            None,
            5,
            20,
            false,
            false,
            false,
            false,
        ),
        make(
            "external_notify",
            "外部 AI 通知",
            "控制命令行 vb notify 外部非阻塞提醒的桌宠冒泡策略",
            "conditional",
            1,
            "remind",
            None,
            None,
            None,
            None,
            0,
            50,
            false,
            false,
            false,
            false,
        ),
        make(
            "sleep_wake_digest",
            "唤醒错峰摘要",
            "电脑休眠唤醒或时钟跳变后，将错过的多条提醒合并成一条摘要不刷屏",
            "conditional",
            2,
            "remind",
            None,
            None,
            None,
            None,
            10,
            6,
            false,
            false,
            false,
            false,
        ),
    ]
}

pub fn parse_hhmm_minutes(hhmm: &str) -> Option<u16> {
    if !validate_hhmm(hhmm) {
        return None;
    }
    let mut parts = hhmm.split(':');
    let h: u16 = parts.next()?.parse().ok()?;
    let m: u16 = parts.next()?.parse().ok()?;
    Some(h * 60 + m)
}

/// Check if `local_min` (0..1440) falls inside `[start_hhmm, end_hhmm)` (supports cross-midnight).
pub fn is_in_quiet_hours(local_min: u16, start_hhmm: &str, end_hhmm: &str) -> bool {
    let (Some(start), Some(end)) = (parse_hhmm_minutes(start_hhmm), parse_hhmm_minutes(end_hhmm)) else {
        return false;
    };
    if start == end {
        return false;
    }
    if start < end {
        local_min >= start && local_min < end
    } else {
        local_min >= start || local_min < end
    }
}

/// Minutes elapsed since logical-day rollover boundary (0..1440).
pub fn logical_minute_offset(local_min: u16, rollover_min: u16) -> u16 {
    (local_min + 1440 - (rollover_min % 1440)) % 1440
}

fn format_overdue_ago(overdue_ms: i64) -> String {
    let mins = (overdue_ms / 60_000).max(1);
    if mins < 60 {
        format!("{mins} 分钟")
    } else if mins < 1440 {
        let h = mins / 60;
        let rem = mins % 60;
        if rem == 0 {
            format!("{h} 小时")
        } else {
            format!("{h} 小时 {rem} 分")
        }
    } else {
        format!("{} 天", mins / 1440)
    }
}

fn validate_mood(mood: &str) -> Result<String> {
    crate::pack::validate_state_key(mood)
}

fn effective_limits(rule: &ReminderRuleConfig, intensity: ReminderIntensity) -> (i64, i64) {
    match intensity {
        ReminderIntensity::Quiet => (
            rule.cooldown_min.saturating_mul(2),
            ((rule.daily_cap + 1) / 2).max(1),
        ),
        ReminderIntensity::Moderate => (rule.cooldown_min, rule.daily_cap.max(1)),
        ReminderIntensity::Lively => (
            if rule.cooldown_min == 0 {
                0
            } else {
                ((rule.cooldown_min * 3) / 5).max(1)
            },
            ((rule.daily_cap * 3 + 1) / 2).clamp(1, 100),
        ),
    }
}

struct PendingCandidate {
    payload: ReminderPayload,
    dedup_keys: Vec<String>,
    rule_id: String,
    short_title: String,
}

impl Store {
    fn load_stored_reminder_config(&self) -> Result<StoredReminderConfig> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'reminder_config'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(serde_json::from_str::<StoredReminderConfig>(&s).unwrap_or_default()),
            None => Ok(StoredReminderConfig::default()),
        }
    }

    fn save_stored_reminder_config(&mut self, cfg: &StoredReminderConfig) -> Result<()> {
        let body = serde_json::to_string(cfg)?;
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES('reminder_config', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![body],
        )?;
        Ok(())
    }

    pub fn get_reminder_settings(&self) -> Result<ReminderSettingsPayload> {
        let stored = self.load_stored_reminder_config()?;
        let mut rules = default_reminder_rules();
        for rule in &mut rules {
            if let Some(ov) = stored.overrides.get(&rule.rule_id) {
                if let Some(v) = ov.enabled {
                    rule.enabled = v;
                }
                if let Some(v) = ov.priority {
                    rule.priority = v.clamp(1, 4);
                }
                if let Some(ref v) = ov.time_hhmm {
                    rule.time_hhmm = v.clone();
                }
                if let Some(v) = ov.threshold_min {
                    rule.threshold_min = v;
                }
                if let Some(v) = ov.threshold_count {
                    rule.threshold_count = v;
                }
                if let Some(v) = ov.threshold_days {
                    rule.threshold_days = v;
                }
                if let Some(v) = ov.cooldown_min {
                    rule.cooldown_min = v.clamp(0, 1440);
                }
                if let Some(v) = ov.daily_cap {
                    rule.daily_cap = v.clamp(1, 100);
                }
            }
        }
        Ok(ReminderSettingsPayload {
            global: stored.global,
            rules,
        })
    }

    pub fn update_reminder_global(
        &mut self,
        mut config: ReminderGlobalConfig,
    ) -> Result<ReminderGlobalConfig> {
        if !validate_hhmm(&config.quiet_hours_start) {
            return Err(VetroError::Validation(format!(
                "quiet_hours_start '{}' must be HH:MM",
                config.quiet_hours_start
            )));
        }
        if !validate_hhmm(&config.quiet_hours_end) {
            return Err(VetroError::Validation(format!(
                "quiet_hours_end '{}' must be HH:MM",
                config.quiet_hours_end
            )));
        }
        config.max_aggregate_items = config.max_aggregate_items.clamp(1, 20);
        let mut stored = self.load_stored_reminder_config()?;
        stored.global = config.clone();
        self.save_stored_reminder_config(&stored)?;
        Ok(config)
    }

    pub fn update_reminder_rule(
        &mut self,
        rule_id: &str,
        patch: ReminderRulePatch,
    ) -> Result<ReminderRuleConfig> {
        let rid = rule_id.trim();
        let base = default_reminder_rules()
            .into_iter()
            .find(|r| r.rule_id == rid)
            .ok_or_else(|| VetroError::NotFound(format!("reminder rule '{rid}'")))?;

        if let Some(p) = patch.priority {
            if !(1..=4).contains(&p) {
                return Err(VetroError::Validation("priority must be in 1..=4".into()));
            }
        }
        if let Some(ref hhmm_opt) = patch.time_hhmm {
            if !base.supports_time && hhmm_opt.is_some() {
                return Err(VetroError::Validation(format!(
                    "rule '{rid}' does not support time_hhmm"
                )));
            }
            if let Some(ref h) = hhmm_opt {
                if !validate_hhmm(h) {
                    return Err(VetroError::Validation(format!(
                        "time_hhmm '{h}' must be HH:MM"
                    )));
                }
            }
        }
        if let Some(Some(m)) = patch.threshold_min {
            if !base.supports_threshold_min {
                return Err(VetroError::Validation(format!(
                    "rule '{rid}' does not support threshold_min"
                )));
            }
            if !(1..=1440).contains(&m) {
                return Err(VetroError::Validation(
                    "threshold_min must be in 1..=1440".into(),
                ));
            }
        }
        if let Some(Some(c)) = patch.threshold_count {
            if !base.supports_threshold_count {
                return Err(VetroError::Validation(format!(
                    "rule '{rid}' does not support threshold_count"
                )));
            }
            if !(1..=100).contains(&c) {
                return Err(VetroError::Validation(
                    "threshold_count must be in 1..=100".into(),
                ));
            }
        }
        if let Some(Some(d)) = patch.threshold_days {
            if !base.supports_threshold_days {
                return Err(VetroError::Validation(format!(
                    "rule '{rid}' does not support threshold_days"
                )));
            }
            if !(1..=365).contains(&d) {
                return Err(VetroError::Validation(
                    "threshold_days must be in 1..=365".into(),
                ));
            }
        }
        if let Some(cd) = patch.cooldown_min {
            if !(0..=1440).contains(&cd) {
                return Err(VetroError::Validation(
                    "cooldown_min must be in 0..=1440".into(),
                ));
            }
        }
        if let Some(cap) = patch.daily_cap {
            if !(1..=100).contains(&cap) {
                return Err(VetroError::Validation(
                    "daily_cap must be in 1..=100".into(),
                ));
            }
        }

        let mut stored = self.load_stored_reminder_config()?;
        let ov = stored.overrides.entry(rid.to_string()).or_default();
        if let Some(v) = patch.enabled {
            ov.enabled = Some(v);
        }
        if let Some(v) = patch.priority {
            ov.priority = Some(v);
        }
        if let Some(v) = patch.time_hhmm {
            ov.time_hhmm = Some(v);
        }
        if let Some(v) = patch.threshold_min {
            ov.threshold_min = Some(v);
        }
        if let Some(v) = patch.threshold_count {
            ov.threshold_count = Some(v);
        }
        if let Some(v) = patch.threshold_days {
            ov.threshold_days = Some(v);
        }
        if let Some(v) = patch.cooldown_min {
            ov.cooldown_min = Some(v);
        }
        if let Some(v) = patch.daily_cap {
            ov.daily_cap = Some(v);
        }
        self.save_stored_reminder_config(&stored)?;

        self.get_reminder_settings()?
            .rules
            .into_iter()
            .find(|r| r.rule_id == rid)
            .ok_or_else(|| VetroError::NotFound(format!("reminder rule '{rid}'")))
    }

    pub fn reset_reminder_settings(&mut self) -> Result<ReminderSettingsPayload> {
        self.conn
            .execute("DELETE FROM meta WHERE key = 'reminder_config'", [])?;
        self.get_reminder_settings()
    }

    /// Gate check for external notifications (`vb notify`) & sub-workbench signals.
    pub fn should_deliver_external_alert(
        &self,
        rule_id: &str,
        level: &str,
        local_hour: u8,
        local_minute: u8,
    ) -> bool {
        let Ok(cfg) = self.get_reminder_settings() else {
            return true;
        };
        if cfg.global.paused_all {
            return false;
        }
        if let Some(rule) = cfg.rules.iter().find(|r| r.rule_id == rule_id) {
            if !rule.enabled {
                return false;
            }
        }
        let is_critical = level.eq_ignore_ascii_case("critical");
        let local_min = (local_hour as u16) * 60 + (local_minute as u16);
        if cfg.global.quiet_hours_enabled
            && is_in_quiet_hours(
                local_min,
                &cfg.global.quiet_hours_start,
                &cfg.global.quiet_hours_end,
            )
        {
            return is_critical && cfg.global.quiet_hours_allow_critical;
        }
        if cfg.global.intensity == ReminderIntensity::Quiet
            && rule_id == "module_signal"
            && level.eq_ignore_ascii_case("info")
        {
            return false;
        }
        true
    }

    fn get_rule_counter(&self, rule_id: &str, logical_date: &str) -> Result<(i64, i64)> {
        let row: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT fire_count, last_fired_at FROM reminder_rule_counters WHERE rule_id = ?1 AND logical_date = ?2",
                params![rule_id, logical_date],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row.unwrap_or((0, 0)))
    }

    fn record_rule_fire(&mut self, rule_id: &str, logical_date: &str, at_ms: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO reminder_rule_counters(rule_id, logical_date, fire_count, last_fired_at)
             VALUES(?1, ?2, 1, ?3)
             ON CONFLICT(rule_id, logical_date) DO UPDATE SET
                fire_count = fire_count + 1,
                last_fired_at = excluded.last_fired_at",
            params![rule_id, logical_date, at_ms],
        )?;
        Ok(())
    }

    fn is_dedup_key_dispatched(&self, key: &str) -> Result<bool> {
        let hit: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM reminder_dispatches WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(hit.is_some())
    }

    fn get_meta_i64(&self, key: &str) -> Result<Option<i64>> {
        let v: Option<String> = self
            .conn
            .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0))
            .optional()?;
        Ok(v.and_then(|s| s.parse::<i64>().ok()))
    }

    fn set_meta_i64(&mut self, key: &str, val: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, val.to_string()],
        )?;
        Ok(())
    }

    /// Build a live preview payload for `test_reminder_rule` (bypasses pause / quiet hours / dedup).
    pub fn build_test_reminder(
        &self,
        rule_id: &str,
        persona_id: Option<&str>,
    ) -> Result<ReminderPayload> {
        let settings = self.get_settings()?;
        let persona = persona_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&settings.active_pack_id);
        let cfg = self.get_reminder_settings()?;
        let rule = cfg
            .rules
            .iter()
            .find(|r| r.rule_id == rule_id.trim())
            .ok_or_else(|| VetroError::NotFound(format!("reminder rule '{}'", rule_id.trim())))?;
        let phrase = self.pick_phrase(persona, &rule.rule_id, now_ms() as u64)?;
        let vars = sample_vars_for_category(&rule.rule_id);
        let rendered = render_phrase_template(&phrase.text, &vars);
        Ok(ReminderPayload {
            item_id: String::new(),
            title: rule.label.clone(),
            subtitle: rendered,
            tier: ReminderTier::Bubble,
            agent: "vetrobox".to_string(),
            due_or_start: None,
            has_detail: false,
            is_overdue: rule.rule_id == "due_or_overdue",
            rule_id: rule.rule_id.clone(),
            mood: phrase.mood.clone(),
            priority: rule.priority,
            count: None,
            level: if rule.priority <= 1 {
                "warn".to_string()
            } else {
                "info".to_string()
            },
            dedup_key: None,
            is_test: true,
        })
    }

    /// Build a live preview payload for any phrase (by `phrase_id` or raw draft `text` + `category_id`).
    pub fn build_test_phrase_reminder(
        &self,
        phrase_id: Option<&str>,
        raw_text: Option<&str>,
        category_id: Option<&str>,
        mood_override: Option<&str>,
    ) -> Result<ReminderPayload> {
        let (cat_id, template_text, entry_mood) = if let Some(pid) = phrase_id.map(str::trim).filter(|s| !s.is_empty()) {
            let entry = self.get_phrase_by_id(pid)?;
            let text = match raw_text.map(str::trim).filter(|s| !s.is_empty()) {
                Some(draft) => {
                    let cat = find_category_meta(&entry.category_id)
                        .ok_or_else(|| VetroError::NotFound(entry.category_id.clone()))?;
                    validate_phrase_template(draft, cat)?
                }
                None => entry.text,
            };
            (entry.category_id, text, Some(entry.mood))
        } else {
            let cid = category_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("idle_chatter");
            let cat = find_category_meta(cid)
                .ok_or_else(|| VetroError::NotFound(format!("phrase category '{cid}'")))?;
            let draft = raw_text
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| VetroError::Validation("text or phrase_id is required".into()))?;
            let clean = validate_phrase_template(draft, cat)?;
            (cid.to_string(), clean, None)
        };
        let cat = find_category_meta(&cat_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{cat_id}'")))?;
        let mood = match mood_override.map(str::trim).filter(|s| !s.is_empty()) {
            Some(m) => validate_mood(m)?,
            None => match entry_mood {
                Some(em) => em,
                None => {
                    let persona = self
                        .get_settings()
                        .map(|s| s.active_pack_id)
                        .unwrap_or_else(|_| crate::phrases::DEFAULT_PERSONA_ID.to_string());
                    self.default_mood_for_persona_cat(&persona, &cat_id)
                }
            },
        };
        let vars = sample_vars_for_category(&cat_id);
        let rendered = render_phrase_template(&template_text, &vars);
        Ok(ReminderPayload {
            item_id: String::new(),
            title: cat.label.clone(),
            subtitle: rendered,
            tier: ReminderTier::Bubble,
            agent: "vetrobox".to_string(),
            due_or_start: None,
            has_detail: false,
            is_overdue: cat_id == "due_or_overdue",
            rule_id: cat_id,
            mood,
            priority: 2,
            count: None,
            level: "info".to_string(),
            dedup_key: None,
            is_test: true,
        })
    }

    /// Evaluate all reminder rules at current wall clock.
    pub fn evaluate_reminders(&mut self, prev_tick_ms: Option<i64>) -> Result<Vec<ReminderPayload>> {
        let now = now_ms();
        let local = Local::now();
        self.evaluate_reminders_at(now, local.hour() as u8, local.minute() as u8, prev_tick_ms)
    }

    /// Deterministic clock-injectable reminder evaluation tick.
    pub fn evaluate_reminders_at(
        &mut self,
        at_ms: i64,
        local_hour: u8,
        local_minute: u8,
        prev_tick_override: Option<i64>,
    ) -> Result<Vec<ReminderPayload>> {
        let app_cfg = self.get_settings()?;
        let rem_cfg = self.get_reminder_settings()?;
        let prev_tick = prev_tick_override.or(self.get_meta_i64("reminder_last_tick_ms")?);
        self.set_meta_i64("reminder_last_tick_ms", at_ms)?;

        if rem_cfg.global.paused_all {
            return Ok(Vec::new());
        }

        let local_min = (local_hour as u16) * 60 + (local_minute as u16);
        let rollover_min = (app_cfg.rollover_hour as u16) * 60 + (app_cfg.rollover_minute as u16);
        let cur_logical_min = logical_minute_offset(local_min, rollover_min);
        let logical_date =
            logical_date_for_ms(at_ms, app_cfg.rollover_hour, app_cfg.rollover_minute);
        let persona = app_cfg.active_pack_id.clone();

        // Quiet hours silence all scheduled automatic rules completely
        if rem_cfg.global.quiet_hours_enabled
            && is_in_quiet_hours(
                local_min,
                &rem_cfg.global.quiet_hours_start,
                &rem_cfg.global.quiet_hours_end,
            )
        {
            return Ok(Vec::new());
        }

        let is_wake = prev_tick.is_some_and(|p| {
            at_ms - p > SLEEP_GAP_THRESHOLD_MS || at_ms < p - CLOCK_BACKWARD_JUMP_MS
        });

        let active_focus = self.list_active_focus_at(at_ms)?;
        let has_running_focus = active_focus.iter().any(|s| s.paused_at.is_none());
        let focus_shield = has_running_focus && rem_cfg.global.focus_suppress_ambient;
        let intensity = rem_cfg.global.intensity;

        let rule_map: BTreeMap<String, ReminderRuleConfig> = rem_cfg
            .rules
            .into_iter()
            .map(|r| (r.rule_id.clone(), r))
            .collect();

        let rule_ready = |store: &Store, rule_id: &str| -> Result<Option<(&ReminderRuleConfig, i64)>> {
            let Some(rule) = rule_map.get(rule_id) else {
                return Ok(None);
            };
            if !rule.enabled {
                return Ok(None);
            }
            if intensity == ReminderIntensity::Quiet && rule.priority >= 3 {
                return Ok(None);
            }
            if focus_shield
                && matches!(
                    rule_id,
                    "idle_chatter" | "untimed_backlog" | "long_task_stale" | "morning_briefing"
                )
            {
                return Ok(None);
            }
            let (eff_cd, eff_cap) = effective_limits(rule, intensity);
            let (count, last_fired) = store.get_rule_counter(rule_id, &logical_date)?;
            if count >= eff_cap {
                return Ok(None);
            }
            if eff_cd > 0 && last_fired > 0 && at_ms - last_fired < eff_cd * 60_000 {
                return Ok(None);
            }
            Ok(Some((rule, count)))
        };

        let items = self.list_items(false)?;
        let daily_views = self.list_daily_views(&logical_date)?;
        let today_date = parse_date(&logical_date);
        let today_bit = today_date.map(weekday_bit).unwrap_or(127);
        let (today_start_ms, today_end_ms) =
            day_range_ms(&logical_date, app_cfg.rollover_hour, app_cfg.rollover_minute)
                .unwrap_or((at_ms - 86_400_000, at_ms + 86_400_000));

        let mut candidates: Vec<PendingCandidate> = Vec::new();
        let seed_base = (at_ms as u64) / 1000;

        // 1. before_due (deadline lead reminder, aggregates multiple items)
        if let Some((rule, _)) = rule_ready(self, "before_due")? {
            let default_lead = rule.threshold_min.unwrap_or(15).max(1);
            let mut matched = Vec::new();
            for it in &items {
                if it.is_daily
                    || it.time_kind != TimeKind::Todo
                    || it.reminder_tier == ReminderTier::None
                    || !matches!(it.status, ItemStatus::Pending | ItemStatus::InProgress)
                {
                    continue;
                }
                let Some(due) = it.due_at else { continue };
                if self.is_item_snoozed(&it.id, at_ms)? {
                    continue;
                }
                let lead_min = if it.remind_before_min > 0 {
                    it.remind_before_min
                } else {
                    default_lead
                };
                let diff = due - at_ms;
                if diff > 0 && diff <= lead_min * 60_000 {
                    let dk = format!("before_due:{logical_date}:{}:{due}", it.id);
                    if !self.is_dedup_key_dispatched(&dk)? {
                        let rem_min = ((diff + 59_999) / 60_000).max(1);
                        matched.push((it, due, rem_min, dk));
                    }
                }
            }
            if !matched.is_empty() {
                let first = matched[0].0;
                let count = matched.len() as i64;
                let keys: Vec<String> = matched.iter().map(|m| m.3.clone()).collect();
                let phrase = self.pick_phrase(&persona, "before_due", seed_base)?;
                let title_disp = if count > 1 {
                    format!("{} 等 {} 项", first.title, count)
                } else {
                    first.title.clone()
                };
                let rendered = render_phrase_template(
                    &phrase.text,
                    &[
                        ("title", title_disp.clone()),
                        ("minutes", matched[0].2.to_string()),
                    ],
                );
                candidates.push(PendingCandidate {
                    payload: ReminderPayload {
                        item_id: first.id.clone(),
                        title: title_disp.clone(),
                        subtitle: rendered,
                        tier: first.reminder_tier,
                        agent: first.source.agent.clone(),
                        due_or_start: Some(matched[0].1),
                        has_detail: first.has_detail,
                        is_overdue: false,
                        rule_id: "before_due".to_string(),
                        mood: phrase.mood.clone(),
                        priority: rule.priority,
                        count: if count > 1 { Some(count) } else { None },
                        level: "info".to_string(),
                        dedup_key: Some(keys[0].clone()),
                        is_test: false,
                    },
                    dedup_keys: keys,
                    rule_id: "before_due".to_string(),
                    short_title: title_disp,
                });
            }
        }

        // 2. due_or_overdue (at deadline or overdue, aggregates multiple)
        if let Some((rule, _)) = rule_ready(self, "due_or_overdue")? {
            let mut matched = Vec::new();
            for it in &items {
                if it.is_daily
                    || it.time_kind != TimeKind::Todo
                    || it.reminder_tier == ReminderTier::None
                    || !matches!(
                        it.status,
                        ItemStatus::Pending | ItemStatus::InProgress | ItemStatus::Overdue
                    )
                {
                    continue;
                }
                let Some(due) = it.due_at else { continue };
                if self.is_item_snoozed(&it.id, at_ms)? {
                    continue;
                }
                if due <= at_ms {
                    let dk = format!("due_or_overdue:{logical_date}:{}:{due}", it.id);
                    if !self.is_dedup_key_dispatched(&dk)? {
                        matched.push((it, due, at_ms - due, dk));
                    }
                }
            }
            if !matched.is_empty() {
                matched.sort_by_key(|m| m.1);
                let first = matched[0].0;
                let count = matched.len() as i64;
                let keys: Vec<String> = matched.iter().map(|m| m.3.clone()).collect();
                let ago = format_overdue_ago(matched[0].2);
                let title_disp = if count > 1 {
                    format!("{} 等 {} 项", first.title, count)
                } else {
                    first.title.clone()
                };
                let phrase = self.pick_phrase(&persona, "due_or_overdue", seed_base + 1)?;
                let rendered = render_phrase_template(
                    &phrase.text,
                    &[
                        ("title", title_disp.clone()),
                        ("ago", ago),
                        ("count", count.to_string()),
                    ],
                );
                candidates.push(PendingCandidate {
                    payload: ReminderPayload {
                        item_id: first.id.clone(),
                        title: title_disp.clone(),
                        subtitle: rendered,
                        tier: first.reminder_tier,
                        agent: first.source.agent.clone(),
                        due_or_start: Some(matched[0].1),
                        has_detail: first.has_detail,
                        is_overdue: true,
                        rule_id: "due_or_overdue".to_string(),
                        mood: phrase.mood.clone(),
                        priority: rule.priority,
                        count: if count > 1 { Some(count) } else { None },
                        level: "warn".to_string(),
                        dedup_key: Some(keys[0].clone()),
                        is_test: false,
                    },
                    dedup_keys: keys,
                    rule_id: "due_or_overdue".to_string(),
                    short_title: title_disp,
                });
            }
        }

        // 3. focus_too_long (continuous running focus segment >= threshold_min)
        if let Some((rule, _)) = rule_ready(self, "focus_too_long")? {
            let thresh_min = rule.threshold_min.unwrap_or(50).max(1);
            let thresh_ms = thresh_min * 60_000;
            for sess in active_focus.iter().filter(|s| s.paused_at.is_none()) {
                let seg_start: i64 = self
                    .conn
                    .query_row(
                        "SELECT started_at FROM focus_segments WHERE session_id = ?1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
                        params![sess.id],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(sess.started_at);
                let cont_ms = (at_ms - seg_start).max(0);
                if cont_ms >= thresh_ms {
                    let milestone = cont_ms / thresh_ms;
                    let dk = format!("focus_too_long:{logical_date}:{}:{milestone}", sess.id);
                    if !self.is_dedup_key_dispatched(&dk)? {
                        let item_title = sess
                            .item_id
                            .as_deref()
                            .and_then(|iid| items.iter().find(|i| i.id == iid))
                            .map(|i| i.title.clone())
                            .unwrap_or_else(|| "当前专注".to_string());
                        let mins = cont_ms / 60_000;
                        let phrase = self.pick_phrase(&persona, "focus_too_long", seed_base + 2)?;
                        let rendered = render_phrase_template(
                            &phrase.text,
                            &[("title", item_title.clone()), ("minutes", mins.to_string())],
                        );
                        candidates.push(PendingCandidate {
                            payload: ReminderPayload {
                                item_id: sess.item_id.clone().unwrap_or_default(),
                                title: item_title.clone(),
                                subtitle: rendered,
                                tier: ReminderTier::Bubble,
                                agent: "vetrobox".to_string(),
                                due_or_start: None,
                                has_detail: false,
                                is_overdue: false,
                                rule_id: "focus_too_long".to_string(),
                                mood: phrase.mood.clone(),
                                priority: rule.priority,
                                count: None,
                                level: "info".to_string(),
                                dedup_key: Some(dk.clone()),
                                is_test: false,
                            },
                            dedup_keys: vec![dk],
                            rule_id: "focus_too_long".to_string(),
                            short_title: format!("连续专注 {} 分钟", mins),
                        });
                        break;
                    }
                }
            }
        }

        // 4. untimed_backlog (short untimed pending tasks >= threshold_count)
        if let Some((rule, count_fired)) = rule_ready(self, "untimed_backlog")? {
            let thresh = rule.threshold_count.unwrap_or(5).max(1) as usize;
            let mut shorts = Vec::new();
            for i in &items {
                if !i.is_daily
                    && i.time_kind == TimeKind::Untimed
                    && i.effort == TaskEffort::Short
                    && matches!(i.status, ItemStatus::Pending | ItemStatus::InProgress)
                    && !self.is_item_snoozed(&i.id, at_ms)?
                {
                    shorts.push(i);
                }
            }
            if shorts.len() >= thresh {
                let dk = format!("untimed_backlog:{logical_date}:{count_fired}");
                if !self.is_dedup_key_dispatched(&dk)? {
                    let oldest = shorts[0];
                    let cnt = shorts.len() as i64;
                    let phrase = self.pick_phrase(&persona, "untimed_backlog", seed_base + 3)?;
                    let rendered = render_phrase_template(
                        &phrase.text,
                        &[("count", cnt.to_string()), ("title", oldest.title.clone())],
                    );
                    candidates.push(PendingCandidate {
                        payload: ReminderPayload {
                            item_id: oldest.id.clone(),
                            title: format!("不限时短任务积压 {cnt} 项"),
                            subtitle: rendered,
                            tier: ReminderTier::Bubble,
                            agent: "vetrobox".to_string(),
                            due_or_start: None,
                            has_detail: oldest.has_detail,
                            is_overdue: false,
                            rule_id: "untimed_backlog".to_string(),
                            mood: phrase.mood.clone(),
                            priority: rule.priority,
                            count: Some(cnt),
                            level: "info".to_string(),
                            dedup_key: Some(dk.clone()),
                            is_test: false,
                        },
                        dedup_keys: vec![dk],
                        rule_id: "untimed_backlog".to_string(),
                        short_title: format!("短任务积压 {cnt} 项"),
                    });
                }
            }
        }

        // 5. long_task_stale (long untimed tasks untouched >= threshold_days)
        if let Some((rule, _)) = rule_ready(self, "long_task_stale")? {
            let thresh_days = rule.threshold_days.unwrap_or(3).max(1);
            let thresh_ms = thresh_days * 86_400_000;
            let mut stales = Vec::new();
            for i in &items {
                if !i.is_daily
                    && i.time_kind == TimeKind::Untimed
                    && i.effort == TaskEffort::Long
                    && matches!(i.status, ItemStatus::Pending | ItemStatus::InProgress)
                    && (at_ms - i.updated_at) >= thresh_ms
                    && !active_focus
                        .iter()
                        .any(|s| s.item_id.as_deref() == Some(i.id.as_str()))
                    && !self.is_item_snoozed(&i.id, at_ms)?
                {
                    stales.push(i);
                }
            }
            stales.sort_by_key(|i| i.updated_at);
            if !stales.is_empty() {
                let oldest = stales[0];
                let dk = format!("long_task_stale:{logical_date}:{}", oldest.id);
                if !self.is_dedup_key_dispatched(&dk)? {
                    let days = ((at_ms - oldest.updated_at) / 86_400_000).max(thresh_days);
                    let cnt = stales.len() as i64;
                    let phrase = self.pick_phrase(&persona, "long_task_stale", seed_base + 4)?;
                    let rendered = render_phrase_template(
                        &phrase.text,
                        &[
                            ("title", oldest.title.clone()),
                            ("days", days.to_string()),
                            ("count", cnt.to_string()),
                        ],
                    );
                    candidates.push(PendingCandidate {
                        payload: ReminderPayload {
                            item_id: oldest.id.clone(),
                            title: oldest.title.clone(),
                            subtitle: rendered,
                            tier: ReminderTier::Bubble,
                            agent: oldest.source.agent.clone(),
                            due_or_start: None,
                            has_detail: oldest.has_detail,
                            is_overdue: false,
                            rule_id: "long_task_stale".to_string(),
                            mood: phrase.mood.clone(),
                            priority: rule.priority,
                            count: if cnt > 1 { Some(cnt) } else { None },
                            level: "info".to_string(),
                            dedup_key: Some(dk.clone()),
                            is_test: false,
                        },
                        dedup_keys: vec![dk],
                        rule_id: "long_task_stale".to_string(),
                        short_title: format!("「{}」{}天未推进", oldest.title, days),
                    });
                }
            }
        }

        // Helper for today's scheduled daily tasks
        let active_today_dailies: Vec<_> = daily_views
            .iter()
            .filter(|dv| {
                let mask = dv
                    .item
                    .recurrence
                    .as_ref()
                    .map(|r| r.weekday_mask)
                    .unwrap_or(127);
                (mask & today_bit) != 0
            })
            .collect();
        let pending_dailies: Vec<_> = active_today_dailies
            .iter()
            .filter(|dv| matches!(dv.occurrence.status, ItemStatus::Pending | ItemStatus::InProgress))
            .collect();

        // 6. morning_briefing (first briefing after time_hhmm in logical day)
        if let Some((rule, _)) = rule_ready(self, "morning_briefing")? {
            let target_min = rule
                .time_hhmm
                .as_deref()
                .and_then(parse_hhmm_minutes)
                .unwrap_or(8 * 60 + 30);
            if cur_logical_min >= logical_minute_offset(target_min, rollover_min) {
                let dk = format!("morning_briefing:{logical_date}");
                if !self.is_dedup_key_dispatched(&dk)? {
                    let todo_cnt = items
                        .iter()
                        .filter(|i| {
                            !i.is_daily
                                && i.time_kind == TimeKind::Todo
                                && matches!(i.status, ItemStatus::Pending | ItemStatus::InProgress)
                        })
                        .count() as i64;
                    let overdue_cnt = items
                        .iter()
                        .filter(|i| !i.is_daily && i.status == ItemStatus::Overdue)
                        .count() as i64;
                    let daily_cnt = pending_dailies.len() as i64;
                    if todo_cnt + overdue_cnt + daily_cnt > 0 {
                        let phrase = self.pick_phrase(&persona, "morning_briefing", seed_base + 5)?;
                        let rendered = render_phrase_template(
                            &phrase.text,
                            &[
                                ("todo_count", todo_cnt.to_string()),
                                ("daily_count", daily_cnt.to_string()),
                                ("overdue_count", overdue_cnt.to_string()),
                            ],
                        );
                        candidates.push(PendingCandidate {
                            payload: ReminderPayload {
                                item_id: String::new(),
                                title: "今日简报".to_string(),
                                subtitle: rendered,
                                tier: ReminderTier::Bubble,
                                agent: "vetrobox".to_string(),
                                due_or_start: None,
                                has_detail: false,
                                is_overdue: false,
                                rule_id: "morning_briefing".to_string(),
                                mood: phrase.mood.clone(),
                                priority: rule.priority,
                                count: Some(todo_cnt + daily_cnt + overdue_cnt),
                                level: "info".to_string(),
                                dedup_key: Some(dk.clone()),
                                is_test: false,
                            },
                            dedup_keys: vec![dk],
                            rule_id: "morning_briefing".to_string(),
                            short_title: "今日简报".to_string(),
                        });
                    }
                }
            }
        }

        // 7. daily_evening_wrap (unfinished daily items after evening time)
        if let Some((rule, _)) = rule_ready(self, "daily_evening_wrap")? {
            let target_min = rule
                .time_hhmm
                .as_deref()
                .and_then(parse_hhmm_minutes)
                .unwrap_or(21 * 60);
            let mut unsnoozed_dailies = Vec::new();
            for dv in &pending_dailies {
                if !self.is_item_snoozed(&dv.item.id, at_ms)? {
                    unsnoozed_dailies.push(*dv);
                }
            }
            if cur_logical_min >= logical_minute_offset(target_min, rollover_min)
                && !unsnoozed_dailies.is_empty()
            {
                let dk = format!("daily_evening_wrap:{logical_date}");
                if !self.is_dedup_key_dispatched(&dk)? {
                    let cnt = unsnoozed_dailies.len() as i64;
                    let first = &unsnoozed_dailies[0].item;
                    let phrase = self.pick_phrase(&persona, "daily_evening_wrap", seed_base + 6)?;
                    let rendered = render_phrase_template(
                        &phrase.text,
                        &[("count", cnt.to_string()), ("title", first.title.clone())],
                    );
                    candidates.push(PendingCandidate {
                        payload: ReminderPayload {
                            item_id: first.id.clone(),
                            title: format!("每日任务还剩 {cnt} 项"),
                            subtitle: rendered,
                            tier: ReminderTier::Bubble,
                            agent: "vetrobox".to_string(),
                            due_or_start: None,
                            has_detail: first.has_detail,
                            is_overdue: false,
                            rule_id: "daily_evening_wrap".to_string(),
                            mood: phrase.mood.clone(),
                            priority: rule.priority,
                            count: Some(cnt),
                            level: "info".to_string(),
                            dedup_key: Some(dk.clone()),
                            is_test: false,
                        },
                        dedup_keys: vec![dk],
                        rule_id: "daily_evening_wrap".to_string(),
                        short_title: format!("每日还剩 {cnt} 项"),
                    });
                }
            }
        }

        // 8. bedtime_gentle & 9. bedtime_firm
        let cur_hhmm = format!("{local_hour:02}:{local_minute:02}");
        let remaining_today_count: i64 = pending_dailies.len() as i64
            + items
                .iter()
                .filter(|i| {
                    !i.is_daily
                        && i.time_kind == TimeKind::Todo
                        && matches!(
                            i.status,
                            ItemStatus::Pending | ItemStatus::InProgress | ItemStatus::Overdue
                        )
                        && i.due_at.is_some_and(|d| d <= today_end_ms)
                })
                .count() as i64;

        let mut firm_triggered = false;
        if let Some((rule, _)) = rule_ready(self, "bedtime_firm")? {
            let target_min = rule
                .time_hhmm
                .as_deref()
                .and_then(parse_hhmm_minutes)
                .unwrap_or(23 * 60 + 30);
            if cur_logical_min >= logical_minute_offset(target_min, rollover_min) {
                let dk = format!("bedtime_firm:{logical_date}");
                if !self.is_dedup_key_dispatched(&dk)? {
                    let phrase = self.pick_phrase(&persona, "bedtime_firm", seed_base + 7)?;
                    let rendered =
                        render_phrase_template(&phrase.text, &[("time", cur_hhmm.clone())]);
                    candidates.push(PendingCandidate {
                        payload: ReminderPayload {
                            item_id: String::new(),
                            title: "该休息了".to_string(),
                            subtitle: rendered,
                            tier: ReminderTier::Bubble,
                            agent: "vetrobox".to_string(),
                            due_or_start: None,
                            has_detail: false,
                            is_overdue: false,
                            rule_id: "bedtime_firm".to_string(),
                            mood: phrase.mood.clone(),
                            priority: rule.priority,
                            count: None,
                            level: "warn".to_string(),
                            dedup_key: Some(dk.clone()),
                            is_test: false,
                        },
                        dedup_keys: vec![dk],
                        rule_id: "bedtime_firm".to_string(),
                        short_title: "睡前强催".to_string(),
                    });
                    firm_triggered = true;
                }
            }
        }
        if !firm_triggered {
            if let Some((rule, _)) = rule_ready(self, "bedtime_gentle")? {
                let target_min = rule
                    .time_hhmm
                    .as_deref()
                    .and_then(parse_hhmm_minutes)
                    .unwrap_or(22 * 60 + 30);
                if cur_logical_min >= logical_minute_offset(target_min, rollover_min) {
                    let dk = format!("bedtime_gentle:{logical_date}");
                    if !self.is_dedup_key_dispatched(&dk)? {
                        let phrase = self.pick_phrase(&persona, "bedtime_gentle", seed_base + 8)?;
                        let rendered = render_phrase_template(
                            &phrase.text,
                            &[
                                ("time", cur_hhmm.clone()),
                                ("count", remaining_today_count.to_string()),
                            ],
                        );
                        candidates.push(PendingCandidate {
                            payload: ReminderPayload {
                                item_id: String::new(),
                                title: "准备收尾休息".to_string(),
                                subtitle: rendered,
                                tier: ReminderTier::Bubble,
                                agent: "vetrobox".to_string(),
                                due_or_start: None,
                                has_detail: false,
                                is_overdue: false,
                                rule_id: "bedtime_gentle".to_string(),
                                mood: phrase.mood.clone(),
                                priority: rule.priority,
                                count: Some(remaining_today_count),
                                level: "info".to_string(),
                                dedup_key: Some(dk.clone()),
                                is_test: false,
                            },
                            dedup_keys: vec![dk],
                            rule_id: "bedtime_gentle".to_string(),
                            short_title: "睡前轻催".to_string(),
                        });
                    }
                }
            }
        }

        // 10. all_clear_celebrate (all today's due todos & dailies cleared, >=1 completed today)
        if let Some((rule, _)) = rule_ready(self, "all_clear_celebrate")? {
            let done_todos_today = items
                .iter()
                .filter(|i| {
                    !i.is_daily
                        && i.status == ItemStatus::Completed
                        && i.completed_at
                            .is_some_and(|c| c >= today_start_ms && c < today_end_ms)
                })
                .count() as i64;
            let done_dailies_today = active_today_dailies
                .iter()
                .filter(|dv| dv.occurrence.status == ItemStatus::Completed)
                .count() as i64;
            let completed_today = done_todos_today + done_dailies_today;
            if completed_today >= 1 && remaining_today_count == 0 {
                let dk = format!("all_clear_celebrate:{logical_date}");
                if !self.is_dedup_key_dispatched(&dk)? {
                    let phrase = self.pick_phrase(&persona, "all_clear_celebrate", seed_base + 9)?;
                    let rendered = render_phrase_template(
                        &phrase.text,
                        &[("count", completed_today.to_string())],
                    );
                    candidates.push(PendingCandidate {
                        payload: ReminderPayload {
                            item_id: String::new(),
                            title: "今日全部清空".to_string(),
                            subtitle: rendered,
                            tier: ReminderTier::Bubble,
                            agent: "vetrobox".to_string(),
                            due_or_start: None,
                            has_detail: false,
                            is_overdue: false,
                            rule_id: "all_clear_celebrate".to_string(),
                            mood: phrase.mood.clone(),
                            priority: rule.priority,
                            count: Some(completed_today),
                            level: "info".to_string(),
                            dedup_key: Some(dk.clone()),
                            is_test: false,
                        },
                        dedup_keys: vec![dk],
                        rule_id: "all_clear_celebrate".to_string(),
                        short_title: "今日全部清空".to_string(),
                    });
                }
            }
        }

        // 11. idle_chatter (only when no other candidate fired and enough quiet time elapsed)
        if candidates.is_empty() && !is_wake {
            if let Some((rule, count_fired)) = rule_ready(self, "idle_chatter")? {
                let (eff_cd, _) = effective_limits(rule, intensity);
                let last_any = match self.get_meta_i64("reminder_last_any_dispatch_ms")? {
                    Some(ts) => ts,
                    None => {
                        self.set_meta_i64("reminder_last_any_dispatch_ms", at_ms)?;
                        at_ms
                    }
                };
                if eff_cd == 0 || (at_ms - last_any) >= eff_cd * 60_000 {
                    let dk = format!("idle_chatter:{logical_date}:{count_fired}");
                    if !self.is_dedup_key_dispatched(&dk)? {
                        let phrase = self.pick_phrase(&persona, "idle_chatter", seed_base + 10)?;
                        candidates.push(PendingCandidate {
                            payload: ReminderPayload {
                                item_id: String::new(),
                                title: String::new(),
                                subtitle: phrase.text,
                                tier: ReminderTier::Bubble,
                                agent: "vetrobox".to_string(),
                                due_or_start: None,
                                has_detail: false,
                                is_overdue: false,
                                rule_id: "idle_chatter".to_string(),
                                mood: phrase.mood.clone(),
                                priority: rule.priority,
                                count: None,
                                level: "info".to_string(),
                                dedup_key: Some(dk.clone()),
                                is_test: false,
                            },
                            dedup_keys: vec![dk],
                            rule_id: "idle_chatter".to_string(),
                            short_title: "闲聊".to_string(),
                        });
                    }
                }
            }
        }

        if candidates.is_empty() {
            return Ok(Vec::new());
        }

        candidates.sort_by(|a, b| {
            a.payload
                .priority
                .cmp(&b.payload.priority)
                .then_with(|| a.rule_id.cmp(&b.rule_id))
        });

        // Sleep/wake or clock-jump coalescing: merge >=2 missed reminders into ONE clean digest
        let digest_enabled = rule_map
            .get("sleep_wake_digest")
            .map(|r| r.enabled)
            .unwrap_or(true);
        if is_wake && digest_enabled && candidates.len() >= 2 {
            // Commit all coalesced candidates so they don't immediately re-fire individually next tick
            for cand in &candidates {
                for dk in &cand.dedup_keys {
                    let _ = self.mark_reminder_dispatched_at(dk, at_ms)?;
                }
                self.record_rule_fire(&cand.rule_id, &logical_date, at_ms)?;
            }
            self.set_meta_i64("reminder_last_any_dispatch_ms", at_ms)?;

            let total = candidates.len() as i64;
            let top_n = rem_cfg.global.max_aggregate_items.clamp(1, 5) as usize;
            let titles: Vec<String> = candidates
                .iter()
                .take(top_n)
                .map(|c| c.short_title.clone())
                .collect();
            let summary = if candidates.len() > top_n {
                format!("{} 等 {} 项", titles.join("、"), total)
            } else {
                titles.join("、")
            };
            let min_prio = candidates
                .iter()
                .map(|c| c.payload.priority)
                .min()
                .unwrap_or(2);
            let phrase = self.pick_phrase(&persona, "sleep_wake_digest", seed_base + 11)?;
            let rendered = render_phrase_template(
                &phrase.text,
                &[("count", total.to_string()), ("summary", summary)],
            );
            let dk = format!("sleep_wake_digest:{logical_date}:{}", at_ms / 60_000);
            let _ = self.mark_reminder_dispatched_at(&dk, at_ms)?;
            self.record_rule_fire("sleep_wake_digest", &logical_date, at_ms)?;
            return Ok(vec![ReminderPayload {
                item_id: candidates[0].payload.item_id.clone(),
                title: format!("汇总 {total} 条错过提醒"),
                subtitle: rendered,
                tier: ReminderTier::Bubble,
                agent: "vetrobox".to_string(),
                due_or_start: candidates[0].payload.due_or_start,
                has_detail: false,
                is_overdue: candidates.iter().any(|c| c.payload.is_overdue),
                rule_id: "sleep_wake_digest".to_string(),
                mood: phrase.mood.clone(),
                priority: min_prio,
                count: Some(total),
                level: if min_prio <= 1 {
                    "warn".to_string()
                } else {
                    "info".to_string()
                },
                dedup_key: Some(dk),
                is_test: false,
            }]);
        }

        // Anti-spam pacing: emit AT MOST ONE highest-priority alert per normal tick,
        // and enforce a 90s inter-alert cooldown for non-P1 alerts so opening the app
        // or hitting a clock boundary NEVER bursts multiple popups back-to-back.
        let top = candidates.remove(0);
        if top.payload.priority >= 2 {
            if let Some(last_any) = self.get_meta_i64("reminder_last_any_dispatch_ms")? {
                if at_ms >= last_any && (at_ms - last_any) < 90_000 {
                    return Ok(Vec::new());
                }
            }
        }
        for dk in &top.dedup_keys {
            let _ = self.mark_reminder_dispatched_at(dk, at_ms)?;
        }
        self.record_rule_fire(&top.rule_id, &logical_date, at_ms)?;
        self.set_meta_i64("reminder_last_any_dispatch_ms", at_ms)?;

        Ok(vec![top.payload])
    }

    pub fn set_item_reminder_snooze(&mut self, item_id: &str, until_ms: i64) -> Result<()> {
        let key = format!("item_snooze:{item_id}");
        self.conn.execute(
            "INSERT INTO reminder_dispatches(key, dispatched_at) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET dispatched_at = excluded.dispatched_at",
            params![key, until_ms],
        )?;
        Ok(())
    }

    pub fn is_item_snoozed(&self, item_id: &str, at_ms: i64) -> Result<bool> {
        let key = format!("item_snooze:{item_id}");
        let until: Option<i64> = self
            .conn
            .query_row(
                "SELECT dispatched_at FROM reminder_dispatches WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(until.is_some_and(|u| at_ms < u))
    }

    pub fn mark_reminder_dispatched_at(&mut self, key: &str, at_ms: i64) -> Result<bool> {
        let changed = self.conn.execute(
            "INSERT OR IGNORE INTO reminder_dispatches(key, dispatched_at) VALUES(?1, ?2)",
            params![key, at_ms],
        )?;
        Ok(changed > 0)
    }
}
