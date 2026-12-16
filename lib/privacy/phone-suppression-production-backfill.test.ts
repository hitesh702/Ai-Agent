import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertProductionBackfillTarget } from "./phone-suppression-production-backfill";

const production = "mongodb://user:secret@cluster.example.net/smartcall_production";

const confirmed = {
  mongodbUri: production,
  apply: true,
  targetHost: "cluster.example.net",
  backupConfirmed: "true",
  writeConfirmed: "smartcall_production@cluster.example.net",
  disposableRun: undefined,
};

describe("production phone suppression backfill gate", () => {
  it("dry-runs only when the operator names the same cluster host", () => {
    const decision = assertProductionBackfillTarget({
      ...confirmed,
      apply: false,
      backupConfirmed: undefined,
      writeConfirmed: undefined,
    });
    assert.equal(decision.apply, false);
    assert.equal(decision.databaseName, "smartcall_production");
    assert.equal(JSON.stringify(decision).includes("secret"), false);
  });

  it("refuses a matching database name on a local or unconfirmed host", () => {
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          apply: false,
          mongodbUri: "mongodb://127.0.0.1:27017/smartcall_production",
          targetHost: "127.0.0.1",
        }),
      /not a production target/,
    );
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          apply: true,
          targetHost: "other-cluster.example.net",
        }),
      /exact cluster host/,
    );
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          apply: true,
          writeConfirmed: "smartcall_production",
        }),
      /database and the cluster host/,
    );
  });

  it("refuses a disposable run, a non-production name, and a write without both confirmations", () => {
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          apply: false,
          disposableRun: "run-1",
        }),
      /disposable test launcher/,
    );
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          mongodbUri: "mongodb://127.0.0.1:27991/callai_stage2_test",
          targetHost: "127.0.0.1",
        }),
      /smartcall_production|not a production target/,
    );
    assert.throws(
      () =>
        assertProductionBackfillTarget({
          ...confirmed,
          backupConfirmed: undefined,
        }),
      /PHONE_SUPPRESSION_BACKUP_CONFIRMED/,
    );
    const allowed = assertProductionBackfillTarget(confirmed);
    assert.equal(allowed.apply, true);
  });
});
