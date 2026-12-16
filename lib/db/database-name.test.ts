import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MODEL_MAP } from "@/lib/models/mongoose";
import { databaseNameFromUri, PRODUCTION_DATABASE_NAME, productionDatabaseRefusal, productionStartupDatabaseError } from "./database-name";

describe("production database names", () => {
  it("rejects the local, test, and build names without connecting", () => {
    for (const name of ["callai", "CallAI", "callai_test", "callai_build_unused", "callai_stage2_test"]) {
      assert.ok(productionDatabaseRefusal(name), name);
    }
    assert.equal(
      databaseNameFromUri("mongodb://127.0.0.1:9/callai_build_unused"),
      "callai_build_unused",
    );
    assert.ok(productionDatabaseRefusal(databaseNameFromUri("mongodb://127.0.0.1:9/callai_build_unused")));
  });

  it("rejects a name whose own segment says test or build", () => {
    for (const name of ["staging_test", "app_tests", "testing", "cache_build", "data_unused"]) {
      assert.ok(productionDatabaseRefusal(name), name);
    }
  });

  it("allows a production name that only contains those letters inside another word", () => {
    for (const name of ["smartcall", "smartcall_production", "latest", "contest", "my_latest", "attest", "smartest", "callai_production"]) {
      assert.equal(productionDatabaseRefusal(name), null, name);
    }
  });

  it("accepts only the fresh production database at startup", () => {
    assert.equal(PRODUCTION_DATABASE_NAME, "smartcall_production");
    assert.equal(productionStartupDatabaseError("smartcall_production"), null);
    assert.equal(productionStartupDatabaseError("Smartcall_Production"), null);
    const uri = "mongodb://127.0.0.1:9/smartcall_production";
    assert.equal(productionStartupDatabaseError(databaseNameFromUri(uri)), null);
    for (const name of ["callai", "latest", "smartcall", "callai_production", "callai_ci_unused"]) {
      assert.ok(productionStartupDatabaseError(name), name);
    }
  });

  it("names the application collections without connecting", () => {
    const names = Object.values(MODEL_MAP).map((entry) => entry.collection.collectionName).sort();
    assert.deepEqual(names, [
      "agents",
      "appointments",
      "billing_usages",
      "business_knowledge",
      "businesses",
      "call_results",
      "calls",
      "campaign_leads",
      "campaigns",
      "follow_ups",
      "leads",
      "opt_out_requests",
      "phone_suppressions",
      "privacy_audit_events",
      "rate_limits",
      "razorpay_webhook_events",
      "recording_deletions",
      "subscriptions",
      "users",
    ]);
  });
});
