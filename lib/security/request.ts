/**
 * Small request helpers shared by proxy.ts, API routes and server actions.
 * No database access here, so proxy.ts can import it.
 */

/**
 * Client IP for rate limiting. Behind a reverse proxy / load balancer the first
 * `x-forwarded-for` entry is the client; the proxy must overwrite (not append to)
 * that header so a client cannot pick its own IP. See docs/security.md.
 *
 * Returns null when no IP is known. Callers then skip IP-based limits instead of
 * putting every visitor into one shared bucket (which would let one attacker
 * lock everybody out).
 */
export function getClientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip")?.trim();
  return ip && ip.length <= 64 ? ip : null;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF check for cookie-authenticated requests, the same rule Next.js applies
 * to Server Actions: a browser request that changes data must come from our own
 * origin. Browsers always send `Origin` on cross-origin POST/PUT/PATCH/DELETE,
 * and send `Sec-Fetch-Site`; server-to-server callers (Vapi, cron) send neither.
 */
export function isCrossSiteWrite(request: Request): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return false;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") return true;

  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (origin === "null") return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }

  const allowedHosts = [
    request.headers.get("x-forwarded-host"),
    request.headers.get("host"),
    process.env.APP_URL ? safeHost(process.env.APP_URL) : null,
  ].filter(Boolean);

  return !allowedHosts.includes(originHost);
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
