import { SignJWT, decodeJwt } from "jose";

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Short enough to limit a leaked token, and under Vapi's 1 hour maximum. */
export const BROWSER_TOKEN_TTL = "15m";
export const BROWSER_TOKEN_TTL_SECONDS = 15 * 60;

export function readBrowserVoiceSecrets(): { apiKey: string; orgId: string } | null {
  const apiKey = process.env.VAPI_API_KEY?.trim();
  const orgId = process.env.VAPI_ORG_ID?.trim();
  if (!apiKey || !orgId || !ORG_ID.test(orgId)) return null;
  return { apiKey, orgId };
}

/**
 * Public JWT for the Vapi Web SDK.
 * Signed on the server with the private API key. The key is the HMAC secret
 * and is not placed in the token payload. Vapi accepts this token in place of
 * a public client key. A phone number is not part of the credential.
 */
export async function createVapiPublicToken(input: {
  apiKey: string;
  orgId: string;
  origin: string;
}): Promise<string> {
  if (!ORG_ID.test(input.orgId)) {
    throw new Error("VAPI_ORG_ID must be the organization UUID");
  }
  if (!input.origin.startsWith("http://") && !input.origin.startsWith("https://")) {
    throw new Error("Origin is not allowed");
  }

  return new SignJWT({
    orgId: input.orgId,
    token: {
      tag: "public",
      restrictions: {
        enabled: true,
        allowedOrigins: [input.origin],
        allowTransientAssistant: true,
      },
    },
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(BROWSER_TOKEN_TTL)
    .sign(new TextEncoder().encode(input.apiKey));
}

export function publicTokenClaims(token: string) {
  return decodeJwt(token);
}
