/**
 * The ONE place that turns a signed-in session into a tenant (business).
 *
 * How a user is connected to a business in CallAI:
 *   Business.ownerId → User.id, and the signed session cookie stores
 *   { userId, businessId }. A business only counts as the tenant when it
 *   exists AND is owned by the session user, so a businessId sent by the
 *   browser (body, query, URL, hidden field) is never used for ownership.
 *
 * Use it through the existing wrappers:
 *   - API routes:            requireApiBusiness()   (lib/api/http.ts)  → 401/403 JSON
 *   - Pages / server actions: getCurrentWorkspace() (lib/workspace.ts) → redirect to /login
 */
import type { Business } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getSession, type SessionPayload } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { securityLog } from "@/lib/security/log";

export type Tenant = {
  userId: string;
  businessId: string;
  session: SessionPayload;
  business: Business;
  user: { id: string; name: string; email: string };
};

/**
 * Returns the tenant for a verified session, or null if the business is not owned
 * by that user or the session was revoked (User.sessionVersion changed on logout).
 */
export async function findTenantForSession(session: SessionPayload): Promise<Tenant | null> {
  const row = await prisma.business.findFirst({
    where: { id: session.businessId, ownerId: session.userId },
    include: { owner: { select: { id: true, name: true, email: true, sessionVersion: true } } },
  });
  if (!row) return null;

  const { owner, ...business } = row;
  if (owner.sessionVersion !== session.sessionVersion) return null;

  const user = { id: owner.id, name: owner.name, email: owner.email };
  return { userId: user.id, businessId: business.id, session, business, user };
}

/** Tenant of the signed-in user. Throws 401 when signed out, 403 when the session has no owned business. */
export async function getCurrentTenant(): Promise<Tenant> {
  const session = await getSession();
  if (!session) throw new ApiError(401, "Unauthorized");

  const tenant = await findTenantForSession(session);
  if (!tenant) {
    securityLog("warn", "auth.forbidden", { userId: session.userId });
    throw new ApiError(403, "Business not found for this account");
  }
  return tenant;
}
