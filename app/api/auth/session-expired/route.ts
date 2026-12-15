import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/session";

/**
 * Pages redirect here when a session cookie is still signed but no longer valid
 * (logged out on another device, or its business is not owned by the user).
 * Clearing the cookie stops proxy.ts from bouncing between /login and /dashboard.
 */
export async function GET(request: Request) {
  const configured = process.env.APP_URL?.trim().replace(/\/$/, "");
  const base = configured && /^https?:\/\//i.test(configured) ? configured : new URL(request.url).origin;
  const response = NextResponse.redirect(new URL("/login", base), 303);
  response.cookies.delete(SESSION_COOKIE);
  return response;
}
