import { requireApiBusiness } from "@/lib/api/http";
import { handleCsvImportRequest } from "@/lib/leads/csv-import-service";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

export async function POST(request: Request) {
  return handleCsvImportRequest(request, async () => {
    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.leadImport, business.id);
    return business.id;
  });
}
