import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { hasValidCronSecret } from "./http";

const saved = process.env.CRON_SECRET;

afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

function request(secret?: string) {
  return new Request("http://localhost/api/campaigns/process", {
    method: "POST",
    headers: secret === undefined ? {} : { "x-cron-secret": secret },
  });
}

describe("CRON_SECRET", () => {
  it("rejects a missing, empty, or wrong secret", () => {
    delete process.env.CRON_SECRET;
    assert.equal(hasValidCronSecret(request("cron-secret-value")), false);
    process.env.CRON_SECRET = "   ";
    assert.equal(hasValidCronSecret(request("cron-secret-value")), false);
    process.env.CRON_SECRET = "cron-secret-value";
    assert.equal(hasValidCronSecret(request()), false);
    assert.equal(hasValidCronSecret(request("")), false);
    assert.equal(hasValidCronSecret(request("cron-secret-valuX")), false);
    assert.equal(hasValidCronSecret(request("cron")), false);
  });

  it("accepts only the exact configured secret", () => {
    process.env.CRON_SECRET = "cron-secret-value";
    assert.equal(hasValidCronSecret(request("cron-secret-value")), true);
  });

  it("gates both schedulers on the secret before the all-business job", () => {
    for (const file of [
      "app/api/campaigns/process/route.ts",
      "app/api/followups/process/route.ts",
      "app/api/privacy/opt-outs/reconcile/route.ts",
    ]) {
      const source = readFileSync(file, "utf8");
      const gate = source.indexOf("hasValidCronSecret(request)");
      const job = source.search(/processRunningCampaigns\(\)|processDueFollowUps\(\)|reconcilePendingOptOuts\(\)/);
      assert.ok(gate > 0, file);
      assert.ok(job > gate, file);
    }
  });
});
