export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 3458;
export const DEFAULT_CLIENT_PORT = 5175;

export const SCHEMA_VERSION_PHASE1 = "001_phase1_core";
export const SCHEMA_VERSION_PHASE1_WORD_COUNT = "002_phase1_word_count";
export const SCHEMA_VERSION_PHASE2 = "003_entities_events";
export const SCHEMA_VERSION_PHASE2_NER_SCANNED = "003b_ner_scanned_bullets";
export const SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT = "003c_mention_occurrence_count";
export const SCHEMA_VERSION_PHASE3_WIKI = "004_personal_wiki";
export const SCHEMA_VERSION_PHASE3B_EVENT_ALIASES = "004b_life_event_aliases";
export const SCHEMA_VERSION_PHASE4_RAG = "005_rag_generator";
export const SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA = "006_remove_semantic_and_ollama";

export const DEFAULT_MIN_SAMPLE = 3;
export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 200;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_BACKUP_UPLOAD_BYTES = 50 * 1024 * 1024;
export const DEFAULT_IMPORT_HISTORY_LIMIT = 20;

export const GDRIVE_FOLDER_URL_SETTING_KEY = "sync.gdrive_folder_url";
export const SESSION_COOKIE_NAME = "deuxcer_session";
export const CLOUD_SYNC_DEBOUNCE_MS = 15_000;
export const CLOUD_SYNC_STATUSES = [
  "idle",
  "syncing",
  "synced",
  "dirty",
  "conflict",
  "reauth_required",
  "error",
  "disabled",
] as const;

export const MOOD_SCORE_MIN = 1;
export const MOOD_SCORE_MAX = 5;
export const UNMAPPED_MOOD_FALLBACK_SCORE = 3;
export const LOW_CORRELATION_SAMPLE_THRESHOLD = 5;

export const DATE_RANGE_PRESETS = [
  "7d",
  "30d",
  "90d",
  "365d",
  "all",
  "custom",
] as const;

export const DATE_RANGE_PRESET_LABELS: Record<
  (typeof DATE_RANGE_PRESETS)[number],
  string
> = {
  "7d": "7D",
  "30d": "30D",
  "90d": "90D",
  "365d": "1Y",
  all: "All",
  custom: "Custom",
};

export const TREND_GRANULARITIES = ["day", "week", "month"] as const;
export const MOOD_MODES = ["adjusted", "raw"] as const;
export const DATA_MODES = ["live", "demo"] as const;
export const SYNC_SOURCES = ["gdrive"] as const;
export const IMPORT_SOURCE_TYPES = [
  "upload",
  "local_folder",
  "gdrive",
  "reparse",
] as const;
export const IMPORT_STATUSES = ["running", "ok", "partial", "error"] as const;

export const BULLET_TYPES = [
  "accomplishment",
  "event",
  "gratitude",
  "worry",
  "main",
  "plan_old",
  "extra",
] as const;

export const BULLET_TYPE_LABELS: Record<
  (typeof BULLET_TYPES)[number],
  string
> = {
  accomplishment: "Accomplishment",
  event: "Event",
  gratitude: "Gratitude",
  worry: "Worry",
  main: "Main Thought",
  plan_old: "Plan (Legacy)",
  extra: "Extra Note",
};

export const MOOD_TIER_COLORS: Record<1 | 2 | 3 | 4 | 5, string> = {
  5: "#10b981",
  4: "#84cc16",
  3: "#d9a441",
  2: "#e07a3f",
  1: "#e05252",
};

export const MOOD_TIER_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  5: "Rad",
  4: "Good",
  3: "Meh",
  2: "Bad",
  1: "Awful",
};

export const WEEKDAY_NAMES_SUN_FIRST = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const WEEKDAY_ORDER_MON_FIRST = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export interface PreSeededMood {
  name: string;
  score: 1 | 2 | 3 | 4 | 5;
  colorHex: string;
  sortOrder: number;
}

export const PRE_SEEDED_MOODS: readonly PreSeededMood[] = [
  { name: "rad", score: 5, colorHex: MOOD_TIER_COLORS[5], sortOrder: 10 },
  { name: "good", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 20 },
  { name: "successful", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 21 },
  { name: "energetic", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 22 },
  { name: "confident", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 23 },
  { name: "delighted", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 24 },
  { name: "generous", score: 4, colorHex: MOOD_TIER_COLORS[4], sortOrder: 25 },
  { name: "meh", score: 3, colorHex: MOOD_TIER_COLORS[3], sortOrder: 30 },
  { name: "boring", score: 3, colorHex: MOOD_TIER_COLORS[3], sortOrder: 31 },
  { name: "tired", score: 3, colorHex: MOOD_TIER_COLORS[3], sortOrder: 32 },
  { name: "bad", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 40 },
  { name: "anxious", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 41 },
  { name: "annoyed", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 42 },
  { name: "tempted", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 43 },
  { name: "sad", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 44 },
  { name: "overwhelmed", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 45 },
  { name: "disappointed", score: 2, colorHex: MOOD_TIER_COLORS[2], sortOrder: 46 },
  { name: "awful", score: 1, colorHex: MOOD_TIER_COLORS[1], sortOrder: 50 },
  { name: "depressed", score: 1, colorHex: MOOD_TIER_COLORS[1], sortOrder: 51 },
];

export interface PreSeededBulletHeader {
  headerText: string;
  bulletType: (typeof BULLET_TYPES)[number];
  isBuiltin: boolean;
  sortOrder: number;
}

export const PRE_SEEDED_BULLET_HEADERS: readonly PreSeededBulletHeader[] = [
  {
    headerText: "Accomplishments for today:",
    bulletType: "accomplishment",
    isBuiltin: true,
    sortOrder: 10,
  },
  {
    headerText: "Significant events today:",
    bulletType: "event",
    isBuiltin: true,
    sortOrder: 20,
  },
  {
    headerText: "Grateful for:",
    bulletType: "gratitude",
    isBuiltin: true,
    sortOrder: 30,
  },
  {
    headerText: "Worries:",
    bulletType: "worry",
    isBuiltin: true,
    sortOrder: 40,
  },
  {
    headerText: "Probing thoughts/ideas:",
    bulletType: "main",
    isBuiltin: true,
    sortOrder: 50,
  },
  {
    headerText: "Plans for tomorrow:",
    bulletType: "plan_old",
    isBuiltin: true,
    sortOrder: 60,
  },
  {
    headerText: "Thoughts:",
    bulletType: "main",
    isBuiltin: true,
    sortOrder: 70,
  },
];

export interface PreSeededMetricRule {
  slug: string;
  label: string;
  pattern: string;
  unit: string;
  minValue: number | null;
  maxValue: number | null;
  isBuiltin: boolean;
  enabled: boolean;
}

export const PRE_SEEDED_METRIC_RULES: readonly PreSeededMetricRule[] = [
  {
    slug: "meaningfulness",
    label: "Meaningfulness",
    pattern: "([\\d.]+)% meaningful",
    unit: "%",
    minValue: 0,
    maxValue: 100,
    isBuiltin: true,
    enabled: true,
  },
];

// ---------------------------------------------------------------------------
// Phase 2 — Entities, Cleanup Relay & Life Events Constants
// ---------------------------------------------------------------------------

export const ENTITY_TYPES = [
  "PERSON",
  "ORG",
  "LOC",
  "GPE",
  "FAC",
  "PRODUCT",
  "EVENT",
  "WORK_OF_ART",
  "NORP",
] as const;

export const ENTITY_TYPE_LABELS: Record<(typeof ENTITY_TYPES)[number], string> = {
  PERSON: "Person",
  ORG: "Organization",
  LOC: "Location",
  GPE: "Geopolitical",
  FAC: "Venue",
  PRODUCT: "Product",
  EVENT: "Event",
  WORK_OF_ART: "Media",
  NORP: "Group",
};

export const ENTITY_TYPE_COLORS: Record<(typeof ENTITY_TYPES)[number], string> = {
  PERSON: "#34d399",
  ORG: "#38bdf8",
  LOC: "#a3e635",
  GPE: "#2dd4bf",
  FAC: "#fbbf24",
  PRODUCT: "#c084fc",
  EVENT: "#f472b6",
  WORK_OF_ART: "#fb923c",
  NORP: "#94a3b8",
};

export const ENTITY_REVIEW_STATUSES = ["unreviewed", "reviewed"] as const;
export const ENTITY_MENTION_SOURCES = ["ner", "dictionary", "manual"] as const;
export const ENTITY_ALIAS_SOURCES = ["ner", "manual", "relay"] as const;

export const CLEANUP_PRIORITY_TIERS = [
  "high",
  "medium",
  "low",
  "all_unreviewed",
  "singletons",
] as const;

export const CLEANUP_PRIVACY_MODES = [
  "names_only",
  "ambiguous_snippets",
] as const;

export const CLEANUP_ACTION_TYPES = [
  "merge",
  "retype",
  "blocklist",
  "keep",
] as const;

export const CLEANUP_CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;

export const LIFE_EVENT_CATEGORIES = [
  "milestone",
  "travel",
  "health",
  "career",
  "relationship",
  "project",
  "social",
  "other",
] as const;

export const LIFE_EVENT_CATEGORY_LABELS: Record<
  (typeof LIFE_EVENT_CATEGORIES)[number],
  string
> = {
  milestone: "Milestone",
  travel: "Travel",
  health: "Health",
  career: "Career",
  relationship: "Relationship",
  project: "Project",
  social: "Social",
  other: "Other",
};

export const LIFE_EVENT_CATEGORY_COLORS: Record<
  (typeof LIFE_EVENT_CATEGORIES)[number],
  string
> = {
  milestone: "#10b981",
  travel: "#38bdf8",
  health: "#84cc16",
  career: "#c084fc",
  relationship: "#f472b6",
  project: "#fbbf24",
  social: "#2dd4bf",
  other: "#94a3b8",
};

export const EVENT_IMPACT_WINDOWS = [7, 14, 30] as const;

// ---------------------------------------------------------------------------
// Phase 3 — Personal Wiki Constants
// ---------------------------------------------------------------------------

export const WIKI_TARGET_TYPES = ["entity", "life_event"] as const;
export const WIKI_REVISION_SOURCES = ["manual", "prompt_relay", "restore"] as const;
export const WIKI_EXCERPT_MODES = ["focused", "full"] as const;
export const WIKI_BULLET_CAPS = [25, 50, 100] as const;
export const WIKI_DEFAULT_BULLET_CAP = 50;
export const WIKI_FULL_DAY_LIMITS = [0, 5, 10, 20] as const;
export const WIKI_DEFAULT_FULL_DAY_LIMIT = 10;
export const WIKI_SHORT_BULLET_THRESHOLD = 350;
export const WIKI_CUSTOM_INSTRUCTIONS_SETTING_KEY =
  "wiki_custom_prompt_instructions";

export const WIKI_TEMPLATE_GROUP_IDS = [
  "person",
  "organization",
  "place",
  "product",
  "event",
] as const;

export interface WikiTemplateGroupDefinition {
  id: (typeof WIKI_TEMPLATE_GROUP_IDS)[number];
  label: string;
  entityTypes: readonly (typeof ENTITY_TYPES)[number][];
  includesLifeEvents?: boolean;
  sections: readonly string[];
}

export const WIKI_TEMPLATE_GROUPS: readonly WikiTemplateGroupDefinition[] = [
  {
    id: "person",
    label: "Person",
    entityTypes: ["PERSON"],
    sections: [
      "Background & How We Met",
      "Personality",
      "Key Moments & Timeline",
      "Relationship Dynamics",
      "Memorable Quotes / Notes",
      "Open Threads",
    ],
  },
  {
    id: "organization",
    label: "Organization / Group",
    entityTypes: ["ORG", "NORP"],
    sections: [
      "Involvement & Role",
      "Key People",
      "Notable Events & Milestones",
      "Impressions & Takeaways",
    ],
  },
  {
    id: "place",
    label: "Place / Venue",
    entityTypes: ["LOC", "GPE", "FAC"],
    sections: [
      "Visits & Routine",
      "Atmosphere & Impressions",
      "People & Activities Here",
      "Notable Memories",
    ],
  },
  {
    id: "product",
    label: "Product / Media",
    entityTypes: ["PRODUCT", "WORK_OF_ART"],
    sections: [
      "Context & Usage",
      "Impressions & Critique",
      "Impact & Takeaways",
    ],
  },
  {
    id: "event",
    label: "Event / Life Event",
    entityTypes: ["EVENT"],
    includesLifeEvents: true,
    sections: [
      "Lead-Up & Context",
      "Key Moments",
      "People Involved",
      "Reflections & Aftermath",
    ],
  },
] as const;

export const WIKI_TYPOGRAPHY_SETTING_KEY = "wiki_typography_settings";

export const DEFAULT_WIKI_TYPOGRAPHY = {
  fontSizePx: 14.5,
  lineHeight: 1.72,
  textAlign: "justify" as const,
  paragraphIndent: true,
  listSpacing: "comfortable" as const,
};

export const WIKI_LIST_SPACING_PX = {
  compact: 6,
  comfortable: 11,
  relaxed: 16,
} as const;

export const CLEANUP_BATCH_LIMIT_OPTIONS = [40, 150, 250, 1000, "all"] as const;

// ---------------------------------------------------------------------------
// Phase 4 — Ask Your Journals Prompt Generator Constants
// ---------------------------------------------------------------------------

export const RAG_RRF_K = 60;
export const RAG_DEFAULT_BULLET_CAP = 50;
export const RAG_DEFAULT_FULL_DAY_LIMIT = 10;
export const RAG_DEFAULT_CROSS_REF_LIMIT = 12;

export const RAG_MATCH_REASONS = [
  "keyword",
  "entity",
  "life_event",
  "date",
  "cross_ref",
] as const;

export const RAG_MATCH_REASON_LABELS: Record<
  (typeof RAG_MATCH_REASONS)[number],
  string
> = {
  keyword: "Keyword",
  entity: "Entity",
  life_event: "Life Event",
  date: "Date",
  cross_ref: "Cross-Ref",
};

// ---------------------------------------------------------------------------
// Phase 6–8 — DeuxCer Tasks Module Constants (`007_tasks_module`)
// ---------------------------------------------------------------------------

export const SCHEMA_VERSION_PHASE6_TASKS = "007_tasks_module";
export const SCHEMA_VERSION_PHASE6B_PROJECT_EMOJI = "007b_task_project_emoji";
export const SCHEMA_VERSION_PHASE6C_PROJECT_DEFAULT_PRIORITY =
  "007c_task_project_default_priority";

export const TASK_STATUSES = ["todo", "doing", "waiting", "done"] as const;

export const TASK_PRIORITIES = [
  "urgent",
  "high",
  "medium",
  "low",
  "none",
] as const;

export const TASK_PRIORITY_RANK: Record<
  (typeof TASK_PRIORITIES)[number],
  number
> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

export const TASK_PRIORITY_LABELS: Record<
  (typeof TASK_PRIORITIES)[number],
  string
> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "None",
};

export const TASK_PRIORITY_ASTERISKS: Record<
  (typeof TASK_PRIORITIES)[number],
  string
> = {
  urgent: "****",
  high: "***",
  medium: "**",
  low: "*",
  none: "",
};

export const PROJECT_EMOJI_PRESETS = [
  "💻",
  "📊",
  "📚",
  "🧠",
  "🧪",
  "📐",
  "📝",
  "🎯",
  "🏃",
  "🏠",
  "⚡",
  "🎨",
] as const;

export interface ProjectEmojiItem {
  emoji: string;
  label: string;
  keywords: string;
}

export interface ProjectEmojiCategory {
  id: string;
  label: string;
  items: readonly ProjectEmojiItem[];
}

export const PROJECT_EMOJI_CATEGORIES: readonly ProjectEmojiCategory[] = [
  {
    id: "academic",
    label: "Academic",
    items: [
      { emoji: "📚", label: "Books", keywords: "study reading course textbook library" },
      { emoji: "📖", label: "Open Book", keywords: "read chapter notes literature" },
      { emoji: "📝", label: "Memo", keywords: "notes writing essay homework exam" },
      { emoji: "🎓", label: "Graduation", keywords: "school college university degree thesis" },
      { emoji: "📐", label: "Triangle Ruler", keywords: "math geometry calculus engineering" },
      { emoji: "📊", label: "Bar Chart", keywords: "stats statistics analytics data graph" },
      { emoji: "🧪", label: "Test Tube", keywords: "lab chemistry science experiment" },
      { emoji: "🔬", label: "Microscope", keywords: "biology research science lab" },
      { emoji: "⚛️", label: "Atom", keywords: "physics quantum chemistry science" },
      { emoji: "🏛️", label: "Classical Building", keywords: "history law politics campus" },
      { emoji: "🌍", label: "Globe", keywords: "geography world languages social" },
      { emoji: "🗣️", label: "Speaking", keywords: "language speech communication presentation" },
      { emoji: "📋", label: "Clipboard", keywords: "syllabus checklist quiz assignment" },
      { emoji: "🗂️", label: "Card Dividers", keywords: "archive folder index organization" },
      { emoji: "🧠", label: "Brain", keywords: "psychology thinking second brain recall" },
    ],
  },
  {
    id: "tech",
    label: "Tech",
    items: [
      { emoji: "💻", label: "Laptop", keywords: "code programming cs software dev" },
      { emoji: "⌨️", label: "Keyboard", keywords: "typing cli terminal coding" },
      { emoji: "🖥️", label: "Desktop", keywords: "computer workstation setup monitor" },
      { emoji: "🤖", label: "Robot", keywords: "ai ml automation bot agent" },
      { emoji: "⚙️", label: "Gear", keywords: "systems config backend ops" },
      { emoji: "🛠️", label: "Tools", keywords: "build engineering debug fix" },
      { emoji: "🧩", label: "Puzzle", keywords: "algorithm logic problem module" },
      { emoji: "🗄️", label: "File Cabinet", keywords: "database sql storage server" },
      { emoji: "🌐", label: "Web", keywords: "network internet http web frontend" },
      { emoji: "📡", label: "Satellite", keywords: "networking telecom wireless api" },
      { emoji: "🔐", label: "Locked Key", keywords: "security crypto auth privacy" },
      { emoji: "📱", label: "Mobile", keywords: "android ios app pwa phone" },
      { emoji: "🧪", label: "Test", keywords: "qa testing unit vitest playwright" },
      { emoji: "🚀", label: "Rocket", keywords: "launch deploy ship release" },
      { emoji: "🔌", label: "Plug", keywords: "integration hardware electronics circuit" },
    ],
  },
  {
    id: "life",
    label: "Life",
    items: [
      { emoji: "🏃", label: "Runner", keywords: "fitness workout cardio run exercise" },
      { emoji: "🏋️", label: "Weights", keywords: "gym strength lifting training" },
      { emoji: "🧘", label: "Meditate", keywords: "mindfulness calm stretch rest" },
      { emoji: "🍎", label: "Apple", keywords: "health diet nutrition food" },
      { emoji: "💤", label: "Sleep", keywords: "rest bedtime recovery habit" },
      { emoji: "🏠", label: "Home", keywords: "house chores dorm cleaning room" },
      { emoji: "🧹", label: "Broom", keywords: "clean tidy laundry reset chore" },
      { emoji: "🛒", label: "Cart", keywords: "groceries errands shopping buy" },
      { emoji: "💰", label: "Money", keywords: "finance budget savings bills" },
      { emoji: "✈️", label: "Airplane", keywords: "travel trip flight vacation" },
      { emoji: "🎨", label: "Palette", keywords: "art design creative drawing" },
      { emoji: "🎵", label: "Music", keywords: "piano guitar song audio practice" },
      { emoji: "📷", label: "Camera", keywords: "photo video media editing" },
      { emoji: "🤝", label: "Handshake", keywords: "social friends family club team" },
      { emoji: "🌱", label: "Seedling", keywords: "growth habit journal personal" },
    ],
  },
  {
    id: "symbols",
    label: "Symbols",
    items: [
      { emoji: "🎯", label: "Target", keywords: "goal focus milestone objective" },
      { emoji: "⚡", label: "Lightning", keywords: "fast quick energy priority sprint" },
      { emoji: "🔥", label: "Fire", keywords: "streak urgent hot intense" },
      { emoji: "⭐", label: "Star", keywords: "important favorite featured highlight" },
      { emoji: "💎", label: "Gem", keywords: "value quality core key" },
      { emoji: "🧭", label: "Compass", keywords: "direction roadmap plan strategy" },
      { emoji: "🏆", label: "Trophy", keywords: "award win competition challenge" },
      { emoji: "📌", label: "Pin", keywords: "pinned reminder reference sticky" },
      { emoji: "🔔", label: "Bell", keywords: "alert deadline reminder notify" },
      { emoji: "⏰", label: "Alarm", keywords: "time schedule clock due" },
      { emoji: "💡", label: "Light Bulb", keywords: "idea concept brainstorm insight" },
      { emoji: "🔑", label: "Key", keywords: "access essential unlock secret" },
      { emoji: "🛡️", label: "Shield", keywords: "protect routine backup safe" },
      { emoji: "♾️", label: "Infinity", keywords: "recurring ongoing loop continuous" },
      { emoji: "✨", label: "Sparkles", keywords: "polish magic new special" },
    ],
  },
] as const;

export const TASK_EFFORT_PRESETS = [15, 30, 45, 60, 120, 180] as const;

export function formatEffortMinutes(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}h ${m}m`;
  }
  return `${minutes}m`;
}

export const TASK_TYPES = ["general", "assessment", "study", "chore"] as const;

export const TASK_TYPE_LABELS: Record<(typeof TASK_TYPES)[number], string> = {
  general: "General",
  assessment: "Assessment",
  study: "Study",
  chore: "Chore",
};

export const TASK_PROJECT_KINDS = ["course", "project", "area"] as const;

export const TASK_PROJECT_KIND_LABELS: Record<
  (typeof TASK_PROJECT_KINDS)[number],
  string
> = {
  course: "Course",
  project: "Project",
  area: "Area",
};

export const TASK_PROJECT_STATUSES = [
  "planned",
  "doing",
  "ongoing",
  "on_hold",
  "done",
  "archived",
] as const;

export const TASK_RECUR_UNITS = ["day", "week", "month", "year"] as const;

export const TASK_WEEKDAYS = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export const TASK_IMPORT_SOURCES = ["ai_relay", "notion"] as const;
