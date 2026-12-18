"use client";

import { activationMessage } from "@/lib/billing/razorpay/checkout-result";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";

type Props = {
  plan: string;
  isCurrent: boolean;
  isCustom: boolean;
};

type CheckoutResponse = {
  ok?: boolean;
  error?: string;
  data?: {
    subscriptionId: string;
    keyId: string;
  };
};

type RazorpaySuccess = {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpay(): Promise<void> {
  if (typeof window !== "undefined" && window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Razorpay checkout"));
    document.body.appendChild(script);
  });
}

export default function SubscriptionButton({ plan, isCurrent, isCustom }: Props) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubscribe() {
    setBusy(true);
    setMessage("");
    try {
      const checkoutRes = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const checkoutJson = (await checkoutRes.json()) as CheckoutResponse;
      if (!checkoutRes.ok || !checkoutJson.ok || !checkoutJson.data) {
        throw new Error(checkoutJson.error || "Could not start checkout");
      }

      await loadRazorpay();
      const RazorpayCheckout = window.Razorpay;
      if (!RazorpayCheckout) throw new Error("Razorpay checkout is unavailable");

      const { subscriptionId, keyId } = checkoutJson.data;
      await new Promise<void>((resolve, reject) => {
        const checkout = new RazorpayCheckout({
          key: keyId,
          subscription_id: subscriptionId,
          name: "Smartcall",
          description: `${plan} plan`,
          theme: { color: "#111827" },
          handler: async (response: RazorpaySuccess) => {
            try {
              const verifyRes = await fetch("/api/billing/verify", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(response),
              });
              const verifyJson = (await verifyRes.json()) as {
                ok?: boolean;
                error?: string;
                data?: { status?: string };
              };
              const confirmed = activationMessage(verifyJson);
              if (!verifyRes.ok || !confirmed) {
                throw new Error(verifyJson.error || "Payment could not be verified");
              }
              resolve();
            } catch (error) {
              reject(error instanceof Error ? error : new Error("Payment could not be verified"));
            }
          },
          modal: {
            ondismiss: () => reject(new Error("Payment window closed")),
          },
        });
        checkout.open();
      });

      setMessage("Payment received. Your plan is now active.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Payment failed");
    } finally {
      setBusy(false);
    }
  }

  if (isCustom) {
    return (
      <div className="billing-contact">
        <p>Need a tailored solution?</p>
        <span>Contact our team for custom pricing.</span>
        <a href="mailto:info@smartcall.in" className="billing-contact-btn">
          Contact Sales
        </a>
      </div>
    );
  }

  return (
    <div className="billing-subscribe">
      <p>
        This starts a monthly Razorpay subscription. GST is not added, and the
        payment confirmation is not a GST tax invoice. Read the draft{" "}
        <Link href="/refund">refund and cancellation policy</Link> before paying.
      </p>
      <button
        type="button"
        className={`billing-subscribe-btn${isCurrent || busy ? " is-disabled" : ""}`}
        onClick={handleSubscribe}
        disabled={isCurrent || busy}
      >
        {isCurrent ? "Current Plan" : busy ? "Opening Razorpay…" : `Pay for ${plan}`}
      </button>

      {message ? (
        <p className="billing-selection-message" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
