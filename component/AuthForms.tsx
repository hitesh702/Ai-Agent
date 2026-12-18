"use client";

import { useActionState } from "react";
import Link from "next/link";
import {
  forgotPasswordAction,
  loginAction,
  registerAction,
  resetPasswordAction,
  type AuthActionState,
} from "@/lib/auth/actions";
import type { RegistrationAcceptanceUi } from "@/lib/legal/publication";

const initialState: AuthActionState = {};

export function RegisterForm({ acceptance }: { acceptance: RegistrationAcceptanceUi }) {
  const [state, formAction, pending] = useActionState(registerAction, initialState);

  return (
    <form action={formAction} className="auth-form">
      {state.error ? <p className="form-error">{state.error}</p> : null}

      <label>
        Your name
        <input name="name" type="text" required placeholder="Rahul Sharma" autoComplete="name" />
      </label>

      <label>
        Work email
        <input
          name="email"
          type="email"
          required
          placeholder="you@business.com"
          autoComplete="email"
        />
      </label>

      <label>
        Business name
        <input
          name="businessName"
          type="text"
          required
          placeholder="Your business name"
          autoComplete="organization"
        />
      </label>

      <label>
        Password
        <input
          name="password"
          type="password"
          required
          minLength={8}
          placeholder="At least 8 characters"
          autoComplete="new-password"
        />
      </label>

      {acceptance.required ? (
        <>
          <label>
            <input name="acceptTerms" type="checkbox" value="on" /> I accept the Terms
            version {acceptance.termsVersion}.
          </label>
          <label>
            <input name="acceptPrivacy" type="checkbox" value="on" /> I accept the Privacy
            Policy version {acceptance.privacyVersion}.
          </label>
          <label>
            <input name="marketingConsent" type="checkbox" value="on" /> Send me optional
            product updates. This is not required to create an account and is separate from
            the Terms and Privacy Policy.
          </label>
        </>
      ) : null}

      <button type="submit" className="primary-btn auth-submit" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </button>

      <p className="auth-switch">
        Already have an account? <Link href="/login">Log in</Link>
      </p>
    </form>
  );
}

export function LoginForm() {
  const [state, formAction, pending] = useActionState(loginAction, initialState);

  return (
    <form action={formAction} className="auth-form">
      {state.error ? <p className="form-error">{state.error}</p> : null}

      <label>
        Email
        <input
          name="email"
          type="email"
          required
          placeholder="you@business.com"
          autoComplete="email"
        />
      </label>

      <label>
        Password
        <input
          name="password"
          type="password"
          required
          placeholder="Your password"
          autoComplete="current-password"
        />
      </label>

      <p className="auth-switch" style={{ marginTop: 0, textAlign: "right" }}>
        <Link href="/forgot-password">Forgot password?</Link>
      </p>

      <button type="submit" className="primary-btn auth-submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>

      <p className="auth-switch">
        New to Smartcall? <Link href="/register">Create an account</Link>
      </p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, formAction, pending] = useActionState(forgotPasswordAction, initialState);

  return (
    <form action={formAction} className="auth-form">
      {state.error ? <p className="form-error">{state.error}</p> : null}
      {state.message ? <p className="form-success">{state.message}</p> : null}

      <label>
        Email
        <input
          name="email"
          type="email"
          required
          placeholder="you@business.com"
          autoComplete="email"
        />
      </label>

      <button type="submit" className="primary-btn auth-submit" disabled={pending}>
        {pending ? "Sending link…" : "Send reset link"}
      </button>

      <p className="auth-switch">
        <Link href="/login">Back to sign in</Link>
      </p>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(resetPasswordAction, initialState);

  return (
    <form action={formAction} className="auth-form">
      {state.error ? <p className="form-error">{state.error}</p> : null}
      <input type="hidden" name="token" value={token} />

      <label>
        New password
        <input
          name="password"
          type="password"
          required
          minLength={8}
          placeholder="At least 8 characters"
          autoComplete="new-password"
        />
      </label>

      <label>
        Confirm password
        <input
          name="confirmPassword"
          type="password"
          required
          minLength={8}
          placeholder="Repeat the new password"
          autoComplete="new-password"
        />
      </label>

      <button type="submit" className="primary-btn auth-submit" disabled={pending}>
        {pending ? "Updating password…" : "Update password"}
      </button>

      <p className="auth-switch">
        <Link href="/login">Back to sign in</Link>
      </p>
    </form>
  );
}
