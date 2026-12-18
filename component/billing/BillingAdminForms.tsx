"use client";

import { useState } from "react";

export function CancelSubscriptionForm({ effectiveAt }: { effectiveAt: string | null }) {
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<string | null>(effectiveAt
    ? `Cancellation is accepted. Paid access continues until ${effectiveAt}.`
    : null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/billing/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const body = await response.json() as { error?: string; effectiveAt?: string; duplicate?: boolean };
      if (!response.ok) {
        setMessage(body.error ?? "Cancellation was not accepted.");
        return;
      }
      setMessage(
        body.duplicate
          ? `Cancellation was already accepted. Paid access continues until ${body.effectiveAt}.`
          : `The provider accepted cancellation. Paid access continues until ${body.effectiveAt}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="billing-subscribe">
      <p>
        This asks Razorpay to stop renewal at the end of the current paid
        period. It does not refund a charge, and it does not end access before
        that period.
      </p>
      <label>
        <input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
        {" "}I want to cancel at the end of this paid period.
      </label>
      <button type="button" className="billing-subscribe-btn" disabled={!confirm || busy} onClick={submit}>
        {busy ? "Contacting Razorpay…" : "Cancel at period end"}
      </button>
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}

export function RefundRequestForm() {
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(formData: FormData) {
    setBusy(true);
    setMessage(null);
    try {
      const rupees = Number(formData.get("amountRupees"));
      const response = await fetch("/api/billing/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerPaymentId: String(formData.get("providerPaymentId") ?? ""),
          amountPaise: Math.round(rupees * 100),
          reason: formData.get("reason"),
          confirm: true,
        }),
      });
      const body = await response.json() as { error?: string; status?: string; duplicate?: boolean };
      if (!response.ok) {
        setMessage(body.error ?? "The request was not saved.");
        return;
      }
      setMessage(body.duplicate
        ? `An open request already exists. Status: ${body.status}.`
        : `Request saved. Status: ${body.status}. An operator still has to approve it. No refund time is promised.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form action={submit} className="auth-form">
      <p>
        A refund is not issued automatically. Ask for a review of a duplicate
        charge or a service failure you can describe. The amount cannot exceed
        the captured payment.
      </p>
      <label>
        Razorpay payment id
        <input name="providerPaymentId" required pattern="pay_[A-Za-z0-9]+" />
      </label>
      <label>
        Amount in rupees
        <input name="amountRupees" type="number" min="1" step="0.01" required />
      </label>
      <label>
        Reason
        <select name="reason" required defaultValue="duplicate">
          <option value="duplicate">Duplicate payment</option>
          <option value="service_failure">Service failure</option>
        </select>
      </label>
      <label>
        <input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
        {" "}I am requesting a review, not an automatic refund.
      </label>
      <button type="submit" className="billing-subscribe-btn" disabled={!confirm || busy}>
        {busy ? "Saving…" : "Request refund review"}
      </button>
      {message ? <p role="status">{message}</p> : null}
    </form>
  );
}
