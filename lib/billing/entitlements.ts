import { ApiError } from "@/lib/api/http";
import { featureLabel, planHasFeature, type PlanFeature } from "@/lib/billing/plans";
import { getUsageForBusiness } from "@/lib/billing/usage";

export function featureUpgradeMessage(feature: PlanFeature): string {
  return `${featureLabel(feature)} is included with Growth. Upgrade to use it.`;
}

/** Active plan for this business. A missing or expired subscription has no features. */
export async function businessHasFeature(businessId: string, feature: PlanFeature): Promise<boolean> {
  const usage = await getUsageForBusiness(businessId);
  return planHasFeature(usage.plan, feature);
}

/**
 * Block a Growth feature without deleting existing records.
 * The check uses only the signed-in business id the caller already resolved.
 */
export async function requirePlanFeature(businessId: string, feature: PlanFeature): Promise<void> {
  if (await businessHasFeature(businessId, feature)) return;
  throw new ApiError(402, featureUpgradeMessage(feature));
}
