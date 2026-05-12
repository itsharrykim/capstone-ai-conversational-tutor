import { NextResponse } from "next/server";
import { startPlacementFlow } from "@/lib/tutor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const payload = await startPlacementFlow();
  return NextResponse.json(payload);
}
