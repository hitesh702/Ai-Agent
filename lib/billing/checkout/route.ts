
import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api/http";
import { paymentEnvironment } from "@/lib/billing/razorpay/environment";
import { checkoutPlanId } from "@/lib/billing/razorpay/plan-id";
import { createRazorpaySubscription } from "@/lib/billing/razorpay/subscription";
import { getRazorpayKeyId } from "@/lib/billing/razorpay/client";

// Server-side API only
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const plan = String(body.plan ?? "").toUpperCase();

    if (!["STARTER", "GROWTH"].includes(plan)) {
      return NextResponse.json(
        { success: false, message: "Invalid subscription plan" },
        { status: 400 }
      );
    }

    const planId = checkoutPlanId(plan as "STARTER" | "GROWTH");

    const subscription = await createRazorpaySubscription({
      planId,
      totalCount: 12,
      quantity: 1,
      customerNotify: true,
      notes: {
        product: "Smartcall",
        plan,
        environment: paymentEnvironment(),
      },
    });

    return NextResponse.json({
      success: true,
      subscriptionId: subscription.id,
      keyId: getRazorpayKeyId(),
    });
  } catch (error) {
    const message =
      error instanceof ApiError || (error instanceof Error && /^(Razorpay|RAZORPAY_)/.test(error.message))
        ? error.message
        : "Unable to create subscription";
    return NextResponse.json({ success: false, message }, { status: error instanceof ApiError ? error.status : 500 });
  }
}
