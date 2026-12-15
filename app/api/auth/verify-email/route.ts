import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api/http";
import { confirmEmailToken } from "@/lib/auth/email-verification";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request.headers);
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === "string" ? body.token : "";
    const tokenKey = createHash("sha256").update(token).digest("hex").slice(0, 32);
    const limits = [enforceRateLimit(RATE_LIMITS.verifyEmailByToken, tokenKey)];
    if (ip) limits.push(enforceRateLimit(RATE_LIMITS.forgotPasswordByIp, ip));
    await Promise.all(limits);
    const result = await confirmEmailToken(token);
    if (result !== "confirmed") {
      return NextResponse.json({ ok: false, error: "This verification link is invalid or has expired." }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
