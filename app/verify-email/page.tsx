import Link from "next/link";
import { confirmEmailToken } from "@/lib/auth/email-verification";
import "../auth.css";

const TOKEN = /^[a-fA-F0-9]{64}$/;

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const valid = token && TOKEN.test(token) ? token : null;
  const result = valid ? await confirmEmailToken(valid) : "invalid";

  return (
    <main className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span className="auth-logo-icon">C</span>
          <span>Smartcall</span>
        </Link>
        <div className="auth-heading">
          <p className="auth-eyebrow">ACCOUNT</p>
          <h1>{result === "confirmed" ? "Email confirmed" : "Link not valid"}</h1>
          <p className="auth-subtitle">
            {result === "confirmed"
              ? "This address is confirmed. You can keep using your workspace."
              : "This verification link is invalid or has expired. You can still sign in and request another message later."}
          </p>
        </div>
        <p className="auth-switch">
          <Link href="/login">Go to login</Link>
        </p>
      </div>
    </main>
  );
}
