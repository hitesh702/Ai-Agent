
import { logger } from "./logger";

type MonitoringCategory =
  | "api"
  | "call"
  | "webhook"
  | "ai"
  | "provider"
  | "queue"
  | "database";

type MonitoringEvent = {
  category: MonitoringCategory;
  message: string;
  requestId?: string;
  callId?: string;
  jobId?: string;
  provider?: string;
  operation?: string;
  errorCode?: string;
  retryCount?: number;
  durationMs?: number;
};

function sanitizeErrorCode(code?: string): string | undefined {
  if (!code) return undefined;

  // Keep only a short, non-sensitive identifier.
  return /^[A-Z0-9_-]{1,64}$/i.test(code)
    ? code
    : "UNCLASSIFIED_ERROR";
}

export const monitor = {
  event(name: string, context: Record<string, unknown> = {}) {
    logger.info(name, context);
  },

  failure(event: MonitoringEvent) {
    const safeContext = {
      category: event.category,
      requestId: event.requestId,
      callId: event.callId,
      jobId: event.jobId,
      provider: event.provider,
      operation: event.operation,
      errorCode: sanitizeErrorCode(event.errorCode),
      retryCount: event.retryCount,
      durationMs: event.durationMs,
    };

    logger.error(
      `${event.category}.failure`,
      safeContext,
    );
  },

  apiError(context: Omit<MonitoringEvent, "category" | "message">) {
    this.failure({
      ...context,
      category: "api",
      message: "API request failed",
    });
  },

  failedCall(context: Omit<MonitoringEvent, "category" | "message">) {
    this.failure({
      ...context,
      category: "call",
      message: "Voice call failed",
    });
  },

  webhookFailure(
    context: Omit<MonitoringEvent, "category" | "message">,
  ) {
    this.failure({
      ...context,
      category: "webhook",
      message: "Webhook processing failed",
    });
  },

  aiError(context: Omit<MonitoringEvent, "category" | "message">) {
    this.failure({
      ...context,
      category: "ai",
      message: "AI operation failed",
    });
  },

  providerError(
    context: Omit<MonitoringEvent, "category" | "message">,
  ) {
    this.failure({
      ...context,
      category: "provider",
      message: "Telephony provider operation failed",
    });
  },

  queueFailure(
    context: Omit<MonitoringEvent, "category" | "message">,
  ) {
    this.failure({
      ...context,
      category: "queue",
      message: "Queue job failed",
    });
  },

  databaseError(
    context: Omit<MonitoringEvent, "category" | "message">,
  ) {
    this.failure({
      ...context,
      category: "database",
      message: "Database operation failed",
    });
  },
};
