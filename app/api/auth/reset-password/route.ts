import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { resetPasswordBodySchema } from "@/lib/api/schemas";
import { resetPasswordWithToken } from "@/lib/auth/password-reset";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  try {
    const body = await parseJsonBody(request, resetPasswordBodySchema);
    await resetPasswordWithToken({
      token: body.token,
      password: body.password,
      ip: getClientIp(request.headers),
    });
    return jsonOk({ reset: true });
  } catch (error) {
    return handleApiError(error);
  }
}
