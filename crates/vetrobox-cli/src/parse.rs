use chrono::{Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use vetrobox_core::time_util::{format_local_hm, now_ms};
use vetrobox_core::*;

pub fn parse_flexible_dt(raw: &str) -> Result<i64> {
    let s = raw.trim();
    let lower = s.to_lowercase();
    if lower == "now" || s == "现在" {
        return Ok(now_ms());
    }
    // Relative offsets: +30m, +3h, +2d (must be strictly positive)
    if let Some(rest) = lower.strip_prefix('+') {
        if rest.len() >= 2 {
            let (num_s, unit) = rest.split_at(rest.len() - 1);
            if let Ok(n) = num_s.parse::<i64>() {
                if n <= 0 {
                    return Err(VetroError::Validation(format!(
                        "relative datetime offset must be positive: '{raw}'"
                    )));
                }
                let delta_ms = match unit {
                    "m" => n.checked_mul(60_000),
                    "h" => n.checked_mul(3_600_000),
                    "d" => n.checked_mul(86_400_000),
                    _ => None,
                };
                if let Some(d) = delta_ms {
                    return Ok(now_ms() + d);
                }
            }
        }
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Ok(dt.timestamp_millis());
    }
    if let Ok(ms) = s.parse::<i64>() {
        return Ok(ms);
    }
    let today = Local::now().date_naive();
    if let Some(rest) = lower.strip_prefix("tomorrow ").or_else(|| s.strip_prefix("明天 ")) {
        let t = NaiveTime::parse_from_str(rest.trim(), "%H:%M")
            .map_err(|_| VetroError::Validation(format!("invalid time: {raw}")))?;
        let naive = (today + Duration::days(1)).and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    if let Some(rest) = lower.strip_prefix("today ").or_else(|| s.strip_prefix("今天 ")) {
        let t = NaiveTime::parse_from_str(rest.trim(), "%H:%M")
            .map_err(|_| VetroError::Validation(format!("invalid time: {raw}")))?;
        let naive = today.and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    if let Ok(t) = NaiveTime::parse_from_str(s, "%H:%M") {
        let naive = today.and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(s, fmt) {
            return Local
                .from_local_datetime(&naive)
                .earliest()
                .map(|d| d.timestamp_millis())
                .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let naive = d.and_hms_opt(23, 59, 0).unwrap();
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    Err(VetroError::Validation(format!(
        "cannot parse datetime '{raw}' (expected 'now', '+3h', '+2d', HH:MM, 'tomorrow HH:MM', 'YYYY-MM-DD HH:MM', or RFC3339)"
    )))
}

pub fn parse_weekday_mask(raw: &str) -> Result<u8> {
    let low = raw.trim().to_lowercase();
    if low == "everyday" || low == "daily" || low == "all" || low == "每天" {
        return Ok(127);
    }
    if low == "weekdays" || low == "weekday" || low == "workdays" || low == "工作日" {
        return Ok(0b001_1111);
    }
    if low == "weekends" || low == "weekend" || low == "周末" {
        return Ok(0b110_0000);
    }
    let mut mask = 0u8;
    for part in low.split(',') {
        let bit = match part.trim() {
            "mon" | "1" | "周一" => 1,
            "tue" | "2" | "周二" => 2,
            "wed" | "3" | "周三" => 4,
            "thu" | "4" | "周四" => 8,
            "fri" | "5" | "周五" => 16,
            "sat" | "6" | "周六" => 32,
            "sun" | "7" | "0" | "周日" => 64,
            other => {
                return Err(VetroError::Validation(format!("unknown weekday '{other}'")));
            }
        };
        mask |= bit;
    }
    if mask == 0 {
        return Err(VetroError::Validation("weekday mask cannot be empty".into()));
    }
    Ok(mask)
}

pub fn short_tail_id(id: &str) -> &str {
    let n = id.len();
    if n >= 8 {
        &id[n - 8..]
    } else {
        id
    }
}

pub fn print_item_line(it: &Item) {
    let sid = short_tail_id(&it.id);
    let badge = if it.is_daily {
        format!(
            "每日 {}",
            it.recurrence
                .as_ref()
                .and_then(|r| r.start_hhmm.as_deref())
                .unwrap_or("随时")
        )
    } else {
        match it.time_kind {
            TimeKind::Todo => {
                let s = it.start_at.map(format_local_hm).unwrap_or_default();
                let d = it.due_at.map(format_local_hm).unwrap_or_default();
                format!("{s}→{d}")
            }
            TimeKind::Untimed => match it.effort {
                TaskEffort::Long => "不限时·长期".to_string(),
                TaskEffort::Short => "不限时·短期".to_string(),
            },
        }
    };
    let detail_mark = if it.has_detail { " [详情]" } else { "" };
    println!(
        "{sid}  [{:<11}]  {:<18}  @{:<10}  {}{}",
        it.status.as_str(),
        badge,
        it.source.agent,
        it.title,
        detail_mark
    );
}


pub fn parse_cli_signal_actions(raw_list: &[String]) -> Result<Vec<SignalAction>> {
    let mut out = Vec::new();
    for (idx, item) in raw_list.iter().enumerate() {
        let Some((label, spec)) = item.split_once('|') else {
            return Err(VetroError::Validation(format!(
                "invalid --action '{item}' (expected 'Label|type' or 'Label|type:target')"
            )));
        };
        let (type_s, target_opt) = match spec.split_once(':') {
            Some((t, tgt)) => (t.trim(), Some(tgt.trim().to_string())),
            None => (spec.trim(), None),
        };
        let action_type = SignalActionType::parse(type_s)?;
        let minutes = if action_type == SignalActionType::Snooze {
            target_opt.as_deref().and_then(|s| s.parse::<i64>().ok())
        } else {
            None
        };
        out.push(SignalAction {
            id: format!("act-{}", idx + 1),
            label: label.trim().to_string(),
            style: if idx == 0 { "primary" } else { "subtle" }.to_string(),
            action_type,
            target: if action_type == SignalActionType::Snooze {
                None
            } else {
                target_opt
            },
            minutes,
            payload: None,
        });
    }
    Ok(out)
}

