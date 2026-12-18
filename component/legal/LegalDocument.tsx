import Link from "next/link";
import type { ReactNode } from "react";
import { OwnershipStatement } from "@/component/legal/BusinessIdentity";
import "./legal.css";

const LINKS = [
  { href: "/about", label: "About" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/refund", label: "Refunds" },
  { href: "/support", label: "Support" },
];

export function LegalDocument({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main className="legal-page">
      <nav className="legal-nav">
        <div className="legal-nav-inner">
          <Link href="/" className="legal-logo">
            <span className="legal-logo-icon">S</span>
            <span>
              Smart<span>call</span>
            </span>
          </Link>
          <Link href="/" className="legal-home">
            Back to Home
          </Link>
        </div>
      </nav>

      <article className="legal-article">
        <p className="legal-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="legal-lead">{description}</p>
        <p className="legal-draft" role="note">
          Draft for business and legal review. This page describes how the
          Smartcall application behaves today and the commitments the owner
          intends to make. It is not a legal opinion, and it has not been
          approved by a lawyer. It is not a published policy until legal
          review is complete, the commitments are operationally supported, an
          effective date is approved, and the owner authorizes publication.
        </p>
        <p className="legal-updated">
          Draft revised: 18 December 2026. This revision date is not an
          effective date. The effective date is pending approval and has not
          been set.
        </p>
        {children}
      </article>

      <footer className="legal-footer">
        <OwnershipStatement className="legal-ownership" />
        <div className="legal-footer-bar">
        <p>© {new Date().getFullYear()} Smartcall. All rights reserved.</p>
        <nav aria-label="Legal">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
        </nav>
        </div>
      </footer>
    </main>
  );
}

export function LegalSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
