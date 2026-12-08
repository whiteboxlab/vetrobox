export type TimeKind = "fixed" | "open_day" | "ongoing" | "inbox";
export type ItemStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "overdue"
  | "unsettled"
  | "missed"
  | "skipped"
  | "archived";
export type Priority = "low" | "normal" | "high" | "critical";
export type ReminderTier = "none" | "bubble" | "portrait_card";
export type GlassTheme = "obsidian" | "daylight" | "system";
export type GlassIntensity = "matte" | "subtle" | "liquid";
export type BreathMode = "off" | "gentle" | "parallax";

export interface ChecklistStep {
  id: string;
  text: string;
  done: boolean;
}

export interface AnchorLink {
  label: string;
  url: string;
}

export interface CopySnippet {
  label: string;
  content: string;
}

export interface ActionPlaybook {
  summary_md: string;
  steps: ChecklistStep[];
  links: AnchorLink[];
  local_paths: string[];
  copy_snippets: CopySnippet[];
  cost_note?: string | null;
  materials: string[];
}

export interface RecurrenceRule {
  weekday_mask: number; // bit0=Mon .. bit6=Sun, 127=everyday
  start_hhmm?: string | null;
  duration_min?: number | null;
}

export interface SourceAnchor {
  agent: string;
  session_id?: string | null;
  workspace?: string | null;
  project?: string | null;
}

export interface Item {
  id: string;
  title: string;
  time_kind: TimeKind;
  status: ItemStatus;
  priority: Priority;
  color_tag: string;
  tags: string[];
  start_at?: number | null;
  end_at?: number | null;
  due_at?: number | null;
  planned_min?: number | null;
  actual_start_at?: number | null;
  actual_end_at?: number | null;
  completed_at?: number | null;
  completion_note?: string | null;
  skip_reason?: string | null;
  is_daily: boolean;
  recurrence?: RecurrenceRule | null;
  reminder_tier: ReminderTier;
  remind_before_min: number;
  source: SourceAnchor;
  has_detail: boolean;
  playbook?: ActionPlaybook | null;
  version: number;
  device_id: string;
  created_at: number;
  updated_at: number;
  deleted_at?: number | null;
}

export interface DailyOccurrence {
  id: string;
  item_id: string;
  logical_date: string;
  status: ItemStatus;
  actual_start_at?: number | null;
  actual_end_at?: number | null;
  completed_at?: number | null;
  completion_note?: string | null;
  skip_reason?: string | null;
  settled_at?: number | null;
  version: number;
  updated_at: number;
}

export interface DailyItemView {
  item: Item;
  occurrence: DailyOccurrence;
  current_streak: number;
  best_streak: number;
}

export interface UnsettledDaily {
  occurrence: DailyOccurrence;
  item_title: string;
  color_tag: string;
  source_agent: string;
}

export interface RolloverSummary {
  logical_today: string;
  spawned_count: number;
  newly_unsettled_count: number;
  newly_overdue_count: number;
  unsettled_occurrences: UnsettledDaily[];
  overdue_items: Item[];
}

export interface FocusSession {
  id: string;
  item_id?: string | null;
  occurrence_id?: string | null;
  mode: "stopwatch" | "pomodoro";
  target_min?: number | null;
  started_at: number;
  ended_at?: number | null;
  elapsed_sec: number;
  completed: boolean;
  note?: string | null;
}

export interface AuditEntry {
  tx_id: string;
  seq: number;
  actor: string;
  session_id?: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  undone: boolean;
  created_at: number;
}

export interface HeatmapDay {
  date: string;
  completed: number;
  missed: number;
  skipped: number;
  focus_min: number;
}

export interface CountBucket {
  key: string;
  count: number;
  completed: number;
  minutes: number;
}

export interface AnalyticsReport {
  range_days: number;
  generated_at: number;
  logical_today: string;
  total_items: number;
  completed_items: number;
  overdue_items: number;
  ongoing_items: number;
  daily_completion_rate: number;
  total_focus_min: number;
  avg_planned_min: number;
  avg_actual_min: number;
  avg_procrastination_min: number;
  best_active_streak: number;
  heatmap: HeatmapDay[];
  by_agent: CountBucket[];
  by_tag: CountBucket[];
  by_weekday: CountBucket[];
  by_hour: CountBucket[];
  skip_reasons: CountBucket[];
}

export interface AppSettings {
  rollover_hour: number;
  rollover_minute: number;
  theme: GlassTheme;
  glass_intensity: GlassIntensity;
  glass_blur: number;
  breath_mode: BreathMode;
  bg_opacity: number;
  pure_mode: boolean;
  show_portrait: boolean;
  active_pack_id: string;
  active_bg_id?: string | null;
  autostart: boolean;
  start_minimized_to_pet: boolean;
  quick_hotkey: string;
  pet_x: number;
  pet_y: number;
  pet_scale: number;
  evening_checkin_hhmm: string;
}

export interface PackBackground {
  id: string;
  label: string;
  file: string;
  video?: string | null;
  objectPosition?: string;
  url?: string;
  videoUrl?: string;
}

export type PetMood = "idle" | "focus" | "remind" | "sleep" | "pout";

export interface PetPack {
  id: string;
  name: string;
  subtitle: string;
  accent: string;
  accentSecondary: string;
  agentKey?: string;
  renderer: "prism" | "image" | "sprite" | "video" | "live2d";
  credit: string;
  license: string;
  chibiUrl?: string;
  avatarUrl?: string;
  chibiFocusUrl?: string;
  chibiRemindUrl?: string;
  chibiSleepUrl?: string;
  chibiPoutUrl?: string;
  chibiVideoUrl?: string;
  chibiFocusVideoUrl?: string;
  chibiRemindVideoUrl?: string;
  chibiSleepVideoUrl?: string;
  chibiPoutVideoUrl?: string;
  portraitUrl?: string;
  backgrounds: PackBackground[];
  isBuiltin?: boolean;
  root_dir?: string | null;
}

export interface BootstrapPayload {
  settings: AppSettings;
  rollover: RolloverSummary;
  items: Item[];
  dailies: DailyItemView[];
  occurrences: DailyOccurrence[];
  active_focus: FocusSession | null;
  audit: AuditEntry[];
  analytics: AnalyticsReport;
  packs_dir: string;
  data_dir: string;
}

export interface CreateItemInput {
  title: string;
  time_kind?: TimeKind;
  priority?: Priority;
  color_tag?: string;
  tags?: string[];
  start_at?: number | null;
  end_at?: number | null;
  due_at?: number | null;
  planned_min?: number | null;
  is_daily?: boolean;
  recurrence?: RecurrenceRule | null;
  reminder_tier?: ReminderTier;
  remind_before_min?: number;
  source?: SourceAnchor;
  playbook?: ActionPlaybook | null;
}

export interface UpdateItemInput {
  title?: string;
  time_kind?: TimeKind;
  status?: ItemStatus;
  priority?: Priority;
  color_tag?: string;
  tags?: string[];
  start_at?: number | null;
  end_at?: number | null;
  due_at?: number | null;
  planned_min?: number | null;
  completion_note?: string | null;
  skip_reason?: string | null;
  reminder_tier?: ReminderTier;
  remind_before_min?: number;
  recurrence?: RecurrenceRule | null;
  playbook?: ActionPlaybook | null;
}

export interface ReminderPayload {
  item_id: string;
  title: string;
  subtitle: string;
  tier: ReminderTier;
  agent: string;
  due_or_start?: number | null;
  has_detail: boolean;
  is_overdue?: boolean;
}

export interface AiClientStatus {
  id: string;
  name: string;
  detected: boolean;
  installed: boolean;
  up_to_date: boolean;
  skill_path: string;
}

export interface AiIntegrationStatus {
  cli_bin_dir: string;
  cli_installed: boolean;
  cli_in_path: boolean;
  cli_source_available: boolean;
  clients: AiClientStatus[];
}

export interface AiInstallResult {
  cli_installed_now: boolean;
  path_updated: boolean;
  installed_clients: string[];
  notes: string[];
  status: AiIntegrationStatus;
}

export interface RegistryPackEntry {
  id: string;
  name: string;
  subtitle: string;
  version: string;
  license: string;
  credit: string;
  source_url?: string | null;
  size_mb: number;
  sha256: string;
  download_url: string;
  preview_url?: string | null;
  tags: string[];
  installed: boolean;
}

export interface RegistryManifest {
  schema_version: number;
  registry_name: string;
  license_notice: string;
  packs: RegistryPackEntry[];
}

export interface DemoSeedResult {
  items_created: number;
  occurrences_created: number;
  focus_sessions_created: number;
  cleared_previous: number;
}

export type ActiveTab = "timetable" | "daily" | "analytics" | "audit" | "studio";
