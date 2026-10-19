import Link from "next/link";
import { LoginForm } from "@/component/AuthForms";
import "../auth.css";

export default function LoginPage() {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span className="auth-logo-icon">C</span>
          <span>CallAI</span>
        </Link>

        <div className="auth-heading">
          <p className="auth-eyebrow">WELCOME BACK</p>

          <h1>Welcome back</h1>

          <p className="auth-subtitle">
            Sign in to manage your AI calling workspace.
          </p>
        </div>

        <LoginForm />

        <p className="auth-footer">
          AI-powered conversations for your business.
        </p>
      </div>
    </main>
  );
}