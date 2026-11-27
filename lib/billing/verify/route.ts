
import { NextRequest, NextResponse } from "next/server";
import { verifySubscriptionSignature } from "@/lib/billing/razorpay/verification";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const paymentId = body.razorpay_payment_id;
    const subscriptionId = body.razorpay_subscription_id;
    const signature = body.razorpay_signature;

    if (
      typeof paymentId !== "string" ||
      typeof subscriptionId !== "string" ||
      typeof signature !== "string"
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Missing or invalid payment details",
        },
        { status: 400 }
      );
    }

    const isValid = verifySubscriptionSignature({
      paymentId,
      subscriptionId,
      signature,
    });

    if (!isValid) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          message: "Payment signature verification failed",
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      verified: true,
      message: "Payment signature verified successfully",
      subscriptionId,
      paymentId,
    });
  } catch (error) {
    console.error("Razorpay verification error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Unable to verify payment",
      },
      { status: 500 }
    );
  }
}
