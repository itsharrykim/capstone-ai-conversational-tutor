import { NextResponse } from "next/server";
import { startNextLessonFlow } from "@/lib/tutor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const payload = await startNextLessonFlow();
  return NextResponse.json(payload);
}
