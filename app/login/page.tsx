import Link from "next/link";
import { LoginForm } from "@/component/AuthForms";
import "../auth.css";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string }>;
}) {
  const { reset } = await searchParams;

  return (
    <main className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span className="auth-logo-icon">C</span>
          <span>Smartcall</span>
        </Link>

        <div className="auth-heading">
          <p className="auth-eyebrow">WELCOME BACK</p>

          <h1>Welcome back</h1>

          <p className="auth-subtitle">
            Sign in to manage your AI calling workspace.
          </p>
        </div>

        {reset === "1" ? (
          <p className="form-success">Password updated. Sign in with your new password.</p>
        ) : null}

        <LoginForm />

        <p className="auth-footer">
          AI-powered conversations for your business.
        </p>
      </div>
    </main>
  );
}