
import { SubscriptionStatus } from "@prisma/client";
import { z } from "zod";

import {
  ApiError,
  handleApiError,
  jsonOk,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { prisma } from "@/lib/db";
import {
  cancelRazorpaySubscription,
  createRazorpaySubscription,
  fetchRazorpaySubscription,
} from "@/lib/billing/razorpay/subscription";
import {
  getRazorpayKeyId,
} from "@/lib/billing/razorpay/client";
import { describeError } from "@/lib/security/log";

export const runtime = "nodejs";

const checkoutSchema = z.object({
  plan: z.enum(["STARTER", "GROWTH"]),
}).strict();

function addOneMonth(date: Date): Date {
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}

/** Reuse a checkout that is still open, or clear a stale pending row. Returns a subscription id to reopen. */
async function resumeOrClearExisting(
  existing: {
    id: string;
    plan: string;
    status: SubscriptionStatus;
    providerSubscriptionId: string | null;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
  },
  plan: "STARTER" | "GROWTH",
): Promise<string | null> {
  if (existing.status !== SubscriptionStatus.PENDING) {
    throw new ApiError(409, "An active subscription already exists for this business.");
  }

  if (!existing.providerSubscriptionId) {
    await prisma.subscription.update({
      where: { id: existing.id },
      data: { status: SubscriptionStatus.CANCELLED },
    });
    return null;
  }

  const remote = await fetchRazorpaySubscription(existing.providerSubscriptionId);
  const remoteStatus = String(remote.status);

  if (remoteStatus === "active") {
    const start = existing.currentPeriodStart ?? new Date();
    await prisma.subscription.update({
      where: { id: existing.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: start,
        currentPeriodEnd: existing.currentPeriodEnd ?? addOneMonth(start),
      },
    });
    throw new ApiError(409, "This subscription is already active.");
  }

  if (
    (remoteStatus === "created" || remoteStatus === "authenticated") &&
    existing.plan === plan
  ) {
    return existing.providerSubscriptionId;
  }

  if (remoteStatus === "created" || remoteStatus === "authenticated") {
    await cancelRazorpaySubscription(existing.providerSubscriptionId, false);
  }

  await prisma.subscription.update({
    where: { id: existing.id },
    data: { status: SubscriptionStatus.CANCELLED },
  });
  return null;
}

function getRazorpayPlanId(plan: "STARTER" | "GROWTH"): string {
  const planId =
    plan === "STARTER"
      ? process.env.RAZORPAY_STARTER_PLAN_ID
      : process.env.RAZORPAY_GROWTH_PLAN_ID;

  if (!planId?.trim()) {
    throw new ApiError(500, `Razorpay ${plan} plan is not configured`);
  }

  return planId.trim();
}

export async function POST(request: Request) {
  let razorpaySubscriptionId: string | null = null;

  try {
    // Identify the signed-in user's business from the session.
    const { business } = await requireApiBusiness();

    // Validate the requested plan.
    const { plan } = await parseJsonBody(request, checkoutSchema);

    // Prevent a second checkout while a subscription is already active
    // or awaiting payment.
    const existingSubscription = await prisma.subscription.findFirst({
      where: {
        businessId: business.id,
        status: {
          in: [
            SubscriptionStatus.PENDING,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.PAST_DUE,
          ],
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    if (existingSubscription) {
      const resumed = await resumeOrClearExisting(existingSubscription, plan);
      if (resumed) {
        return jsonOk({
          subscriptionId: resumed,
          keyId: getRazorpayKeyId(),
          plan,
        });
      }
    }

    const planId = getRazorpayPlanId(plan);

    // Create the subscription in Razorpay.
    const razorpaySubscription = await createRazorpaySubscription({
      planId,
      totalCount: 12,
      quantity: 1,
      customerNotify: true,
      notes: {
        product: "CallAI",
        plan,
        businessId: business.id,
      },
    });

    razorpaySubscriptionId = razorpaySubscription.id;

    // Save the pending subscription in MongoDB.
    try {
      await prisma.subscription.create({
        data: {
          businessId: business.id,
          plan,
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: razorpaySubscription.id,
          providerCustomerId: razorpaySubscription.customer_id ?? null,
        },
      });
    } catch (databaseError) {
      // If MongoDB saving fails, attempt to cancel the Razorpay subscription
      // so an untracked subscription is not left behind.
      try {
        await cancelRazorpaySubscription(
          razorpaySubscription.id,
          false
        );
      } catch (cancellationError) {
        console.error(
          "[billing.checkout] Could not cancel orphaned subscription",
          {
            subscriptionId: razorpaySubscription.id,
            error: describeError(cancellationError),
          }
        );
      }

      throw databaseError;
    }

    return jsonOk({
      subscriptionId: razorpaySubscription.id,
      keyId: getRazorpayKeyId(),
      plan,
    });
  } catch (error) {
    console.error("[billing.checkout] Checkout failed", {
      subscriptionId: razorpaySubscriptionId,
      error: describeError(error),
    });

    return handleApiError(error);
  }
}
