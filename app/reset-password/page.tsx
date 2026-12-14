import Link from "next/link";
import { ResetPasswordForm } from "@/component/AuthForms";
import "../auth.css";

const TOKEN = /^[a-fA-F0-9]{64}$/;

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const validToken = token && TOKEN.test(token) ? token : null;

  return (
    <main className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span className="auth-logo-icon">C</span>
          <span>Smartcall</span>
        </Link>

        <div className="auth-heading">
          <p className="auth-eyebrow">ACCOUNT</p>
          <h1>Reset password</h1>
          <p className="auth-subtitle">
            Choose a new password. This signs you out of other devices.
          </p>
        </div>

        {validToken ? (
          <ResetPasswordForm token={validToken} />
        ) : (
          <>
            <p className="form-error">This reset link is invalid or has expired.</p>
            <p className="auth-switch">
              <Link href="/forgot-password">Request a new link</Link>
            </p>
          </>
        )}
      </div>
    </main>
  );
}
