/**
 * Fixed-window rate limiting stored in the app database (RateLimit table).
 *
 * The counters live in the same database as the rest of CallAI, so the limits
 * hold across restarts and across every app process that shares the database.
 * No Redis or extra package is needed for the current single-database setup.
 */
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { connectMongoDB } from "@/lib/mongodb";
import { RateLimitModel } from "@/lib/models/mongoose";
import { describeError, securityLog } from "@/lib/security/log";

export type RateLimitRule = {
  /** Short name used in the key and in logs, e.g. "login-ip". */
  name: string;
  limit: number;
  windowMs: number;
};

const MINUTE = 60_000;

/** Limits for sensitive / expensive actions. Normal dashboard reads are not limited. */
export const RATE_LIMITS = {
  loginByIp: { name: "login-ip", limit: 20, windowMs: 15 * MINUTE },
  loginByEmail: { name: "login-email", limit: 10, windowMs: 15 * MINUTE },
  register: { name: "register-ip", limit: 5, windowMs: 60 * MINUTE },
  registerByEmail: { name: "register-email", limit: 3, windowMs: 60 * MINUTE },
  contactByIp: { name: "contact-ip", limit: 5, windowMs: 60 * MINUTE },
  contactByEmail: { name: "contact-email", limit: 3, windowMs: 60 * MINUTE },

  forgotPasswordByIp: {
  name: "forgot-password-ip",
  limit: 5,
  windowMs: 15 * MINUTE,
},
  forgotPasswordByEmail: {
    name: "forgot-password-email",
    limit: 3,
    windowMs: 15 * MINUTE,
  },
  resetPasswordByIp: { name: "reset-password-ip", limit: 10, windowMs: 15 * MINUTE },
  resetPasswordByToken: { name: "reset-password-token", limit: 5, windowMs: 15 * MINUTE },
  verifyEmailByToken: { name: "verify-email-token", limit: 5, windowMs: 15 * MINUTE },
  startCall: { name: "call-start", limit: 30, windowMs: 10 * MINUTE },
  voiceTestByBusiness: { name: "voice-test-business", limit: 10, windowMs: 10 * MINUTE },
  voiceTestByIp: { name: "voice-test-ip", limit: 15, windowMs: 10 * MINUTE },
  voiceTestComplete: { name: "voice-test-complete", limit: 30, windowMs: 10 * MINUTE },
  startCampaign: { name: "campaign-start", limit: 10, windowMs: 10 * MINUTE },
  // Preview + confirm are two requests per import.
  leadImport: { name: "lead-import", limit: 30, windowMs: 60 * MINUTE },
  processQueue: { name: "queue-process", limit: 30, windowMs: 10 * MINUTE },
  webhookFailures: { name: "webhook-fail-ip", limit: 30, windowMs: 10 * MINUTE },
  emailDiagnostic: { name: "email-diagnostic", limit: 3, windowMs: 60 * MINUTE },
  dbDiagnostic: { name: "db-diagnostic", limit: 10, windowMs: 10 * MINUTE },
} satisfies Record<string, RateLimitRule>;

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

function bucketKey(rule: RateLimitRule, subject: string) {
  return `${rule.name}:${subject.toLowerCase().slice(0, 200)}`;
}

/** Database outage must not turn a limit into an allow. */
function rateLimitUnavailable() {
  return new ApiError(503, "Security check temporarily unavailable. Please try again later.");
}

function isDuplicateKey(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * One atomic update per key. A read-then-upsert let concurrent requests
 * each reset the counter to 1 and slip past the limit.
 */
async function increment(key: string, windowMs: number, now: Date) {
  await connectMongoDB();
  const resetAt = new Date(now.getTime() + windowMs);
  const update = () =>
    RateLimitModel.findOneAndUpdate(
      { _id: key },
      [
        {
          $set: {
            count: {
              $cond: [{ $gt: ["$resetAt", now] }, { $add: [{ $ifNull: ["$count", 0] }, 1] }, 1],
            },
            resetAt: {
              $cond: [{ $gt: ["$resetAt", now] }, "$resetAt", resetAt],
            },
          },
        },
      ],
      { upsert: true, returnDocument: "after", updatePipeline: true },
    ).lean();

  try {
    const doc = await update();
    if (!doc) throw new Error("Rate limit update returned no document");
    return { count: Number(doc.count ?? 0), resetAt: new Date(doc.resetAt) };
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const doc = await update();
    if (!doc) throw new Error("Rate limit update returned no document");
    return { count: Number(doc.count ?? 0), resetAt: new Date(doc.resetAt) };
  }
}

/**
 * Counts one request for `subject` (IP, email, business ID…).
 * If the rate-limit store is unavailable the call throws 503. There is no
 * in-memory allow list: a database failure must not bypass login or other limits
 * on a multi-instance deployment.
 */
export async function consumeRateLimit(
  rule: RateLimitRule,
  subject: string,
  now = new Date(),
): Promise<RateLimitResult> {
  const key = bucketKey(rule, subject);
  let row;
  try {
    row = await increment(key, rule.windowMs, now);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    securityLog("error", "rate_limit.error", {
      rule: rule.name,
      error: describeError(error),
    });
    throw rateLimitUnavailable();
  }

  // Expired-row cleanup must not fail the request that was already counted.
  if (Math.random() < 0.01) {
    try {
      await prisma.rateLimit.deleteMany({ where: { resetAt: { lt: now } } });
    } catch (error) {
      securityLog("error", "rate_limit.error", {
        rule: rule.name,
        error: describeError(error),
      });
    }
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((row.resetAt.getTime() - now.getTime()) / 1000));
  return {
    allowed: row.count <= rule.limit,
    remaining: Math.max(0, rule.limit - row.count),
    retryAfterSeconds,
  };
}

/** Plain read used by the limit check. Tests replace this when the store must fail. */
export const rateLimitReads = {
  async findByKey(key: string): Promise<{ count: number; resetAt: Date } | null> {
    const row = await prisma.rateLimit.findUnique({ where: { key } });
    if (!row) return null;
    return { count: row.count, resetAt: row.resetAt };
  },
};

/** True when `subject` has already used up the rule's limit (does not count a request). */
export async function isRateLimited(rule: RateLimitRule, subject: string, now = new Date()) {
  try {
    const row = await rateLimitReads.findByKey(bucketKey(rule, subject));
    return Boolean(row && row.resetAt > now && row.count >= rule.limit);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    securityLog("error", "rate_limit.error", { rule: rule.name, error: describeError(error) });
    throw rateLimitUnavailable();
  }
}

/** Throws a 429 ApiError when the limit is exceeded. */
export async function enforceRateLimit(rule: RateLimitRule, subject: string) {
  const result = await consumeRateLimit(rule, subject);
  if (!result.allowed) {
    securityLog("warn", "rate_limit.exceeded", { rule: rule.name });
    throw new ApiError(429, "Too many requests. Please wait and try again.", {
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
  return result;
}
