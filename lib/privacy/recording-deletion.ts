import { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma, type RecordingDeletionRow } from "@/lib/db";
import { RecordingDeletionModel } from "@/lib/models/mongoose";
import { writePrivacyAudit } from "@/lib/privacy/audit";
import { describeError, securityLog } from "@/lib/security/log";
import { getTelephonyProvider } from "@/lib/telephony";

const MAX_ATTEMPTS = 8;
const LOCK_MS = 60_000;
const BACKOFF_MS = [0, 1_000, 5_000, 30_000, 120_000, 600_000];
const OPEN_STATUSES = ["REQUESTED", "ACCEPTED", "UNCERTAIN", "FAILED"] as const;

export type RecordingDeletionOutcome = {
  confirmed: boolean;
  status: RecordingDeletionRow["status"];
};

let indexesReady: Promise<void> | null = null;

export function ensureRecordingDeletionIndexes(): Promise<void> {
  indexesReady ??= RecordingDeletionModel.init().then(() => undefined);
  return indexesReady;
}

function isDuplicate(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function backoff(attempts: number) {
  return BACKOFF_MS[Math.min(Math.max(attempts, 0), BACKOFF_MS.length - 1)];
}

function uncertainError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const name = error.name.toLowerCase();
  return name.includes("timeout") || name.includes("abort") || /timeout|network|econn|socket/i.test(error.message);
}

/**
 * Single-call HTTP 2xx is acceptance, not proof the recording is gone.
 * A response that carries a bulk `ids` list is an asynchronous acknowledgement.
 * HTTP 404 and other non-success responses stay unconfirmed. A timeout is uncertain.
 */
async function deleteProviderArtifacts(
  providerCallId: string,
): Promise<"accepted" | "asynchronous" | "unconfirmed" | "uncertain" | "unsupported"> {
  const provider = getTelephonyProvider();
  if (!provider.deleteCallArtifacts) return "unsupported";
  try {
    const result = await provider.deleteCallArtifacts(providerCallId);
    if (result.asynchronous === true) return "asynchronous";
    if (result.accepted === true) return "accepted";
    return "unconfirmed";
  } catch (error) {
    securityLog("warn", "provider.error", {
      action: "deleteCallArtifacts",
      error: describeError(error),
    });
    return uncertainError(error) ? "uncertain" : "unconfirmed";
  }
}

/**
 * After a single-call delete was accepted, check the mono artifact.
 * Vapi documents HTTP 404 as "Artifact not found". That is evidence this mono
 * file is absent, and only after acceptance. A 404 before acceptance, or a
 * 401/5xx/timeout, is not confirmation. Other artifact types are not checked.
 */
async function recordingAvailability(providerCallId: string): Promise<"gone" | "present" | "uncertain"> {
  const provider = getTelephonyProvider();
  if (!provider.getRecordingDownloadUrl) return "uncertain";
  try {
    const url = await provider.getRecordingDownloadUrl(providerCallId);
    return url ? "present" : "gone";
  } catch (error) {
    securityLog("warn", "provider.error", {
      action: "getRecordingDownloadUrl",
      error: describeError(error),
    });
    return "uncertain";
  }
}

async function rememberIntent(input: {
  businessId: string;
  callId: string;
  providerCallId: string | null;
  actorUserId?: string | null;
}): Promise<RecordingDeletionRow> {
  await ensureRecordingDeletionIndexes();
  return prisma.$transaction(async (tx) => {
    const call = await tx.call.findFirst({
      where: { id: input.callId, businessId: input.businessId },
      select: { id: true, providerCallId: true },
    });
    if (!call) throw new ApiError(404, "Call not found");
    const existing = await tx.recordingDeletion.findFirst({
      where: { businessId: input.businessId, callId: call.id },
    });
    if (existing?.status === "COMPLETED") {
      await tx.call.updateMany({
        where: { id: call.id, businessId: input.businessId },
        data: { recordingUrl: null },
      });
      return existing;
    }
    const now = new Date();
    let row = existing;
    if (!row) {
      try {
        row = await tx.recordingDeletion.create({
          data: {
            businessId: input.businessId,
            callId: call.id,
            providerCallId: input.providerCallId ?? call.providerCallId,
            actorUserId: input.actorUserId ?? null,
            status: "REQUESTED",
            attempts: 0,
            nextAttemptAt: now,
            lockedUntil: null,
            lastError: null,
            requestedAt: now,
            acceptedAt: null,
            completedAt: null,
          },
        });
        await writePrivacyAudit(tx, {
          businessId: input.businessId,
          actorUserId: input.actorUserId,
          event: "DATA_DELETION_REQUESTED",
          resourceType: "recording",
          resourceId: call.id,
        });
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        row = await tx.recordingDeletion.findFirst({
          where: { businessId: input.businessId, callId: call.id },
        });
        if (!row) throw error;
      }
    }
    await tx.call.updateMany({
      where: { id: call.id, businessId: input.businessId },
      data: { recordingUrl: null },
    });
    return row;
  });
}

async function claim(row: RecordingDeletionRow, now: Date) {
  if (row.status === "COMPLETED" || row.attempts >= MAX_ATTEMPTS) return false;
  const claimed = await RecordingDeletionModel.findOneAndUpdate(
    {
      _id: row.id,
      businessId: row.businessId,
      status: { $in: [...OPEN_STATUSES] },
      attempts: { $lt: MAX_ATTEMPTS },
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
    },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
  );
  return claimed != null;
}

async function schedule(
  row: RecordingDeletionRow,
  status: "REQUESTED" | "ACCEPTED" | "UNCERTAIN",
  lastError: string,
  now: Date,
) {
  const attempts = row.attempts + 1;
  const exhausted = lastError === "provider_unsupported" || attempts >= MAX_ATTEMPTS;
  await prisma.recordingDeletion.updateMany({
    where: { id: row.id, businessId: row.businessId, status: { in: [...OPEN_STATUSES] } },
    data: {
      status: exhausted ? "FAILED" : status,
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoff(attempts)),
      lockedUntil: null,
      lastError,
    },
  });
}

async function rememberAccepted(row: RecordingDeletionRow) {
  await RecordingDeletionModel.findOneAndUpdate(
    { _id: row.id, businessId: row.businessId, status: { $in: ["REQUESTED", "UNCERTAIN", "FAILED"] } },
    { $set: { status: "ACCEPTED", lastError: null, acceptedAt: row.acceptedAt ?? new Date() } },
  );
}

async function complete(row: RecordingDeletionRow, now: Date) {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.recordingDeletion.updateMany({
      where: {
        id: row.id,
        businessId: row.businessId,
        status: { in: [...OPEN_STATUSES] },
      },
      data: {
        status: "COMPLETED",
        completedAt: now,
        lockedUntil: null,
        lastError: null,
      },
    });
    if (updated.count !== 1) return;
    await tx.call.updateMany({
      where: { id: row.callId, businessId: row.businessId },
      data: { recordingUrl: null },
    });
    await writePrivacyAudit(tx, {
      businessId: row.businessId,
      actorUserId: row.actorUserId,
      event: "DATA_DELETED",
      resourceType: "recording",
      resourceId: row.callId,
    });
  });
}

/** Process one deletion row. The provider call is outside the completion transaction. */
export async function attemptRecordingDeletion(id: string, now = new Date()): Promise<RecordingDeletionOutcome> {
  await ensureRecordingDeletionIndexes();
  const row = await prisma.recordingDeletion.findFirst({ where: { id } });
  if (!row) return { confirmed: false, status: "FAILED" };
  if (row.status === "COMPLETED") return { confirmed: true, status: "COMPLETED" };
  if (!(await claim(row, now))) {
    const current = await prisma.recordingDeletion.findFirst({ where: { id: row.id } });
    return {
      confirmed: current?.status === "COMPLETED",
      status: current?.status ?? row.status,
    };
  }
  if (!row.providerCallId) {
    try {
      await complete(row, now);
    } catch (error) {
      await schedule(row, "REQUESTED", "provider_uncertain", now);
      throw error;
    }
    return { confirmed: false, status: "COMPLETED" };
  }

  let accepted = row.status === "ACCEPTED" || row.acceptedAt != null;
  if (!accepted) {
    const outcome = await deleteProviderArtifacts(row.providerCallId);
    if (outcome !== "accepted") {
      await schedule(
        row,
        "UNCERTAIN",
        outcome === "uncertain"
          ? "provider_uncertain"
          : outcome === "unsupported"
            ? "provider_unsupported"
            : outcome === "asynchronous"
              ? "provider_asynchronous"
              : "provider_unconfirmed",
        now,
      );
      const current = await prisma.recordingDeletion.findFirst({ where: { id: row.id } });
      return { confirmed: false, status: current?.status ?? "UNCERTAIN" };
    }
    await rememberAccepted(row);
    accepted = true;
  }

  const availability = await recordingAvailability(row.providerCallId);
  if (accepted && availability === "gone") {
    try {
      await complete(row, now);
    } catch (error) {
      await schedule(row, "ACCEPTED", "provider_uncertain", now);
      throw error;
    }
    return { confirmed: true, status: "COMPLETED" };
  }
  await schedule(
    row,
    "ACCEPTED",
    availability === "present" ? "recording_still_present" : "provider_uncertain",
    now,
  );
  const current = await prisma.recordingDeletion.findFirst({ where: { id: row.id } });
  return { confirmed: false, status: current?.status ?? "ACCEPTED" };
}

export async function requestRecordingDeletion(input: {
  businessId: string;
  callId: string;
  actorUserId?: string | null;
}): Promise<RecordingDeletionOutcome & { callId: string }> {
  const call = await prisma.call.findFirst({
    where: { id: input.callId, businessId: input.businessId },
    select: { id: true, providerCallId: true },
  });
  if (!call) throw new ApiError(404, "Call not found");
  const row = await rememberIntent({
    businessId: input.businessId,
    callId: call.id,
    providerCallId: call.providerCallId,
    actorUserId: input.actorUserId,
  });
  if (row.status === "COMPLETED") {
    return { callId: call.id, confirmed: Boolean(row.providerCallId), status: "COMPLETED" };
  }
  const outcome = await attemptRecordingDeletion(row.id);
  return { callId: call.id, ...outcome };
}

/**
 * Put exhausted rows back into the normal retry path. Does not mark them complete
 * and does not call the provider. Cron-only: a signed-in customer must not be
 * able to reset the attempt counter.
 * Rows that already recorded a single-call HTTP 2xx stay ACCEPTED, so the next
 * pass only checks the recording lookup.
 */
export async function requeueExhaustedRecordingDeletions(options?: {
  businessId?: string;
  limit?: number;
}) {
  await ensureRecordingDeletionIndexes();
  const now = new Date();
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const rows = await prisma.recordingDeletion.findMany({
    where: {
      status: "FAILED",
      attempts: { gte: MAX_ATTEMPTS },
      ...(options?.businessId ? { businessId: options.businessId } : {}),
    },
    orderBy: { requestedAt: "asc" },
    take: limit,
  });
  let requeued = 0;
  for (const row of rows) {
    const updated = await prisma.recordingDeletion.updateMany({
      where: { id: row.id, businessId: row.businessId, status: "FAILED" },
      data: {
        status: row.acceptedAt ? "ACCEPTED" : "UNCERTAIN",
        attempts: 0,
        nextAttemptAt: now,
        lockedUntil: null,
        lastError: null,
      },
    });
    requeued += updated.count;
  }
  return { requeued };
}

export async function reconcileRecordingDeletions(options?: {
  businessId?: string;
  now?: Date;
  limit?: number;
}) {
  await ensureRecordingDeletionIndexes();
  const now = options?.now ?? new Date();
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const rows = await prisma.recordingDeletion.findMany({
    where: {
      status: { in: [...OPEN_STATUSES] },
      attempts: { lt: MAX_ATTEMPTS },
      nextAttemptAt: { lte: now },
      ...(options?.businessId ? { businessId: options.businessId } : {}),
    },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  const summary = { scanned: rows.length, confirmed: 0, pending: 0, failed: 0 };
  for (const row of rows) {
    try {
      const outcome = await attemptRecordingDeletion(row.id, now);
      if (outcome.confirmed) summary.confirmed += 1;
      else if (outcome.status === "FAILED") summary.failed += 1;
      else summary.pending += 1;
    } catch (error) {
      summary.failed += 1;
      securityLog("error", "provider.error", {
        action: "reconcileRecordingDeletion",
        callId: row.callId,
        error: describeError(error),
      });
    }
  }
  return summary;
}

export async function recordingDeletionBlocksRestore(businessId: string, callId: string): Promise<boolean> {
  const row = await prisma.recordingDeletion.findFirst({
    where: { businessId, callId },
    select: { id: true },
  });
  return row != null;
}

export async function blockedRecordingCallIds(businessId: string, callIds: string[]): Promise<Set<string>> {
  if (!callIds.length) return new Set();
  const rows = await prisma.recordingDeletion.findMany({
    where: { businessId, callId: { in: callIds } },
    select: { callId: true },
  });
  return new Set(rows.map((row) => row.callId));
}
