
import Link from "next/link";
import { ContactForm } from "@/component/contact/ContactForm";
import {
  BUSINESS_ADDRESS,
  BUSINESS_EMAIL,
  OwnershipStatement,
} from "@/component/legal/BusinessIdentity";
import "./contact.css";

const contactOptions = [
  {
    icon: "✉",
    title: "Email Us",
    description: "For general enquiries and assistance.",
    value: "info@smartcall.in",
    href: "mailto:info@smartcall.in",
  },
  {
    icon: "◎",
    title: "Product Support",
    description: "Need help using Smartcall?",
    value: "Visit Support Center",
    href: "/support",
  },
  {
    icon: "◇",
    title: "Business Enquiries",
    description: "Interested in using Smartcall for your business?",
    value: "Contact our team",
    href: "mailto:info@smartcall.in?subject=Business%20Enquiry",
  },
];

export default function ContactPage() {
  return (
    <main className="contact-page">
      <nav className="contact-nav">
        <div className="contact-nav-inner">
          <Link href="/" className="contact-logo">
            <span className="contact-logo-icon">C</span>
            <span>Smart<span>call</span></span>
          </Link>

          <div className="contact-nav-links">
            <Link href="/">Home</Link>
            <Link href="/about">About</Link>
            <Link href="/support">Support</Link>
            <Link href="/login">Login</Link>
          </div>
        </div>
      </nav>

      <section className="contact-hero">
        <div className="contact-hero-glow" />

        <div className="contact-hero-content">
          <span className="contact-eyebrow">
            LET&apos;S CONNECT
          </span>

          <h1>
            Let&apos;s talk about
            <br />
            <span>your business.</span>
          </h1>

          <p>
            Have a question, need a product demonstration,
            or want to explore how Smartcall can help your business?
            We&apos;d love to hear from you.
          </p>
        </div>
      </section>

      <section className="contact-main">
        <div className="contact-info">
          <span className="contact-label">GET IN TOUCH</span>

          <h2>We&apos;d love to hear from you.</h2>

          <p className="contact-info-description">
            Whether you have a question about our product,
            pricing or business solutions, our team is ready
            to help.
          </p>

          <div className="contact-options">
            {contactOptions.map((option) => (
              <a
                href={option.href}
                key={option.title}
                className="contact-option"
              >
                <span className="contact-option-icon">
                  {option.icon}
                </span>

                <span className="contact-option-content">
                  <strong>{option.title}</strong>
                  <small>{option.description}</small>
                  <span className="contact-option-value">
                    {option.value} →
                  </span>
                </span>
              </a>
            ))}
          </div>

          <div className="contact-location">
            <span>⌖</span>
            <div>
              <strong>Our location</strong>
              <p>
                Devesh Kumar, Proprietor and Grievance Officer. Near
                Dwarkadhish Temple, Ghanchiwara, Pindwara, Rajasthan – 307022,
                India. Privacy, billing, and complaints:{" "}
                <a href="mailto:info@smartcall.in">info@smartcall.in</a>.
              </p>
            </div>
          </div>
        </div>

        <div className="contact-form-card">
          <div className="contact-form-heading">
            <span className="contact-label">SEND A MESSAGE</span>
            <h2>How can we help?</h2>
            <p>Fill in the details below and tell us about your enquiry.</p>
          </div>

          <ContactForm />
        </div>
      </section>

      <section className="contact-legal" aria-labelledby="legal-business-info">
        <div className="contact-legal-card">
          <span className="contact-label">BUSINESS</span>
          <h2 id="legal-business-info">Legal Business Information</h2>
          <OwnershipStatement />
          <p>
            Proprietor: Devesh Kumar. Smartcall is a sole proprietorship.
            This page does not claim government registration of that
            proprietorship, GST registration, or approval by a payment
            provider.
          </p>
          <p>Business address: {BUSINESS_ADDRESS}.</p>
          <p>
            Email:{" "}
            <a href={`mailto:${BUSINESS_EMAIL}`}>{BUSINESS_EMAIL}</a>
          </p>
        </div>
      </section>

      <section className="contact-bottom">
        <h2>Looking for product assistance?</h2>
        <p>
          Visit our Support Center for help with your Smartcall account
          and product questions.
        </p>
        <Link href="/support" className="contact-support-btn">
          Visit Support Center →
        </Link>
      </section>

      <footer className="contact-footer">
        <div className="contact-footer-inner">
          <Link href="/" className="contact-logo">
            <span className="contact-logo-icon">C</span>
            <span>Smart<span>call</span></span>
          </Link>

          <div className="contact-footer-copy">
            <OwnershipStatement className="contact-ownership" />
            <p>© {new Date().getFullYear()} Smartcall. All rights reserved.</p>
          </div>

          <div>
            <Link href="/about">About</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/refund">Refunds</Link>
            <Link href="/support">Support</Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
