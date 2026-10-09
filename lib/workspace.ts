import { getSession } from "@/lib/auth/session";
import { findTenantForSession } from "@/lib/auth/tenant";
import { redirect } from "next/navigation";

export async function requireSession() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}

/** Signed-in user and their business for pages and server actions (redirects to /login otherwise). */
export async function getCurrentWorkspace() {
  const session = await requireSession();
  const tenant = await findTenantForSession(session);

  if (!tenant) {
    redirect("/api/auth/session-expired");
  }

  return {
    session,
    user: tenant.user,
    business: tenant.business,
  };
}

/** Business of the signed-in user, for server actions. */
export async function requireOwnedBusiness() {
  const { business } = await getCurrentWorkspace();
  return business;
}
