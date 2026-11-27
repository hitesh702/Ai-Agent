import { SubscriptionStatus } from "@prisma/client";
import { z } from "zod";

import {
  ApiError,
  handleApiError,
  jsonOk,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { getPlan, normalizePlanName } from "@/lib/billing/plans";
import { fetchRazorpayPayment, fetchRazorpaySubscription } from "@/lib/billing/razorpay/subscription";
import { assessRazorpayConfirmation, verifySubscriptionSignature } from "@/lib/billing/razorpay/verification";
import { prisma } from "@/lib/db";
import { describeError, securityLog } from "@/lib/security/log";

export const runtime = "nodejs";

const verifySchema = z
  .object({
    razorpay_payment_id: z.string().min(1),
    razorpay_subscription_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
  })
  .strict();

function addOneMonth(date: Date): Date {
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}

export async function POST(request: Request) {
  try {
    const { business } = await requireApiBusiness();
    const body = await parseJsonBody(request, verifySchema);

    const isValid = verifySubscriptionSignature({
      paymentId: body.razorpay_payment_id,
      subscriptionId: body.razorpay_subscription_id,
      signature: body.razorpay_signature,
    });

    if (!isValid) {
      throw new ApiError(400, "Payment signature verification failed");
    }

    const subscription = await prisma.subscription.findFirst({
      where: {
        businessId: business.id,
        providerSubscriptionId: body.razorpay_subscription_id,
      },
      orderBy: { createdAt: "desc" },
    });

    if (!subscription) {
      throw new ApiError(404, "Subscription not found for this payment");
    }

    if (subscription.status === SubscriptionStatus.ACTIVE) {
      return jsonOk({ plan: subscription.plan, status: subscription.status });
    }
    if (subscription.status !== SubscriptionStatus.PENDING) {
      throw new ApiError(409, "This subscription cannot be activated");
    }

    const planName = normalizePlanName(subscription.plan);
    const expectedPlanId =
      planName === "STARTER"
        ? process.env.RAZORPAY_STARTER_PLAN_ID?.trim()
        : planName === "GROWTH"
          ? process.env.RAZORPAY_GROWTH_PLAN_ID?.trim()
          : undefined;
    const monthlyPrice = planName ? getPlan(planName).monthlyPrice : null;
    if (!expectedPlanId || monthlyPrice == null) {
      throw new ApiError(503, "Payment could not be verified");
    }

    let remoteSubscription: { status?: string; plan_id?: string };
    let remotePayment: { status: string; amountPaise: number | null; subscriptionId: string | null };
    try {
      remoteSubscription = await fetchRazorpaySubscription(body.razorpay_subscription_id);
      remotePayment = await fetchRazorpayPayment(body.razorpay_payment_id);
    } catch (error) {
      securityLog("error", "provider.error", { action: "billing.verify", error: describeError(error) });
      throw new ApiError(502, "Payment could not be verified");
    }

    const assessment = assessRazorpayConfirmation({
      subscriptionStatus: String(remoteSubscription.status ?? ""),
      paymentStatus: remotePayment.status,
      remotePlanId: remoteSubscription.plan_id ?? null,
      expectedPlanId,
      paymentSubscriptionId: remotePayment.subscriptionId,
      expectedSubscriptionId: body.razorpay_subscription_id,
      amountPaise: remotePayment.amountPaise,
      expectedAmountPaise: monthlyPrice * 100,
    });
    if (!assessment.ok) {
      securityLog("warn", "provider.error", { action: "billing.verify", reason: assessment.reason });
      throw new ApiError(409, "Payment could not be verified");
    }

    const start = new Date();
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: start,
        currentPeriodEnd: addOneMonth(start),
      },
    });

    return jsonOk({
      plan: subscription.plan,
      status: SubscriptionStatus.ACTIVE,
    });
  } catch (error) {
    if (!(error instanceof ApiError)) {
      securityLog("error", "provider.error", { action: "billing.verify", error: describeError(error) });
    }
    return handleApiError(error);
  }
}
