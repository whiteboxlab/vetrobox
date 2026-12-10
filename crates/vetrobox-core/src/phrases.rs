//! Desktop pet phrase library: 3-Layer Overlay engine decoupling system fallback defaults,
//! per-pack bundled dialogue (`<packs_dir>/<id>/phrases.json` + `pack.json#event_moods`),
//! and per-user SQLite overrides (`pet_phrase_overrides`), with strict template-variable
//! validation and open character state/mood binding.

use crate::models::{Result, VetroError};
use crate::pack::{load_installed_packs, load_pack_by_id, load_pack_phrases, validate_state_key};
use crate::store::{new_id, Store};
use crate::time_util::now_ms;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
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
    #[serde(default)]
    pub mood: Option<String>,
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
    /// Effective state/mood key rendered when this phrase fires (supports core + custom pack states).
    pub mood: String,
    /// Baseline pack/system default mood for reset detection.
    pub default_mood: Option<String>,
    /// "system" | "pack" | "user"
    pub source: String,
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
    mood: Option<String>,
    is_custom: bool,
    deleted: bool,
}

#[derive(Debug, Clone)]
struct BasePhraseSpec {
    id: String,
    text: String,
    mood: String,
    source: &'static str, // "pack" | "system"
}

/// (persona_id, category_id, base layer spec, stored override mood, is_custom)
type PhraseIdentity = (String, String, Option<BasePhraseSpec>, Option<String>, bool);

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

fn validate_persona_id(raw: &str) -> Result<String> {
    let p = raw.trim();
    if p.is_empty()
        || p.len() > 64
        || !p
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(VetroError::Validation(format!(
            "非法的桌宠形象 ID '{raw}'"
        )));
    }
    Ok(p.to_string())
}

fn normalize_optional_mood(mood: Option<&str>) -> Result<Option<String>> {
    match mood.map(str::trim).filter(|s| !s.is_empty()) {
        Some(m) => Ok(Some(validate_state_key(m)?)),
        None => Ok(None),
    }
}

impl Store {
    /// Resolve Layer 0 (system neutral defaults) overlaid by Layer 1 (pack `phrases.json` & `event_moods`).
    fn base_entries_for_persona_cat(
        &self,
        persona_id: &str,
        cat: &PhraseCategoryMeta,
    ) -> Vec<BasePhraseSpec> {
        let packs_root = self.packs_dir();
        let pack_manifest = if persona_id != DEFAULT_PERSONA_ID {
            load_pack_by_id(&packs_root, persona_id)
        } else {
            None
        };
        let pack_event_mood = pack_manifest
            .as_ref()
            .and_then(|m| m.event_moods.get(&cat.id))
            .and_then(|m| validate_state_key(m).ok());
        let category_default_mood = pack_event_mood.unwrap_or_else(|| cat.mood.clone());

        // Layer 1: Pack-bundled phrases.json (when present and contains >=1 valid phrase for this category)
        if persona_id != DEFAULT_PERSONA_ID {
            if let Some(pf) = load_pack_phrases(&packs_root, persona_id) {
                if let Some(items) = pf.categories.get(&cat.id) {
                    let mut out = Vec::new();
                    for (idx, item) in items.iter().enumerate() {
                        let Ok(clean_text) = validate_phrase_template(&item.text, cat) else {
                            continue;
                        };
                        let local_id = item
                            .id
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| (idx + 1).to_string());
                        let full_id = if local_id.starts_with(&format!("{persona_id}:{}:", cat.id))
                        {
                            local_id
                        } else {
                            format!("{persona_id}:{}:{local_id}", cat.id)
                        };
                        let mood = item
                            .mood
                            .as_deref()
                            .and_then(|m| validate_state_key(m).ok())
                            .unwrap_or_else(|| category_default_mood.clone());
                        out.push(BasePhraseSpec {
                            id: full_id,
                            text: clean_text,
                            mood,
                            source: "pack",
                        });
                    }
                    if !out.is_empty() {
                        return out;
                    }
                }
            }
        }

        // Layer 0: System neutral defaults (`default-prism` in embedded assets/pet_phrases.json)
        let schema = default_phrase_schema();
        if let Some(p_map) = schema.phrases.get(persona_id) {
            if let Some(list) = p_map.get(&cat.id) {
                return list
                    .iter()
                    .map(|item| BasePhraseSpec {
                        id: item.id.clone(),
                        text: item.text.clone(),
                        mood: item
                            .mood
                            .as_deref()
                            .and_then(|m| validate_state_key(m).ok())
                            .unwrap_or_else(|| category_default_mood.clone()),
                        source: "system",
                    })
                    .collect();
            }
        }

        let fallback_list = schema
            .phrases
            .get(DEFAULT_PERSONA_ID)
            .and_then(|m| m.get(&cat.id));
        match fallback_list {
            Some(list) => list
                .iter()
                .enumerate()
                .map(|(i, item)| BasePhraseSpec {
                    id: format!("{persona_id}:{}:{}", cat.id, i + 1),
                    text: item.text.clone(),
                    mood: item
                        .mood
                        .as_deref()
                        .and_then(|m| validate_state_key(m).ok())
                        .unwrap_or_else(|| category_default_mood.clone()),
                    source: "system",
                })
                .collect(),
            None => Vec::new(),
        }
    }

    /// Resolve effective default mood for a `(persona_id, category_id)` considering pack `event_moods`.
    pub fn default_mood_for_persona_cat(&self, persona_id: &str, category_id: &str) -> String {
        let cat_mood = find_category_meta(category_id)
            .map(|c| c.mood.clone())
            .unwrap_or_else(|| "idle".to_string());
        if persona_id != DEFAULT_PERSONA_ID {
            if let Some(pack) = load_pack_by_id(&self.packs_dir(), persona_id) {
                if let Some(em) = pack.event_moods.get(category_id) {
                    if let Ok(clean) = validate_state_key(em) {
                        return clean;
                    }
                }
            }
        }
        cat_mood
    }

    fn discover_all_personas(&self) -> Vec<String> {
        let mut set: BTreeSet<String> = BTreeSet::new();
        for p in load_installed_packs(&self.packs_dir()) {
            set.insert(p.id);
        }
        if let Ok(mut stmt) = self
            .conn
            .prepare("SELECT DISTINCT persona_id FROM pet_phrase_overrides")
        {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for pid in rows.flatten() {
                    if !pid.trim().is_empty() {
                        set.insert(pid);
                    }
                }
            }
        }
        set.remove(DEFAULT_PERSONA_ID);
        let mut out = Vec::with_capacity(set.len() + 1);
        out.push(DEFAULT_PERSONA_ID.to_string());
        out.extend(set);
        out
    }

    fn load_phrase_overrides(
        &self,
        persona_filter: Option<&str>,
        category_filter: Option<&str>,
    ) -> Result<Vec<OverrideRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, persona_id, category_id, text, mood, is_custom, deleted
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
                    mood: r.get(4)?,
                    is_custom: r.get::<_, i64>(5)? != 0,
                    deleted: r.get::<_, i64>(6)? != 0,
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
        let all_personas = self.discover_all_personas();
        let target_personas: Vec<String> = match persona_id.map(str::trim).filter(|s| !s.is_empty())
        {
            Some(p) => vec![validate_persona_id(p)?],
            None => all_personas.clone(),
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
                let defaults = self.base_entries_for_persona_cat(persona, cat);
                let default_cat_mood = self.default_mood_for_persona_cat(persona, &cat.id);
                for base in defaults {
                    if let Some(ov) = by_id.get(&base.id) {
                        if ov.deleted && cat.allow_add_delete {
                            continue;
                        }
                        let eff_mood = ov
                            .mood
                            .as_deref()
                            .and_then(|m| validate_state_key(m).ok())
                            .unwrap_or_else(|| base.mood.clone());
                        let is_modified = ov.text != base.text || eff_mood != base.mood;
                        phrases.push(PhraseEntry {
                            id: base.id,
                            persona_id: persona.clone(),
                            category_id: cat.id.clone(),
                            text: ov.text.clone(),
                            default_text: Some(base.text),
                            mood: eff_mood,
                            default_mood: Some(base.mood),
                            source: if is_modified {
                                "user".to_string()
                            } else {
                                base.source.to_string()
                            },
                            is_custom: false,
                            is_modified,
                            allow_add_delete: cat.allow_add_delete,
                            vars: cat.vars.clone(),
                            required_vars: cat.required_vars.clone(),
                        });
                    } else {
                        phrases.push(PhraseEntry {
                            id: base.id,
                            persona_id: persona.clone(),
                            category_id: cat.id.clone(),
                            text: base.text.clone(),
                            default_text: Some(base.text),
                            mood: base.mood.clone(),
                            default_mood: Some(base.mood),
                            source: base.source.to_string(),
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
                            let eff_mood = ov
                                .mood
                                .as_deref()
                                .and_then(|m| validate_state_key(m).ok())
                                .unwrap_or_else(|| default_cat_mood.clone());
                            phrases.push(PhraseEntry {
                                id: ov.id.clone(),
                                persona_id: persona.clone(),
                                category_id: cat.id.clone(),
                                text: ov.text.clone(),
                                default_text: None,
                                mood: eff_mood,
                                default_mood: Some(default_cat_mood.clone()),
                                source: "user".to_string(),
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
            personas: all_personas,
            categories: schema.categories.clone(),
            phrases,
        })
    }

    /// Add a new custom phrase (default mood). Strictly forbidden for `conditional` rule categories.
    pub fn add_pet_phrase(
        &mut self,
        persona_id: &str,
        category_id: &str,
        raw_text: &str,
    ) -> Result<PhraseEntry> {
        self.add_pet_phrase_with_mood(persona_id, category_id, raw_text, None)
    }

    /// Add a new custom phrase with an optional state/mood key (supports core + custom pack states).
    pub fn add_pet_phrase_with_mood(
        &mut self,
        persona_id: &str,
        category_id: &str,
        raw_text: &str,
        mood_override: Option<&str>,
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
        let clean_mood = normalize_optional_mood(mood_override)?;
        let default_mood = self.default_mood_for_persona_cat(&persona, &cat.id);
        let eff_mood = clean_mood.clone().unwrap_or_else(|| default_mood.clone());
        let id = format!("{persona}:{}:custom-{}", cat.id, new_id());
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, mood, is_custom, deleted, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, 1, 0, ?6)",
            params![id, persona, cat.id, text, clean_mood, now],
        )?;
        Ok(PhraseEntry {
            id,
            persona_id: persona,
            category_id: cat.id.clone(),
            text,
            default_text: None,
            mood: eff_mood,
            default_mood: Some(default_mood),
            source: "user".to_string(),
            is_custom: true,
            is_modified: false,
            allow_add_delete: true,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    fn resolve_phrase_identity(&self, phrase_id: &str) -> Result<PhraseIdentity> {
        let needle = phrase_id.trim();
        if needle.is_empty() {
            return Err(VetroError::Validation("phrase_id cannot be empty".into()));
        }
        // 1. Check existing override row
        let existing: Option<(String, String, Option<String>, i64)> = self
            .conn
            .query_row(
                "SELECT persona_id, category_id, mood, is_custom FROM pet_phrase_overrides WHERE id = ?1",
                params![needle],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((persona_id, category_id, prev_mood, is_custom)) = existing {
            let base = if is_custom == 0 {
                find_category_meta(&category_id).and_then(|cat| {
                    self.base_entries_for_persona_cat(&persona_id, cat)
                        .into_iter()
                        .find(|b| b.id == needle)
                })
            } else {
                None
            };
            return Ok((persona_id, category_id, base, prev_mood, is_custom != 0));
        }

        // 2. Parse `{persona_id}:{category_id}:{suffix}` against Layer 1 (pack) / Layer 0 (system)
        let mut parts = needle.splitn(3, ':');
        if let (Some(persona_id), Some(category_id), Some(_suffix)) =
            (parts.next(), parts.next(), parts.next())
        {
            if let Some(cat) = find_category_meta(category_id) {
                if let Some(base) = self
                    .base_entries_for_persona_cat(persona_id, cat)
                    .into_iter()
                    .find(|b| b.id == needle)
                {
                    return Ok((
                        persona_id.to_string(),
                        category_id.to_string(),
                        Some(base),
                        None,
                        false,
                    ));
                }
            }
        }
        Err(VetroError::NotFound(format!("pet phrase '{needle}'")))
    }

    /// Edit text of any existing default or custom phrase (keeps existing mood override if any).
    pub fn update_pet_phrase(&mut self, phrase_id: &str, raw_text: &str) -> Result<PhraseEntry> {
        self.update_pet_phrase_with_mood(phrase_id, raw_text, None)
    }

    /// Edit text and/or mood state of any existing default or custom phrase.
    pub fn update_pet_phrase_with_mood(
        &mut self,
        phrase_id: &str,
        raw_text: &str,
        mood_override: Option<&str>,
    ) -> Result<PhraseEntry> {
        let (persona_id, category_id, base_spec, prev_mood, is_custom) =
            self.resolve_phrase_identity(phrase_id)?;
        let cat = find_category_meta(&category_id)
            .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category_id}'")))?;
        let text = validate_phrase_template(raw_text, cat)?;
        let explicit_mood = normalize_optional_mood(mood_override)?;
        let stored_mood = explicit_mood.or(prev_mood);

        let default_text = base_spec.as_ref().map(|b| b.text.clone());
        let default_mood = base_spec
            .as_ref()
            .map(|b| b.mood.clone())
            .unwrap_or_else(|| self.default_mood_for_persona_cat(&persona_id, &category_id));
        let eff_mood = stored_mood
            .clone()
            .unwrap_or_else(|| default_mood.clone());
        let now = now_ms();

        // If editing a default back to exact default text AND default mood, clean up override row
        if !is_custom
            && default_text.as_deref() == Some(text.as_str())
            && eff_mood == default_mood
        {
            self.conn.execute(
                "DELETE FROM pet_phrase_overrides WHERE id = ?1",
                params![phrase_id.trim()],
            )?;
            let src = base_spec.as_ref().map(|b| b.source).unwrap_or("system");
            return Ok(PhraseEntry {
                id: phrase_id.trim().to_string(),
                persona_id,
                category_id,
                text,
                default_text,
                mood: eff_mood,
                default_mood: Some(default_mood),
                source: src.to_string(),
                is_custom: false,
                is_modified: false,
                allow_add_delete: cat.allow_add_delete,
                vars: cat.vars.clone(),
                required_vars: cat.required_vars.clone(),
            });
        }

        self.conn.execute(
            "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, mood, is_custom, deleted, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)
             ON CONFLICT(id) DO UPDATE SET text = excluded.text, mood = excluded.mood, deleted = 0, updated_at = excluded.updated_at",
            params![
                phrase_id.trim(),
                persona_id,
                category_id,
                text,
                stored_mood,
                if is_custom { 1i64 } else { 0i64 },
                now,
            ],
        )?;
        let is_modified = !is_custom
            && (default_text.as_deref() != Some(text.as_str()) || eff_mood != default_mood);
        Ok(PhraseEntry {
            id: phrase_id.trim().to_string(),
            persona_id,
            category_id,
            text,
            default_text,
            mood: eff_mood,
            default_mood: Some(default_mood),
            source: "user".to_string(),
            is_custom,
            is_modified,
            allow_add_delete: cat.allow_add_delete,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    /// Delete a phrase. Strictly forbidden for `conditional` rule categories.
    pub fn delete_pet_phrase(&mut self, phrase_id: &str) -> Result<bool> {
        let (persona_id, category_id, base_spec, _, is_custom) =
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
            let def_text = base_spec.map(|b| b.text).unwrap_or_default();
            self.conn.execute(
                "INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, mood, is_custom, deleted, updated_at)
                 VALUES(?1, ?2, ?3, ?4, NULL, 0, 1, ?5)
                 ON CONFLICT(id) DO UPDATE SET deleted = 1, updated_at = excluded.updated_at",
                params![clean_id, persona_id, category_id, def_text, now],
            )?;
            Ok(true)
        }
    }

    /// Reset overrides back to Layer 1 (pack `phrases.json`) / Layer 0 (system neutral defaults).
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
    /// Falls back to base defaults if user deleted every phrase in a general category.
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
        let defaults = self.base_entries_for_persona_cat(persona_id, cat);
        let fallback = defaults.into_iter().next().unwrap_or_else(|| BasePhraseSpec {
            id: format!("{persona_id}:{category_id}:fallback"),
            text: cat.label.clone(),
            mood: self.default_mood_for_persona_cat(persona_id, category_id),
            source: "system",
        });
        Ok(PhraseEntry {
            id: fallback.id,
            persona_id: persona_id.to_string(),
            category_id: category_id.to_string(),
            text: fallback.text.clone(),
            default_text: Some(fallback.text),
            mood: fallback.mood.clone(),
            default_mood: Some(fallback.mood),
            source: fallback.source.to_string(),
            is_custom: false,
            is_modified: false,
            allow_add_delete: cat.allow_add_delete,
            vars: cat.vars.clone(),
            required_vars: cat.required_vars.clone(),
        })
    }

    pub fn get_phrase_by_id(&self, phrase_id: &str) -> Result<PhraseEntry> {
        let (persona_id, category_id, _, _, _) = self.resolve_phrase_identity(phrase_id)?;
        let catalog = self.list_pet_phrases(Some(&persona_id), Some(&category_id))?;
        catalog
            .phrases
            .into_iter()
            .find(|p| p.id == phrase_id.trim())
            .ok_or_else(|| VetroError::NotFound(format!("pet phrase '{}'", phrase_id.trim())))
    }
}
