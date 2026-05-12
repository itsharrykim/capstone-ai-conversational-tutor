export const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export const APP_MODES = ["onboarding", "placement", "lesson"] as const;
export const TUTOR_RUN_MODES = ["placement", "lesson"] as const;
export const VOCABULARY_MASTERY_LEVELS = [
  "new",
  "practicing",
  "mastered",
] as const;
export const LESSON_STAGES = [
  "introduction",
  "guided_practice",
  "conversation",
  "recap",
  "completed",
] as const;
export const PLACEMENT_NAME_PROMPT =
  "Hello! I am your English coach. Before we begin, what is your name?" as const;

export type ChatRole = "user" | "assistant" | "system";
export type AppMode = (typeof APP_MODES)[number];
export type TutorRunMode = (typeof TUTOR_RUN_MODES)[number];
export type CEFRLevel = (typeof CEFR_LEVELS)[number];
export type PlacementStatus = "not_started" | "in_progress" | "completed";
export type LessonStatus = "not_started" | "in_progress" | "completed";
export type LessonStage = (typeof LESSON_STAGES)[number];
export type VocabularyMastery = (typeof VOCABULARY_MASTERY_LEVELS)[number];
export type TurnMode = "text" | "voice";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: string;
  mode?: TurnMode;
}

export interface ConversationHistoryEntry {
  role: ChatRole;
  content: string;
}

export interface LearnerProfile {
  id: string;
  name?: string | null;
  cefrLevel?: CEFRLevel | null;
  placementStatus: PlacementStatus;
  placementConfidence?: number | null;
  activeLessonId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlacementRubricEvidence {
  comprehension: string;
  grammarControl: string;
  vocabularyRange: string;
  fluencyCoherence: string;
}

export interface PlacementResult {
  estimatedLevel: CEFRLevel;
  confidence: number;
  strengths: string[];
  weaknesses: string[];
  recommendedStartingLesson: string;
  transcriptSummary: string;
  rubricEvidence: PlacementRubricEvidence;
}

export interface PlacementState {
  attemptId: number | null;
  status: PlacementStatus;
  learnerTurnCount: number;
  totalTurns: number;
  latestPrompt?: string | null;
  result?: PlacementResult | null;
  lastUpdatedAt?: string | null;
}

export interface VocabularyCard {
  word: string;
  definition: string;
  example: string;
  tip?: string | null;
  mastery: VocabularyMastery;
  lessonSource: string;
}

export interface CorrectionItem {
  original: string;
  corrected: string;
  explanation: string;
  severity: "minor" | "major";
  shouldPracticeAgain: boolean;
}

export interface FeedbackBlock {
  encouragement: string;
  corrections: CorrectionItem[];
  retryPrompt?: string | null;
  speakingTip?: string | null;
}

export interface LessonState {
  id: string;
  theme: string;
  objective: string;
  targetCEFR: CEFRLevel;
  scenario: string;
  status: LessonStatus;
  stage: LessonStage;
  nextTask: string;
  recap?: string | null;
  vocabulary: VocabularyCard[];
  progressPercent: number;
  completed: boolean;
}

export interface BootstrapResponse {
  appMode: AppMode;
  learner: LearnerProfile;
  placement: PlacementState | null;
  lesson: LessonState | null;
  recentTurns: ChatMessage[];
  latestFeedback?: FeedbackBlock | null;
}

export interface TutorTurnResponse {
  userMessage: string;
  assistantReply: string;
  audioBase64?: string;
  audioMimeType?: string;
  appMode: AppMode;
  learner: LearnerProfile;
  placement: PlacementState | null;
  lesson: LessonState | null;
  recentTurns: ChatMessage[];
  feedback?: FeedbackBlock | null;
}

export interface ChatApiRequest {
  message: string;
  appMode: TutorRunMode;
  learnerId: string;
  activeLessonId?: string;
  history?: ConversationHistoryEntry[];
}

export interface ChatApiResponse extends TutorTurnResponse {
  error?: string;
  details?: string;
}

export interface VoiceApiResponse extends TutorTurnResponse {
  transcript?: string;
  error?: string;
  details?: string;
}
