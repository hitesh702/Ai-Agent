import type { Metadata } from "next";
import Link from "next/link";
import {
  BUSINESS_ADDRESS,
  BUSINESS_EMAIL,
  OwnershipStatement,
} from "@/component/legal/BusinessIdentity";
import "./about.css";

export const metadata: Metadata = {
  title: "About Us — Smartcall",
  description:
    "Smartcall is owned and operated by Devesh Kumar, Sole Proprietor.",
};

export default function AboutPage() {
  return (
    <main className="about-page">
      <nav className="about-nav">
        <div className="about-nav-inner">
          <Link href="/" className="about-logo">
            <span className="about-logo-icon">C</span>
            <span>
              Smart<span>call</span>
            </span>
          </Link>
          <div className="about-nav-links">
            <Link href="/">Home</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/support">Support</Link>
            <Link href="/login">Login</Link>
          </div>
        </div>
      </nav>

      <article className="about-article">
        <p className="about-eyebrow">ABOUT US</p>
        <h1>About Smartcall</h1>
        <OwnershipStatement className="about-ownership" />
        <p>
          Smartcall is a business-to-business subscription service for AI
          voice calling, published at{" "}
          <a href="https://smartcall.in">https://smartcall.in</a>. An eligible
          business can upload leads, configure an AI voice agent, and place
          outbound calls.
        </p>
        <h2>Legal business information</h2>
        <p>
          Proprietor: Devesh Kumar. The business structure is a sole
          proprietorship. This page does not claim that the proprietorship
          has been registered with a government authority, that a company has
          been incorporated, or that GST registration has been completed. No
          GSTIN is displayed because GST is not registered. This page does
          not claim approval by a payment provider.
        </p>
        <p>Business address: {BUSINESS_ADDRESS}.</p>
        <p>
          Email: <a href={`mailto:${BUSINESS_EMAIL}`}>{BUSINESS_EMAIL}</a>
        </p>
        <p>
          The <Link href="/privacy">Privacy Policy</Link>,{" "}
          <Link href="/terms">Terms</Link>, and{" "}
          <Link href="/refund">Refund Policy</Link> are drafts. They are not
          published policies until legal review is complete, the written
          commitments are operationally supported, an effective date is
          approved, and the owner authorizes publication.
        </p>
        <p>
          <Link href="/contact" className="about-contact">
            Contact Smartcall
          </Link>
        </p>
      </article>

      <footer className="about-footer">
        <OwnershipStatement className="about-ownership" />
        <p>© {new Date().getFullYear()} Smartcall. All rights reserved.</p>
        <nav aria-label="Company">
          <Link href="/contact">Contact</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/refund">Refunds</Link>
          <Link href="/support">Support</Link>
        </nav>
      </footer>
    </main>
  );
}
