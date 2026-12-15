import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";
import { isCrossSiteWrite } from "@/lib/security/request";
import { securityLog } from "@/lib/security/log";

const protectedPrefixes = ["/dashboard", "/onboarding", "/leads", "/calls", "/agents", "/knowledge", "/campaigns", "/appointments", "/analytics", "/settings", "/billing"];
const authPages = ["/login", "/register"];

/** Prefer the configured app origin so a spoofed Host cannot choose the redirect. */
function redirectUrl(request: NextRequest, path: string): URL {
  const configured = process.env.APP_URL?.trim().replace(/\/$/, "");
  const base = configured && /^https?:\/\//i.test(configured) ? configured : request.nextUrl.origin;
  return new URL(path, base);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // CSRF: cookie-authenticated API writes must come from our own site.
  // Webhooks are authenticated by per-call tokens, not cookies.
  if (pathname.startsWith("/api/")) {
    if (!pathname.startsWith("/api/webhooks/") && isCrossSiteWrite(request)) {
      securityLog("warn", "csrf.rejected", { path: pathname, method: request.method });
      return NextResponse.json({ ok: false, error: "Cross-site request blocked" }, { status: 403 });
    }
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySessionToken(token) : null;

  const isProtected = protectedPrefixes.some((p) => pathname.startsWith(p));
  const isAuthPage = authPages.some((p) => pathname.startsWith(p));

  if (isProtected && !session) {
    const next = pathname.startsWith("/") && !pathname.startsWith("//") ? pathname : "/dashboard";
    const destination = redirectUrl(request, "/login");
    destination.searchParams.set("next", next);
    return NextResponse.redirect(destination);
  }

  if (isAuthPage && session) {
    return NextResponse.redirect(redirectUrl(request, "/dashboard"));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/:path*",
    "/dashboard/:path*",
    "/onboarding/:path*",
    "/login",
    "/register",
    "/leads",
    "/leads/:path*",
    "/calls",
    "/calls/:path*",
    "/agents",
    "/agents/:path*",
    "/knowledge",
    "/campaigns",
    "/campaigns/:path*",
    "/appointments",
    "/analytics",
    "/settings",
    "/billing",
  ],
};
