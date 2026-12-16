import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "@/lib/api/errors";
import { classifyPhone, hmacsMatch, loadSuppressionKeys, phoneHmac } from "@/lib/privacy/phone-identity";
import { disposableBackfillOwner } from "@/lib/privacy/phone-suppression-backfill";
import { configuration } from "@/lib/testing/isolated-mongo";

const saved = {
  secret: process.env.SUPPRESSION_HMAC_SECRET,
  version: process.env.SUPPRESSION_HMAC_VERSION,
  previous: process.env.SUPPRESSION_HMAC_PREVIOUS,
  auth: process.env.AUTH_SECRET,
};

afterEach(() => {
  for (const [name, value] of Object.entries({
    SUPPRESSION_HMAC_SECRET: saved.secret,
    SUPPRESSION_HMAC_VERSION: saved.version,
    SUPPRESSION_HMAC_PREVIOUS: saved.previous,
    AUTH_SECRET: saved.auth,
  })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("phone identity", () => {
  it("maps equivalent Indian numbers to one HMAC and not to plain SHA256", () => {
    process.env.SUPPRESSION_HMAC_SECRET = "c".repeat(48);
    process.env.SUPPRESSION_HMAC_VERSION = "1";
    delete process.env.SUPPRESSION_HMAC_PREVIOUS;
    const key = loadSuppressionKeys().current;
    const formats = ["9876543210", "+91 98765-43210", "919876543210", "09876543210"];
    const values = formats.map((phone) => {
      const classified = classifyPhone(phone);
      if (classified.kind !== "indian") throw new Error(classified.kind);
      return phoneHmac("business-a", classified.canonical, key);
    });
    assert.equal(new Set(values).size, 1);
    const otherBusiness = phoneHmac("business-b", "+919876543210", key);
    assert.equal(hmacsMatch(values[0], otherBusiness), false);
    const plain = createHash("sha256").update("+919876543210").digest("hex");
    assert.equal(hmacsMatch(values[0], plain), false);
    assert.equal(classifyPhone("12345").kind, "invalid");
    assert.equal(classifyPhone("2125550100").kind, "invalid");
  });

  it("rejects duplicate, malformed, and current-version previous keys", () => {
    process.env.SUPPRESSION_HMAC_SECRET = "c".repeat(48);
    process.env.SUPPRESSION_HMAC_VERSION = "2";
    process.env.SUPPRESSION_HMAC_PREVIOUS = "2:" + "d".repeat(48);
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
    process.env.SUPPRESSION_HMAC_PREVIOUS = "1:" + "d".repeat(48) + ",1:" + "e".repeat(48);
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
    process.env.SUPPRESSION_HMAC_PREVIOUS = "not-a-key";
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
    process.env.SUPPRESSION_HMAC_PREVIOUS = "1:" + "d".repeat(48);
    const keys = loadSuppressionKeys();
    assert.deepEqual(keys.all.map((key) => key.version), [2, 1]);
  });

  it("refuses a backfill target that only has a disposable-looking name", () => {
    const run = "a".repeat(24);
    const owner = { run, port: 49991, worker: 1, pid: 4242, directory: "/tmp/smartcall-" + run };
    const uri = configuration(owner).uri;
    assert.throws(() => disposableBackfillOwner({
      MONGODB_URI: "mongodb://127.0.0.1:27017/smartcall_test_example",
      TEST_MONGODB_URI: "mongodb://127.0.0.1:27017/smartcall_test_example",
    }));
    assert.throws(() => disposableBackfillOwner({
      MONGODB_URI: "mongodb://127.0.0.1:27017/smartcall_production",
      TEST_MONGODB_URI: "mongodb://127.0.0.1:27017/smartcall_production",
      SMARTCALL_RUN: run,
      SMARTCALL_PORT: "49991",
      SMARTCALL_WORKER_ID: "1",
      SMARTCALL_MONGOD_PID: "4242",
      SMARTCALL_DBPATH: owner.directory,
    }));
    const accepted = disposableBackfillOwner({
      MONGODB_URI: uri,
      TEST_MONGODB_URI: uri,
      SMARTCALL_RUN: run,
      SMARTCALL_PORT: "49991",
      SMARTCALL_WORKER_ID: "1",
      SMARTCALL_MONGOD_PID: "4242",
      SMARTCALL_DBPATH: owner.directory,
    });
    assert.equal(accepted.run, run);
    assert.equal(accepted.port, 49991);
  });

  it("rejects a missing, short, or AUTH_SECRET fallback", () => {
    delete process.env.SUPPRESSION_HMAC_SECRET;
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
    process.env.SUPPRESSION_HMAC_SECRET = "short";
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
    process.env.AUTH_SECRET = "d".repeat(48);
    process.env.SUPPRESSION_HMAC_SECRET = process.env.AUTH_SECRET;
    assert.throws(() => loadSuppressionKeys(), (error: unknown) => error instanceof ApiError && error.status === 503);
  });
});
