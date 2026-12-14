import { AnalyticsDashboard } from "@/component/AnalyticsDashboard";
import { getAnalytics } from "@/lib/analytics/analytics";
import { planHasFeature } from "@/lib/billing/plans";
import { getUsageForBusiness } from "@/lib/billing/usage";
import { getCurrentWorkspace } from "@/lib/workspace";
import "../../auth.css";
import "../calls.css";
import "./analytics.css";

export default async function AnalyticsPage() {
  const { business } = await getCurrentWorkspace();
  const [initial, usage] = await Promise.all([
    getAnalytics(business.id, { range: "today" }),
    getUsageForBusiness(business.id),
  ]);

  return (
    <>
      <header className="dash-header">
        <h1>Analytics</h1>
        <p>Leads, calls, follow-ups and appointments for {business.name}.</p>
      </header>

      <AnalyticsDashboard initial={initial} advanced={planHasFeature(usage.plan, "advanced_analytics")} />
    </>
  );
}
