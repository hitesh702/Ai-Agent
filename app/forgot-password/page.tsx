import Link from "next/link";
import { ForgotPasswordForm } from "@/component/AuthForms";
import "../auth.css";

export default function ForgotPasswordPage() {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span className="auth-logo-icon">C</span>
          <span>Smartcall</span>
        </Link>

        <div className="auth-heading">
          <p className="auth-eyebrow">ACCOUNT</p>
          <h1>Forgot password</h1>
          <p className="auth-subtitle">
            Enter the email on your account. If it matches, we will send a reset link.
          </p>
        </div>

        <ForgotPasswordForm />
      </div>
    </main>
  );
}
