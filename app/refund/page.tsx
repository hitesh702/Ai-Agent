import type { Metadata } from "next";
import { LegalDocument, LegalSection } from "@/component/legal/LegalDocument";

export const metadata: Metadata = {
  title: "Refund and Cancellation (draft) — Smartcall",
  description:
    "Draft refund and cancellation notice for Smartcall subscriptions. Refund timing is not yet confirmed.",
};

export default function RefundPage() {
  return (
    <LegalDocument
      eyebrow="BILLING"
      title="Refund and Cancellation Policy"
      description="This draft explains what the billing system does today and which cancellation and refund rules are only proposed."
    >
      <LegalSection title="Prices and tax">
        <p>
          Starter is ₹599 per month for 50 calling minutes, 100 leads, and 1
          AI agent. Growth is ₹1,999 per month for 200 calling minutes, 500
          leads, and 3 AI agents. Business pricing is custom and is not
          charged through checkout. GST is not added. The proprietor is not
          GST registered, so Smartcall does not issue a GST tax invoice and
          does not display a GSTIN. A payment confirmation email is not a GST
          tax invoice. Razorpay remains the payment record.
        </p>
        <p>
          Razorpay live mode is not enabled. This page does not say that a
          live subscription charge is currently being captured.
        </p>
      </LegalSection>

      <LegalSection title="What the application does today">
        <p>
          Checkout can start a Starter or Growth subscription for 12 billing
          cycles at the plan price. A successful activation or charge is what
          marks the subscription active. The browser&apos;s payment success
          screen is checked against Razorpay and is not, by itself, proof
          that access should start.
        </p>
        <p>
          If checkout is started again for a different plan before the first
          payment succeeds, the unpaid subscription can be cancelled
          immediately so a second one is not left open. That immediate cancel
          is not a customer cancellation of a paid plan. An active paid
          subscription is left in place. The billing page has no button that
          cancels it, and an email to support is not sent to Razorpay by the
          application.
        </p>
        <p>
          When Razorpay reports the subscription as cancelled or completed,
          Smartcall marks it cancelled and calling access stops. If Razorpay
          reports it as halted, Smartcall marks it past due and the business
          cannot place calls on that subscription. A failed or pending
          payment does not activate the plan.
        </p>
      </LegalSection>

      <LegalSection title="Cancellation requests">
        <p>
          A signed-in owner can ask the billing page to cancel at the end of
          the current paid period. That request is sent to Razorpay only after
          an explicit confirmation. Paid access continues until the period end
          stored when Razorpay accepts the request. A confirmation email is
          sent only after that acceptance. If Razorpay does not confirm, the
          subscription is not treated as cancelled. A second request does not
          send another cancellation. This page does not promise a different
          effective date. Any date the owner still has to confirm is{" "}
          <span className="legal-placeholder">[CANCELLATION_EFFECTIVE_DATE]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Unused minutes">
        <p>
          Included minutes and leads apply to the current entitled period.
          Unused minutes do not carry forward and are not refunded as a
          balance. When the period ends, or the subscription is cancelled,
          expired, or past due, the remaining allowance cannot be used.
        </p>
      </LegalSection>

      <LegalSection title="Refund review">
        <p>
          Smartcall does not automatically refund a payment. A signed-in owner
          can submit a review for a duplicate charge or a service failure from
          the billing page. The payment must belong to that workspace. An
          operator using a separate secret, not a tenant login, approves or
          rejects it. Approval sends the refund to Razorpay in the current
          payment mode. A second open request for the same payment is not
          created, and a second refund is not sent after one is processing or
          refunded. Checkout still refuses a second subscription while one is
          active or pending.
        </p>
        <p>
          No eligibility deadline or bank processing time is published. Those
          periods are{" "}
          <span className="legal-placeholder">[REFUND_ELIGIBILITY_PERIOD]</span>{" "}
          and{" "}
          <span className="legal-placeholder">[REFUND_PROCESSING_TIME]</span>.
          Nothing on this page removes a statutory right that a contract is
          not allowed to waive. This page does not create a right to a
          refund, a credit, or a particular chargeback outcome.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          Billing, cancellation, and refund questions go to
          info@smartcall.in. The business address supplied for this draft is
          Near Dwarkadhish Temple, Ghanchiwara, Pindwara, Rajasthan, India.
          The PIN code is{" "}
          <span className="legal-placeholder">[PIN_CODE]</span>.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
