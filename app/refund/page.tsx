import type { Metadata } from "next";
import { LegalDocument, LegalSection } from "@/component/legal/LegalDocument";

export const metadata: Metadata = {
  title: "Refund and Cancellation (draft) — Smartcall",
  description:
    "Draft refund and cancellation notice for Smartcall subscriptions. Bank settlement time is not promised.",
};

export default function RefundPage() {
  return (
    <LegalDocument
      eyebrow="BILLING"
      title="Refund and Cancellation Policy"
      description="This draft explains the owner-approved cancellation and refund rules and what the billing system does today."
    >
      <LegalSection title="Prices and tax">
        <p>
          Starter is ₹599 per month for 50 calling minutes, 100 leads, and 1
          AI agent. Growth is ₹1,999 per month for 200 calling minutes, 500
          leads, and 3 AI agents. Business pricing is custom and is not
          charged through checkout. GST is not added and is not collected
          separately. The proprietor is not GST registered, so Smartcall does
          not issue a GST tax invoice and does not display a GSTIN. A payment
          confirmation email is not a GST tax invoice.
        </p>
        <p>
          Razorpay remains in test mode and is the configured payment record.
          Live mode is not enabled. This page does not say that a live
          subscription charge is currently being captured. Cashfree Payment
          Gateway and Subscriptions activation requests are under review.
          Cashfree is not an active payment processor for Smartcall and is
          not integrated.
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
          subscription is not cancelled by starting checkout again. An email
          to support is not sent to Razorpay by the application.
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
          Cancellation is intended to take effect at the end of the current
          paid billing cycle. A signed-in owner can ask the billing page to
          send that request to Razorpay only after an explicit confirmation.
          Paid access continues until the verified entitlement expiry. A
          confirmation email is sent only after Razorpay accepts the request.
          If Razorpay does not confirm, the subscription is not treated as
          cancelled. A second request does not send another cancellation while
          one is already pending. Actual successful provider cancellation
          remains subject to that verification. This page does not promise a
          cancellation date that the provider has not confirmed.
        </p>
      </LegalSection>

      <LegalSection title="Unused minutes">
        <p>
          Included minutes and leads apply to the current entitled period.
          Unused minutes do not carry forward. They are not ordinarily
          refundable, subject to rights the law does not allow a contract to
          waive. When the period ends, or the subscription is cancelled,
          expired, or past due, the remaining allowance cannot be used.
        </p>
      </LegalSection>

      <LegalSection title="Refund review">
        <p>
          Smartcall does not automatically refund a payment. A verified
          duplicate payment is eligible for a refund. A confirmed service
          failure is eligible for review. A signed-in owner can submit that
          request from the billing page. The payment must belong to that
          workspace. Refunds require authorized review by an operator using a
          separate secret, not a tenant login.
        </p>
        <p>
          Those steps are separate. Review means the operator examines the
          request. The target is to complete that review within 7 working
          days. Approval means the authorized operator accepts the refund.
          Initiation means the approved amount is sent to Razorpay in the
          current payment mode. Bank settlement means the customer&apos;s bank
          or card network credits the money. This page does not promise a
          bank settlement timeline. A second open request for the same
          payment is not created, and a second refund is not sent after one
          is processing or refunded. Checkout still refuses a second
          subscription while one is active or pending.
        </p>
        <p>
          Nothing on this page removes a statutory right that a contract is
          not allowed to waive, including a right that is stricter than these
          review rules. This page does not create a right to a credit or a
          particular chargeback outcome.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          Billing, cancellation, refund, and grievance questions go to{" "}
          <a href="mailto:info@smartcall.in">info@smartcall.in</a>. Devesh Kumar, Proprietor and Grievance Officer,
          receives them. The business address is Near Dwarkadhish Temple,
          Ghanchiwara, Pindwara, Rajasthan – 307022, India. Smartcall aims to
          acknowledge a complaint within 24 hours and to resolve it within 15
          days, or sooner when a statute requires it. There is no automated
          complaint tracker.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
