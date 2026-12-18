import Link from "next/link";
import { RegisterForm } from "@/component/AuthForms";
import { registrationAcceptanceUi } from "@/lib/legal/publication";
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
          Open a workspace for an eligible business. A specialized assistant
          playbook is included for coaching institutes. Other industries use
          the general assistant and their own knowledge base. Smartcall does
          not include a separate playbook for every industry.
        </p>
        <p className="auth-subtitle">
          The <Link href="/privacy">Privacy Policy</Link>,{" "}
          <Link href="/terms">Terms</Link>, and{" "}
          <Link href="/refund">Refund Policy</Link> are drafts. Creating an
          account does not record acceptance of those drafts. Acceptance of a
          finalized version is collected only after the drafts are approved.
          Optional marketing messages are a separate choice and are not
          collected while the policies remain drafts.
        </p>
        <RegisterForm acceptance={registrationAcceptanceUi()} />
      </div>
    </div>
  );
}
