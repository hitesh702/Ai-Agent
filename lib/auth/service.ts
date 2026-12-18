/**
 * Login / register / logout logic shared by the JSON API routes
 * (app/api/auth/*) and the form server actions (lib/auth/actions.ts),
 * so rate limiting, password checks and security logging live in one place.
 */
import { ApiError } from "@/lib/api/errors";
import { getDummyPasswordHash, hashPassword, verifyPassword } from "@/lib/auth/password";
import { clearSessionCookie, getSession, setSessionCookie } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { connectMongoDB } from "@/lib/mongodb";
import { UserModel } from "@/lib/models/mongoose";
import { sendNewAccountEmails } from "@/lib/auth/email-verification";
import { decideLegalAcceptance, legalAcceptanceColumns } from "@/lib/legal/acceptance";
import type { LegalPublicationState } from "@/lib/legal/publication";
import { securityLog } from "@/lib/security/log";
import { consumeRateLimit, enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

const INVALID_LOGIN = "Invalid email or password";

function duplicateUser(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; code?: string; meta?: { modelName?: string } };
  return (
    candidate.name === "PrismaClientKnownRequestError" &&
    candidate.code === "P2002" &&
    candidate.meta?.modelName === "user"
  );
}

const NOT_LIMITED = { allowed: true, remaining: 0, retryAfterSeconds: 0 };

export async function loginWithPassword(input: { email: string; password: string; ip: string | null }) {
  const email = input.email.trim().toLowerCase();

  const [byIp, byEmail] = await Promise.all([
    input.ip ? consumeRateLimit(RATE_LIMITS.loginByIp, input.ip) : NOT_LIMITED,
    consumeRateLimit(RATE_LIMITS.loginByEmail, email),
  ]);
  if (!byIp.allowed || !byEmail.allowed) {
    securityLog("warn", "rate_limit.exceeded", { rule: "login", ip: input.ip });
    throw new ApiError(429, "Too many login attempts. Please wait a few minutes and try again.", {
      retryAfterSeconds: Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds),
    });
  }

  const user = await prisma.user.findUnique({
    where: { email },
    include: { businesses: { orderBy: { createdAt: "asc" }, take: 1 } },
  });

  const valid = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyPasswordHash()));
  if (!user?.passwordHash || !valid) {
    securityLog("warn", "auth.login.failure", {
      reason: user ? "wrong_password" : "unknown_account",
      ip: input.ip,
    });
    throw new ApiError(401, INVALID_LOGIN);
  }

  const business = user.businesses[0];
  if (!business) {
    securityLog("warn", "auth.login.failure", { reason: "no_business", userId: user.id });
    throw new ApiError(403, "Account is missing a business profile. Contact support.");
  }

  await setSessionCookie({
    userId: user.id,
    businessId: business.id,
    sessionVersion: user.sessionVersion,
  });
  securityLog("info", "auth.login.success", { userId: user.id, businessId: business.id, ip: input.ip });

  return {
    user: { id: user.id, name: user.name, email: user.email },
    business,
  };
}

/** Per-email registration limit. An IP limit is added only for a trusted client IP. */
export async function enforceRegistrationLimits(email: string, ip: string | null) {
  const limits = [enforceRateLimit(RATE_LIMITS.registerByEmail, email)];
  if (ip) limits.push(enforceRateLimit(RATE_LIMITS.register, ip));
  await Promise.all(limits);
}

export async function registerAccount(input: {
  name: string;
  email: string;
  password: string;
  businessName: string;
  ip: string | null;
  acceptTerms?: boolean;
  acceptPrivacy?: boolean;
  marketingConsent?: boolean;
  /** Tests only. Request bodies cannot select a publication state. */
  publication?: LegalPublicationState;
}) {
  const email = input.email.trim().toLowerCase();
  const acceptance = decideLegalAcceptance(input, input.publication);
  // Index creation waits for an open connection. Opening it first keeps a cold
  // process from buffering the first registration until the client gives up.
  await connectMongoDB();
  await UserModel.init();
  await enforceRegistrationLimits(email, input.ip);

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    throw new ApiError(409, "An account with this email already exists");
  }

  const passwordHash = await hashPassword(input.password);
  const acceptedAt = new Date();
  let user;
  let business;
  try {
    ({ user, business } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: input.name,
          email,
          passwordHash,
          ...legalAcceptanceColumns(acceptance, acceptedAt),
        },
      });
      const business = await tx.business.create({
        data: { ownerId: user.id, name: input.businessName },
      });
      return { user, business };
    }));
  } catch (error) {
    // The existence check above can lose a race. The unique index still admits
    // one account; the loser must get the same duplicate-email error.
    if (duplicateUser(error)) {
      throw new ApiError(409, "An account with this email already exists");
    }
    throw error;
  }

  await setSessionCookie({ userId: user.id, businessId: business.id, sessionVersion: user.sessionVersion });
  try {
    await sendNewAccountEmails({ userId: user.id, email: user.email, name: user.name });
  } catch (error) {
    securityLog("warn", "email.failed", {
      kind: "register",
      error: error instanceof Error ? error.name : "error",
    });
  }
  securityLog("info", "auth.register", { userId: user.id, businessId: business.id, ip: input.ip });

  return {
    user: { id: user.id, name: user.name, email: user.email },
    business: { id: business.id, name: business.name },
  };
}

/**
 * Logs out on every device: bumping sessionVersion makes all existing
 * session cookies for this user invalid on the server, then clears this one.
 */
export async function logoutCurrentUser() {
  const session = await getSession();
  if (session) {
    await prisma.user.updateMany({
      where: { id: session.userId },
      data: { sessionVersion: { increment: 1 } },
    });
    securityLog("info", "auth.logout", { userId: session.userId });
  }
  await clearSessionCookie();
}
