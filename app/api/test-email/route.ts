import { ApiError, handleApiError, jsonOk, requireApiBusiness } from "@/lib/api/http";
import { sendEmail } from "@/lib/email/resend";
import { assertOperatorDiagnostic } from "@/lib/security/diagnostics";
import { describeError, securityLog } from "@/lib/security/log";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

export const runtime = "nodejs";

const FLAG = "ENABLE_EMAIL_DIAGNOSTICS";

async function rejectUnexpectedBody(request: Request) {
  const text = await request.text();
  if (!text.trim()) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, "Invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length > 0) {
    throw new ApiError(400, "This endpoint does not accept a request body");
  }
}

export async function POST(request: Request) {
  try {
    assertOperatorDiagnostic(request, FLAG);
    await rejectUnexpectedBody(request);
    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.emailDiagnostic, business.id);

    const recipient = process.env.RESEND_TEST_EMAIL?.trim();
    if (!recipient) {
      throw new ApiError(503, "Email diagnostics are not configured");
    }

    await sendEmail({
      to: recipient,
      subject: "Smartcall — Email Configuration Test",
      html: "<p>Your Smartcall email configuration can send mail.</p>",
      text: "Your Smartcall email configuration can send mail.",
    });

    return jsonOk({ accepted: true });
  } catch (error) {
    if (!(error instanceof ApiError)) {
      securityLog("error", "provider.error", { action: "test-email", error: describeError(error) });
    }
    if (error instanceof ApiError) return handleApiError(error);
    return handleApiError(new ApiError(500, "Unable to send test email"));
  }
}
