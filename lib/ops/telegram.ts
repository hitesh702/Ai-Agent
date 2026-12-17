import https from "node:https";
import type { RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import type { OperationalStatus } from "@/lib/ops/status";
import { networkErrorCode } from "@/lib/ops/network-error";

const TELEGRAM_HOST = "api.telegram.org";
const TELEGRAM_ENDPOINT = `https://${TELEGRAM_HOST}/bot`;
const TELEGRAM_TIMEOUT_MS = 10_000;
const TOKEN_PATTERN = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/;
const CHAT_ID_PATTERN = /^-?[1-9]\d{4,19}$/;

export type TelegramFailureCategory =
  | "configuration"
  | "authentication"
  | "rate_limit"
  | "network"
  | "timeout"
  | "rejected";

type Env = Record<string, string | undefined>;

/** Telegram stays off unless this value is exactly true. */
export function telegramAlertsEnabled(env: Env = process.env): boolean {
  return env.TELEGRAM_ALERTS_ENABLED?.trim().toLowerCase() === "true";
}

export function validTelegramBotToken(value: string | undefined): boolean {
  return TOKEN_PATTERN.test(value?.trim() ?? "");
}

export function validTelegramChatId(value: string | undefined): boolean {
  return CHAT_ID_PATTERN.test(value?.trim() ?? "");
}

/**
 * Production boot check. Disabled Telegram does not require a token.
 * The message never includes the token or chat id.
 */
export function productionTelegramConfigurationError(env: Env = process.env): string | null {
  if (!telegramAlertsEnabled(env)) return null;
  if (!validTelegramBotToken(env.TELEGRAM_BOT_TOKEN)) {
    return "TELEGRAM_BOT_TOKEN must be a bot token when TELEGRAM_ALERTS_ENABLED=true";
  }
  if (!validTelegramChatId(env.TELEGRAM_CHAT_ID)) {
    return "TELEGRAM_CHAT_ID must be a numeric chat id when TELEGRAM_ALERTS_ENABLED=true";
  }
  return null;
}

export type TelegramAlertText = {
  severity: "info" | "warning" | "critical";
  service: string;
  count: number;
  action: string;
  now: Date;
  environment: string;
  website: string;
};

export function telegramEnvironmentLabel(env: Env = process.env): string {
  const value = env.NODE_ENV?.trim() ?? "";
  if (value === "production" || value === "development" || value === "test") return value;
  return "unknown";
}

export function telegramWebsite(env: Env = process.env): string {
  const value = env.APP_URL?.trim().replace(/\/$/, "") ?? "";
  if (value.startsWith("https://") && !value.includes("@") && !/[\r\n]/.test(value)) return value;
  return "not configured";
}

/** Plain text only. Callers must pass counts and fixed action text, never a raw error or customer field. */
export function buildTelegramAlertText(input: TelegramAlertText): string {
  const timestamp = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(input.now);
  return [
    "Smartcall Production Alert",
    `Environment: ${input.environment}`,
    `Severity: ${input.severity}`,
    `Service: ${input.service}`,
    `Failure count: ${input.count}`,
    `Timestamp: ${timestamp} Asia/Kolkata`,
    `Website: ${input.website}`,
    `Action: ${input.action}`,
  ].join("\n");
}

const SERVICES: Record<string, { service: string; severity: "warning" | "critical"; action: string }> = {
  database: {
    service: "Database",
    severity: "critical",
    action: "Check that this process can reach the production database. If the process is offline, it cannot send this alert.",
  },
  smtp: {
    service: "Email delivery",
    severity: "warning",
    action: "This count is observed email delivery failures already recorded for SMTP and Resend. It is not by itself a new Resend failure. Do not resend customer mail from this alert.",
  },
  razorpay_webhook: {
    service: "Razorpay webhooks",
    severity: "warning",
    action: "Review webhook delivery in the Razorpay dashboard. Do not replay a payment from this alert.",
  },
  vapi: {
    service: "Vapi",
    severity: "warning",
    action: "Review Vapi signals and failed calls from the last day. Do not place a call from this alert.",
  },
  campaigns: {
    service: "Campaigns",
    severity: "warning",
    action: "Review campaigns marked failed. Do not start a campaign from this alert.",
  },
  followups: {
    service: "Follow-ups",
    severity: "warning",
    action: "Review follow-ups still queued after 24 hours. Follow-ups inside their schedule are not counted.",
  },
  opt_outs: {
    service: "Opt-out reconciliation",
    severity: "warning",
    action: "Review opt-out requests still PENDING. Completed opt-outs are not counted.",
  },
  recording_deletions: {
    service: "Recording deletions",
    severity: "critical",
    action: "Review recording deletions that reached the attempt limit. Do not delete a recording from this alert.",
  },
  cron: {
    service: "Cron processing",
    severity: "warning",
    action: "Review the scheduler job that failed. Do not change cron credentials from this alert.",
  },
};

export function telegramAlertContent(
  name: string,
  status: OperationalStatus,
  now: Date,
  env: Env = process.env,
): TelegramAlertText {
  const known = SERVICES[name] ?? {
    service: "Operations",
    severity: "warning" as const,
    action: "Review the operations status. Do not change customer records from this alert.",
  };
  return {
    severity: known.severity,
    service: known.service,
    count: alertCount(name, status),
    action: known.action,
    now,
    environment: telegramEnvironmentLabel(env),
    website: telegramWebsite(env),
  };
}

function alertCount(name: string, status: OperationalStatus): number {
  switch (name) {
    case "database":
      return status.database === "down" ? 1 : 0;
    case "smtp":
      return status.signals.smtp;
    case "razorpay_webhook":
      return status.signals.razorpay_webhook;
    case "vapi":
      return Math.max(status.signals.vapi, status.failedCallsLastDay);
    case "campaigns":
      return status.failedCampaigns;
    case "followups":
      return status.stuckFollowUps;
    case "opt_outs":
      return status.pendingOptOuts;
    case "recording_deletions":
      return status.exhaustedRecordingDeletions;
    case "cron":
      return status.signals.cron;
    default:
      return 0;
  }
}

export type TelegramIpv4RequestOptions = RequestOptions & {
  host: typeof TELEGRAM_HOST;
  family: 4;
  servername: typeof TELEGRAM_HOST;
  rejectUnauthorized: true;
  timeout: number;
};

/**
 * Options for the Telegram-only client. family 4 skips Node's dual-stack
 * attempt timer. Certificate verification stays on. Nothing else uses this.
 */
export function telegramIpv4RequestOptions(url: URL, body: string): TelegramIpv4RequestOptions {
  if (url.protocol !== "https:" || url.hostname !== TELEGRAM_HOST) {
    throw Object.assign(new Error("destination rejected"), { code: "ENOTFOUND" });
  }
  return {
    host: TELEGRAM_HOST,
    port: 443,
    family: 4,
    method: "POST",
    path: `${url.pathname}${url.search}`,
    servername: TELEGRAM_HOST,
    rejectUnauthorized: true,
    timeout: TELEGRAM_TIMEOUT_MS,
    headers: {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
  };
}

type HttpsRequest = (
  options: TelegramIpv4RequestOptions,
  callback: (response: IncomingMessage) => void,
) => {
  destroy: () => void;
  end: (body: string) => void;
  once: (event: "timeout" | "error", listener: (error?: unknown) => void) => void;
};

export const telegramIpv4Runtime: { request: HttpsRequest } = {
  request: https.request as HttpsRequest,
};

/**
 * One HTTPS sendMessage call. The bot token is placed only in the request URL
 * required by Telegram and is never returned or logged. Redirects are refused.
 * The default transport is explicit IPv4 with certificate verification.
 * There is no retry, because a retry can deliver a second message.
 */
export async function postTelegramMessage(
  text: string,
  env: Env = process.env,
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; messageId: number | null } | { ok: false; category: TelegramFailureCategory; code?: string }> {
  if (!telegramAlertsEnabled(env)) return { ok: false, category: "configuration" };
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = env.TELEGRAM_CHAT_ID?.trim() ?? "";
  if (!validTelegramBotToken(token) || !validTelegramChatId(chatId)) {
    return { ok: false, category: "configuration" };
  }
  const payload = JSON.stringify({
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  });
  const url = `${TELEGRAM_ENDPOINT}${token}/sendMessage`;
  try {
    const response = fetchImpl
      ? await fetchImpl(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
          headers: { "content-type": "application/json" },
          body: payload,
        })
      : await telegramIpv4Fetch(url, payload, AbortSignal.timeout(TELEGRAM_TIMEOUT_MS));
    if (response.status === 429) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, category: "rate_limit" };
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, category: "authentication" };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, category: "rejected" };
    }
    const body = (await response.json().catch(() => null)) as { ok?: unknown; result?: { message_id?: unknown } } | null;
    if (body?.ok !== true) return { ok: false, category: "rejected" };
    const messageId = typeof body.result?.message_id === "number" ? body.result.message_id : null;
    return { ok: true, messageId };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, category: timedOut ? "timeout" : "network", code: networkErrorCode(error) };
  }
}

async function telegramIpv4Fetch(url: string, body: string, signal: AbortSignal): Promise<Response> {
  const options = telegramIpv4RequestOptions(new URL(url), body);
  return new Promise((resolve, reject) => {
    let settled = false;
    const state: { request?: ReturnType<HttpsRequest> } = {};
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      state.request?.destroy();
      reject(error);
    };
    const request = telegramIpv4Runtime.request(options, (incoming) => {
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on("data", (chunk: Buffer | string) => {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += piece.length;
        if (size > 16_384) {
          fail(Object.assign(new Error("response too large"), { code: "ECONNABORTED" }));
          return;
        }
        chunks.push(piece);
      });
      incoming.on("end", () => {
        if (settled) return;
        settled = true;
        resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 0 }));
      });
      incoming.on("error", fail);
    });
    state.request = request;
    request.once("timeout", () => fail(Object.assign(new Error("timeout"), { name: "TimeoutError", code: "ETIMEDOUT" })));
    request.once("error", fail);
    const onAbort = () => {
      const reason = signal.reason;
      fail(reason instanceof Error ? reason : Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    request.end(body);
  });
}
