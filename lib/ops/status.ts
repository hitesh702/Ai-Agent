import { prisma } from "@/lib/db";
import { connectMongoDB } from "@/lib/mongodb";
import { deliverAlert } from "@/lib/ops/alerts";
import { readOperationalSignals } from "@/lib/ops/signals";

const STUCK_FOLLOWUP_MS = 24 * 60 * 60 * 1000;

export type OperationalStatus = {
  application: "up";
  database: "up" | "down";
  signals: {
    smtp: number;
    razorpay_webhook: number;
    vapi: number;
    cron: number;
  };
  failedCampaigns: number;
  stuckFollowUps: number;
  pendingOptOuts: number;
  exhaustedRecordingDeletions: number;
  failedCallsLastDay: number;
};

async function countOrZero(query: Promise<number>): Promise<number> {
  try {
    return await query;
  } catch {
    return 0;
  }
}

/** Counts only. No phone numbers, emails, transcripts, or secrets. */
export async function collectOperationalStatus(now = new Date()): Promise<OperationalStatus> {
  let database: "up" | "down" = "down";
  try {
    const connection = await connectMongoDB();
    const db = connection.connection.db;
    if (!db) throw new Error("unavailable");
    await db.command({ ping: 1 });
    database = "up";
  } catch {
    database = "down";
  }
  const stuckBefore = new Date(now.getTime() - STUCK_FOLLOWUP_MS);
  const dayAgo = new Date(now.getTime() - STUCK_FOLLOWUP_MS);
  const [signals, failedCampaigns, stuckFollowUps, pendingOptOuts, exhaustedRecordingDeletions, failedCallsLastDay] =
    await Promise.all([
      readOperationalSignals(),
      countOrZero(prisma.campaign.count({ where: { status: "FAILED" } })),
      countOrZero(
        prisma.followUp.count({
          where: {
            status: { in: ["PENDING", "READY", "QUEUED"] },
            scheduledAt: { lt: stuckBefore },
          },
        }),
      ),
      countOrZero(prisma.optOutRequest.count({ where: { status: "PENDING" } })),
      countOrZero(
        prisma.recordingDeletion.count({
          where: { status: "FAILED", attempts: { gte: 8 } },
        }),
      ),
      countOrZero(prisma.call.count({ where: { status: "FAILED", createdAt: { gte: dayAgo } } })),
    ]);
  return {
    application: "up",
    database,
    signals,
    failedCampaigns,
    stuckFollowUps,
    pendingOptOuts,
    exhaustedRecordingDeletions,
    failedCallsLastDay,
  };
}

/** Count summaries only. No phone numbers, emails, transcripts, or secrets. */
export function selectOperationalAlerts(status: OperationalStatus): Array<{ name: string; summary: string }> {
  const alerts: Array<{ name: string; summary: string }> = [];
  if (status.database === "down") alerts.push({ name: "database", summary: "database down" });
  if (status.signals.smtp > 0) {
    alerts.push({ name: "smtp", summary: `smtp_failures=${status.signals.smtp}` });
  }
  if (status.signals.razorpay_webhook > 0) {
    alerts.push({ name: "razorpay_webhook", summary: `webhook_failures=${status.signals.razorpay_webhook}` });
  }
  if (status.signals.vapi > 0 || status.failedCallsLastDay > 0) {
    alerts.push({ name: "vapi", summary: `provider_signals=${status.signals.vapi} failed_calls=${status.failedCallsLastDay}` });
  }
  if (status.failedCampaigns > 0) alerts.push({ name: "campaigns", summary: `failed_campaigns=${status.failedCampaigns}` });
  if (status.stuckFollowUps > 0) alerts.push({ name: "followups", summary: `stuck_followups=${status.stuckFollowUps}` });
  if (status.pendingOptOuts > 0) alerts.push({ name: "opt_outs", summary: `pending_opt_outs=${status.pendingOptOuts}` });
  if (status.exhaustedRecordingDeletions > 0) {
    alerts.push({ name: "recording_deletions", summary: `exhausted=${status.exhaustedRecordingDeletions}` });
  }
  if (status.signals.cron > 0) alerts.push({ name: "cron", summary: `cron_failures=${status.signals.cron}` });
  return alerts;
}

/**
 * Posts degraded counts through deliverAlert.
 * That helper still requires a public https webhook, refuses redirects and private hosts,
 * and suppresses the same alert name for 15 minutes. A healthy report sends nothing.
 * This does not place calls, send product notifications, or change stored records.
 */
export async function alertOnOperationalStatus(status: OperationalStatus) {
  const results = [];
  for (const alert of selectOperationalAlerts(status)) {
    results.push({ name: alert.name, ...(await deliverAlert(alert)) });
  }
  return results;
}
