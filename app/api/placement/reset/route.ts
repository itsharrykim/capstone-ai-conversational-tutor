import { NextResponse } from "next/server";
import { resetPlacementFlow } from "@/lib/tutor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const payload = await resetPlacementFlow();
  return NextResponse.json(payload);
}
