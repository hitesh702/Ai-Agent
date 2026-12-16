const COOLDOWN_MS = 15 * 60 * 1000;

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
  | { delivered: false; reason: "not_configured" | "suppressed" | "failed" };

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
