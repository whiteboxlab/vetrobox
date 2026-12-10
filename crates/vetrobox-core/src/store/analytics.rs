use super::Store;
use crate::models::*;
use crate::time_util::*;
use chrono::{Datelike, Duration, Local, Timelike, Utc};
use std::collections::BTreeMap;

impl Store {
    // ---- Deterministic Hard-Coded Analytics Engine ----
    pub fn analytics(&self, range_days: i64, at_ms: Option<i64>) -> Result<AnalyticsReport> {
        let range = range_days.clamp(1, 365);
        let now = at_ms.unwrap_or_else(now_ms);
        let settings = self.get_settings()?;
        let logical_today =
            logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
        let today_d = parse_date(&logical_today).unwrap_or_else(|| Local::now().date_naive());
        let start_d = today_d - Duration::days(range - 1);
        let start_str = start_d.format("%Y-%m-%d").to_string();
        let heatmap_start_d = today_d - Duration::days(range.max(365) - 1);
        let heatmap_start_str = heatmap_start_d.format("%Y-%m-%d").to_string();
        let cutoff_ms = now - range * 86_400_000;

        let items = self.list_items(true)?;
        let mut total_items = 0i64;
        let mut completed_items = 0i64;
        let mut overdue_items = 0i64;
        let mut ongoing_items = 0i64;

        let mut planned_sum = 0.0f64;
        let mut planned_cnt = 0i64;
        let mut actual_sum = 0.0f64;
        let mut actual_cnt = 0i64;
        let mut proc_sum = 0.0f64;
        let mut proc_cnt = 0i64;

        let mut by_agent: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let mut by_tag: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let mut by_weekday: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let wd_labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
        for l in wd_labels {
            by_weekday.insert(l.to_string(), (0, 0, 0));
        }
        let mut by_hour: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        for h in 0..24 {
            by_hour.insert(format!("{h:02}:00"), (0, 0, 0));
        }
        let mut skip_reasons: BTreeMap<String, i64> = BTreeMap::new();
        let mut heat: BTreeMap<String, (i64, i64, i64, i64)> = BTreeMap::new();

        // Populate heatmap date skeleton
        let mut cur_d = heatmap_start_d;
        while cur_d <= today_d {
            heat.insert(cur_d.format("%Y-%m-%d").to_string(), (0, 0, 0, 0));
            cur_d += Duration::days(1);
        }

        for it in &items {
            if !it.is_daily
                && it.time_kind == TimeKind::Untimed
                && it.effort == TaskEffort::Long
                && !matches!(it.status, ItemStatus::Completed | ItemStatus::Archived)
            {
                ongoing_items += 1;
            }
            if it.status == ItemStatus::Overdue {
                overdue_items += 1;
            }
            if it.is_daily {
                continue;
            }
            let ref_ts = it.completed_at.or(it.start_at).or(it.due_at).unwrap_or(it.created_at);
            if ref_ts >= cutoff_ms {
                total_items += 1;
                let is_done = it.status == ItemStatus::Completed;
                if is_done {
                    completed_items += 1;
                }
                let mins = match (it.actual_start_at, it.actual_end_at) {
                    (Some(s), Some(e)) if e > s => (e - s) / 60_000,
                    _ => it.planned_min.unwrap_or(0),
                };
                let ae = by_agent.entry(it.source.agent.clone()).or_default();
                ae.0 += 1;
                if is_done {
                    ae.1 += 1;
                }
                ae.2 += mins;

                for tag in &it.tags {
                    let te = by_tag.entry(tag.clone()).or_default();
                    te.0 += 1;
                    if is_done {
                        te.1 += 1;
                    }
                    te.2 += mins;
                }
                if let Some(pm) = it.planned_min {
                    planned_sum += pm as f64;
                    planned_cnt += 1;
                }
                if let (Some(s), Some(e)) = (it.actual_start_at, it.actual_end_at) {
                    if e > s {
                        actual_sum += (e - s) as f64 / 60_000.0;
                        actual_cnt += 1;
                    }
                }
                if let (Some(comp), Some(due)) = (it.completed_at, it.due_at) {
                    proc_sum += (comp - due) as f64 / 60_000.0;
                    proc_cnt += 1;
                }
                if it.status == ItemStatus::Skipped {
                    let r = it.skip_reason.clone().unwrap_or_else(|| "未填原因".to_string());
                    *skip_reasons.entry(r).or_default() += 1;
                }
                if let Some(comp) = it.completed_at {
                    let ldt = chrono::DateTime::<Utc>::from_timestamp_millis(comp)
                        .unwrap_or_else(Utc::now)
                        .with_timezone(&Local);
                    let wd = wd_labels[ldt.weekday().num_days_from_monday() as usize];
                    let we = by_weekday.entry(wd.to_string()).or_default();
                    we.0 += 1;
                    we.1 += 1;
                    we.2 += mins;
                    let hk = format!("{:02}:00", ldt.hour());
                    let he = by_hour.entry(hk).or_default();
                    he.0 += 1;
                    he.1 += 1;
                    he.2 += mins;
                }
            }
            if let Some(comp) = it.completed_at {
                let ld = logical_date_for_ms(comp, settings.rollover_hour, settings.rollover_minute);
                if let Some(he) = heat.get_mut(&ld) {
                    he.0 += 1;
                }
            }
        }

        // Daily occurrences in range & heatmap
        let occs_heat = self.list_occurrences_range(&heatmap_start_str, &logical_today)?;
        let mut daily_total = 0i64;
        let mut daily_done = 0i64;
        for o in &occs_heat {
            if let Some(he) = heat.get_mut(&o.logical_date) {
                match o.status {
                    ItemStatus::Completed => he.0 += 1,
                    ItemStatus::Missed | ItemStatus::Unsettled => he.1 += 1,
                    ItemStatus::Skipped => he.2 += 1,
                    _ => {}
                }
            }
            if o.logical_date >= start_str && o.logical_date <= logical_today {
                if matches!(
                    o.status,
                    ItemStatus::Completed | ItemStatus::Missed | ItemStatus::Unsettled | ItemStatus::Pending | ItemStatus::InProgress
                ) {
                    daily_total += 1;
                    if o.status == ItemStatus::Completed {
                        daily_done += 1;
                    }
                }
                if o.status == ItemStatus::Skipped {
                    let r = o.skip_reason.clone().unwrap_or_else(|| "未填原因".to_string());
                    *skip_reasons.entry(r).or_default() += 1;
                }
                if o.status == ItemStatus::Completed {
                    if let Some(d) = parse_date(&o.logical_date) {
                        let wd = wd_labels[d.weekday().num_days_from_monday() as usize];
                        let we = by_weekday.entry(wd.to_string()).or_default();
                        we.0 += 1;
                        we.1 += 1;
                    }
                }
            }
        }

        // Focus sessions: exact de-overlapped interval union per logical day & across range
        // (3 parallel 1-hour timers count as 1 hour total, while per-item timers remain independent).
        let (today_win_start, today_win_end) =
            day_range_ms(&logical_today, settings.rollover_hour, settings.rollover_minute)
                .unwrap_or((now - 86_400_000, now + 1));
        let today_focus_ms = self.focus_union_ms_in_window(today_win_start, today_win_end, now)?;
        let today_focus_min = today_focus_ms / 60_000;

        let range_start_ms =
            day_range_ms(&start_str, settings.rollover_hour, settings.rollover_minute)
                .map(|(s, _)| s)
                .unwrap_or(cutoff_ms)
                .min(cutoff_ms);
        let range_end_ms = today_win_end.max(now + 1);
        let total_focus_ms = self.focus_union_ms_in_window(range_start_ms, range_end_ms, now)?;
        let total_focus_min = total_focus_ms / 60_000;

        // Single-query focus intervals across the entire heatmap window, then clip per logical day in memory
        let heatmap_start_ms =
            day_range_ms(&heatmap_start_str, settings.rollover_hour, settings.rollover_minute)
                .map(|(s, _)| s)
                .unwrap_or(now - 366 * 86_400_000);
        let merged_heat_intervals = super::focus::merge_intervals_ms(
            &self.collect_focus_intervals(heatmap_start_ms, range_end_ms, now)?,
        );
        for (ld, he) in heat.iter_mut() {
            if let Some((d_start, d_end)) =
                day_range_ms(ld, settings.rollover_hour, settings.rollover_minute)
            {
                let mut day_ms = 0i64;
                for &(lo, hi) in &merged_heat_intervals {
                    if hi <= d_start {
                        continue;
                    }
                    if lo >= d_end {
                        break;
                    }
                    let s = lo.max(d_start);
                    let e = hi.min(d_end);
                    if e > s {
                        day_ms = day_ms.saturating_add(e - s);
                    }
                }
                he.3 = day_ms / 60_000;
            }
        }

        let mut best_active_streak = 0i64;
        for it in items.iter().filter(|i| i.is_daily) {
            let (cur, _best) = self.compute_streaks(&it.id, &logical_today)?;
            if cur > best_active_streak {
                best_active_streak = cur;
            }
        }

        let to_buckets = |m: BTreeMap<String, (i64, i64, i64)>| -> Vec<CountBucket> {
            m.into_iter()
                .map(|(key, (count, completed, minutes))| CountBucket {
                    key,
                    count,
                    completed,
                    minutes,
                })
                .collect()
        };
        let ordered_wd = wd_labels
            .iter()
            .map(|l| {
                let (c, d, m) = by_weekday.get(*l).copied().unwrap_or_default();
                CountBucket {
                    key: (*l).to_string(),
                    count: c,
                    completed: d,
                    minutes: m,
                }
            })
            .collect();

        let daily_completion_rate = if daily_total > 0 {
            ((daily_done as f64 / daily_total as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        Ok(AnalyticsReport {
            range_days: range,
            generated_at: now,
            logical_today,
            total_items,
            completed_items,
            overdue_items,
            ongoing_items,
            daily_completion_rate,
            total_focus_min,
            today_focus_min,
            avg_planned_min: if planned_cnt > 0 {
                ((planned_sum / planned_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            avg_actual_min: if actual_cnt > 0 {
                ((actual_sum / actual_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            avg_procrastination_min: if proc_cnt > 0 {
                ((proc_sum / proc_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            best_active_streak,
            heatmap: heat
                .into_iter()
                .map(|(date, (completed, missed, skipped, focus_min))| HeatmapDay {
                    date,
                    completed,
                    missed,
                    skipped,
                    focus_min,
                })
                .collect(),
            by_agent: to_buckets(by_agent),
            by_tag: to_buckets(by_tag),
            by_weekday: ordered_wd,
            by_hour: to_buckets(by_hour),
            skip_reasons: skip_reasons
                .into_iter()
                .map(|(key, count)| CountBucket {
                    key,
                    count,
                    completed: 0,
                    minutes: 0,
                })
                .collect(),
        })
    }

}
