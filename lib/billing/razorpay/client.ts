
import "server-only";

import Razorpay from "razorpay";

let razorpayClient: Razorpay | null = null;

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

/** Live keys are refused. The key id is not included in the error. */
function assertRazorpayTestMode(keyId: string) {
  if (process.env.NODE_ENV !== "production") return;
  if (keyId.startsWith("rzp_test_")) return;
  throw new Error("RAZORPAY_KEY_ID must be a Razorpay Test Mode key in production");
}

export function getRazorpayClient(): Razorpay {
  if (razorpayClient) {
    return razorpayClient;
  }

  const keyId = getRequiredEnv("RAZORPAY_KEY_ID");
  const keySecret = getRequiredEnv("RAZORPAY_KEY_SECRET");
  assertRazorpayTestMode(keyId);

  razorpayClient = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  return razorpayClient;
}

export function getRazorpayKeyId(): string {
  const keyId = getRequiredEnv("RAZORPAY_KEY_ID");
  assertRazorpayTestMode(keyId);
  return keyId;
}
