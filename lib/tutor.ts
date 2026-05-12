import "server-only";

import { z } from "zod";
import {
  buildBootstrapResponse,
  clearLessonState,
  completePlacementAttempt,
  countTurns,
  createLesson,
  createPlacementAttempt,
  ensureLearnerProfile,
  getDefaultLearnerId,
  getDefaultPlacementTurns,
  getLatestPlacementAttempt,
  getLatestFeedback,
  listConversationMessages,
  resetLearnerAccount,
  saveConversationMessage,
  updateLearnerProfile,
  updateLesson,
  upsertVocabularyProgress,
} from "@/lib/db";
import { parseStructuredResponse } from "@/lib/openai";
import {
  CEFR_LEVELS,
  PLACEMENT_NAME_PROMPT,
  VOCABULARY_MASTERY_LEVELS,
  type ChatMessage,
  type BootstrapResponse,
  type CEFRLevel,
  type CorrectionItem,
  type FeedbackBlock,
  type LessonStage,
  type LessonState,
  type PlacementResult,
  type TurnMode,
  type TutorTurnResponse,
  type VocabularyCard,
  type VocabularyMastery,
} from "@/lib/types";

const placementResultSchema = z.object({
  estimatedLevel: z.enum(CEFR_LEVELS),
  confidence: z.number().min(0).max(100),
  strengths: z.array(z.string().min(1)).min(2).max(4),
  weaknesses: z.array(z.string().min(1)).min(2).max(4),
  recommendedStartingLesson: z.string().min(8).max(120),
  transcriptSummary: z.string().min(20).max(300),
  rubricEvidence: z.object({
    comprehension: z.string().min(8).max(180),
    grammarControl: z.string().min(8).max(180),
    vocabularyRange: z.string().min(8).max(180),
    fluencyCoherence: z.string().min(8).max(180),
  }),
});

const placementTurnSchema = z.object({
  nextPrompt: z.string().min(1).max(320),
  shouldComplete: z.boolean(),
  result: placementResultSchema.nullable(),
});

const placementNameSchema = z.object({
  learnerName: z.string().min(1).max(80),
  nextPrompt: z.string().min(12).max(320),
});

const lessonBlueprintSchema = z.object({
  theme: z.string().min(3).max(80),
  objective: z.string().min(10).max(160),
  scenario: z.string().min(12).max(220),
  initialAssistantReply: z.string().min(20).max(700),
  nextTask: z.string().min(8).max(180),
  vocabulary: z
    .array(
      z.object({
        word: z.string().min(1).max(40),
        definition: z.string().min(6).max(160),
        example: z.string().min(10).max(180),
        tip: z.string().min(6).max(180).nullable(),
      }),
    )
    .min(3)
    .max(5),
});

const correctionSchema = z.object({
  original: z.string().min(1).max(180),
  corrected: z.string().min(1).max(180),
  explanation: z.string().min(8).max(200),
  severity: z.enum(["minor", "major"]),
  shouldPracticeAgain: z.boolean(),
});

const lessonTurnSchema = z.object({
  assistantReply: z.string().min(10).max(700),
  encouragement: z.string().min(8).max(220),
  corrections: z.array(correctionSchema).max(3),
  retryPrompt: z.string().min(6).max(220).nullable(),
  speakingTip: z.string().min(6).max(220).nullable(),
  nextTask: z.string().min(8).max(220),
  recap: z.string().min(8).max(280).nullable(),
  shouldComplete: z.boolean(),
  vocabularyProgress: z
    .array(
      z.object({
        word: z.string().min(1).max(40),
        mastery: z.enum(VOCABULARY_MASTERY_LEVELS),
      }),
    )
    .max(5),
});

const PLACEMENT_INTRO_PROMPT = [
  "We will start with a short placement conversation to estimate your English proficiency level.",
  "Please answer in English.",
  "First question: introduce yourself. Who are you, what do you do, and what do you enjoy in daily life?",
].join(" ");

function clampConfidence(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function buildTranscript(messages: Array<{ role: string; content: string }>): string {
  return messages
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n\n");
}

function buildPlacementSummaryMessage(result: PlacementResult): string {
  return [
    `Your current English level looks close to ${result.estimatedLevel}.`,
    `You are strongest in ${result.strengths.join(", ")}.`,
    `The next lesson will focus on ${result.recommendedStartingLesson.toLowerCase()}.`,
  ].join(" ");
}

function buildPlacementIntroPrompt(name?: string | null): string {
  return name
    ? `Nice to meet you, ${name}. ${PLACEMENT_INTRO_PROMPT}`
    : `Hello! I am your English coach. ${PLACEMENT_INTRO_PROMPT}`
}

function startedWithNamePrompt(messages: ChatMessage[]): boolean {
  return (
    messages[0]?.role === "assistant" &&
    messages[0].content === PLACEMENT_NAME_PROMPT
  )
}

function buildPlacementInstructions(turnCount: number, totalTurns: number): string {
  return [
    "You are an expert English placement tutor inside a language-learning app.",
    "The learner is being assessed through a short adaptive conversation.",
    "Everything must stay in English only.",
    "Ask exactly one question at a time.",
    "Adapt difficulty based on the learner's responses.",
    "Judge the learner's proficiency using these dimensions: comprehension, grammar control, vocabulary range, and fluency/coherence.",
    `The learner has answered ${turnCount} times so far out of a target of ${totalTurns}.`,
    `Do not complete the assessment before 5 learner answers. Complete it by ${totalTurns} learner answers.`,
    "If the assessment is not complete, return a clear nextPrompt and set result to null.",
    "If the assessment is complete, fill the full result object with a realistic proficiency level and concise evidence.",
    "Confidence must be a percentage from 0 to 100.",
  ].join(" ");
}

function buildPlacementNameInstructions(): string {
  return [
    "You are an English tutor inside a language-learning app.",
    "The learner has just answered the question asking for their name.",
    "Extract only the learner's actual preferred name from the message.",
    "Do not repeat the full sentence if the learner says something like 'Hi, my name is Harry Kim.'",
    "Return learnerName as just the name, trimmed and natural.",
    "Write nextPrompt in English only.",
    "nextPrompt must warmly acknowledge the learner by name and then continue into the placement introduction question.",
    "Keep nextPrompt concise and natural, suitable for speech.",
  ].join(" ");
}

function normalizePlacementResult(result: z.infer<typeof placementResultSchema>): PlacementResult {
  return {
    ...result,
    confidence: clampConfidence(result.confidence),
  };
}

function getCurrentLessonStage(userTurnCount: number, isCompleted: boolean): LessonStage {
  if (isCompleted) {
    return "recap";
  }

  if (userTurnCount >= 5) {
    return "recap";
  }

  if (userTurnCount >= 3) {
    return "conversation";
  }

  if (userTurnCount >= 1) {
    return "guided_practice";
  }

  return "introduction";
}

function buildLessonGenerationInstructions(level: CEFRLevel): string {
  return [
    "You are designing the next lesson for an English-learning tutor app.",
    `The learner's CEFR level is ${level}.`,
    "Keep everything in English only.",
    "Make the lesson practical, conversational, and educational.",
    "Choose 3 to 5 target vocabulary items that match the learner's level.",
    "Definitions should be understandable to the learner and not too advanced.",
    "The initial assistant reply should sound like a teacher welcoming the learner into the lesson and starting the activity.",
  ].join(" ");
}

function buildLessonTurnInstructions(args: {
  level: CEFRLevel;
  stage: LessonStage;
  userTurnCount: number;
  objective: string;
}) {
  return [
    "You are an English tutor inside a guided lesson workspace.",
    `The learner's CEFR level is ${args.level}.`,
    `The current lesson stage is ${args.stage}.`,
    `The learner has produced ${args.userTurnCount} lesson responses so far.`,
    `Lesson objective: ${args.objective}.`,
    "Everything must stay in English only.",
    "Your assistantReply will be spoken aloud, so keep it natural and concise.",
    "Put detailed corrections and coaching in the structured feedback fields instead of overloading the spoken reply.",
    "Use the lesson vocabulary naturally when helpful.",
    "Encourage the learner, but correct meaningful mistakes clearly.",
    "Set shouldComplete to true only when the learner has finished enough practice and you are giving a short recap.",
  ].join(" ");
}

function toFeedbackBlock(data: z.infer<typeof lessonTurnSchema>): FeedbackBlock {
  const corrections: CorrectionItem[] = data.corrections.map((item) => ({
    original: item.original,
    corrected: item.corrected,
    explanation: item.explanation,
    severity: item.severity,
    shouldPracticeAgain: item.shouldPracticeAgain,
  }));

  return {
    encouragement: data.encouragement,
    corrections,
    retryPrompt: data.retryPrompt,
    speakingTip: data.speakingTip,
  };
}

function mergeVocabularyProgress(
  vocabulary: VocabularyCard[],
  progressUpdates: Array<{ word: string; mastery: VocabularyMastery }>,
): VocabularyCard[] {
  const updates = new Map(
    progressUpdates.map((item) => [item.word.toLowerCase(), item.mastery]),
  );

  return vocabulary.map((item) => ({
    ...item,
    mastery: updates.get(item.word.toLowerCase()) ?? item.mastery,
  }));
}

function createLessonStateFromBlueprint(args: {
  level: CEFRLevel;
  blueprint: z.infer<typeof lessonBlueprintSchema>;
  lessonIndex: number;
}): Omit<LessonState, "progressPercent" | "completed"> {
  const lessonId = `lesson-${Date.now()}-${args.lessonIndex}`;

  return {
    id: lessonId,
    theme: args.blueprint.theme,
    objective: args.blueprint.objective,
    targetCEFR: args.level,
    scenario: args.blueprint.scenario,
    status: "in_progress",
    stage: "introduction",
    nextTask: args.blueprint.nextTask,
    recap: null,
    vocabulary: args.blueprint.vocabulary.map((item) => ({
      word: item.word,
      definition: item.definition,
      example: item.example,
      tip: item.tip,
      mastery: "new",
      lessonSource: lessonId,
    })),
  };
}

function createTutorTurnResponse(args: {
  bootstrap: BootstrapResponse;
  userMessage: string;
  assistantReply: string;
  feedback?: FeedbackBlock | null;
}): TutorTurnResponse {
  return {
    userMessage: args.userMessage,
    assistantReply: args.assistantReply,
    appMode: args.bootstrap.appMode,
    learner: args.bootstrap.learner,
    placement: args.bootstrap.placement,
    lesson: args.bootstrap.lesson,
    recentTurns: args.bootstrap.recentTurns,
    feedback: args.feedback ?? args.bootstrap.latestFeedback ?? null,
  };
}

async function generatePlacementDecision(args: {
  transcript: string;
  learnerTurnCount: number;
  totalTurns: number;
}) {
  return parseStructuredResponse({
    schema: placementTurnSchema,
    name: "placement_turn",
    instructions: buildPlacementInstructions(
      args.learnerTurnCount,
      args.totalTurns,
    ),
    input: [
      "Placement transcript:",
      args.transcript,
    ].join("\n\n"),
  });
}

async function generatePlacementNameTurn(message: string) {
  return parseStructuredResponse({
    schema: placementNameSchema,
    name: "placement_name_turn",
    instructions: buildPlacementNameInstructions(),
    input: [
      "Learner message:",
      message,
    ].join("\n\n"),
  });
}

async function generateLessonBlueprint(args: {
  cefrLevel: CEFRLevel;
  focus: string;
}) {
  return parseStructuredResponse({
    schema: lessonBlueprintSchema,
    name: "lesson_blueprint",
    instructions: buildLessonGenerationInstructions(args.cefrLevel),
    input: [
      `Target lesson focus: ${args.focus}`,
      "Create one practical conversational lesson for general English learning.",
    ].join("\n\n"),
  });
}

async function generateLessonTurn(args: {
  cefrLevel: CEFRLevel;
  stage: LessonStage;
  userTurnCount: number;
  objective: string;
  transcript: string;
  scenario: string;
  nextTask: string;
  vocabulary: VocabularyCard[];
}) {
  const vocabularySummary = args.vocabulary
    .map(
      (item) =>
        `- ${item.word}: ${item.definition} | Example: ${item.example} | Mastery: ${item.mastery}`,
    )
    .join("\n");

  return parseStructuredResponse({
    schema: lessonTurnSchema,
    name: "lesson_turn",
    instructions: buildLessonTurnInstructions({
      level: args.cefrLevel,
      stage: args.stage,
      userTurnCount: args.userTurnCount,
      objective: args.objective,
    }),
    input: [
      `Scenario: ${args.scenario}`,
      `Current next task: ${args.nextTask}`,
      "Target vocabulary:",
      vocabularySummary,
      "",
      "Lesson transcript:",
      args.transcript,
    ].join("\n"),
  });
}

async function createLessonForLearner(args: {
  learnerId: string;
  cefrLevel: CEFRLevel;
  focus: string;
}) {
  const existingBootstrap = buildBootstrapResponse(args.learnerId);
  const lessonIndex =
    (existingBootstrap.lesson?.id ? Number(existingBootstrap.lesson.id.split("-").at(-1)) || 0 : 0) + 1;

  const blueprint = await generateLessonBlueprint({
    cefrLevel: args.cefrLevel,
    focus: args.focus,
  });

  const lessonDraft = createLessonStateFromBlueprint({
    level: args.cefrLevel,
    blueprint,
    lessonIndex,
  });

  createLesson(args.learnerId, lessonDraft);
  updateLearnerProfile(args.learnerId, {
    activeLessonId: lessonDraft.id,
  });
  saveConversationMessage({
    learnerId: args.learnerId,
    phase: "lesson",
    speaker: "assistant",
    mode: "text",
    lessonId: lessonDraft.id,
    content: blueprint.initialAssistantReply,
    feedback: {
      encouragement: "We are starting a new lesson.",
      corrections: [],
      retryPrompt: null,
      speakingTip: "Speak in full English sentences if you can.",
    },
  });

  return buildBootstrapResponse(args.learnerId);
}

export async function startPlacementFlow(
  learnerId = getDefaultLearnerId(),
): Promise<BootstrapResponse> {
  const learner = ensureLearnerProfile(learnerId);
  clearLessonState(learnerId);
  updateLearnerProfile(learnerId, {
    cefrLevel: null,
    placementStatus: "in_progress",
    placementConfidence: null,
    activeLessonId: null,
  });

  const attempt = createPlacementAttempt(learnerId);
  saveConversationMessage({
    learnerId,
    phase: "placement",
    speaker: "assistant",
    mode: "text",
    placementAttemptId: attempt.id,
    content: learner.name
      ? buildPlacementIntroPrompt(learner.name)
      : PLACEMENT_NAME_PROMPT,
  });

  return buildBootstrapResponse(learnerId);
}

export async function resetPlacementFlow(
  learnerId = getDefaultLearnerId(),
): Promise<BootstrapResponse> {
  return startPlacementFlow(learnerId);
}

export async function resetAccountFlow(
  learnerId = getDefaultLearnerId(),
): Promise<BootstrapResponse> {
  resetLearnerAccount(learnerId);
  return buildBootstrapResponse(learnerId);
}

export async function startNextLessonFlow(
  learnerId = getDefaultLearnerId(),
): Promise<BootstrapResponse> {
  const bootstrap = buildBootstrapResponse(learnerId);
  const learner = bootstrap.learner;

  if (!learner.cefrLevel) {
    throw new Error("The learner must complete placement before starting a lesson.");
  }

  if (bootstrap.lesson) {
    updateLesson(bootstrap.lesson.id, {
      stage: "completed",
      status: "completed",
      nextTask: "Lesson completed.",
      recap: bootstrap.lesson.recap ?? "Lesson completed.",
    });
  }

  return createLessonForLearner({
    learnerId,
    cefrLevel: learner.cefrLevel,
    focus: "the next general English conversation topic for this learner",
  });
}

export async function handlePlacementTurn(args: {
  learnerId: string;
  message: string;
  mode: TurnMode;
}): Promise<TutorTurnResponse> {
  let bootstrap = buildBootstrapResponse(args.learnerId);

  if (bootstrap.appMode !== "placement" || !bootstrap.placement?.attemptId) {
    bootstrap = await startPlacementFlow(args.learnerId);
  }

  const attemptId = bootstrap.placement?.attemptId;

  if (!attemptId) {
    throw new Error("Unable to start the placement flow.");
  }

  saveConversationMessage({
    learnerId: args.learnerId,
    phase: "placement",
    speaker: "user",
    mode: args.mode,
    placementAttemptId: attemptId,
    content: args.message,
  });

  const transcriptMessages = listConversationMessages({
    learnerId: args.learnerId,
    phase: "placement",
    placementAttemptId: attemptId,
  });
  const rawLearnerTurnCount = transcriptMessages.filter(
    (message) => message.role === "user",
  ).length
  const placementUsesNamePrompt = startedWithNamePrompt(transcriptMessages)
  const learnerTurnCount = Math.max(
    0,
    rawLearnerTurnCount - (placementUsesNamePrompt ? 1 : 0),
  )

  if (
    placementUsesNamePrompt &&
    rawLearnerTurnCount === 1 &&
    !bootstrap.learner.name
  ) {
    const nameTurn = await generatePlacementNameTurn(args.message)
    const learnerName = nameTurn.learnerName.trim()

    updateLearnerProfile(args.learnerId, {
      name: learnerName,
    })

    const followUpPrompt = nameTurn.nextPrompt.trim()

    saveConversationMessage({
      learnerId: args.learnerId,
      phase: "placement",
      speaker: "assistant",
      mode: "text",
      placementAttemptId: attemptId,
      content: followUpPrompt,
    })

    const nextBootstrap = buildBootstrapResponse(args.learnerId)

    return createTutorTurnResponse({
      bootstrap: nextBootstrap,
      userMessage: args.message,
      assistantReply: followUpPrompt,
      feedback: nextBootstrap.latestFeedback ?? null,
    })
  }

  const totalTurns = getDefaultPlacementTurns();
  const placementDecision = await generatePlacementDecision({
    transcript: buildTranscript(
      placementUsesNamePrompt ? transcriptMessages.slice(2) : transcriptMessages,
    ),
    learnerTurnCount,
    totalTurns,
  });

  const shouldComplete =
    placementDecision.shouldComplete || learnerTurnCount >= totalTurns;

  if (shouldComplete) {
    if (!placementDecision.result) {
      throw new Error("OpenAI did not return a placement result.");
    }

    const result = normalizePlacementResult(placementDecision.result);
    const placementSummary = buildPlacementSummaryMessage(result);

    saveConversationMessage({
      learnerId: args.learnerId,
      phase: "placement",
      speaker: "assistant",
      mode: "text",
      placementAttemptId: attemptId,
      content: placementSummary,
    });

    const latestAttempt = getLatestPlacementAttempt(args.learnerId);
    if (!latestAttempt) {
      throw new Error("Placement attempt was not found.");
    }

    updateLearnerProfile(args.learnerId, {
      cefrLevel: result.estimatedLevel,
      placementStatus: "completed",
      placementConfidence: result.confidence,
      activeLessonId: null,
    });

    completePlacementAttempt(latestAttempt.id, result);

    const lessonBootstrap = await createLessonForLearner({
      learnerId: args.learnerId,
      cefrLevel: result.estimatedLevel,
      focus: result.recommendedStartingLesson,
    });

    const assistantReply =
      lessonBootstrap.recentTurns.at(-1)?.content ??
      "Your first lesson is ready.";

    return createTutorTurnResponse({
      bootstrap: lessonBootstrap,
      userMessage: args.message,
      assistantReply,
      feedback: lessonBootstrap.latestFeedback ?? null,
    });
  }

  saveConversationMessage({
    learnerId: args.learnerId,
    phase: "placement",
    speaker: "assistant",
    mode: "text",
    placementAttemptId: attemptId,
    content: placementDecision.nextPrompt,
  });

  const nextBootstrap = buildBootstrapResponse(args.learnerId);

  return createTutorTurnResponse({
    bootstrap: nextBootstrap,
    userMessage: args.message,
    assistantReply: placementDecision.nextPrompt,
    feedback: nextBootstrap.latestFeedback ?? null,
  });
}

export async function handleLessonTurn(args: {
  learnerId: string;
  message: string;
  mode: TurnMode;
  activeLessonId?: string;
}): Promise<TutorTurnResponse> {
  const bootstrap = buildBootstrapResponse(args.learnerId);
  const learner = bootstrap.learner;
  const lesson = bootstrap.lesson;

  if (!learner.cefrLevel || !lesson) {
    throw new Error("The learner needs an active lesson before sending lesson turns.");
  }

  const lessonId = args.activeLessonId || lesson.id;

  saveConversationMessage({
    learnerId: args.learnerId,
    phase: "lesson",
    speaker: "user",
    mode: args.mode,
    lessonId,
    content: args.message,
  });

  const lessonMessages = listConversationMessages({
    learnerId: args.learnerId,
    phase: "lesson",
    lessonId,
  });
  const learnerTurnCount = countTurns({
    learnerId: args.learnerId,
    phase: "lesson",
    speaker: "user",
    lessonId,
  });

  const currentStage = getCurrentLessonStage(learnerTurnCount, lesson.completed);
  const lessonTurn = await generateLessonTurn({
    cefrLevel: learner.cefrLevel,
    stage: currentStage,
    userTurnCount: learnerTurnCount,
    objective: lesson.objective,
    transcript: buildTranscript(lessonMessages),
    scenario: lesson.scenario,
    nextTask: lesson.nextTask,
    vocabulary: lesson.vocabulary,
  });

  const feedback = toFeedbackBlock(lessonTurn);
  const shouldComplete = lessonTurn.shouldComplete || learnerTurnCount >= 6;
  const updatedVocabulary = mergeVocabularyProgress(
    lesson.vocabulary,
    lessonTurn.vocabularyProgress,
  );
  const nextStage = getCurrentLessonStage(learnerTurnCount, shouldComplete);

  updateLesson(lessonId, {
    stage: nextStage,
    status: shouldComplete ? "completed" : "in_progress",
    nextTask: lessonTurn.nextTask,
    recap: lessonTurn.recap ?? lesson.recap ?? null,
    vocabulary: updatedVocabulary,
  });

  updatedVocabulary.forEach((item) => {
    upsertVocabularyProgress(args.learnerId, item);
  });

  saveConversationMessage({
    learnerId: args.learnerId,
    phase: "lesson",
    speaker: "assistant",
    mode: "text",
    lessonId,
    content: lessonTurn.assistantReply,
    feedback,
  });

  const nextBootstrap = buildBootstrapResponse(args.learnerId);
  const latestFeedback =
    getLatestFeedback({
      learnerId: args.learnerId,
      phase: "lesson",
      lessonId,
    }) ?? feedback;

  return createTutorTurnResponse({
    bootstrap: nextBootstrap,
    userMessage: args.message,
    assistantReply: lessonTurn.assistantReply,
    feedback: latestFeedback,
  });
}
