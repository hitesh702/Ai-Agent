import Link from "next/link";
import SubscriptionButton from "@/component/billing/SubscriptionButton"
import { CancelSubscriptionForm, RefundRequestForm } from "@/component/billing/BillingAdminForms";
import { listRefundRequests } from "@/lib/billing/refunds";
import {
  featureLabel,
  formatPlanLimit,
  formatPlanPrice,
  getPlan,
  listPlans,
  planHasFeature,
  planLabel,
  type PlanFeature,
} from "@/lib/billing/plans";
import { getUsageForBusiness } from "@/lib/billing/usage";
import { getCurrentWorkspace } from "@/lib/workspace";
import "../calls.css";
import "./billing.css";

function formatDate(date: Date, timeZone: string) {
  return date.toLocaleDateString("en-IN", { timeZone, day: "numeric", month: "short", year: "numeric" });
}

function percentUsed(used: number, limit: number | null) {
  if (limit === null || limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

function UsageCard({ label, used, limit }: { label: string; used: number; limit?: number | null }) {
  const hasLimit = limit !== undefined;
  const percent = hasLimit ? percentUsed(used, limit) : 0;
  return (
    <div className="dash-stat">
      <span>{label}</span>
      <strong>
        {used.toLocaleString("en-IN")}
        {hasLimit ? <small> / {formatPlanLimit(limit)}</small> : null}
      </strong>
      {hasLimit && limit !== null ? (
        <div
          className={`billing-meter${percent >= 100 ? " is-full" : percent >= 80 ? " is-high" : ""}`}
          role="progressbar"
          aria-label={`${label} used`}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div style={{ width: `${percent}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export default async function BillingPage() {
 const { business } = await getCurrentWorkspace();

const usage = await getUsageForBusiness(business.id);
const subscription = usage.subscription;
const refunds = await listRefundRequests(business.id);
  const lastDay = new Date(usage.periodEnd.getTime() - 1);

  return (
    <>
      <header className="dash-header">
        <h1>Billing</h1>
        <p>Plan and usage for {business.name}.</p>
      </header>

      <section className="dash-panel billing-current">
        <div>
          <span className="billing-eyebrow">Current Plan</span>
          <h2>{subscription?.plan ? planLabel(subscription.plan) : "No plan"}</h2>
          <p>
            {subscription
              ? `Subscription status: ${
                  subscription.status === "ACTIVE" && !subscription.isActive
                    ? "expired"
                    : subscription.status.replaceAll("_", " ").toLowerCase()
                }`
              : "Choose Starter or Growth and pay with Razorpay to unlock calling minutes and leads."}
          </p>
        </div>
        <p className="billing-period">
          Billing period: {formatDate(usage.periodStart, business.timezone)} –{" "}
          {formatDate(lastDay, business.timezone)}
        </p>
      </section>

      <h2 className="billing-section-title">Usage</h2>
      <div className="dash-grid billing-usage-grid">
        <UsageCard label="Voice Minutes" used={usage.minutesUsed} limit={usage.includedMinutes} />
        <UsageCard label="Leads" used={usage.leadsUsed} limit={usage.includedLeads} />
        <UsageCard label="AI agents" used={usage.agentsUsed} limit={usage.includedAgents} />
        <UsageCard label="Calls" used={usage.callsUsed} />
      </div>

      {usage.plan === "STARTER" ? (
        <section className="dash-panel billing-locked">
          <h2>Growth features</h2>
          <p>These stay locked on Starter. Existing records remain available.</p>
          <ul>
            {getPlan("GROWTH").features.filter((feature) => !planHasFeature("STARTER", feature)).map((feature) => (
              <li key={feature}>{featureLabel(feature)}</li>
            ))}
          </ul>
          <a href="#growth-plan" className="billing-subscribe-btn">Upgrade to Growth</a>
        </section>
      ) : null}

      {subscription?.canRequestCancellation && subscription.cancellationStatus !== "uncertain" ? (
        <section className="dash-panel">
          <h2>Cancellation</h2>
          <CancelSubscriptionForm effectiveAt={null} />
        </section>
      ) : null}
      {subscription?.cancellationStatus === "accepted" && subscription.cancellationEffectiveAt ? (
        <section className="dash-panel">
          <h2>Cancellation</h2>
          <p>
            Cancellation is accepted. Paid access continues until{" "}
            {formatDate(subscription.cancellationEffectiveAt, business.timezone)}.
            Renewal after that time is not extended by a later charge.
          </p>
        </section>
      ) : null}
      {subscription?.cancellationStatus === "uncertain" ? (
        <section className="dash-panel">
          <h2>Cancellation</h2>
          <p>The last cancellation attempt was not confirmed by the provider. Submit it again to check.</p>
          <CancelSubscriptionForm effectiveAt={null} />
        </section>
      ) : null}

      <section className="dash-panel">
        <h2>Refund review</h2>
        <RefundRequestForm />
        {refunds.length ? (
          <ul>
            {refunds.map((refund) => (
              <li key={refund.id}>
                {refund.reason.replaceAll("_", " ")} · ₹{(refund.amountPaise / 100).toLocaleString("en-IN")} · {refund.status.toLowerCase()}
              </li>
            ))}
          </ul>
        ) : (
          <p>No refund requests yet.</p>
        )}
      </section>

      <h2 className="billing-section-title">Plans</h2>
      <div className="billing-plans">
        {listPlans().map((plan) => {
          const isCurrent = usage.hasActiveSubscription && plan.plan === usage.plan;
          const locked = usage.plan === "STARTER"
            ? plan.features.filter((feature: PlanFeature) => !planHasFeature("STARTER", feature))
            : [];
          return (
            <article id={plan.plan === "GROWTH" ? "growth-plan" : undefined} key={plan.plan} className={`billing-plan${isCurrent ? " is-current" : ""}`}>
             <div className="billing-plan-head">
  <h3>{plan.plan}</h3>

  {isCurrent ? (
    <span className="billing-badge">Current plan</span>
  ) : plan.plan === "GROWTH" ? (
    <span className="billing-popular-badge">Most Popular</span>
  ) : null}
</div>
              <p className="billing-price">
                {formatPlanPrice(plan.monthlyPrice)}
                {plan.monthlyPrice !== null ? <small>/month</small> : null}
              </p>
              <dl className="billing-limits">
                <div>
                  <dt>Included minutes</dt>
                  <dd>{formatPlanLimit(plan.includedMinutes)}</dd>
                </div>
                <div>
                  <dt>Included leads</dt>
                  <dd>{formatPlanLimit(plan.includedLeads)}</dd>
                </div>
                <div>
                  <dt>AI agents</dt>
                  <dd>{formatPlanLimit(plan.includedAgents)}</dd>
                </div>
              </dl>
              <ul className="billing-features">
                {plan.features.map((feature) => (
                  <li key={feature} className={locked.includes(feature) ? "is-locked" : undefined}>
                    {featureLabel(feature)}
                    {locked.includes(feature) ? <span> Growth</span> : null}
                  </li>
                ))}
              </ul>
              <SubscriptionButton
  plan={plan.plan}
  isCurrent={isCurrent}
  isCustom={plan.monthlyPrice === null}
/>
            </article>
          );
        })}
      </div>

    
      <div className="dash-panel-actions">
        <Link href="/dashboard/settings" className="primary-btn">
          Back to settings
        </Link>
      </div>
    </>
  );
}
