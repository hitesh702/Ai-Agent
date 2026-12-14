
import { z } from "zod";

import {
  handleApiError,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { checkoutForBusiness, type CheckoutGateway } from "@/lib/billing/checkout-service";
import { getRazorpayClient, getRazorpayKeyId } from "@/lib/billing/razorpay/client";
import { checkoutFailure } from "@/lib/billing/razorpay/errors";
import {
  cancelRazorpaySubscription,
  createRazorpaySubscription,
  fetchRazorpaySubscription,
} from "@/lib/billing/razorpay/subscription";
import type { SubscriptionCreateInput } from "@/lib/billing/razorpay/subscription-request";
import { describeError } from "@/lib/security/log";

export const runtime = "nodejs";

const checkoutSchema = z.object({
  plan: z.enum(["STARTER", "GROWTH"]),
}).strict();

function notesOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const notes: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") notes[key] = entry;
  }
  return notes;
}

function gateway(): CheckoutGateway {
  return {
    create(input: SubscriptionCreateInput) {
      return createRazorpaySubscription(input);
    },
    async fetch(subscriptionId: string) {
      const remote = await fetchRazorpaySubscription(subscriptionId);
      return {
        id: remote.id,
        status: String(remote.status ?? ""),
        customer_id: remote.customer_id ?? null,
      };
    },
    async cancel(subscriptionId: string) {
      await cancelRazorpaySubscription(subscriptionId, false);
    },
    async findByAttempt(businessId: string, attemptId: string) {
      const page = await getRazorpayClient().subscriptions.all({ count: 100 });
      const found = page.items.find((item) => {
        const notes = notesOf(item.notes);
        return notes.businessId === businessId && notes.attemptId === attemptId;
      });
      return found ? { id: found.id, customer_id: found.customer_id ?? null, status: String(found.status ?? "") } : null;
    },
  };
}

export async function POST(request: Request) {
  let subscriptionId: string | null = null;
  try {
    const { business } = await requireApiBusiness();
    const { plan } = await parseJsonBody(request, checkoutSchema);
    const result = await checkoutForBusiness({
      businessId: business.id,
      plan,
      gateway: gateway(),
    });
    subscriptionId = result.subscriptionId;
    return jsonOk({
      subscriptionId: result.subscriptionId,
      keyId: getRazorpayKeyId(),
      plan: result.plan,
    });
  } catch (error) {
    const failure = checkoutFailure(error, describeError(error));
    console.error("[billing.checkout] Checkout failed", {
      subscriptionId,
      ...failure.log,
    });
    if (failure.response) return jsonError(failure.response.status, failure.response.message);
    return handleApiError(error);
  }
}
