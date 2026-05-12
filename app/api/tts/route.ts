import { NextResponse } from "next/server";
import { isOpenAIConfigError, synthesizeSpeech } from "@/lib/openai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: { text?: string };

  try {
    body = (await request.json()) as { text?: string };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";

  if (!text) {
    return NextResponse.json(
      { error: "Text is required." },
      { status: 400 },
    );
  }

  try {
    const audio = await synthesizeSpeech(text);
    return NextResponse.json(audio);
  } catch (error) {
    return NextResponse.json(
      {
        error: isOpenAIConfigError(error)
          ? error.message
          : "Unable to generate speech for this message.",
        details: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: isOpenAIConfigError(error) ? 500 : 502 },
    );
  }
}
