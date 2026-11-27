
import { createHmac, timingSafeEqual } from "crypto";

export function verifyRazorpayWebhookSignature(
  rawBody: string | Buffer,
  signature: string
): boolean {
  const webhookSecret =
    process.env.RAZORPAY_WEBHOOK_SECRET?.trim();

  if (!webhookSecret) {
    throw new Error("RAZORPAY_WEBHOOK_SECRET is missing");
  }

  if (!/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }

  const expectedSignature = createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");

  const expectedBuffer = Buffer.from(expectedSignature, "hex");
  const receivedBuffer = Buffer.from(signature, "hex");

  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}
