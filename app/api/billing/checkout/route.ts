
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
import {
  diagnoseCheckoutError,
  logCheckoutDiagnosis,
} from "@/lib/billing/razorpay/checkout-diagnostics";
import { checkoutFailure } from "@/lib/billing/razorpay/errors";
import { scanSubscriptionPages } from "@/lib/billing/razorpay/subscription-search";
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

const SUBSCRIPTION_PAGE_SIZE = 100;
const SUBSCRIPTION_PAGE_LIMIT = 5;

async function searchAttempt(businessId: string, attemptId: string) {
  const client = getRazorpayClient();
  return scanSubscriptionPages({
    businessId,
    attemptId,
    pageSize: SUBSCRIPTION_PAGE_SIZE,
    maxPages: SUBSCRIPTION_PAGE_LIMIT,
    loadPage: async (skip, count) => {
      const result = await client.subscriptions.all({ count, skip });
      return result.items;
    },
  });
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
      const lookup = await searchAttempt(businessId, attemptId);
      if (lookup.status !== "found") return null;
      return { id: lookup.subscriptionId, customer_id: lookup.customerId, status: "" };
    },
    async lookupAttempt(businessId: string, attemptId: string) {
      try {
        return await searchAttempt(businessId, attemptId);
      } catch (error) {
        logCheckoutDiagnosis("recovery", diagnoseCheckoutError(error));
        return { status: "inconclusive" };
      }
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
