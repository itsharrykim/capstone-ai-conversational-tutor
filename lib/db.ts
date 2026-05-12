import "server-only";

import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import {
  PLACEMENT_NAME_PROMPT,
} from "@/lib/types";
import type {
  AppMode,
  BootstrapResponse,
  CEFRLevel,
  ChatMessage,
  FeedbackBlock,
  LearnerProfile,
  LessonStage,
  LessonState,
  LessonStatus,
  PlacementResult,
  PlacementState,
  PlacementStatus,
  TurnMode,
  VocabularyCard,
  VocabularyMastery,
} from "@/lib/types";

const DATA_DIRECTORY = path.join(process.cwd(), "data");
const DATABASE_PATH = path.join(DATA_DIRECTORY, "app.db");
const DEFAULT_LEARNER_ID = "local-learner";
const DEFAULT_PLACEMENT_TOTAL_TURNS = 6;

type JsonRecord = Record<string, unknown>;

type LearnerRow = {
  id: string;
  learner_name: string | null;
  cefr_level: CEFRLevel | null;
  placement_status: PlacementStatus;
  placement_confidence: number | null;
  active_lesson_id: string | null;
  created_at: string;
  updated_at: string;
};

type PlacementAttemptRow = {
  id: number;
  learner_id: string;
  status: PlacementStatus;
  estimated_level: CEFRLevel | null;
  confidence: number | null;
  strengths_json: string | null;
  weaknesses_json: string | null;
  recommended_starting_lesson: string | null;
  rubric_evidence_json: string | null;
  transcript_summary: string | null;
  created_at: string;
  updated_at: string;
};

type LessonRow = {
  id: string;
  learner_id: string;
  theme: string;
  objective: string;
  target_cefr_level: CEFRLevel;
  scenario: string;
  status: LessonStatus;
  stage: LessonStage;
  next_task: string;
  recap: string | null;
  vocabulary_json: string;
  created_at: string;
  updated_at: string;
};

type TurnRow = {
  id: string;
  learner_id: string;
  placement_attempt_id: number | null;
  lesson_id: string | null;
  phase: "placement" | "lesson";
  speaker: "user" | "assistant" | "system";
  mode: TurnMode;
  content: string;
  feedback_json: string | null;
  created_at: string;
};

type VocabularyRow = {
  id: string;
  learner_id: string;
  word: string;
  definition: string;
  example: string;
  tip: string | null;
  lesson_source: string;
  mastery_status: VocabularyMastery;
  last_reviewed_at: string;
  created_at: string;
  updated_at: string;
};

let database: Database.Database | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function ensureDataDirectory() {
  fs.mkdirSync(DATA_DIRECTORY, { recursive: true });
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) {
    return fallback;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function serializeJson(value: unknown): string {
  return JSON.stringify(value);
}

function calculateLessonProgress(stage: LessonStage): number {
  switch (stage) {
    case "introduction":
      return 25;
    case "guided_practice":
      return 50;
    case "conversation":
      return 75;
    case "recap":
      return 90;
    case "completed":
      return 100;
    default:
      return 0;
  }
}

function toLearnerProfile(row: LearnerRow): LearnerProfile {
  return {
    id: row.id,
    name: row.learner_name,
    cefrLevel: row.cefr_level,
    placementStatus: row.placement_status,
    placementConfidence: row.placement_confidence,
    activeLessonId: row.active_lesson_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPlacementState(
  row: PlacementAttemptRow | undefined,
  latestPrompt: string | null,
  learnerTurnCount: number,
): PlacementState | null {
  if (!row) {
    return null;
  }

  const result =
    row.status === "completed" &&
    row.estimated_level &&
    row.confidence !== null &&
    row.transcript_summary &&
    row.recommended_starting_lesson
      ? {
          estimatedLevel: row.estimated_level,
          confidence: row.confidence,
          strengths: parseJson<string[]>(row.strengths_json, []),
          weaknesses: parseJson<string[]>(row.weaknesses_json, []),
          recommendedStartingLesson: row.recommended_starting_lesson,
          transcriptSummary: row.transcript_summary,
          rubricEvidence: parseJson(row.rubric_evidence_json, {
            comprehension: "",
            grammarControl: "",
            vocabularyRange: "",
            fluencyCoherence: "",
          }),
        }
      : null;

  return {
    attemptId: row.id,
    status: row.status,
    learnerTurnCount,
    totalTurns: DEFAULT_PLACEMENT_TOTAL_TURNS,
    latestPrompt,
    result,
    lastUpdatedAt: row.updated_at,
  };
}

function toLessonState(
  lessonRow: LessonRow | undefined,
  vocabularyRows: VocabularyRow[],
): LessonState | null {
  if (!lessonRow) {
    return null;
  }

  const lessonVocabulary = parseJson<
    Array<Pick<VocabularyCard, "word" | "definition" | "example" | "tip" | "lessonSource">>
  >(lessonRow.vocabulary_json, []);

  const masteryByWord = new Map(
    vocabularyRows.map((row) => [row.word.toLowerCase(), row.mastery_status]),
  );

  const vocabulary: VocabularyCard[] = lessonVocabulary.map((item) => ({
    ...item,
    mastery: masteryByWord.get(item.word.toLowerCase()) ?? "new",
  }));

  return {
    id: lessonRow.id,
    theme: lessonRow.theme,
    objective: lessonRow.objective,
    targetCEFR: lessonRow.target_cefr_level,
    scenario: lessonRow.scenario,
    status: lessonRow.status,
    stage: lessonRow.stage,
    nextTask: lessonRow.next_task,
    recap: lessonRow.recap,
    vocabulary,
    progressPercent:
      lessonRow.status === "completed"
        ? 100
        : calculateLessonProgress(lessonRow.stage),
    completed: lessonRow.status === "completed",
  };
}

function toChatMessage(row: TurnRow): ChatMessage {
  return {
    id: row.id,
    role: row.speaker,
    content: row.content,
    createdAt: row.created_at,
    mode: row.mode,
  };
}

function deriveAppMode(learner: LearnerProfile): AppMode {
  if (learner.placementStatus === "in_progress") {
    return "placement";
  }

  if (learner.placementStatus === "completed" && learner.activeLessonId) {
    return "lesson";
  }

  return "onboarding";
}

function migrate(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS learner_profile (
      id TEXT PRIMARY KEY,
      learner_name TEXT,
      cefr_level TEXT,
      placement_status TEXT NOT NULL DEFAULT 'not_started',
      placement_confidence REAL,
      active_lesson_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS placement_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      learner_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress',
      estimated_level TEXT,
      confidence REAL,
      strengths_json TEXT,
      weaknesses_json TEXT,
      recommended_starting_lesson TEXT,
      rubric_evidence_json TEXT,
      transcript_summary TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      theme TEXT NOT NULL,
      objective TEXT NOT NULL,
      target_cefr_level TEXT NOT NULL,
      scenario TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress',
      stage TEXT NOT NULL DEFAULT 'introduction',
      next_task TEXT NOT NULL,
      recap TEXT,
      vocabulary_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lesson_turns (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      placement_attempt_id INTEGER,
      lesson_id TEXT,
      phase TEXT NOT NULL,
      speaker TEXT NOT NULL,
      mode TEXT NOT NULL,
      content TEXT NOT NULL,
      feedback_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vocabulary_progress (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      word TEXT NOT NULL,
      definition TEXT NOT NULL,
      example TEXT NOT NULL,
      tip TEXT,
      lesson_source TEXT NOT NULL,
      mastery_status TEXT NOT NULL,
      last_reviewed_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_vocabulary_progress_word
      ON vocabulary_progress(learner_id, word);

    CREATE INDEX IF NOT EXISTS idx_lesson_turns_context
      ON lesson_turns(learner_id, phase, placement_attempt_id, lesson_id, created_at);
  `);

  const learnerProfileColumns = db
    .prepare("PRAGMA table_info(learner_profile)")
    .all() as Array<{ name: string }>;

  if (!learnerProfileColumns.some((column) => column.name === "learner_name")) {
    db.exec("ALTER TABLE learner_profile ADD COLUMN learner_name TEXT");
  }
}

export function getDb(): Database.Database {
  if (database) {
    return database;
  }

  ensureDataDirectory();
  database = new Database(DATABASE_PATH);
  database.pragma("journal_mode = WAL");
  migrate(database);
  ensureLearnerProfile(DEFAULT_LEARNER_ID);
  return database;
}

export function getDatabasePath(): string {
  return DATABASE_PATH;
}

export function ensureLearnerProfile(learnerId = DEFAULT_LEARNER_ID): LearnerProfile {
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM learner_profile WHERE id = ?")
    .get(learnerId) as LearnerRow | undefined;

  if (existing) {
    return toLearnerProfile(existing);
  }

  const timestamp = nowIso();
  db.prepare(
    `
      INSERT INTO learner_profile (
        id,
        learner_name,
        cefr_level,
        placement_status,
        placement_confidence,
        active_lesson_id,
        created_at,
        updated_at
      ) VALUES (?, NULL, NULL, 'not_started', NULL, NULL, ?, ?)
    `,
  ).run(learnerId, timestamp, timestamp);

  const created = db
    .prepare("SELECT * FROM learner_profile WHERE id = ?")
    .get(learnerId) as LearnerRow;

  return toLearnerProfile(created);
}

export function updateLearnerProfile(
  learnerId: string,
  patch: Partial<{
    name: string | null;
    cefrLevel: CEFRLevel | null;
    placementStatus: PlacementStatus;
    placementConfidence: number | null;
    activeLessonId: string | null;
  }>,
): LearnerProfile {
  const db = getDb();
  const existing = ensureLearnerProfile(learnerId);
  const updatedAt = nowIso();

  db.prepare(
    `
      UPDATE learner_profile
      SET learner_name = ?,
          cefr_level = ?,
          placement_status = ?,
          placement_confidence = ?,
          active_lesson_id = ?,
          updated_at = ?
      WHERE id = ?
    `,
  ).run(
    patch.name ?? existing.name ?? null,
    patch.cefrLevel ?? existing.cefrLevel ?? null,
    patch.placementStatus ?? existing.placementStatus,
    patch.placementConfidence ?? existing.placementConfidence ?? null,
    patch.activeLessonId ?? existing.activeLessonId ?? null,
    updatedAt,
    learnerId,
  );

  const row = db
    .prepare("SELECT * FROM learner_profile WHERE id = ?")
    .get(learnerId) as LearnerRow;

  return toLearnerProfile(row);
}

export function createPlacementAttempt(learnerId: string): PlacementAttemptRow {
  const db = getDb();
  const timestamp = nowIso();

  db.prepare(
    `
      INSERT INTO placement_attempts (
        learner_id,
        status,
        created_at,
        updated_at
      ) VALUES (?, 'in_progress', ?, ?)
    `,
  ).run(learnerId, timestamp, timestamp);

  return db
    .prepare(
      `
        SELECT *
        FROM placement_attempts
        WHERE learner_id = ?
        ORDER BY id DESC
        LIMIT 1
      `,
    )
    .get(learnerId) as PlacementAttemptRow;
}

export function getLatestPlacementAttempt(
  learnerId: string,
): PlacementAttemptRow | undefined {
  const db = getDb();
  return db
    .prepare(
      `
        SELECT *
        FROM placement_attempts
        WHERE learner_id = ?
        ORDER BY id DESC
        LIMIT 1
      `,
    )
    .get(learnerId) as PlacementAttemptRow | undefined;
}

export function completePlacementAttempt(
  attemptId: number,
  result: PlacementResult,
): PlacementAttemptRow {
  const db = getDb();
  const timestamp = nowIso();

  db.prepare(
    `
      UPDATE placement_attempts
      SET status = 'completed',
          estimated_level = ?,
          confidence = ?,
          strengths_json = ?,
          weaknesses_json = ?,
          recommended_starting_lesson = ?,
          rubric_evidence_json = ?,
          transcript_summary = ?,
          updated_at = ?
      WHERE id = ?
    `,
  ).run(
    result.estimatedLevel,
    result.confidence,
    serializeJson(result.strengths),
    serializeJson(result.weaknesses),
    result.recommendedStartingLesson,
    serializeJson(result.rubricEvidence),
    result.transcriptSummary,
    timestamp,
    attemptId,
  );

  return db
    .prepare("SELECT * FROM placement_attempts WHERE id = ?")
    .get(attemptId) as PlacementAttemptRow;
}

export function createLesson(
  learnerId: string,
  lesson: Omit<LessonState, "progressPercent" | "completed">,
): LessonRow {
  const db = getDb();
  const timestamp = nowIso();

  db.prepare(
    `
      INSERT INTO lessons (
        id,
        learner_id,
        theme,
        objective,
        target_cefr_level,
        scenario,
        status,
        stage,
        next_task,
        recap,
        vocabulary_json,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    lesson.id,
    learnerId,
    lesson.theme,
    lesson.objective,
    lesson.targetCEFR,
    lesson.scenario,
    lesson.status,
    lesson.stage,
    lesson.nextTask,
    lesson.recap ?? null,
    serializeJson(
      lesson.vocabulary.map(({ mastery: _mastery, ...item }) => item),
    ),
    timestamp,
    timestamp,
  );

  lesson.vocabulary.forEach((item) => {
    upsertVocabularyProgress(learnerId, item);
  });

  return db
    .prepare("SELECT * FROM lessons WHERE id = ?")
    .get(lesson.id) as LessonRow;
}

export function updateLesson(
  lessonId: string,
  patch: Partial<{
    stage: LessonStage;
    status: LessonStatus;
    nextTask: string;
    recap: string | null;
    vocabulary: VocabularyCard[];
  }>,
): LessonRow {
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM lessons WHERE id = ?")
    .get(lessonId) as LessonRow;

  const nextVocabulary =
    patch.vocabulary?.map(({ mastery: _mastery, ...item }) => item) ??
    parseJson(existing.vocabulary_json, []);

  db.prepare(
    `
      UPDATE lessons
      SET stage = ?,
          status = ?,
          next_task = ?,
          recap = ?,
          vocabulary_json = ?,
          updated_at = ?
      WHERE id = ?
    `,
  ).run(
    patch.stage ?? existing.stage,
    patch.status ?? existing.status,
    patch.nextTask ?? existing.next_task,
    patch.recap ?? existing.recap,
    serializeJson(nextVocabulary),
    nowIso(),
    lessonId,
  );

  return db
    .prepare("SELECT * FROM lessons WHERE id = ?")
    .get(lessonId) as LessonRow;
}

export function getLessonById(lessonId: string | null | undefined): LessonRow | undefined {
  if (!lessonId) {
    return undefined;
  }

  const db = getDb();
  return db
    .prepare("SELECT * FROM lessons WHERE id = ?")
    .get(lessonId) as LessonRow | undefined;
}

export function saveConversationMessage(args: {
  learnerId: string;
  phase: "placement" | "lesson";
  speaker: "user" | "assistant" | "system";
  mode: TurnMode;
  content: string;
  placementAttemptId?: number | null;
  lessonId?: string | null;
  feedback?: FeedbackBlock | null;
}): TurnRow {
  const db = getDb();
  const timestamp = nowIso();
  const id = randomUUID();

  db.prepare(
    `
      INSERT INTO lesson_turns (
        id,
        learner_id,
        placement_attempt_id,
        lesson_id,
        phase,
        speaker,
        mode,
        content,
        feedback_json,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    id,
    args.learnerId,
    args.placementAttemptId ?? null,
    args.lessonId ?? null,
    args.phase,
    args.speaker,
    args.mode,
    args.content,
    args.feedback ? serializeJson(args.feedback) : null,
    timestamp,
  );

  return db
    .prepare("SELECT * FROM lesson_turns WHERE id = ?")
    .get(id) as TurnRow;
}

export function countTurns(args: {
  learnerId: string;
  phase: "placement" | "lesson";
  speaker: "user" | "assistant";
  placementAttemptId?: number | null;
  lessonId?: string | null;
}): number {
  const db = getDb();
  const row = db
    .prepare(
      `
        SELECT COUNT(*) as count
        FROM lesson_turns
        WHERE learner_id = ?
          AND phase = ?
          AND speaker = ?
          AND placement_attempt_id IS ?
          AND lesson_id IS ?
      `,
    )
    .get(
      args.learnerId,
      args.phase,
      args.speaker,
      args.placementAttemptId ?? null,
      args.lessonId ?? null,
    ) as { count: number };

  return row.count;
}

export function listConversationMessages(args: {
  learnerId: string;
  phase: "placement" | "lesson";
  placementAttemptId?: number | null;
  lessonId?: string | null;
  limit?: number;
}): ChatMessage[] {
  const db = getDb();
  const rows = db
    .prepare(
      `
        SELECT *
        FROM lesson_turns
        WHERE learner_id = ?
          AND phase = ?
          AND placement_attempt_id IS ?
          AND lesson_id IS ?
        ORDER BY created_at ASC
        LIMIT ?
      `,
    )
    .all(
      args.learnerId,
      args.phase,
      args.placementAttemptId ?? null,
      args.lessonId ?? null,
      args.limit ?? 40,
    ) as TurnRow[];

  return rows.map(toChatMessage);
}

export function getLatestFeedback(args: {
  learnerId: string;
  phase: "placement" | "lesson";
  placementAttemptId?: number | null;
  lessonId?: string | null;
}): FeedbackBlock | null {
  const db = getDb();
  const row = db
    .prepare(
      `
        SELECT feedback_json
        FROM lesson_turns
        WHERE learner_id = ?
          AND phase = ?
          AND speaker = 'assistant'
          AND placement_attempt_id IS ?
          AND lesson_id IS ?
          AND feedback_json IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 1
      `,
    )
    .get(
      args.learnerId,
      args.phase,
      args.placementAttemptId ?? null,
      args.lessonId ?? null,
    ) as { feedback_json: string | null } | undefined;

  return parseJson<FeedbackBlock | null>(row?.feedback_json ?? null, null);
}

export function getLatestAssistantPrompt(args: {
  learnerId: string;
  phase: "placement" | "lesson";
  placementAttemptId?: number | null;
  lessonId?: string | null;
}): string | null {
  const db = getDb();
  const row = db
    .prepare(
      `
        SELECT content
        FROM lesson_turns
        WHERE learner_id = ?
          AND phase = ?
          AND speaker = 'assistant'
          AND placement_attempt_id IS ?
          AND lesson_id IS ?
        ORDER BY created_at DESC
        LIMIT 1
      `,
    )
    .get(
      args.learnerId,
      args.phase,
      args.placementAttemptId ?? null,
      args.lessonId ?? null,
    ) as { content: string } | undefined;

  return row?.content ?? null;
}

export function upsertVocabularyProgress(
  learnerId: string,
  item: Pick<VocabularyCard, "word" | "definition" | "example" | "tip" | "lessonSource" | "mastery">,
) {
  const db = getDb();
  const existing = db
    .prepare(
      `
        SELECT *
        FROM vocabulary_progress
        WHERE learner_id = ?
          AND word = ?
      `,
    )
    .get(learnerId, item.word) as VocabularyRow | undefined;

  const timestamp = nowIso();

  if (!existing) {
    db.prepare(
      `
        INSERT INTO vocabulary_progress (
          id,
          learner_id,
          word,
          definition,
          example,
          tip,
          lesson_source,
          mastery_status,
          last_reviewed_at,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      randomUUID(),
      learnerId,
      item.word,
      item.definition,
      item.example,
      item.tip ?? null,
      item.lessonSource,
      item.mastery,
      timestamp,
      timestamp,
      timestamp,
    );

    return;
  }

  db.prepare(
    `
      UPDATE vocabulary_progress
      SET definition = ?,
          example = ?,
          tip = ?,
          lesson_source = ?,
          mastery_status = ?,
          last_reviewed_at = ?,
          updated_at = ?
      WHERE learner_id = ?
        AND word = ?
    `,
  ).run(
    item.definition,
    item.example,
    item.tip ?? null,
    item.lessonSource,
    item.mastery,
    timestamp,
    timestamp,
    learnerId,
    item.word,
  );
}

export function listVocabularyProgress(
  learnerId: string,
  lessonSource?: string,
): VocabularyRow[] {
  const db = getDb();

  if (lessonSource) {
    return db
      .prepare(
        `
          SELECT *
          FROM vocabulary_progress
          WHERE learner_id = ?
            AND lesson_source = ?
          ORDER BY word ASC
        `,
      )
      .all(learnerId, lessonSource) as VocabularyRow[];
  }

  return db
    .prepare(
      `
        SELECT *
        FROM vocabulary_progress
        WHERE learner_id = ?
        ORDER BY updated_at DESC
      `,
    )
    .all(learnerId) as VocabularyRow[];
}

export function clearLessonState(learnerId: string) {
  const db = getDb();
  db.prepare(
    `
      UPDATE lessons
      SET status = 'completed',
          stage = 'completed',
          updated_at = ?
      WHERE learner_id = ?
        AND status != 'completed'
    `,
  ).run(nowIso(), learnerId);

  db.prepare("DELETE FROM vocabulary_progress WHERE learner_id = ?").run(learnerId);
}

export function resetLearnerAccount(learnerId: string): LearnerProfile {
  const db = getDb();
  const timestamp = nowIso();

  db.prepare("DELETE FROM lesson_turns WHERE learner_id = ?").run(learnerId);
  db.prepare("DELETE FROM placement_attempts WHERE learner_id = ?").run(learnerId);
  db.prepare("DELETE FROM lessons WHERE learner_id = ?").run(learnerId);
  db.prepare("DELETE FROM vocabulary_progress WHERE learner_id = ?").run(learnerId);

  db.prepare(
    `
      UPDATE learner_profile
      SET learner_name = NULL,
          cefr_level = NULL,
          placement_status = 'not_started',
          placement_confidence = NULL,
          active_lesson_id = NULL,
          updated_at = ?
      WHERE id = ?
    `,
  ).run(timestamp, learnerId);

  return ensureLearnerProfile(learnerId);
}

export function buildBootstrapResponse(
  learnerId = DEFAULT_LEARNER_ID,
): BootstrapResponse {
  const learner = ensureLearnerProfile(learnerId);
  const placementAttempt = getLatestPlacementAttempt(learnerId);
  const appMode = deriveAppMode(learner);
  const activeLesson = getLessonById(learner.activeLessonId);
  const placementRecentTurns =
    placementAttempt
      ? listConversationMessages({
          learnerId,
          phase: "placement",
          placementAttemptId: placementAttempt.id,
        })
      : [];
  const placementStartedWithNamePrompt =
    placementRecentTurns[0]?.role === "assistant" &&
    placementRecentTurns[0].content === PLACEMENT_NAME_PROMPT;
  const placementLearnerTurnCount = Math.max(
    0,
    placementRecentTurns.filter((turn) => turn.role === "user").length -
      (placementStartedWithNamePrompt ? 1 : 0),
  );

  const placement =
    learner.placementStatus === "not_started"
      ? null
      : toPlacementState(
          placementAttempt,
          getLatestAssistantPrompt({
            learnerId,
            phase: "placement",
            placementAttemptId: placementAttempt?.id ?? null,
          }),
          placementLearnerTurnCount,
        );

  const lesson =
    learner.placementStatus === "completed" && activeLesson
      ? toLessonState(
          activeLesson,
          listVocabularyProgress(learnerId, activeLesson.id),
        )
      : null;

  const recentTurns =
    appMode === "placement" && placementAttempt
      ? placementRecentTurns
      : appMode === "lesson" && activeLesson
        ? listConversationMessages({
            learnerId,
            phase: "lesson",
            lessonId: activeLesson.id,
          })
        : [];

  return {
    appMode,
    learner,
    placement,
    lesson,
    recentTurns,
    latestFeedback:
      appMode === "lesson" && activeLesson
        ? getLatestFeedback({
            learnerId,
            phase: "lesson",
            lessonId: activeLesson.id,
          })
        : appMode === "placement" && placementAttempt
          ? getLatestFeedback({
              learnerId,
              phase: "placement",
              placementAttemptId: placementAttempt.id,
            })
          : null,
  };
}

export function getDefaultLearnerId(): string {
  return DEFAULT_LEARNER_ID;
}

export function getDefaultPlacementTurns(): number {
  return DEFAULT_PLACEMENT_TOTAL_TURNS;
}
