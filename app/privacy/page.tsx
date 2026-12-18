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
      description="This draft explains what the Smartcall application stores and which providers process a call, an email, or a payment."
    >
      <LegalSection title="Who operates Smartcall">
        <p>
          Smartcall is a business-to-business subscription service for AI
          voice calling, published at https://smartcall.in. It is operated by
          Devesh Kumar as a sole proprietorship. This page does not claim that
          the proprietorship has been registered with a government authority,
          that a company has been incorporated, or that GST registration has
          been completed. No GSTIN, CIN, or LLPIN is shown because none has
          been supplied. GST is not registered.
        </p>
        <p>
          The business address is Near Dwarkadhish Temple, Ghanchiwara,
          Pindwara, Rajasthan – 307022, India.
        </p>
        <p>
          Support, privacy, and grievance requests go to <a href="mailto:info@smartcall.in">info@smartcall.in</a>.
          The Grievance Officer is Devesh Kumar, Proprietor and Grievance
          Officer. The same email covers privacy, billing, unwanted calling,
          cancellation, and service complaints.
        </p>
      </LegalSection>

      <LegalSection title="Who this notice is for">
        <p>
          The customer is a business that uses Smartcall to place AI voice
          calls to its own leads. The signed-in user is responsible for the
          lead and call information they upload. The business customer must
          have a lawful basis to collect and use that information, including
          any consent the call or message requires. Smartcall does not grant
          that consent and does not decide which privacy or telecom law
          applies to a particular business or lead.
        </p>
      </LegalSection>

      <LegalSection title="Account and business information">
        <p>When someone registers, the application stores:</p>
        <ul>
          <li>the person&apos;s name, the account email, and a hashed password;</li>
          <li>a session cookie used to keep the user signed in;</li>
          <li>
            the business name, and any description, phone, website, address,
            time zone, and calling window saved for that workspace.
          </li>
        </ul>
        <p>
          A user can reset a password by email and can be asked to confirm
          the account email. Those messages are sent through Resend. The
          application can be configured to use SMTP instead. SMTP is not the
          production email path described by this notice. While the Terms and
          Privacy Policy remain drafts, registration does not store acceptance
          of them. Optional marketing consent is stored only when a finalized
          policy is accepted and the user separately opts in.
        </p>
      </LegalSection>

      <LegalSection title="Customer and lead information">
        <p>
          A business can add leads by hand or by CSV. A lead record can
          include a name, phone number, notes, consent status, consent
          source, consent version, the time consent was recorded, and a
          do-not-call flag. Consent is not granted automatically. A person
          marked do-not-call, or whose consent is missing, denied, or
          withdrawn, is not called.
        </p>
        <p>
          Phone suppression records and opt-out requests are kept so a later
          call is not placed to a number that has been blocked. Those records
          are not removed by the ordinary retention job.
        </p>
      </LegalSection>

      <LegalSection title="Calls, transcripts, and summaries">
        <p>
          Outbound phone calls are placed through Vapi. Vapi receives the
          destination number, the assistant instructions, and the opening
          disclosure the application is configured to speak. The default
          spoken disclosure says the caller is an AI assistant, not a human
          representative. Call audio is processed by Vapi so the assistant
          can talk and return a transcript, duration, and call result.
        </p>
        <p>
          The application stores call status, timestamps, duration in
          seconds, the lead and campaign the call belongs to, and the
          transcript when Vapi returns one. When an OpenAI API key is
          configured, the transcript may be sent to OpenAI to produce a short
          summary. If that key is absent, the transcript is stored without
          that summary. Duration is used to count plan minutes. A repeated
          update for the same call does not add that call&apos;s minutes a
          second time.
        </p>
      </LegalSection>

      <LegalSection title="Campaigns and appointments">
        <p>
          When a business uses them, the application stores campaign names,
          campaign status, which leads belong to a campaign, and appointment
          time and status. Growth includes campaigns, follow-ups, and
          appointments. Starter does not. Follow-up jobs and campaign dialing
          run only when an external scheduler calls them. This notice does
          not say those jobs are running in production.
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

      <LegalSection title="Subscription and payment information">
        <p>
          Razorpay is the payment processor configured for Starter and Growth
          checkout. It remains in test mode. Live mode is not enabled, so
          this draft does not say that a live charge is currently being
          captured. Cashfree Payment Gateway and Subscriptions activation
          requests are under review. Cashfree is not an active payment
          processor for Smartcall. Smartcall stores the plan, subscription
          status, provider subscription id, and billing period. It does not
          store the full card number. GST is not added to the plan price, and
          Smartcall does not issue a GST tax invoice. A payment confirmation
          email is a receipt of the provider event, not a GST tax invoice.
        </p>
      </LegalSection>

      <LegalSection title="Storage, retention, and logs">
        <p>
          Account, lead, call, appointment, campaign, and billing records are
          stored in MongoDB Atlas for the production deployment hosted on
          Render. The owner-approved intended periods are 365 days for leads,
          call metadata, and transcripts, and 90 days for application logs.
          The application defaults match those periods. The scheduled
          retention job does not delete anything unless{" "}
          <code>RETENTION_JOB_ENABLED</code> is exactly true and an external
          scheduler calls it. That switch is off. This draft does not claim
          that those periods are being enforced automatically.
        </p>
        <p>
          When that job is later enabled, the code can anonymize a lead,
          clear a stored transcript, and redact selected finished-call fields
          after 365 days, and it can delete rate-limit records after 90 days.
          It does not delete Render host logs, provider logs, or a log line
          that lives outside the rate-limit collection. Call recording stays
          off. A recording-URL cleanup of 90 days exists in that same disabled
          job and is not an approved recording-retention commitment. The job
          has not been enabled, and it has not had a separate approved dry run.
        </p>
        <p>
          These records are kept even when a retention pass or a workspace
          deletion runs: billing and other financial records a law requires,
          records kept to prevent fraud, consent evidence, do-not-call and
          phone-suppression records, opt-out requests, and privacy audit
          records. Deleting the Smartcall workspace does not by itself delete
          the copy a provider already holds.
        </p>
        <p>
          Security and operational logs are written so the operator can
          diagnose failures. The application is written to redact passwords,
          tokens, phone numbers, transcripts, and email addresses from those
          logs. This notice does not claim that every log line has been
          independently audited.
        </p>
      </LegalSection>

      <LegalSection title="Access, correction, deletion, and opt-out">
        <p>
          A business user can review and update lead consent in the
          dashboard. The workspace owner can delete that workspace from
          Settings after entering the current password, typing the business
          name, and checking a confirmation box. The deletion removes that
          workspace only. Recordings are submitted for provider deletion.
          Do-not-call suppressions, opt-out requests, and privacy audit
          records are kept. A person whose number is called, or a user who
          wants access or correction, can also write to <a href="mailto:info@smartcall.in">info@smartcall.in</a>.
        </p>
        <p>
          A signed-in owner proves identity for workspace deletion by
          entering the current password and typing the business name exactly.
          When that check passes and the payment provider confirms that
          charging has stopped, the application deletes that workspace
          immediately. It does not wait 30 days. If the provider does not
          confirm that charging has stopped, the workspace is not deleted.
        </p>
        <p>
          A request that arrives by email is different. The intended handling
          is that the operator first checks that the requester controls the
          account email or the phone number, and then completes the requested
          access, correction, or deletion within 30 days after that check.
          There is no automated tracker and no scheduled job that measures or
          enforces those 30 days. Consent evidence, do-not-call flags, phone
          suppression records, privacy audit records, and records a law
          requires to be kept are not deleted. A recording deletion is
          submitted to the calling provider separately. Clearing the copy in
          Smartcall does not confirm that Vapi, Razorpay, Resend, OpenAI, or
          Telegram has deleted its own copy.
        </p>
      </LegalSection>

      <LegalSection title="Complaints">
        <p>
          Write to <a href="mailto:info@smartcall.in">info@smartcall.in</a>. Devesh Kumar, Proprietor and Grievance
          Officer, receives privacy, billing, unwanted calling, cancellation,
          and service complaints at that address. Smartcall aims to
          acknowledge a complaint within 24 hours and to resolve it within 15
          days. A stricter statutory deadline, where one applies, is followed
          instead. There is no automated complaint number or tracking system.
          This target is an operational intention. It is not enforced by the
          application.
        </p>
      </LegalSection>

      <LegalSection title="Service providers">
        <p>Active for the production deployment described by this draft:</p>
        <ul>
          <li>Render hosts the application.</li>
          <li>MongoDB Atlas stores the application database.</li>
          <li>Resend sends account, password-reset, and support email.</li>
          <li>
            Vapi places the call and can return the transcript, duration, and
            call result.
          </li>
          <li>
            Razorpay hosts checkout and remains in test mode. Live mode is
            not enabled.
          </li>
        </ul>
        <p>Used only when that feature is switched on:</p>
        <ul>
          <li>
            OpenAI receives a transcript to write a summary only when an API
            key is configured.
          </li>
          <li>
            Telegram receives operational alerts for the operator when alerts
            are enabled. Those alerts are not messages to customers or leads
            and are not marketing.
          </li>
        </ul>
        <p>Not active production services:</p>
        <ul>
          <li>
            Cashfree Payment Gateway and Subscriptions activation requests are
            under review. Cashfree does not process Smartcall payments.
          </li>
          <li>Exotel is not used to place calls.</li>
          <li>
            Meta WhatsApp is not an active production service. A sending
            function exists in the code and does not run unless it is
            separately enabled. If it is enabled later, a message still
            requires WhatsApp consent and is not sent when the lead is marked
            do-not-call or opted out.
          </li>
        </ul>
        <p>
          This notice does not claim a certification, an independent audit, or
          a regulatory approval.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
