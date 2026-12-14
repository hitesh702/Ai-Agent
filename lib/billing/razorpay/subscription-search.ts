/**
 * Pages Razorpay subscriptions until one checkout attempt is found, the list
 * ends, or the page cap is hit. A capped full list is not treated as absence.
 */
import type { AttemptLookup } from "@/lib/billing/razorpay/checkout-diagnostics";

export type ListedSubscription = {
  id?: string;
  customer_id?: string | null;
  notes?: unknown;
};

function notesOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const notes: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") notes[key] = entry;
  }
  return notes;
}

export async function scanSubscriptionPages(input: {
  businessId: string;
  attemptId: string;
  pageSize: number;
  maxPages: number;
  loadPage: (skip: number, count: number) => Promise<ListedSubscription[]>;
}): Promise<AttemptLookup> {
  let skip = 0;
  for (let page = 0; page < input.maxPages; page += 1) {
    const items = await input.loadPage(skip, input.pageSize);
    const found = items.find((item) => {
      const notes = notesOf(item.notes);
      return notes.businessId === input.businessId
        && notes.attemptId === input.attemptId
        && typeof item.id === "string";
    });
    if (found?.id) {
      return {
        status: "found",
        subscriptionId: found.id,
        customerId: found.customer_id ?? null,
      };
    }
    if (items.length < input.pageSize) return { status: "absent" };
    skip += items.length;
  }
  return { status: "inconclusive" };
}
