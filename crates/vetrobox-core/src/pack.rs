//! Open VetroPack v2 engine: 100% backward-compatible with v1 packs while unlocking
//! unlimited custom character states (`states` map + cycle-safe `fallback` chain),
//! pack-level `event_moods` remapping, bundled `phrases.json` dialogue packs,
//! strict machine-readable validation, atomic directory/ZIP installation, and ZIP export.

use crate::models::{Result, VetroError};
use crate::phrases::{default_phrase_schema, find_category_meta, validate_phrase_template};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const PACK_SCHEMA_V2: u32 = 2;
pub const MAX_PACK_ARCHIVE_BYTES: u64 = 280 * 1024 * 1024;
pub const MAX_PACK_ARCHIVE_FILES: usize = 160;
pub const MAX_FALLBACK_HOPS: usize = 16;

pub const CORE_STATE_META: &[(&str, &str)] = &[
    ("idle", "待机"),
    ("focus", "专注"),
    ("remind", "提醒"),
    ("pout", "傲娇"),
    ("sleep", "休息"),
];

pub fn core_state_label(key: &str) -> Option<&'static str> {
    CORE_STATE_META
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, label)| *label)
}

pub fn validate_pack_id(id: &str) -> Result<String> {
    let s = id.trim();
    if s.is_empty() || s.len() > 48 {
        return Err(VetroError::Validation(
            "形象包 ID 长度无效（需 1–48 个字符）".into(),
        ));
    }
    if s == "default-prism" {
        return Err(VetroError::Validation(
            "不能覆盖或删除内置默认主题 default-prism".into(),
        ));
    }
    let bytes = s.as_bytes();
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return Err(VetroError::Validation(format!(
            "形象包 ID 必须以小写字母或数字开头：{s}"
        )));
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        return Err(VetroError::Validation(format!(
            "形象包 ID 只能包含小写字母、数字、- 和 _：{s}"
        )));
    }
    Ok(s.to_string())
}

/// Validates any character state/mood key (`idle`, `focus`, `celebrate`, `coffee_break`, ...).
pub fn validate_state_key(raw: &str) -> Result<String> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() || s.len() > 32 {
        return Err(VetroError::Validation(format!(
            "状态标识 '{raw}' 长度无效（需 1–32 个字符）"
        )));
    }
    let bytes = s.as_bytes();
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return Err(VetroError::Validation(format!(
            "状态标识 '{raw}' 必须以小写字母或数字开头"
        )));
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        return Err(VetroError::Validation(format!(
            "状态标识 '{raw}' 只能包含小写字母、数字、- 和 _"
        )));
    }
    Ok(s)
}

pub fn is_safe_rel_path(rel: &str) -> bool {
    let s = rel.trim();
    if s.is_empty()
        || s.starts_with('/')
        || s.starts_with('\\')
        || s.contains(':')
        || s.chars().any(|c| c.is_control())
    {
        return false;
    }
    let p = Path::new(s);
    if p.is_absolute() {
        return false;
    }
    for comp in p.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            Component::CurDir | Component::Normal(_) => {}
        }
    }
    true
}

fn default_pack_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackStateSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

impl PackStateSpec {
    pub fn has_media(&self) -> bool {
        self.image
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
            || self
                .video
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackBackground {
    pub id: String,
    pub label: String,
    pub file: String,
    #[serde(default)]
    pub video: Option<String>,
    #[serde(default)]
    pub object_position: Option<String>,
    #[serde(default)]
    pub data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetPackManifest {
    #[serde(default = "default_pack_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub accent: String,
    #[serde(default)]
    pub accent_secondary: Option<String>,
    #[serde(default)]
    pub renderer: String,
    #[serde(default)]
    pub credit: String,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub avatar: Option<String>,
    /// VetroPack v2 open states dictionary (`idle`, `focus`, `remind`, `pout`, `sleep`, plus unlimited custom states).
    #[serde(default)]
    pub states: BTreeMap<String, PackStateSpec>,
    /// VetroPack v2 event-to-state override map (`due_or_overdue` -> `sigh`, `all_clear_celebrate` -> `celebrate`, ...).
    #[serde(default)]
    pub event_moods: BTreeMap<String, String>,
    /// Optional relative path to bundled dialogue JSON (defaults to `"phrases.json"` if present).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrases_file: Option<String>,
    // Legacy v1 flat chibi fields (auto-synced with `states` on `normalize()` for 100% backward compatibility)
    #[serde(default)]
    pub chibi: Option<String>,
    #[serde(default)]
    pub chibi_focus: Option<String>,
    #[serde(default)]
    pub chibi_remind: Option<String>,
    #[serde(default)]
    pub chibi_sleep: Option<String>,
    #[serde(default)]
    pub chibi_pout: Option<String>,
    #[serde(default)]
    pub chibi_video: Option<String>,
    #[serde(default)]
    pub chibi_focus_video: Option<String>,
    #[serde(default)]
    pub chibi_remind_video: Option<String>,
    #[serde(default)]
    pub chibi_sleep_video: Option<String>,
    #[serde(default)]
    pub chibi_pout_video: Option<String>,
    #[serde(default)]
    pub portrait: Option<String>,
    #[serde(default)]
    pub backgrounds: Vec<PackBackground>,
    /// Runtime populated fields (not required in `pack.json`)
    #[serde(default)]
    pub root_dir: Option<String>,
    #[serde(default)]
    pub has_phrases: bool,
    #[serde(default)]
    pub phrase_count: usize,
}

impl PetPackManifest {
    /// Synchronize legacy v1 `chibi*` fields and v2 `states` dictionary in both directions,
    /// normalize keys to lowercase, and fill clean default labels for the 5 core semantic slots.
    pub fn normalize(&mut self) {
        let mut norm_states: BTreeMap<String, PackStateSpec> = BTreeMap::new();
        for (k, v) in std::mem::take(&mut self.states) {
            let key = k.trim().to_ascii_lowercase();
            if !key.is_empty() {
                norm_states.insert(key, v);
            }
        }
        self.states = norm_states;

        let legacy_slots: [(&str, Option<&str>, Option<&str>); 5] = [
            ("idle", self.chibi.as_deref(), self.chibi_video.as_deref()),
            (
                "focus",
                self.chibi_focus.as_deref(),
                self.chibi_focus_video.as_deref(),
            ),
            (
                "remind",
                self.chibi_remind.as_deref(),
                self.chibi_remind_video.as_deref(),
            ),
            (
                "sleep",
                self.chibi_sleep.as_deref(),
                self.chibi_sleep_video.as_deref(),
            ),
            (
                "pout",
                self.chibi_pout.as_deref(),
                self.chibi_pout_video.as_deref(),
            ),
        ];

        for (slot, leg_img, leg_vid) in legacy_slots {
            let clean_img = leg_img.map(str::trim).filter(|s| !s.is_empty());
            let clean_vid = leg_vid.map(str::trim).filter(|s| !s.is_empty());
            if clean_img.is_some() || clean_vid.is_some() || self.states.contains_key(slot) {
                let entry = self.states.entry(slot.to_string()).or_default();
                if entry.image.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    if let Some(img) = clean_img {
                        entry.image = Some(img.to_string());
                    }
                }
                if entry.video.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    if let Some(vid) = clean_vid {
                        entry.video = Some(vid.to_string());
                    }
                }
            }
        }

        for (k, spec) in &mut self.states {
            if spec.label.as_deref().map(str::trim).unwrap_or("").is_empty() {
                spec.label = Some(
                    core_state_label(k)
                        .map(ToString::to_string)
                        .unwrap_or_else(|| k.clone()),
                );
            }
            if let Some(fb) = spec.fallback.as_mut() {
                let t = fb.trim().to_ascii_lowercase();
                if t.is_empty() {
                    spec.fallback = None;
                } else {
                    *fb = t;
                }
            }
        }

        // Mirror core slots back to legacy fields so older callers remain 100% compatible
        if let Some(st) = self.states.get("idle") {
            if st.image.is_some() {
                self.chibi = st.image.clone();
            }
            if st.video.is_some() {
                self.chibi_video = st.video.clone();
            }
        }
        if let Some(st) = self.states.get("focus") {
            if st.image.is_some() {
                self.chibi_focus = st.image.clone();
            }
            if st.video.is_some() {
                self.chibi_focus_video = st.video.clone();
            }
        }
        if let Some(st) = self.states.get("remind") {
            if st.image.is_some() {
                self.chibi_remind = st.image.clone();
            }
            if st.video.is_some() {
                self.chibi_remind_video = st.video.clone();
            }
        }
        if let Some(st) = self.states.get("sleep") {
            if st.image.is_some() {
                self.chibi_sleep = st.image.clone();
            }
            if st.video.is_some() {
                self.chibi_sleep_video = st.video.clone();
            }
        }
        if let Some(st) = self.states.get("pout") {
            if st.image.is_some() {
                self.chibi_pout = st.image.clone();
            }
            if st.video.is_some() {
                self.chibi_pout_video = st.video.clone();
            }
        }

        // Normalize event_moods keys & targets
        let mut norm_em: BTreeMap<String, String> = BTreeMap::new();
        for (cat, mood) in std::mem::take(&mut self.event_moods) {
            let ck = cat.trim().to_string();
            let mk = mood.trim().to_ascii_lowercase();
            if !ck.is_empty() && !mk.is_empty() {
                norm_em.insert(ck, mk);
            }
        }
        self.event_moods = norm_em;

        if self.renderer.trim().is_empty() {
            let has_vid = self.states.values().any(|s| s.video.is_some())
                || self.backgrounds.iter().any(|b| b.video.is_some());
            self.renderer = if has_vid {
                "video".to_string()
            } else {
                "image".to_string()
            };
        }
        if self.accent.trim().is_empty() {
            self.accent = "#7BA7E1".to_string();
        }
    }

    /// Resolve a requested mood/state key to an available state with media, following
    /// `fallback` links with cycle protection and gracefully ending at `"idle"`.
    pub fn resolve_state_key(&self, requested: &str) -> String {
        let mut cur = requested.trim().to_ascii_lowercase();
        let mut visited: HashSet<String> = HashSet::new();
        for _ in 0..MAX_FALLBACK_HOPS {
            if cur.is_empty() || !visited.insert(cur.clone()) {
                break;
            }
            if let Some(spec) = self.states.get(&cur) {
                if spec.has_media() {
                    return cur;
                }
                if let Some(fb) = &spec.fallback {
                    cur = fb.trim().to_ascii_lowercase();
                    continue;
                }
            }
            break;
        }
        "idle".to_string()
    }

    /// Relative filename for the pack's bundled phrases file (defaults to `"phrases.json"`).
    pub fn effective_phrases_rel(&self) -> &str {
        self.phrases_file
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("phrases.json")
    }

    /// Collect all unique relative asset paths referenced by `pack.json` (media + optional phrases).
    pub fn referenced_asset_paths(&self, include_phrases_if_explicit: bool) -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut push = |opt: Option<&str>| {
            if let Some(raw) = opt {
                let s = raw.trim();
                if !s.is_empty() && seen.insert(s.to_string()) {
                    out.push(s.to_string());
                }
            }
        };
        push(self.avatar.as_deref());
        push(self.portrait.as_deref());
        for st in self.states.values() {
            push(st.image.as_deref());
            push(st.video.as_deref());
        }
        for leg in [
            self.chibi.as_deref(),
            self.chibi_focus.as_deref(),
            self.chibi_remind.as_deref(),
            self.chibi_sleep.as_deref(),
            self.chibi_pout.as_deref(),
            self.chibi_video.as_deref(),
            self.chibi_focus_video.as_deref(),
            self.chibi_remind_video.as_deref(),
            self.chibi_sleep_video.as_deref(),
            self.chibi_pout_video.as_deref(),
        ] {
            push(leg);
        }
        for bg in &self.backgrounds {
            push(Some(bg.file.as_str()));
            push(bg.video.as_deref());
        }
        if include_phrases_if_explicit {
            push(self.phrases_file.as_deref());
        }
        out
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PackPhraseItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mood: Option<String>,
}

impl<'de> Deserialize<'de> for PackPhraseItem {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum RawPhrase {
            Plain(String),
            Obj {
                #[serde(default)]
                id: Option<String>,
                text: String,
                #[serde(default)]
                mood: Option<String>,
            },
        }
        match RawPhrase::deserialize(deserializer)? {
            RawPhrase::Plain(text) => Ok(PackPhraseItem {
                id: None,
                text,
                mood: None,
            }),
            RawPhrase::Obj { id, text, mood } => Ok(PackPhraseItem { id, text, mood }),
        }
    }
}

fn default_phrases_schema_v2() -> u32 {
    2
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PackPhrasesFile {
    #[serde(default = "default_phrases_schema_v2")]
    pub schema_version: u32,
    #[serde(default)]
    pub categories: BTreeMap<String, Vec<PackPhraseItem>>,
}

impl PackPhrasesFile {
    pub fn total_phrases(&self) -> usize {
        self.categories.values().map(Vec::len).sum()
    }
}

/// Load and parse a pack's `phrases.json` from `<packs_dir>/<pack_id>/`.
pub fn load_pack_phrases(packs_dir: &Path, pack_id: &str) -> Option<PackPhrasesFile> {
    if validate_pack_id(pack_id).is_err() {
        return None;
    }
    let dir = packs_dir.join(pack_id);
    if !dir.is_dir() {
        return None;
    }
    let rel = load_pack_manifest_raw(&dir)
        .map(|m| m.effective_phrases_rel().to_string())
        .unwrap_or_else(|| "phrases.json".to_string());
    if !is_safe_rel_path(&rel) {
        return None;
    }
    let p = dir.join(rel);
    let raw = std::fs::read_to_string(&p).ok()?;
    serde_json::from_str::<PackPhrasesFile>(&raw).ok()
}

fn load_pack_manifest_raw(dir: &Path) -> Option<PetPackManifest> {
    let raw = std::fs::read_to_string(dir.join("pack.json")).ok()?;
    let mut m = serde_json::from_str::<PetPackManifest>(&raw).ok()?;
    m.normalize();
    Some(m)
}

pub fn load_pack_by_id(packs_dir: &Path, pack_id: &str) -> Option<PetPackManifest> {
    if validate_pack_id(pack_id).is_err() {
        return None;
    }
    let dir = packs_dir.join(pack_id);
    if !dir.is_dir() {
        return None;
    }
    let mut m = load_pack_manifest_raw(&dir)?;
    m.root_dir = Some(dir.display().to_string());
    if let Some(pf) = load_pack_phrases(packs_dir, &m.id) {
        m.has_phrases = true;
        m.phrase_count = pf.total_phrases();
    }
    Some(m)
}

pub fn load_installed_packs(packs_dir: &Path) -> Vec<PetPackManifest> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(packs_dir) else {
        return out;
    };
    for ent in entries.flatten() {
        let dir = ent.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("pack.json");
        if !manifest_path.is_file() {
            continue;
        }
        if let Some(mut m) = load_pack_manifest_raw(&dir) {
            m.root_dir = Some(dir.display().to_string());
            let rel = m.effective_phrases_rel().to_string();
            if is_safe_rel_path(&rel) {
                if let Ok(raw) = std::fs::read_to_string(dir.join(&rel)) {
                    if let Ok(pf) = serde_json::from_str::<PackPhrasesFile>(&raw) {
                        m.has_phrases = true;
                        m.phrase_count = pf.total_phrases();
                    }
                }
            }
            out.push(m);
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackValidationIssue {
    pub severity: String, // "error" | "warning"
    pub code: String,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackValidationSummary {
    pub pack_id: Option<String>,
    pub name: Option<String>,
    pub schema_version: u32,
    pub state_keys: Vec<String>,
    pub custom_state_keys: Vec<String>,
    pub background_count: usize,
    pub has_phrases: bool,
    pub phrase_categories: usize,
    pub phrase_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackValidationReport {
    pub ok: bool,
    pub strict: bool,
    pub source: String,
    pub errors: Vec<PackValidationIssue>,
    pub warnings: Vec<PackValidationIssue>,
    pub summary: PackValidationSummary,
}

struct VirtualPackSource {
    /// Map of normalized forward-slash relative path -> file contents (for JSON) or existence
    files: HashSet<String>,
    pack_json: Option<String>,
    phrases_json: Option<(String, String)>,
}

fn norm_rel(p: &str) -> String {
    p.trim().replace('\\', "/").trim_start_matches("./").to_string()
}

fn collect_dir_files(root: &Path, cur: &Path, out: &mut HashSet<String>) {
    let Ok(rd) = std::fs::read_dir(cur) else {
        return;
    };
    for ent in rd.flatten() {
        let p = ent.path();
        if p.is_dir() {
            collect_dir_files(root, &p, out);
        } else if p.is_file() {
            if let Ok(rel) = p.strip_prefix(root) {
                let s = rel.to_string_lossy().replace('\\', "/");
                out.insert(s);
            }
        }
    }
}

fn read_pack_source(path: &Path) -> std::result::Result<VirtualPackSource, Vec<PackValidationIssue>> {
    if path.is_dir() {
        let mut files = HashSet::new();
        collect_dir_files(path, path, &mut files);
        let pj_path = path.join("pack.json");
        let pack_json = if pj_path.is_file() {
            Some(std::fs::read_to_string(&pj_path).map_err(|e| {
                vec![PackValidationIssue {
                    severity: "error".into(),
                    code: "READ_MANIFEST_FAILED".into(),
                    path: "pack.json".into(),
                    message: format!("读取 pack.json 失败：{e}"),
                }]
            })?)
        } else {
            None
        };
        let mut phrases_rel = "phrases.json".to_string();
        if let Some(raw) = &pack_json {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
                if let Some(pf) = val.get("phrases_file").and_then(|v| v.as_str()) {
                    if !pf.trim().is_empty() {
                        phrases_rel = norm_rel(pf);
                    }
                }
            }
        }
        let phrases_json = if is_safe_rel_path(&phrases_rel) && path.join(&phrases_rel).is_file() {
            let txt = std::fs::read_to_string(path.join(&phrases_rel)).map_err(|e| {
                vec![PackValidationIssue {
                    severity: "error".into(),
                    code: "READ_PHRASES_FAILED".into(),
                    path: phrases_rel.clone(),
                    message: format!("读取 {phrases_rel} 失败：{e}"),
                }]
            })?;
            Some((phrases_rel, txt))
        } else {
            None
        };
        return Ok(VirtualPackSource {
            files,
            pack_json,
            phrases_json,
        });
    }

    if path.is_file() {
        let file = std::fs::File::open(path).map_err(|e| {
            vec![PackValidationIssue {
                severity: "error".into(),
                code: "OPEN_ZIP_FAILED".into(),
                path: path.display().to_string(),
                message: format!("打开压缩包失败：{e}"),
            }]
        })?;
        let mut archive = ZipArchive::new(file).map_err(|e| {
            vec![PackValidationIssue {
                severity: "error".into(),
                code: "INVALID_ZIP".into(),
                path: path.display().to_string(),
                message: format!("不是有效的 ZIP 压缩包：{e}"),
            }]
        })?;
        if archive.len() > MAX_PACK_ARCHIVE_FILES {
            return Err(vec![PackValidationIssue {
                severity: "error".into(),
                code: "ZIP_TOO_MANY_FILES".into(),
                path: path.display().to_string(),
                message: format!("压缩包文件数过多（超过 {MAX_PACK_ARCHIVE_FILES} 个）"),
            }]);
        }

        let mut prefix: Option<String> = None;
        let mut total_bytes: u64 = 0;
        let mut raw_entries: Vec<(String, u64)> = Vec::new();
        for i in 0..archive.len() {
            let entry = archive.by_index(i).map_err(|e| {
                vec![PackValidationIssue {
                    severity: "error".into(),
                    code: "ZIP_READ_ERROR".into(),
                    path: format!("entry#{i}"),
                    message: format!("读取 ZIP 条目失败：{e}"),
                }]
            })?;
            let name = entry.name().replace('\\', "/");
            if name.starts_with('/') || name.contains("..") || name.contains(':') {
                return Err(vec![PackValidationIssue {
                    severity: "error".into(),
                    code: "ZIP_PATH_TRAVERSAL".into(),
                    path: name.clone(),
                    message: format!("压缩包内包含危险路径：{name}"),
                }]);
            }
            if entry.is_dir() {
                continue;
            }
            total_bytes = total_bytes.saturating_add(entry.size());
            if total_bytes > MAX_PACK_ARCHIVE_BYTES {
                return Err(vec![PackValidationIssue {
                    severity: "error".into(),
                    code: "ZIP_TOO_LARGE".into(),
                    path: path.display().to_string(),
                    message: "压缩包解压总大小超过 280 MB 安全上限".into(),
                }]);
            }
            let trimmed = name.trim_start_matches("./");
            let parts: Vec<&str> = trimmed.split('/').filter(|p| !p.is_empty()).collect();
            if parts.len() == 1 && parts[0].eq_ignore_ascii_case("pack.json") {
                prefix = Some(String::new());
            } else if prefix.is_none() && parts.len() == 2 && parts[1].eq_ignore_ascii_case("pack.json") {
                prefix = Some(format!("{}/", parts[0]));
            }
            raw_entries.push((trimmed.to_string(), i as u64));
        }

        let Some(pfx) = prefix else {
            return Err(vec![PackValidationIssue {
                severity: "error".into(),
                code: "MISSING_MANIFEST".into(),
                path: "pack.json".into(),
                message: "压缩包中缺少顶层 pack.json，无法识别为有效的 VetroPack".into(),
            }]);
        };

        let mut files = HashSet::new();
        let mut pack_json = None;
        let mut json_candidates: HashSet<String> = HashSet::new();
        for (full_name, idx) in &raw_entries {
            let rel = if pfx.is_empty() {
                full_name.clone()
            } else if let Some(stripped) = full_name.strip_prefix(&pfx) {
                stripped.to_string()
            } else {
                continue;
            };
            if rel.eq_ignore_ascii_case("pack.json") {
                let mut e = archive.by_index(*idx as usize).unwrap();
                let mut txt = String::new();
                e.read_to_string(&mut txt).map_err(|err| {
                    vec![PackValidationIssue {
                        severity: "error".into(),
                        code: "READ_MANIFEST_FAILED".into(),
                        path: "pack.json".into(),
                        message: format!("读取 pack.json 失败：{err}"),
                    }]
                })?;
                pack_json = Some(txt);
            }
            if rel.ends_with(".json") {
                json_candidates.insert(rel.clone());
            }
            files.insert(rel);
        }

        let mut phrases_rel = "phrases.json".to_string();
        if let Some(raw) = &pack_json {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
                if let Some(pf) = val.get("phrases_file").and_then(|v| v.as_str()) {
                    if !pf.trim().is_empty() {
                        phrases_rel = norm_rel(pf);
                    }
                }
            }
        }
        let mut phrases_json = None;
        if json_candidates.contains(&phrases_rel) {
            let full_target = format!("{pfx}{phrases_rel}");
            if let Ok(mut e) = archive.by_name(&full_target) {
                let mut txt = String::new();
                e.read_to_string(&mut txt).map_err(|err| {
                    vec![PackValidationIssue {
                        severity: "error".into(),
                        code: "READ_PHRASES_FAILED".into(),
                        path: phrases_rel.clone(),
                        message: format!("读取 {phrases_rel} 失败：{err}"),
                    }]
                })?;
                phrases_json = Some((phrases_rel, txt));
            }
        }

        return Ok(VirtualPackSource {
            files,
            pack_json,
            phrases_json,
        });
    }

    Err(vec![PackValidationIssue {
        severity: "error".into(),
        code: "PATH_NOT_FOUND".into(),
        path: path.display().to_string(),
        message: format!("路径不存在：{}", path.display()),
    }])
}

/// Comprehensive machine-readable validator for any VetroPack directory or `.zip` archive.
pub fn validate_pack_path(path: &Path, strict: bool) -> PackValidationReport {
    let mut errors: Vec<PackValidationIssue> = Vec::new();
    let mut warnings: Vec<PackValidationIssue> = Vec::new();
    let mut summary = PackValidationSummary {
        pack_id: None,
        name: None,
        schema_version: 1,
        state_keys: Vec::new(),
        custom_state_keys: Vec::new(),
        background_count: 0,
        has_phrases: false,
        phrase_categories: 0,
        phrase_count: 0,
    };

    let src = match read_pack_source(path) {
        Ok(s) => s,
        Err(errs) => {
            return PackValidationReport {
                ok: false,
                strict,
                source: path.display().to_string(),
                errors: errs,
                warnings,
                summary,
            };
        }
    };

    let Some(raw_manifest) = src.pack_json else {
        errors.push(PackValidationIssue {
            severity: "error".into(),
            code: "MISSING_MANIFEST".into(),
            path: "pack.json".into(),
            message: "目录中缺少 pack.json".into(),
        });
        return PackValidationReport {
            ok: false,
            strict,
            source: path.display().to_string(),
            errors,
            warnings,
            summary,
        };
    };

    let mut manifest = match serde_json::from_str::<PetPackManifest>(&raw_manifest) {
        Ok(m) => m,
        Err(e) => {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "INVALID_MANIFEST_JSON".into(),
                path: "pack.json".into(),
                message: format!("pack.json 解析失败：{e}"),
            });
            return PackValidationReport {
                ok: false,
                strict,
                source: path.display().to_string(),
                errors,
                warnings,
                summary,
            };
        }
    };

    // Validate raw state keys before normalize
    for raw_k in manifest.states.keys() {
        if let Err(e) = validate_state_key(raw_k) {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "INVALID_STATE_KEY".into(),
                path: format!("pack.json#states.{raw_k}"),
                message: e.to_string(),
            });
        }
    }

    manifest.normalize();
    summary.pack_id = Some(manifest.id.clone());
    summary.name = Some(manifest.name.clone());
    summary.schema_version = manifest.schema_version;
    summary.background_count = manifest.backgrounds.len();

    if let Err(e) = validate_pack_id(&manifest.id) {
        errors.push(PackValidationIssue {
            severity: "error".into(),
            code: "INVALID_PACK_ID".into(),
            path: "pack.json#id".into(),
            message: e.to_string(),
        });
    }
    if manifest.name.trim().is_empty() || manifest.name.chars().count() > 40 {
        errors.push(PackValidationIssue {
            severity: "error".into(),
            code: "INVALID_PACK_NAME".into(),
            path: "pack.json#name".into(),
            message: "pack.json 的 name 不能为空且不能超过 40 个字符".into(),
        });
    }

    let core_set: HashSet<&str> = CORE_STATE_META.iter().map(|(k, _)| *k).collect();
    for k in manifest.states.keys() {
        summary.state_keys.push(k.clone());
        if !core_set.contains(k.as_str()) {
            summary.custom_state_keys.push(k.clone());
        }
    }

    // Must have an `idle` state with at least an image or video
    match manifest.states.get("idle") {
        Some(idle) if idle.has_media() => {}
        _ => {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "MISSING_IDLE_STATE".into(),
                path: "pack.json#states.idle".into(),
                message: "至少需要提供 states.idle.image（或旧字段 chibi）作为默认待机形象".into(),
            });
        }
    }

    // Check every referenced asset file exists and is path-safe
    let check_asset = |field: String,
                       rel_opt: Option<&str>,
                       required: bool,
                       errors: &mut Vec<PackValidationIssue>,
                       warnings: &mut Vec<PackValidationIssue>| {
        let Some(raw) = rel_opt.map(str::trim).filter(|s| !s.is_empty()) else {
            return;
        };
        if !is_safe_rel_path(raw) {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "UNSAFE_ASSET_PATH".into(),
                path: field,
                message: format!("不安全的相对路径：{raw}"),
            });
            return;
        }
        let n = norm_rel(raw);
        if !src.files.contains(&n) {
            let issue = PackValidationIssue {
                severity: if required { "error" } else { "warning" }.into(),
                code: "MISSING_ASSET_FILE".into(),
                path: field,
                message: format!("引用的素材文件不存在：{n}"),
            };
            if required {
                errors.push(issue);
            } else {
                warnings.push(issue);
            }
        }
    };

    check_asset(
        "pack.json#avatar".into(),
        manifest.avatar.as_deref(),
        true,
        &mut errors,
        &mut warnings,
    );
    check_asset(
        "pack.json#portrait".into(),
        manifest.portrait.as_deref(),
        false,
        &mut errors,
        &mut warnings,
    );
    for (k, st) in &manifest.states {
        check_asset(
            format!("pack.json#states.{k}.image"),
            st.image.as_deref(),
            true,
            &mut errors,
            &mut warnings,
        );
        check_asset(
            format!("pack.json#states.{k}.video"),
            st.video.as_deref(),
            true,
            &mut errors,
            &mut warnings,
        );
    }
    for (idx, bg) in manifest.backgrounds.iter().enumerate() {
        if bg.id.trim().is_empty() {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "EMPTY_BG_ID".into(),
                path: format!("pack.json#backgrounds[{idx}].id"),
                message: "壁纸条目缺少 id".into(),
            });
        }
        check_asset(
            format!("pack.json#backgrounds[{idx}].file"),
            Some(bg.file.as_str()),
            true,
            &mut errors,
            &mut warnings,
        );
        check_asset(
            format!("pack.json#backgrounds[{idx}].video"),
            bg.video.as_deref(),
            true,
            &mut errors,
            &mut warnings,
        );
    }

    // Check fallback chains for cycles and dangling references
    for (k, st) in &manifest.states {
        if let Some(fb) = &st.fallback {
            if let Err(e) = validate_state_key(fb) {
                errors.push(PackValidationIssue {
                    severity: "error".into(),
                    code: "INVALID_FALLBACK_KEY".into(),
                    path: format!("pack.json#states.{k}.fallback"),
                    message: e.to_string(),
                });
                continue;
            }
            if fb != "idle" && !manifest.states.contains_key(fb) {
                errors.push(PackValidationIssue {
                    severity: "error".into(),
                    code: "DANGLING_FALLBACK".into(),
                    path: format!("pack.json#states.{k}.fallback"),
                    message: format!("状态 '{k}' 的 fallback 指向了未定义的状态 '{fb}'"),
                });
                continue;
            }
            let mut visited = HashSet::new();
            visited.insert(k.clone());
            let mut cur = fb.clone();
            for _ in 0..MAX_FALLBACK_HOPS {
                if !visited.insert(cur.clone()) {
                    errors.push(PackValidationIssue {
                        severity: "error".into(),
                        code: "FALLBACK_CYCLE".into(),
                        path: format!("pack.json#states.{k}.fallback"),
                        message: format!("状态 '{k}' 的 fallback 链路存在循环引用（回到 '{cur}'）"),
                    });
                    break;
                }
                match manifest.states.get(&cur).and_then(|s| s.fallback.clone()) {
                    Some(next) => cur = next,
                    None => break,
                }
            }
        }
    }

    // Validate event_moods
    for (cat_id, mood_key) in &manifest.event_moods {
        if find_category_meta(cat_id).is_none() {
            warnings.push(PackValidationIssue {
                severity: "warning".into(),
                code: "UNKNOWN_EVENT_CATEGORY".into(),
                path: format!("pack.json#event_moods.{cat_id}"),
                message: format!("未识别的事件类别 '{cat_id}'（系统会忽略）"),
            });
        }
        if let Err(e) = validate_state_key(mood_key) {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "INVALID_EVENT_MOOD".into(),
                path: format!("pack.json#event_moods.{cat_id}"),
                message: e.to_string(),
            });
        } else if mood_key != "idle" && !manifest.states.contains_key(mood_key) {
            warnings.push(PackValidationIssue {
                severity: "warning".into(),
                code: "UNMAPPED_EVENT_MOOD".into(),
                path: format!("pack.json#event_moods.{cat_id}"),
                message: format!(
                    "event_moods.{cat_id} 指向状态 '{mood_key}'，但当前包未定义该状态素材（运行时将回退 idle）"
                ),
            });
        }
    }

    // Validate optional explicit phrases_file existence
    if let Some(explicit_pf) = manifest.phrases_file.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !is_safe_rel_path(explicit_pf) {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "UNSAFE_PHRASES_PATH".into(),
                path: "pack.json#phrases_file".into(),
                message: format!("不安全的 phrases_file 路径：{explicit_pf}"),
            });
        } else if !src.files.contains(&norm_rel(explicit_pf)) {
            errors.push(PackValidationIssue {
                severity: "error".into(),
                code: "MISSING_PHRASES_FILE".into(),
                path: "pack.json#phrases_file".into(),
                message: format!("声明的台词文件不存在：{explicit_pf}"),
            });
        }
    }

    // Validate bundled phrases.json
    if let Some((pf_rel, pf_raw)) = src.phrases_json {
        match serde_json::from_str::<PackPhrasesFile>(&pf_raw) {
            Ok(pf) => {
                summary.has_phrases = true;
                summary.phrase_categories = pf.categories.len();
                summary.phrase_count = pf.total_phrases();
                let mut seen_ids: HashSet<String> = HashSet::new();
                for (cat_id, items) in &pf.categories {
                    let Some(cat) = find_category_meta(cat_id) else {
                        warnings.push(PackValidationIssue {
                            severity: "warning".into(),
                            code: "UNKNOWN_PHRASE_CATEGORY".into(),
                            path: format!("{pf_rel}#categories.{cat_id}"),
                            message: format!("未识别的台词分类 '{cat_id}'（系统将忽略）"),
                        });
                        continue;
                    };
                    if items.is_empty() {
                        warnings.push(PackValidationIssue {
                            severity: "warning".into(),
                            code: "EMPTY_PHRASE_CATEGORY".into(),
                            path: format!("{pf_rel}#categories.{cat_id}"),
                            message: format!("分类 '{cat_id}' 为空列表，运行时将回退系统默认台词"),
                        });
                    }
                    for (idx, item) in items.iter().enumerate() {
                        let loc = format!("{pf_rel}#categories.{cat_id}[{idx}]");
                        if let Some(id_val) = item.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            let scoped = format!("{cat_id}:{id_val}");
                            if !seen_ids.insert(scoped) {
                                errors.push(PackValidationIssue {
                                    severity: "error".into(),
                                    code: "DUPLICATE_PHRASE_ID".into(),
                                    path: loc.clone(),
                                    message: format!("分类 '{cat_id}' 内存在重复台词 id '{id_val}'"),
                                });
                            }
                        }
                        if let Err(e) = validate_phrase_template(&item.text, cat) {
                            errors.push(PackValidationIssue {
                                severity: "error".into(),
                                code: "INVALID_PHRASE_TEMPLATE".into(),
                                path: loc.clone(),
                                message: e.to_string(),
                            });
                        }
                        if let Some(m) = item.mood.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            match validate_state_key(m) {
                                Err(e) => errors.push(PackValidationIssue {
                                    severity: "error".into(),
                                    code: "INVALID_PHRASE_MOOD".into(),
                                    path: format!("{loc}.mood"),
                                    message: e.to_string(),
                                }),
                                Ok(norm_m) => {
                                    if norm_m != "idle" && !manifest.states.contains_key(&norm_m) {
                                        warnings.push(PackValidationIssue {
                                            severity: "warning".into(),
                                            code: "UNMAPPED_PHRASE_MOOD".into(),
                                            path: format!("{loc}.mood"),
                                            message: format!(
                                                "台词指定了状态 '{norm_m}'，但当前包未定义该状态素材（运行时将回退 idle）"
                                            ),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Err(e) => {
                errors.push(PackValidationIssue {
                    severity: "error".into(),
                    code: "INVALID_PHRASES_JSON".into(),
                    path: pf_rel,
                    message: format!("台词文件 JSON 解析失败：{e}"),
                });
            }
        }
    }

    let ok = errors.is_empty() && (!strict || warnings.is_empty());
    PackValidationReport {
        ok,
        strict,
        source: path.display().to_string(),
        errors,
        warnings,
        summary,
    }
}

/// Scaffold a clean VetroPack v2 starter directory ready for AI/creator authoring.
pub fn scaffold_pack(
    target_dir: &Path,
    id: &str,
    name: &str,
    subtitle: Option<&str>,
    accent: Option<&str>,
) -> Result<PathBuf> {
    let clean_id = validate_pack_id(id)?;
    let clean_name = name.trim();
    if clean_name.is_empty() || clean_name.chars().count() > 40 {
        return Err(VetroError::Validation("角色名称不能为空且不超过 40 字".into()));
    }
    let out_dir = if target_dir
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(&clean_id))
    {
        target_dir.to_path_buf()
    } else {
        target_dir.join(&clean_id)
    };
    if out_dir.join("pack.json").exists() {
        return Err(VetroError::Validation(format!(
            "目标目录已存在 pack.json：{}",
            out_dir.display()
        )));
    }
    std::fs::create_dir_all(&out_dir)?;

    let mut states = BTreeMap::new();
    states.insert(
        "idle".to_string(),
        PackStateSpec {
            label: Some("待机".to_string()),
            image: Some("chibi_idle.png".to_string()),
            video: None,
            fallback: None,
        },
    );

    let manifest = serde_json::json!({
        "schema_version": PACK_SCHEMA_V2,
        "id": clean_id,
        "name": clean_name,
        "subtitle": subtitle.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("自定义角色包"),
        "accent": accent.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("#60A5FA"),
        "renderer": "image",
        "credit": "Created with VetroPack v2",
        "license": "Personal Use",
        "states": states,
        "event_moods": {},
        "phrases_file": "phrases.json",
        "backgrounds": []
    });
    std::fs::write(
        out_dir.join("pack.json"),
        format!("{}\n", serde_json::to_string_pretty(&manifest)?),
    )?;

    // Build starter phrases.json from system default-prism so AI has every category & valid template variable ready
    let schema = default_phrase_schema();
    let mut cats: BTreeMap<String, Vec<serde_json::Value>> = BTreeMap::new();
    if let Some(prism) = schema.phrases.get("default-prism") {
        for cat in &schema.categories {
            if let Some(list) = prism.get(&cat.id) {
                let items: Vec<serde_json::Value> = list
                    .iter()
                    .enumerate()
                    .map(|(i, p)| {
                        serde_json::json!({
                            "id": format!("{}_{}", cat.id, i + 1),
                            "text": p.text,
                            "mood": cat.mood
                        })
                    })
                    .collect();
                cats.insert(cat.id.clone(), items);
            }
        }
    }
    let phrases_doc = serde_json::json!({
        "schema_version": PACK_SCHEMA_V2,
        "categories": cats
    });
    std::fs::write(
        out_dir.join("phrases.json"),
        format!("{}\n", serde_json::to_string_pretty(&phrases_doc)?),
    )?;

    Ok(out_dir)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for ent in std::fs::read_dir(src)? {
        let ent = ent?;
        let p = ent.path();
        let name = ent.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str.ends_with(".tmp") {
            continue;
        }
        let target = dst.join(&name);
        if p.is_dir() {
            copy_dir_recursive(&p, &target)?;
        } else if p.is_file() {
            std::fs::copy(&p, &target)?;
        }
    }
    Ok(())
}

/// Validate and atomically install a VetroPack from either a local folder or a `.zip` file.
pub fn install_pack_from_path(src: &Path, packs_dir: &Path) -> Result<PetPackManifest> {
    install_pack_from_path_with_expected_id(src, packs_dir, None)
}

/// Validate and atomically install a VetroPack directory or `.zip` into `packs_dir/<pack_id>`,
/// optionally enforcing `expected_pack_id` (used by remote registry installs) and streaming
/// zip-bomb limits (`MAX_PACK_ARCHIVE_FILES` & `MAX_PACK_ARCHIVE_BYTES`) during extraction.
pub fn install_pack_from_path_with_expected_id(
    src: &Path,
    packs_dir: &Path,
    expected_pack_id: Option<&str>,
) -> Result<PetPackManifest> {
    if let Some(exp) = expected_pack_id {
        validate_pack_id(exp)?;
    }
    let report = validate_pack_path(src, false);
    if !report.ok {
        let msgs: Vec<String> = report
            .errors
            .iter()
            .take(5)
            .map(|e| format!("[{}] {}: {}", e.code, e.path, e.message))
            .collect();
        return Err(VetroError::Validation(format!(
            "角色包校验未通过，拒绝安装：\n{}",
            msgs.join("\n")
        )));
    }
    let pack_id = report
        .summary
        .pack_id
        .ok_or_else(|| VetroError::Validation("无法解析角色包 ID".into()))?;
    validate_pack_id(&pack_id)?;
    if let Some(exp) = expected_pack_id {
        let clean_exp = exp.trim();
        if pack_id != clean_exp {
            return Err(VetroError::Validation(format!(
                "压缩包内的 pack.json id ({pack_id}) 与目标 ({clean_exp}) 不一致"
            )));
        }
    }

    std::fs::create_dir_all(packs_dir)?;
    let stage_dir = packs_dir.join(format!(".stage-{pack_id}-{}", uuid::Uuid::now_v7()));
    if let Err(e) = std::fs::create_dir_all(&stage_dir) {
        return Err(VetroError::Io(e));
    }

    let stage_res: Result<()> = (|| {
        if src.is_dir() {
            copy_dir_recursive(src, &stage_dir)?;
        } else {
            let file = std::fs::File::open(src)?;
            let mut archive = ZipArchive::new(file)
                .map_err(|e| VetroError::Validation(format!("打开 ZIP 失败：{e}")))?;
            if archive.len() > MAX_PACK_ARCHIVE_FILES {
                return Err(VetroError::Validation(format!(
                    "压缩包文件数超过上限 ({MAX_PACK_ARCHIVE_FILES})"
                )));
            }
            // Prefer root `pack.json` over nested `<folder>/pack.json`, matching `validate_pack_path`
            let mut has_root_manifest = false;
            let mut nested_prefix: Option<String> = None;
            for i in 0..archive.len() {
                let entry = archive
                    .by_index(i)
                    .map_err(|e| VetroError::Validation(format!("读取 ZIP 失败：{e}")))?;
                if entry.is_dir() {
                    continue;
                }
                let name = entry.name().replace('\\', "/");
                let trimmed = name.trim_start_matches("./");
                let parts: Vec<&str> = trimmed.split('/').filter(|p| !p.is_empty()).collect();
                if parts.len() == 1 && parts[0].eq_ignore_ascii_case("pack.json") {
                    has_root_manifest = true;
                    break;
                }
                if nested_prefix.is_none()
                    && parts.len() == 2
                    && parts[1].eq_ignore_ascii_case("pack.json")
                {
                    nested_prefix = Some(format!("{}/", parts[0]));
                }
            }
            let prefix = if has_root_manifest {
                String::new()
            } else {
                nested_prefix.unwrap_or_default()
            };

            let mut total_bytes: u64 = 0;
            let mut extracted_files: usize = 0;
            let mut buf = [0u8; 64 * 1024];
            for i in 0..archive.len() {
                let mut entry = archive
                    .by_index(i)
                    .map_err(|e| VetroError::Validation(format!("读取 ZIP 失败：{e}")))?;
                if entry.is_dir() {
                    continue;
                }
                let raw = entry.name().replace('\\', "/");
                let trimmed = raw.trim_start_matches("./");
                let rel = if prefix.is_empty() {
                    trimmed.to_string()
                } else if let Some(s) = trimmed.strip_prefix(&prefix) {
                    s.to_string()
                } else {
                    continue;
                };
                if rel.is_empty() {
                    continue;
                }
                if !is_safe_rel_path(&rel) {
                    return Err(VetroError::Validation(format!("拒绝提取不安全路径：{rel}")));
                }
                extracted_files += 1;
                if extracted_files > MAX_PACK_ARCHIVE_FILES {
                    return Err(VetroError::Validation(format!(
                        "压缩包文件数超过上限 ({MAX_PACK_ARCHIVE_FILES})"
                    )));
                }
                let out_path = stage_dir.join(&rel);
                if let Some(parent) = out_path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let mut out_file = std::fs::File::create(&out_path)?;
                loop {
                    let n = entry.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    total_bytes = total_bytes.saturating_add(n as u64);
                    if total_bytes > MAX_PACK_ARCHIVE_BYTES {
                        return Err(VetroError::Validation(format!(
                            "压缩包解压体积超过 {} MB 安全上限，已终止",
                            MAX_PACK_ARCHIVE_BYTES / (1024 * 1024)
                        )));
                    }
                    out_file.write_all(&buf[..n])?;
                }
            }
            if !stage_dir.join("pack.json").is_file() {
                return Err(VetroError::Validation("解压后缺少 pack.json".into()));
            }
        }
        Ok(())
    })();

    if let Err(e) = stage_res {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return Err(e);
    }

    let final_dir = packs_dir.join(&pack_id);
    let backup_dir = packs_dir.join(format!(".bak-{pack_id}-{}", uuid::Uuid::now_v7()));
    let had_existing = final_dir.exists();
    if had_existing {
        if let Err(e) = std::fs::rename(&final_dir, &backup_dir) {
            let _ = std::fs::remove_dir_all(&stage_dir);
            return Err(VetroError::Io(e));
        }
    }
    if let Err(e) = std::fs::rename(&stage_dir, &final_dir) {
        if had_existing {
            let _ = std::fs::rename(&backup_dir, &final_dir);
        }
        let _ = std::fs::remove_dir_all(&stage_dir);
        return Err(VetroError::Io(e));
    }
    if had_existing {
        let _ = std::fs::remove_dir_all(&backup_dir);
    }

    load_pack_by_id(packs_dir, &pack_id)
        .ok_or_else(|| VetroError::Validation(format!("安装后读取角色包 '{pack_id}' 失败")))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackExportReport {
    pub pack_id: String,
    pub output_zip: String,
    pub file_count: usize,
    pub size_bytes: u64,
}

/// Export an installed pack cleanly into a shareable `.zip` (`<id>/pack.json`, `phrases.json`, and all referenced assets).
pub fn export_pack_to_zip(packs_dir: &Path, pack_id: &str, out_zip: &Path) -> Result<PackExportReport> {
    let clean_id = validate_pack_id(pack_id)?;
    let pack_dir = packs_dir.join(&clean_id);
    let manifest = load_pack_by_id(packs_dir, &clean_id)
        .ok_or_else(|| VetroError::NotFound(format!("未找到已安装的角色包 '{clean_id}'")))?;

    if let Some(parent) = out_zip.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let file = std::fs::File::create(out_zip)?;
    let mut zw = ZipWriter::new(file);
    let mut written = 0usize;

    let mut add_file = |rel: &str| -> Result<()> {
        let rel_norm = norm_rel(rel);
        if !is_safe_rel_path(&rel_norm) {
            return Ok(());
        }
        let full = pack_dir.join(&rel_norm);
        if !full.is_file() {
            return Ok(());
        }
        let lower = rel_norm.to_ascii_lowercase();
        let method = if lower.ends_with(".mp4")
            || lower.ends_with(".webm")
            || lower.ends_with(".webp")
            || lower.ends_with(".png")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
        {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let opts = SimpleFileOptions::default().compression_method(method);
        let zip_entry = format!("{clean_id}/{rel_norm}");
        zw.start_file(zip_entry, opts)
            .map_err(|e| VetroError::Validation(format!("写入 ZIP 失败：{e}")))?;
        let bytes = std::fs::read(&full)?;
        zw.write_all(&bytes)?;
        written += 1;
        Ok(())
    };

    add_file("pack.json")?;
    let phrases_rel = manifest.effective_phrases_rel().to_string();
    if pack_dir.join(&phrases_rel).is_file() {
        add_file(&phrases_rel)?;
    }
    for rel in manifest.referenced_asset_paths(false) {
        if rel != phrases_rel && rel != "pack.json" {
            add_file(&rel)?;
        }
    }

    zw.finish()
        .map_err(|e| VetroError::Validation(format!("封装 ZIP 失败：{e}")))?;
    let size_bytes = std::fs::metadata(out_zip)?.len();
    Ok(PackExportReport {
        pack_id: clean_id,
        output_zip: out_zip.display().to_string(),
        file_count: written,
        size_bytes,
    })
}

pub fn remove_installed_pack(packs_dir: &Path, pack_id: &str) -> Result<bool> {
    let clean_id = validate_pack_id(pack_id)?;
    let dir = packs_dir.join(&clean_id);
    if !dir.is_dir() {
        return Ok(false);
    }
    std::fs::remove_dir_all(&dir)?;
    Ok(true)
}
