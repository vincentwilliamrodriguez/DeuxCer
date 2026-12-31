import type { DatabaseSync } from "node:sqlite";
import { WEEKDAY_NAMES_SUN_FIRST } from "../../../shared/constants.js";
import { initializeDatabase } from "./connection.js";
import { ingestCsvText } from "../ingestion/ingestService.js";
import { normalizeEntityKey } from "../entities/nerPreFilter.js";
import { matchDictionaryEntities, type DictionaryLookupEntry } from "../entities/nerExtractor.js";
import type { EntityType } from "../../../shared/types.js";
import { addDaysIso, formatIsoUtc } from "../../../shared/taskRecurrence.js";

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function csvCell(value: string): string {
  if (
    value.includes(",") ||
    value.includes("\"") ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, "\"\"")}"`;
  }
  return value;
}

function formatUsDate(date: Date): string {
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
}

function formatShortDate(date: Date): string {
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

function format12Hour(hour24: number, minute: number): string {
  const period = hour24 >= 12 ? "PM" : "AM";
  const h = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${h}:${String(minute).padStart(2, "0")} ${period}`;
}

const ALL_MOODS_POOL: readonly string[] = [
  "rad",
  "good",
  "successful",
  "energetic",
  "confident",
  "delighted",
  "generous",
  "meh",
  "boring",
  "tired",
  "bad",
  "anxious",
  "annoyed",
  "tempted",
  "sad",
  "overwhelmed",
  "disappointed",
  "awful",
  "depressed",
];

const ACTIVITIES_BY_MOOD: Record<string, readonly string[]> = {
  positive: [
    "exercise",
    "deep work",
    "good sleep",
    "walk",
    "coding",
    "reading",
    "coffee",
    "socializing",
    "cooking",
    "meditation",
    "journaling",
    "music",
    "stretching",
    "planning",
  ],
  neutral: [
    "coffee",
    "reading",
    "cleaning",
    "music",
    "walk",
    "coding",
    "gaming",
    "planning",
    "cooking",
  ],
  negative: [
    "late night",
    "coffee",
    "gaming",
    "cleaning",
    "scrolling",
    "work stress",
    "skipping workout",
  ],
};

const ACCOMPLISHMENTS: readonly string[] = [
  "Finished refactoring the data pipeline benchmarks and verified zero regressions.",
  "Completed a focused 45-minute strength session at Northside Athletics.",
  "Drafted the quarterly roadmap notes and shared feedback with Elena.",
  "Shipped the prototype layout for the personal knowledge notebook.",
  "Cleared out the inbox and organized next week's study sprints.",
  "Prepared homemade lemon-herb chicken bowls for the next three days.",
  "Reviewed two chapters of the systems architecture book and summarized takeaways.",
  "Fixed an intermittent edge case in the calendar week-boundary calculation.",
];

const EVENTS: readonly string[] = [
  "Met Jordan and Priya for coffee at Cedar Street Roasters.",
  "Walked through Harbor Park right after the rain cleared.",
  "Caught up with Marcus over video call about his move to Portland.",
  "Attended a local community robotics meetup downtown.",
  "Hosted a relaxed board game evening with neighbors.",
  "Tried a new pour-over roast from the weekend farmers market.",
  "Biked the riverside loop for an hour before sunset.",
  "Helped Sam move a desk into the new studio apartment.",
];

const GRATITUDE: readonly string[] = [
  "Steady support from family and close friends this week.",
  "A quiet morning window to think before checking messages.",
  "Good health and energy to keep up with training sessions.",
  "Clear weather for an evening walk around the lake.",
  "Honest feedback from teammates that sharpened the design.",
  "Having a warm cup of coffee and good music while writing.",
];

const WORRIES: readonly string[] = [
  "Concerned about juggling upcoming deadlines without rushing quality.",
  "Sleep schedule slipped past midnight twice this week.",
  "Wondering if I should scale back side projects until exams wrap up.",
  "Slightly tense about presenting the retrospective next Tuesday.",
];

const THOUGHTS: readonly string[] = [
  "Consistent 25-minute blocks outperform rare marathon focus sessions.",
  "Energy dips sharply whenever I skip a midday walk outside.",
  "Writing short daily bullet points makes monthly reviews effortless.",
  "Curiosity returns quickly when I reduce passive screen time before bed.",
  "Small wins stacked early in the morning improve the rest of the day.",
];

const PLANS: readonly string[] = [
  "Start with 90 minutes of uninterrupted coding before opening chat.",
  "Go for a brisk 30-minute walk right after lunch.",
  "Wrap up reading notes and plan the weekend grocery list.",
];

const PLAIN_NOTES: readonly string[] = [
  "Quick check-in: decent energy after espresso and a brisk walk.",
  "Feeling steady after wrapping up morning errands & tidying up.",
  "Energy dropped mid-afternoon, taking a short break with headphones on.",
  "Productive desk session, wrapped up the tricky spreadsheet ahead of schedule.",
  "Unwound after dinner with a chapter of sci-fi and herbal tea.",
  "Slow start today, took a quiet walk to reset focus.",
];

function pick<T>(rng: () => number, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length)];
}

function pickUniqueSubset(
  rng: () => number,
  list: readonly string[],
  minCount: number,
  maxCount: number,
): string[] {
  const count =
    minCount + Math.floor(rng() * (Math.max(minCount, maxCount) - minCount + 1));
  const pool = [...list];
  const out: string[] = [];
  while (out.length < count && pool.length > 0) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function buildScalesString(moodScore: number, rng: () => number): string {
  const clampScale = (n: number): number => Math.max(1, Math.min(7, Math.round(n)));
  const bias = (moodScore - 3) * 0.9;
  const prod = clampScale(4 + bias + (rng() - 0.5) * 2.4);
  const init = clampScale(4 + bias * 0.8 + (rng() - 0.5) * 2.4);
  const ext = clampScale(4.2 + bias * 0.6 + (rng() - 0.5) * 2.0);
  const energy = clampScale(3.8 + bias * 0.85 + (rng() - 0.5) * 2.6);
  const butterflies = clampScale(2.8 + (rng() - 0.5) * 3.0);

  return [
    `Productivity: ${prod}/7\u00a0points`,
    `Internal Initiative: ${init}/7\u00a0points`,
    `External Treatment: ${ext}/7\u00a0points`,
    `Energy: ${energy}/7\u00a0points`,
    `Butterflies: ${butterflies}/7\u00a0points`,
  ].join(" | ");
}

function buildStructuredNoteHtml(
  rng: () => number,
  useLegacyHeader: boolean,
  extra?: {
    accomplishment?: string;
    event?: string;
    thought?: string;
  },
): string {
  const accomp1 = extra?.accomplishment ?? pick(rng, ACCOMPLISHMENTS);
  const accomp2 = pick(rng, ACCOMPLISHMENTS);
  const ev1 = extra?.event ?? pick(rng, EVENTS);
  const grat1 = pick(rng, GRATITUDE);
  const worry1 = pick(rng, WORRIES);
  const thought1 = extra?.thought ?? pick(rng, THOUGHTS);
  const plan1 = pick(rng, PLANS);

  const includeSecondAccomp = accomp2 !== accomp1 && rng() > 0.35;
  const includeWorry = rng() > 0.35;
  const includePlan = useLegacyHeader || rng() > 0.65;
  const thoughtHeader = useLegacyHeader ? "Thoughts:" : "Probing thoughts/ideas:";

  const sections: string[] = [
    `<div><b>Accomplishments for today:</b><div><ol><li>${accomp1}</li>${includeSecondAccomp ? `<li>${accomp2}</li>` : ""}<li><br></li></ol></div></div>`,
    `<div><b>Significant events today:</b><div><ol><li>${ev1}</li><li><br></li></ol></div></div>`,
    `<div><b>Grateful for:</b><div><ol><li>${grat1}</li></ol></div></div>`,
  ];

  if (includeWorry) {
    sections.push(
      `<div><b>Worries:</b><div><ol><li>${worry1}</li><li><br></li></ol></div></div>`,
    );
  }

  sections.push(
    `<div><b>${thoughtHeader}</b><div><ol><li>${thought1}</li></ol></div></div>`,
  );

  if (includePlan) {
    sections.push(
      `<div><b>Plans for tomorrow:</b><div><ol><li>${plan1}</li></ol></div></div>`,
    );
  }

  return sections.join("");
}

function moodTierEstimate(mood: string): number {
  switch (mood) {
    case "rad":
      return 5;
    case "good":
    case "successful":
    case "energetic":
    case "confident":
    case "delighted":
    case "generous":
      return 4;
    case "meh":
    case "boring":
    case "tired":
      return 3;
    case "bad":
    case "anxious":
    case "annoyed":
    case "tempted":
    case "sad":
    case "overwhelmed":
    case "disappointed":
      return 2;
    default:
      return 1;
  }
}

/**
 * Generates deterministic synthetic Daylio CSV text covering ~90 days
 * with all 19 moods, 5 scales (using `\u00a0` and `points`), pure
 * `X% meaningful` rows, structured `🐕‍🦺 Awaw Template` nested HTML notes,
 * plain-text entries, legacy `Thoughts:` headers, and same-minute duplicates.
 * Contains zero real personal data.
 */
export function buildDemoCsvText(now: Date = new Date()): string {
  const rng = createPrng(20261221);
  const rows: string[][] = [
    [
      "full_date",
      "date",
      "weekday",
      "time",
      "mood",
      "activities",
      "scales",
      "note_title",
      "note",
    ],
  ];

  const anchorUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const totalDays = 90;

  const monthNamesLong = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const fmtLong = (daysAgo: number, includeYear = true) => {
    const d = new Date(anchorUtc.getTime() - daysAgo * 86_400_000);
    const label = `${monthNamesLong[d.getUTCMonth()]} ${d.getUTCDate()}`;
    return includeYear ? `${label}, ${d.getUTCFullYear()}` : label;
  };

  // Deterministic cross-references across the 90-day Demo window (both narrative callbacks
  // for the Overview arc chart and "Finished the Journal of..." accomplishments to verify exclusion).
  const demoCallbacks = new Map<
    number,
    { accomplishment?: string; event?: string; thought?: string }
  >([
    [
      58,
      {
        thought: `Revisited the early roadmap sketch and felt calmer about pacing (refer to the Journal of ${fmtLong(82)}).`,
      },
    ],
    [
      49,
      {
        event: `Followed up with Elena on the prototype notes (see the Journal of ${fmtLong(76)}).`,
      },
    ],
    [
      41,
      {
        thought: `Today mirrored our earlier workshop energy in the journal of ${fmtLong(69, false)}, with much clearer scope.`,
      },
    ],
    [
      33,
      {
        accomplishment: `Finished the Journal of ${fmtLong(35)}.`,
        thought: `A quiet reset day; we had first spotted this habit shift earlier (refer to the Journal of ${fmtLong(76)}).`,
      },
    ],
    [
      26,
      {
        thought: `Jordan reminded me of our first brainstorm (that was before the sprint; refer to the journal of ${fmtLong(60)}).`,
      },
    ],
    [
      19,
      {
        thought: `Compared this week's steady focus against the chaotic stretch (refer to the Journal of ${fmtLong(76)}).`,
      },
    ],
    [
      14,
      {
        event: `Archived the draft retrospective alongside the notes from the Journals of ${fmtLong(49)} and ${fmtLong(33)}.`,
      },
    ],
    [
      8,
      {
        accomplishment: `Finished the Journal of ${fmtLong(9)}.`,
        thought: `Wrapping up the quarter felt grounded after reading back (refer to the Journal of ${fmtLong(58)}).`,
      },
    ],
    [
      3,
      {
        thought: `Final check-in echoes the promise I wrote months ago (refer to the Journal of ${fmtLong(85)}).`,
      },
    ],
    [
      1,
      {
        thought: `Feeling thankful for how far the routine has come (refer to the Journal of ${fmtLong(41)}).`,
      },
    ],
  ]);

  // Guarantee every single one of the 19 moods appears at least once.
  const guaranteedMoodDay = new Map<number, string>();
  ALL_MOODS_POOL.forEach((mood, idx) => {
    const dayIdx = (idx * 4 + 2) % totalDays;
    guaranteedMoodDay.set(dayIdx, mood);
  });

  const weightedMoods: readonly string[] = [
    "good",
    "good",
    "good",
    "meh",
    "meh",
    "meh",
    "confident",
    "energetic",
    "delighted",
    "generous",
    "rad",
    "tired",
    "boring",
    "anxious",
    "bad",
    "annoyed",
    "overwhelmed",
    "disappointed",
    "sad",
    "tempted",
    "awful",
    "depressed",
  ];

  for (let offset = totalDays - 1; offset >= 0; offset -= 1) {
    const dayIdx = totalDays - 1 - offset;
    // Leave 3 natural gap days in the middle so streaks feel realistic, keeping the last 14 days logged
    // and never skipping a guaranteed mood day.
    if (
      !guaranteedMoodDay.has(dayIdx) &&
      (offset === 37 || offset === 38 || offset === 64)
    ) {
      continue;
    }

    const dt = new Date(anchorUtc.getTime() - offset * 86_400_000);
    const fullDate = formatUsDate(dt);
    const shortDate = formatShortDate(dt);
    const weekday = WEEKDAY_NAMES_SUN_FIRST[dt.getUTCDay()];

    const primaryMood =
      guaranteedMoodDay.get(dayIdx) ?? pick(rng, weightedMoods);
    const score = moodTierEstimate(primaryMood);
    const actPool =
      score >= 4
        ? ACTIVITIES_BY_MOOD.positive
        : score === 3
          ? ACTIVITIES_BY_MOOD.neutral
          : ACTIVITIES_BY_MOOD.negative;
    const activities = pickUniqueSubset(rng, actPool, 2, 4).join(" | ");
    const scales = buildScalesString(score, rng);
    const useLegacyHeader = offset > 72;

    // Main structured daily journal entry.
    const mainTimeHour = 20 + Math.floor(rng() * 3);
    const mainTimeMin = Math.floor(rng() * 60);
    const mainTime = format12Hour(mainTimeHour, mainTimeMin);
    const extraRef = demoCallbacks.get(offset);
    const isPlainMain = !extraRef && offset > 80 && rng() > 0.45;
    const noteTitle = isPlainMain ? "" : "🐕‍🦺 Awaw Template";
    const note = isPlainMain
      ? pick(rng, PLAIN_NOTES)
      : buildStructuredNoteHtml(rng, useLegacyHeader, extraRef);

    rows.push([
      fullDate,
      shortDate,
      weekday,
      mainTime,
      primaryMood,
      activities,
      scales,
      noteTitle,
      note,
    ]);

    // Standalone `X% meaningful` row logged with mood `successful` (~65% of days).
    if (rng() > 0.35 || offset < 7) {
      const meaningfulPct = Math.round(
        Math.max(10, Math.min(95, 25 + score * 11 + (rng() - 0.5) * 32)),
      );
      const meaningTime = format12Hour(22, Math.floor(rng() * 55));
      rows.push([
        fullDate,
        shortDate,
        weekday,
        meaningTime,
        "successful",
        "journaling",
        "",
        "",
        `${meaningfulPct}% meaningful`,
      ]);
    }

    // Occasional midday plain-text check-in (~38% of days).
    if (rng() > 0.62) {
      const midMood = pick(rng, [
        "good",
        "meh",
        "tired",
        "energetic",
        "anxious",
        "confident",
      ]);
      const midScore = moodTierEstimate(midMood);
      const midActPool =
        midScore >= 4
          ? ACTIVITIES_BY_MOOD.positive
          : midScore === 3
            ? ACTIVITIES_BY_MOOD.neutral
            : ACTIVITIES_BY_MOOD.negative;
      const midActs = pickUniqueSubset(rng, midActPool, 1, 3).join(" | ");
      rows.push([
        fullDate,
        shortDate,
        weekday,
        format12Hour(12 + Math.floor(rng() * 4), Math.floor(rng() * 60)),
        midMood,
        midActs,
        "",
        "",
        pick(rng, PLAIN_NOTES),
      ]);
    }

    // Intentional same-minute duplicate pair (distinct content).
    if (offset === 5) {
      rows.push([
        fullDate,
        shortDate,
        weekday,
        "2:15 PM",
        "energetic",
        "coffee | coding",
        "",
        "",
        "Quick burst of clarity after sketching the module boundaries.",
      ]);
      rows.push([
        fullDate,
        shortDate,
        weekday,
        "2:15 PM",
        "confident",
        "walk | planning",
        "",
        "",
        "Wrapped up a crisp review walk & reset priorities for the afternoon.",
      ]);
    }

    // Intentional byte-identical same-minute duplicate pair.
    if (offset === 12) {
      const dupRow = [
        fullDate,
        shortDate,
        weekday,
        "9:30 AM",
        "good",
        "coffee | reading",
        "",
        "",
        "Morning reading check-in before starting deep work.",
      ];
      rows.push(dupRow);
      rows.push([...dupRow]);
    }
  }

  return rows
    .map((row) => row.map((cell) => csvCell(cell)).join(","))
    .join("\r\n");
}

function seedDemoEntitiesAndEvents(db: DatabaseSync, now: Date): void {
  const nowIso = now.toISOString();

  const demoEntities: Array<{
    canonicalName: string;
    entityType: EntityType;
    reviewStatus: "reviewed" | "unreviewed";
    aliases?: string[];
    notes?: string;
  }> = [
    {
      canonicalName: "Elena",
      entityType: "PERSON",
      reviewStatus: "reviewed",
      aliases: ["Ellie"],
      notes: "Product & roadmap collaborator.",
    },
    {
      canonicalName: "Jordan",
      entityType: "PERSON",
      reviewStatus: "reviewed",
      aliases: ["Jordy"],
      notes: "Friend from Cedar Street coffee runs.",
    },
    {
      canonicalName: "Priya",
      entityType: "PERSON",
      reviewStatus: "reviewed",
      notes: "Coffee and robotics meetup friend.",
    },
    {
      canonicalName: "Marcus",
      entityType: "PERSON",
      reviewStatus: "reviewed",
      notes: "Recently moved to Portland.",
    },
    {
      canonicalName: "Sam",
      entityType: "PERSON",
      reviewStatus: "unreviewed",
      notes: "",
    },
    {
      canonicalName: "Northside Athletics",
      entityType: "FAC",
      reviewStatus: "reviewed",
      aliases: ["Northside Gym"],
      notes: "Primary strength training gym.",
    },
    {
      canonicalName: "Cedar Street Roasters",
      entityType: "FAC",
      reviewStatus: "reviewed",
      aliases: ["Cedar St Roasters"],
      notes: "Favorite pour-over coffee spot.",
    },
    {
      canonicalName: "Harbor Park",
      entityType: "LOC",
      reviewStatus: "reviewed",
      notes: "Post-rain walking trail.",
    },
    {
      canonicalName: "Portland",
      entityType: "GPE",
      reviewStatus: "unreviewed",
      notes: "",
    },
    {
      canonicalName: "Robotics Meetup",
      entityType: "EVENT",
      reviewStatus: "unreviewed",
      aliases: ["community robotics meetup"],
      notes: "",
    },
  ];

  const insertEnt = db.prepare(`
    INSERT INTO entities (canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAlias = db.prepare(`
    INSERT OR IGNORE INTO entity_aliases (entity_id, alias_text, normalized_alias, source, created_at)
    VALUES (?, ?, ?, 'manual', ?)
  `);

  const idByName = new Map<string, number>();
  const dictEntries: DictionaryLookupEntry[] = [];

  for (const item of demoEntities) {
    const norm = normalizeEntityKey(item.canonicalName);
    const res = insertEnt.run(
      item.canonicalName,
      norm,
      item.entityType,
      item.reviewStatus,
      item.notes ?? "",
      nowIso,
      nowIso,
    );
    const id = Number(res.lastInsertRowid);
    idByName.set(item.canonicalName, id);
    dictEntries.push({
      entityId: id,
      canonicalName: item.canonicalName,
      entityType: item.entityType,
      surfaceTerm: item.canonicalName,
      normalizedTerm: norm,
    });
    for (const alias of item.aliases ?? []) {
      const normAlias = normalizeEntityKey(alias);
      insertAlias.run(id, alias, normAlias, nowIso);
      dictEntries.push({
        entityId: id,
        canonicalName: item.canonicalName,
        entityType: item.entityType,
        surfaceTerm: alias,
        normalizedTerm: normAlias,
      });
    }
  }

  // Match mentions across all demo bullets
  const bullets = db
    .prepare("SELECT id, text FROM bullet_points ORDER BY id ASC")
    .all() as Array<{ id: number; text: string }>;
  const insertMention = db.prepare(`
    INSERT INTO bullet_entity_mentions (
      bullet_id, entity_id, matched_text, source, confidence, start_offset, end_offset, created_at
    ) VALUES (?, ?, ?, 'dictionary', ?, ?, ?, ?)
  `);
  const emptyBlock = new Set<string>();
  for (const b of bullets) {
    const hits = matchDictionaryEntities(b.text, dictEntries, emptyBlock);
    for (const h of hits) {
      insertMention.run(
        Number(b.id),
        h.entityId,
        h.matchedText,
        h.confidence,
        h.startOffset,
        h.endOffset,
        nowIso,
      );
    }
  }

  // Seed 3 curated Life Events inside the 90-day demo date window
  const dateRows = db
    .prepare("SELECT DISTINCT entry_date FROM journal_entries ORDER BY entry_date ASC")
    .all() as Array<{ entry_date: string }>;
  if (dateRows.length >= 40) {
    const pickDate = (idx: number) =>
      dateRows[Math.max(0, Math.min(dateRows.length - 1, idx))]!.entry_date;

    const insertLe = db.prepare(`
      INSERT INTO life_events (title, start_date, end_date, category, summary, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const linkEnt = db.prepare(`
      INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at)
      VALUES (?, ?, ?)
    `);
    const linkBul = db.prepare(`
      INSERT OR IGNORE INTO life_event_bullets (life_event_id, bullet_id, created_at)
      VALUES (?, ?, ?)
    `);

    const e1Start = pickDate(18);
    const e1End = pickDate(24);
    const le1 = Number(
      insertLe.run(
        "Quarterly Roadmap & Architecture Sprint",
        e1Start,
        e1End,
        "project",
        "Focused week benchmarking data pipelines and drafting roadmap milestones with Elena.",
        nowIso,
        nowIso,
      ).lastInsertRowid,
    );
    if (idByName.has("Elena")) linkEnt.run(le1, idByName.get("Elena")!, nowIso);
    db.prepare(
      `INSERT OR IGNORE INTO life_event_aliases (life_event_id, alias_text, normalized_alias, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(le1, "Autumn Sprint", normalizeEntityKey("Autumn Sprint"), nowIso);

    const e2Start = pickDate(46);
    const e2End = pickDate(49);
    const le2 = Number(
      insertLe.run(
        "Downtown Robotics Meetup & Social Week",
        e2Start,
        e2End,
        "social",
        "Community robotics meetup plus coffee catch-ups with Jordan and Priya at Cedar Street Roasters.",
        nowIso,
        nowIso,
      ).lastInsertRowid,
    );
    for (const nm of ["Jordan", "Priya", "Cedar Street Roasters", "Robotics Meetup"]) {
      if (idByName.has(nm)) linkEnt.run(le2, idByName.get(nm)!, nowIso);
    }

    const e3Start = pickDate(Math.max(0, dateRows.length - 16));
    const e3End = pickDate(Math.max(0, dateRows.length - 11));
    const le3 = Number(
      insertLe.run(
        "Strength Training Block at Northside",
        e3Start,
        e3End,
        "health",
        "Consistent 45-minute strength sessions paired with post-rain walks through Harbor Park.",
        nowIso,
        nowIso,
      ).lastInsertRowid,
    );
    for (const nm of ["Northside Athletics", "Harbor Park"]) {
      if (idByName.has(nm)) linkEnt.run(le3, idByName.get(nm)!, nowIso);
    }

    // Link matching event bullets within each window
    const eventBullets = db
      .prepare(
        `SELECT bp.id, je.entry_date
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         WHERE bp.bullet_type = 'event'`,
      )
      .all() as Array<{ id: number; entry_date: string }>;

    for (const eb of eventBullets) {
      if (eb.entry_date >= e1Start && eb.entry_date <= e1End) {
        linkBul.run(le1, Number(eb.id), nowIso);
      } else if (eb.entry_date >= e2Start && eb.entry_date <= e2End) {
        linkBul.run(le2, Number(eb.id), nowIso);
      } else if (eb.entry_date >= e3Start && eb.entry_date <= e3End) {
        linkBul.run(le3, Number(eb.id), nowIso);
      }
    }

    // Seed a same-named EVENT entity colliding with the Life Event to verify self-link & wiki-page priority
    db.prepare(
      `INSERT OR IGNORE INTO entities (canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
       VALUES (?, ?, 'EVENT', 'reviewed', '', ?, ?)`,
    ).run(
      "Quarterly Roadmap & Architecture Sprint",
      normalizeEntityKey("Quarterly Roadmap & Architecture Sprint"),
      nowIso,
      nowIso,
    );

    // Seed two synthetic Demo Wiki pages so `?mode=demo` immediately showcases Phase 3.2 layout,
    // tight superscript citations, Info facts, active/red/self-links, and Backlinks.
    const elenaId = idByName.get("Elena");
    if (elenaId) {
      const elenaInfo = JSON.stringify([
        { label: "Role", value: "Design & Roadmap Collaborator" },
        { label: "Focus", value: "Architecture & Prototyping" },
      ]);
      const elenaBody = [
        `Elena is a collaborator and close friend featured during the [[Quarterly Roadmap & Architecture Sprint]].[${e1Start}][${e1End}] Throughout the documented period, [[Elena]] partnered on planning sessions alongside \`[[Jordan]]\` and met at [[Harbor Park]].[${e1Start}, ${e2Start}]`,
        "",
        "## Collaboration Highlights",
        "",
        `- She helped benchmark data pipeline ideas and reviewed prototype layouts during the [[Autumn Sprint]].\`[${e1End}]\``,
        `- Evening walk-and-talk check-ins paired nicely with coffee reviews at [[Cedar Street Roasters]].[${e2Start}] [${e1Start}]`,
        "",
        "### Key Takeaways",
        "",
        `> Consistent 25-minute focus blocks outperformed rare marathon sessions during sprint planning.[${e1Start}]`,
        "",
        "> [!NOTE]",
        `> Returning to [[Cedar Street Roasters]] after walk-and-talk reviews kept collaboration relaxed and productive.[${e2Start}]`,
      ].join("\n");

      const elenaPageId = Number(
        db
          .prepare(
            `INSERT INTO wiki_pages (target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at)
             VALUES ('entity', ?, ?, ?, ?, ?, ?)`,
          )
          .run(elenaId, elenaBody, elenaInfo, nowIso, nowIso, nowIso)
          .lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO wiki_revisions (page_id, body_md, custom_facts_json, source, summary, created_at)
         VALUES (?, ?, ?, 'prompt_relay', 'Initial demo wiki draft', ?)`,
      ).run(elenaPageId, elenaBody, elenaInfo, nowIso);

      const sprintInfo = JSON.stringify([
        { label: "Scope", value: "Pipeline Benchmarks & Roadmap" },
        { label: "Short Name", value: "Autumn Sprint" },
      ]);
      const sprintBody = [
        `The [[Quarterly Roadmap & Architecture Sprint]] (also known as [[Autumn Sprint]]) was a focused week dedicated to benchmarking data pipelines and drafting quarterly roadmap milestones with [[Elena]].\`[${e1Start}]\``,
        "",
        "## Outcomes",
        "",
        `Milestone reviews clarified priorities for the upcoming quarter and led into follow-up sessions at [[Cedar Street Roasters]].[${e2Start}][${e1End}]`,
      ].join("\n");

      const sprintPageId = Number(
        db
          .prepare(
            `INSERT INTO wiki_pages (target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at)
             VALUES ('life_event', ?, ?, ?, ?, ?, ?)`,
          )
          .run(le1, sprintBody, sprintInfo, nowIso, nowIso, nowIso)
          .lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO wiki_revisions (page_id, body_md, custom_facts_json, source, summary, created_at)
         VALUES (?, ?, ?, 'prompt_relay', 'Initial demo event draft', ?)`,
      ).run(sprintPageId, sprintBody, sprintInfo, nowIso);

      // Materialize non-self outgoing wiki_links
      const insertLink = db.prepare(
        `INSERT INTO wiki_links (source_page_id, target_type, target_id, raw_label)
         VALUES (?, ?, ?, ?)`,
      );
      insertLink.run(elenaPageId, "life_event", le1, "Quarterly Roadmap & Architecture Sprint");
      if (idByName.has("Jordan")) {
        insertLink.run(elenaPageId, "entity", idByName.get("Jordan")!, "Jordan");
      }
      if (idByName.has("Harbor Park")) {
        insertLink.run(elenaPageId, "entity", idByName.get("Harbor Park")!, "Harbor Park");
      }
      if (idByName.has("Cedar Street Roasters")) {
        insertLink.run(elenaPageId, "entity", idByName.get("Cedar Street Roasters")!, "Cedar Street Roasters");
      }
      insertLink.run(sprintPageId, "entity", elenaId, "Elena");
      if (idByName.has("Cedar Street Roasters")) {
        insertLink.run(sprintPageId, "entity", idByName.get("Cedar Street Roasters")!, "Cedar Street Roasters");
      }

      // Seed 2 Demo Saved Query Presets for Phase 4 Glass-Box RAG Prompt Generator
      const insertPreset = db.prepare(
        `INSERT INTO rag_query_presets (name, question, plan_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      insertPreset.run(
        "Elena & Sprint Collaboration",
        "How did my collaboration with Elena during the Autumn Sprint affect my energy and focus?",
        JSON.stringify({
          plan: {
            keywords: ["energy", "focus", "roadmap"],
            entityIds: [elenaId],
            lifeEventIds: [le1],
            wikiPageIds: [elenaPageId, sprintPageId],
            dateRanges: [{ from: e1Start, to: e1End, label: "Quarterly Roadmap & Architecture Sprint" }],
          },
          options: {
            includeCrossRefs: true,
            includeStatsSnapshot: true,
            wikiFirstCompression: true,
            maxBullets: 50,
            excerptMode: "focused",
            fullDayLimit: 10,
          },
        }),
        nowIso,
        nowIso,
      );

      const gymId = idByName.get("Northside Athletics");
      insertPreset.run(
        "Strength Routine & Walk Patterns",
        "What patterns show up around strength training at Northside Athletics and walks at Harbor Park?",
        JSON.stringify({
          plan: {
            keywords: ["strength", "walk", "routine"],
            entityIds: [
              ...(gymId ? [gymId] : []),
              ...(idByName.has("Harbor Park") ? [idByName.get("Harbor Park")!] : []),
            ],
            lifeEventIds: [le3],
            wikiPageIds: [],
            dateRanges: [],
          },
          options: {
            includeCrossRefs: true,
            includeStatsSnapshot: true,
            wikiFirstCompression: true,
            maxBullets: 50,
            excerptMode: "focused",
            fullDayLimit: 10,
          },
        }),
        nowIso,
        nowIso,
      );
    }
  }
}

function seedDemoTasks(db: DatabaseSync, now: Date): void {
  const nowIso = now.toISOString();
  const today = formatIsoUtc(now);
  const d = (offset: number) => addDaysIso(today, offset);
  const ts = (offset: number, hour = 14) => `${addDaysIso(today, offset)}T${String(hour).padStart(2, "0")}:00:00.000Z`;

  // 1. Academic Terms (1 active, 1 archived)
  const insertTerm = db.prepare(`
    INSERT INTO task_terms (name, start_date, end_date, is_archived, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const activeTermId = Number(
    insertTerm.run("AY 2026–2027 · Sem 2", d(-20), d(100), 0, 10, ts(-20), nowIso).lastInsertRowid,
  );
  const archivedTermId = Number(
    insertTerm.run("AY 2026–2027 · Sem 1", d(-180), d(-40), 1, 20, ts(-180), ts(-40)).lastInsertRowid,
  );

  // 2. Unified Projects (2 active courses, 1 archived course, 1 project, 1 area)
  const insertProj = db.prepare(`
    INSERT INTO task_projects (name, kind, term_id, status, code, emoji, color_hex, notes, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const dsaId = Number(
    insertProj.run(
      "Data Structures & Algorithms",
      "project",
      activeTermId,
      "doing",
      "CS201",
      "💻",
      "#10b981",
      "Trees, graphs, dynamic programming, and weekly lab sets.",
      10,
      ts(-20),
      nowIso,
    ).lastInsertRowid,
  );
  const statsId = Number(
    insertProj.run(
      "Applied Statistics",
      "project",
      activeTermId,
      "doing",
      "STAT210",
      "📊",
      "#38bdf8",
      "Regression modeling, ANOVA, and R/Python lab notebooks.",
      20,
      ts(-20),
      nowIso,
    ).lastInsertRowid,
  );
  const appDevId = Number(
    insertProj.run(
      "App Development",
      "project",
      archivedTermId,
      "archived",
      "IT108",
      "📱",
      "#64748b",
      "Completed last semester.",
      30,
      ts(-180),
      ts(-40),
    ).lastInsertRowid,
  );
  const deuxcerProjId = Number(
    insertProj.run(
      "DeuxCer Super-App",
      "project",
      null,
      "doing",
      "DC",
      "🧠",
      "#84cc16",
      "Offline-first personal tasks, journal analytics, and wiki.",
      40,
      ts(-35),
      nowIso,
    ).lastInsertRowid,
  );
  const healthAreaId = Number(
    insertProj.run(
      "Health & Routine",
      "project",
      null,
      "ongoing",
      "HLTH",
      "🏃",
      "#f59e0b",
      "Consistent workouts, sleep hygiene, and weekly errands.",
      50,
      ts(-60),
      nowIso,
    ).lastInsertRowid,
  );

  // 3. Tasks & Subtasks
  const insertTask = db.prepare(`
    INSERT INTO tasks (
      title, status, priority, project_id, parent_task_id, do_date, due_date,
      task_type, effort_minutes, description, recur_interval, recur_unit, recur_days_json,
      completed_at, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 2 Overdue tasks
  insertTask.run(
    "Submit CS201 Lab 4 recursion fixes",
    "todo",
    "urgent",
    dsaId,
    null,
    d(-2),
    d(-1),
    "assessment",
    45,
    "Check base cases on tree depth test before re-uploading.",
    null,
    null,
    "[]",
    null,
    10,
    ts(-6),
    ts(-2),
  );
  insertTask.run(
    "Reply to groupmates about dataset cleaning",
    "waiting",
    "medium",
    statsId,
    null,
    d(-1),
    d(2),
    "general",
    15,
    "Waiting on CSV export from lab partner.",
    null,
    null,
    "[]",
    null,
    20,
    ts(-4),
    ts(-1),
  );

  // 4 Today tasks (including 1 parent with 3 subtasks & 1 daily recurring habit)
  const parentStudyId = Number(
    insertTask.run(
      "Review graph traversal lecture notes",
      "doing",
      "high",
      dsaId,
      null,
      today,
      d(2),
      "study",
      90,
      "Focus on BFS/DFS complexity and topological sort proofs.",
      null,
      null,
      "[]",
      null,
      30,
      ts(-3),
      nowIso,
    ).lastInsertRowid,
  );
  // 3 Subtasks (1 done, 2 open; inheriting parent's project)
  insertTask.run(
    "Summarize BFS pseudocode and queue invariants",
    "done",
    "medium",
    dsaId,
    parentStudyId,
    today,
    null,
    "study",
    25,
    "",
    null,
    null,
    "[]",
    ts(0, 10),
    31,
    ts(-2),
    ts(0, 10),
  );
  insertTask.run(
    "Trace DFS cycle-detection example by hand",
    "todo",
    "medium",
    dsaId,
    parentStudyId,
    today,
    null,
    "study",
    30,
    "",
    null,
    null,
    "[]",
    null,
    32,
    ts(-2),
    nowIso,
  );
  insertTask.run(
    "Solve 2 LeetCode shortest-path warmups",
    "todo",
    "low",
    dsaId,
    parentStudyId,
    today,
    null,
    "study",
    35,
    "",
    null,
    null,
    "[]",
    null,
    33,
    ts(-2),
    nowIso,
  );

  insertTask.run(
    "Evening strength workout & stretch",
    "todo",
    "medium",
    healthAreaId,
    null,
    today,
    null,
    "chore",
    45,
    "Upper body session at Northside Athletics.",
    1,
    "day",
    "[]",
    null,
    40,
    ts(-14),
    nowIso,
  );
  insertTask.run(
    "Draft Phase 6 Quick Capture token tests",
    "todo",
    "high",
    deuxcerProjId,
    null,
    today,
    d(1),
    "general",
    60,
    "Cover @Project, !priority, #type, ~effort, do/due, and recurrence.",
    null,
    null,
    "[]",
    null,
    50,
    ts(-1),
    nowIso,
  );
  insertTask.run(
    "Buy notebooks and refill desk water filter",
    "todo",
    "low",
    healthAreaId,
    null,
    today,
    null,
    "chore",
    20,
    "",
    null,
    null,
    "[]",
    null,
    60,
    ts(-2),
    nowIso,
  );

  // 2 Tomorrow tasks
  insertTask.run(
    "STAT210 Problem Set 3 residual plots",
    "todo",
    "high",
    statsId,
    null,
    d(1),
    d(3),
    "study",
    75,
    "",
    null,
    null,
    "[]",
    null,
    70,
    ts(-3),
    nowIso,
  );
  insertTask.run(
    "Weekly laundry & dorm desk reset",
    "todo",
    "low",
    healthAreaId,
    null,
    d(1),
    null,
    "chore",
    40,
    "",
    1,
    "week",
    JSON.stringify(["Sat"]),
    null,
    80,
    ts(-21),
    nowIso,
  );

  // 3 Upcoming tasks (including 2 Assessments with subtasks for countdown strip)
  const quizId = Number(
    insertTask.run(
      "STAT210 Regression Lab Quiz",
      "todo",
      "urgent",
      statsId,
      null,
      d(2),
      d(3),
      "assessment",
      120,
      "Open-notes Python notebook quiz covering OLS assumptions.",
      null,
      null,
      "[]",
      null,
      90,
      ts(-5),
      nowIso,
    ).lastInsertRowid,
  );
  insertTask.run(
    "Verify heteroscedasticity diagnostic snippet",
    "done",
    "medium",
    statsId,
    quizId,
    d(1),
    null,
    "study",
    20,
    "",
    null,
    null,
    "[]",
    ts(-1, 16),
    91,
    ts(-4),
    ts(-1, 16),
  );
  insertTask.run(
    "Review confidence vs. prediction intervals",
    "todo",
    "high",
    statsId,
    quizId,
    d(2),
    null,
    "study",
    35,
    "",
    null,
    null,
    "[]",
    null,
    92,
    ts(-4),
    nowIso,
  );

  const midtermId = Number(
    insertTask.run(
      "CS201 Midterm Practical Exam",
      "todo",
      "urgent",
      dsaId,
      null,
      d(5),
      d(7),
      "assessment",
      180,
      "Timed implementation covering heaps, BSTs, and shortest paths.",
      null,
      null,
      "[]",
      null,
      100,
      ts(-7),
      nowIso,
    ).lastInsertRowid,
  );
  insertTask.run(
    "Re-implement binary heap from scratch",
    "todo",
    "high",
    dsaId,
    midtermId,
    d(4),
    null,
    "study",
    45,
    "",
    null,
    null,
    "[]",
    null,
    101,
    ts(-6),
    nowIso,
  );

  insertTask.run(
    "Polish DeuxCer offline sync toast copy",
    "todo",
    "medium",
    deuxcerProjId,
    null,
    d(4),
    d(10),
    "general",
    30,
    "",
    null,
    null,
    "[]",
    null,
    110,
    ts(-2),
    nowIso,
  );

  // 2 Unscheduled tasks (1 in project, 1 No Project)
  insertTask.run(
    "Sketch future Phase 9 PiP timer layout",
    "todo",
    "low",
    deuxcerProjId,
    null,
    null,
    null,
    "general",
    40,
    "Explore minimal floating timer controls.",
    null,
    null,
    "[]",
    null,
    120,
    ts(-5),
    nowIso,
  );
  insertTask.run(
    "Organize cloud drive backup folders",
    "todo",
    "none",
    null,
    null,
    null,
    null,
    "chore",
    25,
    "",
    null,
    null,
    "[]",
    null,
    130,
    ts(-8),
    nowIso,
  );

  // 1 Archived historical completed task (Sem 1)
  const oldProjTaskId = Number(
    insertTask.run(
      "IT108 Final Capstone Defense",
      "done",
      "high",
      appDevId,
      null,
      d(-50),
      d(-50),
      "assessment",
      120,
      "",
      null,
      null,
      "[]",
      ts(-50, 15),
      140,
      ts(-70),
      ts(-50, 15),
    ).lastInsertRowid,
  );

  // 4. Historical & Today task_completions (2 today for Today -> Done, ~8 past-week)
  const insertComp = db.prepare(`
    INSERT INTO task_completions (
      task_id, task_title_snapshot, completed_at, completed_date, due_date_snapshot,
      was_overdue, cycle_time_days, snapshot_project_id, snapshot_project_name,
      snapshot_priority, snapshot_task_type, snapshot_is_recurring, snapshot_is_subtask, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 2 Today completions
  insertComp.run(
    parentStudyId,
    "Summarize BFS pseudocode and queue invariants",
    ts(0, 10),
    today,
    null,
    0,
    2.0,
    dsaId,
    "Data Structures & Algorithms",
    "medium",
    "study",
    0,
    1,
    ts(0, 10),
  );
  insertComp.run(
    null,
    "Morning stretch & hydration check",
    ts(0, 8),
    today,
    today,
    0,
    0.2,
    healthAreaId,
    "Health & Routine",
    "low",
    "chore",
    1,
    0,
    ts(0, 8),
  );

  // 8 Past-week completions
  const pastSamples: Array<{
    offset: number;
    title: string;
    projId: number | null;
    projName: string;
    prio: string;
    type: string;
    recurring: number;
    overdue: number;
    cycle: number;
  }> = [
    { offset: -1, title: "Verify heteroscedasticity diagnostic snippet", projId: statsId, projName: "Applied Statistics", prio: "medium", type: "study", recurring: 0, overdue: 0, cycle: 3.1 },
    { offset: -1, title: "Evening strength workout & stretch", projId: healthAreaId, projName: "Health & Routine", prio: "medium", type: "chore", recurring: 1, overdue: 0, cycle: 0.5 },
    { offset: -2, title: "Read Chapter 4 asymptotic bounds", projId: dsaId, projName: "Data Structures & Algorithms", prio: "medium", type: "study", recurring: 0, overdue: 0, cycle: 1.4 },
    { offset: -3, title: "Evening strength workout & stretch", projId: healthAreaId, projName: "Health & Routine", prio: "medium", type: "chore", recurring: 1, overdue: 0, cycle: 0.4 },
    { offset: -4, title: "Export updated Daylio backup snapshot", projId: null, projName: "No Project", prio: "low", type: "chore", recurring: 0, overdue: 0, cycle: 0.2 },
    { offset: -5, title: "STAT210 Homework 2 submission", projId: statsId, projName: "Applied Statistics", prio: "high", type: "assessment", recurring: 0, overdue: 1, cycle: 4.5 },
    { offset: -6, title: "Refactor DeuxCer mobile alert stacking", projId: deuxcerProjId, projName: "DeuxCer Super-App", prio: "medium", type: "general", recurring: 0, overdue: 0, cycle: 1.0 },
    { offset: -7, title: "Evening strength workout & stretch", projId: healthAreaId, projName: "Health & Routine", prio: "medium", type: "chore", recurring: 1, overdue: 0, cycle: 0.6 },
  ];

  for (const s of pastSamples) {
    insertComp.run(
      null,
      s.title,
      ts(s.offset, 18),
      d(s.offset),
      d(s.offset),
      s.overdue,
      s.cycle,
      s.projId,
      s.projName,
      s.prio,
      s.type,
      s.recurring,
      0,
      ts(s.offset, 18),
    );
  }

  insertComp.run(
    oldProjTaskId,
    "IT108 Final Capstone Defense",
    ts(-50, 15),
    d(-50),
    d(-50),
    0,
    20.0,
    appDevId,
    "App Development",
    "high",
    "assessment",
    0,
    0,
    ts(-50, 15),
  );
}

/**
 * Returns an isolated `:memory:` SQLite database seeded with ~90 days of
 * deterministic synthetic Daylio journal data ingested through `ingestCsvText`,
 * plus Phase 2 demo entities, mentions, curated Life Events, and Phase 6 demo tasks.
 */
export function createDemoDatabase(now: Date = new Date()): DatabaseSync {
  const db = initializeDatabase(":memory:");
  const csvText = buildDemoCsvText(now);
  ingestCsvText(db, {
    csvText,
    sourceType: "upload",
    sourceLabel: "Synthetic Demo Dataset",
    now: () => now,
  });
  seedDemoEntitiesAndEvents(db, now);
  seedDemoTasks(db, now);
  return db;
}
