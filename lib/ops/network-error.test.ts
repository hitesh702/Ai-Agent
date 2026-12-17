/**
 * Allowlisted network codes. Messages and addresses are never returned.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { networkErrorCode } from "@/lib/ops/network-error";

describe("network error codes", () => {
  it("returns an allowlisted nested code and hides the message", () => {
    const nested = new TypeError("fetch failed 203.0.113.10");
    nested.cause = new AggregateError([Object.assign(new Error("no route 2001:db8::10"), { code: "ENETUNREACH" })]);
    assert.equal(networkErrorCode(nested), "ENETUNREACH");
    assert.equal(networkErrorCode(Object.assign(new Error("203.0.113.10"), { code: "NO_SUCH_CODE" })), "unlisted");
    const timeout = new Error("slow");
    timeout.name = "TimeoutError";
    assert.equal(networkErrorCode(timeout), "ETIMEDOUT");
    const redirect = new Error("redirect mode is set to error https://user:password@evil.example/secret");
    assert.equal(networkErrorCode(redirect), "REDIRECT_REFUSED");
    assert.equal(JSON.stringify(networkErrorCode(redirect)).includes("password"), false);
  });
});
