import { logoutCurrentUser } from "@/lib/auth/service";
import { handleApiError, jsonOk } from "@/lib/api/http";

export async function POST() {
  try {
    await logoutCurrentUser();
    return jsonOk({ loggedOut: true });
  } catch (error) {
    return handleApiError(error);
  }
}
