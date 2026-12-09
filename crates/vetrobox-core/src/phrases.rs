//! Desktop pet phrase library: embedded defaults (`assets/pet_phrases.json`) merged with
//! per-user SQLite overrides (`pet_phrase_overrides`), strict template-variable validation,
//! and permission enforcement (`conditional` rules allow edit/reset only; `general` categories
//! allow add/edit/delete/reset).

use crate::models::{Result, VetroError};
use crate::store::{new_id, Store};
use crate::time_util::now_ms;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

pub const DEFAULT_PHRASES_JSON: &str = include_str!("../assets/pet_phrases.json");
pub const DEFAULT_PERSONA_ID: &str = "default-prism";
pub const MAX_PHRASE_CHARS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhraseCategoryMeta {
    pub id: String,
    pub label: String,
    /// "conditional" (edit/reset only) | "general" (add/edit/delete/reset)
    pub kind: String,
    pub allow_add_delete: bool,
    pub mood: String,
    #[serde(default)]
    pub vars: Vec<String>,
    #[serde(default)]
    pub required_vars: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DefaultPhraseSpec {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhraseFileSchema {
    pub schema_version: u32,
    pub personas: Vec<String>,
    pub categories: Vec<PhraseCategoryMeta>,
    pub phrases: BTreeMap<String, BTreeMap<String, Vec<DefaultPhraseSpec>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhraseEntry {
    pub id: String,
    pub persona_id: String,
    pub category_id: String,
    pub text: String,
    pub default_text: Option<String>,
    pub is_custom: bool,
    pub is_modified: bool,
    pub allow_add_delete: bool,
    pub vars: Vec<String>,
    pub required_vars: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhraseCatalogPayload {
    pub personas: Vec<String>,
    pub categories: Vec<PhraseCategoryMeta>,
    pub phrases: Vec<PhraseEntry>,
}

#[derive(Debug, Clone)]
struct OverrideRow {
    id: String,
    persona_id: String,
    category_id: String,
    text: String,
    is_custom: bool,
    deleted: bool,
}

static DEFAULT_SCHEMA: OnceLock<PhraseFileSchema> = OnceLock::new();

pub fn default_phrase_schema() -> &'static PhraseFileSchema {
    DEFAULT_SCHEMA.get_or_init(|| {
        serde_json::from_str::<PhraseFileSchema>(DEFAULT_PHRASES_JSON)
            .expect("embedded assets/pet_phrases.json must be valid JSON matching PhraseFileSchema")
    })
}

pub fn find_category_meta(category_id: &str) -> Option<&'static PhraseCategoryMeta> {
    let needle = category_id.trim();
    default_phrase_schema()
        .categories
        .iter()
        .find(|c| c.id == needle)
}

/// Extract `{var}` placeholders and validate brace balance, non-empty names,
/// allowed variable set, and required variable presence.
pub fn validate_phrase_template(raw_text: &str, cat: &PhraseCategoryMeta) -> Result<String> {
    let text = raw_text.trim();
    if text.is_empty() {
        return Err(VetroError::Validation("语句内容不能为空".into()));
    }
    if text.chars().count() > MAX_PHRASE_CHARS {
        return Err(VetroError::Validation(format!(
            "语句长度不能超过 {MAX_PHRASE_CHARS} 字"
        )));
    }
    if text.chars().any(|c| c.is_control()) {
        return Err(VetroError::Validation("语句不能包含换行或控制字符".into()));
    }

    let mut found_vars: Vec<String> = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '{' {
            let mut name = String::new();
            let mut closed = false;
            for inner in chars.by_ref() {
                if inner == '{' {
                    return Err(VetroError::Validation(
                        "模板变量花括号不能嵌套".into(),
                    ));
                }
                if inner == '}' {
                    closed = true;
                    break;
                }
                name.push(inner);
            }
            if !closed {
                return Err(VetroError::Validation(
                    "模板变量缺少闭合的 '}'".into(),
                ));
            }
            if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err(VetroError::Validation(format!(
                    "非法的模板变量 '{{{name}}}'"
                )));
            }
            if !cat.vars.iter().any(|v| v == &name) {
                return Err(VetroError::Validation(format!(
                    "类别 '{}' 不支持变量 '{{{name}}}'（允许：{:?}）",
                    cat.id, cat.vars
                )));
            }
            found_vars.push(name);
        } else if ch == '}' {
            return Err(VetroError::Validation(
                "存在多余的未配对 '}'".into(),
            ));
        }
    }

    for req in &cat.required_vars {
        if !found_vars.iter().any(|v| v == req) {
            return Err(VetroError::Validation(format!(
                "类别 '{}' 必须保留必填模板变量 '{{{req}}}'",
                cat.id
            )));
        }
    }

    Ok(text.to_string())
}

/// Render `{var}` placeholders in one single pass so substituted values are never re-expanded.
pub fn render_phrase_template(template: &str, vars: &[(&str, String)]) -> String {
    let map: HashMap<&str, &str> = vars.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let mut out = String::with_capacity(template.len() + 32);
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '{' {
            let mut name = String::new();
            let mut closed = false;
            for inner in chars.by_ref() {
                if inner == '}' {
                    closed = true;
                    break;
                }
                name.push(inner);
            }
            if closed {
                if let Some(val) = map.get(name.as_str()) {
                    out.push_str(val);
                } else {
                    out.push('{');
                    out.push_str(&name);
                    out.push('}');
                }
            } else {
                out.push('{');
                out.push_str(&name);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Realistic preview values used by `test_reminder_rule` and `test_pet_phrase`.
pub fn sample_vars_for_category(category_id: &str) -> Vec<(&'static str, String)> {
    match category_id {
        "before_due" => vec![
            ("title", "整理周报并发送".to_string()),
            ("minutes", "15".to_string()),
        ],
        "due_or_overdue" => vec![
            ("title", "确认上线检查清单".to_string()),
            ("ago", "25 分钟".to_string()),
            ("count", "1".to_string()),
        ],
        "untimed_backlog" => vec![
            ("count", "6".to_string()),
            ("title", "回复邮件与同步资料".to_string()),
        ],
        "long_task_stale" => vec![
            ("title", "重构文档索引模块".to_string()),
            ("days", "4".to_string()),
            ("count", "1".to_string()),
        ],
        "daily_evening_wrap" => vec![
            ("count", "2".to_string()),
            ("title", "晚间复盘打卡".to_string()),
        ],
        "bedtime_gentle" => vec![
            ("time", "22:30".to_string()),
            ("count", "1".to_string()),
        ],
        "bedtime_firm" => vec![("time", "23:30".to_string())],
        "morning_briefing" => vec![
            ("todo_count", "4".to_string()),
            ("daily_count", "3".to_string()),
            ("overdue_count", "1".to_string()),
        ],
        "focus_too_long" => vec![
            ("title", "核心模块联调".to_string()),
            ("minutes", "50".to_string()),
        ],
        "all_clear_celebrate" => vec![("count", "7".to_string())],
        "module_signal" => vec![
            ("module", "构建监控".to_string()),
            ("title", "最新流水线已通过".to_string()),
            ("count", "1".to_string()),
        ],
        "external_notify" => vec![
            ("agent", "Codex".to_string()),
            ("title", "测试全部通过".to_string()),
            ("message", "后台集成测试已跑完，等待确认".to_string()),
        ],
        "sleep_wake_digest" => vec![
            ("count", "3".to_string()),
            ("summary", "整理周报、晚间复盘 等 3 项".to_string()),
        ],
        "easter_egg" => vec![("hour", "22".to_string())],
        _ => Vec::new(),
    }
}

fn default_entries_for_persona_cat(
    persona_id: &str,
    category_id: &str,
) -> Vec<(String, String)> {
    let schema = default_phrase_schema();
    if let Some(p_map) = schema.phrases.get(persona_id) {
        if let Some(list) = p_map.get(category_id) {
            return list
                .iter()
                .map(|item| (item.id.clone(), item.text.clone()))
                .collect();
        }
    }
    // Custom/unknown pack inherits `default-prism` defaults under its own scoped IDs
    let fallback_list = schema
        .phrases
        .get(DEFAULT_PERSONA_ID)
        .and_then(|m| m.get(category_id));
    match fallback_list {
        Some(list) => list
            .iter()
            .enumerate()
            .map(|(i, item)| (format!("{persona_id}:{category_id}:{}", i + 1), item.text.clone()))
            .collect(),
        None => Vec::new(),
    }
}

fn validate_persona_id(raw: &str) -> Result<String> {
    let p = raw.trim();
    if p.is_empty() || p.len() > 64 || !p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err(VetroError::Validation(format!(
            "非法的桌宠形象 ID '{raw}'"
        )));
    }
    Ok(p.to_string())
}

impl Store {
    fn load_phrase_overrides(
        &self,
        persona_filter: Option<&str>,
        category_filter: Option<&str>,
    ) -> Result<Vec<OverrideRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, persona_id, category_id, text, is_custom, deleted
             FROM pet_phrase_overrides
             WHERE (?1 IS NULL OR persona_id = ?1)
               AND (?2 IS NULL OR category_id = ?2)
             ORDER BY updated_at ASC, id ASC",
        )?;
        let rows = stmt
            .query_map(params![persona_filter, category_filter], |r| {
                Ok(OverrideRow {
                    id: r.get(0)?,
                    persona_id: r.get(1)?,
                    category_id: r.get(2)?,
                    text: r.get(3)?,
                    is_custom: r.get::<_, i64>(4)? != 0,
                    deleted: r.get::<_, i64>(5)? != 0,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    pub fn list_pet_phrases(
        &self,
        persona_id: Option<&str>,
        category_id: Option<&str>,
    ) -> Result<PhraseCatalogPayload> {
        let schema = default_phrase_schema();
        let target_personas: Vec<String> = match persona_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => vec![validate_persona_id(p)?],
            None => schema.personas.clone(),
        };
        let target_cats: Vec<&PhraseCategoryMeta> =
            match category_id.map(str::trim).filter(|s| !s.is_empty()) {
                Some(cid) => {
                    let c = find_category_meta(cid)
                        .ok_or_else(|| VetroError::NotFound(format!("phrase category '{cid}'")))?;
                    vec![c]
                }
                None => schema.categories.iter().collect(),
            };

        let overrides = self.load_phrase_overrides(
            persona_id.map(str::trim).filter(|s| !s.is_empty()),
            category_id.map(str::trim).filter(|s| !s.is_empty()),
        )?;
        let mut by_id: HashMap<String, OverrideRow> = HashMap::new();
        let mut custom_by_pair: HashMap<(String, String), Vec<OverrideRow>> = HashMap::new();
        for ov in overrides {
            if ov.is_custom {
                if !ov.deleted {
                    custom_by_pair
                        .entry((ov.persona_id.clone(), ov.category_id.clone()))
                        .or_default()
                        .push(ov);
                }
            } else {
                by_id.insert(ov.id.clone(), ov);
            }
        }

        let mut phrases: Vec<PhraseEntry> = Vec::new();
        for persona in &target_personas {
            for cat in &target_cats {
                let defaults = default_entries_for_persona_cat(persona, &cat.id);
                for (def_id, def_text) in defaults {
                    if let Some(ov) = by_id.get(&def_id) {
                        if ov.deleted && cat.allow_add_delete {
                            continue;
                        }
                        phrases.push(PhraseEntry {
                            id: def_id,
                            persona_id: persona.clone(),
                            category_id: cat.id.clone(),
                            text: ov.text.clone(),
                            default_text: Some(def_text.clone()),
                            is_custom: false,
                            is_modified: ov.text != def_text,
                            allow_add_delete: cat.allow_add_delete,
                            vars: cat.vars.clone(),
                            required_vars: cat.required_vars.clone(),
                        });
                    } else {
                        phrases.push(PhraseEntry {
                            id: def_id,
                            persona_id: persona.clone(),
                            category_id: cat.id.clone(),
                            text: def_text.clone(),
                            default_text: Some(def_text),
                            is_custom: false,
                            is_modified: false,
                            allow_add_delete: cat.allow_add_delete,
                            vars: cat.vars.clone(),
                            required_vars: cat.required_vars.clone(),
                        });
                    }
                }
                if cat.allow_add_delete {
                    if let Some(customs) = custom_by_pair.get(&(persona.clone(), cat.id.clone())) {
                        for ov in customs {
                            phrases.push(PhraseEntry {
                                id: ov.id.clone(),
                                persona_id: persona.clone(),
                                category_id: cat.id.clone(),
                                text: ov.text.clone(),
                                default_text: None,
                                is_custom: true,
                                is_modified: false,
                                allow_add_delete: true,
                                vars: cat.vars.clone(),
                                required_vars: cat.required_vars.clone(),
                            });
                        }
                    }
                }
            }
        }

        Ok(PhraseCatalogPayload {
            personas: schema.personas.clone(),
            categories: schema.categories.clone(),
            phrases,
        })
    }

    /// Add a new custom phrase. Strictly forbidden for `conditional` rule categories.
    pub fn add_pet_phrase(
        &mut self,
        persona_id: &str,
        category_id: &str,
        raw_text: &str,
    ) -> Result<PhraseEntry> {
        let persona = validate_persona_id(persona_id)?;
        let cat = find_category_meta(category_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category_id}'")))?;
        if !cat.allow_add_delete {
            return Err(VetroError::Validation(format!(
                "条件触发规则「{}」({category_id}) 只能修改或恢复默认，不能新增语句",
                cat.label
            )));
        }
        let text = validate_phrase_template(raw_text, cat)?;
        let id = format!("{persona}:{}:custom-{}", cat.id, new_id());
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, is_custom, deleted, updated_at)
             VALUES(?1, ?2, ?3, ?4, 1, 0, ?5)",
            params![id, persona, cat.id, text, now],
        )?;
        Ok(PhraseEntry {
            id,
            persona_id: persona,
            category_id: cat.id.clone(),
            text,
            default_text: None,
            is_custom: true,
            is_modified: false,
            allow_add_delete: true,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    fn resolve_phrase_identity(&self, phrase_id: &str) -> Result<(String, String, Option<String>, bool)> {
        let needle = phrase_id.trim();
        if needle.is_empty() {
            return Err(VetroError::Validation("phrase_id cannot be empty".into()));
        }
        // 1. Check existing override row
        let existing: Option<(String, String, i64)> = self
            .conn
            .query_row(
                "SELECT persona_id, category_id, is_custom FROM pet_phrase_overrides WHERE id = ?1",
                params![needle],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((persona_id, category_id, is_custom)) = existing {
            let def_text = if is_custom == 0 {
                default_entries_for_persona_cat(&persona_id, &category_id)
                    .into_iter()
                    .find(|(id, _)| id == needle)
                    .map(|(_, t)| t)
            } else {
                None
            };
            return Ok((persona_id, category_id, def_text, is_custom != 0));
        }

        // 2. Parse `{persona_id}:{category_id}:{index}` against defaults
        let parts: Vec<&str> = needle.split(':').collect();
        if parts.len() == 3 {
            let (persona_id, category_id) = (parts[0], parts[1]);
            if find_category_meta(category_id).is_some() {
                if let Some((_, def_text)) = default_entries_for_persona_cat(persona_id, category_id)
                    .into_iter()
                    .find(|(id, _)| id == needle)
                {
                    return Ok((
                        persona_id.to_string(),
                        category_id.to_string(),
                        Some(def_text),
                        false,
                    ));
                }
            }
        }
        Err(VetroError::NotFound(format!("pet phrase '{needle}'")))
    }

    /// Edit text of any existing default or custom phrase (validates template vars).
    pub fn update_pet_phrase(&mut self, phrase_id: &str, raw_text: &str) -> Result<PhraseEntry> {
        let (persona_id, category_id, default_text, is_custom) =
            self.resolve_phrase_identity(phrase_id)?;
        let cat = find_category_meta(&category_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category_id}'")))?;
        let text = validate_phrase_template(raw_text, cat)?;
        let now = now_ms();

        // If editing a default back to exact default text, clean up the override row
        if !is_custom && default_text.as_deref() == Some(text.as_str()) {
            self.conn.execute(
                "DELETE FROM pet_phrase_overrides WHERE id = ?1",
                params![phrase_id.trim()],
            )?;
            return Ok(PhraseEntry {
                id: phrase_id.trim().to_string(),
                persona_id,
                category_id,
                text,
                default_text,
                is_custom: false,
                is_modified: false,
                allow_add_delete: cat.allow_add_delete,
                vars: cat.vars.clone(),
                required_vars: cat.required_vars.clone(),
            });
        }

        self.conn.execute(
            "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, is_custom, deleted, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, 0, ?6)
             ON CONFLICT(id) DO UPDATE SET text = excluded.text, deleted = 0, updated_at = excluded.updated_at",
            params![
                phrase_id.trim(),
                persona_id,
                category_id,
                text,
                if is_custom { 1i64 } else { 0i64 },
                now,
            ],
        )?;
        let is_modified = !is_custom && default_text.as_deref() != Some(text.as_str());
        Ok(PhraseEntry {
            id: phrase_id.trim().to_string(),
            persona_id,
            category_id,
            text,
            default_text,
            is_custom,
            is_modified,
            allow_add_delete: cat.allow_add_delete,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    /// Delete a phrase. Strictly forbidden for `conditional` rule categories.
    pub fn delete_pet_phrase(&mut self, phrase_id: &str) -> Result<bool> {
        let (persona_id, category_id, default_text, is_custom) =
            self.resolve_phrase_identity(phrase_id)?;
        let cat = find_category_meta(&category_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category_id}'")))?;
        if !cat.allow_add_delete {
            return Err(VetroError::Validation(format!(
                "条件触发规则「{}」({category_id}) 只能修改或恢复默认，不能删除语句",
                cat.label
            )));
        }
        let clean_id = phrase_id.trim();
        if is_custom {
            let changed = self.conn.execute(
                "DELETE FROM pet_phrase_overrides WHERE id = ?1",
                params![clean_id],
            )?;
            Ok(changed > 0)
        } else {
            let now = now_ms();
            self.conn.execute(
                "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, is_custom, deleted, updated_at)
                 VALUES(?1, ?2, ?3, ?4, 0, 1, ?5)
                 ON CONFLICT(id) DO UPDATE SET deleted = 1, updated_at = excluded.updated_at",
                params![
                    clean_id,
                    persona_id,
                    category_id,
                    default_text.unwrap_or_default(),
                    now,
                ],
            )?;
            Ok(true)
        }
    }

    /// Reset overrides back to embedded defaults (by phrase_id, or (persona, category), or all).
    pub fn reset_pet_phrases(
        &mut self,
        persona_id: Option<&str>,
        category_id: Option<&str>,
        phrase_id: Option<&str>,
    ) -> Result<usize> {
        if let Some(pid) = phrase_id.map(str::trim).filter(|s| !s.is_empty()) {
            let changed = self.conn.execute(
                "DELETE FROM pet_phrase_overrides WHERE id = ?1",
                params![pid],
            )?;
            return Ok(changed);
        }
        let p = persona_id.map(str::trim).filter(|s| !s.is_empty());
        let c = category_id.map(str::trim).filter(|s| !s.is_empty());
        let changed = self.conn.execute(
            "DELETE FROM pet_phrase_overrides
             WHERE (?1 IS NULL OR persona_id = ?1)
               AND (?2 IS NULL OR category_id = ?2)",
            params![p, c],
        )?;
        Ok(changed)
    }

    /// Pick one active phrase for `(persona_id, category_id)` deterministically by `seed`.
    /// Falls back to default if user deleted every phrase in a general category.
    pub fn pick_phrase(
        &self,
        persona_id: &str,
        category_id: &str,
        seed: u64,
    ) -> Result<PhraseEntry> {
        let catalog = self.list_pet_phrases(Some(persona_id), Some(category_id))?;
        if !catalog.phrases.is_empty() {
            let idx = (seed as usize) % catalog.phrases.len();
            return Ok(catalog.phrases[idx].clone());
        }
        let cat = find_category_meta(category_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category_id}'")))?;
        let defaults = default_entries_for_persona_cat(persona_id, category_id);
        let (id, text) = defaults
            .into_iter()
            .next()
            .unwrap_or_else(|| (format!("{persona_id}:{category_id}:fallback"), cat.label.clone()));
        Ok(PhraseEntry {
            id,
            persona_id: persona_id.to_string(),
            category_id: category_id.to_string(),
            text: text.clone(),
            default_text: Some(text),
            is_custom: false,
            is_modified: false,
            allow_add_delete: cat.allow_add_delete,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    pub fn get_phrase_by_id(&self, phrase_id: &str) -> Result<PhraseEntry> {
        let (persona_id, category_id, _, _) = self.resolve_phrase_identity(phrase_id)?;
        let catalog = self.list_pet_phrases(Some(&persona_id), Some(&category_id))?;
        catalog
            .phrases
            .into_iter()
            .find(|p| p.id == phrase_id.trim())
            .ok_or_else(|| VetroError::NotFound(format!("pet phrase '{}'", phrase_id.trim())))
    }
}
