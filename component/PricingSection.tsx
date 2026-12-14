import Link from "next/link";
import {
  featureLabel,
  formatPlanLimit,
  formatPlanPrice,
  listPlans,
} from "@/lib/billing/plans";
import "./PricingSection.css";

const COPY = {
  STARTER: {
    title: "For small teams",
    description: "Start automating your first customer conversations.",
    button: "Get Started",
    href: "/register",
  },
  GROWTH: {
    title: "For growing businesses",
    description: "More conversations, leads and follow-up workflows.",
    button: "Get Started",
    href: "/register",
  },
  BUSINESS: {
    title: "For a custom rollout",
    description: "Custom pricing and usage. Contact sales. No automatic checkout.",
    button: "Contact Sales",
    href: "/contact",
  },
} as const;

export default function PricingSection() {
  return (
    <section className="pricing" id="pricing">
      <div className="section-shell">
        <div className="section-heading">
          <p className="section-eyebrow">SIMPLE PLANS</p>
          <h2>Start small. Scale your conversations.</h2>
          <p>Monthly prices in INR. Business is quoted separately and is not charged at checkout.</p>
        </div>

        <div className="pricing-grid">
          {listPlans().map((plan) => {
            const copy = COPY[plan.plan];
            return (
              <article
                className={`pricing-card${plan.plan === "GROWTH" ? " pricing-featured" : ""}`}
                key={plan.plan}
              >
                {plan.plan === "GROWTH" ? <span className="pricing-badge">GROWING TEAMS</span> : null}
                <p className="pricing-label">{plan.plan}</p>
                <h3>{copy.title}</h3>
                <p className="pricing-price">
                  {formatPlanPrice(plan.monthlyPrice)}
                  {plan.monthlyPrice !== null ? <small>/month</small> : null}
                </p>
                <p>{copy.description}</p>
                <ul className="pricing-limits">
                  <li>{formatPlanLimit(plan.includedMinutes)} calling minutes</li>
                  <li>{formatPlanLimit(plan.includedLeads)} leads</li>
                  <li>{formatPlanLimit(plan.includedAgents)} AI agents</li>
                </ul>
                <ul className="pricing-features">
                  {plan.features.map((feature) => (
                    <li key={feature}>{featureLabel(feature)}</li>
                  ))}
                </ul>
                <Link href={copy.href} className="pricing-button">
                  {copy.button}
                </Link>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
