import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, LegalSection } from "@/component/legal/LegalDocument";

export const metadata: Metadata = {
  title: "Refund and Cancellation (draft) — Smartcall",
  description:
    "Draft refund and cancellation notice for Smartcall subscriptions. Refund eligibility is not yet confirmed.",
};

export default function RefundPage() {
  return (
    <LegalDocument
      eyebrow="BILLING"
      title="Refund and Cancellation Policy"
      description="This draft explains what the billing system does today. It does not promise a refund."
    >
      <LegalSection title="Cancellation">
        <p>
          Starter and Growth are monthly Razorpay subscriptions. The billing
          page can start checkout. It does not have a button that cancels an
          active subscription. A customer who wants to stop renewal must
          contact the address shown on the{" "}
          <Link href="/support">Support</Link> page. The application does not
          currently send that request to Razorpay by itself.
        </p>
        <p>
          If checkout is started again for a different plan before the first
          payment succeeds, the unpaid subscription can be cancelled so a
          second one is not left open. An active subscription is left in
          place.
        </p>
        <p>
          When Razorpay reports the subscription as cancelled or completed,
          Smartcall marks it cancelled. Calling access then stops. The
          application does not itself choose the Razorpay setting for
          &quot;cancel at the end of the cycle.&quot; That timing is{" "}
          <span className="legal-placeholder">[CANCELLATION_EFFECTIVE_DATE]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Renewal and billing">
        <p>
          Checkout creates the subscription for 12 billing cycles at the plan
          price: ₹2,999 per month for Starter or ₹6,999 per month for Growth.
          Razorpay collects each successful charge. A successful activation
          or charge is what marks the subscription active. The browser&apos;s
          payment success screen is checked against Razorpay and is not, by
          itself, proof that access should start. The Business plan is not
          charged through this checkout.
        </p>
      </LegalSection>

      <LegalSection title="Refund eligibility">
        <p>
          Smartcall does not automatically refund a payment. No refund amount,
          cooling-off period, or exception is configured in the product.
          Whether a charge is eligible for a refund is{" "}
          <span className="legal-placeholder">[REFUND_ELIGIBILITY]</span>.
          Until that is confirmed, this page does not offer a refund.
        </p>
      </LegalSection>

      <LegalSection title="Failed and duplicate payments">
        <p>
          A failed payment, or a subscription that Razorpay leaves pending,
          does not activate the plan. If Razorpay later reports the
          subscription as halted, Smartcall marks it past due and the business
          cannot place calls on that subscription.
        </p>
        <p>
          Checkout refuses to open a second subscription while one is already
          active or pending for the same business. If two charges are still
          captured, the application does not refund the extra charge on its
          own. How a duplicate payment is reviewed is{" "}
          <span className="legal-placeholder">[DUPLICATE_PAYMENT_REVIEW]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Unused minutes and expiry">
        <p>
          Included minutes and leads apply to the current entitled period.
          The application does not refund unused minutes and does not carry
          them forward as a balance. When the period ends, or the
          subscription is cancelled, expired, or past due, the remaining
          allowance cannot be used.
        </p>
      </LegalSection>

      <LegalSection title="Processing time">
        <p>
          No refund is started inside Smartcall, so this application has no
          refund processing time. If a refund is later approved outside the
          product, the time Razorpay and the bank take is{" "}
          <span className="legal-placeholder">[REFUND_PROCESSING_TIME]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          Billing questions can be sent to the address currently published on
          the Support and Contact pages, info@smartcall.in. The confirmed
          billing contact, and any postal address that must appear on a tax
          invoice, are{" "}
          <span className="legal-placeholder">[BILLING_CONTACT]</span> and{" "}
          <span className="legal-placeholder">[REGISTERED_OFFICE_ADDRESS]</span>.
          This page does not create a right to a refund, a credit, or a
          chargeback outcome.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
