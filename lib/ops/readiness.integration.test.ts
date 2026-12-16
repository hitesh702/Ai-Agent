import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { prisma } from "@/lib/db";
import { backfillPhoneSuppressionBatch } from "@/lib/privacy/phone-suppression-production-backfill";
import { POST as retentionRoute } from "@/app/api/privacy/retention/run/route";
import { runIndexPreflight } from "@/lib/ops/index-preflight";
import { grantWhatsAppConsent, sendWhatsAppTemplate } from "@/lib/whatsapp/send";
import { POST as whatsappWebhook } from "@/app/api/webhooks/whatsapp/route";
import { createHmac } from "node:crypto";

const suffix = `ready-${Date.now()}`;

async function tenant(label: string) {
  const user = await prisma.user.create({
    data: { name: label, email: `${label}-${suffix}@example.com`, passwordHash: "hash" },
  });
  const business = await prisma.business.create({ data: { ownerId: user.id, name: `${label} ${suffix}` } });
  const lead = await prisma.lead.create({
    data: { businessId: business.id, name: label, phone: "9876543210", doNotCall: true },
  });
  return { user, business, lead };
}

describe("production readiness workflows", { concurrency: false }, () => {
  after(async () => {
    await prisma.lead.deleteMany({ where: { business: { name: { contains: suffix } } } });
    await prisma.business.deleteMany({ where: { name: { contains: suffix } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
  });

  it("backfills one opted-out lead without returning the phone number", async () => {
    const { business, lead } = await tenant("backfill");
    const preview = await backfillPhoneSuppressionBatch({ businessId: business.id, dryRun: true, limit: 10 });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.eligible, 1);
    assert.equal(preview.written, 0);
    assert.equal(JSON.stringify(preview).includes("9876543210"), false);
    const applied = await backfillPhoneSuppressionBatch({ businessId: business.id, dryRun: false, limit: 10 });
    assert.equal(applied.written, 1);
    const again = await backfillPhoneSuppressionBatch({
      businessId: business.id,
      dryRun: false,
      limit: 10,
      afterId: null,
    });
    assert.equal(again.alreadyPresent, 1);
    const other = await prisma.business.create({
      data: { ownerId: (await prisma.user.findFirstOrThrow({ where: { email: { contains: suffix } } })).id, name: `other ${suffix}` },
    });
    await prisma.lead.create({
      data: { businessId: other.id, name: "other", phone: "9876543210", doNotCall: true },
    });
    const isolated = await backfillPhoneSuppressionBatch({ businessId: business.id, dryRun: true, limit: 10 });
    assert.equal(isolated.scanned, 1);
    assert.equal(lead.businessId, business.id);
  });

  it("refuses retention until the operator enables it", async () => {
    const previous = process.env.RETENTION_JOB_ENABLED;
    const previousCron = process.env.CRON_SECRET;
    delete process.env.RETENTION_JOB_ENABLED;
    process.env.CRON_SECRET = "retention-cron-secret";
    try {
      const denied = await retentionRoute(new Request("http://localhost/api/privacy/retention/run", { method: "POST" }));
      assert.equal(denied.status, 401);
      const response = await retentionRoute(
        new Request("http://localhost/api/privacy/retention/run", {
          method: "POST",
          headers: { "x-cron-secret": "retention-cron-secret" },
        }),
      );
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.data.skipped, true);
      assert.equal(body.data.reason, "disabled");
    } finally {
      if (previous === undefined) delete process.env.RETENTION_JOB_ENABLED;
      else process.env.RETENTION_JOB_ENABLED = previous;
      if (previousCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousCron;
    }
  });

  it("reports required indexes and does not repair rows", async () => {
    const report = await runIndexPreflight();
    assert.equal(report.repairs, "none");
    for (const label of ["phone suppression", "recording deletion", "opt-out request", "billing usage"]) {
      assert.equal(report.checks.find((check) => check.label === label)?.ready, true, label);
    }
  });

  it("sends an official template only with consent and ignores a second delivery", async () => {
    const previous = {
      WHATSAPP_ENABLED: process.env.WHATSAPP_ENABLED,
      WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
      WHATSAPP_BUSINESS_ACCOUNT_ID: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
      WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
      WHATSAPP_TEMPLATE_FOLLOWUP: process.env.WHATSAPP_TEMPLATE_FOLLOWUP,
      WHATSAPP_TEMPLATE_APPOINTMENT: process.env.WHATSAPP_TEMPLATE_APPOINTMENT,
    };
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
    process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = "456";
    process.env.WHATSAPP_APP_SECRET = "app-secret";
    process.env.WHATSAPP_TEMPLATE_FOLLOWUP = "followup_template";
    process.env.WHATSAPP_TEMPLATE_APPOINTMENT = "appointment_template";
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const { business, lead } = await tenant("whatsapp");
      await prisma.lead.update({ where: { id: lead.id }, data: { doNotCall: false } });
      const blocked = await sendWhatsAppTemplate({
        businessId: business.id,
        leadId: lead.id,
        template: "appointment",
        idempotencyKey: `appt-${lead.id}`,
        to: "9876543210",
        fetchImpl,
      });
      assert.equal(blocked.reason, "no_consent");
      assert.equal(calls.length, 0);
      await grantWhatsAppConsent(business.id, lead.id);
      const sent = await sendWhatsAppTemplate({
        businessId: business.id,
        leadId: lead.id,
        template: "appointment",
        idempotencyKey: `appt-${lead.id}`,
        to: "9876543210",
        fetchImpl,
      });
      assert.equal(sent.reason, "sent");
      assert.match(calls[0] ?? "", /^https:\/\/graph\.facebook\.com\//);
      const duplicate = await sendWhatsAppTemplate({
        businessId: business.id,
        leadId: lead.id,
        template: "appointment",
        idempotencyKey: `appt-${lead.id}`,
        to: "9876543210",
        fetchImpl,
      });
      assert.equal(duplicate.reason, "duplicate");
      assert.equal(calls.length, 1);
      const raw = JSON.stringify({
        entry: [{
          changes: [{
            value: {
              metadata: { phone_number_id: "123" },
              statuses: [{ id: "wamid.1", status: "delivered" }],
            },
          }],
        }],
      });
      const signature = `sha256=${createHmac("sha256", "app-secret").update(raw).digest("hex")}`;
      const response = await whatsappWebhook(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: raw,
          headers: { "x-hub-signature-256": signature },
        }),
      );
      assert.equal(response.status, 200);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
