use crate::models::{CreateItemInput, Item, Priority, ReminderTier, Result, SourceAnchor, TaskEffort, TimeKind, VetroError};
use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};

fn escape_ics(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        .replace('\n', "\\n")
}

fn unescape_ics(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some(',') => out.push(','),
                Some(';') => out.push(';'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Fold lines per RFC 5545 (<= 75 octets) without splitting UTF-8 codepoints.
fn fold_line(line: &str) -> String {
    if line.len() <= 75 {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + 16);
    let mut cur_bytes = 0usize;
    let mut first = true;
    for ch in line.chars() {
        let clen = ch.len_utf8();
        let limit = if first { 75 } else { 74 };
        if cur_bytes + clen > limit && cur_bytes > 0 {
            out.push_str("\r\n ");
            cur_bytes = 0;
            first = false;
        }
        out.push(ch);
        cur_bytes += clen;
    }
    out
}

fn fmt_utc_ics(epoch_ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(epoch_ms)
        .unwrap_or_else(Utc::now)
        .format("%Y%m%dT%H%M%SZ")
        .to_string()
}

pub fn export_ics(items: &[Item]) -> String {
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//WhiteBox//VetroBox 0.1//EN".to_string(),
        "CALSCALE:GREGORIAN".to_string(),
        "X-WR-CALNAME:VetroBox".to_string(),
    ];
    let stamp = fmt_utc_ics(Utc::now().timestamp_millis());
    for it in items {
        if it.deleted_at.is_some() {
            continue;
        }
        let is_event = !it.is_daily && it.time_kind == TimeKind::Todo && it.start_at.is_some() && it.due_at.is_some();
        let kind_tag = if is_event { "VEVENT" } else { "VTODO" };
        lines.push(format!("BEGIN:{kind_tag}"));
        lines.push(fold_line(&format!("UID:{}@vetrobox.local", it.id)));
        lines.push(format!("DTSTAMP:{stamp}"));
        lines.push(fold_line(&format!("SUMMARY:{}", escape_ics(&it.title))));
        if let Some(st) = it.start_at {
            lines.push(format!("DTSTART:{}", fmt_utc_ics(st)));
        }
        if is_event {
            let end_ms = it.due_at.or(it.end_at).unwrap_or_else(|| {
                it.start_at.unwrap_or(0) + it.planned_min.unwrap_or(60) * 60_000
            });
            lines.push(format!("DTEND:{}", fmt_utc_ics(end_ms)));
        } else if let Some(due) = it.due_at {
            lines.push(format!("DUE:{}", fmt_utc_ics(due)));
        }
        if let Some(pb) = &it.playbook {
            if !pb.summary_md.trim().is_empty() {
                lines.push(fold_line(&format!("DESCRIPTION:{}", escape_ics(&pb.summary_md))));
            }
        }
        if !it.tags.is_empty() {
            let cats = it.tags.iter().map(|t| escape_ics(t)).collect::<Vec<_>>().join(",");
            lines.push(fold_line(&format!("CATEGORIES:{cats}")));
        }
        lines.push(format!("X-VETROBOX-KIND:{}", it.time_kind.as_str()));
        lines.push(format!("X-VETROBOX-AGENT:{}", escape_ics(&it.source.agent)));
        lines.push(format!("END:{kind_tag}"));
    }
    lines.push("END:VCALENDAR".to_string());
    lines.join("\r\n") + "\r\n"
}

fn parse_ics_dt(raw: &str) -> Option<i64> {
    let val = raw.trim();
    if let Ok(naive) = NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M%SZ") {
        return Some(Utc.from_utc_datetime(&naive).timestamp_millis());
    }
    if let Ok(naive) = NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M%S") {
        return chrono::Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis());
    }
    if let Ok(d) = NaiveDate::parse_from_str(val, "%Y%m%d") {
        let naive = d.and_hms_opt(9, 0, 0)?;
        return chrono::Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|dt| dt.timestamp_millis());
    }
    None
}

pub fn parse_ics(content: &str) -> Result<Vec<CreateItemInput>> {
    // Unfold RFC 5545 folded lines (\r\n + space/tab or \n + space/tab)
    let normalized = content.replace("\r\n", "\n");
    let mut unfolded: Vec<String> = Vec::new();
    for line in normalized.lines() {
        if let Some(rest) = line.strip_prefix(' ').or_else(|| line.strip_prefix('\t')) {
            if let Some(prev) = unfolded.last_mut() {
                prev.push_str(rest);
                continue;
            }
        }
        unfolded.push(line.to_string());
    }

    let mut out = Vec::new();
    let mut in_block = false;
    let mut is_event = false;
    let mut title = String::new();
    let mut desc = String::new();
    let mut start_at: Option<i64> = None;
    let mut end_at: Option<i64> = None;
    let mut due_at: Option<i64> = None;
    let mut tags: Vec<String> = Vec::new();
    let mut explicit_kind: Option<TimeKind> = None;

    for line in unfolded {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") || trimmed.eq_ignore_ascii_case("BEGIN:VTODO") {
            in_block = true;
            is_event = trimmed.eq_ignore_ascii_case("BEGIN:VEVENT");
            title.clear();
            desc.clear();
            start_at = None;
            end_at = None;
            due_at = None;
            tags.clear();
            explicit_kind = None;
            continue;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") || trimmed.eq_ignore_ascii_case("END:VTODO") {
            if in_block && !title.trim().is_empty() {
                let effective_due = due_at.or(end_at);
                let kind = explicit_kind.unwrap_or_else(|| {
                    if is_event || effective_due.is_some() {
                        TimeKind::Todo
                    } else {
                        TimeKind::Untimed
                    }
                });
                let (clean_start, clean_due) = if kind == TimeKind::Todo {
                    let s = start_at.unwrap_or_else(|| Utc::now().timestamp_millis());
                    let d = match effective_due {
                        Some(dd) if dd > s => dd,
                        _ => s + 60 * 60_000,
                    };
                    (Some(s), Some(d))
                } else {
                    (start_at, None)
                };
                let playbook = if desc.trim().is_empty() {
                    None
                } else {
                    Some(crate::models::ActionPlaybook {
                        summary_md: desc.trim().to_string(),
                        ..Default::default()
                    })
                };
                out.push(CreateItemInput {
                    title: title.trim().to_string(),
                    time_kind: Some(kind),
                    effort: Some(TaskEffort::Short),
                    priority: Some(Priority::Normal),
                    tags: if tags.is_empty() { None } else { Some(tags.clone()) },
                    start_at: clean_start,
                    end_at: None,
                    due_at: clean_due,
                    reminder_tier: Some(ReminderTier::Bubble),
                    source: Some(SourceAnchor {
                        agent: "ics-import".to_string(),
                        ..Default::default()
                    }),
                    playbook,
                    ..Default::default()
                });
            }
            in_block = false;
            continue;
        }
        if !in_block {
            continue;
        }
        let Some((left, right)) = line.split_once(':') else {
            continue;
        };
        let prop = left.split(';').next().unwrap_or("").to_ascii_uppercase();
        match prop.as_str() {
            "SUMMARY" => title = unescape_ics(right),
            "DESCRIPTION" => desc = unescape_ics(right),
            "DTSTART" => start_at = parse_ics_dt(right),
            "DTEND" => end_at = parse_ics_dt(right),
            "DUE" => due_at = parse_ics_dt(right),
            "CATEGORIES" => {
                tags = right
                    .split(',')
                    .map(|s| unescape_ics(s.trim()))
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            "X-VETROBOX-KIND" => {
                explicit_kind = TimeKind::parse(right.trim()).ok();
            }
            _ => {}
        }
    }

    if out.is_empty() && !content.contains("BEGIN:VCALENDAR") {
        return Err(VetroError::Validation("not a valid ICS calendar file".to_string()));
    }
    Ok(out)
}
