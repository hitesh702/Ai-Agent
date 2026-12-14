/** The checkout window does not activate a plan. Only a server status of ACTIVE does. */
export function activationMessage(body: { ok?: boolean; data?: { status?: string } } | null): string | null {
  if (body?.ok === true && body.data?.status === "ACTIVE") {
    return "Payment received. Your plan is now active.";
  }
  return null;
}
