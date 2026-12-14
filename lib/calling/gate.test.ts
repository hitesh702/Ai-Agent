import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConsentStatus } from "@prisma/client";
import type { CallingWindowConfig } from "@/lib/followups/schedule";
import { DEFAULT_AI_DISCLOSURE, DEFAULT_RECORDING_DISCLOSURE, getEffectiveComplianceConfig } from "@/lib/privacy/config";
import { evaluateCallingHours, evaluateConsent, evaluateRecording } from "./gate";

const allDay: CallingWindowConfig = {
  timezone: "UTC",
  callingWindowStart: "00:00",
  callingWindowEnd: "00:00",
  callingDays: "1,2,3,4,5,6,7",
};

const granted = {
  doNotCall: false,
  status: "NEW",
  consentStatus: ConsentStatus.GRANTED,
  consentAt: new Date("2026-01-01T00:00:00.000Z"),
  consentVersion: "notice-2026-01",
};

function at(iso: string) {
  return evaluateCallingHours(new Date(iso), allDay);
}

describe("calling hours in Asia/Kolkata", () => {
  for (const day of ["2026-06-15", "2026-12-15"]) {
    it(`rejects 08:59 and 21:00 and allows 09:00 and 20:59 on ${day}`, () => {
      const beforeOpen = at(`${day}T03:29:00.000Z`);
      const open = at(`${day}T03:30:00.000Z`);
      const beforeClose = at(`${day}T15:29:00.000Z`);
      const close = at(`${day}T15:30:00.000Z`);
      assert.equal(beforeOpen.ok, false);
      if (!beforeOpen.ok) assert.equal(beforeOpen.code, "outside_calling_hours");
      assert.equal(open.ok, true);
      assert.equal(beforeClose.ok, true);
      assert.equal(close.ok, false);
      if (!close.ok) assert.equal(close.code, "outside_calling_hours");
    });
  }

  it("does not let a wider business window override India hours", () => {
    const decision = evaluateCallingHours(new Date("2026-12-15T15:30:00.000Z"), allDay);
    assert.equal(decision.ok, false);
  });
});

describe("consent before a call", () => {
  it("allows a granted record with status, time, and version", () => {
    const decision = evaluateConsent(granted);
    assert.equal(decision.ok, true);
  });

  it("blocks missing, denied, and withdrawn consent", () => {
    const cases = [
      [evaluateConsent({ ...granted, consentStatus: ConsentStatus.UNKNOWN }), "consent_required"],
      [evaluateConsent({ ...granted, consentAt: null }), "consent_required"],
      [evaluateConsent({ ...granted, consentVersion: "  " }), "consent_required"],
      [evaluateConsent({ ...granted, consentStatus: ConsentStatus.DENIED }), "consent_denied"],
      [evaluateConsent({ ...granted, consentStatus: ConsentStatus.WITHDRAWN }), "consent_withdrawn"],
      [evaluateConsent({ ...granted, doNotCall: true }), "do_not_call"],
    ] as const;
    for (const [decision, code] of cases) {
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.equal(decision.code, code);
    }
  });
});

describe("recording disclosure", () => {
  const business = {
    callingEnabled: true,
    recordingEnabled: true,
    recordingDisclosureEnabled: true,
    recordingDisclosureText: null as string | null,
    aiDisclosureEnabled: true,
    aiDisclosureText: null as string | null,
  };

  it("keeps recording off and speaks only the AI disclosure", () => {
    const decision = evaluateRecording(getEffectiveComplianceConfig(business));
    assert.equal(decision.record, false);
    assert.equal(decision.disclosureText, null);
    assert.equal(decision.opening, DEFAULT_AI_DISCLOSURE);
    assert.equal(decision.opening?.includes(DEFAULT_RECORDING_DISCLOSURE), false);

    const hidden = evaluateRecording(getEffectiveComplianceConfig({
      ...business,
      recordingDisclosureEnabled: false,
    }));
    assert.equal(hidden.record, false);
    assert.equal(hidden.opening, DEFAULT_AI_DISCLOSURE);

    const off = evaluateRecording(getEffectiveComplianceConfig({
      ...business,
      recordingEnabled: false,
      aiDisclosureEnabled: false,
    }));
    assert.equal(off.record, false);
    assert.equal(off.opening, null);
  });
});
