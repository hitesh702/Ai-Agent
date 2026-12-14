/**
 * Subscription list recovery. No database and no Razorpay API.
 * Run: npx tsx --test lib/billing/razorpay/subscription-search.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scanSubscriptionPages, type ListedSubscription } from "./subscription-search";

function page(ids: string[], attemptId = "attempt-1"): ListedSubscription[] {
  return ids.map((id) => ({
    id,
    customer_id: null,
    notes: { businessId: "biz-1", attemptId, product: "Smartcall" },
  }));
}

describe("subscription attempt search", () => {
  it("reports the attempt absent when the list ends without a match", async () => {
    const calls: number[] = [];
    const result = await scanSubscriptionPages({
      businessId: "biz-1",
      attemptId: "missing",
      pageSize: 2,
      maxPages: 5,
      loadPage: async (skip, count) => {
        calls.push(skip);
        assert.equal(count, 2);
        return skip === 0 ? page(["sub_a", "sub_b"], "other") : [page(["sub_c"], "other")[0]];
      },
    });
    assert.deepEqual(result, { status: "absent" });
    assert.deepEqual(calls, [0, 2]);
  });

  it("reuses a subscription found on a later page", async () => {
    const result = await scanSubscriptionPages({
      businessId: "biz-1",
      attemptId: "attempt-1",
      pageSize: 2,
      maxPages: 5,
      loadPage: async (skip) => (skip === 0 ? page(["sub_a", "sub_b"], "other") : page(["sub_match"])),
    });
    assert.deepEqual(result, { status: "found", subscriptionId: "sub_match", customerId: null });
  });

  it("stays inconclusive when every allowed page is full", async () => {
    let calls = 0;
    const result = await scanSubscriptionPages({
      businessId: "biz-1",
      attemptId: "missing",
      pageSize: 2,
      maxPages: 2,
      loadPage: async (skip) => {
        calls += 1;
        return page([`sub_${skip}_a`, `sub_${skip}_b`], "other");
      },
    });
    assert.equal(result.status, "inconclusive");
    assert.equal(calls, 2);
  });
});
