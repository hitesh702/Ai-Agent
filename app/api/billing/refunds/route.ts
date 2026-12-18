import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody, requireApiBusiness } from "@/lib/api/http";
import { createRefundRequest, REFUND_REASONS } from "@/lib/billing/refunds";
import { fetchRazorpayPayment } from "@/lib/billing/razorpay/subscription";
import { getRazorpayClient } from "@/lib/billing/razorpay/client";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerPaymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]+$/),
  amountPaise: z.number().int().positive().max(10_000_000),
  reason: z.enum(REFUND_REASONS),
  confirm: z.literal(true),
}).strict();

export async function POST(request: Request) {
  try {
    const { session, business } = await requireApiBusiness();
    const body = await parseJsonBody(request, bodySchema);
    const result = await createRefundRequest({
      businessId: business.id,
      actorUserId: session.userId,
      ...body,
      gateway: {
        async fetchPayment(paymentId) {
          const payment = await fetchRazorpayPayment(paymentId);
          return {
            id: payment.id,
            status: payment.status,
            amountPaise: payment.amountPaise ?? 0,
            amountRefundedPaise: payment.amountRefundedPaise,
            currency: payment.currency ?? "",
            subscriptionId: payment.subscriptionId,
          };
        },
        async refund(paymentId, amountPaise) {
          const created = await getRazorpayClient().payments.refund(paymentId, { amount: amountPaise });
          return { id: String(created.id ?? ""), status: String(created.status ?? "pending") };
        },
      },
    });
    return jsonOk(result, result.duplicate ? 200 : 201);
  } catch (error) {
    return handleApiError(error);
  }
}
