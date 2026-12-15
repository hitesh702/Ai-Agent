import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

/** Limits that still apply when no trusted client IP is available. */
export async function enforceContactLimits(email: string, ip: string | null) {
  const limits = [enforceRateLimit(RATE_LIMITS.contactByEmail, email.toLowerCase())];
  if (ip) limits.push(enforceRateLimit(RATE_LIMITS.contactByIp, ip));
  await Promise.all(limits);
}
