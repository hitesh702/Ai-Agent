
import "server-only";

import Razorpay from "razorpay";
import { paymentEnvironment, validateRazorpayKeys } from "@/lib/billing/razorpay/environment";

let cached: { key: string; client: Razorpay } | null = null;

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

export function getRazorpayClient(): Razorpay {
  validateRazorpayKeys();
  const keyId = getRequiredEnv("RAZORPAY_KEY_ID");
  const keySecret = getRequiredEnv("RAZORPAY_KEY_SECRET");
  const cacheKey = `${paymentEnvironment()}:${keyId}`;
  if (cached?.key === cacheKey) return cached.client;
  const client = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
  cached = { key: cacheKey, client };
  return client;
}

export function getRazorpayKeyId(): string {
  validateRazorpayKeys();
  return getRequiredEnv("RAZORPAY_KEY_ID");
}
