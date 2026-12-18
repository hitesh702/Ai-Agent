import { ApiError } from "@/lib/api/errors";
import {
  CURRENT_LEGAL_PUBLICATION,
  type LegalPublicationState,
} from "@/lib/legal/publication";

export type LegalAcceptanceInput = {
  acceptTerms?: boolean;
  acceptPrivacy?: boolean;
  marketingConsent?: boolean;
};

export type LegalAcceptanceDecision =
  | { record: false }
  | {
      record: true;
      termsAcceptedVersion: string;
      privacyAcceptedVersion: string;
      marketingConsent: boolean;
    };

function isDraftVersion(version: string) {
  return version.trim().toLowerCase().includes("draft");
}

/**
 * Draft publication never produces a stored acceptance, even if the client
 * sends acceptTerms or acceptPrivacy. A published version must be explicit,
 * and marketing consent is never copied from that contractual acceptance.
 */
export function decideLegalAcceptance(
  input: LegalAcceptanceInput,
  publication: LegalPublicationState = CURRENT_LEGAL_PUBLICATION,
): LegalAcceptanceDecision {
  if (publication.status !== "published") return { record: false };
  if (isDraftVersion(publication.termsVersion) || isDraftVersion(publication.privacyVersion)) {
    throw new ApiError(400, "Draft legal documents cannot be accepted as finalized policies.");
  }
  if (input.acceptTerms !== true || input.acceptPrivacy !== true) {
    throw new ApiError(400, "Accept the current Terms and Privacy Policy to create an account.");
  }
  return {
    record: true,
    termsAcceptedVersion: publication.termsVersion,
    privacyAcceptedVersion: publication.privacyVersion,
    marketingConsent: input.marketingConsent === true,
  };
}

export function legalAcceptanceColumns(
  decision: LegalAcceptanceDecision,
  acceptedAt: Date,
):
  | Record<string, never>
  | {
      termsAcceptedVersion: string;
      privacyAcceptedVersion: string;
      legalAcceptedAt: Date;
      marketingConsentAt: Date | null;
    } {
  if (!decision.record) return {};
  return {
    termsAcceptedVersion: decision.termsAcceptedVersion,
    privacyAcceptedVersion: decision.privacyAcceptedVersion,
    legalAcceptedAt: acceptedAt,
    marketingConsentAt: decision.marketingConsent ? acceptedAt : null,
  };
}
