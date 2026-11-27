
import { createHash, randomBytes } from "node:crypto";
import { ApiError } from "@/lib/api/errors";
import { hashPassword } from "@/lib/auth/password";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/email/resend";
import { securityLog } from "@/lib/security/log";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

const RESET_TTL_MS = 30 * 60 * 1000;

const NOT_LIMITED = {
  allowed: true,
  remaining: 0,
  retryAfterSeconds: 0,
};

export const PASSWORD_RESET_SENT =
  "If an account exists for that email, a reset link is on its way. It expires in 30 minutes.";

function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function appBaseUrl(): string {
  const base = process.env.APP_URL?.trim().replace(/\/$/, "");

  if (!base) {
    throw new ApiError(
      500,
      "Password reset is not available right now."
    );
  }

  return base;
}

export async function requestPasswordReset(input: {
  email: string;
  ip: string | null;
}) {
  const email = input.email.trim().toLowerCase();

  // Validate APP_URL before creating or saving a reset token.
  const baseUrl = appBaseUrl();

  // Apply IP and email rate limits.
  const [byIp, byEmail] = await Promise.all([
    input.ip
      ? consumeRateLimit(RATE_LIMITS.forgotPasswordByIp, input.ip)
      : Promise.resolve(NOT_LIMITED),

    consumeRateLimit(RATE_LIMITS.forgotPasswordByEmail, email),
  ]);

  if (!byIp.allowed || !byEmail.allowed) {
    securityLog("warn", "rate_limit.exceeded", {
      rule: "forgot-password",
      ip: input.ip,
    });

    throw new ApiError(
      429,
      "Too many reset requests. Please wait a few minutes and try again.",
      {
        retryAfterSeconds: Math.max(
          byIp.retryAfterSeconds,
          byEmail.retryAfterSeconds
        ),
      }
    );
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      name: true,
      passwordHash: true,
    },
  });

  // Keep the same response for unknown users.
  if (!user?.passwordHash) {
    return { message: PASSWORD_RESET_SENT };
  }

  // Generate a cryptographically secure reset token.
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashResetToken(token);
  const expiresAt = new Date(Date.now() + RESET_TTL_MS);

  // Store only the hashed token in the database.
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: expiresAt,
    },
  });

  const link = `${baseUrl}/reset-password?token=${token}`;

  try {
    await sendEmail({
      to: email,
      subject: "Reset your CallAI password",

      text: `Hi ${user.name},

Reset your password with this link (it expires in 30 minutes):
${link}

If you did not ask for this, you can ignore this email.`,

      html: `<p>Hi ${escapeHtml(user.name)},</p>
<p>Reset your CallAI password with the link below. It expires in 30 minutes.</p>
<p><a href="${link}">Reset password</a></p>
<p>If you did not ask for this, you can ignore this email.</p>`,
    });
  } catch {
    // Remove the token if email delivery fails.
    await prisma.user.updateMany({
      where: {
        id: user.id,
        passwordResetTokenHash: tokenHash,
      },
      data: {
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    });

    securityLog("error", "auth.password_reset.rejected", {
      userId: user.id,
      reason: "email_failed",
    });

    // Do not reveal whether the account exists.
    return { message: PASSWORD_RESET_SENT };
  }

  securityLog("info", "auth.password_reset.requested", {
    userId: user.id,
    ip: input.ip,
  });

  return { message: PASSWORD_RESET_SENT };
}

export async function resetPasswordWithToken(input: {
  token: string;
  password: string;
  ip: string | null;
}) {
  // Apply IP rate limiting when the client IP is available.
  if (input.ip) {
    const byIp = await consumeRateLimit(
      RATE_LIMITS.resetPasswordByIp,
      input.ip
    );

    if (!byIp.allowed) {
      securityLog("warn", "rate_limit.exceeded", {
        rule: "reset-password",
        ip: input.ip,
      });

      throw new ApiError(
        429,
        "Too many reset attempts. Please wait a few minutes and try again.",
        {
          retryAfterSeconds: byIp.retryAfterSeconds,
        }
      );
    }
  }

  const tokenHash = hashResetToken(input.token);

  const user = await prisma.user.findFirst({
    where: {
      passwordResetTokenHash: tokenHash,
    },
    select: {
      id: true,
      passwordResetExpiresAt: true,
    },
  });

  const expired =
    !user?.passwordResetExpiresAt ||
    user.passwordResetExpiresAt.getTime() <= Date.now();

  if (!user || expired) {
    securityLog("warn", "auth.password_reset.rejected", {
      reason: user ? "expired" : "unknown_token",
      ip: input.ip,
    });

    throw new ApiError(
      400,
      "This reset link is invalid or has expired."
    );
  }

  const newPasswordHash = await hashPassword(input.password);

  // Atomically consume the token and update the password.
  const consumed = await prisma.user.updateMany({
    where: {
      id: user.id,
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: {
        gt: new Date(),
      },
    },
    data: {
      passwordHash: newPasswordHash,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      sessionVersion: {
        increment: 1,
      },
    },
  });

  if (consumed.count !== 1) {
    securityLog("warn", "auth.password_reset.rejected", {
      reason: "token_reused",
      ip: input.ip,
    });

    throw new ApiError(
      400,
      "This reset link is invalid or has expired."
    );
  }

  securityLog("info", "auth.password_reset.completed", {
    userId: user.id,
    ip: input.ip,
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
