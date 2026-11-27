import { handleRazorpayWebhook } from "@/lib/billing/razorpay/webhook-handler";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleRazorpayWebhook(request);
}
