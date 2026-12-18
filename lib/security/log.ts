/**
 * Structured server-side security log (one JSON line per event).
 *
 * Only IDs and short reasons belong here. Fields whose name looks sensitive
 * (passwords, tokens, secrets, phone numbers, transcripts, recordings…) are
 * replaced with "[redacted]" so a careless call cannot leak them.
 */
export type SecurityLogLevel = "info" | "warn" | "error";

export type SecurityEvent =
  | "auth.login.success"
  | "auth.login.failure"
  | "auth.logout"
  | "auth.register"
  | "auth.password_reset.requested"
  | "auth.password_reset.completed"
  | "auth.password_reset.rejected"
  | "auth.forbidden"
  | "csrf.rejected"
  | "rate_limit.exceeded"
  | "rate_limit.error"
  | "webhook.received"
  | "webhook.completed"
  | "webhook.rejected"
  | "cron.rejected"
  | "ops.rejected"
  | "recording.blocked"
  | "provider.error"
  | "server.error"
  | "privacy.audit"
  | "privacy.opt_out"
  | "email.failed"
  | "billing.payment_failed"
  | "billing.plan_check"
  | "billing.cancel_accepted"
  | "billing.renewal_blocked"
  | "billing.refund_requested"
  | "billing.refund_rejected"
  | "billing.refund_reviewed";

const SENSITIVE_KEY =
  /pass(word)?|token|secret|authorization|cookie|api[-_]?key|phone|transcript|recording|email|summary|body|payload/i;

export function redact(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : value;
  }
  return out;
}

/**
 * Short error description for log fields. Prisma messages can echo the query
 * data (phone numbers, transcripts…), so for Prisma errors only name + code are kept.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name.startsWith("PrismaClient")) {
      const code = (error as { code?: unknown }).code;
      return typeof code === "string" ? `${error.name} ${code}` : error.name;
    }
    const frame = error.stack?.split("\n").slice(1, 4).map((line) => line.trim()).join(" | ");
    const message = error.message
      .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://[redacted]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
    return `${error.name}: ${message}${frame ? ` @ ${frame}` : ""}`.slice(0, 800);
  }
  return String(error).slice(0, 300);
}

export function securityLog(
  level: SecurityLogLevel,
  event: SecurityEvent,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    event,
    ...redact(fields),
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
