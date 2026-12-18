import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "@/lib/api/errors";
import { decideLegalAcceptance, legalAcceptanceColumns } from "@/lib/legal/acceptance";
import { CURRENT_LEGAL_PUBLICATION, registrationAcceptanceUi } from "@/lib/legal/publication";

const published = {
  status: "published" as const,
  termsVersion: "2026-12-18",
  privacyVersion: "2026-12-18",
};

describe("legal acceptance", () => {
  it("keeps the public policies in draft and does not ask for acceptance", () => {
    assert.equal(CURRENT_LEGAL_PUBLICATION.status, "draft");
    assert.deepEqual(registrationAcceptanceUi(), { required: false });
  });

  it("does not record acceptance of a draft, even when the client sends it", () => {
    const decision = decideLegalAcceptance({
      acceptTerms: true,
      acceptPrivacy: true,
      marketingConsent: true,
    });
    assert.deepEqual(decision, { record: false });
    assert.deepEqual(legalAcceptanceColumns(decision, new Date("2026-12-18T00:00:00.000Z")), {});
  });

  it("refuses to treat a draft version as a finalized policy", () => {
    assert.throws(
      () =>
        decideLegalAcceptance(
          { acceptTerms: true, acceptPrivacy: true },
          { status: "published", termsVersion: "2026-12-18-draft", privacyVersion: "2026-12-18" },
        ),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
  });

  it("requires an explicit unchecked-by-default acceptance once policies are published", () => {
    assert.deepEqual(registrationAcceptanceUi(published), {
      required: true,
      termsVersion: "2026-12-18",
      privacyVersion: "2026-12-18",
    });
    assert.throws(
      () => decideLegalAcceptance({}, published),
      (error: unknown) => error instanceof ApiError && /Accept the current Terms/.test(error.message),
    );
    assert.throws(
      () => decideLegalAcceptance({ acceptTerms: true, acceptPrivacy: false }, published),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
  });

  it("stores the published versions and keeps marketing consent separate", () => {
    const acceptedAt = new Date("2026-12-18T05:00:00.000Z");
    const withoutMarketing = decideLegalAcceptance(
      { acceptTerms: true, acceptPrivacy: true, marketingConsent: false },
      published,
    );
    assert.deepEqual(legalAcceptanceColumns(withoutMarketing, acceptedAt), {
      termsAcceptedVersion: "2026-12-18",
      privacyAcceptedVersion: "2026-12-18",
      legalAcceptedAt: acceptedAt,
      marketingConsentAt: null,
    });
    const withMarketing = decideLegalAcceptance(
      { acceptTerms: true, acceptPrivacy: true, marketingConsent: true },
      published,
    );
    assert.equal(legalAcceptanceColumns(withMarketing, acceptedAt).marketingConsentAt, acceptedAt);
  });
});
