import type { Metadata } from "next";
import { LegalDocument, LegalSection } from "@/component/legal/LegalDocument";

export const metadata: Metadata = {
  title: "Terms and Conditions (draft) — Smartcall",
  description:
    "Draft terms for Smartcall accounts, subscriptions, AI calling, consent, and calling hours.",
};

export default function TermsPage() {
  return (
    <LegalDocument
      eyebrow="TERMS"
      title="Terms and Conditions"
      description="This draft describes the Smartcall service a business account can use. It is not a signed contract and it has not been legally approved."
    >
      <LegalSection title="The service">
        <p>
          Smartcall is a business-to-business subscription for AI voice
          calling at https://smartcall.in. It is operated by Devesh Kumar as
          a sole proprietorship. This page does not claim a government
          registration of that proprietorship, company incorporation, GST
          registration, or a regulatory certification.
        </p>
        <p>
          An eligible business can upload leads, configure an AI voice agent,
          and place outbound calls through Vapi. The agent can qualify a
          lead, store a transcript, and schedule a follow-up when those
          features are available on the plan. A specialized conversation
          playbook is included for coaching institutes. Other industries use
          the general assistant and the knowledge the business supplies.
          Smartcall does not include a separate playbook for every industry.
          The service does not provide a human calling team. Browser voice
          tests inside the dashboard are not outbound phone calls.
        </p>
      </LegalSection>

      <LegalSection title="Accounts">
        <p>
          Registration requires a name, an email, a password, and a business
          name. The account owner is responsible for keeping the password
          private, for the business workspace created under that account, and
          for the accuracy of lead data they import. One signed-in session
          works with the business attached to that login. Creating an account
          while this page is a draft does not record acceptance of a finalized
          Terms or Privacy Policy.
        </p>
      </LegalSection>

      <LegalSection title="Plans and usage limits">
        <p>
          Checkout offers two monthly plans, charged in INR through Razorpay.
          GST is not added. The proprietor is not GST registered, and
          Smartcall does not issue a GST tax invoice. The prices and limits
          are:
        </p>
        <ul>
          <li>Starter: ₹599 per month, 50 calling minutes, 100 leads, and 1 AI agent.</li>
          <li>Growth: ₹1,999 per month, 200 calling minutes, 500 leads, and 3 AI agents.</li>
          <li>Business: custom pricing, and it is not sold through checkout.</li>
        </ul>
        <p>
          A new Starter or Growth subscription is created for 12 billing
          cycles. Calling and lead limits apply only while the subscription
          is active or trialing and the stored period has not ended. Minutes
          are the total call duration in seconds for that period, divided by
          60 and rounded up. Two 30-second calls count as one minute. Unused
          minutes do not carry forward. They are not ordinarily refundable,
          subject to rights the law does not allow a contract to waive. When
          the included minutes or leads are used up, further use of that
          limit is refused. Razorpay remains in test mode. Live mode is not
          enabled, so this draft does not say that a live charge is currently
          being captured. Cashfree is not an active payment processor.
        </p>
      </LegalSection>

      <LegalSection title="AI calling and its limits">
        <p>
          The business chooses whom to call and what the agent is allowed to
          say, within the checks below. The business is responsible for the
          campaign, the script, and the claim that the call is lawful. The
          assistant is identified as an AI, using the disclosure configured
          for the business. The default line is: &quot;This call is with an AI
          assistant, not a human representative.&quot;
        </p>
        <p>
          Spoken replies and any written summary can be incomplete or wrong.
          The business should review outcomes before relying on them. The
          assistant is not a lawyer, a doctor, or a financial adviser, and it
          does not provide those services.
        </p>
      </LegalSection>

      <LegalSection title="Consent, opt-out, and lawful calling">
        <p>
          An outbound call, including a manual call, a campaign call, and a
          follow-up, is placed only when the lead has a recorded consent
          status of GRANTED, with a consent version and a time. UNKNOWN,
          DENIED, and WITHDRAWN block the call. A do-not-call flag blocks the
          call even if someone later tries to mark consent as granted. The
          business must have a lawful basis for the call. This application
          does not grant consent by itself and does not decide whether a
          particular call is legal.
        </p>
        <p>
          Telecom and messaging rules that apply to the business can be
          stricter than these product checks, including a shorter calling
          window, a registration, or a consent requirement. Smartcall does
          not register the business with a telecom authority and does not
          claim that a call placed through the service is approved.
        </p>
      </LegalSection>

      <LegalSection title="Calling hours">
        <p>
          For Indian numbers, outbound calls are allowed from 09:00 inclusive
          until 21:00 exclusive, Asia/Kolkata. A call is not placed at 21:00
          or later, or before 09:00. A business can set a shorter window. It
          cannot widen the window past that limit. Calls outside the window
          are deferred or refused rather than dialed.
        </p>
      </LegalSection>

      <LegalSection title="Recording">
        <p>
          Recording stays off in the outbound request. The application does
          not speak a recording disclosure while recording is off. A provider
          setting outside this application can still record a call.
        </p>
      </LegalSection>

      <LegalSection title="Prohibited use">
        <p>A business must not use Smartcall to:</p>
        <ul>
          <li>call someone who has not given the consent the product requires;</li>
          <li>call a number marked do-not-call, or ignore an opt-out;</li>
          <li>call outside the hours above;</li>
          <li>mislead the recipient about who is calling or whether the caller is human;</li>
          <li>send spam, or use the service for fraud, harassment, threats, or unlawful content;</li>
          <li>upload data the business has no right to use;</li>
          <li>resell the service or interfere with the application, accounts, or providers.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Suspension, availability, and providers">
        <p>
          Cancellation is intended to take effect at the end of the current
          paid billing cycle. A signed-in owner can ask the billing page to
          send that request to Razorpay after an explicit confirmation. Paid
          access continues until the verified entitlement expiry. If Razorpay
          does not confirm the cancellation, the subscription is not treated
          as cancelled. A successful provider cancellation remains subject to
          that verification. A halted subscription is treated as past due and
          cannot place calls. An operator may also disable calling for a
          business. The workspace owner can delete that workspace from
          Settings after confirming their password and the business name.
          Deletion does not proceed unless charging is confirmed stopped.
        </p>
        <p>
          Calls depend on Vapi, the phone network, and a working database.
          Email depends on Resend. Payments depend on Razorpay, which remains
          in test mode. Hosting depends on Render and storage depends on
          MongoDB Atlas. OpenAI and Telegram are used only when those
          features are switched on. The application does not promise
          uninterrupted service, a particular connection rate, or that every
          transcript or summary will be complete. Cashfree, Exotel, and Meta
          WhatsApp are not active production services.
        </p>
      </LegalSection>

      <LegalSection title="Liability and disputes">
        <p>
          This draft does not set a rupee cap on liability and does not
          exclude any liability that the law does not allow a contract to
          exclude. These terms are governed by the laws of India, subject to
          mandatory legal protections that apply to a customer. No exclusive
          court, city, or dispute forum has been selected. That choice is
          reserved for legal review and is not decided by this draft. Before
          a dispute, write to <a href="mailto:info@smartcall.in">info@smartcall.in</a>. Devesh Kumar, Proprietor and
          Grievance Officer, can be reached at that address.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
