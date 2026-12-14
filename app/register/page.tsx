import Link from "next/link";
import { RegisterForm } from "@/component/AuthForms";
import "../auth.css";

export default function RegisterPage() {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <Link href="/" className="auth-logo">
          <span>C</span>
          Smartcall
        </Link>
        <h1>Create your account</h1>
        <p className="auth-subtitle">
          Start with your coaching institute profile. Other industries can be
          added later.
        </p>
        <p className="auth-subtitle">
          <Link href="/privacy">Privacy Policy</Link>,{" "}
          <Link href="/terms">Terms</Link>, and{" "}
          <Link href="/refund">Refund Policy</Link> are drafts. Creating an
          account does not record a separate legal acceptance until those
          drafts are approved.
        </p>
        <RegisterForm />
      </div>
    </div>
  );
}
