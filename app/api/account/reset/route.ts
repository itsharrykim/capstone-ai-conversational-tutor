import { NextResponse } from "next/server";
import { resetAccountFlow } from "@/lib/tutor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const payload = await resetAccountFlow();
  return NextResponse.json(payload);
}
