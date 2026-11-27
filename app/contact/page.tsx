
import Link from "next/link";
import "./contact.css";

const contactOptions = [
  {
    icon: "✉",
    title: "Email Us",
    description: "For general enquiries and assistance.",
    value: "support@callai.com",
    href: "mailto:support@callai.com",
  },
  {
    icon: "◎",
    title: "Product Support",
    description: "Need help using CallAI?",
    value: "Visit Support Center",
    href: "/support",
  },
  {
    icon: "◇",
    title: "Business Enquiries",
    description: "Interested in using CallAI for your business?",
    value: "Contact our team",
    href: "mailto:support@callai.com?subject=Business%20Enquiry",
  },
];

export default function ContactPage() {
  return (
    <main className="contact-page">
      <nav className="contact-nav">
        <div className="contact-nav-inner">
          <Link href="/" className="contact-logo">
            <span className="contact-logo-icon">C</span>
            <span>Call<span>AI</span></span>
          </Link>

          <div className="contact-nav-links">
            <Link href="/">Home</Link>
            <Link href="/support">Support</Link>
            <Link href="/login">Login</Link>
          </div>
        </div>
      </nav>

      <section className="contact-hero">
        <div className="contact-hero-glow" />

        <div className="contact-hero-content">
          <span className="contact-eyebrow">
            LET'S CONNECT
          </span>

          <h1>
            Let's talk about
            <br />
            <span>your business.</span>
          </h1>

          <p>
            Have a question, need a product demonstration,
            or want to explore how CallAI can help your business?
            We'd love to hear from you.
          </p>
        </div>
      </section>

      <section className="contact-main">
        <div className="contact-info">
          <span className="contact-label">GET IN TOUCH</span>

          <h2>We'd love to hear from you.</h2>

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
              <strong>Our Location</strong>
              <p>Jaipur, India</p>
            </div>
          </div>
        </div>

        <div className="contact-form-card">
          <div className="contact-form-heading">
            <span className="contact-label">SEND A MESSAGE</span>
            <h2>How can we help?</h2>
            <p>Fill in the details below and tell us about your enquiry.</p>
          </div>

          <form
            className="contact-form"
            action="mailto:support@callai.com"
            method="post"
            encType="text/plain"
          >
            <div className="contact-form-row">
              <label>
                Full Name
                <input
                  type="text"
                  name="name"
                  placeholder="Enter your full name"
                  required
                />
              </label>

              <label>
                Email Address
                <input
                  type="email"
                  name="email"
                  placeholder="you@example.com"
                  required
                />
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
              <textarea
                name="message"
                rows={6}
                placeholder="Tell us how we can help..."
                required
              />
            </label>

            <button type="submit" className="contact-submit-btn">
              Send Message <span>→</span>
            </button>

            <p className="contact-form-note">
              Your email application may open to send this message.
            </p>
          </form>
        </div>
      </section>

      <section className="contact-bottom">
        <h2>Looking for product assistance?</h2>
        <p>
          Visit our Support Center for help with your CallAI account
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
            <span>Call<span>AI</span></span>
          </Link>

          <p>© {new Date().getFullYear()} CallAI. All rights reserved.</p>

          <div>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/support">Support</Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
