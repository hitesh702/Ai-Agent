import { z } from "zod";
import {
  handleApiError,
  jsonOk,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { idSchema } from "@/lib/api/schemas";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { completeBrowserVoiceTest } from "@/lib/voice-test/sessions";

const completeSchema = z
  .object({
    sessionId: idSchema,
    status: z.enum(["COMPLETED", "FAILED"]),
    durationSeconds: z.number().int().min(0).max(600),
    transcript: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            text: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .max(80),
    errorMessage: z.string().trim().max(300).optional(),
  })
  .strict();

export async function POST(request: Request) {
  try {
    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.voiceTestComplete, business.id);
    const body = await parseJsonBody(request, completeSchema);
    const session = await completeBrowserVoiceTest({
      businessId: business.id,
      sessionId: body.sessionId,
      status: body.status,
      durationSeconds: body.durationSeconds,
      transcript: body.transcript,
      errorMessage: body.errorMessage,
    });
    return jsonOk({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
