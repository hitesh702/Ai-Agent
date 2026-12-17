import { securityLog } from "@/lib/security/log";
import {
  ALERT_COOLDOWN_MS,
  createMemoryAlertCoordinator,
  mongoAlertCoordinator,
  type AlertCoordinator,
  type AlertCooldownOutcome,
} from "@/lib/ops/alert-claim";
import {
  buildTelegramAlertText,
  postTelegramMessage,
  telegramAlertsEnabled,
  type TelegramAlertText,
} from "@/lib/ops/telegram";

const COOLDOWN_MS = ALERT_COOLDOWN_MS;

function isBlockedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    name === "localhost" ||
    name.endsWith(".local") ||
    name.endsWith(".internal") ||
    name === "metadata.google.internal" ||
    name === "169.254.169.254"
  ) {
    return true;
  }
  const ipv4 = name.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    const [a, b] = parts;
    if (parts.some((part) => part > 255)) return true;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (name.includes(":") && (name === "::1" || name.startsWith("fc") || name.startsWith("fd") || name.startsWith("fe80"))) {
    return true;
  }
  return false;
}

/** Public https only. Redirects are not followed. The result is null when the URL is unsafe. */
export function publicAlertUrl(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (isBlockedHost(url.hostname)) return null;
  return url.toString();
}

export type AlertResult =
  | { delivered: true }
  | { delivered: false; reason: "not_configured" | "suppressed" | "failed" | "ambiguous" };

/**
 * Posts a short operational summary to ALERT_WEBHOOK_URL.
 * The same alert name is suppressed for 15 minutes. The body is the name and
 * summary the caller already sanitized. Secrets are not added here.
 */
export async function deliverAlert(input: {
  name: string;
  summary: string;
  now?: Date;
  store?: Map<string, number>;
  fetchImpl?: typeof fetch;
  webhookUrl?: string | null;
}): Promise<AlertResult> {
  const configured = input.webhookUrl === undefined ? process.env.ALERT_WEBHOOK_URL : input.webhookUrl;
  const url = publicAlertUrl(configured);
  if (!url) return { delivered: false, reason: "not_configured" };
  const now = input.now ?? new Date();
  const store = input.store ?? alertMemory;
  const previous = store.get(input.name) ?? 0;
  if (now.getTime() - previous < COOLDOWN_MS) return { delivered: false, reason: "suppressed" };
  store.set(input.name, now.getTime());
  try {
    const response = await (input.fetchImpl ?? fetch)(url, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: input.name.slice(0, 80), summary: input.summary.slice(0, 300) }),
    });
    if (!response.ok) return { delivered: false, reason: "failed" };
    return { delivered: true };
  } catch {
    return { delivered: false, reason: "failed" };
  }
}

const alertMemory = new Map<string, number>();
const emergencyCooldown = new Map<string, number>();

type DispatchInput = {
  name: string;
  summary: string;
  text: TelegramAlertText;
  store?: Map<string, number>;
  fetchImpl?: typeof fetch;
  webhookUrl?: string | null;
};

/**
 * Telegram acceptance and an ambiguous timeout or network error do not call the webhook.
 * A timeout can mean Telegram already accepted the message.
 * A definite Telegram rejection, or Telegram being disabled, uses the webhook once.
 */
async function dispatchAlert(
  input: DispatchInput,
  now: Date,
): Promise<{ result: AlertResult; outcome: AlertCooldownOutcome }> {
  const webhook = () =>
    deliverAlert({
      name: input.name,
      summary: input.summary,
      now,
      store: input.store ?? new Map(),
      fetchImpl: input.fetchImpl,
      webhookUrl: input.webhookUrl,
    });
  if (telegramAlertsEnabled()) {
    const telegram = await postTelegramMessage(buildTelegramAlertText(input.text), process.env, input.fetchImpl);
    if (telegram.ok) return { result: { delivered: true }, outcome: "accepted" };
    const ambiguous = telegram.category === "timeout" || telegram.category === "network";
    securityLog("warn", "provider.error", {
      action: "telegram-alert",
      category: telegram.category,
      ...(telegram.code ? { code: telegram.code } : {}),
    });
    if (ambiguous) return { result: { delivered: false, reason: "ambiguous" }, outcome: "ambiguous" };
    return { result: await webhook(), outcome: "rejected" };
  }
  const result = await webhook();
  return { result, outcome: result.delivered ? "accepted" : "rejected" };
}

/**
 * Sends one operational alert.
 * The claim lives in ops_alert_claims and lasts across restarts.
 * Two instances can take the same alert name only after the 60-second claim
 * expires or the 15-minute cooldown ends. That is not an exactly-once guarantee.
 * When the database cannot store a claim, only the database-down alert is sent,
 * and only inside this process, at most once every 15 minutes.
 */
export async function deliverConfiguredAlert(input: {
  name: string;
  summary: string;
  text: TelegramAlertText;
  now?: Date;
  store?: Map<string, number>;
  fetchImpl?: typeof fetch;
  webhookUrl?: string | null;
  coordinator?: AlertCoordinator;
  emergencyStore?: Map<string, number>;
}): Promise<AlertResult> {
  const now = input.now ?? new Date();
  const coordinator = input.coordinator ?? mongoAlertCoordinator;
  const claim = await coordinator.claim(input.name, now);
  if (!claim.ok && claim.reason === "suppressed") return { delivered: false, reason: "suppressed" };
  if (!claim.ok) {
    if (input.name !== "database") return { delivered: false, reason: "failed" };
    const store = input.emergencyStore ?? emergencyCooldown;
    const previous = store.get(input.name) ?? 0;
    if (now.getTime() - previous < COOLDOWN_MS) return { delivered: false, reason: "suppressed" };
    store.set(input.name, now.getTime());
    try {
      return (await dispatchAlert(input, now)).result;
    } catch {
      return { delivered: false, reason: "ambiguous" };
    }
  }

  try {
    const dispatched = await dispatchAlert(input, now);
    await coordinator.complete(input.name, claim.claimId, now, dispatched.outcome);
    return dispatched.result;
  } catch {
    await coordinator.complete(input.name, claim.claimId, now, "ambiguous").catch(() => undefined);
    return { delivered: false, reason: "ambiguous" };
  }
}

export { createMemoryAlertCoordinator };
