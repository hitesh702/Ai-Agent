import { z } from "zod";
import { handleApiError, jsonError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { reviewRefundRequest } from "@/lib/billing/refunds";
import { fetchRazorpayPayment } from "@/lib/billing/razorpay/subscription";
import { getRazorpayClient } from "@/lib/billing/razorpay/client";
import { hasValidOperatorSecret } from "@/lib/security/operator-secret";

export const runtime = "nodejs";

const bodySchema = z.object({
  requestId: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/),
  decision: z.enum(["approve", "reject"]),
}).strict();

export async function POST(request: Request) {
  try {
    if (!hasValidOperatorSecret(request)) return jsonError(401, "Unauthorized");
    const body = await parseJsonBody(request, bodySchema);
    const result = await reviewRefundRequest({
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
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
