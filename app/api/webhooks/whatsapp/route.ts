import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { readWhatsAppConfig } from "@/lib/whatsapp/config";
import { verifyWhatsAppSignature } from "@/lib/whatsapp/signature";
import { ensureWhatsAppIndexes, WhatsAppMessageModel } from "@/lib/whatsapp/store";

export async function GET(request: Request) {
  const config = readWhatsAppConfig();
  if (!config.enabled && process.env.WHATSAPP_ENABLED !== "true") {
    return NextResponse.json({ ok: false }, { status: 404 });
  }
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() ?? "";
  if (mode === "subscribe" && sameSecret(token, expected) && challenge && /^[A-Za-z0-9._-]{1,200}$/.test(challenge)) {
    return new NextResponse(challenge, { status: 200 });
  }
  return NextResponse.json({ ok: false }, { status: 403 });
}

export async function POST(request: Request) {
  const config = readWhatsAppConfig();
  if (!config.enabled) return NextResponse.json({ ok: false }, { status: 404 });
  const rawBody = await request.text();
  if (!verifyWhatsAppSignature(rawBody, request.headers.get("x-hub-signature-256"), config.appSecret)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const statuses = extractStatuses(parsed, config.phoneNumberId);
  await ensureWhatsAppIndexes();
  for (const status of statuses) {
    const existing = await WhatsAppMessageModel.findOne({ providerMessageId: status.id }).lean();
    if (!existing) continue;
    await WhatsAppMessageModel.updateOne(
      { _id: existing._id, businessId: existing.businessId, providerMessageId: status.id },
      { $set: { status: status.state, updatedAt: new Date() } },
    );
  }
  return NextResponse.json({ ok: true });
}

function sameSecret(left: string | null, right: string): boolean {
  if (!left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractStatuses(parsed: unknown, phoneNumberId: string): Array<{ id: string; state: string }> {
  const root = parsed as {
    entry?: Array<{
      changes?: Array<{
        value?: { metadata?: { phone_number_id?: string }; statuses?: Array<{ id?: string; status?: string }> };
      }>;
    }>;
  };
  const rows = root.entry?.flatMap((entry) => entry.changes ?? []) ?? [];
  const statuses = rows
    .filter((change) => change.value?.metadata?.phone_number_id === phoneNumberId)
    .flatMap((change) => change.value?.statuses ?? []);
  return statuses
    .map((status) => ({
      id: typeof status.id === "string" ? status.id : "",
      state: typeof status.status === "string" ? status.status.slice(0, 32).toUpperCase() : "",
    }))
    .filter((status) => status.id && status.state);
}
