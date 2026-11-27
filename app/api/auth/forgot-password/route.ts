import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { forgotPasswordBodySchema } from "@/lib/api/schemas";
import { requestPasswordReset } from "@/lib/auth/password-reset";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  try {
    const body = await parseJsonBody(request, forgotPasswordBodySchema);
    const result = await requestPasswordReset({
      email: body.email,
      ip: getClientIp(request.headers),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
