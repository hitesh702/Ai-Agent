import mongoose, { Schema } from "mongoose";
import { SubscriptionStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/http";
import { createId } from "@/lib/models/ids";
import { connectMongoDB } from "@/lib/mongodb";
import { prisma } from "@/lib/db";
import { getPlan, normalizePlanName } from "@/lib/billing/plans";
import {
  decideAttemptRecovery,
  diagnoseCheckoutError,
  diagnosePersistenceError,
  logCheckoutDiagnosis,
  recoveryDiagnosis,
  type AttemptLookup,
} from "@/lib/billing/razorpay/checkout-diagnostics";
import { paymentEnvironment, storedPaymentEnvironment } from "@/lib/billing/razorpay/environment";
import { checkoutPlanId } from "@/lib/billing/razorpay/plan-id";
import type { SubscriptionCreateInput } from "@/lib/billing/razorpay/subscription-request";

const CHECKOUT_LOCK_MS = 2 * 60 * 1000;

const OPEN_STATUSES = [
  SubscriptionStatus.PENDING,
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

export type ProviderSubscription = {
  id: string;
  customer_id?: string | null;
  status?: string;
};

export type CheckoutGateway = {
  create(input: SubscriptionCreateInput): Promise<ProviderSubscription>;
  fetch(subscriptionId: string): Promise<ProviderSubscription>;
  cancel(subscriptionId: string): Promise<void>;
  findByAttempt(businessId: string, attemptId: string): Promise<ProviderSubscription | null>;
  /**
   * Optional. `absent` means the provider search finished and this attempt has
   * no subscription. `inconclusive` must not create another subscription.
   * When omitted, a null findByAttempt result stays inconclusive.
   */
  lookupAttempt?(businessId: string, attemptId: string): Promise<AttemptLookup>;
};

type PersistInput = {
  businessId: string;
  plan: "STARTER" | "GROWTH";
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  paymentEnvironment: "test" | "live";
};

const checkoutLockSchema = new Schema(
  {
    businessId: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    plan: { type: String, required: true },
    attemptId: { type: String, required: true },
    providerSubscriptionId: { type: String, default: null },
    uncertain: { type: Boolean, default: false },
  },
  { collection: "checkout_locks", timestamps: true },
);
checkoutLockSchema.index({ expiresAt: 1 });

const CheckoutLockModel =
  mongoose.models.CheckoutLock || mongoose.model("CheckoutLock", checkoutLockSchema);

let indexesReady: Promise<void> | null = null;

function ensureIndexes() {
  if (!indexesReady) {
    indexesReady = connectMongoDB().then(() => CheckoutLockModel.createIndexes());
  }
  return indexesReady;
}

function isDuplicate(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

async function lookupAttempt(
  gateway: CheckoutGateway,
  businessId: string,
  attemptId: string,
): Promise<AttemptLookup> {
  try {
    if (gateway.lookupAttempt) return await gateway.lookupAttempt(businessId, attemptId);
    const found = await gateway.findByAttempt(businessId, attemptId);
    if (!found?.id) return { status: "inconclusive" };
    return {
      status: "found",
      subscriptionId: found.id,
      customerId: found.customer_id ?? null,
    };
  } catch (error) {
    logCheckoutDiagnosis("recovery", diagnoseCheckoutError(error));
    return { status: "inconclusive" };
  }
}

async function acquireLock(businessId: string, plan: string) {
  await ensureIndexes();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CHECKOUT_LOCK_MS);
  const attemptId = createId();
  try {
    return await CheckoutLockModel.create({
      businessId,
      plan,
      attemptId,
      expiresAt,
      providerSubscriptionId: null,
      uncertain: false,
    });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
  }

  const renewed = await CheckoutLockModel.findOneAndUpdate(
    { businessId, expiresAt: { $lte: now } },
    [
      {
        $set: {
          expiresAt,
          plan,
          attemptId: {
            $cond: [
              {
                $or: [
                  "$uncertain",
                  { $gt: [{ $strLenCP: { $ifNull: ["$providerSubscriptionId", ""] } }, 0] },
                ],
              },
              "$attemptId",
              attemptId,
            ],
          },
        },
      },
    ],
    { returnDocument: "after", updatePipeline: true },
  );
  if (!renewed) {
    throw new ApiError(409, "A checkout is already in progress for this business.");
  }
  return renewed;
}

async function saveLocal(input: PersistInput) {
  const existing = await prisma.subscription.findFirst({
    where: { businessId: input.businessId, providerSubscriptionId: input.providerSubscriptionId },
  });
  if (existing) return existing;
  return prisma.subscription.create({
    data: {
      businessId: input.businessId,
      plan: input.plan,
      status: SubscriptionStatus.PENDING,
      providerSubscriptionId: input.providerSubscriptionId,
      providerCustomerId: input.providerCustomerId,
      paymentEnvironment: input.paymentEnvironment,
    },
  });
}

async function resumePending(
  existing: {
    id: string;
    plan: string;
    status: SubscriptionStatus;
    providerSubscriptionId: string | null;
    paymentEnvironment?: string | null;
  },
  plan: "STARTER" | "GROWTH",
  gateway: CheckoutGateway,
) {
  if (storedPaymentEnvironment(existing.paymentEnvironment) !== paymentEnvironment()) {
    throw new ApiError(409, "A subscription from the other Razorpay environment already exists and was left unchanged.");
  }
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

  const remote = await gateway.fetch(existing.providerSubscriptionId);
  const remoteStatus = String(remote.status ?? "");
  if (remoteStatus === "active") {
    throw new ApiError(409, "This subscription is already active.");
  }
  if ((remoteStatus === "created" || remoteStatus === "authenticated") && existing.plan === plan) {
    return existing.providerSubscriptionId;
  }
  if (remoteStatus === "created" || remoteStatus === "authenticated") {
    await gateway.cancel(existing.providerSubscriptionId);
  }
  await prisma.subscription.update({
    where: { id: existing.id },
    data: { status: SubscriptionStatus.CANCELLED },
  });
  return null;
}

/**
 * One open checkout per business. The lock expires if this process crashes.
 * A provider subscription id is stored on the lock before the local row is written,
 * so a retry reuses that id instead of creating another one.
 * Remote "active" does not by itself mark the local row ACTIVE.
 */
export async function checkoutForBusiness(input: {
  businessId: string;
  plan: "STARTER" | "GROWTH";
  gateway: CheckoutGateway;
  persist?: (input: PersistInput) => Promise<unknown>;
}) {
  const planName = normalizePlanName(input.plan);
  if (planName !== "STARTER" && planName !== "GROWTH") {
    throw new ApiError(400, "Choose Starter or Growth.");
  }
  if (getPlan(planName).monthlyPrice == null) {
    throw new ApiError(400, "Choose Starter or Growth.");
  }

  const lock = await acquireLock(input.businessId, planName);
  let keepLock = false;
  try {
    const existing = await prisma.subscription.findFirst({
      where: { businessId: input.businessId, status: { in: OPEN_STATUSES } },
      orderBy: { createdAt: "desc" },
    });
    if (existing) {
      const resumed = await resumePending(existing, planName, input.gateway);
      if (resumed) return { subscriptionId: resumed, plan: planName };
    }

    let providerId = lock.providerSubscriptionId?.trim() || "";
    let customerId: string | null = null;
    let attemptId = String(lock.attemptId ?? "");
    if (!providerId && lock.uncertain) {
      const lookup = await lookupAttempt(input.gateway, input.businessId, attemptId);
      const decision = decideAttemptRecovery(lookup);
      if (decision === "reuse" && lookup.status === "found") {
        providerId = lookup.subscriptionId;
        customerId = lookup.customerId;
        await CheckoutLockModel.updateOne(
          { businessId: input.businessId },
          { $set: { providerSubscriptionId: providerId, uncertain: false } },
        );
      } else if (decision === "create") {
        attemptId = createId();
        const cleared = await CheckoutLockModel.updateOne(
          { businessId: input.businessId, uncertain: true, providerSubscriptionId: null },
          { $set: { attemptId, uncertain: false } },
        );
        if (cleared.modifiedCount !== 1) {
          logCheckoutDiagnosis("recovery", recoveryDiagnosis({ status: "inconclusive" }));
          keepLock = true;
          throw new ApiError(503, "Checkout could not be confirmed. Retry shortly.");
        }
        logCheckoutDiagnosis("recovery", recoveryDiagnosis(lookup), "warn");
      } else {
        logCheckoutDiagnosis("recovery", recoveryDiagnosis(lookup));
        keepLock = true;
        throw new ApiError(503, "Checkout could not be confirmed. Retry shortly.");
      }
    }

    if (!providerId) {
      try {
        const created = await input.gateway.create({
          planId: checkoutPlanId(planName),
          totalCount: 12,
          quantity: 1,
          customerNotify: true,
          notes: {
            product: "Smartcall",
            plan: planName,
            businessId: input.businessId,
            attemptId,
            environment: paymentEnvironment(),
          },
        });
        providerId = created.id;
        customerId = created.customer_id ?? null;
        await CheckoutLockModel.updateOne(
          { businessId: input.businessId },
          { $set: { providerSubscriptionId: providerId, uncertain: false } },
        );
      } catch (error) {
        if (error instanceof ApiError) {
          logCheckoutDiagnosis("plan_config", diagnoseCheckoutError(error));
          throw error;
        }
        const diagnosis = diagnoseCheckoutError(error);
        logCheckoutDiagnosis("provider_create", diagnosis);
        if (diagnosis.uncertain) {
          await CheckoutLockModel.updateOne(
            { businessId: input.businessId },
            { $set: { uncertain: true } },
          );
          keepLock = true;
          throw new ApiError(503, "Checkout could not be confirmed. Retry shortly.");
        }
        const status = diagnosis.statusCode;
        if (typeof status === "number" && status >= 400 && status < 500) {
          throw new ApiError(status, "Razorpay could not start checkout.");
        }
        throw error;
      }
    }

    try {
      await (input.persist ?? saveLocal)({
        businessId: input.businessId,
        plan: planName,
        providerSubscriptionId: providerId,
        providerCustomerId: customerId,
        paymentEnvironment: paymentEnvironment(),
      });
    } catch (error) {
      logCheckoutDiagnosis("persist", diagnosePersistenceError(error));
      keepLock = true;
      throw error;
    }

    return { subscriptionId: providerId, plan: planName };
  } finally {
    if (!keepLock) {
      await CheckoutLockModel.deleteOne({ businessId: input.businessId });
    }
  }
}

/** Test helper: make a crashed checkout lock eligible for the next attempt. */
export async function expireCheckoutLock(businessId: string) {
  await ensureIndexes();
  await CheckoutLockModel.updateOne({ businessId }, { $set: { expiresAt: new Date(0) } });
}
