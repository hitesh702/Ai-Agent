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
          Smartcall lets a signed-in business upload leads, configure an AI
          voice agent, and place outbound calls through Vapi. The agent can
          qualify a lead, store a transcript and summary, and schedule a
          follow-up. The service does not provide a human calling team.
          Browser voice tests inside the dashboard are not outbound phone
          calls.
        </p>
        <p>
          The operator&apos;s legal name is{" "}
          <span className="legal-placeholder">[LEGAL_ENTITY_NAME]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Accounts">
        <p>
          Registration requires an email and a password. The account owner
          is responsible for keeping the password private, for the business
          workspace created under that account, and for the accuracy of lead
          data they import. One signed-in session works with the business
          attached to that login.
        </p>
      </LegalSection>

      <LegalSection title="Plans and usage limits">
        <p>
          Checkout offers two monthly plans, charged in INR through Razorpay:
        </p>
        <ul>
          <li>Starter: ₹2,999 per month, 500 voice minutes, and 100 new leads.</li>
          <li>Growth: ₹6,999 per month, 1,500 voice minutes, and 500 new leads.</li>
        </ul>
        <p>
          The Business plan is custom and is not sold through checkout. The
          homepage pricing cards do not currently show these amounts. The
          billing page and checkout use the amounts above.
        </p>
        <p>
          A new subscription is created for 12 billing cycles. Calling and
          lead limits apply only while the subscription is active or trialing
          and the stored period has not ended. Minutes are the total call
          duration in seconds for that period, divided by 60 and rounded up.
          Two 30-second calls count as one minute. Unused minutes are not a
          separate balance and are not moved into the next period by the
          application. When the included minutes or leads are used up, further
          use of that limit is refused.
        </p>
      </LegalSection>

      <LegalSection title="AI calling">
        <p>
          The business chooses whom to call and what the agent is allowed to
          say, within the checks below. The business is responsible for the
          campaign, the script, and the claim that the call is lawful. The
          assistant is identified as an AI, using the disclosure configured
          for the business. The default line is: &quot;This call is with an AI
          assistant, not a human representative.&quot;
        </p>
      </LegalSection>

      <LegalSection title="Consent and lawful calling">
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
      </LegalSection>

      <LegalSection title="Calling hours">
        <p>
          Outbound calls are allowed from 09:00 through 20:59 India Standard
          Time. A call is not placed at 21:00 or later, or before 09:00. A
          business can set a shorter window. It cannot widen the hours past
          09:00 AM to 09:00 PM IST. Calls outside the window are deferred or
          refused rather than dialed.
        </p>
      </LegalSection>

      <LegalSection title="Prohibited use">
        <p>A business must not use Smartcall to:</p>
        <ul>
          <li>call someone who has not given the consent the product requires;</li>
          <li>call a number marked do-not-call, or ignore an opt-out;</li>
          <li>call outside the hours above;</li>
          <li>mislead the recipient about who is calling or whether the caller is human;</li>
          <li>harass, threaten, or send unlawful content;</li>
          <li>upload data the business has no right to use;</li>
          <li>resell the service or interfere with the application, accounts, or providers.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Suspension and termination">
        <p>
          The dashboard does not include a button that cancels an active paid
          subscription. Access ends when the stored period ends, or when
          Razorpay reports the subscription as cancelled, completed, or
          halted. A halted subscription is treated as past due and cannot
          place calls. An operator may also disable calling for a business.
          There is no self-serve account deletion page.
        </p>
      </LegalSection>

      <LegalSection title="Availability and limits">
        <p>
          Calls depend on Vapi, the phone network, and a working database.
          The application does not promise uninterrupted service, a
          particular connection rate, or that every transcript will be
          complete. Recording stays off in the outbound request. A provider
          setting outside this application can still record a call.
        </p>
      </LegalSection>

      <LegalSection title="Liability and disputes">
        <p>
          This draft does not set a rupee cap on liability and does not
          exclude any liability that the law does not allow a contract to
          exclude. The governing law is{" "}
          <span className="legal-placeholder">[GOVERNING_LAW]</span>. The
          forum for a dispute is{" "}
          <span className="legal-placeholder">[DISPUTE_FORUM]</span>. Before
          using either, write to the contact on the Support page and to{" "}
          <span className="legal-placeholder">[PRIVACY_CONTACT_EMAIL]</span>{" "}
          once that address is confirmed.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
