use super::{new_id, Store};
use crate::models::*;
use crate::time_util::now_ms;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;

/// Merge overlapping or adjacent half-open millisecond intervals `[start, end)`.
pub fn merge_intervals_ms(intervals: &[(i64, i64)]) -> Vec<(i64, i64)> {
    let mut valid: Vec<(i64, i64)> = intervals
        .iter()
        .copied()
        .filter(|(s, e)| *e > *s)
        .collect();
    if valid.is_empty() {
        return Vec::new();
    }
    valid.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(valid.len());
    let mut cur = valid[0];
    for (s, e) in valid.into_iter().skip(1) {
        if s <= cur.1 {
            if e > cur.1 {
                cur.1 = e;
            }
        } else {
            merged.push(cur);
            cur = (s, e);
        }
    }
    merged.push(cur);
    merged
}

/// Compute exact de-overlapped total duration in milliseconds across intervals.
pub fn union_duration_ms(intervals: &[(i64, i64)]) -> i64 {
    merge_intervals_ms(intervals)
        .into_iter()
        .fold(0i64, |acc, (s, e)| acc.saturating_add(e.saturating_sub(s)))
}

fn row_to_focus(r: &Row<'_>) -> rusqlite::Result<FocusSession> {
    Ok(FocusSession {
        id: r.get("id")?,
        item_id: r.get("item_id")?,
        occurrence_id: r.get("occurrence_id")?,
        mode: r.get("mode")?,
        target_min: r.get("target_min")?,
        started_at: r.get("started_at")?,
        ended_at: r.get("ended_at")?,
        paused_at: r.get("paused_at").unwrap_or(None),
        paused_total_ms: r.get("paused_total_ms").unwrap_or(0),
        elapsed_sec: r.get("elapsed_sec")?,
        completed: r.get::<_, i64>("completed")? != 0,
        note: r.get("note")?,
    })
}

fn with_live_elapsed(mut s: FocusSession, at_ms: i64) -> FocusSession {
    if s.ended_at.is_none() {
        s.elapsed_sec = s.active_elapsed_ms(at_ms) / 1000;
    }
    s
}

/// Atomically settle all active focus sessions bound to `item_id` inside an existing transaction.
pub(super) fn settle_focus_for_item_in_tx(
    tx: &Connection,
    item_id: &str,
    completed: bool,
    note: Option<&str>,
    at_ms: i64,
) -> Result<usize> {
    let mut stmt = tx.prepare(
        "SELECT * FROM focus_sessions WHERE ended_at IS NULL AND item_id = ?1",
    )?;
    let actives: Vec<FocusSession> = stmt
        .query_map(params![item_id], row_to_focus)?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);

    let clean_note = note
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut settled = 0usize;
    for s in actives {
        let paused_total = if let Some(p) = s.paused_at {
            s.paused_total_ms.saturating_add((at_ms - p).max(0))
        } else {
            s.paused_total_ms
        };
        let active_ms = (at_ms - s.started_at - paused_total).max(0);
        let elapsed_sec = active_ms / 1000;
        let final_note = clean_note.clone().or(s.note);

        tx.execute(
            "UPDATE focus_sessions
             SET ended_at = ?1, paused_at = NULL, paused_total_ms = ?2, elapsed_sec = ?3,
                 completed = ?4, note = ?5
             WHERE id = ?6",
            params![
                at_ms,
                paused_total,
                elapsed_sec,
                if completed { 1i64 } else { 0i64 },
                final_note,
                s.id,
            ],
        )?;
        tx.execute(
            "UPDATE focus_segments SET ended_at = ?1 WHERE session_id = ?2 AND ended_at IS NULL",
            params![at_ms, s.id],
        )?;
        settled += 1;
    }
    Ok(settled)
}

impl Store {
    fn resolve_active_focus_session(
        &self,
        id_or_prefix: &str,
        at_ms: i64,
    ) -> Result<FocusSession> {
        let needle = id_or_prefix.trim();
        if needle.is_empty() {
            return Err(VetroError::Validation("focus session id cannot be empty".into()));
        }
        let actives = self.list_active_focus_at(at_ms)?;
        // 1. Exact session id match
        if let Some(s) = actives.iter().find(|s| s.id == needle) {
            return Ok(s.clone());
        }
        // 2. Prefix session id match
        let by_sid: Vec<&FocusSession> = actives
            .iter()
            .filter(|s| s.id.starts_with(needle))
            .collect();
        if by_sid.len() == 1 {
            return Ok(by_sid[0].clone());
        }
        if by_sid.len() > 1 {
            return Err(VetroError::Conflict(format!(
                "ambiguous focus session prefix '{needle}' ({} matches)",
                by_sid.len()
            )));
        }
        // 3. Exact item id match
        if let Some(s) = actives
            .iter()
            .find(|s| s.item_id.as_deref() == Some(needle))
        {
            return Ok(s.clone());
        }
        // 4. Prefix item id match
        let by_iid: Vec<&FocusSession> = actives
            .iter()
            .filter(|s| s.item_id.as_deref().is_some_and(|i| i.starts_with(needle)))
            .collect();
        if by_iid.len() == 1 {
            return Ok(by_iid[0].clone());
        }
        if by_iid.len() > 1 {
            return Err(VetroError::Conflict(format!(
                "ambiguous focus item prefix '{needle}' ({} matches)",
                by_iid.len()
            )));
        }
        Err(VetroError::NotFound(format!("active focus session '{needle}'")))
    }

    // ---- Parallel Focus Timer Sessions ----
    pub fn start_focus(
        &mut self,
        item_id_or_prefix: Option<&str>,
        mode: &str,
        target_min: Option<i64>,
    ) -> Result<FocusSession> {
        self.start_focus_at(item_id_or_prefix, mode, target_min, now_ms())
    }

    pub fn start_focus_at(
        &mut self,
        item_id_or_prefix: Option<&str>,
        mode: &str,
        target_min: Option<i64>,
        at_ms: i64,
    ) -> Result<FocusSession> {
        let resolved_item = match item_id_or_prefix {
            Some(p) if !p.trim().is_empty() => Some(self.resolve_item_id(p)?),
            _ => None,
        };
        if let Some(tm) = target_min {
            if !(1..=1440).contains(&tm) {
                return Err(VetroError::Validation(
                    "target_min must be between 1 and 1440".into(),
                ));
            }
        }

        // Idempotent: if an active session already exists for the same item (or unbound), return it
        let existing: Option<FocusSession> = match &resolved_item {
            Some(iid) => self
                .conn
                .query_row(
                    "SELECT * FROM focus_sessions WHERE ended_at IS NULL AND item_id = ?1 ORDER BY started_at ASC LIMIT 1",
                    params![iid],
                    row_to_focus,
                )
                .optional()?,
            None => self
                .conn
                .query_row(
                    "SELECT * FROM focus_sessions WHERE ended_at IS NULL AND item_id IS NULL ORDER BY started_at ASC LIMIT 1",
                    [],
                    row_to_focus,
                )
                .optional()?,
        };
        if let Some(s) = existing {
            return Ok(with_live_elapsed(s, at_ms));
        }

        let clean_mode = if mode == "pomodoro" {
            "pomodoro".to_string()
        } else {
            "stopwatch".to_string()
        };
        let session = FocusSession {
            id: new_id(),
            item_id: resolved_item.clone(),
            occurrence_id: None,
            mode: clean_mode,
            target_min,
            started_at: at_ms,
            ended_at: None,
            paused_at: None,
            paused_total_ms: 0,
            elapsed_sec: 0,
            completed: false,
            note: None,
        };

        let tx = self.conn.transaction()?;
        if let Some(ref iid) = resolved_item {
            tx.execute(
                "UPDATE items
                 SET status = CASE WHEN status = 'pending' THEN 'in_progress' ELSE status END,
                     actual_start_at = COALESCE(actual_start_at, ?1),
                     updated_at = ?1
                 WHERE id = ?2 AND deleted_at IS NULL",
                params![at_ms, iid],
            )?;
        }
        tx.execute(
            "INSERT INTO focus_sessions(
                id, item_id, occurrence_id, mode, target_min, started_at, ended_at,
                paused_at, paused_total_ms, elapsed_sec, completed, note
             ) VALUES(?1,?2,?3,?4,?5,?6,NULL,NULL,0,0,0,NULL)",
            params![
                session.id,
                session.item_id,
                session.occurrence_id,
                session.mode,
                session.target_min,
                session.started_at,
            ],
        )?;
        tx.execute(
            "INSERT INTO focus_segments(session_id, started_at, ended_at) VALUES(?1, ?2, NULL)",
            params![session.id, at_ms],
        )?;
        tx.commit()?;
        Ok(session)
    }

    pub fn pause_focus(&mut self, session_id_or_prefix: &str) -> Result<FocusSession> {
        self.pause_focus_at(session_id_or_prefix, now_ms())
    }

    pub fn pause_focus_at(
        &mut self,
        session_id_or_prefix: &str,
        at_ms: i64,
    ) -> Result<FocusSession> {
        let mut s = self.resolve_active_focus_session(session_id_or_prefix, at_ms)?;
        if s.paused_at.is_some() {
            return Ok(with_live_elapsed(s, at_ms));
        }
        let pause_ts = at_ms.max(s.started_at);
        s.paused_at = Some(pause_ts);
        s.elapsed_sec = s.active_elapsed_ms(pause_ts) / 1000;

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE focus_sessions SET paused_at = ?1, elapsed_sec = ?2 WHERE id = ?3",
            params![s.paused_at, s.elapsed_sec, s.id],
        )?;
        tx.execute(
            "UPDATE focus_segments SET ended_at = ?1 WHERE session_id = ?2 AND ended_at IS NULL",
            params![pause_ts, s.id],
        )?;
        tx.commit()?;
        Ok(s)
    }

    pub fn resume_focus(&mut self, session_id_or_prefix: &str) -> Result<FocusSession> {
        self.resume_focus_at(session_id_or_prefix, now_ms())
    }

    pub fn resume_focus_at(
        &mut self,
        session_id_or_prefix: &str,
        at_ms: i64,
    ) -> Result<FocusSession> {
        let mut s = self.resolve_active_focus_session(session_id_or_prefix, at_ms)?;
        let Some(p) = s.paused_at else {
            return Ok(with_live_elapsed(s, at_ms));
        };
        let resume_ts = at_ms.max(p);
        let pause_delta = (resume_ts - p).max(0);
        s.paused_total_ms = s.paused_total_ms.saturating_add(pause_delta);
        s.paused_at = None;
        s.elapsed_sec = s.active_elapsed_ms(resume_ts) / 1000;

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE focus_sessions
             SET paused_at = NULL, paused_total_ms = ?1, elapsed_sec = ?2
             WHERE id = ?3",
            params![s.paused_total_ms, s.elapsed_sec, s.id],
        )?;
        tx.execute(
            "INSERT INTO focus_segments(session_id, started_at, ended_at) VALUES(?1, ?2, NULL)",
            params![s.id, resume_ts],
        )?;
        tx.commit()?;
        Ok(s)
    }

    pub fn stop_focus(
        &mut self,
        completed: bool,
        note: Option<String>,
        override_elapsed_sec: Option<i64>,
    ) -> Result<Option<FocusSession>> {
        self.stop_focus_by_id_at(None, completed, note, override_elapsed_sec, now_ms())
    }

    pub fn stop_focus_by_id(
        &mut self,
        session_id_or_prefix: Option<&str>,
        completed: bool,
        note: Option<String>,
        override_elapsed_sec: Option<i64>,
    ) -> Result<Option<FocusSession>> {
        self.stop_focus_by_id_at(
            session_id_or_prefix,
            completed,
            note,
            override_elapsed_sec,
            now_ms(),
        )
    }

    pub fn stop_focus_by_id_at(
        &mut self,
        session_id_or_prefix: Option<&str>,
        completed: bool,
        note: Option<String>,
        override_elapsed_sec: Option<i64>,
        at_ms: i64,
    ) -> Result<Option<FocusSession>> {
        let mut s = match session_id_or_prefix.map(str::trim).filter(|x| !x.is_empty()) {
            Some(id_or_prefix) => self.resolve_active_focus_session(id_or_prefix, at_ms)?,
            None => {
                let latest: Option<FocusSession> = self
                    .conn
                    .query_row(
                        "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
                        [],
                        row_to_focus,
                    )
                    .optional()?;
                match latest {
                    Some(sess) => sess,
                    None => return Ok(None),
                }
            }
        };

        let stop_ts = at_ms.max(s.started_at);
        if let Some(p) = s.paused_at {
            let delta = (stop_ts - p).max(0);
            s.paused_total_ms = s.paused_total_ms.saturating_add(delta);
            s.paused_at = None;
        }
        let active_ms = (stop_ts - s.started_at - s.paused_total_ms).max(0);
        let elapsed_sec = override_elapsed_sec
            .map(|v| v.max(0))
            .unwrap_or(active_ms / 1000);
        s.ended_at = Some(stop_ts);
        s.elapsed_sec = elapsed_sec;
        s.completed = completed;
        s.note = note.map(|x| x.trim().to_string()).filter(|x| !x.is_empty());

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE focus_sessions
             SET ended_at = ?1, paused_at = NULL, paused_total_ms = ?2, elapsed_sec = ?3,
                 completed = ?4, note = ?5
             WHERE id = ?6",
            params![
                s.ended_at,
                s.paused_total_ms,
                s.elapsed_sec,
                if completed { 1i64 } else { 0i64 },
                s.note,
                s.id,
            ],
        )?;
        if let Some(ov_sec) = override_elapsed_sec.map(|v| v.max(0)) {
            tx.execute("DELETE FROM focus_segments WHERE session_id = ?1", params![s.id])?;
            if ov_sec > 0 {
                tx.execute(
                    "INSERT INTO focus_segments(session_id, started_at, ended_at) VALUES(?1, ?2, ?3)",
                    params![s.id, s.started_at, s.started_at.saturating_add(ov_sec.saturating_mul(1000))],
                )?;
            }
        } else {
            tx.execute(
                "UPDATE focus_segments SET ended_at = ?1 WHERE session_id = ?2 AND ended_at IS NULL",
                params![stop_ts, s.id],
            )?;
        }
        if let Some(ref iid) = s.item_id {
            tx.execute(
                "UPDATE items SET actual_end_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![stop_ts, iid],
            )?;
        }
        tx.commit()?;
        Ok(Some(s))
    }

    pub fn list_active_focus(&self) -> Result<Vec<FocusSession>> {
        self.list_active_focus_at(now_ms())
    }

    pub fn list_active_focus_at(&self, at_ms: i64) -> Result<Vec<FocusSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at ASC, id ASC",
        )?;
        let rows = stmt
            .query_map([], row_to_focus)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .map(|s| with_live_elapsed(s, at_ms))
            .collect())
    }

    pub fn get_active_focus(&self) -> Result<Option<FocusSession>> {
        self.get_active_focus_at(now_ms())
    }

    pub fn get_active_focus_at(&self, at_ms: i64) -> Result<Option<FocusSession>> {
        let row = self
            .conn
            .query_row(
                "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
                [],
                row_to_focus,
            )
            .optional()?;
        Ok(row.map(|s| with_live_elapsed(s, at_ms)))
    }

    /// Collect all raw active focus intervals clipped to `[window_start, window_end]`.
    pub fn collect_focus_intervals(
        &self,
        window_start: i64,
        window_end: i64,
        at_ms: i64,
    ) -> Result<Vec<(i64, i64)>> {
        if window_end <= window_start {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT * FROM focus_sessions
             WHERE started_at < ?1
               AND (ended_at IS NULL OR ended_at > ?2 OR (started_at + elapsed_sec * 1000) > ?2)",
        )?;
        let sessions: Vec<FocusSession> = stmt
            .query_map(params![window_end, window_start], row_to_focus)?
            .collect::<rusqlite::Result<_>>()?;
        drop(stmt);

        let mut seg_stmt = self.conn.prepare(
            "SELECT started_at, ended_at FROM focus_segments WHERE session_id = ?1 ORDER BY started_at ASC",
        )?;
        let mut out = Vec::new();
        for s in sessions {
            let segs: Vec<(i64, Option<i64>)> = seg_stmt
                .query_map(params![s.id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            if !segs.is_empty() {
                for (seg_start, seg_end_opt) in segs {
                    let seg_end = seg_end_opt.unwrap_or_else(|| s.paused_at.unwrap_or(at_ms));
                    let lo = seg_start.max(window_start);
                    let hi = seg_end.min(window_end);
                    if hi > lo {
                        out.push((lo, hi));
                    }
                }
            } else {
                // Fallback for legacy pre-v4 sessions without explicit segments
                let active_ms = s.active_elapsed_ms(at_ms);
                if active_ms > 0 {
                    let lo = s.started_at.max(window_start);
                    let hi = s.started_at.saturating_add(active_ms).min(window_end);
                    if hi > lo {
                        out.push((lo, hi));
                    }
                }
            }
        }
        Ok(out)
    }

    /// Exact de-overlapped union duration (in milliseconds) of all focus sessions within `[window_start, window_end]`.
    pub fn focus_union_ms_in_window(
        &self,
        window_start: i64,
        window_end: i64,
        at_ms: i64,
    ) -> Result<i64> {
        let intervals = self.collect_focus_intervals(window_start, window_end, at_ms)?;
        Ok(union_duration_ms(&intervals))
    }

    /// Per-item independent accumulated focus seconds (does NOT de-overlap across different items).
    pub fn item_focus_totals_at(&self, at_ms: i64) -> Result<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM focus_sessions WHERE item_id IS NOT NULL",
        )?;
        let sessions: Vec<FocusSession> = stmt
            .query_map([], row_to_focus)?
            .collect::<rusqlite::Result<_>>()?;
        let mut map: HashMap<String, i64> = HashMap::new();
        for s in sessions {
            if let Some(ref iid) = s.item_id {
                let sec = s.active_elapsed_ms(at_ms) / 1000;
                *map.entry(iid.clone()).or_default() += sec;
            }
        }
        Ok(map)
    }
}
