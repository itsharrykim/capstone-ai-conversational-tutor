import { NextResponse } from "next/server";
import { getDefaultLearnerId } from "@/lib/db";
import {
  isOpenAIConfigError,
  synthesizeSpeech,
} from "@/lib/openai";
import { handleLessonTurn, handlePlacementTurn } from "@/lib/tutor";
import type { ChatApiRequest, ChatApiResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: ChatApiRequest;

  try {
    body = (await request.json()) as ChatApiRequest;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const message =
    typeof body.message === "string" ? body.message.trim() : "";
  const learnerId =
    typeof body.learnerId === "string" && body.learnerId.trim()
      ? body.learnerId.trim()
      : getDefaultLearnerId();

  if (!message) {
    return NextResponse.json(
      { error: "Message is required." },
      { status: 400 },
    );
  }

  if (body.appMode !== "placement" && body.appMode !== "lesson") {
    return NextResponse.json(
      { error: "A valid appMode is required." },
      { status: 400 },
    );
  }

  try {
    const turn =
      body.appMode === "placement"
        ? await handlePlacementTurn({
            learnerId,
            message,
            mode: "text",
          })
        : await handleLessonTurn({
            learnerId,
            message,
            mode: "text",
            activeLessonId: body.activeLessonId,
          });

    const audio = await synthesizeSpeech(turn.assistantReply);
    const data: ChatApiResponse = {
      ...turn,
      ...audio,
    };

    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      {
        error: isOpenAIConfigError(error)
          ? error.message
          : "Unable to generate a tutoring response.",
        details: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: isOpenAIConfigError(error) ? 500 : 502 },
    );
  }
}
