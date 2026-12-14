import type { Metadata } from "next";
import { LegalDocument, LegalSection } from "@/component/legal/LegalDocument";

export const metadata: Metadata = {
  title: "Privacy Policy (draft) — Smartcall",
  description:
    "Draft privacy notice for Smartcall account data, lead contact details, AI calls, transcripts, and payments.",
};

export default function PrivacyPage() {
  return (
    <LegalDocument
      eyebrow="PRIVACY"
      title="Privacy Policy"
      description="This draft explains what the Smartcall application stores and which providers process a call or a payment."
    >
      <LegalSection title="Who this notice is for">
        <p>
          Smartcall is used by a business to place AI voice calls to that
          business&apos;s leads. The signed-in user is responsible for the
          lead and call information they upload. The legal name, registered
          office, and privacy contact of the operator are{" "}
          <span className="legal-placeholder">[LEGAL_ENTITY_NAME]</span>,{" "}
          <span className="legal-placeholder">[REGISTERED_OFFICE_ADDRESS]</span>,
          and{" "}
          <span className="legal-placeholder">[PRIVACY_CONTACT_EMAIL]</span>.
          The public inbox shown on Support and Contact is info@smartcall.in.
          That address is not, by itself, confirmation of a grievance officer
          or of a registered company.
        </p>
      </LegalSection>

      <LegalSection title="Account and business information">
        <p>When someone registers, the application stores:</p>
        <ul>
          <li>the account email and a hashed password;</li>
          <li>a session cookie used to keep the user signed in;</li>
          <li>the business name, time zone, and calling window saved for that workspace.</li>
        </ul>
        <p>
          A user can reset a password by email. The reset message is sent
          through the SMTP server configured for the deployment. The
          application does not name a specific email company in this notice
          because that server is chosen in configuration.
        </p>
      </LegalSection>

      <LegalSection title="Customer and lead contact information">
        <p>
          A business can add leads by hand or by CSV. A lead record can
          include a name, phone number, notes, consent status, consent
          source, consent version, the time consent was recorded, and a
          do-not-call flag. Consent is not granted automatically. A person
          marked do-not-call, or whose consent is missing, denied, or
          withdrawn, is not called.
        </p>
      </LegalSection>

      <LegalSection title="AI voice calls and Vapi">
        <p>
          Outbound phone calls are placed through Vapi. Vapi receives the
          destination number, the assistant instructions, and the opening
          disclosure the application is configured to speak. The default
          spoken disclosure says the caller is an AI assistant, not a human
          representative. Call audio is processed by Vapi so the assistant
          can talk and return a transcript and call result.
        </p>
      </LegalSection>

      <LegalSection title="Transcripts and call metadata">
        <p>
          The application stores call status, timestamps, duration in
          seconds, the lead and campaign the call belongs to, and the
          transcript when Vapi returns one. Duration is used to count plan
          minutes. A repeated update for the same call does not add that
          call&apos;s minutes a second time.
        </p>
      </LegalSection>

      <LegalSection title="Recording policy">
        <p>
          Calls are not recorded by default. Each outbound request asks Vapi
          to leave audio and video recording off, and the application does
          not speak a recording disclosure while recording is off. A Vapi
          phone number, assistant, or compliance setting outside this
          application can still record a call if that setting forces
          recording on. This application does not change those dashboard
          settings by itself. If a recording URL is later stored on a call,
          the business can clear that URL in the privacy tools that exist in
          code. There is no public page that deletes a recording today.
        </p>
      </LegalSection>

      <LegalSection title="Storage, retention, and deletion">
        <p>
          Account, lead, call, and billing records are stored in the
          application database. The code includes default retention periods
          of 365 days for leads, call metadata, and transcripts, and 90 days
          for recordings and application logs. Those defaults are not a legal
          retention period, and this repository does not run a scheduled job
          that applies them.
        </p>
        <p>
          There is no self-serve control to delete an account or a business.
          A deletion request can be sent to the privacy contact once that
          address is confirmed. Whether the request is completed, and how
          long that takes, is{" "}
          <span className="legal-placeholder">[DELETION_PROCESS]</span>.
        </p>
      </LegalSection>

      <LegalSection title="Payments and other providers">
        <ul>
          <li>
            Razorpay collects the subscription payment in Razorpay Checkout.
            Smartcall stores the plan, subscription status, provider
            subscription id, and billing period. It does not store the full
            card number.
          </li>
          <li>
            Vapi places the call and can return the transcript, duration, and
            call result.
          </li>
          <li>
            The configured SMTP server sends password-reset and other
            account email.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Security and access">
        <p>
          Passwords are hashed. The session cookie is HTTP-only. Dashboard
          and API routes for a business require the signed-in owner of that
          business. Provider webhooks are checked with their configured
          secrets. This notice does not claim a certification, an independent
          audit, or encryption at rest beyond what the database host
          provides.
        </p>
      </LegalSection>

      <LegalSection title="Privacy requests">
        <p>
          A business user can review and update lead consent in the
          dashboard. A person whose number is called, or a user who wants
          access, correction, or deletion, can write to{" "}
          <span className="legal-placeholder">[PRIVACY_CONTACT_EMAIL]</span>.
          The name of any grievance officer required by law is{" "}
          <span className="legal-placeholder">[GRIEVANCE_OFFICER_NAME]</span>.
          The application does not decide which privacy law applies to a
          particular business or lead.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
