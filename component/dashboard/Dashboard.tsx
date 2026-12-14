"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { CallDetailsDrawer } from "./CallDetailsDrawer";
import { DashboardHeader } from "./DashboardHeader";
import { RecentCalls } from "./RecentCalls";
import { StatsGrid } from "./StatsGrid";
import type { DashboardData, RecentCallRow } from "./types";
import "./dashboard.css";

type Props = {
  data: DashboardData | null;
  loading?: boolean;
  error?: string | null;
};

export function Dashboard({ data, loading = false, error = null }: Props) {
  const router = useRouter();
  const [selected, setSelected] = useState<RecentCallRow | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleView = useCallback((call: RecentCallRow) => {
    setSelected(call);
    setDrawerOpen(true);
  }, []);

  const handleClose = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  if (loading || !data) {
    return (
      <div className="saas-dashboard">
        <DashboardHeader />
        <div
          className="saas-empty"
          role={error ? "alert" : "status"}
          aria-busy={loading || undefined}
        >
          <p>
            {error ?? "Loading your dashboard…"}
          </p>
          {error ? (
            <button
              type="button"
              className="saas-view-btn"
              onClick={() => router.refresh()}
            >
              Try again
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="saas-dashboard">
      <DashboardHeader />
      <StatsGrid stats={data.stats} />
      <RecentCalls calls={data.recentCalls} onView={handleView} />
      <CallDetailsDrawer
        call={selected}
        open={drawerOpen}
        onClose={handleClose}
      />
    </div>
  );
}
