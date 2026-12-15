import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError } from "@/lib/api/errors";
import { prisma, type DatabaseClient } from "@/lib/db";
import { connectMongoDB } from "@/lib/mongodb";
import { PhoneSuppressionModel } from "@/lib/models/mongoose";
import { normalizeImportPhone } from "@/lib/leads/csv-import";
import { toE164Phone } from "@/lib/telephony";

/**
 * Business-scoped phone suppression.
 *
 * The stored value is HMAC-SHA256 over a domain-separated message:
 *   smartcall.phone-suppression | key version | businessId | canonical phone
 * keyed with that version's secret. The phone number is not stored.
 *
 * Lookup recomputes the HMAC for the current key and every retained previous
 * key. Rotating the current secret does not delete old rows. An old identity
 * stays enforceable only while its secret remains configured. Discarding that
 * secret makes those rows unmatchable, because the phone cannot be recovered
 * from the HMAC.
 */

const DOMAIN = "smartcall.phone-suppression";
const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /^replace-with/i;

export type SuppressionKey = { version: number; secret: string };

export type ClassifiedPhone =
  | { kind: "indian" | "international"; canonical: string }
  | { kind: "invalid" };

let indexesReady: Promise<void> | null = null;

export function ensurePhoneSuppressionIndexes(): Promise<void> {
  indexesReady ??= connectMongoDB().then(() => PhoneSuppressionModel.createIndexes()).then(() => undefined);
  return indexesReady;
}

export function classifyPhone(raw: string | null | undefined): ClassifiedPhone {
  const indian = raw ? normalizeImportPhone(raw) : null;
  if (indian) return { kind: "indian", canonical: indian };
  if (!raw?.trim()) return { kind: "invalid" };
  const e164 = toE164Phone(raw);
  if (e164.startsWith("+91")) return { kind: "invalid" };
  if (/^\+[1-9]\d{7,14}$/.test(e164)) return { kind: "international", canonical: e164 };
  return { kind: "invalid" };
}

export function phoneHmac(businessId: string, canonical: string, key: SuppressionKey): string {
  const message = `${DOMAIN}\0${key.version}\0${businessId}\0${canonical}`;
  return createHmac("sha256", key.secret).update(message, "utf8").digest("hex");
}

function rejectPlaceholder(secret: string, label: string) {
  if (secret.length < MIN_SECRET_LENGTH || PLACEHOLDER.test(secret)) {
    throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
      code: "suppression_unavailable",
    });
  }
  const auth = process.env.AUTH_SECRET?.trim() ?? "";
  if (auth && secret === auth) {
    throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
      code: "suppression_unavailable",
      label,
    });
  }
}

function parseVersion(value: string | undefined, fallback: number) {
  if (!value?.trim()) return fallback;
  if (!/^[1-9]\d{0,3}$/.test(value.trim())) {
    throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
      code: "suppression_unavailable",
    });
  }
  return Number(value.trim());
}

/** Current key plus every retained previous key. Never falls back to AUTH_SECRET. */
export function loadSuppressionKeys(): { current: SuppressionKey; all: SuppressionKey[] } {
  const secret = process.env.SUPPRESSION_HMAC_SECRET?.trim() ?? "";
  rejectPlaceholder(secret, "current");
  const version = parseVersion(process.env.SUPPRESSION_HMAC_VERSION, 1);
  const current = { version, secret };
  const previous: SuppressionKey[] = [];
  const raw = process.env.SUPPRESSION_HMAC_PREVIOUS?.trim() ?? "";
  if (raw) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const splitAt = trimmed.indexOf(":");
      if (splitAt < 1) {
        throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
          code: "suppression_unavailable",
        });
      }
      const keyVersion = parseVersion(trimmed.slice(0, splitAt), Number.NaN);
      const keySecret = trimmed.slice(splitAt + 1).trim();
      rejectPlaceholder(keySecret, "previous");
      if (previous.some((key) => key.version === keyVersion) || keyVersion === version) {
        throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
          code: "suppression_unavailable",
        });
      }
      previous.push({ version: keyVersion, secret: keySecret });
    }
  }
  return { current, all: [current, ...previous] };
}

async function matchingRow(
  db: DatabaseClient,
  businessId: string,
  canonical: string,
  keys: SuppressionKey[],
) {
  for (const key of keys) {
    const row = await db.phoneSuppression.findFirst({
      where: { businessId, keyVersion: key.version, phoneHmac: phoneHmac(businessId, canonical, key) },
      select: { id: true, keyVersion: true },
    });
    if (row) return row;
  }
  return null;
}

export async function phoneIdentityIsSuppressed(businessId: string, rawPhone: string, db: DatabaseClient = prisma) {
  await ensurePhoneSuppressionIndexes();
  const classified = classifyPhone(rawPhone);
  if (classified.kind === "invalid") return false;
  try {
    const keys = loadSuppressionKeys();
    return (await matchingRow(db, businessId, classified.canonical, keys.all)) != null;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Outbound calls are paused because suppression status could not be verified.", {
      code: "suppression_unavailable",
    });
  }
}

export async function assertPhoneChangeAllowed(businessId: string, currentPhone: string, nextPhone: string) {
  const current = classifyPhone(currentPhone);
  const next = classifyPhone(nextPhone);
  if (current.kind !== "invalid" && next.kind !== "invalid" && current.canonical === next.canonical) return;
  if (next.kind !== "invalid" && (await phoneIdentityIsSuppressed(businessId, next.canonical))) {
    throw new ApiError(403, "This phone number is opted out of calls.", { code: "do_not_call" });
  }
}

/**
 * Writes the current-key identity for this business and phone.
 * A duplicate means the same identity is already suppressed.
 */
/**
 * Writes the current phone identity before a destructive lead operation.
 * An invalid phone has nothing to preserve. Any other failure, including a
 * missing suppression secret, is thrown so the caller can keep the lead.
 */
export async function preservePhoneSuppression(
  db: DatabaseClient,
  input: { businessId: string; leadId: string; phone: string },
): Promise<"preserved" | "unclassifiable"> {
  const classified = classifyPhone(input.phone);
  if (classified.kind === "invalid") return "unclassifiable";
  await rememberPhoneIdentity(db, input);
  return "preserved";
}

export async function rememberPhoneIdentity(
  db: DatabaseClient,
  input: { businessId: string; leadId: string; phone: string },
) {
  await ensurePhoneSuppressionIndexes();
  const classified = classifyPhone(input.phone);
  if (classified.kind === "invalid") {
    throw new ApiError(400, "This phone number cannot be opted out because it is not a valid number.");
  }
  const { current } = loadSuppressionKeys();
  const phoneHmacValue = phoneHmac(input.businessId, classified.canonical, current);
  const existing = await db.phoneSuppression.findFirst({
    where: { businessId: input.businessId, keyVersion: current.version, phoneHmac: phoneHmacValue },
    select: { id: true },
  });
  if (existing) return existing;
  return db.phoneSuppression.create({
    data: {
      businessId: input.businessId,
      leadId: input.leadId,
      keyVersion: current.version,
      phoneHmac: phoneHmacValue,
      createdAt: new Date(),
    },
  });
}

export async function suppressedCanonicalPhones(businessId: string, phones: string[]) {
  await ensurePhoneSuppressionIndexes();
  const keys = loadSuppressionKeys();
  const blocked = new Set<string>();
  const classified = phones
    .map((phone) => classifyPhone(phone))
    .filter((phone): phone is { kind: "indian" | "international"; canonical: string } => phone.kind !== "invalid");
  for (const key of keys.all) {
    const pairs = classified.map((phone) => ({
      canonical: phone.canonical,
      phoneHmac: phoneHmac(businessId, phone.canonical, key),
    }));
    if (!pairs.length) continue;
    const rows = await prisma.phoneSuppression.findMany({
      where: {
        businessId,
        keyVersion: key.version,
        phoneHmac: { in: pairs.map((pair) => pair.phoneHmac) },
      },
      select: { phoneHmac: true },
    });
    const found = new Set(rows.map((row) => row.phoneHmac));
    for (const pair of pairs) {
      if (found.has(pair.phoneHmac)) blocked.add(pair.canonical);
    }
  }
  return blocked;
}

/** Test helper. Confirms two HMACs without logging them. */
export function hmacsMatch(left: string, right: string) {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
