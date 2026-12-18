
import Link from "next/link";
import localFont from "next/font/local";
import "./support.css";

const poppins = localFont({
  src: [
    { path: "../fonts/poppins/Poppins-Regular.ttf", weight: "400", style: "normal" },
    { path: "../fonts/poppins/Poppins-Medium.ttf", weight: "500", style: "normal" },
    { path: "../fonts/poppins/Poppins-SemiBold.ttf", weight: "600", style: "normal" },
    { path: "../fonts/poppins/Poppins-Bold.ttf", weight: "700", style: "normal" },
    { path: "../fonts/poppins/Poppins-ExtraBold.ttf", weight: "800", style: "normal" },
  ],
  display: "swap",
});

const topics = [
  {
    number: "01",
    icon: "◈",
    title: "Account & Login",
    description:
      "Get help with registration, login, password reset and account settings.",
  },
  {
    number: "02",
    icon: "◎",
    title: "AI Calling",
    description:
      "Questions about AI calls, voice conversations and call results.",
  },
  {
    number: "03",
    icon: "◇",
    title: "Billing & Plans",
    description:
      "Get assistance with subscriptions, payments and plan details.",
  },
  {
    number: "04",
    icon: "⌘",
    title: "Technical Support",
    description:
      "Report technical problems, errors or unexpected behaviour.",
  },
];

const faqs = [
  {
    question: "How can I contact Smartcall support?",
    answer:
      "You can contact our support team by emailing info@smartcall.in.",
  },
  {
    question: "I forgot my password. What should I do?",
    answer:
      "Visit the login page and select Forgot Password to request a password reset link.",
  },
  {
    question: "How can I get help with AI calling?",
    answer:
      "Email our support team with the issue and relevant call details so we can investigate.",
  },
  {
    question: "Where can I find pricing information?",
    answer:
      "Visit the pricing section on our homepage to see the available Smartcall plans.",
  },
  {
    question: "Can I request a product demonstration?",
    answer:
      "Yes. Visit our contact page to enquire about a Smartcall product demonstration.",
  },
  {
    question: "How do I make a privacy or grievance request?",
    answer:
      "Email info@smartcall.in. The Privacy Policy is still a draft. The grievance officer's name and role are not published yet.",
  },
];

export default function SupportPage() {
  return (
    <main className={`${poppins.className} support-page`}>
     
<nav className="support-nav">
  <div className="support-nav-inner">

    {/* Smartcall Logo */}
    <Link href="/" className="support-logo">
      <span className="support-logo-icon">C</span>
      <span>
        Call<span className="support-blue">AI</span>
      </span>
    </Link>

    {/* Back to Home Button */}
    <Link href="/" className="support-home-btn">
      <span className="home-btn-icon">⌂</span>
      <span>Back to Home</span>
      <span className="home-btn-arrow">→</span>
    </Link>

  </div>
</nav>


      <section className="support-hero">
        <div className="support-glow support-glow-one" />
        <div className="support-glow support-glow-two" />

        <div className="support-hero-content">
          <div className="support-eyebrow">
            <span className="support-status-dot" />
            CALLAI HELP CENTER
          </div>

          <h1>
            We&apos;re here to
            <br />
            <span>help you succeed.</span>
          </h1>

          <p>
            Have a question or need assistance? Find answers,
            explore helpful resources, or get in touch with
            our support team.
          </p>

          <a
            href="mailto:info@smartcall.in?subject=Smartcall%20Support%20Request"
            className="support-primary-btn"
          >
            Contact Support <span>→</span>
          </a>

          <div className="support-email">
            Email us at{" "}
            <a href="mailto:info@smartcall.in">
              info@smartcall.in
            </a>
          </div>
        </div>

        <div className="support-hero-decoration">
          <span>AI</span>
          <div className="support-decoration-line" />
          <span>24/7</span>
        </div>
      </section>

      <section className="support-topics">
        <div className="support-section-heading">
          <span className="support-section-label">HOW CAN WE HELP?</span>
          <h2>Explore support topics</h2>
          <p>
            Choose a category to get assistance with your Smartcall experience.
          </p>
        </div>

        <div className="support-topics-grid">
          {topics.map((topic) => (
            <a
              key={topic.number}
              href={`mailto:info@smartcall.in?subject=${encodeURIComponent(
                topic.title + " Support"
              )}`}
              className="support-topic-card"
            >
              <div className="support-card-top">
                <span className="support-topic-icon">{topic.icon}</span>
                <span className="support-topic-number">{topic.number}</span>
              </div>

              <h3>{topic.title}</h3>
              <p>{topic.description}</p>

              <span className="support-card-link">
                Get assistance <span>→</span>
              </span>
            </a>
          ))}
        </div>
      </section>

      <section className="support-faq">
        <div className="support-faq-inner">
          <div className="support-section-heading">
            <span className="support-section-label">GOT QUESTIONS?</span>
            <h2>Frequently asked questions</h2>
            <p>
              Quick answers to common questions about Smartcall.
            </p>
          </div>

          <div className="support-faq-list">
            {faqs.map((faq, index) => (
              <details className="support-faq-item" key={index}>
                <summary>
                  <span>{faq.question}</span>
                  <span className="support-faq-plus">+</span>
                </summary>
                <p>{faq.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="support-contact-section">
        <div className="support-contact-box">
          <div className="support-contact-icon">✉</div>

          <span className="support-section-label">
            STILL NEED HELP?
          </span>

          <h2>Let&apos;s solve it together.</h2>

          <p>
            Our support team is ready to hear from you.
            Send us your question and tell us how we can help.
          </p>

          <a
            href="mailto:info@smartcall.in?subject=Smartcall%20Support%20Request"
            className="support-primary-btn"
          >
            Email Our Team <span>→</span>
          </a>
        </div>
      </section>

      <footer className="support-footer">
        <div className="support-footer-inner">
          <Link href="/" className="support-logo">
            <span className="support-logo-icon">C</span>
            <span>Call<span className="support-blue">AI</span></span>
          </Link>

          <p>
            © {new Date().getFullYear()} Smartcall. All rights reserved.
          </p>

          <div className="support-footer-links">
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/refund">Refunds</Link>
            <Link href="/">Home</Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
