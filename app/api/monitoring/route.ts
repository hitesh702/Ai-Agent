import { NextResponse } from "next/server";
import { buildHealthReport } from "@/lib/logging/health";
import { monitor } from "@/lib/logging/monitoring";
import { withRequestLogger } from "@/lib/logging/request-logger";
import { connectMongoDB } from "@/lib/mongodb";

/** Ping only. Failures stay "down" and are not copied into the response. */
async function pingDatabase(): Promise<void> {
  const connection = await connectMongoDB();
  const db = connection.connection.db;
  if (!db) throw new Error("unavailable");
  await db.command({ ping: 1 });
}

export async function GET(request: Request) {
  return withRequestLogger(request, async () => {
    const report = await buildHealthReport(() => pingDatabase(), 2_000);
    const checkedAt = new Date().toISOString();
    monitor.event("monitoring.health_check", {
      application: report.application,
      database: report.database,
      checkedAt,
    });
    return NextResponse.json(
      {
        application: report.application,
        database: report.database,
        checkedAt,
      },
      { status: report.database === "up" ? 200 : 503 },
    );
  });
}
