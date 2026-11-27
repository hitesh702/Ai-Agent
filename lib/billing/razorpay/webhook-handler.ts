import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { describeError, securityLog } from "@/lib/security/log";
import { verifyRazorpayWebhookSignature } from "./webhook";

const MAX_BODY_BYTES = 64_000;
const EVENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function json(status: number, body: { ok: boolean; received?: boolean; duplicate?: boolean; error?: string }) {
  return NextResponse.json(body, { status });
}

async function claimEvent(eventId: string): Promise<"new" | "duplicate"> {
  const key = `rzp:${eventId}`.slice(0, 180);
  try {
    await prisma.rateLimit.create({
      data: {
        key,
        count: 1,
        resetAt: new Date(Date.now() + EVENT_TTL_MS),
      },
    });
    return "new";
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
    ) {
      return "duplicate";
    }
    throw error;
  }
}

/**
 * Verifies a Razorpay webhook and records its event id once.
 * Subscription rows are not updated here. Renewal, halt, and cancel handling
 * is not implemented; callers must not treat a 200 as a billing-state change.
 */
export async function handleRazorpayWebhook(request: Request) {
  try {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return json(413, { ok: false, error: "Request body is too large" });
    }

    const signature = request.headers.get("x-razorpay-signature");
    if (!signature) {
      securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "missing_signature" });
      return json(400, { ok: false, error: "Invalid webhook signature" });
    }

    let valid = false;
    try {
      valid = verifyRazorpayWebhookSignature(rawBody, signature);
    } catch (error) {
      securityLog("error", "webhook.rejected", {
        route: "razorpay",
        reason: "verifier_unavailable",
        error: describeError(error),
      });
      return json(503, { ok: false, error: "Webhook is not configured" });
    }
    if (!valid) {
      securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "bad_signature" });
      return json(400, { ok: false, error: "Invalid webhook signature" });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return json(400, { ok: false, error: "Invalid webhook payload" });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json(400, { ok: false, error: "Invalid webhook payload" });
    }

    const eventId = request.headers.get("x-razorpay-event-id")?.trim();
    if (!eventId || eventId.length > 120) {
      securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "missing_event_id" });
      return json(400, { ok: false, error: "Invalid webhook payload" });
    }

    const claim = await claimEvent(eventId);
    if (claim === "duplicate") {
      return json(200, { ok: true, received: true, duplicate: true });
    }

    return json(200, { ok: true, received: true });
  } catch (error) {
    securityLog("error", "webhook.rejected", {
      route: "razorpay",
      reason: "processing_failed",
      error: describeError(error),
    });
    return json(500, { ok: false, error: "Webhook processing failed" });
  }
}
