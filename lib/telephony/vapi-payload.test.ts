import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractVapiCallFacts } from "./vapi-payload";

const callId = "vapi-call-1";

function report(extra: Record<string, unknown> = {}) {
  return {
    message: {
      type: "end-of-call-report",
      startedAt: "2026-12-14T04:30:00.000Z",
      endedAt: "2026-12-14T04:32:05.000Z",
      durationSeconds: 125,
      endedReason: "customer-ended-call",
      call: { id: callId, status: "ended" },
      ...extra,
    },
  };
}

describe("Vapi call facts", () => {
  it("reads duration, start, end, and final billing from the end-of-call report", () => {
    const facts = extractVapiCallFacts(report());
    assert.equal(facts.providerCallId, callId);
    assert.equal(facts.status, "ended");
    assert.equal(facts.durationSeconds, 125);
    assert.equal(facts.startedAt?.toISOString(), "2026-12-14T04:30:00.000Z");
    assert.equal(facts.endedAt?.toISOString(), "2026-12-14T04:32:05.000Z");
    assert.equal(facts.billingFinal, true);
    assert.equal(facts.terminal, true);
  });

  it("uses durationMs and timestamp difference when seconds are absent", () => {
    const fromMillis = extractVapiCallFacts(report({
      durationSeconds: undefined,
      durationMs: 125_400,
    }));
    assert.equal(fromMillis.durationSeconds, 125);

    const fromClock = extractVapiCallFacts({
      message: {
        type: "end-of-call-report",
        startedAt: "2026-12-14T04:30:00.000Z",
        endedAt: "2026-12-14T04:32:05.000Z",
        call: { id: callId, status: "ended" },
      },
    });
    assert.equal(fromClock.durationSeconds, 125);
    assert.equal(fromClock.billingFinal, true);
  });

  it("keeps a completed status update provisional so the report can set the billed duration", () => {
    const facts = extractVapiCallFacts({
      message: {
        type: "status-update",
        status: "ended",
        durationSeconds: 10,
        endedReason: "customer-ended-call",
        call: { id: callId, status: "ended" },
      },
    });
    assert.equal(facts.billingFinal, false);
    assert.equal(facts.durationSeconds, 10);
  });

  it("treats failed, unanswered, and cancelled results as final", () => {
    for (const endedReason of ["customer-did-not-answer", "customer-busy", "manually-canceled", "call-failed"]) {
      const facts = extractVapiCallFacts({
        message: {
          type: "status-update",
          endedReason,
          durationSeconds: 0,
          call: { id: callId, status: "ended" },
        },
      });
      assert.equal(facts.billingFinal, true, endedReason);
      assert.equal(facts.durationSeconds, 0);
      assert.equal(facts.terminal, true);
    }
  });

  it("ignores a non-finite duration and does not bill it", () => {
    const facts = extractVapiCallFacts({
      message: {
        type: "end-of-call-report",
        durationSeconds: Number.POSITIVE_INFINITY,
        call: { id: callId, status: "ended" },
      },
    });
    assert.equal(facts.durationSeconds, undefined);
    assert.equal(facts.billingFinal, false);
  });
});
