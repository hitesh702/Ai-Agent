
import { NextResponse } from "next/server";
import { monitor } from "@/lib/logging/monitoring";
import { withRequestLogger } from "@/lib/logging/request-logger";

export async function GET(request: Request) {
  return withRequestLogger(request, async () => {
    const checkedAt = new Date().toISOString();

    monitor.event("monitoring.health_check", {
      checkedAt,
      service: "CallAI API",
    });

    return NextResponse.json(
      {
        success: true,
        status: "healthy",
        service: "CallAI API",
        checkedAt,
      },
      { status: 200 },
    );
  });
}
