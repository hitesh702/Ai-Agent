/**
 * Small request helpers shared by proxy.ts, API routes and server actions.
 * No database access here, so proxy.ts can import it.
 */

/**
 * Client IP for rate limiting.
 *
 * Forwarded headers are ignored unless `TRUSTED_PROXY_HOPS` is a positive
 * integer. A client can otherwise send its own `X-Forwarded-For` and escape
 * the IP bucket. With N trusted proxies that append (they do not replace) the
 * header, the client is the address N hops from the right.
 *
 * Render's header behavior has not been verified. Leave the variable unset
 * until that is confirmed. Unset means no IP is used, and IP limits are skipped.
 * Per-account limits still apply.
 */
export function getClientIp(headers: Headers): string | null {
  const hops = trustedProxyHops();
  if (hops === 0) return null;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    return usableIp(parts[parts.length - hops]);
  }
  return usableIp(headers.get("x-real-ip"));
}

function trustedProxyHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(raw)) return 0;
  const hops = Number(raw);
  return hops > 0 && hops <= 8 ? hops : 0;
}

function usableIp(value: string | null | undefined): string | null {
  const ip = value?.trim() ?? "";
  if (!ip || ip.length > 64 || /[\s,]/.test(ip)) return null;
  return ip;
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
