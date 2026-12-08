use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc};

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

/// Compute the user's logical calendar date (`YYYY-MM-DD`) given a UTC epoch ms and
/// rollover boundary (e.g. `03:00` local time).
///
/// Example with rollover 03:00:
/// - `2026-12-06 02:59:59` local -> logical date `2026-12-05`
/// - `2026-12-06 03:00:00` local -> logical date `2026-12-06`
pub fn logical_date_for_ms(epoch_ms: i64, rollover_hour: u8, rollover_minute: u8) -> String {
    let dt_utc = chrono::DateTime::<Utc>::from_timestamp_millis(epoch_ms)
        .unwrap_or_else(Utc::now);
    let local = dt_utc.with_timezone(&Local);
    logical_date_for_local_parts(
        local.date_naive(),
        local.hour(),
        local.minute(),
        rollover_hour,
        rollover_minute,
    )
}

/// Deterministic helper accepting an explicit offset in seconds (used heavily in tests).
pub fn logical_date_for_ms_offset(
    epoch_ms: i64,
    offset_sec: i32,
    rollover_hour: u8,
    rollover_minute: u8,
) -> String {
    let tz = chrono::FixedOffset::east_opt(offset_sec)
        .unwrap_or_else(|| chrono::FixedOffset::east_opt(0).unwrap());
    let dt_utc = chrono::DateTime::<Utc>::from_timestamp_millis(epoch_ms)
        .unwrap_or_else(Utc::now);
    let dt = dt_utc.with_timezone(&tz);
    logical_date_for_local_parts(
        dt.date_naive(),
        dt.hour(),
        dt.minute(),
        rollover_hour,
        rollover_minute,
    )
}

pub fn logical_date_for_local_parts(
    date: NaiveDate,
    hour: u32,
    minute: u32,
    rollover_hour: u8,
    rollover_minute: u8,
) -> String {
    let current_mins = hour * 60 + minute;
    let boundary_mins = (rollover_hour as u32) * 60 + (rollover_minute as u32);
    let logical = if current_mins < boundary_mins {
        date - Duration::days(1)
    } else {
        date
    };
    logical.format("%Y-%m-%d").to_string()
}

pub fn weekday_bit(date: NaiveDate) -> u8 {
    // Monday = 0 -> bit 0 (1), Sunday = 6 -> bit 6 (64)
    1u8 << date.weekday().num_days_from_monday()
}

pub fn parse_date(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

pub fn day_range_ms(date_str: &str, rollover_hour: u8, rollover_minute: u8) -> Option<(i64, i64)> {
    let d = parse_date(date_str)?;
    let start_naive = d.and_hms_opt(rollover_hour as u32, rollover_minute as u32, 0)?;
    let end_naive = (d + Duration::days(1)).and_hms_opt(rollover_hour as u32, rollover_minute as u32, 0)?;
    let start_dt = Local.from_local_datetime(&start_naive).earliest()?;
    let end_dt = Local.from_local_datetime(&end_naive).earliest()?;
    Some((start_dt.timestamp_millis(), end_dt.timestamp_millis()))
}

pub fn validate_hhmm(s: &str) -> bool {
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 2 || parts[0].len() != 2 || parts[1].len() != 2 {
        return false;
    }
    match (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
        (Ok(h), Ok(m)) => h <= 23 && m <= 59,
        _ => false,
    }
}

pub fn format_local_hm(epoch_ms: i64) -> String {
    let dt = chrono::DateTime::<Utc>::from_timestamp_millis(epoch_ms)
        .unwrap_or_else(Utc::now)
        .with_timezone(&Local);
    dt.format("%m-%d %H:%M").to_string()
}
