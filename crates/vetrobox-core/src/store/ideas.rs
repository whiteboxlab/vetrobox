use super::{new_id, ActorContext, Store};
use crate::agent_registry::resolve_agent;
use crate::models::*;
use crate::time_util::*;
use rusqlite::{params, Connection, OptionalExtension, Row};

impl Store {
    // ---- Fleeting Ideas / Sparks ----
    fn row_to_idea(row: &Row<'_>) -> rusqlite::Result<Idea> {
        let tags_s: String = row.get("tags_json")?;
        let pinned_i: i64 = row.get("pinned")?;
        Ok(Idea {
            id: row.get("id")?,
            content: row.get("content")?,
            tags: serde_json::from_str(&tags_s).unwrap_or_default(),
            source_agent: row.get("source_agent")?,
            pinned: pinned_i != 0,
            is_demo: row.get::<_, i64>("is_demo").unwrap_or(0) != 0,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            deleted_at: row.get("deleted_at")?,
        })
    }

    pub(super) fn upsert_idea_row(tx: &Connection, idea: &Idea) -> Result<()> {
        let tags_json = serde_json::to_string(&idea.tags)?;
        tx.execute(
            "INSERT INTO ideas(id, content, tags_json, source_agent, pinned, is_demo, created_at, updated_at, deleted_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                tags_json = excluded.tags_json,
                source_agent = excluded.source_agent,
                pinned = excluded.pinned,
                is_demo = excluded.is_demo,
                updated_at = excluded.updated_at,
                deleted_at = excluded.deleted_at",
            params![
                idea.id,
                idea.content,
                tags_json,
                idea.source_agent,
                if idea.pinned { 1i64 } else { 0i64 },
                if idea.is_demo { 1i64 } else { 0i64 },
                idea.created_at,
                idea.updated_at,
                idea.deleted_at,
            ],
        )?;
        Ok(())
    }

    pub fn resolve_idea_id(&self, id_or_prefix: &str) -> Result<String> {
        let q = id_or_prefix.trim();
        if q.is_empty() {
            return Err(VetroError::Validation("empty idea id".to_string()));
        }
        if let Some(exact) = self
            .conn
            .query_row(
                "SELECT id FROM ideas WHERE id = ?1 AND deleted_at IS NULL",
                params![q],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(exact);
        }
        if q.len() < 4 {
            return Err(VetroError::NotFound(format!("idea '{q}'")));
        }
        let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let prefix_pat = format!("{escaped}%");
        let mut stmt = self.conn.prepare(
            "SELECT id FROM ideas WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
        )?;
        let matches: Vec<String> = stmt
            .query_map(params![prefix_pat], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if matches.len() == 1 {
            return Ok(matches.into_iter().next().unwrap());
        }
        if matches.len() > 1 {
            return Err(VetroError::Conflict(format!("ambiguous idea id prefix '{q}'")));
        }
        if q.len() >= 6 {
            let suffix_pat = format!("%{escaped}");
            let mut sstmt = self.conn.prepare(
                "SELECT id FROM ideas WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
            )?;
            let smatches: Vec<String> = sstmt
                .query_map(params![suffix_pat], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            return match smatches.len() {
                0 => Err(VetroError::NotFound(format!("idea '{q}'"))),
                1 => Ok(smatches.into_iter().next().unwrap()),
                _ => Err(VetroError::Conflict(format!("ambiguous idea id suffix '{q}'"))),
            };
        }
        Err(VetroError::NotFound(format!("idea '{q}'")))
    }

    pub fn get_idea(&self, id_or_prefix: &str) -> Result<Idea> {
        let id = self.resolve_idea_id(id_or_prefix)?;
        self.conn
            .query_row(
                "SELECT * FROM ideas WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                Self::row_to_idea,
            )
            .optional()?
            .ok_or_else(|| VetroError::NotFound(format!("idea '{id_or_prefix}'")))
    }

    pub fn create_idea(&mut self, input: CreateIdeaInput, actor: &ActorContext) -> Result<Idea> {
        let content = input.content.trim().to_string();
        if content.is_empty() {
            return Err(VetroError::Validation("灵感内容不能为空".to_string()));
        }
        if content.chars().count() > 600 {
            return Err(VetroError::Validation("灵感内容不能超过 600 字".to_string()));
        }
        let now = now_ms();
        let tags: Vec<String> = input
            .tags
            .unwrap_or_default()
            .into_iter()
            .map(|t| t.trim().trim_start_matches('#').to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let raw_agent = input
            .source_agent
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| actor.actor.clone());
        let canonical_agent = resolve_agent(&raw_agent).slug;
        let idea = Idea {
            id: new_id(),
            content,
            tags,
            source_agent: canonical_agent,
            pinned: input.pinned.unwrap_or(false),
            is_demo: false,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        let after_json = serde_json::to_string(&idea)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &idea)?;
        let preview: String = idea.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "create",
            "idea",
            &idea.id,
            &format!("记录灵感「{preview}」"),
            None,
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(idea)
    }

    pub fn list_ideas(&self, search: Option<&str>, limit: usize) -> Result<Vec<Idea>> {
        let cap = limit.clamp(1, 500) as i64;
        let mut stmt = self.conn.prepare(
            "SELECT * FROM ideas WHERE deleted_at IS NULL
             ORDER BY pinned DESC, created_at DESC LIMIT ?1",
        )?;
        let rows: Vec<Idea> = stmt
            .query_map(params![cap], Self::row_to_idea)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
            let needle = q.to_ascii_lowercase();
            Ok(rows
                .into_iter()
                .filter(|i| {
                    i.content.to_ascii_lowercase().contains(&needle)
                        || i.tags.iter().any(|t| t.to_ascii_lowercase().contains(&needle))
                })
                .collect())
        } else {
            Ok(rows)
        }
    }

    pub fn update_idea(
        &mut self,
        id_or_prefix: &str,
        patch: UpdateIdeaInput,
        actor: &ActorContext,
    ) -> Result<Idea> {
        let before = self.get_idea(id_or_prefix)?;
        let mut after = before.clone();
        if let Some(c) = patch.content {
            let clean = c.trim().to_string();
            if clean.is_empty() {
                return Err(VetroError::Validation("灵感内容不能为空".to_string()));
            }
            if clean.chars().count() > 600 {
                return Err(VetroError::Validation("灵感内容不能超过 600 字".to_string()));
            }
            after.content = clean;
        }
        if let Some(tags) = patch.tags {
            after.tags = tags
                .into_iter()
                .map(|t| t.trim().trim_start_matches('#').to_string())
                .filter(|t| !t.is_empty())
                .collect();
        }
        if let Some(p) = patch.pinned {
            after.pinned = p;
        }
        let now = now_ms();
        after.updated_at = now;
        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &after)?;
        let preview: String = after.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "update",
            "idea",
            &after.id,
            &format!("更新灵感「{preview}」"),
            Some(before_json),
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(after)
    }

    pub fn delete_idea(&mut self, id_or_prefix: &str, actor: &ActorContext) -> Result<Idea> {
        let before = self.get_idea(id_or_prefix)?;
        let now = now_ms();
        let mut after = before.clone();
        after.deleted_at = Some(now);
        after.updated_at = now;
        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &after)?;
        let preview: String = after.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "delete",
            "idea",
            &after.id,
            &format!("删除灵感「{preview}」"),
            Some(before_json),
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(after)
    }

    /// Promote a fleeting idea into a real task (untimed short/long or time-bounded todo) and soft-delete the idea.
    pub fn promote_idea(
        &mut self,
        id_or_prefix: &str,
        target_kind: TimeKind,
        effort: Option<TaskEffort>,
        start_at: Option<i64>,
        due_at: Option<i64>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let idea = self.get_idea(id_or_prefix)?;
        let title: String = idea.content.chars().take(220).collect();
        let mut created = self.create_item(
            CreateItemInput {
                title,
                time_kind: Some(target_kind),
                effort,
                tags: if idea.tags.is_empty() {
                    None
                } else {
                    Some(idea.tags.clone())
                },
                start_at,
                due_at,
                source: Some(SourceAnchor {
                    agent: idea.source_agent.clone(),
                    session_id: actor.session_id.clone(),
                    workspace: None,
                    project: None,
                }),
                ..Default::default()
            },
            actor,
        )?;
        if idea.is_demo {
            created.is_demo = true;
            self.conn.execute(
                "UPDATE items SET is_demo = 1 WHERE id = ?1",
                params![created.id],
            )?;
        }
        let _ = self.delete_idea(&idea.id, actor)?;
        Ok(created)
    }

}
