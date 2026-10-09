import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { registerBodySchema } from "@/lib/api/schemas";
import { registerAccount } from "@/lib/auth/service";
import { getClientIp } from "@/lib/security/request";

export async function POST(request: Request) {
  try {
    const body = await parseJsonBody(request, registerBodySchema);
    const result = await registerAccount({ ...body, ip: getClientIp(request.headers) });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
