import { NextResponse } from "next/server";
import { getDefaultLearnerId } from "@/lib/db";
import {
  isOpenAIConfigError,
  synthesizeSpeech,
  transcribeAudio,
} from "@/lib/openai";
import { handleLessonTurn, handlePlacementTurn } from "@/lib/tutor";
import type { VoiceApiResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let incomingFormData: FormData;

  try {
    incomingFormData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Invalid multipart form data." },
      { status: 400 },
    );
  }

  const audioFile = incomingFormData.get("audio");
  const appMode = incomingFormData.get("appMode");
  const learnerIdValue = incomingFormData.get("learnerId");
  const activeLessonIdValue = incomingFormData.get("activeLessonId");

  if (!(audioFile instanceof File)) {
    return NextResponse.json(
      { error: "Audio file is required." },
      { status: 400 },
    );
  }

  if (typeof appMode !== "string" || (appMode !== "placement" && appMode !== "lesson")) {
    return NextResponse.json(
      { error: "A valid appMode is required." },
      { status: 400 },
    );
  }

  const learnerId =
    typeof learnerIdValue === "string" && learnerIdValue.trim()
      ? learnerIdValue.trim()
      : getDefaultLearnerId();
  const activeLessonId =
    typeof activeLessonIdValue === "string" && activeLessonIdValue.trim()
      ? activeLessonIdValue.trim()
      : undefined;

  try {
    const transcript = await transcribeAudio(audioFile);
    const turn =
      appMode === "placement"
        ? await handlePlacementTurn({
            learnerId,
            message: transcript,
            mode: "voice",
          })
        : await handleLessonTurn({
            learnerId,
            message: transcript,
            mode: "voice",
            activeLessonId,
          });

    const audio = await synthesizeSpeech(turn.assistantReply);
    const data: VoiceApiResponse = {
      ...turn,
      ...audio,
      transcript,
    };

    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      {
        error: isOpenAIConfigError(error)
          ? error.message
          : "Unable to process the voice tutoring turn.",
        details: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: isOpenAIConfigError(error) ? 500 : 502 },
    );
  }
}
