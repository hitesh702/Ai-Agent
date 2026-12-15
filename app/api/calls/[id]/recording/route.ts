import { NextResponse } from "next/server";
import {
  ApiError,
  handleApiError,
  parseId,
  requireApiBusiness,
} from "@/lib/api/http";
import { prisma } from "@/lib/db";
import { describeError, securityLog } from "@/lib/security/log";
import { recordingDeletionBlocksRestore } from "@/lib/privacy/recording-deletion";
import { getTelephonyProvider, isTelephonyConfigured } from "@/lib/telephony";

type Ctx = { params: Promise<{ id: string }> };

/** Redirects the call owner to a short-lived recording URL. Other businesses get 404. */
export async function GET(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();

    const call = await prisma.call.findFirst({
      where: { id, businessId: business.id },
      select: { id: true, provider: true, providerCallId: true, recordingUrl: true },
    });
    if (!call?.recordingUrl || !call.providerCallId || await recordingDeletionBlocksRestore(business.id, call.id)) {
      throw new ApiError(404, "Recording not found");
    }
    if (!isTelephonyConfigured()) {
      throw new ApiError(503, "Voice provider is not configured");
    }

    const provider = getTelephonyProvider();
    if (provider.name !== call.provider || !provider.getRecordingDownloadUrl) {
      throw new ApiError(404, "Recording not found");
    }

    let url: string | null;
    try {
      url = await provider.getRecordingDownloadUrl(call.providerCallId);
    } catch (error) {
      securityLog("error", "provider.error", { action: "recordingUrl", callId: call.id, error: describeError(error) });
      throw new ApiError(502, "Could not load the recording. Please try again.");
    }
    if (!url) throw new ApiError(404, "Recording not found");

    const response = NextResponse.redirect(url, 302);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
