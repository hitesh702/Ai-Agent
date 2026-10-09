/**
 * Fixed-window rate limiting stored in the app database (RateLimit table).
 *
 * The counters live in the same database as the rest of CallAI, so the limits
 * hold across restarts and across every app process that shares the database.
 * No Redis or extra package is needed for the current single-database setup.
 */
import { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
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
  startCall: { name: "call-start", limit: 30, windowMs: 10 * MINUTE },
  startCampaign: { name: "campaign-start", limit: 10, windowMs: 10 * MINUTE },
  // Preview + confirm are two requests per import.
  leadImport: { name: "lead-import", limit: 30, windowMs: 60 * MINUTE },
  processQueue: { name: "queue-process", limit: 30, windowMs: 10 * MINUTE },
  webhookFailures: { name: "webhook-fail-ip", limit: 30, windowMs: 10 * MINUTE },
} satisfies Record<string, RateLimitRule>;

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

function bucketKey(rule: RateLimitRule, subject: string) {
  return `${rule.name}:${subject.toLowerCase().slice(0, 200)}`;
}

async function increment(key: string, windowMs: number, now: Date) {
  const active = await prisma.rateLimit.updateMany({
    where: { key, resetAt: { gt: now } },
    data: { count: { increment: 1 } },
  });
  if (active.count > 0) {
    return prisma.rateLimit.findUniqueOrThrow({ where: { key } });
  }
  const resetAt = new Date(now.getTime() + windowMs);
  return prisma.rateLimit.upsert({
    where: { key },
    create: { key, count: 1, resetAt },
    update: { count: 1, resetAt },
  });
}

/**
 * Counts one request for `subject` (IP, email, business ID…).
 * If the database is unavailable the request is allowed and the error logged,
 * so a storage problem never locks every user out.
 */
export async function consumeRateLimit(
  rule: RateLimitRule,
  subject: string,
  now = new Date(),
): Promise<RateLimitResult> {
  const key = bucketKey(rule, subject);
  try {
    let row;
    try {
      row = await increment(key, rule.windowMs, now);
    } catch (error) {
      // Two first requests in the same instant can both try to create the row.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        row = await increment(key, rule.windowMs, now);
      } else {
        throw error;
      }
    }

    if (Math.random() < 0.01) {
      await prisma.rateLimit.deleteMany({ where: { resetAt: { lt: now } } });
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((row.resetAt.getTime() - now.getTime()) / 1000));
    return {
      allowed: row.count <= rule.limit,
      remaining: Math.max(0, rule.limit - row.count),
      retryAfterSeconds,
    };
  } catch (error) {
    securityLog("error", "rate_limit.error", { rule: rule.name, error: describeError(error) });
    return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };
  }
}

/** True when `subject` has already used up the rule's limit (does not count a request). */
export async function isRateLimited(rule: RateLimitRule, subject: string, now = new Date()) {
  try {
    const row = await prisma.rateLimit.findUnique({ where: { key: bucketKey(rule, subject) } });
    return Boolean(row && row.resetAt > now && row.count >= rule.limit);
  } catch (error) {
    securityLog("error", "rate_limit.error", { rule: rule.name, error: describeError(error) });
    return false;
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
