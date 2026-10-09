import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

export const SESSION_COOKIE = "callai_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

/**
 * Contents of the signed session cookie. Only IDs are stored (no email/name),
 * and `sessionVersion` must match User.sessionVersion (bumped on logout).
 */
export type SessionPayload = {
  userId: string;
  businessId: string;
  sessionVersion: number;
};

export type SessionInput = {
  userId: string;
  businessId: string;
  sessionVersion?: number;
};

function getSecret() {
  const secret = process.env.AUTH_SECRET;
  const minLength = process.env.NODE_ENV === "production" ? 32 : 16;
  if (!secret || secret.length < minLength) {
    throw new Error(`AUTH_SECRET must be set to a random string of at least ${minLength} characters`);
  }
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(input: SessionInput): Promise<string> {
  return new SignJWT({
    userId: input.userId,
    businessId: input.businessId,
    sv: input.sessionVersion ?? 0,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(getSecret());
}

/** Verifies signature (HS256 only) and expiry. Never trust a token that has not passed through here. */
export async function verifySessionToken(
  token: string,
): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret(), {
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    if (typeof payload.userId !== "string" || typeof payload.businessId !== "string") {
      return null;
    }
    return {
      userId: payload.userId,
      businessId: payload.businessId,
      sessionVersion: typeof payload.sv === "number" ? payload.sv : 0,
    };
  } catch {
    return null;
  }
}

export async function setSessionCookie(input: SessionInput): Promise<void> {
  const token = await createSessionToken(input);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}
