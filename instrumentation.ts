/**
 * Production boot checks. Values are never printed.
 * Next.js loads this file once when the server starts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV !== "production") return;

  const authSecret = process.env.AUTH_SECRET ?? "";
  if (authSecret.trim().length < 32) {
    throw new Error("AUTH_SECRET must be set to at least 32 characters in production");
  }
  if (!process.env.MONGODB_URI?.trim()) {
    throw new Error("MONGODB_URI must be set in production");
  }
}
