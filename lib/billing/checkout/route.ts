
import { NextRequest, NextResponse } from "next/server";
import { createRazorpaySubscription } from "@/lib/billing/razorpay/subscription";
import { getRazorpayKeyId } from "@/lib/billing/razorpay/client";

// Server-side API only
export const runtime = "nodejs";

const PLAN_IDS: Record<string, string | undefined> = {
  STARTER: process.env.RAZORPAY_STARTER_PLAN_ID,
  GROWTH: process.env.RAZORPAY_GROWTH_PLAN_ID,
};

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

    const planId = PLAN_IDS[plan];

    if (!planId) {
      return NextResponse.json(
        { success: false, message: `Razorpay ${plan} plan ID is missing` },
        { status: 500 }
      );
    }

    const subscription = await createRazorpaySubscription({
      planId,
      totalCount: 12,
      quantity: 1,
      customerNotify: true,
      notes: {
        product: "Smartcall",
        plan,
      },
    });

    return NextResponse.json({
      success: true,
      subscriptionId: subscription.id,
      keyId: getRazorpayKeyId(),
    });
  } catch (error) {
    console.error("Razorpay checkout error:", error);

    return NextResponse.json(
      { success: false, message: "Unable to create subscription" },
      { status: 500 }
    );
  }
}
