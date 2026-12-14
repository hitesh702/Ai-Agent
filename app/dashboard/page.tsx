import { Suspense } from "react";
import { unstable_rethrow } from "next/navigation";
import { Dashboard } from "@/component/dashboard/Dashboard";
import type { DashboardData } from "@/component/dashboard/types";
import { getDashboardData } from "@/lib/dashboard/metrics";
import { getCurrentWorkspace } from "@/lib/workspace";

export default function DashboardPage() {
  return (
    <Suspense fallback={<Dashboard data={null} loading />}>
      <DashboardSection />
    </Suspense>
  );
}

async function DashboardSection() {
  let data: DashboardData | null = null;
  let loadError: string | null = null;
  try {
    const { business } = await getCurrentWorkspace();
    data = await getDashboardData(business.id);
  } catch (error) {
    unstable_rethrow(error);
    console.error(
      "[dashboard] failed to load",
      error instanceof Error ? error.name : "unknown",
    );
    loadError = "Could not load your dashboard. Your numbers were not replaced with sample data.";
  }
  if (loadError || !data) {
    return (
      <Dashboard
        data={null}
        error={loadError ?? "Could not load your dashboard. Your numbers were not replaced with sample data."}
      />
    );
  }
  return <Dashboard data={data} />;
}
