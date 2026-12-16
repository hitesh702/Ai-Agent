import { createHmac, timingSafeEqual } from "node:crypto";

/** Meta's X-Hub-Signature-256: sha256=<hex hmac of the raw body>. */
export function verifyWhatsAppSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const received = header.startsWith("sha256=") ? header.slice("sha256=".length) : "";
  if (!/^[a-f0-9]{64}$/i.test(received)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(received, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}
