import { z } from "zod";
import {
  ApiError,
  handleApiError,
  jsonOk,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { idSchema } from "@/lib/api/schemas";
import { getUsageForBusiness } from "@/lib/billing/usage";
import { prisma } from "@/lib/db";
import { getClientIp } from "@/lib/security/request";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { buildBrowserTestAssistant } from "@/lib/voice-test/assistant";
import {
  agentOwnershipWhere,
  completeBrowserVoiceTest,
  createBrowserVoiceTest,
  findLatestBrowserVoiceTest,
} from "@/lib/voice-test/sessions";
import {
  BROWSER_TOKEN_TTL_SECONDS,
  createVapiPublicToken,
  readBrowserVoiceSecrets,
} from "@/lib/voice-test/token";

const requestSchema = z
  .object({
    agentId: idSchema,
  })
  .strict();

function getAllowedOrigin(request: Request): string {
  const origin = request.headers.get("origin");
  if (!origin) throw new ApiError(403, "Request origin is required");

  const allowedOrigins = new Set<string>();
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowedOrigins.add(new URL(appUrl).origin);
    } catch {
      throw new ApiError(500, "APP_URL is invalid");
    }
  }

  if (process.env.NODE_ENV !== "production") {
    allowedOrigins.add("http://localhost:3000");
    allowedOrigins.add("http://127.0.0.1:3000");
  }

  if (!allowedOrigins.has(origin)) throw new ApiError(403, "Origin is not allowed");
  return origin;
}

export async function GET(request: Request) {
  try {
    const { business } = await requireApiBusiness();
    const agentId = new URL(request.url).searchParams.get("agentId") ?? "";
    const parsed = idSchema.safeParse(agentId);
    if (!parsed.success) throw new ApiError(400, "Invalid id");

    const agent = await prisma.agent.findFirst({
      where: agentOwnershipWhere(business.id, parsed.data, false),
      select: { id: true },
    });
    if (!agent) throw new ApiError(404, "Agent not found");

    const session = await findLatestBrowserVoiceTest(business.id, agent.id);
    return jsonOk({ session });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request.headers);
    if (ip) await enforceRateLimit(RATE_LIMITS.voiceTestByIp, ip);

    const { session, business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.voiceTestByBusiness, business.id);

    const origin = getAllowedOrigin(request);
    const body = await parseJsonBody(request, requestSchema);
    const secrets = readBrowserVoiceSecrets();
    if (!secrets) {
      throw new ApiError(
        503,
        "Browser voice testing is not configured. Set VAPI_API_KEY and VAPI_ORG_ID on the server. A phone number is not required.",
      );
    }

    const usage = await getUsageForBusiness(business.id);
    if (!usage.hasActiveSubscription) {
      throw new ApiError(402, "Subscribe to a plan before starting a browser voice test.");
    }
    if (usage.includedMinutes !== null && usage.minutesUsed >= usage.includedMinutes) {
      throw new ApiError(402, "This plan has no calling minutes left for this period.");
    }

    const agent = await prisma.agent.findFirst({
      where: agentOwnershipWhere(business.id, body.agentId, true),
    });
    if (!agent) throw new ApiError(404, "Active agent not found");

    const knowledge = await prisma.businessKnowledge.findMany({
      where: { businessId: business.id, active: true },
      select: { category: true, title: true, content: true },
    });

    const assistant = buildBrowserTestAssistant({ agent, business, knowledge });
    const record = await createBrowserVoiceTest({
      businessId: business.id,
      userId: session.userId,
      agentId: agent.id,
      agentName: agent.name,
      language: agent.language,
    });
    let token: string;
    try {
      token = await createVapiPublicToken({
        apiKey: secrets.apiKey,
        orgId: secrets.orgId,
        origin,
      });
    } catch (error) {
      await completeBrowserVoiceTest({
        businessId: business.id,
        sessionId: record.id,
        status: "FAILED",
        durationSeconds: 0,
        transcript: [],
        errorMessage: "Could not create a voice session.",
      }).catch(() => undefined);
      throw error;
    }

    return jsonOk({
      token,
      assistant,
      expiresInSeconds: BROWSER_TOKEN_TTL_SECONDS,
      session: { id: record.id, status: record.status },
      agent: {
        id: agent.id,
        name: agent.name,
        language: agent.language,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
