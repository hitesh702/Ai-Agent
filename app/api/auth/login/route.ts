import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { loginBodySchema } from "@/lib/api/schemas";
import { loginWithPassword } from "@/lib/auth/service";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  try {
    const body = await parseJsonBody(request, loginBodySchema);
    const { user, business } = await loginWithPassword({
      email: body.email,
      password: body.password,
      ip: getClientIp(request.headers),
    });

    return jsonOk({
      user,
      business: { id: business.id, name: business.name },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
