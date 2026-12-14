"use client";

import { useActionState } from "react";
import { submitContactAction, type ContactState } from "@/lib/contact/actions";

const initial: ContactState = {};

export function ContactForm() {
  const [state, action, pending] = useActionState(submitContactAction, initial);

  if (state.sent) {
    return <p>Your message was sent to the Smartcall inbox. We will reply by email.</p>;
  }

  return (
    <form className="contact-form" action={action}>
      <div className="contact-form-row">
        <label>
          Full Name
          <input type="text" name="name" placeholder="Enter your full name" required />
        </label>
        <label>
          Email Address
          <input type="email" name="email" placeholder="you@example.com" required />
        </label>
      </div>
      <label>
        Subject
        <select name="subject" required defaultValue="">
          <option value="" disabled>
            Select an enquiry type
          </option>
          <option value="General Enquiry">General Enquiry</option>
          <option value="Product Demo">Product Demo</option>
          <option value="Pricing">Pricing</option>
          <option value="Technical Support">Technical Support</option>
          <option value="Business Partnership">Business Partnership</option>
          <option value="Other">Other</option>
        </select>
      </label>
      <label>
        Your Message
        <textarea name="message" rows={6} placeholder="Tell us how we can help..." required />
      </label>
      {state.error ? <p className="form-error">{state.error}</p> : null}
      <button type="submit" className="contact-submit-btn" disabled={pending}>
        {pending ? "Sending..." : "Send Message"} <span>→</span>
      </button>
      <p className="contact-form-note">
        This form is delivered by the server to info@smartcall.in. It does not open your mail app.
      </p>
    </form>
  );
}
