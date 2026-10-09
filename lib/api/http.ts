import { timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { ZodError, type ZodSchema } from "zod";
import { getSession, type SessionPayload } from "@/lib/auth/session";
import { getCurrentTenant } from "@/lib/auth/tenant";
import { describeError, securityLog } from "@/lib/security/log";
import { idSchema } from "./schemas";
import { ApiError } from "./errors";

export { ApiError };

/** Largest JSON body accepted by parseJsonBody (CSV uploads have their own 1 MB limit). */
export const MAX_JSON_BODY_BYTES = 100_000;

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json({ ok: true, data }, { status });
}

export function jsonError(
  status: number,
  message: string,
  details?: unknown,
) {
  const response = NextResponse.json(
    { ok: false, error: message, ...(details ? { details } : {}) },
    { status },
  );
  const retryAfter = (details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  if (status === 429 && typeof retryAfter === "number") {
    response.headers.set("Retry-After", String(retryAfter));
  }
  return response;
}

export async function parseJsonBody<T>(
  request: Request,
  schema: ZodSchema<T>,
): Promise<T> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_JSON_BODY_BYTES) {
    throw new ApiError(413, "Request body is too large");
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, "Invalid JSON body");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES) {
    throw new ApiError(413, "Request body is too large");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "Invalid JSON body");
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "Validation failed", parsed.error.flatten());
  }
  return parsed.data;
}

/** Validates a route `[id]` param; malformed IDs get 400 before any database query. */
export function parseId(value: string): string {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, "Invalid id");
  return parsed.data;
}

/** Unexpected errors are logged on the server only; the response never contains internal details. */
export function handleApiError(error: unknown) {
  if (error instanceof ApiError) {
    return jsonError(error.status, error.message, error.details);
  }
  if (error instanceof ZodError) {
    return jsonError(400, "Validation failed", error.flatten());
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
    return jsonError(404, "Not found");
  }
  securityLog("error", "server.error", { error: describeError(error) });
  return jsonError(500, "Something went wrong. Please try again.");
}

export async function requireApiSession(): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) {
    throw new ApiError(401, "Unauthorized");
  }
  return session;
}

/** Business of the signed-in user (see lib/auth/tenant.ts). Never read a businessId from the request. */
export async function requireApiBusiness() {
  const { session, business } = await getCurrentTenant();
  return { session, business };
}

/** True when the request carries the configured `x-cron-secret` (compared in constant time). */
export function hasValidCronSecret(request: Request): boolean {
  const expected = process.env.CRON_SECRET?.trim();
  const provided = request.headers.get("x-cron-secret");
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  const valid = a.length === b.length && timingSafeEqual(a, b);
  if (!valid) securityLog("warn", "cron.rejected", { path: new URL(request.url).pathname });
  return valid;
}
