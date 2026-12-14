import { NextResponse } from "next/server";
import { confirmEmailToken } from "@/lib/auth/email-verification";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  if (ip) await enforceRateLimit(RATE_LIMITS.forgotPasswordByIp, ip);
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const result = await confirmEmailToken(token);
  if (result !== "confirmed") {
    return NextResponse.json({ ok: false, error: "This verification link is invalid or has expired." }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
