export type TimeKind = "todo" | "untimed";
export type TaskEffort = "short" | "long";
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
  effort?: TaskEffort;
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
  is_demo?: boolean;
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
  paused?: boolean;
  paused_at?: number | null;
  paused_total_ms?: number | null;
  accumulated_sec?: number | null;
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
  today_focus_min?: number;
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

export type CloseAction = "ask" | "pet" | "tray" | "quit";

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
  custom_skill_dirs?: string[];
  close_action?: CloseAction;
  onboarding_completed?: boolean;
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

export type CorePetMood = "idle" | "focus" | "remind" | "sleep" | "pout";
export type PetMood = CorePetMood | (string & {});
export type PetBubbleKind = "chat" | "remind" | "pout" | "alert" | "digest";

export type ModuleKind = "headless" | "bundle" | "local_app";
export type ModuleSource = "local_link" | "zip" | "registry";
export type ModuleNotifyLevel = "bento" | "queue" | "pet";
export type ModuleCategory = "ops" | "dev" | "personal" | string;

export interface ModuleNavConfig {
  enabled: boolean;
  label?: string | null;
  order?: number | null;
}

export interface ModulePulseConfig {
  default_pinned?: boolean;
  label?: string | null;
}

export interface ModuleLaunchConfig {
  program: string;
  args?: string[];
  cwd?: string | null;
  env?: Record<string, string>;
  auto_start?: boolean;
  ready_timeout_ms?: number | null;
}

export interface ModuleLaunchResult {
  module_id: string;
  reachable: boolean;
  managed: boolean;
  started_now: boolean;
  pid?: number | null;
  probe: ModuleHealthProbe;
  error?: string | null;
  log_tail?: string | null;
}

export interface ModuleSurfaceConfig {
  type?: "bundle" | "local_app" | null;
  entry?: string | null;
  url?: string | null;
  health_url?: string | null;
  transparent?: boolean;
  start_hint?: string | null;
  mode?: "bridged" | "framed" | "auto" | null;
  launch?: ModuleLaunchConfig | null;
}

export interface ModulePermissions {
  signals?: boolean;
  pulse?: boolean;
  items_write?: boolean;
  pet_bubble?: boolean;
  network?: string[];
}

export interface ModuleAiCommandParam {
  name: string;
  required?: boolean;
  description?: string | null;
}

export interface ModuleAiCommand {
  name: string;
  summary: string;
  transport?: "http" | "host_action" | "local_exec";
  params?: ModuleAiCommandParam[];
}

export interface ModuleManifest {
  schema_version: number;
  id: string;
  name: string;
  short_label?: string | null;
  version: string;
  description?: string | null;
  category?: ModuleCategory | null;
  icon?: string | null;
  kind?: ModuleKind;
  nav?: ModuleNavConfig | null;
  pulse?: ModulePulseConfig | null;
  surface?: ModuleSurfaceConfig | null;
  permissions?: ModulePermissions | null;
  ai_commands?: ModuleAiCommand[];
}

export interface ModuleRecord {
  id: string;
  source: ModuleSource;
  manifest_path?: string | null;
  manifest: ModuleManifest;
  enabled: boolean;
  nav_order: number;
  notify_level: ModuleNotifyLevel;
  granted_perms?: ModulePermissions | null;
  installed_at: number;
  updated_at: number;
}

export type PulseStatus = "ok" | "warn" | "critical" | "idle";
export type DeltaTone = "ok" | "warn" | "critical" | "neutral";

export interface PulseWidget {
  module_id: string;
  label: string;
  value: string;
  delta?: string | null;
  delta_tone?: DeltaTone | null;
  status: PulseStatus;
  footer_text?: string | null;
  pending_count?: number;
  target_route?: string | null;
  ttl_sec?: number | null;
  updated_at: number;
}

export interface UpsertPulseWidgetInput {
  module_id: string;
  label: string;
  value: string;
  delta?: string | null;
  delta_tone?: DeltaTone | null;
  status: PulseStatus;
  footer_text?: string | null;
  pending_count?: number;
  target_route?: string | null;
  ttl_sec?: number | null;
}

export type SignalKind = "milestone" | "window" | "decision" | "incident";
export type SignalSeverity = "info" | "warn" | "critical";
export type SignalRouteHint = "bento_only" | "queue" | "pet";
export type SignalStatus = "unread" | "acked" | "resolved" | "expired";
export type SignalActionType =
  | "open_url"
  | "promote_to_item"
  | "snooze"
  | "dismiss"
  | "enqueue"
  | "navigate_module"
  | "webhook";

export interface SignalAction {
  id: string;
  label: string;
  style?: "primary" | "subtle" | "ghost" | "danger";
  type: SignalActionType;
  target?: string | null;
  minutes?: number | null;
  payload?: Record<string, unknown> | null;
}

export interface SignalMetric {
  value: string;
  delta?: string | null;
  tone?: DeltaTone | null;
}

export interface SignalRecord {
  id: string;
  module_id: string;
  module_label?: string | null;
  dedup_key?: string | null;
  hit_count: number;
  kind: SignalKind;
  severity: SignalSeverity;
  route_hint: SignalRouteHint;
  title: string;
  summary?: string | null;
  metric?: SignalMetric | null;
  actions: SignalAction[];
  linked_item_id?: string | null;
  status: SignalStatus;
  snoozed_until?: number | null;
  expires_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface PushSignalInput {
  module_id: string;
  module_label?: string | null;
  dedup_key?: string | null;
  kind: SignalKind;
  severity: SignalSeverity;
  route_hint: SignalRouteHint;
  title: string;
  summary?: string | null;
  metric?: SignalMetric | null;
  actions?: SignalAction[];
  expires_at?: number | null;
}

export interface SignalActResult {
  signal: SignalRecord;
  promoted_item?: Item | null;
  navigate_module_id?: string | null;
  navigate_route?: string | null;
  opened_url?: string | null;
  outbox_seq?: number | null;
  message?: string | null;
}

export interface SkillSyncReport {
  modules_hash: string;
  synced_clients: string[];
  skipped_clients: string[];
  warnings: string[];
}

export interface ModuleHealthProbe {
  module_id: string;
  reachable: boolean;
  status_code?: number | null;
  latency_ms?: number | null;
  error?: string | null;
  checked_at: number;
}

export interface SendTestSignalResult {
  module: ModuleRecord;
  widget: PulseWidget;
  signal: SignalRecord;
}

export interface PackStateMedia {
  key: string;
  label: string;
  imageUrl?: string;
  videoUrl?: string;
  fallback?: string;
}

export interface PetPack {
  schema_version?: number;
  id: string;
  name: string;
  subtitle: string;
  accent: string;
  accentSecondary: string;
  agentKey?: string;
  renderer: "prism" | "image" | "sprite" | "video" | "live2d";
  credit: string;
  license: string;
  states?: Record<string, PackStateMedia>;
  event_moods?: Record<string, string>;
  has_phrases?: boolean;
  phrase_count?: number;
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

export interface Idea {
  id: string;
  content: string;
  tags: string[];
  source_agent: string;
  pinned: boolean;
  created_at: number;
  updated_at: number;
  deleted_at?: number | null;
  is_demo?: boolean;
}

export interface CreateIdeaInput {
  content: string;
  tags?: string[];
  pinned?: boolean;
  source_agent?: string;
}

export interface UpdateIdeaInput {
  content?: string;
  tags?: string[];
  pinned?: boolean;
}

export interface TransientNotice {
  id: string;
  agent: string;
  title?: string | null;
  message: string;
  level: "info" | "warn" | "critical" | string;
  mood?: PetMood | null;
  raw_agent?: string | null;
  created_at: number;
}

export interface PetSyncState {
  settings: AppSettings;
  has_overdue: boolean;
  has_active_focus: boolean;
  modules: ModuleRecord[];
}

export interface BootstrapPayload {
  settings: AppSettings;
  rollover: RolloverSummary;
  items: Item[];
  dailies: DailyItemView[];
  occurrences: DailyOccurrence[];
  active_focus: FocusSession | null;
  active_focus_sessions?: FocusSession[];
  today_focus_sec?: number;
  item_focus_sec?: Record<string, number>;
  audit: AuditEntry[];
  analytics: AnalyticsReport;
  packs_dir: string;
  data_dir: string;
  modules: ModuleRecord[];
  pulse_widgets: PulseWidget[];
  signals: SignalRecord[];
  ideas: Idea[];
  missed_notices?: TransientNotice[];
}

export interface CreateItemInput {
  title: string;
  time_kind?: TimeKind;
  effort?: TaskEffort;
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
  effort?: TaskEffort;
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
  rule_id?: string | null;
  mood?: PetMood | null;
  priority?: number | null;
  count?: number | null;
  level?: string | null;
  dedup_key?: string | null;
  is_test?: boolean;
}

export type SkillMode = "universal" | "shared_agents" | "dedicated" | "orchestrator";

export interface AiClientStatus {
  id: string;
  name: string;
  short_label?: string;
  icon_key?: string;
  vendor?: string;
  rules_path?: string | null;
  category?: "universal" | "global" | "domestic" | "custom" | "orchestrator" | string;
  skill_mode?: SkillMode;
  custom?: boolean;
  detected: boolean;
  installed: boolean;
  up_to_date: boolean;
  skill_path: string;
}

export interface SharedPoolMember {
  slug: string;
  name: string;
  short_label: string;
  icon_key: string;
  category: string;
  vendor: string;
  detected: boolean;
}

export interface SharedPoolStatus {
  id: string;
  skill_path: string;
  installed: boolean;
  up_to_date: boolean;
  detected_count: number;
  total_count: number;
  members: SharedPoolMember[];
  legacy_duplicates: string[];
}

export interface OrchestratorSummary {
  slug: string;
  name: string;
  short_label: string;
  icon_key: string;
  vendor: string;
  detected: boolean;
}

export interface AiIntegrationStatus {
  cli_bin_dir: string;
  cli_installed: boolean;
  cli_in_path: boolean;
  cli_source_available: boolean;
  shared_pool?: SharedPoolStatus;
  orchestrators?: OrchestratorSummary[];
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

export interface DemoPreviewSummary {
  demo_items: number;
  demo_dailies: number;
  demo_ideas: number;
  demo_focus_sessions: number;
  real_items: number;
  real_ideas: number;
  sample_demo_titles: string[];
}

export interface DemoClearDetailedResult {
  removed_items: number;
  removed_dailies: number;
  removed_ideas: number;
  removed_focus_sessions: number;
  preserved_real_items: number;
  preserved_real_ideas: number;
}

export type ActiveTab = "timetable" | "plan" | "ideas" | "analytics" | "extensions" | "studio";
